using System.Globalization;

namespace DataFeed.Application.App.Trade;

/// <summary>Una combinación por un contrato, con las cuentas baratas: lo que alcanza para descartar sin valuar.</summary>
internal sealed class SearchCandidate(string structure, ReviewLeg[] legs, OptionRow?[] rows)
{
    public string Structure { get; } = structure;
    public ReviewLeg[] Legs { get; } = legs;
    public OptionRow?[] Rows { get; } = rows;
    /// <summary>Por acción, en signo de crédito: vendiendo a la compra y comprando a la venta, y a precio medio.</summary>
    public double Natural, Mid;
    /// <summary>Con las comisiones de entrar y salir. Null: hay dos vencimientos y no lo fija el contrato. Infinito: vende un call que ninguna compra cubre.</summary>
    public double? Loss, Gain;
    /// <summary>Lo que se puede perder, también con dos vencimientos: cada venta contra la compra que la cubre.</summary>
    public double AtStake;
    public int Contracts = 1;
    public double? Gap;
    /// <summary>Por todos los contratos, en el orden de los casos.</summary>
    public double[] Net = Array.Empty<double>();

    public string First => Legs.Min(l => l.Expiration)!;
    public bool OneExpiration => Legs.All(l => l.Expiration == Legs[0].Expiration);
    public double Fees => SearchBuild.FeePerSide(Legs.Length);
    /// <summary>La misma cuenta que <see cref="PaperCosts.Estimate"/> al límite natural: cruzar al entrar, cruzar al salir y las dos comisiones.</summary>
    public double RoundTrip => Math.Round((Mid - Natural) * 200 + 2 * Fees, 2);
    public string Name => $"{Structure} {string.Join(" / ", Legs.Select(l => $"{(l.Side == "BUY" ? "+" : "−")}{l.Strike:0.##}{(l.Type == "PUT" ? "P" : "C")}"))} {string.Join(" y ", Legs.Select(l => l.Expiration).Distinct())}";

    public void Price()
    {
        double n = 0, m = 0;
        for (int i = 0; i < Legs.Length; i++) { bool buy = Legs[i].Side == "BUY"; var r = Rows[i]!; n += buy ? -r.Ask!.Value : r.Bid!.Value; m += (buy ? -1 : 1) * r.Mid!.Value; }
        (Natural, Mid) = (Math.Round(n, 4), Math.Round(m, 4));
        if (!OneExpiration)
        {
            var (worst2, naked) = Uncovered(); AtStake = Math.Round((worst2 - Natural) * 100 + 2 * Fees, 2); if (naked) Loss = AtStake;
            return;
        }
        double slope = 0, worst = double.MaxValue, best = double.MinValue;
        foreach (var l in Legs) if (l.Type == "CALL") slope += l.Side == "BUY" ? 1 : -1;
        for (int k = -1; k < Legs.Length; k++)
        {
            double s = k < 0 ? 0 : Legs[k].Strike!.Value, v = 0;
            foreach (var l in Legs) v += (l.Side == "BUY" ? 1 : -1) * Math.Max(0, l.Type == "CALL" ? s - l.Strike!.Value : l.Strike!.Value - s);
            worst = Math.Min(worst, v); best = Math.Max(best, v);
        }
        Loss = slope < 0 ? double.PositiveInfinity : Math.Round(-(Natural + worst) * 100 + 2 * Fees, 2);
        Gain = slope > 0 ? double.PositiveInfinity : Math.Round((Natural + best) * 100 - Fees, 2);
        AtStake = Loss.Value;
    }

    /// <summary>
    /// Con varios vencimientos, lo peor de cada venta por acción: a la compra del mismo tipo que venza igual o después le queda al menos su valor de ejercicio. Sin esa compra la venta queda sola:
    /// un call pierde sin tope y un put, su strike entero.
    /// </summary>
    private (double Usd, bool Naked) Uncovered()
    {
        var buys = Legs.Where(l => l.Side == "BUY").ToList(); double sum = 0; bool naked = false;
        foreach (var v in Legs.Where(l => l.Side == "SELL").OrderByDescending(l => l.Expiration, StringComparer.Ordinal))
        {
            double Gap(ReviewLeg b) => Math.Max(0, v.Type == "CALL" ? b.Strike!.Value - v.Strike!.Value : v.Strike!.Value - b.Strike!.Value);
            if (buys.Where(b => b.Type == v.Type && string.CompareOrdinal(b.Expiration, v.Expiration) >= 0).MinBy(Gap) is { } cover) { buys.Remove(cover); sum += Gap(cover); }
            else { naked = true; sum += v.Type == "CALL" ? double.PositiveInfinity : v.Strike!.Value; }
        }
        return (sum, naked);
    }
}

/// <summary>
/// Todas las combinaciones de la cadena vigente para una intención (WS-0157). Recorre strikes y vencimientos; no parte de una estructura elegida. Cada venta tiene su compra.
/// </summary>
internal static class SearchBuild
{
    public const string PutCredit = "put_credit_spread", CallCredit = "call_credit_spread", PutDebit = "put_debit_spread", CallDebit = "call_debit_spread", Condor = "iron_condor", Fly = "iron_butterfly",
        Inverse = PracticePlan.Inverse, Put = "long_put", Call = "long_call", Straddle = "long_straddle", Strangle = "long_strangle", CallCalendar = "call_calendar", PutCalendar = "put_calendar";

