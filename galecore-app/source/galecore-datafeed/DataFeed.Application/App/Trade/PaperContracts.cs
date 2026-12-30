using DataFeed.Application.App.Runtime.Contracts;

namespace DataFeed.Application.App.Trade;

/// <summary>Una idea antes de ser orden: qué se cree, por qué, qué la contradice y qué la da por terminada.</summary>
public record PaperThesis(string Author, string Structure, double Delta, double Width, string Summary, List<string> For, List<string> Against, string InvalidIf)
{
    /// <summary>La tesis del registro de decisiones de la que salió; null si se armó sin pasar por ahí.</summary>
    public string? ThesisId { get; init; }
    /// <summary>Fecha de salida que eligió el trader (aaaa-mm-dd), al abrir o al adelantarla; null: no eligió una fecha.</summary>
    public string? ExitOn { get; init; }
    /// <summary>La regla de salida por tiempo con que se abrió. Null: libro anterior, rigen los 21 días o <see cref="ExitOn"/> si es antes.</summary>
    public PaperExitRule? Exit { get; init; }
}

public record PaperCheck(string Name, bool Ok, string Detail);

/// <summary>Un paso del ciclo. Outcome: ok, no (decidió no operar), stop (un control lo frenó), error.</summary>
public record PaperEvent(DateTime At, string RunId, string Step, string Outcome, string Title, string? Detail, List<PaperCheck>? Checks = null, string? PositionId = null, string? Actor = null);

/// <summary>Una transición del libro. Seq la numera: está aplicada si el libro llegó a ese número; si se repite, vale la última. Qué cambió, quién lo pidió («ciclo» si fue el reloj) y cuándo. Se escribe antes que el libro.</summary>
public record PaperTransition(long Seq, DateTime At, string Actor, List<string> Changes);

/// <summary>
/// La pérdida límite se confirma con dos lecturas (decisión del owner, 29/12/2026): la primera avisa, la segunda prepara el cierre. Así una horquilla que se abre un
/// instante no dispara el stop. <c>Cost</c>: lo que costaba cerrar en la primera.
/// </summary>
public record StopCheck(DateTime SeenAt, double Cost)
{
    public DateTime? ConfirmedAt { get; init; }
    public const string Alert = "stop_por_confirmar";
    /// <summary>Cada cuánto se vuelve a leer, cuánto se esperan puntas nuevas y desde cuándo la primera lectura ya no cuenta.</summary>
    public static readonly TimeSpan Again = TimeSpan.FromSeconds(5), Patience = TimeSpan.FromSeconds(60), Life = TimeSpan.FromMinutes(5);
    public bool Waiting(DateTime now) => ConfirmedAt == null && now >= SeenAt && now - SeenAt <= Life;
    /// <summary>La segunda lectura vale si todas sus puntas son posteriores a la primera, o si pasó un minuto y sigue ahí aunque no se hayan movido.</summary>
    public bool Confirms(DateTime? oldestQuote, DateTime now) => now > SeenAt && (oldestQuote > SeenAt || now - SeenAt >= Patience);
}

/// <summary><c>Spot</c> null: SPY no cotizó en esa lectura.</summary>
public record PaperMark(DateTime At, double Pnl, double? Spot);

/// <summary>Una ejecución que llegó después de dar la orden por terminada: cuándo se supo, si se había pedido cancelarla y cuándo lo reconoció el trader.</summary>
public record PaperLate(DateTime SeenAt, bool Cancelled, DateTime? AckAt = null);

