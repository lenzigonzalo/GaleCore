using System.Text.Json;
using DataFeed.Application.App.Trade;
using Xunit;

namespace DataFeed.Tests;

/// <summary>Un mercado sintético con respuesta conocida: curva con asimetría, varios vencimientos y los eventos oficiales de enero de 2027. Todos los importes son inventados.</summary>
internal static class ScenarioCases
{
    public static readonly DateTime At = new(2026, 12, 28, 17, 0, 0, DateTimeKind.Utc);
    public const double Spot = 740;
    public static readonly string[] Expirations = { "2027-01-05", "2027-01-07", "2027-01-08", "2027-01-12", "2027-01-13", "2027-01-15", "2027-01-29", "2027-02-05", "2027-03-19" };

    /// <summary>Volatilidad por distancia en desvíos: más cara abajo.</summary>
    private static double Iv(double k, double t, double level) => Math.Log(k / Spot) / Math.Sqrt(t) is var x ? level * (1 - 0.35 * x + 0.5 * x * x) : level;

    public static TradeChain Chain(string expiration, DateTime? at = null, double level = 0.14, double half = 0.02, Func<double, string, bool>? skip = null)
    {
        var when = at ?? At; double t = (ReviewPricing.CloseOf(ReviewPricing.Day(expiration)!.Value) - when).TotalDays / 365;
        var rows = Enumerable.Range(0, 161).Select(i => 660.0 + i).SelectMany(k => new[] { "P", "C" }.Select(type =>
        {
            double mid = ReviewPricing.Unit(new ReviewLeg("BUY", 1, 100, type == "P" ? "PUT" : "CALL", k, expiration), Spot, when, Iv(k, t, level), 0.04); bool no = skip?.Invoke(k, type) == true;
            return new OptionRow(k, type, no ? null : Math.Max(0, mid - half), no ? null : mid + half, 9.99, 0.5, null, null, null, null, null) { QuotedAt = when.AddSeconds(-5) };
        })).ToList();
        return new(new(expiration, (int)Math.Round(t * 365), Spot, null, null, null, null, null, null, null, null, null, null, null), Spot, when, rows, null, null, null, new());
    }

    public static readonly TradeEvent[] Events =
    {
        new("Empleo", "macro", "2027-01-08", "08:30", 11, "BLS"), new("Inflación (CPI)", "macro", "2027-01-13", "08:30", 16, "BLS"), new("Decisión de la Fed", "fed", "2027-01-27", "14:00", 30, "Reserva Federal"),
        new("Balance de Apple", "balance", "2027-01-28", null, 31, "Tastytrade"),
    };

    /// <summary>600 ruedas que suben y bajan 0,5 %, y ocho saltos de 4 % para cada lado.</summary>
    public static readonly DailyBar[] History = Bars();
    private static DailyBar[] Bars()
    {
        var day = new DateOnly(2024, 1, 2); double c = 500; var list = new List<DailyBar>();
        for (int i = 0; i < 600; i++) { c *= i % 75 == 40 ? 0.96 : i % 75 == 41 ? 1.04 : i % 2 == 0 ? 1.005 : 0.995; list.Add(new(day.AddDays(i).ToString("yyyy-MM-dd"), c, c, c, c, 1)); }
        return list.ToArray();
    }

    public static readonly PaperReading Paper = new(null, null, new(), new("simulado", "Simulado", true, ""), null, new());
    public static ScenarioMarket Market(double level = 0.14, double half = 0.02, DateTime? at = null, bool open = true, Func<double, string, bool>? skip = null, string[]? expirations = null)
    {
        var chains = (expirations ?? Expirations).ToDictionary(e => e, e => Chain(e, at, level, half, skip));
        return new() { At = at ?? At, Spot = Spot, MarketOpen = open, Source = "sintética", Quotes = chains, Curves = chains.ToDictionary(c => c.Key, c => MarketImplied.From(c.Value, Array.Empty<double>())), History = History, Events = Events, Paper = Paper };
    }

