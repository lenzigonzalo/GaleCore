using System.Collections.Concurrent;
using System.Xml.Linq;
using Microsoft.Extensions.Logging;

namespace DataFeed.Infrastructure.Providers.Ibkr
{
    /// <summary>Lectura del reporte Flex de IBKR por usuario (WS-0108). Interfaz para probar el servicio sin red.</summary>
    public interface IIbkrFlexClient
    {
        /// <summary>
        /// Trae el reporte (SendRequest + GetStatement). Con <paramref name="useCache"/> reutiliza el de los últimos 10 minutos.
        /// <see cref="IbkrCredentialInvalidException"/> si IBKR rechaza el token o la Query ID.
        /// </summary>
        Task<IbkrFlexReport> GetReportAsync(Guid userId, IbkrCredentials credentials, bool useCache, CancellationToken ct);

        /// <summary>
        /// El mismo reporte para un rango de fechas (<c>fd</c>/<c>td</c> del Flex, hasta 365 días; WS-0130 tramo B): operaciones,
        /// movimientos y valor diario del período. Guardado aparte del reporte del día, con el mismo tiempo de vida.
        /// </summary>
        Task<IbkrFlexReport> GetReportAsync(Guid userId, IbkrCredentials credentials, DateOnly from, DateOnly to, bool useCache, CancellationToken ct);

        /// <summary>Olvida el reporte guardado del usuario (al cambiar o borrar su credencial).</summary>
        void Forget(Guid userId);
    }

    /// <summary>
    /// Cliente del Flex Web Service de IBKR (v3): <c>SendRequest</c> devuelve un código de referencia y <c>GetStatement</c>
    /// el XML del reporte; si IBKR todavía lo está generando (1019) o limita los pedidos (1018) se reintenta con esperas
    /// cortas. El token viaja en la query string: el cliente HTTP se registra sin loguear URIs y ningún mensaje de
    /// excepción ni log incluye la URL ni el token. El reporte parseado se guarda 10 minutos por usuario (es dato de cierre
    /// e IBKR limita los pedidos).
    /// </summary>
    public sealed class IbkrFlexClient : IIbkrFlexClient
    {
        public const string Source = "IBKR";
        public const string HttpClientName = "ibkr";
        public const string SendRequestUrl = "https://ndcdyn.interactivebrokers.com/AccountManagement/FlexWebService/SendRequest";
        public const string DefaultGetStatementUrl = "https://ndcdyn.interactivebrokers.com/AccountManagement/FlexWebService/GetStatement";

        /// <summary>No se pudo conectar al host (DNS, red). Nunca lleva la URL: se convierte en <see cref="UpstreamSourceException"/>.</summary>
        private sealed class Unreachable : Exception
        {
        }
        public static readonly TimeSpan Timeout = TimeSpan.FromSeconds(20);
        public static readonly TimeSpan CacheTtl = TimeSpan.FromMinutes(10);
        /// <summary>≈25 s en total antes de rendirse.</summary>
        public static readonly TimeSpan[] DefaultWaits =
            { TimeSpan.FromSeconds(2), TimeSpan.FromSeconds(3), TimeSpan.FromSeconds(5), TimeSpan.FromSeconds(5), TimeSpan.FromSeconds(5), TimeSpan.FromSeconds(5) };

        private sealed record Cached(string QueryId, DateTime At, IbkrFlexReport Report);

        /// <summary>Máximo de días que acepta el Flex en un pedido con rango.</summary>
        public const int MaxRangeDays = 365;

        private readonly IHttpClientFactory _http;
        private readonly ILogger<IbkrFlexClient>? _logger;
        private readonly TimeSpan[] _waits;
        private readonly Func<DateTime> _now;
        // Clave: usuario + rango ("" = el período de la consulta, normalmente el último día).
        private readonly ConcurrentDictionary<(Guid User, string Range), Cached> _cache = new();
        // Un pedido a IBKR por usuario a la vez (WS-0130): dos vistas que piden a la vez esperan y comparten el mismo reporte,
        // en vez de disparar dos SendRequest seguidos que IBKR rechaza con 1018.
        private readonly ConcurrentDictionary<Guid, SemaphoreSlim> _gates = new();

