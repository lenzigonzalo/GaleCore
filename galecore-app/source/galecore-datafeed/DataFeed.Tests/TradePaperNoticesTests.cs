using DataFeed.Application.App.Runtime.Contracts;
using DataFeed.Application.App.Trade;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.Logging.Abstractions;
using Xunit;

namespace DataFeed.Tests;

/// <summary>Avisos de Trade (WS-0157, A9): reloj, canal y vigilante de mentira. Nada sale de la PC.</summary>
public sealed partial class TradePaperAccountTests
{
    /// <summary>Un canal que se cae, se corta a mitad de envío o contesta que no. <c>Phone</c> es lo que llegó al teléfono.</summary>
    private sealed class FakeChannel(Clock clock, bool idempotent = true) : INoticeChannel
    {
        public string Name => "falso";
        public bool Down, Refuse; public CancellationTokenSource? PowerCut; public int Tries;
        public List<(DateTime At, NoticeMessage M)> Phone = new();
        public Task<NoticeReceipt> SendAsync(NoticeMessage m, CancellationToken ct)
        {
            Tries++;
            if (Refuse) return Task.FromResult(new NoticeReceipt(false, null, "token inválido"));
            if (Down) throw new HttpRequestException("https://canal.example/clave-secreta");
            if (!idempotent || Phone.All(p => p.M.Id != m.Id)) Phone.Add((clock.At, m));
            PowerCut?.Cancel(); ct.ThrowIfCancellationRequested();   // se apagó con el mensaje ya aceptado
            return Task.FromResult(new NoticeReceipt(true, "r" + Tries, null));
        }
    }

    /// <summary>El vigilante de afuera: espera una señal cada 5 minutos en horario de bolsa y avisa si pasan 10 más.</summary>
    private sealed class Watchdog(Clock clock) : ILifeSignal
    {
        public List<(DateTime At, string What)> Alerts = new(); public List<LifeSign> Signs = new(); private DateTime? _last; private bool _paused = true, _down;
        public Task SendAsync(LifeSign s, CancellationToken ct)
        {
            Signs.Add(s); _paused = s.State == "pausa"; _last = clock.At;
            if (s.State == "falla") Down("falla: " + s.Problem); else if (_down) { _down = false; Alerts.Add((clock.At, "volvió")); }
            return Task.CompletedTask;
        }
        public void Look()
        {
            if (_paused || _last is not { } last || TradeMarket.Phase(clock.At) != "abierto") return;
            var from = TradeMarket.Utc(TradeMarket.TodayNy(clock.At), new(9, 30, 0));
            if (clock.At - (last > from ? last : from) > TimeSpan.FromMinutes(15)) Down("sin señal");
        }
        private void Down(string why) { if (!_down) { _down = true; Alerts.Add((clock.At, why)); } }
    }

    private PaperNotices Notices(PaperCycle cycle, TradeFiles files, Clock clock, INoticeChannel? channel, ILifeSignal? signal = null, bool detail = false) => new(cycle, files,
        new ConfigurationBuilder().AddInMemoryCollection(new Dictionary<string, string?> { ["Trade:Notices:Link"] = "http://localhost:3129/trade", ["Trade:Notices:Detail"] = detail.ToString() }).Build(),
        NullLogger<PaperNotices>.Instance, channel == null ? Array.Empty<INoticeChannel>() : new[] { channel }, signal == null ? Array.Empty<ILifeSignal>() : new[] { signal }, clock);

