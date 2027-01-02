using System.Globalization;
using static DataFeed.Application.App.Trade.TradeMath;

namespace DataFeed.Application.App.Trade;

/// <summary>
/// La lectura macro básica (WS-0157): cuatro explicaciones que compiten, medidas con las series del tablero, sin IA y sin pedir nada nuevo. Cada movimiento se compara con los
/// 252 previos del mismo plazo. Un origen vota una sola vez por explicación. Que varias cosas coincidan no prueba una causa.
/// </summary>
public static class MarketReading
{
    /// <summary>Desde qué percentil un movimiento, sin signo, alcanza para arrancar una explicación, y desde cuál suma o resta.</summary>
    public const double StrongFrom = 80, CountsFrom = 60;
    private const int WeekSessions = 5, NearDays = 7, EventDays = 30;
    private const string Holds = "se_sostiene", Doubt = "en_duda", Idle = "no_arranca", NoData = "sin_dato";
    private const string Rates = "tasas", Growth = "crecimiento", Narrow = "concentrado", Hedge = "cobertura";
    private static readonly CultureInfo Es = CultureInfo.GetCultureInfo("es-AR");
    private static readonly string[] Cyclical = { "XLI", "XLB", "XLF" }, Defensive = { "XLU", "XLP", "XLV" };

    public static MarketReadingView Build(TradeState s, DateTime now, string? exitOn = null)
    {
        var missing = s.Missing.ToList(); var view = new MarketReadingView { GeneratedAt = now, DataAt = s.GeneratedAt, Session = s.Session, ExitOn = exitOn, Missing = missing, DatesMissing = s.DatesMissing };
        bool behind = s.Health.Any(h => h.Name == "Precio diario de SPY" && h.State != "ok"), open = TradeMarket.Phase(now) == "abierto";
        if (s.Series is not { } x || s.Session == null || behind)
        {
            string why = behind ? "falta la vela de hoy de SPY y lo que se calcule sería de otra rueda" : "falta la historia con que se compara";
            missing.Insert(0, why); return view with { Headline = "No se puede leer el mercado: " + why + "." };
        }
        int last = x.Spy.Length - 1; var week = Window(s, x, WeekSessions, last, now); var day = Window(s, x, 1, last, now);
        if (week.Spy.Move == null && day.Spy.Move == null) { missing.Insert(0, "La variación de SPY."); return view with { Headline = "No se puede leer el mercado: falta la variación de SPY.", Week = week, Last = day }; }
        var gone = week.Legs.Concat(day.Legs).Where(l => l.State is "viejo" or NoData).DistinctBy(l => l.Id).ToList();
        foreach (var l in gone) missing.Insert(0, l.State == "viejo" ? $"{l.Name}: el último dato es del {TradeRadar.Short(l.AsOf)}. No cuenta." : $"{l.Name}: sin dato confiable o sin historia. No cuenta.");

        var (lead, from) = Leading(week, day); var other = from == week ? day : week; var rival = lead == null ? null : Ranked(from).FirstOrDefault(e => e.Id != lead.Id && e.Status == lead.Status);
        var ev = Event(s, lead, exitOn, now);
        return view with
        {
            Quality = !open ? "con_reservas" : gone.Count > 0 || s.Health.Any(h => h.State is "stale" or "missing") ? "parcial" : "completa",
            Headline = Headline(from, lead, rival, gone.Count > 0), Detail = Detail(from, other, lead), Leading = lead?.Id, LeadingSessions = lead == null ? null : from.Sessions,
            Week = week, Last = day, Decider = Decide(s, x, from, lead, rival), Event = ev, Chain = Chain(s, lead, ev, exitOn, week.Spy),
            Assumptions = new()
            {
                $"Fuerte: mayor, sin signo, que el {StrongFrom:0} % de los movimientos del mismo plazo en 252 ruedas. Suma o resta desde el {CountsFrom:0} %.",
                "Que varias cosas se muevan juntas no prueba una causa, y ninguna de estas explicaciones anticipa la próxima rueda.",
                "Las tasas se leen por el precio de los bonos largos (TLT): no separa lo que se espera de la Fed de la inflación ni de la prima por plazo.",
                open ? "Rueda en curso: lo de hoy va desde el cierre anterior hasta ahora y todavía puede cambiar." : "Bolsa cerrada: son los valores del último cierre.",
            },
        };
    }

