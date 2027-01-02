using System.Globalization;
using DataFeed.Application.App.Shared;
using static DataFeed.Application.App.Trade.TradeMath;

namespace DataFeed.Application.App.Trade;

// Contrato v1.2 de GET /App/Trade/Intelligence. Esquema y ejemplos: evidence/WS-0159 (workspace).

/// <summary>Estado de un dato. <c>State</c>: disponible, parcial, calculable, sin_historia, sin_fuente, en_pausa. <c>Quality</c>: ok, demorado, viejo, falta o no_aplica.</summary>
public record DataAvailability(string Path, string Label, string State, string Quality, string? AsOf, string? Source, string Detail, string Show);
public record DataQuality(string Source, string State, string? AsOf, string? Note);
public record NumberView(string Label, double? Value, string Unit, string Definition, string? Missing);
public record RangeView(string Label, double? Low, double? Mid, double? High, string Unit, string Definition, string? Missing);
public record IntelligenceVolatility(NumberView Iv30, NumberView Vix, NumberView VixMinusIv30, List<NumberView> Realized, RangeView ExpectedRealized);
public record IntelligenceSummary(int ThemesActive, int ThemesNew, double? ThemesMedian, double? ThemesP90, int? HistorySessions);

/// <summary>
/// Lo que cobra el straddle central, en dólares por acción. <c>Low/High</c>: precio de SPY menos y más el straddle. <c>Breakeven</c>: strike menos y
/// más el straddle, donde empieza a ganar quien lo compró. <c>Sigma</c>: un desvío según la IV; el straddle es cerca de 0,8 desvíos, no un tope.
/// </summary>
public record ImpliedMoveView(string Expiration, int Dte, int Sessions, bool Selected, double Spot, double? Strike, double? StraddleUsd, double? Pct, double? LowUsd, double? HighUsd,
    double? BreakevenLowUsd, double? BreakevenHighUsd, double? SigmaLowUsd, double? SigmaHighUsd, double? ContractUsd, double? InsideShare, double? MedianAbsUsd, string? Missing);

/// <summary>Percentiles de un año de cada rueda, alineados con <c>Dates</c>. Cada uno se mide sólo contra las 252 ruedas anteriores a él.</summary>
public record PercentileHistory(string[] Dates, int Window, int Minimum, List<PercentileSeries> Series);
public record PercentileSeries(string Id, string Name, string Unit, double? Value, double? P1y, double?[] History, double? PLong, string? LongFrom, int? LongSessions, double? TailShare, int? Have, int Need, string? Missing);

public record IntelligenceRelation(string Id, string Label, string Measure, string Unit, int Window, double? Value, double? Low, double? High, double? Before, string State, string Note);
public record TermSegment(string From, string To, int Sessions, double? DailyMovePct, double? DailyMoveUsd, List<string> Events, string? Missing);

public record SituationMagnitude(double? Value, string Unit, double? Typical, string Text);
public record SituationRarity(double? P1y, double? PLong, string? LongFrom, string Text);
/// <summary>Las últimas ruedas de la medida principal y contra qué se decidió la fase: el cambio reciente en veces su cambio típico.</summary>
public record SituationEvolution(string? MetricId, string[] Dates, double?[] Values, double?[] Percentiles, string? StartedAt, int ChangeSessions, double? Change, double? TypicalChange, double? Peak, string? PeakAt, string Text);
public record SituationHypothesis(string Id, string Text, string Author);
/// <summary><c>Stance</c>: a_favor, en_contra, neutral o sin_dato, siempre respecto de <c>Hypothesis</c>. No quiere decir alcista ni bajista.</summary>
public record SituationEvidence(string Text, string Stance, string Hypothesis, string Kind, string Source, string MetricId, double? Value, string Rule);
public record SituationAntecedents(string Definition, int Separated, int Sessions, double? MedianPct, double? LowPct, double? HighPct, double? UpShare, double? BaseMedianPct, double? BaseUpShare, string Outcome, string Baseline, string Verdict);
public record SituationHorizon(string Days, string Text);
/// <summary>Condición medible. <c>Measure</c>: valor, percentil o cambio (veces lo típico en 5 ruedas). <c>Effect</c>: confirma, descarta o termina.</summary>
public record SituationWatch(string Text, string? MetricId, string? Measure, string? Op, double? Threshold, double? Current, string Effect, string? Hypothesis);
public record RelatedSituation(string Id, string Title, string Fact, int SessionsActive);
public record IntelligenceSituation(string Id, string Theme, string Title, string Level, string Phase, int SessionsActive, SituationMagnitude Magnitude, SituationRarity Rarity, SituationEvolution Evolution,
    List<string> Metrics, List<SituationHypothesis> Hypotheses, List<SituationEvidence> Evidence, SituationAntecedents Antecedents, string Options, SituationHorizon Horizon, List<SituationWatch> Watch,
    List<RelatedSituation> Related, List<string> Limits);
public record EndedSituation(string Id, string Theme, string Title, string StartedAt, string EndedAt, int SessionsActive, double? Peak, string Unit);
public record DismissedAlert(string Id, string Title, string Reason, string Proof);
public record IntelligenceResearch(bool Enabled, string? LastRunAt, double MonthCostUsd, double MonthCapUsd);

public record TradeIntelligenceView(string Version, string Origin, DateTime GeneratedAt, string? Session, string MarketPhase, bool Partial, List<DataQuality> Quality, List<DataAvailability> Availability,
    IntelligenceSummary Summary, IntelligenceVolatility Volatility, List<ImpliedMoveView> ImpliedMove, PercentileHistory Percentiles, List<IntelligenceRelation> Relations, List<TermSegment> Segments,
    List<IntelligenceSituation> Situations, List<EndedSituation> Ended, List<DismissedAlert> Dismissed, IntelligenceResearch Research);

