using System.Globalization;
using System.Security.Cryptography;
using System.Xml.Linq;
using DataFeed.Infrastructure.Providers.News;

namespace DataFeed.Infrastructure.Providers.Fed
{
    /// <summary>
    /// Comunicados de prensa de la Fed por RSS (WS-0117): decisiones de tasas, minutas, discursos del FOMC. Mismo criterio que
    /// <see cref="FedCalendarProvider"/>: si el feed no se lee o cambió de forma, error explícito.
    /// </summary>
    public class FedPressProvider
    {
        public const string Source = "fed";
        public const string Url = "https://www.federalreserve.gov/feeds/press_all.xml";

        private readonly HttpClient _httpClient;

        public FedPressProvider(HttpClient httpClient)
        {
            _httpClient = httpClient;
        }

        public async Task<List<NewsItem>> GetPressAsync(CancellationToken ct)
        {
            try
            {
                using var request = new HttpRequestMessage(HttpMethod.Get, Url);
                request.Headers.UserAgent.ParseAdd("GaleCore-DataFeed/1.0 (fed press, read-only)");
                var response = await _httpClient.SendAsync(request, ct);
                if (!response.IsSuccessStatusCode)
                    throw new UpstreamSourceException(Source, $"{Url} respondió {(int)response.StatusCode}");
                return Parse(await response.Content.ReadAsStringAsync(ct));
            }
            catch (Exception ex) when (ex is HttpRequestException || (ex is TaskCanceledException && !ct.IsCancellationRequested))
            {
                throw new UpstreamSourceException(Source, $"sin respuesta de {Url} ({ex.Message})");
            }
        }

        /// <summary>RSS 2.0: channel/item con title, link, pubDate (RFC 822) y description. Sin channel = error.</summary>
        public static List<NewsItem> Parse(string xml)
        {
            try
            {
                var channel = XDocument.Parse(xml).Root?.Element("channel") ?? throw new FormatException("falta «channel»");
                var items = new List<NewsItem>();
                foreach (var item in channel.Elements("item"))
                {
                    var title = item.Element("title")?.Value.Trim();
                    var link = item.Element("link")?.Value.Trim();
                    var date = item.Element("pubDate")?.Value.Trim();
                    if (string.IsNullOrEmpty(title) || string.IsNullOrEmpty(link) || string.IsNullOrEmpty(date))
                        continue;
                    if (!DateTimeOffset.TryParse(date, CultureInfo.InvariantCulture, DateTimeStyles.AssumeUniversal, out var at))
                        throw new FormatException($"fecha no reconocida: '{date}'");
                    var summary = item.Element("description")?.Value.Trim();
                    var id = Convert.ToHexString(SHA256.HashData(System.Text.Encoding.UTF8.GetBytes(link))).ToLowerInvariant()[..16];
                    items.Add(new NewsItem($"fed:{id}", System.Net.WebUtility.HtmlDecode(title), string.IsNullOrEmpty(summary) ? null : summary,
                        "Reserva Federal", Source, "fed", at.UtcDateTime, link, Array.Empty<string>()));
                }
                return items;
            }
            catch (Exception ex) when (ex is System.Xml.XmlException or FormatException)
            {
                throw new UpstreamSourceException(Source, $"el feed cambió de forma ({ex.Message})");
            }
        }
    }
}
