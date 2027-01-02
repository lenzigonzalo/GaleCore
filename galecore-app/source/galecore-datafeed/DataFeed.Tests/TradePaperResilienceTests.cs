using DataFeed.Application.App.Trade;
using Xunit;

namespace DataFeed.Tests;

/// <summary>Resiliencia del circuito paper: parciales, concurrencia, cortes, proveedores caídos, operaciones externas y recuperación.</summary>
public sealed partial class TradePaperAccountTests
{
    private static readonly List<StructureLeg> Legs = new() { new("SELL", "P", 700), new("BUY", "P", 695) };
    private static Task Prepare(PaperCycle c) => c.PrepareAsync("put_credit_spread", "2027-01-29", Legs, Thesis, default);
    private static async Task<PaperBook> BookOf(PaperCycle c) => (await c.ViewAsync(default)).Book;
    private static async Task CloseNow(PaperCycle c) => await c.CloseNowAsync((await BookOf(c)).Open?.Position.PositionId ?? "ninguna", default);
    private static async Task Discard(PaperCycle c) => await c.DiscardAsync((await BookOf(c)).Ticket?.Id ?? "ninguna", default);

    [Fact]
    public async Task Descartar_y_cerrar_solo_tocan_lo_que_el_trader_tenia_a_la_vista()
    {
        var (c, broker, _, _) = Live(OpenBook); broker.Account = new(true, null, Held); var position = (await BookOf(c)).Open!.Position.PositionId;
        await Assert.ThrowsAsync<PracticeException>(() => c.CloseNowAsync("otra", default)); Assert.Null((await BookOf(c)).Ticket);
        await c.CloseNowAsync(position, default); var old = (await BookOf(c)).Ticket!.Id; await c.CloseNowAsync(position, default); var now = (await BookOf(c)).Ticket!.Id;
        Assert.NotEqual(old, now); await Assert.ThrowsAsync<PracticeException>(() => c.DiscardAsync(old, default)); Assert.Equal(now, (await BookOf(c)).Ticket!.Id);
        await c.DiscardAsync(now, default); Assert.Null((await BookOf(c)).Ticket); await c.DiscardAsync(now, default); Assert.Equal(0, broker.Submitted);
    }

    [Fact]
    public async Task El_mandato_de_quien_confirma_frena_el_envio()
    {
        var (c, broker, market, _) = Live(Flat); market.Short = 1.50; await Prepare(c); var t = (await BookOf(c)).Ticket!; Assert.True(t.Allowed, string.Join("; ", t.Checks.Where(x => !x.Ok).Select(x => x.Name + " " + x.Detail)));
        var ex = await Assert.ThrowsAsync<PracticeException>(() => c.ConfirmAsync(t.Id, default, (_, _) => new() { new("Mandato: por operación", false, "quedan 0") })); Assert.Contains("Mandato", ex.Message);
        Assert.Equal(0, broker.Submitted); Assert.Null((await BookOf(c)).Ticket);
    }

    [Fact]
    public async Task Sin_cotizacion_de_SPY_se_avisa_no_abre_y_no_se_anota_un_precio_viejo()
    {
        var (c, _, market, _) = Live(Flat); market.Short = 1.50; market.SpotIsClose = true; await Prepare(c); var t = (await BookOf(c)).Ticket!;
        Assert.False(t.Allowed); Assert.Contains(t.Checks, x => x.Name == "Cotización de SPY" && !x.Ok);
        Dispose(); _cycles.Clear(); (c, var broker, market, _) = Live(OpenBook); broker.Account = new(true, null, Held); market.SpotIsClose = true; await c.RunAsync(false, null, default);
        var open = (await BookOf(c)).Open!; Assert.Null(open.Marks[^1].Spot); Assert.Contains(open.Alerts, a => a.Id == "spy_sin_cotizacion"); Assert.NotNull(open.Position.UnrealizedPnl);
        market.SpotIsClose = false; await c.RunAsync(true, null, default); open = (await BookOf(c)).Open!; Assert.Equal(710, open.Marks[^1].Spot); Assert.Empty(open.Alerts);
    }

    [Fact]
    public async Task La_orden_de_cierre_guarda_el_precio_medio_ademas_del_ejecutable()
    {
        var (c, broker, market, _) = Live(OpenBook); broker.Account = new(true, null, Held); await CloseNow(c); var s = (await BookOf(c)).Ticket!.Structure;
        Assert.Equal(-0.60, s.MidCredit, 4); Assert.True(s.Credit < s.MidCredit);
        market.Short = 0.98; broker.Next = new("working", null, null, null); await c.ConfirmAsync((await BookOf(c)).Ticket!.Id, default);
        var sent = (await BookOf(c)).Pending!.Structure; Assert.Equal(-0.58, sent.MidCredit, 4); Assert.Equal(s.Credit, sent.Credit);
    }

