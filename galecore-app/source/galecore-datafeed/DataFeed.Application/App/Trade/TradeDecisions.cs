namespace DataFeed.Application.App.Trade;

/// <summary>Cómo se piensa salir. Es un plan escrito por el trader: ninguna regla se dispara sola por esto.</summary>
public record DecisionPlan(string Goal, string Invalidation, string ExitOn, string Responsible);

public record DecisionLeg(string Side, string Type, double Strike, double? Bid, double? Ask, double? Delta);

public record DecisionAlternative(string Structure, string Expiration, int Quantity, List<DecisionLeg> Legs, double? Credit, double? MaxLossUsd, double? CostsUsd, bool Chosen);

/// <summary>
/// Una decisión y lo que se sabía al tomarla. No se reescribe nunca: revisar agrega otra versión de la misma tesis. Kind: esperar, descartar,
/// borrador, revisar. Un borrador no es una orden ni exposición.
/// </summary>
public record TradeDecision
{
    public string Id { get; init; } = "";
    /// <summary>Lo pone la pantalla: el mismo pedido repetido no anota dos veces.</summary>
    public string RequestId { get; init; } = "";
    public string ThesisId { get; init; } = "";
    public int Version { get; init; }
    public DateTime At { get; init; }
    /// <summary>Corte de los datos que estaban a la vista, y la rueda a la que pertenecen.</summary>
    public DateTime? DataAt { get; init; }
    public string? Session { get; init; }
    public string Account { get; init; } = "";
    public string Kind { get; init; } = "";
    /// <summary>alcista, bajista, neutral, movimiento.</summary>
    public string Direction { get; init; } = "";
    public string Reason { get; init; } = "";
    public string? ReviewIf { get; init; }
    public string? ReviewOn { get; init; }
    public DecisionPlan? Plan { get; init; }
    public List<DecisionAlternative> Alternatives { get; init; } = new();
    public double? Spot { get; init; }
    public double? EquityUsd { get; init; }
    public double? OpenRiskUsd { get; init; }
    public string? PositionId { get; init; }
    public string? OrderRef { get; init; }
    public List<string> Situations { get; init; } = new();
    /// <summary>De dónde salió: el proyecto y el chat del Lab desde donde se volvió a la mesa. Null: se decidió directo acá.</summary>
    public DecisionOrigin? Origin { get; init; }
    /// <summary>Lo que se miró y se descartó antes de decidir, también si se pasó. Null: se decidió sin buscar.</summary>
    public SearchTrace? Search { get; init; }
}

public record DecisionOrigin(string Project, string? Chat, string? Title);

/// <summary>State: conciliar, expuesto, borrador, esperando, cambio, cerrada, libre. <c>Changes</c>: qué es distinto desde la última decisión.</summary>
public record ContinuityView(string State, string? Title, string? Detail, List<string> Changes, TradeDecision? Last, string? ThesisId);

public record DecisionOutcome(string DecisionId, string Session, string Kind, double Spot, double? After1Pct, double? After5Pct, double? After20Pct);

/// <summary>Mediana y cuántos casos la sustentan, por plazo. Sin casos no hay número.</summary>
public record OutcomeSummary(string Kind, int Sessions, int Cases, double? MedianPct, int Up);

public record DecisionHistory(List<TradeDecision> Decisions, List<DecisionOutcome> Outcomes, List<OutcomeSummary> Summary);

public static class TradeDecisions
{
    private static readonly System.Globalization.CultureInfo Es = System.Globalization.CultureInfo.GetCultureInfo("es-AR");
    public static readonly string[] Kinds = { "esperar", "descartar", "borrador", "revisar" };

    public static string DirectionOf(string structure) => structure switch
    {
        "put_credit_spread" or "call_debit_spread" => "alcista", "call_credit_spread" or "put_debit_spread" => "bajista", "iron_condor" => "neutral", PracticePlan.Inverse => "movimiento", _ => "",
    };

    /// <summary>
    /// La tesis en curso de esa cuenta con esa dirección. Otro strike u otro vencimiento son la misma idea; la terminan descartarla o cerrar la
    /// operación que salió de ella: volver a entrar después es otra idea, con su propio resultado.
    /// </summary>
    public static TradeDecision? Active(IEnumerable<TradeDecision> all, string account, string direction, IEnumerable<PaperPosition>? closed = null)
    {
        var done = (closed ?? Array.Empty<PaperPosition>()).Where(c => c.Broker == account).ToList();
        bool Ended(TradeDecision d) => d.Kind == "descartar" || done.Any(c => c.Thesis.ThesisId is { } id ? id == d.ThesisId : c.Position.ExitAt >= d.At && DirectionOf(c.Position.Structure) == d.Direction);
        return all.Where(d => d.Account == account && d.Direction == direction).GroupBy(d => d.ThesisId).Select(g => g.Last()).LastOrDefault(d => !Ended(d));
    }

    /// <summary>Las ideas en curso, una por dirección: lo que la pantalla ofrece continuar.</summary>
    public static List<TradeDecision> Alive(IReadOnlyList<TradeDecision> all, PaperBook book) =>
        new[] { "alcista", "bajista", "neutral", "movimiento", "" }.Select(x => Active(all, book.Broker, x, book.Closed)).Where(d => d != null).Select(d => d!).ToList();

