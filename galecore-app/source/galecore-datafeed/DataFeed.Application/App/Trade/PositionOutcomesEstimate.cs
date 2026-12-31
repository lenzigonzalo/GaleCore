namespace DataFeed.Application.App.Trade;

/// <summary>Con qué frecuencia (0 a 100) terminó en cada desenlace según un método. <c>HalfWidth</c>: medio ancho del intervalo de 95 %; null si no se midió.</summary>
public record OutcomeFrequencies(string Method, int Cases, double Target, double Stop, double Time, double? HalfWidth = null)
{
    internal double[] All => new[] { Target, Stop, Time };
}

public record OutcomeRange(string Outcome, double LowPct, double HighPct);

/// <summary>State: estimada o sin_estimacion. Una estimación lleva siempre rango; sin ella va el motivo y qué falta.</summary>
public record OutcomeEstimate(string State, string Reason, List<OutcomeRange> Ranges, List<string> Failures, List<string> Gaps);

/// <summary>
/// Cuándo se puede publicar con qué frecuencia se llega al objetivo, al stop o a la fecha (WS-0157). Las reglas se escribieron antes de ver los resultados: dos métodos
/// independientes tienen que coincidir, mirar una vez por día no puede cambiar la respuesta y la muestra tiene que alcanzar.
/// </summary>
public static class OutcomeEstimates
{
    public const double MaxMethodGap = 10, MaxFrequencyGap = 5, MaxHalfWidth = 10;

    /// <summary>
    /// Resultado del estudio del 28/12/2026 con condors de SPY 2018–2025: ninguna de las tres reglas se cumple. Vale para toda posición hasta que un estudio nuevo la cambie.
    /// </summary>
    public static readonly OutcomeEstimate Current = new("sin_estimacion", "La historia y la simulación no coinciden, y la muestra no alcanza para la volatilidad de hoy. Usá los escenarios: dicen qué tiene que pasar, no qué tan probable es.", new(),
        new() { "Los dos métodos difieren más de 10 puntos.", "Mirar cada 15 minutos en vez de una vez por día cambia la respuesta más de 5 puntos.", "Por nivel de volatilidad hay 52 casos separados: el margen supera los 10 puntos." },
        new() { "Precios de las patas durante la rueda, no sólo al cierre: el registro de Paper los guarda desde ahora.", "Cómo se mueve la volatilidad de cada strike con SPY y con los días, medido y no supuesto.", "Más casos separados en el tiempo por nivel de volatilidad." });

    /// <param name="pairs">Historia y simulación, las dos mirando una vez por día: primero el total y después el grupo de la posición.</param>
    /// <param name="intraday">La misma simulación del total, mirando durante la rueda.</param>
    public static OutcomeEstimate Judge(IReadOnlyList<(OutcomeFrequencies History, OutcomeFrequencies Simulation)> pairs, OutcomeFrequencies? intraday)
    {
        var bad = new List<string>();
        if (pairs.Count < 2) bad.Add("Falta comparar los dos métodos en total y en el grupo de la posición.");
        foreach (var (h, s) in pairs)
        {
            if (h.All.Concat(s.All).Any(v => !double.IsFinite(v) || v < 0 || v > 100)) { bad.Add($"{h.Method}: hay frecuencias imposibles."); continue; }
            double gap = h.All.Zip(s.All, (a, b) => Math.Abs(a - b)).Max(); if (gap > MaxMethodGap) bad.Add($"{h.Method} y {s.Method} difieren {gap:0} puntos.");
            if (h.HalfWidth is not double w) bad.Add($"{h.Method}: no se midió su margen."); else if (w > MaxHalfWidth) bad.Add($"{h.Method}: con {h.Cases} casos el margen es de ±{w:0} puntos.");
        }
        if (intraday == null) bad.Add("No se midió qué se pierde por mirar una vez por día.");
        else if (pairs.Count > 0 && pairs[0].Simulation.All.Zip(intraday.All, (a, b) => Math.Abs(a - b)).Max() is var d && d > MaxFrequencyGap) bad.Add($"Mirar durante la rueda cambia la respuesta {d:0} puntos.");
        if (bad.Count > 0) return new("sin_estimacion", "No se cumplen las condiciones para publicar una frecuencia.", new(), bad, new());
        // El rango cubre los dos métodos, la lectura durante la rueda y el margen de la historia; nunca un solo número.
        var (g, m) = pairs[^1];
        var ranges = new[] { PositionOutcomes.Target, PositionOutcomes.Stop, "tiempo" }.Select((n, i) =>
        {
            double shift = intraday!.All[i] - pairs[0].Simulation.All[i]; var v = new[] { g.All[i] - g.HalfWidth!.Value, g.All[i] + g.HalfWidth.Value, m.All[i], m.All[i] + shift };
            return new OutcomeRange(n, Math.Floor(Math.Max(0, v.Min()) / 5) * 5, Math.Ceiling(Math.Min(100, v.Max()) / 5) * 5);
        }).ToList();
        return new("estimada", "Los dos métodos coinciden. Es una frecuencia de casos parecidos, no la probabilidad de esta operación.", ranges, new(), new());
    }
}
