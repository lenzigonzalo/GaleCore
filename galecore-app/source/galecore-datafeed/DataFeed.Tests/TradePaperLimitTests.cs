using DataFeed.Application.App.Trade;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.Logging.Abstractions;
using Xunit;

namespace DataFeed.Tests;

/// <summary>Límite elegido por el trader y costo de ejecutar (WS-0157). Precios y bróker de mentira. En signo de crédito: + cobra, − paga.</summary>
public sealed class TradePaperLimitTests : IDisposable
{
    private const string Exp = "2027-02-05";
    private static readonly DateTime Start = new(2026, 12, 28, 16, 0, 0, DateTimeKind.Utc);
    private readonly string _dir = Path.Combine(Path.GetTempPath(), "gc-limite-" + Guid.NewGuid().ToString("N"));
    private readonly List<PaperCycle> _cycles = new();
    public void Dispose() { _cycles.ForEach(c => c.Dispose()); if (Directory.Exists(_dir)) Directory.Delete(_dir, true); }

    private sealed class Clock : TimeProvider { public DateTime At = Start; public override DateTimeOffset GetUtcNow() => new(At); }

    /// <summary>Puts 700 y 695. Por defecto abrir el spread cobra 1,40 al natural y 1,50 al medio; cerrarlo paga 1,60.</summary>
    private sealed class Market(Clock clock) : TradeMarket(null!, null!, null!, null!)
    {
        public (double Bid, double Ask) Short = (4.50, 4.60), Long = (3.00, 3.10); public double Age, LongAge = 6.95; public bool NoTime, Received; public double SpyAge = 1;
        public override Task<TradeChain> LegsAsync(string expiration, IEnumerable<double> strikes, CancellationToken ct)
        {
            OptionRow R(double k, (double Bid, double Ask) q) => new(k, "P", q.Bid, q.Ask, 0.15, -0.2, 0.01, -0.1, 0.5, 1, 1) { QuotedAt = NoTime ? null : clock.At.AddSeconds(k == 695 ? -LongAge : -7), ByReceipt = Received };
            int dte = DateOnly.Parse(expiration).DayNumber - TodayNy(clock.At).DayNumber;
            return Task.FromResult(new TradeChain(new ExpirySummary(expiration, dte, 737, 15, 20, 3, 17, 13, 2, -2, 1, 1, 1, 1), 737, clock.At.AddSeconds(-Age), new() { R(700, Short), R(695, Long) }, null, null, null, new()) { SpotQuote = new(736.9, 737.1, 1, 1, clock.At.AddSeconds(-SpyAge)) });
        }
    }

    /// <summary>Anota lo que le mandan. Ejecuta sólo cuando la prueba lo dice.</summary>
    private sealed class Broker : IPaperBroker
    {
        public string BrokerId => "ibkr-paper"; public bool NeedsConfirmation => true;
        public List<(StructureView View, bool Closing)> Sent = new(); public OrderResult Next = new("working", null, null, null) { Received = true }; public List<BrokerLeg> Held = new(); public int Cancels; public Action? OnAccount;
        public Task<BrokerStatus> StatusAsync(CancellationToken ct) => Task.FromResult(new BrokerStatus(BrokerId, "IBKR Paper", true, ""));
        public Task<OrderResult> SubmitAsync(string r, StructureView s, bool closing, CancellationToken ct) { Sent.Add((s, closing)); return Task.FromResult(Next); }
        public Task<OrderResult> PollAsync(string r, CancellationToken ct) => Task.FromResult(Next);
        public Task<OrderResult> CancelAsync(string r, CancellationToken ct) { Cancels++; return Task.FromResult(Next = new("cancelled", null, r, null) { Received = true }); }
        public Task<BrokerAccount?> AccountAsync(CancellationToken ct) { OnAccount?.Invoke(); return Task.FromResult<BrokerAccount?>(new(true, null, Held)); }
    }

    private static readonly List<StructureLeg> Sell = new() { new("SELL", "P", 700), new("BUY", "P", 695) }, Buy = new() { new("BUY", "P", 700), new("SELL", "P", 695) };
    private static PaperThesis Idea(string s) => new("trader", s, 0, 0, "prueba", new(), new(), "sale del rango");