public record PaperPosition(ShadowPosition Position, PaperThesis Thesis, string Broker, string? OrderRef, List<PaperMark> Marks, List<string> Situations)
{
    /// <summary>La orden que la abrió y la que la cerró, con lo cotizado y lo ejecutado. Null: libro anterior, simulada o cerrada desde TWS.</summary>
    public PaperExecution? Entry { get; init; }
    public PaperExecution? Exit { get; init; }
    public PaperCostView Costs => PaperExecutions.Costs(this);
    /// <summary>El mercado y el límite al enviar cada orden. Null: libro anterior, o no la cerró una orden de GaleCore.</summary>
    public OrderPrices? EntryPrices { get; init; }
    public OrderPrices? ExitPrices { get; init; }
    /// <summary>Lo que costó ejecutar, separado de lo que hizo el mercado.</summary>
    public OperationCost ExecutionCost => PaperCosts.Of(this);
    /// <summary>Llegó la fecha de salir y sigue abierta. No es un cierre.</summary>
    public string? ExitDueSince { get; init; }
    public PaperExitPlan? ExitPlan => Position.Legs.Select(l => l.Expiration).OfType<string>().Min(StringComparer.Ordinal) is { } e ? PaperExitPlan.For(e, Thesis.ExitOn, Thesis.Exit) : null;
    /// <summary>La cotización más vieja de sus patas en la última valuación, según el proveedor; null: no informó la hora.</summary>
    public DateTime? QuotedAt { get; init; }
    /// <summary>La pérdida límite, mientras se confirma o ya confirmada. Null: no la está tocando.</summary>
    public StopCheck? Stop { get; init; }
    /// <summary>Lo que el trader aprendió de esta operación; lo escribe él al revisarla.</summary>
    public string? Lesson { get; init; }
    /// <summary>Riesgos de vencimiento o asignación en el último seguimiento.</summary>
    public List<PaperAlert> Alerts { get; init; } = new();
    /// <summary>
    /// IBKR confirmó la posición pero no el precio exacto: EntryCredit es una estimación. Guarda la orden para rehacer el riesgo al confirmarlo. Mientras
    /// tanto ningún resultado se da por definitivo.
    /// </summary>
    public PaperOrder? EstimatedEntry { get; init; }
    /// <summary>La orden que la abrió se ejecutó después de darse por terminada. Se avisa hasta que el trader lo reconoce.</summary>
    public PaperLate? Late { get; init; }
    /// <summary>Venció y su resultado no está verificado, o cómo se verificó. Null: nunca hizo falta.</summary>
    public SettlementHold? Settlement { get; init; }
    /// <summary>Por qué el resultado lo cargó el trader en dólares y no sale de un precio de cierre.</summary>
    public string? ResultNote { get; init; }
}

/// <summary>
/// Liquidación pendiente de verificación (BF-0040). State: pendiente_de_verificacion (simulado: falta un cierre confiable de SPY; la posición sigue abierta y
/// ocupa su riesgo), pendiente_de_broker (IBKR ya no la muestra y falta el resultado que figura en TWS), verificada. Reason: cierre_en_duda,
/// sin_confirmar, falta_distribucion, sin_cierre, lectura_vieja, resultado_de_tws. <c>SeenClose</c> es el cierre que no se usó.
/// </summary>
public record SettlementHold(string State, string Reason, string Detail, DateTime Since, DateTime LastCheckAt, int Checks)
{
    public const string Pending = "pendiente_de_verificacion", PendingBroker = "pendiente_de_broker", Verified = "verificada";
    public double? SeenClose { get; init; }
    /// <summary>Cuándo se vuelve a mirar sola; null si ya sólo se revisa a pedido.</summary>
    public DateTime? NextCheckAt { get; init; }
    public DateTime? ResolvedAt { get; init; }
    /// <summary>Con qué se verificó.</summary>
    public string? Evidence { get; init; }
}

/// <summary>Orden enviada y todavía sin resultado definitivo. Mientras exista no se manda otra.</summary>
public record PaperOrder(string Ref, string Kind, DateTime SentAt, StructureView Structure, PaperThesis Thesis, string? PositionId, string State, string? Reason)
{
    public List<string> Situations { get; init; } = new();
    public DateTime? CancelAskedAt { get; init; }
    /// <summary>Cuándo se supo que se ejecutó, o que seguía en duda, después de darla por terminada.</summary>
    public DateTime? LateAt { get; init; }
    public PaperExecution Execution(List<PaperFill>? fills) => new(Ref, SentAt, Structure.Credit) { Quoted = PaperExecutions.Quotes(Structure), Fills = PaperExecutions.Merge(new List<PaperFill>(), fills ?? new()) };
}

/// <summary>
/// Orden preparada que espera la confirmación del trader. Vale una vez, para estas patas y este límite, y por poco tiempo. Al confirmar se
/// vuelven a leer los precios y a correr los controles.
/// </summary>
public record PaperTicket(string Id, string Kind, DateTime CreatedAt, DateTime ExpiresAt, StructureView Structure, PaperThesis Thesis, List<PaperCheck> Checks,
    string Broker, string? Reason, List<string> Situations)
{
    public bool Allowed => Checks.All(c => c.Ok);
}
/// <summary>Una orden terminada sin ejecutarse que todavía se mira, y hasta cuándo como mínimo.</summary>
public record PaperWatch(PaperOrder Order, DateTime Until);

