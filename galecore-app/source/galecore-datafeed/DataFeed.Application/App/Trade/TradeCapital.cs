using DataFeed.Application.App.Runtime;

namespace DataFeed.Application.App.Trade;

/// <summary>Entrada (+) o salida (−) de capital del mandato. No es resultado: se informa aparte.</summary>
public record CapitalMove(string Id, DateTime At, double Usd, string From, string To, string Reason, string? Until = null);

/// <summary>
/// Para qué se separa capital y con qué topes. Es una cuenta interna del ejercicio: no reserva fondos en el bróker ni autoriza capital real.
/// <c>Version</c> 0 es el ejemplo de fábrica, hasta que el trader guarde el suyo. Un tope null está «sin definir».
/// </summary>
public record TradeMandate
{
    public int Version { get; init; }
    public DateTime? SavedAt { get; init; }
    /// <summary>Desde cuándo se le atribuyen resultados: la primera vez que se guardó.</summary>
    public DateTime? StartedAt { get; init; }
    public string Name { get; init; } = "SPY opciones 30–45 DTE";
    public double CapitalUsd { get; init; } = 10_000;
    public double? RiskPerTradeUsd { get; init; }
    public double? OpenRiskUsd { get; init; }
    public double ReserveUsd { get; init; }
    public string? ReserveReason { get; init; }
    public List<CapitalMove> Moves { get; init; } = new();
    public bool Example => Version == 0;
}

/// <summary>Una foto de la cartera del mandato. Null: no se sabe, y lo que depende de eso tampoco. <c>OptionsUsd</c> es lo que daría cerrarlas (negativo en créditos).</summary>
public record CapitalBase(double? CashUsd, double Shares = 0, double SharesUsd = 0, double BillsUsd = 0, double? OptionsUsd = 0, double? Delta = 0, double? OpenRiskUsd = 0)
{
    public double? EquityUsd => CashUsd + SharesUsd + BillsUsd + OptionsUsd;
}

/// <summary>Lo que informa el bróker de la cuenta entera. Es otra bolsa: no agranda el mandato.</summary>
public record BrokerBalances(double? NetLiquidation, double? Cash, double? AvailableFunds, double? InitialMargin, double? MaintenanceMargin, double? ExcessLiquidity);

/// <summary>Riesgo al abrir y lo que todavía se puede perder desde hoy son dos números distintos.</summary>
public record CapitalPosition(string PositionId, string Structure, string Strikes, string Expiration, int? Dte, double EntryCredit, double? CloseDebit, double? PnlUsd,
    double RiskAtOpenUsd, double? RemainingLossUsd, DateTime? ValuedAt, string? Problem);

public record CapitalView(TradeMandate Mandate, string Account, DateTime At, CapitalBase Base, double? EquityUsd, double ContributedUsd, double? RealizedUsd, double? OpenPnlUsd,
    double? RiskPct, double? FreeUsd, List<CapitalPosition> Positions, BrokerBalances? Broker, List<string> Problems)
{
    /// <summary>Riesgo de una orden sin resultado, que no está en <c>Base.OpenRiskUsd</c>. Null: no hay ninguna.</summary>
    public double? PossibleRiskUsd { get; init; }
    /// <summary>Los renglones que suman <c>FreeUsd</c>, con su signo.</summary>
    public List<CapitalPart> FreeParts { get; init; } = new();
}
public record CapitalPart(string Name, double Usd);

public record SizeLimit(string Name, double MaxUsd, double UsedUsd, int Contracts, string Origin)
{
    public double ResidualUsd => Math.Max(0, MaxUsd - UsedUsd);
}

/// <summary><c>ByRisk</c> es el máximo que permiten los topes en USD; <c>Operable</c>, lo que el piloto deja enviar. Ninguno es una recomendación.</summary>
public record SizeView(double LossPerContractUsd, int ByRisk, string? Binding, int Operable, string? OperableWhy, List<SizeLimit> Limits, List<string> Unverified);

/// <summary><c>RiskUsd</c> null con acciones: su pérdida no está acotada por la estructura, y no es cero.</summary>
public record ImpactSide(string Name, int Quantity, double? CashUsd, double? OptionsUsd, double SharesUsd, double BillsUsd, double? EquityUsd, double? Delta, double? RiskUsd, double CostsUsd, string? Problem);

/// <summary>Cambio en USD contra hoy, el día de la salida. Null: no se puede valuar.</summary>
public record ImpactScenario(string Label, double MovePct, double IvPoints, double? Keep, double? Structure, double? Control);