    private (PaperCycle C, Broker B, Market M, Clock K, TradeFiles F) New(PaperBook? book = null, bool simulated = false)
    {
        var clock = new Clock(); var market = new Market(clock); var broker = new Broker(); var files = new TradeFiles(new ConfigurationBuilder().AddInMemoryCollection(new Dictionary<string, string?> { ["Trade:DataDirectory"] = _dir }).Build(), NullLogger<TradeFiles>.Instance);
        files.Write(Path.Combine(files.Folder("paper")!, "book.json"), (book ?? new()) with { Broker = simulated ? SimulatedBroker.Id : "ibkr-paper" });
        var c = new PaperCycle(new TradeStateService(market, files, NullLogger<TradeStateService>.Instance), market, files, new IPaperBroker[] { broker, new SimulatedBroker() }, NullLogger<PaperCycle>.Instance, clock); _cycles.Add(c);
        return (c, broker, market, clock, files);
    }
    private static async Task<PaperBook> Book(PaperCycle c) => (await c.LedgerAsync(default)).Book;
    private static async Task<PaperTicket> Ticket(PaperCycle c) => (await Book(c)).Ticket!;
    private static Task Prepare(PaperCycle c, double? limit = null, bool credit = true) => c.PrepareAsync(credit ? "put_credit_spread" : "put_debit_spread", Exp, credit ? Sell : Buy, Idea(credit ? "put_credit_spread" : "put_debit_spread"), default, null, limit);
    private static async Task<string> Refused(Func<Task> act) => (await Assert.ThrowsAsync<PracticeException>(act)).Message;

    /// <summary>Abre a <paramref name="credit"/> y deja la cuenta con esas patas.</summary>
    private static async Task Opened(PaperCycle c, Broker b, bool credit = true)
    {
        await Prepare(c, null, credit); var t = await Ticket(c); int s = credit ? -1 : 1; b.Next = new("filled", t.Structure.Credit, null, null) { Received = true };
        await c.ConfirmAsync(t.Id, default); b.Held = new() { new(Exp, "P", 700, s), new(Exp, "P", 695, -s) }; b.Next = new("working", null, null, null) { Received = true };
    }

    [Fact]
    public async Task Corregir_el_credito_estimado_revisa_el_stop_y_retira_el_borrador()
    {
        var (c, b, m, k, _) = New();
        m.Short = (5.60, 5.62); m.Long = (3.08, 3.10);
        await Prepare(c, 2.49);
        b.Next = new("filled", 2.49, null, null) { Received = true, Estimated = true };
        await c.ConfirmAsync((await Ticket(c)).Id, default);
        b.Held = new() { new(Exp, "P", 700, -1), new(Exp, "P", 695, 1) };
        m.Short = (3.40, 3.50);
        k.At = Start.AddMinutes(5);
        await c.RunAsync(false, null, default);
        Assert.Equal("TAKE_PROFIT", (await Ticket(c)).Reason);
        await c.EntryPriceAsync(2.51, default);
        var view = await c.ViewAsync(default);
        Assert.True(view.OpenState!.StopReviewRequired);
        Assert.Null(view.Book.Ticket);
        Assert.Single(view.Events, e => e.Title == "Revisión manual del stop");
        Assert.Single(b.Sent);
    }

    [Theory]
    [InlineData(2.49, false)]
    [InlineData(2.50, true)]
    [InlineData(2.51, true)]
    public async Task El_stop_se_revisa_con_el_credito_ejecutado(double fill, bool review)
    {
        var (c, b, m, k, _) = New();
        m.Short = (5.60, 5.62); m.Long = (3.08, 3.10);
        await Prepare(c, 2.49);
        b.Next = new("filled", fill, null, null) { Received = true };
        await c.ConfirmAsync((await Ticket(c)).Id, default);
        b.Held = new() { new(Exp, "P", 700, -1), new(Exp, "P", 695, 1) };
        Assert.Equal(review, (await c.ViewAsync(default)).OpenState!.StopReviewRequired);
        if (!review) return;

        m.Short = (3.40, 3.50);
        k.At = Start.AddMinutes(5);
        await c.RunAsync(false, null, default);
        Assert.Null((await Book(c)).Ticket);
        await c.CloseNowAsync((await Book(c)).Open!.Position.PositionId, default);
        Assert.Equal("MANUAL", (await Ticket(c)).Reason);
        Assert.Single(b.Sent);
    }

    [Theory]
    [InlineData(91, 0, false)]
    [InlineData(5, 91, false)]
    [InlineData(5, 0, true)]
    public async Task Objetivo_espera_precios_vigentes_y_se_recupera(double legAge, double age, bool noTime)
    {
        var (c, b, m, k, _) = New();
        await Opened(c, b);
        m.Short = (3.40, 3.50);
        m.LongAge = legAge; m.Age = age; m.NoTime = noTime;
        k.At = Start.AddMinutes(5);
        await c.RunAsync(false, null, default);
        Assert.Null((await Book(c)).Ticket);
        m.LongAge = 5; m.Age = 0; m.NoTime = false;
        k.At = k.At.AddMinutes(5);
        await c.RunAsync(false, null, default);
        Assert.Equal("TAKE_PROFIT", (await Ticket(c)).Reason);
        Assert.Single(b.Sent);
    }

    // ── Decisiones del owner, 29/12/2026 ──