    private static PaperTicket CloseTicket(DateTime at, string reason = "STOP_LOSS") => new(Guid.NewGuid().ToString("N"), "close", at, at.AddMinutes(20), Spread with { Credit = -2.85 }, Thesis, new(), "ibkr-paper", reason, new());
    private static PaperBook Watched(DateTime at, PaperTicket? ticket = null) => new()
    {
        Broker = "ibkr-paper", AccountState = "igual", LastRunAt = at, Ticket = ticket,
        Open = Position(at.AddDays(-1)) with { Position = TradeStructures.Open(Spread, at.AddDays(-1), "t") with { PositionId = "p1", LastValuedAt = at, LastSpreadValue = 1.30, CurrentDte = 37 } },
    };
    /// <summary>Cambia el libro como lo haría el ciclo, sin correrlo.</summary>
    private (PaperNotices N, FakeChannel Phone, Clock Clock, Action<PaperBook> Put, PaperCycle Cycle, TradeFiles Files) Desk(PaperBook book, DateTime? at = null, ILifeSignal? signal = null, bool idempotent = true, bool detail = false)
    {
        var clock = new Clock(at ?? Now); var (cycle, files) = Cycle(new FakeBroker(), book, new FakeMarket(clock), clock); var phone = new FakeChannel(clock, idempotent);
        void Put(PaperBook b) => typeof(PaperCycle).GetField("_book", System.Reflection.BindingFlags.NonPublic | System.Reflection.BindingFlags.Instance)!.SetValue(cycle, b);
        _ = cycle.Owned; return (Notices(cycle, files, clock, phone, signal, detail), phone, clock, Put, cycle, files);
    }
    private static async Task<DateTime?> Step(PaperNotices n) => await n.StepAsync(CancellationToken.None);

    [Fact]
    public async Task Sin_nada_que_atender_calla_y_no_despierta()
    {
        var d = Desk(new()); Assert.Null(await Step(d.N)); Assert.Empty(d.Phone.Phone); Assert.False(File.Exists(Path.Combine(_dir, "paper", "notices.json")));
        d.Put(Watched(Now)); Assert.Equal(Now.AddMinutes(5), await Step(d.N)); Assert.Empty(d.Phone.Phone);
        var off = Notices(d.Cycle, d.Files, d.Clock, null); d.Put(Watched(Now, CloseTicket(Now)));
        Assert.Null(await Step(off)); Assert.False(off.View().Enabled); Assert.Empty(off.View().Book.Notices);   // sin canal, apagado
    }

    [Fact]
    public async Task El_stop_avisa_una_vez_insiste_a_la_hora_y_calla_al_verlo()
    {
        var d = Desk(Watched(Now, CloseTicket(Now))); await Step(d.N);
        var first = Assert.Single(d.Phone.Phone).M; Assert.Equal("urgente", first.Priority); Assert.False(first.MayRepeat);
        Assert.Equal("GaleCore Paper, 12:30\nLa posición llegó a la pérdida límite. Hay un cierre preparado hasta las 12:50: no sale sin tu confirmación.\nhttp://localhost:3129/trade", first.Text);
        for (int m = 5; m < 60; m += 5) { d.Clock.At = Now.AddMinutes(m); d.Put(Watched(d.Clock.At, CloseTicket(d.Clock.At))); await Step(d.N); }
        Assert.Single(d.Phone.Phone);   // el ciclo prepara otro cierre cada vez que vence: no son avisos nuevos
        d.Clock.At = Now.AddMinutes(60); d.Put(Watched(d.Clock.At, CloseTicket(d.Clock.At))); await Step(d.N); Assert.Equal(2, d.Phone.Phone.Count);
        await d.N.SeenAsync(d.N.View().Book.Notices[^1].Id, CancellationToken.None);
        d.Clock.At = Now.AddMinutes(130); d.Put(Watched(d.Clock.At, CloseTicket(d.Clock.At))); await Step(d.N); Assert.Equal(2, d.Phone.Phone.Count);
        var n = d.N.View().Book.Notices[0]; Assert.Equal(("entregado", Now, Now), (n.State, n.At, n.DeliveredAt)); Assert.NotNull(n.SeenAt);
    }

