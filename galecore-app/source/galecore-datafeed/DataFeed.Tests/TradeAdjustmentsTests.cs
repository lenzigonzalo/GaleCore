using DataFeed.Application.App.Trade;
using Xunit;

namespace DataFeed.Tests;

/// <summary>BF-0040: precio negociado, distribución y retorno total por separado, sin anticipación ni doble ajuste. Velas reales del proveedor.</summary>
public class TradeAdjustmentsTests
{
    private const string Today = "2026-12-24";
    private static DailyBar B(string d, double o, double h, double l, double c) => new(d, o, h, l, c, 1000);
    private static readonly DailyBar[] Uup = { B("2026-12-11", 30.15, 30.20, 30.10, 30.17), B("2026-12-18", 30.44, 30.49, 30.4101, 29.7768), B("2026-12-21", 29.75, 29.78, 29.66, 29.69) };
    private static TradeDividendList List(params (string, double)[] d) => new(new DateTime(2026, 12, 24, 14, 0, 0, DateTimeKind.Utc), d.Select(x => new TradeDividend(x.Item1, x.Item2)).ToList());
    private static List<DailyBar> Fix(string s, IReadOnlyList<DailyBar> b, TradeDividendList? l, string today = Today) => TradeAdjustments.Apply(s, b, l, today).Bars;

    [Fact]
    public void Uup_vuelve_a_su_cierre_negociado_y_sus_retornos_coinciden_con_los_oficiales()
    {
        var f = Fix("UUP", Uup, List(("2026-12-21", 0.71324)));
        Assert.Equal(30.49, f[1].Close, 3);
        Assert.Equal((30.44, 30.49, 30.4101), (f[1].Open, f[1].High, f[1].Low));
        Assert.Equal(1.06, (f[1].Close / f[0].Close - 1) * 100, 2);
        var tr = TradeAdjustments.TotalReturn(f);
        Assert.Equal((29.69 + 0.71324) / 30.49 - 1, tr[2] / tr[1] - 1, 5);
        Assert.DoesNotContain(f, b => b.Doubtful);
    }

    [Fact]
    public void Corregir_dos_veces_no_repone_dos_veces()
    {
        var l = List(("2026-12-21", 0.71324));
        var once = Fix("UUP", Uup, l);
        Assert.Equal(once, Fix("UUP", once, l));
    }

    [Fact]
    public void La_vispera_todavia_sin_restar_no_se_toca()
    {
        // La noche del 17/12 SPY todavía cerraba 719,14; al otro día el proveedor lo cambió por 716,8035.
        var night = new[] { B("2026-12-16", 715, 717, 713, 716.10), B("2026-12-17", 716, 720, 714, 719.14) };
        Assert.Equal(719.14, Fix("SPY", night, List(("2026-12-18", 2.3365)), "2026-12-17")[1].Close);
        Assert.Equal(719.14, Fix("SPY", night, List(("2026-12-18", 2.3365)), "2026-12-18")[1].Close);
        var morning = new[] { night[0], night[1] with { Close = 716.8035 } };
        Assert.Equal(719.14, Fix("SPY", morning, List(("2026-12-18", 2.3365)), "2026-12-18")[1].Close, 4);
    }

    [Fact]
    public void Cortar_la_serie_no_cambia_nada_de_lo_anterior()
    {
        var bars = Enumerable.Range(0, 40).Select(i => B(new DateOnly(2026, 9, 1).AddDays(i).ToString("yyyy-MM-dd"), 100 + i, 101.5 + i, 99 + i, 100.5 + i)).ToList();
        bars[19] = bars[19] with { Close = bars[19].Close - 0.4567 };
        var l = List((bars[20].Date, 0.4567), (bars[35].Date, 0.3333));
        var whole = TradeAdjustments.TotalReturn(Fix("TLT", bars, l));
        foreach (int cut in new[] { 19, 20, 21, 34 })
        {
            var part = Fix("TLT", bars, l).Take(cut + 1).ToList();
            Assert.Equal(whole.Take(cut + 1), TradeAdjustments.TotalReturn(part));
        }
        // La víspera, lo que se veía era el precio negociado y todavía ninguna distribución.
        Assert.Equal(0, Fix("TLT", bars, l)[19].Dividend);
        Assert.Equal(119.5, Fix("TLT", bars, l)[19].Close, 4);
    }

    [Fact]
    public void Antes_de_fines_de_2023_no_se_restaba()
    {
        var b = new[] { B("2023-09-14", 449, 451, 447, 450.36), B("2023-09-15", 447, 448, 442, 443.37) };
        Assert.Equal(450.36, Fix("SPY", b, List(("2023-09-15", 1.58)))[0].Close);
        Assert.Equal(1.58, Fix("SPY", b, List(("2023-09-15", 1.58)))[1].Dividend);
    }

