using System.Reflection;
using DataFeed.Api.Infrastructure;
using DataFeed.Application.App.Trade;
using DataFeed.Controllers;
using DataFeed.Infrastructure.Providers.Tastytrade;
using Microsoft.AspNetCore.Mvc.ApplicationParts;
using Microsoft.AspNetCore.Mvc.Controllers;

// La API de Trade verdadera (controlador, ciclo, reloj, libro y adaptador de IBKR) sin lo que la ataría a datos reales: precios, hora e identidad son de
// mentira y se manejan desde la prueba. No lee configuración de Dev, no conoce la base ni Tastytrade.
//   dotnet Host.dll PUERTO CARPETA URL_DEL_PUENTE HORA_UTC
var clock = new Clock(DateTime.Parse(args[3]).ToUniversalTime()); var market = new Market(clock);
var b = WebApplication.CreateEmptyBuilder(new WebApplicationOptions { ContentRootPath = AppContext.BaseDirectory });
b.WebHost.UseKestrelCore().UseUrls("http://127.0.0.1:" + args[0]);
b.Configuration.AddInMemoryCollection(new Dictionary<string, string?> { ["Trade:DataDirectory"] = args[1], ["Trade:IbkrBridgeUrl"] = args[2] });
b.Logging.AddSimpleConsole(o => o.SingleLine = true).SetMinimumLevel(LogLevel.Warning);
b.Services.AddRoutingCore(); b.Services.AddHttpClient(); b.Services.AddHttpContextAccessor();
b.Services.AddControllers().AddNewtonsoftJson().ConfigureApplicationPartManager(m => { m.ApplicationParts.Clear(); m.ApplicationParts.Add(new AssemblyPart(typeof(TradeController).Assembly)); m.FeatureProviders.Clear(); m.FeatureProviders.Add(new OnlyTrade()); });
b.Services.AddSingleton<TimeProvider>(clock).AddSingleton<TradeMarket>(market).AddScoped<ICurrentUser, Persona>();
b.Services.AddSingleton<TradeFiles>().AddSingleton<TradeStateService>().AddSingleton<TradePractice>().AddSingleton<IPaperBroker, SimulatedBroker>().AddSingleton<IPaperBroker, IbkrPaperBroker>()
    .AddSingleton<PaperCycle>().AddSingleton<UserFiles>().AddSingleton<TradeDesk>().AddSingleton<TradeLayers>().AddSingleton<ChainPhotos>().AddHostedService<PaperCycleService>();
var app = b.Build();
app.MapControllers();
app.MapPost("/prueba", (Knobs k) => { market.Set = k; if (k.AdvanceSeconds != 0) clock.Advance(k.AdvanceSeconds); return clock.GetUtcNow(); });
app.Run();

/// <summary>Closing: precios del cierre del 28/12. Shock: encarece el put vendido. Down: la fuente no contesta. Missing: strike sin cotización.</summary>
public record Knobs(bool Closing = false, double Shock = 0, bool Down = false, double Missing = 0, double AdvanceSeconds = 0);

public sealed class OnlyTrade : ControllerFeatureProvider { protected override bool IsController(TypeInfo t) => t == typeof(TradeController); }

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

/// <summary>Las cotizaciones del condor del 28/12: abrir da 1,48 y cerrar 1,70.</summary>
public sealed class Market(TimeProvider clock) : TradeMarket(null!, null!, null!, null!)
{
    public Knobs Set = new();
    public override Task<TradeChain> LegsAsync(string expiration, IEnumerable<double> strikes, CancellationToken ct)
    {
        var k = Set; var at = clock.GetUtcNow().UtcDateTime; if (k.Down) throw new InvalidOperationException("sin precios");
        OptionRow R(double strike, string t, double bid, double ask) => new(strike, t, bid + (strike == 705 && t == "P" ? k.Shock : 0), ask + (strike == 705 && t == "P" ? k.Shock : 0), 0.15, t == "P" ? -0.2 : 0.2, 0.01, -0.12, 0.6, 1, 1, null, $"SPY   270205{t}{strike * 1000:00000000}") { BidSize = 25, AskSize = 40, QuotedAt = at.AddSeconds(-1) };
        var rows = k.Closing ? new List<OptionRow> { R(705, "P", 4.79, 4.82), R(700, "P", 4.18, 4.21), R(763, "C", 3.16, 3.19), R(768, "C", 2.13, 2.16) }
            : new List<OptionRow> { R(705, "P", 4.57, 4.60), R(700, "P", 4.04, 4.07), R(763, "C", 3.20, 3.23), R(768, "C", 2.19, 2.22) };
        rows.AddRange(new[] { R(705, "C", 36.1, 36.4), R(700, "C", 40.6, 40.9), R(763, "P", 27.8, 28.1), R(768, "P", 31.6, 31.9) }); rows.RemoveAll(r => r.Strike == k.Missing);
        int dte = DateOnly.Parse(expiration).DayNumber - TodayNy(at).DayNumber;
        return Task.FromResult(new TradeChain(new ExpirySummary(expiration, dte, 737, 15, 20, 3, 17, 13, 2, -2, 1, 1, 1, 1), 736.72, at, rows, null, null, null, new()) { SpotQuote = new(736.71, 736.73, 300, 400, at) });
    }
    public override Task<(Dictionary<string, List<DailyBar>> Bars, DateTime At, List<string> Notes)> BarsAsync(CancellationToken ct) => Task.FromResult((new Dictionary<string, List<DailyBar>>(), clock.GetUtcNow().UtcDateTime, new List<string>()));
}