    public static readonly IReadOnlyDictionary<string, string[]> Shapes = new Dictionary<string, string[]>
    {
        ["alcista"] = new[] { CallDebit, PutCredit, Call }, ["bajista"] = new[] { PutDebit, CallCredit, Put }, ["rango"] = new[] { Condor, Fly, CallCalendar, PutCalendar },
        ["movimiento"] = new[] { Straddle, Strangle, Inverse }, ["volatilidad_sube"] = new[] { Straddle, Strangle, Inverse, CallCalendar, PutCalendar }, ["volatilidad_baja"] = new[] { Condor, Fly, PutCredit, CallCredit },
        ["valor_relativo"] = new[] { PutCredit, CallCredit, PutDebit, CallDebit, CallCalendar, PutCalendar }, ["cobertura"] = new[] { Put, PutDebit },
        [""] = new[] { CallDebit, PutCredit, Call, PutDebit, CallCredit, Put, Condor, Fly, Straddle, Strangle, Inverse, CallCalendar, PutCalendar },
    };
    public const string NotLooked = "No se miraron ventas sin cobertura, proporciones distintas de uno a uno, mariposas de un solo tipo ni diagonales.";
    /// <summary>Alas de hasta este ancho en las de cuatro patas: más anchas no entran en el límite vigente y sólo agregan casos.</summary>
    public const double MaxWing = 25;
    /// <summary>Hasta cuántos desvíos del precio se miran strikes: más lejos la prima no paga la comisión.</summary>
    public const double Reach = 2.5;

    public static double FeePerSide(int legs) => Math.Round(TradeStructures.Terms.PerContractUsd * legs + TradeStructures.Terms.PerOrderUsd, 2);

    /// <summary>Los strikes de un vencimiento que se recorren. <paramref name="deviation"/>: un desvío al vencimiento, en USD.</summary>
    internal sealed class Board(TradeChain chain, double deviation)
    {
        public string Expiration => chain.Expiry.Label;
        public Dictionary<double, OptionRow> P { get; } = Side(chain, "P", deviation);
        public Dictionary<double, OptionRow> C { get; } = Side(chain, "C", deviation);
        public double[] Strikes { get; } = chain.Rows.Where(r => Math.Abs(r.Strike - chain.Spot) <= Reach * deviation).Select(r => r.Strike).Distinct().OrderBy(k => k).ToArray();
        private static Dictionary<double, OptionRow> Side(TradeChain c, string type, double d) => c.Rows.Where(r => r.Type == type && Math.Abs(r.Strike - c.Spot) <= Reach * d).GroupBy(r => r.Strike).ToDictionary(g => g.Key, g => g.First());
    }

    public static IEnumerable<SearchCandidate> All(string intent, IReadOnlyList<Board> boards, double spot)
    {
        var shapes = Shapes[intent];
        foreach (var b in boards)
        {
            SearchCandidate Make(string s, params (string Side, string Type, double K)[] legs) => Of(s, legs.Select(l => (l.Side, l.Type, l.K, b)).ToArray());
            double[] ks = b.Strikes, low = ks.Where(k => k <= spot).ToArray(), high = ks.Where(k => k > spot).ToArray(); double center = ks.Length == 0 ? 0 : ks.MinBy(k => Math.Abs(k - spot));
            foreach (var shape in shapes) switch (shape)
            {
                case PutCredit: for (int i = 0; i < ks.Length; i++) for (int j = 0; j < i; j++) yield return Make(shape, ("SELL", "PUT", ks[i]), ("BUY", "PUT", ks[j])); break;
                case PutDebit: for (int i = 0; i < ks.Length; i++) for (int j = 0; j < i; j++) yield return Make(shape, ("BUY", "PUT", ks[i]), ("SELL", "PUT", ks[j])); break;
                case CallCredit: for (int i = 0; i < ks.Length; i++) for (int j = i + 1; j < ks.Length; j++) yield return Make(shape, ("SELL", "CALL", ks[i]), ("BUY", "CALL", ks[j])); break;
                case CallDebit: for (int i = 0; i < ks.Length; i++) for (int j = i + 1; j < ks.Length; j++) yield return Make(shape, ("BUY", "CALL", ks[i]), ("SELL", "CALL", ks[j])); break;
                case Put: foreach (var k in ks) yield return Make(shape, ("BUY", "PUT", k)); break;
                case Call: foreach (var k in ks) yield return Make(shape, ("BUY", "CALL", k)); break;
                case Straddle: foreach (var k in ks) yield return Make(shape, ("BUY", "PUT", k), ("BUY", "CALL", k)); break;
                case Strangle: foreach (var p in low) foreach (var c in high) yield return Make(shape, ("BUY", "PUT", p), ("BUY", "CALL", c)); break;
                case Condor or Inverse:
                    var (inner, outer) = shape == Condor ? ("SELL", "BUY") : ("BUY", "SELL");
                    foreach (var p in low) foreach (var c in high) foreach (var w in Wings(ks, p, c)) yield return Make(shape, (inner, "PUT", p), (outer, "PUT", p - w), (inner, "CALL", c), (outer, "CALL", c + w));
                    break;
                case Fly: foreach (var k in ks) foreach (var w in Wings(ks, k, k)) yield return Make(shape, ("SELL", "PUT", k), ("BUY", "PUT", k - w), ("SELL", "CALL", k), ("BUY", "CALL", k + w)); break;
                case CallCalendar or PutCalendar:
                    string type = shape == CallCalendar ? "CALL" : "PUT";
                    foreach (var far in boards.Where(x => string.CompareOrdinal(x.Expiration, b.Expiration) > 0))
                        foreach (var k in ks.Intersect(far.Strikes)) yield return Of(shape, ("SELL", type, k, b), ("BUY", type, k, far));
                    break;
            }
        }
    }

