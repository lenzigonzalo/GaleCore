using System.Text.Json;
using DataFeed.Application.App.Runtime.Contracts;
using DataFeed.Application.App.Trade;
using Xunit;

namespace DataFeed.Tests;

public class PositionAlternativesTests
{
    private static readonly ReviewSnapshot Photo = ReviewCases.Photo();
    private static List<AlternativeView> Build(ReviewPosition p, params ReviewChangeOrder[] x) => PositionReviewAlternatives.Build(p, Photo, PositionReview.Dates(p, Photo.At), Photo.At, x);
    private static ReviewPosition Condor => ReviewCases.Position(ReviewCases.Condor, 162);

    [Fact]
    public void HoldAndClose_AreOppositeSidesOfTheSameLine()
    {
        var v = Build(Condor); var hold = v[0]; var close = v[1];
        Assert.Equal(-17.26, close.RealizedUsd); Assert.Equal(12.60, close.CostUsd); Assert.Equal(-174, close.CashNowUsd); Assert.Equal(0, hold.CostUsd); Assert.Equal(174.00, hold.Best!.FromNowUsd); // 162 - 2,663238 - 2,60 contra cerrar ahora a -17,26.
        // Donde mantener deja de ganarle a cerrar, empieza cerrar.
        var range = Assert.Single(hold.BeatsClosing); Assert.Equal(new PriceRange[] { new(null, range.From), new(range.To, null) }, close.BeatsHolding);
        Assert.True(hold.BeatsClosingIfVolUp.Sum(r => r.To - r.From) < range.To - range.From);
        Assert.Contains(v, x => x.Kind == "reducir" && x.Missing != null);
    }

    [Fact]
    public void Reduce_HalvesTheRiskThatIsLeft_AndKeepsTheResultOfTheClosedHalf()
    {
        var legs = ReviewCases.Condor.Select(l => l with { Quantity = 2 }).ToArray(); var p = ReviewCases.Position(legs, 324) with { Entry = new(ReviewCases.EntryAt, 324, 5.3, true), AssumedExitFeeUsd = 5.3 };
        var x = PositionReviewAlternatives.ReduceOne(p)!; Assert.Equal("Reducir de 2 a 1", x.Name); var v = Build(p, x).Single(a => a.Kind == "reducir"); var hold = Build(p)[0];
        Assert.Equal(12.65, v.CostUsd); Assert.Equal(-174, v.CashNowUsd); Assert.InRange(v.Worst!.FromNowUsd!.Value - hold.Worst!.FromNowUsd!.Value / 2, -0.02, 0.02); Assert.InRange(v.Greeks!.VegaPointUsd - hold.Greeks!.VegaPointUsd / 2, -0.011, 0.011);
        Assert.Null(PositionReviewAlternatives.ReduceOne(ReviewCases.Position(new[] { ReviewCases.Leg("BUY", "CALL", 740), ReviewCases.Leg("SELL", "CALL", 750, q: 2), ReviewCases.Leg("BUY", "CALL", 760) }, -100)));
    }

    [Fact]
    public void MoveLeg_CountsBothTrades_AndChangesTheRisk()
    {
        // Subir la put comprada de 700 a 702 estrecha la vertical de puts. Se vende a 3,54 y se compra a 3,80.
        var v = Build(Condor, PositionReviewAlternatives.MoveLeg(Condor, 1, 702, new(3.74, 3.80))).Single(a => a.Kind == "mover_pata"); double fee = 2 * 2.663238 / 4;
        Assert.Equal(-26, v.CashNowUsd); Assert.Equal(Math.Round(2 + 3 + fee, 2), v.CostUsd); Assert.Equal(Math.Round(162 - 26 - 500 - 2.663238 - fee - 2.663238, 2), v.Worst!.TotalUsd); Assert.Contains(v.Notes, n => n.Contains("Paper no la opera"));
        // Bajarla a 695 cobra más y duplica el ancho: se avisa que pasa el límite.
        Assert.Contains(Build(Condor, PositionReviewAlternatives.MoveLeg(Condor, 1, 695, new(3.05, 3.10))).Last().Notes, n => n.Contains("límite vigente")); Assert.DoesNotContain(v.Notes, n => n.Contains("límite vigente"));
        Assert.Contains("ya hay una pata", Build(Condor, PositionReviewAlternatives.MoveLeg(Condor, 1, 705, new(3.74, 3.80))).Last().Missing); Assert.Contains("sin compra y venta", Build(Condor, PositionReviewAlternatives.MoveLeg(Condor, 1, 702, null)).Last().Missing);
        Assert.NotNull(Build(Condor, new ReviewChangeOrder("x", "reducir", "de más", new[] { (0, 3d) }, Array.Empty<(ReviewLeg, ReviewQuote?)>())).Last().Missing);
    }

