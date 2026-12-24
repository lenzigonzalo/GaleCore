using DataFeed.Application.App.Shared;

namespace DataFeed.Application.App.ChainSnapshot
{
    /// <summary>Una rueda: desde cuándo se saca la foto y cuándo cierra el mercado.</summary>
    public sealed record ChainSnapshotSession(DateOnly Date, DateTime StartUtc, DateTime CloseUtc);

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

        /// <summary>
        /// La próxima rueda a fotografiar: la de hoy si todavía no cerró, aunque la hora de inicio ya haya pasado, salvo que sea
        /// <paramref name="done"/>. null si el calendario se termina antes de encontrar una.
        /// </summary>
        public static ChainSnapshotSession? Next(DateTime nowUtc, DateOnly? done = null)
        {
            var today = NyseCalendar.NyDate(nowUtc);
            for (var d = today; d <= today.AddDays(10); d = d.AddDays(1))
            {
                if (d <= done || StartUtc(d) is not { } start) continue;
                var close = start.AddMinutes(20);
                if (nowUtc < close) return new ChainSnapshotSession(d, start, close);
            }
            return null;
        }
    }
}
