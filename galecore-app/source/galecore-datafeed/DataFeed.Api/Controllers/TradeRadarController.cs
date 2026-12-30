using DataFeed.Application.App.Trade;
using Microsoft.AspNetCore.Mvc;

namespace DataFeed.Controllers;

/// <summary>Qué cambió en SPY que merezca una mirada, con lo que lo contradice y hasta cuándo vale (WS-0157). Sólo lee.</summary>
[ApiController]
[Route("App/Trade/Radar")]
[Tags("App.Trade")]
public class TradeRadarController(TradeRadarService radar) : ControllerBase
{
    [HttpGet]
    public async Task<IActionResult> Get([FromQuery] string? underlying, CancellationToken ct)
    {
        if (!string.IsNullOrEmpty(underlying) && underlying != TradeUniverse.Spy) return BadRequest(new { code = "trade_radar_underlying", error = "Hoy sólo SPY tiene los datos que el radar necesita." });
        try { return Ok(await radar.ReadAsync(ct)); }
        catch (InvalidOperationException ex) { return StatusCode(502, new { code = "trade_source_unavailable", error = ex.Message }); }
    }
}
