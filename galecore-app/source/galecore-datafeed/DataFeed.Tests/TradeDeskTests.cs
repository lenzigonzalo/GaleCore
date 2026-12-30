using DataFeed.Application.App.Ars;
using DataFeed.Application.App.Macro;
using DataFeed.Application.App.Runtime.Contracts;
using DataFeed.Application.App.Trade;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.Logging.Abstractions;
using Parquet.Serialization;
using Xunit;

namespace DataFeed.Tests;

/// <summary>Las cuentas del mandato con números a mano. Sin red ni archivos.</summary>
public sealed class TradeCapitalTests
{
    private static readonly CapitalBase Ten = new(10_000);
    private static CandidateLeg Leg(string side, string type, double strike, double? delta) => new() { Side = side, Type = type, Strike = strike, Expiration = "2027-02-05", Quantity = 1, Bid = 1, Ask = 1.02, Delta = delta };
    private static StructureView PutSpread(double costs = 0, double? shortDelta = -0.25) => new()
    {
        Structure = "put_credit_spread", Expiration = "2027-02-05", Dte = 39, Credit = 1, MidCredit = 1, MaxLoss = 400, MaxGain = 100, Costs = costs, Breakevens = new() { 719 },
        Legs = new() { Leg("SELL", "PUT", 720, shortDelta), Leg("BUY", "PUT", 715, -0.18) },
    };

    [Fact]
    public void Un_ano_de_eventos_se_pide_por_tramos_sin_huecos()
    {
        var from = new DateOnly(2025, 12, 24); var to = new DateOnly(2026, 12, 27); var spans = TradeLayers.Spans(from, to).ToList();
        Assert.Equal((from, to), (spans[0].From, spans[^1].To)); Assert.All(spans, s => Assert.True(s.To.DayNumber - s.From.DayNumber < 180));
        for (int i = 1; i < spans.Count; i++) Assert.Equal(spans[i - 1].To.AddDays(1), spans[i].From);
    }

    [Fact]
    public void A_credito_no_crea_patrimonio_y_el_control_tiene_igual_delta()
    {
        var i = TradeCapital.Impact(Ten, new(), PutSpread(), 1, 750);
        Assert.Equal((10_100d, -100d, 10_000d, 7d), (i.Structure.CashUsd, i.Structure.OptionsUsd, i.Structure.EquityUsd, i.Structure.Delta));
        Assert.Equal((400d, 4d), (i.AddedRiskUsd, i.AddedRiskPct)); Assert.Equal(719, i.Breakevens.Single());
        Assert.Equal((7, 5_250d, 4_750d, 10_000d), (i.Control.Quantity, i.Control.SharesUsd, i.Control.CashUsd, i.Control.EquityUsd)); Assert.Equal(0, i.DeltaResidual);
        Assert.Equal((10_000d, 0d), (i.Keep.EquityUsd, i.Keep.Delta));
        // Lo que no se sabe se dice; no aparece como cero.
        Assert.Contains(i.Size.Unverified, x => x.StartsWith("Margen")); Assert.Contains(i.Size.Unverified, x => x.Contains("sin definir")); Assert.NotNull(i.ScenarioProblem); Assert.All(i.Scenarios, s => Assert.Null(s.Structure));
    }

    [Fact]
    public void Comprar_acciones_no_figura_con_perdida_cero()
    {
        var i = TradeCapital.Impact(Ten, new(), PutSpread(), 1, 750); Assert.Equal(0, i.Keep.RiskUsd); Assert.Equal(400, i.Structure.RiskUsd); Assert.Null(i.Control.RiskUsd);
    }

    [Fact]
    public void Los_topes_del_mandato_son_controles_de_la_orden()
    {
        var v = PutSpread(4); var capital = new CapitalView(new(), "x", default, Ten, 10_000, 0, 0, 0, 0, 10_000, new(), null, new());
        Assert.Empty(TradeCapital.Checks(v, new(), capital));   // el ejemplo no es un mandato
        var tight = TradeCapital.Checks(v, new() { Version = 1, RiskPerTradeUsd = 300 }, capital); Assert.Contains(tight, c => !c.Ok && c.Name == "Mandato: por operación");
        Assert.All(TradeCapital.Checks(v, new() { Version = 1, RiskPerTradeUsd = 450, OpenRiskUsd = 500 }, capital), c => Assert.True(c.Ok, c.Name));
        Assert.Contains(TradeCapital.Checks(v, new() { Version = 1, ReserveUsd = 9_700 }, capital), c => !c.Ok);
        Assert.Contains(TradeCapital.Checks(v, new() { Version = 1 }, capital with { EquityUsd = null }), c => !c.Ok && c.Detail == "sin confirmar");
    }