    // ── Medidas ──

    /// <summary>Un plazo medido en la rueda <paramref name="at"/>. Sólo usa datos hasta esa rueda; los eventos valen para la última.</summary>
    internal static ReadingWindow Window(TradeState s, TradeSeries x, int h, int at, DateTime now)
    {
        int n = x.Spy.Length; double[] R(string symbol) => x.Returns(symbol, h);
        double[] Mean(IEnumerable<string> symbols) { var all = symbols.Select(R).ToList(); return Map(n, i => all.Average(a => a[i])); }
        double[] Less(double[] a, double[] b) => Combine(a, b, (p, q) => p - q);
        var asOf = s.Markets.ToDictionary(m => m.Symbol, m => m.AsOf);
        ReadingLeg Leg(string id, string name, string metric, double[] v, string unit, params string[] symbols)
        {
            var before = v.Take(at).TakeLast(PercentileWindow).Where(double.IsFinite).Select(Math.Abs).OrderBy(d => d).ToList(); double? rank = double.IsFinite(v[at]) ? Percentile(before, Math.Abs(v[at])) : null;
            string? oldest = symbols.Select(k => asOf.GetValueOrDefault(k)).Min(StringComparer.Ordinal); bool old = at == n - 1 && s.Session != null && string.CompareOrdinal(oldest ?? "", s.Session) < 0;
            string state = rank is not double p ? old && oldest != null ? "viejo" : NoData : p >= StrongFrom ? "fuerte" : p >= CountsFrom ? "cuenta" : "comun";
            return new(id, name, TradeRadar.Origin(metric), rank == null ? null : N(v[at]), unit, rank == null ? null : N(before[before.Count / 2]), rank == null ? null : N(before[(int)Math.Ceiling(before.Count * StrongFrom / 100) - 1]), rank is double q ? Math.Round(q, 0) : null,
                state, oldest, $"dxFeed, velas diarias: {string.Join(", ", symbols)}");
        }
        double[] spy = R("SPY"), tlt = R("TLT"); var sectorNames = TradeUniverse.Of("sector").Select(k => k.Symbol).ToArray(); var giants = TradeUniverse.Of("gigante").Select(k => k.Symbol).ToArray();
        var bySector = sectorNames.Select(R).ToList();
        var sectors = Map(n, i => double.IsFinite(spy[i]) && bySector.All(v => double.IsFinite(v[i]))
            ? bySector.Count(v => v[i] * Math.Sign(spy[i]) > 0)
            : double.NaN);
        // Cuántos sectores acompañan no es un movimiento: va el número, sin compararlo con su costumbre.
        var together = Leg("sectores", "Sectores que van con SPY", "interna.sectores", sectors, "de 11", sectorNames); double? count = N(sectors[at], 0);
        together = together with { Move = count, Usual = null, Strong = null, Rank = null, State = count != null ? count is <= 5 or >= 9 ? "cuenta" : "comun" : together.State == "viejo" ? "viejo" : NoData };
        var legs = new List<ReadingLeg>
        {
            Leg("bonos", "Bonos largos", "macro.bonos", tlt, "%", "TLT"),
            Leg("credito", "Crédito, sin el efecto de SPY ni de las tasas", "macro.credito", Residual(R("HYG"), spy, tlt), "%", "HYG", "SPY", "TLT"),
            Leg("ciclicos", "Cíclicos contra defensivos", "interna.defensivos", Less(Mean(Cyclical), Mean(Defensive)), "pp", Cyclical.Concat(Defensive).ToArray()),
            Leg("iguales", "Empresa promedio contra SPY", "interna.iguales", Less(R("RSP"), spy), "pp", "RSP", "SPY"),
            Leg("vix", "VIX que SPY no explica", "vol.sinprecio", Residual(Change(x.Close["VIX"], h), spy).Residual, "pts", "VIX", "SPY"),
            together,
            Leg("inmobiliarias", "Inmobiliarias contra SPY", "interna.sectores", Less(R("XLRE"), spy), "pp", "XLRE", "SPY"),
            Leg("dolar", "Dólar", "macro.dolar", R("UUP"), "%", "UUP"), Leg("oro", "Oro", "macro.oro", R("GLD"), "%", "GLD"), Leg("petroleo", "Petróleo", "macro.petroleo", R("USO"), "%", "USO"),
            Leg("gigantes", "Gigantes contra SPY", "interna.gigantes", Less(Mean(giants), spy), "pp", giants.Append("SPY").ToArray()), Leg("chicas", "Empresas chicas contra SPY", "interna.chicas", Less(R("IWM"), spy), "pp", "IWM", "SPY"),
        };
        var price = Leg("spy", "SPY", "precio.ret5", spy, "%", "SPY"); var all = legs.ToDictionary(l => l.Id);
        var events = at == n - 1 ? s.Events : new List<TradeEvent>();
        return new(h, at >= h ? x.Labels[at - h] : null, x.Labels[at], price, legs, new() { OfRates(price, all), OfGrowth(price, all), OfNarrow(price, all), OfHedge(all, events, now) });
    }