/// <summary>
/// Inteligencia de Mercado (WS-0159): lee el tablero ya armado y dice qué cambió, qué lo apoya y qué lo contradice. Son cuentas determinísticas; no
/// llama a ningún modelo, no pide datos nuevos, no agrega situaciones ni toca reglas. Un dato que falta viaja vacío, con su motivo.
/// </summary>
public static class TradeIntelligence
{
    public const string Version = "1.2";
    // En la práctica a ciegas tampoco viaja cuántas ruedas hay antes: con el inicio de la serie, eso dice la fecha.
    private const int HistoryShown = 252, BlindShown = 60, Recent = 10, SkewMinimum = PercentileMinimum;
    private static readonly CultureInfo Es = CultureInfo.GetCultureInfo("es-AR");

    public static string Theme(string id) => id switch
    {
        "div.maximo-angosto" => "Sectores", "div.suben-juntos" => "Volatilidad implícita",
        _ when id.StartsWith("precio.") => "Movimiento de SPY",
        _ when id.StartsWith("vol.rv") => "Volatilidad realizada",
        _ when id.StartsWith("vol.") => "Volatilidad implícita",
        _ when id.StartsWith("macro.credito") => "Crédito",
        _ when id.StartsWith("macro.oro") || id.StartsWith("macro.petroleo") => "Materias primas",
        _ when id.StartsWith("macro.") => "Tasas y dólar",
        _ when id.StartsWith("interna.iguales") || id.StartsWith("interna.chicas") || id.StartsWith("interna.gigantes") => "Concentración",
        _ => "Sectores",
    };

    public static TradeIntelligenceView Build(TradeState s, IReadOnlyList<(string Session, double? Put, double? Call)> skew)
    {
        var x = s.Series ?? throw new InvalidOperationException("El tablero no trae sus series.");
        bool blind = s.Mode == "practice"; int last = x.Spy.Length - 1;
        var implied = ImpliedMove(s); var segments = Segments(s); var percentiles = Percentiles(s, x, last, skew, blind); var relations = Relations(x, last);
        var extra = Derived(s, x, last); var runs = x.Metrics.Values.ToDictionary(m => m.Id, m => Runs(m.P));
        var found = s.Situations.Select(v => v.Id.StartsWith("div.") ? v with { SessionsActive = Streak(v.Id, x, last) } : v).ToList();
        // Una situación por tema: la más extrema al frente y el resto adentro. Dos alertas del mismo tema son un solo hecho.
        var situations = found.GroupBy(v => Theme(v.Id)).Select(g => g.OrderByDescending(v => v.Percentile is double p ? Math.Abs(p - 50) : 0).ThenBy(v => v.SessionsActive).ToList())
            .Select(g => Situation(g[0], g.Skip(1).ToList(), s, x, last, extra, implied, blind)).OrderByDescending(v => v.Phase == "nueva").ThenByDescending(v => v.Phase == "se_intensifica").ToList();
        return new(Version, "api", s.GeneratedAt, s.Session, s.MarketPhase, s.Partial, s.Health.Select(h => new DataQuality(h.Name, h.State, h.AsOf, h.Note)).ToList(),
            Availability(s, implied, segments, percentiles, relations, situations, blind), Summary(found, situations, runs, last, blind), Volatility(s), implied, percentiles, relations, segments, situations,
            Ended(x, runs, last), Dismissed(s, blind), new(false, null, 0, 0));
    }

    // ── Movimiento implícito, en dólares ──

    internal static List<ImpliedMoveView> ImpliedMove(TradeState s)
    {
        var rows = s.Term.ToList();
        // El vencimiento elegido puede no estar en la curva: se arma con lo que trae su comparación.
        if (s.Move is { } mv && rows.All(r => r.Label != mv.Label)) rows.Add(new(mv.Label, mv.Dte, null, null, mv.ImpliedPct / 100 * s.Spot, mv.ImpliedPct, null, null, null, null, null, null, null, null));
        return rows.OrderBy(r => r.Dte).Select(r =>
        {
            bool selected = s.Move?.Label == r.Label; double spot = s.Spot; int sessions = Ahead(s, r.Label) ?? TradeStateBuilder.SessionsIn(r.Dte);
            if (r.Straddle is not double m || !(m > 0)) return new ImpliedMoveView(r.Label, r.Dte, sessions, selected, spot, r.AtmStrike, null, null, null, null, null, null, null, null, null, null, null, "sin cotización utilizable del call y la put centrales");
            double? sigma = r.AtmIv is > 0 ? r.AtmIv.Value / 100 * Math.Sqrt(r.Dte / 365.0) : null;
            double? C(double? v) => v is double d && double.IsFinite(d) ? Math.Round(d, 2) : null;
            return new ImpliedMoveView(r.Label, r.Dte, sessions, selected, spot, r.AtmStrike, C(m), C(m / spot * 100), C(spot - m), C(spot + m), C(r.AtmStrike - m), C(r.AtmStrike + m),
                C(sigma is double a ? spot * Math.Exp(-a) : null), C(sigma is double b ? spot * Math.Exp(b) : null), C(m * 100), selected ? s.Move!.InsideShare : null, selected ? C(s.Move!.MedianAbsPct / 100 * spot) : null, null);
        }).ToList();
    }

    internal static List<TermSegment> Segments(TradeState s)
    {
        var rows = s.Term.Where(e => e.AtmIv is > 0 && e.Dte > 0).OrderBy(e => e.Dte).ToList(); var r = new List<TermSegment>();
        for (int i = 0; i < rows.Count; i++)
        {
            var b = rows[i]; var a = i == 0 ? null : rows[i - 1]; int from = a?.Dte ?? 0;
            double var0 = a == null ? 0 : a.AtmIv!.Value * a.AtmIv.Value * a.Dte, var1 = b.AtmIv!.Value * b.AtmIv.Value * b.Dte, w = (var1 - var0) / 365 / 10000;
            int? counted = a == null ? Ahead(s, b.Label) : Ahead(s, b.Label) - Ahead(s, a.Label); int sessions = counted ?? 0;
            string? problem = counted == null ? "no se pueden contar las ruedas del tramo" : sessions < 1 ? "no hay ruedas en el tramo" : w <= 0 ? "las cotizaciones de los dos vencimientos se contradicen" : null;
            double? daily = problem == null ? Math.Sqrt(w / sessions) * 100 : null;
            r.Add(new(a?.Label ?? "hoy", b.Label, Math.Max(0, sessions), daily is double v ? Math.Round(v, 2) : null, daily is double u ? Math.Round(u / 100 * s.Spot, 2) : null,
                s.Events.Where(e => e.Kind is "macro" or "fed" or "balance" && e.Days <= b.Dte && (a == null ? Pending(e, s) : e.Days > from)).Select(e => e.Days == 0 && e.Kind == "balance" ? e.Name + " (hoy, hora sin confirmar)" : e.Name).Distinct().ToList(), problem));
        }
        return r;
    }

