using DataFeed.Application.App.Brokers;
using DataFeed.Infrastructure.Providers.Ibkr;
using DataFeed.Infrastructure.Providers.Iol;
using DataFeed.Infrastructure.Providers.Tastytrade.Models;

namespace DataFeed.Tests;

/// <summary>Operaciones reales, depósitos/retiros y rendimiento por período (WS-0130 tramo B). Todo puro, sin red.</summary>
public class PortfolioActivityTests
{
    private static readonly DateOnly Jan1 = new(2026, 1, 1);

    // ── IBKR ──────────────────────────────────────────────────────────────────────────────────────────────────

    /// <summary>
    /// Flex con rango (forma vista con la consulta real del owner el 15/12): NAV diario, ChangeInNAV con atributos en el
    /// propio elemento, dos ejecuciones de una orden, un depósito, un dividendo con su retención y una fila SUMMARY que no va.
    /// </summary>
    internal static string FlexRange(string twr = "3.3411", bool tradeIds = true) =>
        "<FlexQueryResponse queryName=\"q\" type=\"AF\"><FlexStatements count=\"1\">" +
        "<FlexStatement accountId=\"U1234567\" fromDate=\"20260102\" toDate=\"20260106\" whenGenerated=\"20260107;101010\">" +
        "<AccountInformation accountId=\"U1234567\" currency=\"USD\"/>" +
        "<EquitySummaryInBase>" +
        "<EquitySummaryByReportDateInBase reportDate=\"20251231\" total=\"1000\" cash=\"1000\"/>" +
        "<EquitySummaryByReportDateInBase reportDate=\"20260102\" total=\"1010\" cash=\"1010\"/>" +
        "<EquitySummaryByReportDateInBase reportDate=\"20260105\" total=\"1530\" cash=\"1097\"/>" +
        "<EquitySummaryByReportDateInBase reportDate=\"20260106\" total=\"1545\" cash=\"1099.1\"/>" +
        "</EquitySummaryInBase>" +
        $"<ChangeInNAV accountId=\"U1234567\" fromDate=\"20260102\" toDate=\"20260106\" startingValue=\"1000\" endingValue=\"1545\" depositsWithdrawals=\"500\" mtm=\"42.9\" dividends=\"3\" withholdingTax=\"-0.9\" commissions=\"-1\" twr=\"{twr}\"/>" +
        "<Trades>" +
        (tradeIds
            ? "<Trade transactionID=\"T1\" tradeID=\"9001\" ibOrderID=\"O1\" dateTime=\"20260105;095027\" tradeDate=\"20260105\" symbol=\"BND\" underlyingSymbol=\"BND\" assetCategory=\"STK\" buySell=\"BUY\" quantity=\"5\" tradePrice=\"72\" proceeds=\"-360\" ibCommission=\"-1\" netCash=\"-361\" currency=\"USD\" fxRateToBase=\"1\" levelOfDetail=\"EXECUTION\"/>" +
              "<Trade transactionID=\"T2\" tradeID=\"9002\" ibOrderID=\"O1\" dateTime=\"20260105;095028\" tradeDate=\"20260105\" symbol=\"BND\" underlyingSymbol=\"BND\" assetCategory=\"STK\" buySell=\"BUY\" quantity=\"1\" tradePrice=\"72\" proceeds=\"-72\" ibCommission=\"0\" netCash=\"-72\" currency=\"USD\" fxRateToBase=\"1\" levelOfDetail=\"EXECUTION\"/>"
            : "<Trade tradeDate=\"20260105\" symbol=\"BND\" assetCategory=\"STK\" buySell=\"BUY\" quantity=\"6\" tradePrice=\"72\" proceeds=\"-432\" ibCommission=\"-1\" netCash=\"-433\" currency=\"USD\"/>") +
        "</Trades>" +
        "<CashTransactions>" +
        "<CashTransaction transactionID=\"C1\" type=\"Deposits/Withdrawals\" dateTime=\"20260105\" settleDate=\"20260105\" amount=\"500\" currency=\"USD\" fxRateToBase=\"1\" description=\"CASH RECEIPTS / ELECTRONIC FUND TRANSFERS\" levelOfDetail=\"DETAIL\"/>" +
        "<CashTransaction transactionID=\"C2\" type=\"Dividends\" dateTime=\"20260106\" settleDate=\"20260106\" amount=\"3\" currency=\"USD\" fxRateToBase=\"1\" symbol=\"BND\" levelOfDetail=\"DETAIL\"/>" +
        "<CashTransaction transactionID=\"C3\" type=\"Withholding Tax\" dateTime=\"20260106\" settleDate=\"20260106\" amount=\"-0.9\" currency=\"USD\" fxRateToBase=\"1\" symbol=\"BND\" levelOfDetail=\"DETAIL\"/>" +
        "<CashTransaction type=\"Dividends\" amount=\"3\" currency=\"USD\" levelOfDetail=\"SUMMARY\"/>" +
        "</CashTransactions>" +
        "<Transfers/><CorporateActions/>" +
        "</FlexStatement></FlexStatements></FlexQueryResponse>";

