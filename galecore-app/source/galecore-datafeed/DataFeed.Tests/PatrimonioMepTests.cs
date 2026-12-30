using DataFeed.Application.App.Brokers;
using DataFeed.Application.Data.Argentina;
using Newtonsoft.Json;

namespace DataFeed.Tests;

/// <summary>Frente patrimonio, parte 2: MEP dudoso. Cotizaciones inventadas.</summary>
public class PatrimonioMepTests
{
    private static DolarQuote Ccl(decimal venta) => new("contadoconliqui", "CCL", venta - 5, venta, "2026-12-28T14:00:00Z", null);

    private static FxView Fx(decimal rate, decimal? buy = null) => new() { Rate = rate, Buy = buy ?? rate - 5, AsOf = "2026-12-28T14:00:00Z" };

    private static FxView Assess(FxView fx, decimal? ccl, params MepPoint[] series)
    {
        MepCheck.Assess(fx, new MepContext(ccl is { } c ? Ccl(c) : null, series));
        return fx;
    }

    private static MepPoint Point(string date, decimal venta, decimal? compra = null) => new(date, compra ?? venta - 5, venta);

    [Fact]
    public void Compra_y_venta_muy_separadas_es_dudoso_y_no_se_cambia_el_valor()
    {
        var fx = Assess(Fx(1200, 1000), 1010, Point("2026-12-24", 1000));

        Assert.Equal((MepCheck.Doubtful, 1200m, 1000m, "2026-12-24"), (fx.Status, fx.Rate, fx.LastGoodRate, fx.LastGoodDate));
    }

    [Fact]
    public void Una_referencia_anterior_rota_no_vuelve_dudoso_al_dato_de_hoy()
    {
        var fx = Assess(Fx(1000), 1020, Point("2026-12-24", 995), Point("2026-12-26", 1200, 1000));

        Assert.Equal((MepCheck.Ok, 995m, "2026-12-24"), (fx.Status, fx.ReferenceRate, fx.ReferenceDate));
        Assert.Contains(fx.Reasons, r => r.Contains("rota"));
    }

    [Fact]
    public void Un_salto_real_que_el_CCL_acompania_no_es_dudoso() =>
        Assert.Equal(MepCheck.Ok, Assess(Fx(1200), 1230, Point("2026-12-24", 1000)).Status);

    [Theory]
    [InlineData(1010.0)]   // el CCL no se movió
    [InlineData(null)]     // sin CCL no hay quien lo confirme
    public void Un_salto_sin_confirmacion_es_dudoso(double? ccl) =>
        Assert.Equal(MepCheck.Doubtful, Assess(Fx(1200), (decimal?)ccl, Point("2026-12-24", 1000)).Status);

    [Fact]
    public void Sin_serie_ni_CCL_queda_sin_contrastar() => Assert.Equal(MepCheck.Unchecked, Assess(Fx(1000), null).Status);

    [Fact]
    public void El_total_con_pesos_se_marca_dudoso_y_se_informa_al_ultimo_MEP_sano_sin_revaluar()
    {
        var fx = Assess(Fx(2000, 1500), 1010, Point("2026-12-24", 1000));
        var broker = new BrokerView { Id = "iol", Name = "IOL", Include = true, Status = "connected" };
        var iol = PortfolioConsolidator.FromIol(broker, new IolPortfolioResponse
        {
            Balances = { new IolBalanceView { Account = "AR", Currency = "ARS", Total = 100_000m }, new IolBalanceView { Account = "AR", Currency = "USD", Total = 10m } },
        }, fx);

        var r = PortfolioConsolidator.Combine(new DateTime(2026, 12, 28, 18, 0, 0, DateTimeKind.Utc), fx, new[] { iol });

        Assert.True(r.TotalIsDoubtful);
        Assert.Equal((60m, 110m), (r.TotalUsd, r.TotalAtLastGoodFxUsd));
        Assert.True(UnifiedOverview.Build("all", null, r).TotalIsDoubtful);
        Assert.Equal("doubtful", UnifiedOverview.Build("all", null, r).FxStatus);
    }

    private static SnapshotRecord Photo(string date, decimal rate, string? status = null) => new(Guid.Empty, DateOnly.Parse(date), "iol", null, null, "ok",
        JsonConvert.SerializeObject(new
        {
            fx = new { rate, status }, valuation = 2, totalUsd = 1m,
            cash = new[] { new { currency = "ARS", amount = 1000m } },
        }));

    [Fact]
    public void Una_devaluacion_que_se_sostiene_no_se_marca()
    {
        var h = PortfolioHistory.History(new[] { Photo("2026-12-21", 1000), Photo("2026-12-22", 1200), Photo("2026-12-23", 1210) });

        Assert.DoesNotContain(h.Points, p => p.FxDoubtful);
        Assert.All(h.Points, p => Assert.True(p.Comparable));
    }

    [Fact]
    public void Tres_dias_con_el_dato_roto_se_marcan_y_la_ultima_sin_confirmar_tambien()
    {
        var h = PortfolioHistory.History(new[]
        {
            Photo("2026-12-22", 1000), Photo("2026-12-23", 1200), Photo("2026-12-24", 1200), Photo("2026-12-25", 1200), Photo("2026-12-28", 1005), Photo("2026-12-29", 1300),
        });

        Assert.Equal(new[] { false, true, true, true, false, true }, h.Points.Select(p => p.FxDoubtful));
        Assert.Equal(1200m, h.Points[1].FxRate);   // la foto no se reescribe
    }

    [Fact]
    public void La_foto_guardada_como_dudosa_sigue_marcada() =>
        Assert.True(PortfolioHistory.History(new[] { Photo("2026-12-22", 1000), Photo("2026-12-23", 1001, "doubtful") }).Points[1].FxDoubtful);
}
