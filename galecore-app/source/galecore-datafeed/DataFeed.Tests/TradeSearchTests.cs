using DataFeed.Application.App.Trade;
using Xunit;

namespace DataFeed.Tests;

/// <summary>Cadenas inventadas con curva y horquilla conocidas: la búsqueda se prueba contra cuentas que se pueden rehacer.</summary>
internal static class SearchCases
{
    public static readonly DateTime At = new(2026, 12, 28, 15, 30, 0, DateTimeKind.Utc);
    public const double Spot = 738.2;

    /// <summary>Volatilidad con sesgo: más cara abajo. <paramref name="half"/>: media horquilla por acción a partir del precio.</summary>
    public static TradeChain Chain(string expiration, Func<double, double>? half = null, double vol = 0.13, DateTime? at = null, Func<OptionRow, OptionRow?>? change = null, double spot = Spot)
    {
        var t = at ?? At; var rows = new List<OptionRow>(); half ??= m => 0.01 + 0.002 * m;
        for (double k = Math.Ceiling(spot * 0.88); k <= spot * 1.12; k++)
            foreach (var type in new[] { "C", "P" })
            {
                var l = new ReviewLeg("BUY", 1, 100, type == "C" ? "CALL" : "PUT", k, expiration); double years = ReviewPricing.Years(l, t), x = Math.Log(k / spot) / Math.Sqrt(years), iv = vol - 0.12 * x + 0.10 * x * x;
                double m = ReviewPricing.Unit(l, spot, t, iv, 0.037), h = half(m), bid = Math.Round(m - h, 2), ask = Math.Round(m + h, 2);
                var row = new OptionRow(k, type, Math.Max(0, bid), Math.Max(0.01, ask), iv, null, null, null, null, null, null, "", null) { BidSize = 50, AskSize = 50, QuotedAt = t.AddSeconds(-3) };
                if (change == null) rows.Add(row); else if (change(row) is { } r) rows.Add(r);
            }
        int dte = DateOnly.Parse(expiration).DayNumber - DateOnly.FromDateTime(t).DayNumber;
        return new(TradeChainMath.Summarize(expiration, dte, spot, rows), spot, t, rows, null, null, null, new()) { SpotQuote = new(spot - 0.01, spot + 0.01, 1, 1, t) };
    }

    public static readonly TradeEvent[] Events = { new("Empleo", "macro", "2027-01-08", "08:30", 11, "BLS"), new("Decisión de la Fed", "fed", "2027-01-27", "14:00", 30, "Reserva Federal") };
    public static SearchInput Input(params TradeChain[] chains) => new(chains, Events, Array.Empty<string>(), At.AddSeconds(5)) { Book = new(), Broker = new("simulado", "Simulado", true, "") };
    public static readonly TradePlan Plan = new(50, 100, 21);
    public static readonly Lazy<TradeChain> Feb = new(() => Chain("2027-02-05")), Mar = new(() => Chain("2027-03-05"));
}

public class TradeSearchTests
{
    [Fact]
    public void PopUsesTerminalPayoffAndReturnsNullWithoutAtmIv()
    {
        var leg = new ReviewLeg("BUY", 1, 100, "CALL", 100, "2027-12-28");
        var bands = new List<ProfitBand>();
        double? pop = SearchPop.Calculate(new[] { leg }, -500, 0, 100, 20, 365, bands);
        Assert.Equal(new ProfitBand(105, null), Assert.Single(bands));
        Assert.NotNull(pop);
        Assert.InRange(pop.Value, 36.4, 36.7);
        Assert.Null(SearchPop.Calculate(new[] { leg }, -500, 0, 100, null, 365));
    }

    [Fact]
    public void PopUsesCurveWhenPhotoOnlyHasQuotes()
    {
        var chain = SearchCases.Chain("2027-02-05", change: row => row with { Iv = null });
        Assert.Null(chain.Expiry.AtmIv);
        var view = Run(new() { Intent = "alcista", Gestion = SearchCases.Plan }, SearchCases.Input(chain));
        Assert.NotEmpty(view.Alternatives);
        Assert.All(view.Alternatives, a => Assert.True(a.PopPct is >= 0 and <= 100));
    }

