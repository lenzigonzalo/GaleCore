using System.Globalization;
using Microsoft.Extensions.Logging;

namespace DataFeed.Application.App.Trade;

/// <summary>
/// Qué cambió en SPY que merezca una mirada (WS-0157). Se calcula al pedirlo, sin IA, y puede quedar vacío. Sólo entran las relaciones que pasaron los estudios de Inteligencia (I1, I3) y
/// lo que descuenta la cadena; el resto se nombra en <c>LeftOut</c>. Cada variable de origen cuenta una sola vez.
/// </summary>
public static class TradeRadar
{
    private const string Vol = "volatilidad implícita del S&P (VIX)", Price = "precio de SPY", Chain = "cadena de SPY";
    /// <summary>Medidas que salen de la misma variable: VIX, o el precio de SPY. Sirve para no contar dos veces ni confirmar algo consigo mismo.</summary>
    private static readonly Dictionary<string, string> Origins = new()
    {
        ["vol.vix"] = Vol, ["vol.vvix"] = Vol, ["vol.larga"] = Vol, ["vol.corta"] = Vol, ["vol.prima"] = Vol, ["vol.sinprecio"] = Vol,
        ["precio.ret1"] = Price, ["precio.ret5"] = Price, ["precio.ret21"] = Price, ["precio.sma50"] = Price, ["precio.sma200"] = Price, ["precio.maximo"] = Price, ["vol.rv10"] = Price, ["vol.rv21"] = Price, ["vol.rv63"] = Price,
        ["interna.iguales"] = "pesos dentro del índice", ["interna.gigantes"] = "pesos dentro del índice", ["interna.chicas"] = "empresas chicas", ["interna.sectores"] = "sectores", ["interna.dispersion"] = "sectores", ["interna.defensivos"] = "sectores",
        ["macro.credito"] = "crédito", ["macro.bonos"] = "bonos", ["macro.corr"] = "bonos", ["macro.dolar"] = "dólar", ["macro.oro"] = "oro", ["macro.petroleo"] = "petróleo", ["precio.volumen"] = "volumen",
    };
    /// <summary>De qué variable sale una medida del tablero. La lectura macro usa este mismo mapa.</summary>
    internal static string Origin(string metric) => Origins.GetValueOrDefault(metric, metric);
    private static readonly RadarStudy VixStudy = new("I1", "En 1.007 ruedas (12/2022 a 12/2026), fue la única medida del tablero que agregó algo sobre cuánto se mueve SPY en las 21 ruedas siguientes (correlación 0,46, entre 0,30 y 0,58). No dice para qué lado.", 35),
        HighStudy = new("I1", "En 1.007 ruedas (12/2022 a 12/2026), cuanto más lejos del máximo, mayor fue el retorno siguiente (correlación −0,38). Es un solo período, casi todo alcista.", 35),
        VvixStudy = new("I3", "De 22 relaciones, la única cuya brecha con SPY se cerró: en 21 casos, 40 % en 5 ruedas, y hacia el cierre en 76 %.", 21);

    /// <param name="chains">Vencimientos que rodean al próximo evento, de una misma lectura; vacío si no se pudieron leer.</param>
    public static RadarView Build(TradeState s, IReadOnlyList<TradeChain> chains, DateTime now, IReadOnlyList<string>? extraMissing = null)
    {
        var missing = s.Missing.Concat(extraMissing ?? Array.Empty<string>()).ToList(); var spy = s.Health.FirstOrDefault(h => h.Name == "Precio diario de SPY"); bool behind = spy is { State: not "ok" }; bool open = TradeMarket.Phase(now) == "abierto";
        var view = new RadarView { GeneratedAt = now, DataAt = s.GeneratedAt, Session = s.Session, Spot = s.Spot, Missing = missing };
        if (s.Series is not { } series || s.Session == null || behind)
        {
            string why = behind ? "falta la vela de hoy de SPY: lo que se calcule sería de otra rueda" : "falta la historia con que se compara"; missing.Insert(0, why);
            return view with { Summary = "No se puede decir qué cambió: " + why + ".", Today = new(null, null, null, "sin_causa", "Sin el precio de hoy no se mide.", new(), new(), why) };
        }
        var found = new List<RadarFinding?> { Volatility(s, series, now), FarFromHigh(s, series, now), Event(s, chains, now) }.OfType<RadarFinding>().Where(f => f.ValidUntil > now).ToList();
        var left = LeftOut(s, found); bool partial = s.Health.Any(h => h.State is "stale" or "missing") || extraMissing?.Count > 0;
        return view with
        {
            Quality = !open ? "con_reservas" : partial ? "parcial" : "completa", Findings = found, LeftOut = left, Today = Today(s, chains, now),
            Summary = found.Count == 0 ? "Nada de lo que se puede sostener cambió fuera de lo común." : found.Count == 1 ? "Hay una cosa para mirar." : $"Hay {found.Count} cosas para mirar. Todas salen del S&P y se mueven juntas: una no confirma a la otra.",
            Assumptions = new()
            {
                $"Fuera de lo común: por debajo del percentil {TradeStateBuilder.TailLow:0.0} o por encima del {TradeStateBuilder.TailHigh:0.0} de las 252 ruedas previas.", "Un hallazgo no es una señal: dice qué cambió y qué lo contradice.",
                "Lo que pasa a la vez no prueba una causa.", open ? "Rueda en curso: los valores de hoy pueden cambiar hasta el cierre." : "Bolsa cerrada: son los valores del último cierre.",
            },
        };
    }

