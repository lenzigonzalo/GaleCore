using DataFeed.Application.App.Brokers;
using DataFeed.Application.Data.Tastytrade.AccountBalances;
using DataFeed.Application.Data.Tastytrade.AccountPositions;
using DataFeed.Infrastructure.Providers.Ibkr;
using DataFeed.Infrastructure.Providers.Iol;
using DataFeed.Infrastructure.Providers.Tastytrade;
using Microsoft.Extensions.Logging.Abstractions;

namespace DataFeed.Tests;

/// <summary>WS-0120 — foto diaria de la cartera: qué se guarda, operaciones aproximadas, efectivo ocioso, historia, exposición y «correr como».</summary>
public class PortfolioHistoryTests
{
    private static readonly Guid User = Guid.NewGuid();
    private static readonly DateOnly D1 = new(2026, 12, 1);
    private static readonly DateOnly D2 = new(2026, 12, 2);
    private static readonly DateOnly D3 = new(2026, 12, 3);

    // ── armado de fotos de prueba ──────────────────────────────────────────────────────────────────────────────

    private static ConsolidatedPositionView Pos(string broker, string symbol, decimal qty, decimal price, string currency = "USD", decimal? usdPerUnit = null) =>
        new()
        {
            Broker = broker, Account = "A1", Symbol = symbol, Type = "Equity", Quantity = qty, LastPrice = price, Currency = currency,
            MarketValue = qty * price, MarketValueUsd = qty * (usdPerUnit ?? price),
        };

    private static ConsolidatedCashView Cash(string broker, decimal amount, string currency = "USD", decimal? usd = null) =>
        new() { Broker = broker, Account = "A1", Currency = currency, Amount = amount, AmountUsd = usd ?? amount };

    private static SnapshotRecord Snap(DateOnly date, string broker, string status, List<ConsolidatedPositionView>? positions = null, List<ConsolidatedCashView>? cash = null)
    {
        var slice = new BrokerSliceView { Id = broker, Name = broker, Status = status };
        slice.TotalUsd = (positions ?? new()).Sum(p => p.MarketValueUsd ?? 0m) + (cash ?? new()).Sum(c => c.AmountUsd ?? 0m);
        var response = PortfolioConsolidator.Combine(DateTime.UtcNow, null, new[] { new SliceData(slice, positions ?? new(), cash ?? new()) });
        return PortfolioHistory.PlanRows(User, date, response).Single();
    }

    // ── qué se guarda ──────────────────────────────────────────────────────────────────────────────────────────

    [Fact]
    public void Guarda_ok_partial_error_e_invalid_y_nada_de_los_otros_estados()
    {
        var slices = new[]
        {
            new SliceData(new BrokerSliceView { Id = "tastytrade", Status = "ok", TotalUsd = 5000m }, new() { Pos("tastytrade", "SPY", 10, 500) }, new() { Cash("tastytrade", 100) }),
            new SliceData(new BrokerSliceView { Id = "iol", Status = "partial", TotalUsd = 10m }, new() { Pos("iol", "GGAL", 1, 10) }, new()),
            new SliceData(new BrokerSliceView { Id = "ibkr", Status = "error", Message = "caído" }, new(), new()),
        };
        var response = PortfolioConsolidator.Combine(DateTime.UtcNow, new FxView { Rate = 1200m }, slices);
        response.Brokers.Add(new BrokerSliceView { Id = "x1", Status = "invalid" });
        response.Brokers.Add(new BrokerSliceView { Id = "x2", Status = "excluded" });
        response.Brokers.Add(new BrokerSliceView { Id = "x3", Status = "soon" });
        response.Brokers.Add(new BrokerSliceView { Id = "x4", Status = "missing" });

        var rows = PortfolioHistory.PlanRows(User, D1, response);

        Assert.Equal(new[] { "tastytrade", "iol", "ibkr", "x1" }, rows.Select(r => r.BrokerId));
        Assert.All(rows, r => Assert.Equal(D1, r.Date));
        var tasty = PortfolioHistory.ParsePayload(rows[0]);
        Assert.Equal(5000m, tasty.TotalUsd);
        Assert.Single(tasty.Positions);
        Assert.Equal("SPY", tasty.Positions[0].Symbol);
        Assert.Single(tasty.Cash);
        Assert.Equal(1200m, tasty.Fx!.Rate);
        // Un broker caído se guarda con su estado y sin posiciones: no es «vendió todo».
        var caido = PortfolioHistory.ParsePayload(rows.Single(r => r.BrokerId == "ibkr"));
        Assert.Equal("error", rows.Single(r => r.BrokerId == "ibkr").Status);
        Assert.Empty(caido.Positions);
        Assert.Empty(caido.Cash);
    }

    [Fact]
    public void La_foto_toca_en_dia_habil_y_desde_las_17_de_Nueva_York()
    {
        // Diciembre: Nueva York es UTC-5. Jueves 3/12.
        Assert.Null(PortfolioSnapshotRunner.DueDate(new DateTimeOffset(2026, 12, 3, 21, 59, 0, TimeSpan.Zero)));   // 16:59 NY
        Assert.Equal(D3, PortfolioSnapshotRunner.DueDate(new DateTimeOffset(2026, 12, 3, 22, 0, 0, TimeSpan.Zero))); // 17:00 NY
        Assert.Equal(D3, PortfolioSnapshotRunner.DueDate(new DateTimeOffset(2026, 12, 4, 4, 0, 0, TimeSpan.Zero)));  // 23:00 NY, ya es 4/12 en UTC
        Assert.Null(PortfolioSnapshotRunner.DueDate(new DateTimeOffset(2026, 12, 5, 23, 0, 0, TimeSpan.Zero)));     // sábado
        Assert.Null(PortfolioSnapshotRunner.DueDate(new DateTimeOffset(2026, 12, 6, 23, 0, 0, TimeSpan.Zero)));     // domingo
    }

    // ── operaciones aproximadas ────────────────────────────────────────────────────────────────────────────────

    [Fact]
    public void Changes_marca_alta_baja_y_cambio_con_el_precio_de_la_foto()
    {
        var antes = new[] { Snap(D1, "tastytrade", "ok", new() { Pos("tastytrade", "SPY", 10, 500), Pos("tastytrade", "QQQ", 5, 400), Pos("tastytrade", "GLD", 3, 200) }) };
        var despues = new[] { Snap(D2, "tastytrade", "ok", new() { Pos("tastytrade", "SPY", 14, 510), Pos("tastytrade", "GLD", 3, 205), Pos("tastytrade", "NVDA", 2, 100) }) };

        var r = PortfolioHistory.Changes(D1, antes, D2, despues);

        Assert.Equal("2026-12-01", r.From);
        Assert.Equal("2026-12-02", r.To);
        Assert.Contains("Aproximado", r.Note);
        Assert.Equal(3, r.Changes.Count); // GLD no cambió de cantidad
        var spy = r.Changes.Single(c => c.Symbol == "SPY");
        Assert.Equal("cambio", spy.Kind);
        Assert.Equal((10m, 14m, 4m), (spy.QuantityBefore, spy.QuantityAfter, spy.Difference));
        Assert.Equal(510m, spy.Price);
        Assert.Equal(2040m, spy.AmountUsd);
        var qqq = r.Changes.Single(c => c.Symbol == "QQQ");
        Assert.Equal("baja", qqq.Kind);
        Assert.Equal(400m, qqq.Price); // cerrada: el precio es el de la foto «from»
        Assert.Equal(-2000m, qqq.AmountUsd);
        Assert.Equal("alta", r.Changes.Single(c => c.Symbol == "NVDA").Kind);
        Assert.Empty(r.Skipped);
    }

