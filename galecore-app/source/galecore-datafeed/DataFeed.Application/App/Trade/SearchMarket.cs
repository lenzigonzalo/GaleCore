using System.Globalization;

namespace DataFeed.Application.App.Trade;

/// <summary>Una lectura de varios vencimientos con un solo SPY. <c>Missing</c>: lo que no vino.</summary>
public record SearchPhoto(DateTime At, IReadOnlyList<TradeChain> Chains, IReadOnlyList<string> Missing);

public partial class TradeMarket
{
    private readonly SemaphoreSlim _photoLock = new(1, 1); private readonly List<SearchPhoto> _photos = new();

    /// <summary>Los vencimientos que cotizan, con sus días.</summary>
    public virtual async Task<List<(string Expiration, int Dte)>> ExpiriesAsync(CancellationToken ct) => (await CachedExpirationsAsync(ct)).Select(e => (e.Exp.ExpirationDate, e.Dte)).ToList();

    /// <summary>
    /// Compra y venta de varios vencimientos en un solo pedido, para buscar (WS-0157). Sin griegas, volumen ni OI: la búsqueda saca la volatilidad de los precios, y pedirlos por
    /// vencimiento tarda varias veces más. Quien pide lo mismo mientras tanto espera esa lectura en vez de repetirla.
    /// </summary>
    public virtual async Task<SearchPhoto> PhotoAsync(IReadOnlyList<string> expirations, CancellationToken ct)
    {
        SearchPhoto? Known()
        {
            _photos.RemoveAll(p => DateTime.UtcNow - p.At >= ChainTtl);
            return _photos.LastOrDefault(p => expirations.All(e => p.Chains.Any(c => c.Expiry.Label == e))) is { } hit ? hit with { Chains = hit.Chains.Where(c => expirations.Contains(c.Expiry.Label)).ToList() } : null;
        }
        await _photoLock.WaitAsync(ct);
        try
        {
            if (Known() is { } hit) return hit;
            var photo = await ReadPhotoAsync(expirations, ct); if (photo.Chains.Count > 0 && !photo.Chains[0].SpotIsClose) _photos.Add(photo);
            return photo;
        }
        finally { _photoLock.Release(); }
    }

    internal virtual async Task<SearchPhoto> ReadPhotoAsync(IReadOnlyList<string> expirations, CancellationToken ct)
    {
        var missing = new List<string>(); var all = await CachedExpirationsAsync(ct); double last = (await QuickBarsAsync(ct)).Bars[TradeUniverse.Spy][^1].Close;
        foreach (var e in expirations.Where(e => all.All(a => a.Exp.ExpirationDate != e))) missing.Add($"No existe el vencimiento {e}.");
        var found = all.Where(a => expirations.Contains(a.Exp.ExpirationDate)).Select(a => (a.Exp, a.Dte, Strikes: a.Exp.strikes.Select(s => (K: double.Parse(s.StrikePrice, CultureInfo.InvariantCulture), S: s))
            .Where(s => Math.Abs(s.K / last - 1) <= 0.12 && s.S.CallStreamerSymbol != null && s.S.PutStreamerSymbol != null).OrderBy(s => s.K).ToList())).ToList();
        var live = await LiveAsync(found.SelectMany(f => f.Strikes.SelectMany(s => new[] { s.S.CallStreamerSymbol, s.S.PutStreamerSymbol })).Append(TradeUniverse.Spy).ToList(), new[] { "Quote" }, TimeSpan.FromSeconds(10), ct);
        var at = DateTime.UtcNow; var quote = SpotOf(live.GetValueOrDefault((TradeUniverse.Spy, "Quote"))); double spot = quote != null ? (quote.Bid + quote.Ask) / 2 : last; var chains = new List<TradeChain>();
        foreach (var f in found)
        {
            var rows = f.Strikes.SelectMany(s => new[] { Row(s.K, "C", s.S.CallStreamerSymbol, s.S.call, live), Row(s.K, "P", s.S.PutStreamerSymbol, s.S.put, live) }).ToList(); int quoted = rows.Count(r => r.Quoted);
            if (quoted == 0) { missing.Add($"El vencimiento {f.Exp.ExpirationDate} no cotizó."); continue; }
            if (quoted < rows.Count * 0.9) missing.Add($"Del vencimiento {f.Exp.ExpirationDate} cotizaron {quoted} de {rows.Count} opciones.");
            chains.Add(new(TradeChainMath.Summarize(f.Exp.ExpirationDate, f.Dte, spot, rows), spot, at, rows, null, null, null, new()) { SpotQuote = quote, SpotIsClose = quote == null });
        }
        return new(at, chains, missing);
    }
}
