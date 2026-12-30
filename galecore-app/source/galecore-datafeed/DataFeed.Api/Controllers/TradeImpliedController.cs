using System.Globalization;
using DataFeed.Application.App.Trade;
using Microsoft.AspNetCore.Mvc;

namespace DataFeed.Controllers;

/// <summary>Lo que descuenta la cadena de SPY (WS-0157). Sólo lectura: no guarda ni entra en ninguna regla.</summary>
[ApiController]
[Route("App/Trade/Implied")]
[Tags("App.Trade")]
public class TradeImpliedController(TradeStateService states, TradeMarket market) : ControllerBase
{
    public record ImpliedResponse(MarketImpliedView Implied, ImpliedPeriod? Period, ImpliedAtDate? AtTarget);

    /// <param name="expiration">Vencimiento; vacío, el mismo que muestra la cadena.</param>
    /// <param name="previous">Otro vencimiento anterior, para medir el tramo entre los dos.</param>
    /// <param name="target">Fecha objetivo de gestión, anterior al vencimiento: se interpola entre los vencimientos de la curva que la rodean.</param>
    /// <param name="cuts">Precios de corte separados por coma, hasta doce.</param>
    [HttpGet]
    public async Task<IActionResult> Get([FromQuery] string? expiration, [FromQuery] string? previous, [FromQuery] string? target, [FromQuery] string? cuts, CancellationToken ct)
    {
        var at = new List<double>();
        foreach (var c in (cuts ?? "").Split(',', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries))
        {
            if (!double.TryParse(c, NumberStyles.Float, CultureInfo.InvariantCulture, out var v) || !double.IsFinite(v) || v <= 0 || at.Count == 12)
                return BadRequest(new { code = "trade_implied_cuts", error = "Los precios de corte van separados por coma, hasta doce." });
            at.Add(v);
        }
        try
        {
            var state = await states.LiveAsync(ct);
            var view = MarketImplied.From(await market.ChainAsync(state.Spot, expiration, ct), at);
            var period = previous == null ? null : MarketImplied.Period(MarketImplied.From(await market.ChainAsync(state.Spot, previous, ct), at), view, state.Events);
            ImpliedAtDate? atTarget = null;
            if (target != null)
            {
                if (!DateOnly.TryParseExact(target, "yyyy-MM-dd", CultureInfo.InvariantCulture, DateTimeStyles.None, out _) || string.CompareOrdinal(target, view.Expiration) >= 0)
                    return BadRequest(new { code = "trade_implied_target", error = "La fecha objetivo va como AAAA-MM-DD y es anterior al vencimiento." });
                var labels = state.Term.Select(e => e.Label).Append(view.Expiration).ToList();
                string? a = labels.Where(l => string.CompareOrdinal(l, target) < 0).Max(StringComparer.Ordinal), b = labels.Where(l => string.CompareOrdinal(l, target) > 0).Min(StringComparer.Ordinal);
                if (labels.Contains(target)) return BadRequest(new { code = "trade_implied_target", error = "Esa fecha tiene vencimiento propio: pedilo como vencimiento." });
                if (a == null || b == null) return BadRequest(new { code = "trade_implied_target", error = "No hay un vencimiento anterior a esa fecha en la curva." });
                var prices = at.Count > 0 ? at : view.Below.Select(x => x.Price).ToList();
                var from = MarketImplied.From(await market.ChainAsync(state.Spot, a, ct), prices);
                var to = b == view.Expiration ? view : MarketImplied.From(await market.ChainAsync(state.Spot, b, ct), prices);
                atTarget = MarketImplied.AtDate(from, to, target, view.Expiration, state.Events, prices);
            }
            return Ok(new ImpliedResponse(view, period, atTarget));
        }
        catch (InvalidOperationException ex) { return StatusCode(502, new { code = "trade_source_unavailable", error = ex.Message }); }
    }
}
