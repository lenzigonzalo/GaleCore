using System.Collections.Concurrent;
using System.Globalization;
using System.IO.Compression;
using DataFeed.Application.App.Runtime;
using DataFeed.Application.App.Runtime.Contracts;

namespace DataFeed.Application.App.Trade;

public record PracticeStep(int Day, string Action, string? Note, double Spot, double? Pnl, int? Dte = null, int? ExitDays = null);

/// <summary>Una práctica: arranca en una rueda histórica sorteada. Las fechas quedan en el servidor hasta que se revela.</summary>
public record PracticeSession
{
    public string Id { get; init; } = "";
    public DateTime CreatedAt { get; init; }
    public string StartDate { get; init; } = "";
    public string Date { get; init; } = "";
    public int Day { get; init; }
    public bool Revealed { get; init; }
    public ShadowPosition? Position { get; init; }
    /// <summary>La rueda en que se planeó salir de la posición abierta. Avisa; no cierra sola.</summary>
    public string? ExitDate { get; init; }
    /// <summary>La regla con que se abrió, igual que en Paper. Null: no eligió, o es una práctica anterior; rigen los 21 días o su fecha si es antes.</summary>
    public PaperExitRule? ExitRule { get; init; }
    public List<ShadowPosition> Closed { get; init; } = new();
    public List<PracticeStep> Steps { get; init; } = new();
}

public record PracticePositionView(string Structure, List<StructureLeg> Legs, double Credit, double MaxRisk, int Dte, double? Pnl, string? Problem, string Status, string? ExitReason, int? ExitDays = null);

/// <summary>Lo que ve el trader: sin fechas mientras no se revele.</summary>
public record PracticeView(string Id, int Day, bool Revealed, string? StartDate, string? Date, bool AtEnd, PracticePositionView? Position,
    List<PracticePositionView> Closed, List<PracticeStep> Steps, double? Result, List<int>? Sessions = null);

public record PracticeSummary(bool Available, string? Reason, int Days, int Sessions, List<PracticeView> Recent);

public class PracticeException(string message) : Exception(message);

/// <summary>
/// Práctica histórica a ciegas (WS-0157): el mismo tablero con las series cortadas en la rueda elegida y la cadena de ese cierre. Se
/// decide, se avanza y recién al final se ve qué rueda era. Los datos están sólo en la PC (<c>dev/build_practice_data.py</c>).
/// </summary>
public class TradePractice(TradeMarket market, TradeFiles files)
{
    /// <summary>Lo aprobado por el owner para paper vale también acá: así se practica con el mismo límite.</summary>
    public const double MaxLossUsd = 500;
    internal const int MinHistory = 400;
    private const int MaxSessions = 500, MinForward = 32;
    private readonly ConcurrentDictionary<string, (List<OptionRow> Rows, string Expiration, int Dte)[]> _days = new();
    private readonly SemaphoreSlim _lock = new(1, 1);
    private Dictionary<string, DailyBar>? _spy;

    private string? DaysFolder => files.Root is { } r && Directory.Exists(Path.Combine(r, "practice", "days")) ? Path.Combine(r, "practice", "days") : null;
    private List<string> Dates() => DaysFolder is { } d ? Directory.EnumerateFiles(d, "*.csv.gz").Select(f => Path.GetFileName(f)[..10]).OrderBy(x => x, StringComparer.Ordinal).ToList() : new();
    private string SessionFile(string id) => Guid.TryParseExact(id, "N", out _) ? Path.Combine(files.Folder("practice-sessions")!, id + ".json") : throw new PracticeException("Esa práctica no existe.");
    private PracticeSession Load(string id) => files.Root == null ? throw new PracticeException("Sin carpeta de datos.") : files.Read<PracticeSession>(SessionFile(id)) ?? throw new PracticeException("Esa práctica no existe.");

    public PracticeSummary Summary()
    {
        var dates = Dates();
        if (dates.Count == 0) return new(false, "Faltan los datos históricos en esta PC.", 0, 0, new());
        var list = Directory.EnumerateFiles(files.Folder("practice-sessions")!, "*.json").Select(f => files.Read<PracticeSession>(f)).Where(s => s != null).OrderByDescending(s => s!.CreatedAt).ToList();
        return new(true, null, dates.Count, list.Count, list.Take(10).Select(s => View(s!, null)).ToList());
    }

