using static DataFeed.Application.App.Trade.TradeMath;

namespace DataFeed.Application.App.Trade;

/// <summary>Lo que entra al estado. <c>Bars</c> termina en la rueda que se mira: lo posterior no entra (así la práctica no ve el futuro).</summary>
public record TradeInput
{
    public required IReadOnlyDictionary<string, List<DailyBar>> Bars { get; init; }
    public required DateTime GeneratedAt { get; init; }
    public bool Blind { get; init; }
    public bool Partial { get; init; }
    public string MarketPhase { get; init; } = "";
    public List<ExpirySummary> Term { get; init; } = new();
    public TradeChain? Chain { get; init; }
    /// <summary>Ruedas hasta cada vencimiento, contadas por quien conoce las fechas (la práctica no las muestra).</summary>
    public IReadOnlyDictionary<string, int>? TermSessions { get; init; }
    public List<TradeEvent> Events { get; init; } = new();
    public List<SourceHealth> Health { get; init; } = new();
    public List<string> Missing { get; init; } = new();
}

/// <summary>
/// Arma el tablero de SPY con cuentas determinísticas (WS-0157). La misma función sirve al mercado de hoy y a la práctica histórica:
/// sólo cambian las series que recibe.
/// </summary>
public static class TradeStateBuilder
{
    /// <summary>Colas que se consideran fuera de lo común y banda en la que la situación termina.</summary>
    public const double TailLow = 2.5, TailHigh = 97.5, RearmLow = 20, RearmHigh = 80;
    private const int Shown = 252;

    private sealed record Metric(string Id, string Family, string Name, string Unit, double[] X, string Definition, int Digits = 2);

