using DataFeed.Application.App.Runtime;
using DataFeed.Application.App.Runtime.Contracts;
using Microsoft.Extensions.Logging;

namespace DataFeed.Application.App.Trade;

public record PaperView(PaperBook Book, List<BrokerStatus> Brokers, List<PaperEvent> Events, double Realized, string Phase, string? NextRun, object Limits,
    AccountCheck Account, PaperTicketState? TicketState, PaperOpenState? OpenState, int UnpricedCloses, string? ReadOnly, string? EntryBlocked, PaperCapabilities Capabilities, PaperProcess Process, PaperResults Results)
{
    /// <summary>Lo que se podría estar arriesgando con una orden cuyo resultado no se conoce. Null: no hay ninguna.</summary>
    public double? PossibleRiskUsd { get; init; }
    /// <summary>La orden viva: su límite, el mercado al enviarla y hasta cuándo espera. Null: no hay.</summary>
    public PaperPendingState? PendingState { get; init; }
    public PaperAccess Access { get; init; } = PaperAccess.Own;
}

/// <summary>El ciclo como proceso, para Configuración → Plataforma: encendido, última corrida y cómo terminó, próximo despertar y espacio que ocupa.</summary>
public record PaperProcess(bool Enabled, DateTime? LastRunAt, string? LastProblem, DateTime? NextWakeAt, long RecordsBytes)
{
    /// <summary>Desde que arrancó la API.</summary>
    public int Runs { get; init; }
    public int Failures { get; init; }
    public DateTime? LastOkAt { get; init; }
    public int? LastDurationMs { get; init; }
    /// <summary>El puente con IBKR, que es otro proceso.</summary>
    public BrokerStatus? Bridge { get; init; }
}

/// <summary>
/// El ciclo automático en paper (WS-0157): mirar, decidir, controlar, ejecutar, seguir y cerrar. Cada paso queda en la bitácora, también
/// cuando no opera. No conoce cuentas reales: sólo habla con un <see cref="IPaperBroker"/>.
/// </summary>
public class PaperCycle(TradeStateService states, TradeMarket market, TradeFiles files, IEnumerable<IPaperBroker> brokers, ILogger<PaperCycle> logger, TimeProvider? clock = null) : IDisposable
{
    private DateTime Now => (clock ?? TimeProvider.System).GetUtcNow().UtcDateTime;
    /// <summary>Se avisa cada vez que cambia el libro: el reloj recalcula cuándo despertar.</summary>
    public SemaphoreSlim Changed { get; } = new(0, 1);
    /// <summary>Lo mismo para los avisos, que no pueden consumir el semáforo del reloj.</summary>
    public event Action? Saved;
    /// <summary>El libro, sólo si lo maneja esta API. Para los avisos: no lee la cuenta ni cambia nada.</summary>
    public PaperBook? Owned => files.Root != null && Owns() ? Book() : null;

    private const int MaxMarks = 400;
    private readonly SemaphoreSlim _lock = new(1, 1);
    private PaperBook? _book;

    private string? BookFile => files.Folder("paper") is { } d ? Path.Combine(d, "book.json") : null;
    private string? JournalFile => files.Folder("paper") is { } d ? Path.Combine(d, "journal.jsonl") : null;

    private FileStream? _owner;
    private readonly object _ownerLock = new();
    private const string NotOwner = "Otra API de GaleCore está manejando el libro paper: ésta sólo lo muestra.";

    /// <summary>Una sola API escribe el libro y habla con la cuenta. El archivo queda tomado mientras el proceso vive; si se cae, se libera solo.</summary>
    private bool Owns()
    {
        lock (_ownerLock)
        {
            if (_owner != null) return true;
            if (files.Folder("paper") is not { } d) return false;
            try { _owner = new FileStream(Path.Combine(d, "writer.lock"), FileMode.OpenOrCreate, FileAccess.ReadWrite, FileShare.None); return true; }
            catch (IOException) { return false; }
        }
    }
    public void Dispose() { _watch?.Dispose(); _owner?.Dispose(); GC.SuppressFinalize(this); }

    private PaperBook Read()
    {
        // Un libro ilegible no es un libro vacío: arrancar de cero perdería una orden o una posición.
        try { return BookFile is { } f ? files.Read<PaperBook>(f) ?? new() : new(); }
        catch (System.Text.Json.JsonException) { throw new PracticeException("El libro paper no se puede leer: no se opera. Hay una copia anterior en book.json.bak."); }
    }
    private PaperBook Book() => Owns() ? _book ??= Read() : Read();
    /// <summary>Primero se registra la transición y después se guarda el libro. Si no se puede registrar, no cambia nada.</summary>
    private void Save(PaperBook b)
    {
        if (!Owns()) throw new PracticeException(NotOwner);
        var file = BookFile ?? throw new InvalidOperationException("Sin carpeta de datos.");
        // Lo que se dijo de una orden sin ejecutar deja de valer si la posición se abrió o se cerró por otro camino.
        if (b.LastUnfilled is { } u && (u.Kind == "open") == (b.Open != null)) b = b with { LastUnfilled = null };
        var changes = Transitions(Book(), b);
        if (changes.Count > 0) b = b with { Seq = Book().Seq + 1 };
        if (changes.Count > 0 && !files.AppendArchiving(Path.Combine(Path.GetDirectoryName(file)!, "transitions.jsonl"), new PaperTransition(b.Seq, Now, Who, changes), Now)) throw new InvalidOperationException("El registro de transiciones no admite más: no se opera.");
        if (File.Exists(file)) File.Copy(file, file + ".bak", true);
        files.Write(file, b); _book = b; _seen = null;
        Nudge(); Saved?.Invoke();
    }

    public static List<string> Transitions(PaperBook a, PaperBook b)
    {
        var x = new List<string>();
        void On(string name, string? from, string? to) { if (from != to) x.Add($"{name}: {from ?? "—"} → {to ?? "—"}"); }
        On("dueño", a.Owner, b.Owner); On("ciclo", a.Enabled ? "encendido" : "apagado", b.Enabled ? "encendido" : "apagado"); On("destino", a.Broker, b.Broker);
        string? T(PaperTicket? t) => t == null ? null : $"{t.Kind} {t.Id[..Math.Min(8, t.Id.Length)]} límite {t.Structure.Credit:0.00}";
        On("preparada", T(a.Ticket), T(b.Ticket));
        On("orden", a.Pending is { } p ? $"{p.Kind} {p.Ref} {p.State} límite {p.Structure.Credit:0.00}" : null, b.Pending is { } q ? $"{q.Kind} {q.Ref} {q.State} límite {q.Structure.Credit:0.00}" : null);
        On("posición", a.Open?.Position.PositionId, b.Open?.Position.PositionId); if (a.Open != null && b.Open != null) On("entrada", $"{a.Open.Position.EntryCredit:0.00##}", $"{b.Open.Position.EntryCredit:0.00##}"); On("cuenta", a.AccountState, b.AccountState); On("bloqueo", a.Blocked?.State, b.Blocked?.State); On("liquidación", a.Open?.Settlement?.Reason, b.Open?.Settlement?.Reason);
        foreach (var c in b.Closed)
        {
            var was = a.Closed.FirstOrDefault(o => o.Position.PositionId == c.Position.PositionId);
            if (was == null || was.Position.RealizedPnl != c.Position.RealizedPnl) x.Add($"cerrada: {c.Position.PositionId} {c.Position.ExitReason} resultado {(c.Position.RealizedPnl is double v ? v.ToString("0.00") : "sin informar")}");
        }
        return x;
    }
    /// <summary>La primera operación del destino actual: un mandato que se guarda por primera vez cuenta lo que ya está en el libro, si es de esa persona.</summary>
    public DateTime? FirstEntryAt(Guid user) { if (files.Root == null || Denied(user) != null) return null; var b = Book(); return b.Closed.Append(b.Open).Where(p => p?.Broker == b.Broker).Min(p => (DateTime?)p!.Position.EntryAt); }

    // ── Dueño ──

    private const string Confirmed = "Confirmada por el trader", Sending = "Enviando la orden";
    private (IReadOnlyCollection<Guid> Known, bool Unnamed)? _confirmed;
    /// <summary>Quiénes confirmaron, según la bitácora. Se lee una vez: sin dueño nadie puede confirmar, y con dueño sólo confirma él.</summary>
    private (IReadOnlyCollection<Guid> Known, bool Unnamed) ConfirmedBy()
    {
        if (_confirmed is { } was) return was;
        var known = new HashSet<Guid>(); bool unnamed = false;
        foreach (var line in JournalFile is { } f ? files.Find(f, Confirmed, Sending) : new())
        {
            var e = ReadEvent(line); bool cut = e.RunId == "", sent = e.Title.StartsWith(Sending); if (!cut && !sent && e.Title != Confirmed) continue;   // el texto estaba en otro lado
            // El simulado envía solo, sin una persona: eso no dice de quién es. Una confirmación sin nombre, o un renglón cortado, tampoco se puede dar por propia.
            if (Guid.TryParse(e.Actor, out var who)) known.Add(who); else if (!sent) unnamed = true;
        }
        _confirmed = (known, unnamed); return _confirmed.Value;
    }

    public PaperOwner Owner
    {
        get
        {
            var b = Book(); var (known, unnamed) = ConfirmedBy();
            return PaperOwner.Of(files.PaperOwner, b.Owner, known, unnamed, b.Open != null || b.Pending != null || b.Closed.Count > 0 || b.EntryDates.Count > 0);
        }
    }

    /// <summary>Por qué esa persona no puede ver ni operar el libro; null si es suyo. Lo pregunta cada ruta de la API: el ciclo no lo necesita para seguir la posición.</summary>
    public PaperAccess Access(Guid? user) => Owner.For(user, Book() is { Open: not null } or { Pending: not null });
    public string? Denied(Guid? user) => Access(user).Denied;

    /// <summary>Deja escrito el dueño, con una copia del libro anterior al lado. Sólo cambia ese dato; una versión anterior de GaleCore lo ignora.</summary>
    private void WriteOwner(string run)
    {
        if (Owner is not { UserId: Guid id } o || Book().Owner == id.ToString()) return;
        if (BookFile is { } f && File.Exists(f)) File.Copy(f, Path.Combine(Path.GetDirectoryName(f)!, $"book-antes-del-dueno-{Now:yyyyMMddHHmmssfff}.json"));
        Save(Book() with { Owner = id.ToString() });
        Log(run, "Control", "ok", "El libro tiene dueño", o.Source == "bitacora" ? "Es quien confirmó sus órdenes." : "Lo dice la configuración de esta PC.");
    }

    /// <summary>Un libro vacío del mismo destino: lo que ve quien todavía no conectó su cuenta.</summary>
    private PaperBook Nothing() => new() { Broker = Book().Broker };

    /// <summary>El libro para quien pregunta. Quien no es el dueño recibe la mesa sin cuenta: ni posiciones, ni órdenes, ni importes, ni bitácora.</summary>
    public async Task<PaperView> ViewAsync(Guid? user, CancellationToken ct)
    {
        var access = Access(user); if (access.Denied is not { } no) return await ViewAsync(ct);
        var b = Nothing(); var can = new PaperCan(false, no); var results = PaperAccount.Results(b, Now);
        return new(b, new(), new(), 0, TradeMarket.Phase(Now), null, Limits, new("no_aplica", no, Now), null, null, 0, null, no, new(can, can, can, can, can), new(false, null, null, null, 0), results) { Access = access };
    }
    public bool Enabled => files.Root != null && Owns() && Book().Enabled;
    public bool HasWork => files.Root != null && Owns() && (Book().Open != null || Book().Pending != null);
    public bool HasPending => files.Root != null && Owns() && Book().Pending != null;

    private FileSystemWatcher? _watch;
    /// <summary>
    /// Si otra API maneja el libro, Windows avisa cuando cambia: no hay reloj que lo mire. Con una posición o una orden, ésta despierta con el horario del
    /// libro y toma la posta si la dueña se cayó.
    /// </summary>
    private void Watch()
    {
        if (_watch != null || files.Folder("paper") is not { } d) return;
        var w = new FileSystemWatcher(d, "book.json") { NotifyFilter = NotifyFilters.FileName | NotifyFilters.LastWrite };
        w.Changed += (_, _) => Nudge(); w.Created += (_, _) => Nudge(); w.Renamed += (_, _) => Nudge();
        w.Error += (_, _) => { w.Dispose(); _watch = null; Nudge(); };
        w.EnableRaisingEvents = true; _watch = w;   // recién ahora: si no se pudo activar, se vuelve a intentar
    }
    private void Nudge() { if (Changed.CurrentCount == 0) try { Changed.Release(); } catch (SemaphoreFullException) { } }

    /// <summary>Cuándo toca la próxima corrida; null si no hay nada que esperar.</summary>
    public DateTime? NextWake(DateTime lastRun)
    {
        if (files.Root == null) return null;
        if (!Owns()) Watch();   // antes de leer el libro, para no perder un cambio entre medio
        return NextWake(Book(), Now, lastRun);
    }

    /// <summary>
    /// Orden viva: cada 2 segundos el primer minuto, cada 10 hasta los cinco y después cada minuto con la bolsa abierta; cada cinco durante la hora posterior al
    /// cierre y después en la próxima apertura. Son lecturas del puente, no de IBKR. Posición: apenas se abre y después cada cinco minutos con la bolsa abierta.
    /// Comisión que falta u orden recién terminada: cada 10 segundos por unos minutos. Sin nada de eso no despierta.
    /// </summary>
    public static DateTime? NextWake(PaperBook b, DateTime now, DateTime lastRun)
    {
        bool open = TradeMarket.Phase(now) == "abierto"; var today = TradeMarket.TodayNy(now); DateTime? due = null;
        TimeSpan gap = TimeSpan.FromMinutes(1), quick = TimeSpan.FromSeconds(10);
        void Soon(TimeSpan every, DateTime? at = null) { var t = at ?? lastRun + every; if (due == null || t < due) due = t; if (every < gap) gap = every; }
        if (b.Pending is { } order)
        {
            var age = now - order.SentAt;
            if (age >= TimeSpan.Zero && age < TimeSpan.FromMinutes(5)) Soon(age < TimeSpan.FromMinutes(1) ? TimeSpan.FromSeconds(2) : quick);
            else due = open ? lastRun.AddMinutes(1) : TradeMarket.Phase(now) == "después" && now < TradeMarket.Utc(today, TradeMarket.CloseNy(today)).AddHours(1) ? lastRun.AddMinutes(5) : TradeMarket.NextOpen(now);
        }
        else if (b.Open?.Settlement is { State: SettlementHold.Pending } hold) due = hold.NextCheckAt is not { } check ? null : open ? check : TradeMarket.NextOpen(now) is { } reopen && reopen > check ? reopen : check;
        else if (b.Open != null) { due = open ? (b.LastRunAt is DateTime m && m < lastRun && lastRun - m < TimeSpan.FromMinutes(5) ? m : lastRun).AddMinutes(5) : TradeMarket.NextOpen(now); if (open && b.Open.Position is { LastValuedAt: null, ValuationProblems: null }) Soon(quick); if (open && b.Open.Stop?.Waiting(now) == true) Soon(StopCheck.Again); }
        // Lo que no se pudo saber en los primeros minutos sigue cada cinco con la bolsa abierta y la hora posterior; después, en la próxima apertura.
        bool late = open || TradeMarket.Phase(now) == "después" && now < TradeMarket.Utc(today, TradeMarket.CloseNy(today)).AddHours(1);
        void Later() { if (late) Soon(TimeSpan.FromMinutes(5)); else if (TradeMarket.NextOpen(now) is { } next) Soon(gap, next); }
        foreach (var w in b.Watched) if (now < w.Until) Soon(quick); else Later();
        foreach (var (_, reviewAt) in Recent(b).SelectMany(p => PaperExecutions.ToReview(p, now))) if (ReviewWake(reviewAt, now, lastRun) is { } again) Soon(gap, again);
        foreach (var p in Unpaid(b, now)) if (now - PaperExecutions.Missing(p, now)!.SentAt < TimeSpan.FromMinutes(15)) Soon(quick); else Later();
        if (due is not DateTime at) return null;
        var floor = lastRun + gap;
        return new[] { at, floor, now }.Max();
    }

