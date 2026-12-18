using System.Net;
using System.Text;
using DataFeed.Application.Data.Bls.ReleaseDates;
using DataFeed.Application.Shared;
using DataFeed.Infrastructure.Providers;
using DataFeed.Infrastructure.Providers.Bls;
using Microsoft.Extensions.Configuration;
using Xunit;

namespace DataFeed.Tests
{
    /// <summary>B-013: calendario oficial del BLS. Páginas grabadas (formato real de bls.gov/schedule/news_release): nunca se llama a la red.</summary>
    public class BlsCalendarTests
    {
        private static string Page(string title, params (string Ref, string Date, string Time)[] rows) =>
            $"<html><body><h2>Schedule of Releases for the {title}</h2><hr><table class=\"release-list\"><thead><tr>\n<th>Reference Month</th>\n<th>Release Date</th>\n<th>Release Time</th>\n</tr></thead><tbody>"
            + string.Concat(rows.Select((r, i) => $"<tr class=\"release-list-{(i % 2 == 0 ? "even" : "odd")}-row\">\n<td>{r.Ref}</td>\n<td>{r.Date}</td>\n<td>{r.Time}</td>\n</tr>"))
            + "</tbody></table></body></html>";

        private static readonly string Cpi = Page("Consumer Price Index",
            ("December 2026", "Jan. 13, 2027", "08:30 AM"), ("January 2027", "Feb. 11, 2027", "08:30 AM"), ("February 2027", "Mar. 10, 2027", "08:30 AM"));
        private static readonly string Empsit = Page("Employment Situation",
            ("December 2026", "Jan. 08, 2027", "08:30 AM"), ("January 2027", "Feb. 05, 2027", "08:30 AM"), ("May 2027", "Jun. 04, 2027", "08:30 AM"));
        private static readonly string Ppi = Page("Producer Price Index",
            ("December 2026", "Jan. 14, 2027", "08:30 AM"), ("January 2027", "Feb. 12, 2027", "08:30 AM"), ("August 2027", "Sep. 14, 2027", "02:00 PM"), ("September 2027", "Oct. 14, 2027", ""));

        private sealed class Recorded : HttpMessageHandler
        {
            public List<(string Url, string? UserAgent)> Calls { get; } = new();
            private readonly Func<string, HttpResponseMessage> _answer;

            public Recorded(Func<string, HttpResponseMessage> answer) => _answer = answer;

            protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken ct)
            {
                Calls.Add((request.RequestUri!.ToString(), request.Headers.UserAgent.ToString()));
                return Task.FromResult(_answer(request.RequestUri!.ToString()));
            }
        }

        private sealed class Factory(HttpMessageHandler handler) : IHttpClientFactory
        {
            public HttpClient CreateClient(string name) => new(handler, disposeHandler: false);
        }

        private static HttpResponseMessage Html(string body, HttpStatusCode code = HttpStatusCode.OK) =>
            new(code) { Content = new StringContent(body, Encoding.UTF8, "text/html") };

        private static HttpResponseMessage Pages(string url) => Html(url.EndsWith("/cpi.htm") ? Cpi : url.EndsWith("/empsit.htm") ? Empsit : Ppi);

        private static IConfiguration Config(string? bls = "GaleCore test@example.com", string? sec = null) =>
            new ConfigurationBuilder().AddInMemoryCollection(new Dictionary<string, string?> { ["Bls:UserAgent"] = bls, ["SecEdgar:UserAgent"] = sec }).Build();

        [Fact]
        public void Parse_LeeMesDeReferenciaFechaYHoraEnET()
        {
            var rows = BlsCalendarProvider.Parse(Ppi, "ppi");
            Assert.Equal(4, rows.Count);
            Assert.Equal(new BlsReleaseDate("ppi", "Producer Price Index", "2027-01-14", "08:30", "2026-12"), rows[0]);
            Assert.Equal("14:00", rows[2].Time);       // PM se pasa a 24 h
            Assert.Null(rows[3].Time);                 // sin hora en la página: null, nunca inventada
            Assert.Equal("2027-09", rows[3].ReferenceMonth);
        }

        [Theory]
        [InlineData("Sept. 14, 2027", "2027-09-14")]
        [InlineData("May 12, 2027", "2027-05-12")]
        [InlineData("Jan. 08, 2027", "2027-01-08")]
        public void Parse_AceptaAbreviaturasDeMesConYSinPunto(string text, string expected)
        {
            var rows = BlsCalendarProvider.Parse(Page("Consumer Price Index", ("December 2026", text, "08:30 AM")), "cpi");
            Assert.Equal(expected, rows[0].Date);
        }

        [Fact]
        public void Parse_PaginaQueCambioDeFormaEsError()
        {
            Assert.Contains("cambió de forma", Assert.Throws<UpstreamSourceException>(() => BlsCalendarProvider.Parse("<html>otra cosa</html>", "cpi")).Message);
            // título de otra publicación
            Assert.Throws<UpstreamSourceException>(() => BlsCalendarProvider.Parse(Empsit, "cpi"));
            // columnas distintas
            Assert.Throws<UpstreamSourceException>(() => BlsCalendarProvider.Parse(Cpi.Replace("Release Time", "Hora"), "cpi"));
            // tabla sin filas
            Assert.Contains("no trae filas", Assert.Throws<UpstreamSourceException>(() => BlsCalendarProvider.Parse(Page("Consumer Price Index"), "cpi")).Message);
        }

