using DataFeed.Application.App.Trade;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.Logging.Abstractions;
using Xunit;

namespace DataFeed.Tests;

/// <summary>Liquidación pendiente de verificación (BF-0040): un vencimiento no se cierra con un cierre de SPY dudoso, y en IBKR manda la cuenta.</summary>
public sealed partial class TradePaperAccountTests
{
    /// <summary>SPY con las velas que diga la prueba.</summary>
    private sealed class BarsMarket : TradeMarket
    {
        public BarsMarket() : base(null!, null!, null!, null!) { }
        public List<DailyBar>? Spy = new(); public int Reads; public bool Old;
        public override bool ReadAfterSession(string date) => !Old;
        public override Task<(Dictionary<string, List<DailyBar>> Bars, DateTime At, List<string> Notes)> BarsAsync(CancellationToken ct)
        {
            Reads++;
            return Spy == null ? throw new HttpRequestException("sin red") : Task.FromResult((new Dictionary<string, List<DailyBar>> { ["SPY"] = Spy }, DateTime.UtcNow, new List<string>()));
        }
    }
    private static DailyBar Bar(string date, double close, bool doubtful = false, bool unconfirmed = false, double dividend = 0) => new(date, close, close + 3, close - 3, close, 1, dividend, doubtful, unconfirmed);

    private (PaperCycle Cycle, BarsMarket Market, Clock Clock) Simulated(PaperBook? book, BarsMarket? market = null, Clock? clock = null)
    {
        market ??= new(); clock ??= new Clock(AfterExpiry);
        var config = new ConfigurationBuilder().AddInMemoryCollection(new Dictionary<string, string?> { ["Trade:DataDirectory"] = _dir }).Build();
        var files = new TradeFiles(config, NullLogger<TradeFiles>.Instance);
        if (book != null) files.Write(Path.Combine(files.Folder("paper")!, "book.json"), book);
        var c = new PaperCycle(new TradeStateService(market, files, NullLogger<TradeStateService>.Instance), market, files, new IPaperBroker[] { new SimulatedBroker() }, NullLogger<PaperCycle>.Instance, clock);
        _cycles.Add(c); return (c, market, clock);
    }
    private static PaperBook SimBook => new() { Broker = SimulatedBroker.Id, Enabled = true, LastSlot = "2027-02-01 10:30", Open = Position(Now.AddDays(-1)) with { Broker = SimulatedBroker.Id } };
    private static int Held_(IEnumerable<PaperEvent> events) => events.Count(e => e.Title == "Liquidación pendiente de verificación");

