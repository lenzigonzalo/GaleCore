using System.Net;
using System.Text;
using DataFeed.Application.Data.Argentina;
using DataFeed.Application.Shared;
using DataFeed.Infrastructure.Providers;
using Microsoft.Extensions.Configuration;
using Newtonsoft.Json.Linq;
using Xunit;

namespace DataFeed.Tests
{
    /// <summary>
    /// WS-0150: Índices MtR de A3. Respuestas grabadas (recortes de las reales del 21/12/2026): nunca se llama a la red.
    /// Token una vez, barra final en la URL, reintento ante 401, «NA» = null y reutilización según las buenas prácticas de A3.
    /// </summary>
    [Collection("RuntimeStaticCaches")]
    public class MtrIndicesTests
    {
        private const string Creds = """{"username":"gonzalo","password":"S3creta-123"}""";

        private static readonly Dictionary<string, string> Bodies = new()
        {
            ["I.CCL"] = """{"indexValue":1756.9,"mdEntryDateTime":"2026-12-21 17:00:00","unixTimestamp":1797883200,"representativeness":"R","closeIndexValue":1747.37,"closeIndexDate":"2026-12-18 19:00:00","closeRepresentativeness":"R","name":"I.CCL"}""",
            ["I.CAUCION"] = """{"instrument":[{"name":"I.CAUCION","closeIndexValue":22.5,"closeIndexVolume":2169508481539,"weightedAverageRate":22.35,"p1":20.5,"p25":22.35,"p75":22.7,"p99":22.85,"capFactor":"1.00184932","proyectedFixing":24.465,"projectedFixingAlt":23.742,"closeIndexDate":"2026-12-18 17:00:00","unixTimestamp":1797624000}],"name":"I.CAUCION"}""",
            ["CAUC"] = """{"message":"Los valores se actualizan aproximadamente una vez por minuto","instrument":[{"name":"CAUC","indexValue":"NA","indexVolume":"NA","weightedAverageRate":"NA","minValue":"NA","maxValue":"NA","lastValue":"NA","lastVolume":"NA","mdEntryDateTime":"2026-12-21 10:01:00","requestDateTime":"2026-12-21 12:14:14"}],"name":"CAUC"}""",
            ["I.SOJA"] = """{"indexValue":352.97,"maturity":196,"mdEntryDateTime":"2026-12-21 18:04:00","unixTimestamp":1797876240.1311,"name":"I.SOJA"}""",
            ["I.MAIZ"] = """{"indexValue":186.55,"maturity":199,"mdEntryDateTime":"2026-12-21 18:04:00","unixTimestamp":1797876240.1311,"name":"I.MAIZ"}""",
            ["I.TRIGO"] = """{"indexValue":220.49,"maturity":169,"mdEntryDateTime":"2026-12-21 18:04:00","unixTimestamp":1797876240.1311,"name":"I.TRIGO"}""",
            ["I.RFX20"] = """{"projected":{"message":"Cartera proyectada","instrument":[{"Symbol":"ALUA","MDEntrySize":"7.612114"}]},"current":{"message":"Cartera vigente","mdEntryDateTime":"2026-12-19 18:00:00","instrument":[{"Symbol":"ALUA","MDEntrySize":"7.5"},{"Symbol":"GGAL","MDEntrySize":"12.8"}],"divisor":"13229446.800013"},"historic":{"message":"Cartera historica","indexValueDateTime":"2026-12-19 18:00:00","indexValue":"2795093.23","instrument":[]},"name":"I.RFX20"}""",
            ["I.BTC"] = """{"indexValue":78989240.93,"nominalValue":4.31,"costOfTrade":1028388.19,"mdEntryDateTime":"2026-12-21 18:04:00","unixTimestamp":1797887040,"representativeness":"R","closeIndexValue":82167435.18,"closeIndexDate":"2026-12-20 20:00:00","name":"I.BTC"}""",
            ["I.ETH"] = """{"indexValue":2595136.23,"nominalValue":3,"costOfTrade":23724.2,"mdEntryDateTime":"2026-12-21 18:03:54","unixTimestamp":1797887034,"representativeness":"R","closeIndexValue":2720023.1,"closeIndexDate":"2026-12-20 20:00:07","name":"I.ETH"}""",
        };

