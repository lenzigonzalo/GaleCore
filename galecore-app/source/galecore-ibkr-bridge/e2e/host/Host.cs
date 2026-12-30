using System.Reflection;
using DataFeed.Api.Infrastructure;
using DataFeed.Application.App.Trade;
using DataFeed.Controllers;
using DataFeed.Infrastructure.Providers.Tastytrade;
using Microsoft.AspNetCore.Mvc.ApplicationParts;
using Microsoft.AspNetCore.Mvc.Controllers;

// La API de Trade verdadera (controlador, ciclo, reloj, libro y adaptador de IBKR) sin lo que la ataría a datos reales: precios, hora e identidad son de
// mentira y se manejan desde la prueba. No lee configuración de Dev, no conoce la base ni Tastytrade.
//   dotnet Host.dll PUERTO CARPETA URL_DEL_PUENTE HORA_UTC [CARPETA_CON_LA_FOTO]   con foto, los precios son los de PhotoMarket
var clock = new Clock(DateTime.Parse(args[3]).ToUniversalTime()); var market = new Market(clock); var photo = args.Length > 4 ? new PhotoMarket(clock, args[4]) : null;
var b = WebApplication.CreateEmptyBuilder(new WebApplicationOptions { ContentRootPath = AppContext.BaseDirectory });
b.WebHost.UseKestrelCore().UseUrls("http://127.0.0.1:" + args[0]);
b.Configuration.AddInMemoryCollection(new Dictionary<string, string?> { ["Trade:DataDirectory"] = args[1], ["Trade:IbkrBridgeUrl"] = args[2], [PaperOwner.Setting] = Environment.GetEnvironmentVariable("GC_E2E_DUENO") });
b.Logging.AddSimpleConsole(o => o.SingleLine = true).SetMinimumLevel(LogLevel.Warning);
b.Services.AddRoutingCore(); b.Services.AddHttpClient(); b.Services.AddHttpContextAccessor();
b.Services.AddControllers().AddNewtonsoftJson().ConfigureApplicationPartManager(m => { m.ApplicationParts.Clear(); m.ApplicationParts.Add(new AssemblyPart(typeof(TradeController).Assembly)); m.FeatureProviders.Clear(); m.FeatureProviders.Add(new OnlyTrade()); });
b.Services.AddSingleton<TimeProvider>(clock).AddSingleton<TradeMarket>(photo ?? (TradeMarket)market).AddScoped<ICurrentUser, Persona>();
b.Services.AddSingleton<TradeFiles>().AddSingleton<TradeStateService>().AddSingleton<TradePractice>().AddSingleton<IPaperBroker, SimulatedBroker>().AddSingleton<IPaperBroker, IbkrPaperBroker>()
    .AddSingleton<PaperCycle>().AddSingleton<PaperNotices>().AddSingleton<UserFiles>().AddSingleton<TradeDesk>().AddSingleton<TradeLayers>().AddSingleton<ChainPhotos>().AddSingleton<TradeSearchService>().AddSingleton<TradeRadarService>().AddHostedService<PaperCycleService>();
var app = b.Build();
app.MapControllers();
app.MapPost("/prueba", (Knobs k) => { market.Set = k; if (photo != null) photo.Set = k; if (k.AdvanceSeconds != 0) clock.Advance(k.AdvanceSeconds); return clock.GetUtcNow(); });
app.MapGet("/prueba/rutas", (EndpointDataSource all) => all.Endpoints.OfType<RouteEndpoint>().Where(e => e.RoutePattern.RawText!.TrimStart('/').StartsWith("App/Trade")).SelectMany(e => e.Metadata.GetMetadata<HttpMethodMetadata>()!.HttpMethods.Select(m => new { method = m, path = "/" + e.RoutePattern.RawText!.TrimStart('/') })));
app.MapGet("/prueba/lecturas", () => photo == null ? Results.NotFound() : Results.Ok(new { chains = Interlocked.Exchange(ref photo.Chains, 0), reads = Interlocked.Exchange(ref photo.Reads, 0) }));
app.MapGet("/prueba/puntas", (string exp) => photo == null ? Results.NotFound() : Results.Ok(photo.Quotes(exp)));   // para que el IBKR de mentira ejecute a estos precios
app.Run();

