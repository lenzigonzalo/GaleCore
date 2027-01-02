using System.Net;
using DataFeed.Infrastructure.Providers.Tastytrade;
using DataFeed.Infrastructure.Providers.Tastytrade.Models;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.Logging;

namespace DataFeed.Tests;

/// <summary>
/// Con Tastytrade caído hay un solo reintento a la vez, cada vez más espaciado, y la falla se anota una vez. El 27/12/2026 cada pedido de precios
/// dejaba su propia cadena de reintentos y se llegó a más de 4.000 por hora (WS-0157).
/// </summary>
public class DxLinkRetryTests
{
    /// <summary>Reloj a mano: los temporizadores vencen al adelantarlo, en orden.</summary>
    private sealed class ManualClock : TimeProvider
    {
        private readonly object _gate = new();
        private readonly List<Timer> _timers = new();
        private DateTimeOffset _now = new(2026, 12, 27, 23, 0, 0, TimeSpan.Zero);

        public override DateTimeOffset GetUtcNow() { lock (_gate) return _now; }
        public int Scheduled { get { lock (_gate) return _timers.Count; } }

        public override ITimer CreateTimer(TimerCallback callback, object? state, TimeSpan dueTime, TimeSpan period)
        {
            var t = new Timer(this, callback, state);
            t.Change(dueTime, period);
            return t;
        }

        public void Advance(TimeSpan by)
        {
            List<Timer> due;
            lock (_gate) { _now += by; due = _timers.Where(t => t.Due <= _now).OrderBy(t => t.Due).ToList(); _timers.RemoveAll(due.Contains); }
            foreach (var t in due) t.Fire();
        }

        private sealed class Timer(ManualClock clock, TimerCallback callback, object? state) : ITimer
        {
            public DateTimeOffset Due { get; private set; }
            public void Fire() => callback(state);
            public bool Change(TimeSpan dueTime, TimeSpan period)
            {
                lock (clock._gate)
                {
                    clock._timers.Remove(this);
                    if (dueTime != Timeout.InfiniteTimeSpan) { Due = clock._now + dueTime; clock._timers.Add(this); }
                }
                return true;
            }
            public void Dispose() { lock (clock._gate) clock._timers.Remove(this); }
            public ValueTask DisposeAsync() { Dispose(); return ValueTask.CompletedTask; }
        }
    }

    private sealed class DownAuth : ITastytradeOAuth
    {
        private int _calls;
        public int Calls => Volatile.Read(ref _calls);
        public string Problem { get; set; } = "ServiceUnavailable";

        public async Task<OAuthResponseWSModel> GetWsOAuthApiAsync()
        {
            Interlocked.Increment(ref _calls);
            await Task.Yield();
            throw new Exception(Problem);
        }
        public Task<HttpRequestMessage> CreateOAuthApiRequestAsync(string endpoint) => throw new NotSupportedException();
        public Task<HttpRequestMessage> CreateOAuthApiRequestAsync(string endpoint, TastytradeCredential credential) => throw new NotSupportedException();
    }

    private sealed class Lines<T> : ILogger<T>
    {
        private readonly List<LogLevel> _levels = new();
        public int Count(LogLevel level) { lock (_levels) return _levels.Count(l => l == level); }
        public IDisposable? BeginScope<TState>(TState state) where TState : notnull => null;
        public bool IsEnabled(LogLevel logLevel) => true;
        public void Log<TState>(LogLevel level, EventId id, TState state, Exception? ex, Func<TState, Exception?, string> format) { lock (_levels) _levels.Add(level); }
    }

    private static async Task Until(Func<bool> done)
    {
        for (int i = 0; i < 500 && !done(); i++) await Task.Delay(10);
        Assert.True(done(), "no pasó en 5 segundos");
    }

    private static (DxLinkStreamingService Service, DownAuth Auth, ManualClock Clock, Lines<DxLinkStreamingService> Log) Down()
    {
        var auth = new DownAuth(); var clock = new ManualClock(); var log = new Lines<DxLinkStreamingService>();
        return (new DxLinkStreamingService(auth, null!, log, clock), auth, clock, log);
    }

