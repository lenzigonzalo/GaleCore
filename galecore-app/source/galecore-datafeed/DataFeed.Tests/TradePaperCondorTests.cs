using System.Net;
using System.Text;
using System.Text.Json;
using DataFeed.Application.App.Runtime.Contracts;
using DataFeed.Application.App.Trade;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.Logging.Abstractions;
using Xunit;

namespace DataFeed.Tests;

/// <summary>
/// Regresión del condor IBKR Paper del 28/12/2026 (WS-0157). Observado: contratos, límites, ejecuciones por pata, comisiones y horas.
/// Sintético: referencias, execId y la punta de cada cotización que no quedó guardada (3 centavos de ancho).
/// Usa el adaptador IBKR real de la API contra un puente de mentira que contesta como bridge.py.
/// </summary>
public sealed class TradePaperCondorTests(Xunit.Abstractions.ITestOutputHelper output) : IDisposable
{
    private const string Exp = "2027-02-05";
    private static DateTime Utc(int h, int m, int s) => new(2026, 12, 28, h, m, s, DateTimeKind.Utc);
    private readonly string _dir = Path.Combine(Path.GetTempPath(), "gc-condor-" + Guid.NewGuid().ToString("N"));
    private readonly List<PaperCycle> _cycles = new();
    public void Dispose() { _cycles.ForEach(c => c.Dispose()); if (Directory.Exists(_dir)) Directory.Delete(_dir, true); }

    private sealed class Clock(DateTime at) : TimeProvider { public DateTime At = at; public override DateTimeOffset GetUtcNow() => new(At); }

    private sealed class Market(Clock clock) : TradeMarket(null!, null!, null!, null!)
    {
        public bool Closing, Missing, Broken, Quoted; public double Shock;
        public override Task<TradeChain> LegsAsync(string expiration, IEnumerable<double> strikes, CancellationToken ct)
        {
            // Vende al bid y compra al ask: al abrir da 1,48; al cerrar, 1,70.
            OptionRow R(double k, string t, double bid, double ask) => new(k, t, bid, ask, 0.15, t == "P" ? -0.2 : 0.2, 0.01, null, null, 1, 1);
            var rows = Closing ? new List<OptionRow> { R(705, "P", 4.79, 4.82), R(700, "P", 4.18, 4.21), R(763, "C", 3.16, 3.19), R(768, "C", 2.13, 2.16) }
                : new List<OptionRow> { R(705, "P", 4.57, 4.60), R(700, "P", 4.04, 4.07), R(763, "C", 3.20, 3.23), R(768, "C", 2.19, 2.22) };
            if (Shock != 0) rows = rows.Select(r => r.Strike == 705 ? r with { Bid = r.Bid + Shock, Ask = r.Ask + Shock } : r).ToList();   // el put vendido se encarece
            if (Broken) rows = rows.Select(r => r with { Vega = double.NaN }).ToList();
            if (Quoted) rows = rows.Concat(rows.Select(r => r with { Type = r.Type == "P" ? "C" : "P" })).Select(r => r with { Theta = -0.1, Vega = 0.5, Occ = $"{r.Strike}{r.Type}", BidSize = 10, AskSize = 12, QuotedAt = clock.At.AddSeconds(-3) }).ToList();
            if (Missing) rows.RemoveAll(r => r.Strike == 768);
            return Task.FromResult(new TradeChain(new ExpirySummary(expiration, 39, 737, 15, 20, 3, 17, 13, 2, -2, 1, 1, 1, 1), 736.72, clock.At, rows, null, null, null, new()) { SpotQuote = Quoted ? new(736.71, 736.73, 300, 400, clock.At.AddSeconds(-1)) : null });
        }
    }

    private sealed record Fill(string ExecId, string Occ, string Side, double Price, double Quantity, double? Commission, string Currency, string? ReplacedBy = null);
    private static readonly List<Fill> OpenFills = new()
    {
        new("0001.01", "SPY   270205C00768000", "BUY", 2.23, 1, 0.7723, "USD"), new("0002.01", "SPY   270205C00763000", "SELL", 3.21, 1, 0.778913, "USD"),
        new("0003.01", "SPY   270205P00705000", "SELL", 4.57, 1, 0.781714, "USD"), new("0004.01", "SPY   270205P00700000", "BUY", 4.06, 1, 0.7723, "USD"),
    };
    private static readonly List<Fill> CloseFills = new()
    {
        new("0005.01", "SPY   270205C00768000", "SELL", 2.13, 1, 0.776688, "USD"), new("0006.01", "SPY   270205C00763000", "BUY", 3.19, 1, 0.7723, "USD"),
        new("0007.01", "SPY   270205P00705000", "BUY", 4.82, 1, 0.7723, "USD"), new("0008.01", "SPY   270205P00700000", "SELL", 4.18, 1, 0.780911, "USD"),
    };