    public static TradeState Build(TradeInput input)
    {
        if (!input.Bars.TryGetValue(TradeUniverse.Spy, out var spyBars) || spyBars.Count < PercentileWindow + BetaWindow)
            throw new InvalidOperationException("No hay historia suficiente de SPY para armar el tablero.");
        int n = spyBars.Count, last = n - 1;
        var index = spyBars.Select((b, i) => (b.Date, i)).ToDictionary(x => x.Date, x => x.i);
        double[] Align(string symbol, Func<DailyBar, double> f)
        {
            var r = Map(n, _ => double.NaN);
            if (input.Bars.TryGetValue(symbol, out var bars))
                foreach (var b in bars) if (index.TryGetValue(b.Date, out var i)) r[i] = f(b);
            return r;
        }
        var close = TradeUniverse.All.ToDictionary(s => s.Symbol, s => Align(s.Symbol, b => b.Close));
        double[] C(string s) => close[s];
        double[] spy = C("SPY");
        // Dos cosas distintas: el precio negociado (niveles, medias, lo que liquida una opción) y el retorno total (lo que rindió, para comparar y medir volatilidad).
        var total = TradeUniverse.All.ToDictionary(s => s.Symbol, s =>
        {
            if (!input.Bars.TryGetValue(s.Symbol, out var bars)) bars = new();
            var tr = TradeAdjustments.TotalReturn(bars); var x = Map(n, _ => double.NaN); var doubt = new bool[n];
            for (int k = 0; k < bars.Count; k++) if (index.TryGetValue(bars[k].Date, out var i)) { x[i] = tr[k]; doubt[i] = bars[k].Doubtful || bars[k].Unconfirmed; }
            return (Index: x, Doubt: doubt);
        });
        // Un retorno que toca o cruza un cierre en duda no se informa: la distribución que falta quedaría adentro.
        double[] Sure(string s, double[] x, int d) => Map(n, i => Enumerable.Range(Math.Max(0, i - d), Math.Min(i, d) + 1).Any(k => total[s].Doubt[k]) ? double.NaN : x[i]);
        double[] R(string s, int d) => Sure(s, Returns(total[s].Index, d), d);
        double[] Rv(int d) => Sure("SPY", Realized(total["SPY"].Index, d), d);
        // En una variación de precio sólo importan las dos puntas: una distribución sin confirmar no la cambia, un cierre en duda sí.
        var spyDoubt = Align("SPY", b => b.Doubtful ? 1 : 0);
        double[] Price(int d) => Map(n, i => i >= d && (spyDoubt[i] > 0 || spyDoubt[i - d] > 0) ? double.NaN : Returns(spy, d)[i]);
        var spy1 = R("SPY", 1); var spy5 = R("SPY", 5); var spy21 = R("SPY", 21);
        var sma20 = Sma(spy, 20); var sma50 = Sma(spy, 50); var sma200 = Sma(spy, 200);
        var rv10 = Rv(10); var rv21 = Rv(21); var rv63 = Rv(63);
        var volume = Align("SPY", b => b.Volume > 0 ? b.Volume : double.NaN);
        var volAvg = Sma(volume, 20);
        if (input.Partial) volume[last] = double.NaN;   // el volumen de una rueda a medio hacer no se compara con el de ruedas enteras
        var high = Align("SPY", b => b.High); var low = Align("SPY", b => b.Low);
        double[] Vs(string s, int d) => Combine(R(s, d), R("SPY", d), (a, b) => a - b);
        var sectors = TradeUniverse.Of("sector").Select(s => s.Symbol).ToArray();
        var giants = TradeUniverse.Of("gigante").Select(s => s.Symbol).ToArray();
        double[] Mean(IEnumerable<double[]> xs) { var l = xs.ToList(); return Map(n, i => l.Average(x => x[i])); }
        var sectorRet5 = sectors.Select(s => R(s, 5)).ToList();
        var dispersion = Map(n, i => { var v = sectorRet5.Select(x => x[i]).ToList(); double m = v.Average(); return Math.Sqrt(v.Sum(x => (x - m) * (x - m)) / v.Count); });
        var above = sectors.Select(s => Combine(C(s), Sma(C(s), 50), (c, m) => double.IsFinite(c) && double.IsFinite(m) ? (c > m ? 1 : 0) : double.NaN)).ToList();
        var breadth = Map(n, i => above.Sum(x => x[i]));
        var defensive = Mean(new[] { "XLU", "XLP", "XLV" }.Select(s => R(s, 21)));
        var cyclical = Mean(new[] { "XLK", "XLY", "XLI" }.Select(s => R(s, 21)));
        var max252 = Map(n, i => i < 251 ? double.NaN : Enumerable.Range(i - 251, 252).Max(k => high[k]));
        var vix = C("VIX");
        var (_, vixResidual) = Residual(Change(vix, 5), spy5);

        var metrics = new List<Metric>
        {
            new("precio.ret1", "Precio", "Variación del día", "%", Price(1), "Cierre contra cierre anterior. Precio, sin distribuciones."),
            new("precio.ret5", "Precio", "Variación de 5 ruedas", "%", Price(5), "Cierre contra el de 5 ruedas antes. Precio, sin distribuciones."),
            new("precio.ret21", "Precio", "Variación de 21 ruedas", "%", Price(21), "Cierre contra el de 21 ruedas antes. Precio, sin distribuciones."),
            new("precio.sma50", "Precio", "Distancia a la media de 50", "%", Combine(spy, sma50, (a, b) => (a / b - 1) * 100), "Precio contra el promedio simple de 50 cierres."),
            new("precio.sma200", "Precio", "Distancia a la media de 200", "%", Combine(spy, sma200, (a, b) => (a / b - 1) * 100), "Precio contra el promedio simple de 200 cierres."),
            new("precio.maximo", "Precio", "Distancia al máximo del año", "%", Combine(spy, max252, (a, b) => (a / b - 1) * 100), "Precio contra el máximo de 252 ruedas."),
            new("precio.volumen", "Precio", "Volumen contra su promedio", "x", Combine(volume, volAvg, (a, b) => a / b), "Volumen de la rueda dividido por el promedio de 20. Sólo ruedas terminadas."),
            new("vol.vix", "Volatilidad", "VIX", "pts", vix, "Volatilidad implícita del S&P 500 a 30 días."),
            new("vol.rv21", "Volatilidad", "Realizada de 21 ruedas", "pts", rv21, "Desvío anualizado de los retornos totales de cierre a cierre."),
            new("vol.rv10", "Volatilidad", "Realizada de 10 ruedas", "pts", rv10, "Desvío anualizado de los retornos totales de cierre a cierre."),
            new("vol.rv63", "Volatilidad", "Realizada de 63 ruedas", "pts", rv63, "Desvío anualizado de los retornos totales de cierre a cierre."),
            new("vol.prima", "Volatilidad", "Implícita menos realizada", "pts", Combine(vix, rv21, (a, b) => a - b), "VIX menos la realizada de 21 ruedas. La realizada mira para atrás y el VIX para adelante."),
            new("vol.corta", "Volatilidad", "VIX de 9 días / VIX", "x", Combine(C("VIX9D"), vix, (a, b) => a / b), "Mayor que 1: se paga más por lo inmediato."),
            new("vol.larga", "Volatilidad", "VIX / VIX de 3 meses", "x", Combine(vix, C("VIX3M"), (a, b) => a / b), "Mayor que 1: curva invertida."),
            new("vol.vvix", "Volatilidad", "VVIX", "pts", C("VVIX"), "Volatilidad implícita de las opciones sobre el VIX."),
            new("vol.sinprecio", "Volatilidad", "VIX que el precio no explica", "pts", vixResidual, "Cambio del VIX en 5 ruedas menos el que solía acompañar a un movimiento así de SPY (126 ruedas previas)."),
            new("macro.credito", "Macro", "Crédito sin el efecto de SPY", "%", Residual(R("HYG", 5), spy5).Residual, "Variación de HYG en 5 ruedas menos la que solía acompañar a SPY."),
            new("macro.bonos", "Macro", "Bonos largos, 5 ruedas", "%", R("TLT", 5), "Retorno total de TLT. Sube cuando bajan las tasas largas."),
            new("macro.dolar", "Macro", "Dólar, 5 ruedas", "%", R("UUP", 5), "Retorno total de UUP."),
            new("macro.oro", "Macro", "Oro, 5 ruedas", "%", R("GLD", 5), "Retorno total de GLD."),
            new("macro.petroleo", "Macro", "Petróleo, 5 ruedas", "%", R("USO", 5), "Retorno total de USO."),
            new("macro.corr", "Macro", "Correlación SPY y bonos", "", Correlation(spy1, R("TLT", 1), 63), "Correlación de retornos diarios en 63 ruedas."),
            new("interna.iguales", "Interna", "Pesos iguales contra SPY", "pp", Vs("RSP", 21), "Variación de RSP menos la de SPY en 21 ruedas."),
            new("interna.chicas", "Interna", "Empresas chicas contra SPY", "pp", Vs("IWM", 21), "Variación de IWM menos la de SPY en 21 ruedas."),
            new("interna.gigantes", "Interna", "Gigantes contra SPY", "pp", Combine(Mean(giants.Select(g => R(g, 21))), spy21, (a, b) => a - b), "Promedio simple de 8 gigantes menos SPY en 21 ruedas. Sin los pesos del índice."),
            new("interna.sectores", "Interna", "Sectores sobre su media de 50", "de 11", breadth, "Cuántos de los 11 sectores cierran sobre su media de 50."),
            new("interna.dispersion", "Interna", "Dispersión entre sectores", "pp", dispersion, "Desvío entre las variaciones de 5 ruedas de los 11 sectores."),
            new("interna.defensivos", "Interna", "Defensivos contra cíclicos", "pp", Combine(defensive, cyclical, (a, b) => a - b), "Servicios públicos, consumo básico y salud menos tecnología, consumo discrecional e industriales, en 21 ruedas."),
        };

        string Label(int i) => input.Blind ? (i == last ? "0" : (i - last).ToString()) : spyBars[i].Date;
        double?[] Tail(double[] x, int digits = 2) => x.Skip(Math.Max(0, n - Shown)).Select(v => N(v, digits)).ToArray();
        var percentiles = metrics.ToDictionary(m => m.Id, m => RollingPercentile(m.X));
        var views = metrics.Select(m => new MetricView(m.Id, m.Family, m.Name, m.Unit, N(m.X[last], m.Digits),
            N(m.X[last] - m.X[Math.Max(0, last - 1)], m.Digits), N(m.X[last] - m.X[Math.Max(0, last - 5)], m.Digits),
            N(percentiles[m.Id][last], 0),
            double.IsFinite(m.X[last]) ? double.IsFinite(percentiles[m.Id][last]) ? null : "sin historia suficiente"
                : m.Id == "precio.volumen" && input.Partial ? "la rueda no terminó" : "falta un dato de hoy",
            m.Definition, Tail(m.X))).ToList();

        // Cambios diarios extremos a la vez: dice si hoy se movió una cosa o se movió todo.
        int extreme = 0, measured = 0;
        foreach (var m in metrics.Where(m => m.Id is not ("precio.ret1" or "precio.ret5" or "precio.ret21" or "precio.volumen" or "vol.rv10" or "vol.rv63")))
        {
            var p = RollingPercentile(Change(m.X, 1))[last];
            if (!double.IsFinite(p)) continue;
            measured++;
            if (p is <= TailLow or >= TailHigh) extreme++;
        }

        var spot = spy[last];
        return new TradeState
        {
            Mode = input.Blind ? "practice" : "live",
            Session = input.Blind ? null : spyBars[last].Date,
            GeneratedAt = input.GeneratedAt,
            MarketPhase = input.MarketPhase,
            Partial = input.Partial,
            Spot = Math.Round(spot, 2),
            Prices = spyBars.Skip(Math.Max(0, n - Shown)).Select((b, i) => new PricePoint(Label(Math.Max(0, n - Shown) + i),
                Math.Round(b.Open, 2), Math.Round(b.High, 2), Math.Round(b.Low, 2), Math.Round(b.Close, 2), Math.Round(b.Volume))).ToList(),
            Averages = new() { ["20"] = Tail(sma20), ["50"] = Tail(sma50), ["200"] = Tail(sma200) },
            Levels = Levels(spyBars, spot, sma20[last], sma50[last], sma200[last], input.Chain, input.Partial),
            Metrics = views,
            Relations = Relations(close, R, spy5, last),
            Markets = Markets(close, input.Bars, R, spy21, last, input.Blind),
            Situations = Situations(metrics.Select(m => (m.Id, m.Family, m.Name, m.Unit, m.X, percentiles[m.Id])).ToList(), spy, breadth, vix, last),
            ExtremeChanges = extreme,
            MeasuredChanges = measured,
            Term = input.Term,
            Move = input.Chain == null ? null : CompareMove(spy, last, input.Chain.Expiry),
            Volatility = TradeVolatility.Build(input.Chain?.Expiry, input.Term, vix[last], new[] { (5, Rv(5)[last]), (10, rv10[last]), (21, rv21[last]), (63, rv63[last]) }, input.Blind),
            Events = input.Events,
            Health = input.Health,
            Missing = input.Missing,
            Chain = input.Chain?.Expiry, TermSessions = input.TermSessions,
            Series = new(spyBars.Select((_, i) => Label(i)).ToArray(), spy, metrics.Select(m => new MetricSeries(m.Id, m.Family, m.Name, m.Unit, m.X, percentiles[m.Id])).ToDictionary(m => m.Id), close, R),
        };
    }