    [Fact]
    public void La_cotizacion_de_SPY_trae_tamanos_y_hora_o_no_existe()
    {
        var q = Newtonsoft.Json.Linq.JObject.Parse("{\"bidPrice\":700.1,\"askPrice\":700.2,\"bidSize\":3,\"askSize\":5,\"bidTime\":1798300000000,\"askTime\":1798300001000}");
        Assert.Equal(new SpotQuote(700.1, 700.2, 3, 5, DateTimeOffset.FromUnixTimeMilliseconds(1798300001000).UtcDateTime), TradeMarket.SpotOf(q));
        q["askPrice"] = 700.0; Assert.Null(TradeMarket.SpotOf(q)); Assert.Null(TradeMarket.SpotOf(null));
    }
    private string Transitions() => File.ReadAllText(Path.Combine(_dir, "paper", "transitions.jsonl"));
    private static async Task<int> Refused(IEnumerable<Task> tasks)
    {
        int n = 0;
        foreach (var t in tasks.ToList()) try { await t; } catch (PracticeException) { n++; }
        return n;
    }
    private static readonly PaperBook Flat = new() { Broker = "ibkr-paper" };

    // ── 1. Una intención, un envío ──

    [Fact]
    public async Task Doble_confirmacion_simultanea_envia_una_vez()
    {
        var (c, broker, market, _) = Live(Flat); market.Short = 1.50; broker.Next = new("working", null, null, null);
        await Prepare(c); var id = (await BookOf(c)).Ticket!.Id;
        Assert.Equal(9, await Refused(Enumerable.Range(0, 10).Select(_ => Task.Run(() => c.ConfirmAsync(id, default)))));
        Assert.Equal(1, broker.Submitted); Assert.Equal(9, c.Events().Count(e => e.Step == "Intervención"));
    }

    [Theory]
    [InlineData("sending")]
    [InlineData("working")]
    [InlineData("unknown")]
    [InlineData("partial")]
    public async Task Reinicio_con_orden_pendiente_consulta_y_nunca_reenvia(string state)
    {
        var (c, broker, _, _) = Live(Flat with { Pending = Order("open") with { State = state } });
        await c.RunAsync(false, null, default); await Assert.ThrowsAsync<PracticeException>(() => Prepare(c));
        Assert.Equal(0, broker.Submitted); Assert.True(c.HasPending);
        broker.Next = new("filled", 1.42, null, null); await c.RunAsync(false, null, default); var b = await BookOf(c);
        Assert.Equal(1.42, b.Open!.Position.EntryCredit); Assert.Null(b.Pending); Assert.Single(b.EntryDates); Assert.Equal(0, broker.Submitted);
    }

    [Fact]
    public async Task Corte_durante_el_envio_no_permite_otra_orden()
    {
        var (c, broker, market, _) = Live(Flat); market.Short = 1.50; broker.Crash = true;
        await Prepare(c); await c.ConfirmAsync((await BookOf(c)).Ticket!.Id, default);
        Assert.Equal("unknown", (await BookOf(c)).Pending!.State); await Assert.ThrowsAsync<PracticeException>(() => Prepare(c));
        Assert.Equal(1, broker.Submitted); Assert.False((await c.ViewAsync(default)).Capabilities.Open.Can);
    }

    // ── Cancelaciones, parciales y cambios de afuera ──

    [Fact]
    public async Task Cancelaciones_simultaneas_y_carrera_con_la_ejecucion()
    {
        var (c, broker, _, _) = Live(Flat with { Pending = Order("open") with { State = "working" } }); broker.Next = new("filled", 1.42, null, null);
        Assert.Equal(4, await Refused(Enumerable.Range(0, 5).Select(_ => Task.Run(() => c.CancelPendingAsync(default)))));
        Assert.NotNull((await BookOf(c)).Open);   // se ejecutó antes de cancelarse: vale la ejecución
    }

    [Fact]
    public async Task Parcial_frena_entradas_y_sigue_frenada_despues_de_resolverse()
    {
        var (c, broker, _, clock) = Live(Flat with { Pending = Order("open") }); broker.Next = new("partial", null, null, "una pata ejecutada"); broker.Account = new(true, null, new() { Held[0] });
        await c.RunAsync(false, null, default); var b = await BookOf(c); Assert.Equal(("partial", "parcial"), (b.Pending!.State, b.Blocked!.State)); Assert.Null(b.Open);
        await Assert.ThrowsAsync<PracticeException>(() => c.UnblockAsync(default));
        clock.At = Now.AddMinutes(5); broker.Next = new("cancelled", null, null, "deshecha en TWS"); broker.Account = new(true, null, new());
        await c.ResolvePendingAsync(default); Assert.Equal("parcial", (await BookOf(c)).Blocked!.State); await c.UnblockAsync(default, false); Assert.True((await c.ViewAsync(default)).Capabilities.Open.Can);
    }

