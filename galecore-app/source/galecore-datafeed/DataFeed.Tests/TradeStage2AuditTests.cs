using System.Text.Json;
using DataFeed.Application.App.Trade;
using Xunit;

namespace DataFeed.Tests;

/// <summary>Lo que encontró la auditoría 4 en el buscador, los escenarios y el estrés (WS-0157). Cadenas e importes inventados.</summary>
public class TradeStage2AuditTests
{
    private const string Near = "2027-01-29", Far = "2027-02-19";
    private static readonly Lazy<TradeChain> Jan = new(() => SearchCases.Chain(Near)), Feb = new(() => SearchCases.Chain(Far));
    private static ReviewLeg L(string side, string type, double k, string exp = Near) => new(side, 1, 100, type, k, exp);
    private static SearchView Search(SearchRequest q, params TradeChain[] chains) => TradeSearch.Build(q, SearchCases.Input(chains.Length > 0 ? chains : new[] { Jan.Value, Feb.Value }));
    private static SearchProposal Own(params ReviewLeg[] legs) => Search(new() { Intent = "rango", Gestion = SearchCases.Plan, Legs = legs.ToList() }).Proposal!;

    // ── Riesgo sin tope ──

    [Fact]
    public void Un_call_vendido_que_vence_despues_de_su_compra_no_tiene_tope()
    {
        foreach (var legs in new[] { new[] { L("SELL", "CALL", 740, Far), L("BUY", "CALL", 740) }, new[] { L("SELL", "CALL", 750), L("BUY", "PUT", 700, Far) }, new[] { L("SELL", "CALL", 750) } })
        {
            var p = Own(legs); var a = p.Seen!; Assert.Contains("sin tope", p.Exceeds); Assert.Equal((0, 0), (a.Size.ByRisk, a.Size.Operable)); Assert.Contains(a.Size.OperableWhy, w => w.Contains("sin tope"));
            Assert.Null(a.Risk.MaxLossUsd); Assert.Contains("sin tope", a.Risk.MaxLossMissing); Assert.DoesNotContain("dos vencimientos", a.Risk.MaxLossMissing + a.Risk.BuyingPower.Note); Assert.NotEqual("call_calendar", a.Structure); Assert.Null(p.Smaller);
        }
        Assert.Equal("ilimitado", PositionReview.Bounds(new[] { L("SELL", "CALL", 740, Far), L("BUY", "CALL", 740) }, -500, 0, 0, null).Worst.Limit); Assert.Equal("depende_de_pata_larga", PositionReview.Bounds(new[] { L("SELL", "CALL", 740), L("BUY", "CALL", 740, Far) }, -500, 0, 0, null).Worst.Limit);
    }

    [Fact]
    public void Con_dos_vencimientos_cubiertos_cuenta_tambien_la_distancia_entre_strikes()
    {
        var a = Own(L("SELL", "CALL", 745), L("BUY", "CALL", 745, Far)).Seen!; Assert.Equal("call_calendar", a.Structure); Assert.Null(a.Risk.MaxLossUsd); Assert.Contains("dos vencimientos", a.Risk.MaxLossMissing);
        // Vendida 740 contra 750 comprada: además de lo pagado o cobrado, pueden faltar los 10 dólares del medio.
        var p = Own(L("SELL", "CALL", 740), L("BUY", "CALL", 750, Far)); Assert.InRange(1000 - p.Seen!.CashUsd + 2.6, 501, 5000); Assert.Contains($"puede perder {1000 - p.Seen.CashUsd + 2.6:0} USD", p.Exceeds);
        // Un put que queda solo pierde hasta su strike entero.
        p = Own(L("SELL", "PUT", 700, Far), L("BUY", "PUT", 700)); Assert.Contains("cero contratos", p.Exceeds); Assert.True(p.Seen!.Risk.MaxLossUsd > 69_000);
    }

    // ── Vigencia ──

