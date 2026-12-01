using DataFeed.Application.App.News;
using DataFeed.Application.Data.News;
using DataFeed.Application.Shared;
using DataFeed.Infrastructure.Providers;
using DataFeed.Infrastructure.Providers.News;
using DataFeed.Infrastructure.Providers.Tastytrade;
using Xunit;

namespace DataFeed.Tests
{
    /// <summary>
    /// WS-0117 fase 2: noticias por usuario con relevancia y motivo. La lógica de puntaje (<see cref="NewsRelevance"/>) se prueba
    /// pura; la lectura de señales (<see cref="UserNewsService"/>) con brokers, base y fuentes de noticias falsos: nunca hay red.
    /// </summary>
    public class UserNewsTests
    {
        private static readonly DateTime Now = new(2026, 12, 1, 15, 0, 0, DateTimeKind.Utc);

        private static NewsItem Item(string id, string title, DateTime at, string kind = "news", params string[] tickers)
            => new(id, title, null, "Pub", kind == "filing" ? "sec" : kind == "fed" ? "fed" : "yahoo", kind, at, $"https://x.test/{id}", tickers);

        private static Dictionary<string, NewsSignal> Universe(params NewsSignal[] signals) => NewsRelevance.WithMacro(signals);

        // ── puntaje y decaimiento ────────────────────────────────────────────────────────────────────────────

        [Fact]
        public void Score_se_reduce_a_la_mitad_cada_24_horas()
        {
            Assert.Equal(1.0, NewsRelevance.Score(1.0, Now, Now, false), 6);
            Assert.Equal(0.5, NewsRelevance.Score(1.0, Now.AddHours(-24), Now, false), 6);
            Assert.Equal(0.25, NewsRelevance.Score(1.0, Now.AddHours(-48), Now, false), 6);
            Assert.Equal(0.425, NewsRelevance.Score(0.85, Now.AddHours(-24), Now, false), 6);
        }

        [Fact]
        public void Score_una_noticia_del_futuro_no_pasa_del_peso()
        {
            Assert.Equal(0.6, NewsRelevance.Score(0.6, Now.AddMinutes(3), Now, false), 6);
        }

        [Fact]
        public void Score_el_8K_de_una_posicion_suma_0_3()
        {
            Assert.Equal(1.3, NewsRelevance.Score(1.0, Now, Now, true), 6);
        }

        [Fact]
        public void Rank_ordena_por_puntaje_y_el_8K_de_una_posicion_sube()
        {
            var universe = Universe(NewsRelevance.Position("NVDA"), NewsRelevance.Watchlist("AAPL"));
            var items = new[]
            {
                Item("a", "Apple nueva", Now.AddHours(-1), "news", "AAPL"),
                Item("n", "Nvidia vieja", Now.AddHours(-48), "news", "NVDA"),
                Item("f", "NVIDIA presentó un 8-K", Now.AddHours(-48), "filing", "NVDA"),
            };

            var ranked = NewsRelevance.Rank(items, universe, Now, 10);

            Assert.Equal(new[] { "a", "f", "n" }, ranked.Select(r => r.Id));
            Assert.Equal(0.583, ranked[0].Score, 3);  // 0.6 × 0.5^(1/24)
            Assert.Equal(0.55, ranked[1].Score, 3);   // 1.0 × 0.25 + 0.3 del 8-K
            Assert.Equal(0.25, ranked[2].Score, 3);
        }

        [Fact]
        public void Rank_respeta_el_limit_y_corta_por_puntaje()
        {
            var universe = Universe(NewsRelevance.Position("NVDA"));
            var items = Enumerable.Range(0, 5).Select(i => Item($"i{i}", $"t{i}", Now.AddHours(-i), "news", "NVDA")).ToList();

            var ranked = NewsRelevance.Rank(items, universe, Now, 2);

            Assert.Equal(new[] { "i0", "i1" }, ranked.Select(r => r.Id));
        }

        // ── prioridad de señales ─────────────────────────────────────────────────────────────────────────────

