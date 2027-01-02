namespace DataFeed.Application.App.Trade;

/// <summary>Una opción de la cadena: null = el proveedor no lo dio.</summary>
public record OptionRow(double Strike, string Type, double? Bid, double? Ask, double? Iv, double? Delta, double? Gamma,
    double? Theta, double? Vega, double? Volume, double? OpenInterest, string? Streamer = null, string? Occ = null)
{
    /// <summary>Contratos en cada punta y hora de la cotización. Tastytrade no manda la hora de las opciones: ahí es la hora en que GaleCore recibió el precio y <c>ByReceipt</c> lo dice. Null: ninguna de las dos.</summary>
    public double? BidSize { get; init; }
    public double? AskSize { get; init; }
    public DateTime? QuotedAt { get; init; }
    public bool ByReceipt { get; init; }
    public bool Quoted => Bid is >= 0 && Ask is > 0 && Ask >= Bid;
    public double? Mid => Quoted ? (Bid!.Value + Ask!.Value) / 2 : null;
}

/// <summary>Un vencimiento con lo que dice su cadena. <c>Label</c> es la fecha, o «37 d» en la práctica a ciegas.</summary>
public record ExpirySummary(string Label, int Dte, double? AtmStrike, double? AtmIv, double? Straddle, double? StraddlePct,
    double? PutIv25, double? CallIv25, double? PutSkew, double? CallSkew, double? PutVolume, double? CallVolume,
    double? PutOi, double? CallOi);

public record TradeChain(ExpirySummary Expiry, double Spot, DateTime? AsOf, List<OptionRow> Rows, double? CallWall, double? PutWall,
    double? GammaZero, List<string> Notes)
{
    /// <summary>La cotización de SPY leída junto con las patas. Null: no llegó o no se pidió.</summary>
    public SpotQuote? SpotQuote { get; init; }
    /// <summary>SPY no cotizó en esta lectura: <c>Spot</c> es el último cierre diario y no sirve como precio del momento.</summary>
    public bool SpotIsClose { get; init; }
    /// <summary>Volumen, OI y paredes todavía no llegaron: volver a pedirla.</summary>
    public bool Loading { get; init; }
}

public record SpotQuote(double Bid, double Ask, double? BidSize, double? AskSize, DateTime? QuotedAt) { /// <summary>El proveedor no mandó la hora: es la de recepción en GaleCore.</summary>
    public bool ByReceipt { get; init; } }

/// <summary>Un evento con fecha conocida. <c>Sessions</c> = ruedas que faltan; <c>Date</c> es null en la práctica a ciegas.</summary>
public record TradeEvent(string Name, string Kind, string? Date, string? Time, int Days, string Source);

/// <summary>De dónde salió un dato y qué tan viejo es. State: ok, delayed, stale, missing.</summary>
public record SourceHealth(string Name, string State, string? AsOf, string? Note);

public record MetricView(string Id, string Family, string Name, string Unit, double? Value, double? Change1, double? Change5,
    double? Percentile, string? Missing, string Definition, double?[] Series);

public record PricePoint(string T, double O, double H, double L, double C, double V);

public record TradeLevel(string Name, double Price, double DistancePct, string Kind);

/// <summary>Cuánto se movió algo en 5 ruedas y cuánto solía moverse cuando SPY hacía lo que hizo.</summary>
public record RelationView(string Symbol, string Name, string Group, string Unit, double? Actual, double? Expected, double? Gap,
    double? Percentile, string State);

/// <summary>Variaciones en retorno total (con distribuciones); <c>Last</c>, <c>VsSma50</c> y <c>Spark</c>, con el precio negociado.</summary>
public record MarketRow(string Symbol, string Name, string Group, double? Last, double? Ret1, double? Ret5, double? Ret21,
    double? VsSpy21, double? VsSma50, string? AsOf, double?[] Spark);

public record AfterStats(int Episodes, int Sessions, double? MedianPct, double? LowPct, double? HighPct, double? UpShare);