    public static ReviewLeg Leg(string side, string type, double k, string exp = "2027-02-05", double q = 1) => new(side, q, 100, type, k, exp);
    public static List<ReviewLeg> Condor(string exp = "2027-02-05") => new() { Leg("SELL", "PUT", 711, exp), Leg("BUY", "PUT", 706, exp), Leg("SELL", "CALL", 763, exp), Leg("BUY", "CALL", 768, exp) };
    public static readonly TradePlan Plan = new(50, 100, 21);
    public static ScenarioStructure Structure(string id, List<ReviewLeg> legs, string? exit = null, TradePlan? plan = null) => new() { Id = id, Legs = legs, ExitOn = exit, Gestion = plan ?? Plan };
    public static ScenariosView Run(ScenarioMarket m, params ScenarioStructure[] s) => Scenarios.Build(m, s.Select(x => Scenarios.CaseOf(x, m)).ToList());
    public static ScenarioResult Of(this ScenariosView v, string story, int k = 0) => v.Stories.Single(s => s.Id == story).Results[k];
}

public class ScenarioTests
{
    [Fact]
    public void Calm_GivesTheSameAmountAsThePositionReview()
    {
        var m = ScenarioCases.Market(); var c = Scenarios.CaseOf(ScenarioCases.Structure("a", ScenarioCases.Condor()), m); var v = Scenarios.Build(m, new[] { c });
        var o = PositionOutcomes.Build(c.Position, Scenarios.PhotoOf(c.Position.Legs, m), PositionReview.Dates(c.Position, m.At), m.At);
        Assert.All(v.Missing, x => Assert.StartsWith("La curva del", x)); Assert.Equal(v.Missing.Count == 0 ? "ok" : "con_reservas", v.Quality); Assert.Equal(o.TimeExitUnchangedUsd!.Value, v.Of("quieto").HeldNetUsd, 0); Assert.Equal(o.CloseNowNetUsd, v.Cases[0].CloseNowNetUsd);
        Assert.Equal((o.Target, o.Stop), (v.Cases[0].Target, v.Cases[0].Stop)); Assert.Equal(o.Dates.Single(d => d.Role == "salida_planificada").Rows.Single(r => r is { VolShift: 0, Regime: "strike" }).BetterThanClosingNow.Count > 0, v.Cases[0].Belief!.NotLosing.Count > 0);
    }

    [Fact]
    public void Stories_AreFewSharedAndSayWhereTheirSizeComesFrom()
    {
        var v = ScenarioCases.Run(ScenarioCases.Market(), ScenarioCases.Structure("a", ScenarioCases.Condor()), ScenarioCases.Structure("b", ScenarioCases.Condor("2027-01-29")));
        Assert.InRange(v.Stories.Count, 4, 6); Assert.Contains(v.Stories, s => s.Id == "quieto"); Assert.NotEmpty(v.Dropped); Assert.All(v.Dropped, d => Assert.NotEmpty(d.Reason));
        Assert.All(v.Stories, s => { Assert.Equal(new[] { "a", "b" }, s.Results.Select(r => r.CaseId)); Assert.NotEmpty(s.Basis.Text); Assert.Equal("2027-01-15", s.Path[^1].Date); });
        // Cada una hasta su propia salida: 21 días antes de su vencimiento.
        Assert.Equal(new[] { "2027-01-15", "2027-01-08" }, v.Stories[0].Results.Select(r => r.Points.Last().Date));
        // La que más daña a cada una está siempre, y ninguna mostrada daña más.
        for (int i = 0; i < 2; i++) Assert.Contains(v.Stories, s => s.Why.Contains($"más daña a «{(i == 0 ? "a" : "b")}»"));
        // El tamaño de «baja» es el desvío de la curva a esa fecha.
        var all = v.Stories.FirstOrDefault(s => s.Id is "baja_fuerte" or "sube_fuerte"); if (all != null) Assert.Equal(2 * v.Cases[0].Premium!.ImpliedMovePct!.Value, Math.Abs(all.Basis.MovePct), 1);
    }