    [Fact]
    public void Changes_un_broker_caido_no_se_lee_como_vendio_todo()
    {
        var antes = new[]
        {
            Snap(D1, "tastytrade", "ok", new() { Pos("tastytrade", "SPY", 10, 500) }),
            Snap(D1, "iol", "ok", new() { Pos("iol", "GGAL", 100, 5) }),
        };
        var despues = new[]
        {
            Snap(D2, "tastytrade", "ok", new() { Pos("tastytrade", "SPY", 10, 500) }),
            Snap(D2, "iol", "error"),
        };

        var r = PortfolioHistory.Changes(D1, antes, D2, despues);

        Assert.Empty(r.Changes);
        var salteado = Assert.Single(r.Skipped);
        Assert.Equal("iol", salteado.Broker);
        Assert.Contains("error", salteado.Reason);
    }

    [Fact]
    public void Changes_un_broker_sin_foto_en_una_de_las_fechas_se_lista_como_salteado()
    {
        var antes = new[] { Snap(D1, "tastytrade", "ok", new() { Pos("tastytrade", "SPY", 10, 500) }) };
        var despues = new[]
        {
            Snap(D2, "tastytrade", "ok", new() { Pos("tastytrade", "SPY", 10, 500) }),
            Snap(D2, "ibkr", "ok", new() { Pos("ibkr", "AAPL", 5, 200) }), // conectado entre las dos fotos: no es una compra
        };

        var r = PortfolioHistory.Changes(D1, antes, D2, despues);

        Assert.Empty(r.Changes);
        Assert.Equal("ibkr", Assert.Single(r.Skipped).Broker);
    }

    [Fact]
    public void Changes_cortos_de_Tastytrade_con_cantidad_positiva_y_valor_negativo_cuentan_con_signo()
    {
        var corto = new ConsolidatedPositionView { Broker = "tastytrade", Symbol = "TSLA", Quantity = 2m, LastPrice = 300m, Currency = "USD", MarketValue = -600m, MarketValueUsd = -600m };
        var antes = new[] { Snap(D1, "tastytrade", "ok") };
        var despues = new[] { Snap(D2, "tastytrade", "ok", new() { corto }) };

        var c = PortfolioHistory.Changes(D1, antes, D2, despues).Changes.Single();

        Assert.Equal(-2m, c.Difference);
        Assert.Equal(-600m, c.AmountUsd);
    }

    [Fact]
    public void Changes_el_monto_pasa_a_dolares_con_el_valor_de_la_posicion()
    {
        // Un CEDEAR en pesos: precio 12.000 ARS, MEP 1.200 → 10 USD por unidad.
        var antes = new[] { Snap(D1, "iol", "ok") };
        var despues = new[] { Snap(D2, "iol", "ok", new() { Pos("iol", "SPY", 3, 12000m, "ARS", usdPerUnit: 10m) }) };

        var c = PortfolioHistory.Changes(D1, antes, D2, despues).Changes.Single();

        Assert.Equal(30m, c.AmountUsd);
        Assert.Equal(12000m, c.Price);
        Assert.Equal("ARS", c.Currency);
    }

    // ── efectivo ocioso ────────────────────────────────────────────────────────────────────────────────────────

    [Fact]
    public void IdleCash_sin_fotos_lo_dice()
    {
        var r = PortfolioHistory.IdleCash(Array.Empty<SnapshotRecord>());
        Assert.Empty(r.Lines);
        Assert.Null(r.TotalUsd);
        Assert.Contains("Todavía no hay fotos", r.Note);
    }

    [Fact]
    public void IdleCash_con_una_sola_foto_es_al_menos_cero_dias()
    {
        var r = PortfolioHistory.IdleCash(new[] { Snap(D1, "tastytrade", "ok", cash: new() { Cash("tastytrade", 1000) }) });

        var l = Assert.Single(r.Lines);
        Assert.True(l.AtLeast);
        Assert.Equal(0, l.Days);
        Assert.Equal("2026-12-01", l.UnchangedSince);
        Assert.Equal("2026-12-01", r.HistoryFrom);
        Assert.Equal(1000m, r.TotalUsd);
        Assert.Equal(1000m, Assert.Single(r.Brokers).CashUsd);
    }

    [Fact]
    public void IdleCash_monto_igual_en_todas_las_fotos_es_al_menos_desde_la_primera()
    {
        var fotos = new[] { D1, D2, D3 }.Select(d => Snap(d, "tastytrade", "ok", cash: new() { Cash("tastytrade", 1000) })).ToList();

        var l = Assert.Single(PortfolioHistory.IdleCash(fotos).Lines);

        Assert.True(l.AtLeast);
        Assert.Equal("2026-12-01", l.UnchangedSince);
        Assert.Equal(2, l.Days);
    }

    [Fact]
    public void IdleCash_si_el_monto_cambio_cuenta_desde_el_primer_dia_con_el_monto_actual()
    {
        var fotos = new[]
        {
            Snap(D1, "tastytrade", "ok", cash: new() { Cash("tastytrade", 500) }),
            Snap(D2, "tastytrade", "ok", cash: new() { Cash("tastytrade", 1000) }),
            Snap(D3, "tastytrade", "ok", cash: new() { Cash("tastytrade", 1000) }),
        };

        var l = Assert.Single(PortfolioHistory.IdleCash(fotos).Lines);

        Assert.False(l.AtLeast);
        Assert.Equal("2026-12-02", l.UnchangedSince);
        Assert.Equal(1, l.Days);
    }

    [Fact]
    public void IdleCash_un_dia_con_el_broker_caido_no_cuenta_como_cambio_y_suma_por_broker_en_usd()
    {
        var fotos = new[]
        {
            Snap(D1, "iol", "ok", cash: new() { Cash("iol", 1_200_000, "ARS", 1000m) }),
            Snap(D2, "iol", "error"),
            Snap(D3, "iol", "ok", cash: new() { Cash("iol", 1_200_000, "ARS", 1000m) }),
            Snap(D1, "tastytrade", "ok", cash: new() { Cash("tastytrade", 300) }),
            Snap(D3, "tastytrade", "ok", cash: new() { Cash("tastytrade", 250) }),
        };

        var r = PortfolioHistory.IdleCash(fotos);

        var iol = r.Lines.Single(l => l.Broker == "iol");
        Assert.Equal("2026-12-01", iol.UnchangedSince);
        Assert.Equal(2, iol.Days);
        var tasty = r.Lines.Single(l => l.Broker == "tastytrade");
        Assert.False(tasty.AtLeast);
        Assert.Equal(0, tasty.Days);
        Assert.Equal(1250m, r.TotalUsd);
        Assert.Equal(new[] { "iol", "tastytrade" }, r.Brokers.Select(b => b.Broker));
    }