    [Theory]
    [InlineData("cierre_en_duda")]
    [InlineData("sin_confirmar")]
    [InlineData("sin_cierre")]
    [InlineData("sin_red")]
    [InlineData("lectura_vieja")]
    public async Task Simulada_con_cierre_dudoso_espera_sin_resultado_con_el_riesgo_ocupado_y_se_recupera(string reason)
    {
        var (c, market, clock) = Simulated(SimBook);
        market.Spy = reason switch { "cierre_en_duda" => new() { Bar("2027-01-29", 697, doubtful: true) }, "sin_confirmar" => new() { Bar("2027-01-29", 697, unconfirmed: true) }, "sin_cierre" => new() { Bar("2027-01-28", 697) }, "lectura_vieja" => new() { Bar("2027-01-29", 697) }, _ => null }; market.Old = reason == "lectura_vieja";
        await c.RunAsync(false, null, default); var v = await c.ViewAsync(default); var hold = v.Book.Open!.Settlement!;
        Assert.Equal((SettlementHold.Pending, reason == "sin_red" ? "sin_cierre" : reason), (hold.State, hold.Reason)); Assert.Empty(v.Book.Closed); Assert.Equal(0, v.Realized);
        Assert.Null(v.Book.Open.Position.RealizedPnl); Assert.Null(v.Book.Open.Position.UnrealizedPnl); Assert.StartsWith("Liquidación pendiente", v.EntryBlocked);
        var risk = PaperCycle.Risk(Spread, await new FakeMarket(clock).LegsAsync("2027-01-29", new double[0], default), v.Book, new("x", "x", true, ""), clock.At);
        Assert.Contains(risk, x => x.Name == "Liquidación verificada" && !x.Ok); Assert.Contains(risk, x => x.Name == "Una sola posición" && !x.Ok);
        await Assert.ThrowsAsync<PracticeException>(() => c.CloseNowAsync(default));
        // No vuelve a mirar antes de tiempo, no repite el renglón y sobrevive a un reinicio.
        int reads = market.Reads; clock.At = clock.At.AddMinutes(10); await c.RunAsync(false, null, default); Assert.Equal(reads, market.Reads);
        clock.At = clock.At.AddMinutes(51); await c.RunAsync(false, null, default); Assert.Equal(1, Held_(c.Events())); Assert.Equal(2, (await BookOf(c)).Open!.Settlement!.Checks);
        c.Dispose(); var again = Simulated(null, market, clock).Cycle; Assert.Equal(hold.Since, (await BookOf(again)).Open!.Settlement!.Since);
        // Llega el cierre confiable: se liquida una sola vez, con ese precio, y se liberan las entradas.
        market.Old = false; market.Spy = new() { Bar("2027-01-29", 697) }; clock.At = clock.At.AddMinutes(61); await again.RunAsync(false, null, default); await again.RunAsync(false, null, default); v = await again.ViewAsync(default);
        var closed = v.Book.Closed.Single(); Assert.Null(v.Book.Open); Assert.Equal(3.0, closed.Position.ExitDebit); Assert.NotNull(closed.Position.RealizedPnl); Assert.Null(v.EntryBlocked);
        Assert.Equal(SettlementHold.Verified, closed.Settlement!.State); Assert.NotNull(closed.Settlement.ResolvedAt); Assert.Contains("liquidación", System.Text.RegularExpressions.Regex.Unescape(Transitions()));
    }

    [Fact]
    public async Task Simulada_con_cierre_confiable_se_liquida_como_siempre()
    {
        var (c, market, _) = Simulated(SimBook); market.Spy = new() { Bar("2027-01-29", 710) }; await c.RunAsync(false, null, default);
        var closed = (await BookOf(c)).Closed.Single(); Assert.Equal(0, closed.Position.ExitDebit); Assert.Null(closed.Settlement);
    }

    [Fact]
    public async Task Los_reintentos_tienen_tope_y_despues_no_despierta_mas()
    {
        var (c, market, clock) = Simulated(SimBook); market.Spy = new() { Bar("2027-01-29", 697, doubtful: true) }; int runs = 0; var last = DateTime.MinValue;
        while (c.NextWake(last) is DateTime at && runs < 60) { if (at > clock.At) clock.At = at; last = clock.At; await c.RunAsync(false, null, default); runs++; }
        Assert.Equal(11, runs); Assert.Null((await BookOf(c)).Open!.Settlement!.NextCheckAt); Assert.True(clock.At < AfterExpiry.AddDays(10)); Assert.Equal(1, Held_(c.Events())); Assert.Single(c.Events(), e => e.Title == "La liquidación espera al trader");
        Assert.NotNull((await c.ViewAsync(default)).EntryBlocked);
        // «Evaluar ahora» sigue sirviendo cuando el dato aparece más tarde.
        market.Spy = new() { Bar("2027-01-29", 697) }; clock.At = clock.At.AddMinutes(5); await c.RunAsync(true, new PaperThesis("x", "x", 0, 0, "x", new(), new(), null), default); Assert.Single((await BookOf(c)).Closed);
    }

