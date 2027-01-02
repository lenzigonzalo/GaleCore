using System.Globalization;
using System.Text.Json;
using DataFeed.Application.App.Shared;
using DataFeed.Application.App.Trade;

/// <summary>
/// Banco de prueba con precios verdaderos: una cadena de SPY ya guardada y la historia diaria, copiadas en una carpeta (chain.json, daily.json, dividends.json).
/// La hora es la de la prueba. Si la prueba mueve a SPY, la volatilidad o el día, cada opción se corre por la diferencia de Black-Scholes: esos precios son inventados.
/// Cuenta cuántas cadenas se piden (<c>/prueba/lecturas</c>) y tarda lo que diga <c>DelayMs</c> en cada una.
/// </summary>
public sealed class PhotoMarket : TradeMarket
{
    private sealed record Row(string Occ, string Type, string Exp, double Strike, double? Bid, double? Ask, double? BidSize, double? AskSize, double? Iv, double? Delta, double? Gamma, double? Theta, double? Vega, double? Oi);
    private sealed record Photo(double SpotBid, double SpotAsk, string At, List<Row> Rows);
    private readonly TimeProvider _clock; private readonly double _bid, _ask; private readonly DateTime _at; private readonly Dictionary<string, List<Row>> _rows; private readonly Dictionary<string, List<DailyBar>> _raw; private readonly Dictionary<string, TradeDividendList> _dividends;
    public Knobs Set = new(); public int Chains, Reads;

    public PhotoMarket(TimeProvider clock, string folder) : base(null!, null!, null!, null!)
    {
        _clock = clock; var o = new JsonSerializerOptions(JsonSerializerDefaults.Web); T Read<T>(string f) => JsonSerializer.Deserialize<T>(File.ReadAllText(Path.Combine(folder, f)), o)!;
        var p = Read<Photo>("chain.json"); (_bid, _ask) = (p.SpotBid, p.SpotAsk); _at = DateTime.Parse(p.At, CultureInfo.InvariantCulture, DateTimeStyles.AdjustToUniversal | DateTimeStyles.AssumeUniversal);
        _rows = p.Rows.GroupBy(r => r.Exp).ToDictionary(g => g.Key, g => g.OrderBy(r => r.Strike).ToList()); _raw = Read<Dictionary<string, List<DailyBar>>>("daily.json"); _dividends = Read<Dictionary<string, TradeDividendList>>("dividends.json");
    }

    private DateTime Now => _clock.GetUtcNow().UtcDateTime;
    private double Move => 1 + Set.MovePct / 100;
    private double Spot => (_bid + _ask) / 2 * Move;
    // El mismo día no se revalúa: son los precios de la foto. Desde el siguiente, corre el tiempo.
    private bool Moved => Set.MovePct != 0 || Set.VolPoints != 0 || TodayNy(Now) != TodayNy(_at);
    private static double Years(string exp, DateTime at) => Math.Max(0, (Utc(DateOnly.Parse(exp, CultureInfo.InvariantCulture), new TimeSpan(16, 0, 0)) - at).TotalDays / 365);
    private static double N(double x) { double t = 1 / (1 + 0.2316419 * Math.Abs(x)), d = 0.3989423 * Math.Exp(-x * x / 2), p = d * t * (0.3193815 + t * (-0.3565638 + t * (1.781478 + t * (-1.821256 + t * 1.330274)))); return x > 0 ? 1 - p : p; }
    private static (double Price, double Delta) Black(string type, double s, double k, double t, double v)
    {
        bool call = type == "C"; if (t <= 0 || v <= 0) return (Math.Max(0, call ? s - k : k - s), call ? s > k ? 1 : 0 : s < k ? -1 : 0);
        double f = s * Math.Exp(0.03 * t), q = v * Math.Sqrt(t), d1 = Math.Log(f / k) / q + q / 2, z = Math.Exp(-0.03 * t);
        return (z * (call ? f * N(d1) - k * N(d1 - q) : k * N(q - d1) - f * N(-d1)), call ? N(d1) : N(d1) - 1);
    }

    private OptionRow Price(Row r)
    {
        double? bid = r.Bid, ask = r.Ask, iv = r.Iv, delta = r.Delta; if (r.Strike == Set.Missing) bid = ask = null;
        if (Moved && bid is double b && ask is double a && iv is double v)
        {
            double was = Black(r.Type, (_bid + _ask) / 2, r.Strike, Years(r.Exp, _at), v).Price, w = Math.Max(0.03, v + Set.VolPoints / 100); var now = Black(r.Type, Spot, r.Strike, Years(r.Exp, Now), w);
            double mid = Math.Max(0.01, (b + a) / 2 + now.Price - was), half = Math.Min((a - b) / 2, mid); bid = Math.Round(mid - half, 2); ask = Math.Round(mid + half, 2); iv = w; delta = now.Delta;
        }
        return new(r.Strike, r.Type, bid is double x ? Math.Round(x, 2) : null, ask is double y ? Math.Round(y, 2) : null, iv, delta, r.Gamma, r.Theta, r.Vega, null, r.Oi, null, r.Occ) { BidSize = r.BidSize, AskSize = r.AskSize, QuotedAt = Now.AddSeconds(-1 - (Set.StaleStrike == 0 || Set.StaleStrike == r.Strike ? Set.StaleSeconds : 0)) };
    }

