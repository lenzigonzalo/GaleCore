using DataFeed.Application.App.ChainSnapshot;
using DataFeed.Infrastructure.Providers.Tastytrade.Models;
using Newtonsoft.Json.Linq;

namespace DataFeed.Tests
{
    public class ChainSnapshotTests
    {
        // "Hoy" fijo: 2026-12-18 (viernes) 15:00 UTC = 10:00 ET.
        private static readonly DateTimeOffset Now = new(2026, 12, 18, 15, 0, 0, TimeSpan.Zero);

        private static Expiration Exp(string date, string type, string settlement, params double[] strikes) => new()
        {
            ExpirationDate = date, ExpirationType = type, SettlementType = settlement,
            strikes = strikes.Select(k => new Strike
            {
                StrikePrice = k.ToString("0.0", System.Globalization.CultureInfo.InvariantCulture),
                call = $"SPY C{k}", CallStreamerSymbol = $".SPY{date}C{k}",
                put = $"SPY P{k}", PutStreamerSymbol = $".SPY{date}P{k}",
            }).ToList(),
        };

        private static Item Chain(params Expiration[] e) => new() { SharesPerContract = 100, expirations = e.ToList() };

        [Fact]
        public void Plan_incluye_hasta_60_dias_y_mensuales_hasta_un_anio()
        {
            var item = Chain(
                Exp("2026-12-18", "Weekly", "PM", 600),       // 0 DTE: entra
                Exp("2027-02-16", "Weekly", "PM", 600),       // 60 DTE: entra (borde)
                Exp("2027-02-17", "Weekly", "PM", 600),       // 61 DTE semanal: afuera
                Exp("2027-03-19", "Regular", "PM", 600),      // mensual 91 DTE: entra
                Exp("2027-12-17", "Regular", "PM", 600),      // mensual 364 DTE: entra
                Exp("2028-01-21", "Regular", "PM", 600),      // mensual > 1 año: afuera
                Exp("2026-12-17", "Weekly", "PM", 600));      // vencido: afuera

            var list = ChainSnapshotPlanner.Build(new[] { item }, Now);

            var exps = list.Select(c => c.Expiration).Distinct().OrderBy(x => x).ToList();
            Assert.Equal(new[] { "2026-12-18", "2027-02-16", "2027-03-19", "2027-12-17" }, exps);
        }

        [Fact]
        public void Plan_trae_todos_los_strikes_ambos_lados_sin_duplicar_y_con_datos_del_contrato()
        {
            var item = Chain(Exp("2026-12-24", "Weekly", "PM", 100, 500, 600, 900));
            // Dos raíces con el mismo símbolo no deben duplicar.
            var list = ChainSnapshotPlanner.Build(new[] { item, item }, Now);

            Assert.Equal(8, list.Count);
            Assert.Equal(4, list.Count(c => c.Side == "C"));
            Assert.Equal(4, list.Count(c => c.Side == "P"));
            Assert.All(list, c => { Assert.Equal("PM", c.Settlement); Assert.Equal(100, c.Multiplier); Assert.Equal(6, c.Dte); });
            Assert.Equal(list.Count, list.Select(c => c.StreamerSymbol).Distinct().Count());
        }

        [Theory]
        [InlineData("AM", "AM")]
        [InlineData("pm ", "PM")]
        [InlineData("", "")]
        [InlineData(null, "")]
        [InlineData("Regular", "")]
        public void Settlement_sólo_AM_o_PM(string? raw, string esperado) =>
            Assert.Equal(esperado, ChainSnapshotPlanner.NormalizeSettlement(raw));

