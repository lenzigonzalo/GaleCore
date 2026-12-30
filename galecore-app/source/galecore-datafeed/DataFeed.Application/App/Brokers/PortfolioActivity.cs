using System.Globalization;
using DataFeed.Application.App.Shared;
using DataFeed.Infrastructure.Providers.Ibkr;
using DataFeed.Infrastructure.Providers.Iol;
using DataFeed.Infrastructure.Providers.Tastytrade.Models;
using Newtonsoft.Json;

namespace DataFeed.Application.App.Brokers
{
    // ── respuesta ─────────────────────────────────────────────────────────────────────────────────────────────

    /// <summary>
    /// Una operación real del broker (WS-0130 tramo B, D-0022): <see cref="Id"/> es el id que le pone el broker y no cambia
    /// entre lecturas. <see cref="Amount"/> es el efecto en la caja con su signo, en <see cref="Currency"/>.
    /// </summary>
    public sealed class OperationView
    {
        public string Broker { get; set; } = "";
        public string Id { get; set; } = "";
        /// <summary>Id de la orden en el broker: agrupa ejecuciones parciales y patas de una estrategia.</summary>
        [JsonProperty(NullValueHandling = NullValueHandling.Ignore)] public string? OrderId { get; set; }
        /// <summary>Ver <see cref="OperationKinds"/>.</summary>
        public string Kind { get; set; } = "";
        public DateTime? At { get; set; }
        /// <summary>Día (yyyy-MM-dd) en Nueva York, o el que informa el broker si no da hora.</summary>
        public string Date { get; set; } = "";
        [JsonProperty(NullValueHandling = NullValueHandling.Ignore)] public string? Symbol { get; set; }
        [JsonProperty(NullValueHandling = NullValueHandling.Ignore)] public string? Underlying { get; set; }
        [JsonProperty(NullValueHandling = NullValueHandling.Ignore)] public string? Description { get; set; }
        /// <summary>buy | sell (sólo compras y ventas).</summary>
        [JsonProperty(NullValueHandling = NullValueHandling.Ignore)] public string? Side { get; set; }
        [JsonProperty(NullValueHandling = NullValueHandling.Ignore)] public decimal? Quantity { get; set; }
        [JsonProperty(NullValueHandling = NullValueHandling.Ignore)] public decimal? Price { get; set; }
        public decimal Amount { get; set; }
        public string Currency { get; set; } = "USD";
        [JsonProperty(NullValueHandling = NullValueHandling.Ignore)] public decimal? AmountUsd { get; set; }
        /// <summary>Comisiones y gastos de la operación (positivo = costo), en <see cref="Currency"/>.</summary>
        [JsonProperty(NullValueHandling = NullValueHandling.Ignore)] public decimal? Fees { get; set; }
    }

    /// <summary>Lo que el usuario ve como una operación: una orden (con sus ejecuciones y patas) o un movimiento suelto.</summary>
    public sealed class OperationGroupView
    {
        public string Broker { get; set; } = "";
        /// <summary>Id de la orden del broker; si no hay orden, el id del movimiento.</summary>
        public string Id { get; set; } = "";
        public string Kind { get; set; } = "";
        public DateTime? At { get; set; }
        public string Date { get; set; } = "";
        [JsonProperty(NullValueHandling = NullValueHandling.Ignore)] public string? Underlying { get; set; }
        [JsonProperty(NullValueHandling = NullValueHandling.Ignore)] public decimal? AmountUsd { get; set; }
        public List<OperationView> Items { get; set; } = new();
    }

    /// <summary>Valor de la cuenta en USD al cierre de un día y lo que entró (+) o salió (−) ese día por depósitos, retiros o transferencias.</summary>
    public sealed class ValuePointView
    {
        public string Date { get; set; } = "";
        public decimal ValueUsd { get; set; }
        public decimal FlowUsd { get; set; }
        /// <summary>Parte del valor que está en pesos, en pesos: 0 si no hay pesos, null si no se sabe.</summary>
        [JsonIgnore] public decimal? ArsValue { get; set; } = 0m;
        /// <summary>MEP con que se pasó a dólares ese día.</summary>
        [JsonIgnore] public decimal? MepRate { get; set; }
    }

    /// <summary>
    /// Rendimiento de un período: ganancia = valor final − inicial − flujos; <see cref="TwrPct"/> encadena los días con el
    /// flujo al inicio del día (la convención con la que el TWR de IBKR da igual, verificado con datos reales el 15/12).
    /// </summary>
    public sealed class PeriodPerformanceView
    {
        /// <summary>day | week | month | year.</summary>
        public string Id { get; set; } = "";
        public string Label { get; set; } = "";
        /// <summary>Cierre contra el que se mide (el último antes del período).</summary>
        [JsonProperty(NullValueHandling = NullValueHandling.Ignore)] public string? From { get; set; }
        [JsonProperty(NullValueHandling = NullValueHandling.Ignore)] public string? To { get; set; }
        [JsonProperty(NullValueHandling = NullValueHandling.Ignore)] public decimal? StartUsd { get; set; }
        [JsonProperty(NullValueHandling = NullValueHandling.Ignore)] public decimal? EndUsd { get; set; }
        public decimal DepositsUsd { get; set; }
        public decimal WithdrawalsUsd { get; set; }
        [JsonProperty(NullValueHandling = NullValueHandling.Ignore)] public decimal? GainUsd { get; set; }
        [JsonProperty(NullValueHandling = NullValueHandling.Ignore)] public decimal? TwrPct { get; set; }
        [JsonProperty(NullValueHandling = NullValueHandling.Ignore)] public string? Note { get; set; }
    }

    /// <summary>El TWR que calcula IBKR para el período del Flex contra el nuestro con la misma serie.</summary>
    public sealed class ActivityCheckView
    {
        public string From { get; set; } = "";
        public string To { get; set; } = "";
        public decimal BrokerTwrPct { get; set; }
        public decimal TwrPct { get; set; }
        public bool Ok { get; set; }
    }

