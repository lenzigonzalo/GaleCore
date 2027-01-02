using System.Globalization;

namespace DataFeed.Application.App.Trade;

/// <summary>
/// Lo medido con cadenas de cierre de SPY, 2018–2025 (WS-0157, evidencia frentes-20261228/escenarios). Calibra supuestos: no prueba una estrategia.
/// </summary>
public static class ScenarioVolatility
{
    /// <summary>
    /// En 1.477 comparaciones con condors de 28 a 45 días, dejar a cada strike con su volatilidad fue la regla que menos erró a 5, 10 y 15 ruedas (13, 15 y 19 USD de media sobre un crédito de 147),
    /// también con SPY quieto. Suponer que la volatilidad sube a la que la cadena descuenta para el tramo que queda no acertó más.
    /// </summary>
    public const string Rule = "Cada opción conserva la volatilidad de hoy, también al pasar un evento. Es la regla que menos erró con condors de SPY de 28 a 45 días, 2018 a 2025; aun así erró 13 a 19 USD por condor. Con otras estructuras u otros plazos no se midió.";

    private static readonly double[] Edges = { -5, -3, -1, 1, 3, 5 };
    /// <summary>Percentiles 10 y 90 del cambio de volatilidad del mismo strike, en % de sí misma, por movimiento de SPY desde el inicio. A 1 rueda faltan los movimientos grandes: usa los de 5.</summary>
    private static readonly (int Sessions, (double Low, double High)[] Bins)[] Band =
    {
        (1, new[] { (5.3, 38.4), (3.9, 19.7), (-0.9, 9.0), (-3.7, 3.2), (-6.3, 2.9), (-15.0, 4.4), (-6.3, 4.5) }),
        (5, new[] { (5.3, 38.4), (-0.2, 20.2), (-2.6, 15.9), (-6.3, 8.3), (-9.9, 8.6), (-15.0, 4.4), (-6.3, 4.5) }),
        (10, new[] { (10.7, 50.4), (2.2, 28.5), (-3.7, 20.2), (-7.6, 13.1), (-8.8, 11.8), (-12.7, 12.0), (-7.8, 7.0) }),
        (15, new[] { (11.7, 57.2), (3.4, 36.3), (-0.6, 33.3), (-7.2, 18.9), (-7.7, 18.0), (-11.2, 20.1), (-3.1, 24.3) }),
    };

    /// <summary>Por cuánto se multiplica la volatilidad de cada pata en los dos extremos. Incluye siempre «sin cambio». Más allá de 15 ruedas repite lo de 15.</summary>
    public static (double Low, double High) Margin(int sessions, double movePct)
    {
        int bin = Edges.Count(e => movePct > e); double n = Math.Clamp(sessions, 1, 15); int i = 1; while (Band[i].Sessions < n) i++;
        var (a, b) = (Band[i - 1], Band[i]); double w = (n - a.Sessions) / (b.Sessions - a.Sessions); double Mix(double x, double y) => (x + (y - x) * w) / 100;
        return (1 + Math.Min(0, Mix(a.Bins[bin].Low, b.Bins[bin].Low)), 1 + Math.Max(0, Mix(a.Bins[bin].High, b.Bins[bin].High)));
    }

    /// <summary>
    /// Lo que SPY se movió después, como parte de lo que descontaba la cadena al mismo plazo: media geométrica y percentiles 10 y 90. Ajustar con realizadas de 5, 21 y 63 ruedas no erró menos en
    /// ninguno de los cuatro plazos: se usa la cuenta simple.
    /// </summary>
    private static readonly (int Sessions, double Center, double Low, double High)[] Realized = { (5, 0.861, 0.527, 1.417), (10, 0.901, 0.579, 1.412), (15, 0.915, 0.589, 1.424), (21, 0.929, 0.612, 1.454) };
    public const string PremiumMethod = "Movimiento descontado por el factor medio con que SPY se movió después, 2018 a 2025, con ajuste sólo hacia atrás. Fuera de muestra (unas 70 a 300 ventanas separadas) le ganó a la realizada de 21 ruedas en los cuatro plazos; el rango de 80 % contuvo entre 82 y 87 % de los casos.";