    /// <summary>
    /// Cuándo intentar el repaso: a su hora y a los 5, 15 y 45 minutos; si IBKR sigue sin contestar, una vez por hora con la bolsa abierta. Cualquier otro
    /// despertar también lo intenta.
    /// </summary>
    private static DateTime? ReviewWake(DateTime due, DateTime now, DateTime lastRun)
    {
        foreach (int minutes in new[] { 0, 5, 15, 45 }) if (due.AddMinutes(minutes) > lastRun) return due.AddMinutes(minutes);
        return TradeMarket.Phase(now) == "abierto" ? lastRun.AddHours(1) : TradeMarket.NextOpen(now);
    }

    private static IEnumerable<PaperPosition> Recent(PaperBook b) => b.Open is { } o ? b.Closed.TakeLast(5).Append(o) : b.Closed.TakeLast(5);
    /// <summary>Operaciones de IBKR a las que les falta la comisión real y todavía se puede pedir, aunque ahora el destino elegido sea otro.</summary>
    private static IEnumerable<PaperPosition> Unpaid(PaperBook b, DateTime now) => Recent(b).Where(p => PaperExecutions.Missing(p, now) != null);

    /// <summary>Lo que se podría estar arriesgando sin saberlo: una apertura sin resultado, o una que quedó en duda.</summary>
    public static double? PossibleRisk(PaperBook b)
    {
        var orders = new[] { b.Pending, b.Blocked?.Order }.OfType<PaperOrder>().DistinctBy(o => o.Ref).Where(o => o.Kind == "open" && b.Open?.OrderRef != o.Ref && b.Closed.All(c => c.OrderRef != o.Ref)).ToList();
        return orders.Count == 0 ? null : Math.Round(orders.Sum(o => o.Structure.MaxLoss + o.Structure.Costs), 2);
    }

    /// <summary>
    /// Agrega un renglón al registro de datos. Un registro no puede impedir abrir, seguir ni cerrar: cualquier falla se avisa y se sigue.
    /// </summary>
    private void Record(Func<PaperEvidence> make)
    {
        try
        {
            var row = Linked(make() with { V = 2, Actor = Who });
            if (files.Folder("paper") is not { } d || !files.AppendArchiving(Path.Combine(d, "evidence.jsonl"), row, Now)) logger.LogWarning("Ciclo paper: sin lugar para la evidencia de {Moment}", row.Moment);
        }
        catch (Exception ex) { logger.LogWarning(ex, "Ciclo paper: evidencia sin guardar"); }
    }

    /// <summary>Completa fechas, señales de salida y vínculos con lo que hay en el libro. No inventa lo que falta.</summary>
    private PaperEvidence Linked(PaperEvidence e)
    {
        var b = Book(); var p = b.Open?.Position.PositionId == e.PositionId ? b.Open : b.Closed.FirstOrDefault(c => c.Position.PositionId == e.PositionId);
        var thesis = p?.Thesis ?? (b.Ticket is { } t && t.Id == e.TicketId ? t.Thesis : null) ?? (b.Pending is { } o && o.Ref == e.OrderRef ? o.Thesis : null);
        var plan = e.Expiration == "" ? null : PaperExitPlan.For(e.Expiration, thesis?.ExitOn, thesis?.Exit); bool closed = p?.Position.Status == "CLOSED"; bool watched = e.Moment is "abrir" or "seguimiento" or "evaluar salida";
        return e with
        {
            Dates = plan == null ? null : new(plan.Chosen, plan.RuleDate, plan.Rule, plan.RuleVersion, plan.Effective, plan.ByTrader ? "elegida" : "metodologia", closed && p!.Exit is { } x ? PaperExecutions.Valid(x).Select(f => f.ExecutedAt).Max() : null),
            // Vencer o cerrarla desde TWS no es cumplir una regla de salida, y vencer tampoco es ejecutar.
            Signals = e.Kind != "close" ? null : new(null, null, e.Reason is not (null or "MANUAL" or "EXTERNAL" or ShadowFillSimulator.ExpirationReason) ? true : watched && e.Pnl != null ? false : null, e.Reason, closed && e.Reason != ShadowFillSimulator.ExpirationReason),
            Links = new() { ThesisId = thesis?.ThesisId, OrderRef = e.OrderRef, PositionId = e.PositionId, ResultId = closed && p!.Position.RealizedPnl != null ? e.PositionId : null, Methodology = "paper", MethodologyVersion = PaperLimits.ExitRuleVersion },
        };
    }

    /// <summary>Qué cotizaba cada pata. <paramref name="legs"/> con el lado de la posición abierta; los importes, en signo de crédito de la orden.</summary>
    private PaperEvidence Photo(string moment, string kind, string structure, string expiration, IEnumerable<(string Side, string Type, double Strike)> legs, TradeChain chain, double? net, double? mid)
    {
        var all = legs.ToList(); var quotes = Of(all); var other = all.Select(l => (Side: "", Type: l.Type.StartsWith('P') ? "CALL" : "PUT", l.Strike)).Where(o => quotes.All(q => q.Type != o.Type || q.Strike != o.Strike)).Distinct();
        List<PaperQuote> Of(IEnumerable<(string, string, double)> rows) => PaperExecutions.Quotes(rows, chain.Rows).Select(q => q with { Expiration = expiration }).ToList();
        return new(Now, moment, null, null, structure, expiration, chain.SpotIsClose ? null : chain.Spot, chain.AsOf, net, mid, null, quotes)
        {
            Kind = kind, Broker = Book().Broker, Dte = chain.Expiry.Dte, Spy = chain.SpotQuote, Source = "tastytrade/dxlink", Quality = PaperExecutions.Quality(quotes, chain),
            Pairs = Of(other).Where(q => q.Bid != null || q.Ask != null || q.Iv != null).ToList(),
        };
    }

    /// <summary>La foto de una orden al prepararla o al enviarla. El límite es el de la orden; el natural y el medio, los de esta lectura.</summary>
    private void Record(string moment, string kind, StructureView v, TradeChain chain, PaperPosition? open, string? ticket, string? reference, string? reason) => Record(() =>
    {
        var legs = (open?.Position.Legs.Select(l => (l.Side, l.Type, l.Strike)) ?? v.Legs.Select(l => (l.Side, l.Type, l.Strike))).ToList(); var held = legs.Select(l => new ShadowLeg { Side = l.Side, Type = l.Type, Strike = l.Strike }).ToList();
        double sign = open == null ? 1 : -1; double? natural = open == null ? OpenCredit(held, chain.Rows) : TradeStructures.CloseDebit(held, chain.Rows);
        return Photo(moment, kind, v.Structure, v.Expiration, legs, chain, natural * sign, TradeStructures.CloseMid(held, chain.Rows) * sign) with { PositionId = open?.Position.PositionId, OrderRef = reference, TicketId = ticket, Limit = v.Credit, LimitChosen = v.LimitChosen, Reason = reason };
    });

    /// <summary>Lo que se cobraría por abrir ahora: vender al bid y comprar al ask. Null si falta una punta.</summary>
    private static double? OpenCredit(List<ShadowLeg> legs, IReadOnlyList<OptionRow> rows) => -TradeStructures.CloseDebit(legs.Select(l => l with { Side = l.Side == "SELL" ? "BUY" : "SELL" }), rows);

    /// <summary>El final de una operación que no cerró una orden de GaleCore. Sólo lo que se sabe: sin precios de mercado y con motivo si falta el resultado.</summary>
    private void Result(PaperPosition p, string origin) => Record(() =>
    {
        var x = p.Position; var missing = new List<string> { "precios: no se leyeron, no la cerró una orden de GaleCore" }; if (x.RealizedPnl == null) missing.Add("resultado: falta cargar el que figura en TWS");
        return new PaperEvidence(Now, "resultado", x.PositionId, p.Exit?.Ref, x.Structure, x.Legs[0].Expiration ?? "", null, null, null, null, x.ExitReason, new())
            { Kind = "close", Broker = p.Broker, Pnl = x.RealizedPnl, Outcome = new(x.RealizedPnl == null ? "sin_resultado" : origin, x.ExitDebit, x.RealizedPnl), Quality = new("sin_lectura", missing, null) };
    });

    /// <summary>Una ejecución o sus costos. No vuelve a leer precios: lo que cotizaba al enviarla está en el renglón de su envío.</summary>
    private void Record(string moment, PaperPosition p, PaperExecution e, bool closing, double? net = null) => Record(() =>
        new PaperEvidence(Now, moment, p.Position.PositionId, e.Ref, p.Position.Structure, p.Position.Legs[0].Expiration ?? "", null, null, null, null, closing ? p.Position.ExitReason : null, new())
        {
            Kind = closing ? "close" : "open", Broker = p.Broker, Limit = e.LimitCredit, Execution = PaperExecutions.Executed(e, p.Position.Legs, closing, net, Now),
            Quality = new("sin_lectura", new() { "precios: no se vuelven a leer al ejecutar; están en el envío de la misma orden" }, null),
        });

    private void Log(string run, string step, string outcome, string title, string? detail = null, List<PaperCheck>? checks = null, string? position = null)
    {
        // Sin bitácora no hay ciclo: si no se puede escribir se corta antes de operar.
        if (JournalFile is not { } f || !files.AppendArchiving(f, new PaperEvent(Now, run, step, outcome, title, detail, checks, position, Who), Now))
            throw new InvalidOperationException("La bitácora no admite más registros.");
    }

    public List<PaperEvent> Events(int take = 120) => JournalFile is { } f ? files.Tail(f, take).Select(ReadEvent).Reverse().ToList() : new();

    /// <summary>Una línea cortada por un apagón se muestra como tal; no puede tapar el resto.</summary>
    private static PaperEvent ReadEvent(string line)
    {
        try { return System.Text.Json.JsonSerializer.Deserialize<PaperEvent>(line, TradeFiles.Json)!; }
        catch (System.Text.Json.JsonException) { return new PaperEvent(DateTime.UnixEpoch, "", "Bitácora", "error", "Un renglón no se puede leer", "Quedó cortado al escribirse. El resto está completo."); }
    }

    private const string PricesDown = "No llegan precios de mercado.";
    private DateTime? _pricesFailedAt;
    /// <summary>Los precios fallan aparte de IBKR: se recuerda dos minutos para no ofrecer abrir o cerrar algo que no va a salir.</summary>
    private async Task<T> PricesAsync<T>(Func<Task<T>> read)
    {
        try { var x = await read(); _pricesFailedAt = null; return x; }
        catch (Exception ex) when (ex is not (OperationCanceledException or NoExpirationException)) { _pricesFailedAt = Now; throw; }
    }

    private PaperProcess Process(PaperBook b, List<PaperEvent> events)
    {
        long bytes = files.Folder("paper") is { } d ? Size(new DirectoryInfo(d).EnumerateFiles()) : 0;
        return new(b.Enabled, b.LastRunAt, events.FirstOrDefault() is { Outcome: "error" } e ? e.Detail : null, files.Root == null ? null : NextWake(b.LastRunAt ?? DateTime.MinValue), bytes) { Runs = _runs, Failures = _failures, LastOkAt = _lastOkAt, LastDurationMs = _lastMs };
    }

    /// <summary>Cuánto ocupan. Es informativo: un archivo de paso no cuenta y uno que desaparece entre listarlo y medirlo no puede tirar abajo la vista.</summary>
    public static long Size(IEnumerable<FileInfo> rows)
    {
        long bytes = 0;
        foreach (var f in rows.Where(f => f.Extension != ".tmp")) try { bytes += f.Length; } catch (IOException) { }
        return bytes;
    }
    private int _runs, _failures; private int? _lastMs; private DateTime? _lastOkAt;

    /// <summary>Estado del proceso para Plataforma: no lee la cuenta ni las órdenes de IBKR.</summary>
    public async Task<PaperProcess> ProcessAsync(Guid? user, CancellationToken ct)
    {
        var p = await ProcessAsync(ct); if (Denied(user) == null) return p;
        // Que el proceso anda le importa a cualquiera; lo que dice de la posición o de la cuenta, sólo al dueño.
        return p with { LastProblem = p.LastProblem == null ? null : "Terminó con un problema: el detalle lo ve el dueño del libro.", NextWakeAt = null, RecordsBytes = 0, Bridge = null };
    }

    public async Task<PaperProcess> ProcessAsync(CancellationToken ct)
    {
        var b = Book(); BrokerStatus? bridge = null;
        if (brokers.FirstOrDefault(x => x.NeedsConfirmation) is { } x) bridge = await StatusAsync(x, ct);
        return Process(b, Events()) with { Bridge = bridge };
    }

    private readonly System.Collections.Concurrent.ConcurrentDictionary<string, DateTime> _readyAt = new();
    /// <summary>El estado del destino con la última vez que contestó conectado: un corte tiene que decir desde cuándo.</summary>
    private async Task<BrokerStatus> StatusAsync(IPaperBroker x, CancellationToken ct)
    {
        var s = await x.StatusAsync(ct); if (s.Ready) _readyAt[x.BrokerId] = Now;
        return s with { LastReadyAt = _readyAt.TryGetValue(x.BrokerId, out var at) ? at : null };
    }

    /// <summary>El libro y la cuenta de esa persona, sólo para leer; vacío si no son suyos.</summary>
    public async Task<(PaperBook Book, AccountCheck Account, BrokerAccount? Broker)> LedgerAsync(Guid? user, CancellationToken ct) =>
        Denied(user) is { } no ? (Nothing(), new("no_aplica", no, Now), null) : await LedgerAsync(ct);

    /// <summary>El libro y cómo está contra la cuenta, sólo para leer. No concilia ni cambia nada.</summary>
    public async Task<(PaperBook Book, AccountCheck Account, BrokerAccount? Broker)> LedgerAsync(CancellationToken ct)
    {
        var b = Book(); var account = await Broker(b).AccountAsync(ct);
        return (b, PaperAccount.Compare(b, account, Now), account);
    }

    /// <summary>Si el destino elegido está listo, sólo para leer.</summary>
    public Task<BrokerStatus> BrokerAsync(CancellationToken ct) => StatusAsync(Broker(Book()), ct);

    /// <summary>Por qué hoy no se podría abrir esta estructura, con los mismos controles que una orden; null si pasan. El precio se vuelve a leer al prepararla.</summary>
    public async Task<string?> EntryProblemAsync(Guid? user, StructureView v, TradeChain chain, CancellationToken ct)
    {
        if (Denied(user) is { } no) return no;
        if (files.Root != null && !Owns()) return NotOwner;
        var b = Book(); var bad = Risk(v, chain, b, await StatusAsync(Broker(b), ct), Now).FirstOrDefault(c => !c.Ok && c.Name != PaperAccount.PriceCheck);
        if (bad == null && PaperAccount.Compare(b, await Broker(b).AccountAsync(ct), Now) is { Ok: false } off) return off.Detail;
        return bad == null ? null : $"{bad.Name}: {bad.Detail}.";
    }