    /// <summary>Tastytrade no manda la hora de las opciones: vale la de recepción, con el mismo máximo de 90 s, y se dice. Sin ninguna de las dos no se abre.</summary>
    [Fact]
    public async Task Sin_hora_del_proveedor_vale_la_de_recepcion_con_el_mismo_maximo()
    {
        var (c, b, m, _, _) = New(); m.Received = true; m.LongAge = 91; await Prepare(c); var t = await Ticket(c); Assert.False(t.Allowed);
        Assert.Contains("695P se recibió hace 91 s", t.Checks.Single(x => x.Name == PaperAccount.LegsCheck).Detail);
        m.LongAge = 89; await Prepare(c); t = await Ticket(c); Assert.True(t.Allowed); Assert.Contains("recibidas hace 89 s", t.Checks.Single(x => x.Name == PaperAccount.LegsCheck).Detail);
        m.LongAge = 120; await Refused(() => c.ConfirmAsync(t.Id, default)); Assert.Empty(b.Sent);
        m.LongAge = 5; await Prepare(c); await c.ConfirmAsync((await Ticket(c)).Id, default); Assert.Single(b.Sent);
    }

    /// <summary>Con SPY viejo no se abre; y si consultar la cuenta tarda, los precios se miden después, no antes.</summary>
    [Fact]
    public async Task El_precio_de_SPY_y_la_demora_de_la_cuenta_tambien_vencen()
    {
        var (c, b, m, k, _) = New(); m.SpyAge = 91; await Prepare(c); Assert.False((await Ticket(c)).Allowed); m.SpyAge = 1; await Prepare(c); var t = await Ticket(c); Assert.True(t.Allowed);
        m.LongAge = 89; b.OnAccount = () => k.At = k.At.AddSeconds(3); Assert.Contains("695P es de hace 92 s", await Refused(() => c.ConfirmAsync(t.Id, default))); Assert.Empty(b.Sent);
    }

    [Theory]
    [InlineData(0, 1000, 1000, true)]      // lo que manda Tastytrade en opciones
    [InlineData(500, 1000, 500, false)]    // si alguna vez informa su hora, manda ésa
    [InlineData(0, 0, 0, false)]
    public void La_hora_de_una_opcion_es_la_del_proveedor_o_la_de_recepcion(long quoted, long received, long expected, bool byReceipt)
    {
        var q = Newtonsoft.Json.Linq.JObject.FromObject(new { bidPrice = 1.0, askPrice = 1.1, bidTime = quoted, askTime = quoted, eventTime = 0, receivedAt = received });
        var r = TradeMarket.Row(700, "P", ".SPY", null, new() { [(".SPY", "Quote")] = q });
        Assert.Equal(expected == 0 ? null : DateTimeOffset.FromUnixTimeMilliseconds(expected).UtcDateTime, r.QuotedAt); Assert.Equal(byReceipt, r.ByReceipt);
    }

    [Fact]
    public async Task Con_el_precio_viejo_de_una_pata_no_se_abre_hasta_actualizarlo()
    {
        var (c, b, m, _, _) = New(); await Prepare(c); var id = (await Ticket(c)).Id; m.LongAge = 130;   // la lectura es de recién; la punta, no
        Assert.Contains("695P es de hace 130 s", await Refused(() => c.ConfirmAsync(id, default, staleOk: true))); Assert.Empty(b.Sent);   // el permiso para cerrar no sirve para abrir
        await Prepare(c); Assert.False((await Ticket(c)).Allowed); m.LongAge = 5; await Prepare(c); await c.ConfirmAsync((await Ticket(c)).Id, default); Assert.Single(b.Sent);
    }

    [Theory] [InlineData(false)] [InlineData(true)]
    public async Task No_se_abre_lo_que_el_stop_no_protege(bool simulated)
    {
        // Ancho 5: con 2,50 cobrados el stop pierde 250 y lo máximo es 250; con 2,49 pierde 249 y lo máximo es 251.
        var (c, b, m, _, _) = New(simulated: simulated); m.Short = (5.60, 5.62); m.Long = (3.08, 3.10); await Prepare(c); var t = await Ticket(c);
        var check = Assert.Single(t.Checks, k => k.Name == "Stop"); Assert.False(check.Ok); Assert.Contains("253 USD", check.Detail); Assert.False(t.Allowed);
        Assert.Contains("Stop", await Refused(() => c.ConfirmAsync(t.Id, default))); Assert.Empty(b.Sent); Assert.Null((await Book(c)).Open);
        await Prepare(c, 2.49); var ok = await Ticket(c); Assert.DoesNotContain(ok.Checks, k => k.Name == "Stop" && !k.Ok);
    }

