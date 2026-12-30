using System.Globalization;
using Microsoft.Extensions.Logging;

namespace DataFeed.Application.App.Trade;

/// <summary>El tablero de hoy: junta lo que <see cref="TradeMarket"/> lee, dice qué falta y de cuándo es cada cosa, y guarda uno por rueda.</summary>
public class TradeStateService(TradeMarket market, TradeFiles files, ILogger<TradeStateService> logger, TimeProvider? clock = null)
{
    /// <summary>Cuántos días para adelante se leen los eventos.</summary>
    public const int EventDays = 60;
    private DateTime Now => (clock ?? TimeProvider.System).GetUtcNow().UtcDateTime;
    private readonly SemaphoreSlim _lock = new(1, 1);
    private (DateTime At, TradeState State) _last;
    private static readonly TimeSpan Ttl = TimeSpan.FromSeconds(110);
    /// <summary>El último tablero armado, sin pedir nada: para lo que sólo necesita saber qué situaciones había.</summary>
    public TradeState? Last => _last.State;

    private Tuple<TradeState, TradeIntelligenceView>? _intelligence;

    /// <summary>La lectura del tablero vigente. Se calcula una vez por tablero y no pide nada nuevo.</summary>
    public async Task<TradeIntelligenceView> IntelligenceAsync(CancellationToken ct)
    {
        var state = await LiveAsync(ct);
        if (_intelligence is { } known && ReferenceEquals(known.Item1, state)) return known.Item2;
        var view = TradeIntelligence.Build(state, files.SkewHistory()); _intelligence = Tuple.Create(state, view);
        return view;
    }

    public async Task<TradeState> LiveAsync(CancellationToken ct, bool fresh = false)
    {
        if (!fresh && _last.State != null && Now - _last.At < Ttl) return _last.State;
        await _lock.WaitAsync(ct);
        try
        {
            if (!fresh && _last.State != null && Now - _last.At < Ttl) return _last.State;
            var now = Now;
            var phase = TradeMarket.Phase(now);
            var today = TradeMarket.TodayNy(now);
            var (bars, barsAt, notes) = await market.BarsAsync(ct);
            var spot = Spot(bars);
            // Cadena, vencimientos y calendario no dependen entre sí: van a la vez.
            var chaining = market.ChainAsync(spot, null, ct); var terming = market.TermAsync(spot, ct);
            var eventing = market.EventsAsync(today, today.AddDays(EventDays), true, ct);
            await Task.WhenAll(new Task[] { chaining, terming, eventing }.Select(t => t.ContinueWith(_ => { }, TaskScheduler.Default)));
            var state = Compose(now, bars, barsAt, notes, false, chaining, terming, eventing);
            _last = (Now, state);
            files.SaveDaily(state, chaining.IsCompletedSuccessfully ? chaining.Result : null);
            return state;
        }
        finally { _lock.Release(); }
    }

    private static double Spot(Dictionary<string, List<DailyBar>> bars) =>
        bars.TryGetValue(TradeUniverse.Spy, out var spy) && spy.Count > 0 ? spy[^1].Close : throw new InvalidOperationException("No hay precios diarios de SPY.");

    private (double Spot, Task<List<ExpirySummary>>? Read) _terming;
    private (DateOnly Day, DateTime At, Task<(List<TradeEvent> Events, List<string> Missing)>? Read) _calendar;
    internal TimeSpan ScreenWait { get; init; } = TimeSpan.FromMilliseconds(500);

    /// <summary>El calendario, una lectura compartida por rueda; una que falló o a la que le faltaron fuentes se vuelve a pedir.</summary>
    public Task<(List<TradeEvent> Events, List<string> Missing)> CalendarAsync()
    {
        var today = TradeMarket.TodayNy(Now); var (day, at, read) = _calendar;
        bool failed = read is { IsCompleted: true } && (!read.IsCompletedSuccessfully || read.Result.Missing.Any(m => m.Contains("no respondió")));
        if (read == null || day != today || failed && Now - at > TimeSpan.FromMinutes(1))
            _calendar = (today, Now, read = market.EventsAsync(today, today.AddDays(EventDays), true, CancellationToken.None));
        return read;
    }

    /// <summary>
    /// El tablero para la pantalla: precio y velas sin esperar; cadena, vencimientos y calendario, lo que llegue en <see cref="ScreenWait"/>. Lo que falta
    /// dice «cargando», sigue leyéndose y ese tablero incompleto no se guarda ni lo usa nadie más.
    /// </summary>
    public async Task<TradeState> ScreenAsync(CancellationToken ct)
    {
        if (_last.State != null && Now - _last.At < Ttl) return _last.State;
        var now = Now;
        var (bars, barsAt, notes) = await market.QuickBarsAsync(ct);
        var spot = Spot(bars);
        var chaining = market.ScreenChainAsync(spot, null, CancellationToken.None);
        var (termSpot, terming) = _terming;
        if (termSpot != spot || terming is not { IsCompleted: false })
            _terming = (spot, terming = market.TermAsync(spot, CancellationToken.None));
        var eventing = CalendarAsync();
        await Task.WhenAny(Task.WhenAll(chaining, terming, eventing), Task.Delay(ScreenWait, ct));
        var state = Compose(now, bars, barsAt, notes, DateTime.UtcNow - barsAt > TimeSpan.FromMinutes(1), chaining, terming, eventing);
        if (state.Health.All(h => h.Note?.Contains("cargando") != true))
        {
            _last = (Now, state);
            files.SaveDaily(state, chaining.IsCompletedSuccessfully ? chaining.Result : null);
        }
        return state;
    }

