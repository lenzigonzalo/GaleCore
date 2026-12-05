using DataFeed.Application.App.Shared;
using DataFeed.Infrastructure.Providers.Tastytrade;
using DataFeed.Repositories;
using DataFeed.Repositories.Entities;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging;

namespace DataFeed.Application.App.Brokers
{
    /// <summary>Acceso a <c>portfolio_snapshots</c> y a los usuarios con brokers; existe para probar sin base (WS-0120).</summary>
    public interface IPortfolioSnapshotStore
    {
        /// <summary>Usuarios con al menos un broker conectado: credencial guardada en <c>user_brokers</c> o Tastytrade vinculado.</summary>
        Task<IReadOnlyList<Guid>> ListUsersWithBrokersAsync(CancellationToken ct);

        Task<bool> HasSnapshotAsync(Guid userId, DateOnly date, CancellationToken ct);

        /// <summary>Guarda las filas del día; si ya había del mismo (usuario, día, broker), las reemplaza.</summary>
        Task SaveAsync(IReadOnlyList<SnapshotRecord> rows, DateTime now, CancellationToken ct);

        /// <summary>Filas del usuario entre las dos fechas (inclusive; null = sin tope), por fecha y broker.</summary>
        Task<IReadOnlyList<SnapshotRecord>> LoadAsync(Guid userId, DateOnly? from, DateOnly? to, CancellationToken ct);

        /// <summary>Las últimas <paramref name="count"/> fechas con foto del usuario, de la más nueva a la más vieja.</summary>
        Task<IReadOnlyList<DateOnly>> LatestDatesAsync(Guid userId, int count, CancellationToken ct);
    }

    public sealed class EfPortfolioSnapshotStore : IPortfolioSnapshotStore
    {
        private readonly Func<GaleCoreDbContext> _newContext;

        public EfPortfolioSnapshotStore(Func<GaleCoreDbContext> newContext) => _newContext = newContext;

        public async Task<IReadOnlyList<Guid>> ListUsersWithBrokersAsync(CancellationToken ct)
        {
            await using var db = _newContext();
            var withSecret = await db.UserBrokers.AsNoTracking().Where(x => x.SecretCipher != null && x.SecretCipher != "")
                .Select(x => x.UserId).Distinct().ToListAsync(ct);
            var withTastytrade = await db.Accounts.AsNoTracking().Select(a => a.UserId).Distinct().ToListAsync(ct);
            return withSecret.Union(withTastytrade).ToList();
        }

        public async Task<bool> HasSnapshotAsync(Guid userId, DateOnly date, CancellationToken ct)
        {
            await using var db = _newContext();
            return await db.PortfolioSnapshots.AsNoTracking().AnyAsync(x => x.UserId == userId && x.Date == date, ct);
        }

        public async Task SaveAsync(IReadOnlyList<SnapshotRecord> rows, DateTime now, CancellationToken ct)
        {
            if (rows.Count == 0) return;
            await using var db = _newContext();
            foreach (var r in rows)
            {
                var row = await db.PortfolioSnapshots.FirstOrDefaultAsync(x => x.UserId == r.UserId && x.Date == r.Date && x.BrokerId == r.BrokerId, ct);
                if (row == null)
                {
                    row = new PortfolioSnapshot { UserId = r.UserId, Date = r.Date, BrokerId = r.BrokerId };
                    db.PortfolioSnapshots.Add(row);
                }
                row.AsOf = r.AsOf;
                row.ReportDate = r.ReportDate;
                row.Status = r.Status;
                row.Payload = r.Payload;
                row.CreatedAt = now;
            }
            await db.SaveChangesAsync(ct);
        }

        public async Task<IReadOnlyList<SnapshotRecord>> LoadAsync(Guid userId, DateOnly? from, DateOnly? to, CancellationToken ct)
        {
            await using var db = _newContext();
            var query = db.PortfolioSnapshots.AsNoTracking().Where(x => x.UserId == userId);
            if (from is { } f) query = query.Where(x => x.Date >= f);
            if (to is { } t) query = query.Where(x => x.Date <= t);
            var rows = await query.OrderBy(x => x.Date).ThenBy(x => x.BrokerId).ToListAsync(ct);
            return rows.Select(x => new SnapshotRecord(x.UserId, x.Date, x.BrokerId, x.AsOf, x.ReportDate, x.Status, x.Payload)).ToList();
        }

