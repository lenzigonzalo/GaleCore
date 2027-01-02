using System.Text.Json;
using System.Text.RegularExpressions;
using DataFeed.Application.App.Trade;
using Xunit;

namespace DataFeed.Tests;

/// <summary>La lectura macro con series inventadas: qué se dice, qué lo contradice y cuándo no se dice nada.</summary>
public class MarketReadingTests
{
    [Fact]
    public void Si_faltan_las_fechas_lo_dice_y_no_calla()
    {
        var both = State() with { Missing = new() { "Fechas de inflación y empleo: el BLS no respondió.", "Reuniones de la Fed: la fuente no respondió.", "Otra cosa." } };
        Assert.Contains("No se pudieron leer las fechas de inflación, empleo y la Fed", both.DatesMissing); Assert.Equal(both.DatesMissing, MarketReading.Build(both, both.GeneratedAt).DatesMissing);
        Assert.DoesNotContain("inflación", (both with { Missing = both.Missing.Skip(1).ToList() }).DatesMissing); Assert.Null((both with { Missing = new() { "Otra cosa." } }).DatesMissing);
        // Mientras el calendario carga, o si no contestó ninguna fuente, tampoco se puede leer como que no hay nada antes de salir.
        foreach (var m in new[] { "Fechas de eventos: cargando.", "Fechas de eventos: el calendario no respondió." }) Assert.Equal(both.DatesMissing, (both with { Missing = new() { m } }).DatesMissing);
    }

    private static readonly DateTime Now = new(2026, 12, 28, 15, 30, 0, DateTimeKind.Utc);
    private static readonly TradeEvent Jobs = new("Empleo", "macro", "2027-01-08", "08:30", 11, "BLS"), Cpi = new("Inflación (CPI)", "macro", "2027-01-13", "08:30", 16, "BLS");
    private static readonly string[] Sectors = TradeUniverse.Of("sector").Select(s => s.Symbol).ToArray();

    /// <summary>
    /// 460 ruedas hasta el 28/12/2026 con ruido propio de cada serie. Las últimas cinco no tienen ruido: cada símbolo hace lo que dice <paramref name="week"/> (total en %, en partes iguales) o queda quieto.
    /// </summary>
    private static TradeState State(Dictionary<string, double>? week = null, List<TradeEvent>? events = null, string? old = null, string health = "ok", DateTime? at = null, List<ExpirySummary>? term = null, bool onlyToday = false, bool doubtfulSpy = false)
    {
        var days = new List<string>(); for (var d = new DateOnly(2026, 12, 28); days.Count < 460; d = d.AddDays(-1)) if (PositionReview.Trades(d)) days.Insert(0, d.ToString("yyyy-MM-dd"));
        var random = new Random(7); double Noise(double size) => size * (random.NextDouble() * 2 - 1);
        var market = days.Select(_ => Noise(1)).ToArray();
        var bars = TradeUniverse.All.ToDictionary(s => s.Symbol, s =>
        {
            double c = 100; bool vol = s.Group == "volatilidad", equity = s.Symbol is "SPY" || s.Group is "interna" or "sector" or "gigante";
            var list = days.Select((d, i) => { c *= 1 + (i >= 455 ? onlyToday ? i == 459 ? week?.GetValueOrDefault(s.Symbol) ?? 0 : 0 : (week?.GetValueOrDefault(s.Symbol) ?? 0) / 5 : s.Symbol == "SPY" ? market[i] : vol ? -4 * market[i] + Noise(2) : (equity ? market[i] : 0) + Noise(0.5)) / 100; return new DailyBar(d, c, c + 0.5, c - 0.5, c, 1000); }).ToList();
            if (s.Symbol == "SPY" && doubtfulSpy) list[458] = list[458] with { Doubtful = true };
            if (s.Symbol == old) list.RemoveRange(458, 2); return list;
        });
        return TradeStateBuilder.Build(new() { Bars = bars, GeneratedAt = at ?? Now, MarketPhase = "abierto", Partial = true, Events = events ?? new(), Term = term ?? new(), Health = new() { new("Precio diario de SPY", health, "2026-12-28", null) } });
    }

