using DataFeed.Application.App.Runtime;
using DataFeed.Application.App.Runtime.Contracts;

namespace DataFeed.Application.App.Trade;

/// <summary>Entre qué valores se puede elegir el límite, en signo de crédito (+ cobra, − paga), y de a cuánto.</summary>
public record LimitRange(double Min, double Max, double Step);

/// <summary>
/// El límite que elige el trader. Siempre en signo de crédito: + cobra, − paga, al abrir y al cerrar. Acá se controla que tenga sentido como precio;
/// cuánto arriesga lo controla <see cref="PaperCycle.Risk"/> con la estructura ya recalculada a ese límite.
/// </summary>
public static class PaperLimit
{
    /// <summary>Las opciones de SPY y sus combinaciones cotizan de a un centavo.</summary>
    public const double Tick = 0.01;
    /// <summary>Con puntas muy juntas, cuánto se puede alejar igual del mercado.</summary>
    public const double MinRoom = 0.05;

    /// <summary>Qué signo tiene que tener una orden con estas patas: 1 cobra, −1 paga, 0 si las patas no lo definen. Sirve igual al abrir y al cerrar.</summary>
    public static int Sign(StructureView order)
    {
        var (min, max) = OptionPayoff.DebitRange(order.Legs.Select(l => (l.Side, l.Type, l.Strike)).ToList());
        return min >= 0 && max > 0 ? 1 : max <= 0 && min < 0 ? -1 : 0;
    }

    /// <summary>
    /// Del natural y del medio, hasta media horquilla más para cada lado: más allá no se ejecuta, o regala plata. Ataja errores de tipeo; no es un control de
    /// riesgo. Null: falta el precio de mercado o no queda ningún valor con el signo correcto.
    /// </summary>
    public static LimitRange? Range(StructureView order)
    {
        if (order.NaturalCredit is not double natural) return null;
        double room = Math.Max(order.MidCredit - natural, MinRoom); int sign = Sign(order);
        double min = Math.Round(Math.Ceiling((natural - room) * 100 - 1e-6) / 100, 2), max = Math.Round(Math.Floor((order.MidCredit + room) * 100 + 1e-6) / 100, 2);
        if (sign > 0) min = Math.Max(min, Tick);
        if (sign < 0) max = Math.Min(max, -Tick);
        return min <= max ? new(min, max, Tick) : null;
    }

    public static string Say(double credit) => credit >= 0 ? $"cobrar {credit:0.00}" : $"pagar {-credit:0.00}";

    /// <summary>
    /// Por qué ese límite no se acepta; null si sirve. <paramref name="confirming"/>: el trader ya lo confirmó y sólo se mira si el mercado se alejó tanto que
    /// no se va a ejecutar; si mejoró, sale igual con ese límite.
    /// </summary>
    public static string? Problem(StructureView order, double limit, bool confirming = false)
    {
        if (!double.IsFinite(limit) || limit == 0) return "El límite no es válido.";
        if (Math.Abs(limit * 100 - Math.Round(limit * 100)) > 1e-6) return "El límite va de a un centavo.";
        if (Sign(order) is var sign && sign != 0 && Math.Sign(limit) != sign) return $"El signo del límite está al revés: esta orden {(sign > 0 ? "cobra" : "paga")} y {Say(limit)} es lo contrario.";
        if (Range(order) is not { } range) return "No hay un precio de mercado que permita elegir el límite.";
        if (limit > range.Max + 1e-9 || !confirming && limit < range.Min - 1e-9)
            return $"El límite de {Say(limit)} está lejos del mercado: al natural es {Say(order.NaturalCredit!.Value)} y se puede elegir entre {Say(range.Min)} y {Say(range.Max)}.";
        return null;
    }
}

/// <summary>El mercado y el límite cuando se envió una orden, en signo de crédito. Se guarda con la operación, también en el simulado.</summary>
public record OrderPrices(double? NaturalCredit, double? MidCredit, double LimitCredit, bool LimitChosen, DateTime? ReadAt)
{
    public static OrderPrices Of(StructureView v) => new(v.NaturalCredit, v.NaturalCredit == null ? null : v.MidCredit, v.Credit, v.LimitChosen, v.ReadAt);
}