    private (DateTime At, string Broker, BrokerAccount? Account)? _seen;
    /// <summary>La cuenta para mostrar: se reusa unos segundos si el libro no cambió. Los controles de una orden la leen siempre de nuevo.</summary>
    private async Task<BrokerAccount?> SeenAccountAsync(PaperBook b, bool ready, CancellationToken ct)
    {
        var now = Now;
        if (ready && _seen is { } s && s.Broker == b.Broker && now >= s.At && now - s.At < TimeSpan.FromSeconds(8)) return s.Account;
        var account = await Broker(b).AccountAsync(ct);
        if (account is { Known: true } && ReferenceEquals(b, _book)) _seen = (now, b.Broker, account);
        return account;
    }

    public async Task<PaperView> ViewAsync(CancellationToken ct)
    {
        var b = Book(); var status = new List<BrokerStatus>();
        foreach (var x in brokers) status.Add(await StatusAsync(x, ct));
        var now = Now; var phase = TradeMarket.Phase(now);
        var active = status.First(x => x.Id == b.Broker);
        var account = PaperAccount.Compare(b, await SeenAccountAsync(b, active.Ready, ct), now);
        string? noPrices = _pricesFailedAt is DateTime failed && now - failed < TimeSpan.FromMinutes(2) ? PricesDown : null; var events = Events();
        string? readOnly = files.Root != null && !Owns() ? NotOwner : null;
        string? entry = readOnly ?? b.Blocked?.Detail ?? SettlementPending(b) ?? (Unpriced(b) > 0 ? "Hay un cierre sin precio cargado." : !active.Ready ? $"{active.Name}: {active.Detail}." : !account.Ok ? account.Detail : b.Pending != null ? "Hay una orden en curso." : b.Open != null ? "Ya hay una posición abierta." : noPrices);
        if (b.Ticket is { } ticket) b = b with { Ticket = PaperAccount.AsOf(ticket, now) };
        var openState = b.Open is { } o ? PaperAccount.OpenState(o, b, active, account, phase, now, noPrices) : null;
        var results = PaperAccount.Results(b, now);
        return new(b, status, events.Select(e => e with { Actor = Named(e.Actor) }).ToList(), results.RealizedUsd, phase, null,
            Limits,
            account, b.Ticket is { } t ? PaperAccount.TicketState(t, b, active, account, phase, now) : null, openState,
            Unpriced(b), readOnly, entry, PaperAccount.Capabilities(b, active, account, openState, entry, phase, readOnly), Process(b, events), results) { PossibleRiskUsd = PossibleRisk(b), PendingState = Waiting(b.Pending) };
    }

    private static readonly object Limits = new { PaperLimits.MaxLossUsd, PaperLimits.MaxOpen, PaperLimits.EntriesPerDay, PaperLimits.MonthlyLossUsd, PaperLimits.ExitDte, PaperLimits.TakeProfitPct, PaperLimits.StopLossPct, PaperLimits.DebitStopPct };

    private static PaperPendingState? Waiting(PaperOrder? o) => o == null ? null : new(o.Ref, o.Kind, o.State, o.Structure.Credit, o.Structure.NaturalCredit, o.Structure.NaturalCredit == null ? null : o.Structure.MidCredit, o.Structure.LimitChosen,
        o.SentAt, o.State == "partial" ? null : o.SentAt + OrderLife, o.CancelAskedAt, o.CancelAskedAt != null ? "Se pidió cancelarla; todavía puede ejecutarse." : o.State == "partial" ? "Se ejecutó una parte: resolvela en TWS."
        : $"Espera {PaperLimit.Say(o.Structure.Credit)} o mejor. Si no se ejecuta en {OrderLife.TotalMinutes:0} minutos se pide cancelarla; el límite no se cambia ni se reenvía.");

    /// <summary>Una orden que terminó sin ejecutarse, para que se vea qué pasó y cómo quedó la posición.</summary>
    private PaperUnfilled Unfilled(PaperOrder o, OrderResult r, bool local)
    {
        string reason = r.Doubt != null ? "a_comprobar" : r.State == "rejected" ? "rechazada" : local ? "limite_no_alcanzado" : o.CancelAskedAt is not DateTime asked ? "terminada_sin_ejecutar" : asked - o.SentAt > OrderLife ? "sin_ejecutar_a_tiempo" : "cancelada_por_el_trader";
        string why = reason switch { "a_comprobar" => "No se pudo comprobar si se ejecutó: miralo en TWS.", "rechazada" => "Rechazada" + (r.Message == null ? "." : $": {r.Message}."), "limite_no_alcanzado" => r.Message!, "terminada_sin_ejecutar" => "Terminó sin ejecutarse" + (r.Message == null ? "." : $": {r.Message}."),
            "sin_ejecutar_a_tiempo" => $"No se ejecutó en {OrderLife.TotalMinutes:0} minutos y se canceló.", _ => "La cancelaste sin que se ejecutara." };
        string left = reason == "a_comprobar" ? "" : (o.Kind == "open" ? " No se abrió nada." : " La posición sigue abierta.") + " GaleCore no la reenvía.";
        return new(o.Ref, o.Kind, reason, o.Structure.Credit, o.Structure.NaturalCredit, o.Structure.NaturalCredit == null ? null : o.Structure.MidCredit, o.SentAt, Now, why + left);
    }

    /// <summary>Mientras haya una liquidación sin verificar no entra nada nuevo: no se sabe cuánto se ganó o perdió.</summary>
    private static string? SettlementPending(PaperBook b) => b.Open?.Settlement is { State: SettlementHold.Pending } h ? "Liquidación pendiente de verificación. " + h.Detail
        : b.Closed.FirstOrDefault(c => c.Position.RealizedPnl == null && c.Settlement?.State == SettlementHold.PendingBroker)?.Settlement!.Detail;

    private static int Unpriced(PaperBook b) => b.Closed.Count(c => c.Position.RealizedPnl == null);

    /// <summary>No se abre nada en la última media hora: hace falta margen para que la orden se resuelva.</summary>
    private static TimeSpan LastEntry(DateTime utc) => TradeMarket.CloseNy(TradeMarket.TodayNy(utc)) - TimeSpan.FromMinutes(30);

    public Task SwitchAsync(bool enabled, string? broker, CancellationToken ct) => ActAsync("Interruptor", async () =>
    {
        var b = Book(); var target = broker ?? b.Broker;
        if (brokers.All(x => x.BrokerId != target)) throw new PracticeException("Ese destino no existe.");
        if (target != b.Broker && (b.Open != null || b.Pending != null || b.Ticket is { } live && Now < live.ExpiresAt)) throw new PracticeException("Hay una posición, una orden viva o una preparada: se cambia de destino cuando cierre.");
        if (target != b.Broker && b.Blocked != null) throw new PracticeException("Hay una inconsistencia sin revisar en este destino: resolvela antes de cambiar. " + b.Blocked.Detail);
        if (target != b.Broker && b.Watched.Count > 0) throw new PracticeException("La última orden terminó recién y se comprueba que no se haya ejecutado: esperá unos minutos.");
        if (enabled == b.Enabled && target == b.Broker) return;
        Log(NewRun(), "Control", "ok", enabled ? "Ciclo encendido" : "Ciclo apagado", $"Destino: {target}. {(enabled ? "" : "No abre nada nuevo; una posición abierta se sigue y se cierra igual.")}".Trim());
        Save(b with { Enabled = enabled, Broker = target, Ticket = target == b.Broker ? b.Ticket : null, AccountState = target == b.Broker ? b.AccountState : null, LastUnfilled = target == b.Broker ? b.LastUnfilled : null, EnabledAt = enabled ? Now : null });
    }, ct);

    private static readonly AsyncLocal<string?> _actor = new();
    /// <summary>Quién pide lo que sigue; sin nadie, es el ciclo.</summary>
    public static string? Actor { get => _actor.Value; set => _actor.Value = value; }
    private static string Who => Actor ?? "ciclo";

    /// <summary>Toda intervención del trader pasa por acá: de a una, sólo en la API dueña del libro, y lo rechazado también queda anotado.</summary>
    private async Task ActAsync(string name, Func<Task> act, CancellationToken ct)
    {
        await _lock.WaitAsync(ct);
        try
        {
            if (!Owns()) throw new PracticeException(NotOwner);
            WriteOwner(NewRun());
            await act();
        }
        catch (Exception ex) when (_owner != null && ex is not OperationCanceledException) { Log(NewRun(), "Intervención", "stop", $"{name}: no se hizo", ex.Message); throw; }
        finally { _lock.Release(); }
    }

    private static string NewRun() => Guid.NewGuid().ToString("N")[..8];
    private IPaperBroker Broker(PaperBook b) => brokers.First(x => x.BrokerId == b.Broker);

    /// <summary>Compara con la cuenta y anota en la bitácora sólo cuando el resultado cambia.</summary>
    private async Task<AccountCheck> ReconcileAsync(string run, CancellationToken ct)
    {
        var r = PaperAccount.Compare(Book(), await Broker(Book()).AccountAsync(ct), Now);
        if (r.Incident) Block(run, r.State, r.Detail);
        if (r.State == Book().AccountState || r.State == "no_aplica") return r;
        Log(run, "Cuenta", r.Ok || r.State == "en_curso" ? "ok" : "stop", r.State switch { "igual" => "La cuenta coincide", "en_curso" => "Cuenta en actualización", "sin_confirmar" => "Cuenta sin confirmar", "cerrada_afuera" or "vencida" => "La posición ya no está en IBKR", "acciones" => "Hay acciones de SPY en la cuenta", "orden_ajena" => "Hay una orden que GaleCore no registra", _ => "La cuenta no coincide" }, r.Detail, position: Book().Open?.Position.PositionId);
        Save(Book() with { AccountState = r.State });
        return r;
    }

    /// <summary>Frena las entradas. No se levanta solo: hace falta <see cref="UnblockAsync"/>.</summary>
    private void Block(string run, string state, string detail, PaperOrder? order = null)
    {
        if (Book().Blocked is { } was && was.State == state && was.Detail == detail) return;
        Save(Book() with { Blocked = new(state, detail, Now) { Order = order ?? Book().Blocked?.Order }, Ticket = null });
        Log(run, "Control", "stop", "Entradas frenadas por una inconsistencia", detail + " Se levanta cuando el trader la revise y la cuenta coincida.");
    }

    private async Task<List<PaperCheck>> ChecksAsync(string run, StructureView v, TradeChain chain, CancellationToken ct)
    {
        // Primero lo que tarda: la antigüedad de los precios se mide al final, con la cuenta ya consultada.
        var account = await ReconcileAsync(run, ct); var status = await StatusAsync(Broker(Book()), ct);
        var checks = Risk(v, chain, Book(), status, Now);
        if (account.State != "no_aplica") checks.Add(new("Cuenta", account.Ok, account.Detail));
        return checks;
    }

    /// <summary>
    /// Lo que toca ahora: seguir una orden o lo abierto. <paramref name="proposal"/>: una idea ajena a evaluar; queda preparada y espera a una persona. El
    /// ciclo no propone entradas por su cuenta (decisión del owner del 28/12/2026).
    /// </summary>
    private DateTime? _followedAt;
    public async Task RunAsync(bool manual, PaperThesis? proposal, CancellationToken ct)
    {
        await _lock.WaitAsync(ct);
        string run = NewRun(); long start = System.Diagnostics.Stopwatch.GetTimestamp(); bool counts = false, ok = false;   // sólo cuenta la corrida de la dueña, y sólo es buena si terminó y tuvo lo que necesitaba
        try
        {
            if (files.Root == null) return;
            if (!Owns()) { if (manual) throw new PracticeException(NotOwner); return; }
            counts = true; _runs++; bool priced = true; WriteOwner(run);
            var now = Now;
            if (TradeMarket.Phase(now) != "abierto")
            {
                // Una orden que quedó viva al cierre se sigue consultando: la decide el bróker, no el horario.
                if (Book().Pending != null) await ResolveAsync(run, ct);
                await WatchAsync(run, ct); await SettleCostsAsync(run, ct);
                if (manual) Log(run, "Mercado", "no", "Mercado cerrado", "No se evalúa ni se opera con precios viejos.");
                ok = true; return;
            }
            // Con una orden viva se consulta cada pocos segundos: el libro se escribe sólo si algo cambió.
            // Si sólo falta una comisión se pide eso: ni precios ni cuenta.
            bool feeOnly = !manual && proposal == null && Book() is { Pending: null, Open.Position.LastValuedAt: not null } h && now - h.LastRunAt < TimeSpan.FromSeconds(270) && h.Open?.Stop?.Waiting(now) != true && Unpaid(h, now).Any();
            if (!feeOnly && (Book().Pending == null || !(now - Book().LastRunAt < TimeSpan.FromSeconds(30)))) Save(Book() with { LastRunAt = now });
            if (Book().Pending != null) await ResolveAsync(run, ct);
            await WatchAsync(run, ct); await SettleCostsAsync(run, ct);
            // Con un cierre en duda no se prepara otro, pero la posición se sigue valuando y avisando.
            bool closing = Book().Pending is { Kind: "close" }, due = !closing || _followedAt is not DateTime f || now - f >= TimeSpan.FromMinutes(5);
            if (!feeOnly && due && (Book().Pending == null || closing) && Book().Open != null)
            {
                _followedAt = now;
                // Primero la cuenta, que no depende de los precios; si faltan precios, igual se sabe qué hay en IBKR.
                var account = await ReconcileAsync(run, ct);
                try { await ManageAsync(run, manual, account, ct, closing); }
                catch (Exception ex) when (ex is not (OperationCanceledException or PracticeException) && Book().Open != null)
                {
                    priced = false; logger.LogWarning(ex, "Ciclo paper: sin precios");
                    const string problem = "no llegan precios de mercado"; var o = Book().Open!;
                    Record(() => new PaperEvidence(Now, "seguimiento", o.Position.PositionId, o.OrderRef, o.Position.Structure, o.Position.Legs[0].Expiration ?? "", null, null, null, null, null, new()) { Kind = "close", Broker = o.Broker, Dte = o.Position.CurrentDte, Quality = new("sin_lectura", new() { "precios: la fuente no contestó" }, null) });
                    if (manual || o.Position.ValuationProblems?.FirstOrDefault() != problem) Log(run, "Seguimiento", "stop", "Sin precios para valuar", "La cuenta se sigue comparando con IBKR; no se puede valuar ni preparar un cierre.", position: o.Position.PositionId);
                    Save(Book() with { Open = o with { Position = o.Position with { ValuationProblems = new() { problem } } } });
                }
            }
            // Sólo una idea que alguien propuso, y siempre como orden preparada: GaleCore no elige qué abrir.
            if (proposal != null && Book().Pending == null && Book().Open == null) await EnterAsync(run, proposal, ct);
            ok = priced;
        }
        catch (Exception ex) when (ex is not OperationCanceledException && Owns())
        {
            _failures++; logger.LogError(ex, "Ciclo paper: {Run}", run);
            try { Log(run, "Error", "error", "El ciclo se cortó", ex.Message); } catch (Exception inner) { logger.LogError(inner, "Ciclo paper: tampoco se pudo anotar"); }
        }
        finally { if (ok) _lastOkAt = Now; if (counts) _lastMs = (int)System.Diagnostics.Stopwatch.GetElapsedTime(start).TotalMilliseconds; _lock.Release(); }
    }