    /// <summary>Null fuera de 1 a 21 ruedas. Con menos de 5 usa las de 5.</summary>
    public static (double Center, double Low, double High)? Expected(int sessions)
    {
        if (sessions is < 1 or > 21) return null;
        double n = Math.Max(5, sessions); int i = 1; while (Realized[i].Sessions < n) i++;
        var (a, b) = (Realized[i - 1], Realized[i]); double w = (n - a.Sessions) / (b.Sessions - a.Sessions); double Mix(double x, double y) => x + (y - x) * w;
        return (Mix(a.Center, b.Center), Mix(a.Low, b.Low), Mix(a.High, b.High));
    }
}

/// <summary>Cuánto movimiento descuenta la cadena hasta cada fecha, con las ruedas del calendario. Interpola entre vencimientos; no extrapola.</summary>
public class ScenarioMoves
{
    private readonly List<(DateOnly Day, int Sessions, ImpliedCurve Curve)> _curves = new();
    public DateOnly Start { get; }

    /// <summary>La última rueda cuya apertura ya pasó, nunca un feriado ni un fin de semana: los movimientos se cuentan desde la siguiente.</summary>
    public static DateOnly StartOf(DateTime at) { var day = TradeMarket.TodayNy(at); if (TradeMarket.Phase(at) == "antes") day = day.AddDays(-1); while (!PositionReview.Trades(day)) day = day.AddDays(-1); return day; }

    public ScenarioMoves(IEnumerable<MarketImpliedView> views, DateTime at)
    {
        Start = StartOf(at);
        foreach (var v in views.Where(v => v.Curve != null).OrderBy(v => v.Expiration, StringComparer.Ordinal))
            if (ReviewPricing.Day(v.Expiration) is DateOnly d && Sessions(d) is int n && n > 0) _curves.Add((d, n, v.Curve!));
    }

    public int? Sessions(DateOnly to) => TradeIntelligence.Sessions(Start, to);

    /// <summary>La curva a esa fecha y entre qué vencimientos se interpoló. Antes del primer vencimiento reparte su varianza por ruedas.</summary>
    public (ImpliedCurve Curve, string From)? At(DateOnly day)
    {
        if (Sessions(day) is not int n || n < 1) return null;
        int j = _curves.FindIndex(c => c.Day >= day); if (j < 0) return null;
        var b = _curves[j]; string S(DateOnly d) => d.ToString("dd/MM", CultureInfo.InvariantCulture);
        if (b.Day == day) return (b.Curve, $"el vencimiento del {S(b.Day)}");
        if (j == 0) { double q = (double)n / b.Sessions; return (new(k => b.Curve.W(k / Math.Sqrt(q)) * q, k => b.Curve.Slope(k / Math.Sqrt(q)) * Math.Sqrt(q), b.Curve.Forward, b.Curve.Lowest, b.Curve.Highest), $"el vencimiento del {S(b.Day)}, repartido por ruedas"); }
        var a = _curves[j - 1]; if (b.Curve.W(0) <= a.Curve.W(0)) return null;
        double w = (double)(n - a.Sessions) / (b.Sessions - a.Sessions); double Mix(double x, double y) => x + (y - x) * w;
        return (new(k => Mix(a.Curve.W(k), b.Curve.W(k)), k => Mix(a.Curve.Slope(k), b.Curve.Slope(k)), Math.Exp(Mix(Math.Log(a.Curve.Forward), Math.Log(b.Curve.Forward))), Math.Max(a.Curve.Lowest, b.Curve.Lowest), Math.Min(a.Curve.Highest, b.Curve.Highest)), $"los vencimientos del {S(a.Day)} y del {S(b.Day)}");
    }