    public sealed class BrokerActivityView
    {
        public string Id { get; set; } = "";
        public string Name { get; set; } = "";
        /// <summary>ok | partial | missing | invalid | error | excluded | soon.</summary>
        public string Status { get; set; } = "";
        [JsonProperty(NullValueHandling = NullValueHandling.Ignore)] public string? Message { get; set; }
        public List<ValuePointView> Series { get; set; } = new();
        public List<PeriodPerformanceView> Periods { get; set; } = new();
        [JsonProperty(NullValueHandling = NullValueHandling.Ignore)] public ActivityCheckView? Check { get; set; }
        public List<string> Warnings { get; set; } = new();
    }

    public sealed class PortfolioActivityResponse
    {
        public DateTime AsOf { get; set; }
        /// <summary>all | tastytrade | ibkr | iol.</summary>
        public string Scope { get; set; } = UnifiedOverview.All;
        /// <summary>Rango leído de los brokers (yyyy-MM-dd).</summary>
        public string From { get; set; } = "";
        public string To { get; set; } = "";
        /// <summary>Con un período pedido (day | week | month | year), la serie y las operaciones son sólo las de ese período.</summary>
        [JsonProperty(NullValueHandling = NullValueHandling.Ignore)] public string? Period { get; set; }
        public List<BrokerActivityView> Brokers { get; set; } = new();
        /// <summary>Valor de los brokers del filtro sumados por día (cada uno con su último cierre conocido).</summary>
        public List<ValuePointView> Series { get; set; } = new();
        public List<PeriodPerformanceView> Periods { get; set; } = new();
        /// <summary>Por período: TWR, MWR, apertura de la ganancia y SPY con los mismos flujos, o el motivo si no se puede.</summary>
        public List<PeriodReturnsView> Returns { get; set; } = new();
        /// <summary>Más nuevas primero.</summary>
        public List<OperationGroupView> Operations { get; set; } = new();
        public List<string> Warnings { get; set; } = new();
    }

    public static class OperationKinds
    {
        public const string Trade = "trade";
        public const string Deposit = "deposit";
        public const string Withdrawal = "withdrawal";
        public const string Dividend = "dividend";
        public const string Interest = "interest";
        public const string Tax = "tax";
        public const string Fee = "fee";
        /// <summary>Títulos o caja que entran o salen sin ser depósito ni retiro (ACATS, internas). Cuenta como flujo.</summary>
        public const string Transfer = "transfer";
        public const string CorporateAction = "corporate_action";
        /// <summary>Amortización de un bono: devuelve capital, no es flujo externo.</summary>
        public const string Amortization = "amortization";
        /// <summary>Compra o venta de moneda dentro de la cuenta.</summary>
        public const string Fx = "fx";
        public const string Other = "other";

        /// <summary>Plata que entra o sale de la cuenta desde afuera: no es rendimiento.</summary>
        public static bool IsFlow(string kind) => kind is Deposit or Withdrawal or Transfer;
    }

    /// <summary>Lo que se leyó de un broker para la actividad: operaciones y serie diaria de valor con sus flujos.</summary>
    public sealed record BrokerActivityData(List<OperationView> Operations, List<ValuePointView> Series, List<string> Warnings, ActivityCheckView? Check = null)
    {
        /// <summary>Lo que falta para poder medir el rendimiento.</summary>
        public List<ReturnGap> Gaps { get; init; } = new();
    }

    /// <summary>
    /// Operaciones reales, depósitos/retiros y rendimiento por período (WS-0130 tramo B). Puro: cada broker se traduce desde
    /// lo que devolvió su API y el rendimiento se calcula sobre la serie diaria de valor que da el propio broker.
    /// </summary>
    public static class PortfolioActivity
    {
        public static readonly (string Id, string Label)[] PeriodIds = { ("day", "Hoy"), ("week", "Semana"), ("month", "Mes"), ("year", "Año") };

        /// <summary>
        /// Recorta la respuesta a un período (el harness pide uno: el año entero con todas sus patas no entra en una
        /// respuesta): la serie de cada broker y la total, del cierre de partida al último; las operaciones, las posteriores
        /// al cierre de partida, con el mismo corte que la pantalla. Los rendimientos de los cuatro períodos quedan.
        /// </summary>
        public static void KeepPeriod(PortfolioActivityResponse r, string periodId)
        {
            r.Period = periodId;
            var p = r.Periods.FirstOrDefault(x => x.Id == periodId);
            var from = p?.From;
            var to = p?.To;
            bool InSeries(ValuePointView v) => from != null && to != null
                && string.CompareOrdinal(v.Date, from) >= 0 && string.CompareOrdinal(v.Date, to) <= 0;
            r.Series = r.Series.Where(InSeries).ToList();
            foreach (var b in r.Brokers) b.Series = b.Series.Where(InSeries).ToList();
            r.Operations = r.Operations.Where(g => from != null && to != null
                && string.CompareOrdinal(g.Date, from) > 0 && string.CompareOrdinal(g.Date, to) <= 0).ToList();
        }

        /// <summary>
        /// Desde qué fecha se piden datos para cubrir los cuatro períodos con su cierre de partida: lo que esté antes entre el
        /// 1/1 y un mes atrás, menos diez días; nunca más de 365 días (tope del Flex de IBKR).
        /// </summary>
        public static DateOnly RangeStart(DateOnly to)
        {
            var wanted = new DateOnly(to.Year, 1, 1);
            if (to.AddMonths(-1) < wanted) wanted = to.AddMonths(-1);
            wanted = wanted.AddDays(-10);
            var floor = to.AddDays(-(IbkrFlexClient.MaxRangeDays - 1));
            return wanted < floor ? floor : wanted;
        }

