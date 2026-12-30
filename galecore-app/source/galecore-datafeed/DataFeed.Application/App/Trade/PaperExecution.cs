using DataFeed.Application.App.Runtime;
using DataFeed.Application.App.Runtime.Contracts;

namespace DataFeed.Application.App.Trade;

/// <summary>Una ejecución de una pata, como la informó el bróker. <c>Commission</c> llega después: null hasta entonces. <c>ReplacedBy</c>: el bróker la corrigió con otra.</summary>
public record PaperFill(string ExecId, string Occ, string Side, double Price, double Quantity, DateTime? ExecutedAt = null, double? Commission = null, string? Currency = null, string? ReplacedBy = null);

/// <summary>Lo que cotizaba una pata. <c>QuotedAt</c> es la hora de la cotización según el proveedor o, con <c>ByReceipt</c>, la hora en que llegó a GaleCore; null: ninguna. No es una ejecución.</summary>
/// <summary>Una pata y lo que cotizaba. El vencimiento, la cantidad y el multiplicador son de cada pata. Acciones: <c>Type</c> STOCK, sin strike ni vencimiento.</summary>
public record PaperQuote(string Side, string Type, double? Strike, double? Bid, double? Ask, double? Iv, double? Delta, double? Gamma, double? Theta, double? Vega, double? BidSize, double? AskSize, DateTime? QuotedAt)
{
    public bool ByReceipt { get; init; }
    public string? Occ { get; init; }
    public string? Expiration { get; init; }
    public double Quantity { get; init; } = 1;
    public double Multiplier { get; init; } = 100;
}

/// <summary>Una orden ejecutada: lo cotizado al enviarla, el límite pedido y lo que ejecutó el bróker por pata. Son cosas distintas y se guardan aparte.</summary>
public record PaperExecution(string Ref, DateTime SentAt, double LimitCredit)
{
    public List<PaperQuote> Quoted { get; init; } = new();
    public List<PaperFill> Fills { get; init; } = new();
    /// <summary>El repaso final, después del cierre de la rueda: IBKR ya no la va a corregir. Null: todavía no se hizo.</summary>
    public DateTime? ReviewedAt { get; init; }
}

/// <summary>Los costos de una operación. <c>Final</c>: los dos los informó el bróker; si no, lo que falta es el supuesto declarado.</summary>
public record PaperCostView(double EntryUsd, bool EntryReal, double ExitUsd, bool ExitReal)
{
    public double TotalUsd => Math.Round(EntryUsd + ExitUsd, 2);
    public bool Final => EntryReal && ExitReal;
    /// <summary>El bróker todavía debe la comisión de una orden suya. Un cierre cargado a mano no la espera: su costo queda estimado.</summary>
    public bool Awaiting { get; init; }
}

/// <summary>Cómo quedó una foto. State: completa, parcial, sin_lectura. <c>Missing</c>: qué falta y por qué. <c>OldestQuoteSeconds</c>: antigüedad de la punta más vieja al leer.</summary>
public record PaperQuality(string State, List<string> Missing, double? OldestQuoteSeconds);

/// <summary>Lo que ejecutó el bróker, para el registro. <c>Net</c> y <c>Limit</c> en signo de crédito. <c>SeenAt</c>: cuándo lo supo GaleCore.</summary>
public record PaperExecuted(double? Net, double Limit, DateTime SentAt, DateTime? ExecutedAt, DateTime SeenAt, double? FeeUsd, bool Final, List<PaperFill> Fills);

