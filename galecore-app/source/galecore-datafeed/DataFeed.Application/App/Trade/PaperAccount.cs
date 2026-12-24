namespace DataFeed.Application.App.Trade;

public record BrokerLeg(string Expiration, string Right, double Strike, double Quantity);

/// <summary>Las opciones de SPY que informa el bróker. Known=false: no contestó o no está conectado, y no se supone nada.</summary>
public record BrokerAccount(bool Known, string? Problem, List<BrokerLeg> Legs);

/// <summary>
/// Lo que GaleCore tiene anotado contra lo que hay en la cuenta. State: igual, distinta, cerrada_afuera, en_curso, sin_confirmar, no_aplica
/// (el destino simulado no tiene cuenta).
/// </summary>
public record AccountCheck(string State, string Detail, DateTime At)
{
    public bool Ok => State is "igual" or "no_aplica";
}

/// <summary>Si la orden preparada se puede enviar ahora y, si no, por qué.</summary>
public record PaperTicketState(bool CanConfirm, string? Blocked, bool Expired);

/// <summary>
/// La posición para mostrar: <see cref="RiskUsd"/> incluye costos, igual que el control de riesgo. El resultado sale de precios de mercado leídos
/// por GaleCore, no del bróker; lo que el bróker confirma es que la posición existe (<see cref="AccountCheck"/>).
/// </summary>
public record PaperOpenState(double RiskUsd, string PriceSource, int? ValuedAgeSeconds, bool ValuationStale, bool CanClose, string? CloseBlocked);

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
        if (b.Pending != null) return new("en_curso", "Hay una orden en curso: se compara cuando termine.", now);
        var expected = b.Open?.Position.Legs.ToDictionary(l => (l.Expiration ?? "", l.Type == "PUT" ? "P" : "C", l.Strike), l => (double)(l.Side == "SELL" ? -1 : 1)) ?? new();
        var held = account.Legs.Where(l => l.Quantity != 0).ToDictionary(l => (l.Expiration, l.Right, l.Strike), l => l.Quantity);
        if (expected.Count == held.Count && expected.All(e => held.TryGetValue(e.Key, out var q) && q == e.Value))
            return new("igual", b.Open == null ? "IBKR no tiene opciones de SPY, igual que GaleCore." : "IBKR confirma la posición, pata por pata.", now);
        var last = b.Open?.Position.EntryAt ?? b.Closed.LastOrDefault()?.Position.ExitAt;
        if (last is DateTime t && now - t < Settling) return new("en_curso", "Recién se ejecutó: IBKR todavía puede estar actualizando la cuenta.", now);
        if (b.Open != null && held.Count == 0) return new("cerrada_afuera", "GaleCore la tiene abierta y en IBKR ya no está.", now);
        string Text(IEnumerable<KeyValuePair<(string E, string R, double K), double>> legs) => string.Join(", ", legs.Select(l => $"{l.Value:+0;−0} {l.Key.K:0.##}{l.Key.R} {l.Key.E}"));
        return new("distinta", b.Open == null ? $"IBKR tiene opciones de SPY que GaleCore no abrió: {Text(held)}." : $"No coinciden. GaleCore: {Text(expected)}. IBKR: {Text(held)}.", now);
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

    public static PaperOpenState OpenState(PaperPosition o, PaperBook b, BrokerStatus broker, AccountCheck account, string phase, DateTime now)
    {
        int? age = o.Position.LastValuedAt is DateTime v ? (int)(now - v).TotalSeconds : null;
        string? blocked = phase != "abierto" ? "El mercado está cerrado." : b.Pending != null ? "Hay una orden en curso." : !broker.Ready ? $"{broker.Name}: {broker.Detail}." : !account.Ok ? account.Detail : null;
        return new(o.Position.MaxRisk, "Precios de mercado leídos por GaleCore", age, age is not int a || a > ValuationLife.TotalSeconds, blocked == null, blocked);
    }
}
