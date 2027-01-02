using System.Globalization;
using DataFeed.Application.App.Shared;

namespace DataFeed.Application.App.Trade;

/// <summary>
/// «Si entro hoy y salgo el día que elegí, ¿qué puede pasar en el medio, cuánto gano o pierdo y qué me haría salir?» (WS-0157). Funciones puras: reciben patas, cadena y horizonte;
/// no leen, no guardan, no recomiendan ni preparan órdenes. Cada importe sale de <see cref="ReviewPricing"/> y <see cref="PositionOutcomes"/>, igual que en la revisión.
/// </summary>
public static class Scenarios
{
    public const int MaxStructures = 4, MaxStories = 6, MinStories = 4;
    private const string ByDate = "fecha", Clear = "claro", Ambiguous = "ambiguo", Between = "entre_cierres";
    private static string S(DateOnly d) => d.ToString("yyyy-MM-dd", CultureInfo.InvariantCulture);
    private static string D(string date) => ReviewPricing.Day(date) is DateOnly d ? d.ToString("dd/MM", CultureInfo.InvariantCulture) : date;
    private static string Usd(double v) => $"{(v < 0 ? "−" : "+")}{Math.Abs(v):0} USD";

    // ── Entrada ──

    /// <summary>Por qué ese pedido no se puede calcular; null si se puede.</summary>
    public static string? Problem(ScenarioRequest r, DateTime at)
    {
        if (r.Structures == null || r.Structures.Any(s => s == null)) return "Hay una estructura vacía.";
        if (r.Structures.Count == 0 && !r.IncludeOpen) return "Falta al menos una estructura.";
        if (r.Structures.Count > MaxStructures) return $"Se comparan hasta {MaxStructures} estructuras a la vez.";
        if (r.Structures.Any(s => string.IsNullOrWhiteSpace(s.Id)) || r.Structures.Select(s => s.Id).Distinct().Count() != r.Structures.Count) return "Cada estructura necesita un identificador distinto.";
        if (r.NextDecisionOn != null && ReviewPricing.Day(r.NextDecisionOn) == null) return "La próxima decisión va como AAAA-MM-DD.";
        if (r.Own is { Count: > 1 } || r.Own?.Any(o => o == null || string.IsNullOrWhiteSpace(o.Name) || o.Name.Length > 60 || o.Nodes is not { Count: >= 1 and <= 12 } || o.Nodes.Any(n => n == null || ReviewPricing.Day(n.Date) == null || !(Math.Abs(n.MovePct) <= 25))) == true) return "Tu historia necesita nombre y entre 1 y 12 fechas, con movimientos de hasta 25 %. Va una por pedido.";
        return r.Structures.Select(s => LegsProblem(s, at)).FirstOrDefault(x => x != null);
    }

    private static string? LegsProblem(ScenarioStructure s, DateTime at)
    {
        var today = TradeMarket.TodayNy(at);
        if (s.Legs is not { Count: >= 1 and <= 8 }) return $"«{s.Id}»: van de una a ocho patas.";
        foreach (var l in s.Legs)
        {
            if (l == null || l.Side is not ("BUY" or "SELL") || l.Type is not ("PUT" or "CALL" or "STOCK") || !(l.Quantity is > 0 and <= 100_000) || !(l.Multiplier is > 0 and <= 1000)) return $"«{s.Id}»: una pata no se entiende.";
            if (!l.IsStock && (!(l.Strike > 0) || ReviewPricing.Day(l.Expiration) is not DateOnly d || d < today)) return $"«{s.Id}»: cada opción necesita strike y un vencimiento que no haya pasado.";
            // Sin feriados cargados no se pueden contar las ruedas, y recorrerlas día por día no termina.
            if (!l.IsStock && NyseCalendar.Kind(ReviewPricing.Day(l.Expiration)!.Value) == NyseDay.Unknown) return $"«{s.Id}»: no hay calendario de ruedas para {l.Expiration![..4]}, no se puede calcular hasta ese vencimiento.";
        }
        if (s.Legs.All(l => l.IsStock)) return $"«{s.Id}»: hace falta al menos una opción.";
        if (s.Gestion?.Problem is { } bad) return $"«{s.Id}»: {bad}";
        if (s.ExitOn != null && (ReviewPricing.Day(s.ExitOn) is not DateOnly e || e < today)) return $"«{s.Id}»: la fecha de salida va como AAAA-MM-DD y de hoy en adelante.";
        if (s.Open && s.EntryCashUsd == null) return $"«{s.Id}»: para comparar seguir contra cerrar falta lo cobrado o pagado al entrar.";
        if (s.Open && s.Gestion?.TermPct != null && s.EntryAt == null) return $"«{s.Id}»: para salir a una parte del plazo falta la fecha de entrada; contada desde hoy, la salida se correría todos los días.";
        return new[] { s.EntryCashUsd, s.EntryFeeUsd }.Any(v => v is double x && !double.IsFinite(x)) || s.EntryFeeUsd < 0 ? $"«{s.Id}»: un importe no es válido." : null;
    }

