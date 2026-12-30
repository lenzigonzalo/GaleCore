using System.Globalization;

namespace DataFeed.Application.App.Trade;

/// <summary>
/// Cómo cambia la volatilidad con la distancia al forward, medida en desvíos (log(strike/forward)/√plazo). Sirve para suponer que la curva acompaña a SPY. <c>Iv</c> en decimales.
/// </summary>
public record ReviewSmile(Func<double, double> Iv, double Low, double High, string Source)
{
    public double At(double x) => Iv(Math.Clamp(x, Low, High));

    /// <summary>La curva de la cadena entera, la misma con que se leen las probabilidades neutrales. Null si no se pudo ajustar.</summary>
    public static ReviewSmile? From(MarketImpliedView v) => v.Curve is not { } c || !(v.Days > 0) ? null
        : new(x => Math.Sqrt(c.W(x * Math.Sqrt(v.Days / 365)) / (v.Days / 365)), Math.Log(c.Lowest / c.Forward) / Math.Sqrt(v.Days / 365), Math.Log(c.Highest / c.Forward) / Math.Sqrt(v.Days / 365), "cadena completa");
}

/// <summary>Condición de la metodología sobre la estructura a las puntas, antes de comisiones. <c>NetUsd</c>: lo que queda si se ejecuta justo ahí.</summary>
public record OutcomeCondition(string Id, double GrossUsd, double NetUsd, string Rule);

/// <summary>Precios de SPY, en medios dólares. Null: sigue más allá de lo que se miró (±25 %).</summary>
public record PriceRange(double? From, double? To);

/// <summary>State: objetivo, stop o ninguno. <c>NetUsd</c>: resultado de cerrar ahí a las puntas, con comisiones.</summary>
public record OutcomeCell(double MovePct, double Spot, double NetUsd, string State);

/// <summary>
/// Con qué SPY se cumple cada condición ese día, si la volatilidad cambió <c>VolShift</c> puntos. <c>Regime</c>: «strike», cada opción conserva su volatilidad; «distancia», la curva
/// se corre con SPY.
/// </summary>
public record OutcomeRow(double VolShift, string Regime, List<PriceRange> Target, List<PriceRange> Stop, List<PriceRange> BetterThanClosingNow, List<OutcomeCell> Cells);

/// <summary>Role: hoy, mitad, salida_planificada, elegida o limite.</summary>
public record OutcomeDate(string Role, string Date, double DaysFromNow, List<OutcomeRow> Rows);

/// <summary>Un salto inmediato, sin poder salir en el medio. <c>WideNetUsd</c>: con la horquilla tres veces más ancha. <c>BeyondStopUsd</c>: cuánto peor que el stop.</summary>
public record OutcomeGap(double MovePct, double VolShift, double NetUsd, string State, double WideNetUsd, double? BeyondStopUsd);

/// <summary>Tres hechos distintos: SPY tocó un precio, la estructura cumplió la condición, se consiguió ejecutar.</summary>
public record OutcomeSignals(List<string> Underlying, List<string> Structure, List<string> Execution);

public record OutcomeInvalidation(string Id, string Text, double? Spot, double? NetNowUsd, double? NetAtExitUsd, string? Missing);

public record PositionOutcomesView
{
    public string Quality { get; init; } = "sin_calcular";
    public DateTime At { get; init; }
    public double? Spot { get; init; }
    public OutcomeCondition? Target { get; init; }
    public OutcomeCondition? Stop { get; init; }
    public double? CloseNowNetUsd { get; init; }
    public List<OutcomeDate> Dates { get; init; } = new();
    /// <summary>La salida por tiempo con SPY y volatilidad de hoy: es una cuenta, no lo que se espera.</summary>
    public double? TimeExitUnchangedUsd { get; init; }
    public List<OutcomeInvalidation> Invalidations { get; init; } = new();
    public List<OutcomeGap> Gaps { get; init; } = new();
    public OutcomeSignals? Signals { get; init; }
    /// <summary>Con qué frecuencia pasa cada cosa, si se puede sostener. Hoy no.</summary>
    public OutcomeEstimate Estimate { get; init; } = OutcomeEstimates.Current;
    public List<string> Assumptions { get; init; } = new();
    public List<string> Missing { get; init; } = new();
}

