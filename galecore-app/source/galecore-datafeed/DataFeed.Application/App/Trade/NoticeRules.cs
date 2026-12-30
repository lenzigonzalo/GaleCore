using DataFeed.Application.App.Runtime;

namespace DataFeed.Application.App.Trade;

/// <summary>
/// Algo que hoy exige atención, sacado del libro. <c>Text</c> es lo que puede salir de GaleCore: sin importes, strikes ni cuentas. <c>Detail</c> queda adentro.
/// <c>Key</c>: con la misma clave no se avisa de nuevo, salvo <c>RepeatAfter</c>.
/// </summary>
public record NoticeDraft(string Key, string Priority, string Text, string Detail, DateTime ValidUntil)
{
    public const string Urgent = "urgente", Important = "importante";
    /// <summary>Si sigue pasando y nadie lo marcó visto, se insiste recién después de este tiempo. Null: una sola vez.</summary>
    public TimeSpan? RepeatAfter { get; init; }
}

/// <summary>Algo que corre fuera del ciclo (reglas de cartera, agentes) y cuándo terminó bien por última vez.</summary>
public record NoticeWatcher(string Name, DateTime? LastRunAt);

/// <summary>
/// La señal que recibe el vigilante de afuera. State: vivo, falla (la API anda pero la revisión o los avisos no) o pausa (no hay nada que vigilar).
/// Que no llegue ninguna es lo que delata una PC apagada, sin internet o la API caída.
/// </summary>
public record LifeSign(DateTime At, string State, string? Problem);

/// <summary>
/// Qué se avisa. No es otro motor: no lee precios ni decide salidas, sólo mira lo que <see cref="PaperCycle"/> ya dejó en el libro. Las horas de los
/// textos son de Argentina.
/// </summary>
public static class NoticeRules
{
    /// <summary>La revisión corre cada 5 minutos: con 12 se perdieron dos seguidas. Calm: si dejó de pasar ese tiempo con la bolsa abierta, lo próximo es otro episodio.</summary>
    public static readonly TimeSpan ReviewLate = TimeSpan.FromMinutes(12), PriceLate = TimeSpan.FromMinutes(15), Insist = TimeSpan.FromMinutes(60), Calm = TimeSpan.FromMinutes(30), Pulse = TimeSpan.FromMinutes(5);
    private static readonly TimeZoneInfo Argentina = Zone();
    private static TimeZoneInfo Zone()
    {
        try { return TimeZoneInfo.FindSystemTimeZoneById("America/Argentina/Buenos_Aires"); }
        catch (TimeZoneNotFoundException) { return TimeZoneInfo.FindSystemTimeZoneById("Argentina Standard Time"); }
    }
    public static string Hour(DateTime utc) => TimeZoneInfo.ConvertTimeFromUtc(DateTime.SpecifyKind(utc, DateTimeKind.Utc), Argentina).ToString("HH:mm");
    private static string Date(DateTime utc) => TimeZoneInfo.ConvertTimeFromUtc(DateTime.SpecifyKind(utc, DateTimeKind.Utc), Argentina).ToString("dd/MM");