        private sealed class Api : HttpMessageHandler
        {
            public List<(string Method, string Url, string? Auth, string Body)> Calls { get; } = new();
            public HttpStatusCode TokenStatus { get; set; } = HttpStatusCode.OK;
            public Dictionary<string, HttpStatusCode> SymbolStatus { get; } = new();
            /// <summary>Tokens que la API rechaza con 401 (para probar el reintento).</summary>
            public HashSet<string> Expired { get; } = new();
            private int _tokens;

            protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken ct)
            {
                var body = request.Content is null ? "" : await request.Content.ReadAsStringAsync(ct);
                var auth = request.Headers.TryGetValues("Authorization", out var a) ? a.First() : null;
                var url = request.RequestUri!.ToString();
                lock (Calls) Calls.Add((request.Method.Method, url, auth, body));
                if (url.EndsWith("/v2/token/"))
                {
                    if (TokenStatus != HttpStatusCode.OK) return Json("""{"detail":"No active account"}""", TokenStatus);
                    var n = Interlocked.Increment(ref _tokens);
                    return Json($$"""{"refresh":"r{{n}}","access":"tok{{n}}"}""");
                }
                var symbol = url.Split("/symbol/")[1].TrimEnd('/');
                if (!url.EndsWith("/")) return new HttpResponseMessage(HttpStatusCode.MovedPermanently);
                if (auth != null && Expired.Contains(auth["Bearer ".Length..])) return Json("{}", HttpStatusCode.Unauthorized);
                if (SymbolStatus.TryGetValue(symbol, out var code)) return Json("""{"detail":"x"}""", code);
                return Json(Bodies[symbol]);
            }

            public int TokenCalls => Calls.Count(c => c.Url.EndsWith("/v2/token/"));
            public int SymbolCalls => Calls.Count(c => c.Url.Contains("/symbol/"));
        }

        private sealed class Factory : IHttpClientFactory
        {
            private readonly HttpMessageHandler _handler;
            public Factory(HttpMessageHandler handler) => _handler = handler;
            public HttpClient CreateClient(string name) => new(_handler, disposeHandler: false);
        }

        private sealed class Clock : TimeProvider
        {
            public DateTimeOffset Now { get; set; } = new(2026, 12, 21, 18, 5, 0, TimeSpan.Zero); // 15:05 en Argentina
            public override DateTimeOffset GetUtcNow() => Now;
        }

        private static HttpResponseMessage Json(string body, HttpStatusCode code = HttpStatusCode.OK) =>
            new(code) { Content = new StringContent(body, Encoding.UTF8, "application/json") };

        private static IConfiguration Config(string? creds = Creds) =>
            new ConfigurationBuilder().AddInMemoryCollection(new Dictionary<string, string?> { [MtrCredentials.ConfigKey] = creds }).Build();

        private static MtrIndicesHandler Handler(Api api, Clock? clock = null, string? creds = Creds) =>
            new(Config(creds), new Factory(api), clock ?? new Clock());

        public MtrIndicesTests() => MtrIndicesHandler.ClearCache();

        [Fact]
        public async Task Trae_los_nueve_con_un_solo_token_bearer_y_barra_final()
        {
            var api = new Api();
            var result = await Handler(api).Handle(new MtrIndicesRequest(), default);

            Assert.Equal("a3-mtr", result.Source);
            Assert.Equal(9, result.Data.Count);
            Assert.All(result.Data, i => Assert.Null(i.Error));
            Assert.Equal(1, api.TokenCalls);
            var token = api.Calls.Single(c => c.Url.EndsWith("/v2/token/"));
            Assert.Equal("POST", token.Method);
            Assert.Equal("gonzalo", (string?)JObject.Parse(token.Body)["username"]);
            Assert.All(api.Calls.Where(c => c.Url.Contains("/symbol/")), c =>
            {
                Assert.EndsWith("/", c.Url);
                Assert.Equal("Bearer tok1", c.Auth);
            });
            Assert.False(result.FromCache);
        }