    [Theory] [InlineData(false)] [InlineData(true)]
    public async Task Con_un_precio_viejo_o_sin_hora_se_puede_cerrar_si_se_acepta_aparte(bool noTime)
    {
        var (c, b, m, _, _) = New(); await Opened(c, b); await c.CloseNowAsync((await Book(c)).Open!.Position.PositionId, default); var t = await Ticket(c); Assert.False((await c.ViewAsync(default)).TicketState!.NeedsStaleOk);
        m.LongAge = 200; m.NoTime = noTime; Assert.Contains(noTime ? "no informa su hora" : "695P es de hace 200 s", await Refused(() => c.ConfirmAsync(t.Id, default))); Assert.Single(b.Sent);
        var next = await Ticket(c); var state = (await c.ViewAsync(default)).TicketState!; Assert.NotEqual(t.Id, next.Id); Assert.Equal(t.Structure.Credit, next.Structure.Credit); Assert.True(state is { NeedsStaleOk: true, CanConfirm: true, Warning: not null });
        await Refused(() => c.ConfirmAsync(next.Id, default)); Assert.Equal(next.Id, (await Ticket(c)).Id);   // sin aceptarlo no sale ni cambia
        await c.ConfirmAsync(next.Id, default, staleOk: true); Assert.Equal(2, b.Sent.Count);
    }

    [Fact]
    public async Task La_perdida_limite_avisa_en_la_primera_lectura_y_prepara_el_cierre_en_la_segunda()
    {
        var (c, b, m, k, _) = New(); await Opened(c, b); await c.RunAsync(false, null, default); m.Short = (6.00, 6.20); k.At = Start.AddMinutes(5); await c.RunAsync(false, null, default); var open = (await Book(c)).Open!;
        Assert.Null((await Book(c)).Ticket); Assert.Contains(open.Alerts, a => a.Id == StopCheck.Alert); Assert.Equal(k.At, open.Stop!.SeenAt); Assert.Equal(k.At.AddSeconds(5), c.NextWake(k.At));   // vuelve en segundos
        k.At = k.At.AddSeconds(5); await c.RunAsync(false, null, default); Assert.Null((await Book(c)).Ticket);   // la punta es anterior a la primera lectura: no es otra
        k.At = k.At.AddSeconds(5); await c.RunAsync(false, null, default); var after = await Book(c); Assert.Equal("STOP_LOSS", after.Ticket!.Reason); Assert.NotNull(after.Open!.Stop!.ConfirmedAt); Assert.DoesNotContain(after.Open.Alerts, a => a.Id == StopCheck.Alert); Assert.Single(b.Sent);
        Assert.True(c.NextWake(k.At) >= k.At.AddSeconds(10));   // ya confirmada, deja de releer cada 5 segundos (queda la comisión por consultar)
    }

    [Fact]
    public async Task Una_horquilla_que_se_abre_un_instante_no_dispara_el_stop()
    {
        var (c, b, m, k, _) = New(); await Opened(c, b); await c.RunAsync(false, null, default); m.Short = (4.40, 6.30); k.At = Start.AddMinutes(5); await c.RunAsync(false, null, default); Assert.NotNull((await Book(c)).Open!.Stop);
        m.Short = (4.50, 4.60); k.At = k.At.AddSeconds(5); await c.RunAsync(false, null, default); var book = await Book(c); Assert.Null(book.Ticket); Assert.Null(book.Open!.Stop); Assert.Empty(book.Open.Alerts);
        Assert.Contains(c.Events(), e => e.Title == "La pérdida límite no se confirmó");
    }

    [Fact]
    public async Task Si_las_puntas_no_se_mueven_la_perdida_limite_se_confirma_al_minuto()
    {
        var (c, b, m, k, _) = New(); await Opened(c, b); await c.RunAsync(false, null, default); m.Short = (6.00, 6.20); m.NoTime = true; k.At = Start.AddMinutes(5); await c.RunAsync(false, null, default);
        k.At = k.At.AddSeconds(55); await c.RunAsync(false, null, default); Assert.Null((await Book(c)).Ticket); k.At = k.At.AddSeconds(5); await c.RunAsync(false, null, default); Assert.Equal("STOP_LOSS", (await Ticket(c)).Reason);
    }

    [Fact]
    public async Task Una_primera_lectura_de_hace_rato_no_cuenta()
    {
        var (c, b, m, k, _) = New(); await Opened(c, b); await c.RunAsync(false, null, default); m.Short = (6.00, 6.20); k.At = Start.AddMinutes(5); await c.RunAsync(false, null, default);
        k.At = k.At.AddMinutes(20); await c.RunAsync(false, null, default); var book = await Book(c); Assert.Null(book.Ticket); Assert.Equal(k.At, book.Open!.Stop!.SeenAt);
    }

    [Fact]
    public void El_condor_inverso_se_reconoce_por_sus_patas()
    {
        static StructureView V(string name, params (string Side, string Type, double K)[] legs) => new() { Structure = name, Expiration = Exp, Legs = legs.Select(l => new Application.App.Runtime.Contracts.CandidateLeg { Side = l.Side, Type = l.Type, Strike = l.K, Quantity = 1 }).ToList() };
        Assert.True(PaperCycle.OnlyAnalysis(V("custom", ("BUY", "PUT", 700), ("SELL", "PUT", 695), ("BUY", "CALL", 760), ("SELL", "CALL", 765)))); Assert.False(PaperCycle.OnlyAnalysis(V("iron_condor", ("SELL", "PUT", 700), ("BUY", "PUT", 695), ("SELL", "CALL", 760), ("BUY", "CALL", 765))));
        Assert.True(PaperCycle.OnlyAnalysis(V("reverse_iron_condor"))); Assert.False(PaperCycle.OnlyAnalysis(V("put_debit_spread", ("BUY", "PUT", 700), ("SELL", "PUT", 695))));
    }

