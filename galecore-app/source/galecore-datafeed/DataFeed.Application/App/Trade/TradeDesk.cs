using DataFeed.Application.App.Ars;
using DataFeed.Application.App.Macro;
using MediatR;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;

namespace DataFeed.Application.App.Trade;

public record DeskView(CapitalView Capital, ContinuityView Continuity, AllocationView? Allocation, int BrokenRecords, List<TradeDecision> Theses)
{
    public PaperAccess Access { get; init; } = PaperAccess.Own;
}

public record MandateEdit(int Version, double CapitalUsd, double? RiskPerTradeUsd, double? OpenRiskUsd, double ReserveUsd, string? ReserveReason);

public record DecisionRequest(string RequestId, string Kind, string Direction, string Reason, string? ReviewIf, string? ReviewOn, DecisionPlan? Plan, List<DecisionAlternative>? Alternatives, DateTime? DataAt, bool NewThesis = false, DecisionOrigin? Origin = null, SearchTrace? Search = null);

/// <summary>
/// Lo que rodea a la mesa: el capital del mandato, el Antes/Después, la ficha del método y el registro de decisiones. Lee el libro de Paper y nunca
/// lo escribe: de acá no sale ninguna orden, ni siquiera preparada.
/// </summary>
public class TradeDesk(TradeStateService states, TradeMarket market, PaperCycle paper, UserFiles store, IConfiguration config, IServiceScopeFactory scopes, ILogger<TradeDesk> logger, TimeProvider? clock = null)
{
    private const string MandateFile = "mandato.json", MandateLog = "mandato-historia.jsonl", MethodFile = "metodo.json", MethodLog = "metodo-historia.jsonl", DecisionsFile = "decisiones.jsonl", AllocationFile = "reparto.json", PesosFile = "pesos.jsonl";
    private readonly TimeProvider _clock = clock ?? TimeProvider.System;
    private DateTime Now => _clock.GetUtcNow().UtcDateTime;

    // ── Capital ──

    public TradeMandate Mandate(Guid user) => store.Read<TradeMandate>(user, MandateFile) ?? new TradeMandate();

    private static bool Money(double v, double max = 1e9) => double.IsFinite(v) && v >= 0 && v <= max;

    /// <summary>Guarda el mandato del trader. <c>Version</c> es la que tenía a la vista: si otro lo cambió, no lo pisa.</summary>
    public TradeMandate SaveMandate(Guid user, MandateEdit e) => store.Locked(user, dir =>
    {
        var was = Mandate(user);
        if (was.Version != e.Version) throw new PracticeException("El mandato cambió: revisalo antes de guardar.");
        if (!Money(e.CapitalUsd) || e.CapitalUsd <= 0) throw new PracticeException("El capital tiene que ser mayor que cero.");
        if (!Money(e.ReserveUsd) || e.ReserveUsd > e.CapitalUsd) throw new PracticeException("La reserva no puede superar el capital.");
        if (e.ReserveUsd > 0 && string.IsNullOrWhiteSpace(e.ReserveReason)) throw new PracticeException("Escribí para qué es la reserva.");
        if (e.RiskPerTradeUsd is double r && (!Money(r) || r <= 0 || r > PaperLimits.MaxLossUsd)) throw new PracticeException($"El riesgo por operación sólo puede achicar el límite vigente de USD {PaperLimits.MaxLossUsd:0}.");
        if (e.OpenRiskUsd is double o && (!Money(o) || o <= 0 || o > e.CapitalUsd)) throw new PracticeException("El riesgo abierto no puede superar el capital.");
        var next = was with { Version = was.Version + 1, SavedAt = Now, StartedAt = was.StartedAt ?? paper.FirstEntryAt(user) ?? Now, CapitalUsd = e.CapitalUsd, RiskPerTradeUsd = e.RiskPerTradeUsd, OpenRiskUsd = e.OpenRiskUsd, ReserveUsd = e.ReserveUsd, ReserveReason = e.ReserveReason?.Trim() };
        store.Append(dir, MandateLog, next, Now); store.Write(dir, MandateFile, next);
        return next;
    });

