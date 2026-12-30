using System.Globalization;
using MathNet.Numerics.Distributions;

namespace DataFeed.Application.App.Trade;

/// <summary>Precio a futuro de SPY al vencimiento según la paridad entre calls y puts. <c>Low/High</c>: lo que permite la horquilla.</summary>
public record ImpliedForward(double Value, double Low, double High, int Strikes, double CarryPctAnnual);

/// <summary>
/// Probabilidad neutral al riesgo de TERMINAR debajo de <c>Price</c> (no de tocarlo). <c>BoundLowPct/BoundHighPct</c>: límites sin modelo, armados
/// con verticales a las puntas; afuera habría arbitraje. No son un intervalo de confianza.
/// </summary>
public record NeutralCumulative(double Price, double? NeutralBelowPct, double? BoundLowPct, double? BoundHighPct, double? DifferenceCheckPct, string? Missing);

public record NeutralRange(double? From, double? To, double? NeutralPct, double? BoundLowPct, double? BoundHighPct);

public record NeutralQuantile(double Pct, double? Price);

/// <summary>
/// <c>MeanAbsoluteMoveUsd</c>: straddle en el forward sin descontar, o sea la media neutral del movimiento absoluto. <c>CentralDeviationUsd</c>: un desvío
/// según la volatilidad central, distinto del straddle (cerca de 0,8 desvíos). Ninguno es un rango de 68 %: para eso están los cuantiles.
/// </summary>
public record NeutralDispersion(double CentralIvPct, double CentralDeviationUsd, double MeanAbsoluteMoveUsd, double? InsideMeanMovePct);

/// <summary>Varianza entre dos vencimientos. Las bandas salen sólo de la horquilla central. Es de todo el tramo, nunca de un evento.</summary>
public record ImpliedPeriod(string From, string To, int Sessions, double? PerSessionPct, double? LowPct, double? HighPct, List<string> Events, bool EventIsolated, string Reads);

/// <summary>La curva ajustada de un vencimiento, para interpolar: varianza total y su pendiente por log-strike.</summary>
public record ImpliedCurve(Func<double, double> W, Func<double, double> Slope, double Forward, double Lowest, double Highest);

public record DateCumulative(double Price, double? NeutralBelowPct, double? LowPct, double? HighPct, string? Missing);

/// <summary>Lectura interpolada a una fecha objetivo. <c>EventsBefore</c>: hasta ese día inclusive; <c>EventsAfter</c>: desde el siguiente hasta el vencimiento de la posición. Un balance sin hora de ese día va en las dos.</summary>
public record ImpliedAtDate(string Target, string Expiration, string From, string To, bool Interpolated, double? Share, double? Forward, double? CentralDeviationUsd, double? DeviationLowUsd,
    double? DeviationHighUsd, List<DateCumulative> Below, List<string> EventsBefore, List<string> EventsAfter, string? Missing);

public record MarketImpliedView
{
    public string Expiration { get; init; } = "";
    public DateTime AsOf { get; init; }
    public double Spot { get; init; }
    public double Days { get; init; }
    public string Measure { get; init; } = "neutral al riesgo: sale de precios, incluye primas y no es un pronóstico";
    public string Method { get; init; } = MarketImplied.Method;
    /// <summary>ok | con_reservas | sin_calcular.</summary>
    public string Quality { get; init; } = MarketImplied.Missing;
    public List<string> Reasons { get; init; } = new();
    public int OptionsUsed { get; init; }
    public double? LowestStrike { get; init; }
    public double? HighestStrike { get; init; }
    /// <summary>Error típico del ajuste, en medias horquillas.</summary>
    public double? FitError { get; init; }
    public ImpliedForward? Forward { get; init; }
    public NeutralDispersion? Dispersion { get; init; }
    public List<NeutralCumulative> Below { get; init; } = new();
    public List<NeutralRange> Ranges { get; init; } = new();
    public List<NeutralQuantile> Quantiles { get; init; } = new();
    [System.Text.Json.Serialization.JsonIgnore, Newtonsoft.Json.JsonIgnore] public (double Variance, double Error)? Central { get; init; }
    [System.Text.Json.Serialization.JsonIgnore, Newtonsoft.Json.JsonIgnore] public ImpliedCurve? Curve { get; init; }
}

