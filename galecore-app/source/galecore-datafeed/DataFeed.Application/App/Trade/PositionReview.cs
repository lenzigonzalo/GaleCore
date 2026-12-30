using System.Globalization;
using DataFeed.Application.App.Shared;

namespace DataFeed.Application.App.Trade;

/// <summary>
/// Qué cambió desde que se abrió la posición, qué eventos atraviesa, si la tesis sigue en pie y cuánto queda por ganar o perder contra cerrar ahora (WS-0157).
/// Funciones puras: no leen, no guardan, no recomiendan ni preparan órdenes. Lo que falta queda en null y con motivo.
/// </summary>
public static class PositionReview
{
    public static readonly string[] Assumptions =
    {
        "Cada pata se valúa con la volatilidad que sale de su propio precio medio y el forward de su vencimiento; no se usa la del proveedor.",
        "El ejercicio anticipado no se modela.",
        "Cerrar ahora supone vender a la compra y comprar a la venta, todas las patas a la vez.",
        "Al vencimiento no se suma ningún cargo por ejercicio.",
    };

    public static PositionReviewView Build(ReviewPosition p, ReviewSnapshot? now, IReadOnlyList<TradeEvent> events, IReadOnlyList<string> eventsMissing, IReadOnlyDictionary<string, ReviewReading> readings, DateTime at)
    {
        var entryMissing = new List<string>(); var nowMissing = new List<string>(); var notes = new List<string>();
        var a = ReviewPricing.Read(p.Legs, p.EntryPhoto, entryMissing, notes); var b = ReviewPricing.Read(p.Legs, now, nowMissing, notes);
        var dates = Dates(p, at); var risk = Risk(p, now, b, dates, at);
        return new()
        {
            PositionId = p.Id, World = p.World, GeneratedAt = at, Dates = dates, Events = Events(p, dates, events, eventsMissing, at),
            EntryQuality = Quality(p.EntryPhoto, entryMissing), NowQuality = Quality(now, nowMissing), Changes = Changes(p, dates, a, b, now, at),
            EntryGreeks = a == null ? null : ReviewPricing.Greeks(p.Legs, a), NowGreeks = b == null ? null : ReviewPricing.Greeks(p.Legs, b),
            Risk = risk, Thesis = Thesis(p.Thesis, Readings(readings, dates, risk, now, at)), Assumptions = Assumptions.Concat(notes.Distinct()).ToList(),
        };
    }

    // ── Fechas ──

    public static ReviewDates Dates(ReviewPosition p, DateTime at)
    {
        static string S(DateOnly d) => d.ToString("yyyy-MM-dd", CultureInfo.InvariantCulture);
        var expirations = p.Legs.Select(l => ReviewPricing.Day(l.Expiration)).Where(d => d != null).Select(d => d!.Value).ToList();
        DateOnly? first = expirations.Count == 0 ? null : expirations.Min(), last = expirations.Count == 0 ? null : expirations.Max();
        DateOnly? chosen = ReviewPricing.Day(p.ChosenExit), limit = p.Rules.ExitDte is int n && first is DateOnly f ? f.AddDays(-n) : null;
        string? rule = limit == null ? null : p.Rules.ExitText ?? $"{p.Rules.ExitDte} días antes del primer vencimiento"; bool own = p.Rules.ExitText != null;
        var (planned, reason) = (chosen, limit) switch
        {
            (DateOnly c, DateOnly l) when c <= l => (c, own ? "la fecha que elegiste, anterior o igual a la regla con que la abriste" : "la fecha que elegiste, anterior o igual al límite de la metodología"),
            (DateOnly, DateOnly l) => (l, "el límite de la metodología, anterior a la fecha que elegiste"),
            (null, DateOnly l) => (l, own ? "la regla con que la abriste" : "el límite de la metodología; no elegiste otra fecha"),
            (DateOnly c, null) => (c, "la fecha que elegiste; la metodología no pone límite"),
            _ => (first, first == null ? "no hay fecha elegida, límite ni vencimiento" : "no hay fecha elegida ni límite: llega al primer vencimiento"),
        };
        if (planned > first) (planned, reason) = (first, "el primer vencimiento, anterior a la fecha que elegiste");
        // Un feriado no adelanta la salida: el motor actúa en la primera rueda desde esa fecha.
        DateOnly? session = planned;
        for (int i = 0; i < 7 && session is DateOnly d && !Trades(d); i++) session = d.AddDays(1);
        if (session > first) session = first;
        var today = TradeMarket.TodayNy(at);
        return new(chosen is DateOnly x ? S(x) : null, limit is DateOnly y ? S(y) : null, rule, limit == null ? null : $"{p.Rules.ExitRule ?? p.Rules.Methodology} {p.Rules.ExitVersion ?? p.Rules.Version}", planned is DateOnly z ? S(z) : null, reason,
            session is DateOnly w ? S(w) : null, p.Exit?.At, first is DateOnly e ? S(e) : null, last is DateOnly g ? S(g) : null, p.Exit == null && session < today);
    }

