using System.Collections.Concurrent;
using System.Globalization;
using System.Text.RegularExpressions;
using DataFeed.Application.Shared;
using DataFeed.Infrastructure.Providers;
using DataFeed.Infrastructure.Providers.Fed;
using DataFeed.Infrastructure.Providers.News;
using DataFeed.Infrastructure.Providers.Sec;
using MediatR;
using Microsoft.Extensions.Configuration;

namespace DataFeed.Application.Data.News
{
    public class NewsRequest : IRequest<SourcedResponse<NewsResult>>
    {
        /// <summary>Tickers separados por coma (ej: AAPL,SPY), hasta 30. Vacío = lo general del mercado.</summary>
        public string? Tickers { get; set; }

        /// <summary>Ventana en días hacia atrás (1 a 30). Vacío = 3.</summary>
        public int? Days { get; set; }

        /// <summary>Tope de noticias devueltas (1 a 200). Vacío = 50.</summary>
        public int? Limit { get; set; }

        /// <summary>Sólo lo publicado ese día de Nueva York (YYYY-MM-DD), dentro de los últimos 30. Manda sobre <c>Days</c>.</summary>
        public string? Day { get; set; }

        /// <summary>
        /// Sin tope de cantidad: lo usa <c>UserNewsService</c> para rankear todo antes de cortar. Interno a propósito: así
        /// el binding del query no lo expone y el tope de 200 sigue valiendo para quien llama a la API.
        /// </summary>
        internal bool Unlimited { get; init; }
    }

    /// <summary>Estado de una fuente en este pedido: ok | missing_key | error | skipped. Nunca se omite una fuente que falló.</summary>
    public record NewsSourceStatus(string Id, string Status, string? Message, int Count);

    public record NewsResult(IReadOnlyList<NewsItem> Items, IReadOnlyList<NewsSourceStatus> Sources);

    /// <summary>
    /// Noticias de varias fuentes en un solo formato (WS-0117): Finnhub y Yahoo (titulares), SEC (8-K) y Fed (comunicados).
    /// Si una fuente no tiene clave o falla, se dice en <c>Sources</c> y las demás siguen: nunca una lista vacía que se lea
    /// como «no hay noticias». Cada lectura (fuente + ticker) se guarda 5 minutos en memoria; no hay nada periódico.
    /// La caché no distingue la ventana: Finnhub y SEC se piden siempre con la ventana máxima (30 días) y recién después se
    /// filtra por <c>days</c>, así un pedido de 30 días nunca recibe lo que se guardó para uno de 1.
    /// </summary>
    public class NewsHandler : IRequestHandler<NewsRequest, SourcedResponse<NewsResult>>
    {
        public const int MaxTickers = 30;
        public static readonly TimeSpan CacheFor = TimeSpan.FromMinutes(5);

        /// <summary>Ventana máxima de días que acepta el pedido; es también con la que se leen y guardan las fuentes con rango.</summary>
        public const int MaxDays = 30;

        /// <summary>Tope de lecturas guardadas: al pasarse se desalojan las más viejas.</summary>
        public const int MaxCacheEntries = 500;

        // Orden de preferencia al deduplicar: el primero que aparezca de esta lista es el que se queda.
        private static readonly string[] SourcePreference = { "finnhub", "yahoo", "sec", "fed" };
        private static readonly string[] SourceIds = SourcePreference;
        private static readonly Regex Ticker = new(@"^[A-Z][A-Z0-9.\-]{0,9}$");
        private static readonly Regex NotWordChar = new(@"[^\p{L}\p{N}\s]");
        private static readonly Regex Spaces = new(@"\s+");

        private sealed record Cached(DateTime At, List<NewsItem> Items);
        private static readonly ConcurrentDictionary<string, Cached> Cache = new();
        private static readonly object CacheLock = new();

        // Una sola lectura en vuelo por clave: dos pedidos a la vez comparten la llamada a la fuente. Se saca al terminar o fallar.
        private static readonly ConcurrentDictionary<string, Lazy<Task<List<NewsItem>>>> InFlight = new();

        // Una fuente puede tardar o fallar: se limita cuántas lecturas van a la vez para no pasar los 60 pedidos/min de Finnhub.
        private static readonly SemaphoreSlim Parallel = new(6, 6);

        private readonly IConfiguration _config;
        private readonly IHttpClientFactory _client;

        public NewsHandler(IConfiguration config, IHttpClientFactory client)
        {
            _config = config;
            _client = client;
        }

        /// <summary>¿Es un ticker que este handler acepta? (la misma regla que valida el pedido).</summary>
        public static bool IsTicker(string value) => Ticker.IsMatch(value);

        /// <summary>Sólo para tests: vacía la caché de 5 minutos.</summary>
        public static void ClearCache() => Cache.Clear();