    private sealed class Bridge : HttpMessageHandler, IHttpClientFactory
    {
        /// <summary>Late: ejecuta sin comisiones. Silent: la recibe y no contesta qué pasó. Lost: la ejecuta y se corta la respuesta.</summary>
        public bool Offline, Old, NoNet, Estimated, Late, Silent, Cancelled, Lost, Down; public int Sent; private string? Last; public object[] Held = Array.Empty<object>(); public string? FilledLate, Refused; public double Corrected;
        public HttpClient CreateClient(string name) => new(this, false);
        protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage q, CancellationToken ct)
        {
            string path = q.RequestUri!.AbsolutePath; object body;
            if (Down && path.StartsWith("/orders")) throw new HttpRequestException("sin puente");
            object Done(bool closing) => new { state = "filled", credit = NoNet && closing ? (double?)null : Estimated && !closing ? 1.45 : closing ? -1.70 : 1.49, estimated = Estimated && !closing, received = true, fills = (closing ? CloseFills : OpenFills).Select(f => (Late ? f with { Commission = null } : f) is var x && Corrected != 0 && f.ExecId == "0003.01" ? x with { Price = x.Price + Corrected } : x) };
            if (path == "/status") body = new { ready = true, detail = "Conectado", link = "conectado" };
            else if (path == "/account") body = new { known = true, legs = Held, shares = 0, orders = Array.Empty<string>() };
            else if (q.Method == HttpMethod.Post && path == "/orders")
            {
                using var o = JsonDocument.Parse(await q.Content!.ReadAsStringAsync(ct)); bool closing = o.RootElement.GetProperty("closing").GetBoolean(); Sent++; Last = closing ? o.RootElement.GetProperty("reference").GetString() : Last;
                if (Refused != null) return new(HttpStatusCode.OK) { Content = new StringContent(JsonSerializer.Serialize(new { state = "rejected", message = Refused }), Encoding.UTF8, "application/json") };
                if (Lost) throw new HttpRequestException("se cortó");
                if (closing) Held = Array.Empty<object>();
                body = closing ? Done(true) : new { state = "unknown", message = "enviada, sin confirmar", received = true };   // como el 28/12: la apertura quedó sin confirmar 39 s
            }
            else if (FilledLate != null && path.EndsWith(FilledLate)) body = Done(false);
            else if (Cancelled) body = new { state = "cancelled", received = true };
            else if (Silent) body = new { state = "unknown", message = "enviada, sin confirmar", received = true };
            else if (path.EndsWith(Last ?? "-")) body = Done(true);
            else { if (Sent == 1) Held = new object[] { new { expiration = Exp, right = "P", strike = 705, quantity = -1 }, new { expiration = Exp, right = "P", strike = 700, quantity = 1 }, new { expiration = Exp, right = "C", strike = 763, quantity = -1 }, new { expiration = Exp, right = "C", strike = 768, quantity = 1 } }; body = Done(false); }
            var node = JsonSerializer.SerializeToNode(body, new JsonSerializerOptions(JsonSerializerDefaults.Web))!; if (!Old && path.StartsWith("/orders")) node["live"] = !Offline;
            return new(HttpStatusCode.OK) { Content = new StringContent(JsonSerializer.Serialize(node, new JsonSerializerOptions(JsonSerializerDefaults.Web)), Encoding.UTF8, "application/json") };
        }
    }

    private PaperCycle Cycle(IHttpClientFactory bridge, Market market, Clock clock, string url = "http://127.0.0.1:1")
    {
        var config = new ConfigurationBuilder().AddInMemoryCollection(new Dictionary<string, string?> { ["Trade:DataDirectory"] = _dir, ["Trade:IbkrBridgeUrl"] = url }).Build();
        var files = new TradeFiles(config, NullLogger<TradeFiles>.Instance); File.WriteAllText(Path.Combine(files.Folder("paper")!, "bridge.token"), "prueba");
        if (!File.Exists(Path.Combine(files.Folder("paper")!, "book.json"))) files.Write(Path.Combine(files.Folder("paper")!, "book.json"), new PaperBook { Broker = "ibkr-paper" });
        var c = new PaperCycle(new TradeStateService(market, files, NullLogger<TradeStateService>.Instance), market, files, new IPaperBroker[] { new IbkrPaperBroker(bridge, config, files) }, NullLogger<PaperCycle>.Instance, clock);
        _cycles.Add(c); return c;
    }

    private static async Task<PaperBook> Book(PaperCycle c) => (await c.LedgerAsync(default)).Book;

    private static Task Prepare(PaperCycle c, string? exitOn = null) => c.PrepareAsync("iron_condor", Exp, new() { new("SELL", "P", 705), new("BUY", "P", 700), new("SELL", "C", 763), new("BUY", "C", 768) },
        new("trader", "iron_condor", 0, 0, "regresión", new(), new(), "sale del rango") { ExitOn = exitOn }, default);

    private async Task<PaperBook> Full(PaperCycle c, Clock clock, Market market, Action<PaperBook>? opened = null)
    {
        await Prepare(c); clock.At = Utc(15, 40, 20); await c.ConfirmAsync((await Book(c)).Ticket!.Id, default); Assert.Equal("received", (await Book(c)).Pending!.State);
        clock.At = Utc(15, 40, 22); await c.RunAsync(false, null, default); var open = await Book(c); Assert.Equal(1.49, open.Open!.Position.EntryCredit); opened?.Invoke(open);
        market.Closing = true; clock.At = Utc(15, 53, 2); await c.CloseNowAsync(open.Open.Position.PositionId, default);
        clock.At = Utc(15, 53, 46); await c.ConfirmAsync((await Book(c)).Ticket!.Id, default); return await Book(c);
    }

    /// <summary>Repite el 28/12 y devuelve el libro abierto, el cerrado y el que se lee después de reiniciar.</summary>
    private async Task<(PaperBook Open, PaperBook Closed, PaperBook Reloaded)> Replay()
    {
        var clock = new Clock(Utc(15, 39, 33)); var market = new Market(clock); var bridge = new Bridge(); var c = Cycle(bridge, market, clock); PaperBook? open = null;
        var closed = await Full(c, clock, market, b => open = b); c.Dispose(); _cycles.Remove(c);
        return (open!, closed, await Book(Cycle(bridge, market, clock)));
    }

    // ── Base: lo que hoy ya está bien ──
    [Fact]
    public async Task Base_credito_debito_y_bruto()
    {
        var p = (await Replay()).Reloaded.Closed.Single().Position;
        Assert.Equal((1.49, 1.70, -21.00), (p.EntryCredit, p.ExitDebit!.Value, Math.Round((p.EntryCredit - p.ExitDebit.Value) * 100, 2)));
    }

    // ── Los defectos del 28/12 ──
    [Fact]
    public async Task el_neto_usa_la_comision_informada() => Assert.Equal(-27.21, (await Replay()).Reloaded.Closed.Single().Position.RealizedPnl);

    [Fact]
    public async Task las_patas_de_entrada_guardan_lo_ejecutado()
    {
        var p = (await Replay()).Open.Open!.Position;
        Assert.Equal(new[] { 4.57, 4.06, 3.21, 2.23 }, p.Legs.Select(l => l.EntryPrice));
    }

    [Fact]
    public async Task las_patas_de_salida_guardan_lo_ejecutado()
    {
        var p = (await Replay()).Reloaded.Closed.Single().Position;
        Assert.Equal(new double?[] { 4.82, 4.18, 3.19, 2.13 }, p.Legs.Select(l => l.ExitPrice));
    }

    [Fact]
    public async Task las_patas_suman_el_credito_ejecutado()
    {
        var p = (await Replay()).Open.Open!.Position;
        Assert.Equal(p.EntryCredit, Math.Round(p.Legs.Sum(l => (l.Side == "SELL" ? 1 : -1) * l.EntryPrice), 4));
    }

    [Fact]
    public async Task capital_sin_mandato_guardado() => Assert.Equal(9_972.79, TradeCapital.View(new(), (await Replay()).Reloaded, Utc(15, 55, 0)).EquityUsd);

    [Fact]
    public async Task capital_con_mandato_vigente_desde_antes() => Assert.Equal(9_972.79, TradeCapital.View(new() { Version = 1, StartedAt = Utc(12, 0, 0) }, (await Replay()).Reloaded, Utc(15, 55, 0)).EquityUsd);

    [Fact]
    public async Task cerrar_al_precio_valuado_no_devuelve_la_perdida()
    {
        var (open, closed, _) = await Replay(); double before = TradeCapital.View(new(), open, Utc(15, 42, 0)).EquityUsd!.Value, after = TradeCapital.View(new(), closed, Utc(15, 55, 0)).EquityUsd!.Value;
        Assert.True(after < before + 1, $"abierta {before:0.00}, cerrada {after:0.00}");
    }

    // ── Comisiones tardías, repetidas y fuera de orden ──
    private static PaperFill F(Fill f, double? fee) => new(f.ExecId, f.Occ, f.Side, f.Price, f.Quantity, null, fee, fee == null ? null : f.Currency, f.ReplacedBy);

    [Fact]
    public async Task La_comision_tardia_repetida_o_desordenada_cuenta_una_vez()
    {
        var p = (await Replay()).Reloaded.Closed.Single(); var rnd = new Random(28);
        PaperPosition With(IEnumerable<PaperFill> open, IEnumerable<PaperFill> close) => PaperExecutions.Apply(p with { Entry = p.Entry! with { Fills = PaperExecutions.Merge(new List<PaperFill>(), open) }, Exit = p.Exit! with { Fills = PaperExecutions.Merge(new List<PaperFill>(), close) } });
        var bare = With(OpenFills.Select(f => F(f, null)), CloseFills.Select(f => F(f, null)));
        Assert.Equal((-26.20, false), (bare.Position.RealizedPnl!.Value, bare.Costs.Final));   // sin comisiones: el supuesto, y dicho
        for (int i = 0; i < 200; i++)
        {
            IEnumerable<PaperFill> Mix(List<Fill> all) => all.Select(f => F(f, null)).Concat(all.Select(f => F(f, f.Commission))).Concat(all.Select(f => F(f, f.Commission))).OrderBy(_ => rnd.Next());
            var x = With(Mix(OpenFills), Mix(CloseFills)); Assert.Equal((-27.21, true, 6.21), (x.Position.RealizedPnl!.Value, x.Costs.Final, x.Costs.TotalUsd));
        }
        var fix = OpenFills.Select(f => F(f, f.Commission)).Select(f => f.ExecId == "0001.01" ? f with { ReplacedBy = "0001.02" } : f).Append(F(OpenFills[0] with { ExecId = "0001.02" }, 0.80));
        Assert.Equal(-27.24, With(fix, CloseFills.Select(f => F(f, f.Commission))).Position.RealizedPnl);   // corregida por IBKR: reemplaza, no suma
        Assert.False(With(OpenFills.Take(3).Select(f => F(f, f.Commission)), CloseFills.Select(f => F(f, f.Commission))).Costs.Final);   // falta una pata: no es definitivo
    }

    [Fact]
    public async Task La_comision_que_llega_despues_de_cerrar_corrige_el_libro_y_deja_de_pedirse()
    {
        var clock = new Clock(Utc(15, 39, 33)); var market = new Market(clock); var bridge = new Bridge { Late = true }; var c = Cycle(bridge, market, clock);
        var b = await Full(c, clock, market); Assert.Equal((-26.20, false), (b.Closed.Single().Position.RealizedPnl!.Value, b.Closed.Single().Costs.Final));
        Assert.Equal(clock.At.AddSeconds(10), c.NextWake(clock.At));   // sin posición ni ciclo, igual vuelve a pedirla
        bridge.Late = false; clock.At = clock.At.AddSeconds(10); await c.RunAsync(false, null, default); await c.RunAsync(false, null, default); await c.RunAsync(false, null, default); b = await Book(c);
        Assert.Equal((-27.21, true), (b.Closed.Single().Position.RealizedPnl!.Value, b.Closed.Single().Costs.Final));
        Assert.Equal(-27.21, (await c.ViewAsync(default)).Realized); Assert.Equal(Utc(21, 15, 0), c.NextWake(clock.At));   // sólo queda el repaso del día
    }

    [Fact]
    public async Task La_orden_viva_se_consulta_cada_dos_segundos_y_no_reescribe_el_libro()
    {
        var clock = new Clock(Utc(15, 39, 33)); var bridge = new Bridge { Silent = true }; var c = Cycle(bridge, new Market(clock), clock); await Prepare(c);
        clock.At = Utc(15, 40, 20); await c.ConfirmAsync((await Book(c)).Ticket!.Id, default); var b = await Book(c);
        Assert.Equal("received", b.Pending!.State); Assert.Equal(357.20, TradeCapital.View(new(), b, clock.At).PossibleRiskUsd!.Value, 2);   // 352 de la estructura a 1,48 y 5,20 de costos
        await c.RunAsync(false, null, default); var file = Path.Combine(_dir, "paper", "book.json"); var was = File.ReadAllText(file);
        Assert.Equal(clock.At.AddSeconds(2), c.NextWake(clock.At)); clock.At = clock.At.AddSeconds(2); await c.RunAsync(false, null, default); Assert.Equal(was, File.ReadAllText(file));
        clock.At = Utc(15, 42, 0); Assert.Equal(clock.At.AddSeconds(10), c.NextWake(clock.At)); clock.At = Utc(15, 46, 0); Assert.Equal(clock.At.AddMinutes(1), c.NextWake(clock.At));
        bridge.Silent = false; await c.RunAsync(false, null, default); b = await Book(c); Assert.Null(b.Pending); Assert.NotNull(b.Open); Assert.Null(TradeCapital.View(new(), b, clock.At).PossibleRiskUsd);
    }

    [Fact]
    public async Task Una_ejecucion_despues_de_cancelar_no_queda_en_riesgo_cero()
    {
        var clock = new Clock(Utc(15, 39, 33)); var bridge = new Bridge { Silent = true }; var c = Cycle(bridge, new Market(clock), clock); await Prepare(c);
        clock.At = Utc(15, 40, 20); await c.ConfirmAsync((await Book(c)).Ticket!.Id, default); bridge.Cancelled = true; clock.At = Utc(15, 40, 40); await c.RunAsync(false, null, default);
        var b = await Book(c); Assert.Null(b.Pending); Assert.Null(b.Open); Assert.Equal(clock.At.AddSeconds(10), c.NextWake(clock.At));
        bridge.Cancelled = bridge.Silent = false; clock.At = clock.At.AddSeconds(10); await c.RunAsync(false, null, default); b = await Book(c);
        Assert.Equal(1.49, b.Open!.Position.EntryCredit); Assert.Empty(b.Watched);
    }

    [Fact]
    public async Task Una_respuesta_perdida_no_reenvia_y_se_recupera_tras_reiniciar()
    {
        var clock = new Clock(Utc(15, 39, 33)); var market = new Market(clock); var bridge = new Bridge { Lost = true }; var c = Cycle(bridge, market, clock); await Prepare(c);
        clock.At = Utc(15, 40, 20); await c.ConfirmAsync((await Book(c)).Ticket!.Id, default); var b = await Book(c); Assert.Equal("unknown", b.Pending!.State); Assert.NotNull(PaperCycle.PossibleRisk(b));
        c.Dispose(); _cycles.Remove(c); c = Cycle(bridge, market, clock); clock.At = clock.At.AddSeconds(2); await c.RunAsync(false, null, default);
        Assert.NotNull((await Book(c)).Open); Assert.Equal(1, bridge.Sent);
    }

    private async Task<(PaperCycle C, Clock Clock, Market Market, Bridge Bridge)> Held(bool late = false)
    {
        var clock = new Clock(Utc(15, 39, 33)); var market = new Market(clock); var bridge = new Bridge { Late = late }; var c = Cycle(bridge, market, clock); await Prepare(c);
        clock.At = Utc(15, 40, 20); await c.ConfirmAsync((await Book(c)).Ticket!.Id, default); clock.At = Utc(15, 40, 22); await c.RunAsync(false, null, default); return (c, clock, market, bridge);
    }

    [Fact]
    public async Task La_vigilancia_no_se_suelta_sin_una_respuesta_ni_se_cambia_de_destino()
    {
        var clock = new Clock(Utc(15, 39, 33)); var bridge = new Bridge { Silent = true }; var c = Cycle(bridge, new Market(clock), clock); await Prepare(c);
        clock.At = Utc(15, 40, 20); await c.ConfirmAsync((await Book(c)).Ticket!.Id, default); bridge.Cancelled = true; clock.At = Utc(15, 40, 40); await c.RunAsync(false, null, default);
        bridge.Down = true; clock.At = Utc(15, 50, 0); await c.RunAsync(false, null, default); Assert.Single((await Book(c)).Watched); Assert.Equal(clock.At.AddMinutes(5), c.NextWake(clock.At));
        bridge.Down = false; await c.RunAsync(false, null, default); Assert.Empty((await Book(c)).Watched); Assert.Null(c.NextWake(clock.At));   // última respuesta: terminó
    }

    [Fact]
    public async Task Una_segunda_orden_no_hace_perder_la_ejecucion_tardia_de_la_primera()
    {
        var clock = new Clock(Utc(15, 39, 33)); var bridge = new Bridge { Silent = true }; var c = Cycle(bridge, new Market(clock), clock); await Prepare(c);
        clock.At = Utc(15, 40, 20); await c.ConfirmAsync((await Book(c)).Ticket!.Id, default); string first = (await Book(c)).Pending!.Ref; bridge.Cancelled = true; clock.At = Utc(15, 40, 40); await c.RunAsync(false, null, default);
        bridge.Cancelled = false; await Prepare(c); clock.At = Utc(15, 41, 0); await c.ConfirmAsync((await Book(c)).Ticket!.Id, default); string second = (await Book(c)).Pending!.Ref; Assert.NotEqual(first, second);
        bridge.FilledLate = first; clock.At = Utc(15, 41, 10); await c.RunAsync(false, null, default); var b = await Book(c);
        Assert.Equal(second, b.Pending!.Ref); Assert.Equal("ejecucion_tardia", b.Blocked!.State); Assert.Equal(first, b.Watched.Single().Order.Ref); Assert.Equal(714.4, PaperCycle.PossibleRisk(b)); Assert.Contains("cancelala", b.Blocked.Detail);   // con otra en curso se frena, sin perderla
        bridge.Cancelled = true; clock.At = Utc(15, 41, 20); await c.RunAsync(false, null, default); b = await Book(c);
        Assert.Equal((first, 1.49), (b.Open!.OrderRef, b.Open.Position.EntryCredit)); Assert.Null(b.Pending); Assert.Equal(second, b.Watched.Single().Order.Ref); Assert.Equal(2, bridge.Sent);
    }

    [Fact]
    public async Task Un_rechazo_que_nunca_llego_a_IBKR_no_se_sigue_consultando()
    {
        var clock = new Clock(Utc(15, 39, 33)); var c = Cycle(new Bridge { Refused = "supera el máximo" }, new Market(clock), clock); await Prepare(c);
        clock.At = Utc(15, 40, 20); await c.ConfirmAsync((await Book(c)).Ticket!.Id, default); var b = await Book(c); Assert.Null(b.Pending); Assert.Empty(b.Watched); Assert.Null(c.NextWake(clock.At));
    }

    [Fact]
    public async Task Un_objetivo_preparado_no_tapa_el_stop()
    {
        var (c, clock, market, _) = await Held(); market.Shock = -0.9; clock.At = clock.At.AddMinutes(1); await c.RunAsync(true, null, default); var goal = (await Book(c)).Ticket!; Assert.Equal("TAKE_PROFIT", goal.Reason);
        market.Shock = 3; clock.At = clock.At.AddMinutes(1); await c.RunAsync(true, null, default); Assert.Equal("STOP_LOSS", (await Book(c)).Ticket!.Reason);
        await Assert.ThrowsAsync<PracticeException>(() => c.ConfirmAsync(goal.Id, default));
    }

    [Fact]
    public async Task Si_IBKR_corrige_un_precio_el_resultado_lo_sigue()
    {
        var clock = new Clock(Utc(15, 39, 33)); var market = new Market(clock); var bridge = new Bridge { Late = true }; var c = Cycle(bridge, market, clock); await Full(c, clock, market);
        bridge.Late = false; bridge.Corrected = 0.01; for (int i = 0; i < 2; i++) { clock.At = clock.At.AddSeconds(10); await c.RunAsync(false, null, default); } var p = (await Book(c)).Closed.Single().Position; Assert.Equal((1.50, -26.21), (p.EntryCredit, p.RealizedPnl!.Value));
    }

    [Fact]
    public async Task Un_stop_no_invalida_el_cierre_que_pidio_el_trader()
    {
        var (c, clock, market, _) = await Held(); var id = (await Book(c)).Open!.Position.PositionId; await c.CloseNowAsync(id, default); var mine = (await Book(c)).Ticket!; Assert.Equal("MANUAL", mine.Reason);
        market.Shock = 3; clock.At = clock.At.AddMinutes(1); await c.RunAsync(true, null, default); Assert.Equal(mine.Id, (await Book(c)).Ticket!.Id);
        clock.At = clock.At.AddMinutes(5); await c.RunAsync(false, null, default); Assert.Equal("STOP_LOSS", (await Book(c)).Ticket!.Reason);   // vencida la del trader, el stop se prepara
    }

    [Fact]
    public async Task Con_un_cierre_en_duda_se_sigue_valuando_y_no_se_manda_otro()
    {
        var (c, clock, market, bridge) = await Held(); await c.CloseNowAsync((await Book(c)).Open!.Position.PositionId, default); bridge.Lost = true; await c.ConfirmAsync((await Book(c)).Ticket!.Id, default);
        bridge.Down = true; market.Shock = 3; var was = (await Book(c)).Open!.Position.LastValuedAt; clock.At = clock.At.AddMinutes(6); await c.RunAsync(false, null, default); var b = await Book(c);
        Assert.Equal("close", b.Pending!.Kind); Assert.True(b.Open!.Position.LastValuedAt > (was ?? DateTime.MinValue)); Assert.Null(b.Ticket); Assert.Equal(2, bridge.Sent);
    }

    [Fact]
    public async Task Cerrada_desde_TWS_usa_la_comision_conocida_y_no_queda_provisional()
    {
        var (c, clock, _, bridge) = await Held(); bridge.Held = Array.Empty<object>(); clock.At = clock.At.AddMinutes(3); await c.ClosedOutsideAsync(1.70, default); var p = (await Book(c)).Closed.Single();
        Assert.Equal(Math.Round(-21 - p.Costs.EntryUsd - p.Costs.ExitUsd, 2), p.Position.RealizedPnl); Assert.True(p.Costs.EntryReal); Assert.False(p.Costs.Awaiting);
    }

    [Fact]
    public async Task El_riesgo_de_una_orden_que_ya_esta_en_el_libro_no_se_cuenta_de_nuevo()
    {
        var (c, _, _, _) = await Held(); var b = await Book(c); var o = new PaperOrder(b.Open!.OrderRef!, "open", b.Open.Position.EntryAt, new StructureView { MaxLoss = 352, Costs = 5.2 }, b.Open.Thesis, null, "partial", null);
        Assert.Null(PaperCycle.PossibleRisk(b with { Blocked = new("parcial", "x", b.Open.Position.EntryAt) { Order = o } })); Assert.Equal(357.2, PaperCycle.PossibleRisk(new PaperBook { Pending = o }));
    }

    // ── Lo que podía quedar en un estado falso ──
    [Fact]
    public async Task Un_borrador_de_entrada_no_reemplaza_al_cierre_preparado()
    {
        var (c, clock, _, _) = await Held(); await c.CloseNowAsync((await Book(c)).Open!.Position.PositionId, default); var exit = (await Book(c)).Ticket!;
        Assert.Contains("cierre preparado", (await Assert.ThrowsAsync<PracticeException>(() => Prepare(c))).Message); Assert.Equal(exit.Id, (await Book(c)).Ticket!.Id);
    }

    [Fact]
    public async Task Un_cierre_sin_precio_del_combo_toma_el_de_sus_cuatro_patas()
    {
        var clock = new Clock(Utc(15, 39, 33)); var market = new Market(clock); var c = Cycle(new Bridge { NoNet = true }, market, clock); var p = (await Full(c, clock, market)).Closed.Single();
        Assert.Equal((1.70, -27.21, true), (p.Position.ExitDebit!.Value, p.Position.RealizedPnl!.Value, p.Costs.Final));
    }

    [Fact]
    public async Task Una_entrada_estimada_deja_de_serlo_si_llegaron_las_cuatro_patas()
    {
        var clock = new Clock(Utc(15, 39, 33)); var market = new Market(clock); var c = Cycle(new Bridge { Estimated = true }, market, clock); PaperPosition? open = null; var b = await Full(c, clock, market, x => open = x.Open);
        Assert.Null(open!.EstimatedEntry); Assert.Equal((1.49, 356.20), (open.Position.EntryCredit, open.Position.MaxRisk)); Assert.Equal(-27.21, b.Closed.Single().Position.RealizedPnl);
    }

    [Fact]
    public async Task Una_correccion_despues_del_resultado_definitivo_se_ve_en_el_repaso_del_dia_y_se_hace_una_vez()
    {
        var clock = new Clock(Utc(15, 39, 33)); var market = new Market(clock); var bridge = new Bridge(); var c = Cycle(bridge, market, clock); var b = await Full(c, clock, market); Assert.True(b.Closed.Single().Costs.Final);
        Assert.Equal(Utc(21, 15, 0), c.NextWake(clock.At)); bridge.Corrected = 0.01;
        bridge.Down = true; clock.At = Utc(21, 15, 0); await c.RunAsync(false, null, default); Assert.Equal(clock.At.AddMinutes(5), c.NextWake(clock.At));   // sin puente no vale como repaso
        bridge.Down = false; clock.At = Utc(21, 20, 0); await c.RunAsync(false, null, default); var p = (await Book(c)).Closed.Single();
        Assert.Equal((1.50, -26.21), (p.Position.EntryCredit, p.Position.RealizedPnl!.Value)); Assert.Null(c.NextWake(clock.At)); Assert.Contains(c.Events(), e => e.Title.Contains("IBKR corrigió"));
    }

    [Theory, InlineData(false), InlineData(true)]
    public async Task El_repaso_no_vale_si_el_puente_no_estaba_conectado_a_IBKR_o_no_lo_dice(bool old)
    {
        var clock = new Clock(Utc(15, 39, 33)); var market = new Market(clock); var bridge = new Bridge(); var c = Cycle(bridge, market, clock); await Full(c, clock, market);
        bridge.Offline = !old; bridge.Old = old; clock.At = Utc(21, 15, 0); await c.RunAsync(false, null, default); var p = (await Book(c)).Closed.Single();
        Assert.Equal((-27.21, null, null), (p.Position.RealizedPnl!.Value, p.Entry!.ReviewedAt, p.Exit!.ReviewedAt)); Assert.Equal(Utc(21, 20, 0), c.NextWake(clock.At));
        bridge.Offline = bridge.Old = false; bridge.Corrected = 0.01; clock.At = Utc(21, 20, 0); await c.RunAsync(false, null, default); p = (await Book(c)).Closed.Single();
        Assert.Equal(-26.21, p.Position.RealizedPnl!.Value); Assert.NotNull(p.Entry!.ReviewedAt); Assert.Null(c.NextWake(clock.At));
    }

    [Fact]
    public async Task Con_el_puente_apagado_una_semana_el_repaso_se_reintenta_pocas_veces()
    {
        var clock = new Clock(Utc(15, 39, 33)); var market = new Market(clock); var c = Cycle(new Bridge(), market, clock); var b = await Full(c, clock, market); int wakes = 0; var last = clock.At;
        for (var now = clock.At; PaperCycle.NextWake(b, now, last) is { } next && next < Utc(21, 15, 0).AddDays(7); wakes++) { Assert.True(next > last || wakes == 0); now = last = next; }
        output.WriteLine($"despertares en una semana: {wakes}"); Assert.InRange(wakes, 5, 30);
    }

    [Fact]
    public async Task Una_entrada_corregida_a_peor_que_el_limite_se_avisa_y_no_frena()
    {
        var clock = new Clock(Utc(15, 39, 33)); var market = new Market(clock); var bridge = new Bridge(); var c = Cycle(bridge, market, clock); await Full(c, clock, market);
        bridge.Corrected = -0.05; clock.At = Utc(21, 15, 0); await c.RunAsync(false, null, default); var b = await Book(c);
        Assert.Equal(1.44, b.Closed.Single().Position.EntryCredit); Assert.Null(b.Blocked); Assert.Single(c.Events(), e => e.Title.Contains("peor que el límite"));
    }

    [Fact]
    public async Task Un_cierre_por_regla_reemplaza_a_un_borrador_de_entrada()
    {
        var (c, clock, market, _) = await Held(); await Prepare(c); Assert.Equal("open", (await Book(c)).Ticket!.Kind);
        market.Shock = -0.9; clock.At = clock.At.AddMinutes(1); await c.RunAsync(true, null, default); var t = (await Book(c)).Ticket!; Assert.Equal(("close", "TAKE_PROFIT"), (t.Kind, t.Reason));
    }

    [Fact]
    public async Task Cerrada_desde_TWS_y_su_resultado_quedan_en_el_registro_sin_inventar_precios()
    {
        var (c, clock, _, bridge) = await Held(); bridge.Held = Array.Empty<object>(); clock.At = clock.At.AddMinutes(3); await c.ClosedOutsideAsync(null, default); var id = (await Book(c)).Closed.Single().Position.PositionId;
        await c.PriceCloseAsync(id, null, default, -27.21, "Resultado que figura en TWS"); var x = Rows().Where(r => r.Moment == "resultado").ToList(); Assert.Equal(2, x.Count);
        Assert.All(x, r => { Assert.Equal((id, "EXTERNAL", null, null, null), (r.PositionId, r.Reason, r.NetAtMarket, r.Spot, r.Execution)); Assert.Empty(r.Legs); Assert.Null(r.Signals!.ConditionMet); });
        Assert.Equal(("sin_resultado", null, null), (x[0].Outcome!.Origin, x[0].Outcome!.RealizedUsd, x[0].Pnl)); Assert.Contains(x[0].Quality!.Missing, m => m.StartsWith("resultado")); Assert.Null(x[0].Links!.ResultId);
        Assert.Equal(("usd_trader", null, -27.21), (x[1].Outcome!.Origin, x[1].Outcome!.ExitDebit, x[1].Outcome!.RealizedUsd!.Value)); Assert.Equal(id, x[1].Links!.ResultId);
    }

    [Fact]
    public async Task Una_comision_que_quedo_en_el_puente_con_la_API_apagada_se_recupera_al_dia_siguiente()
    {
        var clock = new Clock(Utc(15, 39, 33)); var market = new Market(clock); var bridge = new Bridge { Late = true }; var c = Cycle(bridge, market, clock); await Full(c, clock, market); c.Dispose(); _cycles.Remove(c);
        bridge.Late = false; clock.At = Utc(21, 0, 0).AddDays(1); c = Cycle(bridge, market, clock); Assert.NotNull(c.NextWake(clock.At)); await c.RunAsync(false, null, default);
        Assert.Equal((-27.21, true), ((await Book(c)).Closed.Single().Position.RealizedPnl!.Value, (await Book(c)).Closed.Single().Costs.Final)); Assert.Null(c.NextWake(clock.At));
    }

    [Fact]
    public async Task Simulado_e_IBKR_no_se_suman_en_lo_realizado_y_el_freno_no_cambia()
    {
        var b = (await Replay()).Reloaded; var sim = b.Closed.Single() with { Broker = SimulatedBroker.Id }; sim = sim with { Position = sim.Position with { PositionId = "sim", RealizedPnl = 80 } };
        var r = PaperAccount.Results(b with { Closed = b.Closed.Append(sim).ToList() }, Utc(16, 0, 0));
        Assert.Equal((-27.21, 1, 52.79), (r.RealizedUsd, r.RealizedCloses, r.MonthCountedUsd)); Assert.Equal(new[] { ("ibkr-paper", -27.21), ("simulado", 80d) }, r.ByBroker.Select(x => (x.Broker, x.RealizedUsd)));
        // Cambiar de destino no deja sin pedir una comisión de IBKR.
        var owed = b.Closed.Single(); owed = owed with { Exit = owed.Exit! with { Fills = new() } }; Assert.Equal(Utc(15, 54, 10), PaperCycle.NextWake(new PaperBook { Broker = SimulatedBroker.Id, Closed = new() { owed } }, Utc(15, 54, 0), Utc(15, 54, 0)));
    }

    [Fact]
    public async Task Un_registro_que_falla_no_impide_abrir_ni_cerrar()
    {
        var clock = new Clock(Utc(15, 39, 33)); var market = new Market(clock) { Broken = true }; Assert.Equal(-27.21, (await Full(Cycle(new Bridge(), market, clock), clock, market)).Closed.Single().Position.RealizedPnl);
    }

    [Fact]
    public async Task Un_cierre_mas_caro_que_el_ancho_se_avisa_y_no_se_esconde()
    {
        var (c, clock, market, _) = await Held(); market.Shock = 6; clock.At = clock.At.AddMinutes(1); await c.CloseNowAsync((await Book(c)).Open!.Position.PositionId, default); var v = await c.ViewAsync(default);
        Assert.Contains("(5.00)", v.TicketState!.Warning!.Replace(',', '.')); Assert.True(v.TicketState.CanConfirm); Assert.Contains(v.Events, e => e.Title.Contains("paga de más"));
    }

    [Fact]
    public async Task El_registro_une_preparacion_orden_ejecucion_y_costos_con_lo_que_falta_y_su_motivo()
    {
        var clock = new Clock(Utc(15, 39, 33)); var market = new Market(clock) { Quoted = true }; var bridge = new Bridge { Late = true }; var c = Cycle(bridge, market, clock); var b = await Full(c, clock, market);
        bridge.Late = false; for (int i = 0; i < 2; i++) { clock.At = clock.At.AddSeconds(10); await c.RunAsync(false, null, default); } var x = Rows(); var p = b.Closed.Single();
        Assert.Equal(new[] { "decidir", "enviar", "ejecutar", "abrir", "preparar cierre", "cerrar", "ejecutar", "costos", "costos" }, x.Select(r => r.Moment)); Assert.All(x, r => Assert.Equal(2, r.V));
        Assert.Equal(x[0].TicketId, x[1].TicketId); Assert.Equal(x[4].TicketId, x[5].TicketId); Assert.Equal((p.Entry!.Ref, p.Exit!.Ref), (x[1].OrderRef, x[5].OrderRef)); Assert.Equal(p.Position.PositionId, x[5].PositionId);
        Assert.Equal((1.48, 1.48, "completa", 736.71), (x[1].Limit!.Value, x[1].NetAtMarket!.Value, x[1].Quality!.State, x[1].Spy!.Bid)); Assert.Equal((-1.70, -1.70), (x[5].Limit!.Value, x[5].NetAtMarket!.Value)); Assert.True(x[5].Mid > x[5].NetAtMarket);
        Assert.Equal(new[] { "SELL", "BUY", "SELL", "BUY" }, x[5].Legs.Select(l => l.Side)); Assert.All(x[5].Legs, l => Assert.True(l is { Bid: not null, Iv: not null, Vega: not null, AskSize: 12, Occ: not null, QuotedAt: not null })); Assert.Equal(4, x[5].Pairs.Count); Assert.Equal(3, x[5].Quality!.OldestQuoteSeconds);
        Assert.Equal((-1.70, false, 4), (x[6].Execution!.Net!.Value, x[6].Execution!.Final, x[6].Execution!.Fills.Count)); Assert.Empty(x[6].Legs); Assert.Equal("sin_lectura", x[6].Quality!.State); Assert.All(x.Skip(7), r => Assert.True(r.Execution!.Final));
    }

    [Fact]
    public async Task El_registro_separa_fechas_condicion_y_ejecucion_y_no_inventa_vinculos()
    {
        var clock = new Clock(Utc(15, 39, 33)); var market = new Market(clock) { Quoted = true }; await Full(Cycle(new Bridge(), market, clock), clock, market); var x = Rows(); var d = x[0].Dates!;
        Assert.Equal((null, "2027-01-15", "paper.salida_21_dte", "2027-01-15", "metodologia", null), (d.Chosen, d.MethodLimit, d.Rule, d.Planned, d.PlannedReason, d.ExecutedAt)); Assert.NotNull(d.RuleVersion);
        Assert.All(x.SelectMany(r => r.Legs), l => Assert.Equal(("2027-02-05", 1d, 100d), (l.Expiration, l.Quantity, l.Multiplier)));
        var watch = x.Single(r => r.Moment == "abrir").Signals!; Assert.Equal((null, false, false), (watch.UnderlyingTouched, watch.ConditionMet, watch.Executed));
        var sent = x.Single(r => r.Moment == "cerrar"); Assert.Equal((null, "MANUAL", false), (sent.Signals!.ConditionMet, sent.Signals.Condition, sent.Signals.Executed)); Assert.Null(sent.Links!.ResultId);
        var done = x.Last(r => r.Moment == "ejecutar"); Assert.True(done.Signals!.Executed); Assert.Equal(done.Execution!.ExecutedAt, done.Dates!.ExecutedAt); Assert.Equal(done.PositionId, done.Links!.ResultId);
        Assert.All(x, r => Assert.Equal((null, null, null, null, null), (r.Links!.ResearchId, r.Links.HypothesisId, r.Links.DecisionId, r.Links.Owner, r.Links.MandateId)));
    }

    [Fact]
    public async Task Con_una_pata_sin_precio_el_seguimiento_queda_con_null_y_motivo()
    {
        var (c, clock, market, _) = await Held(); market.Missing = true; clock.At = clock.At.AddMinutes(5); await c.RunAsync(false, null, default); var r = Rows()[^1];
        Assert.Equal("seguimiento", r.Moment); Assert.Null(r.NetAtMarket); Assert.Null(r.Pnl); Assert.Null(r.Spy); Assert.Null(r.Legs.Single(l => l.Strike == 768).Bid); Assert.Contains("768C: sin cotización", r.Quality!.Missing); Assert.Contains(r.Quality.Missing, m => m.StartsWith("spy"));
    }

    private List<PaperEvidence> Rows() => File.ReadAllLines(Path.Combine(_dir, "paper", "evidence.jsonl")).Select(l => JsonSerializer.Deserialize<PaperEvidence>(l, TradeFiles.Json)!).ToList();

    // ── La API y el puente verdaderos, por red, con un IBKR de mentira ──
    private sealed class Net : IHttpClientFactory { public HttpClient CreateClient(string name) => new(); }
    private sealed class BridgeFactAttribute : FactAttribute
    {
        public static readonly string? Folder = Find(); public static string Python => Path.Combine(Folder!, "..", "..", "dev", ".local", "ibkr-venv", "Scripts", "python.exe");
        private static string? Find() { for (var d = new DirectoryInfo(AppContext.BaseDirectory); d != null; d = d.Parent) if (Directory.Exists(Path.Combine(d.FullName, "galecore-ibkr-bridge"))) return Path.Combine(d.FullName, "galecore-ibkr-bridge"); return null; }
        public BridgeFactAttribute() { if (Folder == null || !File.Exists(Python)) Skip = "Falta el Python del puente (dev/.local/ibkr-venv)."; }
    }

    [BridgeFact]
    public async Task El_condor_completo_pasa_por_el_puente_verdadero()
    {
        var clock = new Clock(Utc(15, 39, 33)); var market = new Market(clock); Directory.CreateDirectory(Path.Combine(_dir, "paper"));
        using var process = System.Diagnostics.Process.Start(new System.Diagnostics.ProcessStartInfo(BridgeFactAttribute.Python) { WorkingDirectory = BridgeFactAttribute.Folder, RedirectStandardInput = true, RedirectStandardOutput = true, UseShellExecute = false, ArgumentList = { "fake_ibkr.py", Path.Combine(_dir, "paper"), "12", "3" } })!;
        try
        {
            string port = (await process.StandardOutput.ReadLineAsync())!; var c = Cycle(new Net(), market, clock, "http://127.0.0.1:" + port);
            async Task<(PaperBook Book, double Seconds)> Until(Func<PaperBook, bool> ready)
            {
                var watch = System.Diagnostics.Stopwatch.StartNew();
                while (true) { await c.RunAsync(false, null, default); var b = await Book(c); if (ready(b)) return (b, watch.Elapsed.TotalSeconds); Assert.True(watch.Elapsed.TotalSeconds < 40, "no llegó"); await Task.Delay(2000); clock.At = clock.At.AddSeconds(2); }
            }
            await Prepare(c); clock.At = Utc(15, 40, 20); var sent = System.Diagnostics.Stopwatch.StartNew(); await c.ConfirmAsync((await Book(c)).Ticket!.Id, default); Assert.NotNull((await Book(c)).Pending);
            // IBKR ejecuta a los 12 segundos: tiene que verse, como mucho, 5 después.
            var open = (await Until(b => b.Open != null)).Book.Open!; Assert.InRange(sent.Elapsed.TotalSeconds, 12, 17); Assert.Equal(1.49, open.Position.EntryCredit); Assert.Equal(new[] { 4.57, 4.06, 3.21, 2.23 }, open.Position.Legs.Select(l => l.EntryPrice));
            market.Closing = true; clock.At = Utc(15, 53, 2); await c.CloseNowAsync(open.Position.PositionId, default); clock.At = Utc(15, 53, 46); await c.ConfirmAsync((await Book(c)).Ticket!.Id, default);
            var shut = (await Until(b => b.Closed.Count == 1)).Book.Closed.Single(); Assert.Equal(1.70, shut.Position.ExitDebit);
            var end = (await Until(b => b.Closed.Single().Costs.Final)).Book.Closed.Single(); Assert.Equal((-27.21, 6.21), (end.Position.RealizedPnl!.Value, end.Costs.TotalUsd));
            Assert.Equal(Utc(21, 15, 0), c.NextWake(clock.At)); Assert.Equal("igual", (await c.ViewAsync(default)).Account?.State ?? "igual");
        }
        finally { process.StandardInput.Close(); if (!process.WaitForExit(5000)) process.Kill(); }
    }

    // ── Salidas ──
    [Fact]
    public async Task La_fecha_elegida_manda_si_es_anterior_y_avisa_aunque_falte_una_pata()
    {
        Assert.Equal(("2027-01-15", "2027-01-15", false), (PaperExitPlan.For(Exp, null).Effective, PaperExitPlan.For(Exp, "2027-01-20").Effective, PaperExitPlan.For(Exp, "2027-01-20").ByTrader));
        var clock = new Clock(Utc(15, 39, 33)); var market = new Market(clock); var bridge = new Bridge(); var c = Cycle(bridge, market, clock); await Prepare(c, "2026-12-29");
        var view = await c.ViewAsync(default); Assert.Equal(("2026-12-29", true), (view.TicketState!.ExitPlan!.Effective, view.TicketState.ExitPlan.ByTrader));
        clock.At = Utc(15, 40, 20); await c.ConfirmAsync((await Book(c)).Ticket!.Id, default); clock.At = Utc(15, 41, 20); await c.RunAsync(false, null, default); Assert.Null((await Book(c)).Open!.ExitDueSince);
        market.Missing = true; clock.At = Utc(15, 41, 20).AddDays(1); await c.RunAsync(false, null, default); var o = (await Book(c)).Open!;
        Assert.Equal("2026-12-29", o.ExitDueSince); Assert.Equal("OPEN", o.Position.Status); Assert.Contains("768C", o.Position.ValuationProblems!.Single()); Assert.Null((await Book(c)).Ticket);
        market.Missing = false; clock.At = clock.At.AddMinutes(5); await c.RunAsync(false, null, default); var t = (await Book(c)).Ticket!; Assert.Equal(("close", "TIME_EXIT"), (t.Kind, t.Reason));   // vuelve el precio: se prepara, no se cierra solo
        await Assert.ThrowsAsync<PracticeException>(() => Prepare(Cycle(bridge, market, clock), "2027-03-01"));
    }

    [Fact]
    public async Task Queda_lo_que_cotizaba_cada_pata_al_decidir_abrir_y_cerrar()
    {
        await Replay(); var rows = File.ReadAllLines(Path.Combine(_dir, "paper", "evidence.jsonl")).Select(l => JsonSerializer.Deserialize<PaperEvidence>(l, TradeFiles.Json)!).ToList();
        Assert.Equal(new[] { "decidir", "enviar", "ejecutar", "abrir", "preparar cierre", "cerrar", "ejecutar" }, rows.Select(r => r.Moment)); Assert.All(rows.Where(r => r.Moment != "ejecutar"), r => { Assert.Equal(4, r.Legs.Count); Assert.All(r.Legs, l => { Assert.NotNull(l.Bid); Assert.NotNull(l.Ask); Assert.NotNull(l.Iv); }); });
    }
}
