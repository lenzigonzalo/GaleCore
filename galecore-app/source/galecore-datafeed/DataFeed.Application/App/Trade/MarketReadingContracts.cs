namespace DataFeed.Application.App.Trade;

/// <summary>
/// Un movimiento contra su propia costumbre. <c>Usual</c>: el del medio entre los 252 previos del mismo plazo, sin signo; <c>Strong</c>: el que sólo supera uno de cada cinco;
/// <c>Rank</c>: qué parte de esos movimientos fue menor. <c>State</c>: fuerte, cuenta, comun, viejo o sin_dato.
/// </summary>
public record ReadingLeg(string Id, string Name, string Origin, double? Move, string Unit, double? Usual, double? Strong, double? Rank, string State, string? AsOf, string Source);

/// <summary><c>Status</c>: se_sostiene, en_duda, no_arranca o sin_dato. <c>Side</c>: 1 o −1, para saber si otro plazo dice lo mismo o lo contrario.</summary>
public record ReadingExplanation(string Id, string Title, string Status, int Side, string Why, List<RadarFact> For, List<RadarFact> Against, List<string> SameOrigin, List<string> Missing);

/// <summary>Un plazo: 1 o 5 ruedas, de cierre a cierre.</summary>
public record ReadingWindow(int Sessions, string? From, string? To, ReadingLeg Spy, List<ReadingLeg> Legs, List<ReadingExplanation> Explanations);

/// <summary>Qué dato separa las explicaciones que compiten. <c>Above</c> y <c>Below</c>: precios de <c>Symbol</c>; null si lo que decide no es un precio.</summary>
public record ReadingDecider(string Text, string? Symbol, double? Last, double? Above, double? Below, string? Level);

/// <summary><c>BeforeExit</c>: null si no hay salida elegida.</summary>
public record ReadingEvent(string Name, string Date, string? Time, string Source, bool? BeforeExit, string Tests);

public record ReadingChainHint(string Topic, string Text);

/// <summary>Qué está contando el mercado, con lo que lo apoya y lo que lo contradice (WS-0157). No es un pronóstico, una causa demostrada ni una señal de entrada.</summary>
public record MarketReadingView
{
    public DateTime GeneratedAt { get; init; }
    public DateTime DataAt { get; init; }
    public string? Session { get; init; }
    public string? ExitOn { get; init; }
    /// <summary>Qué fechas de datos macro no se pudieron leer; null: están.</summary>
    public string? DatesMissing { get; init; }
    /// <summary>completa, parcial, con_reservas (bolsa cerrada) o sin_datos.</summary>
    public string Quality { get; init; } = "sin_datos";
    public string Headline { get; init; } = "";
    public string Detail { get; init; } = "";
    /// <summary>La explicación del titular y el plazo del que sale; null si no hay ninguna.</summary>
    public string? Leading { get; init; }
    public int? LeadingSessions { get; init; }
    public ReadingWindow? Week { get; init; }
    public ReadingWindow? Last { get; init; }
    public ReadingDecider? Decider { get; init; }
    public ReadingEvent? Event { get; init; }
    public List<ReadingChainHint> Chain { get; init; } = new();
    public List<string> Assumptions { get; init; } = new();
    public List<string> Missing { get; init; } = new();
}
