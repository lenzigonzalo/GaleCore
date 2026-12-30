namespace DataFeed.Application.App.Trade;

/// <summary>Un cambio concreto: qué se cierra de cada pata y qué se abre, con las cotizaciones de lo que se abre. Kind: reducir, mover_pata o rotar.</summary>
public record ReviewChangeOrder(string Id, string Kind, string Name, IReadOnlyList<(int Leg, double Quantity)> Close, IReadOnlyList<(ReviewLeg Leg, ReviewQuote? Quote)> Open);

/// <summary>
/// Una alternativa con su costo y lo que queda después. <c>CostUsd</c>: puntas y comisiones de hacerla ahora. <c>RealizedUsd</c>: resultado que queda fijo al hacerla, sólo al cerrar todo.
/// Los tramos de SPY son a la salida planificada de hoy, contra cerrar todo ahora.
/// </summary>
public record AlternativeView
{
    public string Id { get; init; } = "";
    public string Kind { get; init; } = "";
    public string Name { get; init; } = "";
    public double? CostUsd { get; init; }
    /// <summary>Lo que entra (+) o sale (−) hoy por hacerla, sin comisiones.</summary>
    public double? CashNowUsd { get; init; }
    public double? RealizedUsd { get; init; }
    public ReviewBound? Best { get; init; }
    public ReviewBound? Worst { get; init; }
    public ReviewGreeks? Greeks { get; init; }
    /// <summary>Con qué SPY termina mejor que cerrar ahora, con la volatilidad de hoy.</summary>
    public List<PriceRange> BeatsClosing { get; init; } = new();
    /// <summary>Lo mismo si la volatilidad sube cinco puntos.</summary>
    public List<PriceRange> BeatsClosingIfVolUp { get; init; } = new();
    /// <summary>Con qué SPY termina mejor que no tocar nada. Vacío en «mantener» y «cerrar».</summary>
    public List<PriceRange> BeatsHolding { get; init; } = new();
    public List<string> Notes { get; init; } = new();
    public string? Missing { get; init; }
}

/// <summary>Mantener, cerrar, reducir, mover una pata o rotar, con las mismas cuentas (WS-0157). No recomienda, no ordena por conveniencia y no prepara órdenes.</summary>
public static class PositionReviewAlternatives
{
    public const string Hold = "mantener", Close = "cerrar", Reduce = "reducir", Move = "mover_pata", Roll = "rotar";

    /// <summary>Por contrato: lo que cobró el bróker al entrar o, si no se conoce, el supuesto declarado.</summary>
    public static double FeePerContract(ReviewPosition p) => p.Entry is { FeeReal: true, FeeUsd: double f } && p.Legs.Where(l => !l.IsStock).Sum(l => l.Quantity) is > 0 and var n ? f / n : TradeStructures.Terms.PerContractUsd;

    /// <summary>Sacar una de cada N partes iguales. Null si las cantidades no se pueden dividir sin romper la estructura.</summary>
    public static ReviewChangeOrder? ReduceOne(ReviewPosition p)
    {
        if (p.Legs.Count == 0 || p.Legs.Any(l => l.Quantity != Math.Floor(l.Quantity) || l.Quantity < 1)) return null;
        int g = p.Legs.Select(l => (int)l.Quantity).Aggregate((a, b) => { while (b != 0) (a, b) = (b, a % b); return a; });
        return g < 2 ? null : new(Reduce, Reduce, $"Reducir de {g} a {g - 1}", p.Legs.Select((l, i) => (i, l.Quantity / g)).ToList(), Array.Empty<(ReviewLeg, ReviewQuote?)>());
    }

    public static ReviewChangeOrder MoveLeg(ReviewPosition p, int leg, double strike, ReviewQuote? quote) => new($"{Move}_{leg}_{strike:0.##}", Move, $"Mover {p.Legs[leg].Name} a {strike:0.##}", new[] { (leg, p.Legs[leg].Quantity) }, new[] { (p.Legs[leg] with { Strike = strike }, quote) });

    /// <summary>Las mismas patas de opciones, todas a otro vencimiento; <paramref name="quotes"/> en su orden.</summary>
    public static ReviewChangeOrder RollTo(ReviewPosition p, string expiration, IReadOnlyList<ReviewQuote?> quotes)
    {
        var options = p.Legs.Select((l, i) => (l, i)).Where(x => !x.l.IsStock).ToList();
        return new($"{Roll}_{expiration}", Roll, $"Rotar a {expiration}", options.Select(x => (x.i, x.l.Quantity)).ToList(), options.Select((x, n) => (x.l with { Expiration = expiration }, n < quotes.Count ? quotes[n] : null)).ToList());
    }

