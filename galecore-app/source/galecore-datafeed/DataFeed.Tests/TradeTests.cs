using DataFeed.Application.App.Trade;
using Xunit;

namespace DataFeed.Tests;

/// <summary>GaleCore Trade (WS-0157): cuentas, situaciones, estructuras y controles del ciclo en paper.</summary>
public class TradeTests
{
    [Fact]
    public void Percentil_cuenta_empates_por_mitad_y_exige_historia()
    {
        Assert.Equal(50, TradeMath.Percentile(new double[] { 1, 2, 2, 3 }, 2, 4));
        Assert.Null(TradeMath.Percentile(new double[] { 1, 2, double.NaN }, 2, 3));
        Assert.Null(TradeMath.Percentile(new double[] { 1, 2, 3 }, double.NaN, 1));
    }

    [Fact]
    public void Percentil_movil_no_mira_la_rueda_medida_ni_el_futuro()
    {
        var x = Enumerable.Range(0, 300).Select(i => (double)i).ToArray();
        var before = TradeMath.RollingPercentile(x)[260];
        for (int i = 261; i < 300; i++) x[i] = -1000;
        Assert.Equal(before, TradeMath.RollingPercentile(x)[260]);
        Assert.Equal(100, before);
    }

    [Fact]
    public void Realizada_de_precio_quieto_es_cero_y_sin_dato_no_inventa()
    {
        var c = Enumerable.Repeat(100.0, 30).ToArray();
        Assert.Equal(0, TradeMath.Realized(c, 21)[29]);
        c[25] = double.NaN;
        Assert.True(double.IsNaN(TradeMath.Realized(c, 21)[29]));
    }

    [Fact]
    public void Residuo_es_cero_cuando_acompaña_y_no_usa_la_rueda_medida()
    {
        var x = Enumerable.Range(0, 200).Select(i => Math.Sin(i)).ToArray();
        var y = x.Select(v => 2 * v + 1).ToArray();
        Assert.Equal(0, TradeMath.Residual(y, x).Residual[199], 6);
        y[199] += 5;
        Assert.Equal(5, TradeMath.Residual(y, x).Residual[199], 6);
    }

    [Fact]
    public void Situacion_entra_en_la_cola_y_no_parpadea_en_el_borde()
    {
        var p = new double[] { 50, 98, 96, 98, 85, 79, 98 };
        Assert.Equal((true, true, 1), TradeStateBuilder.Track(p, 3));
        Assert.Equal((true, true, 1), TradeStateBuilder.Track(p, 4));
        Assert.False(TradeStateBuilder.Track(p, 5).Active);
        Assert.Equal(6, TradeStateBuilder.Track(p, 6).Since);
    }

    [Fact]
    public void Limpieza_saca_la_vela_rota_y_respeta_al_vix()
    {
        DailyBar B(string d, double c) => new(d, c, c, c, c, 1);
        var bars = new[] { B("2026-01-02", 100), B("2026-01-05", 210), B("2026-01-06", 101) };
        Assert.Equal(new[] { 100.0, 101 }, TradeSeriesCleaner.Clean("XLK", bars, false).Bars.Select(b => b.Close));
        Assert.Equal(3, TradeSeriesCleaner.Clean("VIX", bars, true).Bars.Count);
    }

    private static readonly DateTime Open = new(2026, 12, 23, 15, 30, 0, DateTimeKind.Utc);   // 10:30 de Nueva York, rueda normal

    /// <summary>Cadena sintética con precios Black-Scholes y 2 centavos entre puntas.</summary>
    private static List<OptionRow> Rows(double spot = 700, int dte = 37, double iv = 0.15) => Enumerable.Range(600, 201).SelectMany(k => new[] { "C", "P" }.Select(t =>
    {
        double price = DataFeed.Application.Functions.BlackScholes.Price(t == "C", spot, iv, k, dte, 0);
        var g = t == "C" ? DataFeed.Application.Functions.BlackScholes.CallGreeks(spot, iv, k, dte, 0) : DataFeed.Application.Functions.BlackScholes.PutGreeks(spot, iv, k, dte, 0);
        return new OptionRow(k, t, Math.Max(0, Math.Round(price - 0.01, 2)), Math.Round(price + 0.01, 2), iv, g.Delta, g.Gamma, null, null, 10, 100);
    })).ToList();

