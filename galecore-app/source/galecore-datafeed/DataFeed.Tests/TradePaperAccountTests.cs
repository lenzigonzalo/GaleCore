using DataFeed.Application.App.Runtime.Contracts;
using DataFeed.Application.App.Trade;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.Logging.Abstractions;
using Xunit;

namespace DataFeed.Tests;

/// <summary>GaleCore Trade (WS-0157): lo anotado contra la cuenta, órdenes trabadas, cortes y un solo escritor. Bróker de mentira, sin red.</summary>
public sealed class TradePaperAccountTests : IDisposable
{
    private static readonly DateTime Now = new(2026, 12, 23, 15, 30, 0, DateTimeKind.Utc);
    private readonly string _dir = Path.Combine(Path.GetTempPath(), "gc-trade-" + Guid.NewGuid().ToString("N"));
    private readonly List<PaperCycle> _cycles = new();
    public void Dispose() { _cycles.ForEach(c => c.Dispose()); if (Directory.Exists(_dir)) Directory.Delete(_dir, true); }

    private sealed class FakeBroker : IPaperBroker
    {
        public string BrokerId => "ibkr-paper";
        public bool NeedsConfirmation => true;
        public BrokerAccount Account = new(true, null, new());
        public OrderResult Next = new("unknown", null, null, "sin datos");
        public int Submitted;
        public Task<BrokerStatus> StatusAsync(CancellationToken ct) => Task.FromResult(new BrokerStatus(BrokerId, "IBKR Paper", true, ""));
        public Task<OrderResult> SubmitAsync(string r, StructureView s, bool closing, CancellationToken ct) { Submitted++; return Task.FromResult(Next); }
        public Task<OrderResult> PollAsync(string r, CancellationToken ct) => Task.FromResult(Next);
        public Task<OrderResult> CancelAsync(string r, CancellationToken ct) => Task.FromResult(Next);
        public Task<OrderResult> ResolveAsync(string r, CancellationToken ct) => Task.FromResult(Next);
        public Task<BrokerAccount?> AccountAsync(CancellationToken ct) => Task.FromResult<BrokerAccount?>(Account);
    }

    private static readonly StructureView Spread = new()
    {
        Structure = "put_credit_spread", Expiration = "2027-01-29", Dte = 37, Credit = 1.42, MidCredit = 1.44, MaxLoss = 358, MaxGain = 142, Costs = 5.2,
        Legs = new() { Leg("SELL", 700), Leg("BUY", 695) },
    };
    private static CandidateLeg Leg(string side, double strike) => new() { Side = side, Type = "PUT", Strike = strike, Expiration = "2027-01-29", Quantity = 1, Bid = 1, Ask = 1.02 };
    private static readonly PaperThesis Thesis = new("trader", "put_credit_spread", 0, 0, "idea", new(), new(), "baja de 690");
    private static PaperPosition Position(DateTime at) => new(TradeStructures.Open(Spread, at, "t"), Thesis, "ibkr-paper", "GCT-0123456789ab", new(), new());
    private static PaperOrder Order(string kind) => new("GCT-0123456789ab", kind, Now, Spread, Thesis, null, "unknown", kind == "close" ? "MANUAL" : null);
    private static readonly List<BrokerLeg> Held = new() { new("2027-01-29", "P", 700, -1), new("2027-01-29", "P", 695, 1) };
    private static string State(PaperBook b, BrokerAccount? a, DateTime? now = null) => PaperAccount.Compare(b, a, now ?? Now).State;

    private (PaperCycle Cycle, TradeFiles Files) Cycle(FakeBroker broker, PaperBook? book = null)
    {
        var config = new ConfigurationBuilder().AddInMemoryCollection(new Dictionary<string, string?> { ["Trade:DataDirectory"] = _dir }).Build();
        var files = new TradeFiles(config, NullLogger<TradeFiles>.Instance);
        if (book != null) files.Write(Path.Combine(files.Folder("paper")!, "book.json"), book with { Broker = "ibkr-paper" });
        var c = new PaperCycle(null!, null!, files, new IPaperBroker[] { broker }, NullLogger<PaperCycle>.Instance);
        _cycles.Add(c);
        return (c, files);
    }

