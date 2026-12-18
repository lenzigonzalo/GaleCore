namespace DataFeed.Application.App.ChainSnapshot
{
    /// <summary>Informe de cobertura de la foto. Puro: filas adentro, informe afuera.</summary>
    public static class ChainSnapshotReporter
    {
        /// <summary>Campos que se miden y qué significa «presente» para cada uno.</summary>
        public static readonly (string Name, Func<ContractRow, bool> Present)[] Fields =
        {
            ("bid", r => r.Bid.HasValue),
            ("ask", r => r.Ask.HasValue),
            ("bid_size", r => r.BidSize.HasValue),
            ("ask_size", r => r.AskSize.HasValue),
            ("quote_time", r => r.BidTimeMs.HasValue || r.AskTimeMs.HasValue || r.QuoteEventTimeMs.HasValue),
            ("greeks_time", r => r.GreeksTimeMs.HasValue),
            ("oi_summary", r => r.OiSummary.HasValue),
            ("oi_candle", r => r.OiCandle.HasValue),
            ("last_price", r => r.LastPrice.HasValue),
            ("last_time", r => r.LastTradeTimeMs.HasValue),
            ("iv", r => r.Iv.HasValue),
            ("delta", r => r.Delta.HasValue),
            ("gamma", r => r.Gamma.HasValue),
            ("theta", r => r.Theta.HasValue),
            ("vega", r => r.Vega.HasValue),
            ("oi", r => r.Oi.HasValue),
            ("settlement", r => r.Settlement.Length > 0),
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

        /// <summary>Hora del precio de un contrato: la del último cambio de bid/ask (la más nueva de las dos).</summary>
        public static long? QuoteTime(ContractRow r)
        {
            long? t = null;
            foreach (var x in new[] { r.BidTimeMs, r.AskTimeMs })
                if (x.HasValue && (!t.HasValue || x.Value > t.Value)) t = x;
            return t ?? r.QuoteEventTimeMs;
        }

        public static void FillContent(ChainSnapshotReport rep, IReadOnlyCollection<ContractRow> rows)
        {
            rep.Contracts = rows.Count;
            rep.Expirations = rows.Select(r => r.Expiration).Distinct().Count();
            rep.ExpirationTypesSeen = rows.Select(r => r.ExpirationType).Distinct().OrderBy(x => x).ToList();
            rep.Coverage = Coverage(rows);
            rep.QuoteTimes = Spread(rows.Select(QuoteTime));
            rep.TradeTimes = Spread(rows.Select(r => r.LastTradeTimeMs));
            rep.GreeksTimes = Spread(rows.Select(r => r.GreeksTimeMs));
            rep.BatchWallClock = Spread(rows.Select(r => r.BatchUtcMs));
            rep.OiValue = rows.Count(r => r.OiStatus == OiStatuses.Value);
            rep.OiZero = rows.Count(r => r.OiStatus == OiStatuses.Zero);
            rep.OiMissingNoOiField = rows.Count(r => r.OiStatus == OiStatuses.MissingNoOiField);
            rep.OiMissingNoCandle = rows.Count(r => r.OiStatus == OiStatuses.MissingNoCandle);
        }

        /// <summary>Cuántos contratos tienen OI de candle y de Summary, y si coinciden.</summary>
        public static OiAgreement OiCrossCheck(IEnumerable<ContractRow> rows)
        {
            var a = new OiAgreement();
            foreach (var r in rows)
            {
                if (r.OiCandle.HasValue && r.OiSummary.HasValue) { a.Both++; if (r.OiCandle == r.OiSummary) a.Equal++; }
                else if (r.OiCandle.HasValue) a.CandleOnly++;
                else if (r.OiSummary.HasValue) a.SummaryOnly++;
                else a.Neither++;
            }
            return a;
        }

        private static void Add(CoverageCell c, bool present) { c.Total++; if (present) c.Present++; }

        private static CoverageCell Cell(Dictionary<string, CoverageCell> d, string key)
        {
            if (!d.TryGetValue(key, out var c)) d[key] = c = new CoverageCell();
            return c;
        }
    }
}
