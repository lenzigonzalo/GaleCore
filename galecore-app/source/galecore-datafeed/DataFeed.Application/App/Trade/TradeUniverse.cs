using System.Text.Json.Serialization;

namespace DataFeed.Application.App.Trade;

public record TradeSymbol(string Symbol, string Name, string Group);

/// <summary>Lo que mira el tablero de SPY. Sumar un símbolo cuesta una serie diaria más: se agrega acá y en ningún otro lado.</summary>
public static class TradeUniverse
{
    public const string Spy = "SPY";

    public static readonly IReadOnlyList<TradeSymbol> All = new TradeSymbol[]
    {
        new("SPY", "SPY", "precio"),
        new("VIX", "VIX", "volatilidad"), new("VIX9D", "VIX de 9 días", "volatilidad"), new("VIX3M", "VIX de 3 meses", "volatilidad"),
        new("VVIX", "VVIX", "volatilidad"),
        new("TLT", "Bonos largos", "macro"), new("HYG", "Crédito de alto riesgo", "macro"), new("LQD", "Crédito de calidad", "macro"),
        new("UUP", "Dólar", "macro"), new("GLD", "Oro", "macro"), new("USO", "Petróleo", "macro"),
        new("RSP", "S&P con pesos iguales", "interna"), new("QQQ", "Nasdaq 100", "interna"), new("IWM", "Empresas chicas", "interna"),
        new("XLK", "Tecnología", "sector"), new("XLF", "Financieras", "sector"), new("XLV", "Salud", "sector"), new("XLE", "Energía", "sector"),
        new("XLY", "Consumo discrecional", "sector"), new("XLP", "Consumo básico", "sector"), new("XLI", "Industriales", "sector"),
        new("XLU", "Servicios públicos", "sector"), new("XLB", "Materiales", "sector"), new("XLRE", "Inmobiliario", "sector"),
        new("XLC", "Comunicaciones", "sector"),
        new("NVDA", "Nvidia", "gigante"), new("AAPL", "Apple", "gigante"), new("MSFT", "Microsoft", "gigante"), new("AMZN", "Amazon", "gigante"),
        new("GOOGL", "Alphabet", "gigante"), new("META", "Meta", "gigante"), new("AVGO", "Broadcom", "gigante"), new("TSLA", "Tesla", "gigante"),
    };

    public static IEnumerable<TradeSymbol> Of(string group) => All.Where(s => s.Group == group);
}

/// <summary>
/// Una vela diaria con precios negociados; <c>Date</c> es la fecha de la rueda (yyyy-MM-dd). <c>Dividend</c>: distribución cuya fecha ex es esta rueda.
/// <c>Doubtful</c>: este cierre no es confiable. <c>Unconfirmed</c>: el cierre vale, pero no se sabe si hubo una distribución: sus retornos no
/// se informan (<see cref="TradeAdjustments"/>).
/// </summary>
public record DailyBar(string Date, double Open, double High, double Low, double Close, double Volume,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingDefault)] double Dividend = 0,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingDefault)] bool Doubtful = false,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingDefault)] bool Unconfirmed = false);

public static class TradeSeriesCleaner
{
    /// <summary>
    /// Saca lo que no puede ser precio: una vela suelta que salta más de 40 % y vuelve (dato roto) se descarta; un salto que queda
    /// (split sin ajustar) corta la serie ahí. Los índices de volatilidad sí saltan: no se tocan. Devuelve qué se descartó.
    /// </summary>
    public static (List<DailyBar> Bars, List<string> Notes) Clean(string symbol, IEnumerable<DailyBar> source, bool volatility)
    {
        var bars = source.Where(b => double.IsFinite(b.Close) && b.Close > 0).GroupBy(b => b.Date).Select(g => g.Last())
            .OrderBy(b => b.Date, StringComparer.Ordinal).ToList();
        var notes = new List<string>();
        if (volatility) return (bars, notes);
        const double jump = 0.40;
        for (int i = 1; i < bars.Count; i++)
        {
            double a = Math.Log(bars[i].Close / bars[i - 1].Close);
            if (Math.Abs(a) <= jump) continue;
            double back = i + 1 < bars.Count ? Math.Log(bars[i + 1].Close / bars[i].Close) : 0;
            if (Math.Abs(back) > jump && Math.Sign(back) != Math.Sign(a))
            {
                notes.Add($"{symbol}: se descartó la vela del {bars[i].Date} (salta y vuelve)");
                bars.RemoveAt(i--);
            }
            else
            {
                notes.Add($"{symbol}: la historia empieza el {bars[i].Date} (salto sin ajustar)");
                bars.RemoveRange(0, i);
                i = 0;
            }
        }
        return (bars, notes);
    }
}
