using DataFeed.Application.Data.Tastytrade.AccountBalances;
using DataFeed.Application.Data.Tastytrade.AccountPositions;
using Newtonsoft.Json;

namespace DataFeed.Application.App.Brokers
{
    /// <summary>Cotización usada para pasar pesos a dólares (MEP, venta).</summary>
    public sealed class FxView
    {
        public string Pair { get; set; } = "ARS/USD";
        public string Name { get; set; } = "MEP";
        public string Casa { get; set; } = "bolsa";
        public decimal Rate { get; set; }

        [JsonProperty(NullValueHandling = NullValueHandling.Ignore)]
        public string? AsOf { get; set; }

        public string Source { get; set; } = "dolarapi";
    }

    /// <summary>Un broker en la cartera consolidada. Status: ok | partial | error | missing | invalid | excluded | soon.</summary>
    public sealed class BrokerSliceView
    {
        public string Id { get; set; } = "";
        public string Name { get; set; } = "";
        public string Status { get; set; } = "";

        [JsonProperty(NullValueHandling = NullValueHandling.Ignore)]
        public string? Message { get; set; }

        [JsonProperty(NullValueHandling = NullValueHandling.Ignore)]
        public string? Source { get; set; }

        [JsonProperty(NullValueHandling = NullValueHandling.Ignore)]
        public DateTime? AsOf { get; set; }

        [JsonProperty(NullValueHandling = NullValueHandling.Ignore)]
        public string? ReportDate { get; set; }

        /// <summary>Dato de cierre (no en vivo).</summary>
        public bool IsClose { get; set; }

        [JsonProperty(NullValueHandling = NullValueHandling.Ignore)]
        public decimal? TotalUsd { get; set; }

        /// <summary>Total que informa el propio broker, en USD (net liq de Tastytrade, NAV de IBKR, valor de mercado de IOL). WS-0130.</summary>
        [JsonProperty(NullValueHandling = NullValueHandling.Ignore)]
        public decimal? BrokerTotalUsd { get; set; }

        /// <summary>Cierre contra el broker: ok (coincide) | diff (no coincide) | none (el broker no informa total). Null si no hay datos.</summary>
        [JsonProperty(NullValueHandling = NullValueHandling.Ignore)]
        public string? Check { get; set; }

        /// <summary>TotalUsd − BrokerTotalUsd.</summary>
        [JsonProperty(NullValueHandling = NullValueHandling.Ignore)]
        public decimal? CheckDiffUsd { get; set; }

        public List<string> Warnings { get; set; } = new();
    }

    public sealed class ConsolidatedPositionView
    {
        public string Broker { get; set; } = "";

        [JsonProperty(NullValueHandling = NullValueHandling.Ignore)] public string? Account { get; set; }
        public string Symbol { get; set; } = "";
        [JsonProperty(NullValueHandling = NullValueHandling.Ignore)] public string? Description { get; set; }
        [JsonProperty(NullValueHandling = NullValueHandling.Ignore)] public string? Type { get; set; }
        [JsonProperty(NullValueHandling = NullValueHandling.Ignore)] public decimal? Quantity { get; set; }
        [JsonProperty(NullValueHandling = NullValueHandling.Ignore)] public decimal? AverageCost { get; set; }
        [JsonProperty(NullValueHandling = NullValueHandling.Ignore)] public decimal? LastPrice { get; set; }
        [JsonProperty(NullValueHandling = NullValueHandling.Ignore)] public decimal? MarketValue { get; set; }
        [JsonProperty(NullValueHandling = NullValueHandling.Ignore)] public string? Currency { get; set; }
        [JsonProperty(NullValueHandling = NullValueHandling.Ignore)] public decimal? MarketValueUsd { get; set; }
        [JsonProperty(NullValueHandling = NullValueHandling.Ignore)] public decimal? Pnl { get; set; }
        [JsonProperty(NullValueHandling = NullValueHandling.Ignore)] public decimal? PnlUsd { get; set; }

