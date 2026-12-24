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
        public void Plan_deja_los_plazos_cortos_para_el_final()
        {
            var list = ChainSnapshotPlanner.Build(new[] { Chain(Exp("2026-12-18", "Weekly", "PM", 600), Exp("2027-03-19", "Regular", "PM", 600)) }, Now);
            Assert.Equal(new[] { "2027-03-19", "2027-03-19", "2026-12-18", "2026-12-18" }, list.Select(c => c.Expiration));
        }

        private static ContractRef Ref(string s, string side = "C", string exp = "2026-12-24") => new(s, side, exp, 6, "Weekly", "PM", 600, 100);
        private static JObject Ev(string json) => JObject.Parse(json);

        [Fact]
        public void Ensamblado_distingue_cero_de_faltante_y_NaN_no_es_dato()
        {
            var rows = ChainSnapshotAssembler.NewRows(new[] { Ref("A"), Ref("B", "P"), Ref("C") });
            var items = new[]
            {
                Ev("{\"eventType\":\"Quote\",\"eventSymbol\":\"SPY\",\"bidPrice\":735.1,\"askPrice\":735.2}"),
                Ev("{\"eventType\":\"Quote\",\"eventSymbol\":\"A\",\"bidPrice\":0,\"askPrice\":0.05}"),
                Ev("{\"eventType\":\"Quote\",\"eventSymbol\":\"A\",\"bidPrice\":\"NaN\",\"askPrice\":\"NaN\"}"),
                Ev("{\"eventType\":\"Quote\",\"eventSymbol\":\"B\",\"bidPrice\":\"NaN\",\"askPrice\":\"NaN\"}"),
                Ev("{\"eventType\":\"Greeks\",\"eventSymbol\":\"A\",\"volatility\":0.18,\"delta\":0.5,\"time\":1766070001000}"),
                Ev("{\"eventType\":\"Greeks\",\"eventSymbol\":\"A\",\"volatility\":0}"),
                Ev("{\"eventType\":\"Summary\",\"eventSymbol\":\"A\",\"dayId\":20440,\"openInterest\":0}"),
                Ev("{\"eventType\":\"Summary\",\"eventSymbol\":\"B\",\"dayId\":20440,\"openInterest\":\"NaN\"}"),
            };
            ChainSnapshotAssembler.ApplyQuotes(rows, items, 1766070010000);
            ChainSnapshotAssembler.ApplySpot(rows, rows.Keys, "SPY", items, 1766070010000);
            ChainSnapshotAssembler.ApplyGreeks(rows, items);
            ChainSnapshotAssembler.ApplySummary(rows, items);

            Assert.Equal(0f, rows["A"].Bid); Assert.Equal(0.05f, rows["A"].Ask);
            Assert.Equal(0.18f, rows["A"].Iv); Assert.Equal(1766070001000, rows["A"].GreeksTimeMs);
            Assert.Equal(0, rows["A"].Oi); Assert.Equal(20440, rows["A"].OiDayId);
            Assert.Equal(735.1f, rows["A"].SpotBid);
            Assert.Null(rows["B"].Bid); Assert.Null(rows["B"].Oi); Assert.Null(rows["B"].BatchUtcMs); Assert.Null(rows["B"].SpotBid);
            Assert.Null(rows["C"].Ask);
        }

        [Fact]
        public void El_spot_es_el_del_lote_que_trajo_el_precio()
        {
            var rows = ChainSnapshotAssembler.NewRows(new[] { Ref("A") });
            var q = Ev("{\"eventType\":\"Quote\",\"eventSymbol\":\"A\",\"bidPrice\":1,\"askPrice\":2}");
            var spot = Ev("{\"eventType\":\"Quote\",\"eventSymbol\":\"SPY\",\"bidPrice\":700,\"askPrice\":701}");
            ChainSnapshotAssembler.ApplyQuotes(rows, new[] { q }, 1);
            ChainSnapshotAssembler.ApplySpot(rows, rows.Keys, "SPY", new[] { spot }, 1);
            ChainSnapshotAssembler.ApplySpot(rows, rows.Keys, "SPY", new[] { Ev("{\"eventType\":\"Quote\",\"eventSymbol\":\"SPY\",\"bidPrice\":710,\"askPrice\":711}") }, 2);
            Assert.Equal(700f, rows["A"].SpotBid);   // el segundo lote no trajo precio de A: conserva el suyo
        }

        private static ContractRow Full(string s, string exp = "2026-12-24") => new()
        {
            StreamerSymbol = s, Side = "C", Expiration = exp, Settlement = "PM", Strike = 600.5f, Multiplier = 100, Bid = 1.25f, Ask = 1.3f,
            Iv = 0.2f, Delta = 0.5f, GreeksTimeMs = 5, Oi = 0, SpotBid = 700, SpotAsk = 701, BatchUtcMs = 1766070005000,
        };

        [Fact]
        public void Completa_solo_con_cobertura_en_cada_vencimiento()
        {
            var rows = Enumerable.Range(0, 100).Select(i => Full($"A{i}")).ToList();
            var ok = new ChainSnapshotReport(); ChainSnapshotReporter.FillContent(ok, rows);
            Assert.Equal(ChainSnapshotReporter.Complete, ok.Status);

            // Un vencimiento chico sin precios no se esconde detrás del promedio.
            var hole = Full("B", "2027-01-15"); hole.Ask = null;
            var bad = new ChainSnapshotReport(); ChainSnapshotReporter.FillContent(bad, rows.Append(hole).ToList());
            Assert.Equal(ChainSnapshotReporter.Partial, bad.Status);
            Assert.Contains(bad.Notes, n => n.Contains("ask") && n.Contains("2027-01-15"));

            var cut = new ChainSnapshotReport(); cut.Notes.Add("Cortada por el tope"); ChainSnapshotReporter.FillContent(cut, rows);
            Assert.Equal(ChainSnapshotReporter.Partial, cut.Status);
        }

        [Theory]
        [InlineData("2026-12-23", "2026-12-23T20:40:00")]   // normal, 15:40 NY en invierno
        [InlineData("2027-07-06", "2027-07-06T19:40:00")]   // normal, en verano
        [InlineData("2026-12-24", "2026-12-24T17:40:00")]   // cierra 13:00: 12:40 NY
        [InlineData("2026-12-25", null)]
        [InlineData("2026-12-26", null)]
        [InlineData("2029-01-03", null)]                    // año sin calendario: no se asume abierto
        public void Horario_segun_el_calendario(string day, string? utc) =>
            Assert.Equal(utc == null ? null : DateTime.Parse(utc, System.Globalization.CultureInfo.InvariantCulture),
                ChainSnapshotSchedule.StartUtc(DateOnly.Parse(day, System.Globalization.CultureInfo.InvariantCulture)));

        [Fact]
        public async Task Parquet_ida_y_vuelta_con_hash_y_sin_pisar_lo_que_ya_esta()
        {
            var dir = Directory.CreateTempSubdirectory("chain_test_");
            var path = Path.Combine(dir.FullName, "foto.parquet");
            try
            {
                var empty = ChainSnapshotAssembler.NewRows(new[] { Ref("B", "P") })["B"];
                var hash = await ChainSnapshotParquet.WriteAsync(path, new[] { Full("A"), empty });
                var bytes = await File.ReadAllBytesAsync(path);
                Assert.Equal(Convert.ToHexString(System.Security.Cryptography.SHA256.HashData(bytes)).ToLowerInvariant(), hash);

                var back = await ChainSnapshotParquet.ReadAsync(path);
                Assert.Equal(1.25f, back[0].Bid); Assert.Equal(0, back[0].Oi); Assert.Equal(600.5f, back[0].Strike);
                Assert.Null(back[1].Bid); Assert.Null(back[1].Oi); Assert.Equal("PM", back[1].Settlement);

                await Assert.ThrowsAsync<IOException>(() => ChainSnapshotParquet.WriteAsync(path, new[] { Full("C") }));
                Assert.Equal(bytes, await File.ReadAllBytesAsync(path));
                Assert.Single(dir.GetFiles());   // no queda el temporal
            }
            finally { dir.Delete(recursive: true); }
        }
    }
}