    private static StructureView View(string structure, double delta = 0.2, double width = 5)
    {
        var rows = Rows();
        var (legs, problem) = TradeStructures.Pick(structure, rows, delta, width);
        Assert.Null(problem);
        return TradeStructures.Evaluate(structure, "2027-01-29", 37, 700, rows, legs!);
    }

    [Theory]
    [InlineData("iron_condor")]
    [InlineData("put_credit_spread")]
    [InlineData("call_credit_spread")]
    [InlineData("call_debit_spread")]
    [InlineData("put_debit_spread")]
    public void Riesgo_maximo_coincide_con_el_peor_resultado_al_vencimiento(string structure)
    {
        var v = View(structure);
        Assert.Null(v.Problem);
        Assert.Equal(-v.MaxLoss, v.Payoff.Min(p => p.AtExpiry), 1);
        Assert.Equal(v.MaxGain!.Value, v.Payoff.Max(p => p.AtExpiry), 1);
        Assert.Equal(500, v.MaxLoss + v.MaxGain!.Value, 1);
        Assert.True(v.Credit < v.MidCredit);
    }

    [Fact]
    public void Venta_descubierta_y_cotizacion_ausente_no_se_arman()
    {
        var rows = Rows();
        Assert.NotNull(TradeStructures.Evaluate("custom", "2027-01-29", 37, 700, rows, new StructureLeg[] { new("SELL", "C", 720) }).Problem);
        rows = rows.Select(r => r.Strike == 720 ? r with { Bid = null } : r).ToList();
        Assert.Contains("cotización", TradeStructures.Evaluate("custom", "2027-01-29", 37, 700, rows, new StructureLeg[] { new("SELL", "C", 720), new("BUY", "C", 725) }).Problem);
    }

    [Fact]
    public void Abrir_y_cerrar_al_instante_pierde_las_puntas_y_los_costos()
    {
        var v = View("iron_condor"); var rows = Rows();
        var p = TradeStructures.Open(v, Open, "t");
        var pnl = DataFeed.Application.App.Runtime.ShadowFillSimulator.Pnl(p, TradeStructures.CloseDebit(p.Legs, rows)!.Value);
        Assert.Equal(-(4 * 0.02 * 100 + 8 * 0.65), pnl, 1);
    }

    [Fact]
    public void Comparacion_saca_la_tendencia_descuenta_costos_y_respeta_el_tope()
    {
        // Suba pareja: sin la tendencia no hubo movimiento, así que un condor cobra siempre y ningún débito direccional gana.
        var spy = Enumerable.Range(0, 900).Select(i => 400 * Math.Exp(i * 0.001)).ToArray();
        var rows = TradeComparison.Compare(Chain(Open), spy);
        Assert.Equal(5, rows.Count);
        Assert.All(rows, r => { Assert.True(r.Fits); Assert.True(r.RiskUsd <= 500); Assert.Equal(r.View.MaxLoss + r.View.Costs, r.RiskUsd, 2); });
        var condor = rows.Single(r => r.View.Structure == "iron_condor");
        Assert.Equal(100, condor.History!.WinShare);
        Assert.Equal(condor.RewardUsd!.Value, condor.History.AverageUsd, 0);
        Assert.Null(TradeComparison.Compare(Chain(Open), spy.Take(200).ToArray())[0].History);
    }

    [Fact]
    public void Condor_inverso_es_el_condor_dado_vuelta_y_solo_existe_en_practica()
    {
        var rows = Rows(); var condor = View("iron_condor");
        Assert.Null(TradeStructures.Pick(PracticePlan.Inverse, rows, 0.2, 5).Legs);
        Assert.DoesNotContain(TradeComparison.Compare(Chain(Open), Array.Empty<double>()), r => r.View.Structure == PracticePlan.Inverse);
        Assert.Contains(TradeComparison.Compare(Chain(Open), Array.Empty<double>(), practice: true), r => r.View.Structure == PracticePlan.Inverse);
        var v = TradeStructures.Evaluate(PracticePlan.Inverse, "2027-01-29", 37, 700, rows, PracticePlan.Pick(PracticePlan.Inverse, rows, 0.2, 5).Legs!);
        Assert.Equal(-condor.MidCredit, v.MidCredit, 4);
        Assert.True(v.Credit < 0);
        Assert.Equal(-v.MaxLoss, v.Payoff.Min(p => p.AtExpiry), 1);
        Assert.Equal(v.MaxGain!.Value, v.Payoff.Max(p => p.AtExpiry), 1);
        Assert.Equal(500, v.MaxLoss + v.MaxGain!.Value, 1);
    }