    /// <summary>Las puntas de ahora, sin contarlo como lectura de la API.</summary>
    public List<OptionRow> Quotes(string exp) => Of(exp).Select(Price).ToList();
    private int Dte(string exp) => DateOnly.Parse(exp, CultureInfo.InvariantCulture).DayNumber - TodayNy(Now).DayNumber;
    private async Task Wait(CancellationToken ct) { if (Set.DelayMs > 0) await Task.Delay(Set.DelayMs, ct); if (Set.Down) throw new InvalidOperationException("Las cotizaciones no respondieron."); }
    private TradeChain Chain(string exp, IEnumerable<Row> rows, bool greeks)
    {
        if (Dte(exp) < 1) throw new NoExpirationException($"No existe el vencimiento {exp}.");
        var list = rows.Select(Price).Select(r => greeks ? r : r with { Iv = null, Delta = null, Gamma = null, Theta = null, Vega = null, OpenInterest = null }).ToList(); int quoted = list.Count(r => r.Quoted); var notes = new List<string>(); if (quoted < list.Count) notes.Add($"Cotizan {quoted} de {list.Count} opciones de este vencimiento.");
        return new(TradeChainMath.Summarize(exp, Dte(exp), Spot, list), Spot, Now, list, null, null, null, notes) { SpotQuote = new(Math.Round(_bid * Move, 2), Math.Round(_ask * Move, 2), 300, 400, Now.AddSeconds(-1 - (Set.StaleStrike == 0 ? Set.StaleSeconds : 0))) };
    }
    private List<Row> Of(string exp) => _rows.TryGetValue(exp, out var r) ? r : throw new NoExpirationException($"No existe el vencimiento {exp}.");
    private IEnumerable<Row> Near(string exp) => Of(exp).Where(r => Math.Abs(r.Strike / Spot - 1) <= 0.12);

    public override Task<List<(string Expiration, int Dte)>> ExpiriesAsync(CancellationToken ct) => Task.FromResult(_rows.Keys.Select(e => (e, Dte(e))).Where(e => e.Item2 >= 1).OrderBy(e => e.Item2).ToList());

    public override async Task<List<ExpirySummary>> TermAsync(double spot, CancellationToken ct)
    {
        await Wait(ct); Interlocked.Increment(ref Reads); var all = await ExpiriesAsync(ct);
        return new[] { 2, 7, 14, 21, 28, 60, 90, 120 }.Select(t => all.OrderBy(e => Math.Abs(e.Dte - t)).First().Expiration).Concat(all.Where(e => e.Dte is >= 30 and <= 45).Select(e => e.Expiration)).Distinct().OrderBy(e => e, StringComparer.Ordinal)
            .Select(e => { double k = Of(e).Select(r => r.Strike).OrderBy(x => Math.Abs(x - spot)).First(); return TradeChainMath.Summarize(e, Dte(e), spot, Of(e).Where(r => r.Strike == k).Select(Price).ToList()); }).Where(r => r.AtmIv != null).ToList();
    }

    public override async Task<TradeChain> ChainAsync(double spot, string? expiration, CancellationToken ct, bool fresh = false)
    {
        await Wait(ct); Interlocked.Increment(ref Chains); Interlocked.Increment(ref Reads);
        var exp = expiration ?? (await ExpiriesAsync(ct)).Where(e => e.Dte is >= 30 and <= 45).OrderBy(e => Math.Abs(e.Dte - 37)).FirstOrDefault().Expiration ?? throw new NoExpirationException("No hay vencimientos de 30 a 45 días.");
        return Chain(exp, Near(exp), true);
    }

    // Las lecturas de pantalla, sobre la misma foto.
    public override Task<TradeChain> ScreenChainAsync(double spot, string? expiration, CancellationToken ct) => ChainAsync(spot, expiration, ct);
    public override Task<(Dictionary<string, List<DailyBar>> Bars, DateTime At, List<string> Notes)> QuickBarsAsync(CancellationToken ct) => BarsAsync(ct);
    public override async Task<(double Spot, bool IsStale)> SpotAsync(CancellationToken ct) { await Wait(ct); return (Spot, false); }

    public override async Task<TradeChain> LegsAsync(string expiration, IEnumerable<double> strikes, CancellationToken ct)
    {
        await Wait(ct); Interlocked.Increment(ref Reads); var wanted = strikes.ToHashSet(); return Chain(expiration, Of(expiration).Where(r => wanted.Contains(r.Strike)), true);
    }

    public override async Task<Dictionary<string, TradeChain>> LegsAsync(IReadOnlyDictionary<string, IReadOnlyCollection<double>> wanted, CancellationToken ct)
    {
        await Wait(ct); Interlocked.Increment(ref Reads); return wanted.Where(w => _rows.ContainsKey(w.Key) && Dte(w.Key) >= 1).ToDictionary(w => w.Key, w => Chain(w.Key, Of(w.Key).Where(r => w.Value.Contains(r.Strike)), true));
    }