        [Fact]
        public async Task Normaliza_cada_indice()
        {
            var result = await Handler(new Api()).Handle(new MtrIndicesRequest(), default);
            MtrIndice Get(string s) => result.Data.Single(i => i.Simbolo == s);

            var ccl = Get("I.CCL");
            Assert.Equal((1756.9m, "2026-12-21T17:00:00Z", "R"), (ccl.Valor, ccl.Fecha, ccl.Representativo));
            Assert.Equal((1747.37m, "2026-12-18T19:00:00Z"), (ccl.Cierre, ccl.FechaCierre));

            var caucion = Get("I.CAUCION");
            Assert.Equal((22.5m, "2026-12-18T17:00:00Z"), (caucion.Valor, caucion.Fecha));
            Assert.Equal(22.35m, (decimal)caucion.Detalle["promedioPonderado"]!);
            Assert.Equal(20.5m, (decimal)caucion.Detalle["p1"]!);
            Assert.Equal(24.465m, (decimal)caucion.Detalle["fixingProyectado"]!);
            Assert.Equal(1.00184932m, (decimal)caucion.Detalle["factorCapitalizacionMes"]!);

            var soja = Get("I.SOJA");
            Assert.Equal(352.97m, soja.Valor);
            Assert.Equal(196m, (decimal)soja.Detalle["diasAVencimiento"]!);

            var rfx = Get("I.RFX20");
            Assert.Equal((2795093.23m, "2026-12-19T18:00:00Z"), (rfx.Valor, rfx.Fecha));
            var cartera = (JArray)rfx.Detalle["carteraVigente"]!;
            Assert.Equal(2, cartera.Count);
            Assert.Equal("GGAL", (string?)cartera[1]["simbolo"]);
            Assert.Equal(12.8m, (decimal)cartera[1]["cantidad"]!);

            var btc = Get("I.BTC");
            Assert.Equal((78989240.93m, 82167435.18m), (btc.Valor, btc.Cierre));
            Assert.Equal(1028388.19m, (decimal)btc.Detalle["costoDeLiquidezArs"]!);
        }

        [Fact]
        public async Task NA_de_la_fuente_es_null_nunca_cero()
        {
            var result = await Handler(new Api()).Handle(new MtrIndicesRequest { Simbolos = "CAUC" }, default);
            var cauc = Assert.Single(result.Data);
            Assert.Null(cauc.Valor);
            Assert.Equal("2026-12-21T10:01:00Z", cauc.Fecha);
            Assert.Equal(JTokenType.Null, cauc.Detalle["promedioPonderado"]!.Type);
            Assert.Equal(JTokenType.Null, cauc.Detalle["volumen"]!.Type);
        }

        [Fact]
        public async Task Token_vencido_pide_otro_una_vez_y_reintenta()
        {
            var api = new Api();
            api.Expired.Add("tok1");
            var result = await Handler(api).Handle(new MtrIndicesRequest { Simbolos = "I.SOJA" }, default);

            Assert.Equal(352.97m, Assert.Single(result.Data).Valor);
            Assert.Equal(2, api.TokenCalls);
            Assert.Equal("Bearer tok2", api.Calls.Last().Auth);
        }

        [Fact]
        public async Task Usuario_o_contrasena_invalidos_es_error_de_toda_la_respuesta()
        {
            var api = new Api { TokenStatus = HttpStatusCode.Unauthorized };
            var ex = await Assert.ThrowsAsync<UpstreamSourceException>(() => Handler(api).Handle(new MtrIndicesRequest(), default));

            Assert.Contains("usuario o contraseña inválidos", ex.Message);
            Assert.DoesNotContain("S3creta-123", ex.Message);
            Assert.Equal(0, api.SymbolCalls);
        }

        [Fact]
        public async Task Sin_credenciales_no_llama_y_dice_donde_cargarlas()
        {
            var api = new Api();
            var ex = await Assert.ThrowsAsync<UpstreamSourceException>(() => Handler(api, creds: null).Handle(new MtrIndicesRequest(), default));
            Assert.Contains("Conexiones", ex.Message);
            Assert.Empty(api.Calls);
        }

