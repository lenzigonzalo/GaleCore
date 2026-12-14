using DataFeed.Application.App.Shared;
using Microsoft.Extensions.Logging;

namespace DataFeed.Application.App.Brokers
{
    /// <summary>
    /// Consultas sobre la cartera guardada y en vivo (WS-0120): operaciones aproximadas, efectivo ocioso, historia del total y exposición
    /// por subyacente. Los cálculos están en <see cref="PortfolioHistory"/>; acá sólo se lee lo necesario (fotos, consolidado, delta y precio
    /// del subyacente de GaleCore) y se arma la respuesta. Sin base, las consultas con fotos salen vacías con su motivo.
    /// </summary>
    public sealed class PortfolioInsightsService
    {
        /// <summary>Ventana del efectivo ocioso: más allá de esto sale «al menos».</summary>
        public const int IdleCashWindowDays = 400;
        public const int MaxHistoryDays = 730;
        public const int DefaultHistoryDays = 90;
        private const int MaxParallelGreeks = 4;

        private readonly BrokersService _brokers;
        private readonly IPortfolioSnapshotStore? _store;
        private readonly Func<string, CancellationToken, Task<decimal?>> _optionDelta;
        private readonly Func<string, CancellationToken, Task<decimal?>> _underlyingPrice;
        private readonly Func<DateOnly> _today;
        private readonly ILogger<PortfolioInsightsService> _logger;

        /// <param name="optionDelta">Delta de una opción (OCC de 21 caracteres) de GaleCore; null si no hay.</param>
        /// <param name="underlyingPrice">Precio del subyacente de GaleCore; null si no hay.</param>
        public PortfolioInsightsService(BrokersService brokers, IPortfolioSnapshotStore? store,
            Func<string, CancellationToken, Task<decimal?>> optionDelta, Func<string, CancellationToken, Task<decimal?>> underlyingPrice,
            ILogger<PortfolioInsightsService> logger, Func<DateOnly>? today = null)
        {
            _brokers = brokers;
            _store = store;
            _optionDelta = optionDelta;
            _underlyingPrice = underlyingPrice;
            _logger = logger;
            _today = today ?? (() => DateOnly.FromDateTime(CascadeUtils.TodayEt()));
        }

        public const string NoStoreNote = "Este servidor no guarda fotos de la cartera.";

        /// <summary>Cambios entre dos fotos. Sin fechas: las dos últimas del usuario.</summary>
        public async Task<PortfolioChangesResponse> ChangesAsync(Guid userId, DateOnly? from, DateOnly? to, CancellationToken ct)
        {
            if (_store == null) return PortfolioHistory.NoChanges(NoStoreNote);
            var dates = await _store.LatestDatesAsync(userId, 400, ct);
            if (dates.Count == 0) return PortfolioHistory.NoChanges("Todavía no hay fotos de la cartera.");
            if (from == null && to == null && dates.Count < 2)
                return PortfolioHistory.NoChanges("Hace falta tener al menos dos fotos de la cartera para comparar; todavía hay una.");
            // Sin fechas: las dos últimas. Con una sola, la otra se completa con la foto más nueva o la anterior a «to».
            var toDate = to ?? dates[0];
            DateOnly fromDate;
            if (from is { } f) fromDate = f;
            else
            {
                var previous = dates.Where(d => d < toDate).Select(d => (DateOnly?)d).FirstOrDefault();
                if (previous == null) return PortfolioHistory.NoChanges("No hay una foto anterior a esa fecha para comparar.");
                fromDate = previous.Value;
            }
            if (fromDate >= toDate) return PortfolioHistory.NoChanges("La fecha «from» tiene que ser anterior a «to».");

            var rows = await _store.LoadAsync(userId, fromDate, toDate, ct);
            var a = rows.Where(r => r.Date == fromDate).ToList();
            var b = rows.Where(r => r.Date == toDate).ToList();
            if (a.Count == 0 || b.Count == 0)
                return PortfolioHistory.NoChanges($"No hay foto el {PortfolioHistory.Format(a.Count == 0 ? fromDate : toDate)}; las fechas con foto salen sin parámetros (las dos últimas).");
            return PortfolioHistory.Changes(fromDate, a, toDate, b);
        }

