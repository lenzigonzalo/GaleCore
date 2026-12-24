using DataFeed.Application.App.Runtime;
using DataFeed.Application.App.Runtime.Contracts;
using Microsoft.Extensions.Logging;

namespace DataFeed.Application.App.Trade;

public record PaperView(PaperBook Book, List<BrokerStatus> Brokers, List<PaperEvent> Events, double Realized, string Phase, string? NextRun, object Limits);

/// <summary>
/// El ciclo automático en paper (WS-0157): mirar, decidir, controlar, ejecutar, seguir y cerrar. Cada paso queda en la bitácora, también
/// cuando no opera. No conoce cuentas reales: sólo habla con un <see cref="IPaperBroker"/>.
/// </summary>
public class PaperCycle(TradeStateService states, TradeMarket market, TradeFiles files, IEnumerable<IPaperBroker> brokers, ILogger<PaperCycle> logger)
{
    /// <summary>Horas de Nueva York en las que se evalúa una entrada.</summary>
    public static readonly TimeSpan[] EntrySlots = { new(10, 5, 0), new(12, 0, 0), new(14, 30, 0) };
    private const int MaxMarks = 400;
    private readonly SemaphoreSlim _lock = new(1, 1);
    private PaperBook? _book;

    private string? BookFile => files.Folder("paper") is { } d ? Path.Combine(d, "book.json") : null;
    private string? JournalFile => files.Folder("paper") is { } d ? Path.Combine(d, "journal.jsonl") : null;

    private PaperBook Book() => _book ??= BookFile is { } f ? files.Read<PaperBook>(f) ?? new() : new();
    private void Save(PaperBook b) { files.Write(BookFile ?? throw new InvalidOperationException("Sin carpeta de datos."), b); _book = b; }
    public bool Enabled => files.Root != null && Book().Enabled;
    public bool HasWork => files.Root != null && (Book().Open != null || Book().Pending != null);

    private void Log(string run, string step, string outcome, string title, string? detail = null, List<PaperCheck>? checks = null, string? position = null)
    {
        // Sin bitácora no hay ciclo: si no se puede escribir se corta antes de operar.
        if (JournalFile is not { } f || !files.Append(f, new PaperEvent(DateTime.UtcNow, run, step, outcome, title, detail, checks, position)))
            throw new InvalidOperationException("La bitácora no admite más registros.");
    }

    public List<PaperEvent> Events(int take = 120) => JournalFile is { } f && File.Exists(f)
        ? File.ReadLines(f).TakeLast(take).Select(l => System.Text.Json.JsonSerializer.Deserialize<PaperEvent>(l, TradeFiles.Json)!).Reverse().ToList() : new();

    public async Task<PaperView> ViewAsync(CancellationToken ct)
    {
        var b = Book(); var status = new List<BrokerStatus>();
        foreach (var x in brokers) status.Add(await x.StatusAsync(ct));
        var now = DateTime.UtcNow; var phase = TradeMarket.Phase(now);
        var next = b.Enabled && phase is "abierto" or "antes" ? EntrySlots.Where(t => t > TradeMarket.TimeNy(now) && t < LastEntry(now)).Select(t => t.ToString(@"hh\:mm")).FirstOrDefault() : null;
        return new(b, status, Events(), Math.Round(b.Closed.Sum(c => c.Position.RealizedPnl ?? 0), 2), phase, b.Enabled ? next : null,
            new { PaperLimits.MaxLossUsd, PaperLimits.MaxOpen, PaperLimits.EntriesPerDay, PaperLimits.MonthlyLossUsd, PaperLimits.ExitDte, PaperLimits.TakeProfitPct, PaperLimits.StopLossPct });
    }

    /// <summary>No se abre nada en la última media hora: hace falta margen para que la orden se resuelva.</summary>
    private static TimeSpan LastEntry(DateTime utc) => TradeMarket.CloseNy(TradeMarket.TodayNy(utc)) - TimeSpan.FromMinutes(30);

