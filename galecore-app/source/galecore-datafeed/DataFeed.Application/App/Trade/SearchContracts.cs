namespace DataFeed.Application.App.Trade;

/// <summary>
/// Qué se quiere investigar. <c>Intent</c>: alcista, bajista, rango, movimiento, volatilidad_sube, volatilidad_baja, valor_relativo, cobertura o vacío (sin intención).
/// <c>MovePct</c>: el movimiento con que se compara; vacío, el que descuenta la cadena. <c>Legs</c>: una estructura propia por un contrato, para dimensionarla.
/// </summary>
public record SearchRequest
{
    public string Underlying { get; init; } = TradeUniverse.Spy;
    public string Intent { get; init; } = "";
    public string? ExitOn { get; init; }
    public TradePlan? Gestion { get; init; }
    public double? MovePct { get; init; }
    /// <summary>Cuánto se acepta perder. Sólo achica los límites vigentes.</summary>
    public double? MaxLossUsd { get; init; }
    public double? MinPopPct { get; init; }
    /// <summary>Hasta cuántos contratos se usan para igualar el riesgo: sin tope, una opción de centavos parece comparable con 50.</summary>
    public int MaxContracts { get; init; } = 10;
    public List<string>? Expirations { get; init; }
    public bool AvoidEvents { get; init; }
    public List<ReviewLeg>? Legs { get; init; }
}

/// <summary>Un caso con que se comparan todas, a la misma fecha. No dice qué tan probable es.</summary>
public record SearchCase(string Id, string Text, double MovePct, double VolPoints);

/// <summary>Resultado neto en USD, cerrando ese día a las puntas y con comisiones.</summary>
public record SearchCaseResult(string Id, double NetUsd);

public record SearchDiscard(string Reason, string Text, int Count, string? Example);

/// <summary>Kind: estimado o sin_dato. El que vale es el del bróker al recibir la orden.</summary>
public record SearchPower(string Kind, double? Usd, string Note);

/// <summary>Lo que se pierde en el peor de los saltos de una rueda que mira la revisión, y en ese mismo salto con la horquilla tres veces más ancha.</summary>
public record SearchStress(double NetUsd, double WideNetUsd, double MovePct, double VolPoints);

/// <summary>Cuatro medidas que no se mezclan, para todos los contratos. <c>BaseUsd</c>: el capital con que se sacan los porcentajes.</summary>
public record SearchRisk(double? MaxLossUsd, string? MaxLossMissing, SearchPower BuyingPower, double NotionalUsd, SearchStress? Stress, double? BaseUsd, string BaseSource, double? MaxLossPct, double? StressPct);

/// <summary><c>ByRisk</c>: los que entran en el límite más chico. <c>Operable</c>: los que Paper dejaría enviar hoy; cero es una respuesta.</summary>
public record SearchSize(double? LossPerContractUsd, int ByRisk, string? Binding, int Operable, List<string> OperableWhy, List<SizeLimit> Limits, List<string> Unverified);

/// <summary>Qué cambia por contrato si se ensancha, se alejan los strikes o se alarga. Null en los importes: <c>Missing</c> dice por qué.</summary>
public record SearchVariant(string Kind, string Text, List<ReviewLeg> Legs, double? CashChangeUsd, double? RiskChangeUsd, double? CostChangeUsd, List<SearchCaseResult> CaseChange, bool? Fits, string? Limit, string? Missing);

/// <summary>Una alternativa entera. Los importes son por todos los contratos, salvo donde dice por contrato.</summary>
public record ProfitBand(double? Lower, double? Upper);