    [Fact]
    public void PopMinimumFiltersBeforePicking()
    {
        var q = new SearchRequest { Intent = "", Gestion = SearchCases.Plan, MinPopPct = 60, MaxContracts = 1 };
        var view = Run(q, SearchCases.Input(SearchCases.Feb.Value));
        Assert.NotEmpty(view.Alternatives);
        Assert.All(view.Alternatives, a => Assert.True(a.PopPct >= 60));
        Assert.Contains(view.Discards, d => d.Reason == "pop_baja");
        Assert.Equal(view.Looked, view.Discards.Sum(d => d.Count) + view.Alternatives.Count);
        Assert.NotNull(TradeSearch.Problem(q with { MinPopPct = 101 }, new DateOnly(2026, 12, 28)));
    }

    private static SearchView Run(SearchRequest q, SearchInput? x = null) => TradeSearch.Build(q, x ?? SearchCases.Input(SearchCases.Feb.Value, SearchCases.Mar.Value));

    [Theory]
    [InlineData("alcista")] [InlineData("bajista")] [InlineData("rango")] [InlineData("movimiento")] [InlineData("volatilidad_sube")] [InlineData("volatilidad_baja")] [InlineData("valor_relativo")] [InlineData("cobertura")] [InlineData("")]
    public void Cada_combinacion_mirada_se_muestra_o_tiene_su_motivo(string intent)
    {
        var v = Run(new() { Intent = intent, Gestion = SearchCases.Plan });
        Assert.True(v.Looked > 100); Assert.Equal(v.Looked, v.Discards.Sum(d => d.Count) + v.Alternatives.Count); Assert.InRange(v.Alternatives.Count, 0, TradeSearch.MaxShown);
        Assert.Equal("pasar", v.Pass.Kind); Assert.Equal(0, v.Pass.ResultUsd); Assert.NotNull(v.Wait.ReviewOn); Assert.NotNull(v.Wait.ReviewIf);
        Assert.All(v.Alternatives, a => { Assert.NotEmpty(a.Stands); Assert.Equal(a.Stands[0].StartsWith("la mejor de su forma"), a.Best == null); Assert.True((a.Best ?? "").Length <= 21, a.Best); Assert.Contains(a.Structure, SearchBuild.Shapes[intent]); });
        Assert.Equal(v.Alternatives.Count, v.Alternatives.Select(a => string.Join("|", a.Legs)).Distinct().Count());
    }

    [Fact]
    public void Los_importes_son_los_de_la_revision_de_una_posicion()
    {
        var v = Run(new() { Intent = "", Gestion = SearchCases.Plan, MovePct = 3 }); Assert.NotEmpty(v.Alternatives);
        foreach (var a in v.Alternatives)
        {
            var chains = new Dictionary<string, TradeChain> { ["2027-02-05"] = SearchCases.Feb.Value, ["2027-03-05"] = SearchCases.Mar.Value }; double fee = Math.Round(0.65 * a.Legs.Sum(l => l.Quantity), 2);
            var p = new ReviewPosition { Legs = a.Legs, Entry = new(SearchCases.At, a.CashUsd, fee, false), AssumedExitFeeUsd = fee, Rules = SearchCases.Plan.Rules(39) }; var photo = PositionReviewAdapter.Photo(a.Legs, chains);
            var (_, worst) = PositionReview.Bounds(a.Legs, a.CashUsd, fee, fee, null); if (worst.Limit == "numero") Assert.Equal(-worst.TotalUsd!.Value, a.Risk.MaxLossUsd!.Value, 1); else Assert.Null(a.Risk.MaxLossUsd);
            if (a.Dates.Planned != v.CompareOn) continue;
            var o = PositionOutcomes.Build(p, photo, PositionReview.Dates(p, SearchCases.At), SearchCases.At); var row = o.Dates.Single(d => d.Role == "salida_planificada").Rows.Single(r => r.VolShift == 0 && r.Regime == "strike");
            foreach (var (id, move) in new[] { ("sube", 3), ("baja", -3), ("igual", 0) }) Assert.Equal(row.Cells.Single(c => c.MovePct == move).NetUsd, a.Cases.Single(c => c.Id == id).NetUsd);
        }
    }