    /// <summary>Anchos iguales de los dos lados que existen en la lista de strikes.</summary>
    private static IEnumerable<double> Wings(double[] ks, double put, double call)
    {
        for (int j = Array.BinarySearch(ks, call) + 1; j < ks.Length && ks[j] - call <= MaxWing; j++) if (Array.BinarySearch(ks, put - (ks[j] - call)) >= 0) yield return ks[j] - call;
    }

    private static SearchCandidate Of(string shape, params (string Side, string Type, double K, Board B)[] legs) =>
        new(shape, legs.Select(l => new ReviewLeg(l.Side, 1, 100, l.Type, l.K, l.B.Expiration)).ToArray(), legs.Select(l => (l.Type == "PUT" ? l.B.P : l.B.C).GetValueOrDefault(l.K)).ToArray());

    /// <summary>El nombre de una estructura propia; vacío si no es ninguna de las que se conocen.</summary>
    public static string NameOf(IReadOnlyList<ReviewLeg> legs)
    {
        var p = legs.Where(l => l.Type == "PUT").OrderBy(l => l.Strike).ToList(); var c = legs.Where(l => l.Type == "CALL").OrderBy(l => l.Strike).ToList();
        if (legs.Count == 2 && legs.Select(l => l.Expiration).Distinct().Count() == 2 && legs[0].Type == legs[1].Type && legs[0].Strike == legs[1].Strike && legs.MinBy(l => l.Expiration, StringComparer.Ordinal)!.Side == "SELL" && legs.Any(l => l.Side == "BUY")) return c.Count > 0 ? CallCalendar : PutCalendar;
        if (legs.Select(l => l.Expiration).Distinct().Count() > 1) return "";
        return (p.Count, c.Count) switch
        {
            (1, 0) when p[0].Side == "BUY" => Put, (0, 1) when c[0].Side == "BUY" => Call,
            (2, 0) when p[0].Side != p[1].Side => p[1].Side == "SELL" ? PutCredit : PutDebit, (0, 2) when c[0].Side != c[1].Side => c[0].Side == "SELL" ? CallCredit : CallDebit,
            (1, 1) when p[0].Side == "BUY" && c[0].Side == "BUY" => p[0].Strike == c[0].Strike ? Straddle : Strangle,
            (2, 2) when p[1].Side == "SELL" && c[0].Side == "SELL" && p[0].Side == "BUY" && c[1].Side == "BUY" => p[1].Strike == c[0].Strike ? Fly : Condor,
            (2, 2) when p[1].Side == "BUY" && c[0].Side == "BUY" && p[0].Side == "SELL" && c[1].Side == "SELL" => Inverse, _ => "",
        };
    }

    /// <summary>La pata más lejana del dinero de cada lado: la que se mueve para ensanchar o achicar. Vacío si no hay ancho.</summary>
    public static List<int> Outer(IReadOnlyList<ReviewLeg> legs)
    {
        var r = new List<int>(); if (legs.Select(l => l.Expiration).Distinct().Count() > 1) return r;
        foreach (var type in new[] { "PUT", "CALL" })
        {
            var own = legs.Select((l, i) => (l, i)).Where(x => x.l.Type == type).ToList();
            if (own.Count == 2) r.Add(type == "PUT" ? own.MinBy(x => x.l.Strike).i : own.MaxBy(x => x.l.Strike).i);
        }
        return r;
    }

    public static string Usd(double v) => v.ToString("0", CultureInfo.InvariantCulture);
}