        [Fact]
        public async Task Un_simbolo_sin_permiso_va_con_error_y_no_tumba_a_los_demas()
        {
            var api = new Api();
            api.SymbolStatus["I.RFX20"] = HttpStatusCode.Forbidden;
            var result = await Handler(api).Handle(new MtrIndicesRequest { Simbolos = "I.RFX20,I.CCL" }, default);

            var rfx = result.Data.Single(i => i.Simbolo == "I.RFX20");
            Assert.Null(rfx.Valor);
            Assert.Contains("sin permiso para I.RFX20", rfx.Error);
            Assert.Equal(1756.9m, result.Data.Single(i => i.Simbolo == "I.CCL").Valor);
            Assert.Contains(result.Notes, n => n.Contains("no se pudieron leer"));
        }

        [Fact]
        public async Task Simbolo_desconocido_es_error_de_validacion()
        {
            var ex = await Assert.ThrowsAsync<ValidationException>(() => Handler(new Api()).Handle(new MtrIndicesRequest { Simbolos = "I.CCL,I.DOLAREXPO" }, default));
            Assert.Contains("I.DOLAREXPO", ex.Message);
        }

        [Fact]
        public async Task Reutiliza_lo_leido_segun_las_buenas_practicas()
        {
            var api = new Api();
            var clock = new Clock();
            await Handler(api, clock).Handle(new MtrIndicesRequest { Simbolos = "I.CCL,I.SOJA" }, default);
            Assert.Equal(2, api.SymbolCalls);

            clock.Now = clock.Now.AddSeconds(30);
            var again = await Handler(api, clock).Handle(new MtrIndicesRequest { Simbolos = "I.CCL,I.SOJA" }, default);
            Assert.Equal(2, api.SymbolCalls);
            Assert.True(again.FromCache);

            clock.Now = clock.Now.AddMinutes(1); // la soja vence al minuto; el CCL sigue hasta la franja de las 16:25
            await Handler(api, clock).Handle(new MtrIndicesRequest { Simbolos = "I.CCL,I.SOJA" }, default);
            Assert.Equal(3, api.SymbolCalls);
            Assert.Equal(1, api.TokenCalls);
        }

        [Theory]
        [InlineData("I.CCL", "2026-12-21T13:00:00Z", "2026-12-21T15:25:00Z")]  // 10:00 AR → 12:25 AR
        [InlineData("I.CCL", "2026-12-21T18:05:00Z", "2026-12-21T19:25:00Z")]  // 15:05 AR → 16:25 AR
        [InlineData("I.CCL", "2026-12-21T19:30:00Z", "2026-12-22T15:25:00Z")]  // después de 16:25 → mañana 12:25
        [InlineData("I.CAUCION", "2026-12-21T18:05:00Z", "2026-12-21T20:15:00Z")]
        [InlineData("I.RFX20", "2026-12-21T21:00:00Z", "2026-12-22T20:30:00Z")]
        [InlineData("I.BTC", "2026-12-21T18:05:00Z", "2026-12-21T18:06:00Z")]
        public void Hasta_cuando_sirve_cada_indice(string symbol, string now, string expected)
        {
            var at = DateTime.Parse(now, null, System.Globalization.DateTimeStyles.AdjustToUniversal);
            Assert.Equal(DateTime.Parse(expected, null, System.Globalization.DateTimeStyles.AdjustToUniversal), MtrIndicesHandler.ValidUntil(symbol, at));
        }

        [Theory]
        [InlineData("""{"username":"a","password":"b"}""", true)]
        [InlineData("""{"username":"a","password":""}""", false)]
        [InlineData("""{"username":"  ","password":"b"}""", false)]
        [InlineData("usuario:clave", false)]
        [InlineData("", false)]
        public void Credenciales_validas(string value, bool ok) => Assert.Equal(ok, MtrCredentials.Parse(value) != null);
    }
}
