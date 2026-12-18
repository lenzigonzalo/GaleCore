using System.Globalization;
using System.Net;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using Microsoft.Extensions.Configuration;

namespace DataFeed.Infrastructure.Providers.Bls
{
    /// <summary>Una publicación programada del BLS. Time = hora de Nueva York «HH:mm» (null si la página no la trae); ReferenceMonth = «yyyy-MM».</summary>
    public record BlsReleaseDate(string Release, string Name, string Date, string? Time, string ReferenceMonth);

    /// <summary>
    /// Calendario oficial del BLS (B-013): una página por publicación (cpi, empsit, ppi) con mes de referencia, fecha y hora ET.
    /// Se eligió sobre bls.ics porque el .ics sólo llega hasta fin del año en curso y no trae el mes de referencia; estas páginas
    /// cubren ~13 meses hacia adelante. El BLS rechaza (403) a quien no se identifica con contacto: User-Agent con nombre y correo
    /// en <c>Bls:UserAgent</c> (o, si no está, <c>SecEdgar:UserAgent</c>), nunca en el código. Si la página cambia de forma, error
    /// explícito, nunca una lista vacía.
    /// </summary>
    public class BlsCalendarProvider
    {
        public const string BaseUrl = "https://www.bls.gov/schedule/news_release/";

        /// <summary>Publicaciones soportadas: código de la página → nombre que muestra la página.</summary>
        public static readonly IReadOnlyDictionary<string, string> Releases = new Dictionary<string, string>
        {
            ["cpi"] = "Consumer Price Index",
            ["empsit"] = "Employment Situation",
            ["ppi"] = "Producer Price Index",
        };

        public static string PageUrl(string release) => $"{BaseUrl}{release}.htm";

        private static readonly Regex Row = new(
            @"<tr class=""release-list-[^""]*"">\s*<td>([^<]*)</td>\s*<td>([^<]*)</td>\s*<td>([^<]*)</td>\s*</tr>",
            RegexOptions.Singleline);
        private static readonly Regex DateText = new(@"^([A-Za-z]{3,})\.?\s+(\d{1,2}),\s*(\d{4})$");
        private static readonly Regex ReferenceText = new(@"^([A-Za-z]{3,})\.?\s+(\d{4})$");
        private static readonly Regex TimeText = new(@"^(\d{1,2}):(\d{2})\s*([AP])\.?M\.?$", RegexOptions.IgnoreCase);
        private static readonly string[] Months = CultureInfo.InvariantCulture.DateTimeFormat.MonthNames[..12];

        private readonly HttpClient _httpClient;
        private readonly string? _userAgent;

        public BlsCalendarProvider(IConfiguration config, HttpClient httpClient)
        {
            _httpClient = httpClient;
            _userAgent = config["Bls:UserAgent"];
            if (string.IsNullOrWhiteSpace(_userAgent))
                _userAgent = config["SecEdgar:UserAgent"];
        }

