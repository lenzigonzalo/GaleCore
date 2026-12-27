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
public class TradeController(TradeStateService states, TradeMarket market, TradePractice practice, PaperCycle paper, TradeFiles files, ICurrentUser user, ILogger<TradeController> logger) : ControllerBase
{
    public record LegsBody(string Structure, int Dte, double Delta, double Width, List<StructureLeg>? Legs, string? Expiration, string? Note, int? ExitDays = null);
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

    /// <summary>El tablero completo de SPY con lo último disponible y la hora de cada fuente.</summary>
    [HttpGet("State")]
    public Task<IActionResult> State(CancellationToken ct) => Run(() => states.LiveAsync(ct));

    /// <summary>Qué cambió y qué lo apoya o lo contradice, con el estado de cada dato (WS-0159). Cuentas fijas sobre el tablero; no hay ningún modelo.</summary>
    [HttpGet("Intelligence")]
    public Task<IActionResult> Intelligence(CancellationToken ct) => Run(() => states.IntelligenceAsync(ct));

    /// <summary>La misma lectura en la práctica a ciegas: sin ninguna fecha.</summary>
    [HttpGet("Practice/{id}/Intelligence")]
    public Task<IActionResult> PracticeIntelligence(string id, CancellationToken ct) => Run(async () => TradeIntelligence.Build(await practice.StateAsync(id, ct), Array.Empty<(string, double?, double?)>()), true);

    /// <summary>La cadena de un vencimiento, con cotización, griegas, volumen del día y OI.</summary>
    [HttpGet("Chain")]
    public Task<IActionResult> Chain([FromQuery] string? expiration, CancellationToken ct) => Run(async () => await market.ChainAsync((await states.LiveAsync(ct)).Spot, expiration, ct));

    /// <summary>La cuenta de una estructura (por delta y ancho, o con patas elegidas). No guarda ni envía nada.</summary>
    [HttpPost("Structure")]
    public Task<IActionResult> Structure([FromBody] LegsBody b, CancellationToken ct) => Run(async () =>
    {
        var chain = await market.ChainAsync((await states.LiveAsync(ct)).Spot, b.Expiration, ct);
        var (legs, problem) = b.Legs is { Count: > 0 } ? (b.Legs, null) : TradeStructures.Pick(b.Structure, chain.Rows, b.Delta, b.Width);
        return legs == null ? new StructureView { Structure = b.Structure, Dte = chain.Expiry.Dte, Problem = problem }
            : TradeStructures.Evaluate(b.Structure, chain.Expiry.Label, chain.Expiry.Dte, chain.Spot, chain.Rows, legs);
    });