        [Fact]
        public void Ensamblado_distingue_cero_de_faltante_y_NaN_no_es_dato()
        {
            var rows = ChainSnapshotAssembler.NewRows(new[]
            {
                new ContractRef("A", "a", "C", "2026-12-24", 6, "Weekly", "PM", 600, 100),
                new ContractRef("B", "b", "P", "2026-12-24", 6, "Weekly", "PM", 600, 100),
                new ContractRef("C", "c", "C", "2026-12-24", 6, "Weekly", "PM", 610, 100),
                new ContractRef("D", "d", "P", "2026-12-24", 6, "Weekly", "PM", 610, 100),
            });

            ChainSnapshotAssembler.ApplyQuotes(rows, new[]
            {
                JObject.Parse("{\"eventType\":\"Quote\",\"eventSymbol\":\"A\",\"bidPrice\":1.5,\"bidSize\":10,\"askPrice\":1.6,\"askSize\":12,\"bidTime\":1766070000000,\"askTime\":1766070005000,\"eventTime\":0}"),
                JObject.Parse("{\"eventType\":\"Quote\",\"eventSymbol\":\"B\",\"bidPrice\":\"NaN\",\"askPrice\":\"NaN\"}"),
            }, 1766070010000);
            Assert.Equal(1.5, rows["A"].Bid);
            Assert.Equal(1766070005000, ChainSnapshotReporter.QuoteTime(rows["A"]));
            Assert.Null(rows["A"].QuoteEventTimeMs);          // eventTime 0 = no vino, no es 1970
            Assert.Null(rows["B"].Bid);                       // NaN = faltante, no 0
            Assert.Null(rows["C"].Bid);

            ChainSnapshotAssembler.ApplyGreeks(rows, new[]
            {
                JObject.Parse("{\"eventType\":\"Greeks\",\"eventSymbol\":\"A\",\"volatility\":0.18,\"delta\":0.5,\"gamma\":0.02,\"time\":1766070001000}"),
                JObject.Parse("{\"eventType\":\"Greeks\",\"eventSymbol\":\"B\",\"volatility\":\"NaN\",\"delta\":\"NaN\"}"),
            }, 1766070010000);
            Assert.Equal(0.18, rows["A"].Iv);
            Assert.Null(rows["B"].Iv);

            // Candles diarios: A tiene OI en dos días (gana el más nuevo), B tiene OI = 0, C candle sin OI, D nada.
            ChainSnapshotAssembler.ApplyCandles(rows, new[]
            {
                JObject.Parse("{\"eventSymbol\":\"A{=d}\",\"time\":1765929600000,\"openInterest\":100}"),
                JObject.Parse("{\"eventSymbol\":\"A{=d}\",\"time\":1766016000000,\"openInterest\":250}"),
                JObject.Parse("{\"eventSymbol\":\"B{=d}\",\"time\":1766016000000,\"openInterest\":0}"),
                JObject.Parse("{\"eventSymbol\":\"C{=d}\",\"time\":1766016000000,\"openInterest\":\"NaN\"}"),
            });
            // Summary: D trae OI propio (cubre al que no tiene candle); A también, igual al del candle.
            ChainSnapshotAssembler.ApplySummary(rows, new[]
            {
                JObject.Parse("{\"eventType\":\"Summary\",\"eventSymbol\":\"D\",\"dayId\":20440,\"prevDayId\":20439,\"openInterest\":77}"),
                JObject.Parse("{\"eventType\":\"Summary\",\"eventSymbol\":\"A\",\"dayId\":20440,\"openInterest\":250}"),
            });
            ChainSnapshotAssembler.ResolveOi(rows.Values);
            Assert.Equal(OiSources.Candle, rows["A"].OiSource);
            var cc = ChainSnapshotReporter.OiCrossCheck(rows.Values);
            Assert.Equal(1, cc.Both); Assert.Equal(1, cc.Equal); Assert.Equal(1, cc.SummaryOnly);
            Assert.Equal(77, rows["D"].Oi); Assert.Equal(OiSources.Summary, rows["D"].OiSource);
            Assert.Equal(20440 * 86_400_000L, rows["D"].OiDateMs);
            Assert.Equal(250, rows["A"].Oi); Assert.Equal(OiStatuses.Value, rows["A"].OiStatus);
            Assert.Equal(1766016000000, rows["A"].OiDateMs);
            Assert.Equal(0, rows["B"].Oi); Assert.Equal(OiStatuses.Zero, rows["B"].OiStatus);
            Assert.Null(rows["C"].Oi); Assert.Equal(OiStatuses.MissingNoOiField, rows["C"].OiStatus);
        }

        [Fact]
        public void Oi_sin_candle_ni_summary_queda_faltante_y_distinto_de_cero()
        {
            var rows = ChainSnapshotAssembler.NewRows(new[]
            {
                new ContractRef("C", "c", "C", "2026-12-24", 6, "Weekly", "PM", 610, 100),
                new ContractRef("D", "d", "P", "2026-12-24", 6, "Weekly", "PM", 610, 100),
            });
            ChainSnapshotAssembler.ApplyCandles(rows, new[]
            {
                JObject.Parse("{\"eventSymbol\":\"C{=d}\",\"time\":1766016000000,\"openInterest\":\"NaN\"}"),
            });
            ChainSnapshotAssembler.ResolveOi(rows.Values);
            Assert.Null(rows["C"].Oi); Assert.Equal(OiStatuses.MissingNoOiField, rows["C"].OiStatus);
            Assert.Null(rows["D"].Oi); Assert.Equal(OiStatuses.MissingNoCandle, rows["D"].OiStatus);
        }

