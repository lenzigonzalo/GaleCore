using DataFeed.Application.App.Brokers;
using DataFeed.Application.App.Macro;
using DataFeed.Application.Data.Argentina;
using DataFeed.Application.Shared;
using DataFeed.Infrastructure.Providers.Ibkr;
using MediatR;
using Newtonsoft.Json;
using Newtonsoft.Json.Linq;

namespace DataFeed.Tests;

/// <summary>Frente patrimonio (28/12): defectos de totales, MEP y rendimiento. Datos inventados.</summary>
public class PatrimonioDefectosTests
{
    private static BrokerView Broker(string id) => new() { Id = id, Name = id, Include = true, Status = "connected" };

    [Fact]
    public void Un_broker_caido_deja_el_total_marcado_como_parcial()
    {
        var iol = PortfolioConsolidator.Empty(Broker("iol"), "error", "No respondió.");
        var tasty = new SliceData(new BrokerSliceView { Id = "tastytrade", Name = "Tastytrade", Status = "ok", TotalUsd = 1000m }, new(), new());

        var json = JObject.FromObject(PortfolioConsolidator.Combine(DateTime.UtcNow, null, new[] { tasty, iol }));

        Assert.True((bool?)json["TotalIsPartial"] == true);
    }

    [Fact]
    public void Una_cuenta_Paper_de_IBKR_no_entra_al_total()
    {
        var portfolio = new IbkrPortfolioResponse
        {
            Positions = { new IbkrPositionView { Account = "DU0000001", Symbol = "SPY", Type = "STK", Quantity = 1, MarketValue = 500m, Currency = "USD" } },
            Balances = { new IbkrBalanceView { Account = "DU0000001", Currency = "USD", Total = 100m } },
        };

        var data = PortfolioConsolidator.FromIbkr(Broker("ibkr"), portfolio, null);

        Assert.Empty(data.Positions);
        Assert.Empty(data.Cash);
    }

    [Fact]
    public void La_misma_cuenta_de_IBKR_dos_veces_en_el_reporte_no_se_suma_dos_veces()
    {
        IbkrStatement S() => IbkrFlexParser.ParseReport(IbkrFlexParser.Load(IbkrFlexFixture.Report)).Statements.Single();
        var once = IbkrPortfolioMapper.Map(new IbkrFlexReport { Statements = { S() } });
        var twice = IbkrPortfolioMapper.Map(new IbkrFlexReport { Statements = { S(), S() } });

        Assert.Equal(once.Positions.Count, twice.Positions.Count);
        Assert.Equal(once.Nav.Count, twice.Nav.Count);
    }

    [Fact]
    public void Un_dia_que_no_se_puede_medir_no_se_saltea_en_silencio()
    {
        // Cierre 100; ese día rindió y se retiró 120: con el flujo al inicio del día la base queda negativa.
        var series = new List<ValuePointView>
        {
            new() { Date = "2026-12-01", ValueUsd = 100m },
            new() { Date = "2026-12-02", ValueUsd = 10m, FlowUsd = -120m },
        };

        var p = PortfolioActivity.Period("week", "Semana", series, new List<OperationView>(), new DateOnly(2026, 12, 2), false);

        Assert.Null(p.TwrPct);
        Assert.NotNull(p.Note);
    }

    [Fact]
    public void Una_foto_con_un_MEP_fuera_de_lugar_se_marca_como_no_comparable()
    {
        SnapshotRecord Photo(string date, decimal rate) => new(Guid.Empty, DateOnly.Parse(date), "iol", null, null, "ok",
            JsonConvert.SerializeObject(new
            {
                totalUsd = 100m, fx = new { rate }, valuation = 2,
                cash = new[] { new { broker = "iol", currency = "ARS", amount = 100000m, amountUsd = 100000m / rate } },
            }));

        var h = PortfolioHistory.History(new[] { Photo("2026-12-21", 1000m), Photo("2026-12-22", 1180m), Photo("2026-12-23", 1005m), Photo("2026-12-24", 1008m) });

        Assert.False(h.Points[1].Comparable);
        Assert.False(h.Points[2].Comparable);   // la diferencia contra el día roto tampoco es rendimiento
        Assert.True(h.Points[3].Comparable);
    }

    // ── MEP del tablero Argentina ─────────────────────────────────────────────────────────────────────────────

    private sealed class Mediator : IMediator
    {
        public Func<object, object?> Handler = _ => null;
        public Task<TResponse> Send<TResponse>(IRequest<TResponse> request, CancellationToken ct = default) => Task.FromResult((TResponse)Handler(request)!);
        public Task Send<TRequest>(TRequest request, CancellationToken ct = default) where TRequest : IRequest => throw new NotSupportedException();
        public Task<object?> Send(object request, CancellationToken ct = default) => throw new NotSupportedException();
        public IAsyncEnumerable<TResponse> CreateStream<TResponse>(IStreamRequest<TResponse> request, CancellationToken ct = default) => throw new NotSupportedException();
        public IAsyncEnumerable<object?> CreateStream(object request, CancellationToken ct = default) => throw new NotSupportedException();
        public Task Publish(object notification, CancellationToken ct = default) => throw new NotSupportedException();
        public Task Publish<TNotification>(TNotification notification, CancellationToken ct = default) where TNotification : INotification => throw new NotSupportedException();
    }

    [Fact]
    public async Task La_variacion_del_MEP_no_se_mide_contra_una_referencia_rota()
    {
        static SourcedResponse<T> S<T>(T data) => new() { Source = "t", AsOf = "2026-12-28", Data = data, RetrievedAt = DateTime.UtcNow };
        var mediator = new Mediator
        {
            Handler = r => r switch
            {
                ArgentinaDolaresRequest => S(new List<DolarQuote> { new("bolsa", "Bolsa", 995, 1000, "2026-12-28T14:00:00Z", null) }),
                ArgentinaSeriesRequest { Serie: "dolar" } => S<JToken>(JArray.Parse(
                    """[{"compra":985,"venta":990,"fecha":"2026-12-25"},{"compra":960,"venta":1160,"fecha":"2026-12-26"}]""")),
                _ => throw new DataFeed.Infrastructure.Providers.UpstreamSourceException("t", "no se usa"),
            },
        };

        var board = await new MacroArgentinaHandler(mediator).Build(default);
        var mep = Assert.IsType<List<ArgentinaDolar>>(board.Blocks["dolares"].Data).Single();

        Assert.Equal("2026-12-25", mep.VarDiariaContra);
        Assert.Equal(1.01m, mep.VarDiariaPct);
    }
}