        /// <summary>Inicio de cada período (como Inicio, WS-0036): hoy = último cierre; semana y mes hacia atrás; año = 1/1.</summary>
        public static DateOnly PeriodStart(string id, DateOnly today, DateOnly lastClose) => id switch
        {
            "day" => lastClose,
            "week" => today.AddDays(-7),
            "month" => today.AddMonths(-1),
            _ => new DateOnly(today.Year, 1, 1),
        };

        // ── rendimiento ───────────────────────────────────────────────────────────────────────────────────────

        public static List<PeriodPerformanceView> Periods(IReadOnlyList<ValuePointView> series, IReadOnlyList<OperationView> operations, DateOnly today)
        {
            var list = new List<PeriodPerformanceView>();
            var lastClose = series.Count > 0 ? DateOnly.ParseExact(series[^1].Date, "yyyy-MM-dd", CultureInfo.InvariantCulture) : today.AddDays(-1);
            foreach (var (id, label) in PeriodIds)
            {
                var from = PeriodStart(id, today, lastClose);
                var view = Period(id, label, series, operations, from, allowFirst: id == "year");
                if (view.From == null)
                {
                    // Sin cierre de partida no hay ganancia ni %, pero el período existe: sus fechas y sus depósitos y retiros
                    // quedan, así sus operaciones no se pierden (revisión Codex 16/12).
                    view.From = Key(from.AddDays(-1));
                    view.To = Key(lastClose);
                    AddFlows(view, operations, view.From, view.To);
                    if (series.Count == 0) view.Note = "sin historia del valor";
                }
                list.Add(view);
            }
            return list;
        }

        /// <param name="allowFirst">Si no hay cierre antes de <paramref name="from"/>, medir desde el primero (cuenta más nueva que el período).</param>
        public static PeriodPerformanceView Period(string id, string label, IReadOnlyList<ValuePointView> series,
            IReadOnlyList<OperationView> operations, DateOnly from, bool allowFirst)
        {
            var view = new PeriodPerformanceView { Id = id, Label = label };
            var key = from.ToString("yyyy-MM-dd", CultureInfo.InvariantCulture);
            var anchor = -1;
            for (var i = 0; i < series.Count; i++) if (string.CompareOrdinal(series[i].Date, key) < 0) anchor = i;
            if (anchor < 0 && allowFirst && series.Count > 1) { anchor = 0; view.Note = "desde el primer cierre con datos"; }
            if (anchor < 0 || anchor == series.Count - 1)
            {
                view.Note = "sin cierre anterior al período";
                return view;
            }

            var start = series[anchor];
            var end = series[^1];
            var flows = 0m;
            for (var i = anchor + 1; i < series.Count; i++) flows += series[i].FlowUsd;
            var (growth, broken) = Growth(series, anchor);
            view.From = start.Date;
            view.To = end.Date;
            view.StartUsd = R(start.ValueUsd);
            view.EndUsd = R(end.ValueUsd);
            view.GainUsd = R(end.ValueUsd - start.ValueUsd - flows);
            view.TwrPct = growth is { } g ? Math.Round((g - 1m) * 100m, 2) : null;
            if (broken != null) view.Note = $"no se puede medir el %: el {broken} la base del cálculo es cero o negativa";
            AddFlows(view, operations, start.Date, end.Date);
            return view;
        }

        /// <summary>Depósitos y retiros del período por separado (de las operaciones; la serie sólo trae el neto).</summary>
        private static void AddFlows(PeriodPerformanceView view, IReadOnlyList<OperationView> operations, string from, string to)
        {
            var inPeriod = operations.Where(o => OperationKinds.IsFlow(o.Kind) && o.AmountUsd is { } && string.CompareOrdinal(o.Date, from) > 0
                && string.CompareOrdinal(o.Date, to) <= 0).ToList();
            var own = InternalTransfers(inPeriod);
            foreach (var o in inPeriod.Where(o => !own.Contains(o)))
            {
                if (o.AmountUsd > 0) view.DepositsUsd += o.AmountUsd!.Value; else view.WithdrawalsUsd -= o.AmountUsd!.Value;
            }
            view.DepositsUsd = R(view.DepositsUsd);
            view.WithdrawalsUsd = R(view.WithdrawalsUsd);
        }

        private static string Key(DateOnly d) => d.ToString("yyyy-MM-dd", CultureInfo.InvariantCulture);

        /// <summary>TWR de toda la serie (para el control contra el del broker).</summary>
        public static decimal? Twr(IReadOnlyList<ValuePointView> series) => (Growth(series, 0).Growth - 1m) * 100m;

        /// <summary>Encadena los días desde <paramref name="anchor"/>; si uno no se puede medir, no hay número y se dice cuál.</summary>
        private static (decimal? Growth, string? Broken) Growth(IReadOnlyList<ValuePointView> series, int anchor)
        {
            var growth = 1m;
            for (var i = anchor + 1; i < series.Count; i++)
            {
                if (PortfolioReturns.DayFactor(series[i - 1].ValueUsd, series[i]) is not { } factor) return (null, series[i].Date);
                growth *= factor;
            }
            return (growth, null);
        }

        /// <summary>Diferencia tolerada entre lo que sale de una cuenta propia y lo que entra en otra, y días entre las dos puntas.</summary>
        public const decimal TransferTolerance = 0.02m;
        public const int TransferMaxDays = 7;

        /// <summary>
        /// Las dos puntas de una transferencia entre cuentas propias: distinto broker, signo contrario, importe casi igual, pocos días
        /// y al menos una informada como transferencia (un retiro y un depósito sueltos no se emparejan).
        /// </summary>
        public static HashSet<OperationView> InternalTransfers(IReadOnlyList<OperationView> operations)
        {
            var paired = new HashSet<OperationView>();
            var flows = operations.Where(o => OperationKinds.IsFlow(o.Kind) && o.AmountUsd is { } a && a != 0m)
                .OrderBy(o => o.Date, StringComparer.Ordinal).ToList();
            static int Day(string d) => DateOnly.ParseExact(d, "yyyy-MM-dd", CultureInfo.InvariantCulture).DayNumber;
            foreach (var sent in flows.Where(o => o.AmountUsd < 0))
            {
                var amount = -sent.AmountUsd!.Value;
                var received = flows.Where(o => o.AmountUsd > 0 && !paired.Contains(o) && o.Broker != sent.Broker
                        && (o.Kind == OperationKinds.Transfer || sent.Kind == OperationKinds.Transfer)
                        && Math.Abs(o.AmountUsd!.Value - amount) <= amount * TransferTolerance
                        && Math.Abs(Day(o.Date) - Day(sent.Date)) <= TransferMaxDays)
                    .OrderBy(o => Math.Abs(Day(o.Date) - Day(sent.Date))).FirstOrDefault();
                if (received == null) continue;
                paired.Add(sent);
                paired.Add(received);
            }
            return paired;
        }