    // ── historia del total ─────────────────────────────────────────────────────────────────────────────────────

    [Fact]
    public void History_suma_el_total_de_los_brokers_con_dato_por_dia()
    {
        var fotos = new[]
        {
            Snap(D1, "tastytrade", "ok", new() { Pos("tastytrade", "SPY", 10, 500) }),
            Snap(D1, "iol", "ok", cash: new() { Cash("iol", 100) }),
            Snap(D2, "tastytrade", "ok", new() { Pos("tastytrade", "SPY", 10, 510) }),
            Snap(D2, "iol", "error"),
        };

        var h = PortfolioHistory.History(fotos);

        Assert.Equal("2026-12-01", h.From);
        Assert.Equal(2, h.Points.Count);
        Assert.Equal(5100m, h.Points[0].TotalUsd);
        Assert.True(h.Points[0].Complete);
        Assert.Equal(5100m, h.Points[1].TotalUsd);
        Assert.False(h.Points[1].Complete);
        Assert.Null(h.Points[1].Brokers.Single(b => b.Broker == "iol").TotalUsd);
    }

    /// <summary>Foto de antes de WS-0130: el payload no trae «valuation».</summary>
    private static SnapshotRecord SinValuacion(SnapshotRecord row)
    {
        var json = Newtonsoft.Json.Linq.JObject.Parse(row.Payload);
        json.Remove("valuation");
        return row with { Payload = json.ToString(Newtonsoft.Json.Formatting.None) };
    }

    [Fact]
    public void History_corte_de_valuacion_de_IOL_no_es_rendimiento_ni_movimiento()
    {
        // Mismas tenencias y cero movimientos; sólo cambia cómo se valúa el fondo en dólares (antes en pesos/MEP, ahora en USD).
        var antes = new[] { SinValuacion(Snap(D1, "iol", "ok", new() { Pos("iol", "IOLDOLD", 5852.616m, 1.095651m, "ARS", usdPerUnit: 0.0009m) })) };
        var despues = new[] { Snap(D2, "iol", "ok", new() { Pos("iol", "IOLDOLD", 5852.616m, 1.095651m) }) };
        var sigue = new[] { Snap(D3, "iol", "ok", new() { Pos("iol", "IOLDOLD", 5852.616m, 1.096m) }) };

        var h = PortfolioHistory.History(antes.Concat(despues).Concat(sigue).ToList());

        Assert.True(h.Points[1].TotalUsd > h.Points[0].TotalUsd);                 // el saldo corregido sube
        Assert.True(h.Points[0].Comparable);
        Assert.False(h.Points[1].Comparable);                                       // el salto se marca, no se compara
        Assert.Contains("Corrección de valuación de IOL", h.Points[1].BreakNote);
        Assert.True(h.Points[2].Comparable);                                        // después del corte se compara normal
        Assert.Null(h.Points[2].BreakNote);
        Assert.Empty(PortfolioHistory.Changes(D1, antes, D2, despues).Changes);    // ni operación ni movimiento
        Assert.Equal(2, PortfolioHistory.ParsePayload(despues[0]).Valuation);
    }

    [Fact]
    public void History_sin_fotos_lo_dice()
    {
        var h = PortfolioHistory.History(Array.Empty<SnapshotRecord>());
        Assert.Empty(h.Points);
        Assert.Contains("Todavía no hay fotos", h.Note);
    }

    // ── exposición ─────────────────────────────────────────────────────────────────────────────────────────────

    private static ConsolidatedPositionView Option(string broker, string occ, decimal qty, decimal multiplier = 100m, string underlying = "SPY") =>
        new() { Broker = broker, Account = "A1", Symbol = occ, Type = "Equity Option", Quantity = qty, Currency = "USD", MarketValue = qty * 5m * multiplier, MarketValueUsd = qty * 5m * multiplier,
            Underlying = underlying, Multiplier = multiplier, OptionSymbol = occ };

    private const string PutOcc = "SPY   261218P00500000";
    private const string CallOcc = "SPY   261218C00600000";
    private const string NoDeltaOcc = "SPY   261218C00700000";

    [Fact]
    public void Exposure_suma_accion_cedear_y_opciones_por_delta_y_lista_aparte_la_que_no_tiene_delta()
    {
        var spyTasty = Pos("tastytrade", "SPY", 10, 500);                  // 5.000 USD
        var cedear = Pos("iol", "SPY", 20, 12000m, "ARS", usdPerUnit: 10m); // 200 USD (CEDEAR de SPY)
        var otro = Pos("tastytrade", "QQQ", 5, 400);                       // no es SPY
        var put = Option("tastytrade", PutOcc, -1);                        // put corta: delta -0.4 × -1 × 100 × 500 = +20.000
        var call = Option("ibkr", CallOcc, 2);                             // call larga: 0.3 × 2 × 100 × 500 = +30.000
        var sinDelta = Option("tastytrade", NoDeltaOcc, 1);
        var response = PortfolioConsolidator.Combine(DateTime.UtcNow, null, new[]
        {
            new SliceData(new BrokerSliceView { Id = "tastytrade", Name = "Tastytrade", Status = "ok", TotalUsd = 100_000m }, new() { spyTasty, otro, put, sinDelta }, new()),
            new SliceData(new BrokerSliceView { Id = "iol", Name = "IOL", Status = "ok", TotalUsd = 50_000m }, new() { cedear }, new()),
            new SliceData(new BrokerSliceView { Id = "ibkr", Name = "IBKR", Status = "ok", TotalUsd = 50_000m }, new() { call }, new()),
        });
        var deltas = new Dictionary<string, decimal?> { [PutOcc] = -0.4m, [CallOcc] = 0.3m, [NoDeltaOcc] = null };

        var r = PortfolioHistory.Exposure("SPY", response, deltas, 500m);

        Assert.Equal(5000m + 200m + 20000m + 30000m, r.TotalUsd);
        Assert.Equal(200_000m, r.PortfolioUsd);
        Assert.Equal(27.6m, r.PctOfPortfolio); // 55.200 / 200.000
        Assert.Equal(4, r.Rows.Count);
        Assert.Equal(new[] { "delta", "delta", "value", "value" }, r.Rows.Select(x => x.Method).OrderBy(x => x));
        var putRow = r.Rows.Single(x => x.Symbol == PutOcc);
        Assert.Equal(20000m, putRow.ExposureUsd);
        Assert.Equal(-0.4m, putRow.Delta);
        Assert.Equal(200m, r.Rows.Single(x => x.Broker == "iol").ExposureUsd);
        var faltante = Assert.Single(r.Missing);
        Assert.Equal(NoDeltaOcc, faltante.Symbol);
        Assert.Contains("delta", faltante.Reason);
    }

    [Fact]
    public void Exposure_sin_precio_del_subyacente_las_opciones_quedan_en_missing_y_la_accion_sigue_sumando()
    {
        var response = PortfolioConsolidator.Combine(DateTime.UtcNow, null, new[]
        {
            new SliceData(new BrokerSliceView { Id = "tastytrade", Status = "ok", TotalUsd = 10_000m }, new() { Pos("tastytrade", "SPY", 10, 500), Option("tastytrade", CallOcc, 1) }, new()),
        });

        var r = PortfolioHistory.Exposure("SPY", response, new Dictionary<string, decimal?> { [CallOcc] = 0.5m }, null);

        Assert.Equal(5000m, r.TotalUsd);
        Assert.Contains("precio del subyacente", Assert.Single(r.Missing).Reason);
        Assert.Equal(50m, r.PctOfPortfolio);
    }