    private static IbkrStatement Statement(string xml) => IbkrFlexParser.ParseReport(IbkrFlexParser.Load(xml)).Statements.Single();

    [Fact]
    public void Flex_con_rango_lee_ejecuciones_movimientos_NAV_diario_y_ChangeInNAV()
    {
        var s = Statement(FlexRange());

        Assert.Equal(2, s.Trades.Count);
        Assert.Equal(new[] { "T1", "T2" }, s.Trades.Select(t => t.TransactionId));
        Assert.All(s.Trades, t => Assert.Equal("O1", t.OrderId));
        Assert.Equal(new DateTime(2026, 1, 5, 14, 50, 27, DateTimeKind.Utc), s.Trades[0].DateTime);   // 09:50:27 de NY
        Assert.Equal(3, s.CashTransactions.Count);   // la fila SUMMARY no entra
        Assert.Equal(new[] { "1000", "1010", "1530", "1545" }, s.NavHistory.Select(p => p.Total.ToString("0")));
        Assert.Equal("2025-12-31", s.NavHistory[0].Date);
        Assert.Equal(3.3411m, s.ChangeInNav!.Twr);
        Assert.Equal(500m, s.ChangeInNav.DepositsWithdrawals);
        Assert.Empty(s.Transfers);
        Assert.Empty(s.CorporateActions);
    }

    private static string FlexTransfer(string transfers) =>
        "<FlexQueryResponse queryName=\"q\" type=\"AF\"><FlexStatements count=\"1\"><FlexStatement accountId=\"U1234567\" fromDate=\"20260102\" toDate=\"20260105\">" +
        "<AccountInformation accountId=\"U1234567\" currency=\"USD\"/><EquitySummaryInBase>" +
        "<EquitySummaryByReportDateInBase reportDate=\"20260102\" total=\"10000\"/><EquitySummaryByReportDateInBase reportDate=\"20260105\" total=\"11000\"/></EquitySummaryInBase>" +
        "<CashTransactions/>" + transfers + "</FlexStatement></FlexStatements></FlexQueryResponse>";

    [Theory]
    [InlineData("positionAmountInBase=\"0\" cashTransfer=\"1000\" currency=\"USD\"")]
    [InlineData("cashTransfer=\"800\" currency=\"EUR\" fxRateToBase=\"1.25\"")]
    [InlineData("positionAmountInBase=\"1000\" cashTransfer=\"0\" currency=\"USD\"")]
    public void Ibkr_una_transferencia_no_es_ganancia(string amount)
    {
        var data = PortfolioActivity.FromIbkr(Statement(FlexTransfer($"<Transfers><Transfer transactionID=\"X1\" direction=\"IN\" date=\"20260105\" {amount}/></Transfers>")), Jan1);
        Assert.Equal(1000m, data.Operations.Single().AmountUsd); Assert.Equal(0m, PortfolioActivity.Twr(data.Series)); Assert.Empty(data.Gaps);
    }