    [Fact]
    public async Task Limite_cambiado_afuera_se_registra_y_frena()
    {
        var (c, broker, _, _) = Live(Flat with { Pending = Order("open") }); broker.Next = new OrderResult("working", null, null, null) { Altered = "el límite cambió de 1.42 a 1.10" };
        await c.RunAsync(false, null, default); var b = await BookOf(c); Assert.Equal("orden_alterada", b.Blocked!.State); Assert.Contains("1.10", b.Blocked.Detail);
    }

    [Fact]
    public async Task Sale_con_el_limite_confirmado_aunque_el_mercado_mejore_y_no_sale_si_empeora()
    {
        var (c, broker, market, _) = Live(Flat); market.Short = 1.50; broker.Next = new("working", null, null, null); await Prepare(c); var t = (await BookOf(c)).Ticket!;
        market.Short = 1.30; await Assert.ThrowsAsync<PracticeException>(() => c.ConfirmAsync(t.Id, default)); Assert.Equal(0, broker.Submitted);
        market.Short = 1.50; await Prepare(c); t = (await BookOf(c)).Ticket!; market.Short = 1.70; await c.ConfirmAsync(t.Id, default);
        Assert.Equal((1, t.Structure.Credit), (broker.Submitted, broker.Limit)); Assert.Equal(t.Structure.Credit, (await BookOf(c)).Pending!.Structure.Credit);
    }

    [Fact]
    public async Task Cerrar_a_mano_muestra_el_limite_antes_de_enviar()
    {
        var (c, broker, _, _) = Live(OpenBook); broker.Account = new(true, null, Held); await CloseNow(c);
        Assert.Equal(0, broker.Submitted); Assert.Equal("close", (await BookOf(c)).Ticket!.Kind);
    }

    [Fact]
    public async Task Cerrada_en_tws_despues_de_prepararla_no_envia_otra()
    {
        var (c, broker, _, _) = Live(OpenBook); broker.Account = new(true, null, Held); await CloseNow(c); var id = (await BookOf(c)).Ticket!.Id;
        broker.Account = new(true, null, new()); await Assert.ThrowsAsync<PracticeException>(() => c.ConfirmAsync(id, default)); Assert.Equal(0, broker.Submitted);
        var v = await c.ViewAsync(default); Assert.Equal("cerrada_afuera", v.Account.State); Assert.False(v.Capabilities.Close.Can); Assert.False(v.Capabilities.Open.Can);
    }

    // ── Dos usuarios ──

    [Fact]
    public async Task Dos_usuarios_uno_reemplaza_la_orden_del_otro_y_queda_registrado()
    {
        var (c, broker, market, _) = Live(Flat); market.Short = 1.50; broker.Next = new("working", null, null, null);
        async Task As(string who, Func<Task> act) { PaperCycle.Actor = who; await act(); }
        await As("ana", () => Prepare(c)); var a = (await BookOf(c)).Ticket!.Id; await As("beto", () => Prepare(c)); var b = (await BookOf(c)).Ticket!.Id;
        await Assert.ThrowsAsync<PracticeException>(() => As("ana", () => c.ConfirmAsync(a, default))); Assert.Equal(0, broker.Submitted);
        await As("beto", () => c.ConfirmAsync(b, default)); Assert.Equal(1, broker.Submitted);
        Assert.Contains(c.Events(), e => e.Actor == "ana" && e.Step == "Intervención"); Assert.Contains(c.Events(), e => e.Actor == "beto" && e.Title == "Enviando la orden"); Assert.Contains(c.Events(), e => e.Title.StartsWith("Reemplaza"));
        Assert.Contains("\"actor\":\"beto\"", Transitions());
    }

    // ── Proveedores caídos por separado ──

    [Fact]
    public async Task Sin_precios_se_monitorea_y_se_cancela_pero_no_se_valua_ni_cierra()
    {
        var (c, broker, market, _) = Live(OpenBook); broker.Account = new(true, null, Held); market.Down = true;
        await c.RunAsync(false, null, default); await c.RunAsync(false, null, default); var v = await c.ViewAsync(default);
        Assert.Equal("igual", v.Book.AccountState); Assert.True(v.Capabilities.Monitor.Can); Assert.False(v.Capabilities.Value.Can); Assert.False(v.Capabilities.Close.Can); Assert.False(v.OpenState!.CanClose); Assert.Single(c.Events(), e => e.Title == "Sin precios para valuar");
        await Assert.ThrowsAsync<InvalidOperationException>(() => CloseNow(c)); Assert.Equal(0, broker.Submitted);
        market.Down = false; await c.RunAsync(false, null, default); v = await c.ViewAsync(default); Assert.True(v.Capabilities.Value.Can && v.Capabilities.Close.Can);
    }