    [Fact]
    public void Exposure_de_otro_subyacente_no_mezcla_y_sin_nada_da_cero()
    {
        var response = PortfolioConsolidator.Combine(DateTime.UtcNow, null, new[]
        {
            new SliceData(new BrokerSliceView { Id = "tastytrade", Status = "ok", TotalUsd = 10_000m }, new() { Pos("tastytrade", "QQQ", 10, 400), Option("tastytrade", CallOcc, 1) }, new()),
        });

        var r = PortfolioHistory.Exposure("NVDA", response, new Dictionary<string, decimal?>(), null);

        Assert.Equal(0m, r.TotalUsd);
        Assert.Empty(r.Rows);
        Assert.Empty(r.Missing);
    }

    [Fact]
    public void Las_opciones_del_consolidado_traen_subyacente_multiplicador_y_OCC_desde_Tastytrade_e_IBKR()
    {
        var broker = new BrokerView { Id = "tastytrade", Name = "Tastytrade" };
        var tasty = PortfolioConsolidator.FromTastytrade(broker,
            new AccountBalancesResponse { AccountNumber = "A", CashBalance = 0m },
            new AccountPositionsResponse
            {
                Positions = new()
                {
                    new() { AccountNumber = "A", Symbol = PutOcc, InstrumentType = "Equity Option", UnderlyingSymbol = "SPY", Quantity = 1, QuantityDirection = "Long", ClosePrice = 5m, AverageOpenPrice = 4m, Multiplier = 100m },
                    new() { AccountNumber = "A", Symbol = "SPY", InstrumentType = "Equity", UnderlyingSymbol = "SPY", Quantity = 1, QuantityDirection = "Long", ClosePrice = 500m, AverageOpenPrice = 400m, Multiplier = 1m },
                },
            }, null, DateTime.UtcNow);
        var opt = tasty.Positions.Single(p => p.Symbol == PutOcc);
        Assert.Equal((PutOcc, "SPY", 100m), (opt.OptionSymbol, opt.Underlying, opt.Multiplier));
        var stock = tasty.Positions.Single(p => p.Symbol == "SPY");
        Assert.Null(stock.OptionSymbol);
        Assert.Null(stock.Underlying);

        // IBKR: sin el símbolo en formato de raíz + 15, se arma con subyacente, vencimiento, put/call y strike.
        var armado = PortfolioConsolidator.IbkrOccSymbol(new IbkrPositionView { Symbol = "SPY 18DEC26 500 P", Underlying = "SPY", PutCall = "P", Strike = 500m, Expiry = "2026-12-18" });
        Assert.Equal(PutOcc, armado);
        // Con la raíz exacta del símbolo (SPXW), se respeta.
        Assert.Equal("SPXW  261026P06800000", PortfolioConsolidator.IbkrOccSymbol(new IbkrPositionView { Symbol = "SPXW 261026P06800000", Underlying = "SPX", PutCall = "P", Strike = 6800m, Expiry = "2026-10-26" }));
        Assert.Null(PortfolioConsolidator.IbkrOccSymbol(new IbkrPositionView { Symbol = "X", Underlying = "TOOLONGROOT", PutCall = "C", Strike = 1m, Expiry = "2026-10-26" }));
    }

    // ── correr «como» un usuario ───────────────────────────────────────────────────────────────────────────────

    [Fact]
    public void RunAs_fija_el_usuario_adentro_y_lo_suelta_afuera()
    {
        Assert.Null(CurrentUserScope.Current);
        using (CurrentUserScope.RunAs(User))
        {
            Assert.Equal(User, CurrentUserScope.Current);
            var otro = Guid.NewGuid();
            using (CurrentUserScope.RunAs(otro)) Assert.Equal(otro, CurrentUserScope.Current);
            Assert.Equal(User, CurrentUserScope.Current);
        }
        Assert.Null(CurrentUserScope.Current);
    }

    [Fact]
    public async Task RunAs_fluye_a_las_tareas_que_se_lanzan_adentro_y_no_a_las_de_afuera()
    {
        Task<Guid?> afuera;
        Guid? adentro;
        using (CurrentUserScope.RunAs(User))
            adentro = await Task.Run(async () => { await Task.Yield(); return CurrentUserScope.Current; });
        afuera = Task.Run(() => CurrentUserScope.Current);

        Assert.Equal(User, adentro);
        Assert.Null(await afuera);
    }

    // ── el servicio de la foto ─────────────────────────────────────────────────────────────────────────────────

    private sealed class FakeProtector : ITokenProtector
    {
        public string Protect(string plaintext) => "enc:" + plaintext;
        public string Unprotect(string ciphertext) => ciphertext[4..];
    }

    private sealed class NoIol : IIolClient
    {
        public Task LoginAsync(Guid userId, IolCredentials credentials, CancellationToken ct) => throw new NotSupportedException();
        public Task<IolBalances> GetBalancesAsync(Guid userId, IolCredentials credentials, string country, CancellationToken ct) => throw new NotSupportedException();
        public Task<IolPositions> GetPositionsAsync(Guid userId, IolCredentials credentials, string country, CancellationToken ct) => throw new NotSupportedException();
        public Task<List<IolOperation>> GetOperationsAsync(Guid userId, IolCredentials credentials, DateOnly from, DateOnly to, CancellationToken ct) => throw new NotSupportedException();
        public Task<List<IolActivity>> GetActivitiesAsync(Guid userId, IolCredentials credentials, DateOnly from, DateOnly to, CancellationToken ct) => throw new NotSupportedException();
        public Task<IolPortfolioHistory> GetPortfolioHistoryAsync(Guid userId, IolCredentials credentials, string country, DateOnly from, DateOnly to, CancellationToken ct) => throw new NotSupportedException();
        public void Forget(Guid userId) { }
    }

    private sealed class NoIbkr : IIbkrFlexClient
    {
        public Task<IbkrFlexReport> GetReportAsync(Guid userId, IbkrCredentials credentials, bool useCache, CancellationToken ct) => throw new NotSupportedException();
        public Task<IbkrFlexReport> GetReportAsync(Guid userId, IbkrCredentials credentials, DateOnly from, DateOnly to, bool useCache, CancellationToken ct) => throw new NotSupportedException();
        public void Forget(Guid userId) { }
    }

    /// <summary>Un usuario sólo con Tastytrade vinculado y ningún secreto guardado.</summary>
    private sealed class TastytradeOnlyStore : IBrokerStore
    {
        public Task<IReadOnlyList<UserBrokerRow>> LoadAsync(Guid userId, CancellationToken ct) => Task.FromResult<IReadOnlyList<UserBrokerRow>>(new List<UserBrokerRow>());
        public Task<bool> HasTastytradeAccountAsync(Guid userId, CancellationToken ct) => Task.FromResult(true);
        public Task SaveSecretAsync(Guid userId, string broker, string cipher, string? hint, DateTime now, CancellationToken ct) => Task.CompletedTask;
        public Task ClearSecretAsync(Guid userId, string broker, DateTime now, CancellationToken ct) => Task.CompletedTask;
        public Task SetIncludeAsync(Guid userId, string broker, bool include, DateTime now, CancellationToken ct) => Task.CompletedTask;
        public Task SaveCheckAsync(Guid userId, string broker, DateTime at, bool ok, string message, CancellationToken ct) => Task.CompletedTask;
    }