    [Fact]
    public async Task Canal_caido_espacia_los_intentos_muestra_la_falla_y_al_volver_entrega_lo_vigente()
    {
        var b = Watched(Now) with { Blocked = new("distinta", "falta una pata", Now) }; var d = Desk(b); d.Phone.Down = true;
        var tries = new List<int>(); int before = 0;
        for (int m = 0; m <= 120; m++) { d.Clock.At = Now.AddMinutes(m); d.Put(b with { LastRunAt = d.Clock.At, Open = Watched(d.Clock.At).Open }); await Step(d.N); if (d.Phone.Tries > before) tries.Add(m); before = d.Phone.Tries; }
        Assert.Equal(new[] { 0, 1, 3, 8, 18, 33, 63, 93 }, tries);
        var v = d.N.View(); Assert.True(v.Failing); Assert.Contains("sin respuesta del canal", v.Book.LastError); Assert.DoesNotContain("clave", v.Book.LastError);
        d.Put(Watched(d.Clock.At, CloseTicket(d.Clock.At)) with { Blocked = b.Blocked }); await Step(d.N); Assert.Equal(before + 1, d.Phone.Tries);   // algo urgente nuevo no espera los 30 minutos
        d.Phone.Down = false; d.Clock.At = d.Clock.At.AddMinutes(31); d.Put(Watched(d.Clock.At, CloseTicket(d.Clock.At)) with { Blocked = b.Blocked }); await Step(d.N);
        Assert.False(d.N.View().Failing); Assert.All(d.N.View().Book.Notices.Where(n => n.Key.StartsWith("freno")), n => Assert.Equal("entregado", n.State));
        Assert.Contains(d.Phone.Phone, p => p.M.MayRepeat && p.M.Text.Contains("(12:30) Las entradas están frenadas"));
    }

    [Fact]
    public async Task Un_rechazo_del_canal_queda_a_la_vista_y_no_se_marca_dudoso()
    {
        var d = Desk(Watched(Now, CloseTicket(Now))); d.Phone.Refuse = true; await Step(d.N);
        var n = Assert.Single(d.N.View().Book.Notices); Assert.Equal(("pendiente", 1, "token inválido", false), (n.State, n.Attempts, n.LastError, n.Doubt));
    }

    [Theory]
    [InlineData(true, 1)]    // el canal reconoce el número: no se duplica
    [InlineData(false, 2)]   // no lo reconoce (Telegram): llega dos veces, y la segunda lo dice
    public async Task Reinicio_a_mitad_de_envio_no_pierde_el_aviso(bool idempotent, int arrives)
    {
        var d = Desk(Watched(Now, CloseTicket(Now)), idempotent: idempotent);
        using (var stop = d.Phone.PowerCut = new()) await Assert.ThrowsAnyAsync<OperationCanceledException>(() => d.N.StepAsync(stop.Token));
        Assert.True(Assert.Single(d.Files.Read<NoticeBook>(Path.Combine(_dir, "paper", "notices.json"))!.Notices).Doubt);
        d.Phone.PowerCut = null; d.Clock.At = Now.AddMinutes(2); var again = Notices(d.Cycle, d.Files, d.Clock, d.Phone); await Step(again); await Step(again);
        Assert.Equal(arrives, d.Phone.Phone.Count); Assert.Single(d.Phone.Phone.Select(p => p.M.Id).Distinct());
        if (arrives == 2) Assert.StartsWith("GaleCore Paper, 12:32 (puede estar repetido)", d.Phone.Phone[1].M.Text);
        var n = Assert.Single(again.View().Book.Notices); Assert.Equal(("entregado", false, 2), (n.State, n.Doubt, n.Attempts));
    }