    [Fact]
    public async Task Sin_ibkr_se_valua_pero_no_se_monitorea_abre_cierra_ni_cancela()
    {
        var (c, broker, _, _) = Live(OpenBook); broker.Up = false; broker.Account = new(false, "sin conexión", new());
        await c.RunAsync(false, null, default); var k = (await c.ViewAsync(default)).Capabilities;
        Assert.Equal((true, false, false, false, false), (k.Value.Can, k.Monitor.Can, k.Open.Can, k.Close.Can, k.Cancel.Can)); Assert.All(new[] { k.Monitor, k.Open, k.Close, k.Cancel }, x => Assert.NotNull(x.Why));
        broker.Up = true; broker.Account = new(true, null, Held); k = (await c.ViewAsync(default)).Capabilities; Assert.True(k.Monitor.Can && k.Close.Can);
    }

    [Fact]
    public async Task Cancelar_no_depende_de_los_precios()
    {
        var (c, broker, market, _) = Live(Flat with { Pending = Order("open") with { State = "working" } }); market.Down = true;
        Assert.True((await c.ViewAsync(default)).Capabilities.Cancel.Can); broker.Next = new("cancelled", null, null, null); await c.CancelPendingAsync(default); Assert.False(c.HasPending);
    }

    // ── Recuperación del estado y registro ──

    [Fact]
    public async Task Libro_ilegible_no_arranca_de_cero()
    {
        var (c, broker, _, _) = Live(OpenBook); broker.Account = new(true, null, Held); await c.RunAsync(false, null, default); c.Dispose();
        var file = Path.Combine(_dir, "paper", "book.json"); File.WriteAllText(file, File.ReadAllText(file)[..40]);
        var again = Cycle(broker).Cycle; await Assert.ThrowsAsync<PracticeException>(() => again.ViewAsync(default)); await Assert.ThrowsAsync<PracticeException>(() => again.SwitchAsync(true, null, default));
        again.Dispose(); File.Copy(file + ".bak", file, true); Assert.True(Cycle(broker).Cycle.HasWork);
    }

    [Fact]
    public async Task Libro_borrado_con_posicion_en_ibkr_frena_en_vez_de_abrir_otra()
    {
        var (c, broker, market, _) = Live(Flat); market.Short = 1.50; broker.Account = new(true, null, Held); await Prepare(c);
        var b = await BookOf(c); Assert.Equal("distinta", b.Blocked!.State); Assert.False(b.Ticket!.Allowed); await Assert.ThrowsAsync<PracticeException>(() => c.ConfirmAsync(b.Ticket.Id, default)); Assert.Equal(0, broker.Submitted);
    }

    [Fact]
    public async Task Sin_poder_registrar_no_envia()
    {
        var (c, broker, market, _) = Live(Flat); market.Short = 1.50; await Prepare(c); var id = (await BookOf(c)).Ticket!.Id;
        File.Delete(Path.Combine(_dir, "paper", "transitions.jsonl")); Directory.CreateDirectory(Path.Combine(_dir, "paper", "transitions.jsonl"));
        await Assert.ThrowsAnyAsync<Exception>(() => c.ConfirmAsync(id, default)); Assert.Equal(0, broker.Submitted); Assert.False(c.HasPending);
    }

    [Fact]
    public async Task Circuito_completo_deja_cada_transicion_registrada()
    {
        var (c, broker, market, clock) = Live(Flat); market.Short = 1.50; broker.Next = new("working", null, null, null);
        await Prepare(c); await c.ConfirmAsync((await BookOf(c)).Ticket!.Id, default);
        broker.Next = new("filled", 1.08, null, null); await c.RunAsync(false, null, default); broker.Account = new(true, null, Held);
        clock.At = Now.AddMinutes(30); await CloseNow(c); broker.Next = new("filled", -1.12, null, null); await c.ConfirmAsync((await BookOf(c)).Ticket!.Id, default);
        var lines = Transitions(); foreach (var step in new[] { "preparada: — → open", "sending", "working", "posición: — → ", "preparada: — → close", "orden: — → close", "cerrada: " }) Assert.Contains(step, System.Text.RegularExpressions.Regex.Unescape(lines));
        var b = await BookOf(c); Assert.Equal((2, 1), (broker.Submitted, b.Closed.Count)); Assert.Null(b.Open); Assert.Null(b.Pending); Assert.Null(b.Ticket);
    }

