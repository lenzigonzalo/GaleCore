using DataFeed.Application.App.Brokers;
using DataFeed.Application.Data.Tastytrade.AccountOverview;

namespace DataFeed.Tests;

/// <summary>Inicio unificado (WS-0108): todos los brokers en USD, por mercado, con filtro por broker.</summary>
public class UnifiedOverviewTests
{
    private static ConsolidatedPortfolioResponse Consolidated() => new()
    {
        AsOf = new DateTime(2026, 11, 24, 20, 0, 0, DateTimeKind.Utc),
        Fx = new FxView { Rate = 1700m },
        TotalUsd = 1300m,
        Brokers =
        {
            new BrokerSliceView { Id = "tastytrade", Name = "Tastytrade", Status = "ok", TotalUsd = 300m },
            new BrokerSliceView { Id = "ibkr", Name = "IBKR", Status = "ok", TotalUsd = 500m, IsClose = true, ReportDate = "2026-11-23" },
            new BrokerSliceView { Id = "iol", Name = "IOL", Status = "ok", TotalUsd = 500m },
            new BrokerSliceView { Id = "binance", Name = "Binance", Status = "excluded" },
        },
        Positions =
        {
            new ConsolidatedPositionView { Broker = "tastytrade", Symbol = "SPY 261219P00600000", Type = "Equity Option", Currency = "USD", MarketValueUsd = -50m, PnlUsd = 20m },
            new ConsolidatedPositionView { Broker = "tastytrade", Symbol = "AAPL", Type = "Equity", Currency = "USD", MarketValueUsd = 150m, PnlUsd = 10m },
            new ConsolidatedPositionView { Broker = "ibkr", Symbol = "SPY", Type = "STK", Currency = "USD", MarketValueUsd = 500m, PnlUsd = 30m },
            new ConsolidatedPositionView { Broker = "iol", Symbol = "GLD", Type = "CEDEARS", Currency = "ARS", MarketValue = 170000m, MarketValueUsd = 100m, Pnl = 17000m, PnlUsd = 10m },
            new ConsolidatedPositionView { Broker = "iol", Symbol = "TZX27", Type = "TIT. PUBLICOS", Currency = "ARS", MarketValue = 510000m, MarketValueUsd = 300m, Pnl = -17000m, PnlUsd = -10m },
        },
        Cash =
        {
            new ConsolidatedCashView { Broker = "tastytrade", Currency = "USD", Amount = 200m, AmountUsd = 200m },
            new ConsolidatedCashView { Broker = "iol", Currency = "ARS", Amount = 170000m, AmountUsd = 100m },
            new ConsolidatedCashView { Broker = "ibkr", Currency = "USD", Amount = 0m, AmountUsd = 0m },
        },
    };

    private static AccountOverviewResponse Tasty() => new()
    {
        NetLiq = 300, History = { new NetLiqPointDto(DateTime.UtcNow, 290) },
        Periods = { new PeriodPnlDto { Label = "Hoy", Pnl = 5 } },
        Positions =
        {
            new PositionLineDto { Id = "SPY|2026-12-19", Symbol = "SPY", Structure = "PUT_CS" },
            new PositionLineDto { Id = "AAPL", Symbol = "AAPL", Structure = "EQUITY" },
        },
    };