    /// <summary>Todavía no ocurrió. Uno de hoy cuenta sólo si no pasó su hora ni la rueda; a ciegas la rueda ya cerró. Un balance de hoy
    /// no trae hora y suele salir tras el cierre: se conserva.</summary>
    internal static bool Pending(TradeEvent e, TradeState s) => e.Days > 0 || e.Days == 0 && e.Kind == "balance" && s.Mode != "practice" || e.Days == 0 && s.MarketPhase is "antes" or "abierto"
        && !(TimeSpan.TryParse(e.Time, CultureInfo.InvariantCulture, out var at) && TradeMarket.TimeNy(s.GeneratedAt) >= at);

    /// <summary>Ruedas que faltan hasta un vencimiento: la última guardada no cuenta, salvo que esté en curso o por abrir.</summary>
    private static int? Ahead(TradeState s, string label) => s.TermSessions != null ? s.TermSessions.TryGetValue(label, out var known) ? known : null
        : Sessions(Date(s.Session), Date(label)) is int n ? n + (s.Partial || s.MarketPhase == "antes" && Date(s.Session) == TradeMarket.TodayNy(s.GeneratedAt) ? 1 : 0) : null;

    private static DateOnly? Date(string? label) => DateOnly.TryParseExact(label, "yyyy-MM-dd", CultureInfo.InvariantCulture, DateTimeStyles.None, out var d) ? d : null;

    /// <summary>Ruedas después de una fecha y hasta la otra, inclusive; null si alguna no se conoce o el calendario no llega.</summary>
    internal static int? Sessions(DateOnly? after, DateOnly? to)
    {
        if (after is not DateOnly a || to is not DateOnly b) return null;
        int n = 0;
        for (var d = a.AddDays(1); d <= b; d = d.AddDays(1))
        {
            if (d.DayOfWeek is DayOfWeek.Saturday or DayOfWeek.Sunday) continue;
            var kind = NyseCalendar.Kind(d);
            if (kind == NyseDay.Unknown) return null;
            if (kind != NyseDay.Closed) n++;
        }
        return n;
    }

    // ── Historia de percentiles ──

    private static PercentileHistory Percentiles(TradeState s, TradeSeries x, int last, IReadOnlyList<(string Session, double? Put, double? Call)> skew, bool blind)
    {
        // A ciegas, dónde arranca una serie dice qué rueda es. Se muestran 60 ruedas y sólo de las series que ya las tienen completas en la primera
        // rueda que se puede sortear: así la forma de la respuesta es igual para todas.
        int from = Math.Max(0, last + 1 - (blind ? BlindShown : HistoryShown));
        var rows = x.Metrics.Values.Select(m =>
        {
            var before = m.X.Take(last).ToArray(); int first = Array.FindIndex(m.X, double.IsFinite), have = before.Count(double.IsFinite), recent = before.TakeLast(PercentileWindow).Count(double.IsFinite);
            var shown = m.P.Skip(from).ToArray(); var valid = shown.Where(double.IsFinite).ToList();
            bool starting = blind && Array.FindIndex(m.P, double.IsFinite) is var p0 && (p0 < 0 || p0 > TradePractice.MinHistory - BlindShown);
            return new PercentileSeries(m.Id, m.Name, m.Unit, N(m.X[last]), N(m.P[last], 0), starting ? Array.Empty<double?>() : shown.Select(v => N(v, 0)).ToArray(), Percentile(before, m.X[last]) is double p ? Math.Round(p) : null,
                blind || first < 0 ? null : x.Labels[first], blind ? null : have, blind || valid.Count < PercentileMinimum ? null : Math.Round(valid.Count(v => v is <= TradeStateBuilder.TailLow or >= TradeStateBuilder.TailHigh) * 100.0 / valid.Count, 1),
                blind ? null : recent, PercentileMinimum, s.Metrics.FirstOrDefault(v => v.Id == m.Id)?.Missing);
        }).ToList();
        PercentileSeries Own(string id, string name, Func<(string Session, double? Put, double? Call), double?> f)
        {
            var known = skew.Where(k => f(k) != null && (s.Session == null || string.CompareOrdinal(k.Session, s.Session) < 0)).Select(k => f(k)!.Value).ToList();
            double? now = s.Chain is not { } c ? null : id == "opciones.skew_put" ? c.PutSkew : c.CallSkew;
            double? p = now is double v ? Percentile(known.TakeLast(PercentileWindow), v, SkewMinimum) : null;
            return new(id, name, "pts", now, p is double q ? Math.Round(q) : null, Array.Empty<double?>(), null, null, blind ? null : known.Count, null, blind ? null : Math.Min(known.Count, PercentileWindow), SkewMinimum,
                blind ? "en la práctica no hay historia de asimetría sin conocer fechas" : now == null ? "sin dato de hoy" : p == null ? $"hay {known.Count} ruedas guardadas de {SkewMinimum} necesarias: se junta una por rueda terminada" : null);
        }
        rows.Add(Own("opciones.skew_put", "Asimetría de puts, delta 25", k => k.Put)); rows.Add(Own("opciones.skew_call", "Asimetría de calls, delta 25", k => k.Call));
        return new(x.Labels.Skip(from).ToArray(), PercentileWindow, PercentileMinimum, rows);
    }