    // ── Revisión interna del 24/12 ──

    private static readonly DateTime AfterExpiry = new(2027, 2, 1, 15, 30, 0, DateTimeKind.Utc);

    private List<PaperEvidence> Results() => File.ReadAllLines(Path.Combine(_dir, "paper", "evidence.jsonl")).Select(l => System.Text.Json.JsonSerializer.Deserialize<PaperEvidence>(l, TradeFiles.Json)!).Where(r => r.Moment == "resultado").ToList();

    [Fact]
    public async Task Vencida_en_ibkr_nunca_recibe_un_resultado_deducido()
    {
        var (c, broker, market, clock) = Live(OpenBook, new DateTime(2027, 1, 29, 20, 55, 0, DateTimeKind.Utc)); market.Closes["2027-01-29"] = 710; broker.Account = new(true, null, Held);
        await c.RunAsync(false, null, default);
        clock.At = AfterExpiry; broker.Account = new(true, null, new()); await c.RunAsync(false, null, default); var v = await c.ViewAsync(default); Assert.Null(v.Book.Closed.Single().Position.RealizedPnl); Assert.NotNull(v.EntryBlocked); Assert.Contains(v.Events, e => e.Detail?.Contains("teórico") == true);
        var r = Results().Single(); Assert.Equal(("EXPIRATION", "sin_resultado", null, null, false), (r.Reason, r.Outcome!.Origin, r.Outcome.ExitDebit, r.Pnl, r.Signals!.Executed)); Assert.Null(r.Signals.ConditionMet);
    }

    [Fact]
    public async Task Cerrada_en_tws_y_olvidada_no_recibe_un_resultado_teorico_al_vencer()
    {
        var (c, broker, market, clock) = Live(OpenBook, new DateTime(2027, 1, 28, 15, 30, 0, DateTimeKind.Utc)); market.Closes["2027-01-29"] = 710; broker.Account = new(true, null, Held); await c.RunAsync(false, null, default);
        broker.Account = new(true, null, new()); await c.RunAsync(false, null, default);
        clock.At = AfterExpiry; await c.RunAsync(false, null, default); var v = await c.ViewAsync(default); Assert.Null(v.Book.Closed.Single().Position.RealizedPnl); Assert.NotNull(v.EntryBlocked);
    }

    [Fact]
    public async Task Asignacion_con_perdida_mayor_se_carga_en_dolares_con_motivo_y_una_vez()
    {
        var (c, broker, _, _) = Live(OpenBook); broker.Account = new(true, null, new()); await c.ClosedOutsideAsync(null, default); var id = (await BookOf(c)).Closed.Single().Position.PositionId;
        foreach (var (d, usd, note) in new (double?, double?, string?)[] { (6.10, null, null), (null, -473.2, "corto"), (null, null, "asignada y vendida en TWS"), (1, -473.2, "asignada y vendida en TWS"), (null, double.NaN, "asignada y vendida en TWS") })
            await Assert.ThrowsAsync<PracticeException>(() => c.PriceCloseAsync(id, d, default, usd, note));
        await Assert.ThrowsAsync<PracticeException>(() => c.PriceCloseAsync(id, null, default, -473.2, "asignada y vendida en TWS")); await c.PriceCloseAsync(id, null, default, -473.2, "asignada y vendida en TWS", true); var v = await c.ViewAsync(default);
        Assert.Equal(-473.2, v.Realized); Assert.Null(v.EntryBlocked); Assert.NotNull(v.Book.Closed.Single().ResultNote); Assert.Contains("resultado -473", Transitions().Replace(",", "."));
        await Assert.ThrowsAsync<PracticeException>(() => c.PriceCloseAsync(id, null, default, 10, "otro resultado distinto"));
    }

    [Fact]
    public async Task Orden_que_no_se_puede_comprobar_frena_hasta_revisarla()
    {
        var (c, broker, _, _) = Live(Flat with { Pending = Order("open") }); broker.Next = new OrderResult("cancelled", null, null, "sin datos") { Doubt = "es de una rueda anterior" };
        await c.RunAsync(false, null, default); var v = await c.ViewAsync(default); Assert.Null(v.Book.Pending); Assert.Equal("sin_comprobar", v.Book.Blocked!.State); Assert.False(v.Capabilities.Open.Can);
        await Assert.ThrowsAsync<PracticeException>(() => c.SwitchAsync(false, SimulatedBroker.Id, default)); await Assert.ThrowsAsync<PracticeException>(() => c.UnblockAsync(default)); await Assert.ThrowsAsync<PracticeException>(() => c.UnblockAsync(default, true, null, "la cerré ayer en TWS"));
        await c.UnblockAsync(default, true, -120, "la cerré ayer en TWS"); v = await c.ViewAsync(default); Assert.Equal(-120, v.Realized); Assert.Single(v.Book.EntryDates); var row = Results().Single(); Assert.Equal(("usd_trader", -120d), (row.Outcome!.Origin, row.Pnl!.Value)); Assert.False(v.Book.Blocked != null);
    }