    /// <summary>Ruedas que caben en un plazo en días corridos.</summary>
    public static int SessionsIn(int dte) => Math.Max(1, (int)Math.Round(dte * 252.0 / 365));

    /// <summary>
    /// Lo que descuenta el straddle contra lo que SPY se movió en plazos iguales. <c>Independent</c> es la cantidad de períodos sin
    /// superponer: los demás comparten ruedas y no son evidencia nueva.
    /// </summary>
    public static MoveComparison? CompareMove(double[] spy, int last, ExpirySummary e)
    {
        if (e.StraddlePct is not double implied || implied <= 0) return null;
        int h = SessionsIn(e.Dte);
        var moves = Enumerable.Range(Math.Max(0, last - 756), Math.Max(0, last - Math.Max(0, last - 756) + 1)).Where(i => i - h >= 0)
            .Select(i => Math.Abs(spy[i] / spy[i - h] - 1) * 100).Where(double.IsFinite).OrderBy(x => x).ToList();
        if (moves.Count < 100) return new MoveComparison(e.Label, e.Dte, h, Math.Round(implied, 2), null, null, 0);
        return new MoveComparison(e.Label, e.Dte, h, Math.Round(implied, 2), Math.Round(moves.Count(m => m <= implied) * 100.0 / moves.Count, 0),
            Math.Round(moves[moves.Count / 2], 2), moves.Count / h);
    }

