namespace DataFeed.Application.App.Trade;

/// <summary>
/// Una pata cualquiera: opción o acciones, con su cantidad, multiplicador y vencimiento propios (WS-0157, frente gestión). <c>Strike</c> y <c>Expiration</c> son null
/// en acciones. Es la entrada propia de la revisión: no depende de los tipos de Paper.
/// </summary>
public record ReviewLeg(string Side, double Quantity, double Multiplier, string Type, double? Strike, string? Expiration)
{
    /// <summary>Unidades con signo: + comprado, − vendido.</summary>
    [System.Text.Json.Serialization.JsonIgnore, Newtonsoft.Json.JsonIgnore] public double Units => (Side == "BUY" ? 1 : -1) * Quantity * Multiplier;
    [System.Text.Json.Serialization.JsonIgnore, Newtonsoft.Json.JsonIgnore] public bool IsStock => Type == "STOCK";
    public string Name => IsStock ? $"{(Side == "BUY" ? "+" : "−")}{Quantity:0.##} acciones" : $"{(Side == "BUY" ? "+" : "−")}{Quantity:0.##} {Strike:0.##}{(Type == "PUT" ? "P" : "C")} {Expiration}";
}

/// <summary>Cotización de una pata. <c>PairBid/PairAsk</c>: la opción del otro tipo y mismo strike, para sacar el forward por paridad. <c>ProviderIv</c> es sólo informativa.</summary>
public record ReviewQuote(double? Bid, double? Ask, double? ProviderIv = null, DateTime? QuotedAt = null, double? PairBid = null, double? PairAsk = null)
{
    public bool Usable => Bid is >= 0 && Ask is > 0 && Ask >= Bid && double.IsFinite(Ask.Value);
    public double? Mid => Usable ? (Bid!.Value + Ask!.Value) / 2 : null;
    [System.Text.Json.Serialization.JsonIgnore, Newtonsoft.Json.JsonIgnore] public double? PairMid => PairBid is >= 0 && PairAsk is > 0 && PairAsk >= PairBid ? (PairBid.Value + PairAsk.Value) / 2 : null;
}

/// <summary>Precios de todas las patas, en el mismo orden que la posición. <c>Spot</c> null: SPY no cotizó en esa lectura; nunca el último cierre.</summary>
public record ReviewSnapshot(DateTime At, double? Spot, IReadOnlyList<ReviewQuote?> Quotes, string Source, bool MarketOpen = true);

/// <summary>
/// Una orden ejecutada. <c>CashUsd</c>: + si se cobró, − si se pagó, sin comisión. Null: no se conoce. <c>FeeReal</c> false: la comisión es el supuesto declarado.
/// </summary>
public record ReviewExecution(DateTime? At, double? CashUsd, double? FeeUsd, bool FeeReal);

/// <summary>Reglas de la metodología. Objetivo y stop son % de lo cobrado o de lo pagado, antes de comisiones, como los evalúa el motor. Null: esa regla no existe.</summary>
public record ReviewRules(string Methodology, string Version, double? CreditTargetPct, double? CreditStopPct, double? DebitTargetPct, double? DebitStopPct, int? ExitDte)
{
    /// <summary>Con qué nombre está en el registro la regla de <c>ExitDte</c>; null, el de la metodología.</summary>
    public string? ExitRule { get; init; }
    /// <summary>La versión de esa regla; null, la de la metodología.</summary>
    public string? ExitVersion { get; init; }
    /// <summary>La regla que se eligió para esta posición, en palabras. Null: es la de la metodología.</summary>
    public string? ExitText { get; init; }
    /// <summary>Las que Paper tiene aprobadas hoy; los 21 días son de esta metodología, no del producto.</summary>
    public static readonly ReviewRules Paper = new("paper.captura_de_prima", PaperLimits.ExitRuleVersion, PaperLimits.TakeProfitPct, PaperLimits.StopLossPct, PaperLimits.TakeProfitPct, PaperLimits.DebitStopPct, PaperLimits.ExitDte) { ExitRule = PaperLimits.ExitRule };
    public static readonly ReviewRules None = new("sin_metodologia", "", null, null, null, null, null);
}

/// <summary>Kind: direccional, volatilidad, evento, valor_relativo, otra. Effect: invalida o confirma. Sin <c>Metric</c>, <c>Op</c> y <c>Threshold</c> es texto y nadie la vigila.</summary>
public record ThesisCondition(string Id, string Kind, string Text, string? Metric, string? Op, double? Threshold, string Effect = "invalida");

public record ReviewThesis(string Summary, string? InvalidationText, IReadOnlyList<ThesisCondition> Conditions);

/// <summary>Un dato medido con el que se evalúa una condición. <c>Stale</c>: ya no sirve para decidir.</summary>
public record ReviewReading(double Value, DateTime At, string Source, bool Stale = false);

/// <summary>
/// Con qué se compara, según la metodología y el mandato: spy_mismo_delta, efectivo, otra o sin_definir. <c>AnnualRatePct</c>: sólo efectivo. <c>ResultUsd</c>: sólo otra.
/// </summary>
public record ReviewBenchmark(string Kind, double? AnnualRatePct = null, double? ResultUsd = null, string? Name = null) { public static readonly ReviewBenchmark Undefined = new("sin_definir"); }

