namespace DataFeed.Application.App.ChainSnapshot
{
    /// <summary>Informe de cobertura de la foto. Puro: filas adentro, informe afuera.</summary>
    public static class ChainSnapshotReporter
    {
        public const string Complete = "complete";
        public const string Partial = "partial";

        /// <summary>Por debajo de esto, en cualquier campo, la foto no se da por buena.</summary>
        public const double MinCoveragePct = 95;

        /// <summary>Campos que se miden y qué significa «presente» para cada uno.</summary>
        public static readonly (string Name, Func<ContractRow, bool> Present)[] Fields =
        {
            ("bid", r => r.Bid.HasValue),
            ("ask", r => r.Ask.HasValue),
            ("iv", r => r.Iv.HasValue),
            ("delta", r => r.Delta.HasValue),
            ("greeks_time", r => r.GreeksTimeMs.HasValue),
            ("oi", r => r.Oi.HasValue),
            ("spot", r => r.SpotBid.HasValue && r.SpotAsk.HasValue),
        };

        public static Dictionary<string, FieldCoverage> Coverage(IReadOnlyCollection<ContractRow> rows)
        {
            var result = new Dictionary<string, FieldCoverage>();
            foreach (var (name, present) in Fields)
            {
                var fc = new FieldCoverage();
                foreach (var r in rows)
                {
                    Add(fc.Overall, present(r));
                    Add(Cell(fc.BySide, r.Side == "C" ? "call" : "put"), present(r));
                    Add(Cell(fc.ByExpiration, r.Expiration), present(r));
                }
                result[name] = fc;
            }
            return result;
        }

        public static TimeSpread Spread(IEnumerable<long?> timesMs)
        {
            var list = timesMs.ToList();
            var with = list.Where(t => t.HasValue).Select(t => t!.Value).ToList();
            var s = new TimeSpread { WithTime = with.Count, WithoutTime = list.Count - with.Count };
            if (with.Count == 0) return s;
            long min = with.Min(), max = with.Max();
            s.FirstUtc = DateTimeOffset.FromUnixTimeMilliseconds(min).UtcDateTime.ToString("O");
            s.LastUtc = DateTimeOffset.FromUnixTimeMilliseconds(max).UtcDateTime.ToString("O");
            s.SpreadSeconds = Math.Round((max - min) / 1000.0, 1);
            return s;
        }

        public static void FillContent(ChainSnapshotReport rep, IReadOnlyCollection<ContractRow> rows)
        {
            rep.Contracts = rows.Count;
            rep.Expirations = rows.Select(r => r.Expiration).Distinct().Count();
            rep.Coverage = Coverage(rows);
            rep.GreeksTimes = Spread(rows.Select(r => r.GreeksTimeMs));
            rep.BatchWallClock = Spread(rows.Select(r => r.BatchUtcMs));
            rep.SpotMin = rows.Min(r => (r.SpotBid + r.SpotAsk) / 2);
            rep.SpotMax = rows.Max(r => (r.SpotBid + r.SpotAsk) / 2);
            foreach (var (name, c) in rep.Coverage)
                if (Low(c.Overall)) rep.Notes.Add($"{name}: {c.Overall.Pct} % de cobertura, mínimo {MinCoveragePct} %.");
                else foreach (var (exp, cell) in c.ByExpiration)
                    if (Low(cell)) rep.Notes.Add($"{name}, vencimiento {exp}: {cell.Pct} % de cobertura, mínimo {MinCoveragePct} %.");
            rep.Status = rows.Count > 0 && rep.Notes.Count == 0 ? Complete : Partial;
        }

        // Sin redondear: 94,96 % no llega.
        private static bool Low(CoverageCell c) => c.Total == 0 || 100.0 * c.Present / c.Total < MinCoveragePct;

        private static void Add(CoverageCell c, bool present) { c.Total++; if (present) c.Present++; }

        private static CoverageCell Cell(Dictionary<string, CoverageCell> d, string key)
        {
            if (!d.TryGetValue(key, out var c)) d[key] = c = new CoverageCell();
            return c;
        }
    }
}
