using DataFeed.Application.App.Brokers;
using DataFeed.Application.App.Trade;
using DataFeed.Infrastructure.Providers.Iol;

namespace DataFeed.Tests;

/// <summary>Frente patrimonio (28/12): TWR, MWR, apertura de la ganancia y SPY con los mismos flujos. Datos inventados.</summary>
public class PatrimonioRendimientoTests
{
    private static ValuePointView P(string date, decimal value, decimal flow = 0m) => new() { Date = date, ValueUsd = value, FlowUsd = flow };

    private static OperationView Op(string kind, string date, decimal usd, string broker = "tastytrade") =>
        new() { Broker = broker, Id = $"{broker}:{kind}:{date}:{usd}", Kind = kind, Date = date, Amount = usd, AmountUsd = usd };

    private static DailyBar Spy(string date, double close, double dividend = 0, bool unconfirmed = false) =>
        new(date, close, close, close, close, 1, dividend, false, unconfirmed);

    private static List<DailyBar> FlatSpy => new() { Spy("2026-12-01", 100), Spy("2026-12-02", 100), Spy("2026-12-03", 100), Spy("2026-12-04", 100) };

    /// <summary>El período «semana» desde el primer punto de la serie, con su resultado.</summary>
    private static (PeriodPerformanceView Period, PeriodReturnsView Returns) Week(List<ValuePointView> series,
        List<OperationView>? ops = null, List<DailyBar>? spy = null, List<ReturnGap>? gaps = null)
    {
        ops ??= new();
        var from = DateOnly.ParseExact(series[0].Date, "yyyy-MM-dd").AddDays(1);
        var period = PortfolioActivity.Period("week", "Semana", series, ops, from, allowFirst: false);
        var all = (gaps ?? new()).Concat(PortfolioReturns.Holes(series, "Cuenta")).ToList();
        var returns = PortfolioReturns.Build(new[] { period }, series, ops, all, Array.Empty<string>(), spy);
        return (period, returns.Single());
    }

    [Fact]
    public void Un_deposito_sin_variacion_de_mercado_rinde_cero()
    {
        var (period, r) = Week(new() { P("2026-12-01", 1000m), P("2026-12-02", 1500m, 500m) },
            new() { Op("deposit", "2026-12-02", 500m) }, FlatSpy);

        Assert.Equal((0m, 0m, 0m), (r.TwrPct, r.MwrPct, r.GainUsd));
        Assert.Equal(0m, period.TwrPct);
        Assert.Equal(PeriodReturnsView.Ok, r.Status);
        Assert.Equal((500m, 0m, 0m), (r.Breakdown!.DepositsUsd, r.Breakdown.MarketUsd, r.Breakdown.FxUsd));
        Assert.Equal((0m, 0m, 1500m), (r.Benchmark!.TwrPct, r.Benchmark.MwrPct, r.Benchmark.EndUsd));
        Assert.Equal(("USD", "start_of_day"), (r.Currency, r.FlowConvention));
    }

    [Fact]
    public void Un_retiro_el_mismo_dia_que_una_suba_cuenta_desde_el_inicio_del_dia()
    {
        // Subió 10 % y después se retiraron 500: con el flujo al inicio del día da 20 %, no 10 %. Es la convención declarada.
        var (_, r) = Week(new() { P("2026-12-01", 1000m), P("2026-12-02", 600m, -500m) }, new() { Op("withdrawal", "2026-12-02", -500m) });

        Assert.Equal((20m, 20m, 100m), (r.TwrPct, r.MwrPct, r.GainUsd));
        Assert.Equal(500m, r.Breakdown!.WithdrawalsUsd);
    }

    [Fact]
    public void Dos_dias_con_un_retiro_y_SPY_con_los_mismos_flujos()
    {
        var spy = new List<DailyBar> { Spy("2026-12-01", 100), Spy("2026-12-02", 102), Spy("2026-12-03", 104.04) };
        var (_, r) = Week(new() { P("2026-12-01", 1000m), P("2026-12-02", 1100m), P("2026-12-03", 660m, -500m) },
            new() { Op("withdrawal", "2026-12-03", -500m) }, spy);

        Assert.Equal((21m, 21m, 160m), (r.TwrPct, r.MwrPct, r.GainUsd));
        Assert.Equal((4.04m, 4.04m, 530.4m, 30.4m), (r.Benchmark!.TwrPct, r.Benchmark.MwrPct, r.Benchmark.EndUsd, r.Benchmark.GainUsd));
    }