    /// <summary>Aporte o retiro. No es resultado. El mismo pedido repetido no se anota dos veces.</summary>
    public TradeMandate Move(Guid user, CapitalMove m) => store.Locked(user, dir =>
    {
        var was = Mandate(user);
        if (was.Moves.Any(x => x.Id == m.Id)) return was;
        if (was.Example) throw new PracticeException("Primero guardá tu mandato.");
        if (string.IsNullOrWhiteSpace(m.Id) || m.Id.Length > 64 || m.Usd == 0 || !Money(Math.Abs(m.Usd)) || new[] { m.From, m.To, m.Reason }.Any(t => string.IsNullOrWhiteSpace(t) || t.Length > 200)) throw new PracticeException("Faltan importe, origen, destino o motivo.");
        if (!string.IsNullOrEmpty(m.Until) && (!DateOnly.TryParseExact(m.Until, "yyyy-MM-dd", out var until) || until < TodayAr(Now))) throw new PracticeException("La vigencia tiene que ser de hoy en adelante.");
        if (was.CapitalUsd + was.Moves.Sum(x => x.Usd) + m.Usd < 0) throw new PracticeException("El retiro supera lo aportado.");
        var next = was with { Version = was.Version + 1, SavedAt = Now, Moves = was.Moves.Append(m with { At = Now, Until = string.IsNullOrEmpty(m.Until) ? null : m.Until }).ToList() };
        store.Append(dir, MandateLog, next, Now); store.Write(dir, MandateFile, next);
        return next;
    });

    public AllocationView Allocate(Guid user, double total, List<AllocationItem> items) => store.Locked(user, dir =>
    {
        if (items.Count > 20) throw new PracticeException("Demasiados destinos.");
        var v = TradeCapital.Allocate(total, items);
        if (v.Problem != null) throw new PracticeException(v.Problem);
        store.Write(dir, AllocationFile, v);
        return v;
    });

    public async Task<DeskView> ViewAsync(Guid user, CancellationToken ct)
    {
        var (book, account, broker) = await paper.LedgerAsync(user, ct); var (decisions, broken) = store.Lines<TradeDecision>(user, DecisionsFile); var last = states.Last;
        return new(TradeCapital.View(Mandate(user), book, Now, broker?.Balances), TradeDecisions.Continue(book, account, decisions, last?.Situations.Select(s => s.Id).ToList(), last?.Spot, TradeMarket.TodayNy(Now), last?.Situations.GroupBy(s => s.Id).ToDictionary(g => g.Key, g => g.First().Title)),
            store.Read<AllocationView>(user, AllocationFile), broken, TradeDecisions.Alive(decisions, book)) { Access = paper.Access(user) };
    }

    /// <summary>Antes/Después de sumar una estructura, sin guardar nada. La cantidad es para estudiar: el piloto sigue enviando un contrato.</summary>
    public async Task<ImpactView> ImpactAsync(Guid user, string structure, string expiration, List<StructureLeg> legs, int quantity, int? exitDays, CancellationToken ct)
    {
        if (quantity is < 1 or > 50) throw new PracticeException("La cantidad tiene que estar entre 1 y 50.");
        var state = await states.LiveAsync(ct); var chain = await market.ChainAsync(state.Spot, expiration, ct);
        var v = TradeStructures.Evaluate(structure, chain.Expiry.Label, chain.Expiry.Dte, chain.Spot, chain.Rows, legs);
        if (v.Problem != null) throw new PracticeException("No se pudo armar: " + v.Problem + ".");
        var (book, _, broker) = await paper.LedgerAsync(user, ct); var mandate = Mandate(user); var capital = TradeCapital.View(mandate, book, Now, broker?.Balances); var now = capital.Base;
        int days = exitDays ?? Math.Max(1, v.Dte - PaperLimits.ExitDte); var exit = PracticePlan.Exit(v, chain.Rows, chain.Spot, days, v.Credit); ExitView? openExit = null;
        if (book.Open is { } open)
            try
            {
                var held = open.Position.Legs; var rows = await market.LegsAsync(held[0].Expiration!, held.Select(l => l.Strike), ct); var own = held.Select(l => new StructureLeg(l.Side, l.Type == "PUT" ? "P" : "C", l.Strike)).ToList();
                var seen = TradeStructures.Evaluate(open.Position.Structure, rows.Expiry.Label, rows.Expiry.Dte, rows.Spot, rows.Rows, own); var close = TradeStructures.CloseDebit(held, rows.Rows);
                double? delta = seen.Problem == null && seen.Legs.All(l => l.Delta != null) ? Math.Round(seen.Legs.Sum(l => (l.Side == "BUY" ? 1 : -1) * l.Delta!.Value) * 100, 2) : null;
                now = now with { OptionsUsd = close is double c ? Math.Round(-c * 100, 2) : now.OptionsUsd, Delta = delta };
                // Lo que cambia desde hoy: se parte del costo de cerrarla ahora, y la entrada ya se pagó.
                if (close is double from && seen.Problem == null) openExit = PracticePlan.Exit(seen with { Costs = seen.Costs / 2 }, rows.Rows, rows.Spot, days, from);
            }
            catch (Exception ex) when (ex is InvalidOperationException or TimeoutException) { logger.LogWarning("GaleCore Trade: sin precios de la posición abierta ({Error})", ex.GetType().Name); }
        return TradeCapital.Impact(now, mandate, v, quantity, chain.Spot, await paper.EntryProblemAsync(user, v, chain, ct), exit, openExit, book.Open != null, broker?.Balances, chain.AsOf);
    }