    [Fact]
    public async Task Lo_vencido_no_sale_como_nuevo_y_se_cuenta_en_un_solo_aviso()
    {
        var d = Desk(Watched(Now, CloseTicket(Now))); d.Phone.Down = true; await Step(d.N);
        for (int m = 5; m <= 55; m += 5) { d.Clock.At = Now.AddMinutes(m); d.Put(Watched(d.Clock.At, m < 40 ? CloseTicket(d.Clock.At) : null)); await Step(d.N); }
        d.Phone.Down = false; d.Clock.At = Now.AddMinutes(90); d.Put(Watched(d.Clock.At)); await Step(d.N); d.Clock.At = Now.AddMinutes(110); d.Put(Watched(d.Clock.At)); await Step(d.N);
        var only = Assert.Single(d.Phone.Phone).M;
        Assert.Contains("vencieron sin confirmar que te llegara. El último, de las ", only.Text); Assert.EndsWith("La posición llegó a la pérdida límite.\nhttp://localhost:3129/trade", only.Text);
        Assert.DoesNotContain("cierre preparado hasta", only.Text); Assert.Contains(d.N.View().Book.Notices, n => n.State == "vencido" && n.DeliveredAt == null);
    }

    [Fact]
    public async Task Lo_que_se_resolvio_o_se_vio_antes_de_salir_no_se_envia()
    {
        var d = Desk(Watched(Now, CloseTicket(Now))); d.Phone.Down = true; await Step(d.N); d.Phone.Down = false;
        d.Clock.At = Now.AddMinutes(2); d.Put(Watched(d.Clock.At)); await Step(d.N);
        Assert.Empty(d.Phone.Phone); Assert.Equal("resuelto", Assert.Single(d.N.View().Book.Notices).State);
    }

    [Fact]
    public async Task Una_rafaga_sale_en_un_mensaje_y_lo_no_urgente_espera_para_juntarse()
    {
        var closed = Enumerable.Range(0, 9).Select(i => Position(Now.AddDays(-3)) with { Position = TradeStructures.Open(Spread, Now.AddDays(-3), "c" + i) with { Status = "CLOSED", ExitAt = Now } }).ToList();
        Assert.Equal(9, closed.Select(c => c.Position.PositionId).Distinct().Count());
        var d = Desk(Watched(Now, CloseTicket(Now)) with { Closed = closed }); await Step(d.N);
        var m = Assert.Single(d.Phone.Phone).M; Assert.Equal("urgente", m.Priority); Assert.Contains("pérdida límite", m.Text.Split('\n')[1]); Assert.Contains("Y 5 más en GaleCore.", m.Text);
        var frozen = Watched(Now) with { Closed = closed, Blocked = new("distinta", "x", Now) };
        d.Clock.At = Now.AddMinutes(4); d.Put(frozen with { LastRunAt = d.Clock.At }); Assert.Equal(Now.AddMinutes(9), await Step(d.N)); Assert.Single(d.Phone.Phone);
        d.Clock.At = Now.AddMinutes(9); d.Put(frozen with { LastRunAt = d.Clock.At }); await Step(d.N); Assert.Single(d.Phone.Phone);
        d.Clock.At = Now.AddMinutes(15); d.Put(Watched(d.Clock.At) with { Closed = closed, Blocked = frozen.Blocked }); await Step(d.N); Assert.Equal(2, d.Phone.Phone.Count);
    }

    [Fact]
    public async Task Revision_detenida_avisa_por_los_dos_caminos()
    {
        var clock = new Clock(Now); var dog = new Watchdog(clock); var d = Desk(Watched(Now), signal: dog);
        void At(int m) { d.Clock.At = clock.At = Now.AddMinutes(m); }
        foreach (int m in new[] { 0, 5, 10 }) { At(m); await Step(d.N); }
        Assert.Empty(d.Phone.Phone); Assert.All(dog.Signs, s => Assert.Equal("vivo", s.State));
        At(15); await Step(d.N);
        Assert.Contains("La revisión de la posición está detenida desde el 23/12 a las 12:30.", Assert.Single(d.Phone.Phone).M.Text); Assert.Equal((clock.At, "falla: revisión detenida"), Assert.Single(dog.Alerts));
    }