    [Theory]
    [InlineData("working")]
    [InlineData("unknown")]
    public async Task A_los_diez_minutos_pide_cancelar_y_lo_anota_una_vez(string state)
    {
        var (c, broker, _, clock) = Live(Flat with { Pending = Order("open") }); broker.Next = new(state, null, null, null);
        await c.RunAsync(false, null, default); Assert.Equal(0, broker.Cancels);
        clock.At = Now.AddMinutes(11); await c.RunAsync(false, null, default); await c.RunAsync(false, null, default);
        Assert.Equal(2, broker.Cancels); Assert.Single(c.Events(), e => e.Title.StartsWith("Se pide cancelarla") && e.Actor == "ciclo");
    }

    [Fact]
    public async Task Sin_precios_no_ofrece_abrir_y_se_recupera_solo()
    {
        var (c, _, market, clock) = Live(Flat); market.Down = true; await Assert.ThrowsAsync<InvalidOperationException>(() => Prepare(c));
        Assert.False((await c.ViewAsync(default)).Capabilities.Open.Can); clock.At = Now.AddMinutes(3); Assert.True((await c.ViewAsync(default)).Capabilities.Open.Can);
        var part = PaperAccount.Capabilities(new() { Pending = Order("open") with { State = "partial" } }, new("x", "x", true, ""), new("en_curso", "", Now), null, null, "abierto", null); Assert.False(part.Cancel.Can);
    }

    [Fact]
    public async Task Si_falla_el_guardado_la_transicion_repetida_lleva_el_mismo_numero()
    {
        var (c, broker, market, _) = Live(Flat); market.Short = 1.50; await Prepare(c); long seq = (await BookOf(c)).Seq; var tmp = Path.Combine(_dir, "paper", "book.json.tmp");
        Directory.CreateDirectory(tmp); await Assert.ThrowsAnyAsync<Exception>(() => Discard(c)); Assert.NotNull((await BookOf(c)).Ticket); Directory.Delete(tmp); await Discard(c);
        Assert.Equal(seq + 1, (await BookOf(c)).Seq); Assert.Equal(2, System.Text.RegularExpressions.Regex.Matches(Transitions(), $"\"seq\":{seq + 1},").Count);
    }

    [Fact]
    public async Task Renglon_cortado_o_registro_lleno_no_impiden_operar()
    {
        var (c, broker, _, _) = Live(OpenBook); broker.Account = new(true, null, Held); await c.RunAsync(false, null, default); var file = Path.Combine(_dir, "paper", "journal.jsonl");
        File.AppendAllText(file, "{\"at\":\"2026\n"); Assert.Contains((await c.ViewAsync(default)).Events, e => e.Outcome == "error" && e.Step == "Bitácora");
        File.WriteAllText(file, new string(' ', 20_200_000) + "\n"); await CloseNow(c); Assert.Equal("close", (await BookOf(c)).Ticket!.Kind); Assert.Single(Directory.GetFiles(Path.Combine(_dir, "paper"), "journal-*.jsonl"));
    }

    [Fact]
    public async Task La_segunda_api_no_despierta_de_noche_y_el_proceso_queda_a_la_vista()
    {
        var night = new DateTime(2026, 12, 24, 2, 0, 0, DateTimeKind.Utc); var (first, broker, _, clock) = Live(OpenBook, night); Assert.True(first.HasWork);
        var second = Cycle(broker, null, null, clock).Cycle; Assert.Equal(new DateTime(2026, 12, 24, 14, 30, 0, DateTimeKind.Utc), second.NextWake(night)); Assert.Equal(second.NextWake(night), first.NextWake(night));
        var p = (await first.ViewAsync(default)).Process; Assert.False(p.Enabled); Assert.NotNull(p.NextWakeAt); Assert.True(p.RecordsBytes > 0);
    }

    [Fact]
    public async Task Mirar_la_pantalla_no_traba_la_escritura()
    {
        var (c, broker, _, _) = Live(OpenBook); broker.Account = new(true, null, Held); await c.RunAsync(false, null, default); using var stop = new CancellationTokenSource();
        var watch = Enumerable.Range(0, 3).Select(_ => Task.Run(async () => { while (!stop.IsCancellationRequested) await c.ViewAsync(default); })).ToList();
        for (int i = 0; i < 60; i++) { await CloseNow(c); await Discard(c); }
        stop.Cancel(); await Task.WhenAll(watch); Assert.Null((await BookOf(c)).Ticket);
        using var other = new FileStream(Path.Combine(_dir, "paper", "journal.jsonl"), FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete); await CloseNow(c);
    }

