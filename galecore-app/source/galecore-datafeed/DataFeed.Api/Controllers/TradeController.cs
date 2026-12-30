using DataFeed.Infrastructure.Providers.Tastytrade;
using DataFeed.Application.App.Trade;
using Microsoft.AspNetCore.Mvc;

namespace DataFeed.Controllers;

/// <summary>
/// GaleCore Trade (WS-0157): el tablero de SPY, la práctica histórica y el ciclo automático en paper. Sin <c>Trade:DataDirectory</c>
/// (producción) la práctica y el ciclo responden 503: sólo corren en Dev.
/// </summary>
[ApiController]
[Route("App/Trade")]
[Tags("App.Trade")]
public class TradeController(TradeStateService states, TradeMarket market, TradePractice practice, PaperCycle paper, TradeFiles files, TradeDesk desk, TradeLayers layers, ChainPhotos photos, ICurrentUser user, ILogger<TradeController> logger, TimeProvider? clock = null) : ControllerBase
{
    private DateTime Now => (clock ?? TimeProvider.System).GetUtcNow().UtcDateTime;
    public record LegsBody(string Structure, int Dte, double Delta, double Width, List<StructureLeg>? Legs, string? Expiration, string? Note, int? ExitDays = null, double? EntryCredit = null, double? LimitCredit = null);
    public record NoteBody(string? Note, int? Dte = null, int? ExitDays = null);
    public record SwitchBody(bool Enabled, string? Broker);
    public record ThesisBody(string Author, string Structure, double Delta, double Width, string Summary, List<string>? For, List<string>? Against, string? InvalidIf);

    private async Task<IActionResult> Run<T>(Func<Task<T>> action, bool needsFiles = false)
    {
        if (needsFiles && files.Root == null) return StatusCode(503, new { code = "trade_store_unconfigured", error = "Disponible sólo en desarrollo: falta la carpeta de datos." });
        // Queda en la bitácora quién hizo cada cosa: el id del usuario, sin correo ni nombre.
        PaperCycle.Actor = user.UserId?.ToString() ?? "clave de API";
        try { return Ok(await action()); }
        catch (PracticeException ex) { return Conflict(new { code = "trade_rejected", error = ex.Message }); }
        catch (InvalidOperationException ex) { logger.LogWarning(ex, "GaleCore Trade"); return StatusCode(502, new { code = "trade_source_unavailable", error = ex.Message }); }
    }

    /// <summary>Lo que es de cada persona (capital, decisiones, ficha): exige su sesión; una clave de API no alcanza.</summary>
    private Task<IActionResult> Mine<T>(Func<Guid, Task<T>> action) => user.UserId is not Guid id ? Task.FromResult<IActionResult>(StatusCode(403, new { code = "trade_person_required", error = "Entrá con tu usuario para ver o guardar esto." })) : Run(() => action(id), true);

    /// <summary>
    /// Lo que cambia el libro o la cuenta Paper: sólo su dueño, con su sesión. La clave de API general no es de nadie: no prepara ni propone.
    /// </summary>
    private async Task<IActionResult> Person<T>(Func<Guid, Task<T>> action, bool needsFiles = true)
    {
        if (user.UserId is not Guid id) return StatusCode(403, new { code = "trade_person_required", error = "Esto sólo lo hace una persona con su sesión." });
        try { if (files.Root != null && paper.Access(id) is { Mine: false } a) return StatusCode(403, new { code = a.Code, error = a.Denied }); }
        catch (PracticeException ex) { return Conflict(new { code = "trade_rejected", error = ex.Message }); }
        return await Run(() => action(id), needsFiles);
    }

    public record MoveBody(string Id, double Usd, string From, string To, string Reason, string? Until = null);
    public record AllocationBody(double TotalUsd, List<AllocationItem> Items);
    public record ImpactBody(string Structure, string Expiration, List<StructureLeg> Legs, int Quantity = 1, int? ExitDays = null);
    public record MethodBody(int Version, Dictionary<string, double> Values);
    public record FollowBody(string Expiration, List<StructureLeg> Legs, string From);