/// <summary>
/// Lo que se estima que cuesta ejecutar, antes de confirmar. No es un resultado ni un control: avisa y no frena. State: vigente, precio_viejo (los importes son
/// de <c>ReadAt</c>), mercado_cerrado o sin_precio (sin importes, porque esas puntas no sirven para operar). Importes en USD por un contrato.
/// </summary>
public record PaperCost(string State, string? Reason, double? NaturalCredit, double? MidCredit, double LimitCredit, bool LimitChosen)
{
    public bool Operable => State == "vigente";
    /// <summary>Cuándo leyó GaleCore y cuál es la hora de la punta más vieja según el proveedor; null: alguna pata no la informó.</summary>
    public DateTime? ReadAt { get; init; }
    public DateTime? QuotedAt { get; init; }
    /// <summary>Al natural de esa lectura, el límite se ejecuta; false: espera a que el mercado llegue.</summary>
    public bool? ExecutableNow { get; init; }
    /// <summary>Lo que cede este límite contra el precio medio. Negativo: pide mejor que el medio.</summary>
    public double? SlipUsd { get; init; }
    /// <summary>Sólo al abrir: lo que cedería la salida al natural si la horquilla fuera la de ahora. Es un supuesto.</summary>
    public double? ExitSlipUsd { get; init; }
    /// <summary>Sólo al abrir: a cuánto se cerraría ahora al natural, por acción y con el signo de la entrada.</summary>
    public double? CloseNow { get; init; }
    /// <summary>Comisiones: de ida y vuelta al abrir, de la salida al cerrar. El supuesto declarado, no lo informado.</summary>
    public double? FeesUsd { get; init; }
    public double? TotalUsd { get; init; }
    /// <summary>Contra qué se compara al abrir, en USD y sin comisiones: lo cobrado (o pagado), la ganancia objetivo y la pérdida del stop.</summary>
    public double? PremiumUsd { get; init; }
    public double? TargetUsd { get; init; }
    public double? StopUsd { get; init; }
    /// <summary>El total como % de cada uno.</summary>
    public double? PctOfPremium { get; init; }
    public double? PctOfTarget { get; init; }
    public double? PctOfStop { get; init; }
    /// <summary>Cuánto puede empeorar el cierre antes de disparar el stop, ya descontada la horquilla. Cero o menos: nace con el stop cumplido.</summary>
    public double? StopRoomUsd { get; init; }
    /// <summary>Sólo al abrir: el stop dispara más lejos que la pérdida máxima y por eso no se puede abrir. Null: protege.</summary>
    public string? StopProblem { get; init; }
    public string? Summary { get; init; }
    public List<string> Warnings { get; init; } = new();
}

/// <summary>Una orden ejecutada contra el mercado que había al enviarla. En signo de crédito; los costos, positivos cuando se cedió.</summary>
public record OrderCost(double? NaturalCredit, double? MidCredit, double? LimitCredit, bool LimitChosen, double? ExecutedCredit, double FeeUsd, bool FeeFinal)
{
    public double? SlipUsd => MidCredit - ExecutedCredit is double x ? Math.Round(x * 100, 2) : null;
    /// <summary>Lo que se ganó contra ejecutar al natural de ese momento.</summary>
    public double? BetterThanNaturalUsd => ExecutedCredit - NaturalCredit is double x ? Math.Round(x * 100, 2) : null;
}

/// <summary>
/// El costo de ejecutar, separado del resultado: <c>MarketUsd</c> (de medio a medio) − <c>SlipUsd</c> − <c>FeesUsd</c> = <c>NetUsd</c>. Con la operación
/// abierta sólo está la entrada. <c>Missing</c>: por qué no se puede separar.
/// </summary>
public record OperationCost(OrderCost Entry, OrderCost? Exit, double? SlipUsd, double FeesUsd, bool FeesFinal, double? MarketUsd, double? NetUsd, string? Missing);

public static class PaperCosts
{
    /// <summary>Anota de cuándo son los precios con que se armó.</summary>
    public static StructureView Read(StructureView v, TradeChain chain)
    {
        var at = v.Legs.Select(l => chain.Rows.FirstOrDefault(r => r.Strike == l.Strike && r.Type == (l.Type == "PUT" ? "P" : "C"))?.QuotedAt).ToList();
        return v with { ReadAt = chain.AsOf, QuotedAt = at.Count > 0 && at.All(t => t != null) ? at.Min() : null };
    }