    private async Task EnterAsync(string run, PaperThesis thesis, CancellationToken ct)
    {
        await StatusAsync(Broker(Book()), ct);   // si el puente dejó de reintentar, esto lo despierta mientras se leen los precios
        var state = await states.LiveAsync(ct, fresh: true);
        var bad = state.Health.Where(h => h.State is "stale" or "missing").ToList();
        if (bad.Count > 0) { Log(run, "Datos", "stop", "Datos insuficientes para decidir", string.Join("; ", bad.Select(h => $"{h.Name}: {h.Note ?? h.State}"))); return; }
        Log(run, "Datos", "ok", $"SPY {state.Spot:0.00}: datos al día", $"{state.Situations.Count} situaciones activas, {state.Situations.Count(s => s.New)} nuevas; {state.ExtremeChanges} de {state.MeasuredChanges} cambios extremos.");
        Log(run, "Idea", "ok", $"{Name(thesis.Structure)} ({thesis.Author})", thesis.Summary + " A favor: " + string.Join(" ", thesis.For) + (thesis.Against.Count > 0 ? " En contra: " + string.Join(" ", thesis.Against) : ""));

        var chain = await PricesAsync(() => market.ChainAsync(state.Spot, null, ct, fresh: true));
        var (legs, problem) = TradeStructures.Pick(thesis.Structure, chain.Rows, thesis.Delta, thesis.Width);
        var view = legs == null ? null : PaperCosts.Read(TradeStructures.Evaluate(thesis.Structure, chain.Expiry.Label, chain.Expiry.Dte, chain.Spot, chain.Rows, legs), chain);
        if (view == null || view.Problem != null) { Log(run, "Estructura", "stop", "No se pudo armar", problem ?? view!.Problem); return; }
        Log(run, "Estructura", "ok", Describe(view), $"{(view.Credit >= 0 ? "Cobra" : "Paga")} {Math.Abs(view.Credit) * 100:0} USD; pierde como mucho {view.MaxLoss:0} USD más {view.Costs:0.00} de costos.");

        var checks = await ChecksAsync(run, view, chain, ct);
        if (checks.Any(c => !c.Ok)) { Log(run, "Riesgo", "stop", "Frenada por riesgo", string.Join("; ", checks.Where(c => !c.Ok).Select(c => c.Detail)), checks); return; }
        Log(run, "Riesgo", "ok", "Controles aprobados", null, checks);

        var situations = state.Situations.Select(x => x.Id).ToList();
        Record("decidir", "open", view, chain, null, Offer(run, "open", view, thesis, checks, null, situations), null, null);
    }

    /// <summary>Cuánto vale una orden preparada: la del ciclo espera más porque el trader puede no estar mirando; igual se recontrola al confirmar.</summary>
    private static readonly TimeSpan CycleTicketLife = TimeSpan.FromMinutes(20), TraderTicketLife = TimeSpan.FromMinutes(3);
    /// <summary>Cuánto espera una orden enviada antes de que se pida cancelarla.</summary>
    private static readonly TimeSpan OrderLife = TimeSpan.FromMinutes(10);

    private string Offer(string run, string kind, StructureView view, PaperThesis thesis, List<PaperCheck> checks, string? reason, List<string> situations, bool trader = false)
    {
        if (kind == "open" && thesis is { Exit: null, ExitOn: null }) thesis = thesis with { Exit = PaperExitRule.Of(view.Expiration, TradeMarket.TodayNy(Now)) };   // nadie eligió: queda escrita la que se propone
        var b = Book(); var now = Now;
        if (b.Ticket is { } old) Log(run, "Orden", "no", now < old.ExpiresAt ? "Reemplaza a la orden que estaba preparada" : "La orden preparada anterior venció", $"{Describe(old.Structure)}, límite {old.Structure.Credit:0.00}.");
        var t = new PaperTicket(Guid.NewGuid().ToString("N"), kind, now, now + (trader ? TraderTicketLife : CycleTicketLife), view, thesis, checks, b.Broker, reason, situations);
        Save(b with { Ticket = t });
        Log(run, "Orden", t.Allowed ? "ok" : "stop", kind == "open" ? "Orden preparada, espera confirmación" : "Cierre preparado, espera confirmación", $"{Describe(view)}, límite {view.Credit:0.00}{(view.LimitChosen ? ", elegido por el trader" : "")}.", trader ? checks : null);
        return t.Id;
    }

    /// <summary>La orden se guarda ANTES de enviarla: si algo se corta, al volver se pregunta por ella y no se manda otra.</summary>
    private async Task SendAsync(string run, string kind, StructureView view, PaperThesis thesis, string? positionId, string? reason, List<string> situations, TradeChain chain, string? ticketId, CancellationToken ct)
    {
        var b = Book(); var broker = Broker(b);
        var order = new PaperOrder("GCT-" + Guid.NewGuid().ToString("N")[..12], kind, Now, view, thesis, positionId, "sending", reason) { Situations = situations };
        Save(b with { Pending = order, Ticket = null, LastUnfilled = null });
        try { Log(run, "Orden", "ok", kind == "open" ? Sending : Sending + " de cierre", $"{Describe(view)}, límite {view.Credit:0.00}. Destino: {b.Broker}. Referencia {order.Ref}." + (reason == null ? "" : " " + ExitName(reason)), position: positionId); }
        catch { Save(Book() with { Pending = null }); throw; }   // todavía no salió nada: no puede quedar como orden en curso
        Record(kind == "open" ? "enviar" : "cerrar", kind, view, chain, kind == "close" ? b.Open : null, ticketId, order.Ref, reason);
        await ApplyAsync(run, order, await SafeAsync(() => broker.SubmitAsync(order.Ref, view, kind == "close", ct), order.Ref));
    }

    /// <summary>
    /// El trader arma su orden: queda preparada con sus controles y no sale hasta que la confirme, sea cual sea el destino. <paramref name="limitCredit"/>: el
    /// límite que eligió, en signo de crédito; null, el natural.
    /// </summary>
    public Task PrepareAsync(string structure, string expiration, List<StructureLeg> legs, PaperThesis thesis, CancellationToken ct, Func<StructureView, PaperBook, List<PaperCheck>>? mandate = null, double? limitCredit = null, TradePlan? exit = null) => ActAsync("Preparar orden", async () =>
    {
        var b = Book();
        if (TradeMarket.Phase(Now) != "abierto") throw new PracticeException("El mercado está cerrado: no hay precio vigente para una orden.");
        if (b.Pending != null) throw new PracticeException("Hay una orden en curso: esperá su resultado.");
        // Un borrador de entrada no puede reemplazar al cierre que preparó una regla o el trader.
        if (b is { Open: not null, Ticket: { Kind: "close" } exitTicket } && Now < exitTicket.ExpiresAt) throw new PracticeException("Hay un cierre preparado: confirmalo o descartalo antes de armar otra orden.");
        thesis = thesis with { Exit = PaperExitRule.Of(expiration, TradeMarket.TodayNy(Now), thesis.ExitOn, exit) };
        var chain = await PricesAsync(() => market.LegsAsync(expiration, legs.Select(l => l.Strike), ct));
        var view = Priced(structure, legs, chain, limitCredit);
        if (OnlyAnalysis(view)) throw new PracticeException($"No se preparó: {InverseOnly}.");
        string run = NewRun();
        var checks = await ChecksAsync(run, view, chain, ct);
        if (mandate != null) checks.AddRange(mandate(view, Book()));
        Record("decidir", "open", view, chain, null, Offer(run, "open", view, thesis, checks, null, states.Last?.Situations.Select(x => x.Id).ToList() ?? new(), trader: true), null, null);
    }, ct);

    /// <summary>La estructura de una apertura al natural o al límite elegido, con el riesgo recalculado a ese límite.</summary>
    public static StructureView Priced(string structure, List<StructureLeg> legs, TradeChain chain, double? limitCredit)
    {
        StructureView At(double? limit) => PaperCosts.Read(TradeStructures.Evaluate(structure, chain.Expiry.Label, chain.Expiry.Dte, chain.Spot, chain.Rows, legs, limit), chain);
        var view = At(null);
        if (view.Problem != null) throw new PracticeException("No se pudo armar: " + view.Problem + ".");
        if (limitCredit is not double limit) return view;
        return PaperLimit.Problem(view, limit) is { } bad ? throw new PracticeException(bad) : At(limit);
    }

    private static List<StructureLeg> LegsOf(StructureView v) => v.Legs.Select(l => new StructureLeg(l.Side, l.Type == "PUT" ? "P" : "C", l.Strike)).ToList();

    /// <summary>
    /// El trader cambia el límite de la orden preparada. No la modifica: prepara otra con precios nuevos, riesgo recalculado y otro identificador, así la que
    /// tenía a la vista ya no se puede confirmar. Si el límite no sirve, la anterior queda como estaba. <paramref name="limitCredit"/> null: vuelve al natural.
    /// </summary>
    public Task LimitAsync(string ticketId, double? limitCredit, CancellationToken ct, Func<StructureView, PaperBook, List<PaperCheck>>? mandate = null) => ActAsync("Cambiar límite", async () =>
    {
        var b = Book();
        if (b.Ticket is not { } t || t.Id != ticketId) throw new PracticeException("Esa orden ya no está preparada.");
        if (t.Broker != b.Broker) throw new PracticeException("Cambió el destino: preparala de nuevo.");
        if (Now >= t.ExpiresAt) throw new PracticeException("La orden preparada venció: preparala de nuevo con precios actuales.");
        if (TradeMarket.Phase(Now) != "abierto") throw new PracticeException("El mercado está cerrado: no hay precio para elegir un límite.");
        if (b.Pending != null) throw new PracticeException("Hay una orden en curso: esperá su resultado.");
        if (t.Kind == "close" && b.Open == null) throw new PracticeException("La posición ya no está abierta.");
        var chain = await PricesAsync(() => market.LegsAsync(t.Structure.Expiration, t.Structure.Legs.Select(l => l.Strike), ct));
        if (!PaperLimits.Fresh(chain.AsOf, Now)) throw new PracticeException("No hay precios vigentes para elegir un límite.");
        string run = NewRun();
        if (t.Kind == "close")
        {
            var open = b.Open!; double debit = TradeStructures.CloseDebit(open.Position.Legs, chain.Rows) ?? throw new PracticeException("Falta la cotización de una pata.");
            var view = CloseView(open, debit, chain);
            if (limitCredit is double limit) view = PaperLimit.Problem(view, limit) is { } bad ? throw new PracticeException(bad) : view with { Credit = limit, LimitChosen = true };
            Record("preparar cierre", "close", view, chain, open, Offer(run, "close", view, t.Thesis, new(), t.Reason, t.Situations, trader: true), null, t.Reason);
            if (PaperAccount.OverWidth(open.Position, -view.Credit) is { } over) Log(run, "Orden", "stop", "El cierre preparado paga de más", over, position: open.Position.PositionId);
            return;
        }
        var entry = Priced(t.Structure.Structure, LegsOf(t.Structure), chain, limitCredit); var checks = await ChecksAsync(run, entry, chain, ct);
        if (mandate != null) checks.AddRange(mandate(entry, Book()));
        Record("decidir", "open", entry, chain, null, Offer(run, "open", entry, t.Thesis, checks, null, t.Situations, trader: true), null, null);
    }, ct);

    /// <summary>
    /// Confirma la orden preparada: precios nuevos, controles de nuevo, y nunca a un precio peor que el que el trader vio. Un cierre que paga más de lo que la
    /// estructura puede valer sale sólo con <paramref name="widthOk"/>: el trader lo aceptó aparte.
    /// Con el precio viejo de alguna pata no se abre; se puede cerrar con <paramref name="staleOk"/>, también aceptado aparte.
    /// </summary>
    public Task ConfirmAsync(string ticketId, CancellationToken ct, Func<StructureView, PaperBook, List<PaperCheck>>? mandate = null, bool widthOk = false, bool staleOk = false) => ActAsync("Confirmar orden", async () =>
    {
        string run = NewRun();
        var b = Book(); var now = Now;
        if (b.Ticket is not { } t || t.Id != ticketId) throw new PracticeException("Esa orden ya no está preparada.");
        if (t.Broker != b.Broker) throw new PracticeException("Cambió el destino: preparala de nuevo.");
        if (t.Kind == "close" && t.Reason != "MANUAL" && b.Open is { } heldForReview && PaperCosts.StopReviewRequired(heldForReview))
            throw new PracticeException("El stop no protege. Revisá la posición y prepará el cierre manualmente.");
        if (now > t.ExpiresAt) { Save(b with { Ticket = null }); throw new PracticeException("La orden preparada venció: preparala de nuevo con precios actuales."); }
        if (TradeMarket.Phase(now) != "abierto") throw new PracticeException("El mercado está cerrado.");
        if (b.Pending != null) throw new PracticeException("Hay una orden en curso.");
        var chain = await PricesAsync(() => market.LegsAsync(t.Structure.Expiration, t.Structure.Legs.Select(l => l.Strike), ct));
        b = Book();
        if (t.Kind == "close")
        {
            if (b.Open == null) { Save(b with { Ticket = null }); throw new PracticeException("La posición ya no está abierta."); }
            var status = await StatusAsync(Broker(b), ct);
            if (!status.Ready) throw new PracticeException($"{status.Name}: {status.Detail}.");
            if (await ReconcileAsync(run, ct) is { Ok: false } off) throw new PracticeException("No se envió. " + off.Detail);
            // El precio se vuelve a leer. Si empeoró, no sale: se muestra el nuevo y el trader confirma de nuevo.
            if (!PaperLimits.Fresh(chain.AsOf, Now) || TradeStructures.CloseDebit(b.Open.Position.Legs, chain.Rows) is not double debit) throw new PracticeException("No se envió: falta un precio vigente de alguna pata.");
            double mid = TradeStructures.CloseMid(b.Open.Position.Legs, chain.Rows) ?? debit;
            // Si mejoró, sale igual con el límite confirmado: el límite no se cambia sin el trader.
            // Un límite elegido puede estar mejor que el mercado y esperar; sólo no sale si el mercado se alejó tanto que ya no se ejecutaría.
            double shown = -t.Structure.Credit; var quoted = PaperCosts.Read(t.Structure with { MidCredit = -mid, NaturalCredit = -debit }, chain);
            string? far = t.Structure.LimitChosen ? PaperLimit.Problem(quoted, t.Structure.Credit, confirming: true) : null;
            if (far != null || !t.Structure.LimitChosen && debit > shown + 0.02)
            {
                var worse = quoted with { Credit = -debit, LimitChosen = false };
                Record("preparar cierre", "close", worse, chain, b.Open, Offer(run, "close", worse, t.Thesis, new(), t.Reason, t.Situations, trader: true), null, t.Reason);
                if (far != null) throw new PracticeException($"No se envió. {far} Quedó preparada al precio de mercado, {debit:0.00}: revisala y confirmá.");
                throw new PracticeException($"No se envió: cerrar pasó de {shown:0.00} a {debit:0.00}. Quedó preparada con el precio nuevo: revisala y confirmá.");
            }
            if (PaperCosts.OldLegs(quoted, chain.Rows, Now) is { } old)
            {
                if (!staleOk)
                {
                    if (!PaperCosts.PreparedOld(t.Structure)) Record("preparar cierre", "close", quoted, chain, b.Open, Offer(run, "close", quoted, t.Thesis, new(), t.Reason, t.Situations, trader: true), null, t.Reason);
                    throw new PracticeException($"No se envió: el precio de {old}. Actualizá, o confirmá aparte que querés cerrar igual.");
                }
                Log(run, "Orden", "ok", "El trader aceptó cerrar con un precio viejo", $"El precio de {old}.", position: b.Open.Position.PositionId);
            }
            if (PaperAccount.OverWidth(b.Open.Position, shown) is { } over)
            {
                if (!widthOk) throw new PracticeException($"No se envió. {over} Para cerrar igual, confirmalo aparte.");
                Log(run, "Orden", "ok", "El trader aceptó pagar más que el ancho", over, position: b.Open.Position.PositionId);
            }
            await SendAsync(run, "close", quoted, t.Thesis, b.Open.Position.PositionId, t.Reason, t.Situations, chain, t.Id, ct);
            return;
        }
        bool chosen = t.Structure.LimitChosen;
        var fresh = PaperCosts.Read(TradeStructures.Evaluate(t.Structure.Structure, chain.Expiry.Label, chain.Expiry.Dte, chain.Spot, chain.Rows, LegsOf(t.Structure), chosen ? t.Structure.Credit : null), chain);
        if (fresh.Problem != null) throw new PracticeException("No se envió: " + fresh.Problem + ".");
        // El límite es el que se confirmó. Si el mercado mejoró, el bróker puede ejecutar mejor; la pérdida máxima se controla con el límite.
        var limit = chosen ? fresh : t.Structure with { Dte = fresh.Dte, MidCredit = fresh.MidCredit, NaturalCredit = fresh.NaturalCredit, ReadAt = fresh.ReadAt, QuotedAt = fresh.QuotedAt };
        var checks = await ChecksAsync(run, limit, chain, ct);
        if (mandate != null) checks.AddRange(mandate(limit, Book()));   // el mandato es de quien confirma
        if (chosen) { var far = PaperLimit.Problem(fresh, t.Structure.Credit, confirming: true); checks.Add(new("Límite elegido", far == null, far ?? $"{PaperLimit.Say(t.Structure.Credit)}; ahora el mercado da {PaperLimit.Say(fresh.NaturalCredit!.Value)}")); }
        else checks.Add(new("Precio confirmado", fresh.Credit >= t.Structure.Credit - 0.02, $"ahora {fresh.Credit:0.00}, confirmado {t.Structure.Credit:0.00}"));
        if (checks.Any(c => !c.Ok))
        {
            Save(Book() with { Ticket = null });
            Log(run, "Riesgo", "stop", "No se envió al confirmar", string.Join("; ", checks.Where(c => !c.Ok).Select(c => $"{c.Name}: {c.Detail}")), checks);
            throw new PracticeException("No se envió. " + string.Join("; ", checks.Where(c => !c.Ok).Select(c => $"{c.Name}: {c.Detail}")) + ".");
        }
        Log(run, "Riesgo", "ok", Confirmed, null, checks);
        await SendAsync(run, "open", limit, t.Thesis, null, null, t.Situations, chain, t.Id, ct);
    }, ct);