    [Fact]
    public async Task Sin_limite_elegido_la_orden_sale_al_natural_como_siempre()
    {
        var (c, b, m, _, _) = New(); await Prepare(c); var t = await Ticket(c); Assert.Equal((1.40, 1.50, false), (t.Structure.Credit, t.Structure.MidCredit, t.Structure.LimitChosen)); Assert.True(t.Allowed);
        m.Short = (4.45, 4.55); Assert.Contains("Precio confirmado", await Refused(() => c.ConfirmAsync(t.Id, default)));   // empeoró cinco centavos: no sale
        m.Short = (4.50, 4.60); await Prepare(c); await c.ConfirmAsync((await Ticket(c)).Id, default); Assert.Equal((1.40, false), (b.Sent.Single().View.Credit, b.Sent.Single().Closing));
    }

    [Fact]
    public async Task Abrir_a_un_limite_elegido_recalcula_el_riesgo_y_espera_sin_perseguir_el_precio()
    {
        var (c, b, m, k, _) = New(); await Prepare(c, 1.47); var t = await Ticket(c);
        Assert.Equal((1.47, 1.40, 353.0, 147.0, 698.53), (t.Structure.Credit, t.Structure.NaturalCredit, t.Structure.MaxLoss, t.Structure.MaxGain, t.Structure.Breakevens.Single())); Assert.True(t.Allowed);
        m.Short = (4.45, 4.55); await c.ConfirmAsync(t.Id, default); Assert.Equal(1.47, b.Sent.Single().View.Credit);   // el mercado se alejó cinco centavos: sale igual, a lo confirmado
        var wait = (await c.ViewAsync(default)).PendingState!; Assert.Equal((1.47, 1.35, true, Start.AddMinutes(10)), (wait.LimitCredit, wait.NaturalCredit, wait.LimitChosen, wait.CancelAt)); Assert.Contains("cobrar 1", wait.Text);
        for (int i = 1; i <= 9; i++) { k.At = Start.AddMinutes(i); m.Short = (4.45 - i * 0.1, 4.55 - i * 0.1); await c.RunAsync(false, null, default); }
        Assert.Equal((1, 0, 1.47), (b.Sent.Count, b.Cancels, (await Book(c)).Pending!.Structure.Credit));
        k.At = Start.AddMinutes(10.5); await c.RunAsync(false, null, default); var book = await Book(c);
        Assert.Equal((1, null, null, "sin_ejecutar_a_tiempo", 1.47), (b.Cancels, book.Pending, book.Open, book.LastUnfilled!.Reason, book.LastUnfilled.LimitCredit)); Assert.Contains("No se abrió nada", book.LastUnfilled.Text); Assert.Single(b.Sent);
    }

    [Theory]   // credito: abrir cobra y cerrar paga; débito: al revés
    [InlineData(true, false, -1.40)] [InlineData(true, true, 1.60)] [InlineData(false, false, 1.60)] [InlineData(false, true, -1.40)]
    public async Task Un_signo_al_reves_no_se_prepara_ni_sale(bool credit, bool closing, double wrong)
    {
        var (c, b, _, _, _) = New(); if (closing) { await Opened(c, b, credit); await c.CloseNowAsync((await Book(c)).Open!.Position.PositionId, default); } else await Prepare(c, null, credit);
        var t = await Ticket(c); int sent = b.Sent.Count; Assert.Equal(-Math.Sign(wrong), Math.Sign(t.Structure.Credit));
        Assert.Contains("signo del límite está al revés", await Refused(() => c.LimitAsync(t.Id, wrong, default))); if (!closing) Assert.Contains("al revés", await Refused(() => Prepare(c, wrong, credit)));
        Assert.Equal((t.Id, sent), ((await Ticket(c)).Id, b.Sent.Count));   // la que estaba sigue como estaba
        double right = Math.Round(-wrong + 0.05, 2); await c.LimitAsync(t.Id, right, default); await c.ConfirmAsync((await Ticket(c)).Id, default); Assert.Equal((right, closing), (b.Sent[^1].View.Credit, b.Sent[^1].Closing));
    }

