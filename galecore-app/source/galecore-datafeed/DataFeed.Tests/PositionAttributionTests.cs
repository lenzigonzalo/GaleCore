using DataFeed.Application.App.Trade;
using Xunit;

namespace DataFeed.Tests;

public class PositionAttributionTests
{
    private static readonly DateTime Exit = new(2026, 12, 28, 15, 23, 50, DateTimeKind.Utc);
    private static double Iv(ReviewLeg l) => l.Type == "PUT" ? 0.175 : 0.115;
    private static double Usd(AttributionView v, string id) => v.Parts.Single(p => p.Id == id).Usd;
    private static ReviewPosition Traded(ReviewSnapshot? a, ReviewSnapshot? b, double cashIn, double cashOut, ReviewLeg[]? legs = null) =>
        ReviewCases.Position(legs ?? ReviewCases.Condor, cashIn, a) with { Entry = new(a?.At, cashIn, 2.663238, true), Exit = new(b?.At, cashOut, 2.659919, true), ExitPhoto = b };

    /// <summary>Condor de prueba (importes inventados): se conocen las ejecuciones y nada más. −29,32 es el neto; 5,32 son comisiones y los otros 24 no se pueden repartir.</summary>
    [Fact]
    public void TestCondor_WithoutPhotos_SaysWhatCannotBeConcluded()
    {
        var v = PositionReviewAttribution.Build(ReviewCases.Position(ReviewCases.Condor, 162) with { Exit = new(Exit, -186, 2.659919, true) }, null);
        Assert.Equal(("sin_atribuir", true), (v.State, v.Final)); Assert.Equal((-24d, 5.32, -29.32), (v.GrossUsd!.Value, v.FeesUsd, v.NetUsd!.Value)); Assert.Equal(-24, v.UnattributedUsd); Assert.Equal(-5.32, Assert.Single(v.Parts).Usd);
        Assert.Null(v.ResidualUsd); Assert.Null(v.QuoteUncertaintyUsd); Assert.Contains(v.CannotConclude, x => x.Contains("volatilidad")); Assert.Contains(v.CannotConclude, x => x.Contains("al entrar")); Assert.Contains(v.CannotConclude, x => x.Contains("al salir"));
    }

    [Fact]
    public void WithOnlyOnePhoto_ThatExecutionIsKnownAndTheRestIsNot()
    {
        var photo = ReviewCases.Model(ReviewCases.Condor, ReviewCases.EntryAt, 738, Iv); double mid = -ReviewPricing.MidValue(ReviewCases.Condor, photo);
        var v = PositionReviewAttribution.Build(Traded(photo, null, Math.Round(mid - 11, 2), -186) with { Exit = new(Exit, -186, 2.659919, true) }, null);
        Assert.Equal("parcial", v.State); Assert.InRange(Usd(v, "ejecucion_entrada"), -11.01, -10.99); Assert.Equal(v.NetUsd!.Value, Math.Round(v.Parts.Sum(p => p.Usd) + v.UnattributedUsd!.Value, 2)); Assert.DoesNotContain(v.Parts, p => p.Id == "tiempo");
    }

    /// <summary>Números de ref.py: segunda foto inventada, SPY cae y la volatilidad sube.</summary>
    [Fact]
    public void MatchesThePythonReference_AndAddsUpToTheCent()
    {
        var later = new ReviewSnapshot(new(2027, 1, 8, 20, 0, 0, DateTimeKind.Utc), 722.40, new ReviewQuote?[] { new(6.46, 6.54, null, null, 27.70, 28.10), new(5.24, 5.31, null, null, 31.40, 31.90), new(0.52, 0.56, null, null, 38.60, 39.40), new(0.33, 0.36, null, null, 43.40, 44.20) }, "prueba");
        var v = PositionReviewAttribution.Build(ReviewCases.Position(ReviewCases.Condor, 162, ReviewCases.Photo()), later);
        Assert.Equal(("completa", false, false), (v.State, v.Closed, v.Final)); Assert.Equal(3.74, v.NetUsd); Assert.Equal(3.74, Math.Round(v.Parts.Sum(p => p.Usd) + v.ResidualUsd!.Value, 2)); Assert.InRange(Math.Abs(v.ResidualUsd.Value), 0, 0.03);
        Near(58.70, "direccion"); Near(11.88 - 58.70, "curvatura"); Near(31.03, "tiempo"); Near(-9.47, "volatilidad"); Near(-9.77, "curva"); Near(-1.68, "financiacion"); Near(-2, "ejecucion_entrada"); Near(-11, "ejecucion_salida"); Near(-5.26, "comisiones");
        void Near(double x, string id) => Assert.InRange(Usd(v, id), x - 0.011, x + 0.011);
        var t = v.Parts.Single(p => p.Id == "tiempo"); Assert.InRange(t.LowUsd!.Value, 22.77, 22.79); Assert.InRange(t.HighUsd!.Value, 39.59, 39.61); Assert.Equal(21, v.QuoteUncertaintyUsd);
        Assert.Contains(v.Assumptions, x => x.Contains("minutos de la ejecución"));
    }