    private sealed class MemorySnapshotStore : IPortfolioSnapshotStore
    {
        public List<Guid> Users { get; } = new();
        public List<SnapshotRecord> Rows { get; } = new();

        public Task<IReadOnlyList<Guid>> ListUsersWithBrokersAsync(CancellationToken ct) => Task.FromResult<IReadOnlyList<Guid>>(Users.ToList());
        public Task<bool> HasSnapshotAsync(Guid userId, DateOnly date, CancellationToken ct) => Task.FromResult(Rows.Any(r => r.UserId == userId && r.Date == date));

        public Task SaveAsync(IReadOnlyList<SnapshotRecord> rows, DateTime now, CancellationToken ct)
        {
            foreach (var r in rows)
            {
                Rows.RemoveAll(x => x.UserId == r.UserId && x.Date == r.Date && x.BrokerId == r.BrokerId);
                Rows.Add(r);
            }
            return Task.CompletedTask;
        }

        public Task<IReadOnlyList<SnapshotRecord>> LoadAsync(Guid userId, DateOnly? from, DateOnly? to, CancellationToken ct) =>
            Task.FromResult<IReadOnlyList<SnapshotRecord>>(Rows.Where(r => r.UserId == userId && (from == null || r.Date >= from) && (to == null || r.Date <= to)).OrderBy(r => r.Date).ToList());

        public Task<IReadOnlyList<DateOnly>> LatestDatesAsync(Guid userId, int count, CancellationToken ct) =>
            Task.FromResult<IReadOnlyList<DateOnly>>(Rows.Where(r => r.UserId == userId).Select(r => r.Date).Distinct().OrderByDescending(d => d).Take(count).ToList());
    }

    private static BrokersService NewBrokers(Func<CancellationToken, Task<(AccountBalancesResponse, AccountPositionsResponse)>> tastytrade) =>
        new(new TastytradeOnlyStore(), new FakeProtector(), new NoIol(), new NoIbkr(), null, NullLogger<BrokersService>.Instance,
            tastytradePortfolio: tastytrade);

    private static (AccountBalancesResponse, AccountPositionsResponse) TastyData(decimal cash, decimal qty) =>
        (new AccountBalancesResponse { AccountNumber = "A1", CashBalance = cash },
         new AccountPositionsResponse { Positions = new() { new() { AccountNumber = "A1", Symbol = "SPY", InstrumentType = "Equity", Quantity = qty, QuantityDirection = "Long", ClosePrice = 500m, AverageOpenPrice = 450m, Multiplier = 1m } } });

    [Fact]
    public async Task El_servicio_corre_como_cada_usuario_guarda_su_foto_y_un_fallo_no_corta_a_los_otros()
    {
        var u1 = Guid.NewGuid();
        var u2 = Guid.NewGuid();
        var u3 = Guid.NewGuid();
        var visto = new List<Guid?>();
        var brokers = NewBrokers(ct =>
        {
            visto.Add(CurrentUserScope.Current);
            if (CurrentUserScope.Current == u2) throw new InvalidOperationException("cuenta 12345 caída");
            return Task.FromResult(TastyData(1000m, 10m));
        });
        var store = new MemorySnapshotStore();
        store.Users.AddRange(new[] { u1, u2, u3 });
        store.Rows.Add(new SnapshotRecord(u3, D3, "tastytrade", null, null, "ok", "{}")); // u3 ya tiene su foto de hoy
        var runner = new PortfolioSnapshotRunner(brokers, store, NullLogger<PortfolioSnapshotRunner>.Instance);

        var guardados = await runner.RunAsync(D3, default);

        // u2 falla pero igual queda su foto con el broker en error (sin posiciones); u3 no se vuelve a pedir.
        Assert.Equal(2, guardados);
        Assert.Equal(new Guid?[] { u1, u2 }, visto);
        Assert.Null(CurrentUserScope.Current);
        var fila1 = store.Rows.Single(r => r.UserId == u1 && r.BrokerId == "tastytrade" && r.Date == D3);
        Assert.Equal("ok", fila1.Status);
        Assert.Single(PortfolioHistory.ParsePayload(fila1).Positions);
        var fila2 = store.Rows.Single(r => r.UserId == u2 && r.Date == D3);
        Assert.Equal("error", fila2.Status);
        Assert.Empty(PortfolioHistory.ParsePayload(fila2).Positions);
        Assert.DoesNotContain("12345", fila2.Payload);

        // Repetir el día no vuelve a guardar a nadie.
        Assert.Equal(0, await runner.RunAsync(D3, default));
    }

    [Fact]
    public async Task Las_consultas_arman_cambios_efectivo_e_historia_desde_las_fotos_guardadas()
    {
        var store = new MemorySnapshotStore();
        var estado = (cash: 1000m, qty: 10m);
        var brokers = NewBrokers(ct => Task.FromResult(TastyData(estado.cash, estado.qty)));
        var runner = new PortfolioSnapshotRunner(brokers, store, NullLogger<PortfolioSnapshotRunner>.Instance);
        store.Users.Add(User);
        await runner.RunAsync(D1, default);
        estado = (1000m, 12m);
        await runner.RunAsync(D2, default);
        var insights = new PortfolioInsightsService(brokers, store, (_, _) => Task.FromResult<decimal?>(null), (_, _) => Task.FromResult<decimal?>(null),
            NullLogger<PortfolioInsightsService>.Instance, () => D3);

        var cambios = await insights.ChangesAsync(User, null, null, default);
        var spy = Assert.Single(cambios.Changes);
        Assert.Equal((10m, 12m), (spy.QuantityBefore, spy.QuantityAfter));
        Assert.Equal(1000m, spy.AmountUsd);

        var ocioso = await insights.IdleCashAsync(User, default);
        var linea = Assert.Single(ocioso.Lines);
        Assert.Equal(1, linea.Days);
        Assert.True(linea.AtLeast);

        var historia = await insights.HistoryAsync(User, 30, default);
        Assert.Equal(new[] { "2026-12-01", "2026-12-02" }, historia.Points.Select(p => p.Date));

        // Con una sola foto no hay con qué comparar.
        var sola = new MemorySnapshotStore();
        sola.Rows.AddRange(store.Rows.Where(r => r.Date == D1));
        var unaSola = new PortfolioInsightsService(brokers, sola, (_, _) => Task.FromResult<decimal?>(null), (_, _) => Task.FromResult<decimal?>(null), NullLogger<PortfolioInsightsService>.Instance, () => D3);
        var vacio = await unaSola.ChangesAsync(User, null, null, default);
        Assert.Empty(vacio.Changes);
        Assert.Contains("al menos dos fotos", vacio.Note);
    }