    [Theory]
    [InlineData("2027-02-01T23:00:00Z", "2027-02-02T14:30:00Z")]   // la PC vuelve de noche, con el intento ya pasado
    [InlineData("2027-02-06T15:00:00Z", "2027-02-08T14:30:00Z")]   // y un sábado
    public async Task Con_la_bolsa_cerrada_espera_a_la_apertura(string now, string expected)
    {
        var (c, market, clock) = Simulated(SimBook); market.Spy = new() { Bar("2027-01-29", 697, doubtful: true) }; await c.RunAsync(false, null, default);
        DateTime At(string s) => DateTime.Parse(s, null, System.Globalization.DateTimeStyles.AdjustToUniversal);
        clock.At = At(now); Assert.Equal(At(expected), c.NextWake(clock.At));
    }

    [Fact]
    public async Task Sin_vela_fuera_de_rango_o_con_el_mismo_cierre_dudoso_hay_salida_pero_se_confirma()
    {
        foreach (var spy in new List<DailyBar>?[] { null, new() { Bar("2027-01-28", 697) }, new() { Bar("2027-01-29", 690, doubtful: true) }, new() { Bar("2027-01-29", 698, doubtful: true) } })
        {
            var (c, market, _) = Simulated(SimBook); market.Spy = spy; await c.RunAsync(false, null, default);
            await Assert.ThrowsAsync<PracticeException>(() => c.VerifySettlementAsync(698, "cierre oficial de NYSE", default)); Assert.NotNull((await BookOf(c)).Open);
            if (spy != null) await Assert.ThrowsAsync<PracticeException>(() => c.VerifySettlementAsync(69.8, "cierre oficial de NYSE", default, true));
            await c.VerifySettlementAsync(698, "cierre oficial de NYSE", default, true); var closed = (await BookOf(c)).Closed.Single(); Assert.Equal(2.0, closed.Position.ExitDebit); Assert.Contains("confirmado aunque", closed.Settlement!.Evidence);
            c.Dispose();
        }
    }

    [Fact]
    public async Task El_trader_verifica_el_cierre_con_su_fuente_y_dentro_de_la_rueda()
    {
        var (c, market, _) = Simulated(SimBook); await Assert.ThrowsAsync<PracticeException>(() => c.VerifySettlementAsync(698, "cierre oficial de NYSE", default));
        market.Spy = new() { Bar("2027-01-29", 697, doubtful: true) }; await c.RunAsync(false, null, default);
        foreach (var (close, source) in new[] { (710.0, "cierre oficial de NYSE"), (697.0, "cierre oficial de NYSE"), (698.0, " x "), (double.NaN, "cierre oficial de NYSE"), (-1.0, "cierre oficial de NYSE") }) await Assert.ThrowsAsync<PracticeException>(() => c.VerifySettlementAsync(close, source, default));
        Assert.Empty((await BookOf(c)).Closed);
        Assert.Equal(4, await Refused(Enumerable.Range(0, 5).Select(_ => Task.Run(() => c.VerifySettlementAsync(698, "cierre oficial de NYSE", default)))));
        var closed = (await BookOf(c)).Closed.Single(); Assert.Equal(2.0, closed.Position.ExitDebit); Assert.Contains("NYSE", closed.Settlement!.Evidence); Assert.Null((await c.ViewAsync(default)).EntryBlocked);
    }

    [Fact]
    public void Vispera_de_la_fecha_ex_habitual_no_sirve_hasta_que_figure_la_distribucion()
    {
        string? Reason(string date, params DailyBar[] more) => PaperAccount.PriceFor(more.Prepend(Bar(date, 700)).ToList(), date).Reason;
        Assert.Equal("falta_distribucion", Reason("2027-03-18")); Assert.Null(Reason("2027-03-18", Bar("2027-03-19", 700, dividend: 1.9))); Assert.Equal("falta_distribucion", Reason("2027-03-18", Bar("2026-12-18", 700, dividend: 1.9)));
        // 18/06/2027 es feriado (19/06 cae sábado): la fecha ex se corre al 17 y la víspera es el 16.
        Assert.Equal("falta_distribucion", Reason("2027-06-16")); Assert.Null(Reason("2027-06-15")); Assert.Null(Reason("2027-03-19")); Assert.Null(Reason("2027-01-29"));
    }

