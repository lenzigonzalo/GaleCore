using System.Globalization;

namespace DataFeed.Application.App.Trade;

/// <summary>State: cumple, no_cumple, sin_dato o informativo (no alcanzar el objetivo no es una falta).</summary>
public record PlanCheck(string Id, string Name, string Planned, string Actual, string State);

/// <summary>Contra la referencia que fija la metodología o el mandato. <c>DifferenceUsd</c>: neto de la operación menos la referencia.</summary>
public record BenchmarkView(string Kind, string Name, double? ResultUsd, double? DifferenceUsd, string? Missing);

/// <summary>
/// El cierre: plan contra lo que pasó, por qué se ganó o se perdió, y qué falta. <c>Process</c> (cumplido, no_cumplido o sin_evidencia) y <c>Result</c> (ganancia, perdida, neutro o
/// sin_dato) no se mezclan: uno no se deduce del otro.
/// </summary>
public record PositionClosingView(string PositionId, ReviewDates Dates, string? Reason, List<PlanCheck> Plan, string Process, string Result, double? NetUsd, string Reads, AttributionView Attribution, BenchmarkView Benchmark, List<string> Missing)
{
    public ClosingGap? Gap { get; init; }
    /// <summary>Del aviso a la ejecución, con lo que quedó en el registro. Lo que no quedó está en <c>SequenceMissing</c>.</summary>
    public List<ClosingStep> Sequence { get; init; } = new();
    public List<string> SequenceMissing { get; init; } = new();
}

/// <summary>Lo que preveía la regla contra lo que quedó, los dos netos. <c>DifferenceUsd</c>: final menos previsto; no toda es deslizamiento. <c>Missing</c>: por qué no hay con qué comparar.</summary>
public record ClosingGap(string Rule, double? ExpectedUsd, double? FinalUsd, double? DifferenceUsd, string? Missing);
/// <summary><c>NetUsd</c>: el resultado de la operación a ese precio, con las comisiones finales.</summary>
public record ClosingStep(DateTime At, string Name, double? NetUsd);

public static class PositionReviewClosing
{
    public const string Met = "cumple", Broken = "no_cumple", Unknown = "sin_dato";

    /// <summary>Null si la posición sigue abierta.</summary>
    public static PositionClosingView? Build(ReviewPosition p)
    {
        if (p.Exit is not { } exit) return null;
        var dates = PositionReview.Dates(p, exit.At ?? DateTime.UtcNow); var x = PositionReviewAttribution.Build(p, null); var (target, stop) = PositionOutcomes.Conditions(p); var checks = new List<PlanCheck>();
        static string U(double? v) => v is double d ? d.ToString("+#,0.00;−#,0.00;0.00", System.Globalization.CultureInfo.GetCultureInfo("es-AR")) + " USD" : "sin dato";
        void Check(string id, string name, string planned, string actual, bool? ok) => checks.Add(new(id, name, planned, actual, ok == null ? Unknown : ok.Value ? Met : Broken));

        // Escribir la idea es opcional: sin ningún texto no se juzga. Fecha, stop y objetivo se miran siempre.
        if (!string.IsNullOrWhiteSpace(p.Thesis?.Summary) || !string.IsNullOrWhiteSpace(p.Thesis?.InvalidationText) || p.Thesis?.Conditions.Count > 0)
        {
        Check("tesis", "Por qué se abrió", "escrita antes de entrar", string.IsNullOrWhiteSpace(p.Thesis?.Summary) ? "no está" : "está escrita", !string.IsNullOrWhiteSpace(p.Thesis?.Summary));
        bool watched = p.Thesis?.Conditions.Any(c => c.Effect == "invalida" && c is { Metric: not null, Op: not null, Threshold: not null }) == true;
        Check("invalidacion", "Qué la daba por terminada", "una condición con número", watched ? "la tenía" : string.IsNullOrWhiteSpace(p.Thesis?.InvalidationText) ? "no había" : "era sólo texto", watched);
        }
        string? day = exit.At is DateTime t ? TradeMarket.TodayNy(t).ToString("yyyy-MM-dd", CultureInfo.InvariantCulture) : null;
        Check("fecha", "Fecha de salida", $"a más tardar {dates.PlannedSession ?? "sin fecha"}", day ?? "sin dato", day == null || dates.PlannedSession == null ? null : string.CompareOrdinal(day, dates.PlannedSession) <= 0);
        // Las reglas miran las puntas antes de comisiones; lo ejecutado puede ser peor sin que la regla se haya violado.
        bool byStop = p.ExitReason == "STOP_LOSS", byTarget = p.ExitReason == "TAKE_PROFIT";
        if (stop != null) Check("stop", "Pérdida límite, sin comisiones", U(stop.GrossUsd), U(x.GrossUsd) + (byStop ? ", cerrada por el stop" : ""), x.GrossUsd is not double g ? null : g > stop.GrossUsd || byStop);
        if (target != null) Check("objetivo", "Objetivo, sin comisiones", U(target.GrossUsd), U(x.GrossUsd) + (byTarget ? ", cerrada por el objetivo" : ""), true);
        Check("motivo", "Motivo del cierre", "una regla o una razón escrita", p.ExitReason switch { "TAKE_PROFIT" => "objetivo", "STOP_LOSS" => "stop", "TIME_EXIT" => "fecha", "EXPIRATION" => "vencimiento", "ASSIGNMENT_RISK" => "riesgo de asignación", null or "" => "sin dato", "MANUAL" => "a mano, sin razón", var o => o },
            p.ExitReason is "TAKE_PROFIT" or "STOP_LOSS" or "TIME_EXIT" or "EXPIRATION" or "ASSIGNMENT_RISK" ? true : null);

        if (!byTarget) checks = checks.Select(c => c.Id == "objetivo" ? c with { State = x.GrossUsd == null ? Unknown : "informativo" } : c).ToList();
        var judged = checks.Where(c => c.Id != "objetivo").ToList();
        string process = judged.Any(c => c.State == Broken) ? "no_cumplido" : judged.Any(c => c.State == Unknown) ? "sin_evidencia" : "cumplido", result = x.NetUsd is not double n ? "sin_dato" : n > 0 ? "ganancia" : n < 0 ? "perdida" : "neutro";
        string reads = process switch { "cumplido" => "El plan se cumplió.", "no_cumplido" => "Hubo partes del plan que faltaban o no se cumplieron.", _ => "Faltan datos para decir si el plan se cumplió." } + " El resultado de una sola operación no prueba que la decisión haya sido buena ni mala.";
        var missing = x.CannotConclude.ToList(); if (p.EntryPhoto == null) missing.Add("Foto de entrada: no se guardó."); if (p.ExitPhoto == null) missing.Add("Foto de salida: no se guardó."); if (!x.Final) missing.Add("Alguna comisión es un supuesto: el neto es provisional.");
        return new(p.Id, dates, p.ExitReason, checks, process, result, x.NetUsd, reads, x, Benchmark(p, x), missing) { Gap = Gap(p, target, stop, x.NetUsd) };
    }

