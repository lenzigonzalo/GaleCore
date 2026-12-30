using DataFeed.Infrastructure.Providers.Tastytrade;
using DataFeed.Application.App.Trade;
using Microsoft.AspNetCore.Mvc;

namespace DataFeed.Controllers;

/// <summary>Busca en la cadena vigente qué opciones hay para una intención, incluida no operar (WS-0157). Sólo lee: no guarda, no recomienda ni prepara órdenes.</summary>
[ApiController]
[Route("App/Trade/Search")]
[Tags("App.Trade")]
public class TradeSearchController(TradeSearchService search, ICurrentUser user, TimeProvider? clock = null) : ControllerBase
{
    [HttpPost]
    public async Task<IActionResult> Post([FromBody] SearchRequest? q, CancellationToken ct)
    {
        if (q == null) return BadRequest(new { code = "trade_search", error = "Falta el pedido." });
        if (TradeSearch.Problem(q, TradeMarket.TodayNy((clock ?? TimeProvider.System).GetUtcNow().UtcDateTime)) is { } bad) return BadRequest(new { code = "trade_search", error = bad });
        try { return Ok(await search.SearchAsync(q, user.UserId, ct)); }
        catch (Exception ex) when (ex is InvalidOperationException or TimeoutException) { return StatusCode(502, new { code = "trade_source_unavailable", error = ex is TimeoutException ? "Las cotizaciones no respondieron a tiempo." : ex.Message }); }
    }
}