    [Fact]
    public async Task La_exposicion_en_vivo_pide_delta_y_precio_a_GaleCore_y_un_error_deja_la_opcion_en_missing()
    {
        var brokers = NewBrokers(ct => Task.FromResult<(AccountBalancesResponse, AccountPositionsResponse)>((
            new AccountBalancesResponse { AccountNumber = "A1", CashBalance = 0m },
            new AccountPositionsResponse
            {
                Positions = new()
                {
                    new() { AccountNumber = "A1", Symbol = "SPY", InstrumentType = "Equity", Quantity = 10, QuantityDirection = "Long", ClosePrice = 500m, AverageOpenPrice = 450m, Multiplier = 1m },
                    new() { AccountNumber = "A1", Symbol = CallOcc, InstrumentType = "Equity Option", UnderlyingSymbol = "SPY", Quantity = 1, QuantityDirection = "Long", ClosePrice = 5m, AverageOpenPrice = 4m, Multiplier = 100m },
                    new() { AccountNumber = "A1", Symbol = PutOcc, InstrumentType = "Equity Option", UnderlyingSymbol = "SPY", Quantity = 1, QuantityDirection = "Short", ClosePrice = 5m, AverageOpenPrice = 4m, Multiplier = 100m },
                },
            })));
        var pedidos = new List<string>();
        var insights = new PortfolioInsightsService(brokers, null,
            (occ, _) => { pedidos.Add(occ); return occ == PutOcc ? throw new InvalidOperationException("sin datos") : Task.FromResult<decimal?>(0.5m); },
            (symbol, _) => { pedidos.Add(symbol); return Task.FromResult<decimal?>(500m); },
            NullLogger<PortfolioInsightsService>.Instance);

        var r = await insights.ExposureAsync(User, "SPY", default);

        Assert.Contains("SPY", pedidos);
        Assert.Contains(CallOcc, pedidos);
        Assert.Equal(5000m + 25000m, r.TotalUsd); // 10 × 500 + 0.5 × 1 × 100 × 500
        Assert.Equal(PutOcc, Assert.Single(r.Missing).Symbol);
    }

    [Fact]
    public async Task WS0144_la_exposicion_a_un_subyacente_es_de_quien_pregunta_y_nunca_trae_la_cartera_de_otro()
    {
        // Dos usuarios sobre el mismo símbolo, cada uno en su pedido (el sub del JWT): A tiene SPY y una call; B, sólo QQQ.
        var a = Guid.NewGuid();
        var b = Guid.NewGuid();
        var brokers = NewBrokers(ct => Task.FromResult<(AccountBalancesResponse, AccountPositionsResponse)>(CurrentUserScope.Current == a
            ? (new AccountBalancesResponse { AccountNumber = "A-ana", CashBalance = 0m }, new AccountPositionsResponse { Positions = new()
              {
                  new() { AccountNumber = "A-ana", Symbol = "SPY", InstrumentType = "Equity", Quantity = 10, QuantityDirection = "Long", ClosePrice = 500m, AverageOpenPrice = 450m, Multiplier = 1m },
                  new() { AccountNumber = "A-ana", Symbol = CallOcc, InstrumentType = "Equity Option", UnderlyingSymbol = "SPY", Quantity = 1, QuantityDirection = "Long", ClosePrice = 5m, AverageOpenPrice = 4m, Multiplier = 100m },
              } })
            : (new AccountBalancesResponse { AccountNumber = "B-beto", CashBalance = 0m }, new AccountPositionsResponse { Positions = new()
              {
                  new() { AccountNumber = "B-beto", Symbol = "QQQ", InstrumentType = "Equity", Quantity = 3, QuantityDirection = "Long", ClosePrice = 400m, AverageOpenPrice = 380m, Multiplier = 1m },
              } })));
        var deltas = new List<string>();
        var insights = new PortfolioInsightsService(brokers, null, (occ, _) => { deltas.Add(occ); return Task.FromResult<decimal?>(0.5m); },
            (_, _) => Task.FromResult<decimal?>(500m), NullLogger<PortfolioInsightsService>.Instance);

        ExposureResponse deA, deB;
        using (CurrentUserScope.RunAs(a)) deA = await insights.ExposureAsync(a, "SPY", default);
        using (CurrentUserScope.RunAs(b)) deB = await insights.ExposureAsync(b, "SPY", default);

        Assert.Equal(5000m + 25000m, deA.TotalUsd);
        Assert.All(deA.Rows, r => Assert.Equal("A-ana", r.Account));
        Assert.Equal(0m, deB.TotalUsd);
        Assert.Empty(deB.Rows);
        Assert.Empty(deB.Missing);
        Assert.Single(deltas);   // la call de A se valuó sólo en el pedido de A
        // Lo de B sigue siendo sólo de B: su QQQ aparece en su subyacente y nada de A se cuela.
        ExposureResponse qqqB;
        using (CurrentUserScope.RunAs(b)) qqqB = await insights.ExposureAsync(b, "QQQ", default);
        Assert.Equal(1200m, qqqB.TotalUsd);
        Assert.All(qqqB.Rows, r => Assert.Equal("B-beto", r.Account));
    }

    // ── exposición de toda la cartera y cierre contra el broker (WS-0130) ─────────────────────────────────────

    private static ConsolidatedPositionView Typed(string broker, string symbol, string type, decimal usd) =>
        new() { Broker = broker, Account = "A1", Symbol = symbol, Type = type, Quantity = 1, Currency = "USD", MarketValue = usd, MarketValueUsd = usd };

    [Fact]
    public void ExposureAll_agrupa_por_subyacente_y_deja_bonos_fondos_y_efectivo_aparte()
    {
        var spyIbkr = Typed("ibkr", "SPY", "STK", 6000m);
        var cedear = Typed("iol", "SPY", "CEDEARS", 1000m);
        var call = Option("tastytrade", CallOcc, 2);                       // 0.3 × 2 × 100 × 500 = 30.000
        var nvda = Typed("ibkr", "NVDA", "STK", 2000m);
        var bono = Typed("iol", "TZX27", "TIT. PUBLICOS", 3000m);
        var fci = Typed("iol", "IOLDOLD", "Fondo Común de Inversión", 50m);
        var sinValor = new ConsolidatedPositionView { Broker = "iol", Account = "AR", Symbol = "AL30", Type = "TIT. PUBLICOS", Quantity = 1, Currency = "ARS" };
        var response = PortfolioConsolidator.Combine(DateTime.UtcNow, null, new[]
        {
            new SliceData(new BrokerSliceView { Id = "ibkr", Name = "IBKR", Status = "ok", TotalUsd = 10_000m }, new() { spyIbkr, nvda }, new() { Cash("ibkr", 2000m) }),
            new SliceData(new BrokerSliceView { Id = "iol", Name = "IOL", Status = "ok", TotalUsd = 5_000m }, new() { cedear, bono, fci, sinValor }, new() { Cash("iol", 100000m, "ARS", 100m) }),
            new SliceData(new BrokerSliceView { Id = "tastytrade", Name = "Tastytrade", Status = "ok", TotalUsd = 5_000m }, new() { call }, new()),
        });

        var r = PortfolioHistory.ExposureAll(response, new Dictionary<string, decimal?> { [CallOcc] = 0.3m }, new Dictionary<string, decimal?> { ["SPY"] = 500m });

        Assert.Equal(new[] { "SPY", "NVDA" }, r.Underlyings.Select(u => u.Underlying));
        var spy = r.Underlyings[0];
        Assert.Equal(6000m + 1000m + 30000m, spy.ExposureUsd);
        Assert.Equal(3, spy.Rows.Count);
        Assert.Equal(185m, spy.PctOfPortfolio);                             // 37.000 / 20.000
        Assert.Equal(new[] { "Bono", "Fondo" }, r.OutsideDelta.Select(o => o.Kind));
        Assert.Equal(3000m, r.OutsideDelta[0].ValueUsd);
        Assert.Equal(new[] { "TZX27", "AL30" }, r.OutsideDelta[0].Symbols);
        Assert.Equal(2100m, r.CashUsd);
        Assert.Equal("AL30", Assert.Single(r.Missing).Symbol);

        // Filtrada por una cuenta: sólo lo de IOL, en % de su valor (el detalle tiene la misma forma con cualquier filtro).
        var iol = PortfolioHistory.ExposureAll(PortfolioConsolidator.OnlyBroker(response, "iol"), new Dictionary<string, decimal?>(), new Dictionary<string, decimal?>());
        Assert.Equal(5_000m, iol.PortfolioUsd);
        var spyIol = Assert.Single(iol.Underlyings);
        Assert.Equal(1000m, spyIol.ExposureUsd);
        Assert.Equal(20m, spyIol.PctOfPortfolio);
        Assert.Equal(100m, iol.CashUsd);
    }

