using System.Text.Json;
using DataFeed.Application.App.Trade;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.Logging.Abstractions;
using Xunit;

namespace DataFeed.Tests;

/// <summary>El radar con series inventadas: qué entra, qué no, y que nada se cuente dos veces.</summary>
public class TradeRadarTests
{
    private static readonly DateTime Now = new(2026, 12, 28, 15, 30, 0, DateTimeKind.Utc);
    private static readonly TradeEvent Jobs = new("Empleo", "macro", "2027-01-08", "08:30", 11, "BLS"), Fed = new("Decisión de la Fed", "fed", "2027-01-27", "14:00", 30, "Reserva Federal");

    /// <summary>460 ruedas hasta el 28/12/2026. <paramref name="last"/>: por cuánto se multiplica el último valor de una serie.</summary>
    private static TradeState State(Dictionary<string, double>? last = null, int fall = 0, List<TradeEvent>? events = null, string health = "ok", DateTime? at = null)
    {
        var days = new List<string>(); for (var d = new DateOnly(2026, 12, 28); days.Count < 460; d = d.AddDays(-1)) if (PositionReview.Trades(d)) days.Insert(0, d.ToString("yyyy-MM-dd"));
        var bars = TradeUniverse.All.Select((s, k) => (s, k)).ToDictionary(x => x.s.Symbol, x => days.Select((d, i) =>
        {
            double drop = x.s.Symbol == "SPY" ? -0.01 * Math.Max(0, i - (459 - fall)) : 0, c = 100 * Math.Exp(0.0002 * i + 0.01 * Math.Sin(i * (0.9 + x.k * 0.07)) + 0.006 * Math.Cos(i * (2.3 + x.k * 0.05)) + drop); if (i == 459 && last?.GetValueOrDefault(x.s.Symbol) is > 0 and var m) c *= m;
            return new DailyBar(d, c, c + 0.5, c - 0.5, c, 1000);
        }).ToList());
        return TradeStateBuilder.Build(new() { Bars = bars, GeneratedAt = at ?? Now, MarketPhase = "abierto", Partial = true, Events = events ?? new(), Health = new() { new("Precio diario de SPY", health, "2026-12-28", null) } });
    }

    [Fact]
    public void Un_dia_comun_queda_vacio_y_eso_vale()
    {
        var v = TradeRadar.Build(State(), Array.Empty<TradeChain>(), Now); Assert.Empty(v.Findings); Assert.Contains("Nada", v.Summary); Assert.Equal("completa", v.Quality); Assert.NotNull(v.Today.MovePct); Assert.Equal("sin_causa", v.Today.Kind); Assert.Contains("Sin causa demostrada", v.Today.Text);
    }

    [Fact]
    public void Vix_y_vvix_son_un_solo_hallazgo()
    {
        var s = State(new() { ["VIX"] = 1.6, ["VVIX"] = 1.6 }); Assert.Equal("se separa", s.Relations.Single(r => r.Symbol == "VVIX").State);
        var f = Assert.Single(TradeRadar.Build(s, Array.Empty<TradeChain>(), Now).Findings); Assert.Equal("volatilidad_implicita", f.Id); Assert.Contains(f.SameOrigin, x => x.Contains("VVIX")); Assert.Contains(f.SameOrigin, x => x.Contains("VIX / VIX de 3 meses"));
        Assert.DoesNotContain(f.Confirms.Concat(f.Contradicts), x => x.Origin == f.Origin); Assert.NotEmpty(f.Contradicts); Assert.Equal("2026-12-28", f.Baseline.Since); Assert.NotNull(f.Baseline.Value); Assert.Equal("I1", f.Study!.Id); Assert.Equal("volatilidad_baja", f.Lead.Search.Intent);
        // Sólo el VVIX: entra por el estudio de brechas y vale cinco ruedas (el 1/1 no hay).
        f = Assert.Single(TradeRadar.Build(State(new() { ["VVIX"] = 1.6 }), Array.Empty<TradeChain>(), Now).Findings); Assert.Equal(("I3", 21), (f.Study!.Id, f.Study.Cases)); Assert.Equal(new DateTime(2027, 1, 4, 21, 0, 0, DateTimeKind.Utc), f.ValidUntil);
    }

    [Fact]
    public void Lo_que_no_paso_los_estudios_queda_afuera_y_se_nombra()
    {
        var v = TradeRadar.Build(State(new() { ["TLT"] = 1.12, ["USO"] = 0.8 }), Array.Empty<TradeChain>(), Now); Assert.Empty(v.Findings);
        Assert.Contains(v.LeftOut, l => l.Why.Contains("I3")); Assert.Contains(v.LeftOut, l => l.Why.Contains("I1")); Assert.Equal(v.LeftOut.Count, v.LeftOut.Select(l => l.Name).Distinct().Count());
    }