    internal static bool Trades(DateOnly d) => d.DayOfWeek is not (DayOfWeek.Saturday or DayOfWeek.Sunday) && NyseCalendar.Kind(d) != NyseDay.Closed;

    /// <summary>Hasta cuándo se mira: el cierre de la rueda planificada; si ya pasó, ahora.</summary>
    public static DateTime Horizon(ReviewDates d, DateTime at) => ReviewPricing.Day(d.PlannedSession) is DateOnly s && ReviewPricing.CloseOf(s) is var c && c > at ? c : at;

    // ── Eventos ──

    public static ReviewEvents Events(ReviewPosition p, ReviewDates dates, IReadOnlyList<TradeEvent> events, IReadOnlyList<string> missing, DateTime at)
    {
        var passed = new List<ReviewEvent>(); var crossed = new List<ReviewEvent>(); var after = new List<ReviewEvent>();
        DateOnly? exit = ReviewPricing.Day(dates.PlannedSession), last = ReviewPricing.Day(dates.LastExpiration); var today = TradeMarket.TodayNy(at);
        if (exit < today) exit = today;
        foreach (var e in events.Where(e => e.Kind is "macro" or "fed" or "balance").DistinctBy(e => (e.Name, e.Date)))
        {
            if (ReviewPricing.Day(e.Date) is not DateOnly d || d > last) continue;
            TimeSpan? time = TimeSpan.TryParse(e.Time, CultureInfo.InvariantCulture, out var h) ? h : null;
            ReviewEvent V(string? note = null) => new(e.Name, e.Kind, e.Date!, e.Time, e.Source, note);
            if (d < today || d == today && time is TimeSpan t && TradeMarket.Utc(d, t) <= at)
            {
                // Sin la hora de un dato del mismo día de la entrada no se sabe si fue antes o después.
                if (p.Entry.At is not DateTime entry) { passed.Add(V("no se conoce la hora de entrada")); continue; }
                var day = TradeMarket.TodayNy(entry);
                if (d > day || d == day && time is TimeSpan u && TradeMarket.Utc(d, u) > entry) passed.Add(V());
                else if (d == day && time == null) passed.Add(V("mismo día de la entrada, sin hora: no se sabe si fue antes o después"));
            }
            else if (exit == null || d < exit) crossed.Add(V(d == today && time == null ? "es hoy y no informa la hora: puede haber pasado" : null));
            // Lo que sale después del cierre de esa rueda ya no se atraviesa.
            else if (d == exit) { if (time >= TradeMarket.CloseNy(d)) after.Add(V()); else crossed.Add(V(time == null ? "es el día de salida y no informa la hora: los balances suelen salir después del cierre" : "es el día de salida: se atraviesa sólo si se sale después de esa hora")); }
            else after.Add(V());
        }
        return new(passed, crossed, after, missing.ToList());
    }

    // ── Qué cambió ──