    /// <summary>Las patas con precio viejo o sin hora, para decirlo; null: todas vigentes. Una lectura de recién puede traer una punta de hace rato.</summary>
    public static string? OldLegs(IEnumerable<(string Type, double Strike)> legs, IReadOnlyList<OptionRow> rows, DateTime now)
    {
        var old = legs.Select(l => { var r = rows.FirstOrDefault(r => r.Strike == l.Strike && r.Type == l.Type[..1]); return (Leg: $"{l.Strike:0.##}{l.Type[0]}", At: r?.QuotedAt, Received: r?.ByReceipt == true); })
            .Where(x => !PaperLimits.Fresh(x.At, now)).Select(x => x.At is DateTime t ? $"{x.Leg} {(x.Received ? "se recibió" : "es de")} hace {(now - t).TotalSeconds:0} s" : $"{x.Leg} no informa su hora").ToList();
        return old.Count == 0 ? null : string.Join("; ", old);
    }
    public static string? OldLegs(StructureView v, IReadOnlyList<OptionRow> rows, DateTime now) => OldLegs(v.Legs.Select(l => (l.Type, l.Strike)), rows, now);
    /// <summary>De cuándo es la pata más vieja, para el control: la hora del proveedor o la de recepción.</summary>
    public static string LegsAge(StructureView v, IReadOnlyList<OptionRow> rows, DateTime now)
    {
        var mine = v.Legs.Select(l => rows.FirstOrDefault(r => r.Strike == l.Strike && r.Type == l.Type[..1])).ToList(); double age = Math.Max(0, mine.Max(r => (now - r?.QuotedAt)?.TotalSeconds) ?? 0);
        return mine.Any(r => r?.ByReceipt == true) ? $"recibidas hace {age:0} s; Tastytrade no informa la hora de cada opción" : "todas vigentes";
    }
    /// <summary>La orden preparada se armó con alguna punta vieja o sin hora.</summary>
    public static bool PreparedOld(StructureView v) => v.ReadAt is DateTime read && !PaperLimits.Fresh(v.QuotedAt, read);

    /// <summary>Lo que se pierde al llegar al stop, por contrato y sin comisiones. Es la única cuenta del stop.</summary>
    public static double StopUsd(double credit) => Math.Round(Math.Round(Math.Abs(credit) * 100, 2) * (credit >= 0 ? PaperLimits.StopLossPct : PaperLimits.DebitStopPct) / 100, 2);
    /// <summary>
    /// Decisión del owner, 29/12/2026: no se abre lo que el stop no protege. Si al stop se pierde lo mismo o más que la pérdida máxima, no hay nada que cortar. Las dos pagan las mismas
    /// comisiones, así que no cambian la comparación; los importes del texto las incluyen.
    /// </summary>
    public static bool StopProtects(double credit, double maxLossUsd) => StopUsd(credit) < Math.Round(maxLossUsd, 2);
    // MaxRisk se guarda con ida y vuelta estimadas. Comparamos ambos importes sin comisiones.
    public static bool StopReviewRequired(PaperPosition open)
    {
        var p = open.Position;
        return !StopProtects(p.EntryCredit, p.MaxRisk - 2 * ShadowFillSimulator.OrderCost(p, TradeStructures.Terms));
    }

    public static string? StopProblem(StructureView v) => StopProtects(v.Credit, v.MaxLoss) ? null
        : $"el stop recién dispara al perder {StopUsd(v.Credit) + v.Costs:0} USD y lo máximo que se puede perder son {v.MaxLoss + v.Costs:0} USD, con costos: no protege";