    private static List<TradeLevel> Levels(List<DailyBar> bars, double spot, double s20, double s50, double s200, TradeChain? chain, bool partial)
    {
        var levels = new List<TradeLevel>();
        void Add(string name, double? price, string kind)
        {
            if (price is double p && double.IsFinite(p) && p > 0) levels.Add(new(name, Math.Round(p, 2), Math.Round((p / spot - 1) * 100, 2), kind));
        }
        // Los extremos se miden con ruedas anteriores a la que se mira: si no, un máximo nuevo sería «la resistencia».
        var previous = bars.Take(bars.Count - 1).ToList();
        foreach (var (days, name) in new[] { (20, "20 ruedas"), (63, "63 ruedas"), (252, "1 año") })
        {
            var window = previous.TakeLast(days).ToList();
            Add($"Máximo de {name}", window.Max(b => b.High), "extremo");
            Add($"Mínimo de {name}", window.Min(b => b.Low), "extremo");
        }
        Add("Cierre anterior", previous[^1].Close, "extremo");
        Add("Media de 20", s20, "media"); Add("Media de 50", s50, "media"); Add("Media de 200", s200, "media");
        Add("Precio con más volumen (63 ruedas)", VolumeNode((partial ? previous : bars).TakeLast(63).ToList()), "volumen");
        if (chain != null)
        {
            Add("Muro de calls", chain.CallWall, "opciones"); Add("Muro de puts", chain.PutWall, "opciones"); Add("Gamma cero", chain.GammaZero, "opciones");
            if (chain.Expiry.StraddlePct is double m) { Add($"Descontado arriba ({chain.Expiry.Dte} d)", spot * (1 + m / 100), "descontado"); Add($"Descontado abajo ({chain.Expiry.Dte} d)", spot * (1 - m / 100), "descontado"); }
        }
        // El mismo precio en varias ventanas es un solo nivel: queda la más larga.
        return levels.GroupBy(l => (l.Kind, l.Price, l.Name.Split(' ')[0])).Select(g => g.Last()).OrderByDescending(l => l.Price).ToList();
    }