    [Fact]
    public void A_dos_contratos_duplican_y_los_costos_bajan_el_patrimonio()
    {
        var two = TradeCapital.Impact(Ten, new(), PutSpread(), 2, 750);
        Assert.Equal((800d, 14d), (two.AddedRiskUsd, two.AddedDelta)); Assert.Equal(14, two.Control.Quantity); Assert.Equal("Faltan USD 500 de efectivo; no se financia.", two.Control.Problem);
        var paid = TradeCapital.Impact(Ten, new(), PutSpread(4), 1, 750);
        Assert.Equal((9_998d, 2d), (paid.Structure.EquityUsd, paid.Structure.CostsUsd));
    }

    [Fact]
    public void C_la_delta_se_suma_a_lo_que_ya_hay_y_no_se_financia_la_diferencia()
    {
        var i = TradeCapital.Impact(new(4_000, 8, 6_000, Delta: 8), new(), PutSpread(), 1, 750);
        Assert.Equal((10_000d, 8d, 15d), (i.Keep.EquityUsd, i.Keep.Delta, i.Structure.Delta)); Assert.Equal((7, -1_250d), (i.Control.Quantity, i.Control.CashUsd)); Assert.Contains("1250", i.Control.Problem);
    }

    [Fact]
    public void D_las_letras_no_son_efectivo()
    {
        var i = TradeCapital.Impact(new(3_000, BillsUsd: 7_000), new(), PutSpread(), 1, 750);
        Assert.Equal((10_000d, 3_100d, 7_000d), (i.Structure.EquityUsd, i.Structure.CashUsd, i.Structure.BillsUsd)); Assert.Equal("Faltan USD 2250 de efectivo; no se financia.", i.Control.Problem);
    }

    [Fact]
    public void Un_dato_faltante_no_es_cero()
    {
        var i = TradeCapital.Impact(Ten, new(), PutSpread(shortDelta: null), 1, 750);
        Assert.Null(i.AddedDelta); Assert.Null(i.Structure.Delta); Assert.Equal((0, "Falta la delta de una pata."), (i.Control.Quantity, i.Control.Problem));
        var unknown = TradeCapital.Impact(new(null), new(), PutSpread(), 1, 750);
        Assert.Null(unknown.Structure.EquityUsd); Assert.Null(unknown.AddedRiskPct); Assert.Equal(0, unknown.Size.Operable);
    }

    [Fact]
    public void G_el_saldo_del_broker_no_agranda_el_mandato()
    {
        var i = TradeCapital.Impact(Ten, new(), PutSpread(), 1, 750, broker: new(1_000_000, 1_000_000, 1_000_000, 0, 0, 1_000_000));
        Assert.Equal(4, i.AddedRiskPct); Assert.Equal((1, "Por operación"), (i.Size.ByRisk, i.Size.Binding));
        Assert.Equal(0, TradeCapital.Size(400, new(), 0, 10_000, null, new(1_000_000, 0, 300, null, null, null)).ByRisk);
    }

    [Fact]
    public void Tamano_por_el_tope_mas_chico_y_cero_si_ya_hay_posicion()
    {
        var m = new TradeMandate { RiskPerTradeUsd = 450, OpenRiskUsd = 1_000, ReserveUsd = 2_000 };
        var s = TradeCapital.Size(200, m, 700, 10_000, null, null);
        Assert.Equal((1, "Riesgo abierto", 1), (s.ByRisk, s.Binding, s.Operable));
        Assert.Equal((1, 0), (TradeCapital.Size(200, m, 700, 10_000, "Ya hay una posición u orden viva.", null).ByRisk, TradeCapital.Size(200, m, 700, 10_000, "Ya hay una posición u orden viva.", null).Operable));
        Assert.Equal(0, TradeCapital.Size(500.01, new(), 0, 10_000, null, null).ByRisk); Assert.Equal(1, TradeCapital.Size(500, new(), 0, 10_000, null, null).ByRisk);
        Assert.Equal(0, TradeCapital.Size(double.NaN, new(), 0, 10_000, null, null).Operable);
    }

    [Fact]
    public void H_un_reparto_no_puede_superar_el_total_y_reservar_no_es_invertir()
    {
        List<AllocationItem> Of(double shadow) => new() { new("Pasivo", 30_000, true), new("SPY", 10_000, true), new("SHADOW", shadow, false) };
        var ok = TradeCapital.Allocate(50_000, Of(10_000)); Assert.Null(ok.Problem); Assert.Equal((50_000d, 40_000d, 0d), (ok.AssignedUsd, ok.InvestedUsd, ok.UnassignedUsd));
        var over = TradeCapital.Allocate(50_000, Of(11_000)); Assert.Equal(1_000, over.ExcessUsd); Assert.NotNull(over.Problem);
    }

    // ── Método ──