    [Fact]
    public void SameFinalPrice_WithAStopInBetween_IsAnotherAnswer()
    {
        var m = ScenarioCases.Market(); var c = Scenarios.CaseOf(ScenarioCases.Structure("a", ScenarioCases.Condor()), m);
        var v = Scenarios.Build(m, new[] { c }, new[] { new ScenarioOwnStory("Baja y vuelve", new() { new("2027-01-08", -8), new("2027-01-15", 0) }) });
        Assert.InRange(v.Stories.Count, 4, 6); var calm = v.Of("quieto"); var trip = v.Of("tuya_1"); Assert.Equal(calm.HeldNetUsd, trip.HeldNetUsd); Assert.Equal("fecha", calm.Exit.Kind); Assert.Equal("stop", trip.Exit.Kind);
        Assert.True(trip.Exit.NetUsd < 0 && calm.Exit.NetUsd > 0); Assert.True(string.CompareOrdinal(trip.Exit.Date, "2027-01-08") <= 0); Assert.NotNull(trip.Exit.NextNetUsd); Assert.True(trip.MaxDrawdownUsd > 100);
        Assert.Contains(trip.Points, p => p.Role == "despues_de_salir"); Assert.Contains("Sin salir", trip.Reads);
        // Sin stop en el plan, el mismo camino llega a la fecha con el mismo resultado.
        var free = Scenarios.Build(m, new[] { Scenarios.CaseOf(ScenarioCases.Structure("a", ScenarioCases.Condor(), plan: new(null, null, 21)), m) }, new[] { new ScenarioOwnStory("Baja y vuelve", new() { new("2027-01-08", -8), new("2027-01-15", 0) }) }).Of("tuya_1");
        Assert.Equal("fecha", free.Exit.Kind); Assert.Equal(calm.Exit.NetUsd, free.Exit.NetUsd);
    }

    [Fact]
    public void TouchingAStrike_IsNotLeaving()
    {
        var m = ScenarioCases.Market(); var c = Scenarios.CaseOf(ScenarioCases.Structure("a", ScenarioCases.Condor(), plan: new(50, 200, 21)), m);
        var r = Scenarios.Build(m, new[] { c }, new[] { new ScenarioOwnStory("Toca", new() { new("2027-01-06", -4), new("2027-01-12", 0) }) }).Of("tuya_1");
        Assert.Contains(r.Touched, x => x.Leg.Contains("711P")); Assert.NotEqual("stop", r.Exit.Kind); Assert.Contains("sin que eso solo haga salir", r.Reads);
    }

    [Fact]
    public void OneSession_CrossingTargetAndStop_IsAmbiguous_ButNotOvernight()
    {
        // A la última rueda antes de vencer: SPY va de bien abajo a bien arriba y pasa por el medio, donde está el objetivo.
        var m = ScenarioCases.Market(); var plan = new TradePlan(90, 300, 0); var legs = ScenarioCases.Condor("2027-01-08"); var c = Scenarios.CaseOf(ScenarioCases.Structure("a", legs, plan: plan), m);
        var own = new ScenarioOwnStory("Cruza", new() { new("2027-01-04", -3.0), new("2027-01-07", -3.0), new("2027-01-08", 6) }); var r = Scenarios.Build(m, new[] { c }, new[] { own }).Of("tuya_1");
        Assert.Equal(("stop", "ambiguo"), (r.Exit.Kind, r.Exit.Order)); Assert.Contains("no se sabe cuál fue antes", r.Reads);
        // El salto sin aviso ocurre de noche: no se inventa un precio intermedio.
        var v = ScenarioCases.Run(m, ScenarioCases.Structure("a", ScenarioCases.Condor())); Assert.All(v.Stories.Where(s => s.Path[0].Overnight), s => Assert.All(s.Results, x => Assert.Equal("claro", x.Exit.Order)));
    }

