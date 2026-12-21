using System.Collections.Concurrent;
using System.Globalization;
using System.Net;
using System.Security.Cryptography;
using System.Text;
using DataFeed.Application.Shared;
using DataFeed.Infrastructure.Providers;
using DataFeed.Infrastructure.Providers.Argentina;
using MediatR;
using Microsoft.Extensions.Configuration;
using Newtonsoft.Json;
using Newtonsoft.Json.Linq;

namespace DataFeed.Application.Data.Argentina
{
    // ───────────────────────── WS-0150 Índices MtR de A3 (API privada con usuario) ─────────────────────────

    /// <summary>Usuario y contraseña de la API de Índices MtR: se guardan como un JSON en <c>Mtr:Credentials</c>.</summary>
    public sealed record MtrCredentials(string Username, string Password)
    {
        public const string ConfigKey = "Mtr:Credentials";

        public static MtrCredentials? Parse(string? value)
        {
            if (string.IsNullOrWhiteSpace(value)) return null;
            try
            {
                var o = JObject.Parse(value);
                var user = ((string?)o["username"])?.Trim();
                var pass = (string?)o["password"];
                return string.IsNullOrEmpty(user) || string.IsNullOrEmpty(pass) ? null : new MtrCredentials(user, pass);
            }
            catch (JsonException) { return null; }
        }

