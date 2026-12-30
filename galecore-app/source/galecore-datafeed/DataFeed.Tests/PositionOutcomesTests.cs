using DataFeed.Application.App.Trade;
using Xunit;

namespace DataFeed.Tests;

public class PositionOutcomesTests
{
    private static PositionOutcomesView Build(ReviewPosition p, ReviewSnapshot? now, Dictionary<string, ReviewSmile>? smiles = null) { var at = now?.At ?? ReviewCases.PhotoAt; return PositionOutcomes.Build(p, now, PositionReview.Dates(p, at), at, smiles); }
    private static OutcomeRow Row(PositionOutcomesView v, string role, double shift, string regime) => v.Dates.Single(d => d.Role == role).Rows.Single(r => r.VolShift == shift && r.Regime == regime);
    private static double[] Nets(OutcomeRow r) => r.Cells.Select(c => c.NetUsd).ToArray();

    /// <summary>Números de docs/engineering/evidence/WS-0157/frentes-20261228/gestion/ref.py, escrita aparte en Python, con el crédito y la comisión de prueba.</summary>
    [Fact]
    public void Condor_MatchesThePythonReference()
    {
        var p = ReviewCases.Position(ReviewCases.Condor, 162); var photo = ReviewCases.Photo(); var state = ReviewPricing.Read(p.Legs, photo, new())!;
        Assert.InRange(state.Carry[0] * 100, 4.7190, 4.7194); foreach (var (x, i) in new[] { 17.509, 18.137, 10.979, 10.726 }.Select((x, i) => (x, i))) Assert.InRange(state.Iv[i] * 100, x - 0.001, x + 0.001);
        var g = ReviewPricing.Greeks(p.Legs, state); Assert.Equal((-3.55, 2.91, -16.82), (g.DeltaUsd, g.ThetaDayUsd, g.VegaPointUsd)); Assert.InRange(g.GammaUsd, -0.2284, -0.2282);
        var v = Build(p, photo);
        Assert.Equal(new double[] { -221, -48, 53, 102, 101, 70, -89, -264 }, Nets(Row(v, "salida_planificada", -3, "strike"))); Assert.Equal(new double[] { -198, -52, 27, 62, 52, 18, -102, -234 }, Nets(Row(v, "salida_planificada", 0, "strike")));
        Assert.Equal(new double[] { -288, -36, 49, 60, 39, -1, -148, -240 }, Nets(Row(v, "salida_planificada", 0, "distancia"))); Assert.Equal(new double[] { -225, -69, -35, -57, -89, -122, -198, -237 }, Nets(Row(v, "salida_planificada", 10, "distancia")));
        Assert.Equal(new PriceRange[] { new(null, 684.5), new(768, null) }, Row(v, "salida_planificada", 0, "strike").Stop); Assert.Equal(new PriceRange[] { new(null, 689.5), new(763.5, null) }, Row(v, "salida_planificada", 0, "distancia").Stop);
        Assert.Equal(new PriceRange[] { new(null, 684), new(756.5, null) }, Row(v, "hoy", 0, "distancia").Stop); Assert.Empty(Row(v, "salida_planificada", 0, "strike").Target); Assert.NotEmpty(Row(v, "salida_planificada", -3, "strike").Target);
        Assert.Equal(new double[] { -247, -87, -41, -171, -253 }, v.Gaps.Select(x => x.NetUsd)); Assert.Equal(new double[] { -267, -107, -61, -191, -273 }, v.Gaps.Select(x => x.WideNetUsd));
        Assert.Equal(52, v.TimeExitUnchangedUsd);
    }

    [Fact]
    public void Conditions_AreTheOnesTheEngineUses()
    {
        var (t, s) = PositionOutcomes.Conditions(ReviewCases.Position(ReviewCases.Condor, 162)); Assert.Equal((81d, -162d), (t!.GrossUsd, s!.GrossUsd)); Assert.Equal((75.74, -167.26), (t.NetUsd, s.NetUsd));
        (t, s) = PositionOutcomes.Conditions(ReviewCases.Position(ReviewCases.Condor, -200)); Assert.Equal((100d, -100d), (t!.GrossUsd, s!.GrossUsd));
        (t, s) = PositionOutcomes.Conditions(ReviewCases.Position(ReviewCases.Condor, 0)); Assert.Null(t); Assert.Null(s);
        (t, s) = PositionOutcomes.Conditions(ReviewCases.Position(ReviewCases.Condor, 162, rules: ReviewRules.None)); Assert.Null(t); Assert.Null(s);
        // La misma respuesta que el motor de Paper, a un centavo de cada lado de cada condición.
        var position = new DataFeed.Application.App.Runtime.Contracts.ShadowPosition { Status = "OPEN", EntryCredit = 1.62 };
        string? Engine(double debit) => DataFeed.Application.App.Runtime.ShadowFillSimulator.EvaluateExits(position, PaperCycle.ExitsFor(1.62), debit, 39);
        Assert.Equal("TAKE_PROFIT", Engine(0.81)); Assert.Null(Engine(0.82)); Assert.Null(Engine(3.23)); Assert.Equal("STOP_LOSS", Engine(3.24));
    }