    /// <summary>Cuántos segundos tenía la punta más vieja al leer; null si ninguna trae su hora.</summary>
    private static double? OldestSeconds(ReviewSnapshot s) => s.Quotes.Where(q => q?.QuotedAt != null).Select(q => (double?)(s.At - q!.QuotedAt!.Value).TotalSeconds).Max();
    /// <summary>Con la bolsa abierta, alguna punta más vieja que lo que Paper acepta para operar, o sin hora: sirve de referencia, no para decir qué pasa ahora.</summary>
    internal static bool Old(ReviewSnapshot? s) => s is { MarketOpen: true } && s.Quotes.Any(q => q != null && !PaperLimits.Fresh(q.QuotedAt, s.At));
    /// <summary>Los precios de esta lectura valen para hablar de ahora: bolsa abierta y todas las puntas con hora reciente.</summary>
    internal static bool Current(ReviewSnapshot s) => s.MarketOpen && !Old(s);
    private static string OldWhy(ReviewSnapshot s) => OldestSeconds(s) is double o && o > PaperLimits.MaxQuoteAgeSeconds ? $"la punta más vieja tenía {o:0} s" : "alguna punta no informa su hora";
    internal static string OldNote(ReviewSnapshot s) => !s.MarketOpen ? "Son cotizaciones con el mercado cerrado: no son precios de ahora." : OldestSeconds(s) > PaperLimits.MaxQuoteAgeSeconds ? $"Los precios no son vigentes: {OldWhy(s)}." : $"No se sabe si los precios son vigentes: {OldWhy(s)}.";

    private static ReviewQuality Quality(ReviewSnapshot? s, List<string> missing)
    {
        double? age = s != null && OldestSeconds(s) is double o ? Math.Round(o) : null;
        var why = missing.Distinct().ToList(); string state = s == null ? "sin_lectura" : why.Count > 0 ? "parcial" : "completa";
        if (s is { MarketOpen: false }) why.Add("mercado cerrado: estos precios no sirven para ejecutar");
        if (state == "completa" && Old(s)) { state = "vieja"; why.Add(OldWhy(s!)); }
        return new(state, s?.At, s?.Source, age, why);
    }

    private static List<ReviewChange> Changes(ReviewPosition p, ReviewDates dates, ReviewState? a, ReviewState? b, ReviewSnapshot? now, DateTime at)
    {
        var rows = new List<ReviewChange>();
        void Add(string id, string name, string unit, double? x, double? y, int digits = 2)
        {
            double? r(double? v) => v is double d ? Math.Round(d, digits) : null;
            string? missing = x == null && y == null ? "falta al entrar y ahora" : x == null ? "falta la foto de entrada" : y == null ? "falta el dato de ahora" : null;
            rows.Add(new(id, name, unit, r(x), r(y), r(y - x), missing));
        }
        var entry = p.EntryPhoto; DateTime? start = p.Entry.At ?? entry?.At;
        double? Left(DateTime? t, string? day) => t is DateTime u && ReviewPricing.Day(day) is DateOnly d ? Math.Max(0, d.DayNumber - TradeMarket.TodayNy(u).DayNumber) : null;
        Add("spy", "SPY", "USD", entry?.Spot, now?.Spot);
        Add("dias_salida", "Días hasta la salida planificada", "días", Left(start, dates.PlannedSession), Left(at, dates.PlannedSession), 0);
        Add("dias_vencimiento", "Días hasta el primer vencimiento", "días", Left(start, dates.FirstExpiration), Left(at, dates.FirstExpiration), 0);
        for (int i = 0; i < p.Legs.Count; i++) if (!p.Legs[i].IsStock) Add($"iv_{i}", $"Volatilidad implícita {p.Legs[i].Name}", "puntos", a?.Iv[i] * 100, b?.Iv[i] * 100);
        bool Full(ReviewSnapshot? s) => s != null && s.Spot is > 0 && s.Quotes.Count == p.Legs.Count && p.Legs.Select((l, i) => l.IsStock || s.Quotes[i] is { Usable: true }).All(x => x);
        Add("medio", "Valor a precio medio", "USD", Full(entry) ? ReviewPricing.MidValue(p.Legs, entry!) : null, Full(now) ? ReviewPricing.MidValue(p.Legs, now!) : null);
        Add("cruce", "Costo de cruzar las puntas", "USD", Full(entry) ? ReviewPricing.Cross(p.Legs, entry!) : null, Full(now) ? ReviewPricing.Cross(p.Legs, now!) : null);
        var g = a == null ? null : ReviewPricing.Greeks(p.Legs, a); var h = b == null ? null : ReviewPricing.Greeks(p.Legs, b);
        Add("delta", "Ganancia si SPY sube 1 USD", "USD", g?.DeltaUsd, h?.DeltaUsd); Add("gamma", "Cambio de esa ganancia por cada USD de SPY", "USD", g?.GammaUsd, h?.GammaUsd, 4);
        Add("theta", "Ganancia por el paso de un día", "USD", g?.ThetaDayUsd, h?.ThetaDayUsd); Add("vega", "Ganancia si la volatilidad sube un punto", "USD", g?.VegaPointUsd, h?.VegaPointUsd);
        return rows;
    }

