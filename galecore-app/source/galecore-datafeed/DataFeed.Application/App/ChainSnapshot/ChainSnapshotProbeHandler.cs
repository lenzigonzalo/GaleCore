using System.Diagnostics;
using DataFeed.Application.App.Gex;
using DataFeed.Infrastructure.Providers.Tastytrade;
using MediatR;
using Microsoft.Extensions.Configuration;
using Newtonsoft.Json.Linq;

namespace DataFeed.Application.App.ChainSnapshot
{
    /// <summary>
    /// Barre la cadena (todos los strikes de los vencimientos &lt;= 60 días + mensuales hasta 1 año) por la conexión DXLink
    /// persistente y escribe un Parquet local. Toma el lock del GEX (<see cref="GexAnalysisHandler.ScanGate"/>): dos barridos
    /// a la vez bajaron la cobertura al 61-69 % (medido 2026-08-05).
    /// </summary>
    public class ChainSnapshotProbeHandler : IRequestHandler<ChainSnapshotProbeRequest, ChainSnapshotReport>
    {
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
            var report = new ChainSnapshotReport { Symbol = symbol };

            await GexAnalysisHandler.ScanGate.WaitAsync(ct);
            report.GateWaitSeconds = Lap(total);
            var held = Stopwatch.StartNew();
            List<ContractRow> ordered;
            try
            {
                report.GeneratedUtc = DateTime.UtcNow;
                var chain = await new TastytradeApiProvider(_config, _auth, _client).GetOptionChainsAsync(symbol, ct);
                var contracts = ChainSnapshotPlanner.Build(chain?.data?.items);
                if (contracts.Count == 0)
                    throw new InvalidOperationException($"{symbol}: la cadena no devolvió contratos dentro del alcance.");
                if (request.MaxContracts > 0 && contracts.Count > request.MaxContracts)
                {
                    // Recorte parejo y de a pares call/put, para no quedarse con un solo lado ni con los primeros vencimientos.
                    int step = (int)Math.Ceiling(contracts.Count / (double)request.MaxContracts);
                    contracts = contracts.Where((_, i) => (i / 2) % step == 0).ToList();
                    report.Notes.Add($"Recortado a {contracts.Count} contratos: prueba corta, no es la foto completa.");
                }

                var rows = ChainSnapshotAssembler.NewRows(contracts);
                using var limit = CancellationTokenSource.CreateLinkedTokenSource(ct);
                limit.CancelAfter(TimeSpan.FromMinutes(request.MaxMinutes));
                try { await SweepAsync(symbol, contracts, rows, request, report, limit.Token); }
                catch (OperationCanceledException) when (!ct.IsCancellationRequested)
                {
                    report.Notes.Add($"Cortada por el tope de {request.MaxMinutes} minutos.");
                }
                ordered = contracts.Select(c => rows[c.StreamerSymbol]).ToList();
            }
            finally
            {
                GexAnalysisHandler.ScanGate.Release();
                report.GateHeldSeconds = Lap(held);
            }

            var dir = _config["ChainSnapshot:Directory"];
            if (string.IsNullOrWhiteSpace(dir))
                dir = Path.Combine(Path.GetTempPath(), "galecore-chain-snapshots");
            Directory.CreateDirectory(dir);
            var path = Path.Combine(dir, $"chain_{symbol}_{report.GeneratedUtc:yyyyMMdd_HHmmss}Z.parquet");
            report.Sha256 = await ChainSnapshotParquet.WriteAsync(path, ordered, ct);
            report.ParquetPath = path;
            report.ParquetBytes = new FileInfo(path).Length;

            ChainSnapshotReporter.FillContent(report, ordered);
            report.TotalSeconds = Lap(total);
            return report;
        }

        private async Task SweepAsync(string symbol, List<ContractRef> contracts, Dictionary<string, ContractRow> rows,
            ChainSnapshotProbeRequest request, ChainSnapshotReport report, CancellationToken ct)
        {
            var pending = contracts.Select(c => c.StreamerSymbol).ToArray();
            for (int attempt = 0; attempt <= request.Retries && pending.Length > 0; attempt++)
            {
                foreach (var batch in pending.Chunk(Math.Max(1, request.BatchSize)))
                {
                    ct.ThrowIfCancellationRequested();
                    var sw = Stopwatch.StartNew();
                    var subs = batch.SelectMany(s => SweepEvents.Select(e => (s, e, (long?)null)))
                        .Append((symbol, "Quote", null)).ToList();
                    var items = await _streaming.RequestSnapshotAsync(subs, SweepComplete,
                        TimeSpan.FromSeconds(request.BatchTimeoutSeconds), ct);

                    long now = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
                    ChainSnapshotAssembler.ApplyQuotes(rows, items, now);
                    ChainSnapshotAssembler.ApplySpot(rows, batch, symbol, items, now);
                    ChainSnapshotAssembler.ApplyGreeks(rows, items);
                    ChainSnapshotAssembler.ApplySummary(rows, items);

                    report.PeakSubscriptions = Math.Max(report.PeakSubscriptions, subs.Count);
                    report.Batches.Add(new BatchStat
                    {
                        Attempt = attempt, Symbols = batch.Length, Events = items.Count, Seconds = Lap(sw),
                        HitTimeout = sw.Elapsed.TotalSeconds >= request.BatchTimeoutSeconds - 0.5,
                    });
                }
                pending = pending.Where(s => rows[s].Iv == null || rows[s].Ask == null || rows[s].Oi == null || rows[s].SpotBid == null).ToArray();
            }
        }

        // Greeks cierra sólo con IV > 0, igual que el GEX; los demás, con cualquier evento.
        private static bool SweepComplete(JObject it) =>
            it["eventType"]?.ToString() != "Greeks" || ChainSnapshotAssembler.D(it["volatility"]) > 0;

        private static double Lap(Stopwatch sw) => Math.Round(sw.Elapsed.TotalSeconds, 1);
    }
}