    [Theory] [InlineData(0)] [InlineData(double.NaN)] [InlineData(double.PositiveInfinity)] [InlineData(1.405)] [InlineData(1.61)] [InlineData(1.29)] [InlineData(140)] [InlineData(14)]
    public async Task Un_limite_que_no_es_un_precio_razonable_se_rechaza(double limit)
    {
        var (c, _, _, _, _) = New(); await Prepare(c); var t = await Ticket(c); await Refused(() => c.LimitAsync(t.Id, limit, default)); await Refused(() => Prepare(c, limit)); Assert.Equal(t.Id, (await Ticket(c)).Id);
        var range = (await c.ViewAsync(default)).TicketState!.LimitRange!; Assert.Equal((1.30, 1.60, 0.01), (range.Min, range.Max, range.Step));
        foreach (var ok in new[] { range.Min, range.Max }) await c.LimitAsync((await Ticket(c)).Id, ok, default);
    }

    [Fact]
    public async Task Cambiar_el_limite_exige_confirmar_de_nuevo()
    {
        var (c, b, m, k, _) = New(); await Prepare(c); var seen = await Ticket(c); k.At = Start.AddSeconds(60); await c.LimitAsync(seen.Id, 1.45, default); var now = await Ticket(c);
        Assert.NotEqual(seen.Id, now.Id); Assert.Equal((1.45, k.At.AddMinutes(3)), (now.Structure.Credit, now.ExpiresAt)); await Refused(() => c.ConfirmAsync(seen.Id, default)); Assert.Empty(b.Sent);
        await c.LimitAsync(now.Id, null, default); Assert.Equal((1.40, false), ((await Ticket(c)).Structure.Credit, (await Ticket(c)).Structure.LimitChosen));   // vuelve al natural
        m.Age = 200; Assert.Contains("vigentes", await Refused(() => c.LimitAsync(c.LedgerAsync(default).Result.Book.Ticket!.Id, 1.45, default))); m.Age = 0;
        k.At = k.At.AddMinutes(4); var old = await Ticket(c); Assert.Contains("venció", await Refused(() => c.LimitAsync(old.Id, 1.45, default)));
        k.At = new(2026, 12, 28, 21, 30, 0, DateTimeKind.Utc); Assert.Null((await c.ViewAsync(default)).TicketState!.LimitRange);
    }

    [Fact]
    public async Task Un_limite_peor_no_elude_la_perdida_maxima()
    {
        var (c, b, m, _, _) = New(); m.Short = (3.16, 3.17); m.Long = (3.09, 3.10); await Prepare(c); var t = await Ticket(c); Assert.Equal((0.06, 494.0), (t.Structure.Credit, t.Structure.MaxLoss)); Assert.True(t.Checks.Single(x => x.Name == "Pérdida máxima").Ok);
        await c.LimitAsync(t.Id, 0.02, default); t = await Ticket(c); Assert.Equal(498.0, t.Structure.MaxLoss); Assert.False(t.Checks.Single(x => x.Name == "Pérdida máxima").Ok);
        await Refused(() => c.ConfirmAsync(t.Id, default)); Assert.Empty(b.Sent);
    }

    [Fact]
    public async Task El_mandato_se_controla_con_el_limite_elegido_al_preparar_y_al_confirmar()
    {
        var (c, b, _, _, _) = New(); var seen = new List<double>(); List<PaperCheck> Mandate(StructureView v, PaperBook _) { seen.Add(v.MaxLoss); return new() { new("Mandato", v.MaxLoss <= 355, "") }; }
        await Prepare(c); await c.LimitAsync((await Ticket(c)).Id, 1.42, default, Mandate); var t = await Ticket(c); Assert.False(t.Allowed); await Refused(() => c.ConfirmAsync(t.Id, default, Mandate)); Assert.Equal(new[] { 358.0, 358.0 }, seen); Assert.Empty(b.Sent);
    }

    [Fact]
    public async Task Cerrar_a_un_limite_elegido_espera_y_si_no_se_ejecuta_la_posicion_sigue_abierta()
    {
        var (c, b, m, k, _) = New(); await Opened(c, b); await c.CloseNowAsync((await Book(c)).Open!.Position.PositionId, default); var t = await Ticket(c); Assert.Equal(-1.60, t.Structure.Credit);
        await c.LimitAsync(t.Id, -1.52, default); t = await Ticket(c); var state = (await c.ViewAsync(default)).TicketState!; Assert.Equal(("MANUAL", -1.52, -1.60, false, -14.60), (t.Reason, t.Structure.Credit, state.Cost!.NaturalCredit, state.Cost.ExecutableNow, state.CloseResultUsd));
        Assert.Equal((2.0, 1.3, 3.3), (state.Cost.SlipUsd, state.Cost.FeesUsd, state.Cost.TotalUsd));
        m.Short = (4.55, 4.65); await c.ConfirmAsync(t.Id, default); Assert.Equal((2, -1.52, true), (b.Sent.Count, b.Sent[^1].View.Credit, b.Sent[^1].Closing));
        k.At = Start.AddMinutes(11); await c.RunAsync(false, null, default); var book = await Book(c); Assert.Equal((null, "close", "sin_ejecutar_a_tiempo"), (book.Pending, book.LastUnfilled!.Kind, book.LastUnfilled.Reason)); Assert.NotNull(book.Open); Assert.Contains("sigue abierta", book.LastUnfilled.Text); Assert.Equal(2, b.Sent.Count);
    }

