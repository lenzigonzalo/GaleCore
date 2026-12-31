namespace DataFeed.Application.App.Trade;

/// <summary>Una estructura para recorrer. <c>EntryCashUsd</c>: + cobrado, − pagado; vacío, al precio ejecutable de la foto. <c>Open</c>: ya está abierta y se compara seguir contra cerrar.</summary>
public record ScenarioStructure
{
    public string Id { get; init; } = "";
    public string? Name { get; init; }
    public List<ReviewLeg> Legs { get; init; } = new();
    public TradePlan? Gestion { get; init; }
    public string? ExitOn { get; init; }
    public double? EntryCashUsd { get; init; }
    public double? EntryFeeUsd { get; init; }
    public DateTime? EntryAt { get; init; }
    public bool Open { get; init; }
}

/// <summary>Un punto de una historia escrita por el trader: a qué distancia del precio de hoy está SPY al cierre de esa rueda.</summary>
public record ScenarioNode(string Date, double MovePct);

public record ScenarioOwnStory(string Name, List<ScenarioNode> Nodes);

public record ScenarioRequest
{
    public string Underlying { get; init; } = TradeUniverse.Spy;
    public List<ScenarioStructure> Structures { get; init; } = new();
    /// <summary>Suma la posición Paper abierta.</summary>
    public bool IncludeOpen { get; init; }
    public List<ScenarioOwnStory>? Own { get; init; }
    /// <summary>Hasta cuándo mirar en «seguir contra cerrar»; vacío, el próximo evento o la salida, lo que ocurra antes.</summary>
    public string? NextDecisionOn { get; init; }
}

/// <summary>
/// La foto con que se calcula. <c>Quotes</c>: las cadenas con las patas. <c>Curves</c>: lo que descuenta cada vencimiento, para medir movimientos. <c>History</c>: SPY diario, sólo ruedas ya
/// terminadas. Todo entra de afuera: la cuenta no lee nada.
/// </summary>
public record ScenarioMarket
{
    public string Underlying { get; init; } = TradeUniverse.Spy;
    public DateTime At { get; init; }
    public double? Spot { get; init; }
    public bool MarketOpen { get; init; }
    public string Source { get; init; } = "";
    public IReadOnlyDictionary<string, TradeChain> Quotes { get; init; } = new Dictionary<string, TradeChain>();
    public IReadOnlyDictionary<string, MarketImpliedView> Curves { get; init; } = new Dictionary<string, MarketImpliedView>();
    public IReadOnlyList<DailyBar> History { get; init; } = Array.Empty<DailyBar>();
    public IReadOnlyList<TradeEvent> Events { get; init; } = Array.Empty<TradeEvent>();
    public IReadOnlyList<string> EventsMissing { get; init; } = Array.Empty<string>();
    /// <summary>El libro y la cuenta de Paper. Null: no se leyeron, y entonces nada figura como operable.</summary>
    public PaperReading? Paper { get; init; }
}

/// <summary>Una posición ya armada para valuar. <c>NotOperable</c>: por qué Paper no la puede enviar; vacío, puede.</summary>
public record ScenarioCase(string Id, string Name, ReviewPosition Position, bool Open, List<string> NotOperable);

// ── Respuesta ──

/// <summary>
/// De dónde sale el tamaño de un movimiento. Kind: sin_movimiento, cadena (lo que descuentan las opciones, neutral al riesgo), historia o supuesto_trader. <c>PastSharePct</c>: en cuántas de las
/// ventanas ya pasadas de igual largo SPY terminó tan lejos o más, para ese lado. Es historia, no la probabilidad de que pase.
/// </summary>
public record ScenarioBasis(string Kind, double MovePct, string Text, double? PastSharePct, int? PastWindows, int? PastSeparate);

/// <summary><c>Overnight</c>: el cambio ocurre con la bolsa cerrada, así que no hay precio intermedio donde salir.</summary>
public record ScenarioDay(string Date, double Spot, double MovePct, bool Overnight, List<string> Events);