    /// <summary>Las series de todos hasta esa rueda inclusive. SPY usa el cierre de la misma base que las opciones.</summary>
    private async Task<Dictionary<string, List<DailyBar>>> BarsUntilAsync(string date, CancellationToken ct)
    {
        var (bars, _, _) = await market.BarsAsync(ct);
        _spy ??= ReadSpy();
        return bars.ToDictionary(k => k.Key, k => k.Value.Where(b => string.CompareOrdinal(b.Date, date) <= 0)
            .Select(b => k.Key == TradeUniverse.Spy && _spy.TryGetValue(b.Date, out var own) ? TradeAdjustments.WithOwnClose(own, b) : b).ToList());
    }

    private Dictionary<string, DailyBar> ReadSpy()
    {
        double P(string s) => double.Parse(s, CultureInfo.InvariantCulture);
        return File.ReadLines(Path.Combine(files.Root!, "practice", "spy.csv")).Skip(1).Select(l => l.Split(',')).ToDictionary(c => c[0], c => new DailyBar(c[0], P(c[1]), P(c[2]), P(c[3]), P(c[4]), P(c[5])));
    }

    private (List<OptionRow> Rows, string Expiration, int Dte)[] Day(string date)
    {
        if (_days.TryGetValue(date, out var hit)) return hit;
        if (_days.Count > 40) _days.Clear();   // unos 4.000 contratos por rueda: se guardan pocas en memoria
        static double? V(string s) => double.TryParse(s, NumberStyles.Float, CultureInfo.InvariantCulture, out var v) && double.IsFinite(v) ? v : null;
        using var reader = new StreamReader(new GZipStream(File.OpenRead(Path.Combine(DaysFolder!, date + ".csv.gz")), CompressionMode.Decompress));
        reader.ReadLine();
        var rows = new List<(string Exp, OptionRow Row)>();
        var day = DateOnly.ParseExact(date, "yyyy-MM-dd", CultureInfo.InvariantCulture);
        while (reader.ReadLine() is { } line)
        {
            var c = line.Split(',');
            int dte = DateOnly.ParseExact(c[0], "yyyy-MM-dd", CultureInfo.InvariantCulture).DayNumber - day.DayNumber;
            // La base degenera la IV y las griegas a 0-2 días: ahí se toman como faltantes.
            bool greeks = dte > 2 && V(c[5]) is > 0.01 and < 3;
            rows.Add((c[0], new OptionRow(V(c[1])!.Value, c[2], V(c[3]), V(c[4]), greeks ? V(c[5]) : null, greeks ? V(c[6]) : null, greeks ? V(c[7]) : null,
                greeks ? V(c[8]) : null, greeks ? V(c[9]) : null, V(c[10]), V(c[11]))));
        }
        var result = rows.GroupBy(r => r.Exp).OrderBy(g => g.Key, StringComparer.Ordinal).Select(g => (g.Select(x => x.Row).ToList(), g.Key,
            DateOnly.ParseExact(g.Key, "yyyy-MM-dd", CultureInfo.InvariantCulture).DayNumber - day.DayNumber)).ToArray();
        return _days[date] = result;
    }

    private static string Blind(int dte) => $"{dte} d";

    private double Spot(string date) => (_spy ??= ReadSpy())[date].Close;

    private TradeChain Chain(string date, int? dte)
    {
        var day = Day(date); double spot = Spot(date);
        var e = dte is int d ? day.FirstOrDefault(x => x.Dte == d) : day.Where(x => x.Dte is >= 30 and <= 45).OrderBy(x => Math.Abs(x.Dte - 37)).FirstOrDefault();
        if (e.Rows == null) throw new PracticeException("No hay un vencimiento con ese plazo en esta rueda.");
        var near = e.Rows.Where(r => Math.Abs(r.Strike / spot - 1) <= 0.12).ToList();
        return new TradeChain(TradeChainMath.Summarize(Blind(e.Dte), e.Dte, spot, near), spot, null, near, null, null, null, new() { "Cierre de la rueda. Sin muros de gamma en la práctica." });
    }