        [Fact]
        public void Merge_un_ticker_en_varias_senales_queda_con_el_mayor_peso_y_su_motivo()
        {
            var universe = NewsRelevance.Merge(new[]
            {
                NewsRelevance.Interest("NVDA"), NewsRelevance.Watchlist("NVDA"), NewsRelevance.Position("NVDA"), NewsRelevance.Mentioned("NVDA"),
            });

            var nvda = Assert.Single(universe).Value;
            Assert.Equal(1.0, nvda.Weight);
            Assert.Equal("Tenés NVDA", nvda.Reason);
        }

        [Fact]
        public void Pesos_y_motivos_de_cada_senal()
        {
            Assert.Equal((1.0, "Tenés NVDA"), (NewsRelevance.Position("NVDA").Weight, NewsRelevance.Position("NVDA").Reason));
            Assert.Equal((0.85, "SPY: tu estrategia RPF"), (NewsRelevance.Shadow("SPY", "RPF").Weight, NewsRelevance.Shadow("SPY", "RPF").Reason));
            Assert.Equal((0.6, "Seguís AAPL"), (NewsRelevance.Watchlist("AAPL").Weight, NewsRelevance.Watchlist("AAPL").Reason));
            Assert.Equal((0.45, "Está en tus intereses"), (NewsRelevance.Interest("AMD").Weight, NewsRelevance.Interest("AMD").Reason));
            Assert.Equal((0.45, "Lo hablaste en el chat"), (NewsRelevance.Mentioned("AMD").Weight, NewsRelevance.Mentioned("AMD").Reason));
            Assert.Equal((0.5, "Macro: mueve el mercado"), (NewsRelevance.Macro("SPY").Weight, NewsRelevance.Macro("SPY").Reason));
        }

        [Fact]
        public void Una_noticia_con_varios_tickers_toma_el_de_mayor_peso()
        {
            var universe = Universe(NewsRelevance.Interest("AMD"), NewsRelevance.Position("NVDA"));

            var ranked = NewsRelevance.Rank(new[] { Item("a", "Chips", Now, "news", "AMD", "NVDA") }, universe, Now, 10);

            var r = Assert.Single(ranked);
            Assert.Equal("NVDA", r.MatchedTicker);
            Assert.Equal("Tenés NVDA", r.Reason);
        }

        // ── macro ────────────────────────────────────────────────────────────────────────────────────────────

        [Fact]
        public void Macro_sin_exposicion_no_entra()
        {
            var universe = NewsRelevance.WithMacro(Array.Empty<NewsSignal>());

            Assert.Empty(universe);
            Assert.Empty(NewsRelevance.Rank(new[]
            {
                Item("s", "SPY sube", Now, "news", "SPY"),
                Item("fed", "La Fed mantiene la tasa", Now, "fed"),
            }, universe, Now, 10));
        }

        [Fact]
        public void Macro_con_exposicion_entra_con_0_5_y_los_comunicados_de_la_Fed_tambien()
        {
            var universe = Universe(NewsRelevance.Position("NVDA"));
            var items = new[]
            {
                Item("s", "SPY sube", Now, "news", "SPY"),
                Item("q", "QQQ baja", Now, "news", "QQQ"),
                Item("i", "IWM lateral", Now, "news", "IWM"),
                Item("d", "DIA record", Now, "news", "DIA"),
                Item("fed", "La Fed mantiene la tasa", Now, "fed"),
            };

            var ranked = NewsRelevance.Rank(items, universe, Now, 10);

            Assert.Equal(5, ranked.Count);
            Assert.All(ranked, r => Assert.Equal("Macro: mueve el mercado", r.Reason));
            Assert.All(ranked, r => Assert.Equal(0.5, r.Score, 3));
            Assert.Null(ranked.Single(r => r.Id == "fed").MatchedTicker);
        }

        [Fact]
        public void Macro_si_SPY_ya_es_una_estrategia_gana_el_peso_mayor()
        {
            var universe = Universe(NewsRelevance.Shadow("SPY", "RPF"));

            var r = Assert.Single(NewsRelevance.Rank(new[] { Item("s", "SPY sube", Now, "news", "SPY") }, universe, Now, 10));

            Assert.Equal("SPY: tu estrategia RPF", r.Reason);
            Assert.Equal(0.85, r.Score, 3);
        }

