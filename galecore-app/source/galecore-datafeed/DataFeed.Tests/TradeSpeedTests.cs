using System.Diagnostics;
using System.Text.Json;
using DataFeed.Application.App.GammaExposure;
using DataFeed.Application.App.Trade;
using DataFeed.Application.Data.Tastytrade.OptionChains;
using DataFeed.Infrastructure.Providers.Tastytrade;
using MediatR;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging.Abstractions;
using Newtonsoft.Json.Linq;

namespace DataFeed.Tests;

/// <summary>Una fuente lenta simulada: el código real del mercado, sin red. Las demoras imitan lo medido (primera cadena, 66 s).</summary>
internal sealed class SlowSource : IDxLinkStreamingService, IMediator, IDisposable
{
    private const int Never = Timeout.Infinite;
    public int Candles = Never, Quotes = 0, SpyQuote = 0, Trades = Never, Dividends = Never, Gex = Never, Calendar = Never, Expirations = 0;
    private readonly CancellationTokenSource _end = new();
    private readonly string _dir = Path.Combine(Path.GetTempPath(), "gc-speed-" + Guid.NewGuid().ToString("N"));
    public readonly IServiceScopeFactory Scopes; public readonly IConfiguration Config; public readonly TradeFiles Files;

    public SlowSource()
    {
        Directory.CreateDirectory(Path.Combine(_dir, "history"));
        var day = TradeMarket.TodayNy(DateTime.UtcNow).AddDays(-600);
        var bars = Enumerable.Range(0, 600).Select(i => day.AddDays(i)).Where(d => d.DayOfWeek is not (DayOfWeek.Saturday or DayOfWeek.Sunday))
            .Select((d, i) => new DailyBar(d.ToString("yyyy-MM-dd"), 600, 602, 598, 600 + i % 7, 1_000_000)).ToList();
        var all = TradeUniverse.All.ToDictionary(s => s.Symbol, _ => bars);
        File.WriteAllText(Path.Combine(_dir, "history", "daily.json"), JsonSerializer.Serialize(all, new JsonSerializerOptions(JsonSerializerDefaults.Web)));
        File.SetLastWriteTimeUtc(Path.Combine(_dir, "history", "daily.json"), DateTime.UtcNow.AddHours(-20));
        Config = new ConfigurationBuilder().AddInMemoryCollection(new Dictionary<string, string?> { ["Trade:DataDirectory"] = _dir }).Build();
        Files = new TradeFiles(Config, NullLogger<TradeFiles>.Instance);
        Scopes = new ServiceCollection().AddSingleton<IMediator>(this).BuildServiceProvider().GetRequiredService<IServiceScopeFactory>();
    }

    public void Dispose() { _end.Cancel(); try { Directory.Delete(_dir, true); } catch (IOException) { } }

    public async Task<IReadOnlyList<JObject>> RequestSnapshotAsync(IReadOnlyList<(string Symbol, string EventType, long? FromTime)> subs, Func<JObject, bool> complete, TimeSpan timeout, CancellationToken ct)
    {
        var candle = subs[0].EventType == "Candle"; var trade = subs[0].EventType == "Trade";
        int wait = candle ? Candles : trade ? Trades : subs.Count == 1 ? SpyQuote : Quotes;
        // Como la conexión real: a los sumo espera su límite y devuelve lo que juntó.
        bool late = wait == Never || wait > timeout.TotalMilliseconds;
        await Task.Delay(late ? (int)timeout.TotalMilliseconds : wait, _end.Token);
        if (late || candle || trade) return Array.Empty<JObject>();
        long now = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
        return subs.Select(s => new JObject { ["eventSymbol"] = s.Symbol, ["eventType"] = s.EventType, ["bidPrice"] = s.Symbol == "SPY" ? 600.0 : 2.0, ["askPrice"] = s.Symbol == "SPY" ? 600.1 : 2.1,
            ["bidSize"] = 10, ["askSize"] = 10, ["bidTime"] = now, ["askTime"] = now, ["volatility"] = 0.18, ["delta"] = s.Symbol.Contains('P') ? -0.2 : 0.2 }).ToList();
    }

    public async Task<TResponse> Send<TResponse>(IRequest<TResponse> request, CancellationToken ct = default)
    {
        var name = request.GetType().Name;
        int wait = request switch { OptionChainsRequest => Expirations, GammaExposureRequest => Gex, _ => name.StartsWith("Dividend") ? Dividends : Calendar };
        await Task.Delay(wait, CancellationTokenSource.CreateLinkedTokenSource(ct, _end.Token).Token);
        if (request is OptionChainsRequest) return (TResponse)(object)Chain();
        return default!;
    }

