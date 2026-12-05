using DataFeed.Application.App.Brokers;

namespace DataFeed.Api.Infrastructure
{
    /// <summary>
    /// Servicio hosted que guarda la foto diaria de la cartera de cada usuario con brokers (WS-0120) en <c>portfolio_snapshots</c>:
    /// días hábiles de Nueva York y desde las 17:00, una vez por usuario y día. Revisa cada 30 minutos si falta alguna foto; la lógica
    /// (a quién, qué guardar, correr «como» el usuario) está en <see cref="PortfolioSnapshotRunner"/>. Un fallo no corta el servicio.
    /// </summary>
    public class PortfolioSnapshotService : BackgroundService
    {
        private readonly PortfolioSnapshotRunner _runner;
        private readonly PlatformServiceSwitch _switch;
        private readonly ILogger<PortfolioSnapshotService> _logger;

        private const int CheckIntervalMs = 30 * 60 * 1000; // 30 min

        // Id declarado en services[] de galecore_rules_core.json.
        private const string ServiceId = "portfolio_snapshot";

        public PortfolioSnapshotService(PortfolioSnapshotRunner runner, PlatformServiceSwitch @switch, ILogger<PortfolioSnapshotService> logger)
        {
            _runner = runner;
            _switch = @switch;
            _logger = logger;
        }

        protected override async Task ExecuteAsync(CancellationToken stoppingToken)
        {
            _logger.LogInformation("PortfolioSnapshotService iniciado — foto diaria de la cartera (días hábiles, desde las 17:00 NY)");
            try { await Task.Delay(TimeSpan.FromSeconds(90), stoppingToken); } catch (OperationCanceledException) { return; }

            while (!stoppingToken.IsCancellationRequested)
            {
                try
                {
                    // Se relee en cada tick: apagarlo desde el front corta las fotos sin reiniciar la API.
                    if (_switch.IsEnabled(ServiceId) && PortfolioSnapshotRunner.DueDate(DateTimeOffset.UtcNow) is { } date)
                        await _runner.RunAsync(date, stoppingToken);
                }
                catch (OperationCanceledException) when (stoppingToken.IsCancellationRequested) { break; }
                catch (Exception ex) { _logger.LogError("Error en PortfolioSnapshotService tick ({Type})", ex.GetType().Name); }

                try { await Task.Delay(CheckIntervalMs, stoppingToken); } catch (OperationCanceledException) { break; }
            }
            _logger.LogInformation("PortfolioSnapshotService detenido");
        }
    }
}
