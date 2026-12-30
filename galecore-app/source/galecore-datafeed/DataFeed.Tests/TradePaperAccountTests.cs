using DataFeed.Application.App.Runtime.Contracts;
using DataFeed.Application.App.Trade;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.Logging.Abstractions;
using Xunit;

namespace DataFeed.Tests;

/// <summary>GaleCore Trade (WS-0157): lo anotado contra la cuenta, órdenes trabadas, cortes y un solo escritor. Bróker de mentira, sin red.</summary>
public sealed partial class TradePaperAccountTests : IDisposable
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
        public int Submitted, Cancels;
        public bool Up = true, Crash;
        public double Limit;
        public Task<BrokerStatus> StatusAsync(CancellationToken ct) => Task.FromResult(new BrokerStatus(BrokerId, "IBKR Paper", Up, Up ? "" : "sin conexión"));
        public Task<OrderResult> SubmitAsync(string r, StructureView s, bool closing, CancellationToken ct) { Submitted++; Limit = s.Credit; return Crash ? throw new HttpRequestException("corte") : Task.FromResult(Next); }
        public Task<OrderResult> PollAsync(string r, CancellationToken ct) => Task.FromResult(Next);
        public Task<OrderResult> CancelAsync(string r, CancellationToken ct) { Cancels++; return Task.FromResult(Next); }
        public Task<OrderResult> ResolveAsync(PaperOrder o, CancellationToken ct) => Task.FromResult(Next);
        public Task<BrokerAccount?> AccountAsync(CancellationToken ct) => Task.FromResult<BrokerAccount?>(Account);
    }

    private sealed class Clock(DateTime at) : TimeProvider { public DateTime At = at; public override DateTimeOffset GetUtcNow() => new(At); }

    /// <summary>Mercado de mentira: put 700 y put 695 con sus puntas, y el cierre de SPY.</summary>
    private sealed class FakeMarket(Clock clock) : TradeMarket(null!, null!, null!, null!)
    {
        public override bool ReadAfterSession(string date) => true;
        public bool Down, Missing, SpotIsClose; public double Short = 1.00, Long = 0.40, Spot = 710; public Dictionary<string, double> Closes = new();
        public override Task<TradeChain> LegsAsync(string expiration, IEnumerable<double> strikes, CancellationToken ct)
        {
            if (Missing) throw new NoExpirationException("No existe el vencimiento.");
            if (Down) throw new InvalidOperationException("Tastytrade no responde");
            OptionRow R(double k, double mid) => new(k, "P", mid - 0.01, mid + 0.01, 0.15, -0.2, 0.01, null, null, 1, 1) { QuotedAt = clock.At.AddSeconds(-3) };
            int dte = DateOnly.Parse(expiration).DayNumber - TodayNy(clock.At).DayNumber;
            return Task.FromResult(new TradeChain(new ExpirySummary(expiration, dte, 700, 15, 20, 3, 17, 13, 2, -2, 1, 1, 1, 1), Spot, clock.At, new() { R(700, Short), R(695, Long) }, null, null, null, new()) { SpotIsClose = SpotIsClose });
        }
        public override Task<(Dictionary<string, List<DailyBar>> Bars, DateTime At, List<string> Notes)> BarsAsync(CancellationToken ct) =>
            Task.FromResult((new Dictionary<string, List<DailyBar>> { ["SPY"] = Closes.Append(new("9999", Spot)).Select(c => new DailyBar(c.Key, c.Value, c.Value, c.Value, c.Value, 1)).ToList() }, clock.At, new List<string>()));
    }

    private (PaperCycle Cycle, FakeBroker Broker, FakeMarket Market, Clock Clock) Live(PaperBook book, DateTime? at = null)
    {
        var clock = new Clock(at ?? Now); var market = new FakeMarket(clock); var broker = new FakeBroker();
        return (Cycle(broker, book, market, clock).Cycle, broker, market, clock);
    }
    private static PaperBook OpenBook => new() { Broker = "ibkr-paper", Open = Position(Now.AddDays(-1)) };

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

    private (PaperCycle Cycle, TradeFiles Files) Cycle(FakeBroker broker, PaperBook? book = null, TradeMarket? market = null, TimeProvider? clock = null, Guid? owner = null)
    {
        var config = new ConfigurationBuilder().AddInMemoryCollection(new Dictionary<string, string?> { ["Trade:DataDirectory"] = _dir, [PaperOwner.Setting] = owner?.ToString() }).Build();
        var files = new TradeFiles(config, NullLogger<TradeFiles>.Instance);
        if (book != null) files.Write(Path.Combine(files.Folder("paper")!, "book.json"), book with { Broker = "ibkr-paper" });
        var c = new PaperCycle(new TradeStateService(market!, files, NullLogger<TradeStateService>.Instance), market!, files, new IPaperBroker[] { broker }, NullLogger<PaperCycle>.Instance, clock);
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
        // Lo reservado se ve aparte: no es un resultado.
        Assert.Equal((0, 0, false), (v.Results.RealizedUsd, v.Results.RealizedCloses, v.Results.Complete)); Assert.Equal((363.2, -363.2, 0), (v.Results.ReservedUsd, v.Results.MonthCountedUsd, v.Realized)); Assert.Single(v.Results.Reserves);
    }

    [Fact]
    public void Reserva_y_realizado_no_se_mezclan_y_la_reserva_se_libera_al_cargar_el_resultado()
    {
        PaperPosition Closed(string id, double? pnl, int daysAgo) { var o = Position(Now.AddDays(-30)); return o with { Position = o.Position with { PositionId = id, Status = "CLOSED", ExitAt = Now.AddDays(-daysAgo), RealizedPnl = pnl } }; }
        var book = new PaperBook { Broker = "ibkr-paper", Closed = new() { Closed("gana", 80, 5), Closed("vieja", -200, 45), Closed("sin", null, 2), Closed("sin-vieja", null, 40) } };
        var r = PaperAccount.Results(book, Now);
        Assert.Equal((-120, 2, false), (r.RealizedUsd, r.RealizedCloses, r.Complete)); Assert.Equal(726.4, r.ReservedUsd); Assert.Equal(new[] { "sin", "sin-vieja" }, r.Reserves.Select(x => x.PositionId));
        var other = PaperAccount.Results(book with { Broker = "simulado" }, Now); Assert.Equal((0, 0, 0), (other.MonthRealizedUsd, other.MonthReservedUsd, other.MonthCountedUsd));   // el freno de un destino no carga con el otro
        Assert.Equal((80, 363.2, -283.2), (r.MonthRealizedUsd, r.MonthReservedUsd, r.MonthCountedUsd));
        r = PaperAccount.Results(book with { Closed = book.Closed.Select(c => c.Position.RealizedPnl == null ? c with { Position = c.Position with { RealizedPnl = -50 } } : c).ToList() }, Now);
        Assert.True(r.Complete); Assert.Equal((0, -220, 30), (r.ReservedUsd, r.RealizedUsd, r.MonthCountedUsd));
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

    // ── Hallazgo 1: acciones y órdenes que GaleCore no puso ──

    [Fact]
    public void Acciones_u_orden_ajena_nunca_figuran_como_cuenta_igual()
    {
        var flat = new BrokerAccount(true, null, new());
        foreach (var b in new[] { new PaperBook(), OpenBook, new PaperBook { Pending = Order("open") } })
        {
            var stock = PaperAccount.Compare(b, flat with { Shares = 100 }, Now); Assert.Equal("acciones", stock.State); Assert.False(stock.Ok); Assert.True(stock.Incident);
            Assert.Equal("orden_ajena", State(b, flat with { Orders = new() { "sin referencia" } }));
        }
        Assert.Equal("en_curso", State(new PaperBook { Pending = Order("open") }, flat with { Orders = new() { "GCT-0123456789ab" } }));
    }

    [Fact]
    public async Task Una_asignacion_frena_entradas_y_no_se_levanta_sola()
    {
        var (c, broker, _, _) = Live(OpenBook); broker.Account = new(true, null, new() { Held[1] }, 100);
        await c.RunAsync(true, null, default);
        Assert.Equal("acciones", (await c.ViewAsync(default)).Book.Blocked!.State);
        await Assert.ThrowsAsync<PracticeException>(() => CloseNow(c));
        await Assert.ThrowsAsync<PracticeException>(() => c.UnblockAsync(default));
        broker.Account = new(true, null, new()); await c.ClosedOutsideAsync(5, default);   // el trader resolvió todo en TWS
        var v = await c.ViewAsync(default); Assert.True(v.Account.Ok); Assert.NotNull(v.EntryBlocked);
        Assert.Contains(PaperCycle.Risk(Spread, await new FakeMarket(new Clock(Now)).LegsAsync("2027-01-29", new double[0], default), v.Book, new("x", "x", true, ""), Now), x => x.Name == "Sin inconsistencias" && !x.Ok);
        await c.UnblockAsync(default); Assert.Null((await c.ViewAsync(default)).EntryBlocked); Assert.Equal(0, broker.Submitted);
    }

    // ── Vencimiento, ejercicio y asignación anticipada ──

    [Fact]
    public void Vencida_se_liquida_solo_si_la_cuenta_quedo_limpia_y_el_precio_se_conoce()
    {
        var p = Position(Now).Position; AccountCheck A(string s) => new(s, "x", Now);
        foreach (var at in new double?[] { 710, 697, 690, null }) Assert.True(PaperAccount.Settle(p, at, A("vencida")) is { Close: true, Debit: null });   // desaparecer no prueba cómo terminó
        Assert.Contains("teórico es 5.00", PaperAccount.Settle(p, 690, A("vencida")).Detail.Replace(",", "."));
        Assert.Equal(3.0, PaperAccount.Settle(p, 697, A("no_aplica")).Debit); Assert.False(PaperAccount.Settle(p, null, A("no_aplica")).Close);
        foreach (var s in new[] { "igual", "acciones", "sin_confirmar", "distinta", "orden_ajena" }) Assert.False(PaperAccount.Settle(p, 710, A(s)).Close, s);
    }

    [Fact]
    public async Task Ciclo_no_liquida_una_vencida_con_acciones_o_sin_conexion()
    {
        var (c, broker, market, _) = Live(OpenBook, new DateTime(2027, 2, 1, 15, 30, 0, DateTimeKind.Utc)); market.Closes["2027-01-29"] = 690;
        broker.Account = new(false, "sin conexión", new()); await c.RunAsync(false, null, default); Assert.True(c.HasWork); Assert.Null((await c.ViewAsync(default)).Book.Blocked);
        broker.Account = new(true, null, new(), 100); await c.RunAsync(false, null, default); Assert.True(c.HasWork);
        broker.Account = new(true, null, new()); await c.RunAsync(false, null, default); Assert.False(c.HasWork);
        var v = await c.ViewAsync(default); Assert.Null(v.Book.Closed.Single().Position.RealizedPnl); Assert.Equal("acciones", v.Book.Blocked!.State);
    }

    [Fact]
    public void Alertas_de_vencimiento_asignacion_y_dividendo()
    {
        Assert.Equal(new DateOnly(2027, 3, 19), PaperAccount.NextExDividend(new DateOnly(2026, 12, 18))); Assert.Equal(new DateOnly(2026, 12, 18), PaperAccount.NextExDividend(new DateOnly(2026, 12, 17)));
        var p = Position(Now).Position; var today = new DateOnly(2027, 1, 4);
        OptionRow Row(string t, double mid) => new(700, t, mid - 0.01, mid + 0.01, null, null, null, null, null, null, null);
        string[] Ids(ShadowPosition x, double spot, DateOnly d, params OptionRow[] rows) => PaperAccount.Alerts(x, rows, spot, d).Select(a => a.Id).ToArray();
        Assert.Empty(Ids(p, 710, today, Row("P", 0.5)));
        Assert.Equal(new[] { "adentro_700P" }, Ids(p, 690, today, Row("P", 12)));   // con valor de tiempo informa y no prepara nada
        var inside = PaperAccount.Alerts(p, new[] { Row("P", 12) }, 690, today).Single(); Assert.Equal("baja", inside.Severity); Assert.Contains("100 acciones de SPY compradas a 700", inside.Text);
        Assert.Equal(new[] { "asignacion_700P" }, Ids(p, 690, today, Row("P", 10.1)));
        Assert.Equal(new[] { "sin_precio_700P" }, Ids(p, 690, today));
        Assert.Equal(new[] { "vence_pronto" }, Ids(p, 710, new DateOnly(2027, 1, 25))); Assert.Equal(new[] { "vence_hoy" }, Ids(p, 710, new DateOnly(2027, 1, 29)));
        var call = p with { Legs = p.Legs.Select(l => l with { Type = "CALL", Expiration = "2027-04-02" }).ToList() };
        Assert.Equal(new[] { "dividendo_700C" }, Ids(call, 710, new DateOnly(2027, 3, 16), Row("C", 11.5))); Assert.Equal(new[] { "adentro_700C" }, Ids(call, 710, new DateOnly(2027, 3, 1), Row("C", 11.5)));
    }

    [Fact]
    public async Task Una_vendida_adentro_del_dinero_se_avisa_y_no_prepara_el_cierre()
    {
        var (c, broker, market, _) = Live(OpenBook); broker.Account = new(true, null, Held); (market.Spot, market.Short, market.Long) = (699, 2.10, 0.70);
        await c.RunAsync(false, null, default);
        var v = await c.ViewAsync(default); Assert.StartsWith("adentro_", v.Book.Open!.Alerts.Single().Id); Assert.Null(v.Book.Ticket); Assert.Equal(0, broker.Submitted);
    }

    [Fact]
    public async Task Riesgo_de_asignacion_prepara_el_cierre_y_no_lo_envia()
    {
        var (c, broker, market, _) = Live(OpenBook); broker.Account = new(true, null, Held); (market.Spot, market.Short, market.Long) = (699, 1.10, 0.10);
        await c.RunAsync(false, null, default);
        var v = await c.ViewAsync(default); Assert.Equal("ASSIGNMENT_RISK", v.Book.Ticket!.Reason); Assert.Single(v.Book.Open!.Alerts); Assert.Equal(0, broker.Submitted);
    }

    // ── Hallazgo 4: el cierre se controla con el precio del momento ──

    [Fact]
    public async Task Cierre_con_peor_precio_no_sale_y_se_vuelve_a_mostrar()
    {
        var (c, broker, market, clock) = Live(OpenBook); broker.Account = new(true, null, Held);
        await CloseNow(c); var first = (await c.ViewAsync(default)).Book.Ticket!;
        clock.At = Now.AddMinutes(2); market.Short = 1.40;
        await Assert.ThrowsAsync<PracticeException>(() => c.ConfirmAsync(first.Id, default)); Assert.Equal(0, broker.Submitted);
        var second = (await c.ViewAsync(default)).Book.Ticket!; Assert.NotEqual(first.Id, second.Id); Assert.True(second.Structure.Credit < first.Structure.Credit);
        market.Short = 1.20; broker.Next = new("working", null, null, null); await c.ConfirmAsync(second.Id, default);   // mejoró: sale igual con el límite confirmado
        Assert.Equal(1, broker.Submitted); Assert.Equal(second.Structure.Credit, broker.Limit);
        await Assert.ThrowsAsync<PracticeException>(() => c.ConfirmAsync(second.Id, default)); Assert.Equal(1, broker.Submitted);
    }

    // ── Hallazgo 5: cierres sin precio ──

    [Fact]
    public async Task Cierre_sin_precio_frena_entradas_hasta_cargarlo_una_vez()
    {
        var (c, broker, _, _) = Live(OpenBook); broker.Account = new(true, null, new());
        await c.ClosedOutsideAsync(null, default); var v = await c.ViewAsync(default); var id = v.Book.Closed.Single().Position.PositionId;
        Assert.NotNull(v.EntryBlocked);
        foreach (var bad in new[] { -1, 5.2, double.NaN }) await Assert.ThrowsAsync<PracticeException>(() => c.PriceCloseAsync(id, bad, default));
        await c.PriceCloseAsync(id, 1, default); v = await c.ViewAsync(default); Assert.Null(v.EntryBlocked); Assert.InRange(v.Realized, 30, 42);
        await Assert.ThrowsAsync<PracticeException>(() => c.PriceCloseAsync(id, 2, default));
    }

    // ── Desconexiones y reinicios ──

    [Fact]
    public async Task Corte_al_enviar_y_reinicio_recuperan_la_ejecucion_sin_reenviar()
    {
        var (c, broker, _, clock) = Live(OpenBook); broker.Account = new(true, null, Held); await CloseNow(c);
        broker.Crash = true; await c.ConfirmAsync((await c.ViewAsync(default)).Book.Ticket!.Id, default);
        Assert.Equal("unknown", (await c.ViewAsync(default)).Book.Pending!.State); c.Dispose();
        broker.Crash = false; broker.Account = new(true, null, new());
        var again = Cycle(broker, null, new FakeMarket(clock), clock).Cycle;   // otro proceso lee el mismo libro
        await again.RunAsync(false, null, default); Assert.True(again.HasPending);
        broker.Next = new("filled", -0.62, null, null); await again.RunAsync(false, null, default);
        var v = await again.ViewAsync(default); Assert.Null(v.Book.Open); Assert.NotNull(v.Book.Closed.Single().Position.RealizedPnl); Assert.Equal(1, broker.Submitted);
    }

    [Fact]
    public async Task Desconectada_no_prepara_ni_confirma_cierres_y_no_supone_que_cerro()
    {
        var (c, broker, market, _) = Live(OpenBook); broker.Account = new(true, null, Held); await CloseNow(c); var id = (await c.ViewAsync(default)).Book.Ticket!.Id;
        broker.Up = false; broker.Account = new(false, "sin conexión", new());
        await Assert.ThrowsAsync<PracticeException>(() => c.ConfirmAsync(id, default)); await Assert.ThrowsAsync<PracticeException>(() => CloseNow(c));
        market.Short = 4; await c.RunAsync(false, null, default); Assert.True(c.HasWork); Assert.Equal(0, broker.Submitted);
        var v = await c.ViewAsync(default); Assert.False(v.OpenState!.CanClose); Assert.Null(v.Book.Blocked); Assert.NotNull(v.Book.Open!.Position.UnrealizedPnl);
    }

    [Fact]
    public async Task Orden_viva_al_cierre_del_mercado_se_sigue_consultando()
    {
        var (c, broker, _, _) = Live(new PaperBook { Pending = Order("open") }, new DateTime(2026, 12, 23, 21, 10, 0, DateTimeKind.Utc)); broker.Next = new("cancelled", null, null, null);
        await c.RunAsync(false, null, default); Assert.False(c.HasPending);
    }

    // ── Hallazgo 6: el reloj duerme hasta la hora exacta ──

    [Fact]
    public void Despierta_a_la_hora_exacta_y_sin_trabajo_no_despierta()
    {
        DateTime U(int d, int h, int m) => new(2026, 12, d, h, m, 0, DateTimeKind.Utc); var old = U(20, 0, 0);
        DateTime? W(PaperBook b, DateTime now, DateTime? last = null) => PaperCycle.NextWake(b, now, last ?? old);
        Assert.Null(W(new(), Now));
        var on = new PaperBook { Enabled = true };
        Assert.Null(W(on, U(23, 13, 0))); Assert.Null(W(on, U(23, 15, 5)));   // el ciclo ya no busca entradas por su cuenta (owner, 28/12/2026)
        Assert.Equal(Now, W(OpenBook, Now, Now.AddMinutes(-1)));   // recién abierta: se valúa enseguida
        var valued = OpenBook with { Open = OpenBook.Open! with { Position = OpenBook.Open!.Position with { LastValuedAt = Now } } }; Assert.Equal(Now.AddMinutes(4), W(valued, Now, Now.AddMinutes(-1))); Assert.Equal(U(28, 14, 30), W(OpenBook, U(24, 18, 30)));
        var alive = new PaperBook { Pending = Order("open") };
        Assert.Equal(Now.AddSeconds(2), W(alive, Now, Now)); Assert.Equal(Now.AddMinutes(7), W(alive, Now.AddMinutes(6), Now.AddMinutes(6))); Assert.Equal(U(23, 21, 10), W(alive, U(23, 21, 6), U(23, 21, 5))); Assert.Equal(U(24, 14, 30), W(alive, U(23, 23, 0)));
        Assert.Equal(new DateTime(2026, 7, 6, 13, 30, 0, DateTimeKind.Utc), TradeMarket.Utc(new DateOnly(2026, 7, 6), new TimeSpan(9, 30, 0)));   // horario de verano
    }
}