/// <summary>Closing: precios de cierre. Shock: encarece el put vendido. Down: la fuente no contesta. Missing: strike sin cotización. MacroDown: de las velas sólo llega SPY y no contestan el BLS ni la Fed. StaleStrike: sólo ese strike envejece StaleSeconds. Los demás, sólo con foto.</summary>
public record Knobs(bool Closing = false, double Shock = 0, bool Down = false, double Missing = 0, double AdvanceSeconds = 0, double MovePct = 0, double VolPoints = 0, int StaleSeconds = 0, int DelayMs = 0, double StaleStrike = 0, bool MacroDown = false);

public sealed class OnlyTrade : ControllerFeatureProvider { protected override bool IsController(TypeInfo t) => t.Name.StartsWith("Trade") && typeof(Microsoft.AspNetCore.Mvc.ControllerBase).IsAssignableFrom(t); }

public sealed class Clock(DateTime start) : TimeProvider
{
    private TimeSpan _shift = start - DateTime.UtcNow;
    public void Advance(double seconds) => _shift += TimeSpan.FromSeconds(seconds);
    public override DateTimeOffset GetUtcNow() => new(DateTime.UtcNow + _shift);
}

/// <summary>Una persona sólo si la prueba lo dice; sin la cabecera es una clave de API.</summary>
public sealed class Persona(IHttpContextAccessor http) : ICurrentUser
{
    public Guid? UserId => Guid.TryParse(http.HttpContext?.Request.Headers["X-Persona"], out var id) ? id : null;
    public string? Email => null;
}

/// <summary>Las cotizaciones inventadas del condor de prueba: abrir da 1,61 y cerrar 1,86.</summary>
public sealed class Market(TimeProvider clock) : TradeMarket(null!, null!, null!, null!)
{
    public Knobs Set = new();
    public override Task<TradeChain> LegsAsync(string expiration, IEnumerable<double> strikes, CancellationToken ct)
    {
        var k = Set; var at = clock.GetUtcNow().UtcDateTime; if (k.Down) throw new InvalidOperationException("sin precios");
        OptionRow R(double strike, string t, double bid, double ask) => new(strike, t, bid + (strike == 705 && t == "P" ? k.Shock : 0), ask + (strike == 705 && t == "P" ? k.Shock : 0), 0.15, t == "P" ? -0.2 : 0.2, 0.01, -0.12, 0.6, 1, 1, null, $"SPY   270205{t}{strike * 1000:00000000}") { BidSize = 25, AskSize = 40, QuotedAt = at.AddSeconds(-1) };
        var rows = k.Closing ? new List<OptionRow> { R(705, "P", 4.90, 4.93), R(700, "P", 4.21, 4.24), R(763, "C", 3.33, 3.36), R(768, "C", 2.22, 2.25) }
            : new List<OptionRow> { R(705, "P", 4.71, 4.74), R(700, "P", 4.10, 4.13), R(763, "C", 3.33, 3.36), R(768, "C", 2.27, 2.30) };
        rows.AddRange(new[] { R(705, "C", 36.1, 36.4), R(700, "C", 40.6, 40.9), R(763, "P", 27.8, 28.1), R(768, "P", 31.6, 31.9) }); rows.RemoveAll(r => r.Strike == k.Missing);
        int dte = DateOnly.Parse(expiration).DayNumber - TodayNy(at).DayNumber;
        return Task.FromResult(new TradeChain(new ExpirySummary(expiration, dte, 737, 15, 20, 3, 17, 13, 2, -2, 1, 1, 1, 1), 736.72, at, rows, null, null, null, new()) { SpotQuote = new(736.71, 736.73, 300, 400, at) });
    }
    public override Task<(Dictionary<string, List<DailyBar>> Bars, DateTime At, List<string> Notes)> BarsAsync(CancellationToken ct) => Task.FromResult((new Dictionary<string, List<DailyBar>>(), clock.GetUtcNow().UtcDateTime, new List<string>()));
}