        public async Task<IdleCashResponse> IdleCashAsync(Guid userId, CancellationToken ct)
        {
            if (_store == null) return new IdleCashResponse { Note = NoStoreNote };
            var rows = await _store.LoadAsync(userId, _today().AddDays(-IdleCashWindowDays), null, ct);
            return PortfolioHistory.IdleCash(rows);
        }

        public async Task<PortfolioHistoryResponse> HistoryAsync(Guid userId, int? days, CancellationToken ct)
        {
            if (_store == null) return new PortfolioHistoryResponse { Note = NoStoreNote };
            var n = Math.Clamp(days ?? DefaultHistoryDays, 1, MaxHistoryDays);
            var rows = await _store.LoadAsync(userId, _today().AddDays(-n), null, ct);
            return PortfolioHistory.History(rows);
        }

        /// <summary>Exposición en vivo a un subyacente. Los deltas y el precio se piden a GaleCore sólo si hay opciones de ese subyacente.</summary>
        public async Task<ExposureResponse> ExposureAsync(Guid userId, string underlying, CancellationToken ct)
        {
            var consolidated = await _brokers.GetConsolidatedAsync(userId, ct);
            var options = PortfolioHistory.OptionsOn(consolidated, underlying);
            var deltas = new Dictionary<string, decimal?>();
            decimal? price = null;
            if (options.Count > 0)
            {
                price = await SafeAsync(() => _underlyingPrice(underlying, ct));
                using var gate = new SemaphoreSlim(MaxParallelGreeks);
                var symbols = options.Select(o => o.OptionSymbol).OfType<string>().Distinct().ToList();
                var results = await Task.WhenAll(symbols.Select(async symbol =>
                {
                    await gate.WaitAsync(ct);
                    try { return (symbol, delta: await SafeAsync(() => _optionDelta(symbol, ct))); }
                    finally { gate.Release(); }
                }));
                foreach (var (symbol, delta) in results) deltas[symbol] = delta;
            }
            return PortfolioHistory.Exposure(underlying, consolidated, deltas, price);
        }

        /// <summary>
        /// Exposición de toda la cartera, una fila por subyacente (WS-0130). Deltas y precios sólo de lo que tiene opciones.
        /// Con <paramref name="broker"/>, sólo esa cuenta y en % de su valor (el detalle tiene la misma forma con cualquier filtro).
        /// </summary>
        public async Task<PortfolioExposureResponse> ExposureAllAsync(Guid userId, CancellationToken ct, string? broker = null)
        {
            var consolidated = await _brokers.GetConsolidatedAsync(userId, ct);
            if (broker != null) consolidated = PortfolioConsolidator.OnlyBroker(consolidated, broker);
            var options = consolidated.Positions.Where(p => PortfolioHistory.IsOption(p) && p.Underlying != null).ToList();
            using var gate = new SemaphoreSlim(MaxParallelGreeks);
            async Task<(string Key, decimal? Value)> Read(string key, Func<string, CancellationToken, Task<decimal?>> read)
            {
                await gate.WaitAsync(ct);
                try { return (key, await SafeAsync(() => read(key, ct))); }
                finally { gate.Release(); }
            }
            var priceTasks = options.Select(PortfolioHistory.UnderlyingOf).Distinct().Select(u => Read(u, _underlyingPrice)).ToList();
            var deltaTasks = options.Select(o => o.OptionSymbol).OfType<string>().Distinct().Select(s => Read(s, _optionDelta)).ToList();
            var prices = (await Task.WhenAll(priceTasks)).ToDictionary(x => x.Key, x => x.Value);
            var deltas = (await Task.WhenAll(deltaTasks)).ToDictionary(x => x.Key, x => x.Value);
            return PortfolioHistory.ExposureAll(consolidated, deltas, prices);
        }

        /// <summary>Un dato de mercado que falla es un dato que falta (queda en «missing»), no una caída de toda la consulta.</summary>
        private async Task<decimal?> SafeAsync(Func<Task<decimal?>> read)
        {
            try { return await read(); }
            catch (Exception ex) when (ex is not OperationCanceledException)
            {
                _logger.LogWarning("Portfolio: no se pudo leer un dato de mercado para la exposición ({Type}).", ex.GetType().Name);
                return null;
            }
        }
    }
}