    [Fact]
    public async Task Un_cierre_sin_ejecutar_deja_de_mostrarse_si_la_posicion_se_cerro_en_TWS()
    {
        var (c, b, _, k, _) = New(); await Opened(c, b); string id = (await Book(c)).Open!.Position.PositionId; await c.CloseNowAsync(id, default); await c.LimitAsync((await Ticket(c)).Id, -1.52, default); await c.ConfirmAsync((await Ticket(c)).Id, default);
        await c.CancelPendingAsync(default); Assert.Equal("close", (await Book(c)).LastUnfilled!.Kind); b.Held = new(); k.At = Start.AddMinutes(8); await c.ClosedOutsideAsync(1.55, default); Assert.Null((await Book(c)).LastUnfilled);
    }

    [Fact]
    public async Task Una_ejecucion_tardia_borra_el_aviso_de_que_no_se_ejecuto()
    {
        var (c, b, _, k, _) = New(); await Prepare(c, 1.47); await c.ConfirmAsync((await Ticket(c)).Id, default); try { await c.CancelPendingAsync(default); } catch (PracticeException) { }
        Assert.Equal("cancelada_por_el_trader", (await Book(c)).LastUnfilled!.Reason);
        b.Next = new("filled", 1.47, null, null) { Received = true }; b.Held = new() { new(Exp, "P", 700, -1), new(Exp, "P", 695, 1) }; k.At = Start.AddSeconds(30); await c.RunAsync(false, null, default); var book = await Book(c);
        Assert.Equal((1.47, null), (book.Open!.Position.EntryCredit, book.LastUnfilled));
    }

    [Fact]
    public async Task Si_el_mercado_se_alejo_del_limite_de_cierre_no_sale_y_vuelve_al_natural_para_confirmar()
    {
        var (c, b, m, _, _) = New(); await Opened(c, b); await c.CloseNowAsync((await Book(c)).Open!.Position.PositionId, default); await c.LimitAsync((await Ticket(c)).Id, -1.45, default); var t = await Ticket(c);
        m.Short = (4.90, 5.00); Assert.Contains("lejos del mercado", await Refused(() => c.ConfirmAsync(t.Id, default))); var next = await Ticket(c);
        Assert.Equal((1, -2.00, false, "MANUAL"), (b.Sent.Count, next.Structure.Credit, next.Structure.LimitChosen, next.Reason)); Assert.NotEqual(t.Id, next.Id);
    }

    [Fact]
    public async Task El_cierre_que_preparo_una_regla_conserva_su_motivo_y_pagar_mas_que_el_ancho_pide_confirmarlo_aparte()
    {
        var (c, b, m, k, _) = New(); await Opened(c, b); m.Short = (7.60, 8.40); k.At = Start.AddMinutes(5); await c.RunAsync(false, null, default); k.At = k.At.AddSeconds(10); await c.RunAsync(false, null, default); var t = await Ticket(c); Assert.Equal(("STOP_LOSS", -5.40), (t.Reason, t.Structure.Credit));
        await c.LimitAsync(t.Id, -5.20, default); t = await Ticket(c); Assert.Equal(("STOP_LOSS", -5.20), (t.Reason, t.Structure.Credit)); var state = (await c.ViewAsync(default)).TicketState!; Assert.True(state.CanConfirm); Assert.Contains("más de lo que esta estructura puede valer", state.Warning);
        Assert.True(state.NeedsWidthOk); Assert.Contains("confirmalo aparte", await Refused(() => c.ConfirmAsync(t.Id, default))); Assert.Equal((1, t.Id), (b.Sent.Count, (await Ticket(c)).Id));   // no salió y sigue preparada
        await c.ConfirmAsync(t.Id, default, null, true); Assert.Equal((2, -5.20), (b.Sent.Count, b.Sent[^1].View.Credit));
    }

    [Fact]
    public async Task Un_cierre_dentro_del_ancho_no_pide_nada_aparte()
    {
        var (c, b, _, _, _) = New(); await Opened(c, b); await c.CloseNowAsync((await Book(c)).Open!.Position.PositionId, default); Assert.False((await c.ViewAsync(default)).TicketState!.NeedsWidthOk);
        await c.ConfirmAsync((await Ticket(c)).Id, default); Assert.Equal(2, b.Sent.Count);
    }