    /// <summary>Un desvío hasta esa fecha, en %. Es neutral al riesgo y no es un tope.</summary>
    public (double Pct, string From)? Deviation(DateOnly day) => At(day) is { } c && c.Curve.W(0) is > 0 and var w ? (Math.Sqrt(w) * 100, c.From) : null;

    /// <summary>Un desvío de esa sola rueda.</summary>
    public (double Pct, string From)? OneSession(DateOnly before, DateOnly day)
    {
        if (At(day) is not { } b) return null;
        double w = b.Curve.W(0) - (Sessions(before) is > 0 ? At(before)?.Curve.W(0) ?? double.NaN : 0);
        return w > 0 ? (Math.Sqrt(w) * 100, b.From) : null;
    }

    /// <summary>Probabilidad neutral al riesgo de terminar dentro de esos tramos; null si algún borde cae donde no hay opciones.</summary>
    public double? Inside(DateOnly day, IReadOnlyList<PriceRange> ranges)
    {
        if (At(day) is not { } c) return null;
        double sum = 0;
        foreach (var r in ranges)
        {
            double? lo = r.From is double f ? MarketImplied.Below(c.Curve, f) : 0, hi = r.To is double t ? MarketImplied.Below(c.Curve, t) : 1;
            if (lo is not double x || hi is not double y) return null;
            sum += Math.Max(0, y - x);
        }
        return Math.Round(sum * 100);
    }
}

/// <summary>Los movimientos pasados de SPY a cierre, para ubicar un tamaño. Ventanas de igual largo; las separadas no comparten ruedas.</summary>
public class ScenarioHistory(IReadOnlyList<DailyBar> bars)
{
    private const int Minimum = 300;
    private readonly double[] _close = bars.Where(b => !b.Doubtful && b.Close > 0).OrderBy(b => b.Date, StringComparer.Ordinal).Select(b => b.Close).ToArray();
    public string Since { get; } = bars.Count == 0 ? "" : bars.Min(b => b.Date) ?? "";
    public bool Enough => _close.Length >= Minimum;

    public double[] Moves(int sessions) => !Enough || sessions < 1 || sessions >= _close.Length / 5 ? Array.Empty<double>() : Enumerable.Range(sessions, _close.Length - sessions).Select(i => (_close[i] / _close[i - sessions] - 1) * 100).ToArray();
    public int Separate(int sessions) => (_close.Length - 1) / Math.Max(1, sessions);

    /// <summary>En qué parte de las ventanas terminó tan lejos o más, hacia ese lado.</summary>
    public (double? Pct, int? Windows, int? Separate) AsFar(int sessions, double movePct)
    {
        var m = Moves(sessions); if (m.Length == 0 || movePct == 0) return (null, null, null);
        return (Math.Round(m.Count(x => movePct < 0 ? x <= movePct : x >= movePct) * 100.0 / m.Length, 1), m.Length, Separate(sessions));
    }

    public double? Inside(int sessions, double spot, IReadOnlyList<PriceRange> ranges)
    {
        var m = Moves(sessions); if (m.Length == 0) return null;
        return Math.Round(m.Count(x => spot * (1 + x / 100) is var p && ranges.Any(r => p >= (r.From ?? 0) && p <= (r.To ?? double.MaxValue))) * 100.0 / m.Length);
    }

    /// <summary>El movimiento diario que se superó en una de cada cien ruedas.</summary>
    public (double Pct, int Sessions)? OneInHundred(bool down)
    {
        var m = Moves(1); if (m.Length == 0) return null;
        Array.Sort(m); int k = Math.Max(1, m.Length / 100); return (Math.Round(down ? m[k - 1] : m[^k], 1), m.Length);
    }

    /// <summary>Desvío anualizado de las últimas 21 ruedas, llevado a un plazo en ruedas.</summary>
    public double? Realized21(int sessions) => _close.Length < 22 ? null : TradeMath.Realized(_close, 21)[^1] * Math.Sqrt(sessions / 252.0);
}