    [Fact]
    public void SPY_es_retorno_total_y_sin_dividendos_confirmados_no_se_informa()
    {
        var series = new List<ValuePointView> { P("2026-12-01", 1000m), P("2026-12-02", 1000m) };

        var (_, paid) = Week(series, spy: new() { Spy("2026-12-01", 100), Spy("2026-12-02", 99, dividend: 1) });
        Assert.Equal(0m, paid.Benchmark!.TwrPct);

        var (_, unknown) = Week(series, spy: new() { Spy("2026-12-01", 100), Spy("2026-12-02", 99, unconfirmed: true) });
        Assert.Null(unknown.Benchmark!.TwrPct);
        Assert.Contains("sin confirmar", unknown.Benchmark.Reason);
        Assert.Equal(0m, unknown.TwrPct);
    }

    [Fact]
    public void Una_transferencia_entre_brokers_propios_no_es_aporte_ni_retiro()
    {
        // Sale un día de IBKR y entra al siguiente en Tastytrade: en el medio la plata no está en ninguna.
        var series = new List<ValuePointView> { P("2026-12-01", 1500m), P("2026-12-02", 900m, -600m), P("2026-12-03", 1500m, 600m) };
        var ops = new List<OperationView> { Op("transfer", "2026-12-02", -600m, "ibkr"), Op("deposit", "2026-12-03", 600m) };

        var (period, r) = Week(series, ops);

        Assert.Equal((0m, 0m, 0m), (r.TwrPct, r.MwrPct, r.GainUsd));
        Assert.Equal((0m, 0m), (period.DepositsUsd, period.WithdrawalsUsd));
        Assert.Equal((0m, 0m, 600m, 0m), (r.Breakdown!.DepositsUsd, r.Breakdown.WithdrawalsUsd, r.Breakdown.InternalTransfersUsd,
            r.Breakdown.ExternalTransfersUsd));
    }

    [Fact]
    public void Un_retiro_y_un_deposito_sueltos_no_se_toman_como_transferencia_propia()
    {
        var ops = new List<OperationView> { Op("withdrawal", "2026-12-02", -600m, "ibkr"), Op("deposit", "2026-12-02", 600m) };
        Assert.Empty(PortfolioActivity.InternalTransfers(ops));
    }

    private static ValuePointView Pesos(string date, decimal ars, decimal mep, decimal flow = 0m) =>
        new() { Date = date, ValueUsd = ars / mep, FlowUsd = flow, ArsValue = ars, MepRate = mep };

    [Fact]
    public void Pesos_con_devaluacion_separa_el_efecto_del_tipo_de_cambio()
    {
        // 1.000.000 de pesos quietos y el MEP pasa de 1000 a 1250; al día siguiente entran 250.000 pesos.
        var series = new List<ValuePointView>
        {
            Pesos("2026-12-01", 1_000_000m, 1000m), Pesos("2026-12-02", 1_000_000m, 1250m), Pesos("2026-12-03", 1_250_000m, 1250m, 200m),
        };
        var (_, r) = Week(series, new() { Op("deposit", "2026-12-03", 200m, "iol") });

        Assert.Equal((-20m, -200m), (r.TwrPct, r.GainUsd));
        Assert.Equal((-200m, 0m), (r.Breakdown!.FxUsd, r.Breakdown.MarketUsd));
    }

    [Fact]
    public void Sin_saber_que_estaba_en_pesos_el_efecto_cambiario_no_se_inventa()
    {
        var series = new List<ValuePointView> { P("2026-12-01", 1000m), P("2026-12-02", 800m) };
        series[0].ArsValue = series[1].ArsValue = null;

        var (_, r) = Week(series);

        Assert.Null(r.Breakdown!.FxUsd);
        Assert.Equal(-200m, r.Breakdown.MarketUsd);
        Assert.Contains(r.Reasons, x => x.Contains("tipo de cambio"));
    }

