using AutoMapper;
using DataFeed.Application.Data.Tastytrade.OptionChains;
using DataFeed.Infrastructure.Providers.Tastytrade.Models;
using Xunit;

namespace DataFeed.Tests;

/// <summary>BF-0037: sin las acciones por contrato, el riesgo máximo de una propuesta no se puede verificar.</summary>
public class OptionChainsMapperTests
{
    [Theory]
    [InlineData(100)]
    [InlineData(10)]
    [InlineData(0)]
    public void La_cadena_conserva_las_acciones_por_contrato(int shares)
    {
        var mapper = new MapperConfiguration(c => c.AddProfile<OptionChainsMapperProfile>(), Microsoft.Extensions.Logging.Abstractions.NullLoggerFactory.Instance).CreateMapper();

        var chain = mapper.Map<OptionChainsResponse>(new Item { UnderlyingSymbol = "SPY", SharesPerContract = shares, expirations = [] });

        Assert.Equal("SPY", chain.Symbol);
        Assert.Equal(shares, chain.SharesPerContract);
    }
}
