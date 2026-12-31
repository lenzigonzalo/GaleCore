using DataFeed.Application.App.Trade;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.Logging.Abstractions;
using Xunit;

namespace DataFeed.Tests;

/// <summary>El libro Paper tiene dueño (WS-0157, F13): sale de quién confirmó y, si no se sabe, nadie opera. Personas, posición y precios inventados. Las rutas, con dos personas y la clave de API, están en e2e/test_e2e.py.</summary>
public sealed partial class TradePaperAccountTests
{
    private static readonly Guid Caro = Guid.NewGuid();
    private static PaperBook Opened => new() { Seq = 7, Open = Position(Now.AddDays(-1)), EntryDates = new() { "2026-12-22" } };
    private string Paper(string name) => Path.Combine(_dir, "paper", name);

    /// <summary>Deja en la bitácora una confirmación de cada uno; null: de cuando no se anotaba quién.</summary>
    private void Confirmed(string file, params Guid?[] who)
    {
        Directory.CreateDirectory(Path.GetDirectoryName(Paper(file))!);
        foreach (var w in who) File.AppendAllText(Paper(file), System.Text.Json.JsonSerializer.Serialize(new PaperEvent(Now.AddDays(-1), "abcd1234", "Riesgo", "ok", "Confirmada por el trader", null, null, null, w?.ToString()), TradeFiles.Json) + "\n");
    }

    [Fact]
    public void El_dueno_sale_de_quien_confirmo_y_no_de_quien_entra_primero()
    {
        Guid[] none = Array.Empty<Guid>(), ana = { Ana }, both = { Ana, Beto };
        PaperOwner Of(string? configured, Guid[] confirmed, bool unnamed = false, bool used = true, string? written = null) => PaperOwner.Of(configured, written, confirmed, unnamed, used);
        Assert.Equal(Ana, Of(null, ana).UserId);
        Assert.All(new[] { Of(null, both), Of(null, ana, unnamed: true), Of(null, none), Of(null, none, used: false), Of(Caro.ToString(), both), Of("alguien", ana), Of(Guid.Empty.ToString(), none) }, o => { Assert.Null(o.UserId); Assert.NotNull(o.Why); Assert.All(new[] { Ana, Beto, Caro }, u => Assert.Contains($"setx Trade__PaperOwner {u}", o.For(u, true).Step)); });
        Assert.Equal(Beto, Of(Beto.ToString(), both).UserId); Assert.Equal(Ana, Of(Ana.ToString(), ana, unnamed: true).UserId); Assert.Equal(Beto, Of(Beto.ToString(), none, used: false).UserId);
        Assert.Equal(Ana, Of(null, ana, written: Ana.ToString()).UserId);
        // La clave general no es de nadie, y a quien no confirmó no se le dice que hay algo abierto.
        Assert.Equal("trade_person_required", Of(null, ana).For(null, true).Code); Assert.Null(Of(null, ana).For(Ana, true).Denied); var other = Of(null, ana).For(Beto, true); Assert.Equal((PaperOwner.Unconnected, "trade_not_owner"), (other.Denied, other.Code));
        const string open = "Hay una posición u orden abierta"; Assert.Contains(open, Of(null, both).For(Ana, true).Text); Assert.DoesNotContain(open, Of(null, both).For(Ana, false).Text); Assert.DoesNotContain(open, Of(null, both).For(Caro, true).Text); Assert.DoesNotContain(Beto.ToString(), Of(null, both).For(Ana, true).Denied);
        // De antes de que se guardara quién confirmó: puede ser de cualquiera de los que entren, y a todos se les dice qué pasa y qué hacer.
        var old = Of(null, none, unnamed: true).For(Caro, true); Assert.Contains("todavía no guardaba quién fue", old.Text); Assert.Contains(open, old.Text); Assert.Equal("trade_owner_undefined", old.Code);
    }