    /// <param name="fees">Comisiones supuestas: ida y vuelta al abrir, la salida al cerrar.</param>
    public static PaperCost Estimate(StructureView v, bool closing, double fees, string phase, DateTime now)
    {
        double? age = (now - (PaperLimits.Fresh(v.ReadAt, now) && v.QuotedAt != null ? v.QuotedAt : v.ReadAt))?.TotalSeconds;
        var (state, reason) = v.NaturalCredit == null || age == null ? ("sin_precio", "No está el precio de mercado con que se armó.")
            : phase != "abierto" ? ("mercado_cerrado", "El mercado está cerrado: estas puntas no sirven para medir cuánto cuesta operar.")
            : PaperLimits.Fresh(v.ReadAt, now) && (v.QuotedAt == null || PaperLimits.Fresh(v.QuotedAt, now)) ? ("vigente", (string?)null) : ("precio_viejo", $"Los precios son de hace {age:0} segundos: se vuelven a leer al confirmar.");
        var cost = new PaperCost(state, reason, v.NaturalCredit, v.NaturalCredit == null ? null : v.MidCredit, v.Credit, v.LimitChosen) { ReadAt = v.ReadAt, QuotedAt = v.QuotedAt, StopProblem = closing ? null : StopProblem(v) };
        if (state is "sin_precio" or "mercado_cerrado") return cost;
        double natural = v.NaturalCredit!.Value, slip = Math.Round((v.MidCredit - v.Credit) * 100, 2), exit = closing ? 0 : Math.Round((v.MidCredit - natural) * 100, 2), total = Math.Round(slip + exit + fees, 2);
        cost = cost with { ExecutableNow = v.Credit <= natural + 1e-9, SlipUsd = slip, FeesUsd = Math.Round(fees, 2), TotalUsd = total };
        if (closing) return cost with { Summary = $"Cerrar a este límite cuesta unos {total:0.00} USD: {slip:0.00} contra el precio medio y {fees:0.00} de comisión." };
        double premium = Math.Round(Math.Abs(v.Credit) * 100, 2), target = Math.Round(premium * PaperLimits.TakeProfitPct / 100, 2), stop = StopUsd(v.Credit), room = Math.Round(stop - slip - exit, 2);
        double? Pct(double of) => of > 0 ? Math.Round(total / of * 100, 1) : null;
        var warnings = new List<string>();
        // Dos cuentas, no un umbral: qué costo es «alto» lo decide el owner.
        if (total >= target) warnings.Add($"Entrar y salir cuesta {total:0.00} USD, igual o más que la ganancia objetivo ({target:0.00}).");
        if (room <= 0) warnings.Add("Con las puntas de ahora nacería con el stop cumplido: la horquilla ya supera la pérdida límite.");
        return cost with
        {
            ExitSlipUsd = exit, CloseNow = Math.Round(2 * v.MidCredit - natural, 2), PremiumUsd = premium, TargetUsd = target, StopUsd = stop, PctOfPremium = Pct(premium), PctOfTarget = Pct(target), PctOfStop = Pct(stop), StopRoomUsd = room, Warnings = warnings,
            Summary = $"Entrar y salir cuesta unos {total:0.00} USD: {Pct(premium):0} % de lo que se {(v.Credit >= 0 ? "cobra" : "paga")} y {Pct(target):0} % de la ganancia objetivo. Supone salir con la horquilla de ahora.",
        };
    }

    /// <summary>Se calcula siempre desde lo ejecutado: si IBKR corrige un precio o llega una comisión, cambia sola.</summary>
    public static OperationCost Of(PaperPosition p)
    {
        var x = p.Position; var fees = PaperExecutions.Costs(p); bool closed = x.Status == "CLOSED", expired = x.ExitReason == ShadowFillSimulator.ExpirationReason;
        static OrderCost One(OrderPrices? o, double? executed, double fee, bool final) => new(o?.NaturalCredit, o?.MidCredit, o?.LimitCredit, o?.LimitChosen ?? false, executed, fee, final);
        var entry = One(p.EntryPrices, p.EstimatedEntry == null ? x.EntryCredit : null, fees.EntryUsd, fees.EntryReal);
        var exit = closed && !expired ? One(p.ExitPrices, -x.ExitDebit, fees.ExitUsd, fees.ExitReal) : null;
        double paid = Math.Round(closed ? fees.TotalUsd : fees.EntryUsd, 2); bool final = fees.EntryReal && (!closed || fees.ExitReal);
        string? missing = p.ResultNote != null ? "El resultado se cargó en dólares: no se puede separar." : closed && x.RealizedPnl == null ? "Falta el resultado."
            : entry.SlipUsd == null ? "No se sabe a cuánto se ejecutó o cuánto cotizaba al entrar." : exit is { SlipUsd: null } ? "No se guardó cuánto cotizaba al cerrar." : null;
        double? slip = missing == null ? Math.Round(entry.SlipUsd!.Value + (exit?.SlipUsd ?? 0), 2) : null;
        return new(entry, exit, slip, paid, final, closed && missing == null ? Math.Round(x.RealizedPnl!.Value + slip!.Value + paid, 2) : null, closed ? x.RealizedPnl : null, missing);
    }
}

/// <summary>Una orden viva: a qué límite espera, contra qué mercado se envió y hasta cuándo.</summary>
/// <param name="CancelAt">Cuándo GaleCore pide cancelarla si no se ejecutó; null si ya se ejecutó una parte.</param>
public record PaperPendingState(string Ref, string Kind, string State, double LimitCredit, double? NaturalCredit, double? MidCredit, bool LimitChosen, DateTime SentAt, DateTime? CancelAt, DateTime? CancelAskedAt, string Text);

/// <summary>
/// La última orden que terminó sin ejecutarse, hasta que se envíe otra. Reason: sin_ejecutar_a_tiempo, cancelada_por_el_trader, terminada_sin_ejecutar (no lo pidió GaleCore),
/// limite_no_alcanzado (simulado), rechazada, a_comprobar.
/// </summary>
public record PaperUnfilled(string Ref, string Kind, string Reason, double LimitCredit, double? NaturalCredit, double? MidCredit, DateTime SentAt, DateTime EndedAt, string Text);