    public async Task<PracticeView> StartAsync(CancellationToken ct)
    {
        var dates = Dates();
        if (dates.Count == 0) throw new PracticeException("Faltan los datos históricos en esta PC.");
        var (bars, _, _) = await market.BarsAsync(ct);
        if (!bars.TryGetValue(TradeUniverse.Spy, out var spy)) throw new PracticeException("No hay historia diaria para armar el tablero.");
        var ready = spy.Select(b => b.Date).Skip(MinHistory).ToHashSet();
        var folder = files.Folder("practice-sessions")!;
        var used = Directory.EnumerateFiles(folder, "*.json").Select(f => files.Read<PracticeSession>(f)?.StartDate).ToHashSet();
        if (used.Count >= MaxSessions) throw new PracticeException("Se llegó al tope de prácticas guardadas.");
        var options = dates.Take(Math.Max(0, dates.Count - MinForward)).Where(ready.Contains).ToList();
        var fresh = options.Where(d => !used.Contains(d)).ToList();
        if (fresh.Count == 0) throw new PracticeException("No quedan ruedas sin usar.");
        var pick = fresh[Random.Shared.Next(fresh.Count)];
        var s = new PracticeSession { Id = Guid.NewGuid().ToString("N"), CreatedAt = DateTime.UtcNow, StartDate = pick, Date = pick };
        files.Write(SessionFile(s.Id), s);
        return View(s, dates);
    }

    public async Task<TradeState> StateAsync(string id, CancellationToken ct)
    {
        var s = Load(id);
        var bars = await BarsUntilAsync(s.Date, ct);
        var from = DateOnly.ParseExact(s.Date, "yyyy-MM-dd", CultureInfo.InvariantCulture);
        var (events, missing) = await market.EventsAsync(from, from.AddDays(60), false, ct);
        double spot = Spot(s.Date);
        var term = Day(s.Date).Where(e => e.Dte >= 3).Select(e => TradeChainMath.Summarize(Blind(e.Dte), e.Dte, spot, e.Rows)).Where(e => e.AtmIv != null).ToList();
        // Cuántas ruedas faltan para cada vencimiento, contadas en la historia de SPY. Viaja la cantidad, nunca la fecha.
        var sessions = (await market.BarsAsync(ct)).Item1.TryGetValue(TradeUniverse.Spy, out var spy) ? spy.Select(b => b.Date).ToList() : new();
        var ahead = Day(s.Date).Where(e => sessions.Count > 0 && string.CompareOrdinal(e.Expiration, sessions[^1]) <= 0).GroupBy(e => Blind(e.Dte))
            .ToDictionary(g => g.Key, g => sessions.Count(d => string.CompareOrdinal(d, s.Date) > 0 && string.CompareOrdinal(d, g.First().Expiration) <= 0));
        return TradeStateBuilder.Build(new TradeInput
        {
            TermSessions = ahead,
            Bars = bars, GeneratedAt = DateTime.UtcNow, Blind = true, MarketPhase = "cierre histórico", Chain = Chain(s.Date, null), Term = term,
            Events = events.Select(e => e with { Date = null }).ToList(), Missing = missing,
            // Sin decir cuál: el nombre de la serie y la fecha del aviso darían pistas de la rueda.
            Health = new() { bars.Values.Any(b => b.TakeLast(252).Any(x => x.Doubtful || x.Unconfirmed))
                ? new("Cierre histórico", "delayed", null, "hay distribuciones sin confirmar: algunos retornos no se muestran")
                : new("Cierre histórico", "ok", null, "precios, opciones y series de la misma rueda") },
        });
    }

    public TradeChain ChainOf(string id, int? dte) => Chain(Load(id).Date, dte);

    public StructureView Preview(string id, string structure, int dte, double delta, double width, List<StructureLeg>? legs) => Preview(Load(id), structure, dte, delta, width, legs) with { Expiration = Blind(dte) };