    [Fact]
    public void Roll_IsNeverFree_EvenWhenItCollects()
    {
        var legs = ReviewCases.Condor.Select(l => l with { Expiration = "2027-03-19" }).ToArray(); var later = ReviewCases.Model(legs, Photo.At, 738.95, l => l.Type == "PUT" ? 0.18 : 0.12, 0.04);
        var x = PositionReviewAlternatives.RollTo(Condor, "2027-03-19", later.Quotes); var v = Build(Condor, x).Single(a => a.Kind == "rotar");
        Assert.True(v.CashNowUsd > 0); Assert.Equal(Math.Round(10 + 16 + 8 * 2.663238 / 4, 2), v.CostUsd); Assert.Contains(v.Notes, n => n.Contains("no la hace gratis"));
        // Rotar y cerrar en el acto deja lo mismo que cerrar, menos las vueltas: abrir y cerrar las patas nuevas.
        var (after, photo, _, _) = PositionReviewAlternatives.Apply(Condor, x, Photo, 0.65); double now = PositionReview.CloseNow(after, photo)!.Value;
        Assert.InRange(now - (PositionReview.CloseNow(Condor, Photo)!.Value - 32 - 8 * 0.65), -0.01, 0.01);
        Assert.Equal("2027-03-19", after.Legs[0].Expiration); Assert.Equal("2027-02-05", Condor.Legs[0].Expiration);
    }

    [Fact]
    public void Con_la_bolsa_cerrada_cada_alternativa_dice_que_no_son_precios_de_ahora()
    {
        var closed = Photo with { MarketOpen = false }; var list = PositionReviewAlternatives.Build(Condor, closed, PositionReview.Dates(Condor, Photo.At), Photo.At, Array.Empty<ReviewChangeOrder>()).Where(a => a.Missing == null).ToList();
        Assert.NotEmpty(list); Assert.All(list, a => Assert.Contains(a.Notes, n => n.Contains("mercado cerrado")));
    }

    [Fact]
    public void WithoutPrices_NothingIsCompared() => Assert.All(PositionReviewAlternatives.Build(Condor, Photo with { Spot = null }, PositionReview.Dates(Condor, Photo.At), Photo.At, Array.Empty<ReviewChangeOrder>()), a => { Assert.NotNull(a.Missing); Assert.Null(a.CostUsd); });

    // ── Cierre ──

    private static ReviewPosition Closed(double cash, string? reason, DateTime? at = null, ReviewThesis? thesis = null) => Condor with { Exit = new(at ?? new DateTime(2026, 12, 28, 15, 23, 50, DateTimeKind.Utc), cash, 2.659919, true), ExitReason = reason, Thesis = thesis };
    private static readonly ReviewThesis Good = new("la prima compensa", null, new ThesisCondition[] { new("a", "direccional", "SPY bajo 705", "spy", "<=", 705) });

    [Fact]
    public void Closing_KeepsDecisionAndResultApart()
    {
        var v = PositionReviewClosing.Build(Closed(-300, "STOP_LOSS", thesis: Good))!; Assert.Equal(("cumplido", "perdida"), (v.Process, v.Result));
        v = PositionReviewClosing.Build(Closed(-60, "TAKE_PROFIT", thesis: new("", "si cambia", Array.Empty<ThesisCondition>())))!; Assert.Equal(("no_cumplido", "ganancia"), (v.Process, v.Result)); Assert.Equal("era sólo texto", v.Plan.Single(c => c.Id == "invalidacion").Actual);
        // Pasó el stop y se cerró por otra cosa; o se salió después de la fecha.
        Assert.Equal("no_cumple", PositionReviewClosing.Build(Closed(-330, "MANUAL", thesis: Good))!.Plan.Single(c => c.Id == "stop").State);
        Assert.Equal("no_cumple", PositionReviewClosing.Build(Closed(-100, "TIME_EXIT", new DateTime(2027, 1, 20, 16, 0, 0, DateTimeKind.Utc), Good))!.Plan.Single(c => c.Id == "fecha").State);
        Assert.Equal("informativo", PositionReviewClosing.Build(Closed(-300, "STOP_LOSS", thesis: Good))!.Plan.Single(c => c.Id == "objetivo").State); Assert.Null(PositionReviewClosing.Build(Condor));
    }

