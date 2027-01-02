using System.Net;
using System.Text;
using DataFeed.Application.App.Connections;
using DataFeed.Application.Data.News;
using DataFeed.Application.Shared;
using DataFeed.Infrastructure.Providers;
using DataFeed.Infrastructure.Providers.Fed;
using DataFeed.Infrastructure.Providers.News;
using DataFeed.Infrastructure.Providers.Sec;
using Microsoft.Extensions.Configuration;
using Xunit;

namespace DataFeed.Tests
{
    /// <summary>
    /// WS-0117: noticias de Finnhub, Yahoo, SEC (8-K) y Fed en un formato. Respuestas grabadas (recortes de las reales de
    /// diciembre de 2026): nunca se llama a la red. Cada fuente parsea lo suyo; el handler une, deduplica y avisa por fuente.
    /// </summary>
    [Collection("RuntimeStaticCaches")]
    public class NewsTests
    {
        private static readonly long Now = DateTimeOffset.UtcNow.ToUnixTimeSeconds();
        private static string Epoch(int minutesAgo) => (Now - minutesAgo * 60L).ToString();
        private static string Rfc822(int minutesAgo) => DateTime.UtcNow.AddMinutes(-minutesAgo).ToString("ddd, dd MMM yyyy HH:mm:ss 'GMT'", System.Globalization.CultureInfo.InvariantCulture);
        private static string Iso(int minutesAgo) => DateTime.UtcNow.AddMinutes(-minutesAgo).ToString("yyyy-MM-dd'T'HH:mm:ss.fff'Z'");
        private static string Day(int minutesAgo) => DateTime.UtcNow.AddMinutes(-minutesAgo).ToString("yyyy-MM-dd");

        private static string FinnhubCompany() => $$"""
            [{"category":"company","datetime":{{Epoch(30)}},"headline":"Apple lanza nuevo iPhone!","id":111,"image":"","related":"AAPL","source":"Reuters","summary":"Resumen corto","url":"https://x.test/a1"},
             {"category":"company","datetime":{{Epoch(90)}},"headline":"Apple suma servicios","id":112,"image":"","related":"AAPL,MSFT","source":"CNBC","summary":"","url":"https://x.test/a2"},
             {"category":"company","datetime":{{Epoch(10)}},"headline":"","id":113,"related":"AAPL","source":"X","summary":"","url":"https://x.test/a3"}]
            """;

        private static string FinnhubGeneral() => $$"""
            [{"category":"general","datetime":{{Epoch(5)}},"headline":"Wall Street cierra mixto","id":9,"related":"","source":"AP","summary":"s","url":"https://x.test/g1"}]
            """;

        private static string Yahoo() => $$"""
            {"explains":[],"count":2,"quotes":[],"news":[
             {"uuid":"u-1","title":"Apple lanza nuevo iPhone","publisher":"Yahoo Finance","link":"https://y.test/1","providerPublishTime":{{Epoch(28)}},"type":"STORY","relatedTickers":["AAPL","QCOM"]},
             {"uuid":"u-2","title":"Tariffs spare Taiwan chips","publisher":"24/7 Wall St.","link":"https://y.test/2","providerPublishTime":{{Epoch(60)}},"type":"STORY"}]}
            """;

        private static string Tickers => """{"0":{"cik_str":320193,"ticker":"AAPL","title":"Apple Inc."}}""";

        private static string Submissions() => $$$"""
            {"cik":"0000320193","name":"Apple Inc.","sic":"3571","sicDescription":"Electronic Computers","tickers":["AAPL"],
             "filings":{"recent":{
              "accessionNumber":["0000320193-26-000101","0000320193-26-000090","0000320193-26-000080"],
              "filingDate":["{{{Day(40)}}}","{{{Day(40)}}}","2020-05-01"],
              "reportDate":["","",""],
              "acceptanceDateTime":["{{{Iso(40)}}}","{{{Iso(41)}}}","2020-05-01T20:30:00.000Z"],
              "form":["8-K","4","8-K"],
              "items":["2.02,9.01","",""],
              "primaryDocument":["aapl-8k.htm","form4.xml","old.htm"],
              "primaryDocDescription":["8-K","",""]},"files":[]}}
            """;

