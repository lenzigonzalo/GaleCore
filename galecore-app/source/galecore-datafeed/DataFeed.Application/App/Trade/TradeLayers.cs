using System.Globalization;
using DataFeed.Application.App.Shared;
using DataFeed.Application.Data.Fred.Series;
using MediatR;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;

namespace DataFeed.Application.App.Trade;

public record LayerPoint(string T, double V);

/// <summary>
/// Una serie para mirar debajo del precio. <c>Question</c>: qué idea ayuda a contrastar. <c>Problem</c>: por qué falta o está vieja; sin dato no hay
/// línea. Ninguna dispara nada.
/// </summary>
public record TradeLayer(string Id, string Name, string Unit, List<LayerPoint> Points, double? Last, string? LastDate, double? Change5, double? Percentile, string Question, string Source, string Lag, string? Problem);

public record LayersView(DateTime At, List<TradeLayer> Layers, List<TradeEvent> PastEvents, List<string> Missing)
{
    /// <summary>A cuántos días corridos cae cada rueda que viene, para elegir la salida.</summary>
    public List<int> Sessions { get; init; } = new();
}

/// <summary>Las capas del gráfico. Se piden una vez y prenderlas o apagarlas no vuelve a pedir nada.</summary>
public class TradeLayers(TradeMarket market, IServiceScopeFactory scopes, ILogger<TradeLayers> logger, TimeProvider? clock = null)
{
    private static readonly TimeSpan Life = TimeSpan.FromHours(3), Retry = TimeSpan.FromMinutes(10);
    private const int Shown = 252;
    private DateTime Now => (clock ?? TimeProvider.System).GetUtcNow().UtcDateTime;
    private readonly SemaphoreSlim _lock = new(1, 1);
    private LayersView? _view; private DateTime _until;

    public static List<int> Ahead(DateOnly today, int days = 60) => Enumerable.Range(1, days).Where(d => today.AddDays(d) is var x && x.DayOfWeek is not (DayOfWeek.Saturday or DayOfWeek.Sunday) && NyseCalendar.Kind(x) != NyseDay.Closed).ToList();

    // Las ruedas que vienen cambian cada día aunque las series sigan guardadas.
    public async Task<LayersView> GetAsync(CancellationToken ct) => await ReadAsync(ct) with { Sessions = Ahead(TradeMarket.TodayNy(Now)) };

    private async Task<LayersView> ReadAsync(CancellationToken ct)
    {
        if (_view is { } v && Now < _until) return v;
        await _lock.WaitAsync(ct);
        try
        {
            if (_view is { } again && Now < _until) return again;
            var now = Now; var today = TradeMarket.TodayNy(now); var (bars, _, _) = await market.BarsAsync(ct);
            var spy = bars.GetValueOrDefault(TradeUniverse.Spy) ?? new(); var from = spy.Count > Shown ? spy[^Shown].Date : spy.FirstOrDefault()?.Date ?? today.AddYears(-1).ToString("yyyy-MM-dd");
            var rates = FredAsync("DGS2", 1, today, ct); var credit = FredAsync("BAMLH0A0HYM2", 100, today, ct); var past = PastAsync(Day(from), today.AddDays(-1), ct);
            await Task.WhenAll(rates, credit, past);
            var vix = bars.GetValueOrDefault("VIX") ?? new(); var rsp = (bars.GetValueOrDefault("RSP") ?? new()).ToDictionary(b => b.Date, b => b);
            var layers = new List<TradeLayer>
            {
                Build("vix", "VIX", "puntos", vix.Select(b => new LayerPoint(b.Date, b.Close)).ToList(), 2, "¿El mercado está pagando más o menos por cubrirse?", "DXLink", "Cierre del día", null, today, 5),
                Build("rsp", "RSP / SPY", "× 100", spy.Where(b => !b.Doubtful && rsp.TryGetValue(b.Date, out var r) && !r.Doubtful).Select(b => new LayerPoint(b.Date, rsp[b.Date].Close / b.Close * 100)).ToList(), 2, "¿La suba es de muchas empresas o de pocas?", "DXLink", "Cierre del día; precios sin distribuciones", null, today, 5),
                Build("us2y", "Tasa EE. UU. 2 años", "%", rates.Result.Points, 2, "¿Cambió lo que se espera de la Fed?", "FRED DGS2", "Se publica un día hábil después", rates.Result.Problem, today, 7),
                Build("hy", "Crédito high yield", "pb", credit.Result.Points, 0, "¿El crédito confirma el apetito por riesgo?", "FRED BAMLH0A0HYM2", "Se publica un día hábil después", credit.Result.Problem, today, 7),
            };
            var events = past.Result.Events.Where(e => e.Kind != "vencimiento" || e.Name.Contains("trimestral")).Concat(spy.Where(b => b.Dividend > 0 && string.CompareOrdinal(b.Date, from) >= 0)
                .Select(b => new TradeEvent($"Dividendo de SPY {b.Dividend:0.00}", "dividendo", b.Date, null, 0, "Tastytrade"))).OrderBy(e => e.Date, StringComparer.Ordinal).ToList();
            var missing = past.Result.Missing.Where(m => !m.StartsWith("PIB")).ToList();
            _view = new(now, layers.Select(l => l with { Points = l.Points.Where(p => string.CompareOrdinal(p.T, from) >= 0).ToList() }).ToList(), events, missing);
            _until = now + (layers.Any(l => l.Problem != null) || missing.Count > 1 ? Retry : Life);
            return _view;
        }
        finally { _lock.Release(); }
    }