    [Fact]
    public void La_cuenta_barata_es_la_misma_que_la_de_la_orden()
    {
        var chain = SearchCases.Feb.Value; var board = new SearchBuild.Board(chain, 30); int n = 0;
        foreach (var c in SearchBuild.All("", new[] { board }, SearchCases.Spot).Where((_, i) => i % 97 == 0))
        {
            if (c.Rows.Any(r => r is not { Quoted: true })) continue;
            c.Price(); var v = TradeStructures.Evaluate(c.Structure, "2027-02-05", 39, chain.Spot, chain.Rows, c.Legs.Select(l => new StructureLeg(l.Side, l.Type == "PUT" ? "P" : "C", l.Strike!.Value)).ToList()); if (v.Problem != null) continue;
            var cost = PaperCosts.Estimate(PaperCosts.Read(v, chain), false, v.Costs, "abierto", SearchCases.At);
            Assert.Equal(v.Credit, c.Natural, 4); Assert.Equal(v.MaxLoss + v.Costs, c.Loss!.Value, 1); Assert.Equal(cost.TotalUsd!.Value, c.RoundTrip, 1); n++;
        }
        Assert.True(n > 100);
    }

    [Fact]
    public void Ninguna_pasa_el_limite_y_los_contratos_son_enteros()
    {
        var v = Run(new() { Intent = "alcista", Gestion = SearchCases.Plan }); Assert.Equal(500, v.BudgetUsd); Assert.NotEmpty(v.Alternatives);
        Assert.All(v.Alternatives, a => { Assert.True(a.Risk.MaxLossUsd <= 500); if (a.Contracts < 10) Assert.True(a.Risk.MaxLossUsd > 250, "riesgo parecido: con contratos enteros se usa más de la mitad"); Assert.Equal(Math.Min(10, a.Size.ByRisk), a.Contracts); });
        // El tope propio sólo achica.
        v = Run(new() { Intent = "alcista", MaxLossUsd = 200 }); Assert.Equal(200, v.BudgetUsd); Assert.All(v.Alternatives, a => Assert.True(a.Risk.MaxLossUsd <= 200));
        Assert.Equal(500, Run(new() { Intent = "alcista", MaxLossUsd = 9_000 }).BudgetUsd);
    }

    [Fact]
    public void Las_cuatro_medidas_no_se_mezclan()
    {
        var v = Run(new() { Intent = "rango", Gestion = SearchCases.Plan }); var a = v.Alternatives.First(x => x.Structure == "iron_condor"); var r = a.Risk;
        double strike = a.Legs.Where(l => l.Side == "SELL").Max(l => l.Strike!.Value);
        Assert.Equal(strike * 100 * a.Contracts, r.NotionalUsd); Assert.Equal("estimado", r.BuyingPower.Kind); Assert.Equal(r.MaxLossUsd!.Value - 5.2 * a.Contracts, r.BuyingPower.Usd!.Value, 1);
        Assert.True(r.Stress!.NetUsd < 0 && -r.Stress.NetUsd <= r.MaxLossUsd + 1); Assert.Null(r.BaseUsd); Assert.Null(r.MaxLossPct); Assert.Contains("sin un capital", r.BaseSource);
        var mandate = new TradeMandate { Version = 1, RiskPerTradeUsd = 450, OpenRiskUsd = 1_000 }; var capital = new CapitalView(mandate, "simulado", default, new(10_000), 10_000, 0, 0, 0, 0, 10_000, new(), null, new());
        v = Run(new() { Intent = "rango", Gestion = SearchCases.Plan }, SearchCases.Input(SearchCases.Feb.Value) with { Capital = capital }); Assert.Equal((450d, "Por operación del mandato"), (v.BudgetUsd!.Value, v.BudgetName));
        a = v.Alternatives[0]; Assert.Equal(10_000, a.Risk.BaseUsd); Assert.Equal(Math.Round(a.Risk.MaxLossUsd!.Value / 100, 2), a.Risk.MaxLossPct);
    }