    [Theory]
    [InlineData("iron_condor")]
    [InlineData("reverse_iron_condor")]
    [InlineData("call_debit_spread")]
    public void Salida_al_vencer_es_el_payoff_y_salir_enseguida_cuesta_las_puntas(string structure)
    {
        var rows = Rows(); var v = TradeStructures.Evaluate(structure, "2027-01-29", 37, 700, rows, PracticePlan.Pick(structure, rows, 0.2, 5).Legs!);
        var end = PracticePlan.Exit(v, rows, 700, 37, v.Credit);
        for (int i = 0; i < v.Payoff.Count; i++) Assert.Equal(v.Payoff[i].AtExpiry - v.Costs, end.Curve[i].Pnl, 0);
        Assert.All(end.AtExit, row => Assert.Equal(end.AtExpiry, row));
        // Un día después, con SPY y volatilidad quietos: puntas de ida y vuelta, costos y un día de theta.
        var soon = PracticePlan.Exit(v, rows, 700, 1, v.Credit);
        double still = soon.AtExit[1][4], theta = v.Greeks!.ThetaPerDay;
        Assert.InRange(still, -v.Costs - 2 * v.Legs.Count * 1.0 + theta - 2, -v.Costs - 2 * v.Legs.Count * 1.0 + theta + 2);
        Assert.NotNull(PracticePlan.Exit(v, rows, 700, 38, v.Credit).Problem);
        Assert.NotNull(PracticePlan.Exit(v, rows, 700, 0, v.Credit).Problem);
    }

    [Fact]
    public void A_mitad_de_plazo_la_volatilidad_ayuda_al_que_compra_movimiento_y_golpea_al_que_lo_vende()
    {
        var rows = Rows();
        ExitView X(string s) { var v = TradeStructures.Evaluate(s, "2027-01-29", 37, 700, rows, PracticePlan.Pick(s, rows, 0.2, 5).Legs!); return PracticePlan.Exit(v, rows, 700, 18, v.Credit); }
        var sell = X("iron_condor"); var buy = X(PracticePlan.Inverse);
        Assert.True(sell.AtExit[0][4] > sell.AtExit[1][4] && sell.AtExit[1][4] > sell.AtExit[2][4]);
        Assert.True(buy.AtExit[0][4] < buy.AtExit[1][4] && buy.AtExit[1][4] < buy.AtExit[2][4]);
        Assert.True(sell.AtExit[1][4] > 0 && buy.AtExit[1][4] < 0);
    }

    private static TradeChain Chain(DateTime asOf) => new(new ExpirySummary("2027-01-29", 37, 700, 15, 20, 3, 17, 13, 2, -2, 1, 1, 1, 1), 700, asOf, Rows().Select(r => r with { QuotedAt = asOf }).ToList(), null, null, null, new());
    private static readonly BrokerStatus Ready = new("simulado", "Simulado", true, "");
    private static List<string> Failed(StructureView v, PaperBook? b = null, DateTime? at = null, DateTime? asOf = null, BrokerStatus? broker = null) =>
        PaperCycle.Risk(v, Chain(asOf ?? at ?? Open), b ?? new PaperBook(), broker ?? Ready, at ?? Open).Where(c => !c.Ok).Select(c => c.Name).ToList();

