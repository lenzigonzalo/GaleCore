using System.Text;
using Microsoft.Extensions.Logging;
using Newtonsoft.Json;

namespace DataFeed.Application.App.ChainSnapshot
{
    /// <summary>La foto de un día: sacarla, reintentar mientras el mercado siga abierto y guardarla en Storage.</summary>
    public class ChainSnapshotDay
    {
        private const int MaxAttempts = 3;

        private readonly ChainSnapshotStorage _storage;
        private readonly ILogger<ChainSnapshotDay> _logger;
        private readonly TimeProvider _clock;

        public ChainSnapshotDay(ChainSnapshotStorage storage, ILogger<ChainSnapshotDay> logger, TimeProvider? clock = null)
        {
            _storage = storage; _logger = logger; _clock = clock ?? TimeProvider.System;
        }

        private DateTime Now => _clock.GetUtcNow().UtcDateTime;

        /// <summary>Todos los intentos de un día. true si quedó guardada una foto completa.</summary>
        public async Task<bool> RunAsync(string symbol, ChainSnapshotSession day, Func<CancellationToken, Task<ChainSnapshotReport>> capture, TimeSpan pause, CancellationToken ct)
        {
            var name = $"{symbol}/{day.Date:yyyy}/{day.Date:yyyy-MM-dd}";
            for (int attempt = 1; attempt <= MaxAttempts; attempt++)
            {
                if (attempt > 1) await Task.Delay(pause, ct);
                try
                {
                    // El .json se guarda último: si está, la foto de ese día está entera.
                    if (await _storage.ReadAsync(name + ".json", ct) != null) return true;
                    if (Now >= day.CloseUtc) break;

                    var report = await capture(ct);
                    // Una foto que terminó con el mercado cerrado mezcla precios de adentro y de afuera de la rueda.
                    if (Now > day.CloseUtc)
                    {
                        report.Status = ChainSnapshotReporter.Partial;
                        report.Notes.Add("Terminó después del cierre.");
                    }
                    var complete = report.Status == ChainSnapshotReporter.Complete;
                    var target = complete ? name : $"{name}.partial-{report.GeneratedUtc:HHmmss}";
                    await SaveAsync(target, report, pause, ct);
                    _logger.LogInformation("Foto de la cadena {Date}: {Status}, {Contracts} contratos, {Seconds} s, {Bytes} bytes. {Notes}",
                        day.Date, report.Status, report.Contracts, report.TotalSeconds, report.ParquetBytes, string.Join(" ", report.Notes));
                    if (complete) return true;
                }
                catch (OperationCanceledException) when (ct.IsCancellationRequested) { throw; }
                catch (Exception ex) { _logger.LogWarning("Foto de la cadena {Date}, intento {Attempt}: {Error}", day.Date, attempt, ex.Message); }
            }
            _logger.LogError("Foto de la cadena {Date}: no quedó guardada una foto completa.", day.Date);
            return false;
        }

        // La subida se reintenta aparte: la foto ya está sacada y no se vuelve a pedir por una falla de red.
        private async Task SaveAsync(string name, ChainSnapshotReport report, TimeSpan pause, CancellationToken ct)
        {
            var parquet = await File.ReadAllBytesAsync(report.ParquetPath!, ct);
            var json = Encoding.UTF8.GetBytes(JsonConvert.SerializeObject(new
            {
                report.Symbol, report.GeneratedUtc, report.Status, report.Notes, report.Contracts, report.Expirations, report.TotalSeconds,
                report.GateWaitSeconds, report.GateHeldSeconds, report.PeakSubscriptions, report.ParquetBytes, report.Sha256,
                report.SpotMin, report.SpotMax, report.GreeksTimes, report.BatchWallClock,
                Coverage = report.Coverage.ToDictionary(c => c.Key, c => c.Value.Overall.Pct),
            }));
            for (int attempt = 1; ; attempt++)
            {
                try
                {
                    await _storage.SaveAsync(name + ".parquet", parquet, "application/vnd.apache.parquet", ct);
                    await _storage.SaveAsync(name + ".json", json, "application/json", ct);
                    return;
                }
                catch (HttpRequestException) when (attempt < MaxAttempts) { await Task.Delay(pause, ct); }
            }
        }
    }
}
