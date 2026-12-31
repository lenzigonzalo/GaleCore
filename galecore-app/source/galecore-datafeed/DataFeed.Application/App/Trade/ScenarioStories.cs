using System.Globalization;

namespace DataFeed.Application.App.Trade;

/// <summary>Un recorrido antes de valuarlo: movimiento acumulado de SPY al cierre de cada rueda, en %.</summary>
internal record ScenarioDraft(string Id, string Name, string Why, ScenarioBasis Basis, List<ScenarioDay> Path);

/// <summary>
/// Arma los recorridos posibles hasta la última salida. Cada tamaño sale de la cadena, de la historia o del trader; si falta la fuente, ese recorrido no existe.
/// </summary>
internal static class ScenarioStories
{
    public const string Calm = "quieto";
    private static string S(DateOnly d) => d.ToString("yyyy-MM-dd", CultureInfo.InvariantCulture);
    private static string D(DateOnly d) => d.ToString("dd/MM", CultureInfo.InvariantCulture);

    /// <summary>El día en que se siente: lo que sale con la rueda ya cerrada, al día siguiente. Igual que en los eventos que atraviesa la salida.</summary>
    private static DateOnly? Felt(TradeEvent e) => ReviewPricing.Day(e.Date) is DateOnly d ? TimeSpan.TryParse(e.Time, CultureInfo.InvariantCulture, out var t) && t >= TradeMarket.CloseNy(d) ? d.AddDays(1) : d : null;

    /// <summary>Las ruedas desde la que sigue a la foto hasta la última salida.</summary>
    public static List<DateOnly> Sessions(DateOnly start, DateOnly end) => Enumerable.Range(1, Math.Max(0, end.DayNumber - start.DayNumber)).Select(start.AddDays).Where(PositionReview.Trades).ToList();