        [Fact]
        public void Una_noticia_de_una_posicion_que_nombra_SPY_gana_por_la_posicion()
        {
            var universe = Universe(NewsRelevance.Position("NVDA"));

            var r = Assert.Single(NewsRelevance.Rank(new[] { Item("a", "Chips y mercado", Now, "news", "SPY", "NVDA") }, universe, Now, 10));

            Assert.Equal("NVDA", r.MatchedTicker);
        }

        [Fact]
        public void El_8K_de_un_ticker_que_no_es_posicion_no_suma_el_bono()
        {
            var universe = Universe(NewsRelevance.Watchlist("AAPL"));

            var r = Assert.Single(NewsRelevance.Rank(new[] { Item("f", "Apple presentó un 8-K", Now, "filing", "AAPL") }, universe, Now, 10));

            Assert.Equal(0.6, r.Score, 3);
        }

        // ── lo que no pega queda afuera ──────────────────────────────────────────────────────────────────────

        [Fact]
        public void Una_noticia_de_Intel_sin_senal_queda_afuera()
        {
            var universe = Universe(NewsRelevance.Position("NVDA"));

            var ranked = NewsRelevance.Rank(new[]
            {
                Item("intc", "Intel recorta empleos", Now, "news", "INTC"),
                Item("gen", "Wall Street cierra mixto", Now, "news"),
                Item("nv", "Nvidia récord", Now, "news", "NVDA"),
            }, universe, Now, 10);

            Assert.Equal(new[] { "nv" }, ranked.Select(r => r.Id));
        }

        // ── tickers de un texto libre ────────────────────────────────────────────────────────────────────────

        [Fact]
        public void Extraccion_descarta_siglas_conocidas_palabras_comunes_y_letras_sueltas()
        {
            var text = "Me interesan NVDA y $AAPL, el ETF del S&P, opera la IA y la USA; CEO de TSLA. Vendo PCS con DTE corto e IV alta.";

            var found = NewsRelevance.CandidateTickers(text);

            Assert.Equal(new[] { "NVDA", "AAPL", "TSLA" }, found);
        }

        [Fact]
        public void Extraccion_no_toma_pedazos_de_palabras_ni_minusculas()
        {
            Assert.Empty(NewsRelevance.CandidateTickers("Quiero aprender sobre opciones, nvda y amd; ver iPhone, NVDAX7 y eBay"));
        }

        [Fact]
        public void Extraccion_valida_contra_la_lista_de_tickers()
        {
            var known = new HashSet<string> { "NVDA", "TSLA" };

            Assert.Equal(new[] { "NVDA", "TSLA" }, NewsRelevance.ExtractTickers("NVDA, PLOT y TSLA", known.Contains));
            Assert.Empty(NewsRelevance.ExtractTickers("NVDA y TSLA", null));
        }

        // ── tope de 30 tickers ───────────────────────────────────────────────────────────────────────────────

        [Fact]
        public void Tope_de_30_tickers_por_peso_siempre_con_SPY_y_QQQ_y_lo_que_sobra_queda_dicho()
        {
            var signals = new List<NewsSignal>();
            for (var i = 0; i < 10; i++) signals.Add(NewsRelevance.Position($"P{(char)('A' + i)}"));
            for (var i = 0; i < 10; i++) signals.Add(NewsRelevance.Shadow($"S{(char)('A' + i)}", "X"));
            for (var i = 0; i < 10; i++) signals.Add(NewsRelevance.Watchlist($"W{(char)('A' + i)}"));
            for (var i = 0; i < 5; i++) signals.Add(NewsRelevance.Interest($"I{(char)('A' + i)}"));

            var (requested, truncated) = NewsRelevance.PickTickers(signals);

            Assert.Equal(30, requested.Count);
            Assert.Contains("SPY", requested);
            Assert.Contains("QQQ", requested);
            Assert.Equal(10, requested.Count(t => t.StartsWith('P')));
            Assert.Equal(10, requested.Count(t => t.StartsWith('S') && t != "SPY"));
            Assert.Equal(8, requested.Count(t => t.StartsWith('W')));
            Assert.Equal(7, truncated.Count);
            Assert.All(truncated, t => Assert.True(t.StartsWith('W') || t.StartsWith('I')));
        }