    // ── Explicaciones ──

    private sealed class Votes
    {
        public List<RadarFact> For { get; } = new(); public List<RadarFact> Against { get; } = new(); public List<string> Missing { get; } = new();
        /// <param name="side">Hacia qué lado tiene que ir para apoyar.</param>
        public int Add(ReadingLeg l, int side, string agrees, string disagrees)
        {
            if (l.Move is not double v) { Missing.Add(l.Name); return 0; }
            if (l.State == "comun" || v == 0) return 0;
            bool yes = Math.Sign(v) == side; (yes ? For : Against).Add(new($"{Said(l)}: {(yes ? agrees : disagrees)}.", l.Origin)); return yes ? 1 : -1;
        }
    }

    private static bool Strong(ReadingLeg l) => l.State == "fuerte" && l.Move != 0;
    private static int Side(ReadingLeg l) => Math.Sign(l.Move ?? 0);
    private static string Unit(ReadingLeg l) => l.Unit == "pp" ? "puntos" : l.Unit;
    internal static string Said(ReadingLeg l) => l.Usual is double u ? $"{l.Name} {Signed(l.Move)} {Unit(l)} (mediana ±{u.ToString("0.0#", Es)})" : $"{l.Name}: {l.Move?.ToString("0", Es)} {l.Unit}";
    private static string Signed(double? v) => v is double d ? (d < 0 ? "−" : d > 0 ? "+" : "") + Math.Abs(d).ToString("0.0#", Es) : "—";
    private static ReadingExplanation None(string id, string title, ReadingLeg l) => l.Move == null
        ? new(id, title, NoData, 0, $"Falta {l.Name}: no se puede evaluar.", new(), new(), new(), new() { l.Name }) : new(id, title, Idle, 0, $"{Said(l)}: dentro de lo común.", new(), new(), new(), new());
    private static ReadingExplanation Close(string id, string title, int side, ReadingLeg anchor, Votes v, bool enough, List<string>? same = null) =>
        new(id, title, enough ? Holds : Doubt, side, Said(anchor) + ".", v.For, v.Against, same ?? new(), v.Missing);

    private static ReadingExplanation OfRates(ReadingLeg spy, Dictionary<string, ReadingLeg> l)
    {
        var bonds = l["bonos"]; if (!Strong(bonds)) return None(Rates, "Las tasas mueven a las acciones", bonds);
        int side = Side(bonds); var v = new Votes(); string moved = side < 0 ? "suben" : "bajan";
        int price = v.Add(spy, side, "va para el mismo lado que los bonos", "va al revés que los bonos");
        v.Add(l["dolar"], -side, $"es lo que suele pasar cuando las tasas {moved}", $"no es lo que suele pasar cuando las tasas {moved}");
        v.Add(l["inmobiliarias"], side, "son de las más sensibles a las tasas y lo muestran", "son de las más sensibles a las tasas y no lo muestran");
        string title = price > 0 ? side < 0 ? "Suben las tasas largas y a la vez caen las acciones" : "Bajan las tasas largas y a la vez suben las acciones"
            : price < 0 ? $"Las tasas largas {moved} y las acciones van al revés de lo que eso explicaría" : $"Las tasas largas {moved} y las acciones no reaccionan";
        return Close(Rates, title, side, bonds, v, price > 0 && v.For.Count > v.Against.Count);
    }