/// <summary>
/// Lo que descuenta la cadena de un vencimiento (WS-0157). Forward por paridad, opciones fuera del dinero, curva SVI de varianza total y probabilidad
/// por la pendiente del precio respecto del strike (Breeden–Litzenberger). No usa la IV ni la delta del proveedor. Referencia y límites: frente «metodo».
/// </summary>
public static class MarketImplied
{
    public const string Method = "Forward por paridad, opciones fuera del dinero a precio medio, curva SVI y pendiente por strike (Breeden–Litzenberger).";
    public const string Ok = "ok", Doubtful = "con_reservas", Missing = "sin_calcular";
    /// <summary>Sólo para descontar: entre 0 y 5 % la tabla a 39 días cambió hasta 0,2 puntos. El forward no depende de ella.</summary>
    public const double DiscountRate = 0.037;
    private const double MinBid = 0.05, ParityBand = 0.015, Tick = 0.01;
    /// <summary>Con menos curvatura el ajuste hace un quiebre en un strike: densidad negativa. En 19 de 132 cadenas históricas el ajuste sin este piso dio densidad negativa.</summary>
    private const double MinSigma = 0.01;

    private readonly record struct Quote(double Strike, bool Call, double Bid, double Ask, double S, double Vega) { public double Half => Math.Max((Ask - Bid) / 2, Tick); }
    private readonly record struct Svi(double A, double B, double Rho, double M, double Sigma)
    {
        public double W(double k) { double y = k - M; return A + B * (Rho * y + Math.Sqrt(y * y + Sigma * Sigma)); }
        public double D1(double k) { double y = k - M; return B * (Rho + y / Math.Sqrt(y * y + Sigma * Sigma)); }
        public double D2(double k) { double y = k - M; return B * Sigma * Sigma / Math.Pow(y * y + Sigma * Sigma, 1.5); }
        /// <summary>Proporcional a la densidad: negativa es arbitraje de mariposa.</summary>
        public double G(double k) { double w = W(k), d = D1(k); return Math.Pow(1 - k * d / (2 * w), 2) - d * d / 4 * (1 / w + 0.25) + D2(k) / 2; }
    }

    /// <summary>La cadena de Trade tal como la lee el tablero: plazo exacto hasta el cierre de Nueva York del día de vencimiento.</summary>
    public static MarketImpliedView From(TradeChain chain, IReadOnlyList<double> cuts)
    {
        var at = chain.AsOf ?? default;
        if (chain.AsOf == null || !DateOnly.TryParseExact(chain.Expiry.Label, "yyyy-MM-dd", CultureInfo.InvariantCulture, DateTimeStyles.None, out var day))
            return new() { Expiration = chain.Expiry.Label, AsOf = at, Spot = chain.Spot, Reasons = new() { "falta la hora de la cadena o la fecha de vencimiento" } };
        return Build(chain.Expiry.Label, (TradeMarket.Utc(day, TradeMarket.CloseNy(day)) - at).TotalDays, chain.Spot, at, chain.Rows, cuts, !chain.SpotIsClose && TradeMarket.Phase(at) == "abierto");
    }

    /// <summary>El tramo entre dos vencimientos con las ruedas del calendario de NYSE y los eventos con fecha posterior al primero.</summary>
    public static ImpliedPeriod Period(MarketImpliedView from, MarketImpliedView to, IReadOnlyList<TradeEvent> events)
    {
        DateOnly? D(string? s) => DateOnly.TryParseExact(s, "yyyy-MM-dd", CultureInfo.InvariantCulture, DateTimeStyles.None, out var d) ? d : null;
        DateOnly? a = D(from.Expiration), b = D(to.Expiration);
        // Un balance sin hora del mismo día del primer vencimiento puede salir después del cierre: su efecto cae en este tramo.
        var inside = events.Where(e => (e.Kind is "macro" or "fed" or "balance") && D(e.Date) is DateOnly d && (d > a || d == a && Untimed(e)) && d <= b).ToList();
        return Period(from, to, TradeIntelligence.Sessions(a, b) ?? 0, inside.Select(e => Untimed(e) ? $"{e.Name} ({UntimedNote})" : e.Name).Distinct().ToList(), inside.Any(Untimed));
    }

    private const string UntimedNote = "sin hora: si sale después del cierre, mueve la rueda siguiente";
    /// <summary>La fuente da la fecha del balance y no la hora: no se sabe si mueve esa rueda o la siguiente.</summary>
    private static bool Untimed(TradeEvent e) => e.Kind == "balance" && string.IsNullOrEmpty(e.Time);