        [Fact]
        public void Tope_si_SPY_ya_es_una_posicion_no_se_pide_dos_veces()
        {
            var (requested, truncated) = NewsRelevance.PickTickers(new[] { NewsRelevance.Position("SPY"), NewsRelevance.Position("NVDA") });

            Assert.Equal(new[] { "NVDA", "SPY", "QQQ" }, requested);
            Assert.Empty(truncated);
        }

        // ── el servicio: lectura de señales ──────────────────────────────────────────────────────────────────

        private sealed class FakeStore : INewsSignalStore
        {
            public Dictionary<(string Kind, string Key), string> Items { get; } = new();
            public Task<string?> GetContentAsync(Guid ownerId, string kind, string key, CancellationToken ct)
                => Task.FromResult(Items.TryGetValue((kind, key), out var c) ? c : null);
        }

        private static BrokerPositionsReader Broker(string id, params string[] symbols)
            => new(id, id, (_, _) => Task.FromResult<IReadOnlyList<string>>(symbols));

        private static BrokerPositionsReader Failing(string id, Exception ex)
            => new(id, id, (_, _) => throw ex);

        private sealed class NewsLog
        {
            public NewsRequest? Request { get; set; }
            public int Calls { get; set; }
        }

        private static UserNewsService Service(FakeStore store, IReadOnlyList<BrokerPositionsReader> brokers, NewsLog log,
            IReadOnlyList<NewsItem>? items = null, IReadOnlyList<ShadowTicker>? shadow = null, Func<string, bool>? known = null)
            => new(store, brokers, _ => shadow ?? Array.Empty<ShadowTicker>(),
                (t, _) => Task.FromResult(known?.Invoke(t) ?? false),
                (req, _) =>
                {
                    log.Request = req;
                    log.Calls++;
                    return Task.FromResult(new SourcedResponse<NewsResult>
                    {
                        Data = new NewsResult(items ?? Array.Empty<NewsItem>(), new[] { new NewsSourceStatus("yahoo", "ok", null, items?.Count ?? 0) }),
                    });
                },
                () => Now);

        [Fact]
        public async Task Un_broker_caido_no_tumba_nada_y_queda_dicho()
        {
            var log = new NewsLog();
            var brokers = new[]
            {
                Broker("tastytrade", "NVDA"),
                Failing("ibkr", new UpstreamSourceException("ibkr", "IBKR no respondió")),
                Failing("iol", new BrokerAccountNotLinkedException()),
            };
            var items = new[] { Item("a", "Nvidia récord", Now.AddHours(-2), "news", "NVDA") };

            var result = await Service(new FakeStore(), brokers, log, items).GetAsync(Guid.NewGuid(), null, null, null, default);

            Assert.Equal("ok", result.Signals.Positions.Status);
            Assert.Equal(new[] { "NVDA" }, result.Signals.Positions.Tickers);
            Assert.Equal(new[] { "ok", "error", "not_linked" }, result.Signals.Positions.Brokers!.Select(b => b.Status));
            Assert.Contains("no respondió", result.Signals.Positions.Brokers![1].Message);
            Assert.Equal("Tenés NVDA", Assert.Single(result.Items).Reason);
        }

        [Fact]
        public async Task Una_excepcion_inesperada_de_un_broker_tampoco_tumba_nada()
        {
            var brokers = new[] { Failing("tastytrade", new InvalidOperationException("detalle interno")), Broker("iol", "GGAL") };

            var result = await Service(new FakeStore(), brokers, new NewsLog()).GetAsync(Guid.NewGuid(), null, null, null, default);

            Assert.Equal("ok", result.Signals.Positions.Status);
            var failed = result.Signals.Positions.Brokers![0];
            Assert.Equal("error", failed.Status);
            Assert.DoesNotContain("detalle interno", failed.Message);
        }