    [Fact]
    public void Una_caida_es_un_solo_hallazgo_y_dice_que_la_contradice()
    {
        var f = Assert.Single(TradeRadar.Build(State(fall: 12), Array.Empty<TradeChain>(), Now).Findings, x => x.Id == "lejos_del_maximo"); Assert.NotEmpty(f.SameOrigin); Assert.NotEmpty(f.Contradicts); Assert.DoesNotContain(f.Confirms, c => c.Origin == f.Origin); Assert.True(string.CompareOrdinal(f.Baseline.Since, "2026-12-28") <= 0);
    }

    [Fact]
    public void Un_hallazgo_vence_solo()
    {
        var s = State(new() { ["VIX"] = 1.6 }); var f = Assert.Single(TradeRadar.Build(s, Array.Empty<TradeChain>(), Now).Findings); Assert.Equal(new DateTime(2026, 12, 28, 21, 0, 0, DateTimeKind.Utc), f.ValidUntil);
        // Con la vela de hoy atrasada no se inventa el cambio.
        var old = TradeRadar.Build(State(new() { ["VIX"] = 1.6 }, health: "stale"), Array.Empty<TradeChain>(), Now); Assert.Equal("sin_datos", old.Quality); Assert.Empty(old.Findings); Assert.Contains("falta la vela", old.Missing[0]);
    }

    /// <summary>La rueda del dato con <paramref name="extra"/> de desvío propio, y las vecinas parejas.</summary>
    private static TradeChain[] Week(double extra) => new[] { "2027-01-06", "2027-01-07", "2027-01-08", "2027-01-11" }.Select(e =>
    {
        double t = (ReviewPricing.CloseOf(DateOnly.Parse(e)) - Now).TotalDays / 365, w = 0.13 * 0.13 * t + (string.CompareOrdinal(e, "2027-01-08") >= 0 ? extra * extra : 0); return SearchCases.Chain(e, _ => 0.01, Math.Sqrt(w / t), Now);
    }).ToArray();

    [Fact]
    public void La_rueda_del_dato_entra_solo_si_descuenta_mas_que_la_vecina_y_vence_al_salir()
    {
        var s = State(events: new() { Jobs, Fed }); var f = Assert.Single(TradeRadar.Build(s, Week(0.012), Now).Findings); Assert.Equal(("evento_descontado", "2027-01-08"), (f.Id, f.Lead.Search.ExitOn)); Assert.Null(f.Study);
        Assert.InRange(f.Value!.Value, 1.2, 1.6); Assert.True(f.Baseline.Value < 1); Assert.Equal(new DateTime(2027, 1, 8, 13, 30, 0, DateTimeKind.Utc), f.ValidUntil); Assert.Contains("no se sabe si ese precio es caro", f.Contradicts[0].Text);
        Assert.Empty(TradeRadar.Build(s, Week(0), Now).Findings); Assert.Empty(TradeRadar.Build(s, Week(0.012).Take(1).ToArray(), Now).Findings);
        // Con dos datos en la misma rueda no se le atribuye a ninguno.
        Assert.Empty(TradeRadar.Build(State(events: new() { Jobs, new("Inflación (CPI)", "macro", "2027-01-08", "08:30", 11, "BLS") }), Week(0.012), Now).Findings);
        Assert.Equal(new[] { "2027-01-06", "2027-01-07", "2027-01-08", "2027-01-11" }, TradeRadar.Around(new[] { "2027-01-05", "2027-01-06", "2027-01-07", "2027-01-08", "2027-01-11", "2027-01-12" }, "2027-01-08"));
    }

    [Fact]
    public void Un_dato_con_hora_es_compatible_y_no_causa()
    {
        var today = new TradeEvent("Empleo", "macro", "2026-12-28", "08:30", 0, "BLS"); var v = TradeRadar.Build(State(events: new() { today }), Array.Empty<TradeChain>(), Now).Today; Assert.Equal("compatible", v.Kind); Assert.Contains("no prueba", v.Text); Assert.Single(v.Facts);
        Assert.Equal("sin_causa", TradeRadar.Build(State(events: new() { today with { Time = "14:00" } }), Array.Empty<TradeChain>(), Now).Today.Kind); Assert.Equal("sin_causa", TradeRadar.Build(State(events: new() { today with { Time = null } }), Array.Empty<TradeChain>(), Now).Today.Kind);
    }

    [Fact]
    public void Un_dato_de_media_rueda_no_explica_un_cambio_medido_desde_el_cierre_anterior()
    {
        var fed = new TradeEvent("Decisión de la Fed", "fed", "2026-12-28", "10:00", 0, "Reserva Federal"); var v = TradeRadar.Build(State(events: new() { fed }), Array.Empty<TradeChain>(), Now).Today;
        Assert.Equal("sin_causa", v.Kind); Assert.DoesNotContain("compatible", v.Text); Assert.Contains("cierre anterior", v.Text); Assert.Contains("Fed", Assert.Single(v.Facts));
    }