    /// <summary>El capital del mandato, la posición, y qué corresponde hacer al volver.</summary>
    [HttpGet("Desk")]
    public Task<IActionResult> Desk(CancellationToken ct) => Mine(id => desk.ViewAsync(id, ct));

    [HttpPut("Desk/Mandate")]
    public Task<IActionResult> DeskMandate([FromBody] MandateEdit b, CancellationToken ct) => Mine(id => { desk.SaveMandate(id, b); return desk.ViewAsync(id, ct); });

    /// <summary>Aporte o retiro del mandato. No mueve dinero ni cuenta como resultado.</summary>
    [HttpPost("Desk/Mandate/Move")]
    public Task<IActionResult> DeskMove([FromBody] MoveBody b, CancellationToken ct) => Mine(id => { desk.Move(id, new CapitalMove(b.Id, default, b.Usd, b.From, b.To, b.Reason, b.Until)); return desk.ViewAsync(id, ct); });

    /// <summary>Reparto del patrimonio entre destinos: rechaza lo que se pasa del total.</summary>
    [HttpPut("Desk/Allocation")]
    public Task<IActionResult> DeskAllocation([FromBody] AllocationBody b) => Mine(id => Task.FromResult(desk.Allocate(id, b.TotalUsd, b.Items ?? new())));

    /// <summary>Antes/Después de una estructura contra mantener y contra SPY de igual delta. No guarda ni prepara nada.</summary>
    [HttpPost("Desk/Impact")]
    public Task<IActionResult> DeskImpact([FromBody] ImpactBody b, CancellationToken ct) => Mine(id => desk.ImpactAsync(id, b.Structure, b.Expiration, b.Legs ?? new(), b.Quantity, b.ExitDays, ct));

    /// <summary>Guarda una decisión: esperar, descartar, borrador o revisar. No crea ninguna orden.</summary>
    [HttpPost("Desk/Decision")]
    public Task<IActionResult> DeskDecision([FromBody] DecisionRequest b, CancellationToken ct) => Mine(id => desk.DecideAsync(id, b, ct));

    /// <summary>Las decisiones y qué hizo SPY después. <paramref name="until"/> oculta todo lo posterior a esa rueda.</summary>
    [HttpGet("Desk/History")]
    public Task<IActionResult> DeskHistory([FromQuery] string? until, CancellationToken ct) => Mine(id => desk.HistoryAsync(id, Date(until, true), ct));

    [HttpGet("Desk/Method")]
    public Task<IActionResult> DeskMethod(CancellationToken ct) => Mine(id => desk.MethodAsync(id, ct));

    [HttpPut("Desk/Method")]
    public Task<IActionResult> DeskMethodSave([FromBody] MethodBody b, CancellationToken ct) => Mine(id => { desk.SaveMethod(id, b.Version, b.Values ?? new()); return desk.MethodAsync(id, ct); });

    /// <summary>VIX, RSP/SPY, tasa a 2 años, crédito y eventos pasados, para mirar debajo del precio.</summary>
    [HttpGet("Layers")]
    public Task<IActionResult> Layers(CancellationToken ct) => Run(() => layers.GetAsync(ct));

    /// <summary>Qué fotos de la cadena de SPY hay guardadas y qué ruedas faltan. No captura nada.</summary>
    [HttpGet("Photos")]
    public Task<IActionResult> Photos(CancellationToken ct) => Run(async () => { var list = await photos.ListAsync(ct); return new { photos = list, gaps = ChainPhotos.Gaps(list, TradeMarket.TodayNy(Now)) }; }, true);

