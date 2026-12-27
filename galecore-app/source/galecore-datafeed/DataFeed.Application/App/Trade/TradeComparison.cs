using DataFeed.Application.App.Runtime;

namespace DataFeed.Application.App.Trade;

/// <summary>
/// Cómo habría terminado una estructura si SPY repitiera, desde el precio de hoy, cada recorrido de igual plazo de los últimos tres años.
/// <c>Independent</c>: períodos sin superponer. Describe el pasado; no es una probabilidad ni una ventaja demostrada.
/// </summary>
public record HistoryResult(double WinShare, double AverageUsd, double WorstTenthUsd, int Windows, int Independent);

/// <summary>Una fila de la mesa: la estructura con costos incluidos y su historia. <c>Fits</c>: entra en el tope por operación.</summary>
public record ComparisonRow(StructureView View, double Width, double RiskUsd, double? RewardUsd, bool Fits, HistoryResult? History);

public static class TradeComparison
{
    private const int Window = 756, MinWindows = 250;
    private static readonly (string Structure, double Delta)[] Shapes =
        { ("iron_condor", 0.20), ("put_credit_spread", 0.20), ("call_credit_spread", 0.20), ("call_debit_spread", 0.45), ("put_debit_spread", 0.45) };
    private static readonly double[] Widths = { 5, 3, 2 };

    /// <summary>De cada estructura, la más ancha que entra en el tope: reparte mejor los costos. Si ninguna entra, se muestra igual y se dice.</summary>
    /// <remarks><paramref name="practice"/> suma las estructuras que por ahora sólo se practican.</remarks>
    public static List<ComparisonRow> Compare(TradeChain chain, double[] spy, bool practice = false)
    {
        var moves = Moves(spy, TradeStateBuilder.SessionsIn(chain.Expiry.Dte));
        var rows = new List<ComparisonRow>();
        foreach (var (structure, delta) in practice ? Shapes.Append((PracticePlan.Inverse, 0.20)) : Shapes)
        {
            ComparisonRow? best = null;
            foreach (var width in Widths)
            {
                var (legs, _) = PracticePlan.Pick(structure, chain.Rows, delta, width);
                if (legs == null) continue;
                var v = TradeStructures.Evaluate(structure, chain.Expiry.Label, chain.Expiry.Dte, chain.Spot, chain.Rows, legs);
                // Un precio imposible (cobrar más que el ancho, pagar más que el valor máximo) es una cotización rota, no una oportunidad.
                if (v.Problem != null || v.MaxLoss <= 0 || v.MaxGain is not > 0) continue;
                double risk = Math.Round(v.MaxLoss + v.Costs, 2);
                var row = new ComparisonRow(v, width, risk, Math.Round(v.MaxGain.Value - v.Costs, 2), risk <= PaperLimits.MaxLossUsd, History(v, chain.Spot, moves, TradeStateBuilder.SessionsIn(chain.Expiry.Dte)));
                best ??= row;
                if (row.Fits) { best = row; break; }
            }
            if (best != null) rows.Add(best);
        }
        return rows;
    }

    /// <summary>
    /// Recorridos de <paramref name="h"/> ruedas sin su tendencia media: si no, tres años alcistas harían ganar a todo lo alcista.
    /// </summary>
    public static double[] Moves(double[] spy, int h)
    {
        var logs = Enumerable.Range(Math.Max(h, spy.Length - Window), Math.Max(0, spy.Length - Math.Max(h, spy.Length - Window)))
            .Select(i => Math.Log(spy[i] / spy[i - h])).Where(double.IsFinite).ToArray();
        if (logs.Length < MinWindows) return Array.Empty<double>();
        double mean = logs.Average();
        return logs.Select(x => Math.Exp(x - mean)).ToArray();
    }

    public static HistoryResult? History(StructureView v, double spot, double[] moves, int h)
    {
        if (moves.Length < MinWindows) return null;
        var legs = v.Legs.Select(l => (l.Side, l.Type, l.Strike)).ToList();
        var pnl = moves.Select(m => (v.Credit - OptionPayoff.Debit(legs, spot * m)) * 100 - v.Costs).OrderBy(x => x).ToArray();
        return new HistoryResult(Math.Round(pnl.Count(x => x > 0) * 100.0 / pnl.Length, 0), Math.Round(pnl.Average(), 1), Math.Round(pnl.Take(Math.Max(1, pnl.Length / 10)).Average(), 1), pnl.Length, pnl.Length / Math.Max(1, h));
    }
}