    [Fact]
    public async Task Con_el_canal_caido_el_vigilante_se_entera_y_sin_posicion_se_pausa()
    {
        var clock = new Clock(Now); var dog = new Watchdog(clock); var d = Desk(Watched(Now, CloseTicket(Now)), signal: dog); d.Phone.Down = true;
        for (int m = 0; m <= 5; m++) { d.Clock.At = clock.At = Now.AddMinutes(m); await Step(d.N); }
        Assert.Contains(dog.Alerts, a => a.What == "falla: los avisos no salen");
        d.Put(new()); d.Clock.At = clock.At = Now.AddMinutes(8); await Step(d.N); await Step(d.N); Assert.Single(dog.Signs, s => s.State == "pausa");
        clock.At = Now.AddMinutes(90); dog.Look(); Assert.Single(dog.Alerts, a => a.What != "volvió");   // pausado: la PC se puede apagar
    }

    [Fact]
    public async Task Libro_ilegible_avisa_y_no_da_nada_por_resuelto()
    {
        var clock = new Clock(Now); Directory.CreateDirectory(Path.Combine(_dir, "paper")); File.WriteAllText(Path.Combine(_dir, "paper", "book.json"), "{ roto");
        var (cycle, files) = Cycle(new FakeBroker(), null, new FakeMarket(clock), clock); var phone = new FakeChannel(clock); await Step(Notices(cycle, files, clock, phone));
        Assert.Contains("El libro no se puede leer", Assert.Single(phone.Phone).M.Text);
    }

    [Fact]
    public void Los_textos_no_llevan_importes_ni_datos_y_el_detalle_es_opcional()
    {
        var b = Watched(Now, CloseTicket(Now)) with { AccountState = "sin_confirmar", Blocked = new("acciones", "La cuenta DU1234567 tiene 100 SPY", Now) };
        b = b with { Open = b.Open! with { ExitDueSince = "2026-12-23", Alerts = new() { new("asignacion_700P", "alta", "La 700P vendida, le quedan 0.03"), new("vence_hoy", "alta", "x"), new("vence_pronto", "media", "x") } } };
        var drafts = NoticeRules.From(b, Now, Now); Assert.Equal(6, drafts.Count);
        Assert.All(drafts, x => { Assert.DoesNotContain("DU", x.Text); Assert.DoesNotContain("700", x.Text); Assert.DoesNotContain("USD", x.Text); Assert.DoesNotContain("2.85", x.Text); });
        Assert.Contains(drafts, x => x.Detail.Contains("700P"));
    }

    [Fact]
    public void Una_regla_cumplida_sin_cierre_preparado_tambien_avisa()
    {
        var b = Watched(Now) with { AccountState = "sin_confirmar" }; b = b with { Open = b.Open! with { Position = b.Open.Position with { LastSpreadValue = 2.90 } } };
        var stop = Assert.Single(NoticeRules.From(b, Now, Now), x => x.Key.StartsWith("salida:")); Assert.Equal("urgente", stop.Priority); Assert.Contains("no tiene un cierre preparado", stop.Text);
        Assert.DoesNotContain(NoticeRules.From(b with { Ticket = CloseTicket(Now.AddMinutes(-22)) }, Now, Now), x => x.Key.StartsWith("salida:"));   // recién vencido: el ciclo prepara otro
        Assert.DoesNotContain(NoticeRules.From(b with { Open = b.Open with { Broker = "simulado" } }, Now, Now), x => x.Key.StartsWith("salida:"));
    }

    /// <summary>Una orden vence a las 16:00 y se vigila cinco minutos más: esperando a la próxima rueda, ese aviso no salía nunca.</summary>
    [Theory]
    [InlineData("terminada", "terminó sin ejecutarse")]
    [InlineData("partial", "se ejecutó sólo en parte")]
    [InlineData("unknown", "no se sabe si se ejecutó")]
    public async Task Lo_que_pasa_con_una_orden_despues_del_cierre_se_avisa_esa_tarde_y_no_insiste_de_noche(string state, string text)
    {
        var after = TradeMarket.Utc(DateOnly.FromDateTime(Now), new(16, 1, 0)); var sent = Order("close") with { SentAt = after.AddMinutes(-20) }; var held = Watched(after.AddMinutes(-3));
        var d = Desk(state == "terminada" ? held with { LastUnfilled = Ended(sent) } : held with { Pending = sent with { State = state } }, after);
        await Step(d.N); var m = Assert.Single(d.Phone.Phone).M; Assert.Contains(text, m.Text); Assert.Equal("urgente", m.Priority);
        for (int h = 1; h <= 6; h++) { d.Clock.At = after.AddHours(h); await Step(d.N); }
        Assert.Single(d.Phone.Phone);
    }