        /// <summary>
        /// Suma de las series de varios brokers por día. Cada broker cuenta con su último cierre conocido (IOL informa fines de
        /// semana, IBKR y Tastytrade sólo días hábiles); la suma empieza cuando todos tienen dato.
        /// </summary>
        public static List<ValuePointView> Combine(IReadOnlyList<IReadOnlyList<ValuePointView>> series)
        {
            var withData = series.Where(s => s.Count > 0).ToList();
            if (withData.Count == 0) return new();
            if (withData.Count == 1) return withData[0].ToList();
            var start = withData.Max(s => s[0].Date)!;
            var dates = withData.SelectMany(s => s.Select(p => p.Date)).Where(d => string.CompareOrdinal(d, start) >= 0)
                .Distinct().OrderBy(d => d, StringComparer.Ordinal).ToList();
            var result = new List<ValuePointView>();
            var idx = new int[withData.Count];
            var last = new decimal[withData.Count];
            var lastArs = new decimal?[withData.Count];
            decimal? rate = null;
            foreach (var date in dates)
            {
                decimal value = 0m, flow = 0m;
                for (var b = 0; b < withData.Count; b++)
                {
                    var s = withData[b];
                    while (idx[b] < s.Count && string.CompareOrdinal(s[idx[b]].Date, date) <= 0)
                    {
                        last[b] = s[idx[b]].ValueUsd;
                        lastArs[b] = s[idx[b]].ArsValue;
                        rate = s[idx[b]].MepRate ?? rate;
                        // Los flujos hasta el inicio de la suma ya están dentro del primer valor.
                        if (string.CompareOrdinal(s[idx[b]].Date, start) > 0) flow += s[idx[b]].FlowUsd;
                        idx[b]++;
                    }
                    value += last[b];
                }
                result.Add(new ValuePointView
                {
                    Date = date, ValueUsd = value, FlowUsd = flow, MepRate = rate,
                    ArsValue = lastArs.All(a => a != null) ? lastArs.Sum(a => a!.Value) : null,
                });
            }
            return result;
        }

        /// <summary>Operaciones agrupadas por orden (parciales y patas) y ordenadas de la más nueva a la más vieja.</summary>
        public static List<OperationGroupView> Group(IEnumerable<OperationView> operations)
        {
            return operations
                .GroupBy(o => (o.Broker, Key: o.Kind == OperationKinds.Trade && o.OrderId != null ? "o:" + o.OrderId : "m:" + o.Id))
                .Select(g =>
                {
                    var items = g.OrderBy(o => o.At ?? DateTime.MinValue).ThenBy(o => o.Id, StringComparer.Ordinal).ToList();
                    var first = items[0];
                    var underlyings = items.Select(o => o.Underlying ?? o.Symbol).Where(u => u != null).Distinct().ToList();
                    return new OperationGroupView
                    {
                        Broker = g.Key.Broker,
                        Id = first.Kind == OperationKinds.Trade && first.OrderId != null ? first.OrderId : first.Id,
                        Kind = first.Kind,
                        At = first.At,
                        Date = first.Date,
                        Underlying = underlyings.Count == 1 ? underlyings[0] : null,
                        AmountUsd = items.All(o => o.AmountUsd != null) ? R(items.Sum(o => o.AmountUsd!.Value)) : null,
                        Items = items,
                    };
                })
                .OrderByDescending(g => g.Date, StringComparer.Ordinal).ThenByDescending(g => g.At ?? DateTime.MinValue)
                .ToList();
        }

        // ── Tastytrade ────────────────────────────────────────────────────────────────────────────────────────

        /// <param name="to">Último día de la serie: el mismo que IBKR e IOL (ayer), para que los tres midan lo mismo.</param>
        public static BrokerActivityData FromTastytrade(IReadOnlyList<AccountTransactionModel> transactions,
            IReadOnlyList<(DateTime Time, decimal Close)>? netLiq, DateOnly from, DateOnly? to = null)
        {
            var last = to?.ToString("yyyy-MM-dd", CultureInfo.InvariantCulture);
            var warnings = new List<string>();
            var ops = new List<OperationView>();
            var gaps = new List<ReturnGap>();
            foreach (var t in transactions)
            {
                var kind = TastytradeKind(t);
                var amount = Signed(t.NetValue ?? t.Value, t.NetValueEffect ?? t.ValueEffect);
                var fees = (t.Commission ?? 0m) + (t.ClearingFees ?? 0m) + (t.RegulatoryFees ?? 0m) + (t.ProprietaryIndexOptionFees ?? 0m);
                ops.Add(new OperationView
                {
                    Broker = BrokersService.Tastytrade,
                    Id = t.Id.ToString(CultureInfo.InvariantCulture),
                    OrderId = t.OrderId?.ToString(CultureInfo.InvariantCulture),
                    Kind = kind,
                    At = t.ExecutedAt?.ToUniversalTime(),
                    Date = t.ExecutedAt is { } at ? EtDate(at) : t.TransactionDate ?? "",
                    Symbol = t.Symbol,
                    Underlying = t.UnderlyingSymbol,
                    Description = t.Description,
                    Side = Side(t.Action),
                    Quantity = t.Quantity,
                    Price = t.Price,
                    Amount = amount,
                    Currency = string.IsNullOrEmpty(t.Currency) ? "USD" : t.Currency,
                    AmountUsd = string.IsNullOrEmpty(t.Currency) || t.Currency == "USD" ? amount : null,
                    Fees = fees == 0m ? null : fees,
                });
                if (kind == OperationKinds.Transfer && amount == 0m && ops[^1].Date != "")
                    gaps.Add(new ReturnGap(ops[^1].Date, $"Tastytrade: la transferencia del {ops[^1].Date} no informa su valor."));
                if (kind == OperationKinds.Transfer && amount == 0m)
                    warnings.Add($"Tastytrade: la transferencia {t.Id} ({t.Description}) no informa su valor; el rendimiento puede no descontarla.");
            }

            var series = new List<ValuePointView>();
            if (netLiq != null)
                // Mismo día que usa Inicio para estos cierres (WS-0036): la fecha del punto.
                foreach (var g in netLiq.GroupBy(p => p.Time.ToString("yyyy-MM-dd", CultureInfo.InvariantCulture))
                             .Where(g => last == null || string.CompareOrdinal(g.Key, last) <= 0).OrderBy(g => g.Key, StringComparer.Ordinal))
                    series.Add(new ValuePointView { Date = g.Key, ValueUsd = g.Last().Close });
            else warnings.Add("Tastytrade: sin historia del valor de la cuenta.");
            AddFlows(series, ops);
            return new BrokerActivityData(InRange(ops, from).Where(o => last == null || string.CompareOrdinal(o.Date, last) <= 0).ToList(), series, warnings) { Gaps = gaps };
        }