    private static double Fees(IReadOnlyList<ReviewLeg> legs) => Math.Round(legs.Where(l => !l.IsStock).Sum(l => l.Quantity) * TradeStructures.Terms.PerContractUsd + TradeStructures.Terms.PerOrderUsd, 2);

    /// <summary>De la estructura pedida a la posición que valúa la revisión. Sin precio de entrada va el ejecutable: vender a la compra y comprar a la venta.</summary>
    public static ScenarioCase CaseOf(ScenarioStructure s, ScenarioMarket m)
    {
        var photo = PhotoOf(s.Legs, m); double fee = Fees(s.Legs); var p = new ReviewPosition { Id = s.Id, World = "analisis", Legs = s.Legs };
        double? natural = PositionReview.Quoted(p, photo) ? Math.Round(-ReviewPricing.MidValue(s.Legs, photo!) - ReviewPricing.Cross(s.Legs, photo!), 2) : null;
        int dte = s.Legs.Where(l => !l.IsStock).Min(l => ReviewPricing.Day(l.Expiration)!.Value.DayNumber) - TradeMarket.TodayNy(s.EntryAt ?? m.At).DayNumber;
        p = p with { Entry = new(s.EntryAt ?? (s.Open ? null : m.At), s.EntryCashUsd ?? natural, s.EntryFeeUsd ?? fee, s.EntryFeeUsd != null), AssumedExitFeeUsd = fee, ChosenExit = s.ExitOn, Rules = s.Gestion?.Rules(dte) ?? ReviewRules.None };
        return new(s.Id, s.Name ?? s.Id, p, s.Open, NotOperable(p, photo, m, s.Open));
    }

    /// <summary>La posición Paper entra sola: si el pedido la repite, no se cuenta dos veces. Problem: otra estructura usa su identificador.</summary>
    public static (List<ScenarioStructure> Kept, string? Problem) Apart(List<ScenarioStructure> asked, ReviewPosition? held, List<string> notes)
    {
        if (held == null) return (asked, null);
        var kept = asked.Where(s => !(s.Open && s.Legs.Count == held.Legs.Count && s.Legs.All(held.Legs.Contains) && held.Legs.All(s.Legs.Contains))).ToList();
        if (kept.Count < asked.Count) notes.Add("Mandaste la posición Paper abierta y ya entra sola: se cuenta una vez, con los datos del libro.");
        return (kept, kept.Any(s => s.Id == held.Id) ? $"«{held.Id}» es el identificador de la posición Paper abierta: usá otro." : null);
    }

    /// <summary>Por qué Paper no la dejaría enviar aunque acá se analice: su forma y los mismos controles que una orden.</summary>
    public static List<string> NotOperable(ReviewPosition p, ReviewSnapshot? photo, ScenarioMarket m, bool open)
    {
        var why = new List<string>();
        if (open) why.Add("Ya está abierta.");
        if (p.Legs.Where(l => !l.IsStock).Select(l => l.Expiration).Distinct().Count() > 1) why.Add("Paper opera un solo vencimiento.");
        if (p.Legs.Any(l => l.IsStock)) why.Add("Paper no opera acciones.");
        if (p.Legs.Count > 4) why.Add("Paper opera hasta cuatro patas.");
        if (p.Legs.Any(l => l.Quantity != 1 || l.Multiplier != 100)) why.Add("Paper opera un contrato por pata.");
        bool priced = photo != null && PositionReview.Quoted(p, photo); if (!priced) why.Add("Falta el precio de alguna pata.");
        if (priced && why.Count == 0)
        {
            var chain = m.Quotes[p.Legs[0].Expiration!]; var legs = p.Legs.Select(l => new StructureLeg(l.Side, l.Type == "PUT" ? "P" : "C", l.Strike!.Value)).ToList(); double limit = p.Entry.CashUsd!.Value / 100;
            try
            {
                var v = PaperCycle.Priced(SearchBuild.NameOf(p.Legs), legs, chain, null); if (Math.Abs(v.Credit - limit) >= 0.005) v = PaperCycle.Priced(v.Structure, legs, chain, limit);   // con el precio que eligió
                why.AddRange(PaperEntry.Blocks(v, chain, photo!, m.Paper, m.Quotes.Values.Max(q => q.AsOf) ?? m.At));
                return why;
            }
            catch (PracticeException ex) { why.Add(ex.Message); }
        }
        if (priced && !PositionReview.Current(photo!)) why.Add(PositionReview.OldNote(photo!));
        return why;
    }