    /// <param name="cuts">Precios de corte; vacío: a 5 y 2,5 % del precio.</param>
    public static MarketImpliedView Build(string expiration, double days, double spot, DateTime asOf, IReadOnlyList<OptionRow> rows, IReadOnlyList<double> cuts, bool marketOpen)
    {
        var view = new MarketImpliedView { Expiration = expiration, AsOf = asOf, Spot = spot, Days = Math.Round(days, 2) };
        MarketImpliedView No(string why) => view with { Reasons = new() { why } };
        if (!(spot > 0) || !double.IsFinite(spot)) return No("falta el precio de SPY");
        if (!(days >= 1)) return No("falta menos de un día para el vencimiento: el método no sirve");
        double t = days / 365, disc = Math.Exp(-DiscountRate * t); var reasons = new List<string>();
        var quoted = rows.Where(r => r.Quoted && r.Bid > 0 && r.Ask > r.Bid).GroupBy(r => (r.Strike, r.Type)).Select(g => g.First()).ToList();
        var puts = quoted.Where(r => r.Type == "P").ToDictionary(r => r.Strike); var calls = quoted.Where(r => r.Type == "C").ToDictionary(r => r.Strike);

        var parity = calls.Keys.Where(k => puts.ContainsKey(k) && Math.Abs(k / spot - 1) < ParityBand).ToList();
        if (parity.Count < 3) return No("menos de tres strikes con call y put cotizados cerca del precio");
        double Weight(double k) => 1 / Math.Pow(calls[k].Ask!.Value - calls[k].Bid!.Value + puts[k].Ask!.Value - puts[k].Bid!.Value, 2);
        double At(double k) => k + (calls[k].Mid!.Value - puts[k].Mid!.Value) / disc;
        double f = parity.Sum(k => At(k) * Weight(k)) / parity.Sum(Weight);
        double tight = parity.Max(Weight); var near = parity.Where(k => Weight(k) >= tight / 9).ToList();
        double fLow = near.Min(k => k + (calls[k].Bid!.Value - puts[k].Ask!.Value) / disc), fHigh = near.Max(k => k + (calls[k].Ask!.Value - puts[k].Bid!.Value) / disc);
        double carry = Math.Log(f / spot) / t * 100;
        if (Math.Abs(f / spot - 1) > 0.03) return No("la paridad entre calls y puts da un forward imposible");
        if (near.Max(At) - near.Min(At) > 0.005 * spot) reasons.Add("los strikes centrales no coinciden en el forward");
        view = view with { Forward = new(R(f), R(fLow), R(fHigh), parity.Count, R(carry)) };

        var used = quoted.Where(r => r.Type == (r.Strike < f ? "P" : "C") && r.Bid >= MinBid).OrderBy(r => r.Strike).Select(r =>
        {
            bool call = r.Type == "C"; double s = TotalVol(call, f, r.Strike, r.Mid!.Value / disc);
            return new Quote(r.Strike, call, r.Bid!.Value, r.Ask!.Value, s, disc * f * Pdf(Math.Log(f / r.Strike) / s + s / 2));
        }).Where(q => q.S > 0 && q.Vega > 0).ToList();
        if (used.Count(q => !q.Call) < 5 || used.Count(q => q.Call) < 5) return No("menos de cinco opciones cotizadas fuera del dinero de un lado") with { Forward = view.Forward };
        double kMin = used[0].Strike, kMax = used[^1].Strike;
        var (svi, error) = Fit(used, f);
        if (error > 3) reasons.Add($"la curva se aparta de los precios medios {error:0.0} medias horquillas");
        double L(double k) => Math.Log(k / f);
        if (Enumerable.Range(0, 201).Any(i => { double k = L(kMin) + (L(kMax) - L(kMin)) * i / 200; return !(svi.W(k) > 0) || svi.G(k) < 0; }))
            return No("la curva ajustada tiene arbitraje entre strikes") with { Forward = view.Forward };
        var gaps = used.Zip(used.Skip(1)).Where(p => Math.Abs(p.First.Strike / spot - 1) < 0.05 && p.Second.Strike - p.First.Strike > 0.015 * spot).ToList();
        if (gaps.Count > 0) reasons.Add($"faltan strikes entre {gaps[0].First.Strike:0.##} y {gaps[0].Second.Strike:0.##}");
        if (!marketOpen) reasons.Add("cotizaciones con el mercado cerrado: no reemplazan a las de la rueda");

        double Cdf(double price) => Terminal(L(price), svi.W(L(price)), svi.D1(L(price)));
        double? Quantile(double p)
        {
            double a = kMin, b = kMax; if (Cdf(a) > p || Cdf(b) < p) return null;
            for (int i = 0; i < 60; i++) { double m = (a + b) / 2; if (Cdf(m) < p) a = m; else b = m; }
            return R((a + b) / 2);
        }
        var points = (cuts.Count > 0 ? cuts : new[] { 0.95, 0.975, 1.025, 1.05 }.Select(x => Math.Round(spot * x))).Where(double.IsFinite).Distinct().OrderBy(x => x).ToList();
        var below = points.Select(k =>
        {
            if (k < kMin || k > kMax) return new NeutralCumulative(k, null, null, null, null, $"no hay opciones utilizables a ese precio (de {kMin:0.##} a {kMax:0.##})");
            var (lo, hi) = Bounds(k, puts, calls, disc); double p = Cdf(k);
            string? why = lo > hi + 1e-9 ? "las cotizaciones se contradicen en ese strike" : p < lo - 0.005 || p > hi + 0.005 ? "la curva queda fuera de los límites que dan las puntas" : null;
            return new NeutralCumulative(k, why == null ? p * 100 : null, lo * 100, hi * 100, Difference(k, f, puts, calls, disc) is double d ? d * 100 : null, why);
        }).ToList();
        if (below.Any(b => b.Missing != null)) reasons.Add("hay precios sin probabilidad");
        if (below.Any(b => b.NeutralBelowPct is double p && b.DifferenceCheckPct is double d && Math.Abs(p - d) > 2)) reasons.Add("la curva y la cuenta directa entre strikes difieren más de 2 puntos");

        var edges = below.Select(b => (Price: (double?)b.Price, P: b.NeutralBelowPct, Lo: b.BoundLowPct, Hi: b.BoundHighPct)).Prepend((null, 0, 0, 0)).Append((null, 100, 100, 100)).ToList();
        var ranges = edges.Zip(edges.Skip(1)).Select(e => new NeutralRange(e.First.Price, e.Second.Price, Whole(e.Second.P - e.First.P),
            e.Second.Lo - e.First.Hi is double lo ? Math.Floor(Math.Max(0, lo)) : null, e.Second.Hi - e.First.Lo is double hi ? Math.Ceiling(Math.Min(100, hi)) : null)).ToList();

        below = below.Select(b => b with { NeutralBelowPct = Whole(b.NeutralBelowPct), DifferenceCheckPct = Whole(b.DifferenceCheckPct),
            BoundLowPct = b.BoundLowPct is double lo ? Math.Floor(lo) : null, BoundHighPct = b.BoundHighPct is double hi ? Math.Ceiling(hi) : null }).ToList();

        double w0 = svi.W(0), s0 = Math.Sqrt(w0), mean = 2 * f * (2 * Normal.CDF(0, 1, s0 / 2) - 1);
        var central = used.OrderBy(q => Math.Abs(q.Strike - f)).Take(4).ToList(); double ds = central.Average(q => q.Half / q.Vega);
        double? inside = f - mean >= kMin && f + mean <= kMax ? Whole((Cdf(f + mean) - Cdf(f - mean)) * 100) : null;
        return view with
        {
            Quality = reasons.Count == 0 ? Ok : Doubtful, Reasons = reasons, OptionsUsed = used.Count, LowestStrike = kMin, HighestStrike = kMax, FitError = R(error),
            Dispersion = new(R(Math.Sqrt(w0 / t) * 100), R(f * s0), R(mean), inside), Below = below, Ranges = ranges,
            Quantiles = new[] { 0.05, 0.16, 0.5, 0.84, 0.95 }.Select(p => new NeutralQuantile(p * 100, Quantile(p))).ToList(), Central = (w0, 2 * s0 * ds), Curve = new(svi.W, svi.D1, f, kMin, kMax),
        };
    }