    private static ReadingExplanation OfGrowth(ReadingLeg spy, Dictionary<string, ReadingLeg> l)
    {
        ReadingLeg credit = l["credito"], cyc = l["ciclicos"]; var anchor = new[] { credit, cyc }.Where(Strong).MaxBy(k => k.Rank); const string idle = "Cambia lo que se espera de crecimiento o crédito";
        if (anchor == null) return credit.Move == null || cyc.Move == null ? None(Growth, idle, credit.Move == null ? credit : cyc) : None(Growth, idle, credit) with { Why = $"{Said(credit)} y {Said(cyc).ToLower(Es)}: dentro de lo común." };
        int side = Side(anchor); var v = new Votes(); bool byCredit = anchor == credit;
        v.Add(byCredit ? cyc : credit, side, "acompaña", "dice lo contrario");
        v.Add(l["petroleo"], side, side > 0 ? "compatible con más demanda" : "compatible con menos demanda", side > 0 ? "no muestra más demanda" : "no muestra menos demanda");
        v.Add(l["bonos"], -side, side > 0 ? "se sale de los bonos" : "se busca la seguridad de los bonos", side > 0 ? "con más crecimiento a la vista solían bajar" : "con menos crecimiento a la vista solían subir");
        v.Add(spy, side, "va para el mismo lado", "va para el otro lado");
        if (spy.Rank < 50) v.Against.Add(new($"SPY casi no se movió ({Signed(spy.Move)} %): el índice no lo refleja.", spy.Origin));
        string title = byCredit ? side < 0 ? "El crédito empeora más de lo que explican las acciones y las tasas" : "El crédito mejora más de lo que explican las acciones y las tasas" : side < 0 ? "El mercado se corre de las empresas que dependen del crecimiento" : "El mercado busca empresas que dependen del crecimiento";
        return Close(Growth, title, side, anchor, v, v.For.Count > v.Against.Count);
    }

    private static ReadingExplanation OfNarrow(ReadingLeg spy, Dictionary<string, ReadingLeg> l)
    {
        var gap = l["iguales"]; const string idle = "El índice depende de pocas empresas"; if (!Strong(gap) || spy.Move is not double move) return None(Narrow, idle, spy.Move == null ? spy : gap);
        int side = Side(gap); bool quiet = spy.Rank < 50;
        if (side > 0 && move > 0 && !quiet) return new(Narrow, idle, Idle, 0, $"{Said(gap)}: la suba es pareja, no concentrada.", new(), new(), new(), new());
        var v = new Votes(); var sectors = l["sectores"];
        if (sectors.Move is not double k) v.Missing.Add(sectors.Name);
        else if (!quiet && k <= 5) v.For.Add(new($"Sólo {k:0} de 11 sectores van para el lado de SPY.", sectors.Origin)); else if (!quiet && k >= 9) v.Against.Add(new($"{k:0} de 11 sectores van para el lado de SPY.", sectors.Origin));
        // Gigantes y chicas repiten la misma cuenta de pesos: se nombran y no votan.
        var same = new[] { l["gigantes"], l["chicas"] }.Where(k => k.Move != null && k.State != "comun").Select(k => Said(k) + ". Es otra forma de medir el mismo reparto: no lo confirma.").ToList();
        string title = quiet ? side < 0 ? "Pocas empresas sostienen a SPY: la promedio viene peor" : "Las más grandes frenan a SPY: la empresa promedio viene mejor" : move > 0 ? "La suba viene de pocas empresas" : side < 0 ? "Las empresas más grandes disimulan una caída más amplia" : "La caída viene de pocas empresas";
        return Close(Narrow, title, side, gap, v, v.For.Count >= v.Against.Count, same);
    }