    [Fact]
    public void Compara_pata_por_pata_y_lo_que_no_sabe_no_lo_aprueba()
    {
        var open = new PaperBook { Open = Position(Now.AddHours(-1)) };
        Assert.Equal("igual", State(open, new(true, null, Held)));
        Assert.Equal("igual", State(new(), new(true, null, new())));
        Assert.Equal("cerrada_afuera", State(open, new(true, null, new())));
        Assert.Equal("distinta", State(open, new(true, null, Held.Take(1).ToList())));
        Assert.Equal("distinta", State(open, new(true, null, new() { Held[0] with { Quantity = -2 }, Held[1] })));
        Assert.Equal("distinta", State(new(), new(true, null, Held)));
        Assert.Equal("sin_confirmar", State(open, new(false, "sin conexión", new())));
        Assert.Equal("en_curso", State(open with { Pending = Order("close") }, new(true, null, Held)));
        Assert.Equal("en_curso", State(new PaperBook { Open = Position(Now.AddSeconds(-30)) }, new(true, null, new())));
        Assert.Equal("no_aplica", State(open, null));
        Assert.False(PaperAccount.Compare(open, new(false, null, new()), Now).Ok);
    }

    [Fact]
    public void Orden_vencida_no_muestra_el_precio_como_vigente()
    {
        var t = new PaperTicket("x", "open", Now, Now.AddMinutes(3), Spread, Thesis, new() { new(PaperAccount.PriceCheck, true, "leído hace 2 s, máximo 90"), new("Plazo", true, "37 días") }, "ibkr-paper", null, new());
        var ready = new BrokerStatus("ibkr-paper", "IBKR Paper", true, ""); var same = new AccountCheck("igual", "", Now);
        var live = PaperAccount.AsOf(t, Now.AddMinutes(1)); var late = PaperAccount.AsOf(t, Now.AddMinutes(3));
        Assert.True(live.Allowed); Assert.Contains("al prepararla", live.Checks[0].Detail);
        Assert.False(late.Allowed); Assert.False(late.Checks[0].Ok);
        PaperTicketState S(PaperTicket x, DateTime at, BrokerStatus? b = null, AccountCheck? a = null, string phase = "abierto") => PaperAccount.TicketState(x, new(), b ?? ready, a ?? same, phase, at);
        Assert.True(S(live, Now.AddMinutes(1)).CanConfirm);
        Assert.True(S(late, Now.AddMinutes(3)) is { CanConfirm: false, Expired: true });
        Assert.False(S(live, Now, ready with { Ready = false }).CanConfirm);
        Assert.False(S(live, Now, a: same with { State = "distinta" }).CanConfirm);
        Assert.False(S(live, Now, phase: "después").CanConfirm);
    }

    [Fact]
    public void Riesgo_de_la_posicion_incluye_costos_y_desconectada_no_se_puede_cerrar()
    {
        var o = Position(Now.AddHours(-1)); var b = new PaperBook { Open = o }; var ready = new BrokerStatus("ibkr-paper", "IBKR Paper", true, ""); var same = new AccountCheck("igual", "", Now);
        Assert.Equal(363.2, o.Position.MaxRisk, 2);
        var s = PaperAccount.OpenState(o, b, ready, same, "abierto", Now);
        Assert.True(s.CanClose); Assert.True(s.ValuationStale); Assert.Equal(363.2, s.RiskUsd, 2);
        Assert.False(PaperAccount.OpenState(o, b, ready with { Ready = false, Detail = "sin conexión" }, same, "abierto", Now).CanClose);
        Assert.False(PaperAccount.OpenState(o, b, ready, same with { State = "sin_confirmar" }, "abierto", Now).CanClose);
        var valued = o with { Position = o.Position with { LastValuedAt = Now.AddMinutes(-4) } };
        Assert.False(PaperAccount.OpenState(valued, b, ready, same, "abierto", Now).ValuationStale);
    }

