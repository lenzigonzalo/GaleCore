using DataFeed.Application.App.Runtime;
using DataFeed.Application.App.Runtime.Contracts;
using DataFeed.Application.App.Shared;

namespace DataFeed.Application.App.Trade;

public record BrokerLeg(string Expiration, string Right, double Strike, double Quantity);

/// <summary>
/// Lo que informa el bróker sobre SPY: opciones, acciones (llegan por asignación o ejercicio) y referencias de las órdenes vivas. Known=false: no
/// contestó o no está conectado, y no se supone nada.
/// </summary>
public record BrokerAccount(bool Known, string? Problem, List<BrokerLeg> Legs, double Shares = 0, List<string>? Orders = null)
{
    /// <summary>Saldos de la cuenta entera; null si el bróker no los dio en USD.</summary>
    public BrokerBalances? Balances { get; init; }
}

/// <summary>Una inconsistencia con la cuenta. Frena las entradas hasta que el trader la revise, aunque la cuenta vuelva a coincidir sola.</summary>
public record EntryBlock(string State, string Detail, DateTime At)
{
    /// <summary>La orden cuyo resultado quedó en duda: para levantar el freno hay que decir si falta anotarlo.</summary>
    public PaperOrder? Order { get; init; }
}

/// <summary>Riesgo de vencimiento o asignación de una posición abierta. Severity: alta, media.</summary>
public record PaperAlert(string Id, string Severity, string Text);

/// <summary>
/// Lo que GaleCore tiene anotado contra lo que hay en la cuenta. State: igual, distinta, acciones, orden_ajena,
/// cerrada_afuera, vencida, en_curso, sin_confirmar, no_aplica
/// (el destino simulado no tiene cuenta).
/// </summary>
public record AccountCheck(string State, string Detail, DateTime At)
{
    public bool Ok => State is "igual" or "no_aplica";
    /// <summary>No alcanza con que se arregle sola: alguien tiene que mirar qué pasó.</summary>
    public bool Incident => State is "distinta" or "acciones" or "orden_ajena";
}

/// <summary>Si la orden preparada se puede enviar ahora y, si no, por qué.</summary>
public record PaperTicketState(bool CanConfirm, string? Blocked, bool Expired)
{
    /// <summary>El cierre paga más de lo que la estructura puede valer: hay que aceptarlo aparte para que salga.</summary>
    public bool NeedsWidthOk { get; init; }
    /// <summary>El cierre se armó con el precio viejo de alguna pata: hay que aceptarlo aparte para que salga.</summary>
    public bool NeedsStaleOk { get; init; }
    /// <summary>En un cierre: resultado neto estimado si se ejecuta al límite, con la comisión conocida y el supuesto para lo que falta.</summary>
    public double? CloseResultUsd { get; init; }
    /// <summary>En una apertura: la fecha elegida, la de su regla y cuál manda.</summary>
    public PaperExitPlan? ExitPlan { get; init; }
    /// <summary>Algo que hay que ver antes de confirmar y que no lo impide: un cierre que paga más de lo que la estructura puede valer.</summary>
    public string? Warning { get; init; }
    /// <summary>Lo que costaría ejecutarla a este límite.</summary>
    public PaperCost? Cost { get; init; }
    /// <summary>Entre qué valores se puede cambiar el límite; null si no se puede.</summary>
    public LimitRange? LimitRange { get; init; }
}

/// <summary>
/// La posición para mostrar: <see cref="RiskUsd"/> incluye costos, igual que el control de riesgo. El resultado sale de precios de mercado leídos
/// por GaleCore, no del bróker; lo que el bróker confirma es que la posición existe (<see cref="AccountCheck"/>).
/// </summary>
public record PaperOpenState(double RiskUsd, string PriceSource, int? ValuedAgeSeconds, bool ValuationStale, bool CanClose, string? CloseBlocked)
{
    public bool StopReviewRequired { get; init; }
}

public record PaperCan(bool Can, string? Why);

/// <summary>
/// Cinco capacidades que fallan por separado. Valorar depende de los precios (Tastytrade); monitorear y cancelar, de IBKR; abrir y cerrar, de los dos y
/// de los controles.
/// </summary>
public record PaperCapabilities(PaperCan Value, PaperCan Monitor, PaperCan Open, PaperCan Close, PaperCan Cancel);

public static class PaperAccount
{
    /// <summary>Después de una ejecución la cuenta puede tardar en reflejarla.</summary>
    public static readonly TimeSpan Settling = TimeSpan.FromMinutes(2);
    /// <summary>El seguimiento valúa cada 5 minutos: pasado el doble, el resultado es viejo.</summary>
    public static readonly TimeSpan ValuationLife = TimeSpan.FromMinutes(10);