    private static ReadingExplanation OfHedge(Dictionary<string, ReadingLeg> l, List<TradeEvent> events, DateTime now)
    {
        var vix = l["vix"]; if (!Strong(vix)) return None(Hedge, "Cambia lo que se paga por cubrirse", vix);
        int side = Side(vix); var v = new Votes(); string yes = side > 0 ? "también se busca refugio" : "también se sale del refugio", no = side > 0 ? "no muestra búsqueda de refugio" : "no muestra que se salga del refugio";
        v.Add(l["oro"], side, yes, no); v.Add(l["bonos"], side, yes, no); v.Add(l["dolar"], side, yes, no); v.Add(l["ciclicos"], -side, side > 0 ? "se prefieren defensivos" : "se dejan los defensivos", side > 0 ? "no se prefieren defensivos" : "no se dejan los defensivos");
        var near = events.FirstOrDefault(e => e.Date != null && e.Days <= NearDays && (side > 0 ? e.Kind is "macro" or "fed" && TradeRadar.Ahead(e, now) : e.Kind == "feriado" && e.Name.StartsWith("Mercado cerrado")));
        if (near != null) v.Against.Add(new(side > 0 ? $"{near.Name} el {TradeRadar.Short(near.Date)}: el VIX puede subir por el dato y no por miedo." : $"Feriado el {TradeRadar.Short(near.Date)}: el VIX puede bajar sólo porque hay menos ruedas por delante.", "calendario"));
        return Close(Hedge, side > 0 ? "La protección se encarece más de lo que explica SPY" : "La protección se abarata más de lo que explica SPY", side, vix, v, v.For.Count > v.Against.Count);
    }

    // ── Qué se dice ──

    private static List<ReadingExplanation> Ranked(ReadingWindow w) => w.Explanations.Where(e => e.Status is Holds or Doubt).OrderByDescending(e => e.Status == Holds).ThenByDescending(e => e.For.Count - e.Against.Count).ToList();
    private static (ReadingExplanation? Lead, ReadingWindow From) Leading(ReadingWindow week, ReadingWindow day)
    {
        var a = Ranked(week).FirstOrDefault(); var b = Ranked(day).FirstOrDefault();
        return a?.Status == Holds ? (a, week) : b?.Status == Holds ? (b, day) : a != null ? (a, week) : b != null ? (b, day) : (null, Strong(day.Spy) && !Strong(week.Spy) ? day : week);   // sin explicación, un salto de la última rueda no queda tapado por una semana normal
    }

    private static string In(ReadingWindow w) => w.Sessions == 1 ? "En la última rueda" : "En cinco ruedas";
    private static string Lower(string t) => char.ToLower(t[0], Es) + t[1..];
    /// <summary>El titular siempre dice primero qué hizo SPY: sin eso, una caída fuerte podía quedar sin nombrar.</summary>
    private static string Moved(ReadingWindow w) => w.Spy.Move is not double m ? In(w) : $"{In(w)} SPY {(m > 0 ? "subió" : m < 0 ? "cayó" : "quedó igual")}{(m == 0 ? "" : $" {Math.Abs(m).ToString("0.0#", Es)} %")}{(w.Spy.Rank >= 95 ? ", muchísimo más que de costumbre" : "")}";

    private static string Headline(ReadingWindow w, ReadingExplanation? lead, ReadingExplanation? rival, bool gaps)
    {
        if (lead == null) return Strong(w.Spy) ? $"{Moved(w)}, y nada de lo que se mira lo acompaña: con estos datos no hay explicación."
            : (gaps ? "Nada fuera de lo común en lo que se pudo leer; faltan datos." : "Nada fuera de lo común: el contexto no favorece ni descarta ninguna idea.");
        if (lead.Status == Doubt) return $"{(rival == null ? "Un indicio" : "Señales")} sin confirmar. {Moved(w)}: {Lower(lead.Title)}{(rival == null ? "" : $"; además, {Lower(rival.Title)}")}.";
        // Lo que se paga por cubrirse acompaña al precio, no lo explica: dos puntos lo daban como causa.
        string said = $"{Moved(w)}{(lead.Id == Hedge ? ", y" : ":")} {Lower(lead.Title)}.";
        if (rival == null) return said;
        return $"{said} También se sostiene que {Lower(rival.Title)}" + (lead.Id == Narrow || rival.Id == Narrow ? "." : "; con estos datos no se puede elegir una.");
    }