        [Fact]
        public void Informe_cobertura_por_campo_lado_y_vencimiento_y_oi_cero_vs_faltante()
        {
            var rows = ChainSnapshotAssembler.NewRows(new[]
            {
                new ContractRef("A", "a", "C", "2026-12-24", 6, "Weekly", "PM", 600, 100),
                new ContractRef("B", "b", "P", "2026-12-24", 6, "Weekly", "PM", 600, 100),
                new ContractRef("C", "c", "C", "2027-01-15", 28, "Regular", "AM", 600, 100),
                new ContractRef("D", "d", "P", "2027-01-15", 28, "Regular", "AM", 600, 100),
            });
            rows["A"].Bid = 1; rows["A"].Ask = 2; rows["A"].BidTimeMs = 1_000_000; rows["A"].Oi = 5; rows["A"].OiStatus = OiStatuses.Value;
            rows["B"].Bid = 0; rows["B"].Ask = 0.05; rows["B"].AskTimeMs = 1_031_000; rows["B"].Oi = 0; rows["B"].OiStatus = OiStatuses.Zero;
            rows["C"].OiStatus = OiStatuses.MissingNoOiField;

            var rep = new ChainSnapshotReport();
            ChainSnapshotReporter.FillContent(rep, rows.Values.ToList());

            Assert.Equal(4, rep.Contracts);
            Assert.Equal(2, rep.Expirations);
            Assert.Equal(2, rep.Coverage["bid"].Overall.Present);
            Assert.Equal(50.0, rep.Coverage["bid"].Overall.Pct);
            Assert.Equal(1, rep.Coverage["bid"].BySide["call"].Present);
            Assert.Equal(2, rep.Coverage["bid"].ByExpiration["2026-12-24"].Present);
            Assert.Equal(0, rep.Coverage["bid"].ByExpiration["2027-01-15"].Present);
            Assert.Equal(4, rep.Coverage["settlement"].Overall.Present);
            Assert.Equal(1, rep.OiValue); Assert.Equal(1, rep.OiZero);
            Assert.Equal(1, rep.OiMissingNoOiField); Assert.Equal(1, rep.OiMissingNoCandle);
            Assert.Equal(2, rep.QuoteTimes.WithTime); Assert.Equal(2, rep.QuoteTimes.WithoutTime);
            Assert.Equal(31.0, rep.QuoteTimes.SpreadSeconds);
        }

        [Fact]
        public async Task Parquet_ida_y_vuelta_conserva_null_y_cero()
        {
            var rows = ChainSnapshotAssembler.NewRows(new[]
            {
                new ContractRef("A", "a", "C", "2026-12-24", 6, "Weekly", "PM", 600, 100),
                new ContractRef("B", "b", "P", "2026-12-24", 6, "Weekly", "AM", 600.5, 100),
            });
            rows["A"].Bid = 1.25; rows["A"].Oi = 0; rows["A"].OiStatus = OiStatuses.Zero; rows["A"].BidTimeMs = 1766070005000;
            // B: todo null salvo lo de la cadena; el OI queda faltante.

            var path = Path.Combine(Path.GetTempPath(), $"chain_test_{Guid.NewGuid():N}.parquet");
            try
            {
                await ChainSnapshotParquet.WriteAsync(path, rows.Values.ToList());
                var back = await ChainSnapshotParquet.ReadAsync(path);

                Assert.Equal(2, back.Count);
                var a = back.Single(r => r.StreamerSymbol == "A");
                var b = back.Single(r => r.StreamerSymbol == "B");
                Assert.Equal(1.25, a.Bid); Assert.Equal(0L, a.Oi); Assert.Equal(OiStatuses.Zero, a.OiStatus);
                Assert.Equal(1766070005000, a.BidTimeMs);
                Assert.Null(b.Bid); Assert.Null(b.Oi); Assert.Equal(OiStatuses.MissingNoCandle, b.OiStatus);
                Assert.Equal("AM", b.Settlement); Assert.Equal(600.5, b.Strike); Assert.Equal(100, b.Multiplier);
            }
            finally { File.Delete(path); }
        }
    }
}