    /// <summary>La varianza que queda entre dos vencimientos, por rueda. Un evento sólo queda aislado si el tramo tiene una rueda y un evento con su momento conocido.</summary>
    public static ImpliedPeriod Period(MarketImpliedView from, MarketImpliedView to, int sessions, IReadOnlyList<string> events, bool untimed = false)
    {
        ImpliedPeriod P(double? v, double? lo, double? hi, bool alone, string reads) => new(from.Expiration, to.Expiration, sessions, v, lo, hi, events.ToList(), alone, reads);
        if (from.Central is not { } a || to.Central is not { } b) return P(null, null, null, false, "falta la volatilidad central de uno de los dos vencimientos");
        if (sessions < 1 || to.Days <= from.Days) return P(null, null, null, false, "no hay ruedas entre los dos vencimientos");
        double w = b.Variance - a.Variance, e = Math.Sqrt(a.Error * a.Error + b.Error * b.Error);
        if (w <= 0) return P(null, null, null, false, "el vencimiento más largo descuenta menos varianza que el corto: las cotizaciones se contradicen");
        double S(double x) => R(Math.Sqrt(Math.Max(0, x) / sessions) * 100);
        bool alone = sessions == 1 && events.Count == 1 && !untimed;
        return P(S(w), S(w - e), S(w + e), alone, alone ? $"Un desvío de la rueda que contiene «{events[0]}», con su movimiento común incluido."
            : events.Count == 0 ? "Un desvío por rueda, repartido parejo en el tramo." : untimed ? "Un desvío por rueda de todo el tramo. No se puede atribuir a un evento: hay un balance sin hora, que puede mover esta rueda o la siguiente." : "Un desvío por rueda de todo el tramo. No se puede atribuir a un evento: comparte ruedas o fecha con otros movimientos.");
    }