        public async Task<IReadOnlyList<DateOnly>> LatestDatesAsync(Guid userId, int count, CancellationToken ct)
        {
            await using var db = _newContext();
            return await db.PortfolioSnapshots.AsNoTracking().Where(x => x.UserId == userId)
                .Select(x => x.Date).Distinct().OrderByDescending(d => d).Take(count).ToListAsync(ct);
        }
    }

    /// <summary>
    /// Toma la foto diaria de la cartera (WS-0120): para cada usuario con brokers y sin foto del día, corre «como» ese usuario (para que
    /// Tastytrade use su credencial y no la de sistema), pide el consolidado y guarda una fila por broker. El fallo de un usuario no corta a
    /// los otros. Los logs no llevan montos, símbolos ni credenciales.
    /// </summary>
    public sealed class PortfolioSnapshotRunner
    {
        /// <summary>Hora de Nueva York desde la que se toma la foto (cierre de la rueda más un margen).</summary>
        public static readonly TimeSpan SnapshotTime = new(17, 0, 0);

        private readonly BrokersService _brokers;
        private readonly IPortfolioSnapshotStore? _store;
        private readonly ILogger<PortfolioSnapshotRunner> _logger;
        private readonly Func<DateTime> _now;
        private readonly HashSet<Guid> _nothingToSave = new();
        private DateOnly? _nothingToSaveDate;

        public PortfolioSnapshotRunner(BrokersService brokers, IPortfolioSnapshotStore? store, ILogger<PortfolioSnapshotRunner> logger, Func<DateTime>? now = null)
        {
            _brokers = brokers;
            _store = store;
            _logger = logger;
            _now = now ?? (() => DateTime.UtcNow);
        }

        /// <summary>
        /// El día de NY cuya foto toca tomar ahora: días hábiles (lunes a viernes) y desde las 17:00 de Nueva York. Null si no toca.
        /// Los feriados no se descuentan: ese día el broker devuelve lo mismo que el anterior y no hay operaciones que ver.
        /// </summary>
        public static DateOnly? DueDate(DateTimeOffset nowUtc)
        {
            var et = CascadeUtils.NowEt(nowUtc);
            if (et.DayOfWeek is DayOfWeek.Saturday or DayOfWeek.Sunday) return null;
            return et.TimeOfDay >= SnapshotTime ? DateOnly.FromDateTime(et) : null;
        }

        /// <summary>Toma la foto de <paramref name="date"/> a los usuarios que no la tienen. Devuelve cuántos usuarios se guardaron.</summary>
        public async Task<int> RunAsync(DateOnly date, CancellationToken ct)
        {
            if (_store == null) return 0; // sin base no hay dónde guardar
            IReadOnlyList<Guid> users;
            try { users = await _store.ListUsersWithBrokersAsync(ct); }
            catch (Exception ex) when (ex is not OperationCanceledException)
            {
                _logger.LogWarning("PortfolioSnapshot: no se pudo listar los usuarios ({Type}).", ex.GetType().Name);
                return 0;
            }

            if (_nothingToSaveDate != date) { _nothingToSave.Clear(); _nothingToSaveDate = date; }
            var saved = 0;
            foreach (var userId in users)
            {
                ct.ThrowIfCancellationRequested();
                try
                {
                    // Un usuario sin nada para guardar ese día no se vuelve a consultar en cada tick hasta medianoche.
                    if (_nothingToSave.Contains(userId)) continue;
                    if (await _store.HasSnapshotAsync(userId, date, ct)) continue;
                    if (await SnapshotUserAsync(userId, date, ct)) saved++;
                }
                catch (OperationCanceledException) when (ct.IsCancellationRequested) { throw; }
                catch (Exception ex)
                {
                    // Sólo el tipo: el mensaje podría arrastrar datos de la cuenta.
                    _logger.LogWarning("PortfolioSnapshot: falló la foto de un usuario ({Type}); se sigue con los demás.", ex.GetType().Name);
                }
            }
            _logger.LogInformation("PortfolioSnapshot {Date}: {Saved} usuario(s) guardados de {Total}.", PortfolioHistory.Format(date), saved, users.Count);
            return saved;
        }

        private async Task<bool> SnapshotUserAsync(Guid userId, DateOnly date, CancellationToken ct)
        {
            ConsolidatedPortfolioResponse consolidated;
            using (CurrentUserScope.RunAs(userId))
                consolidated = await _brokers.GetConsolidatedAsync(userId, ct);

            var rows = PortfolioHistory.PlanRows(userId, date, consolidated);
            if (rows.Count == 0) { _nothingToSave.Add(userId); return false; }
            await _store!.SaveAsync(rows, _now(), ct);
            return true;
        }
    }
}