        // Sólo en opciones (WS-0120): con el subyacente, el multiplicador y el OCC se pide el delta a GaleCore.
        /// <summary>Subyacente de la opción (ej. SPY).</summary>
        [JsonProperty(NullValueHandling = NullValueHandling.Ignore)] public string? Underlying { get; set; }
        [JsonProperty(NullValueHandling = NullValueHandling.Ignore)] public decimal? Multiplier { get; set; }
        /// <summary>Símbolo OCC de 21 caracteres (6+6+1+8) de la opción.</summary>
        [JsonProperty(NullValueHandling = NullValueHandling.Ignore)] public string? OptionSymbol { get; set; }
    }

    public sealed class ConsolidatedCashView
    {
        public string Broker { get; set; } = "";

        [JsonProperty(NullValueHandling = NullValueHandling.Ignore)] public string? Account { get; set; }
        public string Currency { get; set; } = "";
        [JsonProperty(NullValueHandling = NullValueHandling.Ignore)] public decimal? Amount { get; set; }
        [JsonProperty(NullValueHandling = NullValueHandling.Ignore)] public decimal? AmountUsd { get; set; }
    }

    /// <summary>Respuesta de <c>GET /Data/Portfolio/Consolidated</c> (WS-0108): la cartera de todos los brokers en dólares.</summary>
    public sealed class ConsolidatedPortfolioResponse
    {
        public DateTime AsOf { get; set; }
        public string BaseCurrency { get; set; } = "USD";

        [JsonProperty(NullValueHandling = NullValueHandling.Ignore)]
        public FxView? Fx { get; set; }

        [JsonProperty(NullValueHandling = NullValueHandling.Ignore)]
        public decimal? TotalUsd { get; set; }

        public List<BrokerSliceView> Brokers { get; set; } = new();
        public List<ConsolidatedPositionView> Positions { get; set; } = new();
        public List<ConsolidatedCashView> Cash { get; set; } = new();
        public List<string> Notes { get; set; } = new();
    }

    /// <summary>Lo que aporta un broker: su slice más sus posiciones y saldos ya en el modelo único.</summary>
    public sealed record SliceData(BrokerSliceView Slice, List<ConsolidatedPositionView> Positions, List<ConsolidatedCashView> Cash);

    /// <summary>Arma la cartera consolidada a partir de lo que devolvió cada broker. Pura, para probarla sin red.</summary>
    public static class PortfolioConsolidator
    {
        // ── conversión ────────────────────────────────────────────────────────────────────────────────────────

        /// <summary>
        /// Pasa un monto a dólares: USD (y MEP/CCL de IOL, que son dólares) igual; ARS con la venta del MEP; otra moneda con
        /// <paramref name="fxRateToBase"/> si la base es USD. Null si no se puede convertir. Redondea a 2 decimales.
        /// </summary>
        public static decimal? ToUsd(decimal? amount, string? currency, FxView? fx, decimal? fxRateToBase, string? baseCurrency)
        {
            if (amount == null || string.IsNullOrWhiteSpace(currency)) return null;
            var cur = currency.Trim().ToUpperInvariant();
            if (cur is "USD" or "MEP" or "CCL") return Math.Round(amount.Value, 2);
            if (cur == "ARS") return fx is { Rate: > 0 } ? Math.Round(amount.Value / fx.Rate, 2) : null;
            if (fxRateToBase is { } rate && string.Equals(baseCurrency, "USD", StringComparison.OrdinalIgnoreCase))
                return Math.Round(amount.Value * rate, 2);
            return null;
        }

        // ── por broker ────────────────────────────────────────────────────────────────────────────────────────