/// <summary>
/// Un renglón de <c>evidence.jsonl</c>: una foto de las patas en un momento de la operación, o su ejecución. Sólo datos observados: lo que falta queda en
/// null y con motivo. <c>NetAtMarket</c>, <c>Mid</c> y <c>Limit</c> van en signo de crédito: + cobra, − paga, al abrir y al cerrar. <c>Pairs</c>: el otro
/// tipo (call o put) del mismo strike. Las patas llevan el lado de la posición abierta.
/// </summary>
public record PaperEvidence(DateTime At, string Moment, string? PositionId, string? OrderRef, string Structure, string Expiration, double? Spot, DateTime? ReadAt, double? NetAtMarket, double? Mid, string? Reason, List<PaperQuote> Legs)
{
    public int V { get; init; }
    public string? TicketId { get; init; }
    public string? Kind { get; init; }
    public string? Broker { get; init; }
    public string? Actor { get; init; }
    public int? Dte { get; init; }
    public double? Limit { get; init; }
    /// <summary>El límite lo eligió el trader; false: es el natural del momento en que se preparó.</summary>
    public bool? LimitChosen { get; init; }
    public double? Pnl { get; init; }
    public SpotQuote? Spy { get; init; }
    public string? Source { get; init; }
    public PaperQuality? Quality { get; init; }
    public List<PaperQuote> Pairs { get; init; } = new();
    public PaperExecuted? Execution { get; init; }
    public PaperOutcome? Outcome { get; init; }
    public PaperDates? Dates { get; init; }
    public PaperSignals? Signals { get; init; }
    public PaperLinks? Links { get; init; }
}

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
        // Con todas las patas informadas, el precio del combo es su suma: si IBKR corrige una ejecución, el resultado y el riesgo la siguen. Y una entrada
        // que se había estimado deja de serlo.
        double? paid = Combo(p.Entry, x.Legs), left = Combo(p.Exit, x.Legs); double credit = paid ?? x.EntryCredit;
        x = x with { EntryCredit = credit, MaxRisk = Math.Round(x.MaxRisk + (x.EntryCredit - credit) * 100, 2), ExitDebit = x.ExitDebit is null ? null : left ?? x.ExitDebit };
        if (paid != null && p.EstimatedEntry != null) p = p with { EstimatedEntry = null };
        // Se cerró sin precio informado y después llegaron las cuatro patas: ya se sabe a cuánto.
        if (x.Status == "CLOSED" && x.RealizedPnl == null && x.ExitDebit == null && left is double known && p.EstimatedEntry == null && p.ResultNote == null && p.Broker != SimulatedBroker.Id) x = x with { ExitDebit = known, RealizedPnl = 0 };
        if (x.Status == "CLOSED" && x.RealizedPnl != null && x.ExitDebit is double debit && p.ResultNote == null && p.Broker != SimulatedBroker.Id) x = x with { RealizedPnl = Net(p with { Position = x }, debit) };
        return p with { Position = x };
    }

    /// <summary>La orden cuya comisión todavía no llegó; null si no falta ninguna o ya no se puede pedir (IBKR la informa en el día).</summary>
    public static PaperExecution? Missing(PaperPosition p, DateTime now)
    {
        if (p.Broker == SimulatedBroker.Id || p.ResultNote != null) return null;
        return new[] { p.Exit, p.Entry }.FirstOrDefault(e => e != null && now - e.SentAt < TimeSpan.FromHours(20) && Fee(e, p.Position.Legs) == null);
    }

    /// <summary>
    /// Las órdenes de IBKR que faltan repasar: una vez, un cuarto de hora después de que cierre la rueda en que se enviaron. Ahí se ve una corrección que
    /// llegó cuando ya no se preguntaba, o una comisión que quedó en el puente con la API apagada. A los cinco días se deja de intentar.
    /// </summary>
    public static IEnumerable<(PaperExecution Order, DateTime Due)> ToReview(PaperPosition p, DateTime now)
    {
        if (p.Broker == SimulatedBroker.Id || p.ResultNote != null) yield break;
        foreach (var e in new[] { p.Entry, p.Exit }) if (e is { ReviewedAt: null } && now - e.SentAt < TimeSpan.FromDays(5)) { var day = TradeMarket.TodayNy(e.SentAt); yield return (e, TradeMarket.Utc(day, TradeMarket.CloseNy(day)).AddMinutes(15)); }
    }

    /// <summary>La ejecución para el registro.</summary>
    public static PaperExecuted Executed(PaperExecution e, IReadOnlyList<ShadowLeg> legs, bool closing, double? net, DateTime seen)
    {
        double? fee = Fee(e, legs), combo = Combo(e, legs);
        return new(combo is double c ? closing ? -c : c : net, e.LimitCredit, e.SentAt, Valid(e).Select(f => f.ExecutedAt).Max(), seen, fee is double x ? Math.Round(x, 6) : null, fee != null, e.Fills);
    }

    /// <summary>Hora real de la ejecución: la última pata. Sin ese dato, cuándo lo supo GaleCore.</summary>
    public static DateTime At(PaperExecution e, DateTime seen) => Valid(e).Select(f => f.ExecutedAt).Max() is DateTime t && t <= seen ? DateTime.SpecifyKind(t.ToUniversalTime(), DateTimeKind.Utc) : seen;

    public static List<PaperQuote> Quotes(IEnumerable<(string Side, string Type, double Strike)> legs, IReadOnlyList<OptionRow> rows) => legs.Select(l =>
    {
        string type = l.Type.StartsWith('P') ? "P" : "C"; var r = rows.FirstOrDefault(r => r.Type == type && r.Strike == l.Strike);
        return new PaperQuote(l.Side, type == "P" ? "PUT" : "CALL", l.Strike, r?.Bid, r?.Ask, r?.Iv, r?.Delta, r?.Gamma, r?.Theta, r?.Vega, r?.BidSize, r?.AskSize, r?.QuotedAt) { Occ = r?.Occ, ByReceipt = r?.ByReceipt ?? false };
    }).ToList();

    /// <summary>Qué falta en una lectura, con su motivo, y qué tan vieja es su punta más vieja.</summary>
    public static PaperQuality Quality(IReadOnlyList<PaperQuote> legs, TradeChain chain)
    {
        var missing = new List<string>(); double? oldest = null;
        if (chain.SpotQuote == null) missing.Add(chain.SpotIsClose ? "spy: no cotizó en esta lectura" : "spy: esta lectura no trae sus puntas");
        foreach (var q in legs)
        {
            string leg = $"{q.Strike:0.##}{q.Type[0]}";
            if (q.Bid == null || q.Ask == null) missing.Add($"{leg}: sin cotización");
            else if (q.BidSize == null || q.AskSize == null) missing.Add($"{leg} tamaño: no informado");
            if (q.QuotedAt == null) missing.Add($"{leg} hora: no informada");
            else if (q.ByReceipt) missing.Add($"{leg} hora: no informada, se usa la de recepción");
            if (q.QuotedAt is DateTime at && chain.AsOf is DateTime read) oldest = Math.Max(oldest ?? 0, Math.Round((read - at).TotalSeconds, 1));
            if (q.Iv == null || q.Delta == null || q.Gamma == null || q.Theta == null || q.Vega == null) missing.Add($"{leg} IV o griegas: no llegaron a tiempo");
        }
        return new(missing.Count == 0 ? "completa" : "parcial", missing, oldest);
    }

    public static List<PaperQuote> Quotes(StructureView v) => v.Legs.Select(l => new PaperQuote(l.Side, l.Type, l.Strike, l.Bid, l.Ask, null, l.Delta, null, null, null, null, null, null) { Occ = l.OccSymbol }).ToList();
}