    [Fact]
    public void ExposureAll_sin_precio_del_subyacente_la_opcion_falta_y_la_accion_suma()
    {
        var response = PortfolioConsolidator.Combine(DateTime.UtcNow, null, new[]
        {
            new SliceData(new BrokerSliceView { Id = "tastytrade", Status = "ok", TotalUsd = 10_000m },
                new() { Pos("tastytrade", "SPY", 10, 500), Option("tastytrade", CallOcc, 1), Option("tastytrade", "QQQ   261218C00500000", 1, underlying: "QQQ") }, new()),
        });

        var r = PortfolioHistory.ExposureAll(response, new Dictionary<string, decimal?> { [CallOcc] = 0.5m }, new Dictionary<string, decimal?>());

        Assert.Equal(5000m, Assert.Single(r.Underlyings).ExposureUsd);
        Assert.Equal(2, r.Missing.Count);
        Assert.Empty(r.OutsideDelta);
    }

    [Theory]
    [InlineData(12186.79, 12186.79, "ok")]
    [InlineData(12186.79, 12180.00, "ok")]   // 6,79 ≤ 0,1 % de 12.180
    [InlineData(12186.79, 12000.00, "diff")]
    [InlineData(100.50, 100.00, "ok")]       // tolerancia mínima USD 1
    [InlineData(102.00, 100.00, "diff")]
    public void SetCheck_cierra_con_tolerancia(double ours, double broker, string expected)
    {
        var slice = new BrokerSliceView { Id = "ibkr", Status = "ok", TotalUsd = (decimal)ours };
        PortfolioConsolidator.SetCheck(slice, (decimal)broker);
        Assert.Equal(expected, slice.Check);
        Assert.Equal((decimal)broker, slice.BrokerTotalUsd);
        Assert.Equal(Math.Round((decimal)ours - (decimal)broker, 2), slice.CheckDiffUsd);
    }

    [Fact]
    public void SetCheck_sin_total_del_broker_es_none_y_sin_datos_no_marca()
    {
        var conTotal = new BrokerSliceView { TotalUsd = 10m };
        PortfolioConsolidator.SetCheck(conTotal, null);
        Assert.Equal("none", conTotal.Check);
        var sinDatos = new BrokerSliceView();
        PortfolioConsolidator.SetCheck(sinDatos, 10m);
        Assert.Null(sinDatos.Check);
    }

    [Fact]
    public void FromIol_cierra_con_el_valor_de_mercado_que_informa_IOL_y_detecta_una_escala_mal()
    {
        var iol = new IolPortfolioResponse
        {
            Positions = { new IolPositionView { Account = "AR", Symbol = "TZX27", Type = "TIT. PUBLICOS", Quantity = 1000, MarketValue = 50_000m, Currency = "ARS" } },
            Balances = { new IolBalanceView { Account = "AR", Currency = "USD", Total = 100m } },
            MarketValueTotals = { new IolBalanceView { Account = "AR", Currency = "ARS", Total = 50_000m } },
        };
        var fx = new FxView { Rate = 1000m };
        var ok = PortfolioConsolidator.FromIol(new BrokerView { Id = "iol", Name = "IOL" }, iol, fx);
        Assert.Equal("ok", ok.Slice.Check);
        Assert.Equal(150m, ok.Slice.BrokerTotalUsd);

        iol.Positions[0].MarketValue = 5_000_000m;                          // precio por 100 nominales leído como unitario
        var mal = PortfolioConsolidator.FromIol(new BrokerView { Id = "iol", Name = "IOL" }, iol, fx);
        Assert.Equal("diff", mal.Slice.Check);
        Assert.Equal(4950m, mal.Slice.CheckDiffUsd);
    }

    [Fact]
    public void FromIol_fondo_en_dolares_de_la_cuenta_argentina_va_en_USD_y_cierra_con_IOL()
    {
        // IOL valúa la cuenta argentina en pesos y suma el FCI en dólares a su precio en dólares como si fueran pesos.
        var iol = new IolPortfolioResponse
        {
            Positions =
            {
                new IolPositionView { Account = "AR", Symbol = "TZX27", Type = "TIT. PUBLICOS", MarketValue = 50_000m, Currency = "ARS", AccountCurrency = "ARS" },
                new IolPositionView { Account = "AR", Symbol = "IOLDOLD", Type = "Fondo Común de Inversión", MarketValue = 6_412m, Currency = "USD", AccountCurrency = "ARS" },
            },
            MarketValueTotals = { new IolBalanceView { Account = "AR", Currency = "ARS", Total = 56_412m } },
        };
        var data = PortfolioConsolidator.FromIol(new BrokerView { Id = "iol", Name = "IOL" }, iol, new FxView { Rate = 1000m });
        Assert.Equal(6_412m, data.Positions.Single(p => p.Symbol == "IOLDOLD").MarketValueUsd);
        Assert.Equal(6_462m, data.Slice.TotalUsd);                          // 50 de pesos + 6.412 del fondo
        Assert.Equal("ok", data.Slice.Check);
        Assert.Equal(6_462m, data.Slice.BrokerTotalUsd);
        Assert.Contains(data.Slice.Notes, n => n.StartsWith("IOLDOLD (IOL): cotiza en USD"));   // el cierre ya no es independiente: se dice
        Assert.Empty(data.Slice.Warnings);
        var corte = PortfolioConsolidator.ByScopeCurrency(data.Positions, data.Cash, data.Slice.TotalUsd);
        Assert.Contains(corte, c => c is { Scope: "local", Currency: "USD", ValueUsd: 6_412m });
        Assert.Contains(corte, c => c is { Scope: "local", Currency: "ARS", ValueUsd: 50m });
    }