    public async Task SwitchAsync(bool enabled, string? broker, CancellationToken ct)
    {
        await _lock.WaitAsync(ct);
        try
        {
            var b = Book(); var target = broker ?? b.Broker;
            if (brokers.All(x => x.BrokerId != target)) throw new PracticeException("Ese destino no existe.");
            if (target != b.Broker && (b.Open != null || b.Pending != null || b.Ticket != null)) throw new PracticeException("Hay una posición, una orden viva o una preparada: se cambia de destino cuando cierre.");
            if (enabled == b.Enabled && target == b.Broker) return;
            Log(NewRun(), "Control", "ok", enabled ? "Ciclo encendido" : "Ciclo apagado", $"Destino: {target}. {(enabled ? "" : "No abre nada nuevo; una posición abierta se sigue y se cierra igual.")}".Trim());
            Save(b with { Enabled = enabled, Broker = target, EnabledAt = enabled ? DateTime.UtcNow : null });
        }
        finally { _lock.Release(); }
    }

    private static string NewRun() => Guid.NewGuid().ToString("N")[..8];
    private IPaperBroker Broker(PaperBook b) => brokers.First(x => x.BrokerId == b.Broker);

    /// <summary>
    /// Lo que toca ahora según el reloj: seguir lo abierto y, en los horarios de entrada, evaluar una. <paramref name="manual"/> evalúa ya
    /// (botón «Evaluar ahora»), con los mismos controles.
    /// </summary>
    public async Task RunAsync(bool manual, PaperThesis? proposal, CancellationToken ct)
    {
        await _lock.WaitAsync(ct);
        string run = NewRun();
        try
        {
            if (files.Root == null) return;
            var now = DateTime.UtcNow;
            if (TradeMarket.Phase(now) != "abierto")
            {
                if (manual) Log(run, "Mercado", "no", "Mercado cerrado", "No se evalúa ni se opera con precios viejos.");
                return;
            }
            Save(Book() with { LastRunAt = now });
            if (Book().Pending != null) await ResolveAsync(run, ct);
            if (Book().Pending == null && Book().Open != null) await ManageAsync(run, manual, ct);
            var slot = EntrySlots.LastOrDefault(t => t <= TradeMarket.TimeNy(now));
            var slotId = slot == default ? null : $"{TradeMarket.TodayNy(now):yyyy-MM-dd} {slot:hh\\:mm}";
            // Una hora ya pasada hace más de 20 minutos no se recupera: se prendió tarde.
            bool due = Book().Enabled && slotId != null && Book().LastSlot != slotId && TradeMarket.TimeNy(now) - slot < TimeSpan.FromMinutes(20);
            if (due) Save(Book() with { LastSlot = slotId });
            if ((due || manual) && Book().Enabled && Book().Pending == null && Book().Open == null) await EnterAsync(run, proposal, ct);
        }
        catch (Exception ex) when (ex is not OperationCanceledException)
        {
            logger.LogError(ex, "Ciclo paper: {Run}", run);
            try { Log(run, "Error", "error", "El ciclo se cortó", ex.Message); } catch (Exception inner) { logger.LogError(inner, "Ciclo paper: tampoco se pudo anotar"); }
        }
        finally { _lock.Release(); }
    }