    // ── Relaciones ──

    private static List<IntelligenceRelation> Relations(TradeSeries x, int last)
    {
        var spy = x.Returns("SPY", 1);
        double[] Points(string s) => x.Close.TryGetValue(s, out var c) ? Change(c, 1) : Map(last + 1, _ => double.NaN);
        return new()
        {
            Relation("spy-tlt", "SPY y bonos largos", "correlacion", "", x.Returns("TLT", 1), spy, last), Relation("spy-uup", "SPY y dólar", "correlacion", "", x.Returns("UUP", 1), spy, last),
            Relation("spy-gld", "SPY y oro", "correlacion", "", x.Returns("GLD", 1), spy, last), Relation("vix-spy", "VIX por cada 1 % de SPY", "sensibilidad", "pts", Points("VIX"), spy, last),
            Relation("hyg-spy", "Crédito de alto riesgo por cada 1 % de SPY", "sensibilidad", "%", x.Returns("HYG", 1), spy, last), Relation("iwm-spy", "Empresas chicas por cada 1 % de SPY", "sensibilidad", "%", x.Returns("IWM", 1), spy, last),
        };
    }

    /// <summary>63 ruedas con intervalo de 95 %, contra las 252 anteriores a esa ventana.</summary>
    internal static IntelligenceRelation Relation(string id, string label, string measure, string unit, double[] y, double[] x, int last, int window = 63)
    {
        var now = Fit(y, x, last - window + 1, last, measure); var before = Fit(y, x, last - window - PercentileWindow + 1, last - window, measure);
        if (now == null) return new(id, label, measure, unit, window, null, null, null, N(before?.Value ?? double.NaN), "dato_en_duda", "Faltan ruedas confiables en la ventana.");
        var (v, lo, hi) = now.Value; bool zero = lo <= 0 && hi >= 0; double? b = before?.Value;
        string state = zero ? "sin_relacion" : b is double p && Math.Sign(p) != Math.Sign(v) && (before!.Value.Low > 0 || before.Value.High < 0) ? "cambio_de_signo" : b is double q && (q < lo || q > hi) ? "se_separa" : "estable";
        string note = state switch
        {
            "sin_relacion" => "El intervalo incluye el cero: hoy no se distingue una relación.", "cambio_de_signo" => "Va al revés que en el año anterior a esta ventana.",
            "se_separa" => "El valor del año anterior quedó fuera del intervalo.", _ => b == null ? "Sin historia anterior para comparar." : "Compatible con el año anterior.",
        };
        return new(id, label, measure, unit, window, N(v), N(lo), N(hi), N(b ?? double.NaN), state, note + " Intervalo aproximado: supone ruedas independientes.");
    }

    private static (double Value, double Low, double High)? Fit(double[] y, double[] x, int from, int to, string measure)
    {
        if (from < 0) return null;
        var p = Enumerable.Range(from, to - from + 1).Where(i => double.IsFinite(y[i]) && double.IsFinite(x[i])).Select(i => (X: x[i], Y: y[i])).ToList();
        int n = p.Count; if (n < (to - from + 1) * 0.9 || n < 20) return null;
        double mx = p.Average(v => v.X), my = p.Average(v => v.Y), sxx = p.Sum(v => (v.X - mx) * (v.X - mx)), syy = p.Sum(v => (v.Y - my) * (v.Y - my)), sxy = p.Sum(v => (v.X - mx) * (v.Y - my));
        if (!(sxx > 0) || !(syy > 0)) return null;
        double r = Math.Clamp(sxy / Math.Sqrt(sxx * syy), -0.999999, 0.999999), beta = sxy / sxx;
        if (measure == "correlacion") { double z = Math.Atanh(r), e = 1.96 / Math.Sqrt(n - 3); return (r, Math.Tanh(z - e), Math.Tanh(z + e)); }
        double se = Math.Sqrt(Math.Max(0, syy - beta * sxy) / (n - 2) / sxx) * 1.96;
        return (beta, beta - se, beta + se);
    }

    // ── Situaciones ──

    /// <summary>Por rueda: 0 sin situación, 1 en la cola alta, −1 en la baja, y desde cuándo. La misma regla de entrada y salida del tablero.</summary>
    internal static (int[] Side, int[] Since) Runs(double[] p)
    {
        var side = new int[p.Length]; var since = new int[p.Length]; int now = 0, start = -1;
        for (int i = 0; i < p.Length; i++)
        {
            if (double.IsFinite(p[i]))
            {
                if (now != 0 && (now > 0 ? p[i] < TradeStateBuilder.RearmHigh : p[i] > TradeStateBuilder.RearmLow)) now = 0;
                if (p[i] >= TradeStateBuilder.TailHigh && now <= 0) { now = 1; start = i; } else if (p[i] <= TradeStateBuilder.TailLow && now >= 0) { now = -1; start = i; }
                side[i] = now; since[i] = start;
            }
        }
        return (side, since);
    }

    private static string Id(string metric, int side) => metric + (side > 0 ? ".alto" : ".bajo");

    private static IntelligenceSummary Summary(List<SituationView> found, List<IntelligenceSituation> now, Dictionary<string, (int[] Side, int[] Since)> runs, int last, bool blind)
    {
        HashSet<string> At(int i) => runs.Where(r => r.Value.Side[i] != 0 && TradeStateBuilder.Readings.ContainsKey((r.Key, r.Value.Side[i] > 0))).Select(r => Theme(r.Key)).ToHashSet();
        // Lo habitual se mide en las ruedas en que casi todas las medidas ya tenían percentil.
        var days = Enumerable.Range(Math.Max(0, last - 504), Math.Min(504, last)).Where(i => i >= PercentileWindow + BetaWindow).ToList();
        var counts = days.Select(i => At(i).Count).OrderBy(c => c).ToList(); var yesterday = last > 0 ? At(last - 1) : new(); yesterday.UnionWith(found.Where(v => v.Id.StartsWith("div.") && v.SessionsActive > 1).Select(v => Theme(v.Id)));
        double? Q(double q) => blind || counts.Count < PercentileMinimum ? null : counts[(int)Math.Min(counts.Count - 1, q * counts.Count)];
        return new(now.Count, now.Count(s => !yesterday.Contains(s.Theme)), Q(0.5), Q(0.9), blind ? null : counts.Count);
    }