    private TradeState Compose(DateTime now, Dictionary<string, List<DailyBar>> bars, DateTime barsAt, List<string> notes, bool loading,
        Task<TradeChain> chaining, Task<List<ExpirySummary>> terming, Task<(List<TradeEvent> Events, List<string> Missing)> eventing)
    {
            var phase = TradeMarket.Phase(now);
            var today = TradeMarket.TodayNy(now);
            var spy = bars[TradeUniverse.Spy];
            var session = spy[^1].Date;
            var health = new List<SourceHealth>(); var missing = new List<string>();
            bool behind = phase is "abierto" or "después" && session != today.ToString("yyyy-MM-dd", CultureInfo.InvariantCulture);
            // Con la rueda abierta, velas de una lectura vieja no son el precio de ahora.
            health.Add(new("Precio diario de SPY", behind || loading && phase == "abierto" ? "stale" : "ok", session,
                loading ? "velas guardadas; cargando las nuevas" : behind ? "falta la vela de hoy" : null));
            var late = TradeUniverse.All.Where(s => s.Symbol != "SPY" && (!bars.TryGetValue(s.Symbol, out var b) || b.Count == 0 || string.CompareOrdinal(b[^1].Date, session) < 0)).ToList();
            health.Add(new("Resto del mercado", late.Count == 0 ? "ok" : late.Count > 8 ? "stale" : "delayed", barsAt.ToString("o"),
                late.Count == 0 ? $"{TradeUniverse.All.Count - 1} series al día" : "sin vela de esta rueda: " + string.Join(", ", late.Select(l => l.Symbol))));
            if (notes.Count > 0) health.Add(new("Datos descartados o en duda", "delayed", null, string.Join("; ", notes)));

            TradeChain? chain = null; var term = new List<ExpirySummary>(); var events = new List<TradeEvent>();
            if (chaining.IsCompletedSuccessfully)
            {
                chain = chaining.Result;
                int quoted = chain.Rows.Count(r => r.Quoted);
                health.Add(new("Opciones de 30 a 45 días", phase != "abierto" ? "delayed" : quoted < chain.Rows.Count * 0.8 ? "stale" : "ok", chain.AsOf?.ToString("o"),
                    phase != "abierto" && !chain.Loading ? "mercado cerrado: último valor publicado" : string.Join(" ", chain.Notes) is { Length: > 0 } t ? t : null));
            }
            else if (!chaining.IsCompleted) health.Add(new("Opciones de 30 a 45 días", "missing", null, "cargando"));
            else
            {
                logger.LogWarning(chaining.Exception, "GaleCore Trade: sin cadena");
                health.Add(new("Opciones de 30 a 45 días", "missing", null, "la cadena no respondió"));
            }
            if (terming.IsCompletedSuccessfully) term = terming.Result;
            else if (!terming.IsCompleted) { health.Add(new("Volatilidad por vencimiento", "missing", null, "cargando")); missing.Add("Volatilidad por vencimiento: cargando."); }
            else { logger.LogWarning(terming.Exception, "GaleCore Trade: sin estructura temporal"); missing.Add("Volatilidad por vencimiento: la fuente no respondió."); }
            if (eventing.IsCompletedSuccessfully)
            {
                events = eventing.Result.Events;
                missing.AddRange(eventing.Result.Missing);
                health.Add(new("Calendario", eventing.Result.Missing.Count > 1 ? "delayed" : "ok", today.ToString("yyyy-MM-dd"), null));
            }
            else
            {
                health.Add(new("Calendario", "missing", null, eventing.IsCompleted ? "el calendario no respondió" : "cargando"));
                missing.Add(eventing.IsCompleted ? "Fechas de eventos: el calendario no respondió." : "Fechas de eventos: cargando.");
            }
            missing.Add("Amplitud por acción, $TICK y flujo comprador o vendedor de opciones: no hay fuente.");
            missing.Add("Historia propia de asimetría y de volumen de opciones después de dic-2025: se junta desde hoy.");

            return TradeStateBuilder.Build(new TradeInput
            {
                Bars = bars, GeneratedAt = now, Partial = phase == "abierto" && !behind, MarketPhase = phase,
                Chain = chain, Term = term, Events = events, Health = health, Missing = missing,
            });
    }
}
