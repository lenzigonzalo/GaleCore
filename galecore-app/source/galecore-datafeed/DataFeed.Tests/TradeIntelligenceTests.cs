using DataFeed.Application.App.Trade;
using Xunit;

namespace DataFeed.Tests;

/// <summary>Inteligencia de Mercado (WS-0159): límites en dólares, historia de percentiles, evolución y evidencia.</summary>
public class TradeIntelligenceTests
{
    private static readonly (string, double?, double?)[] NoSkew = Array.Empty<(string, double?, double?)>();

    /// <summary>460 ruedas hasta el 24/12/2026. El último tramo de SPY cae fuerte: hay situaciones para leer.</summary>
    private static Dictionary<string, List<DailyBar>> Bars(int fall = 6, int cut = 0)
    {
        var days = new List<string>();
        for (var d = new DateOnly(2026, 12, 24); days.Count < 460; d = d.AddDays(-1)) if (d.DayOfWeek is not (DayOfWeek.Saturday or DayOfWeek.Sunday)) days.Insert(0, d.ToString("yyyy-MM-dd"));
        return TradeUniverse.All.Select((s, k) => (s, k)).ToDictionary(x => x.s.Symbol, x => days.Select((d, i) =>
        {
            double drop = x.s.Symbol == "SPY" ? -0.02 * Math.Max(0, i - (459 - fall)) : 0;
            double c = Math.Round(100 * Math.Exp(0.0002 * i + 0.01 * Math.Sin(i * (0.9 + x.k * 0.07)) + 0.006 * Math.Cos(i * (2.3 + x.k * 0.05)) + drop), 2);
            return new DailyBar(d, c, c + 0.5, c - 0.5, c, 1000);
        }).Take(460 - cut).ToList());
    }

    private static ExpirySummary Expiry(string label, int dte, double? iv, double? straddle) => new(label, dte, 100, iv, straddle, straddle, null, null, null, null, null, null, null, null);
    private static TradeState State(bool blind = false, int fall = 6, int cut = 0, List<ExpirySummary>? term = null, bool partial = false, List<TradeEvent>? events = null, string phase = "", DateTime? at = null, Dictionary<string, int>? sessions = null) => TradeStateBuilder.Build(new TradeInput
    {
        Bars = Bars(fall, cut), GeneratedAt = at ?? DateTime.UnixEpoch, MarketPhase = phase, TermSessions = sessions, Blind = blind, Partial = partial, Events = events ?? new(),
        Term = term ?? new() { Expiry(blind ? "4 días" : "2026-12-28", 4, 10, 1.0), Expiry(blind ? "36 días" : "2027-01-29", 36, 14, 3.5) },
    });
    private static TradeIntelligenceView View(TradeState s) => TradeIntelligence.Build(s, NoSkew);

    [Fact]
    public void Los_limites_en_dolares_salen_del_precio_y_los_de_ganancia_del_strike()
    {
        var s = State(); var m = View(s).ImpliedMove[1];
        Assert.Equal(Math.Round(s.Spot - 3.5, 2), m.LowUsd); Assert.Equal(Math.Round(s.Spot + 3.5, 2), m.HighUsd);
        Assert.Equal(96.5, m.BreakevenLowUsd); Assert.Equal(103.5, m.BreakevenHighUsd); Assert.Equal(350, m.ContractUsd);
        double sigma = 0.14 * Math.Sqrt(36 / 365.0);
        Assert.Equal(Math.Round(s.Spot * Math.Exp(-sigma), 2), m.SigmaLowUsd); Assert.Equal(Math.Round(s.Spot * Math.Exp(sigma), 2), m.SigmaHighUsd);
    }

    [Fact]
    public void Sin_cotizacion_no_hay_limites_ni_ceros()
    {
        var m = View(State(term: new() { Expiry("2027-01-29", 36, null, null) })).ImpliedMove.Single();
        Assert.NotNull(m.Missing); Assert.Null(m.LowUsd); Assert.Null(m.HighUsd); Assert.Null(m.StraddleUsd); Assert.Null(m.SigmaLowUsd);
    }

    [Theory]
    [InlineData(false, 1)]
    [InlineData(true, 2)]
    public void Las_ruedas_saltean_navidad_y_fin_de_semana_y_cuentan_la_que_esta_en_curso(bool partial, int expected)
    {
        var v = View(State(partial: partial));
        Assert.Equal(expected, v.ImpliedMove[0].Sessions); Assert.Equal(expected, v.Segments[0].Sessions);
    }