public record PaperBook
{
    public long Seq { get; init; }
    /// <summary>De quién es: el identificador del usuario. Null: un libro anterior, ver <see cref="PaperOwner"/>.</summary>
    public string? Owner { get; init; }
    public bool Enabled { get; init; }
    public string Broker { get; init; } = SimulatedBroker.Id;
    public DateTime? EnabledAt { get; init; }
    public DateTime? LastRunAt { get; init; }
    /// <summary>Última evaluación de entrada programada (fecha NY + hora), para no repetirla al reiniciar.</summary>
    public string? LastSlot { get; init; }
    public PaperPosition? Open { get; init; }
    public PaperOrder? Pending { get; init; }
    public PaperTicket? Ticket { get; init; }
    /// <summary>Último resultado de comparar con la cuenta, para anotar en la bitácora sólo los cambios.</summary>
    public string? AccountState { get; init; }
    public EntryBlock? Blocked { get; init; }
    public PaperUnfilled? LastUnfilled { get; init; }
    /// <summary>Las órdenes que terminaron sin ejecutarse: cada una se sigue mirando unos minutos por si el bróker informa una ejecución tardía.</summary>
    public List<PaperWatch> Watched { get; init; } = new();
    public List<PaperPosition> Closed { get; init; } = new();
    public List<string> EntryDates { get; init; } = new();
}

/// <summary>Una operación cerrada cuyo resultado todavía no se conoce, y lo que se reserva por ella.</summary>
public record PaperReserve(string PositionId, DateTime? ClosedAt, double ReservedUsd, string Reason, bool Estimated);

/// <summary>
/// Dos cosas que nunca se suman a la vista sin decirlo: lo realizado, que es dinero, y lo reservado, que es la pérdida máxima de los cierres sin
/// resultado. El freno mensual usa <c>MonthCountedUsd</c>: lo realizado menos lo reservado en 30 días, sólo del destino elegido.
/// </summary>
public record PaperResults(double RealizedUsd, int RealizedCloses, bool Complete, double ReservedUsd, List<PaperReserve> Reserves,
    double MonthRealizedUsd, double MonthReservedUsd, double MonthCountedUsd, double MonthLimitUsd)
{
    /// <summary>
    /// Lo realizado en cada destino. <c>RealizedUsd</c> y <c>RealizedCloses</c> son sólo los del destino elegido: simulado e IBKR no se suman, tampoco
    /// en el freno de 30 días (decisión del owner del 28/12/2026).
    /// </summary>
    public List<PaperBrokerResult> ByBroker { get; init; } = new();
}

public record PaperBrokerResult(string Broker, double RealizedUsd, int Closes, int Unpriced, double MonthRealizedUsd);

/// <summary>Límites del ciclo, aprobados por el owner el 24/12/2026 (USD 500 por operación, una posición) o más estrictos.</summary>
public static class PaperLimits
{
    public const double MaxLossUsd = 500;
    public const int MaxOpen = 1, Contracts = 1, EntriesPerDay = 1;
    /// <summary>Pérdida acumulada en 30 días que apaga las entradas, contando lo que arriesga la que se quiere abrir. Por destino.</summary>
    public const double MonthlyLossUsd = 1000;
    public const int MaxQuoteAgeSeconds = 90;
    /// <summary>Un precio sirve para operar a esta hora. Es la única definición de «vigente» de Trade. Sin hora, o con una hora adelantada, no se puede asegurar.</summary>
    public static bool Fresh(DateTime? at, DateTime now) => (now - at)?.TotalSeconds is >= -5 and <= MaxQuoteAgeSeconds;
    /// <summary>Lo que se cede entre el precio medio y el ejecutable, como parte de la pérdida máxima.</summary>
    public const double MaxSlippageShare = 0.10;
    public const int MinDte = 30, MaxDte = 45, ExitDte = 21;
    /// <summary>Con qué nombre y versión queda en el registro la regla de <see cref="ExitDte"/>. Si cambia el plazo, cambia la versión.</summary>
    public const string ExitRule = "paper.salida_21_dte", ExitRuleVersion = "2026-12-28";
    public const double TakeProfitPct = 50, StopLossPct = 100, DebitStopPct = 50;
}

