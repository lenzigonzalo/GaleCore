using DataFeed.Application.App.Market;
using DataFeed.Application.App.Macro;
using DataFeed.Application.App.Shared;
using DataFeed.Infrastructure.Providers.Tastytrade;
using MediatR;
using Newtonsoft.Json.Linq;
using Xunit;

namespace DataFeed.Tests;

/// <summary>BF-0041: el día ex-dividendo la variación no puede incluir la distribución que la vela diaria trae restada en la víspera.</summary>
[Collection("DailyCloses")]
public class DailyClosesTests
{
    private static RegularCloses Regular(params (string Date, double Close)[] x) => new(new DateTime(2026, 12, 24, 23, 0, 0, DateTimeKind.Utc), x.ToDictionary(v => v.Date, v => v.Close));

    [Theory]
    [InlineData(716.8035, 719.09, 719.09)]    // SPY 17/12/2026: 2,34 restados
    [InlineData(28.12, 29.77, 29.77)]         // UUP: distribución anual en centavos justos
    [InlineData(739.8065, 739.90, 739.90)]    // pago chico: lo delatan los decimales
    [InlineData(719.14, 719.09, 719.14)]      // rueda común: manda el cierre oficial
    [InlineData(100.00, 100.07, 100.00)]      // subasta algo más abajo, dentro de lo normal
    [InlineData(101.00, 100.00, 101.00)]      // subasta muy arriba: ningún dividendo sube el cierre
    [InlineData(100.005, 100.02, 100.005)]    // medio centavo: existe en cierres oficiales
    public void Usa_la_regular_solo_si_la_diaria_trae_algo_restado(double daily, double regular, double expected) =>
        Assert.Equal(expected, DailyCloses.Of("2026-12-17", daily, Regular(("2026-12-17", regular))));

    [Fact]
    public void Sin_regular_o_leida_con_la_rueda_en_curso_queda_la_diaria()
    {
        Assert.Equal(716.8035, DailyCloses.Of("2026-12-17", 716.8035, null));
        Assert.Equal(716.8035, DailyCloses.Of("2026-12-17", 716.8035, Regular(("2026-12-16", 700))));
        var midday = new RegularCloses(new DateTime(2026, 12, 17, 17, 0, 0, DateTimeKind.Utc), new Dictionary<string, double> { ["2026-12-17"] = 725 });
        Assert.Equal(716.8035, DailyCloses.Of("2026-12-17", 716.8035, midday));
        // La rueda de hoy no se toca ni después del cierre: su vela diaria trae operaciones fuera de hora (lectura del 24/12 a las 18:00 de Nueva York).
        Assert.Equal(200.0, DailyCloses.Of("2026-12-24", 200.0, Regular(("2026-12-24", 200.5))));
    }

    [Theory]
    [InlineData("SPY", true)] [InlineData("BRK/B", true)] [InlineData("VIX", false)] [InlineData("SPX", false)] [InlineData("RVX", false)] [InlineData("/ESH27:XCME", false)] [InlineData("BTC/USD:CXTALP", false)]
    public void Solo_mira_lo_que_puede_pagar(string symbol, bool pays) => Assert.Equal(pays, DailyCloses.Pays(symbol));