    // ── Riesgo que queda ──

    /// <summary>Resultado neto si se cierra ya a las puntas; null si falta la entrada o una punta.</summary>
    public static double? CloseNow(ReviewPosition p, ReviewSnapshot? now) => p.Entry.CashUsd is double c && Quoted(p, now) ? c + ReviewPricing.CloseCash(p.Legs, now!) - (p.Entry.FeeUsd ?? 0) - p.AssumedExitFeeUsd : null;
    public static bool Quoted(ReviewPosition p, ReviewSnapshot? s) => s != null && s.Quotes.Count == p.Legs.Count && p.Legs.Select((l, i) => l.IsStock ? s.Spot is > 0 : s.Quotes[i] is { Usable: true }).All(x => x);

    private static ReviewRisk Risk(ReviewPosition p, ReviewSnapshot? now, ReviewState? state, ReviewDates dates, DateTime at)
    {
        double? close = CloseNow(p, now), cross = Quoted(p, now) ? ReviewPricing.Cross(p.Legs, now!) : null;
        var (best, worst) = Bounds(p.Legs, p.Entry.CashUsd, p.Entry.FeeUsd ?? 0, p.AssumedExitFeeUsd, close);
        double? cost = cross + p.AssumedExitFeeUsd;
        return new()
        {
            CloseNowNetUsd = R(close), MidNetUsd = R(close + cross), CrossUsd = R(cross), ExitFeeUsd = Math.Round(p.AssumedExitFeeUsd, 2),
            ExitCostShareOfGainPct = cost is double c && best.FromNowUsd is double g && g + c > 0 ? Math.Round(c / (g + c) * 100, 0) : null,
            BestAtExpiration = best, WorstAtExpiration = worst, Exposures = Exposures(p, now, dates, at),
        };
    }

