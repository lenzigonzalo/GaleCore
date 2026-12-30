namespace DataFeed.Application.App.Trade;

/// <summary>Un parámetro con su origen: regla (lo aplica el código hoy), evidencia (un estudio) o supuesto (práctica).</summary>
public record MethodParameter(string Id, string Name, double Value, double Min, double Max, string Unit, string Origin, string Detail);

/// <summary>La ficha del método. Sale de <c>Files/Trade/metodo_spy_ruptura.json</c>; el trader guarda versiones propias. No la lee el ciclo ni los controles de riesgo.</summary>
public record TradeMethod
{
    public string Id { get; init; } = "";
    public int Version { get; init; }
    public DateTime? SavedAt { get; init; }
    public string Name { get; init; } = "";
    public string Status { get; init; } = "";
    public string Warning { get; init; } = "";
    public string Question { get; init; } = "";
    public List<MethodParameter> Parameters { get; init; } = new();
    public string Control { get; init; } = "";
    public List<string> Evidence { get; init; } = new();
    public double this[string id] => Parameters.First(p => p.Id == id).Value;
}

/// <summary>El filtro en una rueda: cierre contra el máximo de los cierres previos.</summary>
public record MethodSignal(string Date, double Close, double Level, bool Passes);

public record MethodCandidate(StructureView? View, string? Problem, double? TargetClose, double? StopClose);

/// <summary><c>Verdict</c>: esperar, investigar (rompió hoy), considerar (rompió ayer y sigue arriba).</summary>
public record MethodView(TradeMethod Method, string Verdict, string Why, MethodSignal? Now, MethodSignal? LastPass, MethodSignal? LastFail, bool CalendarDay, MethodCandidate? Candidate);

public static class TradeMethods
{
    public static List<MethodSignal> Signals(IReadOnlyList<DailyBar> bars, int lookback) => Enumerable.Range(lookback, Math.Max(0, bars.Count - lookback)).Where(i => !Enumerable.Range(i - lookback, lookback + 1).Any(j => bars[j].Doubtful))
        .Select(i => { double level = Enumerable.Range(i - lookback, lookback).Max(j => bars[j].Close); return new MethodSignal(bars[i].Date, bars[i].Close, level, bars[i].Close > level); }).ToList();

    /// <summary><paramref name="closed"/>: sólo ruedas terminadas. El filtro se mide al cierre; durante la rueda sólo se mira si se sostiene el nivel.</summary>
    public static MethodView Evaluate(TradeMethod m, IReadOnlyList<DailyBar> closed, double spot, bool open, DateOnly today, MethodCandidate? candidate)
    {
        var all = Signals(closed, (int)m["lookback"]); var last = all.LastOrDefault();
        bool calendar = open && (closed.Count == 0 || !closed[^1].Date.StartsWith(today.ToString("yyyy-MM"), StringComparison.Ordinal));
        MethodView Of(string verdict, string why) => new(m, verdict, why, last, all.LastOrDefault(s => s.Passes), all.LastOrDefault(s => !s.Passes), calendar, candidate);
        if (last == null || last.Date != closed[^1].Date) return Of("esperar", "Falta historia confiable para medir el nivel.");
        if (!last.Passes) return Of("esperar", $"El último cierre ({last.Close:0.00}) no superó el máximo previo ({last.Level:0.00}).");
        if (!open) return Of("investigar", $"El último cierre ({last.Close:0.00}) superó {last.Level:0.00}. Se revisa con el mercado abierto.");
        if (spot <= last.Level) return Of("esperar", $"SPY volvió bajo {last.Level:0.00}.");
        return candidate?.View == null ? Of("esperar", candidate?.Problem ?? "No hay una estructura que cumpla.") : Of("considerar", $"SPY sigue sobre {last.Level:0.00}. Falta tu argumento en contra y tu plan.");
    }

    /// <summary>El bull call de la ficha. A igual distancia de la delta, gana la horquilla más angosta y después el strike más bajo.</summary>
    public static MethodCandidate Pick(TradeMethod m, TradeChain chain)
    {
        MethodCandidate No(string why) => new(null, why, null, null);
        double delta = m["delta"], width = m["width"];
        var call = chain.Rows.Where(r => r.Type == "C" && r.Quoted && r.Bid > 0 && r.Delta is double d && Math.Abs(d - delta) <= 0.05).OrderBy(r => Math.Round(Math.Abs(r.Delta!.Value - delta), 4)).ThenBy(r => r.Ask - r.Bid).ThenBy(r => r.Strike).FirstOrDefault();
        if (call == null) return No($"No hay una call cotizada cerca de delta {delta:0.00}.");
        if (!chain.Rows.Any(r => r.Type == "C" && r.Quoted && r.Bid > 0 && r.Strike == call.Strike + width)) return No($"No cotiza la call {call.Strike + width:0.##}.");
        var v = TradeStructures.Evaluate("call_debit_spread", chain.Expiry.Label, chain.Expiry.Dte, chain.Spot, chain.Rows, new[] { new StructureLeg("BUY", "C", call.Strike), new StructureLeg("SELL", "C", call.Strike + width) });
        if (v.Problem != null || v.Credit >= 0 || v.MaxGain is not > 0) return No(v.Problem ?? "Los precios de las patas no son coherentes.");
        double debit = -v.Credit, target = debit * (1 + m["takeProfitPct"] / 100), stop = debit * (1 - m["stopPct"] / 100);
        return target > width ? new(v, "El objetivo queda por encima del valor máximo del spread.", null, Math.Round(stop, 2)) : new(v, null, Math.Round(target, 2), Math.Round(stop, 2));
    }

    /// <summary>Sólo cambian los valores, dentro del rango de la ficha original; nombres y orígenes no se tocan. Lo que se aparta queda como supuesto.</summary>
    public static TradeMethod Edit(TradeMethod original, TradeMethod current, IReadOnlyDictionary<string, double> values, DateTime now)
    {
        if (values.Keys.FirstOrDefault(k => original.Parameters.All(p => p.Id != k)) is { } unknown) throw new PracticeException($"La ficha no tiene «{unknown}».");
        var next = original.Parameters.Select(p =>
        {
            double v = values.TryGetValue(p.Id, out var x) ? x : current[p.Id];
            if (!double.IsFinite(v) || v < p.Min || v > p.Max) throw new PracticeException($"{p.Name}: tiene que estar entre {p.Min:0.##} y {p.Max:0.##}.");
            if (p.Id is "lookback" or "minDte" or "maxDte" or "exitDte" && v != Math.Floor(v)) throw new PracticeException($"{p.Name}: tiene que ser un número entero.");
            return p with { Value = v, Origin = v == p.Value ? p.Origin : "supuesto", Detail = v == p.Value ? p.Detail : $"Cambiado por el trader; era {p.Value:0.##}." };
        }).ToList();
        if (next.First(p => p.Id == "minDte").Value > next.First(p => p.Id == "maxDte").Value) throw new PracticeException("El plazo mínimo no puede superar al máximo.");
        return original with { Parameters = next, Version = current.Version + 1, SavedAt = now };
    }
}