    public static (List<ScenarioDraft> Drafts, List<string> Missing) Pool(ScenarioMarket m, double spot, ScenarioMoves moves, ScenarioHistory history, List<DateOnly> days, IReadOnlyList<ScenarioOwnStory>? own)
    {
        var list = new List<ScenarioDraft>(); var missing = new List<string>(); int n = days.Count; var end = days[^1];
        var events = m.Events.Where(e => e.Kind is "macro" or "fed" or "balance").Select(e => (Event: e, Day: Felt(e))).Where(e => e.Day is DateOnly d && d >= days[0] && d <= end).Select(e => (e.Event, Day: e.Day!.Value)).DistinctBy(e => (e.Event.Name, e.Day)).ToList();
        var ex = PaperAccount.NextExDividend(moves.Start);
        List<string> On(DateOnly d, DateOnly before)
        {
            // Lo que cae en un día sin rueda se siente en la siguiente.
            var names = events.Where(e => e.Day <= d && e.Day > before).Select(e => e.Event.Name + (e.Event.Time is { Length: > 0 } t ? $" {t}" : " (sin hora)")).ToList();
            if (ex <= d && ex > before) names.Add("Ex-dividendo (fecha habitual, estimada)");
            return names;
        }
        void Add(string id, string name, string why, string kind, string text, double size, Func<int, double> move, int overnight = -1, int? window = null)
        {
            var (pct, windows, separate) = history.AsFar(window ?? n, size);
            list.Add(new(id, name, why, new(kind, Math.Round(size, 2), text, pct, windows, separate), days.Select((d, i) => { double v = move(i); return new ScenarioDay(S(d), Math.Round(spot * (1 + v / 100), 2), Math.Round(v, 2), i == overnight, On(d, i == 0 ? moves.Start : days[i - 1])); }).ToList()));
        }
        double Line(int i, int from, double a, int to, double b) => to == from ? b : a + (b - a) * (i - from) / (to - from);

        Add(Calm, "No pasa nada", "Cuánto se gana sólo por esperar, con SPY en el precio de hoy en cada cierre.", "sin_movimiento", "SPY queda en el precio de hoy.", 0, _ => 0);

        if (moves.Deviation(end) is { } all)
        {
            string text = $"Un desvío hasta el {D(end)} es {all.Pct:0.0} %: lo que descuentan las opciones según {all.From}. Neutral al riesgo.";
            Add("sube", "Sube de a poco", "Muestra si el lado de arriba aguanta una suba común.", "cadena", text, all.Pct, i => Line(i, -1, 0, n - 1, all.Pct));
            Add("baja", "Baja de a poco", "Muestra si el lado de abajo aguanta una baja común.", "cadena", text, -all.Pct, i => Line(i, -1, 0, n - 1, -all.Pct));
            Add("sube_fuerte", "Sube el doble", "Una suba grande y sin pausa hasta la salida.", "cadena", "Dos desvíos. " + text, 2 * all.Pct, i => Line(i, -1, 0, n - 1, 2 * all.Pct));
            Add("baja_fuerte", "Baja el doble", "Una baja grande y sin pausa hasta la salida.", "cadena", "Dos desvíos. " + text, -2 * all.Pct, i => Line(i, -1, 0, n - 1, -2 * all.Pct));
        }
        else missing.Add($"No hay vencimientos con precios que alcancen el {D(end)}: faltan las historias con el movimiento que descuenta el mercado.");

        // El giro va en el último dato con hora que deja al menos una rueda para volver; sin datos, en la mitad.
        var timed = events.Where(e => e.Event.Kind != "balance").ToList();
        int At(DateOnly d) => days.FindIndex(x => x >= d);
        var turns = timed.Select(e => (e.Event, Index: At(e.Day))).Where(e => e.Index >= 0 && e.Index < n - 1).ToList();
        if (n >= 3)
        {
            var last = turns.Count > 0 ? turns[^1] : (Event: null!, Index: Math.Max(1, n / 2)); int k = last.Index; string where = last.Event != null ? $"hasta el día de «{last.Event.Name}»" : "hasta la mitad del camino";
            if (moves.Deviation(days[k]) is { } half)
                foreach (int sign in new[] { -1, 1 })
                    Add(sign < 0 ? "baja_y_vuelve" : "sube_y_vuelve", sign < 0 ? "Baja y vuelve" : "Sube y vuelve", "Termina en el mismo precio que «No pasa nada», pero el camino puede sacarte antes.", "cadena",
                        $"Dos desvíos {where} ({D(days[k])}): {2 * half.Pct:0.0} %, según {half.From}. Neutral al riesgo.", sign * 2 * half.Pct, i => i <= k ? Line(i, -1, 0, k, sign * 2 * half.Pct) : Line(i, k, sign * 2 * half.Pct, n - 1, 0), window: k + 1);
        }

        // La sorpresa: todo el movimiento en la rueda del dato, con la bolsa cerrada si sale antes de abrir.
        var key = timed.Select(e => (e.Event, Index: At(e.Day))).Where(e => e.Index >= 0).Select(e => (e.Event, e.Index, Size: moves.OneSession(e.Index == 0 ? moves.Start : days[e.Index - 1], days[e.Index]))).Where(e => e.Size != null).OrderByDescending(e => e.Size!.Value.Pct).FirstOrDefault();
        if (key.Event != null)
        {
            bool before = TimeSpan.TryParse(key.Event.Time, CultureInfo.InvariantCulture, out var t) && t < new TimeSpan(9, 30, 0);
            foreach (int sign in new[] { -1, 1 })
                Add(sign < 0 ? "dato_baja" : "dato_sube", $"Sorpresa con {key.Event.Name}, {(sign < 0 ? "baja" : "sube")} y queda", $"Todo el movimiento cae en la rueda del {D(days[key.Index])}{(before ? ", antes de abrir" : "")}.", "cadena",
                    $"Dos desvíos de esa sola rueda: {2 * key.Size!.Value.Pct:0.0} %, según {key.Size.Value.From}. Incluye el movimiento común del día, no sólo el dato. Neutral al riesgo.", sign * 2 * key.Size.Value.Pct, i => i >= key.Index ? sign * 2 * key.Size.Value.Pct : 0, before ? key.Index : -1, 1);
        }

        foreach (bool down in new[] { true, false })
            if (history.OneInHundred(down) is { } jump)
                Add(down ? "salto_baja" : "salto_sube", down ? "Salto a la baja sin aviso" : "Salto al alza sin aviso", "Pasa de noche, en la próxima rueda: no hay precio intermedio donde salir.", "historia",
                    $"El movimiento diario que se superó en una de cada cien ruedas, sobre {jump.Sessions} desde el {history.Since}. Que ocurra entero de noche es un supuesto.", jump.Pct, _ => jump.Pct, 0, 1);
        if (!history.Enough) missing.Add("No hay historia diaria suficiente: faltan los saltos sin aviso y la comparación con ruedas pasadas.");

        foreach (var (o, j) in (own ?? Array.Empty<ScenarioOwnStory>()).Select((o, j) => (o, j)))
        {
            var nodes = o.Nodes.Select(x => (Index: ReviewPricing.Day(x.Date) is DateOnly d ? At(d) : -1, x.MovePct)).Where(x => x.Index >= 0).OrderBy(x => x.Index).ToList();
            if (nodes.Count == 0) { missing.Add($"«{o.Name}» no tiene ninguna fecha entre hoy y la salida."); continue; }
            var far = nodes.MaxBy(x => Math.Abs(x.MovePct));
            Add($"tuya_{j + 1}", o.Name, "La escribiste vos.", "supuesto_trader", "Supuesto tuyo; entre fechas va en línea recta.", far.MovePct, i =>
            {
                int b = nodes.FindIndex(x => x.Index >= i); if (b < 0) return nodes[^1].MovePct;
                return b == 0 ? Line(i, -1, 0, nodes[0].Index, nodes[0].MovePct) : Line(i, nodes[b - 1].Index, nodes[b - 1].MovePct, nodes[b].Index, nodes[b].MovePct);
            }, window: far.Index + 1);
        }
        return (list, missing);
    }
}