        private static string TastytradeKind(AccountTransactionModel t)
        {
            var type = t.TransactionType ?? "";
            var sub = t.TransactionSubType ?? "";
            if (type == "Trade") return OperationKinds.Trade;
            if (type == "Receive Deliver")
                return sub is "ACAT" or "Transfer" ? OperationKinds.Transfer
                    : sub is "Dividend" ? OperationKinds.Dividend : OperationKinds.Trade;   // vencimiento, asignación, ejercicio
            return sub switch
            {
                "Deposit" => OperationKinds.Deposit,
                "Withdrawal" => OperationKinds.Withdrawal,
                "Transfer" or "ACAT" => OperationKinds.Transfer,
                "Credit Interest" or "Debit Interest" => OperationKinds.Interest,
                "Dividend" => OperationKinds.Dividend,
                "Balance Adjustment" or "Fee" => OperationKinds.Fee,
                "Withholding" or "Foreign Tax" => OperationKinds.Tax,
                _ => OperationKinds.Other,
            };
        }

        private static decimal Signed(decimal? value, string? effect) => (value ?? 0m) * (effect switch
        {
            "Credit" => 1m,
            "Debit" => -1m,
            _ => 0m,
        });

        private static string? Side(string? action) =>
            action == null ? null : action.StartsWith("Buy", StringComparison.OrdinalIgnoreCase) ? "buy"
                : action.StartsWith("Sell", StringComparison.OrdinalIgnoreCase) ? "sell" : null;

        // ── IBKR ──────────────────────────────────────────────────────────────────────────────────────────────

