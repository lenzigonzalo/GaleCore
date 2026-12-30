using DataFeed.Application.App.Trade;
using DataFeed.Infrastructure.Providers.Tastytrade;
using Microsoft.AspNetCore.Mvc;

namespace DataFeed.Controllers;

/// <summary>Historias hasta la salida y golpes a todo lo abierto (WS-0157). Van por POST porque llevan cuerpo: no guardan ni preparan órdenes. Del libro y la cuenta de Paper sólo leen.</summary>
[ApiController]
[Route("App/Trade")]
[Tags("App.Trade")]
public class TradeScenariosController(TradeStateService states, TradeMarket market, TradeFiles files, PaperCycle cycle, ICurrentUser user, ILogger<TradeScenariosController> logger, TimeProvider? clock = null) : ControllerBase
{
    private DateTime Now => (clock ?? TimeProvider.System).GetUtcNow().UtcDateTime;
    public record ScenariosResponse(ScenariosView Scenarios, List<string> Notes);
    public record StressResponse(StressView Stress, List<string> Notes);

    /// <summary>De 4 a 6 recorridos de SPY hasta la salida, los mismos para todas las estructuras, con el resultado en cada fecha y lo primero que haría salir.</summary>
    [HttpPost("Scenarios")]
    public Task<IActionResult> Scenario([FromBody] ScenarioRequest r, [FromServices] TradeSearchService paper, CancellationToken ct) => Run(async () =>
    {
        if (Scenarios.Problem(r, Now) is { } bad) return BadRequest(new { code = "trade_scenarios_request", error = bad });
        var notes = new List<string>(); var held = r.IncludeOpen ? Held(notes, ct) : null;
        if (r.Structures.Count == 0 && held == null) return NotFound(new { code = "trade_no_position", error = NoPaper() + " No se pidió otra estructura." });
        var (own, twice) = Scenarios.Apart(r.Structures, held, notes); if (twice != null) return BadRequest(new { code = "trade_scenarios_request", error = twice });
        var (m, cases) = await ReadAsync(r.Underlying, own, held, notes, ct, paper.LedgerAsync(user.UserId, ct));
        return Ok(new ScenariosResponse(Scenarios.Build(m, cases, r.Own, r.NextDecisionOn), notes));
    });

    /// <summary>Lo que cambia la posición Paper abierta, sola y con lo que se quiere sumar, si SPY cae, si sube la volatilidad y si pasan las dos cosas.</summary>
    [HttpPost("Stress")]
    public Task<IActionResult> Stress([FromBody] StressRequest r, CancellationToken ct) => Run(async () =>
    {
        if (r.Structures is not { Count: 0 } && Scenarios.Problem(new() { Underlying = r.Underlying, Structures = r.Structures }, Now) is { } bad) return BadRequest(new { code = "trade_stress_request", error = bad });
        var notes = new List<string>(); var held = Held(notes, ct); var excluded = new List<string> { "Cuentas reales (Tastytrade, IBKR e IOL): no entran en esta cuenta." };
        if (held == null) excluded.Add(NoPaper());
        var (own, twice) = Scenarios.Apart(r.Structures, held, notes); if (twice != null) return BadRequest(new { code = "trade_stress_request", error = twice }); r = r with { Structures = own };
        if (files.Root == null && own.Count == 0) return Ok(new StressResponse(ScenarioStress.Build(new() { Underlying = r.Underlying, At = Now }, Array.Empty<ScenarioCase>(), Array.Empty<ScenarioCase>(), excluded, false), notes));
        excluded.AddRange(notes.Where(n => n.StartsWith("Hay una orden")));
        if (held == null && r.Structures.Count == 0) return Ok(new StressResponse(ScenarioStress.Build(new() { Underlying = r.Underlying, At = Now }, Array.Empty<ScenarioCase>(), Array.Empty<ScenarioCase>(), excluded), notes));
        var (m, cases) = await ReadAsync(r.Underlying, r.Structures, held, notes, ct);
        return Ok(new StressResponse(ScenarioStress.Build(m, cases.Where(c => c.Open).ToList(), cases.Where(c => !c.Open).ToList(), excluded, files.Root != null), notes));
    });

    private async Task<IActionResult> Run(Func<Task<IActionResult>> action)
    {
        try { return await action(); }
        catch (Exception ex) when (ex is System.Text.Json.JsonException or PracticeException) { return StatusCode(502, new { code = "trade_book_unreadable", error = "El libro paper no se puede leer." }); }
        catch (InvalidOperationException ex) { logger.LogWarning(ex, "Escenarios"); return StatusCode(502, new { code = "trade_source_unavailable", error = ex.Message }); }
    }

