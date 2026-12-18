using System.Diagnostics;
using DataFeed.Application.App.Gex;
using DataFeed.Infrastructure.Providers.Tastytrade;
using MediatR;
using Microsoft.Extensions.Configuration;
using Newtonsoft.Json.Linq;

namespace DataFeed.Application.App.ChainSnapshot
{
    /// <summary>
    /// B-015a: prueba de factibilidad. Barre la cadena completa (todos los strikes de los
    /// vencimientos &lt;= 60 días + mensuales hasta 1 año) por la conexión DXLink persistente, con el
    /// MISMO RequestSnapshotAsync, y escribe un Parquet local. No guarda en Supabase.
    ///
    /// Concurrencia: toma el mismo lock que el GEX (<see cref="GexAnalysisHandler.ScanGate"/>) porque
    /// dos barridos a la vez bajaron la cobertura al 61-69 % (medido 2026-08-05).
    /// </summary>
    public class ChainSnapshotProbeHandler : IRequestHandler<ChainSnapshotProbeRequest, ChainSnapshotReport>
    {
        private const int SubscriptionLimit = 25_000;
        private static readonly string[] SweepEvents = { "Quote", "Greeks", "Summary" };

        private readonly IConfiguration _config;
        private readonly ITastytradeOAuth _auth;
        private readonly IHttpClientFactory _client;
        private readonly IDxLinkStreamingService _streaming;

        public ChainSnapshotProbeHandler(IConfiguration config, ITastytradeOAuth auth,
            IHttpClientFactory client, IDxLinkStreamingService streaming)
        {
            _config = config; _auth = auth; _client = client; _streaming = streaming;
        }