    /// <summary>Las mismas patas, contrato por contrato, en cada foto guardada desde una rueda.</summary>
    [HttpPost("Photos/Follow")]
    public Task<IActionResult> PhotosFollow([FromBody] FollowBody b, CancellationToken ct) => Run(() =>
    {
        if (b.Legs is not { Count: >= 1 and <= 4 } || b.Legs.Any(l => l.Side is not ("BUY" or "SELL") || l.Type is not ("P" or "C") || !(l.Strike > 0))) throw new PracticeException("Elegí entre una y cuatro patas.");
        return photos.FollowAsync(Date(b.Expiration)!, b.Legs, Date(b.From)!, ct);
    }, true);

    private static string? Date(string? d, bool optional = false) => optional && string.IsNullOrEmpty(d) ? null : DateOnly.TryParseExact(d, "yyyy-MM-dd", out _) ? d : throw new PracticeException("La fecha no se entiende.");

    /// <summary>El tablero completo de SPY con lo último disponible y la hora de cada fuente.</summary>
    [HttpGet("State")]
    public Task<IActionResult> State(CancellationToken ct) => Run(() => states.ScreenAsync(ct));

    /// <summary>Qué cambió y qué lo apoya o lo contradice, con el estado de cada dato (WS-0159). Cuentas fijas sobre el tablero; no hay ningún modelo.</summary>
    [HttpGet("Intelligence")]
    public Task<IActionResult> Intelligence(CancellationToken ct) => Run(() => states.IntelligenceAsync(ct));

    /// <summary>La misma lectura en la práctica a ciegas: sin ninguna fecha.</summary>
    [HttpGet("Practice/{id}/Intelligence")]
    public Task<IActionResult> PracticeIntelligence(string id, CancellationToken ct) => Run(async () => TradeIntelligence.Build(await practice.StateAsync(id, ct), Array.Empty<(string, double?, double?)>()), true);

    /// <summary>La cadena de un vencimiento, con cotización, griegas, volumen del día y OI.</summary>
    [HttpGet("Chain")]
    public Task<IActionResult> Chain([FromQuery] string? expiration, CancellationToken ct) => Run(() => ScreenChain(expiration, ct));

    /// <summary>La cadena para la pantalla: no espera el tablero ni la historia. Sin cotización de SPY con la rueda abierta, lo dice.</summary>
    private async Task<TradeChain> ScreenChain(string? expiration, CancellationToken ct)
    {
        var (spot, stale) = await market.SpotAsync(ct);
        var chain = await market.ScreenChainAsync(spot, expiration, ct);
        return stale ? chain with { SpotIsClose = true, Notes = chain.Notes.Append("SPY sin cotización: el precio es del último cierre guardado.").ToList() } : chain;
    }

    /// <summary>La cuenta de una estructura (por delta y ancho, o con patas elegidas). No guarda ni envía nada.</summary>
    [HttpPost("Structure")]
    public Task<IActionResult> Structure([FromBody] LegsBody b, CancellationToken ct) => Run(async () =>
    {
        var chain = await ScreenChain(b.Expiration, ct);
        var (legs, problem) = b.Legs is { Count: > 0 } ? (b.Legs, null) : TradeStructures.Pick(b.Structure, chain.Rows, b.Delta, b.Width);
        return legs == null ? new StructureView { Structure = b.Structure, Dte = chain.Expiry.Dte, Problem = problem }
            : Costed(b.LimitCredit is double limit ? PaperCycle.Priced(b.Structure, legs, chain, limit) : TradeStructures.Evaluate(b.Structure, chain.Expiry.Label, chain.Expiry.Dte, chain.Spot, chain.Rows, legs), chain);
    });

    /// <summary>Con lo que costaría ejecutarla. Con la bolsa cerrada lo dice, sin importes: esas puntas no sirven para operar.</summary>
    private StructureView Costed(StructureView v, TradeChain chain)
    {
        if (v.Problem != null) return v;
        var now = Now; v = PaperCosts.Read(v, chain);
        return v with { Cost = PaperCosts.Estimate(v, false, v.Costs, TradeMarket.Phase(now), now) };
    }