    /// <summary>Lo que dejó de ser extremo en las últimas cinco ruedas: también es noticia.</summary>
    private static List<EndedSituation> Ended(TradeSeries x, Dictionary<string, (int[] Side, int[] Since)> runs, int last)
    {
        var r = new List<EndedSituation>();
        foreach (var (id, run) in runs)
            for (int i = last; i > last - 5 && i > 0; i--)
            {
                int side = run.Side[i - 1];
                if (side == 0 || run.Side[i] == side || !double.IsFinite(x.Metrics[id].P[i]) || !TradeStateBuilder.Readings.TryGetValue((id, side > 0), out var reading)) continue;
                int start = run.Since[i - 1]; var m = x.Metrics[id]; var span = Enumerable.Range(start, i - start).Select(k => m.X[k]).Where(double.IsFinite).ToList();
                r.Add(new(Id(id, side), Theme(id), reading.Title, x.Labels[start], x.Labels[i], i - start, N(side > 0 ? span.Max() : span.Min()), m.Unit)); break;
            }
        return r;
    }

    /// <summary>Ruedas seguidas que se cumple una divergencia, con las mismas condiciones del tablero. Por lo menos una: el tablero la encontró hoy.</summary>
    internal static int Streak(string id, TradeSeries x, int last)
    {
        double[] spy = x.Close[TradeUniverse.Spy], vix = x.Close["VIX"], breadth = x.Metrics["interna.sectores"].X; int n = 1;
        bool At(int i) => id == "div.maximo-angosto" ? spy[i] >= Enumerable.Range(i - 63, 63).Max(k => spy[k]) && breadth[i] <= 5
            : (spy[i] / spy[i - 5] - 1) * 100 >= 1 && vix[i] - vix[i - 5] >= 1;
        while (last - n >= 63 && At(last - n)) n++;
        return n;
    }

    private static double Typical(double[] x, int last, int n)
    {
        var c = Enumerable.Range(Math.Max(n, last - PercentileWindow), last - Math.Max(n, last - PercentileWindow)).Select(i => Math.Abs(x[i] - x[i - n])).Where(double.IsFinite).OrderBy(v => v).ToList();
        return c.Count < PercentileMinimum || !(c[c.Count / 2] > 0) ? double.NaN : c[c.Count / 2];
    }

    private static Dictionary<string, double> Derived(TradeState s, TradeSeries x, int last)
    {
        var spy1 = x.Returns("SPY", 1); var w = spy1.Skip(last - 20).Select(v => Math.Log(1 + v / 100)).ToArray(); double mean = w.Average(), total = w.Sum(v => (v - mean) * (v - mean));
        double? Rv(string id) => s.Volatility?.Realized.FirstOrDefault(r => r.Id == id)?.Value;
        bool calendar = !s.Missing.Any(m => m.Contains("no respondió") && (m.Contains("BLS") || m.Contains("Fed")));
        double Count(Func<TradeEvent, bool> f) => s.Events.Count(e => e.Days <= 7 && Pending(e, s) && f(e));
        // Un calendario que no llega no es una semana sin eventos. A ciegas, las fuentes no dan completas las fechas pasadas.
        bool blind = s.Mode == "practice", nyse = !blind && Enumerable.Range(0, 8).All(i => NyseCalendar.Kind(TradeMarket.TodayNy(s.GeneratedAt).AddDays(i)) != NyseDay.Unknown);
        return new()
        {
            ["x.un_dia"] = total > 0 ? w.Max(v => (v - mean) * (v - mean)) / total * 100 : double.NaN, ["x.rv5_rv21"] = Rv("rv5") - Rv("rv21") ?? double.NaN,
            ["x.corr21"] = Correlation(spy1, x.Returns("TLT", 1), 21)[last], ["x.eventos5"] = calendar && !blind ? Count(e => e.Kind is "macro" or "fed") : double.NaN, ["x.feriados5"] = nyse ? Count(e => e.Kind == "feriado") : double.NaN,
            ["x.trimestral"] = Date(s.Session) is DateOnly day ? Quarterly(day) ? 1 : 0 : s.Events.Any(e => e.Days == 0 && e.Name == "Vencimiento trimestral") ? 1 : 0,
        };
    }

    /// <summary>Tercer viernes del último mes del trimestre, o la víspera si ese viernes no abre.</summary>
    internal static bool Quarterly(DateOnly d)
    {
        static bool Third(DateOnly f) => f.DayOfWeek == DayOfWeek.Friday && f.Month % 3 == 0 && f.Day is >= 15 and <= 21;
        return Third(d) || Third(d.AddDays(1)) && NyseCalendar.Kind(d.AddDays(1)) == NyseDay.Closed;
    }