    private static string Detail(ReadingWindow from, ReadingWindow other, ReadingExplanation? lead)
    {
        // Es la mediana: «lo habitual es ±1,2 %» al lado de +1,5 % se leía como un exceso.
        string price = from.Spy.Usual is double u ? $"{(lead == null && !Strong(from.Spy) ? $"{In(from)} SPY hizo {Signed(from.Spy.Move)} %; la" : "La")} mitad de las veces se mueve más de {u.ToString("0.0#", Es)} %. " : ""; if (lead == null) return price + $"{In(other)}, {Signed(other.Spy.Move)} %.";
        bool week = from.Sessions == WeekSessions; var same = other.Explanations.First(e => e.Id == lead.Id); var top = Ranked(other).FirstOrDefault(e => e.Id != lead.Id);
        if (same.Status is Holds or Doubt) return price + (same.Side == lead.Side ? week ? "La última rueda va en el mismo sentido." : "En cinco ruedas va en el mismo sentido." : week ? $"La última rueda va al revés: {Lower(same.Title)}." : $"En cinco ruedas va al revés: {Lower(same.Title)}.");
        if (top != null) return price + (week ? "La última rueda muestra otra cosa" : "En cinco ruedas se ve otra cosa") + (top.Status == Doubt ? ", sin confirmar: " : ": ") + Lower(top.Title) + ".";
        return price + (week ? "La última rueda no agrega nada fuera de lo común." : "En cinco ruedas todavía no se nota.");
    }

    // ── Qué las distingue ──