    [Fact]
    public void El_tramo_usa_la_varianza_entre_los_dos_vencimientos()
    {
        var g = View(State(events: new() { new("Empleo", "macro", "2027-01-08", null, 15, "BLS"), new("Hoy", "macro", "2026-12-24", null, 0, "BLS") }, phase: "abierto")).Segments;
        double w = (14 * 14 * 36 - 10 * 10 * 4) / 365.0 / 10000;
        Assert.Equal(Math.Round(Math.Sqrt(w / g[1].Sessions) * 100, 2), g[1].DailyMovePct);
        Assert.Equal(new[] { "Empleo" }, g[1].Events); Assert.Equal(new[] { "Hoy" }, g[0].Events);
        Assert.NotNull(View(State(term: new() { Expiry("2026-12-28", 4, 60, 3), Expiry("2027-01-04", 11, 10, 1) })).Segments[1].Missing);
    }

    [Fact]
    public void La_historia_de_percentiles_no_cambia_cuando_llegan_ruedas_nuevas()
    {
        var now = View(State()).Percentiles; var before = View(State(cut: 5)).Percentiles; int i = Array.IndexOf(now.Dates, before.Dates[^1]);
        Assert.Equal(before.Dates.Length, before.Series[0].History.Length);
        foreach (var old in before.Series.Where(p => p.History.Length > 0)) Assert.Equal(old.History[^1], now.Series.First(p => p.Id == old.Id).History[i]);
    }

    [Fact]
    public void La_asimetria_dice_cuantas_ruedas_junto_y_no_usa_la_de_hoy()
    {
        var saved = Enumerable.Range(0, 30).Select(i => (new DateOnly(2026, 11, 1).AddDays(i).ToString("yyyy-MM-dd"), (double?)3, (double?)-1)).Append(("2026-12-24", 3, -1)).ToList();
        var p = TradeIntelligence.Build(State(), saved).Percentiles.Series.First(x => x.Id == "opciones.skew_put");
        Assert.Equal(30, p.Have); Assert.Null(p.P1y); Assert.Empty(p.History); Assert.NotNull(p.Missing);
    }

    [Fact]
    public void La_situacion_trae_fase_recorrido_y_evidencia_de_los_dos_lados()
    {
        var s = State(); var v = View(s);
        Assert.NotEmpty(v.Situations); Assert.Equal(v.Situations.Count, v.Situations.Select(x => x.Theme).Distinct().Count());
        Assert.Equal(s.Situations.Count, v.Situations.Sum(x => 1 + x.Related.Count));
        Assert.All(v.Situations, x =>
        {
            Assert.Equal(new[] { "A", "B" }, x.Hypotheses.Select(h => h.Id));
            Assert.Contains(x.Phase, new[] { "nueva", "se_intensifica", "estable", "se_normaliza" });
            Assert.Equal(x.Evolution.Dates.Length, x.Evolution.Values.Length); Assert.Equal(s.Session, x.Evolution.Dates[^1]);
            Assert.All(x.Evidence, e => Assert.Contains(e.Stance, new[] { "a_favor", "en_contra", "neutral", "sin_dato" }));
        });
        Assert.Contains(v.Situations, x => x.Theme == "Movimiento de SPY");
    }

    [Fact]
    public void Una_caida_que_se_frena_deja_de_ser_nueva()
    {
        SituationEvolution E(int cut) => View(State(fall: 12, cut: cut)).Situations.First(x => x.Theme == "Movimiento de SPY").Evolution;
        Assert.NotEqual(E(11).StartedAt, E(11).Dates[0]);
        Assert.True(E(0).ChangeSessions <= 5);
    }

    [Fact]
    public void El_estado_por_rueda_es_el_mismo_que_usa_el_tablero()
    {
        var x = State().Series!;
        foreach (var m in x.Metrics.Values)
        {
            var (side, since) = TradeIntelligence.Runs(m.P);
            for (int i = 300; i < m.P.Length; i++)
            {
                var t = TradeStateBuilder.Track(m.P, i);
                Assert.Equal(t.Active, side[i] != 0);
                if (t.Active) { Assert.Equal(t.High, side[i] > 0); Assert.Equal(t.Since, since[i]); }
            }
        }
    }

    [Fact]
    public void Un_origen_vota_una_sola_vez_por_situacion()
    {
        var all = Enumerable.Range(0, 30).SelectMany(cut => View(State(cut: cut, fall: 12)).Situations).ToList(); Assert.Contains(all, x => x.Evidence.Any(e => e.Text.Contains("no suma")));
        foreach (var x in all) { var o = x.Evidence.Where(e => e.Stance is "a_favor" or "en_contra").Select(e => TradeRadar.Origin(e.MetricId)).ToList(); Assert.Equal(o.Count, o.Distinct().Count()); Assert.DoesNotContain(TradeRadar.Origin(x.Evolution.MetricId!), o); }
    }