        [Fact]
        public async Task Sin_senales_no_hay_noticias_y_signals_dice_por_que()
        {
            var log = new NewsLog();
            var brokers = new[] { Failing("tastytrade", new BrokerAccountNotLinkedException()), Failing("ibkr", new BrokerAccountNotLinkedException()) };

            var result = await Service(new FakeStore(), brokers, log).GetAsync(Guid.NewGuid(), null, null, null, default);

            Assert.Empty(result.Items);
            Assert.Equal(0, log.Calls);   // sin exposición no se piden noticias a nadie
            Assert.Equal("not_linked", result.Signals.Positions.Status);
            Assert.Equal("none", result.Signals.Shadow.Status);
            Assert.Equal("none", result.Signals.Watchlist.Status);
            Assert.Equal("none", result.Signals.Interests.Status);
            Assert.Equal("none", result.Signals.Mentioned.Status);
            Assert.All(new[] { result.Signals.Shadow, result.Signals.Watchlist, result.Signals.Interests, result.Signals.Mentioned },
                g => Assert.False(string.IsNullOrWhiteSpace(g.Message)));
        }

        [Fact]
        public async Task Junta_las_cinco_senales_y_pide_noticias_con_SPY_y_QQQ()
        {
            var log = new NewsLog();
            var store = new FakeStore();
            store.Items[("preference", "watchlist")] = """{"groups":[{"name":"Tech","symbols":["aapl","MSFT"]},{"name":"Otros","symbols":["AAPL","bad symbol"]}]}""";
            store.Items[("convention", "intereses")] = "Me gustan AMD y el ETF del sector; PLOT no es un ticker";
            var items = new[]
            {
                Item("nv", "Nvidia récord", Now.AddHours(-1), "news", "NVDA"),
                Item("sh", "Palantir sube", Now.AddHours(-1), "news", "PLTR"),
                Item("wl", "Apple lanza", Now.AddHours(-1), "news", "AAPL"),
                Item("in", "AMD sube", Now.AddHours(-1), "news", "AMD"),
                Item("ch", "Tesla baja", Now.AddHours(-1), "news", "TSLA"),
                Item("un", "Intel recorta", Now.AddHours(-1), "news", "INTC"),
                Item("fed", "La Fed mantiene", Now.AddHours(-1), "fed"),
            };

            var result = await Service(store, new[] { Broker("tastytrade", "NVDA", "NVDA", "/ES") }, log, items,
                    new[] { new ShadowTicker("pltr", "RPF") }, t => t == "AMD")
                .GetAsync(Guid.NewGuid(), 3, 30, "TSLA,bad ticker", default);

            Assert.Equal(new[] { "NVDA" }, result.Signals.Positions.Tickers);
            Assert.Equal(new[] { "PLTR" }, result.Signals.Shadow.Tickers);
            Assert.Equal(new[] { "AAPL", "MSFT" }, result.Signals.Watchlist.Tickers);
            Assert.Equal(new[] { "AMD" }, result.Signals.Interests.Tickers);
            Assert.Equal(new[] { "TSLA" }, result.Signals.Mentioned.Tickers);
            Assert.Contains("bad ticker", result.Signals.Mentioned.Message);

            var asked = log.Request!.Tickers!.Split(',');
            Assert.Contains("SPY", asked);
            Assert.Contains("QQQ", asked);
            Assert.Contains("NVDA", asked);
            Assert.Equal(200, log.Request.Limit);

            Assert.Equal(new[] { "nv", "sh", "wl", "fed", "in", "ch" }.OrderBy(x => x), result.Items.Select(r => r.Id).OrderBy(x => x));
            Assert.DoesNotContain(result.Items, r => r.Id == "un");
            Assert.Equal("PLTR: tu estrategia RPF", result.Items.Single(r => r.Id == "sh").Reason);
            Assert.Equal("Seguís AAPL", result.Items.Single(r => r.Id == "wl").Reason);
            Assert.Equal("Lo hablaste en el chat", result.Items.Single(r => r.Id == "ch").Reason);
            Assert.Equal("Macro: mueve el mercado", result.Items.Single(r => r.Id == "fed").Reason);
            Assert.Equal("nv", result.Items[0].Id);
            Assert.Single(result.Sources);
        }

