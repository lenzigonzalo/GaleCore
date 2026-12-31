using DataFeed.Infrastructure.Providers.Tastytrade;
using DataFeed.Application.App.Ars;
using DataFeed.Application.App.Trade;
using Microsoft.AspNetCore.Mvc;

namespace DataFeed.Controllers;

/// <summary>
/// Qué hacer con los pesos cobrados: disponible, comprometido, reserva y alternativas para el excedente. Guarda intenciones; no mueve dinero ni
/// habla con ningún bróker, y no toca Trade.
/// </summary>
[ApiController]
[Route("App/Ars")]
[Tags("App.Ars")]
public class ArsController(TradeDesk desk, UserFiles store, ICurrentUser user) : ControllerBase
{
    public record PlanBody(string RequestId, PesosInput Input, List<PesosShare> Shares, string Reason, string? ReviewOn);
    public record ReviewBody(List<PesosShare> Actual, string? Note);

    /// <summary>La cuenta, sin guardar nada. La usan la pantalla y GaleCore-AI: el número es el mismo en los dos.</summary>
    [HttpPost("Calculate")]
    public async Task<IActionResult> Calculate([FromBody] PesosInput input, CancellationToken ct)
    {
        try { return Ok(await desk.PesosAsync(Clean(input), ct)); }
        catch (PracticeException ex) { return Conflict(new { code = "ars_rejected", error = ex.Message }); }
    }

    [HttpGet("Plans")]
    public Task<IActionResult> Plans() => Mine(id => Task.FromResult(desk.Pesos(id)));

    [HttpPost("Plans")]
    public Task<IActionResult> Save([FromBody] PlanBody b, CancellationToken ct) => Mine(id => desk.SavePesosAsync(id, b.RequestId, Clean(b.Input), b.Shares ?? new(), b.Reason, b.ReviewOn, ct));

    /// <summary>Carga lo que pasó de verdad, al lado del plan.</summary>
    [HttpPost("Plans/{id}/Review")]
    public Task<IActionResult> Review(string id, [FromBody] ReviewBody b) => Mine(me => Task.FromResult(desk.ReviewPesos(me, id, b.Actual ?? new(), b.Note)));

    private static PesosInput Clean(PesosInput i) => i with { Commitments = i.Commitments ?? new(), Pending = i.Pending ?? new() };

    private async Task<IActionResult> Mine<T>(Func<Guid, Task<T>> action)
    {
        if (user.UserId is not Guid id) return StatusCode(403, new { code = "ars_person_required", error = "Entrá con tu usuario para ver o guardar esto." });
        if (!store.Ready) return StatusCode(503, new { code = "ars_store_unconfigured", error = "Disponible sólo en desarrollo: falta la carpeta de datos." });
        try { return Ok(await action(id)); }
        catch (PracticeException ex) { return Conflict(new { code = "ars_rejected", error = ex.Message }); }
    }
}