    /// <summary>El resultado estimado el día que se planea salir. Con <c>EntryCredit</c>, desde el precio al que ya se entró.</summary>
    [HttpPost("Exit")]
    public Task<IActionResult> Exit([FromBody] LegsBody b, CancellationToken ct) => Run(async () =>
    {
        if (b.Legs is not { Count: > 0 }) throw new PracticeException("Elegí una estructura.");
        var chain = await ScreenChain(b.Expiration, ct);
        var v = TradeStructures.Evaluate(b.Structure, chain.Expiry.Label, chain.Expiry.Dte, chain.Spot, chain.Rows, b.Legs);
        return PracticePlan.Exit(v, chain.Rows, chain.Spot, b.ExitDays ?? chain.Expiry.Dte, b.EntryCredit ?? v.Credit);
    });

    /// <summary>La mesa: las estructuras de un vencimiento lado a lado, con costos y con lo que habrían dado los últimos tres años.</summary>
    [HttpGet("Compare")]
    public Task<IActionResult> Compare([FromQuery] string? expiration, CancellationToken ct) => Run(async () =>
    {
        var chain = await ScreenChain(expiration, ct);
        var (bars, _, _) = await market.QuickBarsAsync(ct);
        return TradeComparison.Compare(chain, bars[TradeUniverse.Spy].Select(b => b.Close).ToArray()).Select(r => r with { View = Costed(r.View, chain) }).ToList();
    });

    [HttpGet("Practice/{id}/Compare")]
    public Task<IActionResult> PracticeCompare(string id, [FromQuery] int dte, CancellationToken ct) => Run(() => practice.CompareAsync(id, dte, ct), true);

    [HttpGet("Practice")]
    public Task<IActionResult> Practice() => Run(() => Task.FromResult(practice.Summary()), true);

    [HttpPost("Practice")]
    public Task<IActionResult> PracticeStart(CancellationToken ct) => Run(() => practice.StartAsync(ct), true);

    [HttpGet("Practice/{id}")]
    public Task<IActionResult> PracticeGet(string id) => Run(() => Task.FromResult(practice.Get(id)), true);

    [HttpGet("Practice/{id}/State")]
    public Task<IActionResult> PracticeState(string id, CancellationToken ct) => Run(() => practice.StateAsync(id, ct), true);

    [HttpGet("Practice/{id}/Chain")]
    public Task<IActionResult> PracticeChain(string id, [FromQuery] int? dte) => Run(() => Task.FromResult(practice.ChainOf(id, dte)), true);

    [HttpPost("Practice/{id}/Structure")]
    public Task<IActionResult> PracticeStructure(string id, [FromBody] LegsBody b) => Run(() => Task.FromResult(practice.Preview(id, b.Structure, b.Dte, b.Delta, b.Width, b.Legs)), true);

    [HttpPost("Practice/{id}/Open")]
    public Task<IActionResult> PracticeOpen(string id, [FromBody] LegsBody b, CancellationToken ct) => Run(() => practice.OpenAsync(id, b.Structure, b.Dte, b.Delta, b.Width, b.Legs, b.Note, ct, b.ExitDays), true);

    /// <summary>Práctica: el resultado el día que se planea salir, según SPY y la volatilidad.</summary>
    [HttpPost("Practice/{id}/Exit")]
    public Task<IActionResult> PracticeExit(string id, [FromBody] LegsBody b) => Run(() => Task.FromResult(practice.Exit(id, b.Structure, b.Dte, b.Legs, b.ExitDays ?? b.Dte)), true);

    [HttpPost("Practice/{id}/Pass")]
    public Task<IActionResult> PracticePass(string id, [FromBody] NoteBody b, CancellationToken ct) => Run(() => practice.PassAsync(id, b.Note, ct, b.Dte, b.ExitDays), true);

    [HttpPost("Practice/{id}/Close")]
    public Task<IActionResult> PracticeClose(string id, [FromBody] NoteBody b, CancellationToken ct) => Run(() => practice.CloseAsync(id, b.Note, ct), true);

    [HttpPost("Practice/{id}/Advance")]
    public Task<IActionResult> PracticeAdvance(string id, [FromQuery] int days, CancellationToken ct) => Run(() => practice.AdvanceAsync(id, days, ct), true);

