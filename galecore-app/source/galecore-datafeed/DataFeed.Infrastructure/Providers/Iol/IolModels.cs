using System.Globalization;
using System.Text.Json;
using System.Text.Json.Serialization;

namespace DataFeed.Infrastructure.Providers.Iol
{
    /// <summary>Usuario y contraseña de IOL (descifrados sólo en memoria, nunca se loguean).</summary>
    public sealed record IolCredentials(string Username, string Password);

    /// <summary>Sobre común de la API de IOL: <c>{ meta, data, error }</c>.</summary>
    internal sealed class IolEnvelope<T>
    {
        [JsonPropertyName("meta")] public IolMeta? Meta { get; set; }
        [JsonPropertyName("data")] public T? Data { get; set; }
        [JsonPropertyName("error")] public IolError? Error { get; set; }
    }

    internal sealed class IolMeta
    {
        [JsonPropertyName("trace_id")] public string? TraceId { get; set; }
    }

    internal sealed class IolError
    {
        [JsonPropertyName("message")] public string? Message { get; set; }
        [JsonPropertyName("code")] public string? Code { get; set; }
    }

    /// <summary><c>data</c> de <c>POST /auth/token</c>. Sólo lo que se usa.</summary>
    internal sealed class IolTokenData
    {
        [JsonPropertyName("access_token")] public string? AccessToken { get; set; }
        [JsonPropertyName("refresh_token")] public string? RefreshToken { get; set; }
        [JsonPropertyName("expires_in"), JsonConverter(typeof(FlexibleDoubleConverter))] public double? ExpiresIn { get; set; }
    }

    /// <summary>Acepta número o texto numérico (tolerante a cambios del proveedor).</summary>
    internal sealed class FlexibleDoubleConverter : JsonConverter<double?>
    {
        public override double? Read(ref Utf8JsonReader reader, Type typeToConvert, JsonSerializerOptions options)
        {
            if (reader.TokenType == JsonTokenType.Number) return reader.GetDouble();
            if (reader.TokenType == JsonTokenType.String &&
                double.TryParse(reader.GetString(), NumberStyles.Float, CultureInfo.InvariantCulture, out var d))
                return d;
            reader.Skip();
            return null;
        }

        public override void Write(Utf8JsonWriter writer, double? value, JsonSerializerOptions options)
        {
            if (value.HasValue) writer.WriteNumberValue(value.Value); else writer.WriteNullValue();
        }
    }

    /// <summary>Plazos de liquidación de un saldo (t0 = hoy).</summary>
    public sealed class IolTerms
    {
        [JsonPropertyName("t0")] public decimal? T0 { get; set; }
        [JsonPropertyName("t1")] public decimal? T1 { get; set; }
        [JsonPropertyName("t2")] public decimal? T2 { get; set; }
        [JsonPropertyName("t3")] public decimal? T3 { get; set; }
    }

    /// <summary>Saldo de una moneda de <c>GET /broker/accounts/{country}/balances</c>.</summary>
    public sealed class IolCurrencyBalance
    {
        [JsonPropertyName("currency")] public string? Currency { get; set; }
        [JsonPropertyName("totals")] public IolTerms? Totals { get; set; }
        [JsonPropertyName("available")] public IolTerms? Available { get; set; }
        [JsonPropertyName("committed")] public IolTerms? Committed { get; set; }
        [JsonPropertyName("available_for_withdrawal")] public decimal? AvailableForWithdrawal { get; set; }
    }

    /// <summary>Saldos de un país: AR trae <c>ars</c> y <c>usd</c>; US sólo <c>usd</c>.</summary>
    public sealed class IolBalances
    {
        [JsonPropertyName("ars")] public IolCurrencyBalance? Ars { get; set; }
        [JsonPropertyName("usd")] public IolCurrencyBalance? Usd { get; set; }
    }

