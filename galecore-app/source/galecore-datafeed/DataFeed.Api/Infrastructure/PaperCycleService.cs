using DataFeed.Application.App.Trade;

namespace DataFeed.Api.Infrastructure
{
    /// <summary>
    /// Reloj del ciclo en paper (WS-0157). Sigue órdenes y posiciones; no propone entradas. No recorre el
    /// reloj: duerme hasta la hora que calcula <see cref="PaperCycle.NextWake(DateTime)"/> o hasta que cambie el libro. Sin posición, orden ni comisión pendiente
    /// no despierta nunca; si otra API maneja el libro, Windows avisa cuando cambia. No usa ningún modelo de lenguaje.
    /// </summary>
    public class PaperCycleService(PaperCycle cycle, ILogger<PaperCycleService> logger, TimeProvider? clock = null) : BackgroundService
    {
        private DateTime Now => (clock ?? TimeProvider.System).GetUtcNow().UtcDateTime;

        protected override async Task ExecuteAsync(CancellationToken stoppingToken)
        {
            var lastRun = DateTime.MinValue; int failures = 0;
            try
            {
                await Task.Delay(TimeSpan.FromSeconds(40), stoppingToken);   // DXLink tiene que completar el saludo
                while (true)
                {
                    try
                    {
                        var due = cycle.NextWake(lastRun);
                        var wait = due is DateTime at ? at - Now : Timeout.InfiniteTimeSpan;
                        if (due == null || wait > TimeSpan.Zero) { if (await cycle.Changed.WaitAsync(wait, stoppingToken) || due == null) continue; }
                        lastRun = Now;
                        await cycle.RunAsync(false, null, stoppingToken);
                        failures = 0;
                    }
                    catch (Exception ex) when (ex is not OperationCanceledException)
                    {
                        logger.LogError(ex, "Reloj del ciclo en paper");
                        // Con el libro ilegible no hay nada que hacer hasta que alguien lo arregle: 1, 5 y después cada 15 minutos.
                        await cycle.Changed.WaitAsync(TimeSpan.FromMinutes(Math.Min(15, Math.Pow(5, failures++))), stoppingToken);
                    }
                }
            }
            catch (OperationCanceledException) { /* apagado de la API */ }
        }
    }
}