    /// <summary>Null: falta la cadena de algún vencimiento.</summary>
    public static ReviewSnapshot? PhotoOf(IReadOnlyList<ReviewLeg> legs, ScenarioMarket m)
    {
        var need = legs.Where(l => !l.IsStock).Select(l => l.Expiration!).Distinct().ToList();
        if (need.Count == 0 || need.Any(e => !m.Quotes.ContainsKey(e))) return null;
        return PositionReviewAdapter.Photo(legs, need.ToDictionary(e => e, e => m.Quotes[e])) with { Spot = m.Spot, MarketOpen = m.MarketOpen, Source = m.Source };
    }

    /// <summary>Cada cadena entera tarda segundos: las de las patas y las que rodean la salida alcanzan.</summary>
    private const int MaxCurves = 6;
    /// <summary>Los vencimientos de las patas y, para medir el camino, los que rodean la salida planificada de cada una entre los que ya mira el tablero.</summary>
    public static List<string> Needed(IReadOnlyList<ScenarioCase> cases, IEnumerable<string> known, DateTime at)
    {
        var own = cases.SelectMany(c => c.Position.Legs).Where(l => !l.IsStock).Select(l => l.Expiration!).Distinct().OrderBy(e => e, StringComparer.Ordinal).ToList(); string today = TradeMarket.TodayNy(at).ToString("yyyy-MM-dd"); var all = known.Concat(own).Where(e => string.CompareOrdinal(e, today) > 0).Distinct().OrderBy(e => e, StringComparer.Ordinal).ToList();
        var dates = cases.Select(c => PositionReview.Dates(c.Position, at).PlannedSession).OfType<string>().Where(d => string.CompareOrdinal(d, today) > 0).Distinct().ToList();
        return own.Concat(dates.SelectMany(d => new[] { all.LastOrDefault(e => string.CompareOrdinal(e, d) <= 0), all.FirstOrDefault(e => string.CompareOrdinal(e, d) >= 0) })).OfType<string>().Distinct().Take(MaxCurves).ToList();
    }

    // ── Cuenta ──

    /// <summary>Una estructura lista para valuar en cualquier recorrido.</summary>
    private sealed class Track(ScenarioCase c, ReviewDates dates, PositionOutcomes.Model model, OutcomeCondition? target, OutcomeCondition? stop, double closeNow, double spot, int last, DateOnly start)
    {
        public ScenarioCase Case => c; public ReviewDates Dates => dates; public PositionOutcomes.Model Model => model; public OutcomeCondition? Target => target; public OutcomeCondition? Stop => stop; public double CloseNow => closeNow; public double Spot => spot; public DateOnly Start => start;
        /// <summary>Índice de la rueda de salida.</summary>
        public int Last => last;
        public string State(double gross) => stop != null && gross <= stop.GrossUsd ? PositionOutcomes.Stop : target != null && gross >= target.GrossUsd ? PositionOutcomes.Target : PositionOutcomes.Neither;
        /// <summary>El resultado de cerrar ahora que se muestra: el del libro si la posición está abierta. Los recorridos parten de la foto.</summary>
        public double Shown => c.Position.BookNetUsd ?? closeNow;
        public double Gross(double at, DateOnly day, double scale) => model.GrossScaled(at, ReviewPricing.CloseOf(day), scale);
    }