/// <summary>«filled» sin Credit: se sabe que se ejecutó pero no a qué precio; nunca se inventa.</summary>
public record OrderResult(string State, double? Credit, string? Ref, string? Message)
{
    /// <summary>La orden cambió fuera de GaleCore: otro límite, o una ejecución peor que el confirmado.</summary>
    public string? Altered { get; init; }
    /// <summary>Credit sale del costo medio, no de las ejecuciones.</summary>
    public bool Estimated { get; init; }
    /// <summary>El destino la tiene anotada, aunque todavía no se sepa qué pasó. false con «unknown»: ni siquiera se sabe si llegó.</summary>
    public bool Received { get; init; }
    /// <summary>El destino la leyó conectado al bróker. false: dice lo último que supo, o es un puente anterior que no lo informa.</summary>
    public bool Live { get; init; }
    public List<PaperFill>? Fills { get; init; }
    /// <summary>Terminó, pero IBKR ya no puede probar cómo: lo tiene que comprobar el trader.</summary>
    public string? Doubt { get; init; }
}

public record BrokerStatus(string Id, string Name, bool Ready, string Detail)
{
    /// <summary>La conexión como proceso: conectado, reintentando o en espera.</summary>
    public string? Link { get; init; }
    public DateTime? LastTryAt { get; init; }
    /// <summary>La última vez que contestó conectado, desde que arrancó esta API. Null: no se sabe.</summary>
    public DateTime? LastReadyAt { get; init; }
}

/// <summary>
/// Dónde se ejecuta. Estados de una orden: filled, working, partial, cancelled, rejected, unknown. «unknown» nunca se reenvía: se consulta hasta saber.
/// </summary>
public interface IPaperBroker
{
    string BrokerId { get; }
    /// <summary>true: ninguna orden sale sin la confirmación del trader, tampoco las que propone el ciclo.</summary>
    bool NeedsConfirmation { get; }
    Task<BrokerStatus> StatusAsync(CancellationToken ct);
    /// <summary><paramref name="reference"/> la pone el ciclo antes de enviar: con la misma referencia el bróker no crea una segunda orden.</summary>
    Task<OrderResult> SubmitAsync(string reference, StructureView structure, bool closing, CancellationToken ct);
    Task<OrderResult> PollAsync(string reference, CancellationToken ct);
    Task<OrderResult> CancelAsync(string reference, CancellationToken ct);
    /// <summary>Destraba una orden «unknown» con lo que muestra la cuenta. Si no alcanza para saber, sigue «unknown».</summary>
    Task<OrderResult> ResolveAsync(PaperOrder order, CancellationToken ct) => PollAsync(order.Ref, ct);
    /// <summary>Qué hay en la cuenta; null si el destino no tiene cuenta.</summary>
    Task<BrokerAccount?> AccountAsync(CancellationToken ct) => Task.FromResult<BrokerAccount?>(null);
}

/// <summary>
/// Ejecución simulada con las cotizaciones reales del momento: vende al bid y compra al ask, siempre completa. Un límite mejor que el mercado no se ejecuta: acá
/// no hay quien lo espere, y darlo por hecho inventaría una ganancia.
/// </summary>
public class SimulatedBroker : IPaperBroker
{
    public const string Id = "simulado";
    public string BrokerId => Id;
    public bool NeedsConfirmation => false;
    public Task<BrokerStatus> StatusAsync(CancellationToken ct) => Task.FromResult(new BrokerStatus(Id, "Simulado con precios reales", true, "Vende al bid y compra al ask"));
    public Task<OrderResult> SubmitAsync(string reference, StructureView s, bool closing, CancellationToken ct) => Task.FromResult(
        s is not { LimitChosen: true, NaturalCredit: double natural } ? new OrderResult("filled", s.Credit, reference, null)
        : natural >= s.Credit - 1e-9 ? new("filled", natural, reference, null)
        : new("cancelled", null, reference, $"El mercado no llegó al límite: pedías {PaperLimit.Say(s.Credit)} y daba {PaperLimit.Say(natural)}. La simulación no deja órdenes esperando."));
    public Task<OrderResult> PollAsync(string reference, CancellationToken ct) => Task.FromResult(new OrderResult("rejected", null, reference, "La ejecución simulada no deja órdenes pendientes."));
    public Task<OrderResult> CancelAsync(string reference, CancellationToken ct) => PollAsync(reference, ct);
}