    [Fact]
    public async Task Resumen_de_mercado_el_dia_ex_da_la_variacion_real()
    {
        DailyCloses.Clear(); var (eve, ex) = Days(); var feed = new Feed(eve, ex);
        var r = await new MarketSummaryHandler(feed).Handle(new MarketSummaryRequest { Symbol = "HYG" }, default);
        // Negociado 80,00 → 79,60: baja 0,50 %. Con la víspera restada (79,58) parecía una suba.
        Assert.Equal((80.0, 79.6, -0.5), (r.PrevClose, r.Last, r.ChangePct)); Assert.Null(r.Warning);
        int calls = feed.Regular; await new MarketSummaryHandler(feed).Handle(new MarketSummaryRequest { Symbol = "HYG" }, default); Assert.Equal(calls, feed.Regular);
        // Si la regular no llega se muestra la diaria, pero avisando.
        DailyCloses.Clear(); feed.Fail = true; r = await new MarketSummaryHandler(feed).Handle(new MarketSummaryRequest { Symbol = "HYG" }, default);
        Assert.Equal(79.58, r.PrevClose); Assert.NotNull(r.Warning);
        DailyCloses.Clear(); feed.Fail = false; feed.Cut = true; r = await new MarketSummaryHandler(feed).Handle(new MarketSummaryRequest { Symbol = "HYG" }, default); Assert.NotNull(r.Warning);
        // Un índice no paga: no se pide nada de más.
        calls = feed.Regular; r = await new MarketSummaryHandler(feed).Handle(new MarketSummaryRequest { Symbol = "VIX" }, default); Assert.Equal(calls, feed.Regular); Assert.Null(r.Warning);
        DailyCloses.Clear();
    }

    [Fact]
    public async Task Un_simbolo_trabado_no_demora_y_lo_leido_ayer_no_pasa_por_verificado()
    {
        DailyCloses.Clear(); var (eve, ex) = Days(); var feed = new Feed(eve, ex) { Hang = true }; var clock = System.Diagnostics.Stopwatch.StartNew(); var from = eve.AddDays(-5);
        var night = new DateTime(2026, 12, 24, 0, 30, 0, DateTimeKind.Utc);   // 19:30 de Nueva York del 23
        var (_, missing) = await DailyCloses.ReadAsync(feed, new[] { "HYG" }, from, TimeSpan.FromMilliseconds(50), default, night);
        Assert.Equal(new[] { "HYG" }, missing); Assert.True(clock.Elapsed < TimeSpan.FromSeconds(6));
        // No llegó el turno: a los 30 segundos se vuelve a preguntar, no a los 10 minutos.
        feed.Hang = false;
        Assert.Empty((await DailyCloses.ReadAsync(feed, new[] { "HYG" }, from, TimeSpan.FromSeconds(1), default, night.AddSeconds(31))).Missing);
        feed.Fail = true;   // cinco horas después ya es otra fecha en Nueva York y la renovación falla
        Assert.Equal(new[] { "HYG" }, (await DailyCloses.ReadAsync(feed, new[] { "HYG" }, from, TimeSpan.FromSeconds(1), default, night.AddHours(5))).Missing);
        DailyCloses.Clear();
    }

    [Fact]
    public async Task Sugerencias_del_chat_el_dia_ex_dan_la_variacion_real()
    {
        DailyCloses.Clear(); var (eve, ex) = Days();
        var r = await new ChatSuggestionsHandler(new Feed(eve, ex), new NoAgenda()).Handle(new ChatSuggestionsRequest(), default);
        var spy = r.Items.Single(i => i.Id == "move-SPY"); Assert.Equal(("−0,50 %", "down"), (spy.Value, spy.Tone));
        Assert.DoesNotContain(r.Missing, m => m.Contains("dividendo"));
        DailyCloses.Clear();
    }

    [Fact]
    public void El_tablero_macro_no_cuenta_el_dividendo_como_ventaja()
    {
        var regular = Regular(("2026-12-17", 719.09));
        var spy = new List<(string, double)> { ("2026-12-17", DailyCloses.Of("2026-12-17", 716.8035, regular)), ("2026-12-18", 716.0) };
        Assert.Equal(-0.43, MacroBoardMath.Row("SPY", "SPY", "SPY", "USD", "%", 0, spy, "tastytrade").ChangeDay);
        // El otro papel cayó lo mismo: el cociente queda en 1.
        var other = new List<(string, double)> { ("2026-12-17", 100), ("2026-12-18", 100 * 716.0 / 719.09) };
        Assert.Equal(1, MacroBoardMath.Relative(new[] { other }, spy)[^1].Value, 6);
    }