    private async Task EnterAsync(string run, PaperThesis? proposal, CancellationToken ct)
    {
        var state = await states.LiveAsync(ct, fresh: true);
        var bad = state.Health.Where(h => h.State is "stale" or "missing").ToList();
        if (bad.Count > 0) { Log(run, "Datos", "stop", "Datos insuficientes para decidir", string.Join("; ", bad.Select(h => $"{h.Name}: {h.Note ?? h.State}"))); return; }
        Log(run, "Datos", "ok", $"SPY {state.Spot:0.00}: datos al día", $"{state.Situations.Count} situaciones activas, {state.Situations.Count(s => s.New)} nuevas; {state.ExtremeChanges} de {state.MeasuredChanges} cambios extremos.");
        PaperThesis? thesis = proposal; string why = "";
        if (thesis == null) (thesis, why) = PaperPolicy.Decide(state);
        if (thesis == null) { Log(run, "Idea", "no", "No operar", why); return; }
        Log(run, "Idea", "ok", $"{Name(thesis.Structure)} ({thesis.Author})", thesis.Summary + " A favor: " + string.Join(" ", thesis.For) + (thesis.Against.Count > 0 ? " En contra: " + string.Join(" ", thesis.Against) : ""));

        var chain = await market.ChainAsync(state.Spot, null, ct, fresh: true);
        var (legs, problem) = TradeStructures.Pick(thesis.Structure, chain.Rows, thesis.Delta, thesis.Width);
        var view = legs == null ? null : TradeStructures.Evaluate(thesis.Structure, chain.Expiry.Label, chain.Expiry.Dte, chain.Spot, chain.Rows, legs);
        if (view == null || view.Problem != null) { Log(run, "Estructura", "stop", "No se pudo armar", problem ?? view!.Problem); return; }
        Log(run, "Estructura", "ok", Describe(view), $"{(view.Credit >= 0 ? "Cobra" : "Paga")} {Math.Abs(view.Credit) * 100:0} USD; pierde como mucho {view.MaxLoss:0} USD más {view.Costs:0.00} de costos.");

        var b = Book(); var broker = Broker(b); var status = await broker.StatusAsync(ct);
        var checks = Risk(view, chain, b, status, DateTime.UtcNow);
        if (checks.Any(c => !c.Ok)) { Log(run, "Riesgo", "stop", "Frenada por riesgo", string.Join("; ", checks.Where(c => !c.Ok).Select(c => c.Detail)), checks); return; }
        Log(run, "Riesgo", "ok", "Controles aprobados", null, checks);

        var situations = state.Situations.Select(x => x.Id).ToList();
        if (broker.NeedsConfirmation) { Offer(run, "open", view, thesis, checks, null, situations); return; }
        await SendAsync(run, "open", view, thesis, null, null, situations, ct);
    }

    /// <summary>Cuánto vale una orden preparada: la del ciclo espera más porque el trader puede no estar mirando; igual se recontrola al confirmar.</summary>
    private static readonly TimeSpan CycleTicketLife = TimeSpan.FromMinutes(20), TraderTicketLife = TimeSpan.FromMinutes(3);

    private void Offer(string run, string kind, StructureView view, PaperThesis thesis, List<PaperCheck> checks, string? reason, List<string> situations, bool trader = false)
    {
        var b = Book(); var now = DateTime.UtcNow;
        var t = new PaperTicket(Guid.NewGuid().ToString("N"), kind, now, now + (trader ? TraderTicketLife : CycleTicketLife), view, thesis, checks, b.Broker, reason, situations);
        Save(b with { Ticket = t });
        Log(run, "Orden", t.Allowed ? "ok" : "stop", kind == "open" ? "Orden preparada, espera confirmación" : "Cierre preparado, espera confirmación", $"{Describe(view)}, límite {view.Credit:0.00}.", trader ? checks : null);
    }

    /// <summary>La orden se guarda ANTES de enviarla: si algo se corta, al volver se pregunta por ella y no se manda otra.</summary>
    private async Task SendAsync(string run, string kind, StructureView view, PaperThesis thesis, string? positionId, string? reason, List<string> situations, CancellationToken ct)
    {
        var b = Book(); var broker = Broker(b);
        var order = new PaperOrder("GCT-" + Guid.NewGuid().ToString("N")[..12], kind, DateTime.UtcNow, view, thesis, positionId, "sending", reason) { Situations = situations };
        Save(b with { Pending = order, Ticket = null });
        Log(run, "Orden", "ok", kind == "open" ? "Orden enviada" : "Orden de cierre enviada", $"{Describe(view)}, límite {view.Credit:0.00}. Destino: {b.Broker}. Referencia {order.Ref}." + (reason == null ? "" : " " + ExitName(reason)), position: positionId);
        await ApplyAsync(run, order, await SafeAsync(() => broker.SubmitAsync(order.Ref, view, kind == "close", ct), order.Ref));
    }