    [Fact]
    public void Events_AreTheRealOnes_AndMovingTheExitChangesWhatIsCrossed()
    {
        var m = ScenarioCases.Market(); var v = ScenarioCases.Run(m, ScenarioCases.Structure("corta", ScenarioCases.Condor(), "2027-01-12"), ScenarioCases.Structure("larga", ScenarioCases.Condor(), "2027-01-13"));
        Assert.Equal(new[] { "Empleo" }, v.Cases[0].Events.Crossed.Select(e => e.Name)); Assert.Equal(new[] { "Empleo", "Inflación (CPI)" }, v.Cases[1].Events.Crossed.Select(e => e.Name)); Assert.Contains(v.Cases[0].Events.AfterExit, e => e.Name == "Decisión de la Fed");
        Assert.Contains(v.Stories[0].Path.Single(d => d.Date == "2027-01-08").Events, e => e.StartsWith("Empleo 08:30"));
        Assert.Contains(v.Stories[0].Results[0].Points, p => p is { Role: "antes_del_evento", Date: "2027-01-07" }); Assert.DoesNotContain(v.Stories[0].Path, d => d.Date is "2027-01-01" or "2027-01-02");
    }

    [Fact]
    public void Plan_IsPerStructure_AndTheTermFractionIsAParameter()
    {
        var m = ScenarioCases.Market();
        ReviewDates Dates(TradePlan? p) => ScenarioCases.Run(m, new ScenarioStructure { Id = "a", Legs = ScenarioCases.Condor(), Gestion = p }).Cases[0].Dates;
        Assert.Equal("2027-01-15", Dates(new(50, 100, 21)).Planned); Assert.Equal("2027-01-16", Dates(new(null, null, null, 50)).Planned); Assert.Equal("2027-01-15", Dates(new(null, null, 21, 50)).Planned); Assert.Equal("2027-02-05", Dates(null).Planned);
        var none = ScenarioCases.Run(m, new ScenarioStructure { Id = "a", Legs = ScenarioCases.Condor(), ExitOn = "2027-01-15" }); Assert.Null(none.Cases[0].Target); Assert.Null(none.Cases[0].Stop); Assert.All(none.Stories, s => Assert.Equal("fecha", s.Results[0].Exit.Kind));
    }

    [Fact]
    public void TwoExpirations_AreAnalyzable_NotOperable_AndCountFromTheNearest()
    {
        var m = ScenarioCases.Market(); var v = ScenarioCases.Run(m, ScenarioCases.Structure("cal", new() { ScenarioCases.Leg("SELL", "CALL", 740), ScenarioCases.Leg("BUY", "CALL", 740, "2027-03-19") })).Cases[0];
        Assert.True(v.Analyzable); Assert.False(v.Operable); Assert.Contains(v.OperableWhy, w => w.Contains("un solo vencimiento")); Assert.Equal("2027-01-15", v.Dates.Planned); Assert.NotNull(v.Belief);
        Assert.True(ScenarioCases.Run(m, ScenarioCases.Structure("a", ScenarioCases.Condor())).Cases[0].Operable);
    }