public record ImpactView(ImpactSide Keep, ImpactSide Structure, ImpactSide Control, double AddedRiskUsd, double? AddedRiskPct, double? AddedDelta, double? DeltaResidual,
    List<double> Breakevens, SizeView Size, List<ImpactScenario> Scenarios, int? ExitDays, string? ScenarioProblem, double Spot, DateTime? AsOf);

public record AllocationItem(string Name, double Usd, bool Invested);

/// <summary>Reparto de un capital entre destinos. Reservar no es invertir. <c>Problem</c> no null: no se puede guardar.</summary>
public record AllocationView(double TotalUsd, List<AllocationItem> Items, double AssignedUsd, double InvestedUsd, double UnassignedUsd, double ExcessUsd, string? Problem);

/// <summary>Las cuentas del capital del mandato. Sin red ni archivos: entran números y salen números.</summary>
public static class TradeCapital
{
    private const double Multiplier = 100;

    public static AllocationView Allocate(double total, List<AllocationItem> items)
    {
        double assigned = items.Sum(i => i.Usd), excess = Math.Max(0, assigned - total);
        string? problem = !(total > 0) || !double.IsFinite(total) ? "Falta el capital a repartir." : items.Any(i => !(i.Usd > 0) || !double.IsFinite(i.Usd) || string.IsNullOrWhiteSpace(i.Name)) ? "Cada destino necesita nombre e importe."
            : items.GroupBy(i => i.Name.Trim(), StringComparer.CurrentCultureIgnoreCase).Any(g => g.Count() > 1) ? "Hay un destino repetido." : excess > 0 ? $"Se pasa por USD {excess:0.##}." : null;
        return new(total, items, assigned, items.Where(i => i.Invested).Sum(i => i.Usd), Math.Max(0, total - assigned), excess, problem);
    }

    /// <summary>
    /// La cartera del mandato según el libro del destino elegido: capital y aportes, más lo realizado, más la posición abierta. Un cierre sin
    /// resultado deja el efectivo sin confirmar; nunca vale cero.
    /// </summary>
    public static CapitalView View(TradeMandate m, PaperBook book, DateTime now, BrokerBalances? broker = null)
    {
        var problems = new List<string>(); double contributed = m.Moves.Sum(x => x.Usd);
        var closed = book.Closed.Where(c => c.Broker == book.Broker && (m.StartedAt is not DateTime s || c.Position.ExitAt >= s)).ToList();
        double? realized = closed.Any(c => c.Position.RealizedPnl == null) ? null : closed.Sum(c => c.Position.RealizedPnl!.Value);
        if (realized == null) problems.Add("Hay un cierre sin resultado: el efectivo queda sin confirmar.");
        double? cash = m.CapitalUsd + contributed + realized; double? options = 0, delta = 0, risk = 0, pnl = 0; double owed = 0; var positions = new List<CapitalPosition>();
        var parts = new List<CapitalPart> { new("Capital del mandato", m.CapitalUsd) }; if (contributed != 0) parts.Add(new("Aportes y retiros", contributed)); if (realized is double r0 && closed.Count > 0) parts.Add(new("Resultado realizado", r0));
        if (book.Open is { } open)
        {
            var p = open.Position; var tuple = p.Legs.Select(l => (l.Side, l.Type, l.Strike)).ToList(); double worst = OptionPayoff.DebitRange(tuple).Max;
            var costs = PaperExecutions.Costs(open); double entryCosts = costs.EntryUsd, atOpen = Math.Round((worst - p.EntryCredit) * Multiplier + costs.TotalUsd, 2);   // con costos, igual que el control de riesgo
            double? debit = p.ValuationProblems is { Count: > 0 } ? null : p.LastSpreadValue;
            parts.Add(new(p.EntryCredit >= 0 ? "Crédito cobrado al abrir" : "Pagado al abrir", p.EntryCredit * Multiplier)); parts.Add(new("Comisión de entrada", -entryCosts)); if (worst > 0) parts.Add(new("Ancho reservado para cerrar", -worst * Multiplier));
            cash += p.EntryCredit * Multiplier - entryCosts; options = -debit * Multiplier - (costs.TotalUsd - entryCosts); delta = null; risk = atOpen; owed = Math.Max(0, worst) * Multiplier; pnl = (p.EntryCredit - debit) * Multiplier - costs.TotalUsd;   // con la comisión de cerrar, igual que el resultado de la posición
            string? problem = open.EstimatedEntry != null ? "El precio de entrada es estimado." : debit == null ? "Sin precio de cierre." : null;
            if (problem != null) problems.Add(problem);
            if (p.LastValuedAt is DateTime v && now - v > PaperAccount.ValuationLife) problems.Add($"La posición se valuó por última vez el {v:dd/MM HH:mm} UTC.");
            positions.Add(new(p.PositionId, p.Structure, string.Join(" / ", p.Legs.Select(l => $"{(l.Side == "SELL" ? "−" : "+")}{l.Strike:0.##}{(l.Type == "PUT" ? "P" : "C")}")), p.Legs[0].Expiration ?? "", p.CurrentDte,
                p.EntryCredit, debit, Round(pnl), atOpen, Round((worst - debit) * Multiplier), p.LastValuedAt, problem));
        }
        foreach (var x in m.Moves.Where(x => DateOnly.TryParse(x.Until, System.Globalization.CultureInfo.InvariantCulture, out var until) && until < TradeMarket.TodayNy(now))) problems.Add($"Venció la vigencia de un movimiento de USD {x.Usd:0} ({x.Until}): confirmá si sigue.");
        // Una orden sin confirmar puede estar ejecutada: su pérdida máxima no está libre hasta saberlo.
        double? possible = PaperCycle.PossibleRisk(book); if (possible is double held) parts.Add(new("Orden sin confirmar", -held));
        if (book.Pending != null) problems.Add(possible is double max ? $"Hay una orden sin resultado: puede sumar hasta USD {max:0} de riesgo." : "Hay una orden sin resultado: todavía no se cuenta.");
        var b = new CapitalBase(Round(cash), OptionsUsd: Round(options), Delta: delta, OpenRiskUsd: risk);
        return new(m, book.Broker, now, b, Round(b.EquityUsd), contributed, Round(realized), Round(pnl), Round(risk / b.EquityUsd * 100), Round(cash - m.ReserveUsd - owed - (possible ?? 0)), positions, broker, problems) { PossibleRiskUsd = possible, FreeParts = m.ReserveUsd > 0 ? parts.Append(new("Reserva", -m.ReserveUsd)).ToList() : parts };
    }

