using System.Collections.Concurrent;
using System.Globalization;
using DataFeed.Application.App.Trade;
using DataFeed.Infrastructure.Providers.Tastytrade;
using Microsoft.AspNetCore.Mvc;

namespace DataFeed.Controllers;

/// <summary>La revisión de una posición Paper (WS-0157). Sólo lectura: no guarda, no llama al bróker, no prepara ni cierra nada.</summary>
[ApiController]
[Route("App/Trade/Position/Review")]
[Tags("App.Trade")]
public class TradePositionReviewController(TradeStateService states, TradeMarket market, TradeFiles files, PaperCycle cycle, ICurrentUser user, ILogger<TradePositionReviewController> logger, TimeProvider? clock = null) : ControllerBase
{
    private DateTime Now => (clock ?? TimeProvider.System).GetUtcNow().UtcDateTime;
    public record ReviewResponse(PositionReviewView? Review, PositionOutcomesView? Outcomes, AttributionView Attribution, List<AlternativeView>? Alternatives, PositionClosingView? Closing, List<string> Notes);

    /// <summary>Los eventos ya pasados no están en el tablero; no cambian en el día.</summary>
    private static readonly ConcurrentDictionary<(DateOnly, DateOnly), (List<TradeEvent>, List<string>)> Past = new();