/// <summary>Un recorrido completo de SPY hasta la última salida, el mismo para todas las estructuras.</summary>
public record ScenarioStory(string Id, string Name, string Why, ScenarioBasis Basis, List<ScenarioDay> Path, List<ScenarioResult> Results);

/// <summary>
/// La posición al cierre de una rueda. <c>NetUsd</c>: cerrando a las puntas y con comisiones. <c>LowUsd/HighUsd</c>: con la volatilidad en los extremos medidos (80 % de los casos).
/// <c>FromPeakUsd</c>: cuánto se devolvió desde el mejor cierre. State: objetivo, stop o ninguno.
/// </summary>
public record ScenarioPoint(string Date, string Role, double Spot, double NetUsd, double LowUsd, double HighUsd, double FromPeakUsd, string State, List<string> Events);

/// <summary>
/// Lo primero que se cumple. Kind: objetivo, stop o fecha. <c>NetUsd</c>: cerrando esa misma rueda; <c>NextNetUsd</c>: si recién se ejecuta al cierre siguiente. Order: claro; entre_cierres, si se cumple a mitad de la rueda y no al cierre; ambiguo, cuando en
/// una sola rueda se cumplen los dos y un dato por día no dice cuál fue antes.
/// </summary>
public record ScenarioExit(string Kind, string Date, double NetUsd, string? NextDate, double? NextNetUsd, string Order);

public record ScenarioTouch(string Leg, string Date);

public record ScenarioResult
{
    public string CaseId { get; init; } = "";
    public ScenarioExit Exit { get; init; } = null!;
    /// <summary>Lo primero que se cumple si la volatilidad queda en cada extremo medido.</summary>
    public ScenarioExit ExitLowVol { get; init; } = null!;
    public ScenarioExit ExitHighVol { get; init; } = null!;
    /// <summary>Hipotético: seguir hasta la salida planificada aunque antes se haya cumplido algo.</summary>
    public double HeldNetUsd { get; init; }
    public double WorstCloseUsd { get; init; }
    public double MaxDrawdownUsd { get; init; }
    /// <summary>Strikes vendidos que SPY tocó antes de salir. Tocar no cumple ninguna regla.</summary>
    public List<ScenarioTouch> Touched { get; init; } = new();
    public List<ScenarioPoint> Points { get; init; } = new();
    public string Reads { get; init; } = "";
}

public record ScenarioDropped(string Id, string Name, string Reason);

/// <summary>Con SPY en <c>MovePct</c> a la salida.</summary>
public record ScenarioAtMove(string Id, string Text, double MovePct, double NetUsd);

/// <summary>Un tramo entre vencimientos: qué movimiento por rueda descuenta y qué eventos contiene.</summary>
public record ScenarioPeriod(string From, string To, int Sessions, double? PerSessionPct, List<string> Events, bool EventIsolated, string Reads);

/// <summary>
/// El movimiento que descuenta el mercado contra el que estimamos, al mismo plazo. <c>Implied*</c> es observado y neutral al riesgo; <c>Own*</c>, estimación con rango de 80 %; <c>Realized21</c>, historia.
/// </summary>
public record ScenarioPremium
{
    public string To { get; init; } = "";
    public int Sessions { get; init; }
    public double? ImpliedMovePct { get; init; }
    public double? OwnMovePct { get; init; }
    public double? OwnLowPct { get; init; }
    public double? OwnHighPct { get; init; }
    public double? RealizedMovePct { get; init; }
    public List<ScenarioAtMove> AtExit { get; init; } = new();
    public string Method { get; init; } = "";
    public string Reads { get; init; } = "";
    public string? Missing { get; init; }
}