    [Fact]
    public void Todos_suma_los_brokers_y_separa_por_mercado()
    {
        var r = UnifiedOverview.Build("all", Tasty(), Consolidated());

        Assert.Equal("all", r.Scope);
        Assert.Equal(1300, r.NetLiq);
        Assert.Equal(1700, r.FxRate);
        Assert.DoesNotContain(r.Brokers, b => b.Id == "binance");
        Assert.True(r.Brokers.Single(b => b.Id == "ibkr").IsClose);

        // Las opciones quedan en spreads; las acciones de Tastytrade pasan a Holdings, sin repetirse.
        Assert.Equal(new[] { "PUT_CS" }, r.Positions.Select(p => p.Structure));
        Assert.Equal(new[] { "ibkr:SPY", "tastytrade:AAPL", "iol:GLD", "iol:TZX27" }, r.Holdings.Select(h => $"{h.Broker}:{h.Symbol}"));
        Assert.Equal("us", r.Holdings.Single(h => h.Symbol == "GLD").Market);
        Assert.Equal("CEDEAR", r.Holdings.Single(h => h.Symbol == "GLD").Kind);
        Assert.Equal("ar", r.Holdings.Single(h => h.Symbol == "TZX27").Market);
        Assert.Equal("Bono", r.Holdings.Single(h => h.Symbol == "TZX27").Kind);
        Assert.Equal(-17000, r.Holdings.Single(h => h.Symbol == "TZX27").Pnl);

        // EE. UU.: acciones + CEDEAR + opciones + cash USD; Argentina: bono + pesos. Suman el total.
        var us = r.Markets.Single(m => m.Id == "us");
        var ar = r.Markets.Single(m => m.Id == "ar");
        Assert.Equal(900, us.ValueUsd);
        Assert.Equal(100, us.PesosUsd);
        Assert.Equal(400, ar.ValueUsd);
        Assert.Equal(400, ar.PesosUsd);
        Assert.Equal(r.NetLiq, us.ValueUsd + ar.ValueUsd);

        // Sin «Hoy» ni historia: serían sólo de Tastytrade. El resultado es el de lo abierto.
        Assert.Equal(60, r.OpenPnl);
        Assert.Equal("Abierto", Assert.Single(r.Periods).Label);
        Assert.Empty(r.History);
        Assert.DoesNotContain(r.CashLines, c => c.Amount == 0);
    }

    [Fact]
    public void Filtro_por_broker_recalcula_en_la_api()
    {
        var r = UnifiedOverview.Build("iol", null, Consolidated());

        Assert.Equal(500, r.NetLiq);
        Assert.All(r.Holdings, h => Assert.Equal("iol", h.Broker));
        Assert.All(r.CashLines, c => Assert.Equal("iol", c.Broker));
        Assert.Empty(r.Positions);
        Assert.Equal(20, r.Holdings.Single(h => h.Symbol == "GLD").WeightPct);
        Assert.Equal(3, r.Brokers.Count);   // el filtro se arma con todos
    }

    [Fact]
    public void Tastytrade_conserva_su_historia_y_su_hoy()
    {
        var r = UnifiedOverview.Build("tastytrade", Tasty(), Consolidated());

        Assert.Equal(300, r.NetLiq);
        Assert.Equal("Hoy", r.Periods.Single().Label);
        Assert.Single(r.History);
        Assert.Equal("AAPL", r.Holdings.Single().Symbol);
    }

    [Theory]
    [InlineData(null, "all")]
    [InlineData("IOL", "iol")]
    [InlineData("otro", "all")]
    public void Scope_desconocido_es_todos(string? broker, string expected) =>
        Assert.Equal(expected, UnifiedOverview.NormalizeScope(broker));

    [Fact]
    public void Disponible_por_filtro_y_la_cuenta_de_EEUU_de_IOL_es_exterior()
    {
        var c = Consolidated();
        c.Brokers[0].AvailableUsd = 250m;                                  // Tastytrade
        c.Brokers[2].AvailableUsd = 80m;                                   // IOL; IBKR no lo informa
        c.Positions.Add(new ConsolidatedPositionView { Broker = "iol", Account = "US", Symbol = "AAPL", Type = "ACCIONES", Currency = "USD", MarketValueUsd = 40m, Scope = PortfolioConsolidator.Exterior });
        c.Cash.Add(new ConsolidatedCashView { Broker = "iol", Account = "US", Currency = "USD", Amount = 10m, AmountUsd = 10m, Scope = PortfolioConsolidator.Exterior });

        var all = UnifiedOverview.Build("all", Tasty(), c);
        Assert.Equal(330, all.AvailableUsd);
        Assert.Null(all.Brokers.Single(b => b.Id == "ibkr").AvailableUsd);
        Assert.Equal("us", all.Holdings.Single(h => h.Broker == "iol" && h.Symbol == "AAPL").Market);
        Assert.Equal("us", all.CashLines.Single(l => l.Broker == "iol" && l.Currency == "USD").Market);

        Assert.Null(UnifiedOverview.Build("ibkr", null, c).AvailableUsd);
        Assert.Equal(80, UnifiedOverview.Build("iol", null, c).AvailableUsd);
    }
}
