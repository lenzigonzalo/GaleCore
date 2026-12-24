using System.Globalization;
using DataFeed.Application.App.GammaExposure;
using DataFeed.Infrastructure.Providers.Tastytrade.Models;

namespace DataFeed.Application.App.ChainSnapshot
{
    /// <summary>
    /// Arma la lista de contratos de la foto: todos los vencimientos &lt;= 60 días + los mensuales
    /// hasta 1 año, TODOS los strikes (sin filtro de delta).
    /// </summary>
    public static class ChainSnapshotPlanner
    {
        public const int ShortDte = 60;
        public const int MonthlyMaxDte = 365;

        /// <summary>
        /// «Mensual»: el vencimiento Regular (tercer viernes) y el Quarterly. Los semanales y los
        /// diarios sólo entran dentro de los 60 días.
        /// </summary>
        public static bool IsMonthly(string? expirationType) =>
            string.Equals(expirationType, "Regular", StringComparison.OrdinalIgnoreCase)
            || string.Equals(expirationType, "Quarterly", StringComparison.OrdinalIgnoreCase);

        public static bool IncludeExpiration(int dte, string? expirationType) =>
            dte >= 0 && (dte <= ShortDte || (dte <= MonthlyMaxDte && IsMonthly(expirationType)));

        public static List<ContractRef> Build(IEnumerable<Item>? chainItems, DateTimeOffset? nowUtc = null)
        {
            var result = new List<ContractRef>();
            var seen = new HashSet<string>(StringComparer.Ordinal);

            foreach (var item in chainItems ?? Enumerable.Empty<Item>())
            {
                int mult = item.SharesPerContract > 0 ? item.SharesPerContract : 100;
                // El DTE se recalcula (no se toma del proveedor): misma regla que el GEX.
                var exps = GammaExposureHandler.NormalizeExpirations(item.expirations, nowUtc);

                foreach (var e in exps)
                {
                    if (!IncludeExpiration(e.DaysToExpiration, e.ExpirationType)) continue;
                    var settlement = NormalizeSettlement(e.SettlementType);

                    foreach (var s in e.strikes ?? new List<Strike>())
                    {
                        if (!double.TryParse(s.StrikePrice, NumberStyles.Float, CultureInfo.InvariantCulture, out var k))
                            continue;

                        if (!string.IsNullOrEmpty(s.CallStreamerSymbol) && seen.Add(s.CallStreamerSymbol))
                            result.Add(new ContractRef(s.CallStreamerSymbol, "C", e.ExpirationDate,
                                e.DaysToExpiration, e.ExpirationType ?? "", settlement, k, mult));
                        if (!string.IsNullOrEmpty(s.PutStreamerSymbol) && seen.Add(s.PutStreamerSymbol))
                            result.Add(new ContractRef(s.PutStreamerSymbol, "P", e.ExpirationDate,
                                e.DaysToExpiration, e.ExpirationType ?? "", settlement, k, mult));
                    }
                }
            }

            // Los plazos cortos al final: son los que más cambian de precio cerca del cierre.
            return result
                .OrderByDescending(c => c.Dte).ThenBy(c => c.Strike).ThenBy(c => c.Side, StringComparer.Ordinal)
                .ToList();
        }

        /// <summary>Tastytrade manda «AM»/«PM»; cualquier otra cosa queda vacía (no se inventa).</summary>
        public static string NormalizeSettlement(string? raw)
        {
            var v = (raw ?? "").Trim().ToUpperInvariant();
            return v is "AM" or "PM" ? v : "";
        }
    }
}