    [Fact]
    public void Una_distribucion_en_centavos_no_deja_rastro_y_se_repone_recien_en_su_fecha_ex()
    {
        var b = new[] { B("2026-11-18", 500, 506, 498, 503.17), B("2026-11-19", 503, 507, 500, 505.00) };
        var l = List(("2026-11-19", 0.83));
        Assert.Equal(504.00, Fix("MSFT", b, l)[0].Close, 4);
        Assert.Equal(503.17, Fix("MSFT", b.Take(1).ToList(), l, "2026-11-18")[0].Close);
    }

    [Fact]
    public void Un_split_no_duplica_el_ajuste()
    {
        // XLE 15/12/2023: la vela ya viene dividida por 2 y la distribución (0,8021) no.
        var b = new[] { B("2023-12-15", 42.2, 42.4, 42.0, 41.7490), B("2023-12-18", 42.3, 42.6, 42.1, 42.4) };
        var f = Fix("XLE", b, List(("2023-12-18", 0.802139)));
        Assert.Equal(42.15, f[0].Close, 3);
        Assert.Equal(0.4011, f[1].Dividend, 4);
        // Marzo de 2023: dividida por 2 y sin restar; con la mitad de la distribución da centavos justos por azar.
        var u = new[] { B("2023-03-17", 33.5, 33.8, 33.2, 33.475), B("2023-03-20", 33.4, 33.9, 33.3, 33.7) };
        Assert.Equal(33.475, Fix("XLU", u, List(("2023-03-20", 0.49)))[0].Close);
        // NVDA 10 a 1: la fuente ya la dividió.
        var n = new[] { B("2024-03-04", 84, 87, 83, 85.23), B("2024-03-05", 85, 86, 83, 85.96) };
        Assert.Equal(0.004, Fix("NVDA", n, List(("2024-03-05", 0.004)))[1].Dividend, 6);
    }

    [Fact]
    public void Sin_distribuciones_confirmadas_el_dato_queda_en_duda()
    {
        var (bars, notes) = TradeAdjustments.Apply("UUP", Uup, null, Today);
        Assert.True(bars[1].Doubtful);
        Assert.True(bars[^1].Doubtful);
        Assert.NotEmpty(notes);
        Assert.Equal(29.7768, bars[1].Close);
        Assert.True(Fix("UUP", Uup, new(new DateTime(2026, 12, 10, 0, 0, 0, DateTimeKind.Utc), new()))[^1].Doubtful);
        Assert.False(Fix("GLD", new[] { B("2026-12-21", 400, 402, 399, 401) }, List())[0].Doubtful);
    }

    // ── En el tablero ──

    private static Dictionary<string, List<DailyBar>> Market(Func<string, int, DailyBar, DailyBar> change)
    {
        var days = new List<string>();
        for (var d = new DateOnly(2025, 1, 2); days.Count < 460; d = d.AddDays(1)) if (d.DayOfWeek is not (DayOfWeek.Saturday or DayOfWeek.Sunday)) days.Add(d.ToString("yyyy-MM-dd"));
        return TradeUniverse.All.Select((s, k) => (s, k)).ToDictionary(x => x.s.Symbol, x => days.Select((d, i) =>
        {
            double c = Math.Round(100 * Math.Exp(0.0002 * i + 0.01 * Math.Sin(i * (0.9 + x.k * 0.07)) + 0.006 * Math.Cos(i * (2.3 + x.k * 0.05))), 2);
            return change(x.s.Symbol, i, new DailyBar(d, c, c + 0.5, c - 0.5, c, 1000));
        }).ToList());
    }
    private static TradeState State(Dictionary<string, List<DailyBar>> bars) => TradeStateBuilder.Build(new TradeInput { Bars = bars, GeneratedAt = DateTime.UnixEpoch });
    private static double? Value(TradeState s, string id) => s.Metrics.Single(m => m.Id == id).Value;

    [Fact]
    public void Una_distribucion_no_mueve_el_dolar_ni_los_niveles_de_precio()
    {
        // En la fecha ex el precio cae lo que se pagó: el retorno total no cambia, el precio sí.
        const int ex = 457;
        var plain = State(Market((_, _, b) => b));
        var paid = Market((s, i, b) => s != "UUP" || i < ex ? b : b with { Close = b.Close * 0.976, Dividend = i == ex ? b.Close * 0.024 : 0 });
        var s = State(paid);
        Assert.Equal(Value(plain, "macro.dolar")!.Value, Value(s, "macro.dolar")!.Value, 2);
        Assert.Equal(plain.Situations.Select(x => x.Id), s.Situations.Select(x => x.Id));
        Assert.True(s.Markets.Single(m => m.Symbol == "UUP").VsSma50 < plain.Markets.Single(m => m.Symbol == "UUP").VsSma50 - 2);
    }

