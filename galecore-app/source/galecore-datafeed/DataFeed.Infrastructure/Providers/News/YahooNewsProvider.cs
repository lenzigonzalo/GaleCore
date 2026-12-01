using System.Text.Json;

namespace DataFeed.Infrastructure.Providers.News
{
    /// <summary>
    /// Noticias por ticker desde la búsqueda de Yahoo Finance (WS-0117). No es una API oficial: puede cambiar de forma o
    /// cortar sin aviso, y entonces es error explícito (la fuente sale como «error» en la respuesta, nunca vacía en silencio).
    /// Yahoo rechaza clientes sin User-Agent de navegador.
    /// </summary>
    public class YahooNewsProvider
    {
        public const string Source = "yahoo";
        public const string BaseUrl = "https://query1.finance.yahoo.com/v1/finance/search";
        private const string BrowserUserAgent = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36";

        private readonly HttpClient _httpClient;

        public YahooNewsProvider(HttpClient httpClient)
        {
            _httpClient = httpClient;
        }

        public async Task<List<NewsItem>> GetNewsAsync(string ticker, int count, CancellationToken ct)
        {
            var url = $"{BaseUrl}?q={Uri.EscapeDataString(ticker)}&newsCount={count}&quotesCount=0";
            try
            {
                using var request = new HttpRequestMessage(HttpMethod.Get, url);
                request.Headers.TryAddWithoutValidation("User-Agent", BrowserUserAgent);
                var response = await _httpClient.SendAsync(request, ct);
                if (!response.IsSuccessStatusCode)
                    throw new UpstreamSourceException(Source, $"respondió {(int)response.StatusCode}");
                return ParseNews(await response.Content.ReadAsStringAsync(ct), ticker);
            }
            catch (Exception ex) when (ex is HttpRequestException || (ex is TaskCanceledException && !ct.IsCancellationRequested))
            {
                throw new UpstreamSourceException(Source, $"sin respuesta ({ex.Message})");
            }
        }

        /// <summary>{ news: [{ uuid, title, publisher, link, providerPublishTime (epoch), relatedTickers }] }. Sin «news» = error.</summary>
        public static List<NewsItem> ParseNews(string json, string queriedTicker)
        {
            try
            {
                using var doc = JsonDocument.Parse(json);
                if (!doc.RootElement.TryGetProperty("news", out var news) || news.ValueKind != JsonValueKind.Array)
                    throw new FormatException("falta «news»");
                var items = new List<NewsItem>();
                foreach (var e in news.EnumerateArray())
                {
                    var title = Str(e, "title");
                    var link = Str(e, "link");
                    if (string.IsNullOrWhiteSpace(title) || string.IsNullOrWhiteSpace(link)
                        || !e.TryGetProperty("providerPublishTime", out var t) || t.ValueKind != JsonValueKind.Number)
                        continue;
                    var tickers = new List<string> { queriedTicker.ToUpperInvariant() };
                    if (e.TryGetProperty("relatedTickers", out var rel) && rel.ValueKind == JsonValueKind.Array)
                        tickers.AddRange(rel.EnumerateArray().Select(r => r.GetString()?.ToUpperInvariant()).Where(r => !string.IsNullOrEmpty(r)).Select(r => r!));
                    items.Add(new NewsItem($"yahoo:{Str(e, "uuid") ?? link}", title!, null, Str(e, "publisher") ?? "Yahoo Finance", Source, "news",
                        DateTimeOffset.FromUnixTimeSeconds(t.GetInt64()).UtcDateTime, link!, tickers.Distinct().ToList()));
                }
                return items;
            }
            catch (Exception ex) when (ex is JsonException or FormatException or InvalidOperationException)
            {
                throw new UpstreamSourceException(Source, $"la respuesta cambió de forma ({ex.Message})");
            }
        }

        private static string? Str(JsonElement e, string name) =>
            e.TryGetProperty(name, out var v) && v.ValueKind == JsonValueKind.String ? v.GetString() : null;
    }
}