    public override async Task<SearchPhoto> PhotoAsync(IReadOnlyList<string> expirations, CancellationToken ct)
    {
        await Wait(ct); Interlocked.Increment(ref Reads); Interlocked.Add(ref Chains, expirations.Count); var missing = expirations.Where(e => !_rows.ContainsKey(e)).Select(e => $"No existe el vencimiento {e}.").ToList();
        return new(Now, expirations.Where(_rows.ContainsKey).Select(e => Chain(e, Near(e), false)).ToList(), missing);
    }

    public override Task<(Dictionary<string, List<DailyBar>> Bars, DateTime At, List<string> Notes)> BarsAsync(CancellationToken ct)
    {
        var today = TodayNy(Now); var day = today.ToString("yyyy-MM-dd"); var bars = new Dictionary<string, List<DailyBar>>(); var notes = new List<string>();
        foreach (var s in TradeUniverse.All)
        {
            if (!_raw.TryGetValue(s.Symbol, out var raw)) continue; var (clean, n) = TradeSeriesCleaner.Clean(s.Symbol, raw, s.Group == "volatilidad");
            if (s.Group != "volatilidad") { (clean, n) = TradeAdjustments.Apply(s.Symbol, clean, _dividends.GetValueOrDefault(s.Symbol), day, false); notes.AddRange(n.TakeLast(1)); }
            // Las ruedas que la prueba hace pasar repiten el último cierre; la de SPY de hoy termina en su cotización. Antes de la apertura todavía no hay vela de hoy.
            for (var d = DateOnly.Parse(clean[^1].Date).AddDays(1); d <= (Phase(Now) == "abierto" || Now.TimeOfDay >= TimeSpan.FromHours(20) ? today : today.AddDays(-1)); d = d.AddDays(1)) if (d.DayOfWeek is not (DayOfWeek.Saturday or DayOfWeek.Sunday) && NyseCalendar.Kind(d) != NyseDay.Closed) { double c = s.Symbol == TradeUniverse.Spy ? Spot : clean[^1].Close; clean.Add(new(d.ToString("yyyy-MM-dd"), c, c, c, c, clean[^1].Volume)); }
            if (s.Symbol == TradeUniverse.Spy && clean[^1] is var l && l.Date == day) clean[^1] = l with { Close = Spot, High = Math.Max(l.High, Spot), Low = Math.Min(l.Low, Spot) };
            bars[s.Symbol] = clean;
        }
        if (Set.MacroDown) foreach (var s in bars.Keys.Where(k => k != TradeUniverse.Spy).ToList()) bars.Remove(s);
        return Task.FromResult((bars, Now, notes));
    }
    public override bool ReadAfterSession(string date) => string.CompareOrdinal(date, TodayNy(Now).ToString("yyyy-MM-dd")) < 0;

    /// <summary>Fechas anotadas a mano de los calendarios oficiales; los vencimientos y feriados salen del calendario.</summary>
    public override Task<(List<TradeEvent> Events, List<string> Missing)> EventsAsync(DateOnly from, DateOnly to, bool live, CancellationToken ct)
    {
        var events = new List<TradeEvent>(); void Add(string name, string kind, DateOnly d, string? time, string source) { if (d >= from && d <= to) events.Add(new(name, kind, d.ToString("yyyy-MM-dd"), time, d.DayNumber - from.DayNumber, source)); }
        Add("Empleo", "macro", new(2027, 1, 8), "08:30", "BLS"); Add("Inflación (CPI)", "macro", new(2027, 1, 13), "08:30", "BLS"); Add("Decisión de la Fed", "fed", new(2027, 1, 27), "14:00", "Reserva Federal"); Add("Empleo", "macro", new(2027, 2, 5), "08:30", "BLS");
        for (var d = from; d <= to; d = d.AddDays(1))
        {
            if (d.DayOfWeek == DayOfWeek.Friday && d.Day is >= 15 and <= 21) Add(d.Month % 3 == 0 ? "Vencimiento trimestral" : "Vencimiento mensual", "vencimiento", d, null, "calendario"); if (d.DayOfWeek is DayOfWeek.Saturday or DayOfWeek.Sunday) continue;
            if (NyseCalendar.Kind(d) == NyseDay.Closed) Add("Mercado cerrado", "feriado", d, null, "NYSE"); else if (NyseCalendar.Kind(d) == NyseDay.EarlyClose) Add("Cierre a las 13:00 de Nueva York", "feriado", d, null, "NYSE");
        }
        var absent = new List<string> { "Balances de las gigantes: no están en este banco." };
        if (Set.MacroDown) { events.RemoveAll(e => e.Kind is "macro" or "fed"); absent.Add("Fechas de inflación y empleo: el BLS no respondió."); absent.Add("Reuniones de la Fed: la fuente no respondió."); }
        return Task.FromResult((events.OrderBy(e => e.Days).ToList(), absent));
    }
}