        /// <summary>Las publicaciones pedidas (códigos de <see cref="Releases"/>) con el sha256 de las páginas leídas y las URLs.</summary>
        public async Task<(List<BlsReleaseDate> Rows, string Sha256, string UpstreamUrl)> GetReleaseDatesAsync(
            IReadOnlyCollection<string> releases, CancellationToken cancellationToken)
        {
            if (string.IsNullOrWhiteSpace(_userAgent))
                throw new UpstreamSourceException("bls", "falta Bls:UserAgent (o SecEdgar:UserAgent) en la configuración: el BLS exige nombre y correo de contacto");
            var ordered = releases.Distinct().OrderBy(r => r, StringComparer.Ordinal).ToList();
            var pages = await Task.WhenAll(ordered.Select(r => ReadAsync(PageUrl(r), cancellationToken)));
            var rows = new List<BlsReleaseDate>();
            for (var i = 0; i < ordered.Count; i++)
                rows.AddRange(Parse(pages[i], ordered[i]));
            var sha = "sha256:" + Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(string.Concat(pages)))).ToLowerInvariant();
            return (rows, sha, string.Join(" ", ordered.Select(PageUrl)));
        }

        private async Task<string> ReadAsync(string url, CancellationToken cancellationToken)
        {
            try
            {
                using var request = new HttpRequestMessage(HttpMethod.Get, url);
                request.Headers.TryAddWithoutValidation("User-Agent", _userAgent);
                var response = await _httpClient.SendAsync(request, cancellationToken);
                if (!response.IsSuccessStatusCode)
                    throw new UpstreamSourceException("bls", $"{url} respondió {(int)response.StatusCode}");
                return await response.Content.ReadAsStringAsync(cancellationToken);
            }
            catch (Exception ex) when (ex is HttpRequestException || (ex is TaskCanceledException && !cancellationToken.IsCancellationRequested))
            {
                throw new UpstreamSourceException("bls", $"sin respuesta de {url} ({ex.Message})");
            }
        }

        /// <summary>Lee la tabla «release-list» de una página. Título o columnas distintas, cero filas o una celda que no reconoce: error.</summary>
        public static List<BlsReleaseDate> Parse(string html, string release)
        {
            if (!Releases.TryGetValue(release, out var name))
                throw new UpstreamSourceException("bls", $"publicación no soportada: '{release}'");
            if (!html.Contains($"Schedule of Releases for the {name}", StringComparison.OrdinalIgnoreCase)
                || !Regex.IsMatch(html, @"<th>\s*Reference Month\s*</th>\s*<th>\s*Release Date\s*</th>\s*<th>\s*Release Time\s*</th>"))
                throw new UpstreamSourceException("bls", $"la página de {release} cambió de forma (título o columnas no reconocidos)");
            var rows = new List<BlsReleaseDate>();
            foreach (Match m in Row.Matches(html))
            {
                var reference = WebUtility.HtmlDecode(m.Groups[1].Value).Trim();
                var date = WebUtility.HtmlDecode(m.Groups[2].Value).Trim();
                var time = WebUtility.HtmlDecode(m.Groups[3].Value).Trim();
                var r = ReferenceText.Match(reference);
                var d = DateText.Match(date);
                if (!r.Success || !d.Success)
                    throw new UpstreamSourceException("bls", $"fila no reconocida en {release}: '{reference}' / '{date}'");
                string? hour = null;
                if (time.Length > 0)
                {
                    var t = TimeText.Match(time);
                    if (!t.Success)
                        throw new UpstreamSourceException("bls", $"hora no reconocida en {release}: '{time}'");
                    var h = int.Parse(t.Groups[1].Value, CultureInfo.InvariantCulture) % 12 + (char.ToUpperInvariant(t.Groups[3].Value[0]) == 'P' ? 12 : 0);
                    hour = $"{h:00}:{t.Groups[2].Value}";
                }
                DateOnly day;
                try
                {
                    day = new DateOnly(int.Parse(d.Groups[3].Value, CultureInfo.InvariantCulture), MonthNumber(d.Groups[1].Value, date),
                        int.Parse(d.Groups[2].Value, CultureInfo.InvariantCulture));
                }
                catch (ArgumentOutOfRangeException)
                {
                    throw new UpstreamSourceException("bls", $"fecha no válida en {release}: '{date}'");
                }
                var refMonth = MonthNumber(r.Groups[1].Value, reference);
                rows.Add(new BlsReleaseDate(release, name, day.ToString("yyyy-MM-dd", CultureInfo.InvariantCulture), hour,
                    $"{int.Parse(r.Groups[2].Value, CultureInfo.InvariantCulture):0000}-{refMonth:00}"));
            }
            if (rows.Count == 0)
                throw new UpstreamSourceException("bls", $"la página de {release} no trae filas (o ya no se reconocen)");
            return rows;
        }

        private static int MonthNumber(string name, string context)
        {
            var i = Array.FindIndex(Months, full => full.StartsWith(name[..3], StringComparison.OrdinalIgnoreCase));
            if (i < 0)
                throw new UpstreamSourceException("bls", $"mes no reconocido: '{context}'");
            return i + 1;
        }
    }
}
