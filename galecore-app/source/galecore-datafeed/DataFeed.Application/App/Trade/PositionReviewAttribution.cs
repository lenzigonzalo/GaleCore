namespace DataFeed.Application.App.Trade;

/// <summary>Una causa del resultado en USD. <c>LowUsd/HighUsd</c>: entre qué valores se mueve según el orden en que se cambie cada cosa; null si no depende del orden.</summary>
public record AttributionPart(string Id, string Name, double Usd, double? LowUsd, double? HighUsd, string Reads);

public record AttributionView
{
    /// <summary>completa, parcial (falta una de las dos fotos) o sin_atribuir.</summary>
    public string State { get; init; } = "sin_atribuir";
    /// <summary>false: la posición sigue abierta y el resultado es el de cerrarla ahora.</summary>
    public bool Closed { get; init; }
    /// <summary>false: alguna comisión es el supuesto declarado.</summary>
    public bool Final { get; init; }
    public double? GrossUsd { get; init; }
    public double FeesUsd { get; init; }
    public double? NetUsd { get; init; }
    public List<AttributionPart> Parts { get; init; } = new();
    /// <summary>Lo que no cierra entre las causas y el neto: redondeo a centavos.</summary>
    public double? ResidualUsd { get; init; }
    /// <summary>Parte del resultado bruto que los datos guardados no permiten repartir.</summary>
    public double? UnattributedUsd { get; init; }
    /// <summary>Tramos medidos: con fotos intermedias se reparte uno por uno y se suma.</summary>
    public int Segments { get; init; }
    /// <summary>El precio medio pudo estar en cualquier lugar de la horquilla: hasta esto pueden correrse, entre sí, las causas de mercado y las de ejecución.</summary>
    public double? QuoteUncertaintyUsd { get; init; }
    public List<string> CannotConclude { get; init; } = new();
    public List<string> Assumptions { get; init; } = new();
}

/// <summary>
/// Reparte el resultado entre SPY, tiempo, volatilidad, ejecución y comisiones (WS-0157). Revalúa la posición completa con cada cosa cambiada y promedia los 120 órdenes
/// posibles (valor de Shapley): cambiarlas en una sola secuencia da un reparto distinto según cuál va primero. Las dos puntas calzan con el precio medio observado, así
/// que la suma da el neto al centavo; lo que el modelo no explica no desaparece: queda en «forma de la curva».
/// </summary>
public static class PositionReviewAttribution
{
    private const int Spot = 0, Time = 1, Level = 2, Shape = 3, Carry = 4, Factors = 5;
    private static readonly int[][] Orders = Permute(Enumerable.Range(0, Factors).ToArray()).ToArray();
    /// <summary>Con más distancia entre la foto y la ejecución, lo que se movió el mercado en el medio se confunde con ejecución.</summary>
    private const double MaxPhotoGapSeconds = 120;