    [Theory]
    [InlineData("")]
    [InlineData("positionAmountInBase=\"0\"")]
    [InlineData("cashTransfer=\"800\" currency=\"EUR\"")]   // sin el cambio no se sabe cuánto vale
    public void Ibkr_una_transferencia_sin_valor_deja_sin_rendimiento(string amount)
    {
        var data = PortfolioActivity.FromIbkr(Statement(FlexTransfer($"<Transfers><Transfer transactionID=\"X1\" direction=\"IN\" date=\"20260105\" {amount}/></Transfers>")), Jan1);
        Assert.Equal("2026-01-05", Assert.Single(data.Gaps).Date); Assert.Contains(data.Warnings, w => w.Contains("no informa su valor"));
    }

    [Fact]
    public void Ibkr_sin_la_seccion_de_transferencias_solo_hay_rendimiento_si_coincide_con_el_del_broker()
    {
        Assert.Contains(PortfolioActivity.FromIbkr(Statement(FlexTransfer("")), Jan1).Gaps, g => g.Date == null && g.Reason.Contains("Transfers"));
        var same = PortfolioActivity.FromIbkr(Statement(FlexRange().Replace("<Transfers/>", "")), Jan1); Assert.True(same.Check!.Ok); Assert.Empty(same.Gaps); Assert.Contains(same.Warnings, w => w.Contains("Transfers"));
    }

    [Fact]
    public void Ibkr_operaciones_con_id_del_broker_y_parciales_en_una_orden()
    {
        var data = PortfolioActivity.FromIbkr(Statement(FlexRange()), Jan1);

        var deposit = Assert.Single(data.Operations, o => o.Kind == OperationKinds.Deposit);
        Assert.Equal("C1", deposit.Id);
        Assert.Equal("2026-01-05", deposit.Date);
        Assert.Equal(500m, deposit.AmountUsd);
        Assert.Single(data.Operations, o => o.Kind == OperationKinds.Dividend && o.Amount == 3m);
        Assert.Single(data.Operations, o => o.Kind == OperationKinds.Tax && o.Amount == -0.9m);

        var group = Assert.Single(PortfolioActivity.Group(data.Operations), g => g.Kind == OperationKinds.Trade);
        Assert.Equal("O1", group.Id);
        Assert.Equal(2, group.Items.Count);
        Assert.Equal("BND", group.Underlying);
        Assert.Equal(-433m, group.AmountUsd);
        Assert.Equal(1m, group.Items[0].Fees);
        Assert.All(group.Items, i => Assert.Equal("buy", i.Side));
    }

    [Fact]
    public void Ibkr_el_deposito_es_flujo_del_dia_y_el_TWR_da_el_de_IBKR()
    {
        var data = PortfolioActivity.FromIbkr(Statement(FlexRange()), Jan1);

        Assert.Equal(500m, data.Series.Single(p => p.Date == "2026-01-05").FlowUsd);
        Assert.Equal(0m, data.Series.Where(p => p.Date != "2026-01-05").Sum(p => p.FlowUsd));
        // Flujo al inicio del día: 1010/1000 · 1530/(1010+500) · 1545/1530 − 1 = 3,3411 % (la convención de IBKR, 15/12).
        var expected = (1010m / 1000m * (1530m / 1510m) * (1545m / 1530m) - 1m) * 100m;
        Assert.Equal(Math.Round(expected, 4), Math.Round(PortfolioActivity.Twr(data.Series)!.Value, 4));
        Assert.NotNull(data.Check);
        Assert.True(data.Check!.Ok);
        Assert.Equal(3.34m, data.Check.BrokerTwrPct);
        Assert.Empty(data.Warnings);
    }