    [Fact]
    public async Task Un_libro_anterior_queda_para_quien_confirmo_con_copia_y_sin_cambiar_nada_mas()
    {
        Confirmed("journal-20261201000000.jsonl", Ana); File.AppendAllText(Paper("journal-20261201000000.jsonl"), "{\"title\":\"Enviando la orden\",\"actor\":\"ciclo\",\"runId\":\"x\"}\n");
        var clock = new Clock(Now); var broker = new FakeBroker { Account = new(true, null, Held) }; var (c, files) = Cycle(broker, Opened, new FakeMarket(clock), clock); var before = File.ReadAllBytes(Paper("book.json"));
        Assert.Null(c.Denied(Ana)); Assert.NotNull(c.Denied(Beto)); Assert.Equal(before, File.ReadAllBytes(Paper("book.json")));   // mirar no escribe
        var mine = await c.ViewAsync(Ana, default); Assert.True(mine.Access.Mine); Assert.NotNull(mine.Book.Open);
        var other = await c.ViewAsync(Beto, default); Assert.Equal((false, PaperOwner.Unconnected), (other.Access.Mine, other.Access.Text)); Assert.Null(other.Book.Open); Assert.Empty(other.Events); Assert.Empty(other.Brokers); Assert.False(other.Capabilities.Open.Can);
        var json = System.Text.Json.JsonSerializer.Serialize(other, TradeFiles.Json); Assert.DoesNotContain(mine.Book.Open!.Position.PositionId, json); Assert.DoesNotContain("GCT-", json); Assert.DoesNotContain(Ana.ToString(), json);

        await c.RunAsync(false, null, default);   // el ciclo, sin nadie conectado, sigue la posición y deja escrito el dueño
        var after = files.Read<PaperBook>(Paper("book.json"))!; Assert.Equal(Ana.ToString(), after.Owner); Assert.NotNull(after.Open!.Position.LastValuedAt);
        var copy = Directory.GetFiles(Path.Combine(_dir, "paper"), "book-antes-del-dueno-*.json").Single(); Assert.Equal(before, File.ReadAllBytes(copy));
        await c.RunAsync(false, null, default); Assert.Single(Directory.GetFiles(Path.Combine(_dir, "paper"), "book-antes-del-dueno-*.json"));
        // La vuelta: con la copia restaurada se deduce lo mismo.
        c.Dispose(); File.Copy(copy, Paper("book.json"), true); var (again, _) = Cycle(broker, null, new FakeMarket(clock), clock); Assert.Null(again.Denied(Ana)); Assert.NotNull(again.Denied(Beto));
    }

    [Fact]
    public async Task Con_dos_que_confirmaron_nadie_opera_el_ciclo_sigue_y_lo_resuelve_la_configuracion()
    {
        Confirmed("journal.jsonl", Ana, Beto); var clock = new Clock(Now); var broker = new FakeBroker { Account = new(true, null, Held) }; var (c, files) = Cycle(broker, Opened, new FakeMarket(clock), clock);
        foreach (var u in new Guid?[] { Ana, Beto, Caro, null }) { Assert.NotNull(c.Denied(u)); Assert.Null((await c.ViewAsync(u, default)).Book.Open); }
        await c.RunAsync(false, null, default); var b = files.Read<PaperBook>(Paper("book.json"))!; Assert.Null(b.Owner); Assert.NotNull(b.Open!.Position.LastValuedAt); c.Dispose();
        var (bad, _) = Cycle(broker, null, new FakeMarket(clock), clock, Caro); Assert.All(new[] { Ana, Beto, Caro }, u => Assert.NotNull(bad.Denied(u))); bad.Dispose();
        var (ok, _) = Cycle(broker, null, new FakeMarket(clock), clock, Beto); Assert.Null(ok.Denied(Beto)); Assert.NotNull(ok.Denied(Ana));
    }

    /// <summary>El libro que se abrió antes del 24/12 a las 13:12: confirmado, sin nombre y, en el archivo, sin la clave del dueño.</summary>
    [Theory, InlineData(true), InlineData(false)]
    public async Task Un_libro_viejo_sin_nombres_se_resuelve_con_un_paso_y_su_dueno_puede_cerrar(bool open)
    {
        Confirmed("journal.jsonl", new Guid?[] { null }); var clock = new Clock(Now); var broker = new FakeBroker { Account = new(true, null, open ? Held : new()) }; var market = new FakeMarket(clock);
        var node = System.Text.Json.JsonSerializer.SerializeToNode((open ? Opened : Opened with { Open = null }) with { Broker = "ibkr-paper" }, TradeFiles.Json)!.AsObject(); node.Remove("owner"); File.WriteAllText(Paper("book.json"), node.ToJsonString());
        var (c, _) = Cycle(broker, null, market, clock); var v = await c.ViewAsync(Ana, default); Assert.Equal("sin_definir", v.Access.State); Assert.Null(v.Book.Open); Assert.Equal(open, v.Access.Text!.Contains("Hay una posición")); Assert.Contains($"setx Trade__PaperOwner {Ana}", v.Access.Step); c.Dispose();
        var (ok, _) = Cycle(broker, null, market, clock, Ana); v = await ok.ViewAsync(Ana, default); Assert.True(v.Access.Mine); Assert.Equal(open, v.Book.Open != null); Assert.Equal("ajena", (await ok.ViewAsync(Beto, default)).Access.State);
        if (!open) return;
        await ok.CloseNowAsync(v.Book.Open!.Position.PositionId, default); broker.Next = new("filled", -0.6, "x", null); broker.Account = new(true, null, Held); await ok.ConfirmAsync((await ok.ViewAsync(Ana, default)).Book.Ticket!.Id, default);
        v = await ok.ViewAsync(Ana, default); Assert.Null(v.Book.Open); Assert.Single(v.Book.Closed); Assert.Equal(Ana.ToString(), v.Book.Owner);
    }