    [Fact]
    public void Belief_ItsEdgesAreWhereItStopsLosing()
    {
        var m = ScenarioCases.Market(); var v = ScenarioCases.Run(m, ScenarioCases.Structure("a", ScenarioCases.Condor())); var b = v.Cases[0].Belief!; var r = Assert.Single(b.NotLosing);
        var c = Scenarios.CaseOf(ScenarioCases.Structure("a", ScenarioCases.Condor()), m); double At(double spot) => Scenarios.Build(m, new[] { c }, new[] { new ScenarioOwnStory("x", new() { new("2027-01-15", (spot / ScenarioCases.Spot - 1) * 100) }) }).Of("tuya_1").HeldNetUsd;
        Assert.InRange(At(r.From!.Value), -6, 6); Assert.InRange(At(r.To!.Value), -6, 6); Assert.True(At(r.From.Value - 5) < -6 && At(r.To.Value + 5) < -6);
        Assert.InRange(b.NotLosingNeutralPct!.Value, 40, 95); Assert.NotNull(b.PastSeparate); Assert.NotNull(b.QuietNotLosingOn); Assert.Contains("Para no perder el 15/01", b.Reads);
        // Vendió volatilidad: con SPY quieto la condición es un techo.
        Assert.Null(Assert.Single(b.VolNotLosing).From); Assert.True(b.VolNotLosing[0].To > 0);
    }

    [Fact]
    public void Premium_SaysTheRangeIncludesWhatIsPriced()
    {
        var p = ScenarioCases.Run(ScenarioCases.Market(), ScenarioCases.Structure("a", ScenarioCases.Condor())).Cases[0].Premium!;
        Assert.Equal(13, p.Sessions); Assert.InRange(p.ImpliedMovePct!.Value, 2.8, 3.4); Assert.True(p.OwnLowPct < p.OwnMovePct && p.OwnMovePct < p.ImpliedMovePct && p.ImpliedMovePct < p.OwnHighPct); Assert.Contains("no alcanza para decir", p.Reads); Assert.Equal(5, p.AtExit.Count);
        // Más allá de lo medido no se extrapola.
        var far = ScenarioCases.Run(ScenarioCases.Market(), ScenarioCases.Structure("a", ScenarioCases.Condor("2027-03-19"), plan: new(50, 100, 5))).Cases[0].Premium!; Assert.Null(far.OwnMovePct); Assert.Contains("hasta 21 ruedas", far.Missing);
    }

    /// <summary>El caso del owner: 120 cobrados, ancho 500, cierre a 35, sin costos.</summary>
    [Fact]
    public void Hold_85Secured_35ToGo_465ToGiveBack_Minus380FromEntry()
    {
        var chain = ScenarioCases.Chain("2027-02-05"); var rows = chain.Rows.Select(r => r is { Strike: 711, Type: "P" } ? r with { Bid = 1.35, Ask = 1.35 } : r is { Strike: 706, Type: "P" } ? r with { Bid = 1.00, Ask = 1.00 } : r).ToList(); var m = ScenarioCases.Market() with { Quotes = new Dictionary<string, TradeChain> { ["2027-02-05"] = chain with { Rows = rows } } };
        var s = ScenarioCases.Structure("a", new() { ScenarioCases.Leg("SELL", "PUT", 711), ScenarioCases.Leg("BUY", "PUT", 706) }, "2027-01-15") with { EntryCashUsd = 120, EntryFeeUsd = 0, Open = true };
        var c = Scenarios.CaseOf(s, m); c = c with { Position = c.Position with { AssumedExitFeeUsd = 0 } }; var h = Scenarios.Build(m, new[] { c }).Cases[0].Hold!;
        Assert.Equal((85d, 35d, 120d), (h.CloseNowNetUsd, h.MaxGain.FromNowUsd, h.MaxGain.TotalUsd)); Assert.Equal((-465d, -380d), (h.MaxLoss.FromNowUsd, h.MaxLoss.TotalUsd)); Assert.Equal(465, h.RiskFreedUsd);
        Assert.Equal("2027-01-08", h.NextDecision); Assert.Equal("Empleo", Assert.Single(h.Crossed).Name); Assert.InRange(h.NextGainUsd!.Value, 0, 35); Assert.InRange(h.NextLossUsd!.Value, -465, 0); Assert.Contains("+85 USD", h.Reads); Assert.Contains("−380 USD", h.Reads);
    }