    // ── Hallazgos ──

    private static MetricSeries? M(TradeSeries s, string id) => s.Metrics.GetValueOrDefault(id);
    private static bool Extreme(double p) => p is <= TradeStateBuilder.TailLow or >= TradeStateBuilder.TailHigh;
    private static double? Last(double[]? x) => x is { Length: > 0 } && double.IsFinite(x[^1]) ? x[^1] : null;

    /// <summary>Desde qué rueda está de ese lado de la cola sin interrupción.</summary>
    private static string? Since(TradeSeries s, MetricSeries m, bool high)
    {
        int i = m.P.Length - 1; while (i > 0 && (high ? m.P[i - 1] >= TradeStateBuilder.TailHigh : m.P[i - 1] <= TradeStateBuilder.TailLow)) i--;
        return i < s.Labels.Length ? s.Labels[i] : null;
    }

    private static double? Median(MetricSeries m) { var v = m.X.TakeLast(253).SkipLast(1).Where(double.IsFinite).OrderBy(x => x).ToList(); return v.Count == 0 ? null : Math.Round((v[(v.Count - 1) / 2] + v[v.Count / 2]) / 2, 2); }

    /// <summary>VIX extremo o VVIX separado de SPY: son la misma variable y van en un solo hallazgo.</summary>
    private static RadarFinding? Volatility(TradeState s, TradeSeries series, DateTime now)
    {
        var vix = M(series, "vol.vix"); double? value = Last(vix?.X), rank = Last(vix?.P); var gap = s.Relations.FirstOrDefault(r => r.Symbol == "VVIX" && r.State == "se separa" && r.Gap != null);
        bool level = value != null && rank is double p && Extreme(p); if (!level && gap == null) return null;
        bool high = level ? rank >= TradeStateBuilder.TailHigh : gap!.Gap > 0; var same = new List<string>(); int last = series.Labels.Length - 1;
        if (level && gap != null) same.Add($"El VVIX también se separa de SPY ({gap.Gap:+0.0;−0.0} puntos). Es la misma variable: no lo confirma.");
        foreach (var id in new[] { "vol.larga", "vol.corta", "vol.prima" }) if (M(series, id) is { } m && Last(m.P) is double q && Extreme(q)) same.Add($"{m.Name} también está en un extremo. Se calcula con el VIX: no lo confirma.");
        var yes = new List<RadarFact>(); var no = new List<RadarFact>();
        if (M(series, "vol.rv10") is { } rv && Last(rv.X) is double moved && Last(rv.P) is double at) (at >= 50 == high ? yes : no).Add(new($"SPY se movió {moved:0.0} puntos anualizados en 10 ruedas, percentil {at:0} de su año.", Price));
        if (M(series, "macro.credito") is { } hyg && Last(hyg.X) is double c && Last(hyg.P) is double cp && cp is <= 20 or >= 80) (cp <= 20 == high ? yes : no).Add(new($"El crédito, sin el efecto de SPY, hizo {c:+0.0;−0.0} % en 5 ruedas.", "crédito"));
        var next = s.Events.FirstOrDefault(e => e.Kind is "macro" or "fed" && Ahead(e, now) && e.Days <= 7); if (next != null && high) no.Add(new($"{next.Name} el {Short(next.Date)}: una volatilidad más alta antes de un dato puede ser su precio, no un exceso.", "calendario"));
        if (no.Count == 0) no.Add(new("Ninguna otra fuente lo contradice hoy. Que sea extremo no dice cuándo vuelve.", "ninguna"));
        return new()
        {
            Id = "volatilidad_implicita", Origin = Vol, Title = level ? high ? "El VIX está alto para su último año" : "El VIX está bajo para su último año" : $"El VVIX se separó de SPY {(high ? "para arriba" : "para abajo")}",
            Changed = level ? $"VIX en {value:0.00}, percentil {rank:0.0}." : $"En 5 ruedas cambió {gap!.Actual:+0.0;−0.0} puntos; con ese movimiento de SPY solía cambiar {gap.Expected:+0.0;−0.0}.", Value = Math.Round(level ? value!.Value : gap!.Gap!.Value, 2), Unit = "pts",
            Baseline = level ? new("la mediana de sus 252 ruedas previas", Median(vix!), Since(series, vix!, high)) : new("lo que solía acompañar a SPY en 126 ruedas", gap!.Expected, series.Labels[Math.Max(0, last - 5)]),
            Confirms = yes, Contradicts = no, SameOrigin = same, ValidUntil = CloseAfter(now, level ? 1 : 5), ValidWhy = level ? "es un valor diario: vale hasta el próximo cierre" : "la brecha se estudió a 5 ruedas", DataAt = s.GeneratedAt, Source = "dxFeed, velas diarias", Study = level ? VixStudy : VvixStudy,
            Lead = high ? new("¿Qué hay si la volatilidad baja antes de tu salida?", new() { Intent = "volatilidad_baja" }) : new("¿Qué hay si la volatilidad sube antes de tu salida?", new() { Intent = "volatilidad_sube" }),
        };
    }