        /// <summary>Sólo para tests: cuántas lecturas hay guardadas.</summary>
        internal static int CacheCount => Cache.Count;

        /// <summary>Sólo para tests: ¿hay una lectura guardada con esa clave?</summary>
        internal static bool IsCached(string cacheKey) => Cache.ContainsKey(cacheKey);

        /// <summary>
        /// Guarda una lectura; al escribir barre las vencidas y, si se pasa de <see cref="MaxCacheEntries"/>, desaloja las más viejas.
        /// </summary>
        internal static void Remember(string cacheKey, List<NewsItem> items, DateTime at, DateTime? clock = null)
        {
            lock (CacheLock)
            {
                Cache[cacheKey] = new Cached(at, items);
                var now = clock ?? DateTime.UtcNow;
                foreach (var expired in Cache.Where(e => now - e.Value.At >= CacheFor).Select(e => e.Key).ToList())
                    Cache.TryRemove(expired, out _);
                if (Cache.Count > MaxCacheEntries)
                    foreach (var oldest in Cache.OrderBy(e => e.Value.At).Take(Cache.Count - MaxCacheEntries).Select(e => e.Key).ToList())
                        Cache.TryRemove(oldest, out _);
            }
        }

        private sealed record Outcome(string Source, string Status, string? Message, List<NewsItem> Items);

        public async Task<SourcedResponse<NewsResult>> Handle(NewsRequest request, CancellationToken cancellationToken)
        {
            var tickers = ParseTickers(request.Tickers);
            var days = request.Days ?? 3;
            if (days is < 1 or > MaxDays)
                throw new ValidationException("Days debe estar entre 1 y 30");
            var limit = request.Limit ?? 50;
            if (limit is < 1 or > 200)
                throw new ValidationException("Limit debe estar entre 1 y 200");

            var now = DateTime.UtcNow;
            var since = now.AddDays(-days);
            var until = now.AddMinutes(5);
            DateOnly? only = null;
            if (!string.IsNullOrWhiteSpace(request.Day))
            {
                if (!DateOnly.TryParseExact(request.Day.Trim(), "yyyy-MM-dd", CultureInfo.InvariantCulture, DateTimeStyles.None, out var day))
                    throw new ValidationException("Day debe ser YYYY-MM-DD");
                (since, until) = DayWindow(day);
                only = day;
                if (since > now || since < now.AddDays(-MaxDays))
                    throw new ValidationException($"Day debe estar dentro de los últimos {MaxDays} días");
            }
            // Lo que se pide y se guarda siempre es la ventana máxima; `since` sólo filtra después.
            var fetchSince = now.AddDays(-MaxDays);
            var tasks = new List<Task<Outcome>>();

            var finnhub = new FinnhubNewsProvider(_config, _client.CreateClient(FinnhubNewsProvider.HttpClientName));
            var yahoo = new YahooNewsProvider(_client.CreateClient());
            var sec = new SecEdgarProvider(_config, _client.CreateClient());
            var fed = new FedPressProvider(_client.CreateClient());

            // Lo general del mercado sólo si no se pidió ningún ticker; los comunicados de la Fed van siempre (mueven a cualquier ticker).
            if (tickers.Count == 0)
                tasks.Add(Read("finnhub", "general", () => !finnhub.HasKey, c => finnhub.GetGeneralNewsAsync(c), cancellationToken));
            tasks.Add(Read("fed", "press", () => false, c => fed.GetPressAsync(c), cancellationToken));
            var secConfigured = !string.IsNullOrWhiteSpace(_config["SecEdgar:UserAgent"]);
            foreach (var t in tickers)
            {
                var from = DateOnly.FromDateTime(fetchSince);
                var to = DateOnly.FromDateTime(now);
                // Finnhub recorta los pedidos largos y deja sólo lo más nuevo: para un día se pide (y se guarda) ese día. El de Nueva
                // York toca dos fechas UTC, y van por separado para que el recorte de la segunda no se coma la primera.
                if (only is { } d)
                    foreach (var date in new[] { d, d.AddDays(1) }.Where(x => x <= to))
                        tasks.Add(Read("finnhub", $"{t}:{date:yyyy-MM-dd}", () => !finnhub.HasKey, c => finnhub.GetCompanyNewsAsync(t, date, date, c), cancellationToken));
                else
                    tasks.Add(Read("finnhub", t, () => !finnhub.HasKey, c => finnhub.GetCompanyNewsAsync(t, from, to, c), cancellationToken));
                tasks.Add(Read("yahoo", t, () => false, c => yahoo.GetNewsAsync(t, 20, c), cancellationToken));
                tasks.Add(Read("sec", t, () => !secConfigured, c => Read8KAsync(sec, t, fetchSince, c), cancellationToken));
            }

            // La ventana se aplica antes de contar: el count de cada fuente es lo que aportó dentro de los días pedidos
            // (el feed de la Fed, por ejemplo, trae semanas de comunicados).
            var outcomes = (await Task.WhenAll(tasks))
                .Select(o => o with { Items = o.Items.Where(i => i.PublishedAt >= since && i.PublishedAt < until).ToList() })
                .ToList();

            var ordered = Deduplicate(outcomes.SelectMany(o => o.Items))
                .OrderByDescending(i => i.PublishedAt);
            var items = (request.Unlimited ? ordered : ordered.Take(limit)).ToList();

            return new SourcedResponse<NewsResult>
            {
                Source = "news",
                UpstreamUrl = "finnhub, yahoo, sec, fed",
                RetrievedAt = now,
                AsOf = items.Count > 0 ? items[0].PublishedAt.ToString("o", CultureInfo.InvariantCulture) : "",
                Notes = new()
                {
                    "Sources dice qué pasó con cada fuente (ok, missing_key, error, skipped); una fuente caída no tumba a las demás.",
                    "Titulares repetidos entre fuentes se unen en uno (se prefiere Finnhub, después Yahoo) con la suma de sus tickers.",
                    "Las lecturas se guardan 5 minutos en memoria. Yahoo no es una API oficial y puede cambiar sin aviso.",
                },
                Data = new NewsResult(items, Summarize(outcomes)),
            };
        }

