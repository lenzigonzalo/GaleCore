namespace DataFeed.Application.App.Trade;

/// <summary>
/// Primera regla del ciclo en paper (WS-0157): convierte el tablero en una idea o en «no operar», siempre con los motivos. Es un punto de
/// partida para ver funcionar el circuito y juntar casos: NO tiene ventaja demostrada. Desde el 28/12/2026 Trade no la usa, por decisión del owner: queda
/// para investigación.
/// </summary>
public static class PaperPolicy
{
    public const string Author = "regla 1";
    public const double Delta = 0.20, DebitDelta = 0.45, Width = 5;

    public static (PaperThesis? Thesis, string Why) Decide(TradeState s)
    {
        MetricView M(string id) => s.Metrics.First(m => m.Id == id);
        double? premium = M("vol.prima").Percentile, vix = M("vol.vix").Percentile, curve = M("vol.larga").Value, trend = M("precio.sma50").Value, month = M("precio.ret21").Value;
        if (premium == null || vix == null || curve == null || trend == null || month == null || s.Move?.InsideShare is not double inside)
            return (null, "Falta una medida necesaria para decidir (volatilidad, curva, tendencia o movimiento descontado).");
        if (curve >= 1) return (null, $"La curva de volatilidad está invertida ({curve:0.00}): estrés, no se abre nada nuevo.");
        if (s.ExtremeChanges >= 4) return (null, $"Hoy hay {s.ExtremeChanges} cambios extremos a la vez: se espera a que se ordene.");

        var why = new List<string>(); var against = new List<string>();
        var dte = s.Move!.Dte;
        foreach (var e in s.Events.Where(e => e.Days <= dte && e.Kind is "fed" or "macro").Where(e => e.Days <= dte).Take(4)) against.Add($"{e.Name} en {e.Days} días, antes del vencimiento.");
        foreach (var x in s.Situations.Where(x => x.New).Take(3)) against.Add($"Situación nueva: {x.Title.ToLowerInvariant()}.");

        if (premium >= 50 && inside >= 55)
        {
            why.Add($"La implícita supera a la realizada más que en {premium:0} de cada 100 ruedas del último año.");
            why.Add($"SPY se movió menos que lo que descuenta el straddle en {inside:0} % de los plazos iguales.");
            if (vix < 25) against.Add($"El VIX está bajo (percentil {vix:0}): se cobra poco.");
            bool up = trend > 1.5 && month > 0, down = trend < -1.5 && month < 0;
            why.Add(up ? $"Tendencia arriba: {trend:0.0} % sobre la media de 50." : down ? $"Tendencia abajo: {trend:0.0} % contra la media de 50." : $"Sin tendencia marcada: {trend:0.0} % contra la media de 50.");
            var structure = up ? "put_credit_spread" : down ? "call_credit_spread" : "iron_condor";
            return (new PaperThesis(Author, structure, Delta, Width,
                up ? "Cobrar por la posibilidad de una baja que hoy se paga de más, con la tendencia a favor." : down ? "Cobrar por la posibilidad de un rebote que hoy se paga de más." : "Cobrar por un rango que se paga más ancho de lo que SPY suele recorrer.",
                why, against, "La curva de volatilidad se invierte o SPY toca el strike vendido."), "");
        }
        if (inside <= 45 && vix <= 40 && Math.Abs(trend.Value) > 1)
        {
            why.Add($"El straddle descuenta menos de lo que SPY recorrió en {100 - inside:0} % de los plazos iguales.");
            why.Add($"El VIX está en el percentil {vix:0}: comprar cuesta poco.");
            why.Add($"Dirección: {trend:0.0} % contra la media de 50.");
            against.Add("Si SPY se queda quieto se pierde lo pagado.");
            return (new PaperThesis(Author, trend > 0 ? "call_debit_spread" : "put_debit_spread", DebitDelta, Width, "Comprar movimiento barato en la dirección de la tendencia.", why, against,
                "SPY cruza su media de 50 en contra."), "");
        }
        // Qué le faltó a cada regla, con su número: «ni caro ni barato» se leía igual con la prima en el percentil 5 o en el 49.
        var sell = new List<string>(); var buy = new List<string>();
        if (premium < 50) sell.Add($"la prima está en el percentil {premium:0} y pide 50 o más");
        if (inside < 55) sell.Add($"el straddle cubrió {inside:0} % de los plazos iguales y pide 55 % o más");
        if (inside > 45) buy.Add($"el straddle cubrió {inside:0} % de los plazos iguales y pide 45 % o menos");
        if (vix > 40) buy.Add($"el VIX está en el percentil {vix:0} y pide 40 o menos");
        if (Math.Abs(trend.Value) <= 1) buy.Add($"SPY está a {trend:+0.0;−0.0;0.0} % de su media de 50 y pide más de 1 %");
        return (null, $"Para vender volatilidad: {string.Join("; ", sell)}. Para comprarla: {string.Join("; ", buy)}.");
    }
}