    [HttpPost("Practice/{id}/Reveal")]
    public Task<IActionResult> PracticeReveal(string id, CancellationToken ct) => Run(() => practice.RevealAsync(id, ct), true);

    /// <summary>El ciclo en paper: interruptor, posición, órdenes y bitácora.</summary>
    [HttpGet("Paper")]
    public Task<IActionResult> Paper(CancellationToken ct) => Run(() => paper.ViewAsync(user.UserId, ct), true);

    [HttpPost("Paper/Switch")]
    public Task<IActionResult> PaperSwitch([FromBody] SwitchBody b, CancellationToken ct) => Person(async _ => { await paper.SwitchAsync(b.Enabled, b.Broker, ct); return await paper.ViewAsync(user.UserId, ct); }, true);

    /// <summary>Evalúa ya, con los mismos controles que en horario. No se corta si se cierra la pestaña: una orden no puede quedar a medias.</summary>
    [HttpPost("Paper/Run")]
    public Task<IActionResult> PaperRun(CancellationToken ct) => Person(async _ => { await paper.RunAsync(true, null, CancellationToken.None); return await paper.ViewAsync(user.UserId, ct); }, true);

    /// <summary>Una idea escrita por un agente. Entra al ciclo como cualquier otra: el riesgo lo autoriza el código, no el agente.</summary>
    [HttpPost("Paper/Thesis")]
    public Task<IActionResult> PaperThesis([FromBody] ThesisBody b, CancellationToken ct) => Person(async _ =>
    {
        if (string.IsNullOrWhiteSpace(b.Author) || string.IsNullOrWhiteSpace(b.Summary) || string.IsNullOrWhiteSpace(b.InvalidIf) || b.Summary.Length > 600
            || !(b.Delta is >= 0.05 and <= 0.60) || !(b.Width is >= 1 and <= 10)) throw new PracticeException("A la idea le falta autor, resumen, qué la invalida, o tiene delta o ancho fuera de rango.");
        await paper.RunAsync(true, new PaperThesis(b.Author, b.Structure, b.Delta, b.Width, b.Summary, b.For ?? new(), b.Against ?? new(), b.InvalidIf), CancellationToken.None);
        return await paper.ViewAsync(user.UserId, ct);
    }, true);

    /// <summary>Pide cerrar esa posición, y sólo ésa.</summary>
    [HttpPost("Paper/Position/{id}/Close")]
    public Task<IActionResult> PaperClose(string id, CancellationToken ct) => Person(async _ => { await paper.CloseNowAsync(id, CancellationToken.None); return await paper.ViewAsync(user.UserId, ct); }, true);

    /// <summary>Prepara una orden armada por el trader. La idea y qué la invalida son opcionales; objetivo, stop y salida, no: son la regla de la posición. No envía nada.</summary>
    [HttpPost("Paper/Ticket")]
    public Task<IActionResult> PaperTicket([FromBody] TicketBody b, CancellationToken ct) => Person(async who =>
    {
        if (b.Summary?.Length > 600 || b.InvalidIf?.Length > 300) throw new PracticeException("La idea va en hasta 600 caracteres y qué la invalida, en hasta 300.");
        await paper.PrepareAsync(b.Structure, b.Expiration, b.Legs, new PaperThesis("trader", b.Structure, 0, 0, b.Summary?.Trim() ?? "", new(), new(), b.InvalidIf?.Trim() ?? "") { ThesisId = Guid.TryParseExact(b.ThesisId, "N", out _) ? b.ThesisId : null, ExitOn = string.IsNullOrWhiteSpace(b.ExitOn) ? null : b.ExitOn }, ct,
            (v, book) => desk.OrderChecks(who, v, book), b.LimitCredit, b.Exit);
        return await paper.ViewAsync(user.UserId, ct);
    }, true);