    [Fact]
    public void Con_dos_vencimientos_se_analiza_y_no_se_opera()
    {
        var v = Run(new() { Intent = "volatilidad_sube", Gestion = SearchCases.Plan }, SearchCases.Input(SearchCases.Chain("2027-02-05", m => 0.01), SearchCases.Chain("2027-03-05", m => 0.01))); var a = v.Alternatives.First(x => x.Structure.EndsWith("calendar"));
        Assert.Null(a.Risk.MaxLossUsd); Assert.NotNull(a.Risk.MaxLossMissing); Assert.Equal("sin_dato", a.Risk.BuyingPower.Kind); Assert.Null(a.Risk.BuyingPower.Usd); Assert.Equal(0, a.Size.Operable); Assert.Contains(a.Size.OperableWhy, w => w.Contains("un solo vencimiento"));
        Assert.Equal(("2027-01-15", "2027-02-05", "2027-03-05"), (a.Dates.Planned, a.Dates.FirstExpiration, a.Dates.LastExpiration)); Assert.NotNull(a.Risk.Stress);
    }

    [Fact]
    public void Lo_operable_lo_dicen_los_controles_de_paper()
    {
        var v = Run(new() { Intent = "alcista", Gestion = SearchCases.Plan }); var feb = v.Alternatives.First(a => a.Legs.Count == 2 && a.Legs[0].Expiration == "2027-02-05"); Assert.Equal(1, feb.Size.Operable); Assert.Empty(feb.Size.OperableWhy);
        Assert.All(v.Alternatives.Where(a => a.Legs[0].Expiration == "2027-03-05"), a => { Assert.Equal(0, a.Size.Operable); Assert.Contains(a.Size.OperableWhy, w => w.StartsWith("Plazo")); });
        v = Run(new() { Intent = "alcista", Gestion = SearchCases.Plan }, SearchCases.Input(SearchCases.Feb.Value) with { Book = null }); Assert.All(v.Alternatives, a => { Assert.Equal(0, a.Size.Operable); Assert.Contains("libro de Paper", a.Size.OperableWhy[0]); });
    }

    [Fact]
    public void Una_horquilla_que_se_come_el_objetivo_deja_cero_y_cero_vale()
    {
        var v = Run(new() { Intent = "volatilidad_baja", Gestion = SearchCases.Plan }, SearchCases.Input(SearchCases.Chain("2027-02-05", m => 0.6)));
        Assert.Empty(v.Alternatives); Assert.Contains("ninguna pasa", v.Summary); Assert.Contains(v.Discards, d => d.Reason is "liquidez" or "costo"); Assert.Equal("esperar", v.Wait.Kind); Assert.Equal(0, v.Pass.ResultUsd); Assert.Empty(v.Trace.Shown); Assert.Equal(v.Looked, v.Trace.Discards.Values.Sum());
    }

    [Fact]
    public void El_plan_es_de_cada_busqueda_y_sin_plan_no_hay_objetivo()
    {
        var a = Run(new() { Intent = "alcista", ExitOn = "2027-01-12" }).Alternatives; Assert.All(a, x => { Assert.Null(x.Target); Assert.Null(x.Stop); Assert.Equal("2027-01-12", x.Dates.Planned); Assert.Null(x.RoundTripPctOfTarget); });
        Assert.Equal((21, 20, 21), (new TradePlan(ExitDte: 21).Rules(39).ExitDte, new TradePlan(TermPct: 50).Rules(39).ExitDte, new TradePlan(ExitDte: 21, TermPct: 50).Rules(39).ExitDte)); Assert.Null(new TradePlan(50).Rules(39).ExitDte);
        Assert.NotNull(new TradePlan(TermPct: 101).Problem);
    }

    [Fact]
    public void Evitar_eventos_descarta_y_dice_cuantas()
    {
        var with = Run(new() { Intent = "alcista", ExitOn = "2027-01-12" }); Assert.All(with.Alternatives, a => Assert.Equal("Empleo", Assert.Single(a.Events.Crossed).Name)); Assert.Equal("2027-01-08", with.Wait.ReviewOn);
        var without = Run(new() { Intent = "alcista", ExitOn = "2027-01-12", AvoidEvents = true }); Assert.Empty(without.Alternatives); Assert.True(without.Discards.Single(d => d.Reason == "evento").Count > 0);
        Assert.NotEmpty(Run(new() { Intent = "alcista", ExitOn = "2027-01-06", AvoidEvents = true }).Alternatives);
    }

