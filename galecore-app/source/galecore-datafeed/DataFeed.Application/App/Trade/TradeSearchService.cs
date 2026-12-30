using Microsoft.Extensions.Logging;

namespace DataFeed.Application.App.Trade;

/// <summary>Junta lo que la búsqueda necesita, una sola vez por pedido (WS-0157). Sólo lee: no guarda, no llama a ninguna ruta que opere y no deja nada corriendo.</summary>
public class TradeSearchService(TradeStateService states, TradeMarket market, PaperCycle paper, TradeDesk desk, ILogger<TradeSearchService> logger, TimeProvider? clock = null)
{
    public const int MaxExpirations = 4;
    /// <summary>Días después de la salida (o de hoy, si no hay) que se miran cuando no se piden vencimientos.</summary>
    private static readonly int[] After = { 14, 35, 56 };
    private DateTime Now => (clock ?? TimeProvider.System).GetUtcNow().UtcDateTime;

    /// <summary>Tres vencimientos repartidos después de la salida; los que pidió, si los pidió. Nunca más de <see cref="MaxExpirations"/>, contando los de su estructura.</summary>
    public static List<string> Choose(IReadOnlyList<(string Expiration, int Dte)> all, SearchRequest q, DateOnly today)
    {
        var asked = (q.Expirations ?? new()).Concat(q.Legs?.Select(l => l.Expiration!) ?? Array.Empty<string>()).Distinct().OrderBy(e => e, StringComparer.Ordinal).ToList(); if (q.Expirations is { Count: > 0 }) return asked;
        int from = Math.Max(ReviewPricing.Day(q.ExitOn) is DateOnly d ? d.DayNumber - today.DayNumber : 0, q.Gestion?.ExitDte ?? 0);
        var open = all.Where(e => e.Dte > from).ToList();
        return asked.Concat(After.Select(a => open.OrderBy(e => Math.Abs(e.Dte - from - a)).Select(e => e.Expiration).FirstOrDefault()).OfType<string>()).Distinct().Take(MaxExpirations).OrderBy(e => e, StringComparer.Ordinal).ToList();
    }

    public async Task<SearchView> SearchAsync(SearchRequest q, Guid? user, CancellationToken ct)
    {
        if (q.Underlying != TradeUniverse.Spy) return TradeSearch.Build(q, new(Array.Empty<TradeChain>(), Array.Empty<TradeEvent>(), Array.Empty<string>(), Now));
        var today = TradeMarket.TodayNy(Now); var calendar = states.CalendarAsync();
        var ledger = LedgerAsync(user, ct); var photo = await market.PhotoAsync(Choose(await market.ExpiriesAsync(ct), q, today), ct); var read = await ledger;
        var (events, unknown) = await calendar.WaitAsync(ct);
        return TradeSearch.Build(q, new(photo.Chains, events, unknown.Where(x => x.Contains("Fechas de") || x.Contains("Fecha del") || x.Contains("Fed") || x.Contains("Balances") || x.Contains("PIB")).ToList(), Now)
        {
            Capital = read.Capital, Balances = read.Balances, Book = read.Book, Broker = read.Broker, Account = read.Account, EventsTo = today.AddDays(TradeStateService.EventDays), Missing = photo.Missing.Concat(read.Missing).ToList(),
        }, null, ct);
    }

    /// <summary>El libro y la cuenta, para decir qué se podría enviar. Si no responden, la cuenta sigue y lo dice. Sólo lee.</summary>
    public async Task<PaperReading> LedgerAsync(Guid? user, CancellationToken ct)
    {
        try
        {
            if (paper.Denied(user) is { } no) return new(user is Guid other ? TradeCapital.View(desk.Mandate(other), new(), Now) : null, null, null, null, null, new() { "Paper: " + no }) { Unconnected = no };
            var (book, check, account) = await paper.LedgerAsync(ct).WaitAsync(TimeSpan.FromSeconds(6), ct); var status = await paper.BrokerAsync(ct).WaitAsync(TimeSpan.FromSeconds(6), ct);
            return new(user is Guid id ? TradeCapital.View(desk.Mandate(id), book, Now, account?.Balances) : null, account?.Balances, book, status, check, new());
        }
        catch (Exception ex) when (ex is not OperationCanceledException || !ct.IsCancellationRequested)
        {
            logger.LogWarning("Sin libro de Paper ({Error})", ex.GetType().Name); return new(null, null, null, null, null, new() { "Libro de Paper: no se pudo leer; nada figura como operable." });
        }
    }
}