    [Fact]
    public void FromTastytrade_e_IBKR_cierran_contra_net_liq_y_NAV()
    {
        var balances = new AccountBalancesResponse { AccountNumber = "5W1", CashBalance = 2638.89m, NetLiquidatingValue = 2638.89m };
        var tt = PortfolioConsolidator.FromTastytrade(new BrokerView { Id = "tastytrade", Name = "Tastytrade" }, balances, new AccountPositionsResponse(), null, DateTime.UtcNow);
        Assert.Equal("ok", tt.Slice.Check);

        var ibkr = new IbkrPortfolioResponse
        {
            Positions = { new IbkrPositionView { Account = "U1", Symbol = "SPY", Type = "STK", Quantity = 1, MarketValue = 600m, Currency = "USD" } },
            Balances = { new IbkrBalanceView { Account = "U1", Currency = "USD", Total = 400m } },
            Nav = { new IbkrNavView { Account = "U1", Currency = "USD", Total = 1200m } },
        };
        var ib = PortfolioConsolidator.FromIbkr(new BrokerView { Id = "ibkr", Name = "IBKR" }, ibkr, null);
        Assert.Equal("diff", ib.Slice.Check);
        Assert.Equal(-200m, ib.Slice.CheckDiffUsd);
    }

    // ── criterios ampliados (owner, 13/12): multipata, disponible, ámbito y moneda, frescura, SHADOW ──────────

    [Fact]
    public void ExposureAll_un_spread_suma_la_exposicion_neta_de_sus_patas()
    {
        const string shortPut = "SPY   261218P00500000", longPut = "SPY   261218P00490000";
        var corta = Option("tastytrade", shortPut, 1);
        corta.MarketValue = -corta.MarketValue;                             // Tastytrade: corto con cantidad positiva y valor negativo
        corta.MarketValueUsd = corta.MarketValue;
        var larga = Option("tastytrade", longPut, 1);
        var asOf = new DateTime(2026, 12, 13, 15, 0, 0, DateTimeKind.Utc);
        var response = PortfolioConsolidator.Combine(asOf, null, new[]
        {
            new SliceData(new BrokerSliceView { Id = "tastytrade", Status = "ok", TotalUsd = 10_000m }, new() { corta, larga }, new()),
        });

        var r = PortfolioHistory.ExposureAll(response, new Dictionary<string, decimal?> { [shortPut] = -0.30m, [longPut] = -0.20m },
            new Dictionary<string, decimal?> { ["SPY"] = 500m });

        var spy = Assert.Single(r.Underlyings);
        Assert.Equal(5000m, spy.ExposureUsd);                               // (−0,30 × −1 + −0,20 × 1) × 100 × 500
        Assert.Equal(2, spy.Rows.Count);
        Assert.Equal(asOf, r.AsOf);
        Assert.Equal(asOf, PortfolioHistory.Exposure("SPY", response, new Dictionary<string, decimal?> { [shortPut] = -0.30m, [longPut] = -0.20m },
            500m).AsOf);
    }

    [Fact]
    public void Consolidado_separa_disponible_de_cash_y_dice_que_broker_no_lo_informa()
    {
        var balances = new AccountBalancesResponse { AccountNumber = "5W1", CashBalance = 2638.89m, NetLiquidatingValue = 2638.89m, DerivativeBuyingPower = 2400m };
        var tt = PortfolioConsolidator.FromTastytrade(new BrokerView { Id = "tastytrade", Name = "Tastytrade" }, balances, new AccountPositionsResponse(), null, DateTime.UtcNow);
        var iol = PortfolioConsolidator.FromIol(new BrokerView { Id = "iol", Name = "IOL" }, new IolPortfolioResponse
        {
            Balances =
            {
                new IolBalanceView { Account = "AR", Currency = "ARS", Total = 200_000m, Available = 100_000m },
                new IolBalanceView { Account = "AR", Currency = "USD", Total = 300m, Available = 50m },
            },
        }, new FxView { Rate = 1000m });
        var ibkr = PortfolioConsolidator.FromIbkr(new BrokerView { Id = "ibkr", Name = "IBKR" }, new IbkrPortfolioResponse
        {
            Balances = { new IbkrBalanceView { Account = "U1", Currency = "USD", Total = 400m } },
        }, null);

        var r = PortfolioConsolidator.Combine(DateTime.UtcNow, null, new[] { tt, iol, ibkr });

        Assert.Equal(2400m, tt.Slice.AvailableUsd);
        Assert.Equal(150m, iol.Slice.AvailableUsd);                         // 100.000 ARS al MEP 1.000 + USD 50
        Assert.Null(ibkr.Slice.AvailableUsd);                               // el Flex no lo trae: no se reemplaza por el cash
        Assert.Equal(2550m, r.AvailableUsd);
        Assert.Contains("Disponible para operar sin IBKR: no lo informa.", r.Notes);
        Assert.Contains(PortfolioConsolidator.ShadowNote, r.Notes);
    }

    [Fact]
    public void ByScopeCurrency_CEDEAR_es_exterior_en_pesos_y_la_cuenta_de_EEUU_de_IOL_es_exterior()
    {
        var iol = PortfolioConsolidator.FromIol(new BrokerView { Id = "iol", Name = "IOL" }, new IolPortfolioResponse
        {
            Positions =
            {
                new IolPositionView { Account = "AR", Symbol = "SPY", Type = "CEDEARS", Quantity = 10, MarketValue = 1_000_000m, Currency = "ARS" },
                new IolPositionView { Account = "AR", Symbol = "YPFD", Type = "ACCIONES", Quantity = 10, MarketValue = 500_000m, Currency = "ARS" },
                new IolPositionView { Account = "AR", Symbol = "AL30D", Type = "TIT. PUBLICOS", Quantity = 100, MarketValue = 70m, Currency = "MEP" },
                new IolPositionView { Account = "US", Symbol = "AAPL", Type = "ACCIONES", Quantity = 1, MarketValue = 200m, Currency = "USD" },
            },
            Balances =
            {
                new IolBalanceView { Account = "AR", Currency = "ARS", Total = 30_000m },
                new IolBalanceView { Account = "US", Currency = "USD", Total = 30m },
            },
        }, new FxView { Rate = 1000m });
        var ibkr = PortfolioConsolidator.FromIbkr(new BrokerView { Id = "ibkr", Name = "IBKR" }, new IbkrPortfolioResponse
        {
            Positions = { new IbkrPositionView { Account = "U1", Symbol = "SPY", Type = "STK", Quantity = 1, MarketValue = 600m, Currency = "USD" } },
        }, null);

        var r = PortfolioConsolidator.Combine(DateTime.UtcNow, null, new[] { iol, ibkr });

        Assert.Equal(new[] { ("exterior", "USD", 830m), ("exterior", "ARS", 1000m), ("local", "USD", 70m), ("local", "ARS", 530m) },
            r.ByScopeCurrency.Select(v => (v.Scope, v.Currency, v.ValueUsd)));
        Assert.Equal(r.TotalUsd, r.ByScopeCurrency.Sum(v => v.ValueUsd));
        Assert.InRange(r.ByScopeCurrency.Sum(v => v.PctOfPortfolio!.Value), 99.8m, 100.2m);   // cada % redondeado a 1 decimal
    }
}
