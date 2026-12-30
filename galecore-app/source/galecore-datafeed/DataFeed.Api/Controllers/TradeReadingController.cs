using DataFeed.Application.App.Trade;
using Microsoft.AspNetCore.Mvc;

namespace DataFeed.Controllers;

/// <summary>Qué está contando el mercado alrededor de SPY: pocas explicaciones, qué apoya y qué contradice cada una, y qué las distingue (WS-0157). Sólo lee.</summary>
[ApiController]
[Route("App/Trade/Reading")]
[Tags("App.Trade")]
public class TradeReadingController(TradeStateService states, TimeProvider? clock = null) : ControllerBase
{
    /// <param name="exitOn">Salida elegida (yyyy-MM-dd): sólo cuentan los eventos hasta ese día.</param>
    [HttpGet]
    public async Task<IActionResult> Get([FromQuery] string? underlying, [FromQuery] string? exitOn, CancellationToken ct)
    {
        if (!string.IsNullOrEmpty(underlying) && underlying != TradeUniverse.Spy) return BadRequest(new { code = "trade_reading_underlying", error = "Hoy sólo SPY tiene los datos que la lectura necesita." });
        var now = (clock ?? TimeProvider.System).GetUtcNow().UtcDateTime;
        if (!string.IsNullOrEmpty(exitOn) && !(ReviewPricing.Day(exitOn) is DateOnly d && d >= TradeMarket.TodayNy(now))) return BadRequest(new { code = "trade_reading_exit", error = "La salida tiene que ser una fecha de hoy en adelante (aaaa-mm-dd)." });
        try { return Ok(MarketReading.Build(await states.LiveAsync(ct), now, string.IsNullOrEmpty(exitOn) ? null : exitOn)); }
        catch (InvalidOperationException ex) { return StatusCode(502, new { code = "trade_source_unavailable", error = ex.Message }); }
    }
}