    /// <summary>El trader arma su orden: queda preparada con sus controles y no sale hasta que la confirme, sea cual sea el destino.</summary>
    public async Task PrepareAsync(string structure, string expiration, List<StructureLeg> legs, PaperThesis thesis, CancellationToken ct)
    {
        await _lock.WaitAsync(ct);
        try
        {
            var b = Book();
            if (TradeMarket.Phase(DateTime.UtcNow) != "abierto") throw new PracticeException("El mercado está cerrado: no hay precio vigente para una orden.");
            if (b.Pending != null) throw new PracticeException("Hay una orden en curso: esperá su resultado.");
            var chain = await market.LegsAsync(expiration, legs.Select(l => l.Strike), ct);
            var view = TradeStructures.Evaluate(structure, chain.Expiry.Label, chain.Expiry.Dte, chain.Spot, chain.Rows, legs);
            if (view.Problem != null) throw new PracticeException("No se pudo armar: " + view.Problem + ".");
            var checks = Risk(view, chain, b, await Broker(b).StatusAsync(ct), DateTime.UtcNow);
            Offer(NewRun(), "open", view, thesis, checks, null, states.Last?.Situations.Select(x => x.Id).ToList() ?? new(), trader: true);
        }
        finally { _lock.Release(); }
    }

    /// <summary>Confirma la orden preparada: precios nuevos, controles de nuevo, y nunca a un precio peor que el que el trader vio.</summary>
    public async Task ConfirmAsync(string ticketId, CancellationToken ct)
    {
        await _lock.WaitAsync(ct);
        string run = NewRun();
        try
        {
            var b = Book(); var now = DateTime.UtcNow;
            if (b.Ticket is not { } t || t.Id != ticketId) throw new PracticeException("Esa orden ya no está preparada.");
            if (t.Broker != b.Broker) throw new PracticeException("Cambió el destino: preparala de nuevo.");
            if (now > t.ExpiresAt) { Save(b with { Ticket = null }); throw new PracticeException("La orden preparada venció: preparala de nuevo con precios actuales."); }
            if (TradeMarket.Phase(now) != "abierto") throw new PracticeException("El mercado está cerrado.");
            if (b.Pending != null) throw new PracticeException("Hay una orden en curso.");
            var chain = await market.LegsAsync(t.Structure.Expiration, t.Structure.Legs.Select(l => l.Strike), ct);
            if (t.Kind == "close")
            {
                if (b.Open == null) { Save(b with { Ticket = null }); throw new PracticeException("La posición ya no está abierta."); }
                var status = await Broker(b).StatusAsync(ct);
                if (!status.Ready) throw new PracticeException($"{status.Name}: {status.Detail}.");
                await SendAsync(run, "close", t.Structure, t.Thesis, b.Open.Position.PositionId, t.Reason, t.Situations, ct);
                return;
            }
            var legs = t.Structure.Legs.Select(l => new StructureLeg(l.Side, l.Type == "PUT" ? "P" : "C", l.Strike)).ToList();
            var fresh = TradeStructures.Evaluate(t.Structure.Structure, chain.Expiry.Label, chain.Expiry.Dte, chain.Spot, chain.Rows, legs);
            if (fresh.Problem != null) throw new PracticeException("No se envió: " + fresh.Problem + ".");
            // El límite es el que se confirmó. Si el mercado mejoró, el bróker puede ejecutar mejor; la pérdida máxima se controla con el límite.
            var limit = t.Structure with { Dte = fresh.Dte, MidCredit = fresh.MidCredit };
            var checks = Risk(limit, chain, b, await Broker(b).StatusAsync(ct), DateTime.UtcNow);
            checks.Add(new("Precio confirmado", fresh.Credit >= t.Structure.Credit - 0.02, $"ahora {fresh.Credit:0.00}, confirmado {t.Structure.Credit:0.00}"));
            if (checks.Any(c => !c.Ok))
            {
                Save(b with { Ticket = null });
                Log(run, "Riesgo", "stop", "No se envió al confirmar", string.Join("; ", checks.Where(c => !c.Ok).Select(c => $"{c.Name}: {c.Detail}")), checks);
                throw new PracticeException("No se envió. " + string.Join("; ", checks.Where(c => !c.Ok).Select(c => $"{c.Name}: {c.Detail}")) + ".");
            }
            Log(run, "Riesgo", "ok", "Confirmada por el trader", null, checks);
            await SendAsync(run, "open", limit, t.Thesis, null, null, t.Situations, ct);
        }
        finally { _lock.Release(); }
    }