/// <summary>Qué tendría que pasar para que gane. Las volatilidades son puntos sobre las de hoy, iguales en todas las patas, con SPY quieto.</summary>
public record ScenarioBelief
{
    public string To { get; init; } = "";
    public List<PriceRange> NotLosing { get; init; } = new();
    public List<PriceRange> Target { get; init; } = new();
    /// <summary>Los mismos tramos si la volatilidad queda en el extremo que menos conviene.</summary>
    public List<PriceRange> NotLosingBadVol { get; init; } = new();
    public List<PriceRange> TargetBadVol { get; init; } = new();
    /// <summary>Lo que descuentan las opciones para el tramo sin pérdida. Neutral al riesgo.</summary>
    public double? NotLosingNeutralPct { get; init; }
    public double? NotLosingPastPct { get; init; }
    public int? PastSeparate { get; init; }
    public List<PriceRange> VolNotLosing { get; init; } = new();
    public List<PriceRange> VolTarget { get; init; } = new();
    /// <summary>Con SPY y volatilidad quietos, el primer cierre en que se deja de perder y el primero en que se llega al objetivo.</summary>
    public string? QuietNotLosingOn { get; init; }
    public string? QuietTargetOn { get; init; }
    public string Reads { get; init; } = "";
}

/// <summary>
/// Seguir contra cerrar ahora. Los tres pares son distintos: lo que ya se aseguraría, lo que falta ganar y lo que se puede devolver. <c>Next*</c>: hasta la próxima decisión, con SPY dentro del
/// movimiento que descuenta el mercado; <c>Max*</c>: hasta el vencimiento, según el contrato.
/// </summary>
public record ScenarioHold
{
    public double? CloseNowNetUsd { get; init; }
    public string? NextDecision { get; init; }
    public double? NextMovePct { get; init; }
    public double? NextGainUsd { get; init; }
    public double? NextLossUsd { get; init; }
    public ReviewBound MaxGain { get; init; } = null!;
    public ReviewBound MaxLoss { get; init; } = null!;
    /// <summary>La pérdida contractual que deja de estar en juego. El margen que devuelve lo fija el bróker.</summary>
    public double? RiskFreedUsd { get; init; }
    public List<ReviewEvent> Crossed { get; init; } = new();
    public string Reads { get; init; } = "";
    public List<string> Missing { get; init; } = new();
}

public record ScenarioCaseView
{
    public string Id { get; init; } = "";
    public string Name { get; init; } = "";
    public string World { get; init; } = "";
    public List<ReviewLeg> Legs { get; init; } = new();
    public bool Open { get; init; }
    public bool Analyzable { get; init; }
    public bool Operable { get; init; }
    public List<string> OperableWhy { get; init; } = new();
    public double? EntryCashUsd { get; init; }
    public string EntrySource { get; init; } = "";
    public double? FeesUsd { get; init; }
    public ReviewDates Dates { get; init; } = null!;
    public OutcomeCondition? Target { get; init; }
    public OutcomeCondition? Stop { get; init; }
    public double? CloseNowNetUsd { get; init; }
    public ReviewEvents Events { get; init; } = null!;
    public ScenarioBelief? Belief { get; init; }
    public ScenarioPremium? Premium { get; init; }
    public ScenarioHold? Hold { get; init; }
    public List<string> Missing { get; init; } = new();
}

public record ScenariosView
{
    /// <summary>ok, con_reservas o sin_calcular.</summary>
    public string Quality { get; init; } = "sin_calcular";
    public string Underlying { get; init; } = "";
    public DateTime At { get; init; }
    public string Source { get; init; } = "";
    public double? Spot { get; init; }
    public List<ScenarioCaseView> Cases { get; init; } = new();
    public List<ScenarioStory> Stories { get; init; } = new();
    /// <summary>Las que se calcularon y no se muestran, con el motivo.</summary>
    public List<ScenarioDropped> Dropped { get; init; } = new();
    public List<ScenarioPeriod> Periods { get; init; } = new();
    public List<string> Assumptions { get; init; } = new();
    public List<string> Missing { get; init; } = new();
}