    [Fact]
    public void Con_puntas_de_dos_horas_nada_es_operable()
    {
        var old = SearchCases.Chain("2027-02-05", change: r => r with { QuotedAt = SearchCases.At.AddHours(-2) }); var v = Search(new() { Intent = "alcista", Gestion = SearchCases.Plan }, old);
        Assert.NotEmpty(v.Alternatives); Assert.All(v.Alternatives, a => { Assert.Equal(0, a.Size.Operable); Assert.Contains(a.Size.OperableWhy, w => w.StartsWith(PaperAccount.LegsCheck)); Assert.DoesNotContain(a.Size.OperableWhy, w => w.Contains("no son vigentes")); });
    }

    [Fact]
    public void Sin_alternativas_y_con_todo_viejo_no_es_completa()
    {
        var v = Search(new() { Intent = "volatilidad_baja", Gestion = SearchCases.Plan }, SearchCases.Chain("2027-02-05", m => 0.6, change: r => r with { QuotedAt = SearchCases.At.AddHours(-2) }));
        Assert.Empty(v.Alternatives); Assert.Equal("con_reservas", v.Quality); Assert.Equal(SearchCases.At.AddHours(-2), v.OldestQuoteAt); Assert.Contains(v.Missing, m => m.Contains("no son vigentes"));
        v = Search(new() { Intent = "volatilidad_baja", Gestion = SearchCases.Plan }, SearchCases.Chain("2027-02-05", m => 0.6)); Assert.Empty(v.Alternatives); Assert.NotEqual("con_reservas", v.Quality);
    }

    // ── Buscador ──

    [Fact]
    public void La_horquilla_de_entrada_se_cuenta_una_sola_vez()
    {
        // Spread de 5 que se paga 4,80 y vale 4,70 al medio: en su mejor caso quedan 20 − 10 de salir − 2,60 de comisiones.
        TradeChain Two(double ask) => SearchCases.Chain("2027-02-05", change: r => r.Strike is not (735 or 740) ? null : r.Type == "P" ? r : r.Strike == 735 ? r with { Bid = ask - 0.10, Ask = ask } : r with { Bid = 10, Ask = 10.10 });
        int Dropped(double ask) => Search(new() { Intent = "alcista", MovePct = 2, ExitOn = "2027-01-15" }, Two(ask)).Discards.SingleOrDefault(d => d.Reason == "sin_ganancia")?.Count ?? 0;
        Assert.Equal(0, Dropped(14.80)); Assert.Equal(1, Dropped(14.90));
    }

    [Fact]
    public void La_mas_chica_de_un_condor_desparejo_no_agranda_ningun_ala()
    {
        var p = Own(L("SELL", "PUT", 710), L("BUY", "PUT", 705), L("SELL", "CALL", 762), L("BUY", "CALL", 782)); var s = p.Smaller!.Legs;
        Assert.Equal(705, s[1].Strike); Assert.InRange(s[3].Strike!.Value - 762, 4, 19); Assert.True(p.Smaller.Risk.MaxLossUsd <= 500);
    }

    [Fact]
    public void Nunca_lee_mas_de_cuatro_vencimientos_y_se_corta_si_nadie_espera()
    {
        var all = Enumerable.Range(1, 20).Select(i => (new DateOnly(2026, 12, 28).AddDays(7 * i).ToString("yyyy-MM-dd"), 7 * i)).ToList(); var today = new DateOnly(2026, 12, 28); var four = all.Take(4).Select(e => e.Item1).ToList(); var legs = all.Skip(10).Take(4).Select(e => L("BUY", "CALL", 740, e.Item1)).ToList();
        Assert.Contains("contando los de tu estructura", TradeSearch.Problem(new() { Expirations = four, Legs = legs }, today)); Assert.Null(TradeSearch.Problem(new() { Expirations = four, Legs = new() { L("BUY", "CALL", 740, four[0]) } }, today));
        var chosen = TradeSearchService.Choose(all, new() { Legs = legs.Take(3).ToList() }, today); Assert.Equal(4, chosen.Count); Assert.All(legs.Take(3), l => Assert.Contains(l.Expiration, chosen));
        using var gone = new CancellationTokenSource(); gone.Cancel(); Assert.Throws<OperationCanceledException>(() => TradeSearch.Build(new() { Intent = "alcista" }, SearchCases.Input(Jan.Value), null, gone.Token));
    }

