using DataFeed.Application.App.Runtime;
using DataFeed.Application.App.Runtime.Contracts;
using DataFeed.Application.Functions;

namespace DataFeed.Application.App.Trade;

public static class TradeChainMath
{
    /// <summary>
    /// Lo que dice un vencimiento: IV y straddle en el strike más cercano al precio, y cuánto más se paga por la put y la call de
    /// delta 25. Sólo con cotizaciones utilizables; el volumen y el OI suman lo que el proveedor informó.
    /// </summary>
    public static ExpirySummary Summarize(string label, int dte, double spot, IReadOnlyList<OptionRow> rows)
    {
        var atm = rows.GroupBy(r => r.Strike).Where(g => g.Any(r => r.Type == "C" && r.Quoted) && g.Any(r => r.Type == "P" && r.Quoted))
            .OrderBy(g => Math.Abs(g.Key - spot)).FirstOrDefault();
        double? iv = null, straddle = null;
        if (atm != null && Math.Abs(atm.Key / spot - 1) < 0.02)
        {
            var call = atm.First(r => r.Type == "C"); var put = atm.First(r => r.Type == "P");
            straddle = call.Mid + put.Mid;
            var ivs = new[] { call.Iv, put.Iv }.Where(v => v is > 0).Select(v => v!.Value).ToList();
            if (ivs.Count > 0) iv = ivs.Average() * 100;
        }
        double? Iv25(string type)
        {
            var near = rows.Where(r => r.Type == type && r.Iv is > 0 && r.Delta is double d && Math.Abs(Math.Abs(d) - 0.25) <= 0.05)
                .OrderBy(r => Math.Abs(Math.Abs(r.Delta!.Value) - 0.25)).FirstOrDefault();
            return near == null ? null : near.Iv * 100;
        }
        double? Total(string type, Func<OptionRow, double?> f)
        {
            var v = rows.Where(r => r.Type == type).Select(f).Where(x => x.HasValue).ToList();
            return v.Count == 0 ? null : v.Sum();
        }
        var p25 = Iv25("P"); var c25 = Iv25("C");
        double? R(double? v, int d = 2) => v is double x ? Math.Round(x, d) : null;
        return new ExpirySummary(label, dte, atm?.Key, R(iv), R(straddle), R(straddle / spot * 100), R(p25), R(c25), R(p25 - iv), R(c25 - iv),
            Total("P", r => r.Volume), Total("C", r => r.Volume), Total("P", r => r.OpenInterest), Total("C", r => r.OpenInterest));
    }
}

public record StructureLeg(string Side, string Type, double Strike);

public record PayoffPoint(double Price, double AtExpiry, double? Today);

/// <summary>Una estructura con su cuenta completa por un contrato. Los precios son por acción; los importes, en USD.</summary>
public record StructureView
{
    public string Structure { get; init; } = "";
    public string Expiration { get; init; } = "";
    public int Dte { get; init; }
    public List<CandidateLeg> Legs { get; init; } = new();
    /// <summary>Lo que se cobra (+) o paga (−): vendiendo al bid y comprando al ask, o al límite que eligió el trader. El riesgo y los resultados salen de acá.</summary>
    public double Credit { get; init; }
    public double MidCredit { get; init; }
    /// <summary>Al bid y al ask de esa lectura, aunque se haya elegido otro límite. Null: guardada por una versión anterior.</summary>
    public double? NaturalCredit { get; init; }
    /// <summary><c>Credit</c> lo eligió el trader. false: es el natural.</summary>
    public bool LimitChosen { get; init; }
    /// <summary>Cuándo se leyó, y la hora de la punta más vieja según el proveedor.</summary>
    public DateTime? ReadAt { get; init; }
    public DateTime? QuotedAt { get; init; }
    /// <summary>Lo que costaría ejecutarla. Sólo en las respuestas de análisis en vivo.</summary>
    public PaperCost? Cost { get; init; }
    public double MaxLoss { get; init; }
    /// <summary>null: la ganancia no tiene tope.</summary>
    public double? MaxGain { get; init; }
    /// <summary>Entrada y salida, declarado: no es la tarifa exacta de la cuenta.</summary>
    public double Costs { get; init; }
    public List<double> Breakevens { get; init; } = new();
    public StructureGreeks? Greeks { get; init; }
    public List<PayoffPoint> Payoff { get; init; } = new();
    public string? Problem { get; init; }
}