    public async Task DiscardAsync(CancellationToken ct)
    {
        await _lock.WaitAsync(ct);
        try { var b = Book(); if (b.Ticket != null) { Save(b with { Ticket = null }); Log(NewRun(), "Orden", "no", "Orden descartada por el trader", Describe(b.Ticket.Structure)); } }
        finally { _lock.Release(); }
    }

    public async Task LearnAsync(string positionId, string lesson, CancellationToken ct)
    {
        await _lock.WaitAsync(ct);
        try
        {
            var b = Book(); var text = lesson.Trim();
            if (text.Length is 0 or > 1000) throw new PracticeException("El aprendizaje tiene que tener entre 1 y 1.000 caracteres.");
            if (b.Closed.All(c => c.Position.PositionId != positionId)) throw new PracticeException("Esa operación no está cerrada.");
            Save(b with { Closed = b.Closed.Select(c => c.Position.PositionId == positionId ? c with { Lesson = text } : c).ToList() });
            Log(NewRun(), "Aprendizaje", "ok", "Aprendizaje anotado", text, position: positionId);
        }
        finally { _lock.Release(); }
    }

    /// <summary>Los controles que autorizan una orden. Uno que no se puede verificar es uno que no pasa.</summary>
    public static List<PaperCheck> Risk(StructureView v, TradeChain chain, PaperBook b, BrokerStatus broker, DateTime now)
    {
        double worst = v.MaxLoss + v.Costs, slip = (v.MidCredit - v.Credit) * 100;
        var today = TradeMarket.TodayNy(now).ToString("yyyy-MM-dd");
        double month = b.Closed.Where(c => c.Position.ExitAt >= now.AddDays(-30)).Sum(c => c.Position.RealizedPnl ?? 0);
        double age = chain.AsOf is DateTime t ? (now - t).TotalSeconds : double.PositiveInfinity;
        bool sameLegs = v.Legs.Count is 2 or 4 && v.Legs.Count(l => l.Side == "SELL") == v.Legs.Count(l => l.Side == "BUY") && v.Legs.All(l => l.Quantity == PaperLimits.Contracts);
        return new()
        {
            new("Pérdida máxima", double.IsFinite(worst) && worst > 0 && worst <= PaperLimits.MaxLossUsd, $"{worst:0} USD con costos, tope {PaperLimits.MaxLossUsd:0}"),
            new("Riesgo cerrado", sameLegs, sameLegs ? "cada venta tiene su compra, un contrato" : "las patas no cierran el riesgo"),
            new("Ganancia posible", v.MaxGain is not double g || g > v.Costs * 2, v.MaxGain is double gg ? $"hasta {gg:0} USD contra {v.Costs:0.00} de costos" : "sin tope"),
            new("Una sola posición", b.Open == null && b.Pending == null, b.Open == null && b.Pending == null ? "no hay otra abierta" : "ya hay una posición u orden viva"),
            new("Una entrada por día", b.EntryDates.Count(d => d == today) < PaperLimits.EntriesPerDay, $"{b.EntryDates.Count(d => d == today)} hoy"),
            new("Pérdida del mes", month > -PaperLimits.MonthlyLossUsd, $"{month:0} USD en 30 días, freno en −{PaperLimits.MonthlyLossUsd:0}"),
            new("Precio vigente", age <= PaperLimits.MaxQuoteAgeSeconds && age >= 0, $"leído hace {age:0} s, máximo {PaperLimits.MaxQuoteAgeSeconds}"),
            new("Costo de entrar", slip <= v.MaxLoss * PaperLimits.MaxSlippageShare, $"cede {slip:0} USD entre el precio medio y el ejecutable"),
            new("Plazo", v.Dte is >= PaperLimits.MinDte and <= PaperLimits.MaxDte, $"{v.Dte} días"),
            new("Horario", TradeMarket.Phase(now) == "abierto" && TradeMarket.TimeNy(now) < LastEntry(now), "mercado abierto y a más de 30 minutos del cierre"),
            new("Destino", broker.Ready, broker.Ready ? broker.Name : $"{broker.Name}: {broker.Detail}"),
        };
    }

