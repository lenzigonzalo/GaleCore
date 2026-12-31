using DataFeed.Application.App.Runtime;
using DataFeed.Application.App.Runtime.Contracts;
using DataFeed.Application.Functions;

namespace DataFeed.Application.App.Trade;

public record ExitPoint(double Price, double Pnl);

/// <summary>
/// Resultado neto en USD el día que se planea salir, por movimiento de SPY (columnas) y cambio de volatilidad (filas), y al vencimiento.
/// Es un modelo, no un precio: no lleva probabilidades. <c>ExitSpreadUsd</c>: lo que se supone que cuesta cruzar las puntas al salir.
/// </summary>
public record ExitView(int ExitDays, int Dte, double Spot, double[] Moves, double[] VolShifts, double[][] AtExit, double[] AtExpiry, List<ExitPoint> Curve, double ExitSpreadUsd, string? Problem);

/// <summary>
/// Lo que existe sólo en Práctica: el condor inverso y la cuenta a la fecha de salida. Aparte de <see cref="TradeStructures.Pick"/> a propósito:
/// el ciclo en paper arma con esa función y no tiene que ganar una estructura nueva por esto.
/// </summary>
public static class PracticePlan
{
    public const string Inverse = "reverse_iron_condor";
    // Los ejes del diseño del módulo de gestión (§3).
    private static readonly double[] Moves = { -8, -5, -3, -1, 0, 1, 3, 5 }, VolShifts = { -3, 0, 5, 10 };

    /// <summary>El condor inverso son las mismas patas del condor con los lados cambiados: se paga por que SPY se mueva.</summary>
    public static (List<StructureLeg>? Legs, string? Problem) Pick(string structure, IReadOnlyList<OptionRow> rows, double delta, double width)
    {
        if (structure != Inverse) return TradeStructures.Pick(structure, rows, delta, width);
        var (legs, problem) = TradeStructures.Pick("iron_condor", rows, delta, width);
        return (legs?.Select(l => l with { Side = l.Side == "SELL" ? "BUY" : "SELL" }).ToList(), problem);
    }

    /// <summary>
    /// Black-Scholes por pata con su IV de hoy más el cambio, el mismo para todas. La diferencia entre el modelo y el precio medio de hoy se
    /// reparte en el plazo y llega a cero al vencer, donde manda el valor intrínseco. Al salir se cruza el mismo spread que hoy.
    /// </summary>
    public static ExitView Exit(StructureView v, IReadOnlyList<OptionRow> rows, double spot, int exitDays, double entryCredit)
    {
        ExitView Bad(string why) => new(exitDays, v.Dte, spot, Moves, VolShifts, Array.Empty<double[]>(), Array.Empty<double>(), new(), 0, why);
        if (v.Problem != null) return Bad(v.Problem);
        if (exitDays < 1 || exitDays > v.Dte) return Bad("la salida tiene que caer entre la próxima rueda y el vencimiento");
        var legs = v.Legs.Select(l => (Sign: l.Side == "BUY" ? 1 : -1, Call: l.Type == "CALL", l.Strike, Iv: rows.FirstOrDefault(r => r.Strike == l.Strike && r.Type == (l.Type == "CALL" ? "C" : "P"))?.Iv)).ToList();
        if (legs.Any(l => l.Iv is not > 0)) return Bad("falta la volatilidad de una pata");
        var tuple = v.Legs.Select(l => (l.Side, l.Type, l.Strike)).ToList();
        double Model(double s, double left, double shift) => legs.Sum(l => l.Sign * BlackScholes.Price(l.Call, s, Math.Max(0.01, l.Iv!.Value + shift / 100), l.Strike, left, 0));
        double leftDays = v.Dte - exitDays, basis = (-v.MidCredit - Model(spot, v.Dte, 0)) * leftDays / v.Dte;
        double cross = leftDays > 0 ? (v.MidCredit - v.Credit) * 100 : 0;
        double Expiry(double s) => Math.Round((entryCredit - OptionPayoff.Debit(tuple, s)) * 100 - v.Costs, 0);
        double Exit(double s, double shift) => leftDays <= 0 ? Expiry(s) : Math.Round((entryCredit + Model(s, leftDays, shift) + basis) * 100 - cross - v.Costs, 0);
        double At(double m) => spot * (1 + m / 100);
        return new ExitView(exitDays, v.Dte, spot, Moves, VolShifts, VolShifts.Select(x => Moves.Select(m => Exit(At(m), x)).ToArray()).ToArray(),
            Moves.Select(m => Expiry(At(m))).ToArray(), v.Payoff.Select(p => new ExitPoint(p.Price, Exit(p.Price, 0))).ToList(), Math.Round(cross, 2), null);
    }
}