    public static ScenariosView Build(ScenarioMarket m, IReadOnlyList<ScenarioCase> cases, IReadOnlyList<ScenarioOwnStory>? own = null, string? nextDecisionOn = null)
    {
        var view = new ScenariosView { Underlying = m.Underlying, At = m.At, Source = m.Source, Spot = m.Spot };
        if (m.Underlying != TradeUniverse.Spy) return view with { Missing = new() { $"Hoy sólo SPY tiene cadena, historia y calendario completos: para {m.Underlying} no se calcula nada." } };
        if (m.Spot is not > 0) return view with { Missing = new() { "SPY no cotizó en esa lectura." }, Cases = cases.Select(c => Blank(c, m, "SPY no cotizó en esa lectura")).ToList() };
        double spot = m.Spot.Value; var moves = new ScenarioMoves(m.Curves.Values, m.At); var history = new ScenarioHistory(m.History); var missing = new List<string>(m.EventsMissing); var notes = new List<string>();
        var dates = cases.ToDictionary(c => c.Id, c => PositionReview.Dates(c.Position, m.At));
        // El recorrido llega hasta la última salida de las que se pueden valuar: una que no se puede no cambia las historias de las demás.
        var days = new List<DateOnly>();
        var tracks = new List<Track>(); var blank = new Dictionary<string, string>(); bool doubtful = false;
        foreach (var c in cases)
        {
            var photo = PhotoOf(c.Position.Legs, m); var why = new List<string>(); var state = ReviewPricing.Read(c.Position.Legs, photo, why, notes); var mine = ReviewPricing.Day(dates[c.Id].PlannedSession) is DateOnly end ? ScenarioStories.Sessions(moves.Start, end) : new(); int last = mine.Count - 1;
            if (c.Position.Entry.CashUsd == null) why.Add("entrada: falta lo cobrado o pagado");
            if (last < 0) why.Add("salida: es hoy o ya pasó, no queda recorrido");
            if (photo == null || state == null || why.Count > 0) { blank[c.Id] = photo == null ? "falta la cadena de un vencimiento" : string.Join("; ", why); continue; }
            if (mine.Count > days.Count) days = mine;
            doubtful |= !PositionReview.Current(photo); if (!PositionReview.Current(photo)) notes.Add(PositionReview.OldNote(photo));
            var (target, stop) = PositionOutcomes.Conditions(c.Position); tracks.Add(new(c, dates[c.Id], new(c.Position, photo, state, Smiles(m)), target, stop, PositionReview.CloseNow(c.Position, photo)!.Value, spot, last, moves.Start));
        }
        var stories = new List<ScenarioStory>(); var dropped = new List<ScenarioDropped>();
        if (tracks.Count > 0)
        {
            var (drafts, without) = ScenarioStories.Pool(m, spot, moves, history, days, own); missing.AddRange(without);
            var all = drafts.Select(d => new ScenarioStory(d.Id, d.Name, d.Why, d.Basis, d.Path, tracks.Select(t => Walk(t, d, days)).ToList())).ToList();
            (stories, dropped) = Choose(all);
            notes.Add($"Las historias llegan al {D(S(days[^1]))}, la última salida de las que se pueden valuar. El tamaño de cada una es a esa fecha: con otra salida más lejana en la comparación cambia el recorrido de todas.");
            if (stories.Count < MinStories) missing.Add($"Hay {stories.Count} historias con respaldo: no se completa con otras.");
        }
        var byId = tracks.ToDictionary(t => t.Case.Id);
        var views = cases.Select(c => !byId.TryGetValue(c.Id, out var t) ? Blank(c, m, blank[c.Id]) : View(t, m, moves, history, days, nextDecisionOn)).ToList();
        missing.AddRange(m.Curves.Values.Where(v => v.Quality != MarketImplied.Ok).Select(v => $"La curva del {D(v.Expiration)} tiene reservas: {string.Join("; ", v.Reasons)}"));
        notes.AddRange(new[]
        {
            ScenarioVolatility.Rule, "El margen de cada importe usa los cambios de volatilidad del mismo strike que dejaron afuera un 10 % de los casos por lado (SPY, 28 a 45 días, 2018 a 2025), iguales en todas las patas.",
            "Cerrar es a las puntas, con la horquilla de hoy y la comisión supuesta. En una caída fuerte la horquilla suele ensancharse.", "Hay un precio por rueda, al cierre. Entre dos cierres se supone una línea recta: SPY pudo ir más lejos y volver.",
            "El motor de Paper mira cada 5 minutos con la bolsa abierta y hace falta confirmar la orden: por eso se muestra también el cierre siguiente.", "El ejercicio anticipado no se modela.",
            "Ninguna historia tiene probabilidad. Los desvíos son neutrales al riesgo; lo que pasó antes es historia.",
        });
        return view with { Quality = tracks.Count == 0 ? "sin_calcular" : doubtful || tracks.Count < cases.Count || m.Curves.Values.Any(v => v.Quality != MarketImplied.Ok) ? "con_reservas" : "ok", Cases = views, Stories = stories, Dropped = dropped, Periods = Periods(m), Assumptions = notes.Distinct().ToList(), Missing = missing.Distinct().ToList() };
    }

    private static IReadOnlyDictionary<string, ReviewSmile>? Smiles(ScenarioMarket m) => m.Curves.Select(c => (c.Key, Smile: ReviewSmile.From(c.Value))).Where(c => c.Smile != null).ToDictionary(c => c.Key, c => c.Smile!);