    private async Task<OrderResult> SafeAsync(Func<Task<OrderResult>> call, string reference)
    {
        try { return await call(); }
        catch (Exception ex) { logger.LogWarning(ex, "Ciclo paper: orden {Ref} sin confirmar", reference); return new("unknown", null, reference, ex.Message); }
    }

    private Task ApplyAsync(string run, PaperOrder order, OrderResult r)
    {
        var b = Book(); var now = DateTime.UtcNow;
        if (r.State == "filled" && r.Credit is double credit)
        {
            if (order.Kind == "open")
            {
                // El riesgo se recalcula con el precio al que se ejecutó, no con el que se pidió.
                var filled = order.Structure with { Credit = credit, MaxLoss = Math.Round(order.Structure.MaxLoss + (order.Structure.Credit - credit) * 100, 2) };
                var p = TradeStructures.Open(filled, now, "paper:" + b.Broker) with { UnrealizedPnl = null, CurrentDte = filled.Dte };
                Save(b with { Pending = null, Open = new PaperPosition(p, order.Thesis, b.Broker, order.Ref, new(), order.Situations), EntryDates = b.EntryDates.Append(TradeMarket.TodayNy(now).ToString("yyyy-MM-dd")).TakeLast(60).ToList() });
                Log(run, "Ejecución", "ok", "Posición abierta", $"{Describe(filled)} a {credit:0.00}.", position: p.PositionId);
            }
            else if (b.Open is { } open)
            {
                var closed = ShadowFillSimulator.Close(open.Position, -credit, order.Reason ?? "MANUAL", now);
                Save(b with { Pending = null, Open = null, Closed = b.Closed.Append(open with { Position = closed }).TakeLast(500).ToList() });
                Log(run, "Cierre", "ok", $"Posición cerrada: {closed.RealizedPnl:+0.00;−0.00} USD", ExitName(closed.ExitReason), position: closed.PositionId);
            }
        }
        else if (r.State is "rejected" or "cancelled")
        {
            Save(b with { Pending = null });
            Log(run, "Orden", "stop", r.State == "rejected" ? "Orden rechazada" : "Orden cancelada sin ejecutar", r.Message);
        }
        else
        {
            bool changed = b.Pending?.State != r.State;
            Save(b with { Pending = order with { State = r.State } });
            if (changed) Log(run, "Orden", r.State == "working" ? "ok" : "stop", r.State == "working" ? "Orden viva, esperando ejecución" : "Orden sin confirmar", r.State == "working" ? null : $"No se manda ninguna otra hasta saber qué pasó. {r.Message}");
        }
        return Task.CompletedTask;
    }

    /// <summary>Una orden viva: se consulta; si pasaron diez minutos sin ejecutarse, se cancela. Nunca se reenvía.</summary>
    private async Task ResolveAsync(string run, CancellationToken ct)
    {
        var b = Book(); var o = b.Pending!; var broker = Broker(b);
        var r = await SafeAsync(() => broker.PollAsync(o.Ref, ct), o.Ref);
        if (r.State == "working" && DateTime.UtcNow - o.SentAt > TimeSpan.FromMinutes(10)) r = await SafeAsync(() => broker.CancelAsync(o.Ref, ct), o.Ref);
        await ApplyAsync(run, o, r);
    }

