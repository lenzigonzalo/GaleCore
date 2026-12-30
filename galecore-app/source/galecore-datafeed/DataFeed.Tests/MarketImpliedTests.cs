using DataFeed.Application.App.Trade;
using MathNet.Numerics.Distributions;
using Xunit;

namespace DataFeed.Tests;

/// <summary>
/// Cadenas sintéticas con respuesta conocida: los precios salen de una mezcla de lognormales, que no tiene arbitraje y cuya probabilidad se escribe
/// con una fórmula. La IV y la delta del proveedor van rotas a propósito: el cálculo no las puede usar.
/// </summary>
public class MarketImpliedTests
{
    private const double Spot = 738, Days = 39, T = Days / 365, Rate = MarketImplied.DiscountRate;
    private static readonly DateTime At = new(2026, 12, 28, 19, 16, 0, DateTimeKind.Utc);
    private static readonly double Disc = Math.Exp(-Rate * T);
    private static readonly double[] Cuts = { 700, 720, 750, 765 };

    private record Lognormal(double Weight, double Mean, double S);

    private static Lognormal[] Flat(double iv, double f) => new[] { new Lognormal(1, f, iv * Math.Sqrt(T)) };

    /// <summary>Un escenario tranquilo y otro de caída: asimetría como la de SPY.</summary>
    private static Lognormal[] Skewed(double f) => new[] { new Lognormal(0.85, f * 1.008, 0.030), new Lognormal(0.15, f * (1 - 0.85 * 1.008) / 0.15, 0.070) };

    private static double Below(Lognormal[] x, double k) => x.Sum(c => c.Weight * Normal.CDF(0, 1, (Math.Log(k / c.Mean) + c.S * c.S / 2) / c.S));

    private static double Price(Lognormal[] x, bool call, double k) => Disc * x.Sum(c =>
    {
        double d1 = Math.Log(c.Mean / k) / c.S + c.S / 2;
        return c.Weight * (call ? c.Mean * Normal.CDF(0, 1, d1) - k * Normal.CDF(0, 1, d1 - c.S) : k * Normal.CDF(0, 1, c.S - d1) - c.Mean * Normal.CDF(0, 1, -d1));
    });

    private static List<OptionRow> Chain(Lognormal[] x, double from = 640, double to = 820, double step = 2, Func<double, double>? half = null) =>
        Enumerable.Range(0, (int)((to - from) / step) + 1).Select(i => from + i * step).SelectMany(k => new[] { true, false }.Select(call =>
        {
            double p = Price(x, call, k), h = half?.Invoke(p) ?? Math.Max(0.01, p * 0.004);
            return new OptionRow(k, call ? "C" : "P", Math.Max(0, p - h), p + h, 9.99, 0.5, null, null, null, null, null);
        })).ToList();

    private static MarketImpliedView Build(List<OptionRow> rows, double[]? cuts = null, bool open = true, double days = Days) => MarketImplied.Build("2027-02-05", days, Spot, At, rows, cuts ?? Cuts, open);

    private static void Matches(Lognormal[] truth, MarketImpliedView v, double tolerance)
    {
        Assert.All(v.Below, b =>
        {
            Assert.Null(b.Missing);
            // Se publica en puntos enteros: medio punto es el redondeo.
            Assert.InRange(b.NeutralBelowPct!.Value, Below(truth, b.Price) * 100 - tolerance - 0.5, Below(truth, b.Price) * 100 + tolerance + 0.5);
            Assert.InRange(Below(truth, b.Price) * 100, b.BoundLowPct!.Value - 0.01, b.BoundHighPct!.Value + 0.01);
        });
        Assert.InRange(v.Ranges.Sum(r => r.NeutralPct!.Value), 98, 102);
    }

    [Fact]
    public void FlatVolatility_ReturnsTheBlackScholesAnswer()
    {
        double f = Spot * Math.Exp(Rate * T); var x = Flat(0.13, f); var v = Build(Chain(x));
        Assert.Equal(MarketImplied.Ok, v.Quality); Matches(x, v, 0.15);
        Assert.InRange(v.Forward!.Value, f - 0.02, f + 0.02); Assert.InRange(v.Forward.CarryPctAnnual, 3.6, 3.8);
        Assert.InRange(v.Dispersion!.CentralIvPct, 12.95, 13.05);
        // El straddle es cerca de 0,8 desvíos y contiene cerca de 57,5 %, no 68 %.
        Assert.InRange(v.Dispersion.MeanAbsoluteMoveUsd / v.Dispersion.CentralDeviationUsd, 0.795, 0.80); Assert.InRange(v.Dispersion.InsideMeanMovePct!.Value, 57, 58);
    }

