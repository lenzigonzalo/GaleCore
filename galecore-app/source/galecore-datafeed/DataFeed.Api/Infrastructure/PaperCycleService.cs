using DataFeed.Application.App.Trade;

namespace DataFeed.Api.Infrastructure
{
    /// <summary>
    /// Reloj del ciclo en paper (WS-0157). Apagado de fábrica: lo prende un owner desde la pantalla y el interruptor queda guardado.
    /// Apagado y sin posición no pide ningún dato. Prendido, con la bolsa abierta: evalúa entradas a las 10:05, 12:00 y 14:30 de Nueva
    /// York y, si hay una posición u orden, la revisa cada 5 minutos (una orden viva, cada minuto; si quedó viva al cierre, se sigue consultando). No usa ningún modelo de lenguaje.
    /// </summary>
    public class PaperCycleService(PaperCycle cycle, ILogger<PaperCycleService> logger) : BackgroundService
    {
        private static readonly TimeSpan Tick = TimeSpan.FromMinutes(1), Manage = TimeSpan.FromMinutes(5);

        protected override async Task ExecuteAsync(CancellationToken stoppingToken)
        {
            var managed = DateTime.MinValue;
            try
            {
                await Task.Delay(TimeSpan.FromSeconds(40), stoppingToken);   // DXLink tiene que completar el saludo
                using var timer = new PeriodicTimer(Tick);
                do
                {
                    try
                    {
                        var now = DateTime.UtcNow;
                        bool open = TradeMarket.Phase(now) == "abierto";
                        if (!open && !cycle.HasPending) continue;
                        var ny = TradeMarket.TimeNy(now);
                        bool slot = open && cycle.Enabled && PaperCycle.EntrySlots.Any(s => ny >= s && ny < s + Tick * 3);
                        bool follow = cycle.HasWork && now - managed >= (open && cycle.HasPending ? Tick : Manage);
                        if (!slot && !follow) continue;
                        if (follow) managed = now;
                        await cycle.RunAsync(false, null, stoppingToken);
                    }
                    catch (Exception ex) when (ex is not OperationCanceledException) { logger.LogError(ex, "Reloj del ciclo en paper"); }
                } while (await timer.WaitForNextTickAsync(stoppingToken));
            }
            catch (OperationCanceledException) { /* apagado de la API */ }
        }
    }
}