    private static string ApiFiles()
    {
        for (var d = new DirectoryInfo(AppContext.BaseDirectory); d != null; d = d.Parent) if (Path.Combine(d.FullName, "DataFeed.Api", "Files") is var f && Directory.Exists(f)) return f;
        throw new DirectoryNotFoundException("DataFeed.Api/Files");
    }
    private static TradeMethod Card() => System.Text.Json.JsonSerializer.Deserialize<TradeMethod>(File.ReadAllText(Path.Combine(ApiFiles(), "Trade", "metodo_spy_ruptura.json")), TradeFiles.Json)!;
    private static List<DailyBar> Bars(params double[] last) => Enumerable.Range(0, 20).Select(i => 700d - i % 3).Concat(last).Select((c, i) => new DailyBar(new DateOnly(2026, 11, 2).AddDays(i).ToString("yyyy-MM-dd"), c, c, c, c, 1)).ToList();

    [Fact]
    public void La_ficha_repite_los_limites_vigentes()
    {
        var m = Card();
        Assert.Equal((PaperLimits.MinDte, PaperLimits.MaxDte, PaperLimits.ExitDte), ((int)m["minDte"], (int)m["maxDte"], (int)m["exitDte"])); Assert.Equal((PaperLimits.TakeProfitPct, PaperLimits.DebitStopPct), (m["takeProfitPct"], m["stopPct"]));
        Assert.All(m.Parameters, p => Assert.Contains(p.Origin, new[] { "regla", "evidencia", "supuesto" }));
    }

    [Fact]
    public void Ruptura_contra_los_veinte_cierres_previos_y_no_contra_el_propio()
    {
        var today = new DateOnly(2026, 11, 23); MethodCandidate some = new(new StructureView(), null, 1, 1);
        Assert.Equal("esperar", TradeMethods.Evaluate(Card(), Bars(700), 700, true, today, some).Verdict);   // igualar no es superar
        var up = TradeMethods.Evaluate(Card(), Bars(701), 702, true, today, some); Assert.Equal(("considerar", 700d), (up.Verdict, up.Now!.Level)); Assert.NotNull(up.LastPass); Assert.False(up.CalendarDay);
        Assert.Equal("esperar", TradeMethods.Evaluate(Card(), Bars(701), 699, true, today, some).Verdict); Assert.Equal("investigar", TradeMethods.Evaluate(Card(), Bars(701), 702, false, today, some).Verdict);
        Assert.Equal("esperar", TradeMethods.Evaluate(Card(), Bars(701), 702, true, today, new(null, "sin call", null, null)).Verdict);
        Assert.Equal("esperar", TradeMethods.Evaluate(Card(), Bars(701).Take(5).ToList(), 702, true, today, some).Verdict);
        Assert.True(TradeMethods.Evaluate(Card(), Bars(701), 702, true, new(2026, 12, 1), some).CalendarDay);
    }

    [Fact]
    public void Editar_la_ficha_no_sale_del_rango_y_marca_lo_cambiado_como_supuesto()
    {
        var m = TradeMethods.Edit(Card(), Card(), new Dictionary<string, double> { ["takeProfitPct"] = 40 }, DateTime.UtcNow);
        var p = m.Parameters.Single(x => x.Id == "takeProfitPct"); Assert.Equal((1, 40d, "supuesto"), (m.Version, p.Value, p.Origin));
        foreach (var (k, v) in new[] { ("exitDte", 5d), ("maxDte", 90), ("lookback", 20.5), ("otro", 1), ("delta", double.NaN) }) Assert.Throws<PracticeException>(() => TradeMethods.Edit(Card(), Card(), new Dictionary<string, double> { [k] = v }, DateTime.UtcNow));
    }

    // ── Historia ──

    [Fact]
    public void Lo_que_todavia_no_paso_no_tiene_numero()
    {
        var bars = Bars(710, 720); TradeDecision D(string id, int i, string kind = "esperar") => new() { Id = id, Kind = kind, Session = bars[i].Date, At = DateTime.UtcNow };
        var h = TradeDecisions.History(new() { D("a", 19), D("repetida", 19), D("b", 20), D("c", 21) }, bars);
        Assert.Null(h.Outcomes.Single(o => o.DecisionId == "c").After1Pct); Assert.All(h.Outcomes, o => Assert.Null(o.After20Pct));
        var one = h.Summary.Single(s => s.Sessions == 1); Assert.Equal((2, 2), (one.Cases, one.Up)); Assert.Null(h.Summary.Single(s => s.Sessions == 20).MedianPct);
    }

    // ── Capas ──

