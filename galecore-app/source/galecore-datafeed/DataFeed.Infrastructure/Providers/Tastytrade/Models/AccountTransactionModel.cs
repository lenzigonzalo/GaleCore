using System.Text.Json.Serialization;

namespace DataFeed.Infrastructure.Providers.Tastytrade.Models
{
    /// <summary>
    /// Una fila de <c>GET /accounts/{n}/transactions</c> (WS-0130 tramo B). Los importes llegan en texto y sin signo: el signo
    /// lo da <c>*-effect</c> («Credit» suma, «Debit» resta, «None» no mueve caja). Con datos reales (15/12) la suma de
    /// <c>net-value</c> con su signo da la caja de la cuenta.
    /// </summary>
    public sealed class AccountTransactionModel
    {
        [JsonPropertyName("id")] public long Id { get; set; }
        /// <summary>Trade, Money Movement, Receive Deliver, …</summary>
        [JsonPropertyName("transaction-type")] public string? TransactionType { get; set; }
        /// <summary>Buy to Open, Deposit, Withdrawal, Credit Interest, Balance Adjustment, Expiration, ACAT, Dividend, …</summary>
        [JsonPropertyName("transaction-sub-type")] public string? TransactionSubType { get; set; }
        [JsonPropertyName("description")] public string? Description { get; set; }
        [JsonPropertyName("executed-at")] public DateTime? ExecutedAt { get; set; }
        [JsonPropertyName("transaction-date")] public string? TransactionDate { get; set; }
        [JsonPropertyName("symbol")] public string? Symbol { get; set; }
        [JsonPropertyName("underlying-symbol")] public string? UnderlyingSymbol { get; set; }
        [JsonPropertyName("instrument-type")] public string? InstrumentType { get; set; }
        [JsonPropertyName("action")] public string? Action { get; set; }
        [JsonPropertyName("quantity")] public decimal? Quantity { get; set; }
        [JsonPropertyName("price")] public decimal? Price { get; set; }
        [JsonPropertyName("value")] public decimal? Value { get; set; }
        [JsonPropertyName("value-effect")] public string? ValueEffect { get; set; }
        [JsonPropertyName("net-value")] public decimal? NetValue { get; set; }
        [JsonPropertyName("net-value-effect")] public string? NetValueEffect { get; set; }
        [JsonPropertyName("commission")] public decimal? Commission { get; set; }
        [JsonPropertyName("clearing-fees")] public decimal? ClearingFees { get; set; }
        [JsonPropertyName("regulatory-fees")] public decimal? RegulatoryFees { get; set; }
        [JsonPropertyName("proprietary-index-option-fees")] public decimal? ProprietaryIndexOptionFees { get; set; }
        [JsonPropertyName("order-id")] public long? OrderId { get; set; }
        [JsonPropertyName("currency")] public string? Currency { get; set; }
    }

    internal sealed class AccountTransactionsPage
    {
        [JsonPropertyName("data")] public AccountTransactionsData? Data { get; set; }
        [JsonPropertyName("pagination")] public AccountTransactionsPagination? Pagination { get; set; }
    }

    internal sealed class AccountTransactionsData
    {
        [JsonPropertyName("items")] public List<AccountTransactionModel> Items { get; set; } = new();
    }

    internal sealed class AccountTransactionsPagination
    {
        [JsonPropertyName("total-pages")] public int? TotalPages { get; set; }
    }
}
