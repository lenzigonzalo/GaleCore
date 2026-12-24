namespace DataFeed.Application.App.Trade;

public record VolatilityPoint(string Id, string Name, double? Value, int? Days, string? Expiration, string Definition, string? Missing);

/// <summary>Una resta con nombre y apellido: qué se resta de qué, y si las dos puntas miran el mismo plazo.</summary>
public record VolatilityGap(string Id, string Name, string Minuend, string Subtrahend, double? Value, bool SameHorizon, string Reads);

/// <summary>Realizada esperada: estimación experimental. No entra en ninguna regla ni situación.</summary>
public record ExpectedRealizedView(double? Value, double? Low, double? High, int Sessions, int IntervalPct, string Status, string Method, string Evidence, string? Missing);

public record VolatilityView(VolatilityPoint Selected, VolatilityPoint Iv30, VolatilityPoint Vix, List<VolatilityPoint> Realized, List<VolatilityGap> Gaps, ExpectedRealizedView Expected);

/// <summary>
/// Las volatilidades de SPY sin mezclar (BF-0040): la del vencimiento elegido, la de 30 días interpolada, el VIX (que es del S&amp;P 500 y suma
/// todos los strikes) y lo que SPY se movió por plazo. Cada diferencia dice sus dos puntas. Todo en puntos anualizados.
/// </summary>
public static class TradeVolatility
{
    public const int Target = 30;
    /// <summary>Recta entre logaritmos ajustada con 1.975 ruedas (01/2018 a 11/2025); método y errores en GALECORE-TRADE-dividendos-y-volatilidad.md §5 (workspace).</summary>
    private const double A = 0.2796, B = 0.8677, Q10 = -0.4456, Q90 = 0.4644, FitLow = 8.5, FitHigh = 42.1;

    public static VolatilityView Build(ExpirySummary? selected, IReadOnlyList<ExpirySummary> term, double vix, IReadOnlyList<(int Sessions, double Value)> realized, bool blind)
    {
        double? N(double? v) => v is double x && double.IsFinite(x) ? Math.Round(x, 2) : null;
        double? sel = selected?.AtmIv;
        var (iv30, from, problem) = Constant(term, Target);
        var rv = realized.Select(r => new VolatilityPoint($"rv{r.Sessions}", $"Realizada de {r.Sessions} ruedas", N(r.Value), null, null,
            "Desvío anualizado de los retornos totales diarios de SPY. Mira para atrás.", double.IsFinite(r.Value) ? null : "falta un cierre confiable en la ventana")).ToList();
        double? Rv(int s) => rv.FirstOrDefault(r => r.Id == $"rv{s}")?.Value;
        VolatilityGap Gap(string id, string name, string a, string b, double? x, double? y, bool same, string reads) => new(id, name, a, b, N(x - y), same, reads);
        double? v = N(vix); int days = selected?.Dte ?? 0;
        return new(
            new("seleccionado", selected == null ? "Vencimiento elegido" : $"ATM a {selected.Dte} días", N(sel), selected?.Dte, blind ? null : selected?.Label,
                "Volatilidad implícita del strike central de SPY en el vencimiento elegido: promedio de call y put.", sel == null ? "sin cadena de ese vencimiento" : null),
            new("iv30", "ATM a 30 días", N(iv30), Target, null, "Volatilidad implícita central de SPY llevada a 30 días corridos entre los dos vencimientos que los rodean" + (from == null ? "." : $" ({from})."), problem),
            new("vix", "VIX", v, Target, null, "Índice del S&P 500 a 30 días con todos los strikes: incluye la asimetría, por eso suele estar sobre la ATM.", v == null ? "sin dato de hoy" : null),
            rv,
            new()
            {
                Gap("vix-iv30", "VIX menos ATM a 30 días", "vix", "iv30", v, N(iv30), true, "Lo que se paga por las colas y la asimetría. No es prima contra lo realizado."),
                Gap("iv30-rv21", "ATM a 30 días menos realizada de 21 ruedas", "iv30", "rv21", N(iv30), Rv(21), true, "Lo que se cobra hoy por el próximo mes contra lo que se movió el último. No mide si está caro."),
                Gap("seleccionado-rv21", "Vencimiento elegido menos realizada de 21 ruedas", "seleccionado", "rv21", N(sel), Rv(21), days is >= 26 and <= 34, "Mezcla el plazo del vencimiento con 21 ruedas ya pasadas."),
                Gap("vix-rv21", "VIX menos realizada de 21 ruedas", "vix", "rv21", v, Rv(21), true, "La medida «vol.prima» que usa el ciclo en paper. Incluye la asimetría del VIX."),
                Gap("rv5-rv21", "Realizada de 5 menos realizada de 21 ruedas", "rv5", "rv21", Rv(5), Rv(21), false, "Si el movimiento reciente se calma o se acelera."),
            },
            Expect(iv30, problem, blind));
    }

    /// <summary>
    /// Volatilidad central a un plazo fijo: varianza total lineal en el tiempo entre los dos vencimientos que lo rodean. Nunca extrapola ni salta
    /// más de tres semanas.
    /// </summary>
    public static (double? Iv, string? From, string? Problem) Constant(IReadOnlyList<ExpirySummary> term, int days)
    {
        var rows = term.Where(e => e.AtmIv is > 0 && e.Dte > 0).ToList();
        var a = rows.Where(e => e.Dte <= days).MaxBy(e => e.Dte); var b = rows.Where(e => e.Dte >= days).MinBy(e => e.Dte);
        if (a == null || b == null || b.Dte - a.Dte > 21) return (null, null, $"no hay vencimientos a los dos lados de {days} días");
        if (a.Dte == b.Dte) return (a.AtmIv, $"vence a {a.Dte} días", null);
        double va = a.AtmIv!.Value * a.AtmIv.Value * a.Dte, vb = b.AtmIv!.Value * b.AtmIv.Value * b.Dte;
        if (vb < va) return (null, null, "las cotizaciones de los dos vencimientos se contradicen");
        return (Math.Sqrt((va + (vb - va) * (days - a.Dte) / (b.Dte - a.Dte)) / days), $"entre {a.Dte} y {b.Dte} días", null);
    }

    public static ExpectedRealizedView Expect(double? iv30, string? problem, bool blind)
    {
        // En la práctica a ciegas la recta conocería el futuro: se ajustó con años posteriores a la rueda que se juega.
        string? missing = blind ? "no se muestra en la práctica: el ajuste usa años posteriores" : iv30 == null ? problem ?? "falta la ATM a 30 días"
            : iv30 is < FitLow or > FitHigh ? "fuera del rango con que se ajustó" : null;
        double m = missing == null ? A + B * Math.Log(iv30!.Value) : double.NaN;
        double? E(double x) => double.IsFinite(x) ? Math.Round(Math.Exp(x), 1) : null;
        return new(E(m), E(m + Q10), E(m + Q90), 21, 80, "experimental",
            "Realizada de las próximas 21 ruedas según la ATM a 30 días, con una recta entre logaritmos.",
            "Fuera de muestra (2020 a 2025, unas 70 ventanas separadas) el intervalo contuvo el resultado 87 % de las veces; por año, de 75 % a 97 %. El valor central no acierta más que la propia ATM.", missing);
    }
}
