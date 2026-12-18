using MediatR;
using System.Text.Json.Serialization;

namespace DataFeed.Application.App.ChainSnapshot
{
    /// <summary>
    /// B-015a: prueba de factibilidad de la foto de la cadena. Sólo Dev. No guarda en Supabase.
    /// </summary>
    public class ChainSnapshotProbeRequest : IRequest<ChainSnapshotReport>
    {
        public string Symbol { get; set; } = "SPY";

        /// <summary>Símbolos por lote de Quote+Greeks+Summary (3 suscripciones por símbolo; luego Trade, 1 más). 200 es lo que usa el GEX: con 1000 DXLink respondió «subscription rate is too high» (ver greeks_batch_size en el JSON del GEX).</summary>
        public int BatchSize { get; set; } = 200;

        /// <summary>Símbolos por lote de Candle (OI). 40 es lo que usa el GEX; DXLink rechaza arriba de ~80.</summary>
        public int CandleBatchSize { get; set; } = 40;

        /// <summary>Segundos de espera por lote de Quote+Trade+Greeks.</summary>
        public int BatchTimeoutSeconds { get; set; } = 20;

        /// <summary>Segundos de espera del pedido de Trade de cada lote. Un strike sin operaciones nunca manda Trade, así que ese pedido siempre agota esta espera: se mantiene corta.</summary>
        public int TradeTimeoutSeconds { get; set; } = 3;

        /// <summary>Segundos de espera por lote de Candle.</summary>
        public int CandleTimeoutSeconds { get; set; } = 6;

        /// <summary>Vueltas extra sobre lo que faltó (como el GEX con greeks_retries).</summary>
        public int Retries { get; set; } = 1;

        /// <summary>0 = toda la lista. &gt; 0 recorta (sólo para humo rápido; el informe lo marca).</summary>
        public int MaxContracts { get; set; } = 0;
    }

    /// <summary>Un contrato de la lista a fotografiar (lo que dice la cadena REST, sin datos de mercado).</summary>
    public sealed record ContractRef(
        string StreamerSymbol, string OccSymbol, string Side, string Expiration, int Dte,
        string ExpirationType, string Settlement, double Strike, int Multiplier);

    /// <summary>Una fila de la foto: un contrato con todo lo que se pudo juntar. null = no llegó.</summary>
    public sealed class ContractRow
    {
        [JsonPropertyName("symbol")]
        public string StreamerSymbol { get; set; } = "";
        [JsonPropertyName("occ_symbol")]
        public string OccSymbol { get; set; } = "";
        [JsonPropertyName("side")]
        public string Side { get; set; } = "";           // C / P
        [JsonPropertyName("expiration")]
        public string Expiration { get; set; } = "";     // yyyy-MM-dd
        [JsonPropertyName("dte")]
        public int Dte { get; set; }
        [JsonPropertyName("expiration_type")]
        public string ExpirationType { get; set; } = "";
        [JsonPropertyName("settlement")]
        public string Settlement { get; set; } = "";     // AM / PM / "" si el proveedor no lo dice
        [JsonPropertyName("strike")]
        public double Strike { get; set; }
        [JsonPropertyName("multiplier")]
        public int Multiplier { get; set; }

        [JsonPropertyName("bid")]
        public double? Bid { get; set; }
        [JsonPropertyName("bid_size")]
        public double? BidSize { get; set; }
        [JsonPropertyName("ask")]
        public double? Ask { get; set; }
        [JsonPropertyName("ask_size")]
        public double? AskSize { get; set; }
        [JsonPropertyName("bid_time_ms")]
        public long? BidTimeMs { get; set; }             // hora del último cambio del bid (DXLink)
        [JsonPropertyName("ask_time_ms")]
        public long? AskTimeMs { get; set; }
        [JsonPropertyName("quote_event_time_ms")]
        public long? QuoteEventTimeMs { get; set; }

        [JsonPropertyName("last_price")]
        public double? LastPrice { get; set; }
        [JsonPropertyName("last_size")]
        public double? LastSize { get; set; }
        [JsonPropertyName("last_trade_time_ms")]
        public long? LastTradeTimeMs { get; set; }
        [JsonPropertyName("day_volume")]
        public double? DayVolume { get; set; }

        [JsonPropertyName("iv")]
        public double? Iv { get; set; }
        [JsonPropertyName("delta")]
        public double? Delta { get; set; }
        [JsonPropertyName("gamma")]
        public double? Gamma { get; set; }
        [JsonPropertyName("theta")]
        public double? Theta { get; set; }
        [JsonPropertyName("vega")]
        public double? Vega { get; set; }
        [JsonPropertyName("rho")]
        public double? Rho { get; set; }
        [JsonPropertyName("theo_price")]
        public double? TheoPrice { get; set; }
        [JsonPropertyName("greeks_time_ms")]
        public long? GreeksTimeMs { get; set; }

        /// <summary>null = faltante. 0 = el proveedor dijo cero. Ver <see cref="OiStatus"/>.</summary>
        [JsonPropertyName("oi")]
        public long? Oi { get; set; }
        /// <summary>value | zero | missing_no_oi_field (hubo candles sin OI) | missing_no_candle (no llegó ninguno).</summary>
        [JsonPropertyName("oi_status")]
        public string OiStatus { get; set; } = OiStatuses.MissingNoCandle;
        [JsonPropertyName("oi_date_ms")]
        public long? OiDateMs { get; set; }              // hora del candle diario que trajo el OI
        [JsonPropertyName("oi_source")]
        public string OiSource { get; set; } = "";