    [Fact]
    public void Medir_la_carpeta_no_cuenta_los_de_paso_ni_falla_si_uno_desaparece()
    {
        Directory.CreateDirectory(_dir); FileInfo F(string name, string? text) { var f = Path.Combine(_dir, name); if (text != null) File.WriteAllText(f, text); return new(f); }
        Assert.Equal(3, PaperCycle.Size(new[] { F("medido.json", "abc"), F("medido.json.tmp", "abcdef"), F("ya-no-esta.json", null) }));
    }

    /// <summary>Una carpeta en el lugar del archivo impide escribirlo en Windows y en Linux; un archivo abierto, sólo en Windows.</summary>
    [Theory, InlineData("journal.jsonl"), InlineData("transitions.jsonl"), InlineData("book.json.tmp")]
    public async Task Si_no_se_puede_anotar_el_envio_no_queda_una_orden_en_curso(string blocked)
    {
        var (c, broker, _, _) = Live(OpenBook); broker.Account = new(true, null, Held); await CloseNow(c); var id = (await BookOf(c)).Ticket!.Id;
        var file = Path.Combine(_dir, "paper", blocked); if (File.Exists(file)) File.Move(file, file + ".aparte"); Directory.CreateDirectory(file);
        var ex = await Record.ExceptionAsync(() => c.ConfirmAsync(id, default)); Assert.True(ex is IOException or UnauthorizedAccessException, ex?.ToString() ?? "no falló");
        Assert.Equal(0, broker.Submitted); Assert.False(c.HasPending); Assert.Null(System.Text.Json.JsonSerializer.Deserialize<PaperBook>(File.ReadAllText(Path.Combine(_dir, "paper", "book.json")), TradeFiles.Json)!.Pending);
    }

    [Fact]
    public async Task Vencimiento_inexistente_no_se_informa_como_falta_de_precios_y_el_proceso_se_mide()
    {
        var (c, broker, market, _) = Live(OpenBook); broker.Account = new(true, null, Held); await c.RunAsync(false, null, default); market.Missing = true;
        await Assert.ThrowsAsync<NoExpirationException>(() => CloseNow(c)); Assert.True((await c.ViewAsync(default)).Capabilities.Close.Can);
        var p = await c.ProcessAsync(default); Assert.Equal((1, 0), (p.Runs, p.Failures)); Assert.NotNull(p.LastOkAt); Assert.NotNull(p.LastDurationMs); Assert.True(p.Bridge!.Ready);
    }

    // ── Revisión de Codex del 24/12 ──

    [Fact]
    public async Task Entrada_estimada_se_sigue_pero_no_da_un_resultado_definitivo_hasta_confirmarla()
    {
        async Task<(PaperCycle, FakeBroker)> Opened()
        {
            var (c, broker, _, clock) = Live(Flat with { Pending = Order("open") }); broker.Next = new OrderResult("filled", 1.434, null, "estimado") { Estimated = true }; await c.RunAsync(false, null, default);
            clock.At = Now.AddMinutes(5); broker.Account = new(true, null, Held); await c.RunAsync(false, null, default); return (c, broker);
        }
        var (c, broker) = await Opened(); var o = (await BookOf(c)).Open!; Assert.NotNull(o.EstimatedEntry); Assert.NotNull(o.Position.LastValuedAt);
        foreach (var bad in new[] { 1.60, 1.20, double.NaN }) await Assert.ThrowsAsync<PracticeException>(() => c.EntryPriceAsync(bad, default));
        await c.EntryPriceAsync(1.42, default); var n = (await BookOf(c)).Open!; Assert.Equal((1.42, o.Position.PositionId, 363.2), (n.Position.EntryCredit, n.Position.PositionId, Math.Round(n.Position.MaxRisk, 2))); Assert.Null(n.EstimatedEntry); Assert.Contains("entrada: ", Transitions());
        await Assert.ThrowsAsync<PracticeException>(() => c.EntryPriceAsync(1.41, default));

        Dispose(); _cycles.Clear(); (c, broker) = await Opened(); broker.Next = new("filled", -0.62, null, null); await CloseNow(c); await c.ConfirmAsync((await BookOf(c)).Ticket!.Id, default);
        var v = await c.ViewAsync(default); var id = v.Book.Closed.Single().Position.PositionId; Assert.Null(v.Book.Closed.Single().Position.RealizedPnl); Assert.NotNull(v.EntryBlocked);
        await Assert.ThrowsAsync<PracticeException>(() => c.PriceCloseAsync(id, 0.62, default)); await c.PriceCloseAsync(id, null, default, 74.8, "resultado que muestra TWS"); Assert.Equal(74.8, (await c.ViewAsync(default)).Realized);
    }

