using DataFeed.Application.App.Brokers;

namespace DataFeed.Tests;

/// <summary>Frente patrimonio, parte 4: el total contra la suma por broker y por moneda. Datos inventados.</summary>
public class PatrimonioConciliacionTests
{
    private static BrokerView Broker(string id) => new() { Id = id, Name = id, Include = true, Status = "connected" };
    private static readonly DateTime Now = new(2026, 12, 28, 18, 0, 0, DateTimeKind.Utc);

    private static SliceData Iol(FxView? fx, decimal marketTotalArs = 100_000m) => PortfolioConsolidator.FromIol(Broker("iol"), new IolPortfolioResponse
    {
        Positions = { new IolPositionView { Account = "AR", Symbol = "AAPL", Type = "CEDEARS", Currency = "ARS", MarketValue = 100_000m } },
        Balances = { new IolBalanceView { Account = "AR", Currency = "ARS", Total = 50_000m }, new IolBalanceView { Account = "AR", Currency = "USD", Total = 20m } },
        MarketValueTotals = { new IolBalanceView { Account = "AR", Currency = "ARS", Total = marketTotalArs } },
    }, fx);

    private static SliceData Other(string id, decimal total, decimal? reported)
    {
        var slice = new BrokerSliceView { Id = id, Name = id, Status = "ok", TotalUsd = total };
        PortfolioConsolidator.SetCheck(slice, reported);
        return new SliceData(slice, new(), new() { new ConsolidatedCashView { Broker = id, Currency = "USD", Amount = total, AmountUsd = total } });
    }

    [Fact]
    public void Cuando_todo_cierra_la_suma_por_broker_y_por_moneda_da_el_total()
    {
        var fx = new FxView { Rate = 1000m };
        var r = PortfolioConsolidator.Combine(Now, fx, new[] { Iol(fx), Other("tastytrade", 1000m, 1000m) });

        var c = r.Reconciliation!;
        Assert.Equal(("ok", 1170m, 1170m, 1170m), (c.Status, c.TotalUsd, c.SumOfBrokersUsd, c.SumOfCurrenciesUsd));
        Assert.Equal(new[] { ("ARS", 150_000m, 150m), ("USD", 1020m, 1020m) }, c.ByCurrency.Select(x => (x.Currency, x.Amount, x.ValueUsd)));
        Assert.All(c.ByBroker, b => Assert.Equal("ok", b.Status));
        Assert.Empty(c.Reasons);
    }

    [Fact]
    public void No_dice_que_cierra_si_falta_una_cuenta_o_no_hay_contra_que_comparar()
    {
        var fx = new FxView { Rate = 1000m };
        string Status(IolPortfolioResponse p) => PortfolioConsolidator.Combine(Now, fx, new[] { PortfolioConsolidator.FromIol(Broker("iol"), p, fx) }).Reconciliation!.ByBroker.Single().Status;
        var ar = new IolBalanceView { Account = "AR", Currency = "ARS", Total = 50_000m };
        Assert.Equal("unverified", Status(new()
        {
            Positions = { new IolPositionView { Account = "AR", Symbol = "AAPL", Type = "CEDEARS", Currency = "ARS", MarketValue = 100_000m } }, Balances = { ar },
            MarketValueTotals = { new IolBalanceView { Account = "AR", Currency = "ARS", Total = 100_000m } }, Warnings = { "La cuenta de EE. UU. no respondió." },
        }));
        Assert.Equal("no_reference", Status(new() { Balances = { ar } }));   // sólo efectivo: sería compararlo consigo mismo
    }

    [Fact]
    public void Una_diferencia_con_el_broker_se_declara_y_no_se_ajusta()
    {
        var r = PortfolioConsolidator.Combine(Now, null, new[] { Other("tastytrade", 1000m, 1100m) });

        var row = Assert.Single(r.Reconciliation!.ByBroker);
        Assert.Equal(("diff", -100m, 1.1m), (row.Status, row.DiffUsd, row.ToleranceUsd));
        Assert.Contains("sin explicación", row.Reasons.Single());
        Assert.Equal(("diff", 1000m), (r.Reconciliation.Status, r.TotalUsd));
    }

    [Fact]
    public void Lo_que_no_se_pudo_pasar_a_dolares_queda_en_su_moneda_y_el_broker_caido_figura()
    {
        var r = PortfolioConsolidator.Combine(Now, null, new[] { Iol(null), PortfolioConsolidator.Empty(Broker("ibkr"), "error", "No respondió.") });

        var c = r.Reconciliation!;
        Assert.Equal("unverified", c.Status);
        var ars = c.ByCurrency.Single(x => x.Currency == "ARS");
        Assert.Equal((150_000m, 0m, 150_000m), (ars.Amount, ars.ValueUsd, ars.UnconvertedAmount));
        Assert.Contains(c.ByBroker.Single(b => b.Broker == "iol").Reasons, x => x.Contains("Sin convertir a dólares: ARS"));
        Assert.Equal("no_data", c.ByBroker.Single(b => b.Broker == "ibkr").Status);
        Assert.Contains(c.Reasons, x => x.StartsWith("ibkr"));
    }

    [Fact]
    public void La_vista_de_una_cuenta_cierra_solo_lo_suyo()
    {
        var all = PortfolioConsolidator.Combine(Now, null, new[] { Other("tastytrade", 1000m, 1000m), Other("ibkr", 300m, 500m) });

        var only = PortfolioConsolidator.OnlyBroker(all, "tastytrade");

        Assert.Equal("ok", only.Reconciliation!.Status);
        Assert.Equal("tastytrade", Assert.Single(only.Reconciliation.ByBroker).Broker);
        Assert.Equal(1000m, only.Reconciliation.SumOfCurrenciesUsd);
    }
}