    private static ScenarioResult Walk(Track t, ScenarioDraft story, List<DateOnly> days)
    {
        double Net(int i, Func<(double Low, double High), double> pick) { var d = story.Path[i]; return t.Gross(d.Spot, days[i], pick(ScenarioVolatility.Margin(i + 1, d.MovePct))) - t.Model.Fees; }
        double[] mid = Enumerable.Range(0, t.Last + 1).Select(i => Net(i, _ => 1)).ToArray(), low = Enumerable.Range(0, t.Last + 1).Select(i => Net(i, b => b.Low)).ToArray(), high = Enumerable.Range(0, t.Last + 1).Select(i => Net(i, b => b.High)).ToArray();
        var exit = First(t, story, days, mid, _ => 1); int end = exit.Index; var points = new List<ScenarioPoint>(); double peak = t.CloseNow, draw = 0, worst = t.CloseNow;
        for (int i = 0; i <= t.Last; i++)
        {
            peak = Math.Max(peak, mid[i]); if (i <= end) { draw = Math.Max(draw, peak - mid[i]); worst = Math.Min(worst, mid[i]); }
            var d = story.Path[i]; bool before = i < t.Last && story.Path[i + 1].Events.Count > 0;
            string? role = i == end && exit.Exit.Kind != ByDate ? "se_cumple" : i == t.Last ? "salida" : d.Events.Count > 0 ? "evento" : before ? "antes_del_evento" : d.Overnight ? "salto" : null;
            if (role == null) continue;
            points.Add(new(d.Date, i > end ? "despues_de_salir" : role, d.Spot, Math.Round(mid[i], 2), Math.Round(Math.Min(mid[i], Math.Min(low[i], high[i])), 2), Math.Round(Math.Max(mid[i], Math.Max(low[i], high[i])), 2), Math.Round(peak - mid[i], 2), t.State(mid[i] + t.Model.Fees), d.Events));
        }
        var touched = new List<ScenarioTouch>(); double prev = t.Spot;
        for (int i = 0; i <= end && i <= t.Last; i++)
        {
            double now = story.Path[i].Spot;
            foreach (var l in t.Case.Position.Legs.Where(l => !l.IsStock && l.Units < 0)) if (l.Strike >= Math.Min(prev, now) && l.Strike <= Math.Max(prev, now) && touched.All(x => x.Leg != l.Name)) touched.Add(new(l.Name, story.Path[i].Date));
            prev = now;
        }
        var e = exit.Exit; double held = Math.Round(mid[^1], 2);
        string reads = e.Kind == ByDate ? $"Llega a la salida del {D(e.Date)} con {Usd(e.NetUsd)}." : $"{(e.Kind == PositionOutcomes.Stop ? "Cumple el stop" : "Llega al objetivo")} el {D(e.Date)} con {Usd(e.NetUsd)}{(e.NextNetUsd is double x ? $"; si se ejecuta recién al cierre siguiente, {Usd(x)}" : "")}.{(end < t.Last ? $" Sin salir, el {D(t.Dates.PlannedSession!)} quedaría en {Usd(held)}." : "")}";
        if (e.Order == Ambiguous) reads += " En esa rueda se cumplen objetivo y stop: con un dato por día no se sabe cuál fue antes, y se muestra el stop.";
        if (touched.Count > 0 && e.Kind != PositionOutcomes.Stop) reads += $" SPY toca {string.Join(" y ", touched.Select(x => x.Leg))} sin que eso solo haga salir.";
        return new()
        {
            CaseId = t.Case.Id, Exit = e, ExitLowVol = First(t, story, days, low, b => b.Low).Exit, ExitHighVol = First(t, story, days, high, b => b.High).Exit, HeldNetUsd = held, WorstCloseUsd = Math.Round(worst, 2), MaxDrawdownUsd = Math.Round(draw, 2),
            Touched = touched, Points = points, Reads = reads,
        };
    }

    /// <summary>Lo primero que se cumple. Dentro de una rueda con la bolsa abierta se recorre la recta entre los dos cierres; en un salto de noche no hay precios intermedios.</summary>
    private static (ScenarioExit Exit, int Index) First(Track t, ScenarioDraft story, List<DateOnly> days, double[] net, Func<(double Low, double High), double> pick)
    {
        double fees = t.Model.Fees; ScenarioExit At(string kind, int i, double value, string order) => new(kind, i < 0 ? S(t.Start) : story.Path[i].Date, Math.Round(value, 2), i < t.Last ? story.Path[i + 1].Date : null, i < t.Last ? Math.Round(net[i + 1], 2) : null, order);
        if (t.State(t.CloseNow + fees) is var now && now != PositionOutcomes.Neither) return (At(now, -1, t.CloseNow, Clear), -1);
        double from = t.Spot;
        for (int i = 0; i <= t.Last; i++)
        {
            var d = story.Path[i]; string close = t.State(net[i] + fees); var inside = new List<(string State, double Net)>();
            if (!d.Overnight && d.Spot != from) for (int k = 1; k < 20; k++) { double g = t.Gross(from + (d.Spot - from) * k / 20, days[i], pick(ScenarioVolatility.Margin(i + 1, d.MovePct))); if (t.State(g) is var s && s != PositionOutcomes.Neither) inside.Add((s, g - fees)); }
            from = d.Spot; var met = inside.Select(x => x.State).Append(close).Where(x => x != PositionOutcomes.Neither).Distinct().ToList();
            if (met.Count == 0) continue;
            if (met.Count == 2) return (At(PositionOutcomes.Stop, i, close == PositionOutcomes.Stop ? net[i] : inside.First(x => x.State == PositionOutcomes.Stop).Net, Ambiguous), i);
            return close != PositionOutcomes.Neither ? (At(close, i, net[i], Clear), i) : (At(met[0], i, inside[0].Net, Between), i);
        }
        return (new(ByDate, story.Path[t.Last].Date, Math.Round(net[t.Last], 2), null, null, Clear), t.Last);
    }