    [Fact]
    public void AtExpiration_TheRangesAreTheContract()
    {
        // Sin fecha propia ni límite: la salida es el vencimiento y la respuesta se sabe a mano. Crédito 1,62: gana 81 entre 704,19 y 763,81.
        var p = ReviewCases.Position(ReviewCases.Condor, 162, rules: ReviewRules.Paper with { ExitDte = null });
        foreach (var regime in new[] { "strike", "distancia" })
        {
            var r = Row(Build(p, ReviewCases.Photo()), "salida_planificada", 0, regime);
            // La pata vendida que termina dentro del dinero se recompra cruzando 3 centavos.
            Assert.Equal(new PriceRange[] { new(704, 764) }, r.Target); Assert.Equal(new PriceRange[] { new(null, 702), new(766, null) }, r.Stop); Assert.Equal(157, r.Cells.Single(c => c.MovePct == 0).NetUsd);
        }
    }

    [Fact]
    public void Dates_ShowBothPlannedAndTheOneThatDoesNotRule()
    {
        var v = Build(ReviewCases.Position(ReviewCases.Condor, 162, null, "2027-01-08"), ReviewCases.Photo());
        Assert.Equal(new[] { "hoy", "mitad", "salida_planificada", "limite" }, v.Dates.Select(d => d.Role)); Assert.Equal("2027-01-08", v.Dates[2].Date); Assert.Equal("2027-01-15", v.Dates[3].Date);
        Assert.Equal("2027-01-04", v.Dates[1].Date);   // La mitad cae sábado.
        // Con la salida vencida sólo queda hoy.
        v = Build(ReviewCases.Position(ReviewCases.Condor, 162), ReviewCases.Photo(new DateTime(2027, 1, 20, 20, 0, 0, DateTimeKind.Utc))); Assert.Equal("hoy", Assert.Single(v.Dates).Role);
    }

    [Fact]
    public void Calendar_KeepsTheLongLegAliveAtTheExit()
    {
        var legs = new[] { ReviewCases.Leg("SELL", "CALL", 740), ReviewCases.Leg("BUY", "CALL", 740, "2027-03-19") }; var photo = ReviewCases.Model(legs, ReviewCases.PhotoAt, 740, _ => 0.13);
        double cost = ReviewPricing.MidValue(legs, photo); var v = Build(ReviewCases.Position(legs, -cost, rules: ReviewRules.Paper), photo);
        var r = Row(v, "salida_planificada", 0, "strike"); Assert.True(r.Cells.Single(c => c.MovePct == 0).NetUsd > r.Cells.Single(c => c.MovePct == -8).NetUsd); Assert.True(r.Cells.Single(c => c.MovePct == 0).NetUsd > r.Cells.Single(c => c.MovePct == 5).NetUsd);
        Assert.True(Nets(Row(v, "salida_planificada", 5, "strike"))[4] > Nets(r)[4]);   // Comprada en volatilidad.
    }

    [Fact]
    public void Smile_FromTheWholeChain_ChangesOnlyTheDistanceRegime()
    {
        var p = ReviewCases.Position(ReviewCases.Condor, 162); var plain = Build(p, ReviewCases.Photo());
        var v = Build(p, ReviewCases.Photo(), new() { [ReviewCases.Exp] = new(x => 0.13 - 0.10 * x, -0.5, 0.5, "cadena completa") });
        Assert.Equal(Nets(Row(plain, "salida_planificada", 0, "strike")), Nets(Row(v, "salida_planificada", 0, "strike"))); Assert.NotEqual(Nets(Row(plain, "salida_planificada", 0, "distancia")), Nets(Row(v, "salida_planificada", 0, "distancia")));
        // Hoy y sin movimiento, los dos supuestos dan lo mismo: cerrar ahora, salvo el redondeo.
        Assert.Equal(-17, Row(v, "hoy", 0, "strike").Cells.Single(c => c.MovePct == 0).NetUsd); Assert.Equal(-17, Row(v, "hoy", 0, "distancia").Cells.Single(c => c.MovePct == 0).NetUsd); Assert.Contains(v.Assumptions, a => a.Contains("cadena completa"));
    }