        private static string FedRss() => $$"""
            <?xml version="1.0" encoding="utf-8" ?>
            <rss version="2.0"><channel><title>FRB</title>
              <item><title>Federal Reserve issues FOMC statement</title><link><![CDATA[https://www.federalreserve.gov/newsevents/pressreleases/monetary20261210a.htm]]></link>
                <description><![CDATA[Decisión de tasas]]></description><pubDate><![CDATA[{{Rfc822(20)}}]]></pubDate></item>
              <item><title>Old item</title><link><![CDATA[https://www.federalreserve.gov/old.htm]]></link><pubDate><![CDATA[Wed, 25 Nov 2020 20:00:00 GMT]]></pubDate></item>
            </channel></rss>
            """;

        private sealed class Routed : HttpMessageHandler
        {
            private readonly Func<HttpRequestMessage, HttpResponseMessage?> _answer;
            public List<string> Urls { get; } = new();

            public Routed(Func<HttpRequestMessage, HttpResponseMessage?> answer) => _answer = answer;

            public HttpResponseMessage? Answer(HttpRequestMessage request) => _answer(request);

            protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken ct)
            {
                lock (Urls) Urls.Add(request.RequestUri!.ToString());
                return Task.FromResult(_answer(request) ?? new HttpResponseMessage(HttpStatusCode.NotFound));
            }
        }

        /// <summary>Como <see cref="Routed"/>, pero todas las respuestas esperan a <see cref="Open"/>: deja los pedidos en vuelo a la vez.</summary>
        private sealed class Gated : HttpMessageHandler
        {
            private readonly TaskCompletionSource _gate = new();
            private readonly Routed _inner;
            public List<string> Urls { get; } = new();

            public Gated(Routed inner) => _inner = inner;

            public void Open() => _gate.SetResult();

            protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken ct)
            {
                lock (Urls) Urls.Add(request.RequestUri!.ToString());
                await _gate.Task;
                return _inner.Answer(request) ?? new HttpResponseMessage(HttpStatusCode.NotFound);
            }
        }

        private sealed class Factory : IHttpClientFactory
        {
            private readonly HttpMessageHandler _handler;
            public Factory(HttpMessageHandler handler) => _handler = handler;
            public HttpClient CreateClient(string name) => new(_handler, disposeHandler: false);
        }

        private static HttpResponseMessage Ok(string body) => new(HttpStatusCode.OK) { Content = new StringContent(body, Encoding.UTF8, "application/json") };

        private static IConfiguration Config(string? finnhubKey = "k-secret-123") =>
            new ConfigurationBuilder().AddInMemoryCollection(new Dictionary<string, string?>
            {
                ["SecEdgar:UserAgent"] = "GaleCore test contacto@example.com",
                ["Finnhub:ApiKey"] = finnhubKey,
            }).Build();

        private static Routed AllSources() => new(r =>
        {
            var url = r.RequestUri!.ToString();
            return url.Contains("finnhub.io") && url.Contains("company-news") ? Ok(FinnhubCompany())
                : url.Contains("finnhub.io") ? Ok(FinnhubGeneral())
                : url.Contains("finance.yahoo.com") ? Ok(Yahoo())
                : url.Contains("company_tickers") ? Ok(Tickers)
                : url.Contains("/submissions/") ? Ok(Submissions())
                : url.Contains("press_all.xml") ? Ok(FedRss())
                : null;
        });

        private static Task<SourcedResponse<NewsResult>> Run(Routed http, NewsRequest request, string? finnhubKey = "k-secret-123")
        {
            NewsHandler.ClearCache();
            SecEdgarProvider.ClearCache();
            return new NewsHandler(Config(finnhubKey), new Factory(http)).Handle(request, default);
        }

        // ---------- parseo de cada fuente ----------

        [Fact]
        public void El_dia_de_una_noticia_es_el_de_Nueva_York_tambien_con_horario_de_verano()
        {
            Assert.Equal((new DateTime(2026, 12, 22, 5, 0, 0), new DateTime(2026, 12, 23, 5, 0, 0)), NewsHandler.DayWindow(new DateOnly(2026, 12, 22)));
            Assert.Equal((new DateTime(2026, 11, 1, 4, 0, 0), new DateTime(2026, 11, 2, 5, 0, 0)), NewsHandler.DayWindow(new DateOnly(2026, 11, 1)));
        }

        [Theory]
        [InlineData("ayer")]
        [InlineData("2020-01-02")]
        public async Task Un_dia_que_no_se_puede_responder_no_da_una_lista_vacia(string day) =>
            await Assert.ThrowsAsync<DataFeed.Application.Shared.ValidationException>(() => new NewsHandler(Config(null), null!).Handle(new NewsRequest { Tickers = "SPY", Day = day }, default));

        [Fact]
        public void Finnhub_parsea_titular_fecha_utc_y_tickers_y_salta_los_incompletos()
        {
            var items = FinnhubNewsProvider.ParseNews(FinnhubCompany(), "AAPL");

            Assert.Equal(2, items.Count);
            var first = items[0];
            Assert.Equal("finnhub:111", first.Id);
            Assert.Equal("Apple lanza nuevo iPhone!", first.Title);
            Assert.Equal("Resumen corto", first.Summary);
            Assert.Equal("Reuters", first.Publisher);
            Assert.Equal(("finnhub", "news"), (first.Source, first.Kind));
            Assert.Equal(DateTimeKind.Utc, first.PublishedAt.Kind);
            Assert.Equal(new[] { "AAPL" }, first.Tickers);
            Assert.Null(items[1].Summary);
            Assert.Equal(new[] { "AAPL", "MSFT" }, items[1].Tickers);
        }

        [Fact]
        public void Finnhub_con_una_forma_distinta_es_error_explicito()
        {
            var ex = Assert.Throws<UpstreamSourceException>(() => FinnhubNewsProvider.ParseNews("""{"error":"x"}""", null));
            Assert.Contains("cambió de forma", ex.Message);
        }

        [Fact]
        public void Yahoo_parsea_y_suma_el_ticker_consultado_a_los_relacionados()
        {
            var items = YahooNewsProvider.ParseNews(Yahoo(), "aapl");

            Assert.Equal(2, items.Count);
            Assert.Equal("yahoo:u-1", items[0].Id);
            Assert.Equal("Yahoo Finance", items[0].Publisher);
            Assert.Equal(new[] { "AAPL", "QCOM" }, items[0].Tickers);
            Assert.Equal(new[] { "AAPL" }, items[1].Tickers);
            Assert.Equal(DateTimeKind.Utc, items[0].PublishedAt.Kind);
        }

        [Fact]
        public void Yahoo_sin_news_es_error_explicito()
        {
            Assert.Throws<UpstreamSourceException>(() => YahooNewsProvider.ParseNews("""{"quotes":[]}""", "AAPL"));
        }

        [Fact]
        public void Fed_parsea_el_rss_con_fecha_utc_y_sin_tickers()
        {
            var items = FedPressProvider.Parse(FedRss());

            Assert.Equal(2, items.Count);
            Assert.Equal(("fed", "fed", "Reserva Federal"), (items[0].Source, items[0].Kind, items[0].Publisher));
            Assert.Equal("Federal Reserve issues FOMC statement", items[0].Title);
            Assert.Equal("Decisión de tasas", items[0].Summary);
            Assert.Equal("https://www.federalreserve.gov/newsevents/pressreleases/monetary20261210a.htm", items[0].Url);
            Assert.Empty(items[0].Tickers);
            Assert.Equal(new DateTime(2020, 11, 25, 20, 0, 0, DateTimeKind.Utc), items[1].PublishedAt);
        }

        [Fact]
        public void Fed_con_xml_roto_es_error_explicito()
        {
            Assert.Throws<UpstreamSourceException>(() => FedPressProvider.Parse("<html>no es un feed"));
        }

        // ---------- handler ----------

        [Fact]
        public async Task Con_tickers_une_las_cuatro_fuentes_ordenadas_por_fecha_y_con_el_estado_de_cada_una()
        {
            var result = await Run(AllSources(), new NewsRequest { Tickers = "AAPL" });

            var kinds = result.Data.Items.Select(i => (i.Source, i.Kind)).ToList();
            Assert.Contains(("sec", "filing"), kinds);
            Assert.Contains(("fed", "fed"), kinds);
            Assert.Contains(("yahoo", "news"), kinds);
            Assert.Equal(result.Data.Items.OrderByDescending(i => i.PublishedAt).Select(i => i.Id), result.Data.Items.Select(i => i.Id));
            // El 8-K viejo (2020) queda fuera de la ventana de 3 días y el Form 4 no es un 8-K.
            var sec = Assert.Single(result.Data.Items, i => i.Source == "sec");
            Assert.Contains("resultados (2.02)", sec.Title);
            Assert.Equal("sec:0000320193-26-000101", sec.Id);
            Assert.DoesNotContain(result.Data.Items, i => i.Title == "Old item");
            Assert.All(result.Data.Sources, s => Assert.Equal("ok", s.Status));
            Assert.Equal(new[] { "finnhub", "yahoo", "sec", "fed" }, result.Data.Sources.Select(s => s.Id));
        }

        [Fact]
        public async Task Deduplica_por_titular_normalizado_prefiere_finnhub_y_une_los_tickers()
        {
            // «Apple lanza nuevo iPhone!» (Finnhub) y «Apple lanza nuevo iPhone» (Yahoo) son el mismo titular.
            var result = await Run(AllSources(), new NewsRequest { Tickers = "AAPL" });

            var iphone = Assert.Single(result.Data.Items, i => i.Title.StartsWith("Apple lanza nuevo iPhone"));
            Assert.Equal("finnhub", iphone.Source);
            Assert.Contains("QCOM", iphone.Tickers);
            Assert.Contains("AAPL", iphone.Tickers);
        }

        [Fact]
        public void Deduplicate_ignora_mayusculas_y_puntuacion_y_conserva_las_distintas()
        {
            var at = DateTime.UtcNow;
            NewsItem Item(string id, string title, string source, params string[] tickers) =>
                new(id, title, null, "p", source, "news", at, "https://x/" + id, tickers);

            var result = NewsHandler.Deduplicate(new[]
            {
                Item("y", "Fed: Holds Rates, Steady!", "yahoo", "SPY"),
                Item("f", "fed holds rates steady", "finnhub", "QQQ"),
                Item("o", "Otra noticia", "yahoo"),
            });

            Assert.Equal(2, result.Count);
            Assert.Equal("f", result[0].Id);
            Assert.Equal(new[] { "SPY", "QQQ" }, result[0].Tickers);
        }

        [Fact]
        public async Task Sin_clave_de_finnhub_dice_missing_key_y_las_demas_siguen()
        {
            var http = AllSources();
            var result = await Run(http, new NewsRequest { Tickers = "AAPL" }, finnhubKey: null);

            var finnhub = result.Data.Sources.Single(s => s.Id == "finnhub");
            Assert.Equal("missing_key", finnhub.Status);
            Assert.Equal(0, finnhub.Count);
            Assert.Equal("ok", result.Data.Sources.Single(s => s.Id == "yahoo").Status);
            Assert.NotEmpty(result.Data.Items);
            Assert.DoesNotContain(http.Urls, u => u.Contains("finnhub.io"));
        }

        [Fact]
        public async Task Una_fuente_con_error_no_tumba_a_las_demas_y_el_error_no_filtra_la_clave()
        {
            var http = new Routed(r =>
            {
                var url = r.RequestUri!.ToString();
                if (url.Contains("finance.yahoo.com")) return new HttpResponseMessage(HttpStatusCode.TooManyRequests);
                if (url.Contains("finnhub.io")) throw new HttpRequestException($"fallo en {url}");
                return AllSources().Answer(r);
            });

            var result = await Run(http, new NewsRequest { Tickers = "AAPL" });

            var yahoo = result.Data.Sources.Single(s => s.Id == "yahoo");
            Assert.Equal("error", yahoo.Status);
            Assert.Contains("429", yahoo.Message);
            var finnhub = result.Data.Sources.Single(s => s.Id == "finnhub");
            Assert.Equal("error", finnhub.Status);
            Assert.DoesNotContain("k-secret-123", finnhub.Message);
            Assert.DoesNotContain("finnhub.io", finnhub.Message);
            Assert.Equal("ok", result.Data.Sources.Single(s => s.Id == "sec").Status);
            Assert.Equal("ok", result.Data.Sources.Single(s => s.Id == "fed").Status);
            Assert.Contains(result.Data.Items, i => i.Source == "sec");
        }

        [Fact]
        public async Task Un_ticker_que_no_esta_en_la_SEC_queda_skipped_no_error()
        {
            var result = await Run(AllSources(), new NewsRequest { Tickers = "SPY" });

            var sec = result.Data.Sources.Single(s => s.Id == "sec");
            Assert.Equal("skipped", sec.Status);
            Assert.Contains("SPY", sec.Message);
        }

        [Fact]
        public async Task Sin_tickers_trae_lo_general_de_finnhub_y_la_fed_y_deja_yahoo_y_sec_sin_consultar()
        {
            var http = AllSources();
            var result = await Run(http, new NewsRequest());

            Assert.Contains(result.Data.Items, i => i.Title == "Wall Street cierra mixto");
            Assert.Contains(result.Data.Items, i => i.Source == "fed");
            Assert.Equal("skipped", result.Data.Sources.Single(s => s.Id == "yahoo").Status);
            Assert.Equal("skipped", result.Data.Sources.Single(s => s.Id == "sec").Status);
            Assert.DoesNotContain(http.Urls, u => u.Contains("yahoo"));
        }

        [Fact]
        public async Task La_clave_viaja_en_la_query_de_finnhub_pero_nunca_vuelve_en_la_respuesta()
        {
            var http = AllSources();
            var result = await Run(http, new NewsRequest { Tickers = "AAPL" });

            Assert.Contains(http.Urls, u => u.Contains("company-news?symbol=AAPL") && u.Contains("token=k-secret-123"));
            var json = System.Text.Json.JsonSerializer.Serialize(result);
            Assert.DoesNotContain("k-secret-123", json);
        }

        [Fact]
        public async Task Respeta_el_limite_y_cachea_cinco_minutos_por_fuente_y_ticker()
        {
            var http = AllSources();
            var handler = new NewsHandler(Config(), new Factory(http));
            NewsHandler.ClearCache();
            SecEdgarProvider.ClearCache();

            var first = await handler.Handle(new NewsRequest { Tickers = "AAPL", Limit = 2 }, default);
            var calls = http.Urls.Count;
            await handler.Handle(new NewsRequest { Tickers = "AAPL", Limit = 2 }, default);

            Assert.Equal(2, first.Data.Items.Count);
            Assert.Equal(calls, http.Urls.Count);
        }

        [Fact]
        public async Task Un_pedido_de_30_dias_despues_de_uno_de_1_dia_trae_los_items_viejos()
        {
            // Finnhub respeta from/to como la API real: lo que se guarda depende de la ventana que se le pide.
            var http = new Routed(r =>
            {
                var url = r.RequestUri!.ToString();
                if (!(url.Contains("finnhub.io") && url.Contains("company-news")))
                    return AllSources().Answer(r);
                var from = DateOnly.ParseExact(System.Text.RegularExpressions.Regex.Match(url, @"from=([\d-]+)").Groups[1].Value, "yyyy-MM-dd");
                var old = DateTime.UtcNow.AddDays(-5);
                var items = new List<string> { $$"""{"category":"company","datetime":{{Epoch(30)}},"headline":"Apple hoy","id":1,"related":"AAPL","source":"Reuters","summary":"","url":"https://x.test/n1"}""" };
                if (DateOnly.FromDateTime(old) >= from)
                    items.Add($$"""{"category":"company","datetime":{{Epoch(5 * 24 * 60)}},"headline":"Apple hace cinco días","id":2,"related":"AAPL","source":"Reuters","summary":"","url":"https://x.test/n2"}""");
                return Ok("[" + string.Join(",", items) + "]");
            });
            var handler = new NewsHandler(Config(), new Factory(http));
            NewsHandler.ClearCache();
            SecEdgarProvider.ClearCache();

            var one = await handler.Handle(new NewsRequest { Tickers = "AAPL", Days = 1 }, default);
            var thirty = await handler.Handle(new NewsRequest { Tickers = "AAPL", Days = 30 }, default);

            Assert.DoesNotContain(one.Data.Items, i => i.Title == "Apple hace cinco días");
            Assert.Contains(one.Data.Items, i => i.Title == "Apple hoy");
            Assert.Contains(thirty.Data.Items, i => i.Title == "Apple hace cinco días");
            Assert.Equal(1, http.Urls.Count(u => u.Contains("company-news")));   // el segundo pedido salió de la caché
        }

        [Fact]
        public async Task Un_dia_viejo_se_pide_solo_y_no_queda_tapado_por_el_recorte_de_la_fuente()
        {
            var day = DateOnly.FromDateTime(DateTime.UtcNow.AddDays(-20)); var at = new DateTimeOffset(NewsHandler.DayWindow(day).From.AddHours(12)).ToUnixTimeSeconds();
            // Como la API real: con un rango largo devuelve sólo lo de hoy; con el día exacto, lo de ese día.
            var http = new Routed(r =>
            {
                var url = r.RequestUri!.ToString();
                if (!(url.Contains("finnhub.io") && url.Contains("company-news"))) return AllSources().Answer(r);
                return url.Contains($"from={day:yyyy-MM-dd}&to={day:yyyy-MM-dd}")
                    ? Ok($$"""[{"category":"company","datetime":{{at}},"headline":"Titular de ese día","id":9,"related":"SPY","source":"Reuters","summary":"","url":"https://x.test/n9"}]""") : Ok("[]");
            });
            var result = await Run(http, new NewsRequest { Tickers = "SPY", Day = day.ToString("yyyy-MM-dd") });
            Assert.Contains(result.Data.Items, i => i.Title == "Titular de ese día");
            Assert.Equal(2, http.Urls.Count(u => u.Contains("company-news")));
        }

        [Fact]
        public void La_cache_barre_las_vencidas_al_escribir()
        {
            NewsHandler.ClearCache();
            var t0 = DateTime.UtcNow;
            NewsHandler.Remember("yahoo:VIEJO", new(), t0);
            NewsHandler.Remember("yahoo:RECIENTE", new(), t0.AddMinutes(6), clock: t0.AddMinutes(6));

            Assert.False(NewsHandler.IsCached("yahoo:VIEJO"));
            Assert.True(NewsHandler.IsCached("yahoo:RECIENTE"));
        }

        [Fact]
        public void La_cache_no_pasa_del_tope_y_desaloja_las_mas_viejas()
        {
            NewsHandler.ClearCache();
            var now = DateTime.UtcNow;
            for (var i = 0; i < NewsHandler.MaxCacheEntries + 100; i++)
                NewsHandler.Remember($"yahoo:T{i}", new(), now.AddSeconds(-250).AddMilliseconds(i * 100), clock: now);

            Assert.Equal(NewsHandler.MaxCacheEntries, NewsHandler.CacheCount);
            Assert.False(NewsHandler.IsCached("yahoo:T0"));
            Assert.False(NewsHandler.IsCached("yahoo:T99"));
            Assert.True(NewsHandler.IsCached("yahoo:T100"));
            Assert.True(NewsHandler.IsCached($"yahoo:T{NewsHandler.MaxCacheEntries + 99}"));
        }

        [Fact]
        public async Task Dos_pedidos_a_la_vez_hacen_una_sola_llamada_a_cada_fuente()
        {
            var gated = new Gated(AllSources());
            var handler = new NewsHandler(Config(), new Factory(gated));
            NewsHandler.ClearCache();
            SecEdgarProvider.ClearCache();

            var first = handler.Handle(new NewsRequest { Tickers = "AAPL" }, default);
            var second = handler.Handle(new NewsRequest { Tickers = "AAPL" }, default);
            gated.Open();
            var results = await Task.WhenAll(first, second);

            Assert.Equal(1, gated.Urls.Count(u => u.Contains("finance.yahoo.com")));
            Assert.Equal(1, gated.Urls.Count(u => u.Contains("company-news")));
            Assert.Equal(1, gated.Urls.Count(u => u.Contains("press_all.xml")));
            Assert.All(results, r => Assert.All(r.Data.Sources, s => Assert.Equal("ok", s.Status)));
            Assert.Equal(results[0].Data.Items.Select(i => i.Id), results[1].Data.Items.Select(i => i.Id));
        }

        [Fact]
        public async Task Un_fallo_no_queda_cacheado_ni_en_vuelo()
        {
            var yahooCalls = 0;
            var http = new Routed(r =>
            {
                if (r.RequestUri!.ToString().Contains("finance.yahoo.com"))
                    return ++yahooCalls == 1 ? new HttpResponseMessage(HttpStatusCode.TooManyRequests) : Ok(Yahoo());
                return AllSources().Answer(r);
            });
            var handler = new NewsHandler(Config(), new Factory(http));
            NewsHandler.ClearCache();
            SecEdgarProvider.ClearCache();

            var failed = await handler.Handle(new NewsRequest { Tickers = "AAPL" }, default);
            var retried = await handler.Handle(new NewsRequest { Tickers = "AAPL" }, default);

            Assert.Equal("error", failed.Data.Sources.Single(s => s.Id == "yahoo").Status);
            Assert.Equal("ok", retried.Data.Sources.Single(s => s.Id == "yahoo").Status);
            Assert.Equal(2, yahooCalls);
        }

        [Theory]
        [InlineData("AAPL,<script>", null, null)]
        [InlineData("AAPL", 0, null)]
        [InlineData("AAPL", 31, null)]
        [InlineData("AAPL", null, 201)]
        public async Task Valida_el_pedido(string tickers, int? days, int? limit)
        {
            await Assert.ThrowsAsync<ValidationException>(() => Run(AllSources(), new NewsRequest { Tickers = tickers, Days = days, Limit = limit }));
        }

        [Fact]
        public async Task Mas_de_30_tickers_es_un_pedido_invalido()
        {
            var tickers = string.Join(",", Enumerable.Range(0, 31).Select(i => "T" + i));
            await Assert.ThrowsAsync<ValidationException>(() => Run(AllSources(), new NewsRequest { Tickers = tickers }));
        }

        // ---------- catálogo y prueba de conexión ----------

        [Fact]
        public void El_catalogo_trae_finnhub_con_clave_editable_y_yahoo_sin_clave()
        {
            var finnhub = ConnectionCatalog.Find("finnhub")!;
            Assert.Equal(("Finnhub:ApiKey", KeyNeed.Required), (finnhub.ConfigKey, finnhub.Needs));
            Assert.True(ConnectionCatalog.IsEditable(finnhub));
            var yahoo = ConnectionCatalog.Find("yahoo")!;
            Assert.Equal(KeyNeed.None, yahoo.Needs);
            Assert.False(ConnectionCatalog.IsEditable(yahoo));
        }

        [Theory]
        [InlineData(200, "[]", true)]
        [InlineData(200, """{"error":"x"}""", false)]
        [InlineData(401, "", false)]
        [InlineData(403, "", false)]
        [InlineData(500, "", false)]
        public async Task Prueba_de_finnhub_ok_con_un_array_y_clave_invalida_con_401_403(int code, string body, bool ok)
        {
            var http = new HttpClient(new Routed(r => new HttpResponseMessage((HttpStatusCode)code) { Content = new StringContent(body) }));

            var result = await ConnectionTester.RunAsync("finnhub", "k-secret-123", http, default);

            Assert.Equal(ok, result.Ok);
            Assert.DoesNotContain("k-secret-123", result.Message);
            if (code is 401 or 403)
                Assert.Contains("clave inválida", result.Message);
        }

        [Fact]
        public async Task Prueba_de_finnhub_sin_clave_no_llama_a_la_red()
        {
            var routed = new Routed(r => Ok("[]"));

            var result = await ConnectionTester.RunAsync("finnhub", "  ", new HttpClient(routed), default);

            Assert.False(result.Ok);
            Assert.Empty(routed.Urls);
        }
    }
}