    [Fact]
    public void Una_capa_vieja_o_vacia_lo_dice()
    {
        var today = new DateOnly(2026, 12, 28); LayerPoint P(int ago, double v) => new(today.AddDays(-ago).ToString("yyyy-MM-dd"), v);
        TradeLayer Of(params LayerPoint[] p) => TradeLayers.Build("x", "X", "pb", p.ToList(), 0, "", "", "", null, today, 7);
        Assert.NotNull(Of().Problem); Assert.Null(Of().Last); Assert.Contains("20 días", Of(P(20, 1)).Problem);
        var ok = Of(P(6, 270), P(5, 271), P(4, 272), P(3, 273), P(2, 274), P(1, 281)); Assert.Null(ok.Problem); Assert.Equal((281d, 11d), (ok.Last, ok.Change5)); Assert.Null(ok.Percentile);
    }

    [Fact]
    public void Las_ruedas_que_vienen_saltan_feriados() => Assert.Equal(new[] { 1, 2, 3, 7, 8 }, TradeLayers.Ahead(new(2026, 12, 28), 8));   // 1/1 feriado, 2 y 3 fin de semana

    // ── Pesos ──

    private static readonly DateOnly Hoy = new(2026, 12, 28);
    private static PesosInput Sueldo(params PesosItem[] gastos) => new(2_000_000, "2026-12-28", "sueldo", gastos.ToList(), 300_000, "imprevistos", new(), "2027-01-31", null);

    [Fact]
    public void Sueldo_y_aguinaldo_dejan_un_millon()
    {
        var r = PesosPlan.Build(Sueldo(new PesosItem("Alquiler", 450_000, "2027-01-05"), new("Tarjeta", 250_000, "2027-01-10")), Hoy);
        Assert.Equal((700_000d, 1_000_000d, 0d), (r.CommittedArs, r.SurplusArs, r.ShortfallArs)); Assert.Null(r.ShortOn); Assert.Null(r.ReserveTouchedOn); Assert.Equal(1_300_000, r.Days[^1].BalanceArs);
    }

    [Fact]
    public void Con_mas_gastos_faltan_doscientos_mil_y_se_sabe_cuando()
    {
        var r = PesosPlan.Build(Sueldo(new PesosItem("Alquiler", 900_000, "2027-01-05"), new("Tarjeta", 1_000_000, "2027-01-10")), Hoy);
        Assert.Equal((0d, 200_000d, "2027-01-10"), (r.SurplusArs, r.ShortfallArs, r.ReserveTouchedOn)); Assert.Null(r.ShortOn); Assert.Empty(r.Alternatives);
        var worse = PesosPlan.Build(Sueldo(new PesosItem("Alquiler", 2_100_000, "2027-01-05")), Hoy); Assert.Equal((400_000d, "2027-01-05"), (worse.ShortfallArs, worse.ShortOn));
    }

    [Fact]
    public void Lo_no_cobrado_no_se_suma_y_una_fuente_caida_no_inventa_tasas()
    {
        var i = Sueldo() with { Pending = new() { new("Bono", 500_000, "2027-01-15") }, NeedBy = "2027-01-10" };
        var r = PesosPlan.Build(i, Hoy); Assert.Equal((1_700_000d, 500_000d), (r.SurplusArs, r.PendingArs)); Assert.Contains(r.Alternatives, a => a.Limit?.Contains("parcial") == true);
        var board = new MacroArgentinaResponse(); board.Blocks["tasas"] = new() { Ok = true, Data = new List<ArgentinaSeriesItem> { new() { Id = "plazoFijo30", Ok = true, Last = 30, Date = "2026-12-23" } } };
        board.Blocks["curvaPesos"] = new() { Ok = true, Source = "x", Data = new List<ArgentinaLetra> { new("S15E7", 100, 30, 34, 2.5m, "2027-01-15", 18, null) } };
        var with = PesosPlan.Build(i, Hoy, board); Assert.Null(with.Alternatives.Single(a => a.Name.StartsWith("Plazo")).ResultArs); Assert.Contains("Ninguna vence", with.Alternatives.Single(a => a.Name == "Letra del Tesoro").Limit);
        var later = PesosPlan.Build(i with { NeedBy = "2027-02-28" }, Hoy, board); Assert.Equal(41_918, later.Alternatives.Single(a => a.Name.StartsWith("Plazo")).ResultArs); Assert.NotNull(later.Alternatives.Single(a => a.Name == "Letra S15E7").ResultArs);
    }

    [Fact]
    public void No_se_reparte_mas_que_el_excedente()
    {
        var r = PesosPlan.Build(Sueldo(), Hoy); PesosPlan.Check(r, new() { new("Letra", 1_700_000) }, "motivo");
        Assert.Throws<PracticeException>(() => PesosPlan.Check(r, new() { new("Letra", 1_800_000) }, "motivo")); Assert.Throws<PracticeException>(() => PesosPlan.Check(r, new(), " "));
        Assert.Throws<PracticeException>(() => PesosPlan.Build(Sueldo() with { AvailableArs = double.NaN }, Hoy)); Assert.Throws<PracticeException>(() => PesosPlan.Build(Sueldo(new PesosItem("x", -5, null)), Hoy));
    }