    [Fact]
    public void Dividendos_intereses_comisiones_e_impuestos_van_por_separado()
    {
        var trade = Op("trade", "2026-12-02", -101m);
        trade.Fees = 1m;
        var ops = new List<OperationView>
        {
            trade, Op("dividend", "2026-12-02", 10m), Op("interest", "2026-12-02", 2m), Op("tax", "2026-12-02", -3m), Op("fee", "2026-12-02", -4m),
        };
        var (_, r) = Week(new() { P("2026-12-01", 1000m), P("2026-12-02", 1020m) }, ops);

        var b = r.Breakdown!;
        Assert.Equal((10m, 2m, 3m, 5m), (b.DividendsUsd, b.InterestUsd, b.TaxesUsd, b.FeesUsd));
        Assert.Equal(16m, b.MarketUsd);   // 20 − 10 − 2 + 5 + 3
    }

    [Fact]
    public void Una_foto_faltante_con_movimientos_no_da_numero_y_dice_desde_cuando_si()
    {
        // Faltan el 2 y el 3, y en el medio entraron 100.
        var series = new List<ValuePointView> { P("2026-12-01", 1000m), P("2026-12-04", 1200m, 100m), P("2026-12-07", 1260m) };

        var (period, r) = Week(series, new() { Op("deposit", "2026-12-03", 100m) });

        Assert.Equal(PeriodReturnsView.Unavailable, r.Status);
        Assert.Null(r.TwrPct);
        Assert.Null(r.MwrPct);
        Assert.Null(period.TwrPct);
        Assert.Null(period.GainUsd);
        Assert.Contains("faltan fotos", period.Note);
        Assert.Equal(("2026-12-04", "2026-12-07"), (r.ValidFrom, r.ValidTo));
    }

    [Fact]
    public void Una_foto_faltante_sin_movimientos_se_mide_igual()
    {
        var (_, r) = Week(new() { P("2026-12-01", 1000m), P("2026-12-04", 1100m) });
        Assert.Equal((10m, 10m), (r.TwrPct, r.MwrPct));
    }

    [Fact]
    public void Un_dia_sin_foto_de_una_cuenta_de_IOL_no_suma_la_mitad_de_la_cartera()
    {
        static IolHistoryDay Day(string date, decimal usd) => new() { Date = date, Equity = new() { UsdMep = usd }, ExchangeRate = new() { Mep = 1000m } };
        var ar = new IolPortfolioHistory { Account = "AR", Status = "partial", History = { Day("2026-12-01", 1000m), Day("2026-12-03", 1000m) },
            MissingDates = { "2026-12-02" } };
        var us = new IolPortfolioHistory { Account = "US", Status = "complete",
            History = { Day("2026-12-01", 0m), Day("2026-12-02", 0m), Day("2026-12-03", 0m) } };

        var data = PortfolioActivity.FromIol(new List<IolOperation>(), new List<IolActivity>(), new[] { ar, us }, 1000m, new DateOnly(2026, 1, 1));

        Assert.Equal(new[] { "2026-12-01", "2026-12-03" }, data.Series.Select(p => p.Date));
        Assert.Equal(0m, PortfolioActivity.Twr(data.Series));
        Assert.Empty(data.Gaps);

        var withDeposit = PortfolioActivity.FromIol(new List<IolOperation>(),
            new List<IolActivity> { new() { Id = "1", ActivityType = "Deposit", Currency = "US$", NetAmount = 50m, TradeDate = "2026-12-02T10:00:00" } },
            new[] { ar, us }, 1000m, new DateOnly(2026, 1, 1));
        Assert.Contains(withDeposit.Gaps, g => g.Date == "2026-12-02");
    }

    [Fact]
    public void Una_cuenta_de_IOL_sin_historia_no_da_un_rendimiento_a_medias()
    {
        static IolHistoryDay Day(string date) => new() { Date = date, Equity = new() { UsdMep = 1000m }, ExchangeRate = new() { Mep = 1000m } };
        var ar = new IolPortfolioHistory { Account = "AR", Status = "complete", History = { Day("2026-12-01"), Day("2026-12-02") } };
        var us = new IolPortfolioHistory { Account = "US", Status = "partial" };
        var data = PortfolioActivity.FromIol(new List<IolOperation>(), new List<IolActivity>(), new[] { ar, us }, 1000m, new DateOnly(2026, 1, 1));
        Assert.Contains(data.Gaps, g => g.Date == null && g.Reason.Contains("US")); Assert.Contains(data.Warnings, w => w.Contains("US"));
    }

