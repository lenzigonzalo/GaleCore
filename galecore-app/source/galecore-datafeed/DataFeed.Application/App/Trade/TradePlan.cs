namespace DataFeed.Application.App.Trade;

/// <summary>
/// Cómo se piensa salir de esta operación. Son parámetros de la estrategia y de la posición, no del producto: lo que falta no se completa. Objetivo y stop en % de lo cobrado o de
/// lo pagado, antes de comisiones. <c>TermPct</c>: salir cuando pasó esa parte del plazo. Los días se cuentan desde la pata que vence primero.
/// </summary>
public record TradePlan(double? TargetPct = null, double? StopPct = null, int? ExitDte = null, double? TermPct = null)
{
    public ReviewRules Rules(int dte)
    {
        int? term = TermPct is double t ? (int)Math.Ceiling(dte * (1 - t / 100) - 1e-9) : null, exit = ExitDte is int a && term is int b ? Math.Max(a, b) : ExitDte ?? term;
        return new("tu plan", "", TargetPct, StopPct, TargetPct, StopPct, exit);
    }
    // En positivo: un NaN no cumple ninguna comparación.
    private static bool Within(double? v, double max) => v is not double x || x > 0 && x <= max;
    public string? Problem => !Within(TargetPct, 1000) || !Within(StopPct, 1000) || ExitDte is < 0 or > 720 || !Within(TermPct, 100) ? "El plan de salida tiene un valor imposible." : null;
}