    /// <summary>Los topes del mandato de esta persona, para quien prepara o confirma una orden.</summary>
    public List<PaperCheck> OrderChecks(Guid user, StructureView v, PaperBook book) { var m = Mandate(user); return TradeCapital.Checks(v, m, TradeCapital.View(m, book, Now)); }

    // ── Decisiones ──

    public TradeDecision Decide(Guid user, DecisionRequest q, PaperBook book, CapitalView capital) => store.Locked(user, dir =>
    {
        var (all, _) = store.Lines<TradeDecision>(user, DecisionsFile);
        if (string.IsNullOrWhiteSpace(q.RequestId) || q.RequestId.Length > 64) throw new PracticeException("Falta el identificador del pedido.");
        if (all.FirstOrDefault(d => d.RequestId == q.RequestId) is { } done) return done;
        static bool Bad(string? t, int max) => t != null && t.Length > max;
        if (!TradeDecisions.Kinds.Contains(q.Kind) || q.Direction is not ("alcista" or "bajista" or "neutral" or "movimiento" or "")) throw new PracticeException("Esa decisión no existe.");
        if (string.IsNullOrWhiteSpace(q.Reason) || Bad(q.Reason, 600)) throw new PracticeException("Escribí el motivo, en hasta 600 caracteres.");
        if (q.Kind == "esperar" && string.IsNullOrWhiteSpace(q.ReviewIf) && string.IsNullOrWhiteSpace(q.ReviewOn)) throw new PracticeException("Decí qué tendría que pasar o cuándo volver a mirarlo.");
        var today = TradeMarket.TodayNy(Now);
        if (Bad(q.ReviewIf, 300) || (!string.IsNullOrEmpty(q.ReviewOn) && (!DateOnly.TryParseExact(q.ReviewOn, "yyyy-MM-dd", out var review) || review < today))) throw new PracticeException("La fecha de revisión tiene que ser de hoy en adelante.");
        if (q.Alternatives is { Count: > 8 } || q.Alternatives?.Any(a => a.Legs.Count > 4 || a.Structure.Length > 40) == true) throw new PracticeException("Demasiadas alternativas.");
        if (q.Origin is { } from && (string.IsNullOrWhiteSpace(from.Project) || Bad(from.Project, 80) || Bad(from.Chat, 80) || Bad(from.Title, 200))) throw new PracticeException("El origen de la decisión no se entiende.");
        if (q.Search is { } s && (string.IsNullOrWhiteSpace(s.Id) || s.Id.Length > 64 || Bad(s.Intent, 40) || Bad(s.Quality, 40) || s.Expirations is not { Count: <= 8 } || s.Shown is not { Count: <= 8 } || s.Discards is not { Count: <= 20 } || s.Expirations.Concat(s.Shown).Concat(s.Discards.Keys).Any(t => Bad(t, 200)))) throw new PracticeException("La búsqueda que acompaña a la decisión no se entiende.");
        if (q.Kind == "borrador")
        {
            if (q.Plan is not { } p || new[] { p.Goal, p.Invalidation, p.Responsible }.Any(t => string.IsNullOrWhiteSpace(t) || t.Length > 300) || !DateOnly.TryParseExact(p.ExitOn, "yyyy-MM-dd", out var exit) || exit < today) throw new PracticeException("El borrador necesita objetivo, invalidación, fecha de salida y responsable.");
            if (q.Alternatives?.FirstOrDefault(a => a.Chosen) is not { } chosen) throw new PracticeException("Elegí la estructura del borrador.");
            if (string.CompareOrdinal(p.ExitOn, chosen.Expiration) > 0) throw new PracticeException("La salida no puede ser posterior al vencimiento.");
            if (book.Pending != null || book.Blocked != null) throw new PracticeException("Conciliar antes de continuar.");
            if (book.Open != null) throw new PracticeException("Ya estás expuesto: revisá la posición abierta.");
        }
        if (q.Kind == "revisar" && book.Open == null) throw new PracticeException("No hay una posición abierta.");
        var active = q.Kind == "revisar" && book.Open!.Thesis.ThesisId is { } held ? all.LastOrDefault(d => d.ThesisId == held) : q.NewThesis ? null : TradeDecisions.Active(all, book.Broker, q.Direction, book.Closed);
        var state = states.Last;
        var d = new TradeDecision
        {
            Id = Guid.NewGuid().ToString("N"), RequestId = q.RequestId, ThesisId = active?.ThesisId ?? (q.Kind == "revisar" ? book.Open!.Thesis.ThesisId : null) ?? Guid.NewGuid().ToString("N"), Version = (active?.Version ?? 0) + 1, At = Now,
            DataAt = q.DataAt ?? state?.GeneratedAt, Session = state?.Session, Account = book.Broker, Kind = q.Kind, Direction = q.Direction, Reason = q.Reason.Trim(), ReviewIf = q.ReviewIf?.Trim(), ReviewOn = string.IsNullOrEmpty(q.ReviewOn) ? null : q.ReviewOn,
            Plan = q.Plan, Alternatives = q.Alternatives ?? new(), Spot = state?.Spot, EquityUsd = capital.EquityUsd, OpenRiskUsd = capital.Base.OpenRiskUsd, PositionId = book.Open?.Position.PositionId, OrderRef = book.Pending?.Ref,
            Situations = state?.Situations.Select(s => s.Id).ToList() ?? new(), Origin = q.Origin, Search = q.Search,
        };
        store.Append(dir, DecisionsFile, d, Now);
        return d;
    });