    private static PaperUnfilled Ended(PaperOrder o, string reason = "sin_ejecutar_a_tiempo") => new(o.Ref, o.Kind, reason, -1.30, -1.35, -1.25, o.SentAt, o.SentAt.AddMinutes(10), "x");

    [Fact]
    public async Task El_cierre_que_no_se_ejecuto_llega_aunque_el_canal_haya_estado_caido()
    {
        var sent = Order("close") with { SentAt = Now.AddMinutes(-10) }; var b = Watched(Now) with { LastUnfilled = Ended(sent) };
        var d = Desk(b with { Watched = new() { new(sent, Now.AddMinutes(5)) } }); d.Phone.Down = true; await Step(d.N); Assert.Empty(d.Phone.Phone);
        d.Phone.Down = false; d.Clock.At = Now.AddMinutes(6); d.Put(b with { LastRunAt = d.Clock.At }); await Step(d.N);
        Assert.Contains("terminó sin ejecutarse", Assert.Single(d.Phone.Phone).M.Text);
    }

    [Fact]
    public async Task Haber_visto_un_corte_no_calla_el_siguiente()
    {
        PaperBook At(int m, bool priced) { var b = Watched(Now.AddMinutes(m)); return priced ? b : b with { Open = b.Open! with { Position = b.Open.Position with { LastValuedAt = Now.AddMinutes(m - 16) } } }; }
        var d = Desk(At(0, true)); async Task Go(int m, bool priced) { d.Clock.At = Now.AddMinutes(m); d.Put(At(m, priced)); await Step(d.N); }
        await Go(20, false); Assert.Single(d.Phone.Phone); await d.N.SeenAsync(d.N.View().Book.Notices[^1].Id, default);
        await Go(25, true); await Go(30, false); Assert.Single(d.Phone.Phone);   // va y viene: es el mismo corte
        await Go(40, true); await Go(75, false); Assert.Equal(2, d.Phone.Phone.Count);
        await Go(90, false); Assert.Equal(2, d.Phone.Phone.Count);
    }

    [Fact]
    public void Sin_precios_sin_orden_clara_y_cierre_no_ejecutado_avisan()
    {
        List<string> Keys(PaperBook b) => NoticeRules.From(b, Now, Now.AddHours(-1)).Select(x => x.Key.Split(':')[0]).ToList();
        var old = Watched(Now); old = old with { Open = old.Open! with { Position = old.Open.Position with { LastValuedAt = Now.AddMinutes(-16) } } }; Assert.Equal(new[] { "sin_precio" }, Keys(old));
        var sent = Order("close") with { SentAt = Now.AddMinutes(-3) };
        Assert.Equal(new[] { "orden" }, Keys(Watched(Now) with { Pending = sent })); Assert.Equal(new[] { "orden" }, Keys(Watched(Now) with { Pending = sent with { State = "partial" } }));
        Assert.Empty(Keys(Watched(Now) with { Pending = sent with { State = "working" } }));
        Assert.Equal(new[] { "cierre_no_ejecutado" }, Keys(Watched(Now) with { LastUnfilled = Ended(sent) }));
        Assert.Empty(Keys(Watched(Now) with { LastUnfilled = Ended(sent, "cancelada_por_el_trader") }));   // lo pidió él
        // Un cierre a su límite y el precio llega al stop: todavía no salió. Si el que espera es el del stop, ya lo sabe.
        var stop = Watched(Now); stop = stop with { Open = stop.Open! with { Position = stop.Open.Position with { LastSpreadValue = 2.90 } } };
        Assert.Equal(new[] { "cierre_espera" }, Keys(stop with { Pending = sent with { State = "working" } })); Assert.Empty(Keys(stop with { Pending = sent with { State = "working", Reason = "STOP_LOSS" } }));
    }

