using System.Globalization;
using Newtonsoft.Json.Linq;

namespace DataFeed.Application.App.ChainSnapshot
{
    /// <summary>
    /// Vuelca los eventos crudos de DXLink (JObject) sobre las filas de la foto. Sin red: se prueba
    /// con eventos armados a mano. Regla de oro: lo que no llegó queda null, nunca 0.
    /// </summary>
    public static class ChainSnapshotAssembler
    {
        public static Dictionary<string, ContractRow> NewRows(IEnumerable<ContractRef> contracts)
        {
            var rows = new Dictionary<string, ContractRow>(StringComparer.Ordinal);
            foreach (var c in contracts)
                rows[c.StreamerSymbol] = new ContractRow
                {
                    StreamerSymbol = c.StreamerSymbol, Side = c.Side,
                    Expiration = c.Expiration, ExpirationType = c.ExpirationType,
                    Settlement = c.Settlement, Strike = (float)c.Strike, Multiplier = c.Multiplier,
                };
            return rows;
        }

        /// <summary>double del evento; null si falta, si es NaN o si es infinito (DXLink manda NaN para «sin dato»).</summary>
        public static double? D(JToken? t)
        {
            if (t == null || t.Type == JTokenType.Null || t.Type == JTokenType.Undefined) return null;
            double v;
            if (t.Type is JTokenType.Float or JTokenType.Integer) v = t.Value<double>();
            else if (!double.TryParse(t.ToString(), NumberStyles.Float, CultureInfo.InvariantCulture, out v)) return null;
            return double.IsNaN(v) || double.IsInfinity(v) ? null : v;
        }

        /// <summary>Hora en ms del evento; null si falta o es 0 (DXLink usa 0 para «no vino»).</summary>
        public static long? Ms(JToken? t)
        {
            var d = D(t);
            return d.HasValue && d.Value > 0 ? (long)d.Value : null;
        }

        private static float? F(JToken? t) => (float?)D(t);

        public static void ApplyQuotes(Dictionary<string, ContractRow> rows, IEnumerable<JObject> items, long batchUtcMs)
        {
            foreach (var it in items)
            {
                if (!Matches(it, "Quote", rows, out var row)) continue;
                var bid = F(it["bidPrice"]); var ask = F(it["askPrice"]);
                // Un evento posterior sin precios no borra uno anterior con precios.
                if (bid == null && ask == null) continue;
                row.Bid = bid; row.BidSize = F(it["bidSize"]);
                row.Ask = ask; row.AskSize = F(it["askSize"]);
                row.BatchUtcMs = batchUtcMs;
            }
        }

        public static void ApplyGreeks(Dictionary<string, ContractRow> rows, IEnumerable<JObject> items)
        {
            foreach (var it in items)
            {
                if (!Matches(it, "Greeks", rows, out var row)) continue;
                var iv = F(it["volatility"]);
                // Un IV vacío o 0 no es un dato: no pisa uno bueno, y no cuenta como cobertura.
                if (!(iv > 0)) continue;
                row.Iv = iv; row.Delta = F(it["delta"]); row.Gamma = F(it["gamma"]);
                row.Theta = F(it["theta"]); row.Vega = F(it["vega"]); row.Rho = F(it["rho"]);
                row.TheoPrice = F(it["price"]); row.GreeksTimeMs = Ms(it["time"]);
            }
        }

        public static void ApplySummary(Dictionary<string, ContractRow> rows, IEnumerable<JObject> items)
        {
            foreach (var it in items)
            {
                if (!Matches(it, "Summary", rows, out var row)) continue;
                var oi = D(it["openInterest"]);
                if (!(oi >= 0 && oi <= 1_000_000_000)) continue;
                row.Oi = (int)oi.Value; row.OiDayId = (int?)D(it["dayId"]);
            }
        }

        /// <summary>El último precio del subyacente que vino en el lote, a cada contrato cuyo precio salió de ese lote.</summary>
        public static void ApplySpot(Dictionary<string, ContractRow> rows, IEnumerable<string> batch, string symbol, IEnumerable<JObject> items, long batchUtcMs)
        {
            var spot = items.LastOrDefault(i => i["eventType"]?.ToString() == "Quote" && i["eventSymbol"]?.ToString() == symbol
                                                && D(i["bidPrice"]) > 0 && D(i["askPrice"]) > 0);
            foreach (var s in batch)
            {
                if (!rows.TryGetValue(s, out var row) || row.BatchUtcMs != batchUtcMs) continue;
                row.SpotBid = F(spot?["bidPrice"]); row.SpotAsk = F(spot?["askPrice"]);
            }
        }

        private static bool Matches(JObject it, string type, Dictionary<string, ContractRow> rows, out ContractRow row)
        {
            row = null!;
            var evType = it["eventType"]?.ToString();
            if (evType != null && !string.Equals(evType, type, StringComparison.OrdinalIgnoreCase)) return false;
            var sym = it["eventSymbol"]?.ToString();
            return sym != null && rows.TryGetValue(sym, out row!);
        }
    }
}