    /// <summary>La mesa de esa rueda: sólo con precios y recorridos conocidos hasta ese día.</summary>
    public async Task<List<ComparisonRow>> CompareAsync(string id, int dte, CancellationToken ct)
    {
        var s = Load(id);
        var chain = Chain(s.Date, dte) ?? throw new PracticeException("No hay un vencimiento con ese plazo en esta rueda.");
        var spy = (await BarsUntilAsync(s.Date, ct))[TradeUniverse.Spy].Select(b => b.Close).ToArray();
        return TradeComparison.Compare(chain, spy, practice: true).Select(r => r with { View = r.View with { Expiration = Blind(r.View.Dte), Legs = r.View.Legs.Select(l => l with { Expiration = null, OccSymbol = null, StreamerSymbol = null }).ToList() } }).ToList();
    }

    private StructureView Preview(PracticeSession s, string structure, int dte, double delta, double width, List<StructureLeg>? legs)
    {
        var chain = Chain(s.Date, dte);
        if (legs is not { Count: > 0 })
        {
            (legs, var problem) = PracticePlan.Pick(structure, chain.Rows, delta, width);
            if (legs == null) return new StructureView { Structure = structure, Dte = dte, Problem = problem };
        }
        var expiration = DateOnly.ParseExact(s.Date, "yyyy-MM-dd", CultureInfo.InvariantCulture).AddDays(dte).ToString("yyyy-MM-dd");
        return TradeStructures.Evaluate(structure, expiration, dte, chain.Spot, chain.Rows, legs);
    }

    public async Task<PracticeView> OpenAsync(string id, string structure, int dte, double delta, double width, List<StructureLeg>? legs, string? thesis, CancellationToken ct, int? exitDays = null) => await ChangeAsync(id, s =>
    {
        if (s.Position != null) throw new PracticeException("Ya hay una posición abierta.");
        var view = Preview(s, structure, dte, delta, width, legs);
        if (view.Problem != null) throw new PracticeException("No se abrió: " + view.Problem + ".");
        if (view.MaxLoss + view.Costs > MaxLossUsd) throw new PracticeException($"No se abrió: puede perder {view.MaxLoss + view.Costs:0} USD y el máximo es {MaxLossUsd:0}.");
        var p = TradeStructures.Open(view, DateTime.UtcNow, "practice:" + s.Id);
        var exit = ExitDate(s, dte, exitDays); var valued = Value(s with { Position = p, ExitDate = exit, ExitRule = exit == null ? null : new("fecha", null, exit, "paper.salida_fecha", PaperExitRule.Current) });
        return valued with { Steps = Add(valued, "abre", thesis, dte, exitDays) };
    }, ct);

    /// <summary>El pase guarda el plazo y la salida que se miraban: sin eso después no se puede comparar con lo que se dejó pasar.</summary>
    public async Task<PracticeView> PassAsync(string id, string? note, CancellationToken ct, int? dte = null, int? exitDays = null) => await ChangeAsync(id, s =>
    {
        if (s.Position != null) throw new PracticeException("Hay una posición abierta.");
        if (dte is int d) { Chain(s.Date, d); ExitDate(s, d, exitDays); }
        return s with { Steps = Add(s, "no opera", note, dte, exitDays) };
    }, ct);

    /// <summary>La cuenta a la fecha de salida. Con una posición abierta usa sus patas y el precio al que entró.</summary>
    public ExitView Exit(string id, string structure, int dte, List<StructureLeg>? legs, int exitDays)
    {
        var s = Load(id);
        if (s.Position is { } p) { structure = p.Structure; dte = p.CurrentDte ?? p.EntryDte; legs = P(p).Legs; }
        var v = Preview(s, structure, dte, 0.20, 5, legs);
        return PracticePlan.Exit(v, v.Problem == null ? Chain(s.Date, dte).Rows : new List<OptionRow>(), Spot(s.Date), exitDays, s.Position?.EntryCredit ?? v.Credit);
    }

    private string? ExitDate(PracticeSession s, int dte, int? exitDays)
    {
        if (exitDays is not int n) return null;
        var date = DateOnly.ParseExact(s.Date, "yyyy-MM-dd", CultureInfo.InvariantCulture).AddDays(n).ToString("yyyy-MM-dd");
        if (n < 1 || n > dte || (n < dte && !Dates().Contains(date))) throw new PracticeException("La salida tiene que ser una rueda anterior o igual al vencimiento.");
        return date;
    }