    [Fact]
    public void Ibkr_si_nuestro_TWR_no_da_el_de_IBKR_se_dice()
    {
        var data = PortfolioActivity.FromIbkr(Statement(FlexRange(twr: "4.5")), Jan1);
        Assert.False(data.Check!.Ok);
        Assert.Contains(data.Warnings, w => w.Contains("no da el de IBKR"));
    }

    [Fact]
    public void Ibkr_trades_sin_ids_avisa_que_falta_Select_All()
    {
        var data = PortfolioActivity.FromIbkr(Statement(FlexRange(tradeIds: false)), Jan1);
        Assert.Contains(data.Warnings, w => w.Contains("Select All"));
        // Igual se muestra, con un id armado de lo que hay (no estable: por eso el aviso).
        Assert.Single(data.Operations, o => o.Kind == OperationKinds.Trade);
    }

    // ── Tastytrade ────────────────────────────────────────────────────────────────────────────────────────────

    private static AccountTransactionModel Tx(long id, string type, string sub, decimal net, string effect, string at,
        long? order = null, string? action = null, string? underlying = null) => new()
    {
        Id = id, TransactionType = type, TransactionSubType = sub, NetValue = net, NetValueEffect = effect, Value = net, ValueEffect = effect,
        ExecutedAt = DateTime.Parse(at, null, System.Globalization.DateTimeStyles.AdjustToUniversal), OrderId = order, Action = action,
        UnderlyingSymbol = underlying, Symbol = underlying, Description = sub,
    };

    [Fact]
    public void Tastytrade_signo_por_efecto_deposito_como_flujo_y_patas_de_una_orden_juntas()
    {
        var tx = new List<AccountTransactionModel>
        {
            Tx(1, "Money Movement", "Deposit", 1000m, "Credit", "2026-01-05T15:00:00Z"),
            Tx(2, "Trade", "Sell to Open", 72m, "Credit", "2026-01-06T15:20:19Z", 77, "Sell to Open", "SPY"),
            Tx(3, "Trade", "Buy to Open", 130m, "Debit", "2026-01-06T15:20:19Z", 77, "Buy to Open", "SPY"),
            Tx(4, "Money Movement", "Balance Adjustment", 0.007m, "Debit", "2026-01-06T19:00:00Z"),
            Tx(5, "Money Movement", "Credit Interest", 0.02m, "Credit", "2026-01-06T22:00:00Z"),
        };
        var netLiq = new List<(DateTime, decimal)>
        {
            (new DateTime(2026, 1, 2, 0, 0, 0, DateTimeKind.Utc), 500m),
            (new DateTime(2026, 1, 5, 0, 0, 0, DateTimeKind.Utc), 1505m),
            (new DateTime(2026, 1, 6, 0, 0, 0, DateTimeKind.Utc), 1480m),
        };

        var data = PortfolioActivity.FromTastytrade(tx, netLiq, Jan1);

        // La suma con signo es lo que movió la caja (con datos reales da la caja de la cuenta al centavo).
        Assert.Equal(1000m + 72m - 130m - 0.007m + 0.02m, data.Operations.Sum(o => o.Amount));
        Assert.Equal(OperationKinds.Deposit, data.Operations.Single(o => o.Id == "1").Kind);
        Assert.Equal(OperationKinds.Fee, data.Operations.Single(o => o.Id == "4").Kind);
        Assert.Equal(OperationKinds.Interest, data.Operations.Single(o => o.Id == "5").Kind);
        Assert.Equal(1000m, data.Series.Single(p => p.Date == "2026-01-05").FlowUsd);

        var order = Assert.Single(PortfolioActivity.Group(data.Operations), g => g.Kind == OperationKinds.Trade);
        Assert.Equal("77", order.Id);
        Assert.Equal(-58m, order.AmountUsd);
        Assert.Equal(new[] { "sell", "buy" }, order.Items.Select(i => i.Side));
    }