        /// <param name="waits">Esperas entre reintentos de GetStatement (los tests pasan ceros).</param>
        public IbkrFlexClient(IHttpClientFactory http, ILogger<IbkrFlexClient>? logger = null, TimeSpan[]? waits = null, Func<DateTime>? now = null)
        {
            _http = http;
            _logger = logger;
            _waits = waits ?? DefaultWaits;
            _now = now ?? (() => DateTime.UtcNow);
        }

        public void Forget(Guid userId)
        {
            foreach (var key in _cache.Keys.Where(k => k.User == userId).ToList()) _cache.TryRemove(key, out _);
        }

        public Task<IbkrFlexReport> GetReportAsync(Guid userId, IbkrCredentials credentials, bool useCache, CancellationToken ct) =>
            GetAsync(userId, credentials, null, useCache, ct);

        public Task<IbkrFlexReport> GetReportAsync(Guid userId, IbkrCredentials credentials, DateOnly from, DateOnly to, bool useCache, CancellationToken ct)
        {
            if (to < from || to.DayNumber - from.DayNumber >= MaxRangeDays)
                throw new ArgumentOutOfRangeException(nameof(from), $"El rango del Flex va de 1 a {MaxRangeDays} días.");
            return GetAsync(userId, credentials, (from, to), useCache, ct);
        }

        private async Task<IbkrFlexReport> GetAsync(Guid userId, IbkrCredentials credentials, (DateOnly From, DateOnly To)? range, bool useCache, CancellationToken ct)
        {
            var key = (userId, range is { } r ? $"{r.From:yyyyMMdd}-{r.To:yyyyMMdd}" : "");
            bool Fresh(out IbkrFlexReport? report)
            {
                report = useCache && _cache.TryGetValue(key, out var hit) && hit.QueryId == credentials.QueryId && _now() - hit.At < CacheTtl ? hit.Report : null;
                return report != null;
            }
            if (Fresh(out var cached)) return cached!;

            var gate = _gates.GetOrAdd(userId, _ => new SemaphoreSlim(1, 1));
            await gate.WaitAsync(ct);
            try
            {
                if (Fresh(out cached)) return cached!;   // lo trajo el pedido que estaba delante
                var (reference, getUrl) = await SendRequestAsync(credentials, range, ct);
                IbkrFlexReport report;
                try { report = await GetStatementAsync(credentials, reference, getUrl, ct); }
                catch (Unreachable) when (getUrl != DefaultGetStatementUrl)
                {
                    // IBKR indica otro host para bajar el reporte (gdcdyn) y hay redes que no lo resuelven (visto el 15/12 en la
                    // PC del owner); el del pedido (ndcdyn) también lo sirve.
                    _logger?.LogWarning("IBKR Flex: el host de GetStatement no conecta; se usa el del pedido.");
                    report = await GetStatementAsync(credentials, reference, DefaultGetStatementUrl, ct);
                }
                _cache[key] = new Cached(credentials.QueryId, _now(), report);
                return report;
            }
            catch (Unreachable) { throw new UpstreamSourceException(Source, "no se pudo conectar."); }
            finally { gate.Release(); }
        }

        private async Task<(string Reference, string Url)> SendRequestAsync(IbkrCredentials c, (DateOnly From, DateOnly To)? range, CancellationToken ct)
        {
            var url = $"{SendRequestUrl}?t={Uri.EscapeDataString(c.Token)}&q={Uri.EscapeDataString(c.QueryId)}&v=3";
            if (range is { } r) url += $"&fd={r.From:yyyyMMdd}&td={r.To:yyyyMMdd}";
            var status = StatusOf(await FetchAsync(url, ct));
            if (status.Ok && !string.IsNullOrEmpty(status.Reference))
                return (status.Reference, string.IsNullOrEmpty(status.Url) ? DefaultGetStatementUrl : status.Url);
            throw Fail(status);
        }

