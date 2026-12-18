using System.Collections.Generic;
using System.Linq;
using DataFeed.Application.Data.Tastytrade.MarketDataCandle;
using Xunit;

namespace DataFeed.Tests
{
    /// <summary>B-014: la vela diaria debe cerrar con el cierre oficial (horario regular), no con el último trade after-hours.</summary>
    public class MarketDataCandleSymbolTests
    {
        [Theory]
        [InlineData("1d", "SPY{=1d,tho=true}")]
        [InlineData("d", "SPY{=d,tho=true}")]
        [InlineData("1w", "SPY{=1w,tho=true}")]
        [InlineData("1mo", "SPY{=1mo,tho=true}")]
        [InlineData("1y", "SPY{=1y,tho=true}")]
        [InlineData("15m", "SPY{=15m}")]
        [InlineData("1h", "SPY{=1h}")]
        [InlineData("5m", "SPY{=5m}")]
        public void DiariaOMayor_PideSoloHorarioRegular_IntradiaNoCambia(string interval, string esperado)
            => Assert.Equal(esperado, MarketDataCandleHandler.BuildCandleSymbol("SPY", interval));
    }
}

namespace DataFeed.Tests
{
    public class MarketDataCandleOfficialCloseTests
    {
        private static readonly long Dec16 = 20803L * 86_400_000L, Dec17 = 20804L * 86_400_000L, Dec18 = 20805L * 86_400_000L;

        private static List<DataFeed.Application.Data.Tastytrade.MarketDataCandle.CandleData> Candles() => new()
        {
            new() { Time = Dec16, Close = 696.09 }, new() { Time = Dec17, Close = 719.09 }, new() { Time = Dec18, Close = 716.39 },
        };

        [Fact]
        public void CierreFinalDelDiaPrevio_CorrigeSoloEsaVela()
        {
            var c = Candles();
            MarketDataCandleHandler.ApplyOfficialClose(c, 719.14, "2026-12-17", "Final");
            Assert.Equal(new[] { 696.09, 719.14, 716.39 }, c.Select(x => x.Close));
        }

        [Theory]
        [InlineData(719.14, "2026-12-17", "Regular")]
        [InlineData(0, "2026-12-17", "Final")]
        [InlineData(double.NaN, "2026-12-17", "Final")]
        [InlineData(719.14, "basura", "Final")]
        [InlineData(719.14, "2026-12-01", "Final")]
        public void SinFinalOCierreInvalidoOFechaAjena_NoToca(double close, string date, string type)
        {
            var c = Candles();
            MarketDataCandleHandler.ApplyOfficialClose(c, close, date, type);
            Assert.Equal(new[] { 696.09, 719.09, 716.39 }, c.Select(x => x.Close));
        }
    }
}