    [Fact]
    public void Riesgo_aprueba_una_estructura_valida_y_frena_cada_limite()
    {
        var ok = View("put_credit_spread");
        Assert.Empty(Failed(ok));
        Assert.Contains("Pérdida máxima", Failed(View("put_credit_spread", width: 10)));
        Assert.Contains("Pérdida máxima", Failed(ok with { MaxLoss = double.NaN }));
        Assert.Contains("Riesgo cerrado", Failed(ok with { Legs = ok.Legs.Take(1).ToList() }));
        Assert.Contains("Precio vigente", Failed(ok, asOf: Open.AddMinutes(-5)));
        Assert.Contains("Una entrada por día", Failed(ok, new PaperBook { EntryDates = new() { "2026-12-23" } }));
        Assert.Contains("Destino", Failed(ok, broker: Ready with { Ready = false }));
        Assert.Contains("Horario", Failed(ok, at: new DateTime(2026, 12, 25, 15, 30, 0, DateTimeKind.Utc)));   // feriado
        Assert.Contains("Horario", Failed(ok, at: new DateTime(2026, 12, 24, 17, 45, 0, DateTimeKind.Utc)));   // 12:45 con cierre a las 13:00
    }

    [Fact]
    public void Riesgo_frena_con_una_posicion_abierta_o_mucha_perdida_en_el_mes()
    {
        var v = View("put_credit_spread"); var p = TradeStructures.Open(v, Open, "t");
        var thesis = new PaperThesis("t", "put_credit_spread", 0.2, 5, "", new(), new(), "");
        var position = new PaperPosition(p, thesis, "simulado", null, new(), new());
        Assert.Contains("Una sola posición", Failed(v, new PaperBook { Open = position }));
        var lost = position with { Position = p with { Status = "CLOSED", ExitAt = Open.AddDays(-2), RealizedPnl = -1000 } };
        Assert.Contains("Pérdida del mes", Failed(v, new PaperBook { Broker = "simulado", Closed = new() { lost } }));
        // Cuenta lo que arriesga la nueva: justo hasta el freno pasa, un dólar más no. Y cada destino lleva el suyo.
        PaperBook Lost(double usd, string broker = "simulado") => new() { Broker = broker, Closed = new() { position with { Position = lost.Position with { RealizedPnl = -usd } } } }; double room = PaperLimits.MonthlyLossUsd - v.MaxLoss - v.Costs;
        Assert.DoesNotContain("Pérdida del mes", Failed(v, Lost(room - 0.01))); Assert.Contains("Pérdida del mes", Failed(v, Lost(room + 1))); Assert.DoesNotContain("Pérdida del mes", Failed(v, Lost(1000, "ibkr-paper")));
    }

    [Fact]
    public void Salidas_de_credito_y_de_debito_usan_su_propia_base()
    {
        var credit = TradeStructures.Open(View("put_credit_spread"), Open, "t"); var debit = TradeStructures.Open(View("call_debit_spread", 0.45), Open, "t");
        string? Exit(DataFeed.Application.App.Runtime.Contracts.ShadowPosition p, double value, int dte = 35) => DataFeed.Application.App.Runtime.ShadowFillSimulator.EvaluateExits(p, PaperCycle.ExitsFor(p.EntryCredit), value, dte);
        Assert.Equal("TAKE_PROFIT", Exit(credit, credit.EntryCredit * 0.49));
        Assert.Equal("STOP_LOSS", Exit(credit, credit.EntryCredit * 2.01));
        Assert.Null(Exit(credit, credit.EntryCredit));
        Assert.Equal("TIME_EXIT", Exit(credit, credit.EntryCredit, 21));
        Assert.Equal("TAKE_PROFIT", Exit(debit, debit.EntryCredit * 1.51));
        Assert.Equal("STOP_LOSS", Exit(debit, debit.EntryCredit * 0.49));
        Assert.Null(Exit(debit, debit.EntryCredit));
    }

    [Fact]
    public void Reloj_de_la_rueda_conoce_feriado_y_cierre_temprano()
    {
        Assert.Equal("abierto", TradeMarket.Phase(Open));
        Assert.Equal("cerrado", TradeMarket.Phase(new DateTime(2026, 12, 25, 15, 30, 0, DateTimeKind.Utc)));
        Assert.Equal("después", TradeMarket.Phase(new DateTime(2026, 12, 24, 18, 0, 0, DateTimeKind.Utc)));
        Assert.Equal("desconocido", TradeMarket.Phase(new DateTime(2031, 3, 4, 15, 30, 0, DateTimeKind.Utc)));
    }
}