    [Fact]
    public void Closing_TheTestCondor()
    {
        var v = PositionReviewClosing.Build(Closed(-186, "MANUAL", thesis: Good))!; Assert.Equal((-29.32, "perdida", "sin_evidencia"), (v.NetUsd!.Value, v.Result, v.Process)); Assert.Equal(-24, v.Attribution.UnattributedUsd);
        Assert.Contains(v.Missing, m => m.StartsWith("Foto de entrada")); Assert.Contains(v.Missing, m => m.StartsWith("Foto de salida")); Assert.Equal("sin_definir", v.Benchmark.Kind); Assert.Null(v.Benchmark.ResultUsd);
    }

    [Fact]
    public void Benchmark_IsTheOneTheMethodologyDefines()
    {
        var p = Closed(-120, "TIME_EXIT", new DateTime(2027, 1, 14, 15, 10, 30, DateTimeKind.Utc)); var x = PositionReviewAttribution.Build(p, null);
        // Pérdida máxima 343,26 durante 17 días al 4 %.
        var cash = PositionReviewClosing.Benchmark(p with { Benchmark = new("efectivo", 4) }, x); Assert.Equal(0.64, cash.ResultUsd); Assert.Equal(Math.Round(x.NetUsd!.Value - 0.64, 2), cash.DifferenceUsd);
        Assert.NotNull(PositionReviewClosing.Benchmark(p with { Benchmark = new("spy_mismo_delta") }, x).Missing);
        var spy = PositionReviewClosing.Benchmark(p with { EntryPhoto = Photo, ExitPhoto = Photo with { At = p.Exit!.At!.Value, Spot = 748.95 }, Benchmark = new("spy_mismo_delta") }, x); Assert.InRange(spy.ResultUsd!.Value, -35.6, -35.4);
        Assert.Equal(12, PositionReviewClosing.Benchmark(p with { Benchmark = new("otra", null, 12, "Índice de venta de puts") }, x).ResultUsd);
    }

    // ── Adaptador de Paper ──

    private static PaperPosition Paper(bool closed) => new(new ShadowPosition
    {
        PositionId = "p1", Status = closed ? "CLOSED" : "OPEN", EntryCredit = 1.62, EntryAt = ReviewCases.EntryAt.AddSeconds(30), ExitDebit = closed ? 1.86 : null, ExitAt = closed ? new DateTime(2026, 12, 28, 15, 23, 50, DateTimeKind.Utc) : null, ExitReason = closed ? "MANUAL" : null,
        Legs = ReviewCases.Condor.Select(l => new ShadowLeg { Side = l.Side, Type = l.Type, Strike = l.Strike!.Value, Expiration = l.Expiration, Quantity = 1 }).ToList(),
    }, new PaperThesis("trader", "iron_condor", 0.2, 5, "la prima compensa", new(), new(), "si SPY sale del rango") { ExitOn = "2027-01-12" }, "ibkr-paper", "GCT-A", new(), new()) { Entry = Execution("GCT-A", 2.663238, ReviewCases.EntryAt), Exit = closed ? Execution("GCT-B", 2.659919, new(2026, 12, 28, 15, 23, 50, DateTimeKind.Utc)) : null };

    private static PaperExecution Execution(string reference, double fee, DateTime at) => new(reference, at.AddSeconds(-2), 1.62)
    {
        Fills = new[] { ("P00705000", "SELL", 4.71, 4.93), ("P00700000", "BUY", 4.12, 4.21), ("C00763000", "SELL", 3.34, 3.36), ("C00768000", "BUY", 2.31, 2.22) }.Select((x, i) => new PaperFill($"{reference}{i}", "SPY   270205" + x.Item1, x.Item2, reference == "GCT-A" ? x.Item3 : x.Item4, 1, at, fee / 4, "USD")).ToList(),
    };

