using DataFeed.Application.App.Runtime;
using DataFeed.Application.App.Runtime.Contracts;

namespace DataFeed.Application.App.Trade;

/// <summary>Una ejecución de una pata, como la informó el bróker. <c>Commission</c> llega después: null hasta entonces. <c>ReplacedBy</c>: el bróker la corrigió con otra.</summary>
public record PaperFill(string ExecId, string Occ, string Side, double Price, double Quantity, DateTime? ExecutedAt = null, double? Commission = null, string? Currency = null, string? ReplacedBy = null);

/// <summary>Lo que cotizaba una pata. <c>QuotedAt</c> es la hora de la cotización según el proveedor; null: no la informó. No es una ejecución.</summary>
public record PaperQuote(string Side, string Type, double Strike, double? Bid, double? Ask, double? Iv, double? Delta, double? Gamma, double? Theta, double? Vega, double? BidSize, double? AskSize, DateTime? QuotedAt);

/// <summary>Una orden ejecutada: lo cotizado al enviarla, el límite pedido y lo que ejecutó el bróker por pata. Son cosas distintas y se guardan aparte.</summary>
public record PaperExecution(string Ref, DateTime SentAt, double LimitCredit)
{
    public List<PaperQuote> Quoted { get; init; } = new();
    public List<PaperFill> Fills { get; init; } = new();
}

/// <summary>Los costos de una operación. <c>Final</c>: los dos los informó el bróker; si no, lo que falta es el supuesto declarado.</summary>
public record PaperCostView(double EntryUsd, bool EntryReal, double ExitUsd, bool ExitReal)
{
    public double TotalUsd => Math.Round(EntryUsd + ExitUsd, 2);
    public bool Final => EntryReal && ExitReal;
    /// <summary>El bróker todavía debe la comisión de una orden suya. Un cierre cargado a mano no la espera: su costo queda estimado.</summary>
    public bool Awaiting { get; init; }
}

/// <summary>Una foto de las patas en un momento de la operación. Sólo datos observados: lo que el proveedor no informó queda en null.</summary>
public record PaperEvidence(DateTime At, string Moment, string? PositionId, string? OrderRef, string Structure, string Expiration, double? Spot, DateTime? ReadAt, double? NetAtMarket, double? Mid, string? Reason, List<PaperQuote> Legs);

/// <summary>
/// El resultado se vuelve a calcular siempre desde las ejecuciones: nunca se resta sobre un neto anterior. Así una comisión que llega tarde, repetida o
/// fuera de orden cuenta una sola vez.
/// </summary>
public static class PaperExecutions
{
    /// <summary>Suma lo nuevo por identificador de ejecución. Un null tardío no borra una comisión que ya había llegado.</summary>
    public static List<PaperFill> Merge(IEnumerable<PaperFill> was, IEnumerable<PaperFill> now)
    {
        var all = new Dictionary<string, PaperFill>();
        foreach (var f in was.Concat(now))
            all[f.ExecId] = all.TryGetValue(f.ExecId, out var old) ? f with { Commission = f.Commission ?? old.Commission, Currency = f.Currency ?? old.Currency, ReplacedBy = f.ReplacedBy ?? old.ReplacedBy } : f;
        return all.Values.OrderBy(f => f.ExecId, StringComparer.Ordinal).ToList();
    }

    public static List<PaperFill> Valid(PaperExecution e) { var ids = e.Fills.Select(f => f.ExecId).ToHashSet(); return e.Fills.Where(f => f.ReplacedBy == null || !ids.Contains(f.ReplacedBy)).ToList(); }

    /// <summary>Tipo y strike de una pata en el código OCC del bróker.</summary>
    private static (string Type, double Strike)? Leg(string occ) =>
        occ.Length >= 9 && occ[^9] is 'P' or 'C' && int.TryParse(occ[^8..], out var k) ? (occ[^9] == 'P' ? "PUT" : "CALL", k / 1000.0) : null;

    private static bool Whole(PaperExecution e, IReadOnlyList<ShadowLeg> legs)
    {
        var by = Valid(e).GroupBy(f => Leg(f.Occ)).ToDictionary(g => g.Key ?? default, g => g.Sum(f => f.Quantity));
        return by.Count == legs.Count && legs.All(l => by.TryGetValue((l.Type, l.Strike), out var q) && Math.Abs(q - (l.Quantity ?? 1)) < 1e-9);
    }

    /// <summary>La comisión de la orden, sólo si están todas las patas con la suya y en dólares. Se suma sin redondear.</summary>
    public static double? Fee(PaperExecution? e, IReadOnlyList<ShadowLeg> legs) =>
        e != null && Whole(e, legs) && Valid(e) is var rows && rows.All(f => f.Commission is double c && double.IsFinite(c) && f.Currency == "USD") ? rows.Sum(f => f.Commission!.Value) : null;

    public static PaperCostView Costs(PaperPosition p)
    {
        double each = ShadowFillSimulator.OrderCost(p.Position, TradeStructures.Terms);
        double? entry = Fee(p.Entry, p.Position.Legs), exit = Fee(p.Exit, p.Position.Legs);
        bool expired = p.Position.ExitReason == ShadowFillSimulator.ExpirationReason;   // sin orden de salida no hay comisión de salida
        return new(entry ?? each, entry != null, expired ? 0 : exit ?? each, expired || exit != null) { Awaiting = p.Broker != SimulatedBroker.Id && (p.Entry != null && entry == null || p.Exit != null && exit == null) };
    }