    public static AccountCheck Compare(PaperBook b, BrokerAccount? account, DateTime now)
    {
        if (account == null) return new("no_aplica", "Ejecución simulada: no hay cuenta para comparar.", now);
        if (!account.Known) return new("sin_confirmar", $"No se pudo comparar con IBKR: {account.Problem ?? "no contestó"}.", now);
        if (account.Shares != 0) return new("acciones", $"IBKR tiene {account.Shares:+0;−0} acciones de SPY: puede ser una asignación o un ejercicio. Resolvelo en TWS.", now);
        var foreign = (account.Orders ?? new()).Where(o => o != b.Pending?.Ref).ToList();
        if (foreign.Count > 0) return new("orden_ajena", $"IBKR tiene una orden viva de SPY que GaleCore no registra ({string.Join(", ", foreign)}).", now);
        if (b.Pending != null) return new("en_curso", "Hay una orden en curso: se compara cuando termine.", now);
        var expected = b.Open?.Position.Legs.ToDictionary(l => (l.Expiration ?? "", l.Type == "PUT" ? "P" : "C", l.Strike), l => (double)(l.Side == "SELL" ? -1 : 1)) ?? new();
        var held = account.Legs.Where(l => l.Quantity != 0).ToDictionary(l => (l.Expiration, l.Right, l.Strike), l => l.Quantity);
        if (expected.Count == held.Count && expected.All(e => held.TryGetValue(e.Key, out var q) && q == e.Value))
            return new("igual", b.Open == null ? "IBKR no tiene opciones de SPY, igual que GaleCore." : "IBKR confirma la posición, pata por pata.", now);
        var last = b.Open?.Position.EntryAt ?? b.Closed.LastOrDefault()?.Position.ExitAt;
        if (last is DateTime t && now - t < Settling) return new("en_curso", "Recién se ejecutó: IBKR todavía puede estar actualizando la cuenta.", now);
        if (b.Open != null && held.Count == 0 && string.CompareOrdinal(b.Open.Position.Legs[0].Expiration, TradeMarket.TodayNy(now).ToString("yyyy-MM-dd")) < 0)
            return new("vencida", "Venció y ya no está en IBKR: falta liquidarla.", now);
        if (b.Open != null && held.Count == 0) return new("cerrada_afuera", "GaleCore la tiene abierta y en IBKR ya no está.", now);
        string Text(IEnumerable<KeyValuePair<(string E, string R, double K), double>> legs) => string.Join(", ", legs.Select(l => $"{l.Value:+0;−0} {l.Key.K:0.##}{l.Key.R} {l.Key.E}"));
        return new("distinta", b.Open == null ? $"IBKR tiene opciones de SPY que GaleCore no abrió: {Text(held)}." : $"No coinciden. GaleCore: {Text(expected)}. IBKR: {Text(held)}.", now);
    }

    /// <summary>Valor de tiempo por debajo del cual a quien compró la opción le puede convenir ejercerla antes.</summary>
    public const double ThinTimeValue = 0.20;
    /// <summary>Dividendo trimestral de SPY supuesto, a propósito alto: no hay una fuente propia de dividendos.</summary>
    public const double AssumedDividend = 2.00;

    /// <summary>SPY paga dividendo por trimestre; la fecha habitual es el tercer viernes de marzo, junio, septiembre y diciembre.</summary>
    public static DateOnly NextExDividend(DateOnly from)
    {
        for (var m = new DateOnly(from.Year, from.Month, 1); ; m = m.AddMonths(1))
        {
            if (m.Month % 3 != 0) continue;
            var friday = m.AddDays(((int)DayOfWeek.Friday - (int)m.DayOfWeek + 7) % 7 + 14);
            if (friday > from) return friday;
        }
    }