    // ── Con IBKR manda la cuenta ──

    [Fact]
    public async Task Ibkr_asignacion_vendida_en_tws_llega_hasta_el_resultado_sin_quedar_trabada()
    {
        var (c, broker, market, clock) = Live(OpenBook, new DateTime(2027, 1, 29, 20, 55, 0, DateTimeKind.Utc)); broker.Account = new(true, null, Held); await c.RunAsync(false, null, default);
        // Vence y asignan: hay acciones, la posición sigue abierta y nada se da por cerrado.
        market.Closes["2027-01-29"] = 690; clock.At = AfterExpiry; broker.Account = new(true, null, new(), 100); await c.RunAsync(false, null, default);
        var b = await BookOf(c); Assert.NotNull(b.Open); Assert.Equal("acciones", b.Blocked!.State); await Assert.ThrowsAsync<PracticeException>(() => c.UnblockAsync(default));
        // El trader vende las acciones en TWS: la cuenta coincide, vence sin resultado, revisa la inconsistencia y carga lo que dice TWS.
        broker.Account = new(true, null, new()); clock.At = clock.At.AddMinutes(5); await c.RunAsync(false, null, default); var id = (await BookOf(c)).Closed.Single().Position.PositionId;
        await c.UnblockAsync(default); Assert.NotNull((await c.ViewAsync(default)).EntryBlocked);
        broker.Account = new(false, "sin conexión", new()); Assert.Contains("conectá IBKR Paper", (await Assert.ThrowsAsync<PracticeException>(() => c.PriceCloseAsync(id, null, default, -473.2, "asignada y vendida en TWS", true))).Message);
        broker.Account = new(true, null, new()); await c.PriceCloseAsync(id, null, default, -473.2, "asignada y vendida en TWS", true);
        var v = await c.ViewAsync(default); Assert.Equal(-473.2, v.Realized); Assert.Null(v.EntryBlocked); Assert.Equal(SettlementHold.Verified, v.Book.Closed.Single().Settlement!.State);
    }

    [Fact]
    public async Task Ibkr_no_acepta_resultado_mientras_la_cuenta_no_este_reconciliada()
    {
        var (c, broker, market, clock) = Live(OpenBook, new DateTime(2027, 1, 29, 20, 55, 0, DateTimeKind.Utc)); broker.Account = new(true, null, Held); await c.RunAsync(false, null, default);
        market.Closes["2027-01-29"] = 690; clock.At = AfterExpiry; broker.Account = new(true, null, new()); await c.RunAsync(false, null, default);
        var v = await c.ViewAsync(default); var p = v.Book.Closed.Single(); Assert.Equal(SettlementHold.PendingBroker, p.Settlement!.State); Assert.Null(p.Position.RealizedPnl); Assert.Contains("TWS", v.EntryBlocked);
        await Assert.ThrowsAsync<PracticeException>(() => c.VerifySettlementAsync(690, "cierre oficial de NYSE", default));
        string id = p.Position.PositionId;
        broker.Account = new(false, "sin conexión", new()); await Assert.ThrowsAsync<PracticeException>(() => c.PriceCloseAsync(id, 5, default));
        broker.Account = new(true, null, new(), 100); await Assert.ThrowsAsync<PracticeException>(() => c.PriceCloseAsync(id, 5, default));
        Assert.Null((await BookOf(c)).Closed.Single().Position.RealizedPnl); Assert.Equal("acciones", (await BookOf(c)).Blocked!.State);
        broker.Account = new(true, null, new()); await c.PriceCloseAsync(id, 5, default); p = (await BookOf(c)).Closed.Single();
        Assert.NotNull(p.Position.RealizedPnl); Assert.Equal(SettlementHold.Verified, p.Settlement!.State);
        Assert.NotNull((await c.ViewAsync(default)).EntryBlocked); await c.UnblockAsync(default); Assert.Null((await c.ViewAsync(default)).EntryBlocked);
    }
}
