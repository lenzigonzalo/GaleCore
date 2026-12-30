using DataFeed.Application.App.Trade;
using DataFeed.Application.Data.Tastytrade.OptionChains;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.Logging.Abstractions;
using Newtonsoft.Json.Linq;
using Xunit;

namespace DataFeed.Tests;

/// <summary>Las patas de varios vencimientos se leen juntas: un SPY y una hora para todas (WS-0157).</summary>
public class TradeLegsOnceTests
{
    /// <summary>SPY sube 25 centavos con cada lectura, como en una rueda movida.</summary>
    private sealed class Moving() : TradeMarket(null!, null!, new ConfigurationBuilder().Build(), NullLogger<TradeMarket>.Instance)
    {
        public int Reads;
        internal override Task<List<(Expiration Exp, int Dte)>> ExpirationsAsync(CancellationToken ct) => Task.FromResult(new[] { ("2027-01-29", 31), ("2027-02-19", 52) }
            .Select(e => (new Expiration { ExpirationDate = e.Item1, strikes = new[] { new Strike { StrikePrice = "740.0", call = "c", put = "p", CallStreamerSymbol = "C" + e.Item1, PutStreamerSymbol = "P" + e.Item1 } } .ToList() }, e.Item2)).ToList());
        internal override Task<Dictionary<(string, string), JObject>> LiveAsync(IReadOnlyList<string> symbols, string[] types, TimeSpan timeout, CancellationToken ct)
        {
            if (!types.Contains("Quote")) return Task.FromResult(new Dictionary<(string, string), JObject>());
            double spy = 740 + 0.25 * Reads++;
            return Task.FromResult(symbols.ToDictionary(s => (s, "Quote"), s => s == "SPY" ? new JObject { ["bidPrice"] = spy, ["askPrice"] = spy } : new JObject { ["bidPrice"] = 5.0, ["askPrice"] = 5.1 }));
        }
    }

    [Fact]
    public async Task Dos_vencimientos_comparten_spy_y_hora()
    {
        var market = new Moving(); var chains = await market.LegsAsync(new Dictionary<string, IReadOnlyCollection<double>> { ["2027-01-29"] = new[] { 740d }, ["2027-02-19"] = new[] { 740d }, ["2030-01-01"] = new[] { 740d } }, default);
        Assert.Equal(new[] { "2027-01-29", "2027-02-19" }, chains.Keys.OrderBy(k => k)); Assert.Equal(1, market.Reads);
        Assert.Single(chains.Values.Select(c => (c.Spot, c.AsOf)).Distinct()); Assert.All(chains.Values, c => Assert.Equal(2, c.Rows.Count(r => r.Quoted)));
    }

    [Fact]
    public async Task Un_vencimiento_que_no_existe_se_dice() => await Assert.ThrowsAsync<NoExpirationException>(() => new Moving().LegsAsync("2030-01-01", new[] { 740d }, default));
}