    [Fact]
    public async Task PedirPreciosDuranteLaCaida_NoSumaIntentosNiReintentos()
    {
        var (service, auth, clock, _) = Down();
        await service.StartAsync(CancellationToken.None);
        Assert.Equal(1, auth.Calls);

        await Task.WhenAll(Enumerable.Range(0, 50).Select(i => service.SubscribeAsync($"S{i}", new[] { "Quote" })));

        Assert.Equal(1, auth.Calls);
        Assert.Equal(1, clock.Scheduled);
        await service.StopAsync(CancellationToken.None);
    }

    [Fact]
    public async Task LosReintentosSeEspacian_YLaMismaFallaSeAnotaUnaVez()
    {
        var (service, auth, clock, log) = Down();
        await service.StartAsync(CancellationToken.None);

        int calls = 1;
        foreach (var wait in new[] { 5, 15, 30, 60, 60 })
        {
            await Until(() => clock.Scheduled == 1);
            clock.Advance(TimeSpan.FromSeconds(wait - 1));
            await Task.Delay(30);
            Assert.Equal(calls, auth.Calls);          // un segundo antes todavía no

            clock.Advance(TimeSpan.FromSeconds(1));
            calls++;
            await Until(() => auth.Calls == calls);
        }

        await Until(() => clock.Scheduled == 1);
        Assert.Equal(1, log.Count(LogLevel.Error));

        auth.Problem = "otra falla";                  // si cambia el motivo, se vuelve a anotar
        clock.Advance(TimeSpan.FromSeconds(60));
        await Until(() => log.Count(LogLevel.Error) == 2);
        await service.StopAsync(CancellationToken.None);
    }

    [Fact]
    public async Task AlDetenerElServicio_NoQuedaNingunReintento()
    {
        var (service, auth, clock, _) = Down();
        await service.StartAsync(CancellationToken.None);
        await service.StopAsync(CancellationToken.None);

        clock.Advance(TimeSpan.FromMinutes(10));
        await Task.Delay(50);
        Assert.Equal(1, auth.Calls);
        Assert.Equal(0, clock.Scheduled);
    }

    private sealed class Answers(params HttpStatusCode[] statuses) : HttpMessageHandler, IHttpClientFactory
    {
        private readonly Queue<HttpStatusCode> _left = new(statuses);
        public HttpClient CreateClient(string name) => new(this);
        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken ct)
        {
            var status = _left.Dequeue();
            return Task.FromResult(new HttpResponseMessage(status) { Content = new StringContent(status == HttpStatusCode.OK ? """{"access_token":"t","token_type":"Bearer","expires_in":900,"id_token":"x"}""" : "<HTML>") });
        }
    }

    [Fact]
    public async Task UnaCaidaDelCanje_SeAnotaUnaVez_YTambienCuandoVuelve()
    {
        var config = new ConfigurationBuilder().AddInMemoryCollection(new Dictionary<string, string?>
        {
            ["Tastytrade:BaseUrl"] = "https://ejemplo.invalid", ["Tastytrade:OAuth:grant_type"] = "refresh_token", ["Tastytrade:OAuth:client_secret"] = "x",
        }).Build();
        var log = new Lines<TastytradeOAuth>();
        const HttpStatusCode down = HttpStatusCode.ServiceUnavailable;
        var auth = new TastytradeOAuth(config, new Answers(down, down, down, HttpStatusCode.OK), null!, log);
        var system = new TastytradeCredential(Id: "config", RefreshToken: "x", AccountNumber: null, Source: "config", IsSystem: true);

        for (int i = 0; i < 3; i++) await Assert.ThrowsAsync<Exception>(() => auth.CreateOAuthApiRequestAsync("/x", system));
        Assert.Equal(1, log.Count(LogLevel.Error));

        await auth.CreateOAuthApiRequestAsync("/x", system);
        Assert.Equal(1, log.Count(LogLevel.Warning));
    }
}