    private static RadarFinding? FarFromHigh(TradeState s, TradeSeries series, DateTime now)
    {
        if (M(series, "precio.maximo") is not { } m || Last(m.X) is not double value || Last(m.P) is not double p || p > TradeStateBuilder.TailLow) return null;
        var yes = new List<RadarFact>(); var no = new List<RadarFact>(); var same = new List<string>();
        if (M(series, "interna.sectores") is { } b && Last(b.X) is double wide) (wide >= 6 ? yes : no).Add(new($"{wide:0} de 11 sectores cierran sobre su media de 50.", "sectores"));
        if (M(series, "macro.credito") is { } h && Last(h.X) is double c) (c >= 0 ? yes : no).Add(new($"El crédito, sin el efecto de SPY, hizo {c:+0.0;−0.0} % en 5 ruedas.", "crédito"));
        foreach (var id in new[] { "precio.ret5", "precio.ret21", "precio.sma50", "precio.sma200", "vol.rv21" }) if (M(series, id) is { } o && Last(o.P) is double q && Extreme(q)) same.Add($"{o.Name} también está en un extremo. Sale del mismo precio: no lo confirma.");
        if (no.Count == 0) no.Add(new("Ninguna otra fuente lo contradice hoy. Puede seguir cayendo: el estudio es de un solo período.", "ninguna"));
        return new()
        {
            Id = "lejos_del_maximo", Origin = Price, Title = "SPY está más lejos de su máximo que casi todo el último año", Changed = $"A {value:0.0} % del máximo de 252 ruedas, percentil {p:0.0}.", Value = Math.Round(value, 2), Unit = "%",
            Baseline = new("la mediana de sus 252 ruedas previas", Median(m), Since(series, m, false)), Confirms = yes, Contradicts = no, SameOrigin = same, ValidUntil = CloseAfter(now, 1), ValidWhy = "es un valor diario: vale hasta el próximo cierre", DataAt = s.GeneratedAt,
            Source = "dxFeed, velas diarias", Study = HighStudy, Lead = new("¿Qué hay si SPY sube antes de tu salida?", new() { Intent = "alcista" }),
        };
    }