        // Internos del armado (no van al Parquet).
        [System.Text.Json.Serialization.JsonIgnore] public long? OiCandleDateMs { get; set; }
        [System.Text.Json.Serialization.JsonIgnore] public bool CandleSeenWithoutOi { get; set; }

        /// <summary>OI del candle diario (misma cifra que <see cref="Oi"/> cuando viene de ahí).</summary>
        [JsonPropertyName("oi_candle")]
        public long? OiCandle { get; set; }
        /// <summary>OI del evento Summary de DXLink (otra fuente, para cruzar y para cubrir lo que el candle no trae).</summary>
        [JsonPropertyName("oi_summary")]
        public long? OiSummary { get; set; }
        [JsonPropertyName("summary_day_id")]
        public int? SummaryDayId { get; set; }
        [JsonPropertyName("summary_prev_day_id")]
        public int? SummaryPrevDayId { get; set; }

        /// <summary>Hora de reloj (ms UTC) en que volvió el lote de Quote/Greeks de este contrato.</summary>
        [JsonPropertyName("batch_utc_ms")]
        public long? BatchUtcMs { get; set; }
    }

    public static class OiSources
    {
        public const string Candle = "dxlink-candle-1d";
        public const string Summary = "dxlink-summary";
    }

    public static class OiStatuses
    {
        public const string Value = "value";
        public const string Zero = "zero";
        public const string MissingNoOiField = "missing_no_oi_field";
        public const string MissingNoCandle = "missing_no_candle";
    }

    public sealed class CoverageCell
    {
        public int Total { get; set; }
        public int Present { get; set; }
        public double Pct => Total == 0 ? 0 : Math.Round(100.0 * Present / Total, 1);
    }

    public sealed class ChainSnapshotReport
    {
        public string Symbol { get; set; } = "";
        public DateTime GeneratedUtc { get; set; }
        public bool Truncated { get; set; }
        public int Contracts { get; set; }
        public int Expirations { get; set; }
        public List<string> ExpirationTypesSeen { get; set; } = new();

        /// <summary>campo → { total, por vencimiento, por lado }.</summary>
        public Dictionary<string, FieldCoverage> Coverage { get; set; } = new();

        public double TotalSeconds { get; set; }
        public double GateWaitSeconds { get; set; }
        public Dictionary<string, double> PhaseSeconds { get; set; } = new();

        public double ParquetMb { get; set; }
        public string? ParquetPath { get; set; }

        public SubscriptionUse Subscriptions { get; set; } = new();
        public TimeSpread QuoteTimes { get; set; } = new();
        public TimeSpread TradeTimes { get; set; } = new();
        /// <summary>Hora del evento Greeks (la única hora de dato que DXLink manda para opciones: el Quote viene con hora 0).</summary>
        public TimeSpread GreeksTimes { get; set; } = new();
        public TimeSpread BatchWallClock { get; set; } = new();

        public int OiValue { get; set; }
        public int OiZero { get; set; }
        public int OiMissingNoOiField { get; set; }
        public int OiMissingNoCandle { get; set; }

        public SpotPoint? SpotStart { get; set; }
        public SpotPoint? SpotEnd { get; set; }
        public List<string> Notes { get; set; } = new();

        /// <summary>Un lote por línea: fase, vuelta, símbolos, segundos, eventos recibidos, si agotó el timeout.</summary>
        public List<BatchStat> Batches { get; set; } = new();

        /// <summary>Primer evento crudo de cada tipo (para ver qué campos manda DXLink de verdad).</summary>
        public Dictionary<string, string> RawSamples { get; set; } = new();

        /// <summary>Cuántos OI de candle y de Summary coinciden donde hay los dos.</summary>
        public OiAgreement OiCrossCheck { get; set; } = new();
    }

    public sealed class BatchStat
    {
        public string Phase { get; set; } = "";
        public int Attempt { get; set; }
        public int Symbols { get; set; }
        public int Subscriptions { get; set; }
        public int Events { get; set; }
        public double Seconds { get; set; }
        public bool HitTimeout { get; set; }
    }

    public sealed class OiAgreement
    {
        public int Both { get; set; }
        public int Equal { get; set; }
        public int CandleOnly { get; set; }
        public int SummaryOnly { get; set; }
        public int Neither { get; set; }
    }

    public sealed class FieldCoverage
    {
        public CoverageCell Overall { get; set; } = new();
        public Dictionary<string, CoverageCell> BySide { get; set; } = new();
        public Dictionary<string, CoverageCell> ByExpiration { get; set; } = new();
    }

    public sealed class SubscriptionUse
    {
        public int Limit { get; set; } = 25_000;
        /// <summary>Suscripciones (símbolo x tipo de evento) pedidas en total, reintentos incluidos.</summary>
        public long TotalRequested { get; set; }
        /// <summary>Máximo SIMULTÁNEO que esta corrida pidió (el lote más grande x tipos). Es lo que cuenta contra el límite; no incluye lo que ya tenía vivo el Monitor.</summary>
        public int PeakConcurrentFromProbe { get; set; }
    }

    public sealed class TimeSpread
    {
        public int WithTime { get; set; }
        public int WithoutTime { get; set; }
        public string? FirstUtc { get; set; }
        public string? LastUtc { get; set; }
        public double? SpreadSeconds { get; set; }
    }

    public sealed class SpotPoint
    {
        public double? Last { get; set; }
        public string? LastTimeUtc { get; set; }
        public double? Bid { get; set; }
        public double? Ask { get; set; }
        public string? QuoteTimeUtc { get; set; }
        public string? CapturedUtc { get; set; }
    }
}
