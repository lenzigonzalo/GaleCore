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
                    StreamerSymbol = c.StreamerSymbol, OccSymbol = c.OccSymbol, Side = c.Side,
                    Expiration = c.Expiration, Dte = c.Dte, ExpirationType = c.ExpirationType,
                    Settlement = c.Settlement, Strike = c.Strike, Multiplier = c.Multiplier,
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

        public static void ApplyQuotes(Dictionary<string, ContractRow> rows, IEnumerable<JObject> items, long batchUtcMs)
        {
            foreach (var it in items)
            {
                if (!Matches(it, "Quote", rows, out var row)) continue;
                var bid = D(it["bidPrice"]); var ask = D(it["askPrice"]);
                // Un evento posterior sin precios no borra uno anterior con precios.
                if (bid == null && ask == null && row.Bid != null) continue;
                row.Bid = bid; row.BidSize = D(it["bidSize"]);
                row.Ask = ask; row.AskSize = D(it["askSize"]);
                row.BidTimeMs = Ms(it["bidTime"]); row.AskTimeMs = Ms(it["askTime"]);
                row.QuoteEventTimeMs = Ms(it["eventTime"]);
                row.BatchUtcMs = batchUtcMs;
            }
        }

        public static void ApplyTrades(Dictionary<string, ContractRow> rows, IEnumerable<JObject> items)
        {
            foreach (var it in items)
            {
                if (!Matches(it, "Trade", rows, out var row)) continue;
                var price = D(it["price"]);
                if (price == null && row.LastPrice != null) continue;
                row.LastPrice = price; row.LastSize = D(it["size"]);
                row.LastTradeTimeMs = Ms(it["time"]); row.DayVolume = D(it["dayVolume"]);
            }
        }

        public static void ApplyGreeks(Dictionary<string, ContractRow> rows, IEnumerable<JObject> items, long batchUtcMs)
        {
            foreach (var it in items)
            {
                if (!Matches(it, "Greeks", rows, out var row)) continue;
                var iv = D(it["volatility"]);
                // Un IV vacío o 0 no es un dato: no pisa uno bueno, y no cuenta como cobertura.
                if (!(iv > 0)) continue;
                row.Iv = iv; row.Delta = D(it["delta"]); row.Gamma = D(it["gamma"]);
                row.Theta = D(it["theta"]); row.Vega = D(it["vega"]); row.Rho = D(it["rho"]);
                row.TheoPrice = D(it["price"]); row.GreeksTimeMs = Ms(it["time"]);
                row.BatchUtcMs ??= batchUtcMs;
            }
        }

        /// <summary>
        /// OI desde los candles diarios (Candle{=d}). Por contrato: el candle MÁS RECIENTE que trae
        /// openInterest. Distingue cero de faltante:
        ///   value / zero            → el proveedor dio OI (&gt; 0 / = 0);
        ///   missing_no_oi_field     → llegaron candles pero ninguno con OI;
        ///   missing_no_candle       → no llegó ningún candle (tampoco se sabe si es 0).
        /// </summary>
        public static void ApplyCandles(Dictionary<string, ContractRow> rows, IEnumerable<JObject> items)
        {
            var bySym = new Dictionary<string, (bool Any, long Time, long? Oi)>(StringComparer.Ordinal);
            foreach (var it in items)
            {
                var sym = (it["eventSymbol"]?.ToString() ?? "").Replace("{=d}", "");
                if (!rows.ContainsKey(sym)) continue;
                var time = (long)(D(it["time"]) ?? 0);
                var oiD = D(it["openInterest"]);
                long? oi = oiD.HasValue && oiD.Value >= 0 && oiD.Value <= 1_000_000_000 ? (long)oiD.Value : null;

                if (!bySym.TryGetValue(sym, out var cur)) cur = (true, -1, null);
                if (oi.HasValue && time >= cur.Time) cur = (true, time, oi);
                bySym[sym] = cur;
            }

            foreach (var (sym, v) in bySym)
            {
                var row = rows[sym];
                if (v.Oi.HasValue)
                {
                    row.OiCandle = v.Oi; row.OiCandleDateMs = v.Time > 0 ? v.Time : null;
                }
                else row.CandleSeenWithoutOi = true;
            }
        }

        /// <summary>
        /// OI del evento Summary (dxFeed): el valor del día en <c>dayId</c>. Se guarda aparte para cruzarlo
        /// con el candle y para cubrir los contratos que no operaron y por eso no tienen candle.
        /// </summary>
        public static void ApplySummary(Dictionary<string, ContractRow> rows, IEnumerable<JObject> items)
        {
            foreach (var it in items)
            {
                if (!Matches(it, "Summary", rows, out var row)) continue;
                var oiD = D(it["openInterest"]);
                row.SummaryDayId = (int?)D(it["dayId"]);
                row.SummaryPrevDayId = (int?)D(it["prevDayId"]);
                if (oiD.HasValue && oiD.Value >= 0 && oiD.Value <= 1_000_000_000) row.OiSummary = (long)oiD.Value;
            }
        }

        /// <summary>Fecha (ms UTC, 00:00) de un dayId de dxFeed (días desde 1970-01-01).</summary>
        public static long DayIdToMs(int dayId) => dayId * 86_400_000L;

        /// <summary>
        /// Decide el OI final de cada fila: el del candle si lo hay (con la fecha de ese candle); si no, el del
        /// Summary (con su dayId); si no, faltante. Cero y faltante quedan distintos en <c>OiStatus</c>.
        /// </summary>
        public static void ResolveOi(IEnumerable<ContractRow> rows)
        {
            foreach (var row in rows)
            {
                if (row.OiCandle.HasValue)
                {
                    row.Oi = row.OiCandle; row.OiDateMs = row.OiCandleDateMs; row.OiSource = OiSources.Candle;
                }
                else if (row.OiSummary.HasValue)
                {
                    row.Oi = row.OiSummary;
                    row.OiDateMs = row.SummaryDayId.HasValue ? DayIdToMs(row.SummaryDayId.Value) : null;
                    row.OiSource = OiSources.Summary;
                }
                else
                {
                    row.Oi = null; row.OiDateMs = null; row.OiSource = "";
                    row.OiStatus = row.CandleSeenWithoutOi ? OiStatuses.MissingNoOiField : OiStatuses.MissingNoCandle;
                    continue;
                }
                row.OiStatus = row.Oi == 0 ? OiStatuses.Zero : OiStatuses.Value;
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