        /// <summary>Un statement del Flex con rango. IBKR informa todo en moneda base (USD para las cuentas que hay hoy).</summary>
        public static BrokerActivityData FromIbkr(IbkrStatement s, DateOnly from)
        {
            var warnings = new List<string>();
            var baseUsd = s.BaseCurrency is null or "USD";
            if (!baseUsd) warnings.Add($"IBKR: la moneda base es {s.BaseCurrency}; los importes en USD no se calculan.");
            decimal? Usd(decimal amount, decimal? fx, string? currency) =>
                !baseUsd ? null : currency is null or "USD" ? amount : fx is { } r ? amount * r : null;

            var ops = new List<OperationView>();
            if (!s.Sections.ContainsKey("Trades")) warnings.Add("IBKR: la consulta Flex no trae Trades; no hay compras ni ventas.");
            else if (s.Trades.Any(t => t.TransactionId == null && t.TradeId == null))
                warnings.Add("IBKR: la consulta Flex trae Trades sin ids; marcá «Select All» en Trades.");
            foreach (var t in s.Trades)
            {
                var amount = t.NetCash ?? (t.Proceeds ?? 0m) + (t.Commission ?? 0m);
                ops.Add(new OperationView
                {
                    Broker = BrokersService.Ibkr,
                    Id = t.TransactionId ?? t.TradeId ?? $"{t.TradeDate}:{t.Symbol}:{t.Quantity}",
                    OrderId = t.OrderId,
                    Kind = OperationKinds.Trade,
                    At = t.DateTime,
                    Date = t.DateTime is { } at ? EtDate(at) : t.TradeDate ?? "",
                    Symbol = t.Symbol,
                    Underlying = t.UnderlyingSymbol ?? t.Symbol,
                    Description = t.Description,
                    Side = t.BuySell?.StartsWith("BUY", StringComparison.OrdinalIgnoreCase) == true ? "buy"
                        : t.BuySell?.StartsWith("SELL", StringComparison.OrdinalIgnoreCase) == true ? "sell" : null,
                    Quantity = t.Quantity,
                    Price = t.Price,
                    Amount = amount,
                    Currency = t.Currency ?? s.BaseCurrency ?? "USD",
                    AmountUsd = Usd(amount, t.FxRateToBase, t.Currency),
                    Fees = t.Commission is { } c && c != 0m ? -c : null,
                });
            }
            if (!s.Sections.ContainsKey("CashTransactions")) warnings.Add("IBKR: la consulta Flex no trae Cash Transactions; faltan depósitos, retiros y dividendos.");
            foreach (var c in s.CashTransactions)
            {
                var amount = c.Amount ?? 0m;
                ops.Add(new OperationView
                {
                    Broker = BrokersService.Ibkr,
                    Id = c.TransactionId ?? $"{c.Date}:{c.Type}:{c.Amount}",
                    Kind = IbkrCashKind(c.Type, amount),
                    At = c.DateTime,
                    Date = c.DateTime is { } at ? IbkrDay(at) : c.Date ?? "",
                    Symbol = c.Symbol,
                    Underlying = c.Symbol,
                    Description = c.Description,
                    Amount = amount,
                    Currency = c.Currency ?? s.BaseCurrency ?? "USD",
                    AmountUsd = Usd(amount, c.FxRateToBase, c.Currency),
                });
            }
            var gaps = new List<ReturnGap>();
            foreach (var t in s.Transfers)
            {
                var amount = Math.Abs(t.AmountInBase ?? 0m) * (string.Equals(t.Direction, "OUT", StringComparison.OrdinalIgnoreCase) ? -1m : 1m);
                ops.Add(new OperationView
                {
                    Broker = BrokersService.Ibkr,
                    Id = t.TransactionId ?? $"{t.Date}:{t.Symbol}:{t.Quantity}",
                    Kind = OperationKinds.Transfer,
                    At = t.DateTime,
                    Date = t.DateTime is { } at ? IbkrDay(at) : t.Date ?? "",
                    Symbol = t.Symbol,
                    Underlying = t.Symbol,
                    Description = t.Description ?? t.Type,
                    Quantity = t.Quantity,
                    Amount = amount,
                    Currency = s.BaseCurrency ?? "USD",
                    AmountUsd = baseUsd ? amount : null,
                });
                if (t.AmountInBase is not null) continue;
                gaps.Add(new ReturnGap(ops[^1].Date == "" ? null : ops[^1].Date, $"IBKR: la transferencia del {ops[^1].Date} no informa su valor."));
                warnings.Add($"IBKR: la transferencia del {ops[^1].Date} ({t.Symbol ?? t.Type}) no informa su valor.");
            }
            foreach (var a in s.CorporateActions)
                ops.Add(new OperationView
                {
                    Broker = BrokersService.Ibkr,
                    Id = a.TransactionId ?? $"{a.Date}:{a.Symbol}:{a.Type}",
                    Kind = OperationKinds.CorporateAction,
                    At = a.DateTime,
                    Date = a.DateTime is { } at ? IbkrDay(at) : a.Date ?? "",
                    Symbol = a.Symbol,
                    Underlying = a.Symbol,
                    Description = a.Description ?? a.Type,
                    Quantity = a.Quantity,
                    Amount = a.Proceeds ?? 0m,
                    Currency = a.Currency ?? s.BaseCurrency ?? "USD",
                });

            if (!s.Sections.ContainsKey("CashTransactions"))
                gaps.Add(new ReturnGap(null, "IBKR: la consulta Flex no trae Cash Transactions; sin depósitos ni retiros no hay rendimiento."));
            var series = baseUsd
                ? s.NavHistory.Select(p => new ValuePointView { Date = p.Date, ValueUsd = p.Total }).ToList()
                : new List<ValuePointView>();
            if (series.Count == 0 && baseUsd) warnings.Add("IBKR: la consulta Flex no trae el NAV diario (Equity Summary).");
            AddFlows(series, ops);

            ActivityCheckView? check = null;
            if (s.ChangeInNav?.Twr is { } brokerTwr && series.Count > 1 && Twr(series) is { } ours)
            {
                check = new ActivityCheckView
                {
                    From = series[0].Date, To = series[^1].Date, BrokerTwrPct = Math.Round(brokerTwr, 2), TwrPct = Math.Round(ours, 2),
                    Ok = Math.Abs(ours - brokerTwr) <= 0.05m,
                };
                if (!check.Ok) warnings.Add($"IBKR: nuestro rendimiento del período ({check.TwrPct:0.00} %) no da el de IBKR ({check.BrokerTwrPct:0.00} %); revisar depósitos y transferencias.");
            }
            // Sin la sección no se sabe si hubo transferencias. Si nuestro rendimiento da lo mismo que el de IBKR, no falta ninguna.
            if (!s.Sections.ContainsKey("Transfers"))
            {
                warnings.Add("IBKR: la consulta Flex no trae Transfers; una transferencia no se vería.");
                if (check is not { Ok: true }) gaps.Add(new ReturnGap(null, "IBKR: la consulta Flex no trae Transfers; una transferencia se contaría como ganancia."));
            }
            return new BrokerActivityData(InRange(ops, from), series, warnings, check) { Gaps = gaps };
        }

        private static string IbkrCashKind(string? type, decimal amount)
        {
            var t = type ?? "";
            if (t.StartsWith("Deposits", StringComparison.OrdinalIgnoreCase)) return amount >= 0 ? OperationKinds.Deposit : OperationKinds.Withdrawal;
            if (t.Contains("Dividend", StringComparison.OrdinalIgnoreCase)) return OperationKinds.Dividend;
            if (t.Contains("Withholding", StringComparison.OrdinalIgnoreCase)) return OperationKinds.Tax;
            if (t.Contains("Interest", StringComparison.OrdinalIgnoreCase)) return OperationKinds.Interest;
            if (t.Contains("Fee", StringComparison.OrdinalIgnoreCase) || t.Contains("Commission", StringComparison.OrdinalIgnoreCase)) return OperationKinds.Fee;
            return OperationKinds.Other;
        }

        /// <summary>IBKR da fechas sin hora como medianoche de NY: el día es el que informa.</summary>
        private static string IbkrDay(DateTime utc) => EtDate(utc);

        // ── IOL ───────────────────────────────────────────────────────────────────────────────────────────────

