using System.Globalization;
using System.Text.Json;
using Microsoft.Extensions.Configuration;

namespace DataFeed.Infrastructure.Providers.News
{
    /// <summary>
    /// Noticias de Finnhub (WS-0117): por empresa y generales del mercado. La clave (<c>Finnhub:ApiKey</c>, la que se carga
    /// en Configuración › Conexiones) viaja en la query string, así que el cliente HTTP se registra con nombre y sin loguear
    /// URIs (como IBKR Flex) y ningún mensaje de error incluye la URL ni la clave. Sin clave: <see cref="HasKey"/> es false y
    /// quien llama lo informa como «missing_key» en vez de fallar en silencio.
    /// </summary>
    public class FinnhubNewsProvider
    {
        public const string Source = "finnhub";
        public const string HttpClientName = "finnhub";
        public const string BaseUrl = "https://finnhub.io/api/v1";

        private readonly HttpClient _httpClient;
        private readonly string? _apiKey;

        public FinnhubNewsProvider(IConfiguration config, HttpClient httpClient)
        {
            _httpClient = httpClient;
            _apiKey = config["Finnhub:ApiKey"];
        }

        public bool HasKey => !string.IsNullOrWhiteSpace(_apiKey);

        public async Task<List<NewsItem>> GetCompanyNewsAsync(string ticker, DateOnly from, DateOnly to, CancellationToken ct)
        {
            var url = $"{BaseUrl}/company-news?symbol={Uri.EscapeDataString(ticker)}&from={from:yyyy-MM-dd}&to={to:yyyy-MM-dd}";
            return ParseNews(await GetAsync(url, ct), ticker);
        }

        public async Task<List<NewsItem>> GetGeneralNewsAsync(CancellationToken ct) =>
            ParseNews(await GetAsync($"{BaseUrl}/news?category=general", ct), null);

        /// <summary>Un array de noticias {id, headline, summary, source, url, datetime (epoch), related}. Otra forma = error.</summary>
        public static List<NewsItem> ParseNews(string json, string? queriedTicker)
        {
            try
            {
                using var doc = JsonDocument.Parse(json);
                if (doc.RootElement.ValueKind != JsonValueKind.Array)
                    throw new FormatException("no es un array");
                var items = new List<NewsItem>();
                foreach (var e in doc.RootElement.EnumerateArray())
                {
                    var title = Str(e, "headline");
                    var url = Str(e, "url");
                    if (string.IsNullOrWhiteSpace(title) || string.IsNullOrWhiteSpace(url) || !e.TryGetProperty("datetime", out var dt) || dt.ValueKind != JsonValueKind.Number)
                        continue;
                    var tickers = (Str(e, "related") ?? "").Split(',', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries)
                        .Select(t => t.ToUpperInvariant()).ToList();
                    if (queriedTicker != null && !tickers.Contains(queriedTicker.ToUpperInvariant()))
                        tickers.Add(queriedTicker.ToUpperInvariant());
                    var id = e.TryGetProperty("id", out var idEl) && idEl.ValueKind == JsonValueKind.Number ? idEl.GetInt64().ToString(CultureInfo.InvariantCulture) : url;
                    items.Add(new NewsItem($"finnhub:{id}", title!, Str(e, "summary") is { Length: > 0 } s ? s : null, Str(e, "source") ?? "Finnhub",
                        Source, "news", DateTimeOffset.FromUnixTimeSeconds(dt.GetInt64()).UtcDateTime, url!, tickers));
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

        private async Task<string> GetAsync(string urlWithoutKey, CancellationToken ct)
        {
            if (!HasKey)
                throw new UpstreamSourceException(Source, "falta Finnhub:ApiKey en la configuración");
            try
            {
                var response = await _httpClient.GetAsync($"{urlWithoutKey}&token={Uri.EscapeDataString(_apiKey!)}", ct);
                var code = (int)response.StatusCode;
                if (code is 401 or 403)
                    throw new UpstreamSourceException(Source, $"respondió {code}: clave inválida");
                if (code == 429)
                    throw new UpstreamSourceException(Source, "respondió 429: se pasó el límite de 60 llamadas por minuto");
                if (!response.IsSuccessStatusCode)
                    throw new UpstreamSourceException(Source, $"respondió {code}");
                return await response.Content.ReadAsStringAsync(ct);
            }
            catch (Exception ex) when (ex is HttpRequestException || (ex is TaskCanceledException && !ct.IsCancellationRequested))
            {
                // El texto de la excepción puede traer la URL (con la clave): no se usa.
                throw new UpstreamSourceException(Source, "sin respuesta");
            }
        }
    }
}