    /// <summary>Precio donde más volumen se repartió, distribuyendo el de cada vela por igual entre su mínimo y su máximo (aproximación con velas diarias).</summary>
    private static double? VolumeNode(List<DailyBar> bars)
    {
        var valid = bars.Where(b => b.Volume > 0 && b.High >= b.Low).ToList();
        if (valid.Count < 40) return null;
        double lo = valid.Min(b => b.Low), hi = valid.Max(b => b.High), step = (hi - lo) / 60;
        if (!(step > 0)) return null;
        var buckets = new double[60];
        foreach (var b in valid)
        {
            int a = Math.Clamp((int)((b.Low - lo) / step), 0, 59), z = Math.Clamp((int)((b.High - lo) / step), 0, 59);
            for (int k = a; k <= z; k++) buckets[k] += b.Volume / (z - a + 1);
        }
        return lo + (Array.IndexOf(buckets, buckets.Max()) + 0.5) * step;
    }

    private static List<RelationView> Relations(Dictionary<string, double[]> close, Func<string, int, double[]> total, double[] spy5, int last) =>
        TradeUniverse.All.Where(s => s.Symbol is not ("SPY" or "VIX9D" or "VIX3M") && s.Group != "gigante").Select(s =>
        {
            bool points = s.Group == "volatilidad";
            var y = points ? Change(close[s.Symbol], 5) : total(s.Symbol, 5);
            var (expected, gap) = Residual(y, spy5);
            var p = RollingPercentile(gap)[last];
            return new RelationView(s.Symbol, s.Name, s.Group, points ? "pts" : "%", N(y[last]), N(expected[last]), N(gap[last]), N(p, 0),
                !double.IsFinite(p) ? "sin dato" : p is <= TailLow or >= TailHigh ? "se separa" : p is <= 10 or >= 90 ? "se aleja" : "acompaña");
        }).ToList();

    private static List<MarketRow> Markets(Dictionary<string, double[]> close, IReadOnlyDictionary<string, List<DailyBar>> bars, Func<string, int, double[]> total, double[] spy21, int last, bool blind) =>
        TradeUniverse.All.Select(s =>
        {
            var c = close[s.Symbol];
            bool vol = s.Group == "volatilidad";
            var r21 = total(s.Symbol, 21)[last];
            return new MarketRow(s.Symbol, s.Name, s.Group, N(c[last]), N(total(s.Symbol, 1)[last]), N(total(s.Symbol, 5)[last]), N(r21),
                vol || s.Symbol == "SPY" ? null : N(r21 - spy21[last]), vol ? null : N((c[last] / Sma(c, 50)[last] - 1) * 100),
                blind ? null : bars.TryGetValue(s.Symbol, out var b) && b.Count > 0 ? b[^1].Date : null,
                c.TakeLast(63).Select(v => N(v)).ToArray());
        }).ToList();

    internal sealed record Reading(string Title, string A, string B, string Watch);