    [Fact]
    public void Una_caida_con_el_vix_arriba_no_son_fuentes_independientes()
    {
        var v = TradeRadar.Build(State(new() { ["VIX"] = 1.6 }, fall: 12), Array.Empty<TradeChain>(), Now); Assert.Equal(2, v.Findings.Count); Assert.DoesNotContain("distintas", v.Summary); Assert.Contains("no confirma", v.Summary);
    }

    [Fact]
    public void Del_hallazgo_al_buscador_da_los_mismos_importes_que_a_mano()
    {
        var web = new JsonSerializerOptions(JsonSerializerDefaults.Web); var x = SearchCases.Input(SearchCases.Feb.Value, SearchCases.Mar.Value);
        var lead = TradeRadar.Build(State(new() { ["VIX"] = 1.6 }), Array.Empty<TradeChain>(), Now).Findings.Single().Lead.Search; var byRadar = JsonSerializer.Deserialize<SearchRequest>(JsonSerializer.Serialize(lead, web), web)!; var byHand = JsonSerializer.Deserialize<SearchRequest>("{\"intent\":\"volatilidad_baja\"}", web)!;
        string a = JsonSerializer.Serialize(TradeSearch.Build(byRadar, x, "1"), web), b = JsonSerializer.Serialize(TradeSearch.Build(byHand, x, "1"), web); Assert.Contains("maxLossUsd", a); Assert.Equal(b, a);
        // El hallazgo de un dato, con su fecha.
        lead = TradeRadar.Build(State(events: new() { Jobs }), Week(0.012), Now).Findings.Single().Lead.Search; byHand = JsonSerializer.Deserialize<SearchRequest>("{\"intent\":\"movimiento\",\"exitOn\":\"2027-01-08\"}", web)!; Assert.Equal(JsonSerializer.Serialize(TradeSearch.Build(byHand, x, "1"), web), JsonSerializer.Serialize(TradeSearch.Build(lead, x, "1"), web));
    }
}

/// <summary>Varios pedidos a la vez comparten la lectura de la cadena.</summary>
public class SearchPhotoTests
{
    private sealed class Market() : TradeMarket(null!, null!, new ConfigurationBuilder().Build(), NullLogger<TradeMarket>.Instance)
    {
        public int Reads;
        internal override async Task<SearchPhoto> ReadPhotoAsync(IReadOnlyList<string> expirations, CancellationToken ct)
        {
            Interlocked.Increment(ref Reads); await Task.Delay(30, ct); return new(DateTime.UtcNow, expirations.Where(e => e != "2027-04-02").Select(e => SearchCases.Feb.Value with { Expiry = SearchCases.Feb.Value.Expiry with { Label = e } }).ToList(), Array.Empty<string>());
        }
    }

    [Fact]
    public async Task La_cadena_se_lee_una_vez_y_cada_uno_recibe_lo_suyo()
    {
        var m = new Market(); string[] both = { "2027-02-05", "2027-03-05" }, one = { "2027-03-05" };
        var r = await Task.WhenAll(m.PhotoAsync(both, default), m.PhotoAsync(both, default), m.PhotoAsync(one, default)); Assert.Equal(1, m.Reads); Assert.Equal(new[] { 2, 2, 1 }, r.Select(x => x.Chains.Count)); Assert.Equal("2027-03-05", r[2].Chains[0].Expiry.Label);
        await m.PhotoAsync(new[] { "2027-02-19" }, default); Assert.Equal(2, m.Reads);
    }
}

public sealed partial class TradePaperAccountTests
{
    [Fact]
    public async Task Lo_que_se_busco_queda_con_la_decision_tambien_al_pasar()
    {
        var (desk, _, broker, store) = Desk(new PaperBook(), new Clock(Now)); var seen = TradeSearch.Build(new() { Intent = "alcista" }, SearchCases.Input(SearchCases.Feb.Value)).Trace;
        await desk.DecideAsync(Ana, Wait("b1", "descartar") with { Search = seen }, default); var kept = store.Lines<TradeDecision>(Ana, "decisiones.jsonl").Items.Single().Search!;
        Assert.Equal((seen.Id, seen.Looked), (kept.Id, kept.Looked)); Assert.Equal(seen.Discards, kept.Discards); Assert.Equal(seen.Shown, kept.Shown); Assert.Equal(0, broker.Submitted);
        await desk.DecideAsync(Ana, Wait("b2"), default); Assert.Null(store.Lines<TradeDecision>(Ana, "decisiones.jsonl").Items[^1].Search);
        await Assert.ThrowsAsync<PracticeException>(() => desk.DecideAsync(Ana, Wait("b3") with { Search = seen with { Shown = Enumerable.Repeat("x", 50).ToList() } }, default));
    }
}