    public static List<AlternativeView> Build(ReviewPosition p, ReviewSnapshot? now, ReviewDates dates, DateTime at, IReadOnlyList<ReviewChangeOrder> changes)
    {
        AlternativeView No(string id, string kind, string name, string why) => new() { Id = id, Kind = kind, Name = name, Missing = why };
        var missing = new List<string>(); var s = ReviewPricing.Read(p.Legs, now, missing); double? close = PositionReview.CloseNow(p, now);
        if (s == null || close is not double c)
        {
            string why = "Sin precios completos no se comparan alternativas: " + string.Join("; ", missing.DefaultIfEmpty("falta lo cobrado o pagado al entrar"));
            return new[] { (Hold, "Mantener"), (Close, "Cerrar todo") }.Select(x => No(x.Item1, x.Item1, x.Item2, why)).Concat(changes.Select(x => No(x.Id, x.Kind, x.Name, why))).ToList();
        }
        var horizon = PositionReview.Horizon(dates, at); var hold = new PositionOutcomes.Model(p, now!, s, null); double Net(PositionOutcomes.Model m, double spot, double shift) => m.Gross(spot, horizon, shift, PositionOutcomes.Strike) - m.Fees;
        List<PriceRange> Beats(PositionOutcomes.Model m, double shift) => PositionOutcomes.Ranges(x => Net(m, x, shift) - c, s.Spot);
        AlternativeView After(string id, string kind, string name, ReviewPosition q, ReviewSnapshot photo, PositionOutcomes.Model m, double cost, double? cash, List<string> notes)
        {
            var (best, worst) = PositionReview.Bounds(q.Legs, q.Entry.CashUsd, q.Entry.FeeUsd ?? 0, q.AssumedExitFeeUsd, c);
            return new() { Id = id, Kind = kind, Name = name, CostUsd = Math.Round(cost, 2), CashNowUsd = cash is double x ? Math.Round(x, 2) : null, Best = best, Worst = worst, Greeks = ReviewPricing.Greeks(q.Legs, ReviewPricing.Read(q.Legs, photo, new())!),
                BeatsClosing = Beats(m, 0), BeatsClosingIfVolUp = Beats(m, 0.05), BeatsHolding = kind == Hold ? new() : PositionOutcomes.Ranges(x => Net(m, x, 0) - Net(hold, x, 0), s.Spot), Notes = notes };
        }
        double each = FeePerContract(p);
        var list = new List<AlternativeView>
        {
            After(Hold, Hold, "Mantener", p, now!, hold, 0, 0, new() { "No hacer nada no cuesta hoy, pero deja abierto todo el riesgo que queda.", "La salida se paga después, a la horquilla de ese momento." }),
            new() { Id = Close, Kind = Close, Name = "Cerrar todo", CostUsd = Math.Round(ReviewPricing.Cross(p.Legs, now!) + p.AssumedExitFeeUsd, 2), CashNowUsd = Math.Round(ReviewPricing.CloseCash(p.Legs, now!), 2), RealizedUsd = Math.Round(c, 2), Greeks = new(0, 0, 0, 0, 0),
                BeatsHolding = PositionOutcomes.Ranges(x => c - Net(hold, x, 0), s.Spot), Notes = new() { "Deja fijo el resultado y termina la exposición." } },
        };
        if (changes.All(x => x.Kind != Reduce)) list.Add(No(Reduce, Reduce, "Reducir", "Las cantidades no se pueden dividir sin romper la estructura."));
        foreach (var x in changes)
        {
            if (Problem(p, x, now!, at) is { } bad) { list.Add(No(x.Id, x.Kind, x.Name, bad)); continue; }
            var (q, photo, cost, cash) = Apply(p, x, now!, each); var gaps = new List<string>();
            if (q.Legs.Count == 0 || ReviewPricing.Read(q.Legs, photo, gaps) is not { } after) { list.Add(No(x.Id, x.Kind, x.Name, q.Legs.Count == 0 ? "No deja nada abierto: es cerrar." : string.Join("; ", gaps))); continue; }
            var notes = new List<string>();
            if (x.Kind != Reduce) notes.Add("Paper no la opera hoy: serían dos órdenes, con riesgo entre una y otra.");
            if (x.Kind == Roll) notes.Add(cash >= 0 ? "Que entre dinero no la hace gratis: paga dos veces las puntas y las comisiones, y agrega plazo y riesgo nuevos. El resultado de lo que se cierra no desaparece." : "Se paga por agregar plazo, además de las puntas y las comisiones de las dos órdenes. El resultado de lo que se cierra no desaparece.");
            if (x.Kind == Roll) notes.Add("La comparación es a la salida planificada de hoy: después de esa fecha la posición rotada seguiría abierta.");
            // Informa el límite vigente; no lo aplica.
            if (p.Rules.Methodology == ReviewRules.Paper.Methodology && PositionReview.Bounds(q.Legs, q.Entry.CashUsd, 0, 0, null).Worst is var w && (w.Limit != "numero" || w.TotalUsd < -PaperLimits.MaxLossUsd)) notes.Add($"Deja una pérdida máxima {(w.TotalUsd is double u ? $"de {-u:0} USD" : "sin número fijo")}: el límite vigente de Paper es {PaperLimits.MaxLossUsd:0} USD por operación.");
            list.Add(After(x.Id, x.Kind, x.Name, q, photo, new PositionOutcomes.Model(q, photo, after, null), cost, cash, notes));
        }
        if (now != null && !PositionReview.Current(now)) foreach (var x in list.Where(x => x.Missing == null)) x.Notes.Insert(0, PositionReview.OldNote(now!));
        return list;
    }