    // ── Fotos ──

    [Fact]
    public async Task Las_mismas_patas_se_siguen_por_contrato_y_un_hueco_no_es_cero()
    {
        var dir = Directory.CreateTempSubdirectory("gc-fotos-").FullName;
        try
        {
            PhotoRow R(DateTime at, float strike, float? bid, float? ask) => new() { Symbol = $"SPY{strike}", Side = "P", Expiration = "2027-01-29", Settlement = "PM", Strike = strike, Multiplier = 100, Bid = bid, Ask = ask, SpotBid = 709, SpotAsk = 711, BatchUtcMs = new DateTimeOffset(at).ToUnixTimeMilliseconds() };
            async Task Save(string name, params PhotoRow[] rows) { await using var f = File.Create(Path.Combine(dir, name)); await ParquetSerializer.SerializeAsync(rows, f); }
            DateTime d1 = new(2026, 12, 21, 20, 40, 0, DateTimeKind.Utc), d2 = d1.AddDays(2);
            await Save("chain_SPY_20261221_204000Z.parquet", R(d1, 700, 2.00f, 2.10f), R(d1, 695, 1.00f, 1.10f)); await Save("chain_SPY_20261223_204000Z.parquet", R(d2, 700, 3.00f, 3.10f), R(d2, 695, null, null));
            await File.WriteAllTextAsync(Path.Combine(dir, "chain_SPY_20261224_150000Z.parquet"), "cortado");
            var photos = new ChainPhotos(new ConfigurationBuilder().AddInMemoryCollection(new Dictionary<string, string?> { ["Trade:PhotosDirectory"] = dir }).Build());
            var list = await photos.ListAsync(default); Assert.Equal(3, list.Count); Assert.Equal(2, list.Count(p => p.MarketOpen && p.Problem == null)); Assert.NotNull(list.Single(p => p.Id.Contains("1224")).Problem);
            Assert.Equal(new[] { "2026-12-22" }, ChainPhotos.Gaps(list, new(2026, 12, 24)));
            var follow = await photos.FollowAsync("2027-01-29", new List<StructureLeg> { new("SELL", "P", 700), new("BUY", "P", 695) }, "2026-12-21", default);
            Assert.Equal(2, follow.Count); Assert.Equal((1.10, 1.0), (follow[0].Close!.Value, follow[0].Mid!.Value)); Assert.Null(follow[1].Close); Assert.Contains("695P no cotiza", follow[1].Missing);
            Assert.Contains("690P no está en la foto", (await photos.FollowAsync("2027-01-29", new List<StructureLeg> { new("BUY", "P", 690) }, "2026-12-21", default))[0].Missing);
        }
        finally { Directory.Delete(dir, true); }
    }
}

/// <summary>El mandato y las decisiones contra el libro de Paper, con archivos en una carpeta temporal y un bróker de mentira.</summary>
public sealed partial class TradePaperAccountTests
{
    private static readonly Guid Ana = Guid.NewGuid(), Beto = Guid.NewGuid();

    private (TradeDesk Desk, PaperCycle Cycle, FakeBroker Broker, UserFiles Store) Desk(PaperBook book, Clock clock)
    {
        var broker = new FakeBroker(); var market = new FakeMarket(clock); var (cycle, files) = Cycle(broker, book, market, clock, Ana); var store = new UserFiles(files);
        return (new TradeDesk(new TradeStateService(market, files, NullLogger<TradeStateService>.Instance), market, cycle, store, new ConfigurationBuilder().Build(), null!, NullLogger<TradeDesk>.Instance, clock), cycle, broker, store);
    }
    private static DecisionRequest Wait(string id, string kind = "esperar") => new(id, kind, "alcista", "Espero la ruptura", "SPY cierra sobre 720", null, null, null, null);