/// <summary>
/// Cómo terminó una operación sin una orden de GaleCore: vencida, cerrada desde TWS o con el resultado cargado a mano. <c>Origin</c>: cierre_spy,
/// precio_trader, usd_trader o sin_resultado. <c>ExitDebit</c> es lo pagado por cerrar, por acción.
/// </summary>
public record PaperOutcome(string Origin, double? ExitDebit, double? RealizedUsd);

/// <summary>
/// Las fechas de salida, por separado: la que eligió el trader, el límite de la metodología (con la regla y la versión que lo fijó), la que manda y por
/// qué, y cuándo se ejecutó. Un evento no la adelanta: sólo una regla explícita o el trader.
/// </summary>
public record PaperDates(string? Chosen, string? MethodLimit, string? Rule, string? RuleVersion, string? Planned, string? PlannedReason, DateTime? ExecutedAt);

/// <summary>
/// Tres cosas distintas: el subyacente tocó un precio, la estructura cumplió la condición de salida y se consiguió ejecutar. Null: no se midió o no
/// hay una regla que lo mida. Hoy ninguna regla mira un precio del subyacente.
/// </summary>
public record PaperSignals(bool? UnderlyingTouched, double? UnderlyingLevel, bool? ConditionMet, string? Condition, bool? Executed);

/// <summary>De dónde sale y a qué lleva. Lo que no existe queda en null.</summary>
public record PaperLinks
{
    public string? ResearchId { get; init; }
    public string? HypothesisId { get; init; }
    public string? ThesisId { get; init; }
    public string? DecisionId { get; init; }
    public string? OrderRef { get; init; }
    public string? PositionId { get; init; }
    public string? ResultId { get; init; }
    public string? Owner { get; init; }
    public string? MandateId { get; init; }
    public string? Methodology { get; init; }
    public string? MethodologyVersion { get; init; }
}

/// <summary>
/// La salida por tiempo que se eligió al abrir, con su fecha ya resuelta: así pasar de día no la mueve. Es de esa posición, no del producto. <c>Kind</c>: dias (antes de
/// vencer), plazo (parte del plazo que pasó) o fecha. Después se puede adelantar, nunca correr.
/// </summary>
public record PaperExitRule(string Kind, double? Value, string On, string Name, string Version)
{
    public const string Current = "2026-12-29";
    public string Text => Kind switch { "dias" => Value == 1 ? "1 día antes de vencer" : $"{Value:0} días antes de vencer", "plazo" => $"al {Value:0.##} % del plazo", _ => "la fecha que elegiste" };