    [Fact]
    public void Un_flujo_que_llega_tarde_deja_sin_numero_y_se_corrige_solo_cuando_llega()
    {
        var late = new List<ValuePointView> { P("2026-12-01", 1000m), P("2026-12-02", 1500m, 500m) };
        // La historia del valor ya lo trae pero los movimientos no.
        var (_, r) = Week(late);
        Assert.Equal(PeriodReturnsView.Unavailable, r.Status);
        Assert.Contains(r.Reasons, x => x.Contains("no coinciden"));

        // Al revés: llegó el movimiento y la historia todavía no lo marca como flujo.
        var (period, other) = Week(new() { P("2026-12-01", 1000m), P("2026-12-02", 1500m) }, new() { Op("deposit", "2026-12-02", 500m) });
        Assert.Equal((PeriodReturnsView.Unavailable, null, null, null), (other.Status, other.GainUsd, other.TwrPct, other.MwrPct));
        Assert.Equal((null, null), (period.TwrPct, period.GainUsd));   // la pantalla no muestra +50 % por un depósito
        Assert.Contains("no coinciden", period.Note);

        var (_, fixedUp) = Week(late, new() { Op("deposit", "2026-12-02", 500m) });
        Assert.Equal((PeriodReturnsView.Ok, 0m), (fixedUp.Status, fixedUp.TwrPct));
    }

    [Fact]
    public void Base_cero_o_negativa()
    {
        // Cuenta que arranca vacía y se fondea: se mide.
        var (_, funded) = Week(new() { P("2026-12-01", 0m), P("2026-12-02", 1000m, 1000m) }, new() { Op("deposit", "2026-12-02", 1000m) });
        Assert.Equal((0m, 0m), (funded.TwrPct, funded.MwrPct));

        // Valor que aparece sin capital ni flujo: no hay porcentaje.
        var (_, fromNothing) = Week(new() { P("2026-12-01", 0m), P("2026-12-02", 100m) });
        Assert.Null(fromNothing.TwrPct);
        Assert.Null(fromNothing.MwrPct);

        // Se vacía con un retiro menor que lo que había: daría −100 % sólo por la convención.
        var (_, emptied) = Week(new() { P("2026-12-01", 100m), P("2026-12-02", 0m, -80m) }, new() { Op("withdrawal", "2026-12-02", -80m) });
        Assert.Null(emptied.TwrPct);
        Assert.Equal(PeriodReturnsView.Doubtful, emptied.Status);

        // Retirar exactamente todo es 0 %.
        var (_, all) = Week(new() { P("2026-12-01", 100m), P("2026-12-02", 0m, -100m) }, new() { Op("withdrawal", "2026-12-02", -100m) });
        Assert.Equal((0m, 0m), (all.TwrPct, all.MwrPct));
    }

    [Fact]
    public void MWR_sin_solucion_o_con_mas_de_una_no_da_numero()
    {
        var none = PortfolioReturns.Mwr(0m, new[] { (0.5, -50m) }, 100m);
        Assert.Null(none.Pct);
        Assert.Contains("no tiene solución", none.Reason);

        // 1000·y³ − 2300·y² + 1320·y = 0 con y = (1+R)^(1/3): y = 1,1 y 1,2.
        var two = PortfolioReturns.Mwr(1000m, new[] { (2.0 / 3, -2300m), (1.0 / 3, 1320m) }, 0m);
        Assert.Null(two.Pct);
        Assert.Contains("más de una", two.Reason);

        Assert.Equal(-100m, PortfolioReturns.Mwr(100m, Array.Empty<(double, decimal)>(), 0m).Pct);
    }

    [Fact]
    public void TWR_y_MWR_difieren_cuando_el_aporte_entra_antes_de_la_parte_mala()
    {
        // +10 %, entran 1000 y después −10 %: por tiempo −1 %; por dinero, peor.
        var (_, r) = Week(new() { P("2026-12-01", 1000m), P("2026-12-02", 1100m), P("2026-12-03", 1890m, 1000m) },
            new() { Op("deposit", "2026-12-03", 1000m) });

        Assert.Equal((-1m, -7.29m, -110m), (r.TwrPct, r.MwrPct, r.GainUsd));
    }
}
