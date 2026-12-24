using MediatR;
using System.Text.Json.Serialization;

namespace DataFeed.Application.App.ChainSnapshot
{
    /// <summary>Foto de la cadena (WS-0155) corrida a mano. Sólo Dev; guarda en disco local.</summary>
    public class ChainSnapshotProbeRequest : IRequest<ChainSnapshotReport>
    {
        public string Symbol { get; set; } = "SPY";

        /// <summary>Contratos por lote (3 suscripciones cada uno). 200 es lo que usa el GEX: con 1000 DXLink respondió «subscription rate is too high».</summary>
        public int BatchSize { get; set; } = 200;

        public int BatchTimeoutSeconds { get; set; } = 20;

        /// <summary>Vueltas extra sobre lo que faltó.</summary>
        public int Retries { get; set; } = 1;

        /// <summary>Tope de la corrida: al llegar se corta y la foto queda parcial.</summary>
        public int MaxMinutes { get; set; } = 15;

        /// <summary>0 = toda la lista. &gt; 0 recorta para una prueba corta; el informe lo marca.</summary>
        public int MaxContracts { get; set; } = 0;
    }

    /// <summary>Un contrato de la lista a fotografiar (lo que dice la cadena REST, sin datos de mercado).</summary>
    public sealed record ContractRef(
        string StreamerSymbol, string Side, string Expiration, int Dte,
        string ExpirationType, string Settlement, double Strike, int Multiplier);

    /// <summary>Una fila de la foto. null = no llegó, nunca 0. Precios y griegas en precisión simple: ocupa la mitad.</summary>
    public sealed class ContractRow
    {
        [JsonPropertyName("symbol")] public string StreamerSymbol { get; set; } = "";
        [JsonPropertyName("side")] public string Side { get; set; } = "";                      // C / P
        [JsonPropertyName("expiration")] public string Expiration { get; set; } = "";          // yyyy-MM-dd
        [JsonPropertyName("expiration_type")] public string ExpirationType { get; set; } = "";
        [JsonPropertyName("settlement")] public string Settlement { get; set; } = "";          // AM / PM / "" si no lo dice
        [JsonPropertyName("strike")] public float Strike { get; set; }
        [JsonPropertyName("multiplier")] public int Multiplier { get; set; }

        [JsonPropertyName("bid")] public float? Bid { get; set; }
        [JsonPropertyName("bid_size")] public float? BidSize { get; set; }
        [JsonPropertyName("ask")] public float? Ask { get; set; }
        [JsonPropertyName("ask_size")] public float? AskSize { get; set; }

        [JsonPropertyName("iv")] public float? Iv { get; set; }
        [JsonPropertyName("delta")] public float? Delta { get; set; }
        [JsonPropertyName("gamma")] public float? Gamma { get; set; }
        [JsonPropertyName("theta")] public float? Theta { get; set; }
        [JsonPropertyName("vega")] public float? Vega { get; set; }
        [JsonPropertyName("rho")] public float? Rho { get; set; }
        [JsonPropertyName("theo_price")] public float? TheoPrice { get; set; }
        [JsonPropertyName("greeks_time_ms")] public long? GreeksTimeMs { get; set; }

        /// <summary>Interés abierto del Summary de DXLink. null = no llegó; 0 = el proveedor dijo cero.</summary>
        [JsonPropertyName("oi")] public int? Oi { get; set; }
        /// <summary>Día del Summary que trajo el interés abierto (días desde 1970-01-01).</summary>
        [JsonPropertyName("oi_day_id")] public int? OiDayId { get; set; }

        /// <summary>Subyacente en el mismo lote: el barrido tarda minutos y el precio se mueve.</summary>
        [JsonPropertyName("spot_bid")] public float? SpotBid { get; set; }
        [JsonPropertyName("spot_ask")] public float? SpotAsk { get; set; }

        /// <summary>Hora de reloj (ms UTC) en que volvió el lote. Tastytrade no manda la hora del Quote de opciones.</summary>
        [JsonPropertyName("batch_utc_ms")] public long? BatchUtcMs { get; set; }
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
        /// <summary>complete | partial. Parcial: se cortó por el tope, se recortó o no llegó a la cobertura mínima.</summary>
        public string Status { get; set; } = ChainSnapshotReporter.Partial;
        public List<string> Notes { get; set; } = new();
        public int Contracts { get; set; }
        public int Expirations { get; set; }
        public Dictionary<string, FieldCoverage> Coverage { get; set; } = new();

        public double TotalSeconds { get; set; }
        /// <summary>Lo que esperó a que terminara un GEX.</summary>
        public double GateWaitSeconds { get; set; }
        /// <summary>Lo que un GEX nuevo tendría que esperar.</summary>
        public double GateHeldSeconds { get; set; }
        public int PeakSubscriptions { get; set; }

        public string? ParquetPath { get; set; }
        public long ParquetBytes { get; set; }
        public string? Sha256 { get; set; }

        public TimeSpread GreeksTimes { get; set; } = new();
        public TimeSpread BatchWallClock { get; set; } = new();
        public float? SpotMin { get; set; }
        public float? SpotMax { get; set; }

        public List<BatchStat> Batches { get; set; } = new();
    }

    public sealed class BatchStat
    {
        public int Attempt { get; set; }
        public int Symbols { get; set; }
        public int Events { get; set; }
        public double Seconds { get; set; }
        public bool HitTimeout { get; set; }
    }

    public sealed class FieldCoverage
    {
        public CoverageCell Overall { get; set; } = new();
        public Dictionary<string, CoverageCell> BySide { get; set; } = new();
        public Dictionary<string, CoverageCell> ByExpiration { get; set; } = new();
    }

    public sealed class TimeSpread
    {
        public int WithTime { get; set; }
        public int WithoutTime { get; set; }
        public string? FirstUtc { get; set; }
        public string? LastUtc { get; set; }
        public double? SpreadSeconds { get; set; }
    }
}