    private static IntelligenceSituation Situation(SituationView v, List<SituationView> rest, TradeState s, TradeSeries x, int last, Dictionary<string, double> extra, List<ImpliedMoveView> implied, bool blind)
    {
        bool own = v.Id.EndsWith(".alto") || v.Id.EndsWith(".bajo"); int side = v.Id.EndsWith(".bajo") ? -1 : 1; var m = x.Metrics[v.Metrics[0]]; int start = last - v.SessionsActive + 1;
        // Desde que empezó, hasta cinco ruedas: antes de eso el cambio es el de haber entrado, no el de cómo sigue.
        int k = Math.Clamp(v.SessionsActive - 1, 1, 5); double change = m.X[last] - m.X[last - k], typical = Typical(m.X, last, k), pace = side * change / typical;
        string phase = v.SessionsActive <= 1 ? "nueva" : !own || !double.IsFinite(pace) ? "estable" : pace >= 1 ? "se_intensifica" : pace <= -1 ? "se_normaliza" : "estable";
        int from = Math.Max(0, last + 1 - Recent); var active = Enumerable.Range(start, v.SessionsActive).Where(i => double.IsFinite(m.X[i])).ToList();
        int peak = side > 0 ? active.MaxBy(i => m.X[i]) : active.MinBy(i => m.X[i]);
        string Show(double d) => TradeStateBuilder.Show(d, m.Unit);
        // La diferencia entre dos porcentajes son puntos, no un porcentaje.
        string Moved(double d) => TradeStateBuilder.Show(d, m.Unit == "%" ? "pp" : m.Unit);
        string how = phase switch
        {
            _ when !own => v.SessionsActive == 1 ? "Empezó en esta rueda." : $"Se cumple hace {v.SessionsActive} ruedas seguidas. Es sí o no: no tiene intensidad.", "nueva" => "Empezó en esta rueda.", _ when !double.IsFinite(pace) => "Sin historia suficiente para decir si cambia.",
            _ => $"{(phase == "se_intensifica" ? "Se aleja más de lo normal" : phase == "se_normaliza" ? "Vuelve hacia lo normal" : "Sin cambio de fondo")}: {(change > 0 ? "+" : "")}{Moved(change)} en {(k == 1 ? "una rueda" : k + " ruedas")}; lo típico es {Moved(typical)}."
                + (peak == last ? " Hoy marca su extremo." : $" Su extremo fue {Show(m.X[peak])}, hace {(last - peak == 1 ? "una rueda" : last - peak + " ruedas")}."),
        };
        var evidence = new List<SituationEvidence>(); var watch = new List<SituationWatch>();
        // Un origen vota una sola vez, con el mismo mapa que el Radar; el de la propia situación ya está contado.
        var voted = new HashSet<string> { TradeRadar.Origin(v.Metrics[0]) };
        foreach (var r in TradeEvidence.Rules.GetValueOrDefault(v.Id) ?? new())
        {
            bool computed = r.Metric.StartsWith("x."); var em = computed ? null : x.Metrics[r.Metric]; var (name, unit) = computed ? TradeEvidence.Derived[r.Metric] : (em!.Name, em.Unit);
            double raw = computed ? extra[r.Metric] : em!.X[last], seen = r.By switch { 'p' => em!.P[last], 'd' => (raw - em!.X[last - 5]) / Typical(em.X, last, 5), _ => raw }; bool known = double.IsFinite(raw) && double.IsFinite(seen);
            string what = r.By switch { 'p' => "percentil", 'd' => "cambio", _ => "valor" }, rule = Flag(r.Metric) ? $"Si {(r.Up ? "hay" : "no hay")}, apoya {r.Hypothesis}; si {(r.Up ? "no" : "hay")}, {(r.Against < -0.5 ? "no dice nada" : "la contradice")}." : Rule(r, unit);
            string shown = !known ? "sin dato" : TradeStateBuilder.Show(raw, Flag(r.Metric) ? "de 11" : unit).Replace(" de 11", "") + (r.By == 'p' ? $", percentil {seen:0}" : r.By == 'd' ? $", {seen.ToString("0.0", Es)} veces su cambio típico en 5 ruedas" : "");
            string stance = known ? r.Stance(seen) : "sin_dato"; bool repeated = stance is "a_favor" or "en_contra" && !voted.Add(TradeRadar.Origin(r.Metric)); if (repeated) stance = "neutral";
            evidence.Add(new($"{name}: {shown}.{(repeated ? " Sale de la misma medida que otra: no suma." : "")}", stance, r.Hypothesis, Flag(r.Metric) ? "evento" : r.Metric is "x.corr21" or "macro.corr" ? "asociacion" : "dato", computed ? "cálculo propio" : "tablero", r.Metric, N(raw), rule));
            if (!known || Flag(r.Metric)) continue;   // un sí o no del calendario no tiene umbral que vigilar
            bool supports = stance == "a_favor"; double cut = supports ? r.Against : r.For; bool above = supports ? !r.Up : r.Up;
            watch.Add(new($"{name} {(above ? "sobre" : "bajo")} {Cut(cut, r.By, unit)}", r.Metric, what, above ? ">" : "<", Math.Round(cut, 4), N(seen), supports ? "descarta" : "confirma", r.Hypothesis));
        }
        if (own) watch.Add(new($"Termina cuando vuelve {(side > 0 ? "bajo" : "sobre")} percentil {(side > 0 ? TradeStateBuilder.RearmHigh : TradeStateBuilder.RearmLow):0}", m.Id, "percentil", side > 0 ? "<" : ">", side > 0 ? TradeStateBuilder.RearmHigh : TradeStateBuilder.RearmLow, N(m.P[last], 0), "termina", null));
        var before = m.X.Take(last).ToArray(); double? wide = Percentile(before, m.X[last]) is double pl ? Math.Round(pl) : null; int first = Array.FindIndex(m.X, double.IsFinite); string? since = blind ? null : x.Labels[first];
        var year = m.X.Skip(Math.Max(0, last - PercentileWindow)).Take(Math.Min(last, PercentileWindow)).Where(double.IsFinite).OrderBy(d => d).ToList(); double? median = year.Count < PercentileMinimum ? null : N(year[year.Count / 2]);
        var chosen = implied.FirstOrDefault(i => i.Selected && i.Missing == null);
        return new(v.Id, Theme(v.Id), v.Title, evidence.Any(e => e.Stance is "a_favor" or "en_contra") ? "hipotesis" : "observacion", phase, v.SessionsActive,
            new(N(m.X[last]), m.Unit, median, v.Fact + (median is double md ? $" Lo habitual en un año: {Show(md)}." : "")),
            !own ? new(null, null, null, "Es una coincidencia de dos medidas: no tiene percentil propio.") : new(N(m.P[last], 0), wide, since, wide == null ? "Sin historia más larga que un año." : $"Contra toda la historia disponible{(blind ? "" : $" ({before.Count(double.IsFinite)} ruedas)")}, percentil {wide:0}."),
            new(m.Id, x.Labels.Skip(from).ToArray(), m.X.Skip(from).Select(d => N(d)).ToArray(), m.P.Skip(from).Select(d => N(d, 0)).ToArray(), x.Labels[start], k, own ? N(change) : null, own ? N(typical) : null, own ? N(m.X[peak]) : null, own ? x.Labels[peak] : null, how),
            v.Metrics, new() { new("A", v.ReadingA, "catalogo"), new("B", v.ReadingB, "catalogo") }, evidence, Antecedents(v, m, x.Spy, last),
            chosen == null ? "Sin una cotización utilizable del vencimiento elegido." : $"A {chosen.Dte} días el straddle cobra {chosen.StraddleUsd!.Value.ToString("0.00", Es)} USD por acción: de {chosen.LowUsd!.Value.ToString("0.00", Es)} a {chosen.HighUsd!.Value.ToString("0.00", Es)}. No mide esta situación en particular.",
            new(chosen?.Dte.ToString() ?? "30-45", "Describe el contexto del plazo. No indica dirección."), watch, rest.Select(r => new RelatedSituation(r.Id, r.Title, r.Fact, r.SessionsActive)).ToList(), Limits(v.Id));
    }