    /// <summary>Un renglón con la forma del contrato v2 publicado en trading.md.</summary>
    private static string Line(string moment, string? kind, DateTime at, string? position, string? reference, double shift = 0, bool pairs = true) => JsonSerializer.Serialize(new
    {
        v = 2, at, moment, kind, positionId = position, orderRef = reference, expiration = ReviewCases.Exp, spot = 738.95 + shift, readAt = at, source = "tastytrade/dxlink",
        legs = ReviewCases.Condor.Select((l, i) => new { side = l.Side, type = l.Type, strike = l.Strike, expiration = l.Expiration, bid = Photo.Quotes[i]!.Bid + shift / 100, ask = Photo.Quotes[i]!.Ask + shift / 100, iv = 0.15, quotedAt = at }),
        pairs = pairs ? ReviewCases.Condor.Select((l, i) => new { type = l.Type == "PUT" ? "CALL" : "PUT", strike = l.Strike, expiration = l.Expiration, bid = Photo.Quotes[i]!.PairBid, ask = Photo.Quotes[i]!.PairAsk }) : null,
    });

    /// <summary>La posición abierta tiene un solo «cerrar ahora»: el que valuó el libro. La foto de los escenarios es de otra hora y daría otra cifra.</summary>
    [Fact]
    public void Hold_StartsFromTheBookValuation()
    {
        var held = Paper(false); held = held with { Position = held.Position with { UnrealizedPnl = -10, LastValuedAt = ScenarioCases.At.AddMinutes(-4) } };
        ScenarioHold Hold(PaperPosition p) => Scenarios.Build(ScenarioCases.Market(), new[] { new ScenarioCase("p1", "Abierta", PositionReviewAdapter.FromPaper(p, Array.Empty<string>()).Position, true, new()) }).Cases[0].Hold!;
        var h = Hold(held); Assert.Equal(-10, h.CloseNowNetUsd); Assert.Equal(h.MaxGain.TotalUsd + 10, h.MaxGain.FromNowUsd); Assert.Equal(h.MaxLoss.TotalUsd + 10, h.MaxLoss.FromNowUsd); Assert.Contains("−10 USD", h.Reads);
        // Con una pata sin precio, lo último que valuó el libro ya no es de ahora: queda la foto.
        Assert.NotEqual(-10, Hold(held with { Position = held.Position with { ValuationProblems = new() { "700P sin precio" } } }).CloseNowNetUsd);
    }

    [Fact]
    public void Adapter_JoinsExecutionsAndPhotos()
    {
        var a = ReviewCases.EntryAt; var b = new DateTime(2026, 12, 28, 15, 23, 50, DateTimeKind.Utc);
        var lines = new[] { Line("enviar", "open", a.AddSeconds(-20), null, "GCT-A"), Line("abrir", null, a.AddSeconds(40), "p1", "GCT-A", 1), Line("seguimiento", null, a.AddMinutes(5), "p1", null, 2), "{\"positionId\":\"p1\",roto", Line("cerrar", "close", b.AddSeconds(-3), "p1", "GCT-B", 3), Line("abrir", null, a, "otra", "GCT-Z", 9) };
        var (p, notes) = PositionReviewAdapter.FromPaper(Paper(true), lines);
        Assert.Equal((162d, -186d), (p.Entry.CashUsd!.Value, p.Exit!.CashUsd!.Value)); Assert.Equal(738.95, p.EntryPhoto!.Spot); Assert.Equal(741.95, p.ExitPhoto!.Spot); Assert.Equal(740.95, Assert.Single(p.Path).Spot); Assert.Equal(41.49, p.EntryPhoto.Quotes[0]!.PairBid);
        Assert.Equal("2027-01-12", p.ChosenExit); Assert.Contains(notes, n => n.Contains("no se pueden leer"));
        var v = PositionReviewClosing.Build(p)!; Assert.Equal(("completa", -29.32), (v.Attribution.State, v.NetUsd!.Value)); Assert.Equal(-29.32, Math.Round(v.Attribution.Parts.Sum(x => x.Usd) + v.Attribution.ResidualUsd!.Value, 2)); Assert.Equal(2, v.Attribution.Segments);
    }