    // ── Cuáles se muestran ──

    private static double Damage(ScenarioResult r) => Math.Min(r.Exit.NetUsd, r.Exit.NextNetUsd ?? r.Exit.NetUsd);
    /// <summary>Qué decisión deja en cada estructura: para qué lado se movió SPY, por qué se sale y si se gana o se pierde.</summary>
    private static string Decision(ScenarioStory s) => Math.Sign(s.Basis.MovePct) + string.Join("|", s.Results.Select(r => $"{r.Exit.Kind}{(r.Exit.NetUsd < 0 ? "-" : "+")}"));

    /// <summary>Siempre «no pasa nada», la del trader y la que más daña a cada estructura; después, sólo las que cambian la decisión.</summary>
    private static (List<ScenarioStory> Shown, List<ScenarioDropped> Dropped) Choose(List<ScenarioStory> all)
    {
        var shown = new List<ScenarioStory>(); var why = new Dictionary<string, string>();
        void Take(ScenarioStory s, string? reason = null) { if (!shown.Contains(s)) shown.Add(s); if (reason != null) why[s.Id] = (why.TryGetValue(s.Id, out var w) ? w + " " : "") + reason; }
        Take(all.First(s => s.Id == ScenarioStories.Calm)); foreach (var s in all.Where(s => s.Basis.Kind == "supuesto_trader")) Take(s);
        for (int i = 0; i < all[0].Results.Count; i++) { int k = i; var worst = all.Where(s => s.Basis.Kind != "supuesto_trader").MinBy(s => Damage(s.Results[k]))!; Take(worst, all[0].Results.Count == 1 ? "Es la que más daña a esta estructura." : $"Es la que más daña a «{worst.Results[k].CaseId}»."); }
        // Primero un ida y vuelta que saque antes: mismo final que «no pasa nada», otra decisión.
        foreach (var s in all.Where(s => s.Id is "baja_y_vuelve" or "sube_y_vuelve").OrderBy(s => s.Results.Min(Damage)).Take(1).Concat(all)) if (shown.Count < MaxStories && shown.All(x => Decision(x) != Decision(s))) Take(s);
        foreach (var s in all.Where(s => s.Id is "baja" or "sube")) if (shown.Count < MinStories) Take(s);
        foreach (var s in all) if (shown.Count < MinStories) Take(s);
        var order = all.Where(shown.Contains).Select(s => why.TryGetValue(s.Id, out var w) ? s with { Why = $"{s.Why} {w}" } : s).ToList();
        return (order, all.Where(s => !shown.Contains(s)).Select(s => new ScenarioDropped(s.Id, s.Name, shown.FirstOrDefault(x => Decision(x) == Decision(s)) is { } same ? $"Deja la misma decisión que «{same.Name}»." : $"Ya hay {MaxStories}.")).ToList());
    }

    // ── Por estructura ──

    private static ScenarioCaseView Blank(ScenarioCase c, ScenarioMarket m, string why)
    {
        var d = PositionReview.Dates(c.Position, m.At); var (target, stop) = PositionOutcomes.Conditions(c.Position);
        return new() { Id = c.Id, Name = c.Name, World = c.Position.World, Legs = c.Position.Legs.ToList(), Open = c.Open, OperableWhy = c.NotOperable, EntryCashUsd = c.Position.Entry.CashUsd, EntrySource = Source(c), Dates = d, Target = target, Stop = stop, Events = PositionReview.Events(c.Position, d, m.Events, m.EventsMissing, m.At), Missing = new() { why } };
    }

    private static string Source(ScenarioCase c) => c.Position.World != "analisis" ? "lo ejecutado" : c.Open ? "el importe que cargaste" : c.Position.Entry.CashUsd == null ? "sin precio" : "el precio elegido o, si no hay, el ejecutable de la foto";

    private static ScenarioCaseView View(Track t, ScenarioMarket m, ScenarioMoves moves, ScenarioHistory history, List<DateOnly> days, string? nextDecisionOn)
    {
        var events = PositionReview.Events(t.Case.Position, t.Dates, m.Events, m.EventsMissing, m.At);
        return Blank(t.Case, m, "") with
        {
            Analyzable = true, Operable = t.Case.NotOperable.Count == 0, FeesUsd = Math.Round(t.Model.Fees, 2), CloseNowNetUsd = Math.Round(t.Shown, 2), Events = events, Missing = new(),
            Belief = Believe(t, moves, history, days), Premium = Premium(t, moves, history, days), Hold = t.Case.Open ? Hold(t, moves, days, events, nextDecisionOn) : null,
        };
    }