    /// <summary>La mesa: las estructuras de un vencimiento lado a lado, con costos y con lo que habrían dado los últimos tres años.</summary>
    [HttpGet("Compare")]
    public Task<IActionResult> Compare([FromQuery] string? expiration, CancellationToken ct) => Run(async () =>
    {
        var chain = await market.ChainAsync((await states.LiveAsync(ct)).Spot, expiration, ct);
        var (bars, _, _) = await market.BarsAsync(ct);
        return TradeComparison.Compare(chain, bars[TradeUniverse.Spy].Select(b => b.Close).ToArray());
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
    public Task<IActionResult> Paper(CancellationToken ct) => Run(() => paper.ViewAsync(ct), true);

    [HttpPost("Paper/Switch")]
    public Task<IActionResult> PaperSwitch([FromBody] SwitchBody b, CancellationToken ct) => Run(async () => { await paper.SwitchAsync(b.Enabled, b.Broker, ct); return await paper.ViewAsync(ct); }, true);

    /// <summary>Evalúa ya, con los mismos controles que en horario. No se corta si se cierra la pestaña: una orden no puede quedar a medias.</summary>
    [HttpPost("Paper/Run")]
    public Task<IActionResult> PaperRun(CancellationToken ct) => Run(async () => { await paper.RunAsync(true, null, CancellationToken.None); return await paper.ViewAsync(ct); }, true);

    /// <summary>Una idea escrita por un agente. Entra al ciclo como cualquier otra: el riesgo lo autoriza el código, no el agente.</summary>
    [HttpPost("Paper/Thesis")]
    public Task<IActionResult> PaperThesis([FromBody] ThesisBody b, CancellationToken ct) => Run(async () =>
    {
        if (string.IsNullOrWhiteSpace(b.Author) || string.IsNullOrWhiteSpace(b.Summary) || string.IsNullOrWhiteSpace(b.InvalidIf) || b.Summary.Length > 600
            || !(b.Delta is >= 0.05 and <= 0.60) || !(b.Width is >= 1 and <= 10)) throw new PracticeException("A la idea le falta autor, resumen, qué la invalida, o tiene delta o ancho fuera de rango.");
        await paper.RunAsync(true, new PaperThesis(b.Author, b.Structure, b.Delta, b.Width, b.Summary, b.For ?? new(), b.Against ?? new(), b.InvalidIf), CancellationToken.None);
        return await paper.ViewAsync(ct);
    }, true);

    /// <summary>Pide cerrar esa posición, y sólo ésa.</summary>
    [HttpPost("Paper/Position/{id}/Close")]
    public Task<IActionResult> PaperClose(string id, CancellationToken ct) => Run(async () => { await paper.CloseNowAsync(id, CancellationToken.None); return await paper.ViewAsync(ct); }, true);

    /// <summary>Prepara una orden armada por el trader, con su plan. No envía nada.</summary>
    [HttpPost("Paper/Ticket")]
    public Task<IActionResult> PaperTicket([FromBody] TicketBody b, CancellationToken ct) => Run(async () =>
    {
        if (string.IsNullOrWhiteSpace(b.Summary) || string.IsNullOrWhiteSpace(b.InvalidIf) || b.Summary.Length > 600 || b.InvalidIf.Length > 300) throw new PracticeException("Falta la idea o qué la da por equivocada.");
        await paper.PrepareAsync(b.Structure, b.Expiration, b.Legs, new PaperThesis("trader", b.Structure, 0, 0, b.Summary.Trim(), new(), new(), b.InvalidIf.Trim()), ct);
        return await paper.ViewAsync(ct);
    }, true);

    /// <summary>El ok del trader a una orden preparada: es lo único que hace salir una orden a IBKR Paper.</summary>
    [HttpPost("Paper/Ticket/{id}/Confirm")]
    public Task<IActionResult> PaperConfirm(string id, CancellationToken ct) => Run(async () => { await paper.ConfirmAsync(id, CancellationToken.None); return await paper.ViewAsync(ct); }, true);

    [HttpPost("Paper/Ticket/{id}/Discard")]
    public Task<IActionResult> PaperDiscard(string id, CancellationToken ct) => Run(async () => { await paper.DiscardAsync(id, ct); return await paper.ViewAsync(ct); }, true);

    /// <summary>Cancela la orden viva. No envía ninguna otra.</summary>
    [HttpPost("Paper/Order/Cancel")]
    public Task<IActionResult> PaperOrderCancel(CancellationToken ct) => Run(async () => { await paper.CancelPendingAsync(CancellationToken.None); return await paper.ViewAsync(ct); }, true);

    /// <summary>Destraba una orden sin confirmar con lo que muestra la cuenta. Si IBKR no alcanza para saber, no cambia nada.</summary>
    [HttpPost("Paper/Order/Resolve")]
    public Task<IActionResult> PaperOrderResolve(CancellationToken ct) => Run(async () => { await paper.ResolvePendingAsync(CancellationToken.None); return await paper.ViewAsync(ct); }, true);

    /// <summary>La posición se cerró desde TWS: se da por cerrada sólo si la cuenta lo confirma.</summary>
    [HttpPost("Paper/ClosedOutside")]
    public Task<IActionResult> PaperClosedOutside([FromBody] OutsideBody b, CancellationToken ct) => Run(async () => { await paper.ClosedOutsideAsync(b.Debit, CancellationToken.None); return await paper.ViewAsync(ct); }, true);

    [HttpPost("Paper/Lesson")]
    public Task<IActionResult> PaperLesson([FromBody] LessonBody b, CancellationToken ct) => Run(async () => { await paper.LearnAsync(b.PositionId, b.Text ?? "", ct); return await paper.ViewAsync(ct); }, true);

    public record TicketBody(string Structure, string Expiration, List<StructureLeg> Legs, string Summary, string InvalidIf);
    /// <summary>Precio de un cierre que quedó sin informar. Se carga una sola vez.</summary>
    [HttpPost("Paper/Closed/{positionId}/Price")]
    public Task<IActionResult> PaperClosedPrice(string positionId, [FromBody] PriceBody b, CancellationToken ct) => Run(async () => { await paper.PriceCloseAsync(positionId, b.Debit, CancellationToken.None, b.PnlUsd, b.Note, b.Confirm); return await paper.ViewAsync(ct); }, true);

    /// <summary>Carga el cierre de SPY verificado de un vencimiento simulado que quedó pendiente.</summary>
    [HttpPost("Paper/Settlement/Verify")]
    public Task<IActionResult> PaperVerifySettlement([FromBody] SettlementBody b, CancellationToken ct) => Run(async () => { await paper.VerifySettlementAsync(b.SpyClose, b.Source, CancellationToken.None, b.Confirm); return await paper.ViewAsync(ct); }, true);
    public record SettlementBody(double SpyClose, string Source, bool Confirm = false);

    /// <summary>El trader revisó una inconsistencia con la cuenta. No se levanta si la cuenta no coincide.</summary>
    [HttpPost("Paper/Unblock")]
    public Task<IActionResult> PaperUnblock([FromBody(EmptyBodyBehavior = Microsoft.AspNetCore.Mvc.ModelBinding.EmptyBodyBehavior.Allow)] UnblockBody? b, CancellationToken ct) => Run(async () => { await paper.UnblockAsync(CancellationToken.None, b?.ResultMissing, b?.PnlUsd, b?.Note, b?.Confirm ?? false); return await paper.ViewAsync(ct); }, true);

    /// <summary>Confirma el precio de una entrada que IBKR informó sólo por costo medio.</summary>
    [HttpPost("Paper/EntryPrice")]
    public Task<IActionResult> PaperEntryPrice([FromBody] EntryBody b, CancellationToken ct) => Run(async () => { await paper.EntryPriceAsync(b.Credit, CancellationToken.None); return await paper.ViewAsync(ct); }, true);
    public record EntryBody(double Credit);

    public record PriceBody(double? Debit, double? PnlUsd, string? Note, bool Confirm = false);
    public record UnblockBody(bool? ResultMissing, double? PnlUsd, string? Note, bool Confirm = false);

    /// <summary>El ciclo y el puente como procesos, para Configuración → Plataforma. No consulta la cuenta.</summary>
    [HttpGet("Paper/Process")]
    public Task<IActionResult> PaperProcess(CancellationToken ct) => Run(() => paper.ProcessAsync(ct), true);

    public record OutsideBody(double? Debit);
    public record LessonBody(string PositionId, string? Text);
}