    // ── Pedidos rotos ──

    [Fact]
    public void Un_nan_o_un_elemento_vacio_se_rechaza_con_motivo()
    {
        foreach (var p in new TradePlan[] { new(double.NaN), new(StopPct: double.NaN), new(TermPct: double.NaN), new(double.PositiveInfinity) }) Assert.NotNull(p.Problem); Assert.Null(new TradePlan(50, 100, 21, 50).Problem);
        var web = new JsonSerializerOptions(JsonSerializerDefaults.Web); string leg = """{"side":"BUY","quantity":1,"multiplier":100,"type":"PUT","strike":711,"expiration":"2027-02-05"}""";
        foreach (var body in new[] { """{"structures":[null]}""", """{"structures":null}""", """{"structures":[{"id":"a","legs":[null]}]}""", """{"structures":[{"id":"a","legs":null}]}""", $$"""{"structures":[{"id":"a","legs":[{{leg}}]}],"own":[null]}""", $$"""{"structures":[{"id":"a","legs":[{{leg}}]}],"own":[{"name":"x","nodes":[null]}]}""" })
            Assert.NotNull(Scenarios.Problem(JsonSerializer.Deserialize<ScenarioRequest>(body, web)!, ScenarioCases.At));
        Assert.NotNull(TradeSearch.Problem(JsonSerializer.Deserialize<SearchRequest>("""{"legs":[null]}""", web)!, new(2026, 12, 28)));
    }

    [Fact]
    public void Un_vencimiento_fuera_del_calendario_se_rechaza()
    {
        string? P(string e) => Scenarios.Problem(new() { Structures = new() { ScenarioCases.Structure("a", ScenarioCases.Condor(e)) } }, ScenarioCases.At);
        Assert.Contains("9999", P("9999-12-31")); Assert.NotNull(P("2029-01-19")); Assert.Null(P("2028-12-15"));
    }

    [Fact]
    public void Una_parte_del_plazo_en_una_abierta_exige_la_fecha_de_entrada()
    {
        var s = ScenarioCases.Structure("a", ScenarioCases.Condor(), plan: new(50, 100, null, 50)) with { Open = true, EntryCashUsd = 160 }; string? P(ScenarioStructure x) => Scenarios.Problem(new() { Structures = new() { x } }, ScenarioCases.At);
        Assert.Contains("fecha de entrada", P(s)); Assert.Null(P(s with { EntryAt = ScenarioCases.At.AddDays(-10) })); Assert.Null(P(s with { Gestion = ScenarioCases.Plan })); Assert.Null(P(s with { Open = false }));
    }

    // ── Escenarios ──

    [Fact]
    public void Lo_que_paper_rechaza_no_es_operable_en_escenarios()
    {
        var m = ScenarioCases.Market(); string E = "2027-02-05"; ScenarioCaseView V(ScenarioMarket x, List<ReviewLeg> legs, double? cash = null) => ScenarioCases.Run(x, ScenarioCases.Structure("a", legs) with { EntryCashUsd = cash }).Cases[0];
        void No(ScenarioCaseView v, string why) { Assert.False(v.Operable); Assert.Contains(v.OperableWhy, w => w.Contains(why)); }
        No(V(m, new() { L("SELL", "CALL", 763, E) }), "no tiene límite"); No(V(m, new() { L("SELL", "PUT", 705, E), L("BUY", "PUT", 690, E) }), "Pérdida máxima"); No(V(m, ScenarioCases.Condor("2027-01-08")), "Plazo");
        // La put vendida no tiene comprador.
        var chain = m.Quotes[E]; var hollow = m with { Quotes = new Dictionary<string, TradeChain> { [E] = chain with { Rows = chain.Rows.Select(r => r is { Strike: 700, Type: "P" } ? r with { Bid = 0 } : r).ToList() } } }; No(V(hollow, new() { L("SELL", "PUT", 700, E), L("BUY", "PUT", 695, E) }), "Ganancia posible");
        // El mismo control con el libro, la cuenta y el precio que eligió.
        No(V(m with { Paper = ScenarioCases.Paper with { Book = new() { EntryDates = new() { "2026-12-28" } } } }, ScenarioCases.Condor()), "Una entrada por día"); No(V(m with { Paper = ScenarioCases.Paper with { Account = new("distinta", "La cuenta no coincide.", m.At) } }, ScenarioCases.Condor()), "Cuenta");
        No(V(m, ScenarioCases.Condor(), 400), "lejos del mercado"); Assert.True(V(m, ScenarioCases.Condor()).Operable);
        // Sin el libro no se sabe: no es operable.
        foreach (var blind in new[] { null, ScenarioCases.Paper with { Book = null }, ScenarioCases.Paper with { Broker = null } }) No(V(m with { Paper = blind }, ScenarioCases.Condor()), "Sin verificar");
    }