    /// <summary>Dos ruedas terminadas, sin fines de semana ni feriados cerca.</summary>
    private static (DateTime Eve, DateTime Ex) Days()
    {
        var d = DateTime.UtcNow.Date.AddDays(-1); while (NyseCalendar.Kind(DateOnly.FromDateTime(d)) is NyseDay.Closed or NyseDay.Unknown) d = d.AddDays(-1);
        var e = d.AddDays(-1); while (NyseCalendar.Kind(DateOnly.FromDateTime(e)) is NyseDay.Closed or NyseDay.Unknown) e = e.AddDays(-1);
        return (e, d);
    }

    /// <summary>La agenda no responde: no es lo que se prueba.</summary>
    private sealed class NoAgenda : IMediator
    {
        public Task<T> Send<T>(IRequest<T> request, CancellationToken ct = default) => Task.FromException<T>(new HttpRequestException("sin red"));
        public Task Send<T>(T request, CancellationToken ct = default) where T : IRequest => throw new NotSupportedException();
        public Task<object?> Send(object request, CancellationToken ct = default) => throw new NotSupportedException();
        public IAsyncEnumerable<T> CreateStream<T>(IStreamRequest<T> request, CancellationToken ct = default) => throw new NotSupportedException();
        public IAsyncEnumerable<object?> CreateStream(object request, CancellationToken ct = default) => throw new NotSupportedException();
        public Task Publish(object notification, CancellationToken ct = default) => throw new NotSupportedException();
        public Task Publish<T>(T notification, CancellationToken ct = default) where T : INotification => throw new NotSupportedException();
    }

    private sealed class Feed(DateTime eve, DateTime ex) : IDxLinkStreamingService
    {
        public int Regular; public bool Fail, Cut, Hang;
        public async Task<IReadOnlyList<JObject>> RequestSnapshotAsync(IReadOnlyList<(string Symbol, string EventType, long? FromTime)> subs, Func<JObject, bool> isSymbolComplete, TimeSpan timeout, CancellationToken cancellationToken)
        {
            // Un evento rezagado de otra agregación no puede dar por terminada la respuesta.
            if (subs[0].Symbol.Contains("tho=true")) Assert.False(isSymbolComplete(new JObject { ["eventSymbol"] = subs[0].Symbol.Split('{')[0] + "{=15m}", ["eventFlags"] = 8 }));
            bool regular = subs.Any(s => s.Symbol.Contains("tho=true")); if (regular) Regular++;
            if (regular && Hang) await Task.Delay(Timeout.Infinite, cancellationToken);   // esperando el turno de un símbolo: el pedido no lo cuenta
            if (regular && Fail) throw new TimeoutException();
            // Como el servicio real: un símbolo no puede ir dos veces en el mismo pedido de velas diarias.
            var items = subs.Where(s => s.Symbol.Contains("{=d")).SelectMany(s => new[] { (At: eve, Close: regular || s.Symbol.StartsWith("VIX") ? 80.0 : 79.58, Flags: 0), (At: ex, Close: s.Symbol.StartsWith("VIX") ? 80.02 : 79.6, Flags: regular && Cut ? 0 : 8) }
                .Select(x => new JObject { ["eventSymbol"] = s.Symbol, ["eventType"] = "Candle", ["time"] = new DateTimeOffset(DateTime.SpecifyKind(x.At, DateTimeKind.Utc)).ToUnixTimeMilliseconds(), ["close"] = x.Close, ["high"] = 81, ["low"] = 79, ["volume"] = 1, ["eventFlags"] = x.Flags })).ToList();
            return items;
        }
        public Task SubscribeAsync(string symbol, string[] eventTypes) => Task.CompletedTask;
        public Task UnsubscribeAsync(string symbol, string[] eventTypes) => Task.CompletedTask;
        public Task SubscribeBatchAsync(IEnumerable<string> symbols, string[] eventTypes) => Task.CompletedTask;
        public Task UnsubscribeBatchAsync(IEnumerable<string> symbols, string[] eventTypes) => Task.CompletedTask;
    }
}