        [Fact]
        public async Task Intereses_no_se_usan_si_no_se_puede_validar_contra_la_SEC()
        {
            var store = new FakeStore();
            store.Items[("convention", "intereses")] = "NVDA y AMD";
            var service = new UserNewsService(store, new[] { Broker("tastytrade", "TSLA") }, _ => Array.Empty<ShadowTicker>(),
                (_, _) => throw new UpstreamSourceException("sec", "caída"),
                (_, _) => Task.FromResult(new SourcedResponse<NewsResult> { Data = new NewsResult(Array.Empty<NewsItem>(), Array.Empty<NewsSourceStatus>()) }),
                () => Now);

            var result = await service.GetAsync(Guid.NewGuid(), null, null, null, default);

            Assert.Equal("unavailable", result.Signals.Interests.Status);
            Assert.Empty(result.Signals.Interests.Tickers);
            Assert.Contains("SEC", result.Signals.Interests.Message);
        }

        [Fact]
        public async Task Watchlist_con_formato_roto_se_dice_y_no_tumba_nada()
        {
            var store = new FakeStore();
            store.Items[("preference", "watchlist")] = "{no es json";

            var result = await Service(store, new[] { Broker("tastytrade", "NVDA") }, new NewsLog()).GetAsync(Guid.NewGuid(), null, null, null, default);

            Assert.Equal("error", result.Signals.Watchlist.Status);
            Assert.Equal("ok", result.Signals.Positions.Status);
        }

        [Fact]
        public async Task El_tope_de_30_queda_en_signals_truncated()
        {
            var log = new NewsLog();
            var many = Enumerable.Range(0, 40).Select(i => $"T{(char)('A' + i / 26)}{(char)('A' + i % 26)}").ToArray();

            var result = await Service(new FakeStore(), new[] { Broker("tastytrade", many) }, log).GetAsync(Guid.NewGuid(), null, null, null, default);

            Assert.Equal(30, log.Request!.Tickers!.Split(',').Length);
            Assert.Equal(12, result.Signals.Truncated.Count);   // 40 posiciones, 28 caben junto a SPY y QQQ
        }

        [Theory]
        [InlineData(0, null)]
        [InlineData(31, null)]
        [InlineData(null, 0)]
        [InlineData(null, 201)]
        public async Task Days_y_limit_fuera_de_rango_son_un_error_de_validacion(int? days, int? limit)
        {
            await Assert.ThrowsAsync<ValidationException>(() =>
                Service(new FakeStore(), new[] { Broker("tastytrade", "NVDA") }, new NewsLog()).GetAsync(Guid.NewGuid(), days, limit, null, default));
        }

        [Fact]
        public void ParseWatchlist_junta_los_grupos_sin_repetir_y_sin_basura()
        {
            Assert.Equal(new[] { "AAPL", "MSFT" },
                UserNewsService.ParseWatchlist("""{"groups":[{"name":"a","symbols":["aapl","MSFT"]},{"symbols":["AAPL",5,"/ES"]}]}"""));
            Assert.Empty(UserNewsService.ParseWatchlist("""{"otra":1}"""));
        }

        [Fact]
        public void UnderlyingOf_usa_el_subyacente_de_la_opcion_o_la_primera_palabra_del_simbolo()
        {
            Assert.Equal("NVDA", UserNewsService.UnderlyingOf("NVDA  260116C00150000", "NVDA"));
            Assert.Equal("AAPL", UserNewsService.UnderlyingOf("AAPL  260116P00200000", null));
            Assert.Equal("MSFT", UserNewsService.UnderlyingOf("MSFT", ""));
        }
    }
}