    [Fact]
    public void Una_estructura_que_no_se_puede_valuar_no_cambia_las_historias_de_la_otra()
    {
        var m = ScenarioCases.Market(); var good = ScenarioCases.Structure("a", ScenarioCases.Condor(Near)); var alone = ScenarioCases.Run(m, good); var both = ScenarioCases.Run(m, good, ScenarioCases.Structure("b", ScenarioCases.Condor("2027-12-17")));
        Assert.False(both.Cases[1].Analyzable); Assert.Equal(JsonSerializer.Serialize(alone.Stories), JsonSerializer.Serialize(both.Stories)); Assert.Equal(JsonSerializer.Serialize(alone.Cases[0]), JsonSerializer.Serialize(both.Cases[0]));
        Assert.Contains(both.Assumptions, a => a.StartsWith("Las historias llegan al 08/01"));
        // Con otra que sí se puede valuar el recorrido llega a la última salida, y la respuesta lo dice.
        Assert.Contains(ScenarioCases.Run(m, good, ScenarioCases.Structure("b", ScenarioCases.Condor())).Assumptions, a => a.StartsWith("Las historias llegan al 15/01"));
    }

    [Fact]
    public void Un_objetivo_ya_cumplido_se_fecha_en_una_rueda()
    {
        // Domingo 27/12: el viernes 25 no hubo rueda.
        var m = ScenarioCases.Market(at: new DateTime(2026, 12, 27, 18, 0, 0, DateTimeKind.Utc), open: false); var v = ScenarioCases.Run(m, ScenarioCases.Structure("a", ScenarioCases.Condor()) with { Open = true, EntryCashUsd = 480 });
        Assert.Equal(("objetivo", "2026-12-24"), (v.Of("quieto").Exit.Kind, v.Of("quieto").Exit.Date)); Assert.Equal("2026-12-28", v.Stories[0].Path[0].Date);
    }

    [Fact]
    public void Una_salida_en_feriado_pasa_a_la_rueda_siguiente()
    {
        // 18/01/2027: Martin Luther King.
        var v = ScenarioCases.Run(ScenarioCases.Market(), ScenarioCases.Structure("a", ScenarioCases.Condor(), "2027-01-18", new(50, 100, 10))); Assert.Equal(("2027-01-18", "2027-01-19"), (v.Cases[0].Dates.Planned, v.Cases[0].Dates.PlannedSession));
        Assert.All(v.Stories, s => { Assert.Equal("2027-01-19", s.Path[^1].Date); Assert.DoesNotContain(s.Path, d => d.Date == "2027-01-18"); }); Assert.Equal(("fecha", "2027-01-19"), (v.Of("quieto").Exit.Kind, v.Of("quieto").Exit.Date));
        Assert.Equal("2027-01-19", Search(new() { Intent = "alcista", ExitOn = "2027-01-18" }).CompareOn);
    }