    /// <summary><c>data</c> de <c>GET /broker/accounts/{country}/positions</c>.</summary>
    public sealed class IolPositions
    {
        [JsonPropertyName("account")] public string? Account { get; set; }
        /// <summary>Moneda de valuación.</summary>
        [JsonPropertyName("currency")] public string? Currency { get; set; }
        [JsonPropertyName("positions")] public List<IolPosition>? Positions { get; set; }
        [JsonPropertyName("total_market_value")] public decimal? TotalMarketValue { get; set; }
    }

    public sealed class IolPosition
    {
        [JsonPropertyName("instrument")] public IolInstrument? Instrument { get; set; }
        [JsonPropertyName("quantity")] public decimal? Quantity { get; set; }
        [JsonPropertyName("cost_basis")] public IolCostBasis? CostBasis { get; set; }
        [JsonPropertyName("market_value")] public IolMarketValue? MarketValue { get; set; }
        [JsonPropertyName("profit_loss")] public IolProfitLoss? ProfitLoss { get; set; }
    }

    public sealed class IolInstrument
    {
        [JsonPropertyName("symbol")] public string? Symbol { get; set; }
        [JsonPropertyName("name")] public string? Name { get; set; }
        [JsonPropertyName("type")] public string? Type { get; set; }
        [JsonPropertyName("asset_class")] public string? AssetClass { get; set; }
        [JsonPropertyName("exchange")] public string? Exchange { get; set; }
        [JsonPropertyName("currency")] public string? Currency { get; set; }
        [JsonPropertyName("lot_size")] public decimal? LotSize { get; set; }
    }

    public sealed class IolCostBasis
    {
        [JsonPropertyName("average_entry_price")] public decimal? AverageEntryPrice { get; set; }
        [JsonPropertyName("total_cost")] public decimal? TotalCost { get; set; }
    }

    public sealed class IolMarketValue
    {
        [JsonPropertyName("current_price")] public decimal? CurrentPrice { get; set; }
    }

    public sealed class IolProfitLoss
    {
        [JsonPropertyName("unrealized_pl")] public decimal? UnrealizedPl { get; set; }
        [JsonPropertyName("unrealized_pl_percent")] public decimal? UnrealizedPlPercent { get; set; }
    }

    // ── operaciones, movimientos e historia (WS-0130 tramo B) ──────────────────────────────────────────────────

    /// <summary>Una fila de <c>GET /broker/accounts/activities/operations</c>: una orden con lo ordenado y lo ejecutado.</summary>
    public sealed class IolOperation
    {
        [JsonPropertyName("order_id")] public string? OrderId { get; set; }
        [JsonPropertyName("ticket_id")] public string? TicketId { get; set; }
        /// <summary>En castellano: Compra, Venta, Suscripción FCI, Rescate FCI, Pago de Dividendos, Pago de Renta, …</summary>
        [JsonPropertyName("type")] public string? Type { get; set; }
        [JsonPropertyName("status")] public string? Status { get; set; }
        [JsonPropertyName("symbol")] public string? Symbol { get; set; }
        [JsonPropertyName("description")] public string? Description { get; set; }
        [JsonPropertyName("asset_type")] public string? AssetType { get; set; }
        [JsonPropertyName("currency")] public string? Currency { get; set; }
        [JsonPropertyName("term")] public string? Term { get; set; }
        [JsonPropertyName("order_date")] public string? OrderDate { get; set; }
        [JsonPropertyName("execution_date")] public string? ExecutionDate { get; set; }
        [JsonPropertyName("executed")] public IolOperationFill? Executed { get; set; }
    }

    public sealed class IolOperationFill
    {
        [JsonPropertyName("qty")] public decimal? Qty { get; set; }
        [JsonPropertyName("price")] public decimal? Price { get; set; }
        [JsonPropertyName("amount")] public decimal? Amount { get; set; }
    }