    [Fact]
    public void Un_dato_que_falta_no_apoya_ni_contradice()
    {
        var bars = Bars(); bars["HYG"] = bars["HYG"].Select((b, i) => i == 459 ? b with { Doubtful = true } : b).ToList();
        var s = TradeStateBuilder.Build(new TradeInput { Bars = bars, GeneratedAt = DateTime.UnixEpoch });
        var e = View(s).Situations.SelectMany(x => x.Evidence).Where(x => x.MetricId == "macro.credito").ToList();
        Assert.NotEmpty(e); Assert.All(e, x => { Assert.Equal("sin_dato", x.Stance); Assert.Null(x.Value); });
    }

    [Theory]
    [InlineData("A", 'p', 70, 30, 70, "a_favor")]
    [InlineData("A", 'p', 70, 30, 30, "en_contra")]
    [InlineData("A", 'p', 70, 30, 50, "neutral")]
    [InlineData("B", 'v', -3, 3, -10, "a_favor")]
    [InlineData("B", 'v', -3, 3, 5, "en_contra")]
    public void El_contraste_respeta_sus_cortes(string h, char by, double good, double bad, double x, string stance) => Assert.Equal(stance, new EvidenceRule(h, "m", by, good, bad).Stance(x));

    [Fact]
    public void El_catalogo_cubre_cada_situacion_y_solo_usa_medidas_que_existen()
    {
        var ids = State().Series!.Metrics.Keys.ToHashSet();
        foreach (var (metric, high) in TradeStateBuilder.Readings.Keys) Assert.Contains(metric + (high ? ".alto" : ".bajo"), TradeEvidence.Rules.Keys);
        foreach (var (id, rules) in TradeEvidence.Rules)
            foreach (var r in rules)
            {
                Assert.True(ids.Contains(r.Metric) || TradeEvidence.Derived.ContainsKey(r.Metric), $"{id}: {r.Metric}");
                Assert.False(id.StartsWith(r.Metric + "."), $"{id} se apoya en sí misma");
            }
    }

    [Theory]
    [InlineData("2026-12-18", true)]
    [InlineData("2026-06-18", true)]
    [InlineData("2026-12-17", false)]
    [InlineData("2026-11-20", false)]
    public void El_vencimiento_trimestral_se_corre_si_el_viernes_no_abre(string day, bool expected) => Assert.Equal(expected, TradeIntelligence.Quarterly(DateOnly.Parse(day)));

    [Fact]
    public void Una_relacion_que_se_da_vuelta_lo_dice_y_una_sin_datos_no_inventa()
    {
        var r = new Random(7); var x = Enumerable.Range(0, 400).Select(_ => r.NextDouble() - 0.5).ToArray();
        var y = x.Select((v, i) => (i >= 337 ? -v : v) + 0.1 * (r.NextDouble() - 0.5)).ToArray();
        Assert.Equal("cambio_de_signo", TradeIntelligence.Relation("a", "a", "correlacion", "", y, x, 399).State);
        var noise = x.Select(_ => r.NextDouble() - 0.5).ToArray(); var n = TradeIntelligence.Relation("a", "a", "sensibilidad", "", noise, x, 399);
        Assert.Equal(n.Low <= 0 && n.High >= 0, n.State == "sin_relacion");
        var none = TradeIntelligence.Relation("a", "a", "correlacion", "", x.Select(_ => double.NaN).ToArray(), x, 399);
        Assert.Equal("dato_en_duda", none.State); Assert.Null(none.Value);
    }

    [Fact]
    public void A_ciegas_no_viaja_ninguna_fecha_ni_cuanta_historia_hay()
    {
        var v = View(State(blind: true)); var json = Newtonsoft.Json.JsonConvert.SerializeObject(v with { GeneratedAt = DateTime.UnixEpoch });
        Assert.DoesNotMatch(@"20(1|2)\d-\d\d", json);
        Assert.Null(v.Session); Assert.Null(v.Summary.HistorySessions); Assert.Null(v.Summary.ThemesMedian); Assert.All(v.Percentiles.Series, p => { Assert.Null(p.LongFrom); Assert.Null(p.LongSessions); });
        Assert.DoesNotContain("\"Series\":{", Newtonsoft.Json.JsonConvert.SerializeObject(State(blind: true)));
    }