    [Fact]
    public void Skew_ReturnsTheTrueProbability_NotNd2()
    {
        double f = Spot * Math.Exp(Rate * T); var x = Skewed(f); var v = Build(Chain(x));
        Assert.Equal(f, x.Sum(c => c.Weight * c.Mean), 6); Matches(x, v, 1.0);
        Assert.True(v.Quantiles.Single(q => q.Pct == 50).Price > f);
    }

    [Fact]
    public void Dividend_MovesTheForwardWithoutBeingDeclared()
    {
        double f = Spot * Math.Exp(Rate * T) - 1.9; var x = Flat(0.13, f); var v = Build(Chain(x));
        Assert.InRange(v.Forward!.Value, f - 0.02, f + 0.02); Assert.True(v.Forward.CarryPctAnnual < 1.5); Matches(x, v, 0.15);
    }

    [Fact]
    public void BrokenQuote_IsNotShownAsAProbability()
    {
        var rows = Chain(Skewed(Spot * 1.004)); int i = rows.FindIndex(r => r.Strike == 700 && r.Type == "P");
        rows[i] = rows[i] with { Bid = rows[i].Bid * 2, Ask = rows[i].Ask * 2 };
        var v = Build(rows); var b = v.Below.Single(x => x.Price == 700);
        Assert.Null(b.NeutralBelowPct); Assert.Contains("contradicen", b.Missing); Assert.Equal(MarketImplied.Doubtful, v.Quality);
        Assert.Null(v.Ranges[0].NeutralPct); Assert.Null(v.Ranges[1].NeutralPct); Assert.NotNull(v.Ranges[3].NeutralPct);
    }

    [Fact]
    public void CutOutsideTheQuotedStrikes_IsMissing()
    {
        var v = Build(Chain(Skewed(Spot * 1.004), 690, 780), new double[] { 650, 750 });
        Assert.Null(v.Below[0].NeutralBelowPct); Assert.Contains("no hay opciones", v.Below[0].Missing); Assert.NotNull(v.Below[1].NeutralBelowPct);
        Assert.Null(v.Quantiles.Single(q => q.Pct == 5).Price);
    }

    [Fact]
    public void HoleInTheStrikes_IsDeclared()
    {
        var rows = Chain(Skewed(Spot * 1.004)); rows.RemoveAll(r => r.Strike is > 706 and < 724);
        var v = Build(rows); Assert.Equal(MarketImplied.Doubtful, v.Quality); Assert.Contains(v.Reasons, r => r.Contains("faltan strikes entre 706 y 724"));
        var b = v.Below.Single(x => x.Price == 720); Assert.True(b.BoundLowPct < b.NeutralBelowPct && b.NeutralBelowPct < b.BoundHighPct);
    }

    [Fact]
    public void NotEnoughData_SaysWhy()
    {
        var x = Skewed(Spot * 1.004); var rows = Chain(x);
        Assert.Contains("tres strikes", Assert.Single(Build(rows.Where(r => r.Type == "P").ToList()).Reasons));
        Assert.Contains("fuera del dinero", Assert.Single(Build(rows.Where(r => r.Strike is > 730 and < 748).ToList()).Reasons));
        Assert.Contains("menos de un día", Assert.Single(Build(rows, days: 0.2).Reasons));
        Assert.All(new[] { Build(new()), Build(rows, days: 0.2) }, v => { Assert.Equal(MarketImplied.Missing, v.Quality); Assert.Empty(v.Below); Assert.Null(v.Dispersion); });
    }

