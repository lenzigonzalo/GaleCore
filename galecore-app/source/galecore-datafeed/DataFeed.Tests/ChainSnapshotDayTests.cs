using System.Net;
using DataFeed.Application.App.ChainSnapshot;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.Logging.Abstractions;

namespace DataFeed.Tests
{
    /// <summary>WS-0155: guardar la foto del día sin red real; el Storage falso no pisa, como las reglas del bucket.</summary>
    public class ChainSnapshotDayTests
    {
        private static readonly ChainSnapshotSession Day = new(new(2026, 12, 23), Utc("2026-12-23T20:40:00Z"), Utc("2026-12-23T21:00:00Z"));
        private static DateTime Utc(string s) => DateTimeOffset.Parse(s, System.Globalization.CultureInfo.InvariantCulture).UtcDateTime;

        private sealed class Clock : TimeProvider
        {
            public DateTime Now = Day.StartUtc;
            public override DateTimeOffset GetUtcNow() => new(Now);
        }

        private sealed class FakeStorage : HttpMessageHandler, IHttpClientFactory
        {
            public readonly Dictionary<string, byte[]> Files = new();
            public readonly List<HttpRequestMessage> Uploads = new();
            public int FailUploads;
            public HttpClient CreateClient(string name) => new(this, disposeHandler: false);

            protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage req, CancellationToken ct)
            {
                var path = req.RequestUri!.AbsolutePath;
                if (path == "/auth/v1/token") return new(HttpStatusCode.OK) { Content = new StringContent("{\"access_token\":\"t\",\"expires_in\":3600}") };
                Assert.Equal("t", req.Headers.Authorization!.Parameter);
                var name = path[(path.IndexOf("chain-snapshots/") + "chain-snapshots/".Length)..];
                if (req.Method == HttpMethod.Get)
                    return Files.TryGetValue(name, out var b) ? new(HttpStatusCode.OK) { Content = new ByteArrayContent(b) }
                        : new(HttpStatusCode.BadRequest) { Content = new StringContent("{\"statusCode\":\"404\",\"error\":\"not_found\"}") };
                Uploads.Add(req);
                if (FailUploads-- > 0) return new(HttpStatusCode.ServiceUnavailable);
                if (Files.ContainsKey(name)) return new(HttpStatusCode.Conflict);
                Files[name] = await req.Content!.ReadAsByteArrayAsync(ct);
                return new(HttpStatusCode.OK);
            }
        }

        private sealed class Rig : IDisposable
        {
            public readonly FakeStorage Net = new();
            public readonly Clock Clock = new();
            public int Captures;
            private readonly string _file = Path.GetTempFileName();
            public readonly ChainSnapshotStorage Storage;

            public Rig()
            {
                File.WriteAllText(_file, "foto");
                Storage = new(new ConfigurationBuilder().AddInMemoryCollection(new Dictionary<string, string?>
                {
                    ["Supabase:Issuer"] = "https://x.test/auth/v1", ["Supabase:AnonKey"] = "a",
                    ["ChainSnapshot:Storage:Email"] = "e", ["ChainSnapshot:Storage:Password"] = "p",
                }).Build(), Net);
            }

            public Task<bool> Run(params string[] statuses) => new ChainSnapshotDay(Storage, NullLogger<ChainSnapshotDay>.Instance, Clock)
                .RunAsync("SPY", Day, _ =>
                {
                    var status = statuses[Math.Min(Captures++, statuses.Length - 1)];
                    if (status == "error") throw new InvalidOperationException("sin cadena");
                    return Task.FromResult(new ChainSnapshotReport { Symbol = "SPY", Status = status, ParquetPath = _file, GeneratedUtc = Day.StartUtc.AddSeconds(Captures) });
                }, TimeSpan.Zero, default);

            public void Dispose() => File.Delete(_file);
        }

        [Fact]
        public async Task Completa_se_guarda_una_vez_y_no_se_repite()
        {
            using var r = new Rig();
            Assert.True(await r.Run("complete"));
            Assert.Equal(new[] { "SPY/2026/2026-12-23.json", "SPY/2026/2026-12-23.parquet" }, r.Net.Files.Keys.Order());
            Assert.All(r.Net.Uploads, u => Assert.Equal("false", u.Headers.GetValues("x-upsert").Single()));
            Assert.True(await r.Run("complete"));
            Assert.Equal(1, r.Captures);
        }

        [Fact]
        public async Task Parcial_o_con_error_se_reintenta_y_no_ocupa_el_lugar_de_la_completa()
        {
            using var r = new Rig();
            Assert.True(await r.Run("partial", "error", "complete"));
            Assert.Equal(3, r.Captures);
            Assert.Contains("SPY/2026/2026-12-23.partial-204001.parquet", r.Net.Files.Keys);
            Assert.Contains("SPY/2026/2026-12-23.json", r.Net.Files.Keys);

            using var never = new Rig();
            Assert.False(await never.Run("error"));
            Assert.Equal(3, never.Captures);
            Assert.Empty(never.Net.Files);
        }

        [Fact]
        public async Task Una_falla_de_red_al_subir_no_vuelve_a_sacar_la_foto()
        {
            using var r = new Rig(); r.Net.FailUploads = 2;
            Assert.True(await r.Run("complete"));
            Assert.Equal(1, r.Captures);
        }

        [Fact]
        public async Task Con_el_mercado_cerrado_no_saca_nada()
        {
            using var r = new Rig(); r.Clock.Now = Day.CloseUtc;
            Assert.False(await r.Run("complete"));
            Assert.Equal(0, r.Captures);
        }

        [Fact]
        public async Task Lo_que_ya_esta_guardado_no_se_pisa()
        {
            using var r = new Rig();
            await r.Storage.SaveAsync("a", new byte[] { 1 }, "application/json", default);
            await r.Storage.SaveAsync("a", new byte[] { 1 }, "application/json", default);
            await Assert.ThrowsAsync<IOException>(() => r.Storage.SaveAsync("a", new byte[] { 2 }, "application/json", default));
            Assert.Equal(new byte[] { 1 }, r.Net.Files["a"]);
        }

        [Theory]
        [InlineData("2026-12-23T15:00:00Z", null, "2026-12-23")]
        [InlineData("2026-12-23T20:50:00Z", null, "2026-12-23")]           // arrancó con la ventana abierta
        [InlineData("2026-12-23T20:50:00Z", "2026-12-23", "2026-12-24")]   // la de hoy ya está
        [InlineData("2026-12-23T21:00:00Z", null, "2026-12-24")]
        [InlineData("2026-12-24T18:00:00Z", null, "2026-12-28")]           // Navidad y fin de semana
        [InlineData("2028-12-30T18:00:00Z", null, null)]                   // el calendario se terminó
        public void Proxima_rueda(string now, string? done, string? expected) =>
            Assert.Equal(expected, ChainSnapshotSchedule.Next(Utc(now), done == null ? null : DateOnly.Parse(done))?.Date.ToString("yyyy-MM-dd"));
    }
}
