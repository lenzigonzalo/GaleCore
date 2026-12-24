namespace DataFeed.Application.App.Trade;

/// <summary>Una distribución en efectivo por acción, con la fecha ex-dividendo, en la base de precios en que la publica la fuente.</summary>
public record TradeDividend(string ExDate, double Amount);

/// <summary>Las distribuciones de un símbolo y cuándo se consultaron.</summary>
public record TradeDividendList(DateTime At, List<TradeDividend> Items);

/// <summary>
/// Pone en claro qué es cada precio diario (BF-0040). El proveedor (vela <c>{=d}</c> de dxFeed) entrega el cierre de la víspera de cada fecha
/// ex-dividendo con la distribución ya restada; apertura, máximo, mínimo y los demás días vienen negociados. Acá se separan tres cosas:
/// el cierre negociado (se repone esa víspera), la distribución (queda en la vela de su fecha ex) y el retorno total (se arma hacia adelante,
/// así una serie cortada en una fecha da lo mismo que la serie entera hasta esa fecha). La historia guardada sigue siendo la del proveedor:
/// corregir siempre parte de ella y por eso no se puede reponer dos veces. Los splits ya vienen aplicados hacia atrás por el proveedor.
/// </summary>
public static class TradeAdjustments
{
    /// <summary>Primera víspera restada en las 29 series auditadas: 30/11/2023. Antes, ninguna.</summary>
    public const string SubtractedSince = "2023-11-25";
    /// <summary>Con una lista de distribuciones más vieja que esto no se sabe si hubo una nueva: los retornos quedan en duda.</summary>
    public const int ListMaxAgeDays = 5;

    /// <summary>
    /// Splits dentro de la historia. <c>DividendsRestated</c>: si la fuente ya dividió las distribuciones anteriores (NVDA y AVGO sí; los
    /// sectores no, y reponerlas enteras duplicaría el ajuste). Un split nuevo se agrega acá.
    /// </summary>
    private static readonly (string Symbol, string Date, double Ratio, bool DividendsRestated)[] Splits =
    {
        ("NVDA", "2024-06-10", 10, true), ("AVGO", "2024-07-15", 10, true),
        ("XLK", "2025-12-05", 2, false), ("XLE", "2025-12-05", 2, false), ("XLU", "2025-12-05", 2, false), ("XLY", "2025-12-05", 2, false), ("XLB", "2025-12-05", 2, false),
    };

    /// <summary>
    /// <paramref name="list"/> null = no se pudo consultar. <paramref name="today"/> = fecha de Nueva York: una distribución futura sólo repone
    /// la víspera si el propio precio prueba que ya se restó. La vela de <paramref name="today"/> todavía puede tener decimales de una operación suelta.
    /// </summary>
    public static (List<DailyBar> Bars, List<string> Notes) Apply(string symbol, IReadOnlyList<DailyBar> source, TradeDividendList? list, string today)
    {
        var bars = source.Select(b => b with { Dividend = 0, Doubtful = false }).ToList();
        var notes = new List<string>();
        if (bars.Count == 0) return (bars, notes);
        foreach (var d in (list?.Items ?? new()).GroupBy(x => x.ExDate).Select(g => new TradeDividend(g.Key, g.Sum(x => x.Amount))).OrderBy(x => x.ExDate, StringComparer.Ordinal))
        {
            int ex = bars.FindIndex(b => string.CompareOrdinal(b.Date, d.ExDate) >= 0);
            int eve = (ex < 0 ? bars.Count : ex) - 1;
            double amount = Splits.Where(s => s.Symbol == symbol && !s.DividendsRestated && string.CompareOrdinal(d.ExDate, s.Date) < 0).Aggregate(d.Amount, (a, s) => a / s.Ratio);
            if (eve < 0 || amount <= 0) continue;
            if (ex >= 0) bars[ex] = bars[ex] with { Dividend = bars[ex].Dividend + amount };
            // Antes de esa fecha el proveedor no restaba: reponer por parecido duplicaría el ajuste (XLU 17/03/2023 daba centavos justos por azar).
            if (string.CompareOrdinal(bars[eve].Date, SubtractedSince) < 0) continue;
            var b = bars[eve]; double restored = b.Close + amount;
            bool split = Splits.Any(s => s.Symbol == symbol && string.CompareOrdinal(b.Date, s.Date) < 0);
            bool proven = (!Cents(b.Close) && Cents(restored)) || (!InRange(b, b.Close) && InRange(b, restored));
            // Un cierre en centavos con una distribución que no lo es prueba que no se restó nada (salvo antes de un split, donde todo se redondeó).
            bool intact = !split && Cents(b.Close) && !Cents(amount);
            bool assumed = !intact && string.CompareOrdinal(d.ExDate, today) <= 0;
            if (proven || assumed) bars[eve] = b with { Close = Math.Round(restored, 4) };
        }
        // Lo que sigue sin cerrar: un cierre fuera de su propia rueda, o con decimales que no existen en un cierre oficial.
        for (int i = 0; i < bars.Count; i++)
        {
            var b = bars[i];
            if (string.CompareOrdinal(b.Date, SubtractedSince) < 0 || string.CompareOrdinal(b.Date, today) >= 0) continue;
            bool unknown = list == null || string.CompareOrdinal(b.Date, list.At.ToString("yyyy-MM-dd")) >= 0;
            if (!InRange(b, b.Close) && (unknown || Math.Max(b.Low - b.Close, b.Close - b.High) / b.Close > 0.0005) || (unknown && !Cents(b.Close)))
            {
                bars[i] = b with { Doubtful = true };
                notes.Add($"{symbol}: cierre del {b.Date} en duda (posible distribución sin informar)");
            }
        }
        if (list == null || string.CompareOrdinal(list.At.AddDays(ListMaxAgeDays).ToString("yyyy-MM-dd"), today) < 0)
        {
            bars[^1] = bars[^1] with { Doubtful = true };
            notes.Add($"{symbol}: distribuciones sin confirmar; sus retornos quedan suspendidos");
        }
        return (bars, notes);
    }

    /// <summary>Índice de retorno total hacia adelante: reinvierte cada distribución en su fecha ex. Sin distribuciones, es el cierre.</summary>
    public static double[] TotalReturn(IReadOnlyList<DailyBar> bars)
    {
        var r = new double[bars.Count];
        double units = 1;
        for (int i = 0; i < r.Length; i++)
        {
            // Quien tenía una acción la víspera tiene hoy su precio más la distribución.
            if (bars[i].Dividend > 0 && bars[i].Close > 0) units *= 1 + bars[i].Dividend / bars[i].Close;
            r[i] = bars[i].Close * units;
        }
        return r;
    }

    private static bool Cents(double v) => Math.Abs(v * 100 - Math.Round(v * 100)) <= 0.016;
    private static bool InRange(DailyBar b, double v) => v >= b.Low - 0.005 && v <= b.High + 0.005;
}