    [Theory]
    [InlineData("tiempo", 10, 0, 0)]
    [InlineData("volatilidad", 0, 0, 0.03)]
    [InlineData("curvatura", 0, 12, 0)]
    public void WhenOneThingChanges_OnlyThatOneMoves(string id, int days, double spot, double iv)
    {
        var a = ReviewCases.Model(ReviewCases.Condor, ReviewCases.EntryAt, 738, Iv, 0); var b = ReviewCases.Model(ReviewCases.Condor, ReviewCases.EntryAt.AddDays(days), 738 + spot, l => Iv(l) + iv, 0);
        double cashIn = -ReviewPricing.MidValue(ReviewCases.Condor, a), cashOut = ReviewPricing.MidValue(ReviewCases.Condor, b); var v = PositionReviewAttribution.Build(Traded(a, b, cashIn, cashOut), null);
        var mine = id == "curvatura" ? new[] { "direccion", "curvatura" } : new[] { id };
        Assert.All(v.Parts.Where(p => p.Id != "comisiones" && !mine.Contains(p.Id)), p => Assert.InRange(p.Usd, -0.011, 0.011)); Assert.InRange(mine.Sum(m => Usd(v, m)) - (cashIn + cashOut), -0.021, 0.021);
        Assert.InRange(v.Parts.Single(p => p.Id == mine[^1]).HighUsd!.Value - v.Parts.Single(p => p.Id == mine[^1]).LowUsd!.Value, -0.001, 0.021);
    }

    [Fact]
    public void AnyPosition_AddsUpToTheCent_InTwoPhotosOrInMany()
    {
        var r = new Random(7);
        for (int n = 0; n < 60; n++)
        {
            ReviewLeg O() => ReviewCases.Leg(r.Next(2) == 0 ? "BUY" : "SELL", r.Next(2) == 0 ? "PUT" : "CALL", 700 + 5 * r.Next(17), r.Next(3) == 0 ? "2027-03-19" : ReviewCases.Exp, 1 + r.Next(3));
            var legs = Enumerable.Range(0, 1 + r.Next(4)).Select(_ => O()).ToList(); if (r.Next(4) == 0) legs.Add(new("BUY", 100, 1, "STOCK", null, null)); var l = legs.ToArray();
            ReviewSnapshot P(int day) { double s = 720 + 40 * r.NextDouble(), v = 0.11 + 0.1 * r.NextDouble(); return ReviewCases.Model(l, ReviewCases.EntryAt.AddDays(day), s, x => v + (x.Type == "PUT" ? 0.03 : 0), 0.03, 0.02 + 0.04 * r.NextDouble()); }
            var a = P(0); var b = P(20); var p = Traded(a, b, Math.Round(r.NextDouble() * 4000 - 2000, 2), Math.Round(r.NextDouble() * 4000 - 2000, 2), l) with { Path = new[] { P(5), P(12) } };
            foreach (var x in new[] { p, p with { Path = Array.Empty<ReviewSnapshot>() } })
            {
                var v = PositionReviewAttribution.Build(x, null); Assert.Equal("completa", v.State); Assert.Equal(x.Path.Count + 1, v.Segments);
                Assert.Equal(Math.Round(x.Entry.CashUsd!.Value + x.Exit!.CashUsd!.Value - 5.323157, 2), v.NetUsd!.Value, 2); Assert.Equal(v.NetUsd.Value, v.Parts.Sum(q => q.Usd) + v.ResidualUsd!.Value, 2); Assert.InRange(Math.Abs(v.ResidualUsd.Value), 0, 0.05);
            }
        }
    }

    [Fact]
    public void AtExpiration_ThereIsNoVolatilityEffectToInvent()
    {
        var legs = new[] { ReviewCases.Leg("SELL", "PUT", 705), ReviewCases.Leg("BUY", "PUT", 700) }; var a = ReviewCases.Model(legs, ReviewCases.EntryAt, 738, Iv);
        var end = new ReviewSnapshot(ReviewPricing.CloseOf(new(2027, 2, 5)), 702, new ReviewQuote?[] { new(3, 3), new(0, 0.0001) }, "liquidación");
        var v = PositionReviewAttribution.Build(Traded(a, end, 50, -300, legs), null); Assert.Equal("completa", v.State); Assert.Equal((0d, 0d), (Usd(v, "volatilidad"), Usd(v, "curva")));
    }

    [Fact]
    public void AStaleOrMissingPhoto_IsNotUsedAsIfItWereGood()
    {
        var photo = ReviewCases.Photo(); var v = PositionReviewAttribution.Build(ReviewCases.Position(ReviewCases.Condor, 162, photo with { Spot = null }), photo);
        Assert.Equal("parcial", v.State); Assert.Contains(v.CannotConclude, x => x.StartsWith("Entrada, SPY")); Assert.Equal(-17.26, v.NetUsd);
        v = PositionReviewAttribution.Build(ReviewCases.Position(ReviewCases.Condor, 162, photo), null); Assert.Null(v.NetUsd); Assert.Contains(v.CannotConclude, x => x.Contains("No hay precios vigentes"));
    }
}