/// <summary>
/// Cuenta de una estructura con las primitivas del runtime (<see cref="OptionPayoff"/> para el riesgo y <see cref="ShadowFillSimulator"/>
/// para el precio de ejecución): la usan el tablero, la práctica y el ciclo en paper, así los tres miden igual.
/// </summary>
public static class TradeStructures
{
    public static readonly ExecutionTerms Terms = new() { Fill = ExecutionTerms.Natural, PerContractUsd = 0.65, CostsDeclared = true };

    /// <summary>Elige las patas de una estructura conocida: la vendida (o comprada, en débito) por delta y la otra a <paramref name="width"/> puntos.</summary>
    public static (List<StructureLeg>? Legs, string? Problem) Pick(string structure, IReadOnlyList<OptionRow> rows, double delta, double width)
    {
        OptionRow? ByDelta(string type, double target) => rows.Where(r => r.Type == type && r.Quoted && r.Delta is double d && Math.Abs(Math.Abs(d) - target) <= 0.05)
            .OrderBy(r => Math.Abs(Math.Abs(r.Delta!.Value) - target)).FirstOrDefault();
        bool Has(string type, double strike) => rows.Any(r => r.Type == type && r.Quoted && r.Strike == strike);
        (List<StructureLeg>?, string?) Side(string type, string first, double target)
        {
            var a = ByDelta(type, target);
            if (a == null) return (null, $"no hay una {(type == "P" ? "put" : "call")} cotizada cerca de delta {target:0.00}");
            double other = type == "P" ? a.Strike - width : a.Strike + width;
            if (!Has(type, other)) return (null, $"no cotiza el strike {other:0.##} que cierra el riesgo");
            return (new() { new(first, type, a.Strike), new(first == "SELL" ? "BUY" : "SELL", type, other) }, null);
        }
        switch (structure)
        {
            case "put_credit_spread": return Side("P", "SELL", delta);
            case "call_credit_spread": return Side("C", "SELL", delta);
            case "call_debit_spread": return Side("C", "BUY", delta);
            case "put_debit_spread": return Side("P", "BUY", delta);
            case "iron_condor":
                var (p, pe) = Side("P", "SELL", delta); var (c, ce) = Side("C", "SELL", delta);
                return p == null || c == null ? (null, pe ?? ce) : (p.Concat(c).ToList(), null);
            default: return (null, $"estructura desconocida: {structure}");
        }
    }

