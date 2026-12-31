namespace DataFeed.Application.App.Trade;

/// <summary>Contra qué se compara y desde cuándo. <c>Value</c>: el mismo dato en la referencia.</summary>
public record RadarBaseline(string Text, double? Value, string? Since);

/// <summary>Un hecho con su fuente. <c>Origin</c>: de qué variable sale; nunca es la del propio hallazgo.</summary>
public record RadarFact(string Text, string Origin);

/// <summary>Lo que los estudios dicen de esta relación. Es historia, no una probabilidad para hoy.</summary>
public record RadarStudy(string Id, string Text, int Cases);

/// <summary>Qué pregunta abre y el pedido exacto para el buscador: el mismo que se puede escribir a mano.</summary>
public record RadarLead(string Question, SearchRequest Search);

/// <summary>
/// Algo que cambió y vale la pena mirar. Uno por variable de origen: lo que repite la misma variable va en <c>SameOrigin</c> y no suma. No es una señal de entrada.
/// </summary>
public record RadarFinding
{
    public string Id { get; init; } = "";
    public string Origin { get; init; } = "";
    public string Title { get; init; } = "";
    public string Changed { get; init; } = "";
    public double? Value { get; init; }
    public string Unit { get; init; } = "";
    public RadarBaseline Baseline { get; init; } = null!;
    public List<RadarFact> Confirms { get; init; } = new();
    public List<RadarFact> Contradicts { get; init; } = new();
    public List<string> SameOrigin { get; init; } = new();
    /// <summary>Después de esta hora ya no se muestra.</summary>
    public DateTime ValidUntil { get; init; }
    public string ValidWhy { get; init; } = "";
    public DateTime DataAt { get; init; }
    public string Source { get; init; } = "";
    /// <summary>Null: es un precio de mercado, no una relación estudiada.</summary>
    public RadarStudy? Study { get; init; }
    public RadarLead Lead { get; init; } = null!;
}

/// <summary>Kind: compatible (hubo un hecho con hora antes del movimiento medido) o sin_causa. Nunca se afirma una causa.</summary>
public record RadarToday(double? MovePct, double? UsualPct, string? UsualSource, string Kind, string Text, List<string> Facts, List<string> AtTheSameTime, string? Missing);

public record RadarLeftOut(string Name, string Why);

public record RadarView
{
    public DateTime GeneratedAt { get; init; }
    public DateTime DataAt { get; init; }
    public string? Session { get; init; }
    public double Spot { get; init; }
    /// <summary>completa, parcial, con_reservas (bolsa cerrada) o sin_datos.</summary>
    public string Quality { get; init; } = "sin_datos";
    public string Summary { get; init; } = "";
    public RadarToday Today { get; init; } = null!;
    public List<RadarFinding> Findings { get; init; } = new();
    /// <summary>Lo que hoy está fuera de lo común y no se muestra como hallazgo, con el motivo.</summary>
    public List<RadarLeftOut> LeftOut { get; init; } = new();
    public List<string> Assumptions { get; init; } = new();
    public List<string> Missing { get; init; } = new();
}