        [Fact]
        public void Parse_CeldaNoReconocidaEsErrorNoSeSaltea()
        {
            Assert.Throws<UpstreamSourceException>(() => BlsCalendarProvider.Parse(Page("Consumer Price Index", ("December 2026", "Next week", "08:30 AM")), "cpi"));
            Assert.Throws<UpstreamSourceException>(() => BlsCalendarProvider.Parse(Page("Consumer Price Index", ("December 2026", "Jan. 13, 2027", "TBD")), "cpi"));
            Assert.Throws<UpstreamSourceException>(() => BlsCalendarProvider.Parse(Page("Consumer Price Index", ("Foo 2026", "Jan. 13, 2027", "08:30 AM")), "cpi"));
            Assert.Throws<UpstreamSourceException>(() => BlsCalendarProvider.Parse(Page("Consumer Price Index", ("December 2026", "Feb. 31, 2027", "08:30 AM")), "cpi"));
        }

        [Fact]
        public async Task Provider_IdentificaConContactoPidePaginasYDaProcedencia()
        {
            var handler = new Recorded(Pages);
            var (rows, sha, url) = await new BlsCalendarProvider(Config(), new HttpClient(handler)).GetReleaseDatesAsync(new[] { "ppi", "cpi" }, default);
            Assert.Equal(7, rows.Count);
            Assert.StartsWith("sha256:", sha);
            Assert.Equal($"{BlsCalendarProvider.PageUrl("cpi")} {BlsCalendarProvider.PageUrl("ppi")}", url);
            Assert.All(handler.Calls, c => Assert.Equal("GaleCore test@example.com", c.UserAgent));
        }

        [Fact]
        public async Task Provider_UsaElUserAgentDeLaSecSiNoHayUnoPropioYSinNingunoFalla()
        {
            var handler = new Recorded(Pages);
            await new BlsCalendarProvider(Config(null, "SEC contact@example.com"), new HttpClient(handler)).GetReleaseDatesAsync(new[] { "cpi" }, default);
            Assert.Equal("SEC contact@example.com", handler.Calls[0].UserAgent);
            var ex = await Assert.ThrowsAsync<UpstreamSourceException>(
                () => new BlsCalendarProvider(Config(null, null), new HttpClient(new Recorded(Pages))).GetReleaseDatesAsync(new[] { "cpi" }, default));
            Assert.Contains("Bls:UserAgent", ex.Message);
        }

        [Fact]
        public async Task Provider_UnaFuenteCaidaOBloqueadaEsErrorNoListaVacia()
        {
            var blocked = await Assert.ThrowsAsync<UpstreamSourceException>(
                () => new BlsCalendarProvider(Config(), new HttpClient(new Recorded(_ => Html("denied", HttpStatusCode.Forbidden)))).GetReleaseDatesAsync(new[] { "cpi" }, default));
            Assert.Contains("403", blocked.Message);
            var changed = await Assert.ThrowsAsync<UpstreamSourceException>(
                () => new BlsCalendarProvider(Config(), new HttpClient(new Recorded(_ => Html("<html>nada</html>")))).GetReleaseDatesAsync(new[] { "cpi" }, default));
            Assert.Contains("cambió de forma", changed.Message);
        }

        [Fact]
        public async Task Handler_FiltraPorFechasYPorPublicacionYOrdena()
        {
            var handler = new BlsReleaseDatesHandler(Config(), new Factory(new Recorded(Pages)));
            var all = await handler.Handle(new BlsReleaseDatesRequest { From = new DateTime(2027, 1, 1), To = new DateTime(2027, 2, 28) }, default);
            Assert.Equal("bls", all.Source);
            Assert.StartsWith("sha256:", all.Sha256);
            Assert.Equal(new[] { "2027-01-08", "2027-01-13", "2027-01-14", "2027-02-05", "2027-02-11", "2027-02-12" }, all.Data.Select(r => r.Date));
            Assert.Equal(new[] { "empsit", "cpi", "ppi", "empsit", "cpi", "ppi" }, all.Data.Select(r => r.Release));
            Assert.All(all.Data, r => Assert.Equal("08:30", r.Time));

            var only = await handler.Handle(new BlsReleaseDatesRequest { From = new DateTime(2027, 1, 1), To = new DateTime(2027, 2, 28), Releases = "CPI, ppi" }, default);
            Assert.Equal(new[] { "cpi", "ppi", "cpi", "ppi" }, only.Data.Select(r => r.Release));

            var narrow = await handler.Handle(new BlsReleaseDatesRequest { From = new DateTime(2027, 1, 13), To = new DateTime(2027, 1, 13), Releases = "cpi" }, default);
            var one = Assert.Single(narrow.Data);
            Assert.Equal(("2026-12", "Consumer Price Index"), (one.ReferenceMonth, one.Name));
        }

        [Fact]
        public async Task Handler_RangoYPublicacionesInvalidosSeRechazan()
        {
            var handler = new BlsReleaseDatesHandler(Config(), new Factory(new Recorded(Pages)));
            await Assert.ThrowsAsync<ValidationException>(() => handler.Handle(new BlsReleaseDatesRequest { From = new DateTime(2027, 2, 1), To = new DateTime(2027, 1, 1) }, default));
            await Assert.ThrowsAsync<ValidationException>(() => handler.Handle(new BlsReleaseDatesRequest { From = new DateTime(2027, 1, 1), To = new DateTime(2027, 9, 1) }, default));
            await Assert.ThrowsAsync<ValidationException>(() => handler.Handle(new BlsReleaseDatesRequest { From = new DateTime(2027, 1, 1), To = new DateTime(2027, 2, 1), Releases = "gdp" }, default));
            Assert.Equal(new[] { "cpi", "empsit", "ppi" }, BlsReleaseDatesHandler.ParseReleases(null));
        }
    }
}