    private static Dictionary<string, double> Equities(double all, params (string Symbol, double Move)[] other)
    {
        var d = TradeUniverse.All.Where(s => s.Group is "precio" or "interna" or "sector" or "gigante").ToDictionary(s => s.Symbol, _ => all); foreach (var (s, m) in other) d[s] = m; return d;
    }

    private static ReadingExplanation Of(ReadingWindow? w, string id) => w!.Explanations.Single(e => e.Id == id);

    [Fact]
    public void Un_retorno_de_Spy_en_duda_deja_la_amplitud_sin_dato()
    {
        var v = MarketReading.Build(State(doubtfulSpy: true), Now);
        var sectors = v.Last!.Legs.Single(leg => leg.Id == "sectores");
        Assert.Null(sectors.Move);
        Assert.Equal("sin_dato", sectors.State);
    }

    [Fact]
    public void Un_dia_tranquilo_no_inventa_historia()
    {
        var v = MarketReading.Build(State(), Now);
        Assert.StartsWith("Nada fuera de lo común", v.Headline); Assert.Null(v.Leading); Assert.Equal("completa", v.Quality); Assert.All(v.Week!.Explanations, e => Assert.Equal("no_arranca", e.Status)); Assert.Null(v.Event);
        Assert.Equal("SPY", v.Decider!.Symbol); Assert.True(v.Decider.Below < v.Decider.Last && v.Decider.Last < v.Decider.Above);
    }

    /// <summary>«Nada fuera de lo común» y al lado «hizo +1,5 %, lo habitual es ±1,2 %» se contradecían: es la mediana y se dice como tal.</summary>
    [Fact]
    public void Lo_habitual_se_dice_como_la_mitad_de_las_veces()
    {
        var v = MarketReading.Build(State(), Now); Assert.Matches(@"^En cinco ruedas SPY hizo .+ %; la mitad de las veces se mueve más de [\d,]+ %\. En la última rueda", v.Detail); Assert.DoesNotContain("habitual", v.Detail);
    }

    /// <summary>El precio de cubrirse no es la causa de lo que hizo SPY.</summary>
    [Fact]
    public void La_proteccion_acompana_al_precio_y_no_lo_explica()
    {
        var v = MarketReading.Build(State(new() { ["VIX"] = 30, ["GLD"] = 6 }), Now); Assert.Equal("cobertura", v.Leading); Assert.Contains(" %, y la protección se encarece", v.Headline.Replace("quedó igual, y", "%, y"));
    }

    [Fact]
    public void Un_salto_de_la_ultima_rueda_sin_explicacion_no_se_llama_normal()
    {
        var v = MarketReading.Build(State(Equities(-1.2, ("VIX", 4.8)), onlyToday: true), Now);
        Assert.Null(v.Leading); Assert.Equal("fuerte", v.Last!.Spy.State); Assert.NotEqual("fuerte", v.Week!.Spy.State);
        Assert.StartsWith("En la última rueda SPY cayó 1,2 %", v.Headline); Assert.Contains("no hay explicación", v.Headline); Assert.Contains("En cinco ruedas", v.Detail);
    }

    [Fact]
    public void Suben_las_tasas_y_caen_las_acciones()
    {
        var v = MarketReading.Build(State(Equities(-4, ("XLRE", -6), ("TLT", -4), ("UUP", 2)), new() { Jobs, Cpi }), Now); var e = Of(v.Week, "tasas");
        Assert.Equal(("tasas", 5, "se_sostiene"), (v.Leading, v.LeadingSessions, e.Status)); Assert.Contains("suben las tasas largas y a la vez caen las acciones", v.Headline); Assert.Equal(new[] { "precio de SPY", "dólar", "sectores" }, e.For.Select(f => f.Origin));
        // El dato que la prueba es la inflación, aunque el empleo salga antes.
        Assert.Equal(("Inflación (CPI)", (bool?)null), (v.Event!.Name, v.Event.BeforeExit)); Assert.Equal("TLT", v.Decider!.Symbol); Assert.True(v.Decider.Below < v.Decider.Last && v.Decider.Last < v.Decider.Above);
        Assert.Contains("mismo sentido", v.Detail);
    }