    private static ClosingGap Gap(ReviewPosition p, OutcomeCondition? target, OutcomeCondition? stop, double? net)
    {
        // Sin una regla que haya cerrado, sólo hay con qué comparar si se perdió más que el stop.
        var (rule, planned) = p.ExitReason == "TAKE_PROFIT" ? ("Objetivo", target) : p.ExitReason == "STOP_LOSS" || (stop != null && net < stop.NetUsd) ? ("Stop", stop) : ("", null);
        return planned == null || net == null ? new(rule, planned?.NetUsd, net, null, net == null ? "Falta el resultado." : "El plan no fijaba un importe para este cierre.")
            : new(rule, planned.NetUsd, net, Math.Round(net.Value - planned.NetUsd, 2), null);
    }

    /// <summary>La referencia la fija la metodología o el mandato: si nadie la definió, no se elige una.</summary>
    public static BenchmarkView Benchmark(ReviewPosition p, AttributionView x)
    {
        BenchmarkView V(string name, double? usd, string? missing) => new(p.Benchmark.Kind, name, usd is double u ? Math.Round(u, 2) : null, x.NetUsd - (usd is double w ? Math.Round(w, 2) : null) is double d ? Math.Round(d, 2) : null, missing);
        switch (p.Benchmark.Kind)
        {
            case "spy_mismo_delta":
                var state = ReviewPricing.Read(p.Legs, p.EntryPhoto, new());
                return state != null && p.ExitPhoto?.Spot is double end ? V("SPY con la misma exposición de entrada, sin costos ni dividendos", ReviewPricing.Greeks(p.Legs, state).DeltaUsd * (end - state.Spot), null) : V("SPY con la misma exposición de entrada", null, "faltan las fotos de entrada y salida");
            case "efectivo":
                double? risk = PositionReview.Bounds(p.Legs, p.Entry.CashUsd, p.Entry.FeeUsd ?? 0, p.AssumedExitFeeUsd, null).Worst.TotalUsd;
                return p.Benchmark.AnnualRatePct is double rate && risk is double r && p.Entry.At is DateTime a && p.Exit?.At is DateTime b ? V($"La pérdida máxima en efectivo al {rate.ToString("0.##", CultureInfo.InvariantCulture)} % anual", Math.Abs(r) * rate / 100 * (b - a).TotalDays / 365, null) : V("Efectivo", null, "falta la tasa, las horas o una pérdida máxima definida");
            case "otra": return V(p.Benchmark.Name ?? "Otra referencia", p.Benchmark.ResultUsd, p.Benchmark.ResultUsd == null ? "falta su resultado" : null);
            default: return new("sin_definir", "Sin referencia", null, null, "La metodología o el mandato no definieron con qué compararla.");
        }
    }
}