    [Fact]
    public void Las_reglas_sin_revisar_desde_el_4_12_avisan_una_vez()
    {
        var at = new DateTime(2026, 12, 28, 16, 0, 0, DateTimeKind.Utc); var stale = new NoticeWatcher("Reglas de cartera", new(2026, 12, 4, 18, 0, 0, DateTimeKind.Utc));
        var a = Assert.Single(NoticeRules.From(new(), at, at, new[] { stale })); Assert.Equal("Reglas de cartera: sin revisar desde el 04/12.", a.Text); Assert.Null(a.RepeatAfter);
        Assert.Equal(a.Key, Assert.Single(NoticeRules.From(new(), at.AddDays(1), at, new[] { stale })).Key);
        Assert.Empty(NoticeRules.From(new(), at, at, new[] { stale with { LastRunAt = at.AddMinutes(-20) } }));
    }

    /// <summary>El 14/3/2027 cambia la hora en EE. UU. y no en Argentina: la rueda pasa de 11:30–18:00 a 10:30–17:00.</summary>
    [Fact]
    public void Cambio_de_hora_de_marzo()
    {
        static DateTime Utc(int d, int h, int m) => new(2027, 3, d, h, m, 0, DateTimeKind.Utc);
        var friday = Watched(Utc(12, 20, 50), CloseTicket(Utc(12, 20, 50))); var monday = Watched(Utc(15, 19, 50), CloseTicket(Utc(15, 19, 50)));
        Assert.Contains("hasta las 18:00", NoticeRules.From(friday, Utc(12, 20, 50), Utc(12, 14, 0)).Single(x => x.Key.StartsWith("salida:")).Text);
        Assert.Contains("hasta las 17:00", NoticeRules.From(monday, Utc(15, 19, 50), Utc(15, 13, 0)).Single(x => x.Key.StartsWith("salida:")).Text);
        Assert.Equal(Utc(15, 13, 30), NoticeRules.NextPulse(friday, Utc(12, 21, 30)));   // la primera señal del lunes ya sale con la hora nueva
        Assert.Empty(NoticeRules.From(monday, Utc(15, 20, 30), Utc(15, 13, 0)));   // 17:30 ARG del lunes: cerrado; el viernes a esa hora seguía abierto
        Assert.Equal(("abierto", "después"), (TradeMarket.Phase(Utc(12, 20, 30)), TradeMarket.Phase(Utc(15, 20, 30))));
    }

    [Fact]
    public async Task El_servicio_despierta_con_el_libro_y_se_detiene_limpio()
    {
        var clock = new Clock(Now); var market = new FakeMarket(clock) { Short = 3.60, Long = 0.70 }; var broker = new FakeBroker { Account = new(true, null, Held) }; var (cycle, files) = Cycle(broker, Watched(Now), market, clock);
        var notices = Notices(cycle, files, clock, new LocalNoticeChannel(files)); using var stop = new CancellationTokenSource(); var running = notices.RunAsync(stop.Token); await Task.Delay(300); Assert.Empty(notices.View().Book.Notices);
        await cycle.RunAsync(false, null, CancellationToken.None);
        for (int i = 0; i < 100 && notices.View().Book.Notices.All(n => n.State != "entregado"); i++) await Task.Delay(100);
        stop.Cancel(); await running;
        Assert.Equal("entregado", Assert.Single(notices.View().Book.Notices).State); Assert.Single(files.Tail(Path.Combine(_dir, "paper", "notices-salida.jsonl"), 10));
    }