    private async Task ManageAsync(string run, bool manual, CancellationToken ct)
    {
        var b = Book(); var open = b.Open!; var p = open.Position; var now = DateTime.UtcNow;
        var expiration = p.Legs[0].Expiration!;
        int dte = DateOnly.Parse(expiration, System.Globalization.CultureInfo.InvariantCulture).DayNumber - TradeMarket.TodayNy(now).DayNumber;
        var (bars, _, _) = await market.BarsAsync(ct);
        double spot = bars[TradeUniverse.Spy][^1].Close;
        if (dte < 0)
        {
            // Venció con la PC apagada: se liquida con el cierre de SPY de esa fecha, nunca con el precio de hoy.
            var settle = OfficialCloseOf(bars[TradeUniverse.Spy], expiration);
            if (settle is not double at) { Log(run, "Seguimiento", "stop", "Venció y falta el cierre de esa fecha", null, position: p.PositionId); return; }
            var closed = ShadowFillSimulator.Close(p, OptionPayoff.Debit(p.Legs.Select(l => (l.Side, l.Type, l.Strike)), at), ShadowFillSimulator.ExpirationReason, now);
            Save(b with { Open = null, Closed = b.Closed.Append(open with { Position = closed }).TakeLast(500).ToList() });
            Log(run, "Cierre", "ok", $"Venció: {closed.RealizedPnl:+0.00;−0.00} USD", $"Cierre de SPY {at:0.00}.", position: p.PositionId);
            return;
        }
        var chain = await market.LegsAsync(expiration, p.Legs.Select(l => l.Strike), ct);
        spot = chain.Spot;
        var debit = TradeStructures.CloseDebit(p.Legs, chain.Rows);
        if (debit is not double value)
        {
            if (p.ValuationProblems == null || manual) Log(run, "Seguimiento", "stop", "No se pudo valuar", "Falta la cotización de una pata. Se reintenta.", position: p.PositionId);
            Save(b with { Open = open with { Position = p with { CurrentDte = dte, ValuationProblems = new() { "falta la cotización de una pata" } } } });
            return;
        }
        double pnl = ShadowFillSimulator.Pnl(p, value);
        var valued = p with { CurrentDte = dte, LastSpreadValue = value, UnrealizedPnl = pnl, LastValuedAt = now, ValuationProblems = null, UpdatedAt = now };
        var marks = open.Marks.Count == 0 || now - open.Marks[^1].At >= TimeSpan.FromMinutes(30) || manual ? open.Marks.Append(new PaperMark(now, pnl, spot)).TakeLast(MaxMarks).ToList() : open.Marks;
        Save(b with { Open = open with { Position = valued, Marks = marks } });
        var reason = ShadowFillSimulator.EvaluateExits(valued, ExitsFor(p.EntryCredit), value, dte);
        if (reason == null)
        {
            if (manual || marks.Count != open.Marks.Count) Log(run, "Seguimiento", "ok", $"Sigue abierta: {pnl:+0.00;−0.00} USD", $"SPY {spot:0.00}, faltan {dte} días. Ninguna regla de salida se cumplió.", position: p.PositionId);
            return;
        }
        await CloseAsync(run, reason, value, chain, ct);
    }

    /// <summary>Salidas según se haya cobrado o pagado: en crédito son % del crédito; en débito, % de lo pagado.</summary>
    public static DeterministicExits ExitsFor(double entryCredit) => new()
    {
        TakeProfit = entryCredit >= 0 ? new TakeProfitExit { PctOfCredit = PaperLimits.TakeProfitPct } : new TakeProfitExit { PctOfCost = PaperLimits.TakeProfitPct },
        StopLoss = entryCredit >= 0 ? new StopLossExit { PctOfCredit = PaperLimits.StopLossPct } : new StopLossExit { PctOfCost = PaperLimits.DebitStopPct },
        TimeExit = new TimeExit { MaxDte = PaperLimits.ExitDte },
    };