    /// <summary>Descarta la orden que el trader tenía a la vista. Si ya no hay ninguna no hace nada; si hay otra, no la toca.</summary>
    public Task DiscardAsync(string ticketId, CancellationToken ct) => ActAsync("Descartar orden", () =>
    {
        var b = Book();
        if (b.Ticket != null && b.Ticket.Id != ticketId) throw new PracticeException("La orden preparada cambió: revisá la actual antes de descartarla.");
        if (b.Ticket != null) { Save(b with { Ticket = null }); Log(NewRun(), "Orden", "no", "Orden descartada por el trader", Describe(b.Ticket.Structure)); }
        return Task.CompletedTask;
    }, ct);

    /// <summary>El trader vio que la posición salió de una orden que se daba por terminada.</summary>
    public Task AckLateAsync(string positionId, CancellationToken ct) => ActAsync("Ejecución tardía", () =>
    {
        var b = Book(); if (b.Open is not { Late: { } late } open || open.Position.PositionId != positionId) throw new PracticeException("Esa posición ya no tiene ese aviso.");
        if (late.AckAt != null) return Task.CompletedTask;
        Save(b with { Open = open with { Late = late with { AckAt = Now } } }); Log(NewRun(), "Orden", "ok", "Ejecución tardía vista por el trader", null, position: positionId);
        return Task.CompletedTask;
    }, ct);

    /// <summary>El trader adelanta la salida de su posición. Correrla para adelante no se puede: sería aflojar lo que eligió al abrir.</summary>
    public Task AdvanceExitAsync(string positionId, string? exitOn, CancellationToken ct) => ActAsync("Adelantar salida", () =>
    {
        var b = Book(); if (b.Open is not { } open || open.Position.PositionId != positionId) throw new PracticeException("Esa posición ya no está abierta.");
        var plan = open.ExitPlan ?? throw new PracticeException("Esta posición no tiene vencimiento.");
        if (!DateOnly.TryParseExact(exitOn, "yyyy-MM-dd", out var on) || on <= TradeMarket.TodayNy(Now)) throw new PracticeException("La fecha de salida tiene que ser posterior a hoy. Para salir hoy, prepará el cierre.");
        if (!PositionReview.Trades(on)) throw new PracticeException("Ese día no hay rueda: elegí una fecha en que abra la bolsa.");
        if (string.CompareOrdinal(exitOn, plan.Effective) >= 0) throw new PracticeException($"La salida sólo se puede adelantar: hoy es el {plan.Effective}.");
        Save(b with { Open = open with { Thesis = open.Thesis with { ExitOn = exitOn } } });
        Log(NewRun(), "Seguimiento", "ok", "Salida adelantada", $"Del {plan.Effective} al {exitOn}.", position: positionId);
        return Task.CompletedTask;
    }, ct);

    private static PaperLate? Late(PaperOrder o) => o.LateAt is DateTime at ? new(at, o.CancelAskedAt != null) : null;

    /// <summary>Quién hizo cada cosa, para mostrar: el registro guarda el identificador y la pantalla no.</summary>
    private static string? Named(string? actor) => actor == null ? null : actor == Actor ? "vos" : Guid.TryParse(actor, out _) ? "otra persona" : actor;

    public Task LearnAsync(string positionId, string lesson, CancellationToken ct) => ActAsync("Aprendizaje", async () =>
    {
        var b = Book(); var text = lesson.Trim();
        if (text.Length is 0 or > 1000) throw new PracticeException("El aprendizaje tiene que tener entre 1 y 1.000 caracteres.");
        if (b.Closed.All(c => c.Position.PositionId != positionId)) throw new PracticeException("Esa operación no está cerrada.");
        Save(b with { Closed = b.Closed.Select(c => c.Position.PositionId == positionId ? c with { Lesson = text } : c).ToList() });
        Log(NewRun(), "Aprendizaje", "ok", "Aprendizaje anotado", text, position: positionId);
    }, ct);

    /// <summary>Decisión del owner, 29/12/2026: el condor inverso se analiza y no se opera mientras no tenga reglas de gestión y salida. Se reconoce por sus patas, no sólo por el nombre.</summary>
    internal static bool OnlyAnalysis(StructureView v)
    {
        double? K(string side, string type) => v.Legs.Where(l => l.Side == side && l.Type == type).Select(l => (double?)l.Strike).FirstOrDefault();
        return v.Structure == PracticePlan.Inverse || v.Legs.Count == 4 && K("BUY", "PUT") > K("SELL", "PUT") && K("BUY", "CALL") < K("SELL", "CALL");
    }
    private const string InverseOnly = "el condor inverso es sólo para analizar hasta definir cómo se gestiona y cuándo se sale";

    /// <summary>Los controles que autorizan una orden. Uno que no se puede verificar es uno que no pasa.</summary>
    public static List<PaperCheck> Risk(StructureView v, TradeChain chain, PaperBook b, BrokerStatus broker, DateTime now)
    {
        double worst = v.MaxLoss + v.Costs, slip = (v.MidCredit - v.Credit) * 100;
        var today = TradeMarket.TodayNy(now).ToString("yyyy-MM-dd");
        var results = PaperAccount.Results(b, now); double month = results.MonthCountedUsd;   // un cierre sin resultado reserva su pérdida máxima
        double age = chain.AsOf is DateTime t ? (now - t).TotalSeconds : double.PositiveInfinity;
        string? oldLegs = PaperCosts.OldLegs(v, chain.Rows, now); bool oldSpy = chain.SpotQuote is { } spy && !PaperLimits.Fresh(spy.QuotedAt, now);
        bool sameLegs = v.Legs.Count is 2 or 4 && v.Legs.Count(l => l.Side == "SELL") == v.Legs.Count(l => l.Side == "BUY") && v.Legs.All(l => l.Quantity == PaperLimits.Contracts);
        return new()
        {
            new("Pérdida máxima", double.IsFinite(worst) && worst > 0 && worst <= PaperLimits.MaxLossUsd, $"{worst:0} USD con costos, tope {PaperLimits.MaxLossUsd:0}"),
            new("Riesgo cerrado", sameLegs, sameLegs ? "cada venta tiene su compra, un contrato" : "las patas no cierran el riesgo"),
            new("Ganancia posible", v.MaxGain is not double g || g > v.Costs * 2, v.MaxGain is double gg ? $"hasta {gg:0} USD contra {v.Costs:0.00} de costos" : "sin tope"),
            new("Stop", PaperCosts.StopProblem(v) == null, PaperCosts.StopProblem(v) ?? $"dispara al perder {PaperCosts.StopUsd(v.Credit) + v.Costs:0} USD con costos, antes de la pérdida máxima"),
            new("Una sola posición", b.Open == null && b.Pending == null, b.Open == null && b.Pending == null ? "no hay otra abierta" : "ya hay una posición u orden viva"),
            new("Sin inconsistencias", b.Blocked == null, b.Blocked == null ? "ninguna pendiente de revisar" : b.Blocked.Detail),
            new("Liquidación verificada", SettlementPending(b) == null, SettlementPending(b) ?? "ninguna pendiente"),
            new("Resultados completos", Unpriced(b) == 0, Unpriced(b) == 0 ? "todos los cierres tienen precio" : "hay un cierre sin precio cargado"),
            new("Una entrada por día", b.EntryDates.Count(d => d == today) < PaperLimits.EntriesPerDay, $"{b.EntryDates.Count(d => d == today)} hoy"),
            new("Pérdida del mes", double.IsFinite(worst) && month - Math.Max(worst, 0) >= -PaperLimits.MonthlyLossUsd && month > -PaperLimits.MonthlyLossUsd, $"{month:0} USD en 30 días en {(b.Broker == SimulatedBroker.Id ? "el simulado" : "IBKR Paper")}" + (results.MonthReservedUsd > 0 ? $" ({results.MonthRealizedUsd:0} realizados y {results.MonthReservedUsd:0} reservados por cierres sin resultado)" : "") + $"; con lo que arriesga ésta, {month - worst:0}" + $", freno en −{PaperLimits.MonthlyLossUsd:0}"),
            new(PaperAccount.PriceCheck, PaperLimits.Fresh(chain.AsOf, now), $"leído hace {age:0} s, máximo {PaperLimits.MaxQuoteAgeSeconds}"),
            new(PaperAccount.LegsCheck, oldLegs == null, oldLegs == null ? PaperCosts.LegsAge(v, chain.Rows, now) : $"{oldLegs}; máximo {PaperLimits.MaxQuoteAgeSeconds} s. Actualizá y probá de nuevo"),
            new(PaperAccount.RulesCheck, !OnlyAnalysis(v), OnlyAnalysis(v) ? InverseOnly : "definidas"),
            new("Cotización de SPY", !chain.SpotIsClose && !oldSpy, chain.SpotIsClose ? "SPY no cotiza en este momento: sólo hay un cierre anterior" : oldSpy ? $"el precio de SPY tiene más de {PaperLimits.MaxQuoteAgeSeconds} s" : "SPY cotiza"),
            new("Costo de entrar", slip <= v.MaxLoss * PaperLimits.MaxSlippageShare, $"cede {slip:0} USD entre el precio medio y el ejecutable"),
            new("Plazo", v.Dte is >= PaperLimits.MinDte and <= PaperLimits.MaxDte, $"{v.Dte} días"),
            new("Horario", TradeMarket.Phase(now) == "abierto" && TradeMarket.TimeNy(now) < LastEntry(now), "mercado abierto y a más de 30 minutos del cierre"),
            new("Destino", broker.Ready, broker.Ready ? broker.Name : $"{broker.Name}: {broker.Detail}"),
        };
    }

    private string? _lastDoubt;   // la misma falla se anota una vez, no en cada consulta
    private async Task<OrderResult> SafeAsync(Func<Task<OrderResult>> call, string reference)
    {
        try { return await call(); }
        catch (Exception ex) when (ex is not PracticeException) { if (_lastDoubt != reference + ex.Message) logger.LogWarning(ex, "Ciclo paper: orden {Ref} sin confirmar", reference); _lastDoubt = reference + ex.Message; return new("unknown", null, reference, ex.Message); }
    }

    private static ShadowPosition Unpriced(ShadowPosition p, string reason, DateTime now) =>
        p with { Status = "CLOSED", ExitAt = now, ExitReason = reason, ExitDebit = null, RealizedPnl = null, UnrealizedPnl = null, UpdatedAt = now };

    /// <summary>Cierra a un precio. Si la entrada es estimada, el resultado también lo sería: queda sin informar hasta que el trader lo cargue.</summary>
    private static ShadowPosition Closed(PaperPosition o, double? debit, string reason, DateTime now) =>
        debit is double d && o.EstimatedEntry == null ? ShadowFillSimulator.Close(o.Position, d, reason, now) : Unpriced(o.Position, reason, now);

    private static StructureView Filled(PaperOrder order, double credit) =>
        order.Structure with { Credit = credit, MaxLoss = Math.Round(order.Structure.MaxLoss + (order.Structure.Credit - credit) * 100, 2) };

    private void WarnStop(string run, PaperPosition held, PaperPosition? previous = null)
    {
        if (PaperCosts.StopReviewRequired(held) && (previous == null || !PaperCosts.StopReviewRequired(previous)))
            Log(run, "Ejecución", "stop", "Revisión manual del stop", "Con el precio ejecutado el stop no protege. Revisá la posición antes de preparar un cierre manual.", position: held.Position.PositionId);
    }