    /// <param name="startedAt">Cuándo arrancó este proceso: recién prendido no puede estar atrasado.</param>
    public static List<NoticeDraft> From(PaperBook b, DateTime now, DateTime startedAt, IEnumerable<NoticeWatcher>? watchers = null)
    {
        var r = new List<NoticeDraft>(); var today = TradeMarket.TodayNy(now); string day = today.ToString("yyyy-MM-dd");
        bool market = TradeMarket.Phase(now) == "abierto"; DateTime opens = TradeMarket.Utc(today, new(9, 30, 0)), closes = TradeMarket.Utc(today, TradeMarket.CloseNy(today));
        void Add(string key, string priority, string text, string detail, DateTime? until = null, bool insist = false) =>
            r.Add(new(key, priority, text, detail, until ?? (market ? closes : now.AddHours(24))) { RepeatAfter = insist ? Insist : null });
        static DateTime Latest(params DateTime?[] at) => at.Max() ?? DateTime.MinValue;

        if (b.Blocked is { } block) Add($"freno:{block.State}:{block.At:yyyyMMddHHmmss}", NoticeDraft.Important, "Las entradas están frenadas: algo no coincide con IBKR y hay que revisarlo.", block.Detail, now.AddHours(24));
        foreach (var c in b.Closed.Where(c => c.Position.RealizedPnl == null)) Add($"resultado:{c.Position.PositionId}", NoticeDraft.Important, "Una operación terminó y falta cargar su resultado.", c.Settlement?.Detail ?? "El cierre no tiene precio cargado.", now.AddHours(24));
        if (b.Open?.Settlement is { State: SettlementHold.Pending, NextCheckAt: null } hold) Add($"liquidacion:{b.Open.Position.PositionId}", NoticeDraft.Important, "La posición venció y falta verificar su liquidación.", hold.Detail, now.AddHours(24));

        // Una orden también termina o queda en duda después del cierre: se avisa esa tarde. Con la bolsa cerrada no se insiste.
        if (b.Pending is { } order)
        {
            string what = order.Kind == "close" ? "El cierre" : "La apertura";
            if (order.State == "partial") Add($"orden:{order.Ref}:partial", NoticeDraft.Urgent, $"{what} se ejecutó sólo en parte: hay que resolverlo en TWS.", order.Reason ?? order.Ref, insist: market);
            else if (order.State == "unknown" && now - order.SentAt > TimeSpan.FromMinutes(2)) Add($"orden:{order.Ref}:unknown", NoticeDraft.Urgent, $"{what} se envió y no se sabe si se ejecutó: mirá TWS.", order.Reason ?? order.Ref, insist: market);
        }
        // Dura hasta que se envía otra orden: con el canal caído no se pierde. Lo que canceló el trader ya lo sabe, y el simulado contesta en el acto.
        if (b.Open != null && b.LastUnfilled is { Kind: "close", Reason: not ("cancelada_por_el_trader" or "limite_no_alcanzado") } end)
            Add($"cierre_no_ejecutado:{end.Ref}", NoticeDraft.Urgent, end.Reason == "a_comprobar" ? "No se pudo comprobar si el cierre que confirmaste se ejecutó: mirá TWS." : "El cierre que confirmaste terminó sin ejecutarse: la posición sigue abierta.", end.Ref);
        if (market && b.Open is { Settlement: not { State: SettlementHold.Pending } } open)
        {
            var p = open.Position; string id = p.PositionId; bool confirms = open.Broker != SimulatedBroker.Id;   // la simulada se cierra sola: no hay nada que confirmar
            var ticket = b.Ticket is { Kind: "close", Reason: not (null or "MANUAL") } t ? t : null;
            if (ticket != null && now < ticket.ExpiresAt)
            {
                var until = ticket.ExpiresAt < closes ? ticket.ExpiresAt : closes;
                Add($"salida:{id}:{ticket.Reason}:{day}", Exit(ticket.Reason!).Priority, $"{Exit(ticket.Reason!).Text} Hay un cierre preparado hasta las {Hour(until)}: no sale sin tu confirmación.", $"Límite {ticket.Structure.Credit:0.00}.", until, Exit(ticket.Reason!).Priority == NoticeDraft.Urgent);
            }
            // Se cumplió una regla y no hay cierre preparado. Recién vencido no cuenta: el ciclo prepara otro en su próxima pasada.
            else if (confirms && p is { LastValuedAt: { } at, LastSpreadValue: { } value, ValuationProblems: null } && now - at < ReviewLate
                && ShadowFillSimulator.EvaluateExits(p, PaperCycle.ExitsFor(p.EntryCredit, open.ExitPlan!.Dte(p.Legs[0].Expiration!)), value, p.CurrentDte ?? int.MaxValue) is { } reason && !(reason == "STOP_LOSS" && open.Stop is { ConfirmedAt: null }))
            {
                // Con un cierre esperando su límite no se prepara otro: si llegó a lo urgente, el trader tiene que saber que todavía no salió.
                if (b.Pending is { Kind: "close", State: "working" or "received" } waits && waits.Reason != reason && Exit(reason).Priority == NoticeDraft.Urgent)
                    Add($"cierre_espera:{waits.Ref}:{reason}", NoticeDraft.Urgent, $"{Exit(reason).Text} Tu cierre todavía espera a su precio: no salió.", waits.Ref);
                else if (b.Pending == null && (b.Ticket == null || now - b.Ticket.ExpiresAt > ReviewLate)) Add($"salida:{id}:{reason}:{day}", Exit(reason).Priority, $"{Exit(reason).Text} GaleCore no tiene un cierre preparado: si querés salir ahora, es desde TWS.", $"Cuenta: {b.AccountState ?? "sin comparar"}.", insist: Exit(reason).Priority == NoticeDraft.Urgent);
            }
            if (open.ExitDueSince != null && r.All(x => !x.Key.StartsWith("salida:"))) Add($"fecha:{id}:{day}", NoticeDraft.Important, "Llegó la fecha de salida y la posición sigue abierta.", $"Desde el {open.ExitDueSince}.");
            if (open.Alerts.FirstOrDefault(a => a.Id == StopCheck.Alert) is { } near) Add($"stop_previo:{id}:{open.Stop?.SeenAt:yyyyMMddHHmmss}", NoticeDraft.Important, "La posición tocó la pérdida límite y GaleCore lo está confirmando.", near.Text);
            foreach (var a in open.Alerts.Where(a => a.Severity != "baja" && a.Id is not ("spy_sin_cotizacion" or StopCheck.Alert)))
                Add(a.Severity == "alta" ? $"riesgo:{id}:{a.Id}:{day}" : $"riesgo:{id}:{a.Id}", a.Severity == "alta" ? NoticeDraft.Urgent : NoticeDraft.Important,
                    a.Id == "vence_hoy" ? "La posición vence hoy: si no se cierra puede terminar en acciones." : a.Id == "vence_pronto" ? "La posición vence en menos de una semana." : "La posición puede ser asignada.", a.Text);
            if (now - Latest(p.LastValuedAt, p.EntryAt, opens, startedAt) > PriceLate) Add($"sin_precio:{id}:{day}", NoticeDraft.Urgent, "No se puede valuar la posición: la pérdida límite no se está controlando.", p.ValuationProblems?.FirstOrDefault() ?? "Sin valuación reciente.", insist: true);
        }
        if (market && (b.Open ?? (object?)b.Pending) != null)
        {
            if (b.AccountState == "sin_confirmar") Add($"ibkr:{day}", NoticeDraft.Important, "No se puede confirmar la cuenta en IBKR: mientras tanto GaleCore no prepara cierres.", "Puente o TWS sin conexión.", insist: true);
            if (ReviewStopped(b, now, startedAt)) Add($"monitor:{day}", NoticeDraft.Urgent, $"La revisión de la posición está detenida{(b.LastRunAt is { } last ? $" desde el {Date(last)} a las {Hour(last)}" : "")}.", "El ciclo no corre.", insist: true);
        }
        foreach (var w in watchers ?? Array.Empty<NoticeWatcher>())
            if (LastOpen(now) is { } started && !(w.LastRunAt >= started)) Add($"sin_revisar:{w.Name}:{w.LastRunAt:yyyyMMdd}", NoticeDraft.Important, $"{w.Name}: {(w.LastRunAt is { } last ? "sin revisar desde el " + Date(last) : "todavía no se revisó")}.", "", now.AddHours(24));
        return r;
    }