        public async Task<ChainSnapshotReport> Handle(ChainSnapshotProbeRequest request, CancellationToken ct)
        {
            var symbol = (request.Symbol ?? "SPY").Trim().ToUpperInvariant();
            var total = Stopwatch.StartNew();
            var report = new ChainSnapshotReport { Symbol = symbol, GeneratedUtc = DateTime.UtcNow };

            // Un barrido a la vez con el GEX (misma conexión DXLink).
            var gateSw = Stopwatch.StartNew();
            await GexAnalysisHandler.ScanGate.WaitAsync(ct);
            report.GateWaitSeconds = Math.Round(gateSw.Elapsed.TotalSeconds, 1);
            try
            {
                var phase = Stopwatch.StartNew();
                var provider = new TastytradeApiProvider(_config, _auth, _client);
                var chain = await provider.GetOptionChainsAsync(symbol, ct);
                var contracts = ChainSnapshotPlanner.Build(chain?.data?.items);
                report.PhaseSeconds["chain_rest"] = Lap(phase);

                if (contracts.Count == 0)
                    throw new InvalidOperationException($"{symbol}: la cadena no devolvió contratos dentro del alcance.");
                if (request.MaxContracts > 0 && contracts.Count > request.MaxContracts)
                {
                    // Recorte parejo (cada n-ésimo) para no quedarse sólo con los primeros vencimientos.
                    // La lista viene en pares call/put contiguos: se recorta de a par para no perder un lado.
                    int step = (int)Math.Ceiling(contracts.Count / (double)request.MaxContracts);
                    contracts = contracts.Where((_, i) => (i / 2) % step == 0).ToList();
                    report.Truncated = true;
                    report.Notes.Add($"Recortado a {contracts.Count} contratos (MaxContracts={request.MaxContracts}): humo, no es la foto completa.");
                }

                var rows = ChainSnapshotAssembler.NewRows(contracts);
                var symbols = contracts.Select(c => c.StreamerSymbol).ToArray();
                var subs = new SubscriptionUse { Limit = SubscriptionLimit };

                report.SpotStart = await CaptureSpotAsync(symbol, ct);

                // ── Fase 1: Quote + Trade + Greeks ──
                phase.Restart();
                var pending = symbols;
                for (int attempt = 0; attempt <= request.Retries && pending.Length > 0 && !ct.IsCancellationRequested; attempt++)
                {
                    foreach (var batch in pending.Chunk(Math.Max(1, request.BatchSize)))
                    {
                        if (ct.IsCancellationRequested) break;
                        var bsw = Stopwatch.StartNew();
                        var items = await _streaming.RequestSnapshotAsync(
                            batch.SelectMany(s => SweepEvents.Select(e => (s, e, (long?)null))).ToList(),
                            SweepComplete,
                            TimeSpan.FromSeconds(request.BatchTimeoutSeconds), ct);
                        Note(report, "sweep", attempt, batch.Length, batch.Length * SweepEvents.Length, items, bsw, request.BatchTimeoutSeconds);

                        long now = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
                        ChainSnapshotAssembler.ApplyQuotes(rows, items, now);
                        ChainSnapshotAssembler.ApplyGreeks(rows, items, now);
                        ChainSnapshotAssembler.ApplySummary(rows, items);

                        // Trade aparte: un strike sin operaciones no manda ningún Trade, y metido en el pedido de
                        // arriba hacía que TODOS los lotes esperaran su timeout entero.
                        bsw.Restart();
                        var trades = await _streaming.RequestSnapshotAsync(
                            batch.Select(s => (s, "Trade", (long?)null)).ToList(),
                            _ => true, TimeSpan.FromSeconds(request.TradeTimeoutSeconds), ct);
                        Note(report, "trade", attempt, batch.Length, batch.Length, trades, bsw, request.TradeTimeoutSeconds);
                        ChainSnapshotAssembler.ApplyTrades(rows, trades);

                        subs.TotalRequested += batch.Length * (SweepEvents.Length + 1);
                        subs.PeakConcurrentFromProbe = Math.Max(subs.PeakConcurrentFromProbe, batch.Length * SweepEvents.Length);
                    }
                    // Faltó Greeks (IV) o cotización: se vuelve a pedir sólo eso. Un strike sin Trade es normal.
                    pending = pending.Where(s => rows[s].Iv == null || rows[s].Ask == null).ToArray();
                }
                report.PhaseSeconds["quote_trade_greeks"] = Lap(phase);

                // ── Fase 2: OI (Candle diario) ──
                phase.Restart();
                var oiFrom = Application.App.GammaExposure.GammaExposureHandler.OiCandlesFromTime(DateTime.UtcNow);
                // Candle sólo de lo que el Summary no resolvió: el Summary es 1 evento por símbolo (barato) y el
                // candle trae 30 días de historia por símbolo. El cruce candle vs Summary se hace sobre una muestra
                // (cada 10°) para poder medir cuánto coinciden sin pagar el candle de todo.
                var oiPending = symbols.Where((s, i) => rows[s].OiSummary == null || i % 10 == 0).ToArray();
                for (int attempt = 0; attempt <= request.Retries && oiPending.Length > 0 && !ct.IsCancellationRequested; attempt++)
                {
                    foreach (var batch in oiPending.Chunk(Math.Max(1, request.CandleBatchSize)))
                    {
                        if (ct.IsCancellationRequested) break;
                        var bsw = Stopwatch.StartNew();
                        var items = await _streaming.RequestSnapshotAsync(
                            batch.Select(s => (s + "{=d}", "Candle", (long?)oiFrom)).ToList(),
                            CandleComplete,
                            TimeSpan.FromSeconds(request.CandleTimeoutSeconds), ct);
                        Note(report, "oi_candle", attempt, batch.Length, batch.Length, items, bsw, request.CandleTimeoutSeconds);
                        ChainSnapshotAssembler.ApplyCandles(rows, items);

                        subs.TotalRequested += batch.Length;
                        subs.PeakConcurrentFromProbe = Math.Max(subs.PeakConcurrentFromProbe, batch.Length);
                    }
                    // Reintento sólo de los que no mandaron NINGÚN candle (los «sin campo OI» ya respondieron).
                    oiPending = oiPending.Where(s => rows[s].OiCandle == null && !rows[s].CandleSeenWithoutOi && rows[s].OiSummary == null).ToArray();
                }
                report.PhaseSeconds["oi_candles"] = Lap(phase);

                report.SpotEnd = await CaptureSpotAsync(symbol, ct);

                // ── Parquet ──
                phase.Restart();
                var ordered = contracts.Select(c => rows[c.StreamerSymbol]).ToList();
                ChainSnapshotAssembler.ResolveOi(ordered);
                report.OiCrossCheck = ChainSnapshotReporter.OiCrossCheck(ordered);
                var dir = _config["ChainSnapshot:Directory"];
                if (string.IsNullOrWhiteSpace(dir))
                    dir = Path.Combine(Path.GetTempPath(), "galecore-chain-snapshots");
                Directory.CreateDirectory(dir);
                var path = Path.Combine(dir, $"chain_{symbol}_{report.GeneratedUtc:yyyyMMdd_HHmmss}Z.parquet");
                await ChainSnapshotParquet.WriteAsync(path, ordered, ct);
                report.ParquetPath = path;
                report.ParquetMb = Math.Round(new FileInfo(path).Length / 1_048_576.0, 2);
                report.PhaseSeconds["parquet"] = Lap(phase);

                report.Subscriptions = subs;
                ChainSnapshotReporter.FillContent(report, ordered);
                report.Notes.Add("Suscripciones: el límite de 25.000 es por sesión; acá se informa lo que pidió esta corrida (no incluye lo que el Monitor ya tuviera vivo).");
            }
            finally
            {
                GexAnalysisHandler.ScanGate.Release();
            }

            report.TotalSeconds = Math.Round(total.Elapsed.TotalSeconds, 1);
            return report;
        }