    /// <summary>
    /// Una jornada entera con el ciclo verdadero (precios, IBKR, hora, canal y vigilante simulados). Es la tabla del informe: qué recibe el owner y a qué hora de
    /// Argentina.
    /// </summary>
    [Fact]
    public async Task Jornada_simulada()
    {
        static DateTime Ar(int h, int m) => new(2026, 12, 29, h + 3, m, 0, DateTimeKind.Utc);
        var clock = new Clock(Ar(11, 0)); var market = new FakeMarket(clock) { Short = 1.90, Long = 0.60 }; var broker = new FakeBroker { Account = new(true, null, Held) };
        var phone = new FakeChannel(clock, idempotent: false); var dog = new Watchdog(clock);
        var (cycle, files) = Cycle(broker, Watched(Now) with { Open = Position(Now.AddDays(-1)) }, market, clock); PaperNotices? notices = Notices(cycle, files, clock, phone, dog);
        bool on = true; DateTime last = DateTime.MinValue; DateTime? step = clock.At; bool saved = false; cycle.Saved += () => saved = true;
        for (; clock.At <= Ar(18, 30); clock.At = clock.At.AddMinutes(1))
        {
            var t = clock.At;
            if (t == Ar(13, 4)) { market.Short = 3.60; market.Long = 0.70; }       // llega a la pérdida límite
            if (t == Ar(14, 0)) phone.Down = true;                                   // el canal se cae media hora
            if (t == Ar(14, 30)) phone.Down = false;
            if (t == Ar(14, 40)) { market.Short = 1.90; market.Long = 0.60; }      // el precio vuelve
            if (t == Ar(15, 0)) broker.Account = new(false, "TWS no contesta", new());
            if (t == Ar(15, 30)) broker.Account = new(true, null, Held);
            if (t == Ar(16, 1)) { on = false; cycle.Dispose(); }                     // se apaga la PC
            if (t == Ar(16, 41)) { (cycle, files) = (Cycle(broker, null, market, clock).Cycle, files); cycle.Saved += () => saved = true; notices = Notices(cycle, files, clock, phone, dog); on = true; last = DateTime.MinValue; step = t; }
            if (t == Ar(17, 10)) market.Down = true;                                 // sin precios hasta el cierre
            if (on)
            {
                if (cycle.NextWake(last) is { } due && due <= t) { last = t; await cycle.RunAsync(false, null, CancellationToken.None); }
                if (saved || step <= t) { saved = false; step = await Step(notices!); }
            }
            dog.Look();
        }
        static string Ar24(DateTime utc) => utc.AddHours(-3).ToString("HH:mm");
        var got = phone.Phone.SelectMany(p => p.M.Text.Split('\n')[1..^1].Select(l => $"{Ar24(p.At)} avisos: {l}")).Concat(dog.Alerts.Select(a => $"{Ar24(a.At)} vigilante: {a.What}")).OrderBy(x => x, StringComparer.Ordinal).ToList();
        Assert.True(new[]
        {
            "13:05 avisos: La posición tocó la pérdida límite y GaleCore lo está confirmando.",
            "13:06 avisos: La posición llegó a la pérdida límite. Hay un cierre preparado hasta las 13:26: no sale sin tu confirmación.",
            "14:07 vigilante: falla: los avisos no salen",
            "14:31 avisos: La posición llegó a la pérdida límite. Hay un cierre preparado hasta las 14:46: no sale sin tu confirmación.",
            "14:31 avisos: Un aviso venció sin confirmar que te llegara. El último, de las 14:06: La posición llegó a la pérdida límite.",
            "14:31 vigilante: volvió",
            "15:01 avisos: No se puede confirmar la cuenta en IBKR: mientras tanto GaleCore no prepara cierres.",
            "16:12 vigilante: sin señal",
            "16:41 vigilante: volvió",
            "17:26 avisos: No se puede valuar la posición: la pérdida límite no se está controlando.",
        }.SequenceEqual(got), string.Join("\n", got));
    }
}