    /// <summary>Sin saber de quién es, el ciclo hace lo mismo que siempre: en IBKR prepara el cierre y lo deja para confirmar; en el simulado, que no pide confirmación, cierra.</summary>
    [Theory, InlineData(false), InlineData(true)]
    public async Task Sin_dueno_definido_el_ciclo_cuida_y_cierra_igual(bool simulated)
    {
        Confirmed("journal.jsonl", Ana, Beto); var clock = new Clock(Now); var market = new FakeMarket(clock); var broker = new FakeBroker { Account = new(true, null, Held) };
        var files = new TradeFiles(new ConfigurationBuilder().AddInMemoryCollection(new Dictionary<string, string?> { ["Trade:DataDirectory"] = _dir }).Build(), NullLogger<TradeFiles>.Instance); string id = simulated ? SimulatedBroker.Id : "ibkr-paper";
        files.Write(Paper("book.json"), Opened with { Broker = id, Open = Opened.Open! with { Broker = id } });
        var c = new PaperCycle(new TradeStateService(market, files, NullLogger<TradeStateService>.Instance), market, files, new IPaperBroker[] { broker, new SimulatedBroker() }, NullLogger<PaperCycle>.Instance, clock); _cycles.Add(c); Assert.Equal("sin_definir", c.Access(Ana).State);
        market.Short = 4.00; await c.RunAsync(false, null, default); clock.At = clock.At.AddSeconds(30); await c.RunAsync(false, null, default);   // la pérdida límite, con sus dos lecturas
        var b = files.Read<PaperBook>(Paper("book.json"))!; Assert.Null(b.Owner); Assert.Equal(0, broker.Submitted);
        if (simulated) { Assert.Null(b.Open); Assert.Equal("STOP_LOSS", b.Closed.Single().Position.ExitReason); return; }
        Assert.Equal(("close", "STOP_LOSS"), (b.Ticket!.Kind, b.Ticket.Reason)); c.Dispose();
        var (ok, _) = Cycle(broker, null, market, clock, Ana); broker.Next = new("filled", -3.6, "x", null); await ok.ConfirmAsync(b.Ticket.Id, default); Assert.Single((await ok.ViewAsync(Ana, default)).Book.Closed);   // lo que dejó preparado lo confirma quien resulta ser el dueño
    }

    [Fact]
    public async Task Al_que_no_es_dueno_la_mesa_le_sirve_igual_pero_sin_la_cuenta()
    {
        var (desk, cycle, broker, _) = Desk(Opened, new Clock(Now)); broker.Account = new(true, null, Held) { Balances = new(12345, 23456, 34567, 0, 0, 0) };
        var a = await desk.ViewAsync(Ana, default); Assert.Single(a.Capital.Positions); Assert.True(a.Access.Mine);
        var b = await desk.DecideAsync(Beto, Wait("de-beto"), default); Assert.Empty(b.Capital.Positions); Assert.Null(b.Capital.Broker); Assert.False(b.Access.Mine); Assert.Equal(0, b.Capital.Base.OpenRiskUsd); Assert.Equal("de-beto", b.Continuity.Last!.RequestId);
        Assert.Null(cycle.FirstEntryAt(Beto)); Assert.NotNull(cycle.FirstEntryAt(Ana));
        var search = new TradeSearchService(null!, null!, cycle, desk, NullLogger<TradeSearchService>.Instance, new Clock(Now)); var read = await search.LedgerAsync(Beto, default);
        Assert.Null(read.Book); Assert.Null(read.Balances); Assert.Equal(PaperOwner.Unconnected, read.Unconnected); Assert.NotNull((await search.LedgerAsync(Ana, default)).Book);
        Assert.Contains(PaperOwner.Unconnected, PaperEntry.Blocks(Spread, null!, new(Now, 700, Array.Empty<ReviewQuote?>(), "prueba"), read, Now));
        var process = await cycle.ProcessAsync(Beto, default); Assert.Equal((null, null, 0L), (process.NextWakeAt, process.Bridge, process.RecordsBytes));
    }
}