    /// <summary>
    /// Cuántos combos entran: la parte entera del residual más chico dividido por lo que se pierde con uno, costos incluidos. El saldo del
    /// bróker sólo puede achicarlo.
    /// </summary>
    public static SizeView Size(double lossPerContract, TradeMandate m, double openRisk, double? equity, string? blocked, BrokerBalances? broker)
    {
        if (!(lossPerContract > 0) || !double.IsFinite(lossPerContract)) return new(lossPerContract, 0, "Sin pérdida máxima", 0, "No se conoce la pérdida máxima.", new(), new());
        var limits = new List<SizeLimit>(); var unverified = new List<string>();
        void Add(string name, double max, double used, string origin) => limits.Add(new(name, max, used, (int)Math.Floor(Math.Max(0, max - used) / lossPerContract + 1e-9), origin));
        Add("Por operación", PaperLimits.MaxLossUsd, 0, "límite vigente del piloto");
        if (m.RiskPerTradeUsd is double each) Add("Por operación del mandato", each, 0, "mandato");
        if (m.OpenRiskUsd is double all) Add("Riesgo abierto", all, openRisk, "mandato"); else unverified.Add("Tope de riesgo abierto del mandato: sin definir.");
        if (equity is double e) Add("Patrimonio menos reserva", e - m.ReserveUsd, openRisk, "mandato"); else unverified.Add("Patrimonio del mandato: sin confirmar.");
        if (broker?.AvailableFunds is double funds) Add("Fondos disponibles en la cuenta", funds, 0, "bróker; no es el margen del combo"); else unverified.Add("Fondos disponibles: el bróker no los informó.");
        unverified.Add("Margen del combo: lo define el bróker al recibir la orden.");
        var tight = limits.MinBy(l => l.Contracts)!; int byRisk = tight.Contracts;
        string? why = byRisk < 1 ? $"No entra ni uno: {tight.Name.ToLowerInvariant()}." : blocked ?? (equity == null ? "Falta confirmar el patrimonio." : null);
        return new(Math.Round(lossPerContract, 2), byRisk, tight.Name, why == null ? Math.Min(byRisk, PaperLimits.Contracts) : 0, why, limits, unverified);
    }

    /// <summary>Los topes del mandato como controles de una orden. Uno sin definir no frena; el patrimonio sin confirmar, sí.</summary>
    public static List<PaperCheck> Checks(StructureView v, TradeMandate m, CapitalView capital)
    {
        if (m.Example) return new();
        var size = Size(v.MaxLoss + v.Costs, m, capital.Base.OpenRiskUsd ?? 0, capital.EquityUsd, null, null);
        var checks = size.Limits.Where(l => l.Origin == "mandato").Select(l => new PaperCheck("Mandato: " + l.Name.Replace(" del mandato", "").ToLowerInvariant(), l.Contracts >= 1, $"{size.LossPerContractUsd:0} USD con costos, quedan {l.ResidualUsd:0}")).ToList();
        if (capital.EquityUsd == null) checks.Add(new("Mandato: patrimonio", false, "sin confirmar"));
        return checks;
    }