    /// <summary>
    /// Máximos del contrato al vencimiento, en total y contra cerrar ahora. Sólo existen con un único vencimiento: si una pata vence después, su valor ese día no lo
    /// fija el contrato y no se inventa.
    /// </summary>
    public static (ReviewBound Best, ReviewBound Worst) Bounds(IReadOnlyList<ReviewLeg> legs, double? cash, double entryFee, double exitFee, double? closeNow)
    {
        ReviewBound No(string limit, string note) => new(limit, null, null, note);
        if (legs.Count == 0 || cash is not double c) return (No("sin_dato", "falta lo cobrado o pagado al entrar"), No("sin_dato", "falta lo cobrado o pagado al entrar"));
        if (legs.Where(l => !l.IsStock).Select(l => l.Expiration).Distinct().Count() > 1)
        {
            // Un call vendido sin acciones ni otro call que venza igual o después queda solo: ahí la pérdida no depende de nada, no tiene tope.
            bool naked = legs.Any(v => v.Type == "CALL" && v.Units < 0 && legs.Where(l => l.IsStock || l.Type == "CALL" && string.CompareOrdinal(l.Expiration, v.Expiration) >= 0).Sum(l => l.Units) < -1e-9);
            var x = No("depende_de_pata_larga", "hay vencimientos distintos: el resultado al primero depende de cuánto valga la pata que sigue viva"); return (x, naked ? No("ilimitado", "vende un call sin una compra que venza igual o después: pierde sin tope si SPY sube") : x);
        }
        double At(double s) => c + legs.Sum(l => l.Units * (l.IsStock ? s : l.Type == "CALL" ? Math.Max(0, s - l.Strike!.Value) : Math.Max(0, l.Strike!.Value - s)));
        double slope = legs.Where(l => l.IsStock || l.Type == "CALL").Sum(l => l.Units); var points = legs.Where(l => !l.IsStock).Select(l => l.Strike!.Value).Append(0).Select(At).ToList();
        ReviewBound B(double gross, double fee, string note) { double net = gross - fee; return new("numero", Math.Round(net, 2), R(net - closeNow), note); }
        return (slope > 1e-9 ? No("ilimitado", "gana sin tope si SPY sube") : B(points.Max(), entryFee + exitFee, "mejor caso al vencimiento con comisiones de entrada y salida estimadas"),
            slope < -1e-9 ? No("ilimitado", "pierde sin tope si SPY sube") : B(points.Min(), entryFee + exitFee, "si vence en su peor precio; incluye la comisión de salida supuesta"));
    }

    /// <summary>Asignación, dividendo y vencimiento, pata por pata. Mismos umbrales que los avisos de Paper.</summary>
    private static List<ReviewExposure> Exposures(ReviewPosition p, ReviewSnapshot? now, ReviewDates dates, DateTime at)
    {
        var list = new List<ReviewExposure>(); var today = TradeMarket.TodayNy(at); var ex = PaperAccount.NextExDividend(today); var exit = ReviewPricing.Day(dates.PlannedSession);
        foreach (var g in p.Legs.Where(l => !l.IsStock).GroupBy(l => l.Expiration!))
        {
            int left = ReviewPricing.Day(g.Key)!.Value.DayNumber - today.DayNumber;
            if (left <= 7) list.Add(new("vencimiento_" + g.Key, left <= 0 ? "alta" : "media", $"{(left < 0 ? "Venció" : left == 0 ? "Vence hoy" : $"Vence en {left} días")}: cerca del strike vendido, un movimiento chico decide si termina en acciones de SPY."));
        }
        if (dates.Overdue) list.Add(new("salida_vencida", "alta", $"La salida planificada era el {dates.PlannedSession} y sigue abierta."));
        for (int i = 0; i < p.Legs.Count; i++)
        {
            var l = p.Legs[i]; if (l.IsStock || l.Units > 0) continue;
            bool call = l.Type == "CALL"; double shares = Math.Abs(l.Units), k = l.Strike!.Value; string id = $"{k:0.##}{(call ? "C" : "P")}_{l.Expiration}", then = $"Serían {shares:0} acciones {(call ? "vendidas" : "compradas")} a {k:0.##}: {shares * k:0} USD.";
            bool pays = call && ex <= ReviewPricing.Day(l.Expiration);
            if (now?.Spot is not double spot) { list.Add(new("sin_spy_" + id, "media", $"Sin SPY no se puede medir la asignación de {l.Name}.")); continue; }
            double inside = call ? spot - k : k - spot;
            if (inside > 0 && now.Quotes[i]?.Mid is not double) list.Add(new("sin_precio_" + id, "media", $"{l.Name} está dentro del dinero y no hay precio para medir la asignación. {then}"));
            else if (inside > 0)
            {
                double time = Math.Max(0, now.Quotes[i]!.Mid!.Value - inside);
                if (time <= PaperAccount.ThinTimeValue) list.Add(new("asignacion_" + id, "alta", $"{l.Name} está dentro del dinero y le quedan {time:0.00} de valor de tiempo: pueden asignarla en cualquier momento. {then}"));
                else if (pays && ex.DayNumber - today.DayNumber <= 5 && time <= PaperAccount.AssumedDividend) list.Add(new("dividendo_" + id, "alta", $"SPY suele pagar dividendo el {ex:dd/MM} y a {l.Name} le quedan {time:0.00} de valor de tiempo: pueden asignarla el día antes. {then}"));
                else list.Add(new("dentro_" + id, "media", $"{l.Name} está dentro del dinero, con {time:0.00} de valor de tiempo. Todavía no conviene ejercerla. {then}"));
            }
            if (pays && (exit == null || ex <= exit)) list.Add(new("ex_dividendo_" + id, "baja", $"La próxima fecha ex-dividendo habitual, {ex:dd/MM/yyyy}, cae antes de la salida planificada. Es una estimación del calendario."));
        }
        return list;
    }