    private static string? Problem(ReviewPosition p, ReviewChangeOrder x, ReviewSnapshot now, DateTime at)
    {
        if (x.Close.Any(c => c.Leg < 0 || c.Leg >= p.Legs.Count || c.Quantity <= 0 || c.Quantity > p.Legs[c.Leg].Quantity)) return "Cierra más de lo que hay, o una pata que no existe.";
        foreach (var (l, q) in x.Open)
        {
            if (!l.IsStock && (ReviewPricing.Day(l.Expiration) is not DateOnly e || ReviewPricing.CloseOf(e) <= at)) return $"{l.Name}: el vencimiento no sirve.";
            if (!l.IsStock && q is not { Usable: true }) return $"{l.Name}: sin compra y venta utilizables.";
            if (p.Legs.Where((o, i) => x.Close.All(c => c.Leg != i)).Any(o => o.Type == l.Type && o.Strike == l.Strike && o.Expiration == l.Expiration)) return $"{l.Name}: ya hay una pata ahí.";
        }
        return null;
    }

    /// <summary>La posición resultante, con todo lo cobrado, pagado y gastado desde el principio: así su resultado se compara con el de no tocar nada.</summary>
    internal static (ReviewPosition After, ReviewSnapshot Photo, double Cost, double Cash) Apply(ReviewPosition p, ReviewChangeOrder x, ReviewSnapshot now, double feePerContract)
    {
        double cash = 0, cross = 0, contracts = 0; var legs = new List<ReviewLeg>(); var quotes = new List<ReviewQuote?>();
        void Trade(ReviewLeg l, ReviewQuote? q, bool buy)
        {
            double bid = q is { Usable: true } ? q.Bid!.Value : now.Spot!.Value, ask = q is { Usable: true } ? q.Ask!.Value : now.Spot!.Value, units = Math.Abs(l.Units);
            cash += buy ? -units * ask : units * bid; cross += units * (ask - bid) / 2; if (!l.IsStock) contracts += l.Quantity;
        }
        for (int i = 0; i < p.Legs.Count; i++)
        {
            double off = x.Close.Where(c => c.Leg == i).Sum(c => c.Quantity); var l = p.Legs[i];
            if (off > 0) Trade(l with { Quantity = off }, now.Quotes[i], l.Side == "SELL");
            if (l.Quantity - off > 1e-9) { legs.Add(l with { Quantity = l.Quantity - off }); quotes.Add(now.Quotes[i]); }
        }
        foreach (var (l, q) in x.Open) { Trade(l, q, l.Side == "BUY"); legs.Add(l); quotes.Add(q); }
        double fee = contracts * feePerContract;
        return (p with { Legs = legs, Entry = p.Entry with { CashUsd = p.Entry.CashUsd + cash, FeeUsd = (p.Entry.FeeUsd ?? 0) + fee }, AssumedExitFeeUsd = legs.Where(l => !l.IsStock).Sum(l => l.Quantity) * feePerContract }, now with { Quotes = quotes }, cross + fee, cash);
    }
}
