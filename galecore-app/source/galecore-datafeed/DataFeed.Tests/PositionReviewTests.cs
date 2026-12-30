using DataFeed.Application.App.Trade;
using Xunit;

namespace DataFeed.Tests;

/// <summary>Posiciones sintéticas (ejecuciones, comisiones y horas inventadas) y el mercado del 28/12/2026 a las 17:27 (cadena de SPY al 5/2/2027) para los casos comunes de la revisión.</summary>
internal static class ReviewCases
{
    public const string Exp = "2027-02-05";
    public static readonly DateTime EntryAt = new(2026, 12, 28, 15, 10, 30, DateTimeKind.Utc), PhotoAt = new(2026, 12, 28, 20, 27, 0, DateTimeKind.Utc);
    public static ReviewLeg Leg(string side, string type, double k, string exp = Exp, double q = 1) => new(side, q, 100, type, k, exp);
    public static readonly ReviewLeg[] Condor = { Leg("SELL", "PUT", 705), Leg("BUY", "PUT", 700), Leg("SELL", "CALL", 763), Leg("BUY", "CALL", 768) };

    /// <summary>Las puntas reales de esa cadena, con el par de cada strike.</summary>
    public static ReviewSnapshot Photo(DateTime? at = null) => new(at ?? PhotoAt, 738.95, new ReviewQuote?[]
    {
        new(4.04, 4.10, 0.1644, (at ?? PhotoAt).AddSeconds(-5), 41.49, 41.86), new(3.54, 3.58, 0.1710, (at ?? PhotoAt).AddSeconds(-5), 45.95, 47.47), new(3.49, 3.55, 0.1212, (at ?? PhotoAt).AddSeconds(-5), 23.44, 24.99), new(2.37, 2.41, 0.1174, (at ?? PhotoAt).AddSeconds(-5), 27.67, 30.52),
    }, "prueba");

    /// <summary>Foto que sale del modelo: volatilidad y financiación conocidas, con media horquilla <paramref name="half"/>.</summary>
    public static ReviewSnapshot Model(ReviewLeg[] legs, DateTime at, double spot, Func<ReviewLeg, double> iv, double half = 0.02, double carry = 0.037, bool pairs = true) => new(at, spot, legs.Select(l =>
    {
        double m = ReviewPricing.Unit(l, spot, at, iv(l), carry), other = l.IsStock ? 0 : ReviewPricing.Unit(l with { Type = l.Type == "PUT" ? "CALL" : "PUT" }, spot, at, iv(l), carry);
        return (ReviewQuote?)new ReviewQuote(m - half, m + half, null, at, pairs && !l.IsStock ? other - half : null, pairs && !l.IsStock ? other + half : null);
    }).ToList(), "modelo");

    public static ReviewPosition Position(ReviewLeg[] legs, double cash, ReviewSnapshot? photo = null, string? chosen = null, ReviewRules? rules = null) => new()
    {
        Id = "p1", World = "ibkr-paper", Legs = legs, Entry = new(EntryAt, cash, 2.663238, true), AssumedExitFeeUsd = 2.60, ChosenExit = chosen, Rules = rules ?? ReviewRules.Paper, EntryPhoto = photo,
    };

    public static readonly TradeEvent[] Events =
    {
        new("Empleo", "macro", "2027-01-08", "08:30", 11, "BLS"), new("Inflación (CPI)", "macro", "2027-01-15", "08:30", 18, "BLS"), new("Decisión de la Fed", "fed", "2027-01-27", "14:00", 30, "Reserva Federal"),
        new("Balance de Apple", "balance", "2027-01-28", null, 31, "Tastytrade"), new("Empleo", "macro", "2027-02-05", "08:30", 39, "BLS"), new("Inflación (CPI)", "macro", "2027-02-10", "08:30", 44, "BLS"),
        new("Vencimiento mensual", "vencimiento", "2027-01-15", null, 18, "calendario"),
    };
}