    // ── IOL ───────────────────────────────────────────────────────────────────────────────────────────────────

    private static IolHistoryDay Day(string date, decimal usdMep, decimal mep, decimal depArs = 0m, decimal wdArs = 0m, decimal depUsd = 0m) => new()
    {
        Date = date,
        Equity = new IolHistoryEquity { UsdMep = usdMep, Ars = usdMep * mep },
        ExchangeRate = new IolHistoryRates { Mep = mep },
        CashFlow = new IolHistoryCashFlow
        {
            Deposits = new IolHistoryAmounts { Ars = depArs, Usd = depUsd },
            Withdrawals = new IolHistoryAmounts { Ars = wdArs, Usd = 0m },
        },
    };

    [Fact]
    public void Iol_movimiento_en_dos_monedas_no_se_duplica_y_los_pesos_pasan_con_el_MEP_del_dia()
    {
        var operations = new List<IolOperation>
        {
            new() { OrderId = "197", TicketId = "247", Type = "Venta", Status = "completed", Symbol = "AL30D", Currency = "USD",
                ExecutionDate = "2026-11-06T12:58:09", Executed = new IolOperationFill { Qty = 1452m, Price = 49.725m, Amount = 722.01m } },
            new() { OrderId = "198", Type = "Compra", Status = "cancelled", Symbol = "GGAL", Currency = "ARS", ExecutionDate = "2026-11-06T13:00:00" },
            new() { OrderId = "7", Type = "Pago de Dividendos", Status = "completed", Symbol = "SPY", Currency = "USD", ExecutionDate = "2026-11-05T10:00:00" },
        };
        var activities = new List<IolActivity>
        {
            new() { Id = "197", ActivityType = "Sell", Currency = "ARS", NetAmount = -117.33m, TradeDate = "2026-11-06T12:58:09", Status = "completed" },
            new() { Id = "197", ActivityType = "Sell", Currency = "US$", NetAmount = 718.4m, TradeDate = "2026-11-06T12:58:09", Status = "completed" },
            new() { Id = "5", ActivityType = "Deposit", Currency = "ARS", NetAmount = 1_500_000m, TradeDate = "2026-11-06T09:12:00", Status = "completed" },
            new() { Id = "6", ActivityType = "Withdrawal", Currency = "ARS", NetAmount = -1_600_000m, TradeDate = "2026-10-01T10:00:00", Status = "completed" },
            new() { Id = "7", ActivityType = "Dividend Payment", Currency = "US$", NetAmount = 10m, TradeDate = "2026-11-05T10:00:00", Status = "completed" },
        };
        var ar = new IolPortfolioHistory { Account = "AR", Status = "complete", History = { Day("2026-11-05", 1000m, 1500m), Day("2026-11-06", 2010m, 1500m, depArs: 1_500_000m) } };
        var us = new IolPortfolioHistory { Account = "US", Status = "partial", History = { Day("2026-11-05", 0m, 0m), Day("2026-11-06", 0m, 0m) } };

        var data = PortfolioActivity.FromIol(operations, activities, new[] { ar, us }, mep: 1600m, from: new DateOnly(2026, 1, 1));

        var sale = Assert.Single(data.Operations, o => o.Kind == OperationKinds.Trade);
        Assert.Equal("197", sale.Id);
        Assert.Equal(722.01m, sale.Amount);
        Assert.Equal("sell", sale.Side);
        Assert.DoesNotContain(data.Operations, o => o.Id.StartsWith("197:"));   // las patas de caja de la venta no se suman
        var deposit = data.Operations.Single(o => o.Id == "5:ARS");
        Assert.Equal(1000m, deposit.AmountUsd);                                  // 1.500.000 / MEP del día 1.500
        Assert.Equal(-1000m, data.Operations.Single(o => o.Id == "6:ARS").AmountUsd);   // día sin historia: MEP de hoy (1.600)
        var dividend = data.Operations.Single(o => o.Id == "7:USD");
        Assert.Equal(OperationKinds.Dividend, dividend.Kind);
        Assert.Equal("SPY", dividend.Underlying);                                // el activo sale de su operación (mismo número)
        Assert.Equal("Pago de dividendos", dividend.Description);

        // Serie: AR + US (US vacía no suma); el depósito es flujo del día y no rendimiento.
        Assert.Equal(new[] { 1000m, 2010m }, data.Series.Select(p => p.ValueUsd));
        Assert.Equal(1000m, data.Series[1].FlowUsd);
        var month = PortfolioActivity.Period("month", "Mes", data.Series, data.Operations, new DateOnly(2026, 11, 6), allowFirst: false);
        Assert.Equal(10m, month.GainUsd);
        Assert.Equal(1000m, month.DepositsUsd);
        Assert.Equal(0.5m, month.TwrPct);   // 2010 / (1000 + 1000) − 1
    }