    [Fact]
    public void WiderQuotes_WidenTheBounds_AndClosedMarketIsDeclared()
    {
        var x = Skewed(Spot * 1.004); var tight = Build(Chain(x)); var wide = Build(Chain(x, half: p => Math.Max(0.05, p * 0.03)), open: false);
        Assert.All(tight.Below.Zip(wide.Below), p => Assert.True(p.Second.BoundHighPct - p.Second.BoundLowPct > p.First.BoundHighPct - p.First.BoundLowPct));
        Assert.Equal(MarketImplied.Doubtful, wide.Quality); Assert.Contains(wide.Reasons, r => r.Contains("mercado cerrado"));
    }

    [Fact]
    public void Period_SubtractsVariance_AndOnlyIsolatesOneEventInOneSession()
    {
        double f = Spot * 1.004;
        MarketImpliedView V(string label, double days, double total) => MarketImplied.Build(label, days, Spot, At, Chain(new[] { new Lognormal(1, f, total) }), Cuts, true);
        var a = V("2027-01-07", 10, 0.020); var b = V("2027-01-08", 11, Math.Sqrt(0.020 * 0.020 + 0.009 * 0.009)); var c = V("2027-01-22", 25, 0.034);
        TradeEvent E(string name, string date, string kind = "macro") => new(name, kind, date, null, 1, "x");
        var events = new[] { E("Empleo", "2027-01-08"), E("CPI", "2027-01-13"), E("Mercado cerrado", "2027-01-18", "feriado") };
        var one = MarketImplied.Period(a, b, events);
        Assert.Equal(1, one.Sessions); Assert.True(one.EventIsolated); Assert.InRange(one.PerSessionPct!.Value, 0.88, 0.92); Assert.True(one.LowPct < one.PerSessionPct && one.PerSessionPct < one.HighPct);
        var many = MarketImplied.Period(b, c, events);
        // Dos semanas con el feriado del 18/1: nueve ruedas.
        Assert.Equal(9, many.Sessions); Assert.False(many.EventIsolated); Assert.Equal(new[] { "CPI" }, many.Events); Assert.Contains("No se puede atribuir", many.Reads);
        var bad = MarketImplied.Period(c with { Expiration = "2027-01-07", Days = 10 }, b, events); Assert.Null(bad.PerSessionPct); Assert.Contains("se contradicen", bad.Reads);
    }

    [Fact]
    public void From_CountsTimeToTheNewYorkClose()
    {
        var chain = new TradeChain(new("2027-02-05", 39, null, null, null, null, null, null, null, null, null, null, null, null), Spot, new DateTime(2026, 12, 28, 21, 0, 0, DateTimeKind.Utc), Chain(Flat(0.13, Spot * 1.004)), null, null, null, new());
        var v = MarketImplied.From(chain, Cuts); Assert.Equal(39, v.Days); Assert.Contains(v.Reasons, r => r.Contains("mercado cerrado"));
        Assert.Equal(MarketImplied.Ok, MarketImplied.From(chain with { AsOf = At }, Cuts).Quality);
    }

    /// <summary>
    /// Deja medido un problema de una medida en uso (no lo corrige): con retornos normales y un straddle que vale exactamente la media del movimiento,
    /// <c>InsideShare</c> da cerca de 57,5 %. Un corte de 55 % para «vender» lo pasa un straddle sin ninguna prima.
    /// </summary>
    [Fact]
    public void FairStraddle_AlreadyCoversMoreThanTheSellingCut()
    {
        var shares = Enumerable.Range(0, 60).Select(seed =>
        {
            var random = new Random(seed); var spy = new double[800]; spy[0] = 100;
            for (int i = 1; i < spy.Length; i++) spy[i] = spy[i - 1] * Math.Exp(0.008 * Normal.InvCDF(0, 1, random.NextDouble() * 0.999998 + 1e-6));
            double fair = 0.798 * 0.008 * Math.Sqrt(TradeStateBuilder.SessionsIn(39)) * 100;
            return TradeStateBuilder.CompareMove(spy, spy.Length - 1, new("x", 39, null, null, null, fair, null, null, null, null, null, null, null, null))!.InsideShare!.Value;
        }).ToList();
        Assert.InRange(shares.Average(), 55.5, 60);
    }