    /// <summary>Las dos lecturas que compiten cuando una medida cae en su cola (id, lado alto).</summary>
    internal static readonly Dictionary<(string, bool), Reading> Readings = new()
    {
        [("precio.ret1", true)] = new("Suba diaria fuera de lo común", "Cambió algo de fondo y el movimiento sigue.", "Es un rebote o un ajuste de posiciones que se agota.", "Si al otro día conserva la suba y con qué volumen."),
        [("precio.ret1", false)] = new("Baja diaria fuera de lo común", "Empieza un tramo de más riesgo.", "Fue un susto puntual que se compra rápido.", "Si el VIX de 9 días sigue sobre el VIX al cierre siguiente."),
        [("precio.ret5", true)] = new("Cinco ruedas muy alcistas", "Hay demanda real y continúa.", "Se adelantó y necesita descansar.", "Cuántos sectores acompañan."),
        [("precio.ret5", false)] = new("Cinco ruedas muy bajistas", "El mercado está revaluando algo.", "Venta forzada cerca de terminar.", "Si el crédito también cae o se queda quieto."),
        [("precio.ret21", true)] = new("Un mes muy alcista", "Tendencia con respaldo.", "Tendencia estirada: el precio de protegerse suele estar bajo.", "Amplitud y distancia a la media de 50."),
        [("precio.ret21", false)] = new("Un mes muy bajista", "Cambio de régimen.", "Corrección dentro de una tendencia que sigue.", "La media de 200 y la curva de volatilidad."),
        [("precio.sma50", true)] = new("Precio muy lejos de su media de 50", "Tendencia fuerte.", "Estirado: aumenta el riesgo de un retroceso.", "Si las subas nuevas vienen con menos sectores."),
        [("precio.sma50", false)] = new("Precio muy por debajo de su media de 50", "Tendencia bajista en marcha.", "Exceso de pesimismo.", "Si deja de hacer mínimos nuevos."),
        [("precio.volumen", true)] = new("Volumen fuera de lo común", "Entró un participante grande con convicción.", "Vencimiento o rebalanceo, sin opinión detrás.", "Si coincide con un vencimiento trimestral o un cambio de índice."),
        [("vol.vix", true)] = new("Volatilidad implícita muy alta", "Se paga por un riesgo que todavía no pasó.", "La protección está cara respecto de lo que termina pasando.", "Si la realizada la alcanza."),
        [("vol.vix", false)] = new("Volatilidad implícita muy baja", "Calma con fundamento.", "Se está cobrando poco por un riesgo que no desapareció.", "Eventos antes del vencimiento."),
        [("vol.rv21", true)] = new("SPY se está moviendo mucho más que en el último año", "El régimen cambió.", "Quedaron adentro uno o dos días grandes que pronto salen de la cuenta.", "La realizada de 10 ruedas."),
        [("vol.rv21", false)] = new("SPY casi no se mueve", "Calma que se sostiene.", "Compresión previa a un movimiento.", "Dispersión entre sectores: puede haber movimiento tapado."),
        [("vol.prima", true)] = new("La implícita está muy por encima de lo que se movió", "El mercado espera algo que aún no pasó.", "Se paga de más por protección.", "Qué eventos caen antes del vencimiento."),
        [("vol.prima", false)] = new("SPY se mueve más de lo que cobran sus opciones", "Las opciones están atrasadas respecto del riesgo.", "El movimiento ya pasó y la implícita descuenta calma.", "Si la realizada de 10 ruedas baja."),
        [("vol.corta", true)] = new("Se paga más por lo inmediato que por el mes", "Hay un evento o un miedo concreto para estos días.", "Pánico corto que se desinfla.", "El calendario de esta semana."),
        [("vol.corta", false)] = new("Lo inmediato está muy barato contra el mes", "Días sin novedades a la vista.", "Se subestima lo cercano por ruedas cortas o feriados.", "Feriados y primer dato importante."),
        [("vol.larga", true)] = new("Curva de volatilidad invertida", "Estrés real.", "Punto de máximo miedo.", "Si vuelve a menos de 1 en pocas ruedas."),
        [("vol.larga", false)] = new("El mes está muy barato contra el trimestre", "Calma cercana, dudas más adelante.", "El riesgo está corrido a un evento posterior.", "Qué evento cae entre 1 y 3 meses."),
        [("vol.vvix", true)] = new("Se paga mucho por opciones sobre el VIX", "Hay quien se cubre de un salto.", "Cobertura institucional de rutina.", "Si el VIX sube sin que baje SPY."),
        [("vol.vvix", false)] = new("Muy poca demanda de cobertura contra saltos", "Calma con fundamento.", "Complacencia.", "Si el VIX empieza a subir desde acá."),
        [("vol.sinprecio", true)] = new("El VIX subió más de lo que explica el precio", "Alguien compra protección antes que se note en SPY.", "Efecto de calendario: feriados o un evento que entra en la ventana.", "Si el crédito también afloja."),
        [("vol.sinprecio", false)] = new("El VIX bajó más de lo que explica el precio", "Se fue una preocupación concreta.", "Venta mecánica de volatilidad.", "Si pasó un evento en estos días."),
        [("macro.credito", true)] = new("El crédito está más firme que las acciones", "El susto de las acciones no es de fondo.", "El crédito reacciona tarde.", "Si se da vuelta en las próximas ruedas."),
        [("macro.credito", false)] = new("El crédito afloja más de lo que justifican las acciones", "Primer aviso de problemas de financiamiento.", "Movimiento de tasas, no de riesgo.", "Si los bonos largos también caen."),
        [("macro.bonos", true)] = new("Bonos largos con suba fuerte", "Se descuenta menos crecimiento.", "Alivio de inflación, bueno para acciones.", "Si suben junto con SPY o al revés."),
        [("macro.bonos", false)] = new("Bonos largos con baja fuerte", "Tasas más altas presionan las valuaciones.", "Crecimiento mejor al esperado.", "Financieras y empresas chicas."),
        [("macro.dolar", true)] = new("Dólar con suba fuerte", "Búsqueda de refugio.", "Diferencia de tasas a favor de EE. UU.", "Oro y bonos en las mismas ruedas."),
        [("macro.dolar", false)] = new("Dólar con baja fuerte", "Más apetito por riesgo.", "Desconfianza en activos de EE. UU.", "Si los bonos largos también caen."),
        [("macro.oro", true)] = new("Oro con suba fuerte", "Búsqueda de refugio.", "Reacción a tasas reales más bajas.", "Bonos y dólar."),
        [("macro.oro", false)] = new("Oro con baja fuerte", "Menos necesidad de refugio.", "Venta forzada para cubrir otras pérdidas.", "Si cae junto con SPY."),
        [("macro.petroleo", true)] = new("Petróleo con suba fuerte", "Riesgo de oferta e inflación.", "Demanda más firme.", "Tasas y sector energía."),
        [("macro.petroleo", false)] = new("Petróleo con baja fuerte", "Señal de menos demanda.", "Más oferta: alivia la inflación.", "Industriales y crédito."),
        [("macro.corr", true)] = new("Acciones y bonos se mueven juntos", "Mandan las tasas: los bonos no cubren.", "Coincidencia de pocas ruedas.", "La próxima publicación de inflación."),
        [("macro.corr", false)] = new("Acciones y bonos van muy en contra", "Manda el crecimiento: los bonos cubren.", "Refugio en un tramo de miedo.", "Si persiste al calmarse SPY."),
        [("interna.iguales", true)] = new("La empresa promedio le gana al índice", "La suba se amplía.", "Caen las gigantes y sostiene el resto.", "Gigantes contra SPY."),
        [("interna.iguales", false)] = new("El índice depende de pocas empresas", "Suba angosta y frágil.", "Liderazgo genuino de las gigantes.", "Sectores sobre su media de 50."),
        [("interna.chicas", true)] = new("Las empresas chicas lideran", "Apetito por riesgo y crecimiento interno.", "Cierre de posiciones vendidas.", "Crédito de alto riesgo."),
        [("interna.chicas", false)] = new("Las empresas chicas quedan muy atrás", "Dudas sobre crecimiento o financiamiento.", "Tasas altas, sin más.", "Bonos largos y crédito."),
        [("interna.gigantes", true)] = new("Las gigantes arrastran al índice", "Liderazgo con respaldo.", "Concentración que vuelve frágil al índice.", "Pesos iguales contra SPY."),
        [("interna.gigantes", false)] = new("Las gigantes frenan al índice", "Rotación sana.", "Se cae el sostén principal.", "Si el resto alcanza a compensar."),
        [("interna.sectores", true)] = new("Casi todos los sectores acompañan", "Tendencia amplia.", "No queda quién se sume.", "Si empiezan a caer de a uno."),
        [("interna.sectores", false)] = new("Pocos sectores acompañan", "Deterioro por debajo del índice.", "Limpieza cerca de terminar.", "Si SPY hace mínimos nuevos."),
        [("interna.dispersion", true)] = new("Los sectores se mueven muy distinto entre sí", "Rotación fuerte tapada por la calma del índice.", "Balances o noticias sectoriales puntuales.", "Si la realizada de SPY sigue baja."),
        [("interna.dispersion", false)] = new("Todos los sectores se mueven igual", "Manda un solo tema macro.", "Mercado sin interés.", "La próxima publicación importante."),
        [("interna.defensivos", true)] = new("Se prefieren sectores defensivos", "Se preparan para menos crecimiento.", "Bajan las tasas y favorecen a los que pagan dividendos.", "Bonos largos."),
        [("interna.defensivos", false)] = new("Se castigan los sectores defensivos", "Apetito por riesgo.", "Euforia en pocos sectores.", "Dispersión y gigantes."),
    };