        /// <param name="asOf">Hora de la consulta: es dato en vivo. El updated-at del saldo marca su último cambio (una cuenta
        /// sin movimientos lo tiene viejo) y se leía como dato atrasado.</param>
        public static SliceData FromTastytrade(BrokerView broker, AccountBalancesResponse balances, AccountPositionsResponse positions, FxView? fx, DateTime asOf)
        {
            var slice = NewSlice(broker, "Tastytrade");
            slice.AsOf = DateTime.SpecifyKind(asOf, DateTimeKind.Utc);
            var rows = new List<(ConsolidatedPositionView View, decimal? Rate)>();
            foreach (var p in positions.Positions ?? new List<AccountPositionDto>())
            {
                var sign = string.Equals(p.QuantityDirection, "Short", StringComparison.OrdinalIgnoreCase) ? -1m : 1m;
                var isOption = (p.InstrumentType ?? "").Contains("Option", StringComparison.OrdinalIgnoreCase);
                rows.Add((new ConsolidatedPositionView
                {
                    Underlying = isOption ? p.UnderlyingSymbol : null,
                    Multiplier = isOption ? p.Multiplier : null,
                    OptionSymbol = isOption && p.Symbol?.Length == 21 ? p.Symbol : null,
                    Broker = broker.Id,
                    Account = p.AccountNumber,
                    Symbol = p.Symbol,
                    Type = p.InstrumentType,
                    Quantity = p.Quantity,
                    AverageCost = p.AverageOpenPrice,
                    LastPrice = p.ClosePrice,
                    MarketValue = p.Quantity * p.ClosePrice * p.Multiplier * sign,
                    Currency = "USD",
                    Pnl = (p.ClosePrice - p.AverageOpenPrice) * p.Quantity * p.Multiplier * sign,
                }, null));
            }
            var cash = new List<(ConsolidatedCashView View, decimal? Rate)>
            {
                (new ConsolidatedCashView { Broker = broker.Id, Account = balances.AccountNumber, Currency = "USD", Amount = balances.CashBalance }, null),
            };
            var data = Finish(slice, rows, cash, fx, "USD");
            SetCheck(slice, Math.Round(balances.NetLiquidatingValue, 2));
            return data;
        }

        public static SliceData FromIol(BrokerView broker, IolPortfolioResponse portfolio, FxView? fx)
        {
            var slice = NewSlice(broker, portfolio.Source);
            slice.AsOf = portfolio.AsOf;
            slice.Warnings.AddRange(portfolio.Warnings);
            var rows = portfolio.Positions.Select(p => (new ConsolidatedPositionView
            {
                Broker = broker.Id,
                Account = p.Account,
                Symbol = p.Symbol,
                Description = p.Description,
                Type = p.Type,
                Quantity = p.Quantity,
                AverageCost = p.AverageCost,
                LastPrice = p.LastPrice,
                MarketValue = p.MarketValue,
                Currency = p.Currency,
                Pnl = p.Pnl,
            }, (decimal?)null)).ToList();
            var cash = portfolio.Balances.Select(b => (new ConsolidatedCashView
            {
                Broker = broker.Id,
                Account = b.Account,
                Currency = b.Currency,
                Amount = b.Total,
            }, (decimal?)null)).ToList();
            var data = Finish(slice, rows, cash, fx, "USD");
            // IOL informa el valor de mercado de las posiciones por cuenta; el efectivo es el mismo dato que ya sumamos.
            // Sirve para ver si el valor que armamos posición por posición (con la escala de bonos y letras) cierra con el suyo.
            decimal? reported = null;
            if (portfolio.MarketValueTotals.Count > 0 || portfolio.Positions.Count == 0)
            {
                var parts = portfolio.MarketValueTotals.Select(t => ToUsd(t.Total, t.Currency, fx, null, "USD"))
                    .Concat(portfolio.Balances.Select(b => ToUsd(b.Total, b.Currency, fx, null, "USD"))).ToList();
                if (parts.All(v => v != null)) reported = parts.Sum(v => v!.Value);
            }
            SetCheck(slice, reported);
            return data;
        }