    private static ScenarioBelief Believe(Track t, ScenarioMoves moves, ScenarioHistory history, List<DateOnly> days)
    {
        var day = days[t.Last]; int n = t.Last + 1; double fees = t.Model.Fees; var at = ReviewPricing.CloseOf(day);
        List<PriceRange> Spots(double least, double scale) => PositionOutcomes.Ranges(x => t.Gross(x, day, scale) - least, t.Spot);
        // El extremo que menos conviene con SPY quieto.
        var (low, high) = ScenarioVolatility.Margin(n, 0); double bad = t.Gross(t.Spot, day, low) < t.Gross(t.Spot, day, high) ? low : high;
        List<PriceRange> Vols(double least) => Steps(x => t.Model.Gross(t.Spot, at, x / 100, PositionOutcomes.Strike) - least);
        string? Quiet(double least) { for (int i = 0; i <= t.Last; i++) if (t.Gross(t.Spot, days[i], 1) >= least) return S(days[i]); return null; }
        var ok = Spots(fees, 1); double? neutral = moves.Inside(day, ok); var target = t.Target == null ? new List<PriceRange>() : Spots(t.Target.GrossUsd, 1); string? quiet = Quiet(fees), goal = t.Target == null ? null : Quiet(t.Target.GrossUsd); var volGoal = t.Target == null ? new List<PriceRange>() : Vols(t.Target.GrossUsd);
        string Say(List<PriceRange> r) => string.Join(" o ", r.Select(x => x.From == null && x.To == null ? "en cualquier precio" : x.From == null ? $"debajo de {x.To:0.##}" : x.To == null ? $"arriba de {x.From:0.##}" : $"entre {x.From:0.##} y {x.To:0.##}"));
        string SayVol(List<PriceRange> r) => string.Join(" o ", r.Select(x => x.From == null && x.To is double hi ? (hi < 0 ? $"bajar {-hi:0.#} puntos o más" : $"no subir más de {hi:0.#} puntos") : x.To == null && x.From is double lo ? (lo > 0 ? $"subir {lo:0.#} puntos o más" : $"no bajar más de {-lo:0.#} puntos") : $"cambiar entre {x.From:0.#} y {x.To:0.#} puntos"));
        string reads = ok.Count == 0 ? $"Con la volatilidad de hoy, ningún precio de SPY evita perder el {day:dd/MM}." : $"Para no perder el {day:dd/MM}, SPY tiene que estar {Say(ok)}.";
        if (t.Target != null) reads += target.Count > 0 ? $" Para el objetivo, {Say(target)}." : volGoal.Count > 0 ? $" El objetivo no se alcanza ese día con la volatilidad de hoy: con SPY quieto la volatilidad tiene que {SayVol(volGoal)}." : " El objetivo no se alcanza ese día ni cambiando la volatilidad.";
        return new()
        {
            To = S(day), NotLosing = ok, Target = target, NotLosingBadVol = Spots(fees, bad), TargetBadVol = t.Target == null ? new() : Spots(t.Target.GrossUsd, bad), NotLosingNeutralPct = neutral, NotLosingPastPct = history.Inside(n, t.Spot, ok), PastSeparate = history.Moves(n).Length == 0 ? null : history.Separate(n),
            VolNotLosing = Vols(fees), VolTarget = volGoal, QuietNotLosingOn = quiet, QuietTargetOn = goal, Reads = reads,
        };
    }

    /// <summary>Tramos de cambio de volatilidad, de −10 a +20 puntos, donde <paramref name="f"/> es ≥ 0. Un borde null sigue más allá.</summary>
    private static List<PriceRange> Steps(Func<double, double> f)
    {
        var list = new List<PriceRange>(); double? from = null; bool inside = false; const double a = -10, b = 20, step = 0.1;
        for (int i = 0; i <= (int)Math.Round((b - a) / step); i++)
        {
            double x = Math.Round(a + i * step, 1); bool now = f(x) >= 0;
            if (now && !inside) from = i == 0 ? null : x; else if (!now && inside) list.Add(new(from, Math.Round(x - step, 1)));
            inside = now;
        }
        if (inside) list.Add(new(from, null));
        return list;
    }