    /// <summary>
    /// Qué corresponde al volver. Manda lo que está en la cuenta; después la última decisión. Que la señal siga no habilita otra entrada.
    /// </summary>
    public static ContinuityView Continue(PaperBook b, AccountCheck account, IReadOnlyList<TradeDecision> decisions, IReadOnlyList<string>? situations, double? spot, DateOnly today, IReadOnlyDictionary<string, string>? titles = null)
    {
        var last = decisions.LastOrDefault(d => d.Account == b.Broker);   // el registro está en orden de llegada
        ContinuityView Of(string state, string? title, string? detail, List<string>? changes = null, TradeDecision? about = null) => new(state, title, detail, changes ?? new(), about ?? last, state is "libre" or "cerrada" ? null : (about ?? last)?.ThesisId);
        const string reconcile = "Conciliar antes de continuar";
        if (b.Pending is { } o) return Of("conciliar", reconcile, $"Orden {o.Ref} sin resultado definitivo.");
        if (b.Blocked is { } x) return Of("conciliar", reconcile, x.Detail);
        if (!account.Ok && (b.Open != null || account.State != "sin_confirmar")) return Of("conciliar", reconcile, account.Detail);
        if (b.Closed.Any(c => c.Broker == b.Broker && c.Position.RealizedPnl == null)) return Of("conciliar", reconcile, "Hay un cierre sin resultado.");
        if (b.Open is { } open) return Of("expuesto", "Ya estás expuesto", open.Thesis.InvalidIf.Length > 0 ? "Se invalida si: " + open.Thesis.InvalidIf : null, about: decisions.LastOrDefault(d => d.ThesisId == open.Thesis.ThesisId));
        // Descartar una idea no borra las otras: si queda alguna viva, se sigue mostrando esa.
        if (last?.Kind == "descartar" && Alive(decisions, b).OrderBy(d => d.At).LastOrDefault() is { } alive) last = alive;
        if (last == null || last.Kind == "descartar") return Of("libre", null, null);
        if (b.Closed.LastOrDefault(c => c.Broker == b.Broker && c.Position.ExitAt >= last.At) is { } done) return Of("cerrada", "Operación cerrada", $"Resultado {done.Position.RealizedPnl:+0.00;−0.00} USD. Volver a entrar es una decisión nueva.");
        if (last.Kind == "borrador") return Of("borrador", "Tenés un borrador sin enviar", last.Reason,
            spot is double p && last.Spot is double q && Math.Abs(p - q) >= 0.005 ? new() { string.Create(Es, $"SPY pasó de {q:N2} a {p:N2}.") } : null);
        var changes = new List<string>();
        if (DateOnly.TryParse(last.ReviewOn, System.Globalization.CultureInfo.InvariantCulture, out var due) && due <= today) changes.Add($"Llegó la fecha de revisión ({due:dd/MM}).");
        if (situations != null)
        {
            List<string> on = situations.Except(last.Situations).ToList(), off = last.Situations.Except(situations).ToList();
            // Se nombra lo que cambió: «una situación nueva» no dice qué mirar. Lo que ya no está puede no tener título.
            string Named(List<string> ids) => string.Join(", ", ids.Select(i => titles?.GetValueOrDefault(i)).Where(t => !string.IsNullOrWhiteSpace(t)).Take(3));
            if (on.Count > 0) changes.Add(Named(on) is { Length: > 0 } names ? $"Nuevo: {names}{(on.Count > 3 ? $" y {on.Count - 3} más" : "")}." : on.Count == 1 ? "Apareció una situación nueva." : $"Aparecieron {on.Count} situaciones nuevas.");
            if (off.Count > 0) changes.Add(off.Count == 1 ? "Una situación dejó de estar." : $"{off.Count} situaciones dejaron de estar.");
        }
        string? until = string.IsNullOrWhiteSpace(last.ReviewIf) ? null : " Lo reviso si: " + last.ReviewIf;
        string? moved = spot is double s && last.Spot is double w ? $"SPY {(s / w - 1) * 100:+0.0;−0.0;0.0} % desde entonces. " : null;
        return changes.Count == 0 ? Of("esperando", "Seguimos esperando", moved + last.Reason + until) : Of("cambio", "Cambió algo desde que decidiste esperar", moved + last.Reason + until, changes);
    }

    /// <summary>Qué hizo SPY 1, 5 y 20 ruedas después de cada decisión. Null: todavía no pasó. No es el resultado de una operación.</summary>
    public static DecisionHistory History(List<TradeDecision> decisions, IReadOnlyList<DailyBar> spy)
    {
        var index = spy.Select((b, i) => (b.Date, i)).ToDictionary(x => x.Date, x => x.i); var outcomes = new List<DecisionOutcome>();
        foreach (var d in decisions)
        {
            if (d.Session == null || !index.TryGetValue(d.Session, out int i)) continue;
            double? After(int n) => i + n < spy.Count && !spy[i].Doubtful && !spy[i + n].Doubtful ? Math.Round((spy[i + n].Close / spy[i].Close - 1) * 100, 2) : null;
            outcomes.Add(new(d.Id, d.Session, d.Kind, spy[i].Close, After(1), After(5), After(20)));
        }
        // Dos decisiones iguales en la misma rueda son un solo caso.
        var cases = outcomes.GroupBy(o => (o.Session, o.Kind)).Select(g => g.Last()).ToList();
        var summary = cases.GroupBy(o => o.Kind).SelectMany(g => new (int N, Func<DecisionOutcome, double?> Of)[] { (1, o => o.After1Pct), (5, o => o.After5Pct), (20, o => o.After20Pct) }.Select(h =>
        {
            var v = g.Select(h.Of).Where(x => x != null).Select(x => x!.Value).OrderBy(x => x).ToList();
            return new OutcomeSummary(g.Key, h.N, v.Count, v.Count == 0 ? null : Math.Round((v[(v.Count - 1) / 2] + v[v.Count / 2]) / 2, 2), v.Count(x => x > 0));
        })).ToList();
        return new(decisions.OrderByDescending(d => d.At).ToList(), outcomes, summary);
    }
}