    [Fact]
    public async Task Una_api_que_solo_miraba_toma_la_posta_si_la_duena_abre_y_se_cae()
    {
        var (first, broker, market, clock) = Live(Flat); market.Short = 1.50; Assert.False(first.HasWork); var second = Cycle(broker, null, market, clock).Cycle;
        Assert.Null(first.NextWake(Now)); Assert.Null(second.NextWake(Now)); Assert.False(await second.Changed.WaitAsync(300));   // libro vacío y apagado: ningún reloj
        broker.Next = new("filled", 1.08, null, null); await Prepare(first); await first.ConfirmAsync((await BookOf(first)).Ticket!.Id, default); first.Dispose();
        Assert.True(await second.Changed.WaitAsync(5000));   // lo despierta el cambio del libro
        clock.At = Now.AddMinutes(5); broker.Account = new(true, null, Held); Assert.True(second.NextWake(Now) <= clock.At); await second.RunAsync(false, null, default);
        Assert.True(second.HasWork); Assert.NotNull((await BookOf(second)).Open!.Position.LastValuedAt); Assert.Equal(1, broker.Submitted);
    }

    [Theory]
    [InlineData("open")]
    [InlineData("close")]
    public async Task Con_una_orden_en_curso_no_se_confirma_otra_aunque_haya_una_preparada(string kind)
    {
        var ticket = new PaperTicket("t1", kind, Now, Now.AddMinutes(3), Spread, Thesis, new(), "ibkr-paper", null, new());
        var (c, broker, _, _) = Live((kind == "close" ? OpenBook : Flat) with { Pending = Order("open"), Ticket = ticket }); broker.Account = new(true, null, kind == "close" ? Held : new());
        var ex = await Assert.ThrowsAsync<PracticeException>(() => c.ConfirmAsync("t1", default)); Assert.Contains("orden en curso", ex.Message); Assert.Equal(0, broker.Submitted);
    }

    // ── Tercera pasada del reviewer ──

    [Fact]
    public async Task Leer_el_libro_desde_otra_api_no_hace_fallar_el_guardado()
    {
        var files = Cycle(new FakeBroker()).Files; var file = Path.Combine(files.Folder("paper")!, "book.json"); files.Write(file, Flat); using var stop = new CancellationTokenSource();
        var reader = Task.Run(() => { while (!stop.IsCancellationRequested) { using var f = new FileStream(file, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete); Thread.Sleep(2); f.Dispose(); Thread.Sleep(1); } });
        for (int i = 1; i <= 100; i++) files.Write(file, Flat with { Seq = i });
        stop.Cancel(); try { await reader; } catch (Exception ex) when (ex is IOException or UnauthorizedAccessException) { }
        Assert.Equal(100, files.Read<PaperBook>(file)!.Seq);
    }

    [Fact]
    public async Task Una_orden_que_ya_esta_en_el_libro_no_se_anota_dos_veces()
    {
        var order = Order("open"); var closed = Position(Now.AddDays(-1)) with { OrderRef = order.Ref };
        var (c, _, _, _) = Live(Flat with { Closed = new() { closed }, Blocked = new EntryBlock("parcial", "se ejecutó una parte", Now) { Order = order } });
        var ex = await Assert.ThrowsAsync<PracticeException>(() => c.UnblockAsync(default, true, -120, "la cerré ayer en TWS")); Assert.Contains("ya está en el libro", ex.Message);
        Assert.Single((await BookOf(c)).Closed); await c.UnblockAsync(default, false); Assert.Null((await BookOf(c)).Blocked);
    }

    [Fact]
    public async Task Plataforma_solo_cuenta_como_buena_una_corrida_que_hizo_su_trabajo()
    {
        var (c, broker, market, clock) = Live(OpenBook); broker.Account = new(true, null, Held); market.Down = true; await c.RunAsync(false, null, default);
        var p = await c.ProcessAsync(default); Assert.Equal(1, p.Runs); Assert.Null(p.LastOkAt);
        market.Down = false; await c.RunAsync(false, null, default); Assert.NotNull((await c.ProcessAsync(default)).LastOkAt);
        var second = Cycle(broker, null, market, clock).Cycle; await second.RunAsync(false, null, default); p = await second.ProcessAsync(default); Assert.Equal(0, p.Runs); Assert.Null(p.LastOkAt);
    }
}