public class PositionReviewTests
{
    private static readonly Dictionary<string, ReviewReading> NoReadings = new();
    private static PositionReviewView Build(ReviewPosition p, ReviewSnapshot? now, DateTime? at = null, Dictionary<string, ReviewReading>? readings = null) =>
        PositionReview.Build(p, now, ReviewCases.Events, Array.Empty<string>(), readings ?? NoReadings, at ?? now?.At ?? ReviewCases.PhotoAt);
    private static ReviewDates Dates(string? chosen, ReviewRules rules, params ReviewLeg[] legs) => PositionReview.Dates(ReviewCases.Position(legs.Length == 0 ? ReviewCases.Condor : legs, 162, null, chosen, rules), ReviewCases.PhotoAt);

    [Fact]
    public void Dates_TheFirstOneRules_AndTheReasonSaysWhich()
    {
        var d = Dates("2027-01-12", ReviewRules.Paper);
        Assert.Equal(("2027-01-12", "2027-01-15", "2027-01-12", "2027-02-05"), (d.Chosen, d.MethodLimit, d.Planned, d.FirstExpiration)); Assert.Contains("elegiste", d.PlannedReason); Assert.Null(d.ExecutedAt);
        d = Dates("2027-01-29", ReviewRules.Paper); Assert.Equal("2027-01-15", d.Planned); Assert.Contains("límite de la metodología", d.PlannedReason);
        d = Dates(null, ReviewRules.Paper); Assert.Equal("2027-01-15", d.Planned);
    }

    [Fact]
    public void Dates_TwentyOneDaysIsNotUniversal()
    {
        var d = Dates("2027-01-29", ReviewRules.None); Assert.Null(d.MethodLimit); Assert.Equal("2027-01-29", d.Planned);
        d = Dates(null, ReviewRules.None); Assert.Equal("2027-02-05", d.Planned); Assert.Contains("vencimiento", d.PlannedReason);
    }

    [Fact]
    public void Dates_AHolidayMovesTheSessionForward_AndTheCalendarUsesTheNearestLeg()
    {
        // Lunes 18/1/2027: feriado. El motor recién puede actuar el martes.
        var d = Dates("2027-01-18", ReviewRules.None); Assert.Equal(("2027-01-18", "2027-01-19"), (d.Planned, d.PlannedSession));
        d = Dates(null, ReviewRules.Paper, ReviewCases.Leg("SELL", "CALL", 750), ReviewCases.Leg("BUY", "CALL", 750, "2027-03-19"));
        Assert.Equal(("2027-01-15", "2027-02-05", "2027-03-19"), (d.Planned, d.FirstExpiration, d.LastExpiration));
    }

    [Fact]
    public void Events_SplitAtTheExit_AndDoNotMoveIt()
    {
        var v = Build(ReviewCases.Position(ReviewCases.Condor, 162), ReviewCases.Photo());
        Assert.Equal(new[] { "2027-01-08", "2027-01-15" }, v.Events.Crossed.Select(e => e.Date)); Assert.Equal(new[] { "2027-01-27", "2027-01-28", "2027-02-05" }, v.Events.AfterExit.Select(e => e.Date));
        Assert.Contains("día de salida", v.Events.Crossed[1].Note); Assert.Empty(v.Events.Passed); Assert.Equal("2027-01-15", v.Dates.Planned);
        // Con la salida el día de la Fed, se atraviesa; si ya pasó, figura como pasado.
        v = Build(ReviewCases.Position(ReviewCases.Condor, 162, null, "2027-01-27", ReviewRules.None), null, new DateTime(2027, 1, 8, 13, 31, 0, DateTimeKind.Utc));
        Assert.Equal("2027-01-08", Assert.Single(v.Events.Passed).Date); Assert.Equal("2027-01-27", v.Events.Crossed[^1].Date);
    }

