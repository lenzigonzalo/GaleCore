namespace DataFeed.Application.App.Trade;

/// <summary>De quién son el libro y la cuenta conectada. <c>UserId</c> null: no se sabe y nadie opera; <c>Why</c> dice qué falta.</summary>
public record PaperOwner(Guid? UserId, string Source, string? Why)
{
    /// <summary>Quiénes confirmaron órdenes. A ellos se les dice si quedó algo abierto; a los demás, no.</summary>
    public IReadOnlyCollection<Guid> Confirmed { get; init; } = Array.Empty<Guid>();
    /// <summary>Hay confirmaciones de cuando la bitácora no guardaba quién fue: el dueño puede no estar en <see cref="Confirmed"/>.</summary>
    public bool Unnamed { get; init; }

    /// <summary>La clave de configuración que resuelve lo que la bitácora no puede: el identificador del dueño, cargado en la PC donde corre el puente.</summary>
    public const string Setting = "Trade:PaperOwner";
    public const string Unconnected = "Todavía no conectaste tu cuenta Paper.";

    /// <summary>
    /// Sale de quién confirmó las órdenes. Con dos personas, con una confirmación sin nombre o sin ninguna, no se adivina: lo dice la configuración, que nunca puede
    /// nombrar a alguien que no confirmó si otros sí lo hicieron. Entrar primero no da nada.
    /// </summary>
    public static PaperOwner Of(string? configured, string? written, IReadOnlyCollection<Guid> confirmed, bool unnamed, bool used)
    {
        PaperOwner None(string why) => new(null, "sin_definir", why) { Confirmed = confirmed, Unnamed = unnamed };
        if (!string.IsNullOrWhiteSpace(configured))
            return !Guid.TryParse(configured, out var c) || c == Guid.Empty ? None($"{Setting} no es un identificador de usuario.")
                : confirmed.Count > 0 && !confirmed.Contains(c) ? None($"{Setting} nombra a alguien que no confirmó ninguna orden de este libro.") : new(c, "configuracion", null) { Confirmed = confirmed };
        if (Guid.TryParse(written, out var w)) return new(w, "libro", null) { Confirmed = confirmed };
        if (confirmed.Count > 1) return None("Más de una persona confirmó órdenes en este libro.");
        if (unnamed) return None("Hay órdenes confirmadas cuando la bitácora todavía no guardaba quién fue.");
        if (confirmed.Count == 1) return new(confirmed.First(), "bitacora", null) { Confirmed = confirmed };
        return None(used ? "Este libro tiene operaciones y ninguna confirmación que diga de quién son." : "Todavía no se dijo de quién es la cuenta conectada.");
    }

    /// <summary>Si el libro es de quien pregunta y, si no, qué se le dice. De lo que hay adentro no se cuenta nada: sólo se avisa que quedó algo abierto a quien puede ser suyo.</summary>
    public PaperAccess For(Guid? user, bool exposed)
    {
        if (user is not Guid u) return new(false, "sin_sesion", "La cuenta Paper se lee y se opera con la sesión de su dueño.");
        if (UserId == u) return new(true, "propia", null);
        if (UserId != null) return new(false, "ajena", Unconnected);
        bool maybe = Unnamed || Confirmed.Count == 0 || Confirmed.Contains(u);
        return new(false, "sin_definir", $"Falta decir de quién es la cuenta Paper de esta PC. {Why} Hasta entonces nadie opera desde GaleCore."
            + (exposed && maybe ? " Hay una posición u orden abierta: GaleCore la sigue mirando; si urge cerrarla, se cierra en TWS." : ""))
        { Step = $"Si la cuenta es tuya, en esta PC abrí PowerShell y escribí: setx Trade__PaperOwner {u}  Después, en la ventana de GaleCore Trade tocá Detener, cerrala, volvé a abrirla y tocá Iniciar." };
    }
}

/// <summary>De quién es el libro para quien pregunta. <c>State</c>: propia, ajena, sin_definir (hay que hacer <c>Step</c>) o sin_sesion.</summary>
public record PaperAccess(bool Mine, string State, string? Text)
{
    /// <summary>Qué hacer para resolverlo, tal cual. Null: nada.</summary>
    public string? Step { get; init; }
    public string? Denied => Mine ? null : Step == null ? Text : $"{Text} {Step}";
    /// <summary>El código de error de una ruta que cambia el libro.</summary>
    public string Code => State switch { "sin_definir" => "trade_owner_undefined", "sin_sesion" => "trade_person_required", _ => "trade_not_owner" };
    public static readonly PaperAccess Own = new(true, "propia", null);
}