    [Fact]
    public void A_ciegas_la_forma_de_la_respuesta_no_dice_que_rueda_es()
    {
        // Las series que recién arrancan (el máximo anual necesita 451 ruedas) no pueden marcar la posición.
        string Shape(int cut) => string.Join("|", View(State(blind: true, cut: cut)).Percentiles.Series.Select(p => $"{p.Id}:{p.History.Length}:{p.History.TakeWhile(h => h == null).Count()}:{p.Have}"));
        Assert.Equal(Shape(0), Shape(3)); Assert.DoesNotContain("12/2022", Newtonsoft.Json.JsonConvert.SerializeObject(View(State(blind: true))));
    }

    [Fact]
    public void Sin_calendario_no_se_afirma_que_no_hay_eventos()
    {
        var calendar = new[] { "x.eventos5", "x.feriados5" };
        var e = Enumerable.Range(0, 30).SelectMany(cut => View(State(blind: true, cut: cut, fall: 12)).Situations).SelectMany(x => x.Evidence).Where(x => calendar.Contains(x.MetricId)).ToList();
        Assert.NotEmpty(e); Assert.All(e, x => Assert.Equal("sin_dato", x.Stance));
    }

    [Theory]
    [InlineData("antes", 13, true)]     // 8:00 de Nueva York, dato 8:30
    [InlineData("antes", 14, false)]
    [InlineData("después", 22, false)]
    public void Un_evento_de_hoy_que_ya_paso_no_esta_por_venir(string phase, int utc, bool pending)
        => Assert.Equal(pending, TradeIntelligence.Pending(new("CPI", "macro", "2026-12-24", "08:30", 0, "BLS"), State(phase: phase, at: new DateTime(2026, 12, 24, utc, 0, 0, DateTimeKind.Utc))));

    [Fact]
    public void Un_balance_de_hoy_sin_hora_sigue_a_la_vista_tras_el_cierre()
        => Assert.Contains("hora sin confirmar", View(State(phase: "después", events: new() { new("Balance de Nvidia", "balance", "2026-12-24", null, 0, "Tastytrade") })).Segments[0].Events.Single());

    [Fact]
    public void Antes_de_abrir_la_rueda_de_hoy_tambien_cuenta()
        => Assert.Equal(2, View(State(phase: "antes", at: new DateTime(2026, 12, 24, 13, 0, 0, DateTimeKind.Utc))).Segments[0].Sessions);

    [Fact]
    public void A_ciegas_las_ruedas_del_tramo_se_cuentan_o_se_dice_que_no_se_puede()
    {
        var v = View(State(blind: true, sessions: new() { ["4 días"] = 2, ["36 días"] = 24 })).Segments; Assert.Equal(new[] { 2, 22 }, v.Select(g => g.Sessions));
        Assert.All(View(State(blind: true, sessions: new())).Segments, g => { Assert.NotNull(g.Missing); Assert.Null(g.DailyMovePct); });
    }

    [Fact]
    public void Una_divergencia_que_sigue_no_se_cuenta_como_nueva_ni_tiene_percentil()
    {
        var bars = Bars(0); foreach (var (symbol, up) in new[] { ("SPY", 0.01), ("VIX", 0.03) }) bars[symbol] = bars[symbol].Select((b, i) => { double c = Math.Round(100 * Math.Exp(0.0001 * (i % 7) + up * Math.Max(0, i - 449)), 2); return new DailyBar(b.Date, c, c + 0.5, c - 0.5, c, 1000); }).ToList();
        var s = TradeStateBuilder.Build(new TradeInput { Bars = bars, GeneratedAt = DateTime.UnixEpoch }); Assert.Contains(s.Situations, x => x.Id == "div.suben-juntos");
        Assert.InRange(TradeIntelligence.Streak("div.suben-juntos", s.Series!, 459), 5, 10);
        var v = View(s); var own = v.Situations.FirstOrDefault(x => x.Id == "div.suben-juntos");
        if (own != null) { Assert.NotEqual("nueva", own.Phase); Assert.Null(own.Rarity.P1y); } else Assert.Contains(v.Situations.SelectMany(x => x.Related), r => r.Id == "div.suben-juntos" && r.SessionsActive > 1);
    }

    [Fact]
    public void No_hay_puntajes_ni_consejo_y_los_agentes_estan_en_pausa()
    {
        var v = View(State()); var json = Newtonsoft.Json.JsonConvert.SerializeObject(v);
        Assert.False(v.Research.Enabled); Assert.Equal("en_pausa", v.Availability.Single(a => a.Path == "research").State);
        foreach (var word in new[] { "comprar", "vender", "señal", "probabilidad de que" }) Assert.DoesNotContain(word, json, StringComparison.OrdinalIgnoreCase);
        Assert.All(v.Availability.Where(a => a.Quality == "falta"), a => Assert.Equal("falta", a.Show));
    }
}
