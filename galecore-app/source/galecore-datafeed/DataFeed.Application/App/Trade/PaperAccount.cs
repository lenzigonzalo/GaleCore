using DataFeed.Application.App.Runtime;
using DataFeed.Application.App.Runtime.Contracts;

namespace DataFeed.Application.App.Trade;

public record BrokerLeg(string Expiration, string Right, double Strike, double Quantity);

/// <summary>
/// Lo que informa el bróker sobre SPY: opciones, acciones (llegan por asignación o ejercicio) y referencias de las órdenes vivas. Known=false: no
/// contestó o no está conectado, y no se supone nada.
/// </summary>
public record BrokerAccount(bool Known, string? Problem, List<BrokerLeg> Legs, double Shares = 0, List<string>? Orders = null);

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
public record PaperTicketState(bool CanConfirm, string? Blocked, bool Expired);

/// <summary>
/// La posición para mostrar: <see cref="RiskUsd"/> incluye costos, igual que el control de riesgo. El resultado sale de precios de mercado leídos
/// por GaleCore, no del bróker; lo que el bróker confirma es que la posición existe (<see cref="AccountCheck"/>).
/// </summary>
public record PaperOpenState(double RiskUsd, string PriceSource, int? ValuedAgeSeconds, bool ValuationStale, bool CanClose, string? CloseBlocked);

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
        }
        return alerts;
    }

    /// <summary>
    /// Cómo se cierra una posición vencida. Close=false: hay que esperar. Debit=null: se cierra sin resultado. Con cuenta, sólo si IBKR confirma que no
    /// quedan opciones ni acciones y además confirmó la posición hasta el vencimiento (<paramref name="heldToExpiry"/>); y si SPY cerró entre los strikes, el precio teórico no dice qué entregó IBKR.
    /// </summary>
    public static (bool Close, double? Debit, string Detail) Settle(ShadowPosition p, double? spyClose, AccountCheck account, bool heldToExpiry)
    {
        if (account.State is not ("no_aplica" or "vencida")) return (false, null, account.State == "igual" ? "Venció e IBKR todavía la muestra." : account.Detail);
        if (account.State == "vencida" && !heldToExpiry) return (true, null, "Ya no está en IBKR y no se pudo confirmar que siguiera abierta hasta el vencimiento. Cargá el resultado que figura en TWS.");
        if (spyClose is not double at) return (false, null, "Venció y falta el cierre de SPY de esa fecha.");
        double debit = OptionPayoff.Debit(p.Legs.Select(l => (l.Side, l.Type, l.Strike)), at);
        int shares = p.Legs.Where(l => l.Type == "CALL" ? at > l.Strike : at < l.Strike).Sum(l => (l.Side == "BUY" ? 1 : -1) * (l.Type == "CALL" ? 1 : -1));
        return account.State == "vencida" && shares != 0 ? (true, null, $"SPY cerró en {at:0.00}, entre los strikes: el resultado depende de lo que hizo IBKR. Cargá el precio que figura en TWS.") : (true, debit, $"Cierre de SPY {at:0.00}.");
    }

    /// <summary>Un precio de cierre que la estructura puede tener, con cinco centavos de tolerancia por las puntas.</summary>
    public static bool PossibleClose(ShadowPosition p, double debit)
    {
        var (min, max) = OptionPayoff.DebitRange(p.Legs.Select(l => (l.Side, l.Type, l.Strike)).ToList());
        return debit >= min - 0.05 && debit <= max + 0.05;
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
    public const string PriceCheck = "Precio vigente";

    public static PaperTicketState TicketState(PaperTicket t, PaperBook b, BrokerStatus broker, AccountCheck account, string phase, DateTime now)
    {
        bool expired = now >= t.ExpiresAt;
        string? blocked = expired ? "Venció: preparala de nuevo con precios actuales." : phase != "abierto" ? "El mercado está cerrado." : b.Pending != null ? "Hay una orden en curso."
            : !broker.Ready ? $"{broker.Name}: {broker.Detail}." : !account.Ok ? account.Detail : !t.Allowed ? "Un control no pasa." : null;
        return new(blocked == null, blocked, expired);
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

    public static PaperOpenState OpenState(PaperPosition o, PaperBook b, BrokerStatus broker, AccountCheck account, string phase, DateTime now, string? noPrices = null)
    {
        int? age = o.Position.LastValuedAt is DateTime v ? (int)(now - v).TotalSeconds : null;
        string? blocked = phase != "abierto" ? "El mercado está cerrado." : b.Pending != null ? "Hay una orden en curso." : !broker.Ready ? $"{broker.Name}: {broker.Detail}." : !account.Ok ? account.Detail : o.Position.ValuationProblems?.FirstOrDefault() is { } p ? $"Sin precio para cerrar: {p}." : noPrices;
        return new(o.Position.MaxRisk, "Precios de mercado leídos por GaleCore", age, age is not int a || a > ValuationLife.TotalSeconds, blocked == null, blocked);
    }
}