    private static readonly (string Label, double Move, double Iv)[] Cases = { ("SPY −5 %", -5, 0), ("SPY igual", 0, 0), ("SPY +5 %", 5, 0), ("SPY −5 % e IV +5", -5, 5) };

    /// <summary>
    /// Mantener, sumar la estructura o comprar la misma delta en acciones. La posición nueva se marca al precio con que entraría, así que el
    /// patrimonio sólo cambia por los costos de entrada. <paramref name="exit"/> y <paramref name="openExit"/> valúan lo nuevo y lo que ya está abierto.
    /// </summary>
    public static ImpactView Impact(CapitalBase now, TradeMandate mandate, StructureView v, int quantity, double spot, string? blocked = null, ExitView? exit = null, ExitView? openExit = null, bool hasOpen = false,
        BrokerBalances? broker = null, DateTime? asOf = null)
    {
        double premium = v.Credit * Multiplier * quantity, entryCosts = v.Costs / 2 * quantity, risk = (v.MaxLoss + v.Costs) * quantity;   // con costos, como el abierto
        double? added = v.Legs.Count > 0 && v.Legs.All(l => l.Delta != null) ? Math.Round(v.Legs.Sum(l => (l.Side == "BUY" ? 1 : -1) * l.Delta!.Value) * Multiplier * quantity, 2) : null;
        var keep = new ImpactSide("Mantener", 0, now.CashUsd, now.OptionsUsd, now.SharesUsd, now.BillsUsd, now.EquityUsd, now.Delta, now.OpenRiskUsd, 0, null);
        double? cash = now.CashUsd + premium - entryCosts, options = now.OptionsUsd - premium;
        var with = new ImpactSide(v.Structure, quantity, Round(cash), Round(options), now.SharesUsd, now.BillsUsd, Round(cash + options + now.SharesUsd + now.BillsUsd), Round(now.Delta + added), Round(now.OpenRiskUsd + risk), Round(entryCosts)!.Value,
            cash < 0 ? $"Faltan USD {-cash:0} de efectivo." : null);
        int shares = added is double d && d > 0 ? (int)Math.Round(d, MidpointRounding.AwayFromZero) : 0; double cost = shares * spot;
        string? noControl = added == null ? "Falta la delta de una pata." : added <= 0 ? "La estructura no suma exposición alcista." : shares == 0 ? "Equivale a menos de una acción." : now.CashUsd is not double c ? "Sin efectivo confirmado." : cost > c ? $"Faltan USD {cost - c:0} de efectivo; no se financia." : null;
        var control = shares == 0 ? new ImpactSide("SPY", 0, null, null, 0, 0, null, null, null, 0, noControl)
            : new ImpactSide("SPY", shares, Round(now.CashUsd - cost), now.OptionsUsd, now.SharesUsd + cost, now.BillsUsd, now.EquityUsd, Round(now.Delta + shares), null, 0, noControl);
        double? At(ExitView? x, double move, double iv) => x is { Problem: null } && Array.IndexOf(x.Moves, move) is >= 0 and var i && Array.IndexOf(x.VolShifts, iv) is >= 0 and var j ? x.AtExit[j][i] : null;
        var scenarios = Cases.Select(k =>
        {
            double stock = spot * k.Move / 100; double? was = hasOpen ? now.Shares * stock + At(openExit, k.Move, k.Iv) : now.Shares * stock;
            return new ImpactScenario(k.Label, k.Move, k.Iv, Round(was), Round(was + At(exit, k.Move, k.Iv) * quantity), shares > 0 ? Round(was + shares * stock) : null);
        }).ToList();
        string? unvalued = exit == null ? "Elegí una salida para valuar los escenarios." : exit.Problem ?? (hasOpen && openExit is not { Problem: null } ? "Sin valuación de la posición abierta a esa fecha: " + (openExit?.Problem ?? "falta su cadena") + "." : null);
        return new(keep, with, control, Math.Round(risk, 2), Round(risk / now.EquityUsd * 100), added, shares > 0 ? Round(added - shares) : null, v.Breakevens,
            Size(v.MaxLoss + v.Costs, mandate, now.OpenRiskUsd ?? 0, now.EquityUsd, blocked, broker), scenarios, exit?.ExitDays, unvalued, spot, asOf);
    }

    private static double? Round(double? v) => v is double x ? Math.Round(x, 2) : null;
}