    /// <summary>La rueda del próximo dato descuenta más movimiento que las vecinas, más allá de la horquilla. Es un precio: no dice si es caro.</summary>
    private static RadarFinding? Event(TradeState s, IReadOnlyList<TradeChain> chains, DateTime now)
    {
        if (Next(s.Events, now) is not { } e) return null;
        var v = chains.Where(c => !c.SpotIsClose).OrderBy(c => c.Expiry.Label, StringComparer.Ordinal).Select(c => MarketImplied.From(c, Array.Empty<double>())).ToList(); int i = v.FindIndex(x => string.CompareOrdinal(x.Expiration, e.Date) >= 0); if (i < 1) return null;
        var own = MarketImplied.Period(v[i - 1], v[i], s.Events); if (!own.EventIsolated || own.PerSessionPct is not double here || own.LowPct is not double low) return null;
        var near = new[] { i >= 2 ? MarketImplied.Period(v[i - 2], v[i - 1], s.Events) : null, i + 1 < v.Count ? MarketImplied.Period(v[i], v[i + 1], s.Events) : null }.OfType<ImpliedPeriod>().FirstOrDefault(p => p.Events.Count == 0 && p.PerSessionPct != null && p.HighPct != null);
        if (near == null || low <= near.HighPct) return null;
        return new()
        {
            Id = "evento_descontado", Origin = Chain, Title = $"La rueda de {e.Name} descuenta más movimiento que las vecinas", Changed = $"Un desvío de {here:0.00} % el {Short(e.Date)}, entre {low:0.00} y {own.HighPct:0.00} según la horquilla.", Value = here, Unit = "% por rueda",
            Baseline = new($"una rueda sin datos entre el {Short(near.From)} y el {Short(near.To)}", near.PerSessionPct, null), Confirms = new() { new($"{e.Name}, {Short(e.Date)} a las {e.Time} de Nueva York ({e.Source}).", "calendario") },
            Contradicts = new() { new("Incluye el movimiento común de esa rueda. No hay una historia medida de cuánto se mueve SPY ese día: no se sabe si ese precio es caro o barato.", "ninguna") },
            ValidUntil = TradeMarket.Utc(ReviewPricing.Day(e.Date)!.Value, TimeSpan.Parse(e.Time!, CultureInfo.InvariantCulture)), ValidWhy = "hasta que sale el dato", DataAt = v[i].AsOf, Source = "tastytrade/dxlink, paridad y curva por vencimiento",
            Lead = new($"¿Qué hay si {e.Name} mueve a SPY más de lo que se paga?", new() { Intent = "movimiento", ExitOn = e.Date }),
        };
    }

    // ── Qué pasó hoy ──

    private static RadarToday Today(TradeState s, IReadOnlyList<TradeChain> chains, DateTime now)
    {
        double? move = s.Metrics.FirstOrDefault(m => m.Id == "precio.ret1")?.Value, vix = s.Metrics.FirstOrDefault(m => m.Id == "vol.vix") is { Value: double v, Change1: double d } ? v - d : null; double? usual = vix is double x ? Math.Round(x / Math.Sqrt(252), 2) : null;
        var facts = s.Events.Where(e => e.Kind is "macro" or "fed" && e.Date == s.Session && e.Time != null && !Ahead(e, now)).Select(e => $"{e.Name}, {e.Time} de Nueva York ({e.Source})").ToList();
        var same = s.Markets.Where(m => m.Symbol is "VIX" or "TLT" or "HYG" or "UUP" or "RSP" && m.Ret1 != null && m.AsOf == s.Session).Select(m => $"{m.Name} {m.Ret1:+0.00;−0.00} %").ToList();
        if (move is not double r) return new(null, usual, null, "sin_causa", "Falta la variación de hoy.", facts, same, "variación del día de SPY");
        string size = usual is double u ? Math.Abs(r) <= u ? $"dentro de lo que el VIX del cierre anterior descontaba para un día ({u:0.00} %)" : $"más de lo que el VIX del cierre anterior descontaba para un día ({u:0.00} %)" : "sin referencia de tamaño";
        // El cambio se mide desde el cierre anterior: con un dato que salió en plena rueda no se sabe cuánto fue antes y cuánto después.
        var early = s.Events.Where(e => e.Kind is "macro" or "fed" && e.Date == s.Session && !Ahead(e, now) && TimeSpan.TryParse(e.Time, CultureInfo.InvariantCulture, out var h) && h < new TimeSpan(9, 30, 0)).ToList();
        bool compatible = facts.Count > 0 && early.Count == facts.Count;
        string cause = compatible ? $"Es compatible con {string.Join(" y ", facts)}; que haya salido antes de abrir no prueba que lo explique." : facts.Count > 0 ? $"Sin causa demostrada: hoy salió {string.Join(" y ", facts)}, pero el cambio se mide desde el cierre anterior y no se sabe cuánto fue después del dato." : "Sin causa demostrada: no hubo un dato con hora conocida en las fuentes que se leen. No se leen noticias.";
        return new(r, usual, usual == null ? null : "VIX del cierre anterior dividido por la raíz de 252", compatible ? "compatible" : "sin_causa", $"SPY {r:+0.00;−0.00} %, {size}. {cause}", facts, same, null);
    }

