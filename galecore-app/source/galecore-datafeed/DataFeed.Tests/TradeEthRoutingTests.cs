using DataFeed.Infrastructure.Providers.Tastytrade;
using DataFeed.Infrastructure.Providers.Tastytrade.Models;
using Microsoft.Extensions.Logging.Abstractions;
using Newtonsoft.Json.Linq;

namespace DataFeed.Tests;

/// <summary>BF-0025: el TradeETH del feed sale por ReceiveTradeETH y no se mezcla con el Trade regular.</summary>
public class TradeEthRoutingTests
{
    private sealed class FakeAuth : ITastytradeOAuth
    {
        public Task<HttpRequestMessage> CreateOAuthApiRequestAsync(string endpoint) => throw new NotSupportedException();
        public Task<HttpRequestMessage> CreateOAuthApiRequestAsync(string endpoint, TastytradeCredential credential) => throw new NotSupportedException();
        public Task<OAuthResponseWSModel> GetWsOAuthApiAsync() => throw new NotSupportedException();
    }

    private sealed class RecordingBroadcaster : IMarketDataBroadcaster
    {
        public List<(string Kind, string Symbol, object Data)> Calls { get; } = new();
        public Task BroadcastTradeAsync(string symbol, object d) { Calls.Add(("Trade", symbol, d)); return Task.CompletedTask; }
        public Task BroadcastTradeEthAsync(string symbol, object d) { Calls.Add(("TradeETH", symbol, d)); return Task.CompletedTask; }
        public Task BroadcastQuoteAsync(string symbol, object d) { Calls.Add(("Quote", symbol, d)); return Task.CompletedTask; }
        public Task BroadcastGreeksAsync(string symbol, object d) { Calls.Add(("Greeks", symbol, d)); return Task.CompletedTask; }
        public Task BroadcastRpfStateAsync(string symbol, object s, CancellationToken ct) => Task.CompletedTask;
        public Task BroadcastTradeSuggestionAsync(string symbol, object s) => Task.CompletedTask;
        public Task BroadcastRpfSwitchAsync(bool enabled) => Task.CompletedTask;
    }

    private static (DxLinkStreamingService Svc, RecordingBroadcaster Bc) Make()
    {
        var bc = new RecordingBroadcaster();
        return (new DxLinkStreamingService(new FakeAuth(), bc, NullLogger<DxLinkStreamingService>.Instance), bc);
    }

    private static JObject Feed(params JObject[] items) => new() { ["type"] = "FEED_DATA", ["data"] = new JArray(items) };

    [Fact]
    public async Task TradeETH_VaPorBroadcastTradeEth_ConElPrecioYLaHora()
    {
        var (svc, bc) = Make();

        await svc.ProcessFeedDataAsync(Feed(new JObject
        {
            ["eventType"] = "TradeETH", ["eventSymbol"] = "SPY", ["price"] = 501.25,
            ["time"] = 1791316800000, ["size"] = 100, ["extendedTradingHours"] = true,
        }));

        var call = Assert.Single(bc.Calls);
        Assert.Equal("TradeETH", call.Kind);
        Assert.Equal("SPY", call.Symbol);
        var t = Assert.IsType<TradeEvent>(call.Data);
        Assert.Equal(501.25, t.Price);
        Assert.Equal(1791316800000, t.Time);
    }

    [Fact]
    public async Task TradeYTradeETH_NoSeMezclan()
    {
        var (svc, bc) = Make();

        await svc.ProcessFeedDataAsync(Feed(
            new JObject { ["eventType"] = "Trade", ["eventSymbol"] = "SPY", ["price"] = 500 },
            new JObject { ["eventType"] = "TradeETH", ["eventSymbol"] = "QQQ", ["price"] = 400 }));

        Assert.Equal(new[] { ("Trade", "SPY"), ("TradeETH", "QQQ") }, bc.Calls.Select(c => (c.Kind, c.Symbol)).ToArray());
    }

    [Fact]   // BF-0039: Tastytrade no manda la hora del Quote de opciones; se anota cuándo llegó.
    public async Task Quote_LlevaLaHoraEnQueLlego_HastaLaRespuestaDeLaApi()
    {
        var (svc, bc) = Make();
        var item = new JObject { ["eventType"] = "Quote", ["eventSymbol"] = ".SPY261120P700", ["bidPrice"] = 1.86, ["askPrice"] = 1.91 };
        var before = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();

        await svc.ProcessFeedDataAsync(Feed(item));

        var quote = Assert.IsType<QuoteEvent>(Assert.Single(bc.Calls).Data);
        Assert.InRange(quote.ReceivedAt, before, DateTimeOffset.UtcNow.ToUnixTimeMilliseconds());
        var mapper = new AutoMapper.MapperConfiguration(
            cfg => cfg.AddProfile<DataFeed.Application.Data.Tastytrade.MarketDataTrade.MarketDataQuoteMapperProfile>(),
            NullLoggerFactory.Instance).CreateMapper();
        var dto = mapper.Map<DataFeed.Application.Data.Tastytrade.MarketDataQuote.QuoteEvent>(quote);
        Assert.Equal(quote.ReceivedAt, dto.ReceivedAt);
    }
}