    /// <summary>
    /// Una sola forma por posición; sin ninguna, los 21 días que propone Paper. Los días salen de <see cref="TradePlan.Rules"/>, la misma cuenta que analizar. Siempre queda
    /// una rueda para salir antes del primer vencimiento.
    /// </summary>
    public static PaperExitRule Of(string firstExpiration, DateOnly today, string? date = null, TradePlan? plan = null)
    {
        static string S(DateOnly d) => d.ToString("yyyy-MM-dd", System.Globalization.CultureInfo.InvariantCulture);
        if (plan is { TargetPct: not null } or { StopPct: not null }) throw new PracticeException("Acá se elige cuándo salir. El objetivo y el stop de Paper no cambian por operación.");
        if (new object?[] { date, plan?.ExitDte, plan?.TermPct }.Count(x => x != null) > 1) throw new PracticeException("Elegí una sola salida por tiempo: días antes de vencer, parte del plazo o una fecha.");
        if (plan?.Problem is { } bad) throw new PracticeException(bad);
        var first = DateOnly.ParseExact(firstExpiration, "yyyy-MM-dd", System.Globalization.CultureInfo.InvariantCulture); var last = first.AddDays(-1);
        while (!PositionReview.Trades(last)) last = last.AddDays(-1);
        if (date != null)
        {
            if (!DateOnly.TryParseExact(date, "yyyy-MM-dd", out var on) || on <= today) throw new PracticeException("La fecha de salida tiene que ser posterior a hoy.");
            if (on > last) throw new PracticeException($"La salida tiene que ser antes del primer vencimiento: a más tardar el {S(last)}.");
            if (!PositionReview.Trades(on)) throw new PracticeException("Ese día no hay rueda: elegí una fecha en que abra la bolsa.");
            return new("fecha", null, date, "paper.salida_fecha", Current);
        }
        bool asked = plan is { ExitDte: not null } or { TermPct: not null }; int left = (asked ? plan! : new TradePlan(ExitDte: PaperLimits.ExitDte)).Rules(first.DayNumber - today.DayNumber).ExitDte!.Value;
        var by = first.AddDays(-left); if (by > last) by = last;
        if (asked && left < 1) throw new PracticeException($"La salida tiene que ser antes del primer vencimiento: a más tardar el {S(last)}.");
        if (asked && by <= today) throw new PracticeException("Con esa salida ya habría que estar afuera: elegí una posterior a hoy.");
        if (plan?.TermPct is double pct) return new("plazo", pct, S(by), "paper.salida_plazo", Current);
        return left == PaperLimits.ExitDte ? new("dias", left, S(by), PaperLimits.ExitRule, PaperLimits.ExitRuleVersion) : new("dias", left, S(by), "paper.salida_dias", Current);
    }
}

/// <summary>
/// Cuándo toca salir por tiempo. <c>RuleDate</c>: la de la regla con que se abrió. <c>Chosen</c>: la fecha que eligió el trader, al abrir o al adelantarla. Manda la primera.
/// Las posiciones de antes no guardaron su regla: siguen con los 21 días, o con su fecha si era anterior.
/// </summary>
public record PaperExitPlan(string? Chosen, string RuleDate, string Effective)
{
    public string Rule { get; init; } = PaperLimits.ExitRule;
    public string RuleVersion { get; init; } = PaperLimits.ExitRuleVersion;
    public string Kind { get; init; } = "dias";
    /// <summary>La regla de esta posición, en palabras.</summary>
    public string RuleText { get; init; } = $"{PaperLimits.ExitDte} días antes de vencer";

    /// <summary>La fecha que manda la eligió el trader; false: sale de la regla.</summary>
    public bool ByTrader => Chosen != null && string.CompareOrdinal(Chosen, RuleDate) <= 0;

    public static PaperExitPlan For(string expiration, string? chosen, PaperExitRule? own = null)
    {
        string rule = own?.On ?? DateOnly.ParseExact(expiration, "yyyy-MM-dd", System.Globalization.CultureInfo.InvariantCulture).AddDays(-PaperLimits.ExitDte).ToString("yyyy-MM-dd", System.Globalization.CultureInfo.InvariantCulture);
        var plan = new PaperExitPlan(chosen, rule, chosen != null && string.CompareOrdinal(chosen, rule) < 0 ? chosen : rule);
        return own == null ? plan : plan with { Rule = own.Name, RuleVersion = own.Version, Kind = own.Kind, RuleText = own.Text };
    }

    /// <summary>Días al vencimiento en la fecha que manda.</summary>
    public int Dte(string expiration) => DateOnly.Parse(expiration, System.Globalization.CultureInfo.InvariantCulture).DayNumber - DateOnly.Parse(Effective, System.Globalization.CultureInfo.InvariantCulture).DayNumber;
    public string Why => ByTrader ? "la fecha que elegiste" : RuleText;
}