    [Fact]
    public async Task B_la_perdida_abierta_es_gestion_y_no_habilita_otra_entrada()
    {
        var p = Position(Now.AddDays(-1)); p = p with { Position = p.Position with { EntryCredit = 1, LastSpreadValue = 1.60, LastValuedAt = Now } };
        var (desk, _, broker, _) = Desk(new PaperBook { Open = p }, new Clock(Now)); broker.Account = new(true, null, Held);
        var v = await desk.ViewAsync(Ana, default); var x = v.Capital.Positions.Single();
        // Con 1,30 de comisión al entrar y 1,30 estimada al salir: caja 10.098,70; valor −161,30; patrimonio 9.937,40, que es el capital más el resultado neto de la posición.
        Assert.Equal((10_098.70, -161.30, 9_937.40), (Math.Round(v.Capital.Base.CashUsd!.Value, 2), Math.Round(v.Capital.Base.OptionsUsd!.Value, 2), Math.Round(v.Capital.EquityUsd!.Value, 2))); Assert.Equal(PaperExecutions.Net(p, 1.60), x.PnlUsd); Assert.Equal((-62.6, 402.6, 340d), (x.PnlUsd, x.RiskAtOpenUsd, x.RemainingLossUsd));
        Assert.Equal(("expuesto", "Ya estás expuesto"), (v.Continuity.State, v.Continuity.Title));
        var draft = new DecisionRequest("r1", "borrador", "alcista", "otra", null, null, new("+50 %", "bajo 700", "2027-01-08", "Ana"), new() { new("put_credit_spread", "2027-01-29", 1, new(), 1, 400, 4, true) }, null);
        await Assert.ThrowsAsync<PracticeException>(() => desk.DecideAsync(Ana, draft, default)); Assert.Equal(0, broker.Submitted);
    }

    [Fact]
    public async Task E_esperar_queda_guardado_una_vez_y_se_retoma_con_la_misma_tesis()
    {
        var clock = new Clock(Now); var (desk, cycle, broker, store) = Desk(new PaperBook(), clock);
        Assert.Equal("libre", (await desk.ViewAsync(Ana, default)).Continuity.State);
        await desk.DecideAsync(Ana, Wait("r1"), default); await desk.DecideAsync(Ana, Wait("r1"), default);
        var one = store.Lines<TradeDecision>(Ana, "decisiones.jsonl").Items.Single(); Assert.Equal((1, "ibkr-paper", Now), (one.Version, one.Account, one.At));
        cycle.Dispose(); var again = Desk(new PaperBook(), clock);   // reinicio
        var v = await again.Desk.ViewAsync(Ana, default); Assert.Equal(("esperando", one.ThesisId), (v.Continuity.State, v.Continuity.ThesisId)); Assert.Equal("Seguimos esperando", v.Continuity.Title);
        await again.Desk.DecideAsync(Ana, Wait("r2"), default); var two = again.Store.Lines<TradeDecision>(Ana, "decisiones.jsonl").Items[^1]; Assert.Equal((one.ThesisId, 2), (two.ThesisId, two.Version));
        await again.Desk.DecideAsync(Ana, Wait("r3", "descartar"), default); Assert.Equal("libre", (await again.Desk.ViewAsync(Ana, default)).Continuity.State);
        await again.Desk.DecideAsync(Ana, Wait("r4"), default); Assert.NotEqual(one.ThesisId, again.Store.Lines<TradeDecision>(Ana, "decisiones.jsonl").Items[^1].ThesisId);
        Assert.Equal("libre", (await again.Desk.ViewAsync(Beto, default)).Continuity.State); Assert.Equal(0, broker.Submitted);
    }

    [Fact]
    public async Task Volver_a_entrar_despues_de_cerrar_es_otra_idea()
    {
        var clock = new Clock(Now); var (desk, cycle, _, store) = Desk(new PaperBook(), clock);
        await desk.DecideAsync(Ana, Wait("r1"), default); var one = store.Lines<TradeDecision>(Ana, "decisiones.jsonl").Items.Single();
        Assert.Equal(one.ThesisId, (await desk.ViewAsync(Ana, default)).Theses.Single().ThesisId);
        var closed = Position(Now); closed = closed with { Thesis = closed.Thesis with { ThesisId = one.ThesisId }, Position = closed.Position with { Status = "CLOSED", ExitAt = Now.AddHours(2), RealizedPnl = 40 } };
        cycle.Dispose(); clock.At = Now.AddHours(3); var after = Desk(new PaperBook { Closed = new() { closed } }, clock);
        var v = await after.Desk.ViewAsync(Ana, default); Assert.Equal("cerrada", v.Continuity.State); Assert.Null(v.Continuity.ThesisId); Assert.Empty(v.Theses);
        await after.Desk.DecideAsync(Ana, Wait("r2"), default); var two = after.Store.Lines<TradeDecision>(Ana, "decisiones.jsonl").Items[^1];
        Assert.NotEqual(one.ThesisId, two.ThesisId); Assert.Equal(1, two.Version);
    }

    [Fact]
    public async Task Con_una_espera_viva_se_puede_empezar_otra_idea_y_queda_de_donde_salio()
    {
        var (desk, _, _, store) = Desk(new PaperBook(), new Clock(Now));
        await desk.DecideAsync(Ana, Wait("r1"), default);
        await desk.DecideAsync(Ana, Wait("r2") with { NewThesis = true, Origin = new("volatilidad_spy", "chat1", "Prima de volatilidad") }, default);
        var all = store.Lines<TradeDecision>(Ana, "decisiones.jsonl").Items; Assert.NotEqual(all[0].ThesisId, all[1].ThesisId); Assert.Equal(1, all[1].Version);
        Assert.Null(all[0].Origin); Assert.Equal("chat1", all[1].Origin!.Chat);
        await Assert.ThrowsAsync<PracticeException>(() => desk.DecideAsync(Ana, Wait("r3") with { Origin = new(" ", null, null) }, default));
    }