    [Fact]
    public void MissingLeg_BlanksThatStructure_KeepsDatesEventsAndTheOther()
    {
        var m = ScenarioCases.Market(skip: (k, t) => k == 706 && t == "P"); var v = ScenarioCases.Run(m, ScenarioCases.Structure("rota", ScenarioCases.Condor()), ScenarioCases.Structure("sana", new() { ScenarioCases.Leg("SELL", "PUT", 711), ScenarioCases.Leg("BUY", "PUT", 701) }));
        Assert.Equal("con_reservas", v.Quality); var r = v.Cases[0]; Assert.False(r.Analyzable); Assert.Null(r.CloseNowNetUsd); Assert.Null(r.EntryCashUsd); Assert.Contains("706P", r.Missing[0]); Assert.Equal("2027-01-15", r.Dates.Planned); Assert.NotEmpty(r.Events.Crossed);
        Assert.All(v.Stories, s => Assert.Equal("sana", Assert.Single(s.Results).CaseId));
    }

    [Fact]
    public void OldOrClosedPrices_AreAnalyzedWithReserve_AndNotOperable()
    {
        var m = ScenarioCases.Market(open: false); var v = ScenarioCases.Run(m, ScenarioCases.Structure("a", ScenarioCases.Condor())); Assert.Equal("con_reservas", v.Quality); Assert.True(v.Cases[0].Analyzable); Assert.False(v.Cases[0].Operable); Assert.Contains(v.Cases[0].OperableWhy, w => w.Contains("mercado cerrado"));
        m = ScenarioCases.Market(); var old = m.Quotes["2027-02-05"]; m = m with { Quotes = new Dictionary<string, TradeChain> { ["2027-02-05"] = old with { Rows = old.Rows.Select(r => r with { QuotedAt = m.At.AddMinutes(-20) }).ToList() } } };
        v = ScenarioCases.Run(m, ScenarioCases.Structure("a", ScenarioCases.Condor())); Assert.Equal("con_reservas", v.Quality); Assert.False(v.Cases[0].Operable); Assert.Contains(v.Assumptions, a => a.Contains("no son vigentes"));
    }

    [Fact]
    public void WithoutAChainOrHistory_NothingIsFilledIn()
    {
        var s = ScenarioCases.Structure("a", ScenarioCases.Condor()); var m = ScenarioCases.Market() with { Curves = new Dictionary<string, MarketImpliedView>(), History = Array.Empty<DailyBar>() };
        var v = ScenarioCases.Run(m, s); Assert.Equal("quieto", Assert.Single(v.Stories).Id); Assert.Contains(v.Missing, x => x.Contains("no se completa")); Assert.Null(v.Cases[0].Premium!.ImpliedMovePct); Assert.Null(v.Cases[0].Belief!.NotLosingNeutralPct);
        v = ScenarioCases.Run(m with { Underlying = "QQQ" }, s); Assert.Empty(v.Stories); Assert.Contains("QQQ", v.Missing[0]);
        v = ScenarioCases.Run(m with { Spot = null }, s); Assert.Equal("sin_calcular", v.Quality); Assert.Empty(v.Stories);
    }

    [Fact]
    public void Requests_ThatMakeNoSense_AreRejectedWithAReason()
    {
        var ok = ScenarioCases.Structure("a", ScenarioCases.Condor()); string? P(ScenarioRequest r) => Scenarios.Problem(r, ScenarioCases.At);
        Assert.Null(P(new() { Structures = new() { ok } })); Assert.Null(P(new() { IncludeOpen = true })); Assert.NotNull(P(new())); Assert.NotNull(P(new() { Structures = new() { ok, ok } })); Assert.NotNull(P(new() { Structures = new() { ok with { Open = true } } }));
        Assert.NotNull(P(new() { Structures = new() { ok with { Legs = new() { ScenarioCases.Leg("SELL", "PUT", 711, "2026-12-01") } } } })); Assert.NotNull(P(new() { Structures = new() { ok with { Gestion = new(-1) } } })); Assert.NotNull(P(new() { Structures = new() { ok }, Own = new() { new("x", new() { new("2027-01-08", 60) }) } }));
    }