    /// <summary>
    /// Lo que descuentan las opciones a una fecha sin vencimiento propio: varianza total lineal por rueda, a igual log-distancia del forward, entre los
    /// dos vencimientos que la rodean. Los límites suponen que toda la varianza del tramo cae después (la curva corta) o antes (la larga): cubren la
    /// ubicación de un evento, no la horquilla. Es la fecha objetivo de gestión; la posición se sigue valuando a su vencimiento.
    /// </summary>
    public static ImpliedAtDate AtDate(MarketImpliedView from, MarketImpliedView to, string target, string expiration, IReadOnlyList<TradeEvent> events, IReadOnlyList<double> cuts)
    {
        DateOnly? D(string? s) => DateOnly.TryParseExact(s, "yyyy-MM-dd", CultureInfo.InvariantCulture, DateTimeStyles.None, out var d) ? d : null;
        DateOnly? a = D(from.Expiration), b = D(to.Expiration), t = D(target), end = D(expiration);
        List<string> E(Func<DateOnly, bool> when) => events.Where(e => e.Days >= 0 && (e.Kind is "macro" or "fed" or "balance") && D(e.Date) is DateOnly d && (when(d) || d == t && Untimed(e) && d <= end)).Select(e => D(e.Date) is var d && (d == t || d == end) && Untimed(e) ? $"{e.Name} ({e.Date}; {UntimedNote})" : $"{e.Name} ({e.Date})").Distinct().ToList();
        var empty = new ImpliedAtDate(target, expiration, from.Expiration, to.Expiration, true, null, null, null, null, null, new(), E(d => d <= t), E(d => d > t && d <= end), null);
        if (t == null || a == null || b == null || end == null || t > end) return empty with { Missing = "la fecha objetivo tiene que ser válida y no pasar del vencimiento de la posición" };
        if (!(a < t && t < b)) return empty with { Missing = "la fecha objetivo no queda entre los dos vencimientos" };
        if (from.Curve is not { } x || to.Curve is not { } y) return empty with { Missing = "falta la curva de uno de los dos vencimientos" };
        if (TradeIntelligence.Sessions(a, t) is not int part || TradeIntelligence.Sessions(a, b) is not int all || all < 1) return empty with { Missing = "no se pueden contar las ruedas del tramo" };
        double q = (double)part / all, f = Math.Exp(Math.Log(x.Forward) + (Math.Log(y.Forward) - Math.Log(x.Forward)) * q);
        if (y.W(0) <= x.W(0)) return empty with { Missing = "el vencimiento más largo descuenta menos varianza que el corto: las cotizaciones se contradicen" };
        double lo = Math.Max(x.Lowest, y.Lowest), hi = Math.Min(x.Highest, y.Highest);
        double Deviation(double w) => R(f * Math.Sqrt(w));
        var below = cuts.Select(c =>
        {
            double k = Math.Log(c / f), w1 = x.W(k), w2 = y.W(k); bool inside = c >= lo && c <= hi && w2 >= w1;
            if (!inside) return new DateCumulative(c, null, null, null, c < lo || c > hi ? "no hay opciones utilizables a ese precio en los dos vencimientos" : "las curvas de los dos vencimientos se cruzan a ese precio");
            double p = Terminal(k, w1 + (w2 - w1) * q, x.Slope(k) + (y.Slope(k) - x.Slope(k)) * q) * 100, p1 = Terminal(k, w1, x.Slope(k)) * 100, p2 = Terminal(k, w2, y.Slope(k)) * 100;
            return new DateCumulative(c, Whole(p), Math.Floor(Math.Min(p, Math.Min(p1, p2))), Math.Ceiling(Math.Max(p, Math.Max(p1, p2))), null);
        }).ToList();
        return empty with { Share = R(q), Forward = R(f), CentralDeviationUsd = Deviation(x.W(0) + (y.W(0) - x.W(0)) * q), DeviationLowUsd = Deviation(x.W(0)), DeviationHighUsd = Deviation(y.W(0)), Below = below };
    }

