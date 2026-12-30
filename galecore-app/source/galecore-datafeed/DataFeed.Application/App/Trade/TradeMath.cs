namespace DataFeed.Application.App.Trade;

/// <summary>
/// Cuentas de GaleCore Trade (WS-0157): funciones puras sobre series diarias alineadas a las ruedas de SPY. Un dato que falta
/// es NaN y contagia el resultado; nunca se completa ni se toma como cero.
/// </summary>
public static class TradeMath
{
    /// <summary>Ruedas previas con las que se compara cada valor (un año).</summary>
    public const int PercentileWindow = 252;
    /// <summary>Con menos ruedas válidas no hay percentil.</summary>
    public const int PercentileMinimum = 200;
    /// <summary>Ruedas previas con las que se mide cuánto acompaña algo a SPY.</summary>
    public const int BetaWindow = 126;

    /// <summary>Variación porcentual contra <paramref name="n"/> ruedas antes.</summary>
    public static double[] Returns(double[] close, int n) =>
        Map(close.Length, i => i < n || !(close[i - n] > 0) ? double.NaN : (close[i] / close[i - n] - 1) * 100);

    /// <summary>Diferencia contra <paramref name="n"/> ruedas antes, en la unidad de la serie.</summary>
    public static double[] Change(double[] x, int n) => Map(x.Length, i => i < n ? double.NaN : x[i] - x[i - n]);

    public static double[] Sma(double[] x, int n) => Map(x.Length, i =>
    {
        if (i < n - 1) return double.NaN;
        double sum = 0;
        for (int k = i - n + 1; k <= i; k++) sum += x[k];
        return sum / n;
    });

    /// <summary>Volatilidad realizada anualizada, en puntos: desvío de los retornos logarítmicos de cierre a cierre de n ruedas × √252.</summary>
    public static double[] Realized(double[] close, int n)
    {
        var r = Map(close.Length, i => i < 1 || !(close[i - 1] > 0) || !(close[i] > 0) ? double.NaN : Math.Log(close[i] / close[i - 1]));
        return Map(close.Length, i =>
        {
            if (i < n) return double.NaN;
            double mean = 0;
            for (int k = i - n + 1; k <= i; k++) mean += r[k];
            mean /= n;
            double ss = 0;
            for (int k = i - n + 1; k <= i; k++) ss += (r[k] - mean) * (r[k] - mean);
            return Math.Sqrt(ss / (n - 1) * 252) * 100;
        });
    }

    /// <summary>
    /// Percentil de <paramref name="value"/> entre los valores válidos de <paramref name="history"/> (0 a 100, empates por mitad);
    /// null con menos de <paramref name="minimum"/> válidos o si el valor falta. El valor no se compara consigo mismo.
    /// </summary>
    public static double? Percentile(IEnumerable<double> history, double value, int minimum = PercentileMinimum)
    {
        if (!double.IsFinite(value)) return null;
        int below = 0, equal = 0, n = 0;
        foreach (var h in history)
        {
            if (!double.IsFinite(h)) continue;
            n++;
            if (h < value) below++; else if (h == value) equal++;
        }
        return n < minimum ? null : (below + equal / 2.0) / n * 100;
    }

    /// <summary>Percentil de cada rueda contra las 252 previas (NaN si no alcanza).</summary>
    public static double[] RollingPercentile(double[] x) => Map(x.Length, i =>
        Percentile(new ArraySegment<double>(x, Math.Max(0, i - PercentileWindow), Math.Min(i, PercentileWindow)), x[i]) ?? double.NaN);

    /// <summary>
    /// Lo que <paramref name="y"/> se movió de más o de menos respecto de lo que solía acompañar a <paramref name="x"/>: el residuo de
    /// una recta ajustada con las 126 ruedas PREVIAS (la rueda medida no entra en el ajuste). Devuelve (esperado, residuo).
    /// </summary>
    public static (double[] Expected, double[] Residual) Residual(double[] y, double[] x, int window = BetaWindow)
    {
        var expected = new double[y.Length];
        var residual = new double[y.Length];
        for (int i = 0; i < y.Length; i++)
        {
            expected[i] = residual[i] = double.NaN;
            double sx = 0, sy = 0, sxx = 0, sxy = 0; int n = 0;
            for (int k = Math.Max(0, i - window); k < i; k++)
            {
                if (!double.IsFinite(x[k]) || !double.IsFinite(y[k])) continue;
                n++; sx += x[k]; sy += y[k]; sxx += x[k] * x[k]; sxy += x[k] * y[k];
            }
            if (n < window * 0.8) continue;
            double den = n * sxx - sx * sx;
            if (!(den > 0)) continue;
            double beta = (n * sxy - sx * sy) / den, alpha = (sy - beta * sx) / n;
            expected[i] = alpha + beta * x[i];
            residual[i] = y[i] - expected[i];
        }
        return (expected, residual);
    }

    /// <summary>
    /// Igual que la anterior, pero contra dos series a la vez y sólo el residuo. Sirve para el crédito: contra SPY solo, una suba de tasas parecería un problema de crédito.
    /// </summary>
    public static double[] Residual(double[] y, double[] a, double[] b, int window = BetaWindow) => Map(y.Length, i =>
    {
        var k = Enumerable.Range(Math.Max(0, i - window), Math.Min(i, window)).Where(j => double.IsFinite(y[j]) && double.IsFinite(a[j]) && double.IsFinite(b[j])).ToList();
        if (k.Count < window * 0.8) return double.NaN;
        double my = k.Average(j => y[j]), ma = k.Average(j => a[j]), mb = k.Average(j => b[j]);
        double saa = k.Sum(j => (a[j] - ma) * (a[j] - ma)), sbb = k.Sum(j => (b[j] - mb) * (b[j] - mb)), sab = k.Sum(j => (a[j] - ma) * (b[j] - mb));
        double say = k.Sum(j => (a[j] - ma) * (y[j] - my)), sby = k.Sum(j => (b[j] - mb) * (y[j] - my));
        double det = saa * sbb - sab * sab;
        if (!(det > 1e-9 * saa * sbb)) return double.NaN;   // las dos series dicen lo mismo: no se puede repartir el efecto
        double betaA = (say * sbb - sby * sab) / det, betaB = (sby * saa - say * sab) / det;
        return y[i] - my - betaA * (a[i] - ma) - betaB * (b[i] - mb);
    });

    public static double[] Correlation(double[] a, double[] b, int n) => Map(a.Length, i =>
    {
        if (i < n) return double.NaN;
        double sa = 0, sb = 0, saa = 0, sbb = 0, sab = 0;
        for (int k = i - n + 1; k <= i; k++) { sa += a[k]; sb += b[k]; saa += a[k] * a[k]; sbb += b[k] * b[k]; sab += a[k] * b[k]; }
        double den = Math.Sqrt((n * saa - sa * sa) * (n * sbb - sb * sb));
        return den > 0 ? (n * sab - sa * sb) / den : double.NaN;
    });

    public static double[] Combine(double[] a, double[] b, Func<double, double, double> f) => Map(a.Length, i => f(a[i], b[i]));

    public static double[] Map(int length, Func<int, double> f)
    {
        var r = new double[length];
        for (int i = 0; i < length; i++) r[i] = f(i);
        return r;
    }

    public static double? N(double v, int digits = 2) => double.IsFinite(v) ? Math.Round(v, digits) : null;
}