public record ReviewPosition
{
    public string Id { get; init; } = "";
    /// <summary>real, ibkr-paper, simulado, practica o shadow.</summary>
    public string World { get; init; } = "";
    public IReadOnlyList<ReviewLeg> Legs { get; init; } = Array.Empty<ReviewLeg>();
    public ReviewExecution Entry { get; init; } = new(null, null, null, false);
    public ReviewExecution? Exit { get; init; }
    /// <summary>El neto que cargó el trader cuando no se conoce el precio de cierre. No se reparte por causa.</summary>
    public double? DeclaredNetUsd { get; init; }
    public string? ExitReason { get; init; }
    /// <summary>La comisión que se supone para salir mientras no se conozca la real.</summary>
    public double AssumedExitFeeUsd { get; init; }
    /// <summary>Fecha que eligió el trader (aaaa-mm-dd).</summary>
    public string? ChosenExit { get; init; }
    /// <summary>Lo que daba cerrar en la última valuación del libro. Manda sobre otra lectura: una posición abierta tiene un solo resultado a la vista. Null: sin valuar o con una pata sin precio.</summary>
    public double? BookNetUsd { get; init; }
    public ReviewRules Rules { get; init; } = ReviewRules.None;
    public ReviewThesis? Thesis { get; init; }
    public ReviewBenchmark Benchmark { get; init; } = ReviewBenchmark.Undefined;
    /// <summary>La foto al ejecutar la entrada. Null: no se guardó, y lo que dependa de ella no se puede concluir.</summary>
    public ReviewSnapshot? EntryPhoto { get; init; }
    /// <summary>La foto al ejecutar el cierre.</summary>
    public ReviewSnapshot? ExitPhoto { get; init; }
    /// <summary>Fotos intermedias, para repartir el resultado tramo por tramo.</summary>
    public IReadOnlyList<ReviewSnapshot> Path { get; init; } = Array.Empty<ReviewSnapshot>();
}

// ── Respuesta ──

/// <summary>
/// Cuatro fechas que no se mezclan: la elegida, el límite de la metodología, la efectiva planificada y la ejecución. <c>PlannedSession</c>: la primera rueda desde la
/// planificada, que es cuando el motor puede actuar. Los vencimientos van aparte: son del contrato, no de la gestión.
/// </summary>
public record ReviewDates(string? Chosen, string? MethodLimit, string? Rule, string? RuleVersion, string? Planned, string PlannedReason, string? PlannedSession, DateTime? ExecutedAt,
    string? FirstExpiration, string? LastExpiration, bool Overdue);

public record ReviewEvent(string Name, string Kind, string Date, string? Time, string Source, string? Note);

/// <summary><c>Crossed</c>: pasan mientras se planea estar adentro. <c>AfterExit</c>: posteriores a la salida y hasta el último vencimiento; no se atraviesan pero pesan en el precio al salir.</summary>
public record ReviewEvents(List<ReviewEvent> Passed, List<ReviewEvent> Crossed, List<ReviewEvent> AfterExit, List<string> Missing);

public record ReviewQuality(string State, DateTime? At, string? Source, double? OldestQuoteSeconds, List<string> Missing);

/// <summary>Un dato al entrar y ahora. Sin uno de los dos, no hay cambio.</summary>
public record ReviewChange(string Id, string Name, string Unit, double? Entry, double? Now, double? Change, string? Missing);

/// <summary>Exposición de toda la posición en USD: por cada USD que se mueve SPY, por 1 %, por día corrido y por punto de volatilidad igual en todas las patas.</summary>
public record ReviewGreeks(double DeltaUsd, double DeltaPctUsd, double GammaUsd, double ThetaDayUsd, double VegaPointUsd);

/// <summary>Lo que queda desde hoy contra cerrar ahora. <c>Limit</c>: numero, ilimitado, depende_de_pata_larga o sin_dato.</summary>
public record ReviewBound(string Limit, double? TotalUsd, double? FromNowUsd, string Note);

public record ReviewExposure(string Id, string Severity, string Text);

public record ReviewRisk
{
    /// <summary>Resultado si se cierra ya: a las puntas y con comisiones.</summary>
    public double? CloseNowNetUsd { get; init; }
    public double? MidNetUsd { get; init; }
    /// <summary>Lo que cuesta salir: cruzar las puntas contra el medio, y la comisión.</summary>
    public double? CrossUsd { get; init; }
    public double ExitFeeUsd { get; init; }
    /// <summary>El costo de salir como parte de lo que todavía se puede ganar.</summary>
    public double? ExitCostShareOfGainPct { get; init; }
    public ReviewBound BestAtExpiration { get; init; } = new("sin_dato", null, null, "");
    public ReviewBound WorstAtExpiration { get; init; } = new("sin_dato", null, null, "");
    public List<ReviewExposure> Exposures { get; init; } = new();
}

/// <summary>State: cumplida, no_cumplida, sin_dato, dato_viejo o no_vigilada (texto libre).</summary>
public record ConditionState(string Id, string Kind, string Text, string Effect, string State, double? Value, string? Rule, DateTime? EvaluatedAt, string? Source, string? Missing);

/// <summary>State: vigente, invalidada, parcial (falta evaluar alguna) o sin_vigilancia (sólo hay texto).</summary>
public record ThesisState(string State, string Reads, List<ConditionState> Conditions);

public record PositionReviewView
{
    public string PositionId { get; init; } = "";
    public string World { get; init; } = "";
    public DateTime GeneratedAt { get; init; }
    public ReviewDates Dates { get; init; } = null!;
    public ReviewEvents Events { get; init; } = null!;
    public ReviewQuality EntryQuality { get; init; } = null!;
    public ReviewQuality NowQuality { get; init; } = null!;
    public List<ReviewChange> Changes { get; init; } = new();
    public ReviewGreeks? EntryGreeks { get; init; }
    public ReviewGreeks? NowGreeks { get; init; }
    public ReviewRisk Risk { get; init; } = new();
    public ThesisState Thesis { get; init; } = null!;
    public List<string> Assumptions { get; init; } = new();
}