    public async Task<DeskView> DecideAsync(Guid user, DecisionRequest q, CancellationToken ct)
    {
        var (book, _, broker) = await paper.LedgerAsync(user, ct);
        Decide(user, q, book, TradeCapital.View(Mandate(user), book, Now, broker?.Balances));
        return await ViewAsync(user, ct);
    }

    /// <summary>Las decisiones y qué hizo SPY después. Con <paramref name="until"/>, sólo lo que se sabía hasta esa rueda.</summary>
    public async Task<DecisionHistory> HistoryAsync(Guid user, string? until, CancellationToken ct)
    {
        var (all, _) = store.Lines<TradeDecision>(user, DecisionsFile); var spy = (await market.BarsAsync(ct)).Bars.GetValueOrDefault(TradeUniverse.Spy) ?? new();
        // La vela en curso no es un cierre.
        if (TradeMarket.Phase(Now) is "abierto" or "antes") { var today = TradeMarket.TodayNy(Now).ToString("yyyy-MM-dd"); spy = spy.Where(b => b.Date != today).ToList(); }
        if (until != null) { spy = spy.Where(b => string.CompareOrdinal(b.Date, until) <= 0).ToList(); all = all.Where(d => d.Session != null && string.CompareOrdinal(d.Session, until) <= 0).ToList(); }
        return TradeDecisions.History(all, spy);
    }

    // ── Método ──

    private TradeMethod Original()
    {
        var file = Path.Combine(config["contentRoot"] ?? AppContext.BaseDirectory, "Files", "Trade", "metodo_spy_ruptura.json");
        return System.Text.Json.JsonSerializer.Deserialize<TradeMethod>(File.ReadAllText(file), TradeFiles.Json) ?? throw new InvalidOperationException("La ficha del método está vacía.");
    }

    public TradeMethod Method(Guid user) => store.Read<TradeMethod>(user, MethodFile) ?? Original();

    public TradeMethod SaveMethod(Guid user, int version, Dictionary<string, double> values) => store.Locked(user, dir =>
    {
        var was = Method(user);
        if (was.Version != version) throw new PracticeException("La ficha cambió: revisala antes de guardar.");
        var next = TradeMethods.Edit(Original(), was, values, Now);
        store.Append(dir, MethodLog, next, Now); store.Write(dir, MethodFile, next);
        return next;
    });