    [Fact]
    public void Una_propia_que_excede_da_cero_contratos_y_la_mas_ancha_que_entra()
    {
        ReviewLeg L(string side, string type, double k) => new(side, 1, 100, type, k, "2027-02-05");
        var v = Run(new() { Intent = "rango", Gestion = SearchCases.Plan, Legs = new() { L("SELL", "PUT", 710), L("BUY", "PUT", 690), L("SELL", "CALL", 762), L("BUY", "CALL", 782) } }); var p = v.Proposal!;
        Assert.Equal((0, 0), (p.Seen!.Size.ByRisk, p.Seen.Size.Operable)); Assert.Contains("límite es 500", p.Exceeds); Assert.Contains("cero contratos", p.Exceeds);
        double wide = p.Smaller!.Legs[0].Strike!.Value - p.Smaller.Legs[1].Strike!.Value; Assert.InRange(wide, 4, 10); Assert.Equal((710d, 762d), (p.Smaller.Legs[0].Strike!.Value, p.Smaller.Legs[2].Strike!.Value)); Assert.True(p.Smaller.Risk.MaxLossUsd <= 500);
        v = Run(new() { Intent = "rango", Legs = new() { L("SELL", "CALL", 762) } }); Assert.Contains("sin tope", v.Proposal!.Exceeds); Assert.Equal(0, v.Proposal.Seen!.Size.ByRisk); Assert.Null(v.Proposal.Smaller); Assert.Null(v.Proposal.Seen.Risk.MaxLossUsd);
    }

    [Fact]
    public void Ensanchar_dice_cuanto_credito_y_cuanto_riesgo()
    {
        ReviewLeg L(string side, double k) => new(side, 1, 100, "PUT", k, "2027-02-05"); var v = Run(new() { Intent = "alcista", Gestion = SearchCases.Plan, Legs = new() { L("SELL", 715), L("BUY", 711) } }); var w = v.Proposal!.Seen!.Variants.Single(x => x.Kind == "ensanchar");
        Assert.Equal(706, w.Legs[1].Strike); Assert.Equal(500, w.CashChangeUsd!.Value + w.RiskChangeUsd!.Value, 2); Assert.True(w.CashChangeUsd > 0); Assert.False(w.Fits); Assert.NotNull(w.Limit);
        var longer = v.Proposal.Seen.Variants.Single(x => x.Kind == "alargar"); Assert.All(longer.Legs, l => Assert.Equal("2027-03-05", l.Expiration)); Assert.Equal(5, longer.CaseChange.Count);
    }

    [Fact]
    public void Sin_datos_o_con_datos_malos_lo_dice()
    {
        var v = Run(new() { Underlying = "QQQ" }); Assert.Equal("sin_datos", v.Quality); Assert.Contains("QQQ", v.Missing[0]); Assert.Empty(v.Alternatives); Assert.Equal("pasar", v.Pass.Kind);
        Assert.Equal("sin_datos", Run(new(), SearchCases.Input()).Quality);
        Assert.Equal("sin_datos", Run(new(), SearchCases.Input(SearchCases.Feb.Value with { SpotIsClose = true })).Quality);
        // Cerrado: se estudia, no se opera.
        var night = SearchCases.Chain("2027-02-05", at: new DateTime(2026, 12, 29, 2, 0, 0, DateTimeKind.Utc)); v = Run(new() { Intent = "alcista", Gestion = SearchCases.Plan }, SearchCases.Input(night) with { Now = new DateTime(2026, 12, 29, 2, 0, 5, DateTimeKind.Utc) });
        Assert.Equal("con_reservas", v.Quality); Assert.NotEmpty(v.Alternatives); Assert.All(v.Alternatives, a => Assert.Equal(0, a.Size.Operable)); Assert.Equal("2026-12-29", v.Wait.ReviewOn);
        // Una curva dudosa se nombra: «parcial» sin motivo no sirve.
        var thin = SearchCases.Chain("2027-02-05", change: r => Math.Abs(r.Strike - SearchCases.Spot) > 12 ? r with { Bid = 0 } : r); v = Run(new() { Intent = "alcista", MovePct = 2 }, SearchCases.Input(thin)); Assert.Equal("parcial", v.Quality); Assert.Contains(v.Missing, m => m.StartsWith("Curva del 2027-02-05"));
        // Puntas viejas con la bolsa abierta.
        var old = SearchCases.Chain("2027-02-05", change: r => r with { QuotedAt = SearchCases.At.AddMinutes(-10) }); Assert.Equal("con_reservas", Run(new() { Intent = "alcista" }, SearchCases.Input(old)).Quality);
        // Una pata sin compra se cuenta aparte.
        var hole = SearchCases.Chain("2027-02-05", change: r => r.Strike == 720 && r.Type == "P" ? r with { Bid = null } : r); v = Run(new() { Intent = "alcista" }, SearchCases.Input(hole)); Assert.True(v.Discards.Single(d => d.Reason == "sin_precio").Count > 0); Assert.DoesNotContain(v.Alternatives.SelectMany(a => a.Legs), l => l is { Type: "PUT", Strike: 720 });
    }