/// <summary>
/// Algo fuera de lo común: el hecho, dos lecturas que compiten y qué mirar para distinguirlas. No es una señal de entrada.
/// </summary>
public record SituationView(string Id, string Family, string Title, string Fact, double? Percentile, bool New, int SessionsActive,
    string ReadingA, string ReadingB, string Watch, List<string> Metrics, AfterStats? After);

public record MoveComparison(string Label, int Dte, int Sessions, double ImpliedPct, double? InsideShare, double? MedianAbsPct, int Independent);

/// <summary>Una medida con toda su historia y el percentil que tuvo cada rueda contra las 252 previas a ella.</summary>
public record MetricSeries(string Id, string Family, string Name, string Unit, double[] X, double[] P);

/// <summary>Las series enteras con que se armó el tablero, para quien necesita más que el último valor. No viajan en la respuesta.</summary>
public record TradeSeries(string[] Labels, double[] Spy, IReadOnlyDictionary<string, MetricSeries> Metrics, IReadOnlyDictionary<string, double[]> Close, Func<string, int, double[]> Returns);

public record TradeState
{
    [System.Text.Json.Serialization.JsonIgnore, Newtonsoft.Json.JsonIgnore] public TradeSeries? Series { get; init; }
    /// <summary>El vencimiento elegido, para la asimetría. Tampoco viaja: la pantalla lo pide con la cadena.</summary>
    [System.Text.Json.Serialization.JsonIgnore, Newtonsoft.Json.JsonIgnore] public ExpirySummary? Chain { get; init; }
    [System.Text.Json.Serialization.JsonIgnore, Newtonsoft.Json.JsonIgnore] public IReadOnlyDictionary<string, int>? TermSessions { get; init; }
    public string Mode { get; init; } = "live";
    /// <summary>Fecha de la rueda que se está viendo; null en la práctica a ciegas.</summary>
    public string? Session { get; init; }
    public DateTime GeneratedAt { get; init; }
    public string MarketPhase { get; init; } = "";
    /// <summary>La última vela todavía se está formando: volumen y realizadas del día son parciales.</summary>
    public bool Partial { get; init; }
    public double Spot { get; init; }
    public List<PricePoint> Prices { get; init; } = new();
    public Dictionary<string, double?[]> Averages { get; init; } = new();
    public List<TradeLevel> Levels { get; init; } = new();
    public List<MetricView> Metrics { get; init; } = new();
    public List<RelationView> Relations { get; init; } = new();
    public List<MarketRow> Markets { get; init; } = new();
    public List<SituationView> Situations { get; init; } = new();
    /// <summary>Cambios diarios extremos a la vez, y de cuántos medidos.</summary>
    public int ExtremeChanges { get; init; }
    public int MeasuredChanges { get; init; }
    public List<ExpirySummary> Term { get; init; } = new();
    public MoveComparison? Move { get; init; }
    /// <summary>Las volatilidades de SPY separadas por origen y plazo, con sus diferencias rotuladas.</summary>
    public VolatilityView? Volatility { get; init; }
    public List<TradeEvent> Events { get; init; } = new();
    public List<SourceHealth> Health { get; init; } = new();
    public List<string> Missing { get; init; } = new();
    /// <summary>Qué fechas de datos macro no se pudieron leer. Null: están. Sin esto, una lista vacía se lee como que no hay nada antes de salir.</summary>
    public string? DatesMissing
    {
        get
        {
            bool all = Missing.Any(m => m.StartsWith("Fechas de eventos")), data = all || Missing.Any(m => m.StartsWith("Fechas de inflación")), fed = all || Missing.Any(m => m.StartsWith("Reuniones de la Fed"));
            return !data && !fed ? null : $"No se pudieron leer las fechas de {(data && fed ? "inflación, empleo y la Fed" : data ? "inflación y empleo" : "la Fed")}: puede haber un anuncio antes de salir.";
        }
    }
}