    private static List<SituationView> Situations(List<(string Id, string Family, string Name, string Unit, double[] X, double[] P)> metrics,
        double[] spy, double[] breadth, double[] vix, int last)
    {
        var found = new List<SituationView>();
        foreach (var m in metrics)
        {
            var (active, high, since) = Track(m.P, last);
            if (!active || !Readings.TryGetValue((m.Id, high), out var r)) continue;
            // Episodios anteriores: entradas a la misma cola, separadas por su vuelta a la zona normal.
            var starts = Entries(m.P, high).Where(i => i < since).ToList();
            string value = $"{m.Name}: {Show(m.X[last], m.Unit)}.";
            double share = high ? m.P[last] : 100 - m.P[last];
            string rank = share >= 99.5 ? $"Es el valor más {(high ? "alto" : "bajo")} de un año." : $"Más {(high ? "alto" : "bajo")} que en {share:0} de cada 100 ruedas del último año.";
            found.Add(new SituationView(m.Id + (high ? ".alto" : ".bajo"), m.Family, r.Title, value + " " + rank, N(m.P[last], 0),
                since == last, last - since + 1, r.A, r.B, r.Watch, new List<string> { m.Id }, After(spy, starts, last, 21)));
        }
        // Divergencias: dos cosas que suelen ir juntas y dejaron de hacerlo.
        double high63 = Enumerable.Range(Math.Max(0, last - 63), Math.Min(63, last)).Max(i => spy[i]);
        if (spy[last] >= high63 && breadth[last] <= 5)
            found.Add(new SituationView("div.maximo-angosto", "Divergencia", "Máximo nuevo con pocos sectores",
                $"SPY está en su máximo de 63 ruedas y sólo {breadth[last]:0} de 11 sectores están sobre su media de 50.", null, true, 1,
                "La suba se angosta y pierde sostén.", "Las que lideran alcanzan para seguir.", "Pesos iguales contra SPY.",
                new List<string> { "interna.sectores", "interna.iguales" }, null));
        double spyMove = (spy[last] / spy[last - 5] - 1) * 100, vixMove = vix[last] - vix[last - 5];
        if (spyMove >= 1 && vixMove >= 1)
            found.Add(new SituationView("div.suben-juntos", "Divergencia", "SPY y el VIX suben juntos",
                $"En 5 ruedas SPY subió {spyMove:0.0} % y el VIX {vixMove:0.0} puntos. Lo habitual es que vayan al revés.", null, true, 1,
                "Se compra protección pese a la suba.", "Persecución de la suba con calls.", "La asimetría entre puts y calls.",
                new List<string> { "vol.vix", "precio.ret5" }, null));
        // Primero lo nuevo, después lo más extremo.
        return found.OrderByDescending(s => s.New).ThenByDescending(s => s.Percentile is double p ? Math.Abs(p - 50) : 50).ToList();
    }