    public static AttributionView Build(ReviewPosition p, ReviewSnapshot? now)
    {
        bool closed = p.Exit != null; var end = closed ? p.ExitPhoto : now; double entryFee = p.Entry.FeeUsd ?? 0, exitFee = closed ? p.Exit!.FeeUsd ?? p.AssumedExitFeeUsd : p.AssumedExitFeeUsd;
        double? exitCash = closed ? p.Exit!.CashUsd : PositionReview.Quoted(p, now) ? ReviewPricing.CloseCash(p.Legs, now!) : null, gross = p.Entry.CashUsd + exitCash;
        double fees = entryFee + exitFee; var cannot = new List<string>(); var notes = new List<string>(); var parts = new List<AttributionPart>();
        void Part(string id, string name, double usd, string reads, double? lo = null, double? hi = null) => parts.Add(new(id, name, R(usd), lo is double a ? R(a) : null, hi is double b ? R(b) : null, reads));

        var gapA = new List<string>(); var gapB = new List<string>(); var a = ReviewPricing.Read(p.Legs, p.EntryPhoto, gapA, notes); var b = ReviewPricing.Read(p.Legs, end, gapB, notes);
        bool hasA = p.Entry.CashUsd != null && PositionReview.Quoted(p, p.EntryPhoto), hasB = exitCash != null && PositionReview.Quoted(p, end);
        double? costIn = hasA ? p.Entry.CashUsd!.Value + ReviewPricing.MidValue(p.Legs, p.EntryPhoto!) : null, costOut = hasB ? exitCash!.Value - ReviewPricing.MidValue(p.Legs, end!) : null;
        Lag(p.Entry.At, p.EntryPhoto, "entrada"); if (closed) Lag(p.Exit!.At, p.ExitPhoto, "salida");
        void Lag(DateTime? at, ReviewSnapshot? photo, string which) { if (at is DateTime t && photo != null && Math.Abs((t - photo.At).TotalSeconds) is var s && s > MaxPhotoGapSeconds) notes.Add($"La foto de {which} está a {s / 60:0} minutos de la ejecución: lo que se movió el mercado en el medio figura como ejecución."); }

        if (!closed && now != null && !PositionReview.Current(now)) notes.Add(PositionReview.OldNote(now));

        int segments = 0;
        if (gross != null && a != null && b != null && costIn != null && costOut != null)
        {
            var states = new List<ReviewState> { a }; int skipped = 0;
            foreach (var x in p.Path.Where(x => x.At > a.At && x.At < b.At).OrderBy(x => x.At)) if (ReviewPricing.Read(p.Legs, x, new()) is { } mid) states.Add(mid); else skipped++;
            states.Add(b); segments = states.Count - 1; if (skipped > 0) notes.Add($"{skipped} fotos intermedias incompletas no se usaron.");
            var sum = new double[Factors]; var lo = new double[Factors]; var hi = new double[Factors]; double direction = 0;
            for (int i = 1; i < states.Count; i++)
            {
                var (mean, low, high) = Split(p.Legs, states[i - 1], states[i]);
                for (int k = 0; k < Factors; k++) { sum[k] += mean[k]; lo[k] += low[k]; hi[k] += high[k]; }
                direction += Delta(p.Legs, states[i - 1]) * (states[i].Spot - states[i - 1].Spot);
            }
            Part("direccion", "Dirección", direction, "La exposición a SPY al empezar cada tramo, por lo que SPY se movió.");
            Part("curvatura", "Curvatura (gamma)", sum[Spot] - direction, "El resto del efecto de SPY: la exposición cambia mientras el precio se mueve y pasa el tiempo.", lo[Spot] - direction, hi[Spot] - direction);
            Part("tiempo", "Tiempo", sum[Time], "El paso de los días con SPY y volatilidad quietos.", lo[Time], hi[Time]);
            Part("volatilidad", "Volatilidad, nivel", sum[Level], "El cambio promedio de volatilidad de las patas. Una parte acompaña al propio movimiento de SPY.", lo[Level], hi[Level]);
            Part("curva", "Volatilidad, forma de la curva", sum[Shape], "Lo que cada pata se apartó de ese promedio. Incluye el ruido de las cotizaciones y lo que el modelo no explica.", lo[Shape], hi[Shape]);
            Part("financiacion", "Financiación y dividendo implícitos", sum[Carry], "El cambio del forward contra SPY.", lo[Carry], hi[Carry]);
        }
        else if (gross != null)
        {
            var why = gapA.Select(x => "Entrada, " + x).Concat(gapB.Select(x => (closed ? "Salida, " : "Ahora, ") + x)).ToList();
            cannot.Add("No se puede decir cuánto del resultado se debe a SPY, a la volatilidad o al paso del tiempo."); cannot.AddRange(why);
        }
        if (costIn is double ci) Part("ejecucion_entrada", "Ejecución al entrar", ci, "Lo ejecutado contra el precio medio de la foto."); else cannot.Add("No se puede decir cuánto se cedió al entrar: faltan las puntas de ese momento.");
        if (costOut is double co) Part("ejecucion_salida", closed ? "Ejecución al salir" : "Cruzar las puntas para salir ahora", co, closed ? "Lo ejecutado contra el precio medio de la foto." : "Todavía no ocurrió: es lo que costaría."); else cannot.Add(closed ? "No se puede decir cuánto se cedió al salir: faltan las puntas de ese momento." : "No hay precios vigentes para valuar la salida.");
        Part("comisiones", "Comisiones", -fees, p.Entry.FeeReal && (closed && p.Exit!.FeeReal) ? "Las que informó el bróker." : "Incluye un supuesto hasta que el bróker las informe todas.");
        if (p.Legs.Any(l => l.IsStock)) notes.Add("Los dividendos cobrados por las acciones no están incluidos.");
        double? declared = closed && gross == null ? p.DeclaredNetUsd : null;
        if (declared != null) cannot.Insert(0, "El resultado neto lo cargó el trader: sin precio de cierre no se puede repartir por causa.");
        double? net = gross is double g ? R(g - fees) : declared is double d ? R(d) : null; bool full = segments > 0; double attributed = R(parts.Sum(x => x.Usd));
        if (full) notes.Add("Promedio de los 120 órdenes de cálculo. El rango de cada causa muestra cuánto cambia con el orden.");
        return new()
        {
            State = net == null || parts.Count == 1 ? "sin_atribuir" : full ? "completa" : "parcial", Closed = closed, Final = closed && (declared != null || p.Entry.FeeReal && p.Exit!.FeeReal),
            GrossUsd = gross is double z ? R(z) : null, FeesUsd = R(fees), NetUsd = net, Parts = parts, ResidualUsd = full ? R(net!.Value - attributed) : null, UnattributedUsd = !full && net is double n ? R(n - attributed) : null, Segments = segments,
            QuoteUncertaintyUsd = hasA && hasB ? R(ReviewPricing.Cross(p.Legs, p.EntryPhoto!) + ReviewPricing.Cross(p.Legs, end!)) : null, CannotConclude = cannot, Assumptions = notes.Distinct().ToList(),
        };
    }