    // ── Lo que no entra ──

    private static List<RadarLeftOut> LeftOut(TradeState s, List<RadarFinding> found)
    {
        var list = s.Relations.Where(r => r.State == "se separa" && r.Symbol != "VVIX").Select(r => new RadarLeftOut($"{r.Name} se separa de SPY", "En el estudio I3 esa brecha no se cerró más que por azar: no es una oportunidad de convergencia.")).ToList(); var shown = found.Select(f => f.Origin).ToHashSet();
        foreach (var x in s.Situations.Where(x => x.Metrics.Count > 0))
        {
            var own = x.Metrics.Select(m => Origins.GetValueOrDefault(m, m)).Distinct().ToList();
            if (x.Metrics.Any(m => m == "vol.vix" && shown.Contains(Vol) || m == "precio.maximo" && shown.Contains(Price))) continue;
            list.Add(new(x.Title, own.All(shown.Contains) ? $"Repite una variable que ya está ({string.Join(", ", own)})." : "En el estudio I1 no agregó nada sobre lo que SPY hizo después, una vez conocidos el VIX y la realizada."));
        }
        return list.DistinctBy(l => l.Name).ToList();
    }

    // ── Fechas ──

    internal static string Short(string? day) => ReviewPricing.Day(day) is DateOnly d ? d.ToString("dd/MM", CultureInfo.InvariantCulture) : day ?? "";
    /// <summary>Todavía no salió. Sin hora, el día entero cuenta como pendiente.</summary>
    internal static bool Ahead(TradeEvent e, DateTime now) => ReviewPricing.Day(e.Date) is DateOnly d && (TimeSpan.TryParse(e.Time, CultureInfo.InvariantCulture, out var h) ? TradeMarket.Utc(d, h) > now : d >= TradeMarket.TodayNy(now));
    /// <summary>El próximo dato con hora en dos semanas: más lejos no hay vencimientos diarios que lo aíslen.</summary>
    public static TradeEvent? Next(IEnumerable<TradeEvent> events, DateTime now) => events.Where(e => e.Kind is "macro" or "fed" && e.Time != null && e.Days <= 14 && Ahead(e, now)).OrderBy(e => e.Date, StringComparer.Ordinal).ThenBy(e => e.Time).FirstOrDefault();

    /// <summary>Los vencimientos que aíslan esa rueda y una vecina de cada lado.</summary>
    public static List<string> Around(IReadOnlyList<string> expirations, string day)
    {
        var all = expirations.OrderBy(e => e, StringComparer.Ordinal).ToList(); int i = all.FindIndex(e => string.CompareOrdinal(e, day) >= 0);
        return i < 1 ? new() : all.Skip(Math.Max(0, i - 2)).Take(i + 2 - Math.Max(0, i - 2)).ToList();
    }

    /// <summary>El cierre de la enésima rueda que termina después de ahora.</summary>
    private static DateTime CloseAfter(DateTime now, int sessions)
    {
        var day = TradeMarket.TodayNy(now);
        while (true) { if (PositionReview.Trades(day) && ReviewPricing.CloseOf(day) > now && --sessions == 0) return ReviewPricing.CloseOf(day); day = day.AddDays(1); }
    }
}

/// <summary>Lee lo que el radar necesita, a pedido (WS-0157). No guarda ni deja nada corriendo.</summary>
public class TradeRadarService(TradeStateService states, TradeMarket market, ILogger<TradeRadarService> logger, TimeProvider? clock = null)
{
    public async Task<RadarView> ReadAsync(CancellationToken ct)
    {
        var state = await states.LiveAsync(ct); var now = (clock ?? TimeProvider.System).GetUtcNow().UtcDateTime; IReadOnlyList<TradeChain> chains = Array.Empty<TradeChain>(); var missing = new List<string>();
        if (TradeRadar.Next(state.Events, now) is { } e)
            try
            {
                var around = TradeRadar.Around((await market.ExpiriesAsync(ct)).Select(x => x.Expiration).ToList(), e.Date!);
                if (around.Count > 0) { var photo = await market.PhotoAsync(around, ct); chains = photo.Chains; missing.AddRange(photo.Missing); }
            }
            catch (Exception ex) when (ex is InvalidOperationException or TimeoutException) { logger.LogWarning("Radar sin cadena ({Error})", ex.GetType().Name); missing.Add($"Lo que descuenta la cadena para {e.Name}: no respondieron las cotizaciones."); }
        return TradeRadar.Build(state, chains, now, missing);
    }
}