    [Fact]
    public async Task Orden_sin_confirmar_se_destraba_solo_si_el_broker_sabe()
    {
        var broker = new FakeBroker(); var (c, _) = Cycle(broker, new PaperBook { Pending = Order("open") });
        await Assert.ThrowsAsync<PracticeException>(() => c.ResolvePendingAsync(default)); Assert.True(c.HasPending);
        broker.Next = new("cancelled", null, null, "no se ejecutó");
        await c.ResolvePendingAsync(default); Assert.False(c.HasPending); Assert.Equal(0, broker.Submitted);
    }

    [Fact]
    public async Task Apertura_ejecutada_sin_precio_sigue_sin_confirmar()
    {
        var broker = new FakeBroker { Next = new("filled", null, null, null) }; var (c, _) = Cycle(broker, new PaperBook { Pending = Order("open") });
        await Assert.ThrowsAsync<PracticeException>(() => c.ResolvePendingAsync(default)); Assert.True(c.HasPending);
    }

    [Fact]
    public async Task Cierre_sin_precio_no_se_cuenta_en_cero_y_pesa_como_la_perdida_maxima()
    {
        var broker = new FakeBroker { Next = new("filled", null, null, "sin precio") };
        var (c, _) = Cycle(broker, new PaperBook { Open = Position(DateTime.UtcNow.AddHours(-1)), Pending = Order("close") });
        await c.ResolvePendingAsync(default);
        var v = await c.ViewAsync(default);
        Assert.Null(v.Book.Open); Assert.Null(v.Book.Closed.Single().Position.RealizedPnl); Assert.Equal(1, v.UnpricedCloses);
        Assert.Contains("-363", PaperCycle.Risk(Spread, new TradeChain(new ExpirySummary("2027-01-29", 37, 700, 15, 20, 3, 17, 13, 2, -2, 1, 1, 1, 1), 700, Now, new(), null, null, null, new()), v.Book, new("x", "x", true, ""), DateTime.UtcNow)
            .Single(x => x.Name == "Pérdida del mes").Detail);
    }

    [Fact]
    public async Task Cerrada_desde_tws_exige_que_la_cuenta_lo_confirme()
    {
        var broker = new FakeBroker { Account = new(true, null, Held) }; var (c, _) = Cycle(broker, new PaperBook { Open = Position(DateTime.UtcNow.AddHours(-1)) });
        await Assert.ThrowsAsync<PracticeException>(() => c.ClosedOutsideAsync(1, default));
        broker.Account = new(false, "sin conexión", new());
        await Assert.ThrowsAsync<PracticeException>(() => c.ClosedOutsideAsync(1, default));
        broker.Account = new(true, null, new());
        await Assert.ThrowsAsync<PracticeException>(() => c.ClosedOutsideAsync(50, default));
        await Assert.ThrowsAsync<PracticeException>(() => c.ClosedOutsideAsync(double.NaN, default));
        await c.ClosedOutsideAsync(1, default);
        var p = (await c.ViewAsync(default)).Book.Closed.Single().Position;
        Assert.Equal("EXTERNAL", p.ExitReason); Assert.InRange(p.RealizedPnl!.Value, 30, 42);
    }

    [Fact]
    public async Task Dos_api_no_escriben_el_mismo_libro_y_la_segunda_toma_la_posta()
    {
        var book = new PaperBook { Enabled = true, Pending = Order("open") }; var broker = new FakeBroker { Next = new("cancelled", null, null, null) };
        var (first, _) = Cycle(broker, book); Assert.True(first.HasPending);
        var (second, _) = Cycle(broker);
        Assert.False(second.Enabled); Assert.False(second.HasWork);
        await Assert.ThrowsAsync<PracticeException>(() => second.ResolvePendingAsync(default));
        var v = await second.ViewAsync(default); Assert.NotNull(v.ReadOnly); Assert.NotNull(v.Book.Pending);
        first.Dispose(); Assert.True(second.HasPending);
    }
}