    private static readonly System.Globalization.CultureInfo Es = System.Globalization.CultureInfo.GetCultureInfo("es-AR");
    /// <summary>Lo que puede terminar en acciones: vencimiento cerca y patas vendidas que ya convendría ejercer.</summary>
    public static List<PaperAlert> Alerts(ShadowPosition p, IReadOnlyList<OptionRow> rows, double spot, DateOnly today)
    {
        var alerts = new List<PaperAlert>();
        var expiration = DateOnly.Parse(p.Legs[0].Expiration!, System.Globalization.CultureInfo.InvariantCulture); int dte = expiration.DayNumber - today.DayNumber;
        if (dte <= 0) alerts.Add(new("vence_hoy", "alta", "Vence hoy: si no se cierra, puede terminar en acciones de SPY."));
        else if (dte <= 7) alerts.Add(new("vence_pronto", "media", $"Vence en {dte} días: cerrala antes para evitar una asignación."));
        var ex = NextExDividend(today);
        foreach (var l in p.Legs.Where(l => l.Side == "SELL"))
        {
            bool call = l.Type == "CALL"; double intrinsic = call ? spot - l.Strike : l.Strike - spot;
            if (!(intrinsic > 0)) continue;
            string leg = $"{l.Strike:0.##}{(call ? "C" : "P")}";
            if (rows.FirstOrDefault(r => r.Strike == l.Strike && r.Type == (call ? "C" : "P"))?.Mid is not double mid) { alerts.Add(new("sin_precio_" + leg, "media", $"La {leg} vendida está dentro del dinero y no hay precio para medir el riesgo de asignación.")); continue; }
            double time = Math.Max(0, mid - intrinsic);
            if (time <= ThinTimeValue) alerts.Add(new("asignacion_" + leg, "alta", $"La {leg} vendida está dentro del dinero y le quedan {time:0.00} de valor de tiempo: pueden asignarla en cualquier momento."));
            else if (call && ex <= expiration && ex.DayNumber - today.DayNumber <= 5 && time <= AssumedDividend) alerts.Add(new("dividendo_" + leg, "alta", $"SPY suele pagar dividendo el {ex:dd/MM}: la {leg} vendida puede ser asignada el día antes."));
            else alerts.Add(new("adentro_" + leg, "baja", string.Create(Es, $"La {leg} vendida está {intrinsic / spot * 100:0.0} % dentro del dinero, con {time:0.00} de valor de tiempo. Si la asignan, quedás con 100 acciones de SPY {(call ? "vendidas" : "compradas")} a {l.Strike:0.##}.")));
        }
        return alerts;
    }

    /// <summary>El cierre de SPY con que se liquida un vencimiento, o por qué no sirve. <c>Reason</c> null: es confiable.</summary>
    public record SettlementPrice(double? Close, double? Seen, string? Reason, string Detail);

    /// <summary>
    /// Sólo sirve un cierre sin ninguna duda. SPY tiene su fecha ex el tercer viernes del último mes del trimestre (52 de 52 desde 2014, corrida un día por
    /// feriado): si venció la víspera y ninguna fuente informó la distribución, el cierre puede venir restado sin que se note.
    /// </summary>
    public static SettlementPrice PriceFor(IReadOnlyList<DailyBar>? spy, string expiration, bool readAfter = true)
    {
        if (spy?.FirstOrDefault(x => x.Date == expiration) is not { } bar) return new(null, null, "sin_cierre", "Venció y falta el cierre de SPY de esa fecha.");
        SettlementPrice No(string reason, string why) => new(null, bar.Close, reason, $"Venció y el cierre de SPY de esa fecha no está verificado: {why}.");
        if (!readAfter) return No("lectura_vieja", "la última lectura es anterior a que terminara esa rueda");
        if (bar.Doubtful) return No("cierre_en_duda", "no cierra con los precios de su propia rueda");
        if (bar.Unconfirmed) return No("sin_confirmar", "no se pudo confirmar si hubo una distribución");
        var day = DateOnly.ParseExact(expiration, "yyyy-MM-dd", System.Globalization.CultureInfo.InvariantCulture); var ex = NextExDividend(day);
        while (NyseCalendar.Kind(ex) == NyseDay.Closed) ex = ex.AddDays(-1);
        if (ex > day && TradeAdjustments.Adjacent(expiration, ex.ToString("yyyy-MM-dd")) && !spy.Any(x => x.Dividend > 0 && x.Date == ex.ToString("yyyy-MM-dd")))
            return No("falta_distribucion", $"era víspera de la fecha ex habitual ({ex:dd/MM}) y la distribución todavía no figura");
        return new(bar.Close, bar.Close, null, "");
    }

    /// <summary>Con la bolsa abierta: seis intentos, uno por hora; después uno por rueda, cinco más. Si no alcanza, queda para el trader y no despierta más.</summary>
    public static DateTime? NextSettlementCheck(int checks, DateTime now)
    {
        if (checks >= 11) return null;
        var hour = now.AddHours(1);
        return checks < 6 && TradeMarket.Phase(hour) == "abierto" ? hour : TradeMarket.NextOpen(now);
    }