    public async Task<MethodView> MethodAsync(Guid user, CancellationToken ct)
    {
        var m = Method(user); var state = await states.LiveAsync(ct); var today = TradeMarket.TodayNy(Now); var phase = TradeMarket.Phase(Now); var date = today.ToString("yyyy-MM-dd");
        var spy = (await market.BarsAsync(ct)).Bars[TradeUniverse.Spy]; var closed = phase == "después" ? spy : spy.Where(b => b.Date != date).ToList();
        MethodCandidate? candidate = null;
        if (TradeMethods.Signals(closed, (int)m["lookback"]).LastOrDefault() is { Passes: true })
            try
            {
                var term = state.Term.Where(t => t.Dte >= m["minDte"] && t.Dte <= m["maxDte"]).MaxBy(t => t.Dte);
                candidate = term == null ? new(null, "No hay un vencimiento en ese plazo.", null, null) : TradeMethods.Pick(m, await market.ChainAsync(state.Spot, term.Label, ct));
            }
            catch (Exception ex) when (ex is InvalidOperationException or TimeoutException) { candidate = new(null, "La cadena no respondió.", null, null); }
        return TradeMethods.Evaluate(m, closed, state.Spot, phase == "abierto", today, candidate);
    }

    // ── Pesos ──

    private static DateOnly TodayAr(DateTime utc) => DateOnly.FromDateTime(utc.AddHours(-3));

    public async Task<PesosResult> PesosAsync(PesosInput input, CancellationToken ct)
    {
        var first = PesosPlan.Build(input, TodayAr(Now));
        if (first.SurplusArs <= 0) return first;
        MacroArgentinaResponse? board = null;
        try { using var scope = scopes.CreateScope(); board = await scope.ServiceProvider.GetRequiredService<IMediator>().Send(new MacroArgentinaRequest(), ct); }
        catch (Exception ex) when (!ct.IsCancellationRequested) { logger.LogWarning("Pesos: sin tablero argentino ({Error})", ex.GetType().Name); }
        return PesosPlan.Build(input, TodayAr(Now), board);
    }

    /// <summary>La última versión de cada plan, del más nuevo al más viejo.</summary>
    public List<PesosDecision> Pesos(Guid user) => store.Lines<PesosDecision>(user, PesosFile).Items.GroupBy(p => p.Id).Select(g => g.Last()).OrderByDescending(p => p.At).ToList();

    public async Task<List<PesosDecision>> SavePesosAsync(Guid user, string requestId, PesosInput input, List<PesosShare> shares, string reason, string? reviewOn, CancellationToken ct)
    {
        if (string.IsNullOrWhiteSpace(requestId) || requestId.Length > 64) throw new PracticeException("Falta el identificador del pedido.");
        if (!string.IsNullOrEmpty(reviewOn) && (!DateOnly.TryParseExact(reviewOn, "yyyy-MM-dd", out var on) || on < TodayAr(Now))) throw new PracticeException("La fecha de revisión tiene que ser de hoy en adelante.");
        var result = await PesosAsync(input, ct); PesosPlan.Check(result, shares, reason);
        store.Locked(user, dir =>
        {
            if (Pesos(user).All(p => p.RequestId != requestId)) store.Append(dir, PesosFile, new PesosDecision(Guid.NewGuid().ToString("N"), requestId, Now, input, result, shares, reason.Trim(), string.IsNullOrEmpty(reviewOn) ? null : reviewOn), Now);
            return true;
        });
        return Pesos(user);
    }

    /// <summary>Lo que pasó de verdad, al lado del plan. El plan original no cambia.</summary>
    public List<PesosDecision> ReviewPesos(Guid user, string id, List<PesosShare> actual, string? note)
    {
        store.Locked(user, dir =>
        {
            var plan = Pesos(user).FirstOrDefault(p => p.Id == id) ?? throw new PracticeException("Ese plan no existe.");
            if (actual.Count is 0 or > 12 || actual.Any(s => string.IsNullOrWhiteSpace(s.Destination) || s.Destination.Length > 80 || !double.IsFinite(s.Ars) || s.Ars < 0) || note is { Length: > 600 }) throw new PracticeException("Cargá cada destino con lo que pasó de verdad.");
            store.Append(dir, PesosFile, plan with { Actual = actual, ReviewedAt = Now, ReviewNote = note?.Trim() }, Now);
            return true;
        });
        return Pesos(user);
    }
}