    private static bool Flag(string id) => id is "x.eventos5" or "x.feriados5" or "x.trimestral";
    private static string Cut(double c, char by, string unit) => by switch
    {
        'p' => $"percentil {c:0}", 'd' => $"{c.ToString("0.#", Es).Replace("-", "−")} veces su cambio típico", _ => TradeStateBuilder.Show(Math.Round(c, 2), unit),
    };
    private static string Rule(EvidenceRule r, string unit) => $"{(r.Up ? "Sobre" : "Bajo")} {Cut(r.For, r.By, unit)} apoya {r.Hypothesis}; {(r.Up ? "bajo" : "sobre")} {Cut(r.Against, r.By, unit)} la contradice.";

    /// <summary>Qué hizo SPY después, contra lo que hizo siempre. Con menos de 10 episodios no se concluye; con más, falta una prueba que esta cuenta no hace.</summary>
    private static SituationAntecedents Antecedents(SituationView v, MetricSeries m, double[] spy, int last)
    {
        const int h = 21; int first = Array.FindIndex(m.P, double.IsFinite); var a = v.After;
        var all = first < 0 ? new() : Enumerable.Range(first, Math.Max(0, last - h - first + 1)).Select(i => (spy[i + h] / spy[i] - 1) * 100).Where(double.IsFinite).OrderBy(r => r).ToList();
        double? bm = all.Count == 0 ? null : Math.Round(all[all.Count / 2], 1), bu = all.Count == 0 ? null : Math.Round(all.Count(r => r > 0) * 100.0 / all.Count);
        string P(double? d) => d is double y ? y.ToString("+0.0;−0.0;0.0", Es) + " %" : "—";
        return new("Entradas anteriores a la misma cola, separadas por su vuelta a lo normal", a?.Episodes ?? 0, h, a?.MedianPct, a?.LowPct, a?.HighPct, a?.UpShare, bm, bu,
            a?.MedianPct == null ? "Menos de 3 casos: no se resume." : $"SPY a {h} ruedas: mediana {P(a.MedianPct)}, de {P(a.LowPct)} a {P(a.HighPct)}; subió en {a.UpShare:0} %.",
            bm == null ? "Sin base de comparación." : $"En todas las ruedas del período: mediana {P(bm)}; subió en {bu:0} %.", (a?.Episodes ?? 0) < 10 ? "muestra_insuficiente" : "sin_probar");
    }

    private static List<string> Limits(string id)
    {
        var l = new List<string> { "Los cortes de la evidencia son convenciones descriptivas: no están validados contra resultados.", "Cierres diarios: no separan qué pasó primero dentro de la rueda." };
        if (id.StartsWith("vol.prima")) l.Insert(0, "El VIX suma las colas del S&P 500 y la realizada mira para atrás: la resta no dice si las opciones están caras.");
        if (id.StartsWith("interna.gigantes") || id.StartsWith("interna.iguales")) l.Insert(0, "Sin los pesos del índice: no es el aporte de cada empresa.");
        if (id.StartsWith("interna.sectores") || id.StartsWith("div.maximo")) l.Insert(0, "Son 11 sectores, no la cantidad de acciones que suben.");
        if (id.StartsWith("vol.rv")) l.Insert(0, "Un solo día grande puede mantenerla en un extremo hasta que sale de la ventana.");
        return l;
    }

    // ── Volatilidad, descartes y disponibilidad ──

    private static IntelligenceVolatility Volatility(TradeState s)
    {
        var v = s.Volatility!; NumberView P(VolatilityPoint p) => new(p.Name, p.Value, "%", p.Definition, p.Missing); var gap = v.Gaps.First(g => g.Id == "vix-iv30"); var e = v.Expected;
        return new(P(v.Iv30), P(v.Vix), new(gap.Name, gap.Value, "pts", gap.Reads, gap.Value == null ? "falta una de las dos puntas" : null), v.Realized.Select(P).ToList(),
            new($"Realizada esperada a {e.Sessions} ruedas", e.Low, e.Value, e.High, "%", $"Experimental. {e.Method} Intervalo de {e.IntervalPct} %. {e.Evidence}", e.Missing));
    }

    /// <summary>Series que hoy no pueden abrir una situación porque su precio está en duda.</summary>
    private static List<DismissedAlert> Dismissed(TradeState s, bool blind) => blind ? new() : (s.Health.FirstOrDefault(h => h.Name.StartsWith("Datos descartados"))?.Note ?? "").Split("; ", StringSplitOptions.RemoveEmptyEntries)
        .Where(n => n.Contains("en duda") || n.Contains("sin confirmar")).Select(n => n.Split(": ", 2)).Where(n => n.Length == 2)
        .Select(n => new DismissedAlert("dato." + n[0], $"{n[0]}: sus variaciones no se informan", n[1], "El cierre no cierra con su propia rueda o falta confirmar sus distribuciones.")).ToList();