    private Task ApplyAsync(string run, PaperOrder order, OrderResult r)
    {
        if (r.State == "partial") Block(run, "parcial", $"Orden {order.Ref}: {r.Message}.", order);
        if (r.Doubt != null) Block(run, "sin_comprobar", $"Orden {order.Ref}: {r.Doubt}.", order);
        if (r.Altered != null) Block(run, "orden_alterada", $"Orden {order.Ref}: {r.Altered}.");
        var b = Book(); var now = Now;
        if (r.State == "filled" && r.Credit is double credit)
        {
            if (order.Kind == "open")
            {
                // El riesgo se recalcula con el precio al que se ejecutó, no con el que se pidió.
                var filled = Filled(order, credit); var entry = order.Execution(r.Fills);
                var p = TradeStructures.Open(filled, PaperExecutions.At(entry, now), "paper:" + b.Broker) with { UnrealizedPnl = null, CurrentDte = filled.Dte };
                var held = new PaperPosition(p, order.Thesis, b.Broker, order.Ref, new(), order.Situations) { EstimatedEntry = r.Estimated ? order : null, Entry = Broker(b).NeedsConfirmation ? entry : null, EntryPrices = OrderPrices.Of(order.Structure), Late = Late(order) };
                held = PaperExecutions.Apply(held);
                Save(b with { Pending = null, Open = held, EntryDates = b.EntryDates.Append(TradeMarket.TodayNy(order.SentAt).ToString("yyyy-MM-dd")).TakeLast(60).ToList() });
                WarnStop(run, held);
                Log(run, "Ejecución", held.EstimatedEntry != null ? "stop" : "ok", "Posición abierta", $"{Describe(filled)} a {held.Position.EntryCredit:0.00}." + (held.EstimatedEntry != null ? " Es un precio estimado: confirmalo con el de TWS." : ""), position: p.PositionId);
                Record("ejecutar", held, entry, false, credit);
            }
            else if (b.Open is { } open)
            {
                var exit = order.Execution(r.Fills);
                var gone = PaperExecutions.Apply(open with { Position = Closed(open, -credit, order.Reason ?? "MANUAL", PaperExecutions.At(exit, now)), Exit = Broker(b).NeedsConfirmation ? exit : null, ExitPrices = OrderPrices.Of(order.Structure), Late = Late(order) }); var closed = gone.Position;
                Save(b with { Pending = null, Open = null, Closed = b.Closed.Append(gone).TakeLast(500).ToList() });
                Log(run, "Cierre", closed.RealizedPnl == null ? "stop" : "ok", closed.RealizedPnl is double net ? $"Posición cerrada: {net:+0.00;−0.00} USD" : "Posición cerrada, sin resultado: la entrada era estimada", $"{ExitName(closed.ExitReason)} Cerró a {-credit:0.00}." + (gone.Broker == SimulatedBroker.Id ? "" : gone.Costs.Final ? $" Comisión {gone.Costs.TotalUsd:0.00} USD." : " Provisional: falta la comisión de IBKR."), position: closed.PositionId);
                Record("ejecutar", gone, exit, true, credit);
            }
        }
        else if (r.State == "filled" && order.Kind == "close" && b.Open is { } left)
        {
            // Sin precio del combo, pero si llegaron las cuatro patas el precio se sabe igual.
            var exit = order.Execution(r.Fills); var gone = PaperExecutions.Apply(left with { Position = Unpriced(left.Position, order.Reason ?? "MANUAL", PaperExecutions.At(exit, now)), Exit = exit, ExitPrices = OrderPrices.Of(order.Structure) });
            Save(b with { Pending = null, Open = null, Closed = b.Closed.Append(gone).TakeLast(500).ToList() });
            if (gone.Position.RealizedPnl is double net) Log(run, "Cierre", "ok", $"Posición cerrada: {net:+0.00;−0.00} USD", $"{ExitName(gone.Position.ExitReason)} Cerró a {gone.Position.ExitDebit:0.00}, según las patas ejecutadas.", position: gone.Position.PositionId);
            else Log(run, "Cierre", "stop", "Posición cerrada, sin precio informado", $"{r.Message}. No se cuenta como resultado hasta saberlo.", position: gone.Position.PositionId);
            Record("ejecutar", gone, exit, true);
        }
        else if (r.State is "rejected" or "cancelled")
        {
            Save(b with { Pending = null, LastUnfilled = Unfilled(order, r, !Broker(b).NeedsConfirmation), Watched = Broker(b).NeedsConfirmation && r.Received ? b.Watched.Where(w => w.Order.Ref != order.Ref).Append(new(order, now + LateFillWatch)).ToList() : b.Watched });   // si nunca la recibió, no hay nada que esperar
            Log(run, "Orden", "stop", r.State == "rejected" ? "Orden rechazada" : "Orden cancelada sin ejecutar", r.Message);
        }
        else
        {
            // Recibida por el puente y todavía sin respuesta de IBKR no es lo mismo que no saber si llegó.
            string state = r.State is "working" or "partial" ? r.State : r.Received && now - order.SentAt < TimeSpan.FromMinutes(1) ? "received" : "unknown";
            if (b.Pending == null || b.Pending.State != state || b.Pending.CancelAskedAt != order.CancelAskedAt)
            {
                Save(b with { Pending = order with { State = state } });
                Log(run, "Orden", state is "working" or "received" ? "ok" : "stop", state switch { "working" => "Orden viva en IBKR, esperando ejecución", "received" => "Orden recibida, esperando la respuesta de IBKR", "partial" => "Orden ejecutada en parte", _ => "Orden sin confirmar" },
                    state is "working" or "received" ? null : $"No se manda ninguna otra hasta saber qué pasó. {r.Message}");
            }
        }
        return Task.CompletedTask;
    }

    private static readonly TimeSpan LateFillWatch = TimeSpan.FromMinutes(5);

    /// <summary>
    /// Una orden que terminó sin ejecutarse puede traer una ejecución tardía. Si aparece, vuelve a ser la orden en curso y se anota; si en el medio se abrió
    /// otra cosa, se frenan las entradas para que alguien lo revise.
    /// </summary>
    private async Task WatchAsync(string run, CancellationToken ct)
    {
        foreach (var w in Book().Watched.ToList()) await WatchAsync(run, w, ct);
    }

    private void Unwatch(string reference) => Save(Book() with { Watched = Book().Watched.Where(w => w.Order.Ref != reference).ToList() });

    private async Task WatchAsync(string run, PaperWatch w, CancellationToken ct)
    {
        var o = w.Order;
        var r = await SafeAsync(() => Broker(Book()).PollAsync(o.Ref, ct), o.Ref);
        // Sin respuesta del puente no se sabe nada: se sigue preguntando. Se suelta con una última respuesta de que terminó, o al día siguiente.
        if (r.State is "cancelled" or "rejected" || r.State == "unknown" && !r.Received)
        {
            if (Now >= w.Until && (r.State != "unknown" || Now - o.SentAt > TimeSpan.FromHours(20))) Unwatch(o.Ref);
            return;
        }
        if (Book().LastUnfilled?.Ref == o.Ref) Save(Book() with { LastUnfilled = null });   // ya no es cierto que no se ejecutó
        bool busy = Book().Pending != null, fits = !busy && (o.Kind == "open" ? Book().Open == null : Book().Open?.Position.PositionId == o.PositionId);
        if (fits || Book().Blocked?.Order?.Ref != o.Ref) Log(run, "Orden", "stop", r.State is "filled" or "partial" ? "IBKR informó una ejecución tardía" : "Una orden terminada volvió a quedar en duda", $"La orden {o.Ref} figuraba terminada sin ejecutarse.");
        if (fits) { Save(Book() with { Watched = Book().Watched.Where(x => x.Order.Ref != o.Ref).ToList(), Ticket = null, Pending = o = o with { LateAt = Now } }); await ApplyAsync(run, o, r); return; }
        // En el medio se abrió o se cerró otra cosa: no se pisa. Se frenan las entradas y se sigue preguntando hasta que el bróker la dé por terminada.
        Block(run, "ejecucion_tardia", $"La orden {o.Ref} pudo ejecutarse después de darse por terminada y el libro ya cambió: revisá las patas en TWS." + (busy ? " Hay otra orden en curso: si no la querés además de ésta, cancelala ya." : ""), o);
        // Con otra orden en curso todavía no se sabe si entra en el libro: se decide cuando esa termine.
        if (r.State == "filled" && !busy) Unwatch(o.Ref);
    }

    /// <summary>Pide la comisión que falta, hace el repaso final de la rueda y rehace el resultado desde las ejecuciones. Repetirlo no cambia nada.</summary>
    private async Task SettleCostsAsync(string run, CancellationToken ct)
    {
        var now = Now; var ask = Recent(Book()).SelectMany(p => PaperExecutions.ToReview(p, now).Where(x => x.Due <= now).Select(x => x.Order).Append(PaperExecutions.Missing(p, now)).OfType<PaperExecution>().DistinctBy(e => e.Ref).Select(e => (p.Position.PositionId, p.Broker, e.Ref))).ToList();
        foreach (var (id, name, reference) in ask)
        {
            if (brokers.FirstOrDefault(x => x.BrokerId == name) is not { } broker) continue;
            var r = await SafeAsync(() => broker.PollAsync(reference, ct), reference);
            // Se lee el libro de nuevo: la otra orden de la misma operación pudo cambiarlo recién.
            var b = Book(); var p = b.Open?.Position.PositionId == id ? b.Open : b.Closed.FirstOrDefault(c => c.Position.PositionId == id); if (p == null) continue;
            bool closing = p.Exit?.Ref == reference; var e = (closing ? p.Exit : p.Entry)!;
            var next = r.Fills is { Count: > 0 } fills ? e with { Fills = PaperExecutions.Merge(e.Fills, fills) } : e; bool changed = !next.Fills.SequenceEqual(e.Fills);
            // El repaso vale si el puente la leyó conectado a IBKR; si no, dice lo que ya sabía y se vuelve a intentar.
            bool reviewed = r is { Received: true, Live: true } && PaperExecutions.ToReview(p, now).Any(x => x.Order.Ref == reference && x.Due <= now); if (!changed && !reviewed) continue;
            if (reviewed) next = next with { ReviewedAt = now };
            var done = PaperExecutions.Apply(closing ? p with { Exit = next } : p with { Entry = next });
            if (b.Open?.Position.PositionId == id)
            {
                // Cambió el resultado del borrador. No se cancela ninguna orden enviada.
                bool invalidate = done.Position.EntryCredit != p.Position.EntryCredit && PaperCosts.StopReviewRequired(done) && b.Ticket?.Kind == "close";
                Save(b with { Open = done, Ticket = invalidate ? null : b.Ticket });
                WarnStop(run, done, p);
            }
            else Save(b with { Closed = b.Closed.Select(c => c.Position.PositionId == id ? done : c).ToList() });
            if (!changed) continue;
            Record("costos", done, next, closing);
            if (!closing && done.Position.EntryCredit < p.Position.EntryCredit - 0.005 && done.Position.EntryCredit < next.LimitCredit - 0.005) Log(run, "Ejecución", "stop", "IBKR corrigió la entrada a un precio peor que el límite", $"Orden {reference}: {done.Position.EntryCredit:0.00}, con límite {next.LimitCredit:0.00}. Revisala en TWS.", position: id);
            if (p.Position.Status == "CLOSED" && p.Position.RealizedPnl is double was && p.Costs.Final && done.Position.RealizedPnl is double net && Math.Abs(net - was) >= 0.005) Log(run, "Cierre", "stop", $"IBKR corrigió una ejecución: de {was:+0.00;−0.00} a {net:+0.00;−0.00} USD", $"Orden {reference}.", position: id);
            else if (done.Position.Status == "CLOSED" && done.Costs.Final) Log(run, "Cierre", "ok", $"Resultado definitivo: {done.Position.RealizedPnl:+0.00;−0.00} USD", $"Comisión informada por IBKR: {done.Costs.TotalUsd:0.00} USD.", position: id);
        }
    }

    /// <summary>Una orden viva: se consulta; si pasaron diez minutos sin ejecutarse, se cancela. Nunca se reenvía.</summary>
    private async Task ResolveAsync(string run, CancellationToken ct)
    {
        var b = Book(); var o = b.Pending!; var broker = Broker(b);
        var r = await SafeAsync(() => broker.PollAsync(o.Ref, ct), o.Ref);
        if (r.State is "working" or "unknown" && Now - o.SentAt > OrderLife)
        {
            if (o.CancelAskedAt == null)
            {
                Log(run, "Orden", "stop", "Se pide cancelarla: diez minutos sin ejecutarse", $"Referencia {o.Ref}.");
                o = o with { CancelAskedAt = Now }; Save(Book() with { Pending = o });
            }
            r = await SafeAsync(() => broker.CancelAsync(o.Ref, ct), o.Ref);
        }
        await ApplyAsync(run, o, r);
    }

    /// <summary>
    /// Simulado y sin un cierre confiable: la posición sigue abierta, con su riesgo y sin resultado, hasta que el dato se confirme solo o el trader lo
    /// verifique (<see cref="VerifySettlementAsync"/>). Se anota al empezar y cuando cambia el motivo.
    /// </summary>
    private void Hold(string run, PaperPosition open, PaperAccount.SettlementPrice price, int dte, bool manual)
    {
        var now = Now; var was = open.Settlement; int checks = (was?.Checks ?? 0) + (manual && was != null ? 0 : 1);
        var next = PaperAccount.NextSettlementCheck(checks, now);
        var hold = new SettlementHold(SettlementHold.Pending, price.Reason!, price.Detail, was?.Since ?? now, now, checks) { SeenClose = price.Seen, NextCheckAt = next };
        if (manual || was?.Reason != hold.Reason) Log(run, "Seguimiento", "stop", "Liquidación pendiente de verificación", $"{price.Detail} No se registra resultado, el riesgo sigue ocupado y no se abre nada nuevo.", position: open.Position.PositionId);
        if (next == null && was?.NextCheckAt != null) Log(run, "Seguimiento", "stop", "La liquidación espera al trader", "Se dejó de reintentar sola: hay que cargar el cierre de SPY verificado.", position: open.Position.PositionId);
        Save(Book() with { Ticket = null, Open = open with { Settlement = hold, Position = open.Position with { CurrentDte = dte, UnrealizedPnl = null, ValuationProblems = new() { "liquidación pendiente de verificación" }, UpdatedAt = now } } });
    }

    /// <summary>Cierra una vencida. Con resultado queda verificada; en IBKR queda pendiente del que figura en TWS, y mientras tanto cuenta como pérdida máxima.</summary>
    private void Settled(string run, PaperPosition open, double? debit, string detail, string? evidence, DateTime now)
    {
        var b = Book(); var was = open.Settlement;
        var closed = Closed(open, debit, ShadowFillSimulator.ExpirationReason, now); bool known = closed.RealizedPnl != null;
        // «Verificada» sin nada previo no aporta: sólo se guarda si estuvo pendiente o si queda pendiente.
        var mark = known ? was == null ? null : was with { State = SettlementHold.Verified, ResolvedAt = now, NextCheckAt = null, Evidence = evidence }
            : new SettlementHold(SettlementHold.PendingBroker, "resultado_de_tws", "Venció y falta el resultado que figura en TWS.", was?.Since ?? now, now, was?.Checks ?? 0);
        Save(b with { Open = null, Ticket = null, AccountState = null, Closed = b.Closed.Append(open with { Position = closed, Settlement = mark }).TakeLast(500).ToList() });
        Result(Book().Closed[^1], "cierre_spy");
        Log(run, "Cierre", known ? "ok" : "stop", closed.RealizedPnl is double end ? $"Venció: {end:+0.00;−0.00} USD" : "Venció, sin resultado", detail, position: closed.PositionId);
    }