        /// <param name="histories">Historia de cada cuenta (AR y US) que respondió.</param>
        /// <param name="mep">MEP de hoy, para pasar a dólares los movimientos en pesos de días sin historia.</param>
        public static BrokerActivityData FromIol(IReadOnlyList<IolOperation> operations, IReadOnlyList<IolActivity> activities,
            IReadOnlyList<IolPortfolioHistory> histories, decimal? mep, DateOnly from)
        {
            var warnings = new List<string>();
            // MEP de cada día de la historia de IOL (el mismo con el que IOL valúa la cuenta en dólares).
            var mepByDay = histories.SelectMany(h => h.History)
                .Where(d => d.Date != null && d.ExchangeRate?.Mep is > 0)
                .GroupBy(d => d.Date!).ToDictionary(g => g.Key, g => g.First().ExchangeRate!.Mep!.Value);
            decimal? ToUsd(decimal amount, string currency, string date) =>
                currency == "USD" ? amount : mepByDay.TryGetValue(date, out var r) ? amount / r : mep is > 0 ? amount / mep.Value : null;

            // Los movimientos no traen el activo: el de un dividendo, renta o amortización sale de su operación, que tiene el
            // mismo número (`order_id` = `id` del movimiento, visto con datos reales el 15/12) o el mismo ticket.
            var symbolOf = new Dictionary<string, string>();
            foreach (var o in operations.Where(o => !string.IsNullOrEmpty(o.Symbol)))
            {
                if (!string.IsNullOrEmpty(o.OrderId)) symbolOf.TryAdd("o:" + o.OrderId, o.Symbol!);
                if (!string.IsNullOrEmpty(o.TicketId) && o.TicketId != "0") symbolOf.TryAdd("t:" + o.TicketId, o.Symbol!);
            }

            var ops = new List<OperationView>();
            foreach (var o in operations.Where(o => IsDone(o.Status)))
            {
                var kind = IolOperationKind(o.Type);
                if (kind == null) continue;   // dividendos, rentas y amortizaciones salen de los movimientos, con su importe
                var currency = IolCurrency(o.Currency);
                var at = IolTime(o.ExecutionDate ?? o.OrderDate);
                var raw = o.ExecutionDate ?? o.OrderDate;
                var date = raw != null ? ArDate(raw) : "";
                var side = kind == OperationKinds.Trade && IsSell(o.Type) ? "sell" : "buy";
                var gross = o.Executed?.Amount ?? 0m;
                var amount = side == "sell" ? gross : -gross;
                ops.Add(new OperationView
                {
                    Broker = BrokersService.Iol,
                    Id = o.OrderId ?? o.TicketId ?? "",
                    OrderId = o.OrderId,
                    Kind = kind,
                    At = at,
                    Date = date,
                    Symbol = o.Symbol,
                    Underlying = o.Symbol,
                    Description = o.Description is { Length: > 0 } d ? $"{o.Type}: {d}" : o.Type,
                    Side = side,
                    Quantity = o.Executed?.Qty,
                    Price = o.Executed?.Price,
                    Amount = amount,
                    Currency = currency,
                    AmountUsd = ToUsd(amount, currency, date),
                });
            }
            foreach (var a in activities.Where(a => !string.Equals(a.Status, "cancelled", StringComparison.OrdinalIgnoreCase)))
            {
                var kind = IolActivityKind(a.ActivityType);
                if (kind == null) continue;   // patas de caja de compras, ventas y fondos: la operación ya está arriba
                var currency = IolCurrency(a.Currency);
                var date = a.TradeDate != null ? ArDate(a.TradeDate) : "";
                var amount = a.NetAmount ?? 0m;
                var symbol = symbolOf.GetValueOrDefault("o:" + a.Id)
                    ?? (string.IsNullOrEmpty(a.TicketId) || a.TicketId == "0" ? null : symbolOf.GetValueOrDefault("t:" + a.TicketId));
                ops.Add(new OperationView
                {
                    Broker = BrokersService.Iol,
                    // El id se repite cuando un movimiento liquida en las dos monedas: id + moneda.
                    Id = $"{a.Id}:{currency}",
                    Kind = kind,
                    At = IolTime(a.TradeDate),
                    Date = date,
                    Symbol = symbol,
                    Underlying = symbol,
                    Description = IolActivityName(a.ActivityType),
                    Amount = amount,
                    Currency = currency,
                    AmountUsd = ToUsd(amount, currency, date),
                });
            }

            // Serie: AR + US por día, en dólares MEP como los valúa IOL; flujos del día con el MEP del día.
            var series = new SortedDictionary<string, ValuePointView>(StringComparer.Ordinal);
            var gaps = new List<ReturnGap>();
            // Días sin foto de una cuenta con plata: la suma de ese día estaría incompleta (una cuenta en cero no cambia nada).
            var missing = histories.Where(h => h.History.Any(d => d.Equity?.UsdMep is { } v && v != 0m))
                .SelectMany(h => h.MissingDates).ToHashSet();
            foreach (var h in histories)
            {
                if (h.Status == "partial" && h.History.Count > 0)
                    warnings.Add($"IOL: a la historia de la cuenta {h.Account} le faltan {h.MissingDates.Count} días.");
                if (h.Status == "partial" && h.History.Count == 0)
                {
                    warnings.Add($"IOL: la historia de la cuenta {h.Account} llegó vacía.");
                    gaps.Add(new ReturnGap(null, $"IOL: falta la historia de la cuenta {h.Account}; el rendimiento sería de una parte."));
                }
                foreach (var d in h.History.Where(d => d.Date != null && d.Equity?.UsdMep != null))
                {
                    // IOL no dice qué parte de la cuenta está en pesos: el efecto del MEP no se puede separar.
                    if (!series.TryGetValue(d.Date!, out var p)) series[d.Date!] = p = new ValuePointView { Date = d.Date!, ArsValue = null };
                    p.ValueUsd += d.Equity!.UsdMep!.Value;
                    var rate = d.ExchangeRate?.Mep is > 0 ? d.ExchangeRate.Mep!.Value : (decimal?)null;
                    var dep = d.CashFlow?.Deposits;
                    var wd = d.CashFlow?.Withdrawals;
                    p.FlowUsd += (dep?.Usd ?? 0m) - (wd?.Usd ?? 0m);
                    var ars = (dep?.Ars ?? 0m) - (wd?.Ars ?? 0m);
                    if (ars != 0m)
                    {
                        if (rate is { } r) p.FlowUsd += ars / r;
                        else
                        {
                            warnings.Add($"IOL: el {d.Date} hubo un movimiento en pesos sin MEP del día; no se pudo descontar.");
                            gaps.Add(new ReturnGap(d.Date, $"IOL: falta el MEP del {d.Date} para un movimiento en pesos."));
                        }
                    }
                }
            }
            foreach (var date in missing.OrderBy(d => d, StringComparer.Ordinal))
            {
                var lost = series.TryGetValue(date, out var p) && p.FlowUsd != 0m || ops.Any(o => o.Date == date && OperationKinds.IsFlow(o.Kind));
                if (lost) gaps.Add(new ReturnGap(date, $"IOL: falta la foto del {date} y ese día hubo movimientos."));
                series.Remove(date);
            }
            // Cuentas vacías (US sin fondos): todos los días en 0 no suman nada; si todo es 0, no hay serie.
            var list = series.Values.ToList();
            if (list.All(p => p.ValueUsd == 0m)) list.Clear();
            if (list.Count == 0) warnings.Add("IOL: sin historia del valor de la cuenta.");
            return new BrokerActivityData(InRange(ops, from), list, warnings) { Gaps = gaps };
        }