/// <summary>
/// Qué combinaciones de SPY, volatilidad y fecha cumplen el objetivo o el stop hasta la salida planificada (WS-0157). Es determinístico: no dice qué tan probable es cada una
/// ni el orden en que ocurrirían.
/// </summary>
public static class PositionOutcomes
{
    public const string Strike = "strike", Distance = "distancia", Target = "objetivo", Stop = "stop", Neither = "ninguno";
    // Los mismos ejes que la cuenta a la salida de Trade.
    private static readonly double[] Moves = { -8, -5, -3, -1, 0, 1, 3, 5 }, VolShifts = { -3, 0, 5, 10 };
    /// <summary>
    /// Saltos de una rueda con el cambio de volatilidad de 30 días que los acompañó: mediana de las ruedas parecidas de SPY, 2013–2025 (3, 13, 19, 49 y 21 casos). El de −10 %
    /// son tres ruedas de marzo de 2020: orienta, no mide.
    /// </summary>
    internal static readonly (double Move, double Vol)[] Jumps = { (-10, 22), (-5, 8), (-3, 5), (3, -3), (5, -4) };
    private const double Wide = 3, Reach = 0.25, Step = 0.0025;

    /// <summary>
    /// Las condiciones tal como las evalúa el motor: % de lo cobrado o de lo pagado, sobre el precio a las puntas y antes de comisiones. Sin cobro ni pago no hay porcentaje.
    /// </summary>
    public static (OutcomeCondition? Target, OutcomeCondition? Stop) Conditions(ReviewPosition p)
    {
        if (p.Entry.CashUsd is not double cash || Math.Abs(cash) < 0.01) return (null, null);
        bool credit = cash > 0; double size = Math.Abs(cash), fees = (p.Entry.FeeUsd ?? 0) + p.AssumedExitFeeUsd; string on = credit ? "de lo cobrado" : "de lo pagado";
        OutcomeCondition? C(string id, double? pct, int sign) => pct is double x ? new(id, Math.Round(sign * size * x / 100, 2), Math.Round(sign * size * x / 100 - fees, 2), $"{(sign > 0 ? "ganar" : "perder")} {x:0} % {on}, a las puntas y antes de comisiones") : null;
        return (C(Target, credit ? p.Rules.CreditTargetPct : p.Rules.DebitTargetPct, 1), C(Stop, credit ? p.Rules.CreditStopPct : p.Rules.DebitStopPct, -1));
    }