    /// <summary>FRED contesta hasta 180 días por pedido: el año se pide por tramos.</summary>
    private async Task<(List<TradeEvent> Events, List<string> Missing)> PastAsync(DateOnly from, DateOnly to, CancellationToken ct)
    {
        var events = new List<TradeEvent>(); var missing = new List<string>();
        foreach (var (a, b) in Spans(from, to)) { var (some, no) = await market.EventsAsync(a, b, false, ct); events.AddRange(some); missing.AddRange(no); }
        return (events, missing.Distinct().ToList());
    }

    public static IEnumerable<(DateOnly From, DateOnly To)> Spans(DateOnly from, DateOnly to)
    {
        for (var a = from; a <= to; a = a.AddDays(180)) yield return (a, a.AddDays(179) < to ? a.AddDays(179) : to);
    }

    private static DateOnly Day(string d) => DateOnly.ParseExact(d, "yyyy-MM-dd", CultureInfo.InvariantCulture);

    /// <summary>Percentil contra las 252 observaciones previas; viejo si la última supera <paramref name="maxDays"/> días.</summary>
    public static TradeLayer Build(string id, string name, string unit, List<LayerPoint> points, int digits, string question, string source, string lag, string? problem, DateOnly today, int maxDays)
    {
        points = points.Where(p => double.IsFinite(p.V)).OrderBy(p => p.T, StringComparer.Ordinal).Select(p => p with { V = Math.Round(p.V, digits) }).ToList();
        if (points.Count == 0) return new(id, name, unit, points, null, null, null, null, question, source, lag, problem ?? "La fuente no devolvió datos.");
        var last = points[^1]; var before = points.SkipLast(1).TakeLast(252).ToList(); int age = today.DayNumber - Day(last.T).DayNumber;
        return new(id, name, unit, points, last.V, last.T, points.Count > 5 ? Math.Round(last.V - points[^6].V, digits) : null, before.Count >= 100 ? Math.Round(100.0 * before.Count(p => p.V < last.V) / before.Count, 0) : null, question, source, lag,
            problem ?? (age > maxDays ? $"El último dato tiene {age} días." : null));
    }

    private async Task<(List<LayerPoint> Points, string? Problem)> FredAsync(string id, double scale, DateOnly today, CancellationToken ct)
    {
        try
        {
            using var scope = scopes.CreateScope(); using var limit = CancellationTokenSource.CreateLinkedTokenSource(ct); limit.CancelAfter(TimeSpan.FromSeconds(15));
            var r = await scope.ServiceProvider.GetRequiredService<IMediator>().Send(new FredSeriesRequest { SeriesId = id, From = today.AddDays(-800).ToDateTime(TimeOnly.MinValue) }, limit.Token);
            return ((r.Data?.Observations ?? new()).Where(o => o.Value != null).Select(o => new LayerPoint(o.Date, (double)o.Value! * scale)).ToList(), null);
        }
        catch (Exception ex) when (!ct.IsCancellationRequested)
        {
            logger.LogWarning("GaleCore Trade: FRED no devolvió {Series} ({Error})", id, ex.GetType().Name);
            return (new(), "FRED no respondió.");
        }
    }
}