    /// <param name="id">Posición; vacío, la que está abierta.</param>
    /// <param name="move">Mover una pata, como «número de pata:strike» (la primera es 0).</param>
    /// <param name="roll">Rotar todas las opciones a ese vencimiento.</param>
    [HttpGet]
    public async Task<IActionResult> Get([FromQuery] string? id, [FromQuery] string? move, [FromQuery] string? roll, CancellationToken ct)
    {
        if (files.Folder("paper") is not { } folder) return NotFound(new { code = "trade_no_data", error = "No hay carpeta de datos configurada." });
        PaperBook? book;
        try { if (cycle.Denied(user.UserId) is { } no) return NotFound(new { code = "trade_no_position", error = no }); }
        catch (PracticeException ex) { return StatusCode(502, new { code = "trade_book_unreadable", error = ex.Message }); }
        try { book = files.Read<PaperBook>(Path.Combine(folder, "book.json")); }
        catch (System.Text.Json.JsonException) { return StatusCode(502, new { code = "trade_book_unreadable", error = "El libro paper no se puede leer." }); }
        var paper = string.IsNullOrEmpty(id) ? book?.Open : new[] { book?.Open }.Concat(book?.Closed ?? new()).FirstOrDefault(p => p?.Position.PositionId == id);
        if (paper == null) return NotFound(new { code = "trade_no_position", error = string.IsNullOrEmpty(id) ? "No hay una posición abierta." : "Esa posición no está en el libro." });
        var (lines, complete) = PositionReviewAdapter.Evidence(folder, paper, ct); var (p, notes) = PositionReviewAdapter.FromPaper(paper, lines);
        if (!complete) notes.Add("El registro es muy grande y no se leyó entero: puede faltar la foto de entrada o parte del recorrido.");
        if (p.Exit != null) { var (steps, gaps) = PositionReviewAdapter.Sequence(paper, lines); var closing = PositionReviewClosing.Build(p)! with { Sequence = steps, SequenceMissing = gaps }; return Ok(new ReviewResponse(null, null, closing.Attribution, null, closing, notes)); }

        int leg = -1; double strike = 0;
        if (move != null && (move.Split(':') is not { Length: 2 } m || !int.TryParse(m[0], out leg) || leg < 0 || leg >= p.Legs.Count || p.Legs[leg].IsStock || !double.TryParse(m[1], NumberStyles.Float, CultureInfo.InvariantCulture, out strike) || !(strike > 0) || !double.IsFinite(strike)))
            return BadRequest(new { code = "trade_review_move", error = "Para mover una pata: su número y el strike nuevo, por ejemplo 0:695." });
        if (roll != null && (ReviewPricing.Day(roll) == null || string.CompareOrdinal(roll, p.Legs.Max(l => l.Expiration)) <= 0)) return BadRequest(new { code = "trade_review_roll", error = "Para rotar: un vencimiento posterior, como AAAA-MM-DD." });
        try
        {
            var state = await states.LiveAsync(ct); ReviewSnapshot? now = null; var smiles = new Dictionary<string, ReviewSmile>(); var changes = new List<ReviewChangeOrder>();
            try
            {
                // Lo abierto, la pata movida y la rotación, en una sola lectura: comparar con otro SPY correría el resultado.
                var wanted = p.Legs.Where(l => !l.IsStock).GroupBy(l => l.Expiration!).ToDictionary(g => g.Key, g => g.Select(l => l.Strike!.Value).ToHashSet());
                var own = wanted.Keys.ToList(); if (move != null) wanted[p.Legs[leg].Expiration!].Add(strike); if (roll != null) wanted[roll] = p.Legs.Where(l => !l.IsStock).Select(l => l.Strike!.Value).ToHashSet();
                var read = await market.LegsAsync(wanted.ToDictionary(w => w.Key, w => (IReadOnlyCollection<double>)w.Value), ct); var chains = read.Where(c => own.Contains(c.Key)).ToDictionary(c => c.Key, c => c.Value);
                if (own.FirstOrDefault(e => !read.ContainsKey(e)) is { } gone) throw new InvalidOperationException($"No existe el vencimiento {gone}.");
                now = PositionReviewAdapter.Photo(p.Legs, chains);
                foreach (var e in chains.Keys) if (ReviewSmile.From(MarketImplied.From(await market.ChainAsync(state.Spot, e, ct), Array.Empty<double>())) is { } smile) smiles[e] = smile;
                if (PositionReviewAlternatives.ReduceOne(p) is { } less) changes.Add(less);
                if (move != null) { var l = p.Legs[leg] with { Strike = strike }; changes.Add(PositionReviewAlternatives.MoveLeg(p, leg, strike, PositionReviewAdapter.Quote(l, read[l.Expiration!]))); }
                if (roll != null) { var c = read.GetValueOrDefault(roll) ?? throw new InvalidOperationException($"No existe el vencimiento {roll}."); changes.Add(PositionReviewAlternatives.RollTo(p, roll, p.Legs.Where(l => !l.IsStock).Select(l => PositionReviewAdapter.Quote(l, c)).ToList())); }
            }
            catch (InvalidOperationException ex) { logger.LogWarning(ex, "Revisión de posición: faltan precios"); notes.Add("Faltan precios de opciones: " + ex.Message); }
            var at = Now; var (past, noPast) = await PastAsync(p, at, ct); var dates = PositionReview.Dates(p, at);
            bool stale = state.Health.Any(h => h.Name == "Precio diario de SPY" && h.State != "ok");
            var readings = state.Metrics.Where(x => x.Value != null).ToDictionary(x => x.Id, x => new ReviewReading(x.Value!.Value, state.GeneratedAt, "tablero", stale));
            return Ok(new ReviewResponse(PositionReview.Build(p, now, past.Concat(state.Events).ToList(), state.Missing.Where(x => x.Contains("Fechas de") || x.Contains("Fecha del") || x.Contains("Fed") || x.Contains("Balances") || x.Contains("PIB")).Concat(noPast).Distinct().ToList(), readings, at),
                PositionOutcomes.Build(p, now, dates, at, smiles), PositionReviewAttribution.Build(p, now), PositionReviewAlternatives.Build(p, now, dates, at, changes), null, notes));
        }
        catch (InvalidOperationException ex) { return StatusCode(502, new { code = "trade_source_unavailable", error = ex.Message }); }
    }

    private async Task<(List<TradeEvent> Events, List<string> Missing)> PastAsync(ReviewPosition p, DateTime at, CancellationToken ct)
    {
        var today = TradeMarket.TodayNy(at); if (p.Entry.At is not DateTime entry || TradeMarket.TodayNy(entry) is var from && from >= today) return (new(), new());
        if (Past.TryGetValue((from, today), out var hit)) return hit;
        // El calendario del BLS no conserva los meses pasados: para ésos salen de FRED.
        var (events, missing) = await market.EventsAsync(from, today.AddDays(-1), from.Year == today.Year && from.Month == today.Month, ct);
        var known = (events, missing.Where(m => !m.StartsWith("PIB")).Select(m => "Ya pasados. " + m).ToList()); if (Past.Count > 50) Past.Clear(); if (!missing.Any(m => m.Contains("no respondió"))) Past[(from, today)] = known;
        return known;
    }
}