        /// <summary>Huella para separar la caché del token por credencial, sin guardar la contraseña en claro.</summary>
        public string Fingerprint() =>
            Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(Username + "\n" + Password)));
    }

    /// <summary>Simbolos: lista separada por comas (I.CCL,I.CAUCION…); vacío = los nueve.</summary>
    public class MtrIndicesRequest : IRequest<SourcedResponse<List<MtrIndice>>>
    {
        public string? Simbolos { get; set; }
    }

    /// <summary>
    /// Un índice MtR normalizado. Fechas en UTC (ISO). «NA» de la fuente = null. Detalle lleva lo propio de cada índice
    /// (percentiles de la caución, días a vencimiento de los granos, cartera vigente del RFX20…). Error: ese índice no se pudo leer.
    /// </summary>
    public record MtrIndice(string Simbolo, string Nombre, decimal? Valor, string? Fecha, string? Representativo,
        decimal? Cierre, string? FechaCierre, JObject Detalle, string? Error = null);

    public class MtrIndicesHandler : IRequestHandler<MtrIndicesRequest, SourcedResponse<List<MtrIndice>>>
    {
        public const string Base = "https://api.matbarofex.com.ar/v2/";
        private const string Source = "a3-mtr";

        public static readonly IReadOnlyDictionary<string, string> Nombres = new Dictionary<string, string>
        {
            ["I.CCL"] = "Índice CCL",
            ["I.CAUCION"] = "Caución a 1 día, referencia diaria",
            ["CAUC"] = "Caución a 1 día, referencia parcial de la rueda",
            ["I.SOJA"] = "Índice continuo de soja (USD/t)",
            ["I.MAIZ"] = "Índice continuo de maíz (USD/t)",
            ["I.TRIGO"] = "Índice continuo de trigo (USD/t)",
            ["I.RFX20"] = "Índice Rofex 20",
            ["I.BTC"] = "Bitcoin en pesos (BTC/ARS)",
            ["I.ETH"] = "Ether en pesos (ETH/ARS)",
        };

        private static readonly ConcurrentDictionary<string, (string Token, DateTime ExpiresAt)> Tokens = new();
        private static readonly ConcurrentDictionary<string, (JToken Body, DateTime RetrievedAt, DateTime ValidUntil)> Cache = new();
        private static readonly SemaphoreSlim TokenGate = new(1, 1);
        // A3 atiende casi en serie: con los 9 en paralelo algunos tardan más de 12 s (medido el 21/12). De a 3 y con 20 s.
        private static readonly SemaphoreSlim SymbolGate = new(3, 3);
        private static readonly TimeSpan SymbolTimeout = TimeSpan.FromSeconds(20);

        private readonly IConfiguration _config;
        private readonly IHttpClientFactory _client;
        private readonly TimeProvider _clock;

        public MtrIndicesHandler(IConfiguration config, IHttpClientFactory client, TimeProvider? clock = null)
        {
            _config = config;
            _client = client;
            _clock = clock ?? TimeProvider.System;
        }

        /// <summary>Sólo para tests: vacía token y caché.</summary>
        public static void ClearCache() { Tokens.Clear(); Cache.Clear(); }

        public async Task<SourcedResponse<List<MtrIndice>>> Handle(MtrIndicesRequest request, CancellationToken cancellationToken)
        {
            var simbolos = Simbolos(request.Simbolos);
            var creds = MtrCredentials.Parse(_config[MtrCredentials.ConfigKey])
                ?? throw new UpstreamSourceException(Source, "faltan el usuario y la contraseña de Índices MtR: cargalos en Configuración › Conexiones");

            var http = _client.CreateClient();
            var now = _clock.GetUtcNow().UtcDateTime;
            // Sin token no hay ningún índice: ese error (credenciales, bloqueo) es de toda la respuesta, no de cada símbolo.
            if (simbolos.Any(s => !(Cache.TryGetValue(s, out var c) && now < c.ValidUntil)))
                await TokenAsync(http, creds, now, cancellationToken);

            var fromCache = true;
            var indices = await Task.WhenAll(simbolos.Select(async s =>
            {
                try
                {
                    var (body, hit) = await SymbolAsync(http, creds, s, now, cancellationToken);
                    if (!hit) fromCache = false;
                    return Normalizar(s, body);
                }
                catch (UpstreamSourceException ex)
                {
                    return new MtrIndice(s, Nombres[s], null, null, null, null, null, new JObject(), ex.Message);
                }
            }));

            var notes = new List<string>
            {
                "API Índices MtR de A3 Mercados (privada, sin costo, con usuario). Sólo da el último valor: no hay historia.",
                "Fechas en UTC, como las publica A3. «NA» de la fuente = sin dato (null), nunca 0. Representativo: R = representativo, NR = no representativo según la metodología del índice.",
                "Consultas según el manual de buenas prácticas de A3: CCL por franja (12:25, 14:25 y 16:25 hora Argentina); caución diaria y RFX20, una vez después del cierre; CAUC, granos y cripto, cada minuto.",
                "I.CAUCION: valor = tasa de cierre (TNA %); detalle con promedio ponderado, percentiles por volumen, factor de capitalización del mes y fixing proyectado. Granos: USD por tonelada, detalle.diasAVencimiento = promedio ponderado del índice.",
            };
            if (indices.Any(i => i.Error != null))
                notes.Add("Algunos índices no se pudieron leer: van con error y sin valor; el resto sí.");

            var retrieved = simbolos.Select(s => Cache.TryGetValue(s, out var c) ? c.RetrievedAt : now).DefaultIfEmpty(now).Max();
            return new SourcedResponse<List<MtrIndice>>
            {
                Source = Source,
                UpstreamUrl = Base + "symbol/",
                RetrievedAt = retrieved,
                FromCache = fromCache,
                AsOf = indices.Select(i => i.Fecha).Where(f => f != null).Max() ?? retrieved.ToString("yyyy-MM-ddTHH:mm:ssZ", CultureInfo.InvariantCulture),
                Notes = notes,
                Data = indices.ToList(),
            };
        }

        private static List<string> Simbolos(string? raw)
        {
            if (string.IsNullOrWhiteSpace(raw)) return Nombres.Keys.ToList();
            var pedidos = raw.Split(',', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries)
                .Select(s => s.ToUpperInvariant()).Distinct().ToList();
            var desconocidos = pedidos.Where(s => !Nombres.ContainsKey(s)).ToList();
            if (desconocidos.Count > 0)
                throw new ValidationException($"Símbolo desconocido: {string.Join(", ", desconocidos)}. Válidos: {string.Join(", ", Nombres.Keys)}.");
            return pedidos;
        }

        private async Task<(JToken Body, bool FromCache)> SymbolAsync(HttpClient http, MtrCredentials creds, string symbol, DateTime now, CancellationToken ct)
        {
            if (Cache.TryGetValue(symbol, out var c) && now < c.ValidUntil) return (c.Body, true);

            var token = await TokenAsync(http, creds, now, ct);
            var (code, body) = await GetSymbolAsync(http, token, symbol, ct);
            if (code == HttpStatusCode.Unauthorized)
            {
                // Token vencido o revocado: uno nuevo, una sola vez.
                Tokens.TryRemove(creds.Fingerprint(), out _);
                token = await TokenAsync(http, creds, now, ct);
                (code, body) = await GetSymbolAsync(http, token, symbol, ct);
            }
            if (code == HttpStatusCode.Forbidden)
                throw new UpstreamSourceException(Source, $"sin permiso para {symbol}: pedilo a A3 desde el formulario de la API");
            if (code == HttpStatusCode.TooManyRequests)
                throw new UpstreamSourceException(Source, "demasiados pedidos (429): reintentá en un minuto");
            if (code != HttpStatusCode.OK)
                throw new UpstreamSourceException(Source, $"{symbol} respondió {(int)code}");

            var json = ArgentinaFetcher.Parse(Source, body);
            Cache[symbol] = (json, now, ValidUntil(symbol, now));
            return (json, false);
        }

        private static async Task<(HttpStatusCode Code, string Body)> GetSymbolAsync(HttpClient http, string token, string symbol, CancellationToken ct)
        {
            // La barra final es obligatoria: sin ella A3 contesta 301.
            using var req = new HttpRequestMessage(HttpMethod.Get, $"{Base}symbol/{symbol}/");
            req.Headers.TryAddWithoutValidation("Authorization", "Bearer " + token);
            await SymbolGate.WaitAsync(ct);
            using var cts = CancellationTokenSource.CreateLinkedTokenSource(ct);
            cts.CancelAfter(SymbolTimeout);
            try
            {
                using var res = await http.SendAsync(req, cts.Token);
                return (res.StatusCode, await res.Content.ReadAsStringAsync(cts.Token));
            }
            catch (Exception ex) when (ex is HttpRequestException || (ex is OperationCanceledException && !ct.IsCancellationRequested))
            {
                throw new UpstreamSourceException(Source, $"{symbol} sin respuesta en {SymbolTimeout.TotalSeconds:0} s");
            }
            finally { SymbolGate.Release(); }
        }

        private async Task<string> TokenAsync(HttpClient http, MtrCredentials creds, DateTime now, CancellationToken ct)
        {
            var key = creds.Fingerprint();
            if (Tokens.TryGetValue(key, out var t) && now < t.ExpiresAt) return t.Token;
            await TokenGate.WaitAsync(ct);
            try
            {
                if (Tokens.TryGetValue(key, out t) && now < t.ExpiresAt) return t.Token;
                var access = await RequestTokenAsync(http, creds, ct);
                // Dura 24 h como máximo: se renueva antes para no usar uno vencido.
                Tokens[key] = (access, now.AddHours(23));
                return access;
            }
            finally { TokenGate.Release(); }
        }

        /// <summary>POST /v2/token/ con usuario y contraseña. Usuario o contraseña inválidos = UpstreamSourceException con ese motivo.</summary>
        public static async Task<string> RequestTokenAsync(HttpClient http, MtrCredentials creds, CancellationToken ct)
        {
            var payload = JsonConvert.SerializeObject(new { username = creds.Username, password = creds.Password });
            using var req = new HttpRequestMessage(HttpMethod.Post, Base + "token/")
            {
                Content = new StringContent(payload, Encoding.UTF8, "application/json"),
            };
            using var cts = CancellationTokenSource.CreateLinkedTokenSource(ct);
            cts.CancelAfter(TimeSpan.FromSeconds(10));
            HttpResponseMessage res;
            try { res = await http.SendAsync(req, cts.Token); }
            catch (Exception ex) when (ex is HttpRequestException || (ex is OperationCanceledException && !ct.IsCancellationRequested))
            {
                throw new UpstreamSourceException(Source, "sin respuesta al pedir el token");
            }
            using (res)
            {
                var code = (int)res.StatusCode;
                if (code is 400 or 401)
                    throw new UpstreamSourceException(Source, "usuario o contraseña inválidos");
                if (code == 403 || code == 429)
                    throw new UpstreamSourceException(Source, $"A3 bloqueó el pedido de token ({code}): demasiados intentos, reintentá más tarde");
                if (!res.IsSuccessStatusCode)
                    throw new UpstreamSourceException(Source, $"el pedido de token respondió {code}");
                var json = ArgentinaFetcher.Parse(Source, await res.Content.ReadAsStringAsync(ct));
                var access = (string?)json["access"] ?? (string?)json["access_token"];
                return string.IsNullOrWhiteSpace(access)
                    ? throw new UpstreamSourceException(Source, "la respuesta del token cambió de forma (falta access)")
                    : access;
            }
        }

        // ── reutilización según el manual de buenas prácticas de A3 ──

        private static readonly TimeSpan Ar = TimeSpan.FromHours(-3);

        /// <summary>Hasta cuándo sirve lo leído: CCL hasta la próxima franja; caución y RFX20 hasta el próximo cierre; el resto, 1 minuto.</summary>
        public static DateTime ValidUntil(string symbol, DateTime nowUtc) => symbol switch
        {
            "I.CCL" => NextBoundary(nowUtc, new[] { new TimeSpan(12, 25, 0), new TimeSpan(14, 25, 0), new TimeSpan(16, 25, 0) }),
            "I.CAUCION" => NextBoundary(nowUtc, new[] { new TimeSpan(17, 15, 0) }),
            "I.RFX20" => NextBoundary(nowUtc, new[] { new TimeSpan(17, 30, 0) }),
            _ => nowUtc.AddMinutes(1),
        };

        private static DateTime NextBoundary(DateTime nowUtc, TimeSpan[] localTimes)
        {
            var local = nowUtc + Ar;
            foreach (var t in localTimes)
                if (local.TimeOfDay < t) return local.Date + t - Ar;
            return local.Date.AddDays(1) + localTimes[0] - Ar;
        }

        // ── normalización ──

        private static decimal? D(JToken? t) => ArgentinaResponse.Dec(t);

        private static string? Utc(JToken? t)
        {
            var s = ArgentinaResponse.Str(t);
            return s != null && DateTime.TryParseExact(s, "yyyy-MM-dd HH:mm:ss", CultureInfo.InvariantCulture,
                DateTimeStyles.AssumeUniversal | DateTimeStyles.AdjustToUniversal, out var d)
                ? d.ToString("yyyy-MM-ddTHH:mm:ssZ", CultureInfo.InvariantCulture)
                : s;
        }

        private static JObject Pick(JObject src, params (string From, string To)[] map)
        {
            var o = new JObject();
            foreach (var (from, to) in map)
                if (src[from] is { } v) o[to] = D(v) is { } n ? new JValue(n) : v.Type == JTokenType.String && (string?)v == "NA" ? JValue.CreateNull() : v.DeepClone();
            return o;
        }

        public static MtrIndice Normalizar(string symbol, JToken body)
        {
            var nombre = Nombres[symbol];
            if (body is not JObject root)
                throw new UpstreamSourceException(Source, $"{symbol}: la respuesta cambió de forma");

            switch (symbol)
            {
                case "I.CAUCION":
                case "CAUC":
                {
                    var i = (root["instrument"] as JArray)?.OfType<JObject>().FirstOrDefault()
                        ?? throw new UpstreamSourceException(Source, $"{symbol}: la respuesta cambió de forma (falta instrument)");
                    if (symbol == "I.CAUCION")
                        return new MtrIndice(symbol, nombre, D(i["closeIndexValue"]), Utc(i["closeIndexDate"]), null, D(i["closeIndexValue"]), Utc(i["closeIndexDate"]),
                            Pick(i, ("weightedAverageRate", "promedioPonderado"), ("closeIndexVolume", "volumen"), ("p1", "p1"), ("p25", "p25"),
                                ("p75", "p75"), ("p99", "p99"), ("capFactor", "factorCapitalizacionMes"), ("proyectedFixing", "fixingProyectado"),
                                ("projectedFixingAlt", "fixingProyectadoAlt")));
                    return new MtrIndice(symbol, nombre, D(i["indexValue"]), Utc(i["mdEntryDateTime"]), null, null, null,
                        Pick(i, ("weightedAverageRate", "promedioPonderado"), ("indexVolume", "volumen"), ("minValue", "minimo"), ("maxValue", "maximo"),
                            ("lastValue", "ultimo"), ("lastVolume", "volumenUltimo"), ("p1", "p1"), ("p25", "p25"), ("p75", "p75"), ("p99", "p99")));
                }
                case "I.RFX20":
                {
                    var hist = root["historic"] as JObject;
                    var current = root["current"] as JObject;
                    var detalle = new JObject();
                    if (current?["instrument"] is JArray cartera)
                        detalle["carteraVigente"] = new JArray(cartera.OfType<JObject>().Select(x => new JObject
                        {
                            ["simbolo"] = (string?)x["Symbol"],
                            ["cantidad"] = D(x["MDEntrySize"]),
                        }));
                    if (D(current?["divisor"]) is { } div) detalle["divisor"] = div;
                    return new MtrIndice(symbol, nombre, D(hist?["indexValue"]), Utc(hist?["indexValueDateTime"]), null, null, null, detalle);
                }
                case "I.SOJA":
                case "I.MAIZ":
                case "I.TRIGO":
                    return new MtrIndice(symbol, nombre, D(root["indexValue"]), Utc(root["mdEntryDateTime"]), null, null, null,
                        Pick(root, ("maturity", "diasAVencimiento")));
                case "I.BTC":
                case "I.ETH":
                    return new MtrIndice(symbol, nombre, D(root["indexValue"]), Utc(root["mdEntryDateTime"]), ArgentinaResponse.Str(root["representativeness"]),
                        D(root["closeIndexValue"]), Utc(root["closeIndexDate"]),
                        Pick(root, ("nominalValue", "liquidezMedida"), ("costOfTrade", "costoDeLiquidezArs")));
                default: // I.CCL
                    return new MtrIndice(symbol, nombre, D(root["indexValue"]), Utc(root["mdEntryDateTime"]), ArgentinaResponse.Str(root["representativeness"]),
                        D(root["closeIndexValue"]), Utc(root["closeIndexDate"]),
                        Pick(root, ("closeRepresentativeness", "cierreRepresentativo")));
            }
        }
    }
}
