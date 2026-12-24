using System.Globalization;
using Microsoft.Extensions.Logging;

namespace DataFeed.Application.App.Trade;

/// <summary>El tablero de hoy: junta lo que <see cref="TradeMarket"/> lee, dice qué falta y de cuándo es cada cosa, y guarda uno por rueda.</summary>
public class TradeStateService(TradeMarket market, TradeFiles files, ILogger<TradeStateService> logger)
{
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
        if (!fresh && _last.State != null && DateTime.UtcNow - _last.At < Ttl) return _last.State;
        await _lock.WaitAsync(ct);
        try
        {
            if (!fresh && _last.State != null && DateTime.UtcNow - _last.At < Ttl) return _last.State;
            var now = DateTime.UtcNow;
            var phase = TradeMarket.Phase(now);
            var today = TradeMarket.TodayNy(now);
            var (bars, barsAt, notes) = await market.BarsAsync(ct);
            if (!bars.TryGetValue(TradeUniverse.Spy, out var spy) || spy.Count == 0) throw new InvalidOperationException("No hay precios diarios de SPY.");
            var session = spy[^1].Date; double spot = spy[^1].Close;
            var health = new List<SourceHealth>(); var missing = new List<string>();
            bool behind = phase is "abierto" or "después" && session != today.ToString("yyyy-MM-dd", CultureInfo.InvariantCulture);
            health.Add(new("Precio diario de SPY", behind ? "stale" : "ok", session, behind ? "falta la vela de hoy" : null));
            var late = TradeUniverse.All.Where(s => s.Symbol != "SPY" && (!bars.TryGetValue(s.Symbol, out var b) || b.Count == 0 || string.CompareOrdinal(b[^1].Date, session) < 0)).ToList();
            health.Add(new("Resto del mercado", late.Count == 0 ? "ok" : late.Count > 8 ? "stale" : "delayed", barsAt.ToString("o"),
                late.Count == 0 ? $"{TradeUniverse.All.Count - 1} series al día" : "sin vela de esta rueda: " + string.Join(", ", late.Select(l => l.Symbol))));
            if (notes.Count > 0) health.Add(new("Datos descartados o en duda", "delayed", null, string.Join("; ", notes)));

            TradeChain? chain = null; var term = new List<ExpirySummary>();
            try
            {
                chain = await market.ChainAsync(spot, null, ct);
                int quoted = chain.Rows.Count(r => r.Quoted);
                health.Add(new("Opciones de 30 a 45 días", phase != "abierto" ? "delayed" : quoted < chain.Rows.Count * 0.8 ? "stale" : "ok", chain.AsOf?.ToString("o"),
                    phase != "abierto" ? "mercado cerrado: último valor publicado" : string.Join(" ", chain.Notes) is { Length: > 0 } t ? t : null));
            }
            catch (Exception ex) when (ex is not OperationCanceledException)
            {
                logger.LogWarning(ex, "GaleCore Trade: sin cadena");
                health.Add(new("Opciones de 30 a 45 días", "missing", null, "la cadena no respondió"));
            }
            try { term = await market.TermAsync(spot, ct); }
            catch (Exception ex) when (ex is not OperationCanceledException) { logger.LogWarning(ex, "GaleCore Trade: sin estructura temporal"); missing.Add("Volatilidad por vencimiento: la fuente no respondió."); }
            var (events, noEvents) = await market.EventsAsync(today, today.AddDays(60), true, ct);
            missing.AddRange(noEvents);
            health.Add(new("Calendario", noEvents.Count > 1 ? "delayed" : "ok", today.ToString("yyyy-MM-dd"), null));
            missing.Add("Amplitud por acción, $TICK y flujo comprador o vendedor de opciones: no hay fuente.");
            missing.Add("Historia propia de asimetría y de volumen de opciones después de dic-2025: se junta desde hoy.");

            var state = TradeStateBuilder.Build(new TradeInput
            {
                Bars = bars, GeneratedAt = now, Partial = phase == "abierto" && !behind, MarketPhase = phase,
                Chain = chain, Term = term, Events = events, Health = health, Missing = missing,
            });
            _last = (DateTime.UtcNow, state);
            files.SaveDaily(state, chain);
            return state;
        }
        finally { _lock.Release(); }
    }
}