    [Fact]
    public void Descartar_una_idea_no_tapa_la_espera_de_otra()
    {
        TradeDecision D(string id, string thesis, string kind, string direction, int day) => new() { Id = id, ThesisId = thesis, Account = "ibkr-paper", Kind = kind, Direction = direction, Reason = id, At = Now.AddDays(day), ReviewOn = kind == "esperar" ? "2027-01-05" : null };
        ContinuityView Go(DateOnly today, params TradeDecision[] all) => TradeDecisions.Continue(new PaperBook { Broker = "ibkr-paper" }, new AccountCheck("igual", "", Now), all, null, null, today);
        var wait = D("espera", "t1", "esperar", "alcista", 0); var no = D("no", "t2", "descartar", "bajista", 1);
        var v = Go(new(2026, 12, 29), wait, no); Assert.Equal("esperando", v.State); Assert.Equal("espera", v.Last!.Id); Assert.Equal("t1", v.ThesisId);
        Assert.Equal("cambio", Go(new(2027, 1, 5), wait, no).State);
        Assert.Equal("libre", Go(new(2026, 12, 29), wait, D("fin", "t1", "descartar", "alcista", 1)).State);
    }

    [Fact]
    public void Un_borrador_dice_si_SPY_se_movio_desde_que_se_guardo()
    {
        var draft = new TradeDecision { Id = "a", ThesisId = "t", Account = "ibkr-paper", Kind = "borrador", Direction = "neutral", Reason = "rango", At = Now, Spot = 738.24 };
        ContinuityView Go(double? spot) => TradeDecisions.Continue(new PaperBook { Broker = "ibkr-paper" }, new AccountCheck("igual", "", Now), new[] { draft }, null, spot, new(2026, 12, 29));
        Assert.Equal("SPY pasó de 738,24 a 741,94.", Assert.Single(Go(741.94).Changes)); Assert.Equal("borrador", Go(741.94).State);
        Assert.Empty(Go(738.24).Changes); Assert.Empty(Go(null).Changes);
    }

    [Fact]
    public void Lo_que_cambio_se_nombra()
    {
        var wait = new TradeDecision { Id = "a", ThesisId = "t", Account = "ibkr-paper", Kind = "esperar", Direction = "alcista", Reason = "espero", At = Now, Situations = new() { "vieja" } };
        var v = TradeDecisions.Continue(new PaperBook { Broker = "ibkr-paper" }, new AccountCheck("igual", "", Now), new[] { wait }, new[] { "prima" }, null, new(2026, 12, 28), new Dictionary<string, string> { ["prima"] = "Prima de volatilidad negativa" });
        Assert.Equal("cambio", v.State); Assert.Contains(v.Changes, c => c == "Nuevo: Prima de volatilidad negativa."); Assert.Contains(v.Changes, c => c == "Una situación dejó de estar.");
    }

    [Fact]
    public async Task Decisiones_simultaneas_no_se_pierden_y_un_renglon_cortado_no_tapa_a_los_demas()
    {
        var (desk, _, _, store) = Desk(new PaperBook(), new Clock(Now));
        await Task.WhenAll(Enumerable.Range(0, 12).Select(i => Task.Run(() => desk.DecideAsync(Ana, Wait("r" + i), default))));
        var all = store.Lines<TradeDecision>(Ana, "decisiones.jsonl").Items; Assert.Equal(12, all.Count); Assert.Single(all.Select(d => d.ThesisId).Distinct()); Assert.Equal(Enumerable.Range(1, 12), all.Select(d => d.Version).OrderBy(x => x));
        File.AppendAllText(Directory.GetFiles(_dir, "decisiones.jsonl", SearchOption.AllDirectories).Single(), "{\"id\":\"cor");
        await desk.DecideAsync(Ana, Wait("ultimo"), default);
        var (items, broken) = store.Lines<TradeDecision>(Ana, "decisiones.jsonl"); Assert.Equal((13, 1), (items.Count, broken));
    }

    [Fact]
    public async Task I_lo_incierto_se_concilia_antes_y_el_efectivo_queda_sin_confirmar()
    {
        var clock = new Clock(Now); var closed = Position(Now.AddDays(-3)); closed = closed with { Position = closed.Position with { Status = "CLOSED", ExitAt = Now, RealizedPnl = null } };
        var (desk, cycle, _, _) = Desk(new PaperBook { Closed = new() { closed } }, clock); desk.SaveMandate(Ana, new(0, 10_000, 300, 600, 0, null)); clock.At = Now.AddMinutes(1);
        var v = await desk.ViewAsync(Ana, default); Assert.Equal("conciliar", v.Continuity.State); Assert.NotNull(v.Capital.Problems);
        cycle.Dispose(); var pending = Desk(new PaperBook { Pending = Order("open") }, clock); Assert.Equal("Conciliar antes de continuar", (await pending.Desk.ViewAsync(Ana, default)).Continuity.Title);
    }