    /// <summary>
    /// El ok del trader a una orden preparada: es lo único que hace salir una orden a IBKR Paper. Sólo con la sesión del dueño: una clave de API
    /// nunca confirma. <paramref name="widthOk"/>: aceptó aparte un cierre que paga más que el ancho.
    /// <paramref name="staleOk"/>: aceptó aparte cerrar con el precio viejo de alguna pata; al abrir no vale.
    /// </summary>
    [HttpPost("Paper/Ticket/{id}/Confirm")]
    public Task<IActionResult> PaperConfirm(string id, CancellationToken ct, [FromQuery] bool widthOk = false, [FromQuery] bool staleOk = false) => Person(async who => { await paper.ConfirmAsync(id, CancellationToken.None, (v, b) => desk.OrderChecks(who, v, b), widthOk, staleOk); return await paper.ViewAsync(user.UserId, ct); }, true);

    /// <summary>
    /// Cambia el límite de la orden preparada, de apertura o de cierre. En signo de crédito: + cobra, − paga; null vuelve al natural. Prepara otra, con otro
    /// identificador: hay que confirmarla de nuevo. No envía nada.
    /// </summary>
    [HttpPost("Paper/Ticket/{id}/Limit")]
    public Task<IActionResult> PaperTicketLimit(string id, [FromBody] LimitBody b, CancellationToken ct) => Person(async who => { await paper.LimitAsync(id, b.LimitCredit, CancellationToken.None, (v, book) => desk.OrderChecks(who, v, book)); return await paper.ViewAsync(user.UserId, ct); }, true);

    [HttpPost("Paper/Ticket/{id}/Discard")]
    public Task<IActionResult> PaperDiscard(string id, CancellationToken ct) => Person(async _ => { await paper.DiscardAsync(id, ct); return await paper.ViewAsync(user.UserId, ct); }, true);

    /// <summary>Cancela esa orden, y sólo ésa. No envía ninguna otra.</summary>
    [HttpPost("Paper/Order/{reference}/Cancel")]
    public Task<IActionResult> PaperOrderCancel(string reference, CancellationToken ct) => Person(async _ => { await paper.CancelPendingAsync(CancellationToken.None, reference); return await paper.ViewAsync(user.UserId, ct); }, true);

    /// <summary>Destraba una orden sin confirmar con lo que muestra la cuenta. Si IBKR no alcanza para saber, no cambia nada.</summary>
    [HttpPost("Paper/Order/{reference}/Resolve")]
    public Task<IActionResult> PaperOrderResolve(string reference, CancellationToken ct) => Person(async _ => { await paper.ResolvePendingAsync(CancellationToken.None, reference); return await paper.ViewAsync(user.UserId, ct); }, true);

    /// <summary>La posición se cerró desde TWS: se da por cerrada sólo si la cuenta lo confirma.</summary>
    /// <summary>El trader vio que la posición salió de una orden que se daba por terminada.</summary>
    [HttpPost("Paper/Position/{id}/LateSeen")]
    public Task<IActionResult> PaperLateSeen(string id, CancellationToken ct) => Person(async _ => { await paper.AckLateAsync(id, CancellationToken.None); return await paper.ViewAsync(user.UserId, ct); }, true);

    /// <summary>Adelanta la salida por tiempo de esa posición. Nunca la corre para adelante.</summary>
    [HttpPost("Paper/Position/{id}/Exit")]
    public Task<IActionResult> PaperExit(string id, [FromBody] ExitBody b, CancellationToken ct) => Person(async _ => { await paper.AdvanceExitAsync(id, b.ExitOn, CancellationToken.None); return await paper.ViewAsync(user.UserId, ct); }, true);
    public record ExitBody(string? ExitOn);

    [HttpPost("Paper/Position/{id}/ClosedOutside")]
    public Task<IActionResult> PaperClosedOutside(string id, [FromBody] OutsideBody b, CancellationToken ct) => Person(async _ => { await paper.ClosedOutsideAsync(b.Debit, CancellationToken.None, id); return await paper.ViewAsync(user.UserId, ct); }, true);