    private static double Delta(IReadOnlyList<ReviewLeg> legs, ReviewState s) { double h = s.Spot * 0.0005; return (ReviewPricing.Value(legs, s with { Spot = s.Spot + h }) - ReviewPricing.Value(legs, s with { Spot = s.Spot - h })) / (2 * h); }

    /// <summary>Contribución media, mínima y máxima de cada causa entre dos estados, sobre todos los órdenes.</summary>
    internal static (double[] Mean, double[] Low, double[] High) Split(IReadOnlyList<ReviewLeg> legs, ReviewState a, ReviewState b)
    {
        int n = legs.Count; var to = b.Iv.ToArray(); var carry = b.Carry.ToArray();
        // Una pata que ya venció no tiene volatilidad: su cambio es de SPY y del tiempo.
        for (int i = 0; i < n; i++) if (legs[i].IsStock || ReviewPricing.Years(legs[i], b.At) <= 0) { to[i] = a.Iv[i]; carry[i] = a.Carry[i]; }
        var weight = legs.Select((l, i) => l.IsStock ? 0 : Math.Abs(l.Units) * Math.Abs(ReviewPricing.Unit(l, a.Spot, a.At, a.Iv[i] + 0.005, a.Carry[i]) - ReviewPricing.Unit(l, a.Spot, a.At, a.Iv[i] - 0.005, a.Carry[i]))).ToArray();
        double total = weight.Sum(), level = total > 0 ? weight.Select((w, i) => w * (to[i] - a.Iv[i])).Sum() / total : 0;
        var v = new double[1 << Factors];
        for (int m = 0; m < v.Length; m++)
        {
            bool On(int k) => (m >> k & 1) == 1;
            v[m] = ReviewPricing.Value(legs, new(On(Time) ? b.At : a.At, On(Spot) ? b.Spot : a.Spot, a.Iv.Select((x, i) => x + (On(Level) ? level : 0) + (On(Shape) ? to[i] - x - level : 0)).ToArray(), On(Carry) ? carry : a.Carry));
        }
        var mean = new double[Factors]; var low = Enumerable.Repeat(double.MaxValue, Factors).ToArray(); var high = Enumerable.Repeat(double.MinValue, Factors).ToArray();
        foreach (var order in Orders)
        {
            int m = 0;
            foreach (int k in order) { double d = v[m | 1 << k] - v[m]; m |= 1 << k; mean[k] += d / Orders.Length; low[k] = Math.Min(low[k], d); high[k] = Math.Max(high[k], d); }
        }
        return (mean, low, high);
    }

    private static IEnumerable<int[]> Permute(int[] x) => x.Length <= 1 ? new[] { x } : x.SelectMany((v, i) => Permute(x.Where((_, j) => j != i).ToArray()).Select(r => r.Prepend(v).ToArray()));
    /// <summary>A centavos. El «+ 0» evita el −0.</summary>
    private static double R(double v) => Math.Round(v, 2) + 0;
}