    public async Task<PracticeView> CloseAsync(string id, string? note, CancellationToken ct) => await ChangeAsync(id, s =>
    {
        if (s.Position == null) throw new PracticeException("No hay una posición abierta.");
        var debit = CloseDebit(s, s.Position) ?? throw new PracticeException("Falta la cotización de una pata en esta rueda: probá avanzando un día.");
        return Finish(s, debit, "MANUAL", note);
    }, ct);

    /// <summary>Avanza hasta <paramref name="days"/> ruedas. Se frena el primer día en que se cumple una regla de salida de Paper o llega la salida planeada; no cierra.</summary>
    public async Task<PracticeView> AdvanceAsync(string id, int days, CancellationToken ct) => await ChangeAsync(id, s =>
    {
        var dates = Dates(); var reached = new List<string>();
        for (int k = 0; k < Math.Clamp(days, 1, 21); k++)
        {
            int next = dates.IndexOf(s.Date) + 1;
            if (next <= 0 || next >= dates.Count) break;
            var before = s.Position; var met = Met(s);
            s = Value(s with { Date = dates[next], Day = s.Day + 1 });
            if (before != null && s.Position == null) break;   // venció: se frena para que se vea
            // Una regla que hoy se cumple y ayer no, o la salida planeada: se frena y decide el trader. Después de ese día se puede seguir.
            reached = Met(s).Except(met).ToList();
            bool planned = s.ExitDate is { } exit && string.CompareOrdinal(s.Date, exit) >= 0 && string.CompareOrdinal(dates[next - 1], exit) < 0;
            if (planned || reached.Count > 0) break;
        }
        return s with { Steps = Add(s, "avanza", reached.Count > 0 ? "Se frenó: " + string.Join(" ", reached) : null) };
    }, ct);

    /// <summary>
    /// Las reglas de salida de Paper que la posición cumple con el cierre de esta rueda, todas y en palabras. Se evalúan de a una para que
    /// ninguna tape a otra. Sin cotización de una pata no se pueden revisar objetivo ni stop; la fecha, sí.
    /// </summary>
    private static List<string> Met(PracticeSession s)
    {
        if (s.Position is not { CurrentDte: var current } p) return new();
        var expiration = p.Legs[0].Expiration!;
        int dte = current ?? p.EntryDte; var plan = PaperExitPlan.For(expiration, s.ExitDate, s.ExitRule);
        var all = PaperCycle.ExitsFor(p.EntryCredit, plan.Dte(expiration));
        var priced = p.UnrealizedPnl != null ? p.LastSpreadValue : null;
        var list = new List<string>();
        foreach (var rule in new[] { new DeterministicExits { StopLoss = all.StopLoss }, new DeterministicExits { TakeProfit = all.TakeProfit }, new DeterministicExits { TimeExit = all.TimeExit } })
        {
            if (rule.TimeExit == null && priced == null) continue;
            if (ShadowFillSimulator.EvaluateExits(p, rule, priced ?? 0, dte) is not { } reason) continue;
            list.Add(reason == "TIME_EXIT" ? $"{PaperCycle.ExitName(reason).TrimEnd('.')} ({plan.Why})." : PaperCycle.ExitName(reason));
        }
        return list;
    }

    public async Task<PracticeView> RevealAsync(string id, CancellationToken ct) => await ChangeAsync(id, s => s with { Revealed = true }, ct, true);

    private async Task<PracticeView> ChangeAsync(string id, Func<PracticeSession, PracticeSession> change, CancellationToken ct, bool revealing = false)
    {
        await _lock.WaitAsync(ct);
        try
        {
            var s = Load(id);
            if (s.Revealed && !revealing) throw new PracticeException("Esta práctica ya se reveló: empezá otra.");
            s = change(s);
            files.Write(SessionFile(id), s);
            return View(s, Dates());
        }
        finally { _lock.Release(); }
    }

    public PracticeView Get(string id) => View(Load(id), Dates());