        public static SliceData FromIbkr(BrokerView broker, IbkrPortfolioResponse portfolio, FxView? fx)
        {
            var slice = NewSlice(broker, portfolio.Source);
            slice.AsOf = portfolio.AsOf;
            slice.ReportDate = portfolio.ReportDate;
            slice.IsClose = true;
            var baseCurrency = portfolio.Nav.Select(n => n.Currency).FirstOrDefault(c => !string.IsNullOrEmpty(c)) ?? "USD";
            var rows = portfolio.Positions.Select(p => (new ConsolidatedPositionView
            {
                Broker = broker.Id,
                Account = p.Account,
                Symbol = p.Symbol,
                Description = p.Description,
                Type = p.Type,
                Quantity = p.Quantity,
                AverageCost = p.AverageCost,
                LastPrice = p.LastPrice,
                MarketValue = p.MarketValue,
                Currency = p.Currency,
                Pnl = p.Pnl,
                Underlying = IbkrIsOption(p) ? p.Underlying : null,
                Multiplier = IbkrIsOption(p) ? p.Multiplier : null,
                OptionSymbol = IbkrIsOption(p) ? IbkrOccSymbol(p) : null,
            }, p.FxRateToBase)).ToList();
            var cash = portfolio.Balances.Select(b => (new ConsolidatedCashView
            {
                Broker = broker.Id,
                Account = b.Account,
                Currency = b.Currency,
                Amount = b.Total,
            }, (decimal?)null)).ToList();
            var data = Finish(slice, rows, cash, fx, baseCurrency);
            var nav = portfolio.Nav.Select(n => ToUsd(n.Total, n.Currency, fx, null, baseCurrency)).ToList();
            SetCheck(slice, nav.Count > 0 && nav.All(v => v != null) ? nav.Sum(v => v!.Value) : null);
            // El aviso de cierre es informativo: no vuelve «partial» al broker.
            if (!string.IsNullOrEmpty(portfolio.ReportDate)) slice.Warnings.Add($"Dato del cierre del {portfolio.ReportDate}.");
            return data;
        }

        private static bool IbkrIsOption(IbkrPositionView p) =>
            string.Equals(p.Type, "OPT", StringComparison.OrdinalIgnoreCase) || !string.IsNullOrEmpty(p.PutCall);

        /// <summary>
        /// OCC de 21 caracteres de una opción de IBKR. Primero se intenta con su símbolo («SPXW 261026P06800000»), que trae la
        /// raíz exacta; si no, se arma con subyacente, vencimiento, put/call y strike. Null si falta algún dato o la raíz pasa de 6.
        /// </summary>
        public static string? IbkrOccSymbol(IbkrPositionView p)
        {
            var parts = (p.Symbol ?? "").Split(' ', StringSplitOptions.RemoveEmptyEntries);
            if (parts.Length == 2 && parts[0].Length <= 6 && parts[1].Length == 15 && (parts[1][6] is 'C' or 'P'))
                return parts[0].PadRight(6) + parts[1];
            var root = p.Underlying?.Trim();
            var right = p.PutCall?.Trim().ToUpperInvariant();
            if (string.IsNullOrEmpty(root) || root.Length > 6 || right is not ("C" or "P") || p.Strike is not { } strike
                || !DateTime.TryParseExact(p.Expiry, "yyyy-MM-dd", System.Globalization.CultureInfo.InvariantCulture,
                    System.Globalization.DateTimeStyles.None, out var expiry))
                return null;
            var thousandths = (long)Math.Round(strike * 1000m);
            return root.PadRight(6) + expiry.ToString("yyMMdd", System.Globalization.CultureInfo.InvariantCulture) + right
                + thousandths.ToString("D8", System.Globalization.CultureInfo.InvariantCulture);
        }

        /// <summary>Diferencia que se tolera al cerrar contra el broker: USD 1 o 0,1 % de su total, lo que sea mayor.</summary>
        public static decimal CheckTolerance(decimal brokerTotalUsd) => Math.Max(1m, Math.Abs(brokerTotalUsd) * 0.001m);

        /// <summary>Cierre contra el broker (WS-0130): compara el total armado por GaleCore con el que informa el broker.</summary>
        public static void SetCheck(BrokerSliceView slice, decimal? brokerTotalUsd)
        {
            if (slice.TotalUsd == null) return;
            if (brokerTotalUsd is not { } reported) { slice.Check = "none"; return; }
            slice.BrokerTotalUsd = Math.Round(reported, 2);
            slice.CheckDiffUsd = Math.Round(slice.TotalUsd.Value - reported, 2);
            slice.Check = Math.Abs(slice.CheckDiffUsd.Value) <= CheckTolerance(reported) ? "ok" : "diff";
        }