    [Fact]
    public void Changes_ReadTheVolatilityFromThePrice_NotFromTheProvider()
    {
        double Iv(ReviewLeg l) => l.Type == "PUT" ? 0.16 : 0.12; var later = ReviewCases.EntryAt.AddDays(7);
        var p = ReviewCases.Position(ReviewCases.Condor, 162, ReviewCases.Model(ReviewCases.Condor, ReviewCases.EntryAt, 738, Iv));
        var v = Build(p, ReviewCases.Model(ReviewCases.Condor, later, 745, l => Iv(l) + 0.02));
        ReviewChange C(string id) => v.Changes.Single(c => c.Id == id);
        Assert.Equal((738d, 745d, 7d), (C("spy").Entry!.Value, C("spy").Now!.Value, C("spy").Change!.Value)); Assert.Equal(-7, C("dias_salida").Change);
        Assert.InRange(C("iv_0").Entry!.Value, 15.99, 16.01); Assert.InRange(C("iv_3").Change!.Value, 1.99, 2.01); Assert.Equal(8, C("cruce").Now); Assert.All(v.Changes, c => Assert.Null(c.Missing));
    }

    [Fact]
    public void Changes_WithoutTheEntryPhoto_SayWhatIsMissing()
    {
        var v = Build(ReviewCases.Position(ReviewCases.Condor, 162), ReviewCases.Photo());
        Assert.Equal("sin_lectura", v.EntryQuality.State); Assert.Null(v.EntryGreeks); Assert.NotNull(v.NowGreeks);
        Assert.All(v.Changes.Where(c => c.Id is not ("dias_salida" or "dias_vencimiento")), c => { Assert.Null(c.Change); Assert.Contains("entrada", c.Missing); });
    }

    [Fact]
    public void Proyeccion_del_condor_descuenta_ida_y_vuelta()
    {
        var (best, worst) = PositionReview.Bounds(ReviewCases.Condor, 145, 2.64, 2.64, -31.28);
        Assert.Equal(139.72, best.TotalUsd);
        Assert.Equal(171, best.FromNowUsd);
        Assert.Equal(-329, worst.FromNowUsd);
    }

    [Fact]
    public void Risk_IsMeasuredAgainstClosingNow()
    {
        var r = Build(ReviewCases.Position(ReviewCases.Condor, 162), ReviewCases.Photo()).Risk;
        // Cerrar: −4,10 +3,54 −3,55 +2,37 = −1,74 por acción. 162 − 174 − 2,663238 − 2,60.
        Assert.Equal(-17.26, r.CloseNowNetUsd); Assert.Equal(10, r.CrossUsd); Assert.Equal(-7.26, r.MidNetUsd);
        Assert.Equal(("numero", 156.74, 174.00), (r.BestAtExpiration.Limit, r.BestAtExpiration.TotalUsd!.Value, r.BestAtExpiration.FromNowUsd!.Value));
        Assert.Equal((-343.26, -326.00), (r.WorstAtExpiration.TotalUsd!.Value, r.WorstAtExpiration.FromNowUsd!.Value));
    }

    [Fact]
    public void Risk_WithAMissingLeg_StillKnowsTheContract()
    {
        var photo = ReviewCases.Photo(); var quotes = photo.Quotes.ToList(); quotes[1] = new(null, 3.6);
        var v = Build(ReviewCases.Position(ReviewCases.Condor, 162), photo with { Quotes = quotes });
        Assert.Equal("parcial", v.NowQuality.State); Assert.Contains(v.NowQuality.Missing, m => m.Contains("700P")); Assert.Null(v.Risk.CloseNowNetUsd); Assert.Null(v.Risk.BestAtExpiration.FromNowUsd); Assert.Equal(156.74, v.Risk.BestAtExpiration.TotalUsd);
    }