    [Fact]
    public async Task El_simulado_no_inventa_una_ejecucion_mejor_que_el_mercado()
    {
        var (c, _, m, _, _) = New(simulated: true); await Prepare(c, 1.47); await c.ConfirmAsync((await Ticket(c)).Id, default); var b = await Book(c); Assert.Equal((null, null, "limite_no_alcanzado"), (b.Open, b.Pending, b.LastUnfilled!.Reason));
        await Prepare(c, 1.35); await c.ConfirmAsync((await Ticket(c)).Id, default); b = await Book(c); Assert.Equal((1.40, null), (b.Open!.Position.EntryCredit, b.LastUnfilled));   // pide menos que el mercado: ejecuta al mercado
        await c.CloseNowAsync(b.Open.Position.PositionId, default); await c.LimitAsync((await Ticket(c)).Id, -1.50, default); await c.ConfirmAsync((await Ticket(c)).Id, default); Assert.NotNull((await Book(c)).Open);
        m.Short = (4.40, 4.50); await c.CloseNowAsync(b.Open.Position.PositionId, default); await c.LimitAsync((await Ticket(c)).Id, -1.52, default); await c.ConfirmAsync((await Ticket(c)).Id, default); var x = (await Book(c)).Closed.Single();
        Assert.Equal((1.50, -12.60), (x.Position.ExitDebit, x.Position.RealizedPnl)); var cost = x.ExecutionCost; Assert.Equal((20.0, 2.6, 10.0, -12.6, null), (cost.SlipUsd, cost.FeesUsd, cost.MarketUsd, cost.NetUsd, cost.Missing));   // de medio a medio +10, menos 20 de horquilla y 2,60
    }

    [Fact]
    public async Task El_costo_estimado_se_compara_con_lo_cobrado_el_objetivo_y_el_stop_y_no_frena()
    {
        var (c, b, m, _, _) = New(); await Prepare(c); var x = (await c.ViewAsync(default)).TicketState!.Cost!;
        Assert.Equal(("vigente", true, 10.0, 10.0, 2.6, 22.6), (x.State, x.ExecutableNow, x.SlipUsd, x.ExitSlipUsd, x.FeesUsd, x.TotalUsd)); Assert.Equal(1.60, x.CloseNow); Assert.Equal((140.0, 70.0, 140.0, 120.0), (x.PremiumUsd, x.TargetUsd, x.StopUsd, x.StopRoomUsd));
        Assert.Equal((16.1, 32.3, 16.1), (x.PctOfPremium, x.PctOfTarget, x.PctOfStop)); Assert.Equal((Start, Start.AddSeconds(-7)), (x.ReadAt, x.QuotedAt)); Assert.Empty(x.Warnings);
        m.Short = (3.70, 3.90); m.Long = (3.00, 3.20); await Prepare(c); var t = await Ticket(c); x = (await c.ViewAsync(default)).TicketState!.Cost!; Assert.Equal((50.0, 42.6, 25.0, 10.0), (x.PremiumUsd, x.TotalUsd, x.TargetUsd, x.StopRoomUsd));
        Assert.Contains("ganancia objetivo", x.Warnings.Single()); Assert.True(t.Allowed); await c.ConfirmAsync(t.Id, default); Assert.Single(b.Sent);   // avisa y sale igual
    }

    [Fact]
    public async Task Con_la_bolsa_cerrada_o_precios_viejos_el_costo_no_se_presenta_como_operable()
    {
        var (c, _, _, k, _) = New(); await Prepare(c); k.At = Start.AddSeconds(120); var x = (await c.ViewAsync(default)).TicketState!.Cost!; Assert.Equal(("precio_viejo", false, 22.6), (x.State, x.Operable, x.TotalUsd)); Assert.Contains("120", x.Reason);
        k.At = new(2026, 12, 28, 22, 0, 0, DateTimeKind.Utc); x = (await c.ViewAsync(default)).TicketState!.Cost!; Assert.Equal(("mercado_cerrado", false), (x.State, x.Operable)); Assert.Equal((null, null, null, null), (x.TotalUsd, x.PctOfPremium, x.SlipUsd, x.Summary)); Assert.NotNull(x.Reason);
    }

    [Fact]
    public async Task Una_orden_preparada_por_la_version_anterior_se_puede_confirmar()
    {
        var (c, _, _, _, f) = New(); await Prepare(c); var path = Path.Combine(f.Folder("paper")!, "book.json"); c.Dispose(); _cycles.Clear();
        var node = System.Text.Json.Nodes.JsonNode.Parse(File.ReadAllText(path))!; var s = node["ticket"]!["structure"]!.AsObject(); foreach (var name in new[] { "naturalCredit", "limitChosen", "readAt", "quotedAt", "cost" }) Assert.True(s.Remove(name) || name == "cost", name);
        var book = System.Text.Json.JsonSerializer.Deserialize<PaperBook>(node.ToJsonString(), TradeFiles.Json)!; var (next, b, _, _, _) = New(book); var v = await next.ViewAsync(default); Assert.Equal(("sin_precio", null), (v.TicketState!.Cost!.State, v.TicketState.LimitRange)); Assert.True(v.TicketState.CanConfirm);
        await next.ConfirmAsync(book.Ticket!.Id, default); Assert.Equal((1.40, 1.40), (b.Sent.Single().View.Credit, b.Sent.Single().View.NaturalCredit));
    }
}