    [Fact]
    public void Un_evento_el_dia_de_la_salida_se_atraviesa_salvo_que_salga_despues_del_cierre()
    {
        var m = ScenarioCases.Market(); var v = ScenarioCases.Run(m, ScenarioCases.Structure("a", ScenarioCases.Condor(), "2027-01-08")); var e = Assert.Single(v.Cases[0].Events.Crossed); Assert.Equal("Empleo", e.Name); Assert.Contains("día de salida", e.Note);
        var last = v.Of("quieto").Points[^1]; Assert.Equal(("salida", "2027-01-08"), (last.Role, last.Date)); Assert.Contains(last.Events, x => x.StartsWith("Empleo"));
        v = ScenarioCases.Run(m with { Events = new[] { new TradeEvent("Dato tarde", "macro", "2027-01-08", "16:30", 11, "inventada") } }, ScenarioCases.Structure("a", ScenarioCases.Condor(), "2027-01-08"));
        Assert.Empty(v.Cases[0].Events.Crossed); Assert.Single(v.Cases[0].Events.AfterExit); Assert.All(v.Stories, s => Assert.All(s.Path, d => Assert.Empty(d.Events)));
    }

    [Fact]
    public void Objetivo_y_stop_en_la_misma_rueda_muestran_el_stop_aunque_cierre_en_el_objetivo()
    {
        // Straddle que vence ese día: SPY cruza el strike, donde no vale nada, y cierra lejos.
        var legs = new List<ReviewLeg> { L("BUY", "PUT", 740, "2027-01-08"), L("BUY", "CALL", 740, "2027-01-08") }; var m = ScenarioCases.Market(); var c = Scenarios.CaseOf(ScenarioCases.Structure("a", legs, plan: new(50, 50, 0)), m);
        var r = Scenarios.Build(m, new[] { c }, new[] { new ScenarioOwnStory("Cruza", new() { new("2027-01-07", -2), new("2027-01-08", 4) }) }).Of("tuya_1");
        Assert.Equal(("stop", "ambiguo", "2027-01-08"), (r.Exit.Kind, r.Exit.Order, r.Exit.Date)); Assert.True(r.Exit.NetUsd < 0 && r.HeldNetUsd > 0); Assert.Contains("no se sabe cuál fue antes", r.Reads);
    }

    // ── Estrés ──

    [Fact]
    public void La_posicion_paper_entra_una_sola_vez()
    {
        var m = ScenarioCases.Market(); var mine = ScenarioCases.Structure("mia", ScenarioCases.Condor()) with { Open = true, EntryCashUsd = 160 }; var held = Scenarios.CaseOf(mine with { Id = "paper-1" }, m).Position; var notes = new List<string>();
        var (kept, bad) = Scenarios.Apart(new() { mine with { Legs = Enumerable.Reverse(mine.Legs).ToList() }, mine with { Id = "nueva", Open = false } }, held, notes); Assert.Null(bad); Assert.Equal("nueva", Assert.Single(kept).Id); Assert.Single(notes);
        (kept, bad) = Scenarios.Apart(new() { mine with { Id = "paper-1" } }, held, notes); Assert.Empty(kept); Assert.Null(bad);
        Assert.Contains("identificador", Scenarios.Apart(new() { mine with { Id = "paper-1", Open = false } }, held, notes).Problem); Assert.Single(Scenarios.Apart(new() { mine }, null, notes).Kept);
    }

    [Fact]
    public void Sin_saber_si_hay_una_posicion_lo_abierto_no_es_cero()
    {
        var m = ScenarioCases.Market(); var plus = Scenarios.CaseOf(ScenarioCases.Structure("nueva", ScenarioCases.Condor()), m); var v = ScenarioStress.Build(m, Array.Empty<ScenarioCase>(), new[] { plus }, new[] { ScenarioStress.NoPaper(false) }, false);
        Assert.All(v.Rows, r => { Assert.Null(r.OpenUsd); Assert.Null(r.TotalUsd); Assert.NotNull(r.NewUsd); }); Assert.Null(v.OpenMaxLossUsd); Assert.Null(v.TotalMaxLossUsd); Assert.Equal("con_reservas", v.Quality); Assert.Contains("no se sabe", v.Reads); Assert.DoesNotContain(v.Excluded, x => x.Contains("no hay una posición"));
        Assert.Contains("no se sabe", ScenarioStress.Build(new() { At = m.At }, Array.Empty<ScenarioCase>(), Array.Empty<ScenarioCase>(), Array.Empty<string>(), false).Reads);
    }
}