    /// <summary>Cotas de P(terminar debajo de K): verticales compradas al ask y vendidas al bid, de puts y de calls.</summary>
    private static (double Low, double High) Bounds(double k, Dictionary<double, OptionRow> puts, Dictionary<double, OptionRow> calls, double disc)
    {
        double lo = 0, hi = 1;
        void With(Dictionary<double, OptionRow> side, bool call)
        {
            if (!side.TryGetValue(k, out var own)) return;
            foreach (var o in side.Values.Where(o => o.Strike != k))
            {
                double h = Math.Abs(o.Strike - k) * disc; bool above = o.Strike > k;
                if (above) hi = Math.Min(hi, call ? 1 - (own.Bid!.Value - o.Ask!.Value) / h : (o.Ask!.Value - own.Bid!.Value) / h);
                else lo = Math.Max(lo, call ? 1 - (o.Ask!.Value - own.Bid!.Value) / h : (own.Bid!.Value - o.Ask!.Value) / h);
            }
        }
        With(puts, false); With(calls, true);
        if (puts.ContainsKey(k) || calls.ContainsKey(k)) return (lo, hi);
        // Sin ese strike valen las cotas de los vecinos: la probabilidad acumulada no baja con el precio.
        var all = puts.Keys.Concat(calls.Keys).ToList();
        return (Bounds(all.Where(x => x < k).Max(), puts, calls, disc).Low, Bounds(all.Where(x => x > k).Min(), puts, calls, disc).High);
    }

    /// <summary>La cuenta directa entre los strikes vecinos a cerca de 0,7 % del precio, sin curva: control independiente.</summary>
    private static double? Difference(double k, double f, Dictionary<double, OptionRow> puts, Dictionary<double, OptionRow> calls, double disc)
    {
        var side = k < f ? puts : calls; double h = f * 0.007;
        var a = side.Values.Where(r => r.Strike < k).MinBy(r => Math.Abs(r.Strike - (k - h))); var b = side.Values.Where(r => r.Strike > k).MinBy(r => Math.Abs(r.Strike - (k + h)));
        if (a == null || b == null || b.Strike - a.Strike > 5 * h || Math.Abs((a.Strike + b.Strike) / 2 - k) > h / 2) return null;
        return (b.Mid!.Value - a.Mid!.Value) / (b.Strike - a.Strike) / disc + (k < f ? 0 : 1);
    }