    /// <summary>
    /// Cómo se cierra una posición vencida. Close=false: hay que esperar. Debit=null: se cierra sin resultado. Con cuenta, sólo cuando IBKR confirma que ya
    /// no quedan opciones ni acciones, y siempre sin resultado: que haya desaparecido no prueba si venció, se cerró en TWS o se asignó. El valor teórico
    /// queda escrito como referencia y el que vale lo carga el trader.
    /// </summary>
    public static (bool Close, double? Debit, string Detail) Settle(ShadowPosition p, double? spyClose, AccountCheck account)
    {
        if (account.State is not ("no_aplica" or "vencida")) return (false, null, account.State == "igual" ? "Venció e IBKR todavía la muestra." : account.Detail);
        double? debit = spyClose is double at ? OptionPayoff.Debit(p.Legs.Select(l => (l.Side, l.Type, l.Strike)), at) : null;
        if (account.State == "vencida") return (true, null, "Ya no está en IBKR. Cargá el resultado que figura en TWS." + (debit is double d ? $" Si llegó al vencimiento, con SPY en {spyClose:0.00} el cierre teórico es {d:0.00}." : ""));
        return debit == null ? (false, null, "Venció y falta el cierre de SPY de esa fecha.") : (true, debit, $"Cierre de SPY {spyClose:0.00}.");
    }

    /// <summary>Un precio de cierre que la estructura puede tener, con cinco centavos de tolerancia por las puntas.</summary>
    public static bool PossibleClose(ShadowPosition p, double debit)
    {
        var (min, max) = OptionPayoff.DebitRange(p.Legs.Select(l => (l.Side, l.Type, l.Strike)).ToList());
        return debit >= min - 0.05 && debit <= max + 0.05;
    }

    /// <summary>Cerrar por más de lo que la estructura puede valer es una horquilla muy abierta, no una pérdida contractual. Null: no pasa.</summary>
    public static string? OverWidth(ShadowPosition p, double debit)
    {
        double max = OptionPayoff.DebitRange(p.Legs.Select(l => (l.Side, l.Type, l.Strike)).ToList()).Max;
        return debit > max + 0.005 ? $"Cerrar a {debit:0.00} paga más de lo que esta estructura puede valer ({max:0.00}): la diferencia es horquilla." : null;
    }

    /// <summary>
    /// Los controles de una orden preparada son una foto de cuando se armó. Vencida, el precio ya no es vigente y no puede verse aprobado;
    /// sin vencer, se aclara de cuándo es.
    /// </summary>
    public static PaperTicket AsOf(PaperTicket t, DateTime now) => t with
    {
        Checks = t.Checks.Select(c => c.Name != PriceCheck ? c : now >= t.ExpiresAt ? c with { Ok = false, Detail = "la orden venció: preparala de nuevo" }
            : c with { Detail = $"{c.Detail}, al prepararla; se vuelve a leer al enviar" }).ToList(),
    };
    public const string PriceCheck = "Precio vigente", LegsCheck = "Precio de cada pata", RulesCheck = "Reglas de salida";

    public static PaperTicketState TicketState(PaperTicket t, PaperBook b, BrokerStatus broker, AccountCheck account, string phase, DateTime now)
    {
        bool expired = now >= t.ExpiresAt;
        string? blocked = expired ? "Venció: preparala de nuevo con precios actuales." : phase != "abierto" ? "El mercado está cerrado." : b.Pending != null ? "Hay una orden en curso."
            : !broker.Ready ? $"{broker.Name}: {broker.Detail}." : !account.Ok ? account.Detail : !t.Allowed ? "Un control no pasa." : null;
        if (t.Kind == "close" && t.Reason != "MANUAL" && b.Open is { } current && PaperCosts.StopReviewRequired(current))
            blocked = "El stop no protege. Revisá la posición y prepará el cierre manualmente.";
        string? over = t.Kind == "close" && b.Open is { } held ? OverWidth(held.Position, -t.Structure.Credit) : null;
        bool old = t.Kind == "close" && PaperCosts.PreparedOld(t.Structure);
        string? stale = !old ? null : t.Structure.QuotedAt is DateTime q ? $"El precio de alguna pata tenía {(t.Structure.ReadAt!.Value - q).TotalSeconds:0} segundos al preparar el cierre: el mercado puede estar en otro lado." : "Alguna pata no informa la hora de su precio: el mercado puede estar en otro lado.";
        return new(blocked == null, blocked, expired)
        {
            CloseResultUsd = t.Kind == "close" && b.Open is { EstimatedEntry: null } o ? PaperExecutions.Net(o, -t.Structure.Credit) : null,
            Warning = over == null && stale == null ? null : string.Join(" ", new[] { over, stale }.Where(x => x != null)), NeedsWidthOk = over != null, NeedsStaleOk = old,
            Cost = PaperCosts.Estimate(t.Structure, t.Kind == "close", t.Kind == "close" ? b.Open is { } leaving ? PaperExecutions.Costs(leaving).ExitUsd : 0 : t.Structure.Costs, phase, now),
            LimitRange = expired || phase != "abierto" ? null : PaperLimit.Range(t.Structure),
            ExitPlan = t.Kind == "open" ? PaperExitPlan.For(t.Structure.Expiration, t.Thesis.ExitOn, t.Thesis.Exit) : null,
        };
    }