    private static ReadingDecider? Decide(TradeState s, TradeSeries x, ReadingWindow w, ReadingExplanation? lead, ReadingExplanation? rival)
    {
        ReadingDecider At(string text, string symbol, double? strong, string level) => x.Close.TryGetValue(symbol, out var c) && double.IsFinite(c[^1]) && strong is double m ? new(text, symbol, N(c[^1]), N(c[^1] * (1 + m / 100)), N(c[^1] * (1 - m / 100)), level) : new(text, null, null, null, null, null);
        string plazo = w.Sessions == 1 ? "en la próxima rueda" : "en las próximas cinco ruedas", level = $"Fuera de esos precios {plazo} sería un movimiento fuerte.";
        if (lead == null) return At("Mientras SPY siga adentro de estos precios, no hay nada nuevo que explicar.", "SPY", w.Spy.Strong, level);
        double? bonds = w.Legs.First(l => l.Id == "bonos").Strong; string other = rival?.Id ?? (lead.Id == Rates ? Growth : lead.Id == Growth ? Hedge : lead.Id == Hedge ? Growth : Narrow);
        if (lead.Id == Narrow || other == Narrow)
        {
            double? gap = w.Legs.First(l => l.Id == "iguales").Strong; string text = $"Mirá la empresa promedio (RSP) contra SPY: si se acercan {gap?.ToString("0.0#", Es)} puntos {plazo}, el movimiento se reparte; si se separan otro tanto, depende todavía más de pocas.";
            return new(rival == null ? text : "Una dice quién mueve el índice y la otra, por qué: pueden ser ciertas las dos. " + text, null, null, null, null, null);
        }
        bool Pair(string a, string b) => lead.Id == a && other == b || lead.Id == b && other == a;
        if (Pair(Rates, Growth)) return At("Mirá los bonos largos (TLT) y SPY: si siguen para el mismo lado, mandan las tasas; si van al revés, lo que cambia es el crecimiento esperado.", "TLT", bonds, level);
        if (Pair(Rates, Hedge)) return At("Mirá los bonos largos (TLT): si suben con el VIX firme, se busca refugio; si bajan, son las tasas.", "TLT", bonds, level);
        // HYG también se mueve con SPY y con las tasas: su precio solo no decide.
        return new($"Mirá el crédito (HYG) contra lo que hagan SPY y los bonos: si se despega {w.Legs.First(l => l.Id == "credito").Strong?.ToString("0.0#", Es)} % {plazo}, es crecimiento; si acompaña y sólo cambia el VIX, es cobertura.", null, null, null, null, null);
    }

    /// <summary>El próximo evento que pone a prueba la explicación; si ninguno lo hace, el próximo. Con salida elegida, sólo hasta ese día.</summary>
    private static ReadingEvent? Event(TradeState s, ReadingExplanation? lead, string? exitOn, DateTime now)
    {
        bool On(TradeEvent e) => lead?.Id switch { Rates => e.Name.Contains("CPI") || e.Name.Contains("PPI") || e.Kind == "fed", Growth => e.Name == "Empleo", Narrow => e.Kind == "balance", Hedge => e.Kind is "macro" or "fed", _ => e.Kind is "macro" or "fed" };
        var ahead = s.Events.Where(e => e.Date != null && e.Kind is "macro" or "fed" or "balance" && TradeRadar.Ahead(e, now)).OrderBy(e => e.Date, StringComparer.Ordinal).ThenBy(e => e.Time, StringComparer.Ordinal).ToList();
        var inside = ahead.Where(e => exitOn == null ? e.Days <= EventDays : string.CompareOrdinal(e.Date, exitOn) <= 0).ToList();
        var pick = inside.FirstOrDefault(On) ?? inside.FirstOrDefault(e => e.Kind != "balance") ?? ahead.FirstOrDefault(On); if (pick == null) return null;
        string tests = !On(pick) ? "No pone a prueba esta explicación en particular, pero puede cambiar el panorama." : lead?.Id switch
        {
            Rates => "Pone a prueba las tasas: si después del dato bonos y SPY se mueven para el mismo lado, la explicación sigue en pie.",
            Growth => "Pone a prueba el crecimiento: si después del dato bonos y SPY van para lados opuestos, la explicación sigue en pie.",
            Narrow => "Pone a prueba el peso de las gigantes: si el balance mueve a SPY y no a la empresa promedio, sigue en pie.",
            Hedge => "Pone a prueba la cobertura: si después del dato el VIX devuelve lo que se movió de más, era el precio del evento.",
            _ => "Es lo próximo con fecha que puede mover a todos a la vez.",
        };
        return new(pick.Name, pick.Date!, pick.Time, pick.Source, exitOn == null ? null : string.CompareOrdinal(pick.Date, exitOn) <= 0, tests);
    }

    /// <summary>Qué mirar en la cadena por esta lectura: vencimiento, rango y volatilidad. Nunca una estructura.</summary>
    private static List<ReadingChainHint> Chain(TradeState s, ReadingExplanation? lead, ReadingEvent? ev, string? exitOn, ReadingLeg week)
    {
        var list = new List<ReadingChainHint>(); var term = s.Term.Where(t => ReviewPricing.Day(t.Label) != null).OrderBy(t => t.Label, StringComparer.Ordinal).ToList(); string Iv(ExpirySummary t) => t.AtmIv is double v ? $" (volatilidad {v.ToString("0.0", Es)})" : "";
        if (ev != null && term.FirstOrDefault(t => string.CompareOrdinal(t.Label, ev.Date) >= 0) is { } holds)
        {
            var clean = term.LastOrDefault(t => string.CompareOrdinal(t.Label, ev.Date) < 0);
            list.Add(new("Vencimiento", clean == null ? $"{ev.Name} cae adentro de todos los vencimientos leídos." : $"El {TradeRadar.Short(clean.Label)}{Iv(clean)} vence antes de {ev.Name}; el {TradeRadar.Short(holds.Label)}{Iv(holds)} ya lo incluye. Compará esos dos."));
        }
        var until = (exitOn == null ? null : term.FirstOrDefault(t => string.CompareOrdinal(t.Label, exitOn) >= 0)) ?? term.FirstOrDefault(t => t.Label == s.Move?.Label) ?? term.FirstOrDefault(t => t.Dte >= 30);
        if (until?.StraddlePct is double pays) list.Add(new("Rango", $"Hasta el {TradeRadar.Short(until.Label)} el straddle central cuesta {pays.ToString("0.0", Es)} % de SPY{(week.Move is double m ? $"; en cinco ruedas SPY ya hizo {Signed(m)} %" : "")}. Mirá si tu idea necesita más o menos que eso."));
        string? vol = lead?.Id switch
        {
            Rates => "Mirá si sube en todos los vencimientos o sólo en los que incluyen el dato: lo segundo es el precio del dato.",
            Growth => "Compará cuánto se paga por puts y por calls a la misma distancia: dice si la cadena ya cobra este cambio.",
            Narrow => "Cuando pocas empresas compensan al resto, SPY se mueve menos que sus partes: compará lo que se paga con lo que SPY se movió de verdad.",
            Hedge => lead.Side > 0 ? "Parte del precio de las opciones puede ser miedo: mirá cómo queda tu idea si la volatilidad baja y SPY no se mueve." : "La protección se abarató: mirá cómo queda tu idea si la volatilidad vuelve a subir y SPY no se mueve.",
            _ => null,
        };
        if (vol != null) list.Add(new("Volatilidad", vol)); return list;
    }
}