    [Fact]
    public void Signals_SeparateTouchConditionAndExecution_AndSayWhenTheSpreadFiresTheStop()
    {
        var photo = ReviewCases.Photo(); var wide = photo with { Quotes = photo.Quotes.Select(q => (ReviewQuote?)(q! with { Bid = Math.Max(0, q.Mid!.Value - 0.40), Ask = q.Mid + 0.40 })).ToList() };
        var s = Build(ReviewCases.Position(ReviewCases.Condor, 162), wide).Signals!;
        Assert.Contains(s.Underlying, x => x.Contains("Ninguna regla vigente mira un precio de SPY")); Assert.Contains(s.Structure, x => x.Contains("El stop se cumple ahora")); Assert.Contains(s.Structure, x => x.Contains("lo dispara la horquilla"));
        Assert.DoesNotContain(Build(ReviewCases.Position(ReviewCases.Condor, 162), photo).Signals!.Structure, x => x.Contains("horquilla"));
    }

    [Fact]
    public void Invalidation_OnlyHasAResultWhenItIsAboutSpy()
    {
        var p = ReviewCases.Position(ReviewCases.Condor, 162) with { Thesis = new("t", "texto", new ThesisCondition[] { new("a", "direccional", "SPY bajo 710", "spy", "<=", 710), new("b", "volatilidad", "curva invertida", "vol.larga", ">=", 1) }) };
        var v = Build(p, ReviewCases.Photo()); Assert.NotNull(v.Invalidations[0].NetNowUsd); Assert.NotNull(v.Invalidations[0].NetAtExitUsd); Assert.Null(v.Invalidations[1].NetNowUsd); Assert.NotNull(v.Invalidations[1].Missing);
    }

    [Fact]
    public void WithoutData_NothingIsInvented()
    {
        var photo = ReviewCases.Photo(); var v = Build(ReviewCases.Position(ReviewCases.Condor, 162), photo with { Spot = null }); Assert.Equal("sin_calcular", v.Quality); Assert.Empty(v.Dates); Assert.Contains(v.Missing, m => m.StartsWith("SPY"));
        Assert.Empty(Build(ReviewCases.Position(ReviewCases.Condor, 162), null).Dates); Assert.Empty(Build(ReviewCases.Position(ReviewCases.Condor, 162) with { Entry = new(null, null, null, false) }, photo).Dates);
        Assert.Contains(Build(ReviewCases.Position(ReviewCases.Condor, 162), photo with { MarketOpen = false }).Assumptions, a => a.Contains("mercado cerrado"));
    }

    // ── Estimación ──

    private static OutcomeFrequencies F(string m, double a, double b, double c, double? w = null) => new(m, 156, a, b, c, w);

    [Fact]
    public void Estimate_TodayIsNotPublished_AndSaysWhy()
    {
        var e = Build(ReviewCases.Position(ReviewCases.Condor, 162), ReviewCases.Photo()).Estimate; Assert.Equal("sin_estimacion", e.State); Assert.Empty(e.Ranges); Assert.Equal(3, e.Failures.Count); Assert.NotEmpty(e.Gaps);
        // Los números medidos, por la misma regla: fallan las tres.
        var study = OutcomeEstimates.Judge(new[] { (F("historia", 4, 19, 77, 7), F("simulación", 17, 27, 56)), (F("historia, volatilidad baja", 4, 21, 75, 12), F("simulación", 25, 30, 45)) }, F("simulación", 21, 33, 47));
        Assert.Equal("sin_estimacion", study.State); Assert.Contains(study.Failures, x => x.Contains("difieren 21")); Assert.Contains(study.Failures, x => x.Contains("±12")); Assert.Contains(study.Failures, x => x.Contains("durante la rueda cambia la respuesta 9"));
    }

    [Fact]
    public void Estimate_WhenItHolds_IsARangeAndNeverANumber()
    {
        var ok = new[] { (F("historia", 20, 25, 55, 6), F("simulación", 23, 27, 50)), (F("historia", 22, 24, 54, 9), F("simulación", 25, 26, 49)) };
        var e = OutcomeEstimates.Judge(ok, F("simulación", 25, 29, 46)); Assert.Equal("estimada", e.State); Assert.All(e.Ranges, r => Assert.True(r.HighPct - r.LowPct >= 15)); Assert.Equal(new OutcomeRange("objetivo", 10, 35), e.Ranges[0]);
        Assert.Equal("sin_estimacion", OutcomeEstimates.Judge(ok, null).State); Assert.Equal("sin_estimacion", OutcomeEstimates.Judge(ok[..1], F("simulación", 25, 29, 46)).State);
        Assert.Equal("sin_estimacion", OutcomeEstimates.Judge(new[] { ok[0], (F("historia", 22, 24, 54), ok[1].Item2) }, F("simulación", 25, 29, 46)).State);
    }
}