    [HttpPost("Paper/Lesson")]
    public Task<IActionResult> PaperLesson([FromBody] LessonBody b, CancellationToken ct) => Person(async _ => { await paper.LearnAsync(b.PositionId, b.Text ?? "", ct); return await paper.ViewAsync(user.UserId, ct); }, true);

    public record TicketBody(string Structure, string Expiration, List<StructureLeg> Legs, string? Summary = null, string? InvalidIf = null, string? ThesisId = null, string? ExitOn = null, double? LimitCredit = null, TradePlan? Exit = null);
    public record LimitBody(double? LimitCredit);
    /// <summary>Precio de un cierre que quedó sin informar. Se carga una sola vez.</summary>
    [HttpPost("Paper/Closed/{positionId}/Price")]
    public Task<IActionResult> PaperClosedPrice(string positionId, [FromBody] PriceBody b, CancellationToken ct) => Person(async _ => { await paper.PriceCloseAsync(positionId, b.Debit, CancellationToken.None, b.PnlUsd, b.Note, b.Confirm); return await paper.ViewAsync(user.UserId, ct); }, true);

    /// <summary>Carga el cierre de SPY verificado de un vencimiento simulado que quedó pendiente.</summary>
    [HttpPost("Paper/Settlement/Verify")]
    public Task<IActionResult> PaperVerifySettlement([FromBody] SettlementBody b, CancellationToken ct) => Person(async _ => { await paper.VerifySettlementAsync(b.SpyClose, b.Source, CancellationToken.None, b.Confirm); return await paper.ViewAsync(user.UserId, ct); }, true);
    public record SettlementBody(double SpyClose, string Source, bool Confirm = false);

    /// <summary>El trader revisó una inconsistencia con la cuenta. No se levanta si la cuenta no coincide.</summary>
    [HttpPost("Paper/Unblock")]
    public Task<IActionResult> PaperUnblock([FromBody] UnblockBody b, CancellationToken ct) => Person(async _ => { await paper.UnblockAsync(CancellationToken.None, b.ResultMissing, b.PnlUsd, b.Note, b.Confirm, b.SeenAt); return await paper.ViewAsync(user.UserId, ct); }, true);

    /// <summary>Confirma el precio de una entrada que IBKR informó sólo por costo medio.</summary>
    [HttpPost("Paper/EntryPrice")]
    public Task<IActionResult> PaperEntryPrice([FromBody] EntryBody b, CancellationToken ct) => Person(async _ => { await paper.EntryPriceAsync(b.Credit, CancellationToken.None); return await paper.ViewAsync(user.UserId, ct); }, true);
    public record EntryBody(double Credit);

    public record PriceBody(double? Debit, double? PnlUsd, string? Note, bool Confirm = false);
    public record UnblockBody(DateTime SeenAt, bool? ResultMissing, double? PnlUsd, string? Note, bool Confirm = false);

    /// <summary>El ciclo y el puente como procesos, para Configuración → Plataforma. No consulta la cuenta.</summary>
    [HttpGet("Paper/Process")]
    public Task<IActionResult> PaperProcess(CancellationToken ct) => Run(() => paper.ProcessAsync(user.UserId, ct), true);

    /// <summary>El registro de avisos: emitido, entregado y visto, y si el canal está fallando. Leerlo no marca nada como visto.</summary>
    [HttpGet("Paper/Notices")]
    public Task<IActionResult> PaperNotices([FromServices] PaperNotices notices) => Run(() => Task.FromResult(paper.Denied(user.UserId) == null ? notices.View() : notices.View() with { Failing = false, Book = new() }), true);

    [HttpPost("Paper/Notices/{id}/Seen")]
    public Task<IActionResult> PaperNoticeSeen(string id, [FromServices] PaperNotices notices, CancellationToken ct) => Person(async _ => { await notices.SeenAsync(id, ct); return notices.View(); });

    public record OutsideBody(double? Debit);
    public record LessonBody(string PositionId, string? Text);
}