    private List<PracticeStep> Add(PracticeSession s, string action, string? note, int? dte = null, int? exitDays = null) =>
        s.Steps.Append(new PracticeStep(s.Day, action, string.IsNullOrWhiteSpace(note) ? null : note.Trim()[..Math.Min(note.Trim().Length, 600)], Spot(s.Date), s.Position?.UnrealizedPnl, dte, exitDays)).ToList();

    private double? CloseDebit(PracticeSession s, ShadowPosition p) =>
        Day(s.Date).FirstOrDefault(e => e.Expiration == p.Legs[0].Expiration).Rows is { } rows ? TradeStructures.CloseDebit(p.Legs, rows) : null;

    /// <summary>Valúa la posición en la rueda actual; al vencimiento la liquida con el cierre de SPY.</summary>
    private PracticeSession Value(PracticeSession s)
    {
        if (s.Position is not { } p) return s;
        int dte = DateOnly.Parse(p.Legs[0].Expiration!, CultureInfo.InvariantCulture).DayNumber - DateOnly.Parse(s.Date, CultureInfo.InvariantCulture).DayNumber;
        if (dte <= 0)
        {
            // Si el vencimiento cayó en un feriado se usa el último cierre anterior o igual a esa fecha.
            var settle = Dates().Last(d => string.CompareOrdinal(d, p.Legs[0].Expiration!) <= 0);
            return Finish(s, OptionPayoff.Debit(p.Legs.Select(l => (l.Side, l.Type, l.Strike)), Spot(settle)), ShadowFillSimulator.ExpirationReason, null);
        }
        var debit = CloseDebit(s, p);
        return s with
        {
            Position = p with
            {
                CurrentDte = dte, LastSpreadValue = debit ?? p.LastSpreadValue, UnrealizedPnl = debit is double v ? ShadowFillSimulator.Pnl(p, v) : null,
                ValuationProblems = debit == null ? new() { "falta la cotización de una pata en esta rueda" } : null,
            },
        };
    }

    private PracticeSession Finish(PracticeSession s, double debit, string reason, string? note)
    {
        var closed = ShadowFillSimulator.Close(s.Position!, debit, reason, DateTime.UtcNow);
        var next = s with { Position = null, ExitDate = null, ExitRule = null, Closed = s.Closed.Append(closed).ToList() };
        return next with { Steps = next.Steps.Append(new PracticeStep(s.Day, reason == "MANUAL" ? "cierra" : "vence", note, Spot(s.Date), closed.RealizedPnl)).ToList() };
    }

    private static PracticePositionView P(ShadowPosition p) => new(p.Structure, p.Legs.Select(l => new StructureLeg(l.Side, l.Type == "PUT" ? "P" : "C", l.Strike)).ToList(), p.EntryCredit, p.MaxRisk,
        p.CurrentDte ?? p.EntryDte, p.Status == "CLOSED" ? p.RealizedPnl : p.UnrealizedPnl, p.ValuationProblems?.FirstOrDefault(), p.Status, p.ExitReason);

    private static PracticeView View(PracticeSession s, List<string>? dates) => new(s.Id, s.Day, s.Revealed, s.Revealed ? s.StartDate : null, s.Revealed ? s.Date : null,
        dates != null && dates.Count > 0 && s.Date == dates[^1], s.Position is { } p ? P(p) with { ExitDays = s.ExitDate is { } e ? DaysBetween(s.Date, e) : null } : null, s.Closed.Select(P).ToList(), s.Steps,
        s.Closed.Count == 0 && s.Position == null ? null : Math.Round(s.Closed.Sum(c => c.RealizedPnl ?? 0) + (s.Position?.UnrealizedPnl ?? 0), 2),
        // A cuántos días corridos cae cada rueda que viene: el calendario se conoce de antemano, y no dice qué fecha es.
        dates?.Where(d => string.CompareOrdinal(d, s.Date) > 0).Take(45).Select(d => DaysBetween(s.Date, d)).ToList());

    private static int DaysBetween(string from, string to) => DateOnly.ParseExact(to, "yyyy-MM-dd", CultureInfo.InvariantCulture).DayNumber - DateOnly.ParseExact(from, "yyyy-MM-dd", CultureInfo.InvariantCulture).DayNumber;
}