    [Fact]
    public void Con_salida_antes_del_dato_se_dice_que_no_la_prueba()
    {
        var s = State(Equities(-4, ("XLRE", -6), ("TLT", -4), ("UUP", 2)), new() { Jobs, Cpi }); var v = MarketReading.Build(s, Now, "2027-01-11");
        Assert.Equal(("Empleo", (bool?)true), (v.Event!.Name, v.Event.BeforeExit)); Assert.Contains("No pone a prueba", v.Event.Tests);
        v = MarketReading.Build(s, Now, "2027-01-05"); Assert.Equal(("Inflación (CPI)", (bool?)false), (v.Event!.Name, v.Event.BeforeExit));
    }

    [Fact]
    public void Una_suba_de_tasas_sin_reaccion_de_spy_queda_en_duda()
    {
        var e = Of(MarketReading.Build(State(new() { ["TLT"] = -4, ["UUP"] = 2 }), Now).Week, "tasas"); Assert.Equal("en_duda", e.Status); Assert.Contains("no reaccionan", e.Title);
    }

    [Fact]
    public void El_credito_empeora_con_el_indice_quieto()
    {
        var v = MarketReading.Build(State(new() { ["HYG"] = -3 }), Now); var e = Of(v.Week, "crecimiento");
        Assert.Equal(("crecimiento", "en_duda"), (v.Leading, e.Status)); Assert.StartsWith("Un indicio sin confirmar", v.Headline); Assert.Contains("crédito empeora", v.Headline); Assert.Contains(e.Against, f => f.Text.Contains("casi no se movió"));
        // Con petróleo y bonos del mismo lado ya se sostiene, aunque el índice no lo refleje.
        e = Of(MarketReading.Build(State(new() { ["HYG"] = -3, ["USO"] = -4, ["TLT"] = 3 }), Now).Week, "crecimiento"); Assert.Equal("se_sostiene", e.Status); Assert.Equal(2, e.For.Count);
    }

    [Fact]
    public void El_credito_se_mide_sin_las_tasas()
    {
        // HYG = 0,5 de SPY + 0,4 de TLT, exacto: no queda nada por explicar. Con SPY solo, la caída de TLT parecería un problema de crédito.
        var r = new Random(3); double[] a = Enumerable.Range(0, 200).Select(_ => r.NextDouble() - 0.5).ToArray(), b = Enumerable.Range(0, 200).Select(_ => r.NextDouble() - 0.5).ToArray(); b[^1] = -5; var y = a.Zip(b, (p, q) => 0.5 * p + 0.4 * q + 0.1).ToArray();
        Assert.Equal(0, TradeMath.Residual(y, a, b)[^1], 9); Assert.True(TradeMath.Residual(y, a).Residual[^1] < -1.5); Assert.True(double.IsNaN(TradeMath.Residual(y, a, a)[^1]));
    }

    [Fact]
    public void Una_suba_concentrada_en_gigantes()
    {
        var up = Equities(-0.5, ("SPY", 3), ("QQQ", 5), ("XLK", 6), ("XLC", 5), ("XLY", 4)); foreach (var g in TradeUniverse.Of("gigante")) up[g.Symbol] = 7;
        var v = MarketReading.Build(State(up), Now); var e = Of(v.Week, "concentrado");
        Assert.Equal(("concentrado", "se_sostiene"), (v.Leading, e.Status)); Assert.Contains("viene de pocas empresas", v.Headline); Assert.Contains(e.For, f => f.Text.StartsWith("Sólo 3 de 11"));
        // Gigantes y chicas repiten el reparto: se nombran y no votan.
        Assert.Contains(e.SameOrigin, t => t.StartsWith("Gigantes")); Assert.Single(e.For);
        Assert.Equal("no_arranca", Of(MarketReading.Build(State(Equities(3, ("RSP", 6))), Now).Week, "concentrado").Status);
    }

    [Fact]
    public void Las_senales_contradictorias_no_eligen()
    {
        // Bonos y crédito caen, el dólar también y SPY sube: nada cierra.
        var v = MarketReading.Build(State(Equities(3, ("TLT", -4), ("HYG", -4), ("UUP", -2))), Now); Assert.StartsWith("Señales sin confirmar", v.Headline);
        Assert.All(new[] { "tasas", "crecimiento" }, id => { var e = Of(v.Week, id); Assert.Equal("en_duda", e.Status); Assert.NotEmpty(e.Against); });
    }

