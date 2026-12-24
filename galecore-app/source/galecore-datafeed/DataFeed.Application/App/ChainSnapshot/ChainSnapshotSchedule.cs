using DataFeed.Application.App.Shared;

namespace DataFeed.Application.App.ChainSnapshot
{
    /// <summary>A qué hora se saca la foto: 20 minutos antes del cierre, así termina con el mercado abierto.</summary>
    public static class ChainSnapshotSchedule
    {
        public static readonly TimeSpan NormalStart = new(15, 40, 0);
        public static readonly TimeSpan EarlyCloseStart = new(12, 40, 0);

        /// <summary>Instante UTC de la foto de esa fecha de NY; null si no hay rueda o el año no está en el calendario.</summary>
        public static DateTime? StartUtc(DateOnly date)
        {
            if (date.DayOfWeek is DayOfWeek.Saturday or DayOfWeek.Sunday) return null;
            return NyseCalendar.Kind(date) switch
            {
                NyseDay.Normal => NyseCalendar.ToUtc(date, NormalStart),
                NyseDay.EarlyClose => NyseCalendar.ToUtc(date, EarlyCloseStart),
                _ => null,
            };
        }
    }
}