        // Quote y Trade: cualquier evento cierra el símbolo (un strike sin operaciones manda NaN o nada,
        // y no se espera al timeout por eso). Greeks: sólo con IV > 0, igual que el GEX.
        private static bool SweepComplete(JObject it) => it["eventType"]?.ToString() switch
        {
            "Greeks" => (ChainSnapshotAssembler.D(it["volatility"]) ?? 0) > 0,
            _ => true,
        };

        // Igual que el GEX: completo al primer candle con OI o al fin del snapshot.
        private static bool CandleComplete(JObject it)
        {
            if (ChainSnapshotAssembler.D(it["openInterest"]).HasValue) return true;
            var flags = (int?)it["eventFlags"] ?? 0;
            return (flags & 0x08) != 0 || (flags & 0x10) != 0;
        }

        private async Task<SpotPoint> CaptureSpotAsync(string symbol, CancellationToken ct)
        {
            var p = new SpotPoint { CapturedUtc = DateTime.UtcNow.ToString("O") };
            try
            {
                var items = await _streaming.RequestSnapshotAsync(
                    new[] { (symbol, "Quote", (long?)null), (symbol, "Trade", (long?)null) },
                    _ => true, TimeSpan.FromSeconds(5), ct);

                var trade = items.LastOrDefault(i => i["eventType"]?.ToString() == "Trade"
                                                     && ChainSnapshotAssembler.D(i["price"]).HasValue);
                var quote = items.LastOrDefault(i => i["eventType"]?.ToString() == "Quote");
                if (trade != null)
                {
                    p.Last = ChainSnapshotAssembler.D(trade["price"]);
                    p.LastTimeUtc = Iso(ChainSnapshotAssembler.Ms(trade["time"]));
                }
                if (quote != null)
                {
                    p.Bid = ChainSnapshotAssembler.D(quote["bidPrice"]);
                    p.Ask = ChainSnapshotAssembler.D(quote["askPrice"]);
                    var qt = new[] { ChainSnapshotAssembler.Ms(quote["bidTime"]), ChainSnapshotAssembler.Ms(quote["askTime"]) }.Max();
                    p.QuoteTimeUtc = Iso(qt ?? ChainSnapshotAssembler.Ms(quote["eventTime"]));
                }
            }
            catch (OperationCanceledException) { throw; }
            catch { /* el spot es contexto: si falla, el informe lo muestra vacío */ }
            return p;
        }

        private static string? Iso(long? ms) =>
            ms.HasValue ? DateTimeOffset.FromUnixTimeMilliseconds(ms.Value).UtcDateTime.ToString("O") : null;

        private static void Note(ChainSnapshotReport rep, string phase, int attempt, int symbols, int subs,
            IReadOnlyList<JObject> items, Stopwatch sw, int timeoutSeconds)
        {
            rep.Batches.Add(new BatchStat
            {
                Phase = phase, Attempt = attempt, Symbols = symbols, Subscriptions = subs, Events = items.Count,
                Seconds = Math.Round(sw.Elapsed.TotalSeconds, 1), HitTimeout = sw.Elapsed.TotalSeconds >= timeoutSeconds - 0.5,
            });
            foreach (var it in items)
            {
                var t = it["eventType"]?.ToString() ?? "Candle";
                if (!rep.RawSamples.ContainsKey(t)) rep.RawSamples[t] = it.ToString(Newtonsoft.Json.Formatting.None);
            }
        }

        private static double Lap(Stopwatch sw) => Math.Round(sw.Elapsed.TotalSeconds, 1);
    }
}