    [Theory]
    [InlineData("STOP_LOSS", -500, "Stop")]      // cerró peor que el stop: la diferencia se dice, sin repartirla
    [InlineData("MANUAL", -500, "Stop")]         // a mano, pero perdió más que el stop
    [InlineData("TAKE_PROFIT", -60, "Objetivo")]
    public void Closing_SaysPlannedAgainstFinal(string reason, double cash, string rule)
    {
        var p = Closed(cash, reason); var g = PositionReviewClosing.Build(p)!.Gap!; var (target, stop) = PositionOutcomes.Conditions(p);
        Assert.Equal((rule, (rule == "Stop" ? stop : target)!.NetUsd), (g.Rule, g.ExpectedUsd!.Value)); Assert.Equal(Math.Round(g.FinalUsd!.Value - g.ExpectedUsd.Value, 2), g.DifferenceUsd); Assert.Null(g.Missing);
        Assert.Equal((null, "El plan no fijaba un importe para este cierre."), (PositionReviewClosing.Build(Closed(-160, "TIME_EXIT"))!.Gap!.ExpectedUsd, PositionReviewClosing.Build(Closed(-160, "TIME_EXIT"))!.Gap!.Missing));
    }

    [Fact]
    public void Closing_ShowsTheSequenceThatWasSaved_AndSaysWhatIsMissing()
    {
        var b = new DateTime(2026, 12, 28, 15, 23, 50, DateTimeKind.Utc); var p = Paper(true); p = p with { Position = p.Position with { ExitReason = "STOP_LOSS", RealizedPnl = -29.32 } };
        string Row(string moment, string? reason, DateTime at, double market, double? limit) => JsonSerializer.Serialize(new { v = 2, at, moment, kind = "close", positionId = "p1", reason, netAtMarket = market, limit });
        var (steps, missing) = PositionReviewAdapter.Sequence(p, new[] { Row("seguimiento", null, b.AddMinutes(-9), -1.70, null), Row("evaluar salida", "STOP_LOSS", b.AddMinutes(-4), -1.80, null), Row("evaluar salida", "STOP_LOSS", b.AddMinutes(-3), -1.90, null), Row("preparar cierre", "STOP_LOSS", b.AddMinutes(-3), -1.83, -1.83), "roto" });
        Assert.Equal(new[] { "GaleCore vio la regla cumplida", "Cierre preparado", "Orden enviada, a su límite", "Ejecutada" }, steps.Select(x => x.Name)); Assert.Equal(new[] { -23.32, -26.32 }, steps.Take(2).Select(x => x.NetUsd!.Value)); Assert.Equal(-29.32, steps[^1].NetUsd);
        Assert.Equal(steps.OrderBy(x => x.At), steps); Assert.Contains(missing, x => x.Contains("no se guarda"));
        (steps, missing) = PositionReviewAdapter.Sequence(p, Array.Empty<string>()); Assert.Equal(2, steps.Count); Assert.Equal(2, missing.Count(x => x.Contains("no quedó guardado")));
    }

    [Fact]
    public void Adapter_WithoutEvidence_KeepsTheTestCondor()
    {
        var (p, _) = PositionReviewAdapter.FromPaper(Paper(true), Array.Empty<string>()); var x = PositionReviewAttribution.Build(p, null);
        Assert.Equal((-29.32, 5.32, -24d, true), (x.NetUsd!.Value, x.FeesUsd, x.UnattributedUsd!.Value, x.Final));
        // Una foto de una hora después no es la de la ejecución.
        Assert.Null(PositionReviewAdapter.FromPaper(Paper(false), new[] { Line("abrir", null, ReviewCases.EntryAt.AddHours(1), "p1", "GCT-A") }).Position.EntryPhoto);
        Assert.Equal(PaperExitPlan.For(ReviewCases.Exp, "2027-01-12").Effective, PositionReview.Dates(PositionReviewAdapter.FromPaper(Paper(false), Array.Empty<string>()).Position, Photo.At).Planned);
    }

    [Fact]
    public void Adapter_ReadsArchivedEvidenceWhileItIsBeingWritten()
    {
        var dir = Directory.CreateTempSubdirectory("review").FullName;
        try
        {
            File.WriteAllText(Path.Combine(dir, "evidence-20261228160000.jsonl"), Line("enviar", "open", ReviewCases.EntryAt, null, "GCT-A") + "\n" + Line("abrir", null, ReviewCases.EntryAt, "otra", null) + "\n");
            using var writer = new FileStream(Path.Combine(dir, "evidence.jsonl"), FileMode.Create, FileAccess.Write, FileShare.Read); writer.Write(System.Text.Encoding.UTF8.GetBytes(Line("seguimiento", null, ReviewCases.EntryAt.AddDays(1), "p1", null) + "\n")); writer.Flush();
            Assert.Equal(2, PositionReviewAdapter.Evidence(dir, Paper(false)).Lines.Count);
        }
        finally { Directory.Delete(dir, true); }
    }
}