    /// <summary>¿Está en una cola? Entra al cruzar 2,5 / 97,5 y sale recién al volver a 20–80, para no prender y apagar en el borde.</summary>
    internal static (bool Active, bool High, int Since) Track(double[] p, int last)
    {
        bool active = false, high = false; int since = -1;
        for (int i = 0; i <= last; i++)
        {
            if (!double.IsFinite(p[i])) { if (i == last) active = false; continue; }
            if (active && (high ? p[i] < RearmHigh : p[i] > RearmLow)) active = false;
            if (p[i] >= TailHigh && !(active && high)) { active = true; high = true; since = i; }
            else if (p[i] <= TailLow && !(active && !high)) { active = true; high = false; since = i; }
        }
        return (active, high, since);
    }

    private static IEnumerable<int> Entries(double[] p, bool high)
    {
        bool active = false;
        for (int i = 0; i < p.Length; i++)
        {
            if (!double.IsFinite(p[i])) continue;
            if (active && (high ? p[i] < RearmHigh : p[i] > RearmLow)) active = false;
            if (!active && (high ? p[i] >= TailHigh : p[i] <= TailLow)) { active = true; yield return i; }
        }
    }

    /// <summary>Qué hizo SPY después de los episodios anteriores. Con menos de 3 no se resume: sería una anécdota.</summary>
    private static AfterStats? After(double[] spy, List<int> starts, int last, int sessions)
    {
        var r = starts.Where(i => i + sessions <= last).Select(i => (spy[i + sessions] / spy[i] - 1) * 100).Where(double.IsFinite).OrderBy(x => x).ToList();
        if (r.Count < 3) return new AfterStats(r.Count, sessions, null, null, null, null);
        return new AfterStats(r.Count, sessions, N(r[r.Count / 2], 1), N(r[0], 1), N(r[^1], 1), N(r.Count(x => x > 0) * 100.0 / r.Count, 0));
    }

    internal static string Show(double v, string unit)
    {
        var es = System.Globalization.CultureInfo.GetCultureInfo("es-AR");
        string number = v.ToString(unit is "de 11" ? "0" : "0.00", es).Replace("-", "−");
        return unit switch { "" => number, "x" => number, _ => $"{number} {unit}" };
    }
}
