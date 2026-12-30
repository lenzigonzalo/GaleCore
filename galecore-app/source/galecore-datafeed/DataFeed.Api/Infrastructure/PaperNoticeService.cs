using DataFeed.Application.App.Trade;

namespace DataFeed.Api.Infrastructure
{
    /// <summary>
    /// Corre los avisos de Trade mientras vive la API. Sólo se registra con <c>Trade:Notices:Channel</c>. Es otro servicio que el del ciclo para poder avisar si
    /// ése se detiene.
    /// </summary>
    public class PaperNoticeService(PaperNotices notices) : BackgroundService
    {
        protected override Task ExecuteAsync(CancellationToken stoppingToken) => notices.RunAsync(stoppingToken);
    }
}