        /// <summary>El día de Nueva York, de medianoche a medianoche, en UTC.</summary>
        public static (DateTime From, DateTime To) DayWindow(DateOnly day)
        {
            var ny = TimeZoneInfo.FindSystemTimeZoneById("America/New_York");
            DateTime Utc(DateOnly d) => TimeZoneInfo.ConvertTimeToUtc(d.ToDateTime(TimeOnly.MinValue), ny);
            return (Utc(day), Utc(day.AddDays(1)));
        }

        private static List<string> ParseTickers(string? raw)
        {
            var tickers = (raw ?? "").Split(',', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries)
                .Select(t => t.ToUpperInvariant()).Distinct().ToList();
            if (tickers.Count > MaxTickers)
                throw new ValidationException($"Tickers: como máximo {MaxTickers} por pedido");
            var bad = tickers.FirstOrDefault(t => !Ticker.IsMatch(t));
            if (bad != null)
                throw new ValidationException($"Ticker inválido: '{bad}'");
            return tickers;
        }

        /// <summary>
        /// Una lectura (fuente + clave) con su caché de 5 minutos y una sola llamada en vuelo por clave; el error de una fuente
        /// queda como resultado, no como excepción, y un fallo no se guarda.
        /// </summary>
        private static async Task<Outcome> Read(string source, string key, Func<bool> missingKey, Func<CancellationToken, Task<List<NewsItem>>> read, CancellationToken ct)
        {
            if (missingKey())
                return new Outcome(source, "missing_key", null, new());
            var cacheKey = $"{source}:{key}";
            if (Cache.TryGetValue(cacheKey, out var hit) && DateTime.UtcNow - hit.At < CacheFor)
                return new Outcome(source, "ok", null, hit.Items);
            try
            {
                var flight = InFlight.GetOrAdd(cacheKey, _ => new Lazy<Task<List<NewsItem>>>(() => Fetch(cacheKey, read)));
                var items = await flight.Value.WaitAsync(ct);
                return new Outcome(source, "ok", null, items);
            }
            catch (SourceNoDataException ex)
            {
                // La fuente respondió bien pero no tiene ese ticker (p. ej. un ETF en la SEC): no es una falla.
                return new Outcome(source, "skipped", $"{key}: {ex.Message}", new());
            }
            catch (UpstreamSourceException ex)
            {
                return new Outcome(source, "error", $"{key}: {ex.Message}", new());
            }
            catch (Exception ex) when (ex is not OperationCanceledException || !ct.IsCancellationRequested)
            {
                // Una excepción inesperada de una fuente tampoco tumba a las demás; el mensaje no incluye URL.
                return new Outcome(source, "error", $"{key}: falló la lectura ({ex.GetType().Name})", new());
            }
        }

        /// <summary>
        /// La llamada compartida a la fuente: no depende del token de quien la inició (si éste cancela, los demás siguen esperando).
        /// Guarda el resultado y se saca de «en vuelo» al terminar o fallar.
        /// </summary>
        private static async Task<List<NewsItem>> Fetch(string cacheKey, Func<CancellationToken, Task<List<NewsItem>>> read)
        {
            try
            {
                await Parallel.WaitAsync();
                try
                {
                    var items = await read(CancellationToken.None);
                    Remember(cacheKey, items, DateTime.UtcNow);
                    return items;
                }
                finally
                {
                    Parallel.Release();
                }
            }
            finally
            {
                InFlight.TryRemove(cacheKey, out _);
            }
        }