    // ── Tesis ──

    /// <summary>Los datos propios de la posición, más los del tablero. Los de la posición mandan si se llaman igual.</summary>
    private static Dictionary<string, ReviewReading> Readings(IReadOnlyDictionary<string, ReviewReading> market, ReviewDates dates, ReviewRisk risk, ReviewSnapshot? now, DateTime at)
    {
        var all = new Dictionary<string, ReviewReading>(market);
        bool stale = now == null || !now.MarketOpen || !PaperLimits.Fresh(now.At, at);
        if (now?.Spot is double s) all["spy"] = new(s, now.At, now.Source, stale);
        if (risk.CloseNowNetUsd is double r) all["resultado_usd"] = new(r, now!.At, now.Source, stale || Old(now));
        if (ReviewPricing.Day(dates.PlannedSession) is DateOnly d) all["dias_salida"] = new(d.DayNumber - TradeMarket.TodayNy(at).DayNumber, at, "calendario");
        return all;
    }

    public static ThesisState Thesis(ReviewThesis? t, IReadOnlyDictionary<string, ReviewReading> readings)
    {
        var list = (t?.Conditions ?? Array.Empty<ThesisCondition>()).Select(c =>
        {
            ConditionState S(string state, double? v = null, ReviewReading? r = null, string? missing = null) => new(c.Id, c.Kind, c.Text, c.Effect, state, v, c.Metric == null ? null : $"{c.Metric} {c.Op} {c.Threshold?.ToString(CultureInfo.InvariantCulture)}", r?.At, r?.Source, missing);
            if (c.Metric == null || c.Threshold is not double limit || c.Op is not (">" or ">=" or "<" or "<=")) return S("no_vigilada", missing: "falta el dato, la comparación o el número");
            if (!readings.TryGetValue(c.Metric, out var r)) return S("sin_dato", missing: $"no hay lectura de {c.Metric}");
            bool met = c.Op switch { ">" => r.Value > limit, ">=" => r.Value >= limit, "<" => r.Value < limit, _ => r.Value <= limit };
            return r.Stale ? S("dato_viejo", r.Value, r, "la lectura no es vigente: no alcanza para decidir") : S(met ? "cumplida" : "no_cumplida", r.Value, r);
        }).ToList();
        if (!string.IsNullOrWhiteSpace(t?.InvalidationText)) list.Add(new("texto", "otra", t!.InvalidationText!, "invalida", "no_vigilada", null, null, null, null, "es texto libre: nadie la vigila"));
        var against = list.Where(c => c.Effect == "invalida").ToList(); var watched = against.Where(c => c.State != "no_vigilada").ToList();
        var (state, reads) = against.Any(c => c.State == "cumplida") ? ("invalidada", "Se cumplió una condición que daba la tesis por terminada.")
            : watched.Count == 0 ? ("sin_vigilancia", against.Count == 0 ? "No hay ninguna condición que la dé por terminada." : "La invalidación es sólo texto: GaleCore no la vigila.")
            : watched.Any(c => c.State != "no_cumplida") ? ("parcial", "Falta evaluar al menos una condición con un dato vigente.")
            : ("vigente", watched.Count == against.Count ? "Ninguna condición de invalidación se cumple." : "Ninguna condición vigilada se cumple; hay otra que es sólo texto.");
        return new(state, reads, list);
    }

    private static double? R(double? v) => v is double d ? Math.Round(d, 2) : null;
}
