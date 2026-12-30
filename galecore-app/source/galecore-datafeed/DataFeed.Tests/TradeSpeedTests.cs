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
    public readonly Dictionary<string, List<DailyBar>> Bars;

    public SlowSource()
    {
        Directory.CreateDirectory(Path.Combine(_dir, "history"));
        var day = TradeMarket.TodayNy(DateTime.UtcNow).AddDays(-600);
        var bars = Enumerable.Range(0, 600).Select(i => day.AddDays(i)).Where(d => d.DayOfWeek is not (DayOfWeek.Saturday or DayOfWeek.Sunday))
            .Select((d, i) => new DailyBar(d.ToString("yyyy-MM-dd"), 600, 602, 598, 600 + i % 7, 1_000_000)).ToList();
        Bars = TradeUniverse.All.ToDictionary(s => s.Symbol, _ => bars);
        File.WriteAllText(Path.Combine(_dir, "history", "daily.json"), JsonSerializer.Serialize(Bars, new JsonSerializerOptions(JsonSerializerDefaults.Web)));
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

    [Fact]
    public async Task Una_lectura_completa_recalcula_cadena_y_vencimientos_con_su_spot()
    {
        using var source = new SlowSource { Gex = 0, Trades = 0 };
        var market = new TradeMarket(source.Scopes, source, source.Config, NullLogger<TradeMarket>.Instance);
        var ct = CancellationToken.None;

        var screenChain = await market.ScreenChainAsync(570, null, ct);
        var screenTerm = await market.TermAsync(570, ct);
        var liveChain = await market.ChainAsync(630, null, ct);
        var liveTerm = await market.TermAsync(630, ct);

        Assert.Equal(570, screenChain.Expiry.AtmStrike);
        Assert.Contains(screenChain.Rows, r => r.Strike == 540);
        Assert.NotEmpty(screenTerm);
        Assert.All(screenTerm, e => Assert.Equal(570, e.AtmStrike));
        Assert.Equal(630, liveChain.Spot);
        Assert.Equal(630, liveChain.Expiry.AtmStrike);
        Assert.DoesNotContain(liveChain.Rows, r => r.Strike == 540);
        Assert.Contains(liveChain.Rows, r => r.Strike == 660);
        Assert.NotEmpty(liveTerm);
        Assert.All(liveTerm, e => Assert.Equal(630, e.AtmStrike));
        Assert.Same(liveChain, await market.ChainAsync(630, null, ct));
        Assert.Same(liveTerm, await market.TermAsync(630, ct));
    }

    [Fact]
    public async Task La_pantalla_actualiza_vencimientos_si_el_spot_cambia_durante_la_lectura()
    {
        using var source = new SlowSource();
        var market = new ScreenTermMarket(source);
        var states = new TradeStateService(market, source.Files, NullLogger<TradeStateService>.Instance) { ScreenWait = TimeSpan.Zero };

        await states.ScreenAsync(CancellationToken.None);
        await states.ScreenAsync(CancellationToken.None);
        market.Spot = 630;
        await states.ScreenAsync(CancellationToken.None);

        Assert.Equal(new double[] { 570, 630 }, market.RequestedSpots);
    }

    private sealed class ScreenTermMarket(SlowSource source)
        : TradeMarket(source.Scopes, source, source.Config, NullLogger<TradeMarket>.Instance)
    {
        public double Spot { get; set; } = 570;
        public List<double> RequestedSpots { get; } = new();
        private readonly TaskCompletionSource<List<ExpirySummary>> _pending = new();

        public override Task<(Dictionary<string, List<DailyBar>> Bars, DateTime At, List<string> Notes)> QuickBarsAsync(CancellationToken ct)
        {
            var spy = source.Bars[TradeUniverse.Spy].ToList();
            spy[^1] = spy[^1] with { Open = Spot, High = Spot, Low = Spot, Close = Spot };
            var bars = new Dictionary<string, List<DailyBar>>(source.Bars) { [TradeUniverse.Spy] = spy };
            return Task.FromResult((bars, DateTime.UtcNow.AddMinutes(-5), new List<string>()));
        }

        public override Task<List<ExpirySummary>> TermAsync(double spot, CancellationToken ct)
        {
            RequestedSpots.Add(spot);
            return _pending.Task;
        }

        public override Task<TradeChain> ScreenChainAsync(double spot, string? expiration, CancellationToken ct) =>
            Task.FromResult(new TradeChain(TradeChainMath.Summarize("", 37, spot, Array.Empty<OptionRow>()), spot, null, new(), null, null, null, new()) { Loading = true });

        public override Task<(List<TradeEvent> Events, List<string> Missing)> EventsAsync(DateOnly from, DateOnly to, bool live, CancellationToken ct) =>
            Task.FromResult((new List<TradeEvent>(), new List<string>()));
    }

    [Fact]
    public async Task Los_pedidos_comparten_vencimientos_y_vuelven_a_leer_si_no_llego_ninguno()
    {
        using var source = new SlowSource();
        using var allowEmpty = new ManualResetEventSlim();
        var market = new ExpirationsMarket(source, allowEmpty);
        var wanted = new Dictionary<string, IReadOnlyCollection<double>>();
        var first = Task.Run(() => market.LegsAsync(wanted, CancellationToken.None));

        try
        {
            await market.FirstStarted.Task.WaitAsync(TimeSpan.FromSeconds(5));
            var second = market.LegsAsync(wanted, CancellationToken.None);
            Assert.Equal(1, market.Reads);
            allowEmpty.Set();
            await Task.WhenAll(first, second).WaitAsync(TimeSpan.FromSeconds(5));
            await market.LegsAsync(wanted, CancellationToken.None);
            await market.LegsAsync(wanted, CancellationToken.None);
            Assert.Equal(2, market.Reads);
        }
        finally
        {
            allowEmpty.Set();
            await first.WaitAsync(TimeSpan.FromSeconds(5));
        }
    }

    private sealed class ExpirationsMarket(SlowSource source, ManualResetEventSlim allowEmpty)
        : TradeMarket(source.Scopes, source, source.Config, NullLogger<TradeMarket>.Instance)
    {
        public TaskCompletionSource FirstStarted { get; } = new(TaskCreationOptions.RunContinuationsAsynchronously);
        public int Reads => Volatile.Read(ref _reads);
        private int _reads;

        internal override Task<List<(Expiration Exp, int Dte)>> ExpirationsAsync(CancellationToken ct)
        {
            if (Interlocked.Increment(ref _reads) == 1)
            {
                FirstStarted.SetResult();
                if (!allowEmpty.Wait(TimeSpan.FromSeconds(5))) throw new TimeoutException();
                return Task.FromResult(new List<(Expiration, int)>());
            }

            return Task.FromResult(new List<(Expiration, int)> { (new Expiration { ExpirationDate = "valid" }, 37) });
        }
    }

}