    // ── rendimiento, suma y rango ─────────────────────────────────────────────────────────────────────────────

    private static ValuePointView P(string date, decimal value, decimal flow = 0m) => new() { Date = date, ValueUsd = value, FlowUsd = flow };

    [Fact]
    public void Periodo_descuenta_depositos_y_mide_contra_el_cierre_anterior()
    {
        var series = new List<ValuePointView> { P("2026-01-02", 1000m), P("2026-01-05", 1600m, 500m) };
        var ops = new List<OperationView> { new() { Kind = OperationKinds.Deposit, Date = "2026-01-05", Amount = 500m, AmountUsd = 500m } };

        var p = PortfolioActivity.Period("week", "Semana", series, ops, new DateOnly(2026, 1, 3), allowFirst: false);

        Assert.Equal("2026-01-02", p.From);
        Assert.Equal(100m, p.GainUsd);                 // 1600 − 1000 − 500: el depósito no es ganancia
        Assert.Equal(6.67m, p.TwrPct);                 // 1600 / 1500 − 1
        Assert.Equal(500m, p.DepositsUsd);
        Assert.Equal(0m, p.WithdrawalsUsd);
    }

    [Fact]
    public void Periodos_hoy_es_el_ultimo_cierre_y_el_anio_desde_el_primero_si_la_cuenta_es_nueva()
    {
        var series = new List<ValuePointView> { P("2026-01-05", 100m), P("2026-01-06", 110m), P("2026-01-07", 99m) };
        var periods = PortfolioActivity.Periods(series, new List<OperationView>(), new DateOnly(2026, 1, 8));

        var day = periods.Single(p => p.Id == "day");
        Assert.Equal(("2026-01-06", "2026-01-07"), (day.From, day.To));
        Assert.Equal(-11m, day.GainUsd);
        var year = periods.Single(p => p.Id == "year");
        Assert.Equal("2026-01-05", year.From);
        Assert.Equal("desde el primer cierre con datos", year.Note);
        var month = periods.Single(p => p.Id == "month");
        Assert.Equal("sin cierre anterior al período", month.Note);
        Assert.Null(month.GainUsd);
        Assert.Equal(("2025-12-07", "2026-01-07"), (month.From, month.To));   // sin ganancia, pero con sus fechas: sus operaciones se ven
    }

    [Fact]
    public void Periodos_sin_historia_del_valor_igual_tienen_fechas_y_flujos()
    {
        var deposit = new OperationView { Kind = OperationKinds.Deposit, Date = "2026-01-07", AmountUsd = 50m };
        var periods = PortfolioActivity.Periods(new List<ValuePointView>(), new List<OperationView> { deposit }, new DateOnly(2026, 1, 8));

        var week = periods.Single(p => p.Id == "week");
        Assert.Equal("sin historia del valor", week.Note);
        Assert.Null(week.GainUsd);
        Assert.Equal("2026-01-07", week.To);
        Assert.Equal(50m, week.DepositsUsd);
    }