    [Fact]
    public void Margin_AlwaysIncludesNoChange_AndWidensWithTime()
    {
        foreach (int n in new[] { 1, 4, 7, 12, 30 }) foreach (double x in new[] { -8.0, -4, -2, 0, 2, 4, 8 }) { var (lo, hi) = ScenarioVolatility.Margin(n, x); Assert.True(lo <= 1 && hi >= 1); }
        Assert.Equal((1 - 0.076, 1 + 0.131), (ScenarioVolatility.Margin(10, 0).Low, ScenarioVolatility.Margin(10, 0).High)); Assert.True(ScenarioVolatility.Margin(15, -8).High > ScenarioVolatility.Margin(5, -8).High); Assert.Null(ScenarioVolatility.Expected(22));
    }

    [Fact]
    public void Moves_InterpolateLikeTheImpliedView()
    {
        var m = ScenarioCases.Market(); var x = new ScenarioMoves(m.Curves.Values, m.At); var a = MarketImplied.AtDate(m.Curves["2027-01-08"], m.Curves["2027-01-12"], "2027-01-11", "2027-02-05", m.Events, new[] { 720.0, 755 }); var day = new DateOnly(2027, 1, 11);
        Assert.Equal(a.CentralDeviationUsd!.Value / a.Forward!.Value * 100, x.Deviation(day)!.Value.Pct, 2); Assert.Equal(a.Below[1].NeutralBelowPct!.Value - a.Below[0].NeutralBelowPct!.Value, x.Inside(day, new[] { new PriceRange(720, 755) })!.Value, 1.01);
        Assert.Null(x.Deviation(new(2027, 4, 1))); Assert.Null(x.Inside(day, new[] { new PriceRange(500, 755) }));
    }

    [Fact]
    public void Request_ReadsFromJson()
    {
        var r = JsonSerializer.Deserialize<ScenarioRequest>("""{"structures":[{"id":"a","legs":[{"side":"SELL","quantity":1,"multiplier":100,"type":"PUT","strike":711,"expiration":"2027-02-05"}],"gestion":{"targetPct":50,"stopPct":100,"exitDte":21}}],"own":[{"name":"x","nodes":[{"date":"2027-01-08","movePct":-3}]}]}""", new JsonSerializerOptions(JsonSerializerDefaults.Web))!;
        Assert.Equal("SPY", r.Underlying); Assert.Equal(711, r.Structures[0].Legs[0].Strike); Assert.Equal(21, r.Structures[0].Gestion!.ExitDte); Assert.Null(Scenarios.Problem(r, ScenarioCases.At));
    }

    [Fact]
    public void Chains_AreOnlyThoseOfTheLegsAndAroundEachExit()
    {
        var known = new[] { "2027-01-04", "2027-01-08", "2027-01-14", "2027-01-19", "2027-01-29", "2027-02-19" };
        List<string> Needed(params ScenarioStructure[] s) => Scenarios.Needed(s.Select(x => Scenarios.CaseOf(x, new() { At = ScenarioCases.At })).ToList(), known, ScenarioCases.At);
        Assert.Equal(new[] { "2027-02-05", "2027-01-14", "2027-01-19" }, Needed(ScenarioCases.Structure("a", ScenarioCases.Condor())));
        Assert.Equal(new[] { "2027-02-05", "2027-01-08" }, Needed(ScenarioCases.Structure("a", ScenarioCases.Condor(), "2027-01-08")));
        // Los días salen del plan de cada una, no de los 21 de Paper: a 7 días del vencimiento sale el 29/01.
        Assert.Equal(new[] { "2027-02-05", "2027-01-29" }, Needed(ScenarioCases.Structure("a", ScenarioCases.Condor(), plan: new(50, 100, 7))));
    }
}