    private static ScenarioPremium Premium(Track t, ScenarioMoves moves, ScenarioHistory history, List<DateOnly> days)
    {
        var day = days[t.Last]; int n = t.Last + 1; double? past = history.Realized21(n); var p = new ScenarioPremium { To = S(day), Sessions = n, RealizedMovePct = R(past), Method = ScenarioVolatility.PremiumMethod };
        if (moves.Deviation(day) is not { } implied) return p with { Missing = "no hay vencimientos con precios que rodeen esa fecha" };
        double Net(double move) => Math.Round(t.Gross(t.Spot * (1 + move / 100), day, 1) - t.Model.Fees, 2);
        var rows = new List<ScenarioAtMove> { new("quieto", "SPY quieto", 0, Net(0)) }; void Both(string id, string text, double size) { foreach (int s in new[] { -1, 1 }) rows.Add(new($"{id}_{(s < 0 ? "baja" : "sube")}", $"{text}, {(s < 0 ? "para abajo" : "para arriba")}", Math.Round(s * size, 2), Net(s * size))); }
        p = p with { ImpliedMovePct = R(implied.Pct) }; double iv = implied.Pct * Math.Sqrt(252.0 / n);
        string? no = ScenarioVolatility.Expected(n) == null ? "la estimación propia sólo se midió hasta 21 ruedas" : iv is < 7.5 or > 50 ? "la volatilidad está fuera del rango con que se midió" : null;
        if (no != null) { Both("mercado", "Un desvío descontado", implied.Pct); return p with { AtExit = rows, Missing = no, Reads = $"El mercado descuenta un desvío de {implied.Pct:0.0} % hasta el {day:dd/MM}. Sin estimación propia: {no}." }; }
        var f = ScenarioVolatility.Expected(n)!.Value; double own = implied.Pct * f.Center; Both("propio", "Un desvío de nuestra estimación", own); Both("mercado", "Un desvío descontado", implied.Pct);
        return p with
        {
            OwnMovePct = R(own), OwnLowPct = R(implied.Pct * f.Low), OwnHighPct = R(implied.Pct * f.High), AtExit = rows,
            // El rango siempre contiene lo descontado: medido así, la prima sola no muestra ventaja.
            Reads = $"Hasta el {day:dd/MM} el mercado descuenta un desvío de {implied.Pct:0.0} % y nosotros estimamos {own:0.0} %, con un rango de {implied.Pct * f.Low:0.0} a {implied.Pct * f.High:0.0} %. El rango incluye lo descontado: no alcanza para decir que la prima esté cara o barata."
                + (past is double r ? $" El último mes, al mismo plazo, daría {r:0.0} %." : ""),
        };
    }

    private static ScenarioHold Hold(Track t, ScenarioMoves moves, List<DateOnly> days, ReviewEvents events, string? nextOn)
    {
        var p = t.Case.Position; var (best, worst) = PositionReview.Bounds(p.Legs, p.Entry.CashUsd, p.Entry.FeeUsd ?? 0, p.AssumedExitFeeUsd, t.Shown); var missing = new List<string>();
        var asked = ReviewPricing.Day(nextOn) ?? events.Crossed.Select(e => ReviewPricing.Day(e.Date)).OfType<DateOnly>().DefaultIfEmpty(days[t.Last]).Min();
        int i = Math.Clamp(days.FindIndex(d => d >= asked) is >= 0 and var k ? k : t.Last, 0, t.Last); var day = days[i]; double? move = moves.Deviation(day)?.Pct, gain = null, loss = null;
        if (move is double s)
        {
            var nets = Enumerable.Range(-20, 41).Select(j => t.Gross(t.Spot * (1 + s * j / 20 / 100), day, 1) - t.Model.Fees - t.CloseNow).ToList(); gain = Math.Round(Math.Max(0, nets.Max()), 2); loss = Math.Round(Math.Min(0, nets.Min()), 2);
        }
        else missing.Add("no hay vencimientos con precios que alcancen esa fecha: no se mide lo que falta hasta la próxima decisión");
        var crossed = events.Crossed.Where(e => string.CompareOrdinal(e.Date, S(day)) <= 0).ToList(); double? freed = worst.FromNowUsd is double w ? Math.Max(0, -w) : null;
        string reads = $"Cerrar ahora deja {Usd(t.Shown)}." + (best.FromNowUsd is double g && freed is double f ? $" Seguir hasta el vencimiento puede sumar {g:0} USD o devolver {f:0}: en el peor caso terminaría en {Usd(worst.TotalUsd!.Value)} desde la entrada." : "")
            + (gain is double a && loss is double b ? $" Hasta el {day:dd/MM}, con SPY a menos de un desvío descontado ({move:0.0} %), entre {Usd(b)} y {Usd(a)} contra cerrar." : "") + (crossed.Count > 0 ? $" Atraviesa: {string.Join(", ", crossed.Select(e => e.Name))}." : "");
        return new() { CloseNowNetUsd = Math.Round(t.Shown, 2), NextDecision = S(day), NextMovePct = R(move), NextGainUsd = gain, NextLossUsd = loss, MaxGain = best, MaxLoss = worst, RiskFreedUsd = R(freed), Crossed = crossed, Reads = reads, Missing = missing };
    }

    private static List<ScenarioPeriod> Periods(ScenarioMarket m)
    {
        var list = m.Curves.Values.Where(c => c.Central != null).OrderBy(c => c.Expiration, StringComparer.Ordinal).ToList();
        return list.Zip(list.Skip(1)).Select(x => MarketImplied.Period(x.First, x.Second, m.Events)).Select(p => new ScenarioPeriod(p.From, p.To, p.Sessions, p.PerSessionPct, p.Events, p.EventIsolated, p.Reads)).ToList();
    }

    private static double? R(double? v) => v is double x ? Math.Round(x, 2) : null;
}