        /// <summary>Slice de un broker que no se pidió o no respondió: sin datos y con su motivo.</summary>
        public static SliceData Empty(BrokerView broker, string status, string? message) =>
            new(new BrokerSliceView { Id = broker.Id, Name = broker.Name, Status = status, Message = message }, new(), new());

        private static BrokerSliceView NewSlice(BrokerView broker, string source) =>
            new() { Id = broker.Id, Name = broker.Name, Status = "ok", Source = source };

        /// <summary>Convierte a USD, avisa las monedas sin convertir una sola vez y fija el total y el estado del slice.</summary>
        private static SliceData Finish(BrokerSliceView slice, List<(ConsolidatedPositionView View, decimal? Rate)> rows,
            List<(ConsolidatedCashView View, decimal? Rate)> cash, FxView? fx, string baseCurrency)
        {
            var unconverted = new List<string>();
            void Missed(string? currency)
            {
                var key = string.IsNullOrWhiteSpace(currency) ? "Moneda desconocida" : currency.Trim().ToUpperInvariant();
                if (!unconverted.Contains(key)) unconverted.Add(key);
            }

            foreach (var (v, rate) in rows)
            {
                v.MarketValueUsd = ToUsd(v.MarketValue, v.Currency, fx, rate, baseCurrency);
                v.PnlUsd = ToUsd(v.Pnl, v.Currency, fx, rate, baseCurrency);
                if ((v.MarketValue != null && v.MarketValueUsd == null) || (v.Pnl != null && v.PnlUsd == null)) Missed(v.Currency);
            }
            foreach (var (v, rate) in cash)
            {
                v.AmountUsd = ToUsd(v.Amount, v.Currency, fx, rate, baseCurrency);
                if (v.Amount != null && v.AmountUsd == null) Missed(v.Currency);
            }
            foreach (var c in unconverted) slice.Warnings.Add($"{c} sin convertir: no suma al total.");

            if (rows.Count + cash.Count > 0)
                slice.TotalUsd = Math.Round(rows.Sum(r => r.View.MarketValueUsd ?? 0m) + cash.Sum(c => c.View.AmountUsd ?? 0m), 2);
            if (slice.Warnings.Count > 0) slice.Status = "partial";
            return new SliceData(slice, rows.Select(r => r.View).ToList(), cash.Select(c => c.View).ToList());
        }

        // ── total ─────────────────────────────────────────────────────────────────────────────────────────────

        public static ConsolidatedPortfolioResponse Combine(DateTime asOf, FxView? fx, IEnumerable<SliceData> slices)
        {
            var list = slices.ToList();
            var response = new ConsolidatedPortfolioResponse { AsOf = asOf, Fx = fx };
            foreach (var s in list)
            {
                response.Brokers.Add(s.Slice);
                response.Positions.AddRange(s.Positions);
                response.Cash.AddRange(s.Cash);
            }
            var totals = list.Where(s => s.Slice.TotalUsd != null).Select(s => s.Slice.TotalUsd!.Value).ToList();
            if (totals.Count > 0) response.TotalUsd = Math.Round(totals.Sum(), 2);

            if (fx != null) response.Notes.Add("Pesos a dólares con el MEP (venta) de DolarAPI.");
            else if (response.Positions.Any(p => IsArs(p.Currency) && (p.MarketValue != null || p.Pnl != null))
                     || response.Cash.Any(c => IsArs(c.Currency) && c.Amount != null))
                response.Notes.Add("Sin cotización MEP: los pesos no se pasan a dólares.");
            return response;
        }

        private static bool IsArs(string? currency) => string.Equals(currency?.Trim(), "ARS", StringComparison.OrdinalIgnoreCase);
    }
}
