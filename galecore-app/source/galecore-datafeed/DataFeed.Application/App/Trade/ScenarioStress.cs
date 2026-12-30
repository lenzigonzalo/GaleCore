using System.Globalization;

namespace DataFeed.Application.App.Trade;

public record StressRequest
{
    public string Underlying { get; init; } = TradeUniverse.Spy;
    public List<ScenarioStructure> Structures { get; init; } = new();
}

/// <summary>Un golpe inmediato, sin poder salir en el medio. <c>Kind</c>: caida, volatilidad o las_dos.</summary>
public record StressShock(string Id, string Kind, string Text, double MovePct, double VolPoints, string Basis);

/// <summary>Cambio en USD contra cerrar ahora. <c>OpenUsd</c>: lo que ya está abierto; <c>NewUsd</c>: lo que agrega lo nuevo. Null: falta valuar algo, y no es cero.</summary>
public record StressRow(string ShockId, double? OpenUsd, double? NewUsd, double? TotalUsd, List<StressPart> Parts);

public record StressPart(string PositionId, double? ChangeUsd, double? NetUsd);

/// <summary>
/// Cuatro medidas que no se suman entre sí: pérdida máxima del contrato, poder de compra (lo dice el bróker), nocional de lo vendido y pérdida en el peor golpe de esta tabla.
/// </summary>
public record StressPosition
{
    public string Id { get; init; } = "";
    public string Name { get; init; } = "";
    public string World { get; init; } = "";
    public bool New { get; init; }
    public List<ReviewLeg> Legs { get; init; } = new();
    public ReviewBound MaxLoss { get; init; } = null!;
    public double? BuyingPowerUsd { get; init; }
    public string BuyingPowerNote { get; init; } = "Lo define el bróker al recibir la orden: acá no se estima.";
    public double? NotionalUsd { get; init; }
    public double? StressLossUsd { get; init; }
    public ReviewGreeks? Greeks { get; init; }
    public string? Missing { get; init; }
}

public record StressRepeat(string Kind, string What, List<string> Positions);

public record StressView
{
    public string Quality { get; init; } = "sin_calcular";
    public string Underlying { get; init; } = "";
    public DateTime At { get; init; }
    public string Source { get; init; } = "";
    public double? Spot { get; init; }
    public List<StressPosition> Included { get; init; } = new();
    public List<string> Excluded { get; init; } = new();
    public List<StressShock> Shocks { get; init; } = new();
    public List<StressRow> Rows { get; init; } = new();
    public double? OpenMaxLossUsd { get; init; }
    public double? TotalMaxLossUsd { get; init; }
    public List<StressRepeat> Repeated { get; init; } = new();
    public string Reads { get; init; } = "";
    public List<string> Assumptions { get; init; } = new();
    public List<string> Missing { get; init; } = new();
}

/// <summary>Qué le pasa a todo junto si SPY cae, si sube la volatilidad y si pasan las dos cosas (WS-0157). Usa los mismos saltos que la revisión de una posición: mismo golpe, mismo importe.</summary>
public static class ScenarioStress
{
    public static IReadOnlyList<StressShock> Shocks { get; } = PositionOutcomes.Jumps.Where(j => j.Move is -5 or -10).OrderByDescending(j => j.Move).SelectMany(j => new StressShock[]
    {
        new($"caida_{-j.Move:0}", "caida", $"SPY cae {-j.Move:0} %", j.Move, 0, "Sirve para separar el efecto. Una caída así sin suba de volatilidad es poco realista."),
        new($"volatilidad_{-j.Move:0}", "volatilidad", $"La volatilidad sube {j.Vol:0} puntos", 0, j.Vol, "Sirve para separar el efecto."),
        new($"las_dos_{-j.Move:0}", "las_dos", $"SPY cae {-j.Move:0} % y la volatilidad sube {j.Vol:0} puntos", j.Move, j.Vol, j.Move == -10 ? "Mediana de sólo 3 ruedas, de marzo de 2020: orienta, no mide." : "Mediana de las 13 ruedas parecidas de SPY, 2013 a 2025."),
    }).ToList();