    private static OptionChainsResponse Chain()
    {
        var today = TradeMarket.TodayNy(DateTime.UtcNow);
        return new() { expirations = new[] { 2, 7, 14, 21, 28, 37, 44, 60, 90, 120 }.Select(d => today.AddDays(d).ToString("yyyy-MM-dd")).Select(date => new Expiration
        {
            ExpirationDate = date, ExpirationType = "Weekly", SettlementType = "PM",
            strikes = Enumerable.Range(540, 121).Select(k => new Strike { StrikePrice = k.ToString(), CallStreamerSymbol = $".SPY{date}C{k}", PutStreamerSymbol = $".SPY{date}P{k}", call = "c", put = "p" }).ToList(),
        }).ToList() };
    }

    public Task Send<TRequest>(TRequest request, CancellationToken ct = default) where TRequest : IRequest => throw new NotSupportedException();
    public Task<object?> Send(object request, CancellationToken ct = default) => throw new NotSupportedException();
    public IAsyncEnumerable<TResponse> CreateStream<TResponse>(IStreamRequest<TResponse> request, CancellationToken ct = default) => throw new NotSupportedException();
    public IAsyncEnumerable<object?> CreateStream(object request, CancellationToken ct = default) => throw new NotSupportedException();
    public Task Publish(object notification, CancellationToken ct = default) => Task.CompletedTask;
    public Task Publish<TNotification>(TNotification notification, CancellationToken ct = default) where TNotification : INotification => Task.CompletedTask;
    public Task SubscribeAsync(string symbol, string[] eventTypes) => Task.CompletedTask;
    public Task UnsubscribeAsync(string symbol, string[] eventTypes) => Task.CompletedTask;
    public Task SubscribeBatchAsync(IEnumerable<string> symbols, string[] eventTypes) => Task.CompletedTask;
    public Task UnsubscribeBatchAsync(IEnumerable<string> symbols, string[] eventTypes) => Task.CompletedTask;
}

/// <summary>Una fuente lenta no puede volver a frenar el precio ni la cadena (WS-0157, 29/12).</summary>
public class TradeSpeedTests
{
    private static async Task<(T Result, TimeSpan Took)> Timed<T>(Task<T> work)
    {
        var watch = Stopwatch.StartNew();
        var result = await work.WaitAsync(TimeSpan.FromSeconds(6));
        return (result, watch.Elapsed);
    }

    [Fact]
    public async Task Con_historia_gamma_volumen_dividendos_y_calendario_colgados_hay_precio_y_cadena_enseguida()
    {
        using var source = new SlowSource();
        var market = new TradeMarket(source.Scopes, source, source.Config, NullLogger<TradeMarket>.Instance);
        var states = new TradeStateService(market, source.Files, NullLogger<TradeStateService>.Instance);
        var ct = CancellationToken.None;

        var spot = await Timed(market.SpotAsync(ct));
        var state = await Timed(states.ScreenAsync(ct));
        var chain = await Timed(market.ScreenChainAsync(spot.Result.Spot, null, ct));

        Assert.True(spot.Took < TimeSpan.FromSeconds(3), $"precio en {spot.Took}");
        Assert.True(state.Took < TimeSpan.FromSeconds(3), $"tablero en {state.Took}");
        Assert.True(chain.Took < TimeSpan.FromSeconds(3), $"cadena en {chain.Took}");
        Assert.Contains(chain.Result.Rows, r => r.Quoted && r.Delta != null);
        // Lo que falta se dice: nada de un hueco como dato, ni velas viejas como el precio de ahora.
        Assert.True(chain.Result.Loading);
        Assert.Contains(chain.Result.Notes, n => n.Contains("cargando"));
        Assert.All(chain.Result.Rows, r => Assert.Null(r.OpenInterest));
        Assert.Contains(state.Result.Health, h => h.Name == "Calendario" && h.Note == "cargando");
        Assert.Contains(state.Result.Health, h => h.Note?.StartsWith("velas guardadas") == true);
        Assert.Contains(state.Result.Missing, m => m == "Fechas de eventos: cargando.");
        Assert.Null(states.Last);   // un tablero incompleto no lo usa nadie más
    }
}