    public static PositionOutcomesView Build(ReviewPosition p, ReviewSnapshot? now, ReviewDates dates, DateTime at, IReadOnlyDictionary<string, ReviewSmile>? smiles = null)
    {
        var missing = new List<string>(); var notes = new List<string>(); var s = ReviewPricing.Read(p.Legs, now, missing, notes);
        if (p.Entry.CashUsd == null) missing.Add("entrada: falta lo cobrado o pagado");
        if (ReviewPricing.Day(dates.FirstExpiration) is DateOnly first && ReviewPricing.CloseOf(first) <= at) missing.Add("posición: ya venció una pata");
        var (target, stop) = Conditions(p);
        if (s == null || missing.Count > 0) return new() { At = at, Spot = now?.Spot, Target = target, Stop = stop, Missing = missing };
        var m = new Model(p, now!, s, smiles); double closeNow = PositionReview.CloseNow(p, now)!.Value;
        if (target == null) notes.Add("Esta metodología no define objetivo, o no hay cobro ni pago con qué medirlo.");
        if (stop == null) notes.Add("Esta metodología no define stop, o no hay cobro ni pago con qué medirlo.");
        string State(double gross) => stop != null && gross <= stop.GrossUsd ? Stop : target != null && gross >= target.GrossUsd ? Target : Neither;

        OutcomeRow Row(DateTime when, double shift, string regime)
        {
            double G(double spot) => m.Gross(spot, when, shift / 100, regime);
            return new(shift, regime, target == null ? new() : Ranges(x => G(x) - target.GrossUsd, s.Spot), stop == null ? new() : Ranges(x => stop.GrossUsd - G(x), s.Spot), Ranges(x => G(x) - m.Fees - closeNow, s.Spot),
                Moves.Select(v => { double spot = s.Spot * (1 + v / 100), g = G(spot); return new OutcomeCell(v, Math.Round(spot, 2), Math.Round(g - m.Fees, 0), State(g)); }).ToList());
        }
        var horizon = PositionReview.Horizon(dates, at); var when = new List<(string Role, DateTime At)> { ("hoy", now!.At) };
        // A mitad de camino, en una rueda: un domingo no hay precio.
        var middle = TradeMarket.TodayNy(now!.At + (horizon - now.At) / 2); while (!PositionReview.Trades(middle)) middle = middle.AddDays(1);
        if (ReviewPricing.CloseOf(middle) is var half && half > now.At.AddDays(0.5) && half < horizon) when.Add(("mitad", half));
        if (horizon > now.At) when.Add(("salida_planificada", horizon));
        // La que no manda se muestra igual: dice qué se resigna por salir antes.
        foreach (var (role, day) in new[] { ("elegida", dates.Chosen), ("limite", dates.MethodLimit) })
            if (day != dates.Planned && ReviewPricing.Day(day) is DateOnly d && ReviewPricing.CloseOf(d) is var c && c > horizon && d <= ReviewPricing.Day(dates.FirstExpiration)) when.Add((role, c));

        var gaps = Jumps.Select(j =>
        {
            double spot = s.Spot * (1 + j.Move / 100), g = m.Gross(spot, now.At, j.Vol / 100, Distance);
            return new OutcomeGap(j.Move, j.Vol, Math.Round(g - m.Fees), State(g), Math.Round(m.Gross(spot, now.At, j.Vol / 100, Distance, Wide) - m.Fees), stop != null && g < stop.GrossUsd ? Math.Round(stop.GrossUsd - g) : null);
        }).ToList();
        var invalid = (p.Thesis?.Conditions ?? Array.Empty<ThesisCondition>()).Where(c => c.Effect == "invalida").Select(c => c.Metric == "spy" && c.Threshold is > 0
            ? new OutcomeInvalidation(c.Id, c.Text, c.Threshold, Math.Round(m.Gross(c.Threshold.Value, now.At, 0, Distance) - m.Fees), Math.Round(m.Gross(c.Threshold.Value, horizon, 0, Distance) - m.Fees), null)
            : new OutcomeInvalidation(c.Id, c.Text, null, null, null, "no está escrita sobre el precio de SPY: no se le puede asignar un resultado")).ToList();
        notes.AddRange(new[]
        {
            "Cada fila cambia la volatilidad los mismos puntos en todas las patas. No dice qué tan probable es: una caída fuerte sin suba de volatilidad es poco realista.",
            "«strike»: cada opción conserva su volatilidad. «distancia»: la curva se corre con SPY y con el plazo. La realidad suele quedar entre las dos.",
            m.SmileNote, "La horquilla de cada pata es la de hoy; al entrar en el dinero suele ensancharse.",
            "Las fechas futuras se miran al cierre de la rueda. El motor puede actuar desde la apertura.",
            "Cumplir la condición un día no dice si otra se cumplió antes.",
        });
        return new()
        {
            Quality = PositionReview.Current(now) ? "ok" : "con_reservas", At = now.At, Spot = s.Spot, Target = target, Stop = stop, CloseNowNetUsd = Math.Round(closeNow, 2),
            Dates = when.Select(w => new OutcomeDate(w.Role, TradeMarket.TodayNy(w.At).ToString("yyyy-MM-dd", CultureInfo.InvariantCulture), Math.Round((w.At - now.At).TotalDays, 1), VolShifts.SelectMany(v => new[] { Row(w.At, v, Strike), Row(w.At, v, Distance) }).ToList())).ToList(),
            TimeExitUnchangedUsd = Math.Round(m.Gross(s.Spot, horizon, 0, Strike) - m.Fees), Invalidations = invalid, Gaps = gaps, Signals = Signals(p, now, s, m, target, stop, closeNow),
            Assumptions = notes.Distinct().Append(now.MarketOpen ? null : "Cotizaciones con el mercado cerrado.").Append(PositionReview.Old(now) ? PositionReview.OldNote(now) : null).OfType<string>().ToList(),
        };
    }