    /// <summary>Resultado neto a un valor de cierre, con la comisión real de lo que ya se conoce y el supuesto para lo que falta.</summary>
    public static double Net(PaperPosition p, double closeValue)
    {
        var c = Costs(p);
        return Math.Round((p.Position.EntryCredit - closeValue) * 100 - c.EntryUsd - c.ExitUsd, 2);
    }

    /// <summary>Precio ejecutado por pata (promedio si fue en partes); null si el bróker no lo informó. No se reparte el total del combo.</summary>
    public static double? Price(PaperExecution? e, ShadowLeg l)
    {
        if (e == null) return null;
        var rows = Valid(e).Where(f => Leg(f.Occ) == (l.Type, l.Strike)).ToList(); double q = rows.Sum(f => f.Quantity);
        return q > 0 ? Math.Round(rows.Sum(f => f.Price * f.Quantity) / q, 4) : null;
    }

    /// <summary>Lo cobrado por la estructura según las patas ejecutadas (al cerrar, lo pagado); null si falta alguna.</summary>
    private static double? Combo(PaperExecution? e, IReadOnlyList<ShadowLeg> legs) => e != null && Whole(e, legs) ? Math.Round(legs.Sum(l => (l.Side == "SELL" ? 1 : -1) * (Price(e, l) ?? 0) * (l.Quantity ?? 1)), 4) : null;

    /// <summary>
    /// Pone al día las patas y el resultado con lo que ya informó el bróker. No toca un resultado cargado por el trader ni uno que no se conoce.
    /// </summary>
    public static PaperPosition Apply(PaperPosition p)
    {
        var x = p.Position with { Legs = p.Position.Legs.Select(l => l with { EntryPrice = Price(p.Entry, l) ?? l.EntryPrice, ExitPrice = Price(p.Exit, l) ?? l.ExitPrice }).ToList() };
        // Con todas las patas informadas, el precio del combo es su suma: si IBKR corrige una ejecución, el resultado la sigue.
        x = x with { EntryCredit = Combo(p.Entry, x.Legs) ?? x.EntryCredit, ExitDebit = x.ExitDebit is null ? null : Combo(p.Exit, x.Legs) ?? x.ExitDebit };
        if (x.Status == "CLOSED" && x.RealizedPnl != null && x.ExitDebit is double debit && p.ResultNote == null && p.Broker != SimulatedBroker.Id) x = x with { RealizedPnl = Net(p with { Position = x }, debit) };
        return p with { Position = x };
    }

    /// <summary>La orden cuya comisión todavía no llegó; null si no falta ninguna o ya no se puede pedir (IBKR la informa en el día).</summary>
    public static PaperExecution? Missing(PaperPosition p, DateTime now)
    {
        if (p.Broker == SimulatedBroker.Id || p.ResultNote != null) return null;
        return new[] { p.Exit, p.Entry }.FirstOrDefault(e => e != null && now - e.SentAt < TimeSpan.FromHours(20) && Fee(e, p.Position.Legs) == null);
    }

    /// <summary>Hora real de la ejecución: la última pata. Sin ese dato, cuándo lo supo GaleCore.</summary>
    public static DateTime At(PaperExecution e, DateTime seen) => Valid(e).Select(f => f.ExecutedAt).Max() is DateTime t && t <= seen ? DateTime.SpecifyKind(t.ToUniversalTime(), DateTimeKind.Utc) : seen;

    public static List<PaperQuote> Quotes(IEnumerable<(string Side, string Type, double Strike)> legs, IReadOnlyList<OptionRow> rows) => legs.Select(l =>
    {
        string type = l.Type.StartsWith('P') ? "P" : "C"; var r = rows.FirstOrDefault(r => r.Type == type && r.Strike == l.Strike);
        return new PaperQuote(l.Side, type == "P" ? "PUT" : "CALL", l.Strike, r?.Bid, r?.Ask, r?.Iv, r?.Delta, r?.Gamma, r?.Theta, r?.Vega, r?.BidSize, r?.AskSize, r?.QuotedAt);
    }).ToList();

    public static List<PaperQuote> Quotes(StructureView v) => v.Legs.Select(l => new PaperQuote(l.Side, l.Type, l.Strike, l.Bid, l.Ask, null, l.Delta, null, null, null, null, null, null)).ToList();
}

/// <summary>Cuándo toca salir por tiempo. Manda la primera fecha entre la que eligió el trader y los 21 días al vencimiento.</summary>
public record PaperExitPlan(string? Chosen, string RuleDate, string Effective)
{
    /// <summary>La fecha que manda la eligió el trader; false: son los 21 días.</summary>
    public bool ByTrader => Chosen != null && string.CompareOrdinal(Chosen, RuleDate) <= 0;

    public static PaperExitPlan For(string expiration, string? chosen)
    {
        string rule = DateOnly.ParseExact(expiration, "yyyy-MM-dd", System.Globalization.CultureInfo.InvariantCulture).AddDays(-PaperLimits.ExitDte).ToString("yyyy-MM-dd");
        return new(chosen, rule, chosen != null && string.CompareOrdinal(chosen, rule) < 0 ? chosen : rule);
    }

    /// <summary>Días al vencimiento en la fecha que manda.</summary>
    public int Dte(string expiration) => DateOnly.Parse(expiration, System.Globalization.CultureInfo.InvariantCulture).DayNumber - DateOnly.Parse(Effective, System.Globalization.CultureInfo.InvariantCulture).DayNumber;
    public string Why => ByTrader ? "la fecha que elegiste" : $"{PaperLimits.ExitDte} días al vencimiento";
}