    private static (string Priority, string Text) Exit(string reason) => reason switch
    {
        "STOP_LOSS" => (NoticeDraft.Urgent, "La posición llegó a la pérdida límite."), "ASSIGNMENT_RISK" => (NoticeDraft.Urgent, "La posición tiene riesgo de asignación."),
        "TAKE_PROFIT" => (NoticeDraft.Important, "La posición llegó a la ganancia buscada."), "TIME_EXIT" => (NoticeDraft.Important, "Llegó la fecha de salida."), _ => (NoticeDraft.Important, "Se cumplió una regla de salida."),
    };

    private static bool ReviewStopped(PaperBook b, DateTime now, DateTime startedAt) => TradeMarket.Phase(now) == "abierto" && (b.Open is { Settlement: not { State: SettlementHold.Pending } } || b.Pending != null)
        && now - new[] { b.LastRunAt ?? DateTime.MinValue, startedAt, TradeMarket.Utc(TradeMarket.TodayNy(now), new(9, 30, 0)) }.Max() > ReviewLate;

    /// <summary>Cuándo abrió la última rueda que ya lleva media hora.</summary>
    private static DateTime? LastOpen(DateTime now)
    {
        for (int i = 0; i < 10; i++) { var open = TradeMarket.Utc(TradeMarket.TodayNy(now).AddDays(-i), new(9, 30, 0)); if (now - open >= TimeSpan.FromMinutes(30) && TradeMarket.Phase(open) == "abierto") return open; }
        return null;
    }

    public static bool HasWork(PaperBook b) => b.Open != null || b.Pending != null;

    /// <summary>
    /// El vigilante de afuera espera una señal de lunes a viernes de 9:30 a 16:00 de Nueva York, también en feriados y ruedas cortas: no conoce ese calendario. Null:
    /// fuera de ese horario, donde no la espera.
    /// </summary>
    public static LifeSign? Life(PaperBook b, DateTime now, DateTime startedAt, string? channelProblem)
    {
        if (!HasWork(b)) return new(now, "pausa", null);
        if (!Expected(now)) return null;
        string? problem = ReviewStopped(b, now, startedAt) ? "revisión detenida" : channelProblem;
        return new(now, problem == null ? "vivo" : "falla", problem);
    }
    private static bool Expected(DateTime now) => TradeMarket.TodayNy(now).DayOfWeek is not (DayOfWeek.Saturday or DayOfWeek.Sunday) && TradeMarket.TimeNy(now) is var t && t >= new TimeSpan(9, 30, 0) && t < new TimeSpan(16, 0, 0);

    /// <summary>La próxima señal, si hay algo que vigilar; null si alcanza con que cambie el libro.</summary>
    public static DateTime? NextPulse(PaperBook b, DateTime now)
    {
        if (!HasWork(b)) return null;
        if (Expected(now + Pulse)) return now + Pulse;
        for (int i = 0; i < 5; i++) { var open = TradeMarket.Utc(TradeMarket.TodayNy(now).AddDays(i), new(9, 30, 0)); if (open > now && Expected(open)) return open; }
        return null;
    }
}