    private string NoPaper() => files.Root != null && cycle.Denied(user.UserId) is { } no ? "Paper: " + no : ScenarioStress.NoPaper(files.Root != null);

    /// <summary>La posición Paper abierta de quien pregunta, tal como la lee la revisión. Null: no hay, o la cuenta no es suya.</summary>
    private ReviewPosition? Held(List<string> notes, CancellationToken ct)
    {
        if (files.Folder("paper") is not { } folder) { notes.Add("No hay carpeta de datos: no se sabe si hay una posición Paper abierta."); return null; }
        if (cycle.Denied(user.UserId) is { } no) { notes.Add("Paper: " + no); return null; }
        var book = files.Read<PaperBook>(Path.Combine(folder, "book.json"));
        if (book?.Pending != null) notes.Add("Hay una orden Paper sin resultado: si se ejecuta, cambia esta cuenta y acá no está.");
        if (book?.Open is not { } open) return null;
        // Sin las fotos del registro: acá sólo hacen falta las patas, la entrada y el plan.
        var (p, more) = PositionReviewAdapter.FromPaper(open, Array.Empty<string>()); notes.AddRange(more); ct.ThrowIfCancellationRequested();
        return p;
    }

    private async Task<(ScenarioMarket Market, List<ScenarioCase> Cases)> ReadAsync(string underlying, List<ScenarioStructure> structures, ReviewPosition? held, List<string> notes, CancellationToken ct, Task<PaperReading>? paper = null)
    {
        List<ScenarioCase> Cases(ScenarioMarket x)
        {
            var list = structures.Select(s => Scenarios.CaseOf(s, x)).ToList();
            if (held != null) list.Insert(0, new(held.Id, "Posición Paper abierta", held, true, Scenarios.NotOperable(held, Scenarios.PhotoOf(held.Legs, x), x, true)));
            return list;
        }
        var empty = new ScenarioMarket { Underlying = underlying, At = Now }; if (underlying != TradeUniverse.Spy) return (empty, Cases(empty));
        var state = await states.LiveAsync(ct); var legs = structures.SelectMany(s => s.Legs).Concat(held?.Legs ?? Array.Empty<ReviewLeg>()).Where(l => !l.IsStock).ToList();
        var quotes = new Dictionary<string, TradeChain>(); var curves = new Dictionary<string, MarketImpliedView>();
        // Primero las curvas, que tardan; las puntas de las patas, al final y todas juntas, para que sean lo más frescas posible.
        foreach (var e in Scenarios.Needed(Cases(empty), state.Term.Select(t => t.Label), Now))
            try { curves[e] = MarketImplied.From(await market.ChainAsync(state.Spot, e, ct), Array.Empty<double>()); }
            catch (InvalidOperationException ex) { logger.LogWarning(ex, "Escenarios: sin cadena de {Exp}", e); notes.Add($"Sin la cadena del {e}: {ex.Message}"); }
        var wanted = legs.GroupBy(l => l.Expiration!).ToDictionary(g => g.Key, g => (IReadOnlyCollection<double>)g.Select(l => l.Strike!.Value).ToHashSet());
        try { quotes = await market.LegsAsync(wanted, ct); foreach (var e in wanted.Keys.Where(e => !quotes.ContainsKey(e))) notes.Add($"Sin precios del {e}: no existe ese vencimiento."); }
        catch (InvalidOperationException ex) { logger.LogWarning(ex, "Escenarios: sin precios de las patas"); notes.Add("Sin precios de las patas: " + ex.Message); }
        var spot = quotes.Values.FirstOrDefault(q => !q.SpotIsClose)?.Spot; var at = quotes.Count == 0 ? Now : quotes.Values.Min(q => q.AsOf ?? Now);
        var (bars, _, _) = await market.BarsAsync(ct); string today = TradeMarket.TodayNy(at).ToString("yyyy-MM-dd"); bool open = TradeMarket.Phase(at) == "abierto";
        var m = new ScenarioMarket
        {
            Underlying = underlying, At = at, Spot = spot, MarketOpen = open, Source = "tastytrade/dxlink", Quotes = quotes, Curves = curves, History = bars[TradeUniverse.Spy].Where(b => string.CompareOrdinal(b.Date, today) < 0).ToList(),
            Events = state.Events, EventsMissing = state.Missing.Where(x => x.Contains("Fechas de") || x.Contains("Fecha del") || x.Contains("Fed") || x.Contains("Balances") || x.Contains("PIB")).ToList(),
            Paper = paper == null ? null : await paper,
        };
        return (m, Cases(m));
    }
}