    /// <summary>
    /// El trader verificó en otra fuente el cierre de SPY del vencimiento. Sólo para el simulado: en IBKR manda lo que diga el bróker. Si no cabe en la rueda
    /// de esa fecha, si no hay con qué contrastarlo o si es el mismo que quedó en duda, hay que confirmarlo aparte; nunca queda sin salida.
    /// </summary>
    public Task VerifySettlementAsync(double spyClose, string source, CancellationToken ct, bool confirm = false) => ActAsync("Verificar liquidación", async () =>
    {
        var b = Book(); var open = b.Open; var text = source?.Trim() ?? "";
        if (open?.Settlement is not { State: SettlementHold.Pending }) throw new PracticeException("No hay una liquidación pendiente de verificación.");
        if (Broker(b).NeedsConfirmation) throw new PracticeException("En IBKR el resultado sale de la cuenta, no de un cierre cargado a mano.");
        if (text.Length is < 5 or > 300) throw new PracticeException("Indicá de dónde sale ese cierre.");
        if (!double.IsFinite(spyClose) || spyClose <= 0) throw new PracticeException("El cierre no es válido.");
        var expiration = open.Position.Legs[0].Expiration!; List<DailyBar>? spy = null;
        try { (await market.BarsAsync(ct)).Bars.TryGetValue(TradeUniverse.Spy, out spy); } catch (Exception ex) when (!ct.IsCancellationRequested) { logger.LogWarning(ex, "Ciclo paper: sin velas para contrastar"); }
        // La rueda más cercana acota un error de tipeo aunque falte la de esa fecha.
        static int Day(string d) => DateOnly.Parse(d, System.Globalization.CultureInfo.InvariantCulture).DayNumber;
        var near = spy?.Where(x => x.Close > 0).OrderBy(x => Math.Abs(Day(x.Date) - Day(expiration))).FirstOrDefault();
        if (near != null && Math.Abs(spyClose / near.Close - 1) > 0.25) throw new PracticeException($"Está a más de 25 % del cierre del {near.Date} ({near.Close:0.00}): revisalo.");
        var bar = near?.Date == expiration ? near : null;
        string? doubt = bar == null ? "no hay vela de SPY de esa fecha para contrastarlo" : spyClose < bar.Low - 0.01 || spyClose > bar.High + 0.01 ? $"ese día SPY se movió entre {bar.Low:0.00} y {bar.High:0.00}"
            : open.Settlement.SeenClose is double seen && Math.Abs(seen - spyClose) < 0.005 ? "es el mismo cierre que quedó en duda" : null;
        if (doubt != null && !confirm) throw new PracticeException($"Revisalo y confirmalo: {doubt}.");
        if (doubt != null) text += $" (confirmado aunque {doubt})";
        var debit = OptionPayoff.Debit(open.Position.Legs.Select(l => (l.Side, l.Type, l.Strike)), spyClose);
        Settled(NewRun(), open, debit, $"Cierre de SPY {spyClose:0.00}, verificado por el trader: {text}", $"{spyClose:0.00}: {text}", Now);
    }, ct);

    private async Task ManageAsync(string run, bool manual, AccountCheck account, CancellationToken ct, bool onlyWatch = false)
    {
        var b = Book(); var open = b.Open!; var p = open.Position; var now = Now;
        var expiration = p.Legs[0].Expiration!;
        int dte = DateOnly.Parse(expiration, System.Globalization.CultureInfo.InvariantCulture).DayNumber - TradeMarket.TodayNy(now).DayNumber;
        if (onlyWatch && dte < 0) return;
        if (dte < 0)
        {
            // Venció con la PC apagada: se liquida con el cierre de SPY de esa fecha, nunca con el precio de hoy, y sólo si ese cierre es confiable.
            bool simulated = account.State == "no_aplica";
            if (simulated && !manual && open.Settlement is { State: SettlementHold.Pending } waiting && !(waiting.NextCheckAt <= now)) return;
            List<DailyBar>? spy = null;
            try { (await market.BarsAsync(ct)).Bars.TryGetValue(TradeUniverse.Spy, out spy); }
            catch (Exception ex) when (!ct.IsCancellationRequested) { logger.LogWarning(ex, "Ciclo paper: sin cierres para liquidar"); }
            var price = PaperAccount.PriceFor(spy, expiration, market.ReadAfterSession(expiration));
            if (simulated && price.Reason != null) { Hold(run, open, price, dte, manual); return; }
            var (done, settled, detail) = PaperAccount.Settle(p, price.Close, account);
            if (!simulated && price.Reason != null) detail += price.Seen is double seen ? $" El cierre de SPY que llega ({seen:0.00}) está en duda: no lo uses de referencia." : "";
            if (!done)
            {
                if (manual || p.ValuationProblems?.FirstOrDefault() != detail) Log(run, "Seguimiento", "stop", "Venció y todavía no se puede liquidar", detail, position: p.PositionId);
                Save(b with { Open = open with { Position = p with { CurrentDte = dte, ValuationProblems = new() { detail } } } });
                return;
            }
            Settled(run, open, settled, detail, simulated ? "Cierre diario de SPY" : null, now);
            return;
        }
        // La fecha de salida no depende de los precios: se avisa aunque falte alguno. Avisar no es cerrar.
        var plan = open.ExitPlan!; int exitDte = plan.Dte(expiration);
        if (dte <= exitDte && open.ExitDueSince == null)
        {
            open = open with { ExitDueSince = plan.Effective, Position = p = p with { CurrentDte = dte } }; Save(b = b with { Open = open });
            Log(run, "Seguimiento", "stop", "Llegó la fecha de salida: seguís adentro", $"Manda {plan.Why} ({plan.Effective}). La posición sigue abierta hasta que se ejecute un cierre.", position: p.PositionId);
        }
        var chain = await PricesAsync(() => market.LegsAsync(expiration, p.Legs.Select(l => l.Strike), ct));
        double spot = chain.Spot; string spyNow = chain.SpotIsClose ? $"SPY sin cotización (último cierre {spot:0.00})" : $"SPY {spot:0.00}";
        var debit = TradeStructures.CloseDebit(p.Legs, chain.Rows);
        void Keep(string moment, double? net, string? why = null) => Record(() => Photo(moment, "close", p.Structure, expiration, p.Legs.Select(l => (l.Side, l.Type, l.Strike)), chain, -debit, -TradeStructures.CloseMid(p.Legs, chain.Rows)) with { PositionId = p.PositionId, OrderRef = open.OrderRef, Dte = dte, Reason = why, Pnl = net });
        if (debit is not double value)
        {
            Keep("seguimiento", null);
            var lost = p.Legs.Where(l => chain.Rows.FirstOrDefault(r => r.Strike == l.Strike && r.Type == (l.Type == "PUT" ? "P" : "C")) is not { Quoted: true }).Select(l => $"{l.Strike:0.##}{l.Type[0]}").ToList();
            string missing = "falta la cotización de " + (lost.Count == 0 ? "una pata" : string.Join(" y ", lost));
            if (p.ValuationProblems?.FirstOrDefault() != missing || manual) Log(run, "Seguimiento", "stop", "No se pudo valuar", $"{char.ToUpperInvariant(missing[0]) + missing[1..]}. Se reintenta. Objetivo y stop no se pueden revisar; la fecha de salida, sí.", position: p.PositionId);
            // La asignación se mira con las patas que sí cotizan.
            var risks = PaperAccount.Alerts(p, chain.Rows, spot, TradeMarket.TodayNy(now));
            Save(b with { Open = open with { Alerts = risks, Position = p with { CurrentDte = dte, UnrealizedPnl = null, ValuationProblems = new() { missing } } } });
            foreach (var a in risks.Where(a => open.Alerts.All(x => x.Id != a.Id))) Log(run, "Seguimiento", "stop", "Riesgo de vencimiento o asignación", a.Text, position: p.PositionId);
            return;
        }
        double pnl = PaperExecutions.Net(open, value); bool first = p.LastValuedAt == null; var stamps = PaperExecutions.Quotes(p.Legs.Select(l => (l.Side, l.Type, l.Strike)), chain.Rows).Select(q => q.QuotedAt).ToList();
        var valued = p with { CurrentDte = dte, LastSpreadValue = value, UnrealizedPnl = pnl, LastValuedAt = now, ValuationProblems = null, UpdatedAt = now };
        var marks = open.Marks.Count == 0 || now - open.Marks[^1].At >= TimeSpan.FromMinutes(30) || manual ? open.Marks.Append(new PaperMark(now, pnl, chain.SpotIsClose ? null : spot)).TakeLast(MaxMarks).ToList() : open.Marks;
        var alerts = PaperAccount.Alerts(p, chain.Rows, spot, TradeMarket.TodayNy(now));
        if (chain.SpotIsClose) alerts.Add(new("spy_sin_cotizacion", "media", $"SPY no cotiza: el riesgo de asignación se mira con el último cierre, {spot:0.00}."));
        DateTime? oldest = stamps.All(t => t != null) ? stamps.Min() : null; var exits = ExitsFor(p.EntryCredit, exitDte);
        // Un objetivo exige precios vigentes. La fecha y el control preventivo del stop son independientes.
        if (!PaperLimits.Fresh(chain.AsOf, Now) || PaperCosts.OldLegs(p.Legs.Select(l => (l.Type, l.Strike)), chain.Rows, Now) != null)
            exits = exits with { TakeProfit = null };
        bool reviewStop = PaperCosts.StopReviewRequired(open);
        if (reviewStop) exits = exits with { StopLoss = null };
        var reason = ShadowFillSimulator.EvaluateExits(valued, exits, value, dte); var stop = open.Stop; (string Title, string Detail)? said = null;
        if (reason != "STOP_LOSS")
        {
            if (stop is { ConfirmedAt: null }) said = ("La pérdida límite no se confirmó", $"La segunda lectura da {pnl:+0.00;−0.00} USD. Fue un precio momentáneo o se recuperó.");
            stop = null;
        }
        else if (stop is not { ConfirmedAt: not null })
        {
            if (stop?.Waiting(now) == true && stop.Confirms(oldest, now)) { stop = stop with { ConfirmedAt = now }; said = ("Pérdida límite confirmada", $"Dos lecturas seguidas; la primera, hace {(now - stop.SeenAt).TotalSeconds:0} s. Cerrar costaba {stop.Cost:0.00} y ahora {value:0.00}."); }
            else
            {
                if (stop?.Waiting(now) != true) { stop = new(now, value); said = ("Alerta preventiva: tocó la pérdida límite", $"Cerrar ahora da {pnl:+0.00;−0.00} USD. Se vuelve a leer en segundos para confirmarlo."); }
                reason = ShadowFillSimulator.EvaluateExits(valued, exits with { StopLoss = null }, value, dte);   // lo demás no espera
                alerts.Add(new(StopCheck.Alert, "media", $"Tocó la pérdida límite ({pnl:+0.00;−0.00} USD). Falta confirmarlo con otra lectura."));
            }
        }
        Save(b with { Open = open with { Position = valued, Marks = marks, Alerts = alerts, QuotedAt = oldest, Stop = stop } });
        if (said is { } s) Log(run, "Seguimiento", reason == "STOP_LOSS" || stop != null ? "stop" : "ok", s.Title, s.Detail, position: p.PositionId);
        foreach (var a in alerts.Where(a => a.Id != StopCheck.Alert && open.Alerts.All(x => x.Id != a.Id))) Log(run, "Seguimiento", "stop", "Riesgo de vencimiento o asignación", a.Text, position: p.PositionId);
        if ((reason is null or "TAKE_PROFIT" or "TIME_EXIT") && Broker(b).NeedsConfirmation && alerts.Any(a => a.Severity == "alta")) reason = "ASSIGNMENT_RISK";
        if (first) Keep("abrir", pnl);
        if (!first || reason != null) Keep(reason == null ? "seguimiento" : "evaluar salida", pnl, reason);
        if (reason == null)
        {
            if (stop != null) return;   // ya quedó dicho que falta confirmar
            if (manual || marks.Count != open.Marks.Count) Log(run, "Seguimiento", "ok", $"Sigue abierta: {pnl:+0.00;−0.00} USD", $"{spyNow}, faltan {dte} días. Ninguna regla de salida se cumplió.", position: p.PositionId);
            return;
        }
        // La fecha y los riesgos se siguen mostrando. Sólo el trader puede preparar un cierre.
        if (reviewStop) return;
        if (onlyWatch) { if (marks.Count != open.Marks.Count) Log(run, "Seguimiento", "stop", "Corresponde cerrar y hay un cierre sin confirmar", $"{ExitName(reason)} No se manda otro: primero hay que saber qué pasó con ése.", position: p.PositionId); return; }
        // Sin la posición confirmada en la cuenta no se prepara un cierre: podría abrir una al revés.
        if (!account.Ok) { if (manual || marks.Count != open.Marks.Count) Log(run, "Seguimiento", "stop", "Corresponde cerrar y no se puede", $"{ExitName(reason)} {account.Detail}", position: p.PositionId); return; }
        await CloseAsync(run, reason, value, chain, ct);
    }

    /// <summary>El trader confirma, con lo que muestra TWS, el precio de una entrada estimada. Rehace la pérdida máxima y la valuación.</summary>
    public Task EntryPriceAsync(double credit, CancellationToken ct) => ActAsync("Precio de entrada", () =>
    {
        var b = Book(); var open = b.Open ?? throw new PracticeException("No hay una posición abierta.");
        if (b.Pending != null) throw new PracticeException("Hay una orden en curso: esperá su resultado.");
        var order = open.EstimatedEntry ?? throw new PracticeException("El precio de entrada ya es definitivo: no se cambia.");
        if (!(Math.Abs(credit - open.Position.EntryCredit) <= 0.10)) throw new PracticeException($"No coincide con el costo que informa IBKR, cerca de {open.Position.EntryCredit:0.00}. Revisalo en TWS.");
        string run = NewRun();
        var p = TradeStructures.Open(Filled(order, credit), open.Position.EntryAt, "paper:" + b.Broker) with { PositionId = open.Position.PositionId, CurrentDte = open.Position.CurrentDte, UnrealizedPnl = null };
        Log(run, "Ejecución", "ok", "Precio de entrada confirmado por el trader", $"De {open.Position.EntryCredit:0.00} estimado a {credit:0.00}.", position: p.PositionId);
        var corrected = open with { Position = p, EstimatedEntry = null };
        Save(b with { Open = corrected, Ticket = null });
        WarnStop(run, corrected, open);
        if (credit < order.Structure.Credit - 0.005) Block(run, "orden_alterada", $"Orden {order.Ref}: se ejecutó a {credit:0.00}, peor que el límite confirmado de {order.Structure.Credit:0.00}.");
        return Task.CompletedTask;
    }, ct);

    /// <summary>
    /// Carga una sola vez el resultado de un cierre que quedó sin informar: el precio de cierre por acción o, si hubo asignación u otra cosa que un precio
    /// no explica, el resultado en dólares con costos y el motivo.
    /// </summary>
    public Task PriceCloseAsync(string positionId, double? debit, CancellationToken ct, double? pnlUsd = null, string? note = null, bool confirm = false) => ActAsync("Precio de cierre", async () =>
    {
        var b = Book(); var c = b.Closed.FirstOrDefault(x => x.Position.PositionId == positionId) ?? throw new PracticeException("Esa operación no está cerrada.");
        if (c.Position.RealizedPnl != null) throw new PracticeException("Esa operación ya tiene resultado: no se cambia.");
        if ((debit == null) == (pnlUsd == null)) throw new PracticeException("Cargá el precio de cierre o el resultado en dólares, uno solo.");
        // Una vencida en IBKR no tiene resultado definitivo mientras la cuenta muestre opciones, acciones de una asignación u órdenes, o no conteste.
        if (c.Position.ExitReason == ShadowFillSimulator.ExpirationReason && c.Broker != SimulatedBroker.Id)
        {
            if (b.Broker != c.Broker) throw new PracticeException("Esa operación es de otro destino: volvé a elegirlo para reconciliarla.");
            if (await ReconcileAsync(NewRun(), ct) is { Ok: false } off) throw new PracticeException("Todavía no se puede dar por cerrada: " + (off.State == "sin_confirmar" ? "conectá IBKR Paper y probá de nuevo. " : "dejá la cuenta sin opciones, acciones ni órdenes ajenas y probá de nuevo. ") + off.Detail);
            b = Book();
        }
        string text = note?.Trim() ?? ""; PaperPosition priced;
        if (debit is double at)
        {
            if (c.EstimatedEntry != null) throw new PracticeException("El precio de entrada era estimado: cargá el resultado en dólares que figura en TWS.");
            if (!PaperAccount.PossibleClose(c.Position, at)) throw new PracticeException("El precio de cierre no es posible para esta estructura. Si hubo una asignación, cargá el resultado en dólares con el motivo.");
            priced = PaperExecutions.Apply(c with { Position = ShadowFillSimulator.Close(c.Position, at, c.Position.ExitReason ?? "EXTERNAL", c.Position.ExitAt ?? Now) });
        }
        else
        {
            priced = WithResult(c, pnlUsd, text, confirm);
        }
        if (c.Settlement is { } pending) priced = priced with { Settlement = pending with { State = SettlementHold.Verified, ResolvedAt = Now, Evidence = "Cuenta de IBKR reconciliada y resultado de TWS cargado por el trader" } };
        Log(NewRun(), "Cierre", "ok", $"Resultado cargado por el trader: {priced.Position.RealizedPnl:+0.00;−0.00} USD", debit is double d ? $"Cerró a {d:0.00}." : text, position: positionId);
        Save(b with { Closed = b.Closed.Select(x => x.Position.PositionId == positionId ? priced : x).ToList() });
        Result(priced, debit == null ? "usd_trader" : "precio_trader");
    }, ct);

