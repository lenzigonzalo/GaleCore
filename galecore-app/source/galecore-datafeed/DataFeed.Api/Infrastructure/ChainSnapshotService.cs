using DataFeed.Application.App.ChainSnapshot;
using MediatR;

namespace DataFeed.Api.Infrastructure
{
    /// <summary>
    /// Saca la foto diaria de la cadena de SPY y la guarda en Storage (WS-0155). Duerme hasta la hora de la próxima rueda, no mira
    /// el reloj. Si la API arranca con la ventana abierta, la saca en ese momento. Una foto completa por día; una parcial se
    /// guarda con otro nombre y se reintenta mientras el mercado siga abierto.
    /// </summary>
    public class ChainSnapshotService : BackgroundService
    {
        // Id declarado en services[] de galecore_rules_core.json.
        private const string ServiceId = "chain_snapshot";
        private const string Symbol = "SPY";

        private readonly IServiceScopeFactory _scopes;
        private readonly PlatformServiceSwitch _switch;
        private readonly ChainSnapshotDay _day;
        private readonly ILogger<ChainSnapshotService> _logger;

        public ChainSnapshotService(IServiceScopeFactory scopes, PlatformServiceSwitch @switch, ChainSnapshotDay day, ILogger<ChainSnapshotService> logger)
        {
            _scopes = scopes; _switch = @switch; _day = day; _logger = logger;
        }

        protected override async Task ExecuteAsync(CancellationToken ct)
        {
            try
            {
                await Task.Delay(TimeSpan.FromSeconds(60), ct);   // que DXLink termine de conectar
                DateOnly? done = null;
                while (true)
                {
                    if (ChainSnapshotSchedule.Next(DateTime.UtcNow, done) is not { } next)
                    {
                        _logger.LogError("Foto de la cadena: no hay próxima rueda en NyseCalendar; falta cargar el año siguiente.");
                        return;
                    }
                    var wait = next.StartUtc - DateTime.UtcNow;
                    if (wait > TimeSpan.Zero) await Task.Delay(wait, ct);
                    // El interruptor se mira a la hora de la foto: apagarlo no necesita reiniciar.
                    if (_switch.IsEnabled(ServiceId))
                        await _day.RunAsync(Symbol, next, async token =>
                        {
                            using var scope = _scopes.CreateScope();
                            return await scope.ServiceProvider.GetRequiredService<IMediator>().Send(new ChainSnapshotProbeRequest { Symbol = Symbol }, token);
                        }, TimeSpan.FromSeconds(20), ct);
                    done = next.Date;
                }
            }
            catch (OperationCanceledException) when (ct.IsCancellationRequested) { }
        }
    }
}