    [Fact]
    public void La_cobertura_descuenta_el_dato_cercano()
    {
        var move = new Dictionary<string, double> { ["VIX"] = 30, ["GLD"] = 4 }; Assert.Equal("se_sostiene", Of(MarketReading.Build(State(move), Now).Week, "cobertura").Status);
        var e = Of(MarketReading.Build(State(move, new() { Jobs with { Date = "2026-12-31", Days = 3 } }), Now).Week, "cobertura"); Assert.Equal("en_duda", e.Status); Assert.Contains(e.Against, f => f.Origin == "calendario");
    }

    [Fact]
    public void Una_fuente_vieja_no_cuenta_y_se_nombra()
    {
        var v = MarketReading.Build(State(Equities(-4, ("XLRE", -6), ("TLT", -4), ("UUP", 2)), old: "UUP"), Now); var e = Of(v.Week, "tasas"); Assert.Equal("viejo", v.Week!.Legs.Single(l => l.Id == "dolar").State);
        Assert.DoesNotContain(e.For.Concat(e.Against), f => f.Origin == "dólar"); Assert.Contains("Dólar", e.Missing); Assert.Equal("parcial", v.Quality); Assert.Contains(v.Missing, m => m.StartsWith("Dólar: el último dato es del 23/12"));
        v = MarketReading.Build(State(old: "TLT"), Now); Assert.Equal("sin_dato", Of(v.Week, "tasas").Status); Assert.Contains("faltan datos", v.Headline);
    }

    [Fact]
    public void Sin_la_vela_de_hoy_no_se_lee_y_con_la_bolsa_cerrada_se_avisa()
    {
        var v = MarketReading.Build(State(health: "stale"), Now); Assert.Equal("sin_datos", v.Quality); Assert.Null(v.Week); Assert.StartsWith("No se puede leer", v.Headline);
        var night = new DateTime(2026, 12, 29, 1, 0, 0, DateTimeKind.Utc); Assert.Equal("con_reservas", MarketReading.Build(State(at: night), night).Quality);
    }

    [Fact]
    public void La_cadena_se_orienta_sin_nombrar_estructuras()
    {
        ExpirySummary E(string d, int dte, double iv, double pays) => new(d, dte, 100, iv, pays, pays, null, null, null, null, null, null, null, null);
        var v = MarketReading.Build(State(Equities(-4, ("XLRE", -6), ("TLT", -4), ("UUP", 2)), new() { Jobs, Cpi }, term: new() { E("2027-01-11", 14, 10.8, 1.7), E("2027-01-15", 18, 12.1, 2.2), E("2027-02-05", 39, 13.3, 3.5) }), Now, "2027-01-14");
        Assert.Equal(new[] { "Vencimiento", "Rango", "Volatilidad" }, v.Chain.Select(c => c.Topic)); Assert.Contains("El 11/01 (volatilidad 10,8) vence antes", v.Chain[0].Text); Assert.Contains("2,2 %", v.Chain[1].Text);
        Assert.DoesNotMatch(new Regex("condor|spread|vend[eé]|compr[aá] |calendario", RegexOptions.IgnoreCase), JsonSerializer.Serialize(v.Chain)); Assert.DoesNotMatch(new Regex("probab|va a (subir|bajar)", RegexOptions.IgnoreCase), JsonSerializer.Serialize(v));
    }

    [Fact]
    public void Ningun_origen_vota_dos_veces()
    {
        var random = new Random(11); for (int i = 0; i < 8; i++)
        {
            var v = MarketReading.Build(State(TradeUniverse.All.ToDictionary(s => s.Symbol, s => (random.NextDouble() - 0.5) * (s.Group == "volatilidad" ? 40 : 10))), Now);
            foreach (var e in v.Week!.Explanations.Concat(v.Last!.Explanations)) { var o = e.For.Concat(e.Against).Select(f => f.Origin).ToList(); Assert.Equal(o.Count, o.Distinct().Count()); }
        }
    }
}