    [Fact]
    public void TargetDate_IsInterpolatedInVariance_WithLimitsAndSplitEvents()
    {
        double f = Spot * 1.004; double[] near = { 725, 735, 745, 755 };
        MarketImpliedView V(string label, double days, double total) => MarketImplied.Build(label, days, Spot, At, Chain(new[] { new Lognormal(1, f, total) }), Cuts, true);
        TradeEvent E(string name, string date) => new(name, "macro", date, null, 1, "x");
        var events = new[] { E("CPI", "2027-01-13"), E("Fed", "2027-01-27"), E("Empleo", "2027-02-05"), E("Lejano", "2027-02-11") };
        var a = V("2027-01-08", 11, 0.020); var b = V("2027-01-22", 25, 0.034);
        // Cinco de las nueve ruedas del tramo.
        var v = MarketImplied.AtDate(a, b, "2027-01-15", "2027-02-05", events, near); double truth = Math.Sqrt(0.0004 + (0.034 * 0.034 - 0.0004) * 5 / 9);
        Assert.True(v.Interpolated); Assert.Null(v.Missing); Assert.Equal(0.56, v.Share); Assert.InRange(v.CentralDeviationUsd!.Value, f * truth - 0.1, f * truth + 0.1);
        Assert.True(v.DeviationLowUsd < v.CentralDeviationUsd && v.CentralDeviationUsd < v.DeviationHighUsd);
        Assert.All(v.Below, x => { double p = Below(new[] { new Lognormal(1, f, truth) }, x.Price) * 100; Assert.InRange(x.NeutralBelowPct!.Value, p - 0.7, p + 0.7); Assert.InRange(p, x.LowPct!.Value, x.HighPct!.Value); });
        Assert.Equal(new[] { "CPI (2027-01-13)" }, v.EventsBefore); Assert.Equal(new[] { "Fed (2027-01-27)", "Empleo (2027-02-05)" }, v.EventsAfter);
        Assert.NotNull(MarketImplied.AtDate(a, b, "2027-01-25", "2027-02-05", events, near).Missing); Assert.NotNull(MarketImplied.AtDate(a, b, "2027-01-15", "2027-01-12", events, near).Missing);
        Assert.Contains("se contradicen", MarketImplied.AtDate(a, V("2027-01-22", 25, 0.015), "2027-01-15", "2027-02-05", events, near).Missing);
    }

    /// <summary>La fuente no da la hora del balance: si sale después del cierre mueve la rueda siguiente, así que ninguna de las dos queda aislada (auditoría 1).</summary>
    [Fact]
    public void Balance_WithoutTime_IsNeverIsolated_AndCountsOnBothSides()
    {
        MarketImpliedView V(string label, double days, double total) => MarketImplied.Build(label, days, Spot, At, Chain(new[] { new Lognormal(1, Spot * 1.004, total) }), Cuts, true);
        var a = V("2027-01-27", 30, 0.034); var b = V("2027-01-28", 31, 0.0347); var c = V("2027-01-29", 32, 0.038);
        TradeEvent Apple(string? time) => new("Balance de Apple", "balance", "2027-01-28", time, 1, "x");
        foreach (var p in new[] { MarketImplied.Period(a, b, new[] { Apple(null) }), MarketImplied.Period(b, c, new[] { Apple(null) }) })
        {
            Assert.Equal(1, p.Sessions); Assert.NotNull(p.PerSessionPct); Assert.False(p.EventIsolated);
            Assert.Contains("sin hora", Assert.Single(p.Events)); Assert.Contains("balance sin hora", p.Reads);
        }
        Assert.True(MarketImplied.Period(a, b, new[] { Apple("08:00") }).EventIsolated); Assert.Empty(MarketImplied.Period(b, c, new[] { Apple("08:00") }).Events);
        // El mismo día objetivo: puede quedar antes o después; en un día anterior no hay duda.
        var same = MarketImplied.AtDate(a, c, "2027-01-28", "2027-02-05", new[] { Apple(null) }, Cuts);
        Assert.Contains("sin hora", Assert.Single(same.EventsBefore)); Assert.Contains("sin hora", Assert.Single(same.EventsAfter));
        var later = MarketImplied.AtDate(a, V("2027-02-05", 39, 0.042), "2027-02-01", "2027-02-05", new[] { Apple(null) }, Cuts);
        Assert.Equal(new[] { "Balance de Apple (2027-01-28)" }, later.EventsBefore); Assert.Empty(later.EventsAfter);
    }
}