    public static PaperCapabilities Capabilities(PaperBook b, BrokerStatus broker, AccountCheck account, PaperOpenState? open, string? entryBlocked, string phase, string? readOnly)
    {
        static PaperCan Of(string? why) => new(why == null, why);
        string? link = !broker.Ready ? $"{broker.Name}: {broker.Detail}." : account.State == "sin_confirmar" ? account.Detail : null;
        return new(
            Of(b.Open == null ? "No hay posición abierta." : b.Open.Position.ValuationProblems?.FirstOrDefault() ?? (open!.ValuationStale ? "La última valuación es vieja." : null)),
            Of(link),
            Of(entryBlocked ?? (phase != "abierto" ? "El mercado está cerrado." : null)),
            Of(readOnly ?? (b.Open == null ? "No hay posición abierta." : open!.CloseBlocked)),
            Of(readOnly ?? (b.Pending == null ? "No hay ninguna orden en curso." : b.Pending.State == "partial" ? "Se ejecutó una parte: resolvela en TWS." : link)));
    }

    /// <summary>Lo realizado y lo reservado, por separado. La reserva no es un resultado: se libera al cargar el que dice TWS.</summary>
    public static PaperResults Results(PaperBook b, DateTime now)
    {
        var known = b.Closed.Where(c => c.Position.RealizedPnl != null).ToList(); var open = b.Closed.Where(c => c.Position.RealizedPnl == null).ToList();
        bool Month(PaperPosition c) => c.Position.ExitAt >= now.AddDays(-30); bool Mine(PaperPosition c) => c.Broker == b.Broker;
        double realized = known.Where(c => Month(c) && Mine(c)).Sum(c => c.Position.RealizedPnl!.Value), reserved = open.Where(c => Month(c) && Mine(c)).Sum(c => c.Position.MaxRisk);
        var mine = known.Where(Mine).ToList();
        return new(Math.Round(mine.Sum(c => c.Position.RealizedPnl!.Value), 2), mine.Count, open.Count == 0, Math.Round(open.Sum(c => c.Position.MaxRisk), 2),
            open.Select(c => new PaperReserve(c.Position.PositionId, c.Position.ExitAt, Math.Round(c.Position.MaxRisk, 2),
                c.Settlement?.Detail ?? "El cierre no tiene precio cargado.", c.EstimatedEntry != null)).ToList(),
            Math.Round(realized, 2), Math.Round(reserved, 2), Math.Round(realized - reserved, 2), PaperLimits.MonthlyLossUsd)
        {
            ByBroker = b.Closed.GroupBy(c => c.Broker).Select(g => new PaperBrokerResult(g.Key, Math.Round(g.Sum(c => c.Position.RealizedPnl ?? 0), 2), g.Count(c => c.Position.RealizedPnl != null),
                g.Count(c => c.Position.RealizedPnl == null), Math.Round(g.Where(Month).Sum(c => c.Position.RealizedPnl ?? 0), 2))).ToList(),
        };
    }

    public static PaperOpenState OpenState(PaperPosition o, PaperBook b, BrokerStatus broker, AccountCheck account, string phase, DateTime now, string? noPrices = null)
    {
        int? age = o.Position.LastValuedAt is DateTime v ? (int)(now - v).TotalSeconds : null;
        string? blocked = phase != "abierto" ? "El mercado está cerrado." : b.Pending != null ? "Hay una orden en curso." : !broker.Ready ? $"{broker.Name}: {broker.Detail}." : !account.Ok ? account.Detail : o.Position.ValuationProblems?.FirstOrDefault() is { } p ? $"Sin precio para cerrar: {p}." : noPrices;
        return new(o.Position.MaxRisk, "Precios de mercado leídos por GaleCore", age, age is not int a || a > ValuationLife.TotalSeconds, blocked == null, blocked)
        { StopReviewRequired = PaperCosts.StopReviewRequired(o) };
    }
}