    /// <summary>Para cada (m, sigma) el resto es una recta de tres coeficientes; la búsqueda en dos variables es por grilla que se achica.</summary>
    private static (Svi Curve, double Error) Fit(List<Quote> q, double f)
    {
        var k = q.Select(x => Math.Log(x.Strike / f)).ToArray(); var w = q.Select(x => x.S * x.S).ToArray(); var weight = q.Select(x => Math.Pow(x.Vega / (2 * x.S) / x.Half, 2)).ToArray();
        (Svi C, double E)? Solve(double m, double sigma)
        {
            double n = 0, y1 = 0, z1 = 0, yy = 0, yz = 0, zz = 0, v0 = 0, v1 = 0, v2 = 0;
            for (int i = 0; i < k.Length; i++)
            {
                double y = k[i] - m, z = Math.Sqrt(y * y + sigma * sigma), g = weight[i];
                n += g; y1 += g * y; z1 += g * z; yy += g * y * y; yz += g * y * z; zz += g * z * z; v0 += g * w[i]; v1 += g * y * w[i]; v2 += g * z * w[i];
            }
            double det = n * (yy * zz - yz * yz) - y1 * (y1 * zz - yz * z1) + z1 * (y1 * yz - yy * z1);
            if (!(Math.Abs(det) > 1e-300)) return null;
            double a = (v0 * (yy * zz - yz * yz) - y1 * (v1 * zz - yz * v2) + z1 * (v1 * yz - yy * v2)) / det;
            double d = (n * (v1 * zz - v2 * yz) - v0 * (y1 * zz - yz * z1) + z1 * (y1 * v2 - v1 * z1)) / det;
            double b = (n * (yy * v2 - yz * v1) - y1 * (y1 * v2 - v1 * z1) + v0 * (y1 * yz - yy * z1)) / det;
            if (!(b > 0) || Math.Abs(d) >= b) return null;
            var c = new Svi(a, b, d / b, m, sigma); double e = 0;
            for (int i = 0; i < k.Length; i++) { double r = c.W(k[i]) - w[i]; e += weight[i] * r * r; }
            return (c, e);
        }
        // Punto de partida sin sonrisa: una volatilidad pareja no define la curvatura y el ajuste puede no encontrar ninguna.
        double flat = w.Zip(weight, (x, g) => x * g).Sum() / weight.Sum();
        (Svi C, double E) best = (new Svi(flat, 0, 0, 0, 0.06), w.Zip(weight, (x, g) => g * (x - flat) * (x - flat)).Sum()); double cm = 0, cs = Math.Log(0.06), rm = 0.2, rs = 2.8; const int G = 12;
        for (int level = 0; level < 16; level++, rm *= 0.5, rs *= 0.5)
        {
            double m0 = cm, l0 = cs;
            for (int i = -G; i <= G; i++) for (int j = -G; j <= G; j++)
                if (Solve(m0 + rm * i / G, Math.Max(MinSigma, Math.Exp(l0 + rs * j / G))) is { } s && s.E < best.E) { best = s; cm = s.C.M; cs = Math.Log(s.C.Sigma); }
        }
        return (best.C, Math.Sqrt(best.E / q.Count));
    }

    /// <summary>Probabilidad neutral de terminar debajo de <paramref name="price"/> con una curva ya ajustada; null fuera de los strikes que la sostienen.</summary>
    internal static double? Below(ImpliedCurve c, double price) => price < c.Lowest || price > c.Highest ? null : Math.Log(price / c.Forward) is var k ? Terminal(k, c.W(k), c.Slope(k)) : null;

    /// <summary>P(terminar debajo) con varianza total w y su pendiente por log-strike.</summary>
    private static double Terminal(double k, double w, double slope) { double s = Math.Sqrt(w), d2 = -k / s - s / 2; return Normal.CDF(0, 1, -d2) + Pdf(d2) * slope / (2 * s); }

    private static double Pdf(double x) => Normal.PDF(0, 1, x);

    /// <summary>Volatilidad total (σ√T) de un precio sin descontar, con Black sobre el forward; NaN si no cumple los límites.</summary>
    private static double TotalVol(bool call, double f, double k, double price)
    {
        double Price(double s) { double d1 = Math.Log(f / k) / s + s / 2; return call ? f * Normal.CDF(0, 1, d1) - k * Normal.CDF(0, 1, d1 - s) : k * Normal.CDF(0, 1, s - d1) - f * Normal.CDF(0, 1, -d1); }
        double a = 1e-5, b = 4; if (!(price > Price(a)) || !(price < Price(b))) return double.NaN;
        for (int i = 0; i < 60; i++) { double m = (a + b) / 2; if (Price(m) < price) a = m; else b = m; }
        return (a + b) / 2;
    }

    /// <summary>Las probabilidades se publican en puntos enteros: entre métodos ya difieren cerca de medio punto.</summary>
    private static double? Whole(double? v) => v is double x ? Math.Round(x) : null;
    private static double R(double v) => Math.Round(v, 2);
    private static double? R(double? v) => v is double x ? Math.Round(x, 2) : null;
}