    [Fact]
    public void Un_cierre_en_duda_suspende_la_alerta_del_dolar_y_nada_mas()
    {
        Dictionary<string, List<DailyBar>> With(bool doubt) => Market((s, i, b) => s == "UUP" && i == 457 ? b with { Close = b.Close * 0.93, Low = b.Close * 0.92, Doubtful = doubt } : b with { Close = s == "UUP" && i > 457 ? b.Close * 0.93 : b.Close });
        var trusted = State(With(false)); var s = State(With(true));
        Assert.Contains(trusted.Situations, x => x.Id == "macro.dolar.bajo");
        Assert.DoesNotContain(s.Situations, x => x.Id.StartsWith("macro.dolar"));
        Assert.Null(Value(s, "macro.dolar"));
        Assert.Equal("sin dato", s.Relations.Single(r => r.Symbol == "UUP").State);
        Assert.Equal(trusted.Situations.Where(x => x.Id != "macro.dolar.bajo").Select(x => x.Id), s.Situations.Select(x => x.Id));
        Assert.Equal(trusted.Metrics.Where(m => m.Id != "macro.dolar").Select(m => (m.Id, m.Value, m.Percentile)), s.Metrics.Where(m => m.Id != "macro.dolar").Select(m => (m.Id, m.Value, m.Percentile)));
    }

    [Fact]
    public void Una_duda_vieja_deja_de_molestar_cuando_sale_de_la_ventana()
    {
        var s = State(Market((x, i, b) => x == "UUP" && i == 440 ? b with { Doubtful = true } : b));
        Assert.NotNull(Value(s, "macro.dolar"));
        Assert.Null(s.Markets.Single(m => m.Symbol == "UUP").Ret21);
    }

    // ── Volatilidad ──

    private static ExpirySummary E(int dte, double iv) => new($"d{dte}", dte, 700, iv, 20, 3, null, null, null, null, null, null, null, null);

    [Fact]
    public void La_atm_a_30_dias_interpola_varianza_y_nunca_extrapola()
    {
        Assert.Equal(15, TradeVolatility.Constant(new[] { E(28, 15), E(35, 15) }, 30).Iv!.Value, 6);
        Assert.Equal(Math.Sqrt((144.0 * 20 + (196.0 * 40 - 144 * 20) * 10 / 20) / 30), TradeVolatility.Constant(new[] { E(20, 12), E(40, 14) }, 30).Iv!.Value, 6);
        Assert.Equal(13, TradeVolatility.Constant(new[] { E(21, 12), E(30, 13), E(37, 14) }, 30).Iv);
        Assert.Null(TradeVolatility.Constant(new[] { E(35, 12), E(42, 14) }, 30).Iv);
        Assert.Null(TradeVolatility.Constant(new[] { E(7, 12), E(37, 14) }, 30).Iv);
        Assert.Null(TradeVolatility.Constant(new[] { E(28, 30), E(35, 12) }, 30).Iv);
    }

    [Fact]
    public void Cada_diferencia_nombra_sus_puntas_y_la_esperada_se_calla_si_no_corresponde()
    {
        var rv = new[] { (5, 10.0), (10, 12.0), (21, 20.0), (63, 15.0) };
        var v = TradeVolatility.Build(E(43, 13.44), new[] { E(29, 12.2), E(36, 12.9) }, 15.26, rv, false);
        var all = new[] { v.Selected, v.Iv30, v.Vix }.Concat(v.Realized).ToDictionary(p => p.Id, p => p.Value);
        Assert.All(v.Gaps, g => Assert.Equal(all[g.Minuend]!.Value - all[g.Subtrahend]!.Value, g.Value!.Value, 2));
        Assert.False(v.Gaps.Single(g => g.Id == "seleccionado-rv21").SameHorizon);
        Assert.Equal("experimental", v.Expected.Status);
        Assert.True(v.Expected.Low < v.Expected.Value && v.Expected.Value < v.Expected.High);
        Assert.Null(TradeVolatility.Expect(12, null, true).Value);
        Assert.Null(TradeVolatility.Expect(60, null, false).Value);
        Assert.Null(TradeVolatility.Build(null, Array.Empty<ExpirySummary>(), double.NaN, rv, false).Expected.Value);
    }
}