    private static OutcomeSignals Signals(ReviewPosition p, ReviewSnapshot now, ReviewState s, Model m, OutcomeCondition? target, OutcomeCondition? stop, double closeNow)
    {
        var a = p.Legs.Where(l => !l.IsStock && l.Units < 0).Select(l => $"El strike vendido {l.Name} está a {(l.Strike!.Value / s.Spot - 1) * 100:+0.0;−0.0} % de SPY. Tocarlo no cumple ninguna condición por sí solo.").ToList();
        if (a.Count == 0) a.Add("No hay strikes vendidos.");
        a.Add("Ninguna regla vigente mira un precio de SPY.");
        bool current = PositionReview.Current(now); string when = current ? "se cumple ahora" : "se cumplía con esos precios, que no son vigentes", at = current ? " ahora" : " con esos precios";
        double gross = closeNow + m.Fees, cross = ReviewPricing.Cross(p.Legs, now); var b = new List<string>(); var c = new List<string>();
        if (target != null) b.Add(gross >= target.GrossUsd ? $"El objetivo {when}." : $"Al objetivo le faltan {target.GrossUsd - gross:0} USD{(current ? "" : at)}.");
        if (stop != null)
        {
            b.Add(gross <= stop.GrossUsd ? $"El stop {when}." : $"Al stop le faltan {gross - stop.GrossUsd:0} USD{(current ? "" : at)}.");
            if (gross <= stop.GrossUsd && gross + cross > stop.GrossUsd) b.Add("A precio medio no se cumple: lo dispara la horquilla.");
        }
        c.Add($"Cruzar las puntas de las {p.Legs.Count} patas cuesta {cross:0} USD{at}; con la horquilla tres veces más ancha, {cross * Wide:0}.");
        if (stop != null && Math.Abs(stop.GrossUsd) > 0) c.Add($"Esa horquilla es {cross / Math.Abs(stop.GrossUsd) * 100:0} % de la pérdida que dispara el stop.");
        c.Add("Que se cumpla la condición no asegura ese precio: se revisa cada 5 minutos con la bolsa abierta, hay que confirmar la orden y de noche no se puede salir.");
        return new(a, b, c);
    }

    /// <summary>Tramos de SPY donde <paramref name="f"/> es ≥ 0, con el borde a 1 centavo y publicado en medios dólares.</summary>
    internal static List<PriceRange> Ranges(Func<double, double> f, double spot)
    {
        var list = new List<PriceRange>(); int n = (int)Math.Round(2 * Reach / Step); double X(int i) => spot * (1 - Reach + Step * i);
        static double Half(double v) => Math.Round(v * 2) / 2;
        double Edge(double a, double b) { bool ina = f(a) >= 0; while (b - a > 0.01) { double c = (a + b) / 2; if (f(c) >= 0 == ina) a = c; else b = c; } return Half((a + b) / 2); }
        bool inside = f(X(0)) >= 0, open = inside; double? from = null;
        for (int i = 1; i <= n; i++)
        {
            bool next = f(X(i)) >= 0; if (next == inside) continue;
            double edge = Edge(X(i - 1), X(i));
            if (next) { from = edge; open = true; } else { list.Add(new(from, edge)); from = null; open = false; }
            inside = next;
        }
        if (open) list.Add(new(from, null));
        return list;
    }

    /// <summary>La posición en otro momento: precio medio del modelo menos la horquilla de hoy.</summary>
    internal sealed class Model
    {
        private readonly ReviewPosition _p; private readonly ReviewState _s; private readonly double[] _half; private readonly ReviewSmile?[] _smile;
        public double Fees { get; }
        public string SmileNote { get; }

