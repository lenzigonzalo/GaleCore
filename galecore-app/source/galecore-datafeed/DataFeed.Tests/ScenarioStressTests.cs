using DataFeed.Application.App.Trade;
using Xunit;

namespace DataFeed.Tests;

public class ScenarioStressTests
{
    [Fact]
    public void Shocks_GiveTheSameAmountAsTheGapsOfTheReview_AndTheyAdd()
    {
        var m = ScenarioCases.Market(); var held = Scenarios.CaseOf(ScenarioCases.Structure("abierta", ScenarioCases.Condor("2027-01-29")) with { Open = true, EntryCashUsd = 160 }, m); var plus = Scenarios.CaseOf(ScenarioCases.Structure("nueva", ScenarioCases.Condor()), m);
        var v = ScenarioStress.Build(m, new[] { held }, new[] { plus }, new[] { "cuentas reales" }); Assert.Equal("ok", v.Quality); Assert.Equal(6, v.Rows.Count); Assert.Contains("cuentas reales", v.Excluded);
        var smiles = m.Curves.ToDictionary(c => c.Key, c => ReviewSmile.From(c.Value)!); var gap = PositionOutcomes.Build(plus.Position, Scenarios.PhotoOf(plus.Position.Legs, m), PositionReview.Dates(plus.Position, m.At), m.At, smiles).Gaps.Single(g => g.MovePct == -5);
        var both = v.Rows.Single(r => r.ShockId == "las_dos_5"); Assert.Equal(gap.NetUsd, both.Parts.Single(p => p.PositionId == "nueva").NetUsd!.Value, 0); Assert.Equal(both.TotalUsd!.Value, both.OpenUsd!.Value + both.NewUsd!.Value, 2);
        Assert.Contains(v.Repeated, r => r is { Kind: "evento", What: "Empleo (2027-01-08)" }); Assert.DoesNotContain(v.Repeated, r => r.Kind == "vencimiento");
        var p = v.Included.Single(i => i.New); Assert.Null(p.BuyingPowerUsd); Assert.Equal(711 * 100 + 763 * 100, p.NotionalUsd); Assert.True(p.MaxLoss.TotalUsd < 0 && p.StressLossUsd < 0); Assert.Equal(v.TotalMaxLossUsd!.Value, v.Included.Sum(i => i.MaxLoss.TotalUsd!.Value), 2);
    }

    [Fact]
    public void AnUnpricedPosition_LeavesTheSumEmpty_NotAtZero()
    {
        var m = ScenarioCases.Market(skip: (k, t) => k == 706 && t == "P"); var held = Scenarios.CaseOf(ScenarioCases.Structure("rota", ScenarioCases.Condor()) with { Open = true, EntryCashUsd = 160 }, m); var plus = Scenarios.CaseOf(ScenarioCases.Structure("nueva", new() { ScenarioCases.Leg("SELL", "PUT", 711), ScenarioCases.Leg("BUY", "PUT", 701) }), m);
        var v = ScenarioStress.Build(m, new[] { held }, new[] { plus }, Array.Empty<string>()); Assert.Equal("con_reservas", v.Quality); Assert.All(v.Rows, r => { Assert.Null(r.TotalUsd); Assert.Null(r.OpenUsd); Assert.NotNull(r.NewUsd); });
        Assert.Contains("falta valuar", v.Reads); Assert.Contains(v.Missing, x => x.Contains("706P")); Assert.NotNull(v.Included[0].MaxLoss.TotalUsd);   // Lo contractual se conoce igual.
    }
}