    [Fact]
    public void Risk_UnlimitedCalendarAndStock_AreNotGivenAFalseNumber()
    {
        (ReviewBound B, ReviewBound W) B(double cash, params ReviewLeg[] l) => PositionReview.Bounds(l, cash, 0, 0, 0);
        Assert.Equal("ilimitado", B(350, ReviewCases.Leg("SELL", "CALL", 763)).W.Limit); Assert.Equal(350, B(350, ReviewCases.Leg("SELL", "CALL", 763)).B.TotalUsd);
        Assert.Equal(("ilimitado", -350d), (B(-350, ReviewCases.Leg("BUY", "CALL", 763)).B.Limit, B(-350, ReviewCases.Leg("BUY", "CALL", 763)).W.TotalUsd!.Value));
        Assert.Equal(-70100, B(400, ReviewCases.Leg("SELL", "PUT", 705)).W.TotalUsd);
        Assert.Equal("depende_de_pata_larga", B(-900, ReviewCases.Leg("SELL", "CALL", 750), ReviewCases.Leg("BUY", "CALL", 750, "2027-03-19")).W.Limit);
        // Venta cubierta: 100 acciones a 738 y una call 763 vendida a 3,50. Mejor 763; peor, SPY en cero.
        var covered = B(-73800 + 350, new ReviewLeg("BUY", 100, 1, "STOCK", null, null), ReviewCases.Leg("SELL", "CALL", 763)); Assert.Equal((2850d, -73450d), (covered.B.TotalUsd!.Value, covered.W.TotalUsd!.Value));
        // Una mariposa 1-2-1: la cantidad por pata cuenta.
        var fly = B(-100, ReviewCases.Leg("BUY", "CALL", 740), ReviewCases.Leg("SELL", "CALL", 750, q: 2), ReviewCases.Leg("BUY", "CALL", 760)); Assert.Equal((900d, -100d), (fly.B.TotalUsd!.Value, fly.W.TotalUsd!.Value));
    }

    [Fact]
    public void Risk_AssignmentLooksAtTimeValueAndDividend()
    {
        var legs = new[] { ReviewCases.Leg("SELL", "CALL", 730, "2027-03-31") }; var at = new DateTime(2027, 3, 16, 15, 0, 0, DateTimeKind.Utc);
        List<ReviewExposure> X(double bid, double ask) => Build(ReviewCases.Position(legs, 1500, rules: ReviewRules.None), new(at, 745, new ReviewQuote?[] { new(bid, ask) }, "prueba")).Risk.Exposures;
        Assert.Contains(X(15.05, 15.15), e => e.Id.StartsWith("asignacion_") && e.Severity == "alta"); Assert.Contains(X(16.4, 16.6), e => e.Id.StartsWith("dividendo_")); Assert.Contains(X(19.9, 20.1), e => e.Id.StartsWith("dentro_"));
        Assert.Contains(X(19.9, 20.1), e => e.Id.StartsWith("ex_dividendo_"));
    }

    [Fact]
    public void Thesis_OnlyWatchesWhatHasDataRuleAndFreshReading()
    {
        ThesisCondition C(string metric, string op, double x) => new("c", "volatilidad", "curva invertida", metric, op, x); var now = ReviewCases.PhotoAt;
        ThesisState T(string? text, ReviewReading? r, params ThesisCondition[] c) => PositionReview.Thesis(new("t", text, c), r == null ? new Dictionary<string, ReviewReading>() : new() { ["vol.larga"] = r });
        Assert.Equal("sin_vigilancia", T("SPY toca el strike", null).State); Assert.Equal("no_vigilada", T("SPY toca el strike", null).Conditions[0].State);
        Assert.Equal("vigente", T(null, new(0.93, now, "tablero"), C("vol.larga", ">=", 1)).State); Assert.Equal("invalidada", T(null, new(1.02, now, "tablero"), C("vol.larga", ">=", 1)).State);
        Assert.Equal("parcial", T(null, null, C("vol.larga", ">=", 1)).State);
        // Un dato viejo que cumple la condición no la da por cumplida.
        var old = T(null, new(1.02, now, "tablero", true), C("vol.larga", ">=", 1)); Assert.Equal(("parcial", "dato_viejo"), (old.State, old.Conditions[0].State));
        Assert.Contains("sólo texto", T("algo más", new(0.93, now, "tablero"), C("vol.larga", ">=", 1)).Reads);
    }
}
