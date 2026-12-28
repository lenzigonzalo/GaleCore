using DataFeed.Application.App.Runtime;
using DataFeed.Application.App.Runtime.Contracts;
using Microsoft.Extensions.Logging;

namespace DataFeed.Application.App.Trade;

public record PaperView(PaperBook Book, List<BrokerStatus> Brokers, List<PaperEvent> Events, double Realized, string Phase, string? NextRun, object Limits,
    AccountCheck Account, PaperTicketState? TicketState, PaperOpenState? OpenState, int UnpricedCloses, string? ReadOnly, string? EntryBlocked, PaperCapabilities Capabilities, PaperProcess Process, PaperResults Results);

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

    /// <summary>Horas de Nueva York en las que se evalúa una entrada.</summary>
    public static readonly TimeSpan[] EntrySlots = { new(10, 5, 0), new(12, 0, 0), new(14, 30, 0) };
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
        var changes = Transitions(Book(), b);
        if (changes.Count > 0) b = b with { Seq = Book().Seq + 1 };
        if (changes.Count > 0 && !files.AppendArchiving(Path.Combine(Path.GetDirectoryName(file)!, "transitions.jsonl"), new PaperTransition(b.Seq, Now, Who, changes), Now)) throw new InvalidOperationException("El registro de transiciones no admite más: no se opera.");
        if (File.Exists(file)) File.Copy(file, file + ".bak", true);
        files.Write(file, b); _book = b;
        Nudge();
    }

    public static List<string> Transitions(PaperBook a, PaperBook b)
    {
        var x = new List<string>();
        void On(string name, string? from, string? to) { if (from != to) x.Add($"{name}: {from ?? "—"} → {to ?? "—"}"); }
        On("ciclo", a.Enabled ? "encendido" : "apagado", b.Enabled ? "encendido" : "apagado"); On("destino", a.Broker, b.Broker);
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
    /// Orden viva: cada minuto con la bolsa abierta, cada cinco durante la hora posterior al cierre y después en la próxima apertura. Posición: cada cinco
    /// minutos con la bolsa abierta. Sin nada abierto y encendido: a la hora exacta de la próxima evaluación. Nunca dos corridas en menos de un minuto.
    /// </summary>
    public static DateTime? NextWake(PaperBook b, DateTime now, DateTime lastRun)
    {
        bool open = TradeMarket.Phase(now) == "abierto"; var today = TradeMarket.TodayNy(now); DateTime? due = null;
        if (b.Pending != null) due = open ? lastRun.AddMinutes(1) : TradeMarket.Phase(now) == "después" && now < TradeMarket.Utc(today, TradeMarket.CloseNy(today)).AddHours(1) ? lastRun.AddMinutes(5) : TradeMarket.NextOpen(now);
        else if (b.Open?.Settlement is { State: SettlementHold.Pending } hold) due = hold.NextCheckAt is not { } check ? null : open ? check : TradeMarket.NextOpen(now) is { } reopen && reopen > check ? reopen : check;
        else if (b.Open != null) due = open ? lastRun.AddMinutes(5) : TradeMarket.NextOpen(now);
        else if (b.Enabled)
        {
            var slots = EntrySlots.Where(t => t < LastEntry(now)).Select(t => (Id: $"{today:yyyy-MM-dd} {t:hh\\:mm}", At: TradeMarket.Utc(today, t)));
            if (TradeMarket.Phase(now) is "abierto" or "antes") due = slots.Where(s => s.Id != b.LastSlot && now < s.At.AddMinutes(3)).Select(s => (DateTime?)s.At).FirstOrDefault();
            due ??= TradeMarket.NextOpen(now) is DateTime next ? next.Date == now.Date && open ? null : TradeMarket.Utc(TradeMarket.TodayNy(next), EntrySlots[0]) : null;
        }
        if (due is not DateTime at) return null;
        var floor = lastRun.AddMinutes(1);
        return new[] { at, floor, now }.Max();
    }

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
        long bytes = files.Folder("paper") is { } d ? new DirectoryInfo(d).EnumerateFiles().Sum(x => x.Length) : 0;
        return new(b.Enabled, b.LastRunAt, events.FirstOrDefault() is { Outcome: "error" } e ? e.Detail : null, files.Root == null ? null : NextWake(b.LastRunAt ?? DateTime.MinValue), bytes) { Runs = _runs, Failures = _failures, LastOkAt = _lastOkAt, LastDurationMs = _lastMs };
    }
    private int _runs, _failures; private int? _lastMs; private DateTime? _lastOkAt;

    /// <summary>Estado del proceso para Plataforma: no lee la cuenta ni las órdenes de IBKR.</summary>
    public async Task<PaperProcess> ProcessAsync(CancellationToken ct)
    {
        var b = Book(); BrokerStatus? bridge = null;
        if (brokers.FirstOrDefault(x => x.NeedsConfirmation) is { } x) bridge = await x.StatusAsync(ct);
        return Process(b, Events()) with { Bridge = bridge };
    }

    /// <summary>El libro y cómo está contra la cuenta, sólo para leer. No concilia ni cambia nada.</summary>
    public async Task<(PaperBook Book, AccountCheck Account, BrokerAccount? Broker)> LedgerAsync(CancellationToken ct)
    {
        var b = Book(); var account = await Broker(b).AccountAsync(ct);
        return (b, PaperAccount.Compare(b, account, Now), account);
    }

    /// <summary>Por qué hoy no se podría abrir esta estructura, con los mismos controles que una orden; null si pasan. El precio se vuelve a leer al prepararla.</summary>
    public async Task<string?> EntryProblemAsync(StructureView v, TradeChain chain, CancellationToken ct)
    {
        if (files.Root != null && !Owns()) return NotOwner;
        var b = Book(); var bad = Risk(v, chain, b, await Broker(b).StatusAsync(ct), Now).FirstOrDefault(c => !c.Ok && c.Name != PaperAccount.PriceCheck);
        if (bad == null && PaperAccount.Compare(b, await Broker(b).AccountAsync(ct), Now) is { Ok: false } off) return off.Detail;
        return bad == null ? null : $"{bad.Name}: {bad.Detail}.";
    }

    public async Task<PaperView> ViewAsync(CancellationToken ct)
    {
        var b = Book(); var status = new List<BrokerStatus>();
        foreach (var x in brokers) status.Add(await x.StatusAsync(ct));
        var now = Now; var phase = TradeMarket.Phase(now);
        var next = b.Enabled && phase is "abierto" or "antes" ? EntrySlots.Where(t => t > TradeMarket.TimeNy(now) && t < LastEntry(now)).Select(t => t.ToString(@"hh\:mm")).FirstOrDefault() : null;
        var active = status.First(x => x.Id == b.Broker);
        var account = PaperAccount.Compare(b, await Broker(b).AccountAsync(ct), now);
        string? noPrices = _pricesFailedAt is DateTime failed && now - failed < TimeSpan.FromMinutes(2) ? PricesDown : null; var events = Events();
        string? readOnly = files.Root != null && !Owns() ? NotOwner : null;
        string? entry = readOnly ?? b.Blocked?.Detail ?? SettlementPending(b) ?? (Unpriced(b) > 0 ? "Hay un cierre sin precio cargado." : !active.Ready ? $"{active.Name}: {active.Detail}." : !account.Ok ? account.Detail : b.Pending != null ? "Hay una orden en curso." : b.Open != null ? "Ya hay una posición abierta." : noPrices);
        if (b.Ticket is { } ticket) b = b with { Ticket = PaperAccount.AsOf(ticket, now) };
        var openState = b.Open is { } o ? PaperAccount.OpenState(o, b, active, account, phase, now, noPrices) : null;
        var results = PaperAccount.Results(b, now);
        return new(b, status, events, results.RealizedUsd, phase, b.Enabled ? next : null,
            new { PaperLimits.MaxLossUsd, PaperLimits.MaxOpen, PaperLimits.EntriesPerDay, PaperLimits.MonthlyLossUsd, PaperLimits.ExitDte, PaperLimits.TakeProfitPct, PaperLimits.StopLossPct, PaperLimits.DebitStopPct },
            account, b.Ticket is { } t ? PaperAccount.TicketState(t, b, active, account, phase, now) : null, openState,
            Unpriced(b), readOnly, entry, PaperAccount.Capabilities(b, active, account, openState, entry, phase, readOnly), Process(b, events), results);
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
        if (enabled == b.Enabled && target == b.Broker) return;
        Log(NewRun(), "Control", "ok", enabled ? "Ciclo encendido" : "Ciclo apagado", $"Destino: {target}. {(enabled ? "" : "No abre nada nuevo; una posición abierta se sigue y se cierra igual.")}".Trim());
        Save(b with { Enabled = enabled, Broker = target, Ticket = target == b.Broker ? b.Ticket : null, AccountState = target == b.Broker ? b.AccountState : null, EnabledAt = enabled ? Now : null });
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
        var b = Book(); var checks = Risk(v, chain, b, await Broker(b).StatusAsync(ct), Now);
        var account = await ReconcileAsync(run, ct);
        if (account.State != "no_aplica") checks.Add(new("Cuenta", account.Ok, account.Detail));
        return checks;
    }

    /// <summary>
    /// Lo que toca ahora según el reloj: seguir lo abierto y, en los horarios de entrada, evaluar una. <paramref name="manual"/> evalúa ya
    /// (botón «Evaluar ahora»), con los mismos controles. <paramref name="offerOnly"/>: una entrada queda preparada en cualquier destino y espera a una persona.
    /// </summary>
    public async Task RunAsync(bool manual, PaperThesis? proposal, CancellationToken ct, bool offerOnly = false)
    {
        await _lock.WaitAsync(ct);
        string run = NewRun(); long start = System.Diagnostics.Stopwatch.GetTimestamp(); bool counts = false, ok = false;   // sólo cuenta la corrida de la dueña, y sólo es buena si terminó y tuvo lo que necesitaba
        try
        {
            if (files.Root == null) return;
            if (!Owns()) { if (manual) throw new PracticeException(NotOwner); return; }
            counts = true; _runs++; bool priced = true;
            var now = Now;
            if (TradeMarket.Phase(now) != "abierto")
            {
                // Una orden que quedó viva al cierre se sigue consultando: la decide el bróker, no el horario.
                if (Book().Pending != null) await ResolveAsync(run, ct);
                if (manual) Log(run, "Mercado", "no", "Mercado cerrado", "No se evalúa ni se opera con precios viejos.");
                ok = true; return;
            }
            Save(Book() with { LastRunAt = now });
            if (Book().Pending != null) await ResolveAsync(run, ct);
            if (Book().Pending == null && Book().Open != null)
            {
                // Primero la cuenta, que no depende de los precios; si faltan precios, igual se sabe qué hay en IBKR.
                var account = await ReconcileAsync(run, ct);
                try { await ManageAsync(run, manual, account, ct); }
                catch (Exception ex) when (ex is not (OperationCanceledException or PracticeException) && Book().Open != null)
                {
                    priced = false; logger.LogWarning(ex, "Ciclo paper: sin precios");
                    const string problem = "no llegan precios de mercado"; var o = Book().Open!;
                    if (manual || o.Position.ValuationProblems?.FirstOrDefault() != problem) Log(run, "Seguimiento", "stop", "Sin precios para valuar", "La cuenta se sigue comparando con IBKR; no se puede valuar ni preparar un cierre.", position: o.Position.PositionId);
                    Save(Book() with { Open = o with { Position = o.Position with { ValuationProblems = new() { problem } } } });
                }
            }
            var slot = EntrySlots.LastOrDefault(t => t <= TradeMarket.TimeNy(now));
            var slotId = slot == default ? null : $"{TradeMarket.TodayNy(now):yyyy-MM-dd} {slot:hh\\:mm}";
            // Una hora ya pasada hace más de 20 minutos no se recupera: se prendió tarde.
            bool due = Book().Enabled && slotId != null && Book().LastSlot != slotId && TradeMarket.TimeNy(now) - slot < TimeSpan.FromMinutes(20);
            if (due) Save(Book() with { LastSlot = slotId });
            if ((due || manual) && Book().Enabled && Book().Pending == null && Book().Open == null) await EnterAsync(run, proposal, offerOnly, ct);
            ok = priced;
        }
        catch (Exception ex) when (ex is not OperationCanceledException && Owns())
        {
            _failures++; logger.LogError(ex, "Ciclo paper: {Run}", run);
            try { Log(run, "Error", "error", "El ciclo se cortó", ex.Message); } catch (Exception inner) { logger.LogError(inner, "Ciclo paper: tampoco se pudo anotar"); }
        }
        finally { if (ok) _lastOkAt = Now; if (counts) _lastMs = (int)System.Diagnostics.Stopwatch.GetElapsedTime(start).TotalMilliseconds; _lock.Release(); }
    }

    private async Task EnterAsync(string run, PaperThesis? proposal, bool offerOnly, CancellationToken ct)
    {
        await Broker(Book()).StatusAsync(ct);   // si el puente dejó de reintentar, esto lo despierta mientras se leen los precios
        var state = await states.LiveAsync(ct, fresh: true);
        var bad = state.Health.Where(h => h.State is "stale" or "missing").ToList();
        if (bad.Count > 0) { Log(run, "Datos", "stop", "Datos insuficientes para decidir", string.Join("; ", bad.Select(h => $"{h.Name}: {h.Note ?? h.State}"))); return; }
        Log(run, "Datos", "ok", $"SPY {state.Spot:0.00}: datos al día", $"{state.Situations.Count} situaciones activas, {state.Situations.Count(s => s.New)} nuevas; {state.ExtremeChanges} de {state.MeasuredChanges} cambios extremos.");
        PaperThesis? thesis = proposal; string why = "";
        if (thesis == null) (thesis, why) = PaperPolicy.Decide(state);
        if (thesis == null) { Log(run, "Idea", "no", "No operar", why); return; }
        Log(run, "Idea", "ok", $"{Name(thesis.Structure)} ({thesis.Author})", thesis.Summary + " A favor: " + string.Join(" ", thesis.For) + (thesis.Against.Count > 0 ? " En contra: " + string.Join(" ", thesis.Against) : ""));

        var chain = await PricesAsync(() => market.ChainAsync(state.Spot, null, ct, fresh: true));
        var (legs, problem) = TradeStructures.Pick(thesis.Structure, chain.Rows, thesis.Delta, thesis.Width);
        var view = legs == null ? null : TradeStructures.Evaluate(thesis.Structure, chain.Expiry.Label, chain.Expiry.Dte, chain.Spot, chain.Rows, legs);
        if (view == null || view.Problem != null) { Log(run, "Estructura", "stop", "No se pudo armar", problem ?? view!.Problem); return; }
        Log(run, "Estructura", "ok", Describe(view), $"{(view.Credit >= 0 ? "Cobra" : "Paga")} {Math.Abs(view.Credit) * 100:0} USD; pierde como mucho {view.MaxLoss:0} USD más {view.Costs:0.00} de costos.");

        var broker = Broker(Book());
        var checks = await ChecksAsync(run, view, chain, ct);
        if (checks.Any(c => !c.Ok)) { Log(run, "Riesgo", "stop", "Frenada por riesgo", string.Join("; ", checks.Where(c => !c.Ok).Select(c => c.Detail)), checks); return; }
        Log(run, "Riesgo", "ok", "Controles aprobados", null, checks);

        var situations = state.Situations.Select(x => x.Id).ToList();
        if (broker.NeedsConfirmation || offerOnly) { Offer(run, "open", view, thesis, checks, null, situations); return; }
        await SendAsync(run, "open", view, thesis, null, null, situations, ct);
    }

    /// <summary>Cuánto vale una orden preparada: la del ciclo espera más porque el trader puede no estar mirando; igual se recontrola al confirmar.</summary>
    private static readonly TimeSpan CycleTicketLife = TimeSpan.FromMinutes(20), TraderTicketLife = TimeSpan.FromMinutes(3);

    private void Offer(string run, string kind, StructureView view, PaperThesis thesis, List<PaperCheck> checks, string? reason, List<string> situations, bool trader = false)
    {
        var b = Book(); var now = Now;
        if (b.Ticket is { } old) Log(run, "Orden", "no", now < old.ExpiresAt ? "Reemplaza a la orden que estaba preparada" : "La orden preparada anterior venció", $"{Describe(old.Structure)}, límite {old.Structure.Credit:0.00}.");
        var t = new PaperTicket(Guid.NewGuid().ToString("N"), kind, now, now + (trader ? TraderTicketLife : CycleTicketLife), view, thesis, checks, b.Broker, reason, situations);
        Save(b with { Ticket = t });
        Log(run, "Orden", t.Allowed ? "ok" : "stop", kind == "open" ? "Orden preparada, espera confirmación" : "Cierre preparado, espera confirmación", $"{Describe(view)}, límite {view.Credit:0.00}.", trader ? checks : null);
    }

    /// <summary>La orden se guarda ANTES de enviarla: si algo se corta, al volver se pregunta por ella y no se manda otra.</summary>
    private async Task SendAsync(string run, string kind, StructureView view, PaperThesis thesis, string? positionId, string? reason, List<string> situations, CancellationToken ct)
    {
        var b = Book(); var broker = Broker(b);
        var order = new PaperOrder("GCT-" + Guid.NewGuid().ToString("N")[..12], kind, Now, view, thesis, positionId, "sending", reason) { Situations = situations };
        Save(b with { Pending = order, Ticket = null });
        try { Log(run, "Orden", "ok", kind == "open" ? "Orden enviada" : "Orden de cierre enviada", $"{Describe(view)}, límite {view.Credit:0.00}. Destino: {b.Broker}. Referencia {order.Ref}." + (reason == null ? "" : " " + ExitName(reason)), position: positionId); }
        catch { Save(Book() with { Pending = null }); throw; }   // todavía no salió nada: no puede quedar como orden en curso
        await ApplyAsync(run, order, await SafeAsync(() => broker.SubmitAsync(order.Ref, view, kind == "close", ct), order.Ref));
    }

    /// <summary>El trader arma su orden: queda preparada con sus controles y no sale hasta que la confirme, sea cual sea el destino.</summary>
    public Task PrepareAsync(string structure, string expiration, List<StructureLeg> legs, PaperThesis thesis, CancellationToken ct, Func<StructureView, PaperBook, List<PaperCheck>>? mandate = null) => ActAsync("Preparar orden", async () =>
    {
        var b = Book();
        if (TradeMarket.Phase(Now) != "abierto") throw new PracticeException("El mercado está cerrado: no hay precio vigente para una orden.");
        if (b.Pending != null) throw new PracticeException("Hay una orden en curso: esperá su resultado.");
        var chain = await PricesAsync(() => market.LegsAsync(expiration, legs.Select(l => l.Strike), ct));
        var view = TradeStructures.Evaluate(structure, chain.Expiry.Label, chain.Expiry.Dte, chain.Spot, chain.Rows, legs);
        if (view.Problem != null) throw new PracticeException("No se pudo armar: " + view.Problem + ".");
        string run = NewRun();
        var checks = await ChecksAsync(run, view, chain, ct);
        if (mandate != null) checks.AddRange(mandate(view, Book()));
        Offer(run, "open", view, thesis, checks, null, states.Last?.Situations.Select(x => x.Id).ToList() ?? new(), trader: true);
    }, ct);

    /// <summary>Confirma la orden preparada: precios nuevos, controles de nuevo, y nunca a un precio peor que el que el trader vio.</summary>
    public Task ConfirmAsync(string ticketId, CancellationToken ct, Func<StructureView, PaperBook, List<PaperCheck>>? mandate = null) => ActAsync("Confirmar orden", async () =>
    {
        string run = NewRun();
        var b = Book(); var now = Now;
        if (b.Ticket is not { } t || t.Id != ticketId) throw new PracticeException("Esa orden ya no está preparada.");
        if (t.Broker != b.Broker) throw new PracticeException("Cambió el destino: preparala de nuevo.");
        if (now > t.ExpiresAt) { Save(b with { Ticket = null }); throw new PracticeException("La orden preparada venció: preparala de nuevo con precios actuales."); }
        if (TradeMarket.Phase(now) != "abierto") throw new PracticeException("El mercado está cerrado.");
        if (b.Pending != null) throw new PracticeException("Hay una orden en curso.");
        var chain = await PricesAsync(() => market.LegsAsync(t.Structure.Expiration, t.Structure.Legs.Select(l => l.Strike), ct));
        b = Book();
        if (t.Kind == "close")
        {
            if (b.Open == null) { Save(b with { Ticket = null }); throw new PracticeException("La posición ya no está abierta."); }
            var status = await Broker(b).StatusAsync(ct);
            if (!status.Ready) throw new PracticeException($"{status.Name}: {status.Detail}.");
            if (await ReconcileAsync(run, ct) is { Ok: false } off) throw new PracticeException("No se envió. " + off.Detail);
            // El precio se vuelve a leer. Si empeoró, no sale: se muestra el nuevo y el trader confirma de nuevo.
            if (!((Now - chain.AsOf)?.TotalSeconds is >= -5 and <= PaperLimits.MaxQuoteAgeSeconds) || TradeStructures.CloseDebit(b.Open.Position.Legs, chain.Rows) is not double debit) throw new PracticeException("No se envió: falta un precio vigente de alguna pata.");
            double mid = TradeStructures.CloseMid(b.Open.Position.Legs, chain.Rows) ?? debit;
            // Si mejoró, sale igual con el límite confirmado: el límite no se cambia sin el trader.
            double shown = -t.Structure.Credit;
            if (debit > shown + 0.02)
            {
                Offer(run, "close", t.Structure with { Credit = -debit, MidCredit = -mid }, t.Thesis, new(), t.Reason, t.Situations, trader: true);
                throw new PracticeException($"No se envió: cerrar pasó de {shown:0.00} a {debit:0.00}. Quedó preparada con el precio nuevo: revisala y confirmá.");
            }
            await SendAsync(run, "close", t.Structure with { MidCredit = -mid }, t.Thesis, b.Open.Position.PositionId, t.Reason, t.Situations, ct);
            return;
        }
        var legs = t.Structure.Legs.Select(l => new StructureLeg(l.Side, l.Type == "PUT" ? "P" : "C", l.Strike)).ToList();
        var fresh = TradeStructures.Evaluate(t.Structure.Structure, chain.Expiry.Label, chain.Expiry.Dte, chain.Spot, chain.Rows, legs);
        if (fresh.Problem != null) throw new PracticeException("No se envió: " + fresh.Problem + ".");
        // El límite es el que se confirmó. Si el mercado mejoró, el bróker puede ejecutar mejor; la pérdida máxima se controla con el límite.
        var limit = t.Structure with { Dte = fresh.Dte, MidCredit = fresh.MidCredit };
        var checks = await ChecksAsync(run, limit, chain, ct);
        if (mandate != null) checks.AddRange(mandate(limit, Book()));   // el mandato es de quien confirma
        checks.Add(new("Precio confirmado", fresh.Credit >= t.Structure.Credit - 0.02, $"ahora {fresh.Credit:0.00}, confirmado {t.Structure.Credit:0.00}"));
        if (checks.Any(c => !c.Ok))
        {
            Save(Book() with { Ticket = null });
            Log(run, "Riesgo", "stop", "No se envió al confirmar", string.Join("; ", checks.Where(c => !c.Ok).Select(c => $"{c.Name}: {c.Detail}")), checks);
            throw new PracticeException("No se envió. " + string.Join("; ", checks.Where(c => !c.Ok).Select(c => $"{c.Name}: {c.Detail}")) + ".");
        }
        Log(run, "Riesgo", "ok", "Confirmada por el trader", null, checks);
        await SendAsync(run, "open", limit, t.Thesis, null, null, t.Situations, ct);
    }, ct);

    /// <summary>Descarta la orden que el trader tenía a la vista. Si ya no hay ninguna no hace nada; si hay otra, no la toca.</summary>
    public Task DiscardAsync(string ticketId, CancellationToken ct) => ActAsync("Descartar orden", () =>
    {
        var b = Book();
        if (b.Ticket != null && b.Ticket.Id != ticketId) throw new PracticeException("La orden preparada cambió: revisá la actual antes de descartarla.");
        if (b.Ticket != null) { Save(b with { Ticket = null }); Log(NewRun(), "Orden", "no", "Orden descartada por el trader", Describe(b.Ticket.Structure)); }
        return Task.CompletedTask;
    }, ct);

    public Task LearnAsync(string positionId, string lesson, CancellationToken ct) => ActAsync("Aprendizaje", async () =>
    {
        var b = Book(); var text = lesson.Trim();
        if (text.Length is 0 or > 1000) throw new PracticeException("El aprendizaje tiene que tener entre 1 y 1.000 caracteres.");
        if (b.Closed.All(c => c.Position.PositionId != positionId)) throw new PracticeException("Esa operación no está cerrada.");
        Save(b with { Closed = b.Closed.Select(c => c.Position.PositionId == positionId ? c with { Lesson = text } : c).ToList() });
        Log(NewRun(), "Aprendizaje", "ok", "Aprendizaje anotado", text, position: positionId);
    }, ct);

    /// <summary>Los controles que autorizan una orden. Uno que no se puede verificar es uno que no pasa.</summary>
    public static List<PaperCheck> Risk(StructureView v, TradeChain chain, PaperBook b, BrokerStatus broker, DateTime now)
    {
        double worst = v.MaxLoss + v.Costs, slip = (v.MidCredit - v.Credit) * 100;
        var today = TradeMarket.TodayNy(now).ToString("yyyy-MM-dd");
        var results = PaperAccount.Results(b, now); double month = results.MonthCountedUsd;   // un cierre sin resultado reserva su pérdida máxima
        double age = chain.AsOf is DateTime t ? (now - t).TotalSeconds : double.PositiveInfinity;
        bool sameLegs = v.Legs.Count is 2 or 4 && v.Legs.Count(l => l.Side == "SELL") == v.Legs.Count(l => l.Side == "BUY") && v.Legs.All(l => l.Quantity == PaperLimits.Contracts);
        return new()
        {
            new("Pérdida máxima", double.IsFinite(worst) && worst > 0 && worst <= PaperLimits.MaxLossUsd, $"{worst:0} USD con costos, tope {PaperLimits.MaxLossUsd:0}"),
            new("Riesgo cerrado", sameLegs, sameLegs ? "cada venta tiene su compra, un contrato" : "las patas no cierran el riesgo"),
            new("Ganancia posible", v.MaxGain is not double g || g > v.Costs * 2, v.MaxGain is double gg ? $"hasta {gg:0} USD contra {v.Costs:0.00} de costos" : "sin tope"),
            new("Una sola posición", b.Open == null && b.Pending == null, b.Open == null && b.Pending == null ? "no hay otra abierta" : "ya hay una posición u orden viva"),
            new("Sin inconsistencias", b.Blocked == null, b.Blocked == null ? "ninguna pendiente de revisar" : b.Blocked.Detail),
            new("Liquidación verificada", SettlementPending(b) == null, SettlementPending(b) ?? "ninguna pendiente"),
            new("Resultados completos", Unpriced(b) == 0, Unpriced(b) == 0 ? "todos los cierres tienen precio" : "hay un cierre sin precio cargado"),
            new("Una entrada por día", b.EntryDates.Count(d => d == today) < PaperLimits.EntriesPerDay, $"{b.EntryDates.Count(d => d == today)} hoy"),
            new("Pérdida del mes", month > -PaperLimits.MonthlyLossUsd, $"{month:0} USD en 30 días" + (results.MonthReservedUsd > 0 ? $" ({results.MonthRealizedUsd:0} realizados y {results.MonthReservedUsd:0} reservados por cierres sin resultado)" : "") + $", freno en −{PaperLimits.MonthlyLossUsd:0}"),
            new(PaperAccount.PriceCheck, age <= PaperLimits.MaxQuoteAgeSeconds && age >= 0, $"leído hace {age:0} s, máximo {PaperLimits.MaxQuoteAgeSeconds}"),
            new("Cotización de SPY", !chain.SpotIsClose, chain.SpotIsClose ? "SPY no cotiza en este momento: sólo hay un cierre anterior" : "SPY cotiza"),
            new("Costo de entrar", slip <= v.MaxLoss * PaperLimits.MaxSlippageShare, $"cede {slip:0} USD entre el precio medio y el ejecutable"),
            new("Plazo", v.Dte is >= PaperLimits.MinDte and <= PaperLimits.MaxDte, $"{v.Dte} días"),
            new("Horario", TradeMarket.Phase(now) == "abierto" && TradeMarket.TimeNy(now) < LastEntry(now), "mercado abierto y a más de 30 minutos del cierre"),
            new("Destino", broker.Ready, broker.Ready ? broker.Name : $"{broker.Name}: {broker.Detail}"),
        };
    }

    private async Task<OrderResult> SafeAsync(Func<Task<OrderResult>> call, string reference)
    {
        try { return await call(); }
        catch (Exception ex) when (ex is not PracticeException) { logger.LogWarning(ex, "Ciclo paper: orden {Ref} sin confirmar", reference); return new("unknown", null, reference, ex.Message); }
    }

    private static ShadowPosition Unpriced(ShadowPosition p, string reason, DateTime now) =>
        p with { Status = "CLOSED", ExitAt = now, ExitReason = reason, ExitDebit = null, RealizedPnl = null, UnrealizedPnl = null, UpdatedAt = now };

    /// <summary>Cierra a un precio. Si la entrada es estimada, el resultado también lo sería: queda sin informar hasta que el trader lo cargue.</summary>
    private static ShadowPosition Closed(PaperPosition o, double? debit, string reason, DateTime now) =>
        debit is double d && o.EstimatedEntry == null ? ShadowFillSimulator.Close(o.Position, d, reason, now) : Unpriced(o.Position, reason, now);

    private static StructureView Filled(PaperOrder order, double credit) =>
        order.Structure with { Credit = credit, MaxLoss = Math.Round(order.Structure.MaxLoss + (order.Structure.Credit - credit) * 100, 2) };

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
                var filled = Filled(order, credit);
                var p = TradeStructures.Open(filled, now, "paper:" + b.Broker) with { UnrealizedPnl = null, CurrentDte = filled.Dte };
                Save(b with { Pending = null, Open = new PaperPosition(p, order.Thesis, b.Broker, order.Ref, new(), order.Situations) { EstimatedEntry = r.Estimated ? order : null }, EntryDates = b.EntryDates.Append(TradeMarket.TodayNy(order.SentAt).ToString("yyyy-MM-dd")).TakeLast(60).ToList() });
                Log(run, "Ejecución", r.Estimated ? "stop" : "ok", "Posición abierta", $"{Describe(filled)} a {credit:0.00}." + (r.Estimated ? " Es un precio estimado: confirmalo con el de TWS." : ""), position: p.PositionId);
            }
            else if (b.Open is { } open)
            {
                var closed = Closed(open, -credit, order.Reason ?? "MANUAL", now);
                Save(b with { Pending = null, Open = null, Closed = b.Closed.Append(open with { Position = closed }).TakeLast(500).ToList() });
                Log(run, "Cierre", closed.RealizedPnl == null ? "stop" : "ok", closed.RealizedPnl is double net ? $"Posición cerrada: {net:+0.00;−0.00} USD" : "Posición cerrada, sin resultado: la entrada era estimada", $"{ExitName(closed.ExitReason)} Cerró a {-credit:0.00}.", position: closed.PositionId);
            }
        }
        else if (r.State == "filled" && order.Kind == "close" && b.Open is { } gone)
        {
            Save(b with { Pending = null, Open = null, Closed = b.Closed.Append(gone with { Position = Unpriced(gone.Position, order.Reason ?? "MANUAL", now) }).TakeLast(500).ToList() });
            Log(run, "Cierre", "stop", "Posición cerrada, sin precio informado", $"{r.Message}. No se cuenta como resultado hasta saberlo.", position: gone.Position.PositionId);
        }
        else if (r.State is "rejected" or "cancelled")
        {
            Save(b with { Pending = null });
            Log(run, "Orden", "stop", r.State == "rejected" ? "Orden rechazada" : "Orden cancelada sin ejecutar", r.Message);
        }
        else
        {
            string state = r.State is "working" or "partial" ? r.State : "unknown";
            bool changed = b.Pending?.State != state;
            Save(b with { Pending = order with { State = state } });
            if (changed) Log(run, "Orden", r.State == "working" ? "ok" : "stop", r.State == "working" ? "Orden viva, esperando ejecución" : r.State == "partial" ? "Orden ejecutada en parte" : "Orden sin confirmar", r.State == "working" ? null : $"No se manda ninguna otra hasta saber qué pasó. {r.Message}");
        }
        return Task.CompletedTask;
    }

    /// <summary>Una orden viva: se consulta; si pasaron diez minutos sin ejecutarse, se cancela. Nunca se reenvía.</summary>
    private async Task ResolveAsync(string run, CancellationToken ct)
    {
        var b = Book(); var o = b.Pending!; var broker = Broker(b);
        var r = await SafeAsync(() => broker.PollAsync(o.Ref, ct), o.Ref);
        if (r.State is "working" or "unknown" && Now - o.SentAt > TimeSpan.FromMinutes(10))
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

    private async Task ManageAsync(string run, bool manual, AccountCheck account, CancellationToken ct)
    {
        var b = Book(); var open = b.Open!; var p = open.Position; var now = Now;
        var expiration = p.Legs[0].Expiration!;
        int dte = DateOnly.Parse(expiration, System.Globalization.CultureInfo.InvariantCulture).DayNumber - TradeMarket.TodayNy(now).DayNumber;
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
        var chain = await PricesAsync(() => market.LegsAsync(expiration, p.Legs.Select(l => l.Strike), ct));
        double spot = chain.Spot; string spyNow = chain.SpotIsClose ? $"SPY sin cotización (último cierre {spot:0.00})" : $"SPY {spot:0.00}";
        var debit = TradeStructures.CloseDebit(p.Legs, chain.Rows);
        if (debit is not double value)
        {
            if (p.ValuationProblems == null || manual) Log(run, "Seguimiento", "stop", "No se pudo valuar", "Falta la cotización de una pata. Se reintenta.", position: p.PositionId);
            Save(b with { Open = open with { Position = p with { CurrentDte = dte, ValuationProblems = new() { "falta la cotización de una pata" } } } });
            return;
        }
        double pnl = ShadowFillSimulator.Pnl(p, value);
        var valued = p with { CurrentDte = dte, LastSpreadValue = value, UnrealizedPnl = pnl, LastValuedAt = now, ValuationProblems = null, UpdatedAt = now };
        var marks = open.Marks.Count == 0 || now - open.Marks[^1].At >= TimeSpan.FromMinutes(30) || manual ? open.Marks.Append(new PaperMark(now, pnl, chain.SpotIsClose ? null : spot)).TakeLast(MaxMarks).ToList() : open.Marks;
        var alerts = PaperAccount.Alerts(p, chain.Rows, spot, TradeMarket.TodayNy(now));
        if (chain.SpotIsClose) alerts.Add(new("spy_sin_cotizacion", "media", $"SPY no cotiza: el riesgo de asignación se mira con el último cierre, {spot:0.00}."));
        Save(b with { Open = open with { Position = valued, Marks = marks, Alerts = alerts } });
        foreach (var a in alerts.Where(a => open.Alerts.All(x => x.Id != a.Id))) Log(run, "Seguimiento", "stop", "Riesgo de vencimiento o asignación", a.Text, position: p.PositionId);
        var reason = ShadowFillSimulator.EvaluateExits(valued, ExitsFor(p.EntryCredit), value, dte);
        if (reason == null && Broker(b).NeedsConfirmation && alerts.Any(a => a.Severity == "alta")) reason = "ASSIGNMENT_RISK";
        if (reason == null)
        {
            if (manual || marks.Count != open.Marks.Count) Log(run, "Seguimiento", "ok", $"Sigue abierta: {pnl:+0.00;−0.00} USD", $"{spyNow}, faltan {dte} días. Ninguna regla de salida se cumplió.", position: p.PositionId);
            return;
        }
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
        Save(b with { Open = open with { Position = p, EstimatedEntry = null }, Ticket = null });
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
            priced = c with { Position = ShadowFillSimulator.Close(c.Position, at, c.Position.ExitReason ?? "EXTERNAL", c.Position.ExitAt ?? Now) };
        }
        else
        {
            priced = WithResult(c, pnlUsd, text, confirm);
        }
        if (c.Settlement is { } pending) priced = priced with { Settlement = pending with { State = SettlementHold.Verified, ResolvedAt = Now, Evidence = "Cuenta de IBKR reconciliada y resultado de TWS cargado por el trader" } };
        Log(NewRun(), "Cierre", "ok", $"Resultado cargado por el trader: {priced.Position.RealizedPnl:+0.00;−0.00} USD", debit is double d ? $"Cerró a {d:0.00}." : text, position: positionId);
        Save(b with { Closed = b.Closed.Select(x => x.Position.PositionId == positionId ? priced : x).ToList() });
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
        Save(b with { Blocked = null });
        Log(run, "Control", "ok", "Inconsistencia revisada por el trader", $"Era: {blocked.Detail}");
    }, ct);

    /// <summary>El trader cancela la orden que tenía a la vista; si es otra, no la toca. Si justo se ejecutó, vale la ejecución.</summary>
    public Task CancelPendingAsync(CancellationToken ct, string? reference = null) => PendingAsync("Cancelar orden", reference, (broker, o) => broker.CancelAsync(o.Ref, ct), ct);

    /// <summary>El trader pide destrabar una orden sin confirmar: decide lo que muestra la cuenta, no él ni GaleCore.</summary>
    public Task ResolvePendingAsync(CancellationToken ct, string? reference = null) => PendingAsync("Destrabar orden", reference, (broker, o) =>
        Now - o.SentAt < PaperAccount.Settling ? throw new PracticeException("Se envió hace menos de dos minutos: esperá.") : broker.ResolveAsync(o.Ref, ct), ct);

    private Task PendingAsync(string name, string? reference, Func<IPaperBroker, PaperOrder, Task<OrderResult>> ask, CancellationToken ct) => ActAsync(name, async () =>
    {
        if (!Owns()) throw new PracticeException(NotOwner);
        var o = Book().Pending ?? throw new PracticeException("No hay ninguna orden en curso.");
        if (reference != null && o.Ref != reference) throw new PracticeException("La orden en curso cambió: revisá la actual.");
        string run = NewRun(); Log(run, "Orden", "ok", $"Pedido del trader: {name.ToLowerInvariant()}", $"Referencia {o.Ref}.");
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
        var closed = Closed(open, debit, "EXTERNAL", now);
        Save(b with { Open = null, Ticket = null, AccountState = null, Closed = b.Closed.Append(open with { Position = closed }).TakeLast(500).ToList() });
        Log(run, "Cierre", closed.RealizedPnl == null ? "stop" : "ok", "Cerrada desde TWS", closed.RealizedPnl is double pnl ? $"{pnl:+0.00;−0.00} USD, con el precio que cargó el trader." : "Sin precio de cierre: no se cuenta como resultado.", position: closed.PositionId);
    }, ct);

    /// <summary>Salidas según se haya cobrado o pagado: en crédito son % del crédito; en débito, % de lo pagado.</summary>
    public static DeterministicExits ExitsFor(double entryCredit) => new()
    {
        TakeProfit = entryCredit >= 0 ? new TakeProfitExit { PctOfCredit = PaperLimits.TakeProfitPct } : new TakeProfitExit { PctOfCost = PaperLimits.TakeProfitPct },
        StopLoss = entryCredit >= 0 ? new StopLossExit { PctOfCredit = PaperLimits.StopLossPct } : new StopLossExit { PctOfCost = PaperLimits.DebitStopPct },
        TimeExit = new TimeExit { MaxDte = PaperLimits.ExitDte },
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
        var run = NewRun(); var status = await Broker(b).StatusAsync(ct);
        if (!status.Ready) throw new PracticeException($"No se puede cerrar. {status.Name}: {status.Detail}.");
        if (await ReconcileAsync(run, ct) is { Ok: false } off) throw new PracticeException("No se puede cerrar. " + off.Detail);
        var chain = await PricesAsync(() => market.LegsAsync(b.Open.Position.Legs[0].Expiration!, b.Open.Position.Legs.Select(l => l.Strike), ct));
        var debit = TradeStructures.CloseDebit(b.Open.Position.Legs, chain.Rows) ?? throw new PracticeException("Falta la cotización de una pata.");
        await CloseAsync(run, "MANUAL", debit, chain, ct);
    }, ct);

    private async Task CloseAsync(string run, string reason, double debit, TradeChain chain, CancellationToken ct)
    {
        var b = Book(); var open = b.Open!; var broker = Broker(b);
        // La orden de cierre es la misma estructura con las patas invertidas: cobrar −débito.
        var inverse = open.Position.Legs.Select(l => new StructureLeg(l.Side == "SELL" ? "BUY" : "SELL", l.Type == "PUT" ? "P" : "C", l.Strike)).ToList();
        var legs = inverse.Select(l => chain.Rows.First(r => r.Type == l.Type && r.Strike == l.Strike) is var r ? new CandidateLeg { Side = l.Side, Type = l.Type == "P" ? "PUT" : "CALL", Strike = l.Strike,
            Expiration = open.Position.Legs[0].Expiration, OccSymbol = r.Occ, StreamerSymbol = r.Streamer, Bid = r.Bid, Ask = r.Ask, Delta = r.Delta, Quantity = 1 } : null!).ToList();
        var view = new StructureView { Structure = open.Position.Structure, Expiration = open.Position.Legs[0].Expiration!, Dte = open.Position.CurrentDte ?? 0, Legs = legs, Credit = -debit, MidCredit = -(TradeStructures.CloseMid(open.Position.Legs, chain.Rows) ?? debit) };
        if (broker.NeedsConfirmation)
        {
            // La regla avisa una vez: mientras la orden preparada siga vigente no se repite.
            if (reason != "MANUAL" && b.Ticket is { } t && Now < t.ExpiresAt) return;
            Offer(run, "close", view, open.Thesis, new(), reason, new(), trader: reason == "MANUAL");
            return;
        }
        await SendAsync(run, "close", view, open.Thesis, open.Position.PositionId, reason, new(), ct);
    }

    private static string ExitName(string? r) => r switch
    {
        "TAKE_PROFIT" => $"Llegó a {PaperLimits.TakeProfitPct:0} % de la ganancia buscada.", "STOP_LOSS" => "Llegó a la pérdida límite.", "TIME_EXIT" => $"Quedan {PaperLimits.ExitDte} días o menos.",
        "MANUAL" => "Cierre pedido por el trader.", "EXPIRATION" => "Venció.", "EXTERNAL" => "Cerrada desde TWS.", "ASSIGNMENT_RISK" => "Riesgo de asignación.", _ => r ?? "",
    };

    public static string Name(string s) => s switch
    {
        "put_credit_spread" => "Put spread vendido", "call_credit_spread" => "Call spread vendido", "iron_condor" => "Iron condor", "call_debit_spread" => "Call spread comprado", "put_debit_spread" => "Put spread comprado", _ => s,
    };

    private static string Describe(StructureView v) => $"{Name(v.Structure)} {v.Expiration} " + string.Join(" / ", v.Legs.Select(l => $"{(l.Side == "SELL" ? "−" : "+")}{l.Strike:0.##}{l.Type[0]}"));
}