        private async Task<IbkrFlexReport> GetStatementAsync(IbkrCredentials c, string reference, string getUrl, CancellationToken ct)
        {
            var url = $"{getUrl}?q={Uri.EscapeDataString(reference)}&t={Uri.EscapeDataString(c.Token)}&v=3";
            for (var attempt = 0; ; attempt++)
            {
                var doc = await FetchAsync(url, ct);
                if (doc.Root?.Name.LocalName == "FlexQueryResponse") return IbkrFlexParser.ParseReport(doc);
                var status = StatusOf(doc);
                if (status.Code is "1019" or "1018")
                {
                    if (attempt >= _waits.Length)
                        throw new UpstreamSourceException(Source, "IBKR todavía está generando el reporte; probá en un minuto.");
                    if (_waits[attempt] > TimeSpan.Zero) await Task.Delay(_waits[attempt], ct);
                    continue;
                }
                throw Fail(status);
            }
        }

        // ── errores ───────────────────────────────────────────────────────────────────────────────────────────

        private sealed record Status(bool Ok, string? Reference, string? Url, string? Code, string? Message);

        private static Status StatusOf(XDocument doc)
        {
            var root = doc.Root;
            string? Get(string n) => root?.Element(n)?.Value.Trim();
            var ok = string.Equals(Get("Status"), "Success", StringComparison.OrdinalIgnoreCase);
            return new Status(ok, Get("ReferenceCode"), Get("Url"), Get("ErrorCode"), Get("ErrorMessage"));
        }

        /// <summary>Credencial rechazada o caída de IBKR. El mensaje es de IBKR y nunca lleva la URL ni el token.</summary>
        private static Exception Fail(Status s) => s.Code switch
        {
            "1012" => new IbkrCredentialInvalidException("El token de Flex de IBKR venció; generá uno nuevo en el portal."),
            "1015" => new IbkrCredentialInvalidException("IBKR no reconoce el token de Flex. Revisalo en Configuración › Conexiones › Brokers."),
            "1014" => new IbkrCredentialInvalidException("IBKR no encontró esa Query ID. Revisala en Configuración › Conexiones › Brokers."),
            "1018" => new UpstreamSourceException(Source, "IBKR limita las consultas seguidas; probá en un minuto."),
            "1013" => new IbkrCredentialInvalidException("El token de Flex de IBKR tiene restricción de IP y este servidor no está permitido; quitala en el portal."),
            _ => new UpstreamSourceException(Source, string.IsNullOrWhiteSpace(s.Message)
                ? "devolvió una respuesta que no se entiende."
                : $"{s.Message}{(s.Code == null ? "" : $" (código {s.Code})")}"),
        };

        // ── HTTP ──────────────────────────────────────────────────────────────────────────────────────────────

        private async Task<XDocument> FetchAsync(string url, CancellationToken ct)
        {
            string body;
            int status;
            try
            {
                using var cts = CancellationTokenSource.CreateLinkedTokenSource(ct);
                cts.CancelAfter(Timeout);
                using var request = new HttpRequestMessage(HttpMethod.Get, url);
                // IBKR rechaza los pedidos sin User-Agent.
                request.Headers.TryAddWithoutValidation("User-Agent", "GaleCore/1.0");
                using var response = await _http.CreateClient(HttpClientName).SendAsync(request, cts.Token);
                status = (int)response.StatusCode;
                body = await response.Content.ReadAsStringAsync(cts.Token);
            }
            catch (OperationCanceledException) when (!ct.IsCancellationRequested)
            {
                throw new UpstreamSourceException(Source, $"sin respuesta en {(int)Timeout.TotalSeconds} s.");
            }
            catch (HttpRequestException)
            {
                // El texto de la excepción puede traer la URL (con el token): no se usa.
                throw new Unreachable();
            }

            if (status is < 200 or >= 300)
            {
                _logger?.LogWarning("IBKR Flex respondió {Status}.", status);
                throw new UpstreamSourceException(Source, $"respondió {status}.");
            }
            try { return IbkrFlexParser.Load(body); }
            catch (System.Xml.XmlException) { throw new UpstreamSourceException(Source, "devolvió una respuesta ilegible."); }
        }
    }
}