    /// <param name="limit">El límite elegido, en signo de crédito: riesgo, ganancia, equilibrios y curva se calculan con él. Null: el natural.</param>
    public static StructureView Evaluate(string structure, string expiration, int dte, double spot, IReadOnlyList<OptionRow> rows, IReadOnlyList<StructureLeg> legs, double? limit = null)
    {
        StructureView Bad(string why) => new() { Structure = structure, Expiration = expiration, Dte = dte, Problem = why };
        if (legs.Count is 0 or > 4) return Bad("la estructura tiene que tener de 1 a 4 patas");
        if (legs.Any(l => l.Side is not ("BUY" or "SELL") || l.Type is not ("P" or "C"))) return Bad("pata inválida");
        if (legs.Select(l => (l.Type, l.Strike)).Distinct().Count() != legs.Count) return Bad("dos patas en el mismo strike");
        var priced = new List<(CandidateLeg Leg, OptionRow Row, int Sign)>();
        foreach (var l in legs)
        {
            var row = rows.FirstOrDefault(r => r.Type == l.Type && r.Strike == l.Strike);
            if (row is not { Quoted: true }) return Bad($"sin cotización utilizable en {l.Strike:0.##} {(l.Type == "P" ? "put" : "call")}");
            priced.Add((new CandidateLeg { Side = l.Side, Type = l.Type == "P" ? "PUT" : "CALL", Strike = l.Strike, Expiration = expiration,
                OccSymbol = row.Occ, StreamerSymbol = row.Streamer, Delta = row.Delta, Bid = row.Bid, Ask = row.Ask, Quantity = 1 }, row, l.Side == "BUY" ? 1 : -1));
        }
        double natural = Math.Round(-priced.Sum(p => p.Sign * ShadowFillSimulator.EntryPrice(p.Leg, Terms)!.Value), 4), credit = limit ?? natural;
        double mid = Math.Round(-priced.Sum(p => p.Sign * p.Row.Mid!.Value), 4);
        var tuple = priced.Select(p => (p.Leg.Side, p.Leg.Type, p.Leg.Strike)).ToList();
        var (min, max) = OptionPayoff.DebitRange(tuple);
        if (!double.IsFinite(max)) return Bad("la pérdida máxima no tiene límite");
        double loss = (max - credit) * 100, gain = double.IsFinite(min) ? (credit - min) * 100 : double.PositiveInfinity;
        double costs = 2 * Terms.PerContractUsd * legs.Count;

        double lo = spot * 0.85, hi = spot * 1.15;
        double At(double s) => (credit - OptionPayoff.Debit(tuple, s)) * 100;
        var points = Enumerable.Range(0, 121).Select(i => lo + (hi - lo) * i / 120).Concat(legs.Select(l => l.Strike)).Distinct().OrderBy(x => x).ToList();
        var breakevens = new List<double>();
        for (int i = 1; i < points.Count; i++)
        {
            double a = At(points[i - 1]), b = At(points[i]);
            if (a == 0) breakevens.Add(points[i - 1]);
            else if (a * b < 0) breakevens.Add(points[i - 1] + (points[i] - points[i - 1]) * a / (a - b));
        }
        bool hasIv = priced.All(p => p.Row.Iv is > 0);
        double Model(double s) => priced.Sum(p => p.Sign * BlackScholes.Price(p.Row.Type == "C", s, p.Row.Iv!.Value, p.Row.Strike, dte, 0));
        double model0 = hasIv ? Model(spot) : 0;
        StructureGreeks? greeks = null;
        if (hasIv)
        {
            double d = 0, g = 0, t = 0, v = 0;
            foreach (var p in priced)
            {
                var x = p.Row.Type == "C" ? BlackScholes.CallGreeks(spot, p.Row.Iv!.Value, p.Row.Strike, dte, 0) : BlackScholes.PutGreeks(spot, p.Row.Iv!.Value, p.Row.Strike, dte, 0);
                d += p.Sign * x.Delta; g += p.Sign * x.Gamma; t += p.Sign * x.Theta; v += p.Sign * x.Vega;
            }
            greeks = new StructureGreeks(Math.Round(d * 100, 2), Math.Round(g * 100, 4), Math.Round(t * 100 / 365, 2), Math.Round(v, 2));
        }
        return new StructureView
        {
            Structure = structure, Expiration = expiration, Dte = dte, Legs = priced.Select(p => p.Leg).ToList(),
            Credit = credit, MidCredit = mid, NaturalCredit = natural, LimitChosen = limit != null, MaxLoss = Math.Round(loss, 2), MaxGain = double.IsFinite(gain) ? Math.Round(gain, 2) : null,
            Costs = Math.Round(costs, 2), Breakevens = breakevens.Select(b => Math.Round(b, 2)).Distinct().ToList(), Greeks = greeks,
            Payoff = points.Select(s => new PayoffPoint(Math.Round(s, 2), Math.Round(At(s), 2),
                hasIv ? Math.Round((Model(s) - model0) * 100, 2) : null)).ToList(),
        };
    }

    /// <summary>Lo que cuesta cerrar ahora (débito por acción) recomprando al ask y vendiendo al bid; null si falta una punta.</summary>
    public static double? CloseDebit(IEnumerable<ShadowLeg> legs, IReadOnlyList<OptionRow> rows)
    {
        double sum = 0;
        foreach (var l in legs)
        {
            var row = rows.FirstOrDefault(r => r.Strike == l.Strike && r.Type == (l.Type == "PUT" ? "P" : "C"));
            if (row is not { Quoted: true }) return null;
            bool buying = l.Side == "SELL";
            sum += (buying ? 1 : -1) * ShadowFillSimulator.LegPrice(row.Bid!.Value, row.Ask!.Value, buying, Terms, 4);
        }
        return Math.Round(sum, 4);
    }

    /// <summary>El punto medio de cerrar ahora (débito por acción), para medir cuánto se cede; null si falta una punta.</summary>
    public static double? CloseMid(IEnumerable<ShadowLeg> legs, IReadOnlyList<OptionRow> rows)
    {
        double sum = 0;
        foreach (var l in legs)
        {
            if (rows.FirstOrDefault(r => r.Strike == l.Strike && r.Type == (l.Type == "PUT" ? "P" : "C"))?.Mid is not double mid) return null;
            sum += l.Side == "SELL" ? mid : -mid;
        }
        return Math.Round(sum, 4);
    }

    public static ShadowPosition Open(StructureView s, DateTime now, string instanceId) => ShadowFillSimulator.Fill(new TradeCandidate
    {
        CandidateId = Guid.NewGuid().ToString(), InstanceId = instanceId, Symbol = TradeUniverse.Spy, Structure = s.Structure, Legs = s.Legs,
        Credit = s.Credit, MaxRisk = Math.Round(s.MaxLoss + s.Costs, 2), Width = s.Legs.Max(l => l.Strike) - s.Legs.Min(l => l.Strike), Dte = s.Dte, CreatedAt = now,
    }, now, Terms);
}