        /// <summary>8-K recientes del ticker, reusando la lista de presentaciones de <see cref="SecEdgarProvider"/>.</summary>
        private static async Task<List<NewsItem>> Read8KAsync(SecEdgarProvider sec, string ticker, DateTime since, CancellationToken ct)
        {
            var company = await sec.FindTickerAsync(ticker, ct)
                ?? throw new SourceNoDataException("sec", "el ticker no está en la lista de la SEC (¿ETF o índice?)");
            var (all, _) = await sec.GetFilingsAsync(company.Cik, ct);
            var sinceDay = since.ToString("yyyy-MM-dd", CultureInfo.InvariantCulture);
            return all.Filings
                .Where(f => f.Form == "8-K" && string.CompareOrdinal(f.FilingDate, sinceDay) >= 0)
                .Select(f =>
                {
                    var at = DateTime.TryParse(f.AcceptanceDateTime, CultureInfo.InvariantCulture, DateTimeStyles.AdjustToUniversal | DateTimeStyles.AssumeUniversal, out var a)
                        ? a : DateTime.Parse(f.FilingDate, CultureInfo.InvariantCulture, DateTimeStyles.AssumeUniversal | DateTimeStyles.AdjustToUniversal);
                    var items = f.Items.Count > 0 ? string.Join(", ", f.Items.Select(Describe)) : f.PrimaryDocDescription ?? "sin ítems";
                    return new NewsItem($"sec:{f.AccessionNumber}", $"{all.Name} presentó un 8-K: {items}", null, "SEC EDGAR", "sec", "filing", at, f.Url,
                        new[] { ticker });
                })
                .ToList();
        }

        /// <summary>Ítems frecuentes del 8-K con su nombre; el resto va con el número.</summary>
        private static string Describe(string item) => item switch
        {
            "1.01" => "acuerdo relevante (1.01)",
            "2.02" => "resultados (2.02)",
            "2.03" => "deuda nueva (2.03)",
            "5.02" => "cambios de directivos (5.02)",
            "5.07" => "votación de accionistas (5.07)",
            "7.01" => "Reg FD (7.01)",
            "8.01" => "otros eventos (8.01)",
            "9.01" => "anexos (9.01)",
            _ => item,
        };

        /// <summary>Se une por titular normalizado (minúsculas, sin puntuación): queda la fuente preferida con los tickers de todas.</summary>
        public static List<NewsItem> Deduplicate(IEnumerable<NewsItem> items)
        {
            var groups = new Dictionary<string, List<NewsItem>>();
            var order = new List<string>();
            foreach (var item in items)
            {
                var key = Spaces.Replace(NotWordChar.Replace(item.Title.ToLowerInvariant(), ""), " ").Trim();
                if (key.Length == 0)
                    key = item.Id;
                if (!groups.TryGetValue(key, out var list))
                {
                    groups[key] = list = new();
                    order.Add(key);
                }
                list.Add(item);
            }
            return order.Select(k =>
            {
                var list = groups[k];
                var best = list.OrderBy(i => Array.IndexOf(SourcePreference, i.Source) is var p and >= 0 ? p : int.MaxValue).First();
                var tickers = list.SelectMany(i => i.Tickers).Distinct().ToList();
                return best with { Tickers = tickers };
            }).ToList();
        }

        /// <summary>Una fila por fuente (aunque no se haya consultado): error si algo falló, si no ok, si no missing_key, si no skipped.</summary>
        private static List<NewsSourceStatus> Summarize(IEnumerable<Outcome> outcomes)
        {
            var byId = outcomes.GroupBy(o => o.Source).ToDictionary(g => g.Key, g => g.ToList());
            return SourceIds.Select(id =>
            {
                if (!byId.TryGetValue(id, out var list))
                    return new NewsSourceStatus(id, "skipped", "no se consultó en este pedido", 0);
                var status = list.Any(o => o.Status == "error") ? "error"
                    : list.Any(o => o.Status == "ok") ? "ok"
                    : list.Any(o => o.Status == "missing_key") ? "missing_key" : "skipped";
                var messages = list.Where(o => o.Message != null).Select(o => o.Message!).Distinct().ToList();
                if (status == "missing_key")
                    messages.Add(id == "sec" ? "falta SecEdgar:UserAgent" : "falta la clave: cargala en Configuración › Conexiones");
                return new NewsSourceStatus(id, status, messages.Count > 0 ? string.Join(" | ", messages) : null, list.Sum(o => o.Items.Count));
            }).ToList();
        }
    }
}