    private static List<DataAvailability> Availability(TradeState s, List<ImpliedMoveView> implied, List<TermSegment> segments, PercentileHistory pct, List<IntelligenceRelation> relations, List<IntelligenceSituation> situations, bool blind)
    {
        string Q(string? state) => state switch { "ok" => "ok", "delayed" => "demorado", "stale" => "viejo", _ => "falta" };
        var price = s.Health.FirstOrDefault(h => h.Name is "Precio diario de SPY" or "Cierre histórico"); var market = s.Health.FirstOrDefault(h => h.Name == "Resto del mercado") ?? price; var chain = s.Health.FirstOrDefault(h => h.Name.StartsWith("Opciones")) ?? (blind ? price : null);
        var calendar = s.Health.FirstOrDefault(h => h.Name == "Calendario") ?? price; var list = new List<DataAvailability>();
        // Si hay valor pero su fuente no dice de cuándo es, se trata como viejo.
        // Disponible: la cuenta existe. Si hoy no hay con qué hacerla, la calidad dice «falta» y la pantalla no muestra número.
        void Live(string path, string label, SourceHealth? from, bool any, string detail, string? missing = null, string state = "disponible", bool warn = false) =>
            list.Add(new(path, label, state, !any ? "falta" : Q(from?.State) is var q && q == "falta" ? "viejo" : q, from?.AsOf, from?.Name, any || missing == null ? detail : missing, !any ? "falta" : warn || state == "parcial" || Q(from?.State) != "ok" ? "valor_con_aviso" : "valor"));
        void No(string path, string label, string state, string detail, string show, string? source = null) => list.Add(new(path, label, state, "no_aplica", null, source, detail, show));
        var v = s.Volatility!; var skew = pct.Series.First(p => p.Id == "opciones.skew_put");
        Live("summary", "Temas activos y nuevos", market, true, "Una situación por tema. Lo habitual sale de hasta 504 ruedas.");
        Live("volatility.iv30", "IV central a 30 días", chain, v.Iv30.Value != null, "Interpolada entre dos vencimientos.", v.Iv30.Missing);
        Live("volatility.vix", "VIX", market, v.Vix.Value != null, "S&P 500, no SPY.", v.Vix.Missing);
        Live("volatility.realized", "Realizada de 5, 10, 21 y 63 ruedas", price, v.Realized.All(r => r.Value != null), "Retorno total, de cierre a cierre.", v.Realized.FirstOrDefault(r => r.Missing != null)?.Missing);
        Live("volatility.expectedRealized", "Realizada esperada", chain, v.Expected.Value != null, "Experimental: sirve la banda, no el valor central.", v.Expected.Missing, warn: true);
        Live("impliedMove[]", "Límites en dólares del movimiento implícito", chain, implied.Any(i => i.Missing == null), "Straddle central de cada vencimiento. No descuenta el dividendo.", "Ningún vencimiento tiene cotización utilizable.");
        Live("percentiles.series[]", "Historia de percentiles de las medidas del tablero", market, true, $"{pct.Dates.Length} ruedas; cada percentil usa sólo las {pct.Window} anteriores.");
        list.Add(new("percentiles.series[opciones.*]", "Percentil propio de la asimetría", skew.P1y != null ? "disponible" : "sin_historia", skew.P1y != null ? Q(chain?.State) : "no_aplica", null, "Una foto por rueda terminada", skew.Missing ?? "Historia propia.", skew.P1y != null ? "valor" : "falta"));
        Live("relations[]", "Relaciones con intervalo y contra el año anterior", market, relations.Any(r => r.Value != null), "Correlación y sensibilidad de 63 ruedas. Intervalo aproximado.", "Faltan ruedas confiables.");
        Live("segments[]", "Movimiento diario que cobra cada tramo", chain, segments.Any(g => g.DailyMovePct != null), "Un desvío por rueda, con los eventos conocidos del tramo.", "Sin volatilidad por vencimiento.");
        Live("situations[].evolution", "Fase y evolución", market, true, "Compara el cambio reciente con el típico de esa medida.");
        Live("situations[].evidence", "Evidencia a favor y en contra", market, true, "Catálogo fijo de contrastes. Los cortes no están validados contra resultados.", state: "parcial");
        Live("situations[].antecedents", "Qué hizo SPY otras veces", price, true, "Con base de comparación. No prueba si la diferencia es azar.", state: "parcial");
        Live("situations[].rarity.pLong", "Rareza contra toda la historia", market, true, blind ? "Contra la historia guardada, no contra décadas." : "Contra lo guardado desde 12/2022, no contra décadas.", state: "parcial");
        Live("segments[].events", "Eventos del plazo", calendar, s.Events.Count > 0, blind ? "Incompleto: las fuentes no dan todas las fechas pasadas. Que un tramo no tenga eventos no quiere decir que no los hubiera." : "Empleo, inflación, Fed y balances de las gigantes.", "Sin calendario.", state: "parcial");
        No("research", "Análisis de agentes", "en_pausa", "Apagado por decisión del owner.", "nada");
        No("falta.tasas", "Relación con tasas reales y diferenciales", "calculable", "La fuente existe, con uno o dos días hábiles de atraso. Falta la cuenta.", "falta", "FRED");
        No("falta.consenso", "Consenso antes de cada dato macro", "sin_fuente", "Sin esto no hay sorpresa: se muestra sólo la reacción del precio.", "falta");
        No("falta.pesos", "Peso de cada empresa en el índice", "sin_fuente", "Gigantes contra SPY es un promedio simple.", "falta");
        No("falta.flujo", "Flujo comprador o vendedor de opciones", "sin_fuente", "Volumen e interés abierto no dicen quién abrió ni de qué lado.", "falta");
        No("falta.amplitud", "Acciones que suben contra las que bajan", "sin_fuente", "Se aproxima con 11 sectores e igual peso.", "falta");
        return list;
    }
}