    /// <summary>
    /// Una fila de <c>GET /broker/accounts/activities</c>: un movimiento de una cuenta (pesos o dólares). El <c>id</c> se repite
    /// cuando una operación liquida en las dos monedas (visto con datos reales el 15/12): la clave es <c>id</c> + moneda.
    /// </summary>
    public sealed class IolActivity
    {
        [JsonPropertyName("id")] public string? Id { get; set; }
        [JsonPropertyName("ticket_id")] public string? TicketId { get; set; }
        /// <summary>En inglés: Deposit, Withdrawal, Buy, Sell, Dividend Payment, Rent Payment, Amortization Payment, Credit, …</summary>
        [JsonPropertyName("activity_type")] public string? ActivityType { get; set; }
        [JsonPropertyName("activity_type_id")] public int? ActivityTypeId { get; set; }
        [JsonPropertyName("status")] public string? Status { get; set; }
        /// <summary>«ARS» o «US$».</summary>
        [JsonPropertyName("currency")] public string? Currency { get; set; }
        [JsonPropertyName("account_type")] public string? AccountType { get; set; }
        [JsonPropertyName("trade_date")] public string? TradeDate { get; set; }
        [JsonPropertyName("settlement_date")] public string? SettlementDate { get; set; }
        [JsonPropertyName("net_amount")] public decimal? NetAmount { get; set; }
        [JsonPropertyName("qty")] public decimal? Qty { get; set; }
        [JsonPropertyName("price")] public decimal? Price { get; set; }
    }

    /// <summary><c>GET /broker/accounts/{country}/portfolio/history</c>: valor de la cuenta por día. <c>partial</c> si faltan días.</summary>
    public sealed class IolPortfolioHistory
    {
        [JsonPropertyName("account")] public string? Account { get; set; }
        [JsonPropertyName("status")] public string? Status { get; set; }
        [JsonPropertyName("history")] public List<IolHistoryDay> History { get; set; } = new();
        [JsonPropertyName("missing_dates")] public List<string> MissingDates { get; set; } = new();
    }

    public sealed class IolHistoryDay
    {
        [JsonPropertyName("date")] public string? Date { get; set; }
        [JsonPropertyName("equity")] public IolHistoryEquity? Equity { get; set; }
        [JsonPropertyName("exchange_rate")] public IolHistoryRates? ExchangeRate { get; set; }
        [JsonPropertyName("cash_flow")] public IolHistoryCashFlow? CashFlow { get; set; }
    }

    public sealed class IolHistoryEquity
    {
        [JsonPropertyName("ars")] public decimal? Ars { get; set; }
        [JsonPropertyName("usd_mep")] public decimal? UsdMep { get; set; }
        [JsonPropertyName("usd_ccl")] public decimal? UsdCcl { get; set; }
    }

    public sealed class IolHistoryRates
    {
        [JsonPropertyName("mep")] public decimal? Mep { get; set; }
        [JsonPropertyName("ccl")] public decimal? Ccl { get; set; }
    }

    public sealed class IolHistoryCashFlow
    {
        [JsonPropertyName("deposits")] public IolHistoryAmounts? Deposits { get; set; }
        [JsonPropertyName("withdrawals")] public IolHistoryAmounts? Withdrawals { get; set; }
    }

    public sealed class IolHistoryAmounts
    {
        [JsonPropertyName("ars")] public decimal? Ars { get; set; }
        [JsonPropertyName("usd")] public decimal? Usd { get; set; }
    }

    /// <summary>IOL rechazó el usuario o la contraseña (400/401 del login). Mismo <see cref="Code"/> que el de Tastytrade.</summary>
    public sealed class IolCredentialInvalidException : Exception
    {
        public const string Code = "broker_credential_invalid";

        public IolCredentialInvalidException()
            : base("IOL rechazó el usuario o la contraseña. Revisalos en Configuración › Conexiones › Brokers y confirmá que tengas la API activada en tu cuenta de IOL.")
        {
        }
    }
}