    public async Task CloseNowAsync(CancellationToken ct)
    {
        await _lock.WaitAsync(ct);
        try
        {
            var b = Book();
            if (b.Open == null) throw new PracticeException("No hay una posición abierta.");
            if (b.Pending != null) throw new PracticeException("Hay una orden en curso: esperá su resultado.");
            if (TradeMarket.Phase(DateTime.UtcNow) != "abierto") throw new PracticeException("El mercado está cerrado: no hay precio para cerrar.");
            var chain = await market.LegsAsync(b.Open.Position.Legs[0].Expiration!, b.Open.Position.Legs.Select(l => l.Strike), ct);
            var debit = TradeStructures.CloseDebit(b.Open.Position.Legs, chain.Rows) ?? throw new PracticeException("Falta la cotización de una pata.");
            await CloseAsync(NewRun(), "MANUAL", debit, chain, ct);
        }
        finally { _lock.Release(); }
    }

    private async Task CloseAsync(string run, string reason, double debit, TradeChain chain, CancellationToken ct)
    {
        var b = Book(); var open = b.Open!; var broker = Broker(b);
        // La orden de cierre es la misma estructura con las patas invertidas: cobrar −débito.
        var inverse = open.Position.Legs.Select(l => new StructureLeg(l.Side == "SELL" ? "BUY" : "SELL", l.Type == "PUT" ? "P" : "C", l.Strike)).ToList();
        var legs = inverse.Select(l => chain.Rows.First(r => r.Type == l.Type && r.Strike == l.Strike) is var r ? new CandidateLeg { Side = l.Side, Type = l.Type == "P" ? "PUT" : "CALL", Strike = l.Strike,
            Expiration = open.Position.Legs[0].Expiration, OccSymbol = r.Occ, StreamerSymbol = r.Streamer, Bid = r.Bid, Ask = r.Ask, Delta = r.Delta, Quantity = 1 } : null!).ToList();
        var view = new StructureView { Structure = open.Position.Structure, Expiration = open.Position.Legs[0].Expiration!, Dte = open.Position.CurrentDte ?? 0, Legs = legs, Credit = -debit, MidCredit = -debit };
        if (broker.NeedsConfirmation && reason != "MANUAL")
        {
            // La regla avisa una vez: mientras la orden preparada siga vigente no se repite.
            if (b.Ticket is { } t && DateTime.UtcNow < t.ExpiresAt) return;
            Offer(run, "close", view, open.Thesis, new(), reason, new());
            return;
        }
        await SendAsync(run, "close", view, open.Thesis, open.Position.PositionId, reason, new(), ct);
    }

    private static double? OfficialCloseOf(List<DailyBar> spy, string date) => spy.FirstOrDefault(x => x.Date == date)?.Close;

    private static string ExitName(string? r) => r switch
    {
        "TAKE_PROFIT" => $"Llegó a {PaperLimits.TakeProfitPct:0} % de la ganancia buscada.", "STOP_LOSS" => "Llegó a la pérdida límite.", "TIME_EXIT" => $"Quedan {PaperLimits.ExitDte} días o menos.",
        "MANUAL" => "Cierre pedido por el trader.", "EXPIRATION" => "Venció.", _ => r ?? "",
    };

    public static string Name(string s) => s switch
    {
        "put_credit_spread" => "Put spread vendido", "call_credit_spread" => "Call spread vendido", "iron_condor" => "Iron condor", "call_debit_spread" => "Call spread comprado", "put_debit_spread" => "Put spread comprado", _ => s,
    };

    private static string Describe(StructureView v) => $"{Name(v.Structure)} {v.Expiration} " + string.Join(" / ", v.Legs.Select(l => $"{(l.Side == "SELL" ? "−" : "+")}{l.Strike:0.##}{l.Type[0]}"));
}