    [Fact]
    public void Combinar_usa_el_ultimo_cierre_de_cada_broker_y_no_cuenta_flujos_previos_al_inicio()
    {
        var ibkr = new List<ValuePointView> { P("2026-01-01", 90m, 7m), P("2026-01-02", 100m), P("2026-01-05", 110m, 5m) };
        var iol = new List<ValuePointView> { P("2026-01-02", 50m), P("2026-01-03", 50m), P("2026-01-04", 50m), P("2026-01-05", 60m) };

        var all = PortfolioActivity.Combine(new List<IReadOnlyList<ValuePointView>> { ibkr, iol });

        Assert.Equal(new[] { "2026-01-02", "2026-01-03", "2026-01-04", "2026-01-05" }, all.Select(p => p.Date));
        Assert.Equal(new[] { 150m, 150m, 150m, 170m }, all.Select(p => p.ValueUsd));
        Assert.Equal(new[] { 0m, 0m, 0m, 5m }, all.Select(p => p.FlowUsd));
    }

    [Theory]
    [InlineData("2026-12-14", "2025-12-22")]   // 1/1 − 10 días entra en 365
    [InlineData("2026-12-31", "2026-01-01")]   // tope de 365 días del Flex
    [InlineData("2026-01-15", "2025-12-05")]   // en enero el mes va más atrás que el 1/1
    public void Rango_cubre_los_periodos_sin_pasar_365_dias(string to, string expected)
    {
        var end = DateOnly.Parse(to);
        var start = PortfolioActivity.RangeStart(end);
        Assert.Equal(DateOnly.Parse(expected), start);
        Assert.True(end.DayNumber - start.DayNumber < IbkrFlexClient.MaxRangeDays);
    }

    /// <summary>Un período pedido (harness): serie y operaciones sólo de ese período; los rendimientos de los cuatro quedan.</summary>
    [Fact]
    public void KeepPeriod_TrimsSeriesAndOperationsToThePeriod()
    {
        ValuePointView P(string d) => new() { Date = d, ValueUsd = 100m };
        var r = new PortfolioActivityResponse
        {
            Series = { P("2026-11-30"), P("2026-12-08"), P("2026-12-15") },
            Brokers = { new BrokerActivityView { Id = "ibkr", Series = { P("2026-11-30"), P("2026-12-15") } } },
            Periods =
            {
                new PeriodPerformanceView { Id = "week", From = "2026-12-08", To = "2026-12-15" },
                new PeriodPerformanceView { Id = "year", From = "2025-12-31", To = "2026-12-15" },
            },
            Operations =
            {
                new OperationGroupView { Id = "a", Date = "2026-12-10" },
                new OperationGroupView { Id = "b", Date = "2026-12-08" },   // el día del cierre de partida ya está en su valor
                new OperationGroupView { Id = "c", Date = "2026-11-30" },
            },
        };

        PortfolioActivity.KeepPeriod(r, "week");

        Assert.Equal("week", r.Period);
        Assert.Equal(new[] { "2026-12-08", "2026-12-15" }, r.Series.Select(x => x.Date));
        Assert.Equal(new[] { "2026-12-15" }, r.Brokers[0].Series.Select(x => x.Date));
        Assert.Equal(new[] { "a" }, r.Operations.Select(g => g.Id));
        Assert.Equal(2, r.Periods.Count);

        // Sin ganancia (falta el cierre de partida) el período igual tiene fechas: sus operaciones quedan.
        var sinGanancia = new PortfolioActivityResponse
        {
            Periods = { new PeriodPerformanceView { Id = "day", From = "2026-12-14", To = "2026-12-15", Note = "sin cierre anterior al período" } },
            Operations = { new OperationGroupView { Date = "2026-12-15" } },
        };
        PortfolioActivity.KeepPeriod(sinGanancia, "day");
        Assert.Single(sinGanancia.Operations);
    }
}