    /// <param name="open">Lo que ya está abierto. </param>
    /// <param name="added">Lo que se está pensando sumar.</param>
    /// <param name="excluded">Qué quedó afuera y por qué: lo sabe quien llama.</param>
    /// <param name="paperKnown">False: no se pudo saber si hay una posición Paper abierta. Entonces lo abierto y el total no se saben, y no son cero.</param>
    public static StressView Build(ScenarioMarket m, IReadOnlyList<ScenarioCase> open, IReadOnlyList<ScenarioCase> added, IReadOnlyList<string> excluded, bool paperKnown = true)
    {
        var view = new StressView { Underlying = m.Underlying, At = m.At, Source = m.Source, Spot = m.Spot, Excluded = excluded.ToList(), Shocks = Shocks.ToList() };
        if (m.Underlying != TradeUniverse.Spy) return view with { Missing = new() { $"Hoy sólo SPY tiene datos completos: para {m.Underlying} no se calcula nada." } };
        var notes = new List<string>(); var missing = new List<string>(m.EventsMissing); if (!paperKnown) missing.Add(NoPaper(false)); var smiles = m.Curves.Select(c => (c.Key, Smile: ReviewSmile.From(c.Value))).Where(c => c.Smile != null).ToDictionary(c => c.Key, c => c.Smile!); bool reserve = false;
        var all = open.Select(c => (Case: c, New: false)).Concat(added.Select(c => (Case: c, New: true))).Select(x =>
        {
            var p = x.Case.Position; var photo = Scenarios.PhotoOf(p.Legs, m); var why = new List<string>(); var s = ReviewPricing.Read(p.Legs, photo, why, notes);
            if (p.Entry.CashUsd == null) why.Add("entrada: falta lo cobrado o pagado");
            string? bad = photo == null ? "falta la cadena de un vencimiento" : why.Count > 0 ? string.Join("; ", why) : null; double? close = bad == null ? PositionReview.CloseNow(p, photo) : null; var model = bad == null ? new PositionOutcomes.Model(p, photo!, s!, smiles) : null;
            if (photo != null && !PositionReview.Current(photo)) { reserve = true; notes.Add(PositionReview.OldNote(photo)); }
            return (x.Case, x.New, Bad: bad, Close: close, Model: model, State: s);
        }).ToList();
        double? Change(PositionOutcomes.Model? k, double? close, StressShock h) => k == null || m.Spot is not double spot ? null : k.Gross(spot * (1 + h.MovePct / 100), m.At, h.VolPoints / 100, PositionOutcomes.Distance) - k.Fees - close;
        var rows = Shocks.Select(h =>
        {
            var parts = all.Select(a => (a.New, Part: new StressPart(a.Case.Id, R(Change(a.Model, a.Close, h)), R(Change(a.Model, a.Close, h) + a.Close)))).ToList();
            double? Sum(IEnumerable<StressPart> x) { var l = x.ToList(); return l.Any(q => q.ChangeUsd == null) ? null : R(l.Sum(q => q.ChangeUsd!.Value)); }
            return new StressRow(h.Id, paperKnown ? Sum(parts.Where(q => !q.New).Select(q => q.Part)) : null, Sum(parts.Where(q => q.New).Select(q => q.Part)), paperKnown ? Sum(parts.Select(q => q.Part)) : null, parts.Select(q => q.Part).ToList());
        }).ToList();
        var included = all.Select(a =>
        {
            var p = a.Case.Position; var (_, worst) = PositionReview.Bounds(p.Legs, p.Entry.CashUsd, p.Entry.FeeUsd ?? 0, p.AssumedExitFeeUsd, a.Close); var hits = rows.Select(r => r.Parts.Single(q => q.PositionId == a.Case.Id).ChangeUsd).ToList();
            return new StressPosition
            {
                Id = a.Case.Id, Name = a.Case.Name, World = p.World, New = a.New, Legs = p.Legs.ToList(), MaxLoss = worst, Missing = a.Bad, Greeks = a.State == null ? null : ReviewPricing.Greeks(p.Legs, a.State), StressLossUsd = hits.Any(h => h == null) ? null : Math.Min(0, hits.Min()!.Value),
                NotionalUsd = p.Legs.Any(l => l.Units < 0) ? Math.Round(p.Legs.Where(l => l.Units < 0).Sum(l => -l.Units * (l.Strike ?? m.Spot ?? 0)), 0) : 0,
            };
        }).ToList();
        double? Max(IEnumerable<StressPosition> x) { var l = x.ToList(); return l.Any(q => q.MaxLoss.TotalUsd == null) ? null : R(l.Sum(q => q.MaxLoss.TotalUsd!.Value)); }
        var dates = all.ToDictionary(a => a.Case.Id, a => PositionReview.Dates(a.Case.Position, m.At));
        var repeated = all.SelectMany(a => a.Case.Position.Legs.Where(l => !l.IsStock).Select(l => l.Expiration!).Distinct().Select(e => (Kind: "vencimiento", What: e, a.Case.Id)))
            .Concat(all.SelectMany(a => PositionReview.Events(a.Case.Position, dates[a.Case.Id], m.Events, m.EventsMissing, m.At).Crossed.Select(e => (Kind: "evento", What: $"{e.Name} ({e.Date})", a.Case.Id))))
            .GroupBy(x => (x.Kind, x.What)).Where(g => g.Count() > 1).Select(g => new StressRepeat(g.Key.Kind, g.Key.What, g.Select(x => x.Id).ToList())).ToList();
        var both = rows.First(r => r.ShockId == "las_dos_5");
        string reads = all.Count == 0 ? paperKnown ? "No hay posiciones para medir." : NoPaper(false) : !paperKnown ? "No se puede sumar todo: no se sabe si hay una posición Paper abierta." : both.TotalUsd is not double total ? "No se puede sumar todo: falta valuar alguna posición." : $"Con SPY 5 % abajo y la volatilidad 8 puntos arriba, todo junto cambia {total:+0;−0} USD contra cerrar ahora"
            + (open.Count > 0 && added.Count > 0 ? $": {both.OpenUsd:+0;−0} de lo abierto y {both.NewUsd:+0;−0} de lo nuevo." : ".");
        notes.AddRange(new[] { "Los golpes son inmediatos y se miden a las puntas de hoy, con la curva acompañando a SPY. En una caída real la horquilla se ensancha.", "La caída sola puede costar más que las dos cosas juntas: con los strikes ya pasados, más volatilidad acerca la estructura a la mitad de su ancho.", "Nocional: strike por cantidad de cada opción vendida. Incluye los dos lados de un condor, aunque no puedan perder a la vez.", "La suma de pérdidas máximas supone que todas las posiciones terminan en su peor punto a la vez: es un tope." });
        return view with
        {
            Quality = all.Count == 0 || all.All(a => a.Model == null) ? "sin_calcular" : reserve || !paperKnown || all.Any(a => a.Bad != null) ? "con_reservas" : "ok", Included = included, Rows = rows, OpenMaxLossUsd = paperKnown ? Max(included.Where(i => !i.New)) : null, TotalMaxLossUsd = paperKnown ? Max(included) : null, Repeated = repeated, Reads = reads,
            Assumptions = notes.Distinct().ToList(), Missing = missing.Concat(all.Where(a => a.Bad != null).Select(a => $"{a.Case.Name}: {a.Bad}")).Distinct().ToList(),
        };
    }

    /// <summary>Por qué no entra una posición Paper: no la hay, o no se sabe.</summary>
    public static string NoPaper(bool known) => known ? "Paper: no hay una posición abierta." : "Paper: no hay carpeta de datos y no se sabe si hay una posición abierta.";

    private static double? R(double? v) => v is double x ? Math.Round(x, 2) : null;
}