    [Fact]
    public void Un_cierre_sin_resultado_no_vale_cero()
    {
        var c = Position(Now.AddDays(-3)); c = c with { Position = c.Position with { Status = "CLOSED", ExitAt = Now, RealizedPnl = null } }; var m = new TradeMandate { Version = 1, StartedAt = Now.AddDays(-5) };
        var v = TradeCapital.View(m, new PaperBook { Broker = "ibkr-paper", Closed = new() { c } }, Now); Assert.Null(v.EquityUsd); Assert.Null(v.RealizedUsd); Assert.NotEmpty(v.Problems);
        c = c with { Position = c.Position with { RealizedPnl = -80 } }; m = m with { Moves = new() { new("a", Now, 500, "caja", "SPY", "aporte") } };
        v = TradeCapital.View(m, new PaperBook { Broker = "ibkr-paper", Closed = new() { c } }, Now); Assert.Equal((10_420d, -80d, 500d), (v.EquityUsd, v.RealizedUsd, v.ContributedUsd));
        Assert.Equal(10_500, TradeCapital.View(m with { StartedAt = Now.AddDays(1) }, new PaperBook { Broker = "ibkr-paper", Closed = new() { c } }, Now).EquityUsd);   // anterior al mandato: no es suyo
    }

    [Fact]
    public void El_mandato_solo_achica_limites_y_no_pisa_otra_version()
    {
        var (desk, _, _, _) = Desk(new PaperBook(), new Clock(Now)); Assert.True(desk.Mandate(Ana).Example);
        foreach (var bad in new MandateEdit[] { new(0, 0, null, null, 0, null), new(0, 10_000, 501, null, 0, null), new(0, 10_000, null, 10_001, 0, null), new(0, 10_000, null, null, 500, " "), new(0, double.NaN, null, null, 0, null), new(3, 10_000, null, null, 0, null) })
            Assert.Throws<PracticeException>(() => desk.SaveMandate(Ana, bad));
        Assert.Throws<PracticeException>(() => desk.Move(Ana, new("a", default, 500, "caja", "SPY", "aporte")));
        desk.SaveMandate(Ana, new(0, 10_000, 400, 800, 1_000, "margen de error")); var move = new CapitalMove("a", default, 500, "caja", "SPY", "aporte", "2099-01-31"); desk.Move(Ana, move); Assert.Equal("2099-01-31", desk.Mandate(Ana).Moves[0].Until);
        Assert.Throws<PracticeException>(() => desk.Move(Ana, move with { Id = "vieja", Until = "2020-01-01" }));
        Assert.Equal((2, 1), (desk.Move(Ana, move).Version, desk.Mandate(Ana).Moves.Count)); Assert.Throws<PracticeException>(() => desk.Move(Ana, move with { Id = "b", Usd = -20_000 })); Assert.True(desk.Mandate(Beto).Example);
    }

    // ── Acciones sobre lo que está a la vista ──

    [Fact]
    public async Task Cancelar_destrabar_cerrar_y_desbloquear_no_tocan_otra_cosa()
    {
        var (c, broker, _, _) = Live(new PaperBook { Pending = Order("open") }); broker.Next = new("cancelled", null, null, null);
        await Assert.ThrowsAsync<PracticeException>(() => c.CancelPendingAsync(default, "GCT-otra")); await Assert.ThrowsAsync<PracticeException>(() => c.ResolvePendingAsync(default, "GCT-otra")); Assert.Equal(0, broker.Cancels); Assert.True(c.HasPending);
        await c.CancelPendingAsync(default, "GCT-0123456789ab"); Assert.False(c.HasPending); c.Dispose();
        var (open, _, _, _) = Live(OpenBook); await Assert.ThrowsAsync<PracticeException>(() => open.ClosedOutsideAsync(1, default, "otra")); Assert.NotNull((await open.ViewAsync(default)).Book.Open); open.Dispose();
        var (blocked, _, _, _) = Live(new PaperBook { Blocked = new("acciones", "x", Now) }); await Assert.ThrowsAsync<PracticeException>(() => blocked.UnblockAsync(default, seenAt: Now.AddMinutes(-5))); Assert.NotNull((await blocked.ViewAsync(default)).Book.Blocked);
        await blocked.UnblockAsync(default, seenAt: Now); Assert.Null((await blocked.ViewAsync(default)).Book.Blocked);
    }
}
