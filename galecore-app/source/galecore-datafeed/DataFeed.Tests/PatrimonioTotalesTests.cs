using DataFeed.Application.App.Brokers;
using DataFeed.Application.Data.Tastytrade.AccountOverview;
using Newtonsoft.Json;

namespace DataFeed.Tests;

/// <summary>Frente patrimonio, parte 1: total parcial, último valor bueno y datos viejos. Datos inventados.</summary>
public class PatrimonioTotalesTests
{
    private static BrokerView Broker(string id, bool include = true) => new() { Id = id, Name = id, Include = include, Status = "connected" };

    private static SliceData Slice(string id, decimal total, bool close = false, string? report = null) =>
        new(new BrokerSliceView { Id = id, Name = id, Status = "ok", TotalUsd = total, IsClose = close, ReportDate = report }, new(), new());

    private static SnapshotRecord Photo(string date, string broker, string status, decimal? total) =>
        new(Guid.Empty, DateOnly.Parse(date), broker, new DateTime(2026, 12, 23, 22, 0, 0, DateTimeKind.Utc), null, status,
            JsonConvert.SerializeObject(new { totalUsd = total }));

    private static readonly DateTime Now = new(2026, 12, 28, 18, 0, 0, DateTimeKind.Utc);

    [Fact]
    public void El_broker_caido_muestra_su_ultimo_valor_bueno_con_hora_sin_sumarlo()
    {
        var r = PortfolioConsolidator.Combine(Now, null, new[] { Slice("tastytrade", 1000m), PortfolioConsolidator.Empty(Broker("iol"), "error", "No respondió.") });

        PortfolioCompleteness.AddLastGood(r, new[]
        {
            Photo("2026-12-22", "iol", "ok", 400m), Photo("2026-12-23", "iol", "ok", 500m), Photo("2026-12-24", "iol", "error", null),
        });

        var gap = Assert.Single(r.Gaps);
        Assert.Equal(("down", 500m, "2026-12-23", true), (gap.Kind, gap.LastGoodUsd, gap.LastGoodDate, gap.LastGoodComplete));
        Assert.NotNull(gap.LastGoodAt);
        Assert.Equal((1000m, "partial", true), (r.TotalUsd, r.TotalStatus, r.TotalIsPartial));
    }

    [Fact]
    public void Un_broker_desconectado_que_antes_sumaba_no_desaparece_en_silencio()
    {
        var gone = PortfolioConsolidator.Empty(Broker("iol"), "missing", "Conectalo.");
        var never = PortfolioConsolidator.Empty(Broker("ibkr"), "missing", "Conectalo.");
        var r = PortfolioConsolidator.Combine(Now, null, new[] { Slice("tastytrade", 1000m), gone, never });
        Assert.False(r.TotalIsPartial);

        PortfolioCompleteness.AddLastGood(r, new[] { Photo("2026-12-23", "iol", "ok", 500m) });

        Assert.Equal(("iol", "disconnected"), (Assert.Single(r.Gaps).Broker, r.Gaps[0].Kind));
        Assert.True(r.TotalIsPartial);
    }

    [Theory]
    [InlineData("2026-12-24", false)]   // 25 feriado, 26 y 27 fin de semana: ninguna rueda en el medio
    [InlineData("2026-12-23", false)]   // falta una rueda (24): se tolera
    [InlineData("2026-12-21", true)]
    public void Un_cierre_atrasado_se_marca_viejo_y_sale_del_total_actual(string report, bool stale)
    {
        var r = PortfolioConsolidator.Combine(Now, null, new[] { Slice("tastytrade", 1000m), Slice("ibkr", 300m, true, report) });

        Assert.Equal(1300m, r.TotalUsd);
        Assert.False(r.TotalIsPartial);
        Assert.Equal(stale ? "stale" : "complete", r.TotalStatus);
        Assert.Equal(stale ? 1000m : 1300m, r.CurrentTotalUsd);
    }

    [Fact]
    public void Un_broker_excluido_a_proposito_se_nombra_y_no_vuelve_parcial_el_total()
    {
        var r = PortfolioConsolidator.Combine(Now, null, new[] { Slice("tastytrade", 1000m), PortfolioConsolidator.Empty(Broker("iol", false), "excluded", null) });

        Assert.Equal("iol", Assert.Single(r.ExcludedBrokers));
        Assert.False(r.TotalIsPartial);
    }

    [Fact]
    public void Inicio_recibe_que_el_total_es_parcial_solo_en_su_filtro()
    {
        var all = PortfolioConsolidator.Combine(Now, null, new[] { Slice("tastytrade", 1000m), PortfolioConsolidator.Empty(Broker("iol"), "error", "No respondió.") });

        var home = UnifiedOverview.Build("all", null, all);
        var tasty = UnifiedOverview.Build("tastytrade", new AccountOverviewResponse(), all);

        Assert.Equal((true, "partial", "iol"), (home.TotalIsPartial, home.TotalStatus, Assert.Single(home.Gaps).Broker));
        Assert.Equal((false, "complete"), (tasty.TotalIsPartial, tasty.TotalStatus));
    }

    [Fact]
    public void Un_CEDEAR_y_la_caja_en_dos_monedas_se_suman_una_sola_vez()
    {
        var fx = new FxView { Rate = 1000m };
        var iol = PortfolioConsolidator.FromIol(Broker("iol"), new IolPortfolioResponse
        {
            Positions = { new IolPositionView { Account = "AR", Symbol = "AAPL", Type = "CEDEARS", Currency = "ARS", MarketValue = 100_000m } },
            Balances = { new IolBalanceView { Account = "AR", Currency = "ARS", Total = 50_000m }, new IolBalanceView { Account = "AR", Currency = "USD", Total = 20m } },
        }, fx);

        var r = PortfolioConsolidator.Combine(Now, fx, new[] { iol });

        Assert.Equal(100m + 50m + 20m, r.TotalUsd);
        Assert.Equal(r.TotalUsd, r.ByScopeCurrency.Sum(x => x.ValueUsd));
    }

    [Fact]
    public void La_historia_no_presenta_como_completa_una_foto_a_la_que_le_falta_un_broker()
    {
        var h = PortfolioHistory.History(new[]
        {
            Photo("2026-12-22", "iol", "ok", 500m), Photo("2026-12-22", "tastytrade", "ok", 1000m), Photo("2026-12-23", "tastytrade", "ok", 1000m),
        });

        Assert.False(h.Points[1].Complete);
        Assert.False(h.Points[1].Comparable);
    }
}