    /// <summary>Un resultado en dólares, con motivo. Fuera de lo que la estructura puede dar hay que confirmarlo: sólo lo explica una asignación.</summary>
    private static PaperPosition WithResult(PaperPosition c, double? pnlUsd, string note, bool confirm)
    {
        if (pnlUsd is not double usd || !double.IsFinite(usd) || Math.Abs(usd) > 100_000) throw new PracticeException("Falta el resultado en dólares, o no es válido.");
        if (note.Length is < 10 or > 500) throw new PracticeException("Explicá en una línea de dónde sale ese resultado.");
        var (min, max) = OptionPayoff.DebitRange(c.Position.Legs.Select(l => (l.Side, l.Type, l.Strike)).ToList());
        double worst = ShadowFillSimulator.Pnl(c.Position, max) - 10, best = ShadowFillSimulator.Pnl(c.Position, min) + 10;
        if (!confirm && !(usd >= worst && usd <= best)) throw new PracticeException($"Esa estructura da entre {worst:0} y {best:0} USD. Si fue por una asignación, confirmá el resultado.");
        return c with { Position = c.Position with { RealizedPnl = Math.Round(usd, 2) }, ResultNote = note };
    }

    /// <summary>
    /// El trader revisó la inconsistencia. Sólo se levanta si en este momento la cuenta coincide. Si quedó en duda una orden, tiene que decir si falta
    /// anotar su resultado (<paramref name="resultMissing"/>) y, si falta, cargarlo: una pérdida no puede quedar fuera del libro.
    /// </summary>
    public Task UnblockAsync(CancellationToken ct, bool? resultMissing = null, double? pnlUsd = null, string? note = null, bool confirm = false, DateTime? seenAt = null) => ActAsync("Revisar inconsistencia", async () =>
    {
        string run = NewRun(); var blocked = Book().Blocked ?? throw new PracticeException("No hay nada frenado.");
        if (seenAt is DateTime seen && Math.Abs((seen.ToUniversalTime() - blocked.At).TotalMilliseconds) > 1) throw new PracticeException("La inconsistencia cambió: revisá la actual antes de levantarla.");
        if (Book().Pending != null) throw new PracticeException("Hay una orden en curso: primero hay que resolverla.");
        if (await ReconcileAsync(run, ct) is { Ok: false } off) throw new PracticeException("Sigue frenado. " + off.Detail);
        if (blocked.Order != null && resultMissing == null) throw new PracticeException("Mirá en TWS si esa orden se ejecutó y si falta anotar su resultado.");
        var b = Book();
        if (blocked.Order is { } o && resultMissing == true)
        {
            if (b.Open?.OrderRef == o.Ref || b.Closed.Any(c => c.OrderRef == o.Ref)) throw new PracticeException("Esa orden ya está en el libro: no falta anotar su resultado.");
            if (o.Kind != "open") throw new PracticeException("Era un cierre: se registra con «cerrada desde TWS».");
            var p = TradeStructures.Open(o.Structure, o.SentAt, "paper:" + b.Broker);
            var lost = WithResult(new PaperPosition(Unpriced(p, "EXTERNAL", Now), o.Thesis, b.Broker, o.Ref, new(), o.Situations), pnlUsd, note?.Trim() ?? "", confirm);
            Log(run, "Cierre", "ok", $"Resultado cargado por el trader: {lost.Position.RealizedPnl:+0.00;−0.00} USD", lost.ResultNote, position: p.PositionId);
            b = b with { Closed = b.Closed.Append(lost).TakeLast(500).ToList(), EntryDates = b.EntryDates.Append(TradeMarket.TodayNy(o.SentAt).ToString("yyyy-MM-dd")).TakeLast(60).ToList() };
        }
        // Con el resultado ya cargado a mano, una respuesta tardía de esa orden no puede anotarla otra vez.
        if (blocked.Order is { } seen2 && resultMissing == true) b = b with { Watched = b.Watched.Where(w => w.Order.Ref != seen2.Ref).ToList() };
        Save(b with { Blocked = null });
        if (blocked.Order != null && resultMissing == true) Result(b.Closed[^1], "usd_trader");
        Log(run, "Control", "ok", "Inconsistencia revisada por el trader", $"Era: {blocked.Detail}");
    }, ct);

    private const string CancelName = "Cancelar orden";
    /// <summary>El trader cancela la orden que tenía a la vista; si es otra, no la toca. Si justo se ejecutó, vale la ejecución.</summary>
    public Task CancelPendingAsync(CancellationToken ct, string? reference = null) => PendingAsync(CancelName, reference, (broker, o) => broker.CancelAsync(o.Ref, ct), ct);

    /// <summary>El trader pide destrabar una orden sin confirmar: decide lo que muestra la cuenta, no él ni GaleCore.</summary>
    public Task ResolvePendingAsync(CancellationToken ct, string? reference = null) => PendingAsync("Destrabar orden", reference, (broker, o) =>
        Now - o.SentAt < PaperAccount.Settling ? throw new PracticeException("Se envió hace menos de dos minutos: esperá.") : broker.ResolveAsync(o, ct), ct);

    private Task PendingAsync(string name, string? reference, Func<IPaperBroker, PaperOrder, Task<OrderResult>> ask, CancellationToken ct) => ActAsync(name, async () =>
    {
        if (!Owns()) throw new PracticeException(NotOwner);
        var o = Book().Pending ?? throw new PracticeException("No hay ninguna orden en curso.");
        if (reference != null && o.Ref != reference) throw new PracticeException("La orden en curso cambió: revisá la actual.");
        string run = NewRun(); Log(run, "Orden", "ok", $"Pedido del trader: {name.ToLowerInvariant()}", $"Referencia {o.Ref}.");
        if (name == CancelName && o.CancelAskedAt == null) { o = o with { CancelAskedAt = Now }; Save(Book() with { Pending = o }); }
        var r = await SafeAsync(() => ask(Broker(Book()), o), o.Ref);
        await ApplyAsync(run, o, r);
        if (Book().Pending != null) throw new PracticeException(r.State == "working" ? "La orden sigue viva en IBKR." : $"Sigue sin confirmar: {r.Message}.");
    }, ct);

    /// <summary>
    /// La posición se cerró desde TWS. Sólo se acepta si IBKR confirma que ya no tiene ninguna pata. <paramref name="debit"/> es el precio de cierre que
    /// el trader vio, por acción; sin él queda cerrada y sin resultado, nunca en cero.
    /// </summary>
    public Task ClosedOutsideAsync(double? debit, CancellationToken ct, string? positionId = null) => ActAsync("Cerrada desde TWS", async () =>
    {
        if (!Owns()) throw new PracticeException(NotOwner);
        string run = NewRun(); var open = Book().Open ?? throw new PracticeException("No hay una posición abierta.");
        if (positionId != null && open.Position.PositionId != positionId) throw new PracticeException("La posición abierta cambió: revisá la actual.");
        var account = await ReconcileAsync(run, ct);
        if (account.State != "cerrada_afuera") throw new PracticeException("IBKR no confirma que esté cerrada. " + account.Detail);
        if (debit is double d && !PaperAccount.PossibleClose(open.Position, d)) throw new PracticeException("El precio de cierre no es posible para esta estructura.");
        var b = Book(); var now = Now;
        var gone = PaperExecutions.Apply(open with { Position = Closed(open, debit, "EXTERNAL", now) }); var closed = gone.Position;
        Save(b with { Open = null, Ticket = null, AccountState = null, Closed = b.Closed.Append(gone).TakeLast(500).ToList() });
        Result(gone, "precio_trader");
        Log(run, "Cierre", closed.RealizedPnl == null ? "stop" : "ok", "Cerrada desde TWS", closed.RealizedPnl is double pnl ? $"{pnl:+0.00;−0.00} USD, con el precio que cargó el trader." : "Sin precio de cierre: no se cuenta como resultado.", position: closed.PositionId);
    }, ct);

    /// <summary>Salidas según se haya cobrado o pagado: en crédito son % del crédito; en débito, % de lo pagado.</summary>
    public static DeterministicExits ExitsFor(double entryCredit, int exitDte = PaperLimits.ExitDte) => new()
    {
        TakeProfit = entryCredit >= 0 ? new TakeProfitExit { PctOfCredit = PaperLimits.TakeProfitPct } : new TakeProfitExit { PctOfCost = PaperLimits.TakeProfitPct },
        StopLoss = entryCredit >= 0 ? new StopLossExit { PctOfCredit = PaperLimits.StopLossPct } : new StopLossExit { PctOfCost = PaperLimits.DebitStopPct },
        TimeExit = new TimeExit { MaxDte = exitDte },
    };

    /// <summary>Cierra la posición que el trader tenía a la vista; si es otra, no la toca.</summary>
    public Task CloseNowAsync(string positionId, CancellationToken ct) => ActAsync("Cerrar posición", async () =>
    {
        var b = Book();
        if (b.Open == null) throw new PracticeException("No hay una posición abierta.");
        if (b.Open.Position.PositionId != positionId) throw new PracticeException("La posición abierta cambió: revisá la actual antes de cerrarla.");
        if (b.Open.Settlement is { State: SettlementHold.Pending }) throw new PracticeException("Ya venció: falta verificar su liquidación.");
        if (b.Pending != null) throw new PracticeException("Hay una orden en curso: esperá su resultado.");
        if (TradeMarket.Phase(Now) != "abierto") throw new PracticeException("El mercado está cerrado: no hay precio para cerrar.");
        var run = NewRun(); var status = await StatusAsync(Broker(b), ct);
        if (!status.Ready) throw new PracticeException($"No se puede cerrar. {status.Name}: {status.Detail}.");
        if (await ReconcileAsync(run, ct) is { Ok: false } off) throw new PracticeException("No se puede cerrar. " + off.Detail);
        var chain = await PricesAsync(() => market.LegsAsync(b.Open.Position.Legs[0].Expiration!, b.Open.Position.Legs.Select(l => l.Strike), ct));
        var debit = TradeStructures.CloseDebit(b.Open.Position.Legs, chain.Rows) ?? throw new PracticeException("Falta la cotización de una pata.");
        await CloseAsync(run, "MANUAL", debit, chain, ct);
    }, ct);

    private async Task CloseAsync(string run, string reason, double debit, TradeChain chain, CancellationToken ct)
    {
        var b = Book(); var open = b.Open!; var broker = Broker(b);
        var view = CloseView(open, debit, chain);
        // Un cierre pedido por una persona se confirma siempre: primero ve límite, hora y resultado estimado.
        // Con un precio viejo tampoco sale solo en el simulado.
        if (broker.NeedsConfirmation || reason == "MANUAL" || PaperCosts.OldLegs(view, chain.Rows, Now) != null)
        {
            // La regla avisa una vez: mientras la orden preparada siga vigente no se repite.
            // Un motivo más urgente sí reemplaza al que estaba: un objetivo preparado no puede tapar un stop. Lo que pidió el trader no se reemplaza.
            // Un borrador de entrada nunca tapa un cierre.
            if (reason != "MANUAL" && b.Ticket is { Kind: "close" } t && Now < t.ExpiresAt && Urgency(reason) <= Urgency(t.Reason)) return;
            Record("preparar cierre", "close", view, chain, open, Offer(run, "close", view, open.Thesis, new(), reason, new(), trader: reason == "MANUAL"), null, reason);
            if (PaperAccount.OverWidth(open.Position, debit) is { } over) Log(run, "Orden", "stop", "El cierre preparado paga de más", over, position: open.Position.PositionId);
            return;
        }
        await SendAsync(run, "close", view, open.Thesis, open.Position.PositionId, reason, new(), chain, null, ct);
    }

    /// <summary>La orden de cierre es la misma estructura con las patas invertidas: cobrar −débito.</summary>
    private static StructureView CloseView(PaperPosition open, double debit, TradeChain chain)
    {
        var inverse = open.Position.Legs.Select(l => new StructureLeg(l.Side == "SELL" ? "BUY" : "SELL", l.Type == "PUT" ? "P" : "C", l.Strike)).ToList();
        var legs = inverse.Select(l => chain.Rows.First(r => r.Type == l.Type && r.Strike == l.Strike) is var r ? new CandidateLeg { Side = l.Side, Type = l.Type == "P" ? "PUT" : "CALL", Strike = l.Strike,
            Expiration = open.Position.Legs[0].Expiration, OccSymbol = r.Occ, StreamerSymbol = r.Streamer, Bid = r.Bid, Ask = r.Ask, Delta = r.Delta, Quantity = 1 } : null!).ToList();
        return PaperCosts.Read(new StructureView { Structure = open.Position.Structure, Expiration = open.Position.Legs[0].Expiration!, Dte = open.Position.CurrentDte ?? 0, Legs = legs, Credit = -debit, NaturalCredit = -debit, MidCredit = -(TradeStructures.CloseMid(open.Position.Legs, chain.Rows) ?? debit) }, chain);
    }

    private static int Urgency(string? reason) => reason switch { "ASSIGNMENT_RISK" => 4, "STOP_LOSS" => 3, "MANUAL" => 5, "TIME_EXIT" => 1, _ => 0 };

    internal static string ExitName(string? r) => r switch
    {
        "TAKE_PROFIT" => $"Llegó a {PaperLimits.TakeProfitPct:0} % de la ganancia buscada.", "STOP_LOSS" => "Llegó a la pérdida límite.", "TIME_EXIT" => "Llegó la fecha de salida.",
        "MANUAL" => "Cierre pedido por el trader.", "EXPIRATION" => "Venció.", "EXTERNAL" => "Cerrada desde TWS.", "ASSIGNMENT_RISK" => "Riesgo de asignación.", _ => r ?? "",
    };

    public static string Name(string s) => s switch
    {
        "put_credit_spread" => "Put spread vendido", "call_credit_spread" => "Call spread vendido", "iron_condor" => "Iron condor", "call_debit_spread" => "Call spread comprado", "put_debit_spread" => "Put spread comprado", _ => s,
    };

    private static string Describe(StructureView v) => $"{Name(v.Structure)} {v.Expiration} " + string.Join(" / ", v.Legs.Select(l => $"{(l.Side == "SELL" ? "−" : "+")}{l.Strike:0.##}{l.Type[0]}"));
}