    [Fact]
    public void Dos_busquedas_a_la_vez_no_se_mezclan_y_repetir_da_lo_mismo()
    {
        static string Key(SearchView v) => string.Join("\n", v.Alternatives.Select(a => string.Join("|", a.Legs) + string.Join(",", a.Cases))) + v.Looked;
        var asks = new[] { "alcista", "bajista", "rango", "movimiento" }; var alone = asks.Select(i => Key(Run(new() { Intent = i, Gestion = SearchCases.Plan }))).ToArray(); var together = new string[4];
        Parallel.For(0, 4, i => together[i] = Key(Run(new() { Intent = asks[i], Gestion = SearchCases.Plan }))); Assert.Equal(alone, together);
    }

    [Fact]
    public void Valor_relativo_encuentra_una_punta_corrida_y_nada_en_una_curva_lisa()
    {
        Assert.Empty(Run(new() { Intent = "valor_relativo" }).Alternatives);
        // La put 715 se vende 0,60 más cara que su curva.
        var odd = SearchCases.Chain("2027-02-05", change: r => r.Strike == 715 && r.Type == "P" ? r with { Bid = r.Bid + 0.6, Ask = r.Ask + 0.6 } : r); var v = Run(new() { Intent = "valor_relativo" }, SearchCases.Input(odd));
        Assert.NotEmpty(v.Alternatives); Assert.All(v.Alternatives, a => { Assert.Contains(a.Legs, l => l is { Side: "SELL", Type: "PUT", Strike: 715 }); Assert.True(a.CurveGapUsd > a.RoundTripUsd); });
    }

    [Theory]
    [InlineData("comprar", null, null, null)] [InlineData("", "2026-12-28", null, null)] [InlineData("", "mañana", null, null)] [InlineData("", null, 0d, null)] [InlineData("", null, null, -5d)]
    public void Un_pedido_imposible_se_rechaza(string intent, string? exit, double? move, double? loss) => Assert.NotNull(TradeSearch.Problem(new() { Intent = intent, ExitOn = exit, MovePct = move, MaxLossUsd = loss }, new DateOnly(2026, 12, 28)));

    [Fact]
    public void Los_vencimientos_se_eligen_despues_de_la_salida()
    {
        var all = Enumerable.Range(1, 120).Select(d => (new DateOnly(2026, 12, 28).AddDays(d), d)).Where(x => x.Item1.DayOfWeek == DayOfWeek.Friday).Select(x => (x.Item1.ToString("yyyy-MM-dd"), x.d)).ToList(); var today = new DateOnly(2026, 12, 28);
        var dte = TradeSearchService.Choose(all, new() { Gestion = SearchCases.Plan }, today).Select(e => DateOnly.Parse(e).DayNumber - today.DayNumber).ToList(); Assert.Equal(3, dte.Count); Assert.All(dte, d => Assert.True(d > 21)); Assert.Contains(dte, d => d is >= 30 and <= 45);
        Assert.All(TradeSearchService.Choose(all, new() { ExitOn = "2027-02-10" }, today), e => Assert.True(string.CompareOrdinal(e, "2027-02-10") > 0)); Assert.Equal(new[] { "2027-01-29" }, TradeSearchService.Choose(all, new() { Expirations = new() { "2027-01-29" } }, today));
    }
}