public record SearchAlternative
{
    public string Id { get; init; } = "";
    public string Structure { get; init; } = "";
    public List<string> Stands { get; init; } = new();
    /// <summary>Lo mismo que el primero de <c>Stands</c>, en dos o tres palabras. Null si sólo es la mejor de su forma.</summary>
    public string? Best { get; init; }
    public int Contracts { get; init; }
    public List<ReviewLeg> Legs { get; init; } = new();
    /// <summary>+ cobra, − paga; vendiendo a la compra y comprando a la venta, sin comisión.</summary>
    public double CashUsd { get; init; }
    /// <summary>Flujo bruto de entrada agregado: positivo si se cobra, negativo si se paga. No incluye comisiones.</summary>
    public double NetEntryUsd { get; init; }
    /// <summary>Estimación de buying power para riesgo definido, según el cálculo existente. Null si depende del bróker.</summary>
    public double? EstimatedMarginUsd { get; init; }
    /// <summary>Probabilidad de beneficio al vencimiento (0–100). Null si no hay modelo disponible para esta candidata.</summary>
    public double? PopPct { get; init; }
    public List<ProfitBand> ProfitBands { get; init; } = new();
    public double? MaxGainUsd { get; init; }
    public string? MaxGainNote { get; init; }
    public List<double> Breakevens { get; init; } = new();
    /// <summary>Entrar y salir con la horquilla de ahora, más comisiones.</summary>
    public double RoundTripUsd { get; init; }
    public double? RoundTripPctOfTarget { get; init; }
    public OutcomeCondition? Target { get; init; }
    public OutcomeCondition? Stop { get; init; }
    public SearchRisk Risk { get; init; } = null!;
    public SearchSize Size { get; init; } = null!;
    public ReviewDates Dates { get; init; } = null!;
    public ReviewEvents Events { get; init; } = null!;
    public List<SearchCaseResult> Cases { get; init; } = new();
    /// <summary>La salida planificada con SPY y volatilidad de hoy: una cuenta, no lo que se espera.</summary>
    public double? TimeExitUnchangedUsd { get; init; }
    /// <summary>Sólo en valor relativo: cuánto se aparta su precio medio de la curva de la cadena, a favor (+).</summary>
    public double? CurveGapUsd { get; init; }
    public ReviewGreeks? Greeks { get; init; }
    public List<SearchVariant> Variants { get; init; } = new();
    public string Quality { get; init; } = "";
}

/// <summary>Esperar o pasar. <c>ReviewIf</c> y <c>ReviewOn</c> van tal cual al registro de decisiones.</summary>
public record SearchNothing(string Kind, string Text, double ResultUsd, string? ReviewIf, string? ReviewOn);

/// <summary>Una estructura propia: cuántos contratos entran y, si ninguno, la más parecida que sí.</summary>
public record SearchProposal(SearchAlternative? Seen, string? Missing, string? Exceeds, SearchAlternative? Smaller, string? SmallerMissing);

/// <summary>Lo que se guarda con la decisión: qué se miró y por qué quedó afuera cada cosa.</summary>
public record SearchTrace(string Id, string Intent, string? ExitOn, DateTime? DataAt, string Quality, List<string> Expirations, int Looked, Dictionary<string, int> Discards, List<string> Shown);

public record SearchView
{
    public string Id { get; init; } = "";
    public SearchRequest Request { get; init; } = new();
    /// <summary>completa, parcial, con_reservas (precios viejos o bolsa cerrada) o sin_datos.</summary>
    public string Quality { get; init; } = "sin_datos";
    public DateTime GeneratedAt { get; init; }
    public DateTime? DataAt { get; init; }
    public DateTime? OldestQuoteAt { get; init; }
    public string? Source { get; init; }
    public double? Spot { get; init; }
    public string Summary { get; init; } = "";
    /// <summary>El día en que se comparan todas: tu salida o la primera salida planificada.</summary>
    public string? CompareOn { get; init; }
    public string? MoveSource { get; init; }
    public List<SearchCase> Cases { get; init; } = new();
    /// <summary>Con qué se ordena y se elige qué mostrar.</summary>
    public List<string> Criteria { get; init; } = new();
    public double? BudgetUsd { get; init; }
    public string? BudgetName { get; init; }
    public List<string> Expirations { get; init; } = new();
    public int Looked { get; init; }
    public List<SearchDiscard> Discards { get; init; } = new();
    public List<SearchAlternative> Alternatives { get; init; } = new();
    public SearchProposal? Proposal { get; init; }
    public SearchNothing Wait { get; init; } = null!;
    public SearchNothing Pass { get; init; } = null!;
    public List<string> Assumptions { get; init; } = new();
    public List<string> Missing { get; init; } = new();
    public SearchTrace Trace { get; init; } = null!;
}