        private static bool IsDone(string? status) =>
            status == null || status.Equals("completed", StringComparison.OrdinalIgnoreCase) || status.Equals("finished", StringComparison.OrdinalIgnoreCase);

        private static string? IolOperationKind(string? type)
        {
            var t = (type ?? "").ToLowerInvariant();
            if (t.StartsWith("compra") || t.StartsWith("venta") || t.Contains("suscrip") || t.Contains("rescate")) return OperationKinds.Trade;
            if (t.Contains("cauci")) return OperationKinds.Trade;
            return null;
        }

        private static bool IsSell(string? type)
        {
            var t = (type ?? "").ToLowerInvariant();
            return t.StartsWith("venta") || t.Contains("rescate");
        }

        private static string? IolActivityKind(string? type) => (type ?? "").ToLowerInvariant() switch
        {
            "deposit" => OperationKinds.Deposit,
            "withdrawal" or "extraction" => OperationKinds.Withdrawal,
            "dividend payment" => OperationKinds.Dividend,
            "rent payment" or "credit" => OperationKinds.Interest,
            "amortization payment" => OperationKinds.Amortization,
            "debit" => OperationKinds.Fee,
            "currency buy" or "currency sell" or "currency purchase" or "currency sale" => OperationKinds.Fx,
            _ => null,
        };

        private static string? IolActivityName(string? type) => (type ?? "").ToLowerInvariant() switch
        {
            "deposit" => "Depósito",
            "withdrawal" or "extraction" => "Retiro",
            "dividend payment" => "Pago de dividendos",
            "rent payment" => "Pago de renta",
            "amortization payment" => "Pago de amortización",
            "credit" => "Crédito",
            "debit" => "Débito",
            "currency buy" or "currency purchase" => "Compra de moneda",
            "currency sell" or "currency sale" => "Venta de moneda",
            _ => type,
        };

        private static string IolCurrency(string? c) => c is null ? "ARS" : c.Contains('$') && c.StartsWith("US", StringComparison.OrdinalIgnoreCase) || c == "USD" ? "USD" : "ARS";

        private static readonly Lazy<TimeZoneInfo> BuenosAires = new(() =>
        {
            try { return TimeZoneInfo.FindSystemTimeZoneById("America/Argentina/Buenos_Aires"); }
            catch (TimeZoneNotFoundException) { return TimeZoneInfo.FindSystemTimeZoneById("Argentina Standard Time"); }
        });

        /// <summary>IOL da hora de Buenos Aires sin zona («2026-11-27T12:58:09»); se devuelve en UTC.</summary>
        private static DateTime? IolTime(string? raw) =>
            raw != null && DateTime.TryParse(raw, CultureInfo.InvariantCulture, DateTimeStyles.None, out var d)
                ? TimeZoneInfo.ConvertTimeToUtc(DateTime.SpecifyKind(d, DateTimeKind.Unspecified), BuenosAires.Value) : null;

        /// <summary>El día tal como lo informa IOL (hora de Buenos Aires), que es el día de su historia.</summary>
        private static string ArDate(string raw) => raw.Length >= 10 ? raw[..10] : raw;

        // ── comunes ───────────────────────────────────────────────────────────────────────────────────────────

        /// <summary>Suma a cada punto de la serie los depósitos, retiros y transferencias en USD de ese día.</summary>
        private static void AddFlows(List<ValuePointView> series, IEnumerable<OperationView> ops)
        {
            if (series.Count == 0) return;
            var byDate = series.ToDictionary(p => p.Date);
            foreach (var o in ops.Where(o => OperationKinds.IsFlow(o.Kind) && o.AmountUsd != null))
            {
                // Un flujo en un día sin cierre (fin de semana) cuenta en el próximo cierre.
                var target = series.FirstOrDefault(p => string.CompareOrdinal(p.Date, o.Date) >= 0);
                if (target != null) target.FlowUsd += o.AmountUsd!.Value;
            }
        }

        private static List<OperationView> InRange(List<OperationView> ops, DateOnly from)
        {
            var key = from.ToString("yyyy-MM-dd", CultureInfo.InvariantCulture);
            return ops.Where(o => string.CompareOrdinal(o.Date, key) >= 0).ToList();
        }

        public static string EtDate(DateTime utc) =>
            CascadeUtils.TodayEt(new DateTimeOffset(DateTime.SpecifyKind(utc.Kind == DateTimeKind.Local ? utc.ToUniversalTime() : utc, DateTimeKind.Utc)))
                .ToString("yyyy-MM-dd", CultureInfo.InvariantCulture);

        private static decimal R(decimal v) => Math.Round(v, 2);
    }
}