        public Model(ReviewPosition p, ReviewSnapshot now, ReviewState s, IReadOnlyDictionary<string, ReviewSmile>? smiles)
        {
            (_p, _s, Fees) = (p, s, (p.Entry.FeeUsd ?? 0) + p.AssumedExitFeeUsd);
            _half = p.Legs.Select((_, i) => now.Quotes[i] is { Usable: true } q ? (q.Ask!.Value - q.Bid!.Value) / 2 : 0).ToArray();
            var own = p.Legs.Where(l => !l.IsStock).Select(l => l.Expiration!).Distinct().ToDictionary(e => e, e => smiles != null && smiles.TryGetValue(e, out var x) ? x : Legs(p, s, e));
            _smile = p.Legs.Select(l => l.IsStock ? null : own[l.Expiration!]).ToArray();
            SmileNote = own.Values.All(x => x.Source != "patas") ? "La forma de la curva sale de la cadena completa." : "La forma de la curva sale sólo de los strikes de la posición: «distancia» es aproximada y más allá de ellos queda plana.";
        }

        /// <summary>Resultado antes de comisiones si se cierra a las puntas.</summary>
        public double Gross(double spot, DateTime at, double shift, string regime, double wide = 1) => Gross(spot, at, regime, _ => shift, wide);

        /// <summary>La volatilidad de cada pata cambia el mismo porcentaje, no los mismos puntos: así se midió el margen de los escenarios.</summary>
        public double GrossScaled(double spot, DateTime at, double scale) => Gross(spot, at, Strike, i => _s.Iv[i] * (scale - 1));

        private double Gross(double spot, DateTime at, string regime, Func<int, double> shift, double wide = 1)
        {
            double sum = _p.Entry.CashUsd!.Value;
            for (int i = 0; i < _p.Legs.Count; i++)
            {
                var l = _p.Legs[i]; double unit = l.IsStock ? spot : ReviewPricing.Unit(l, spot, at, Iv(i, spot, at, shift(i), regime), _s.Carry[i]);
                sum += l.Units * unit - Math.Abs(l.Units) * Math.Min(_half[i] * wide, unit);
            }
            return sum;
        }

        private double Iv(int i, double spot, DateTime at, double shift, string regime)
        {
            double iv = _s.Iv[i]; var l = _p.Legs[i]; double t = ReviewPricing.Years(l, at);
            if (regime == Distance && t > 0) iv += _smile[i]!.At(X(l, spot, at, _s.Carry[i])) - _smile[i]!.At(X(l, _s.Spot, _s.At, _s.Carry[i]));
            return Math.Max(ReviewPricing.MinIv, iv + shift);
        }

        private static double X(ReviewLeg l, double spot, DateTime at, double carry) { double t = Math.Max(1.0 / 365, ReviewPricing.Years(l, at)); return (Math.Log(l.Strike!.Value / spot) - carry * t) / Math.Sqrt(t); }

        /// <summary>Con las patas solas: una recta entre strikes vecinos y plana afuera.</summary>
        private static ReviewSmile Legs(ReviewPosition p, ReviewState s, string expiration)
        {
            var pts = p.Legs.Select((l, i) => (l, i)).Where(x => x.l.Expiration == expiration).Select(x => (X: X(x.l, s.Spot, s.At, s.Carry[x.i]), V: s.Iv[x.i])).GroupBy(x => Math.Round(x.X, 9)).Select(g => (X: g.Key, V: g.Average(q => q.V))).OrderBy(x => x.X).ToList();
            double F(double x)
            {
                for (int k = 1; k < pts.Count; k++) if (x <= pts[k].X) return pts[k - 1].V + (pts[k].V - pts[k - 1].V) * (x - pts[k - 1].X) / (pts[k].X - pts[k - 1].X);
                return pts[^1].V;
            }
            return new(F, pts[0].X, pts[^1].X, "patas");
        }
    }
}
