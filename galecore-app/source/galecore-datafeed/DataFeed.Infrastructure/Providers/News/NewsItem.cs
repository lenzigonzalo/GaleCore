namespace DataFeed.Infrastructure.Providers.News
{
    /// <summary>
    /// Una noticia ya normalizada (WS-0117), venga de donde venga. <c>Source</c> es la fuente que la dio
    /// (finnhub | yahoo | sec | fed) y <c>Kind</c> qué es (news | filing | fed). <c>PublishedAt</c> siempre en UTC.
    /// </summary>
    public record NewsItem(string Id, string Title, string? Summary, string Publisher, string Source, string Kind,
        DateTime PublishedAt, string Url, IReadOnlyList<string> Tickers);
}
