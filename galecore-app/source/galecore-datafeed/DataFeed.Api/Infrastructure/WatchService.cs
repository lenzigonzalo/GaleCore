using System.Collections.Concurrent;
using System.Net.Http.Json;
using DataFeed.Application.App.IVRank;
using DataFeed.Application.App.Runtime;
using DataFeed.Application.App.Runtime.Contracts;
using DataFeed.Application.App.Watch;
using DataFeed.Infrastructure.Providers.Tastytrade;
using MediatR;

namespace DataFeed.Api.Infrastructure
{
    /// <summary>
    /// Vigilancia del trader por evento (WS-0118, D1 + D2): reemplaza al supervisor que corría cada 5 min.
    /// Nada corre si no hay reglas ni SHADOW: sin reglas no hay suscripciones; el reloj sólo despierta a la hora de un
    /// recordatorio, de una apertura o de un cierre; la entrega al Lab sólo reintenta mientras quede algo pendiente.
    /// <list type="bullet">
    /// <item>Precio: cada Quote de DxLink de un símbolo con reglas (mid).</item>
    /// <item>Gamma cero y muros: cuando <see cref="GexWarmService"/> recalcula (<see cref="OnGex"/>).</item>
    /// <item>IV rank: una vez, al cierre de la rueda.</item>
    /// <item>SHADOW: abrió o cerró una posición, cerca del stop, sin precio, apertura con posiciones abiertas.</item>
    /// </list>
    /// Cada evento va al Lab del usuario en el VPS (<c>Watch:Labs:&lt;usuario&gt;</c>, <c>POST /watch/event</c>, clave
    /// <c>Watch:LabKey</c>); el Lab corre la CLI una vez, escribe el aviso y publica Vigilando.
    /// </summary>
    public sealed class WatchService : BackgroundService
    {
        public const double NearStopMultiple = 1.0;          // igual que supervisor.NEAR_STOP_MULTIPLE
        public static readonly TimeSpan NoPriceAfter = TimeSpan.FromMinutes(10);   // supervisor.NO_PRICE_MINUTES
        private static readonly string[] ShadowTypes = { "POSITION_OPENED", "POSITION_CLOSED" };
        private static readonly HttpClient Http = new() { Timeout = TimeSpan.FromSeconds(30) };
        // El Lab contesta cuando la CLI terminó (escribe el aviso y publica): más que una lectura, menos que un cuelgue.
        private static readonly HttpClient Deliver = new() { Timeout = TimeSpan.FromSeconds(120) };
        private static readonly TimeZoneInfo NewYork = TimeZoneInfo.FindSystemTimeZoneById("America/New_York");

        private readonly WatchEngine _engine;
        private readonly DxLinkStreamingService _dx;
        private readonly ShadowRuntimeStore _shadow;
        private readonly IServiceScopeFactory _scopes;
        private readonly UserStore _users;
        private readonly ILogger<WatchService> _logger;
        private readonly Dictionary<string, string> _labs;
        private readonly string? _labKey;
        private readonly string? _shadowUser;

        private volatile HashSet<string> _subscribed = new(StringComparer.OrdinalIgnoreCase);   // se reemplaza entero: lo lee el socket
        private readonly SemaphoreSlim _subLock = new(1, 1);
        private readonly ConcurrentDictionary<string, List<WatchEvent>> _pending = new(StringComparer.OrdinalIgnoreCase);
        private readonly ConcurrentDictionary<string, string> _usernames = new();
        private readonly ConcurrentDictionary<string, byte> _seen = new();      // near_stop / no_price ya avisados
        private readonly SemaphoreSlim _wake = new(0, int.MaxValue);
        private readonly SemaphoreSlim _deliverLock = new(1, 1);
        private TimeSpan _retry = TimeSpan.Zero;
        private DateTime _nextTry = DateTime.MinValue;                          // con el Lab caído, se respeta la espera
        private readonly ConcurrentDictionary<string, DateTime> _lastQuote = new(StringComparer.OrdinalIgnoreCase);

        public WatchService(WatchEngine engine, DxLinkStreamingService dx, ShadowRuntimeStore shadow,
            IServiceScopeFactory scopes, UserStore users, IConfiguration config, ILogger<WatchService> logger)
        {
            _engine = engine;
            _dx = dx;
            _shadow = shadow;
            _scopes = scopes;
            _users = users;
            _logger = logger;
            _labs = config.GetSection("Watch:Labs").GetChildren()
                .Where(c => !string.IsNullOrWhiteSpace(c.Value))
                .ToDictionary(c => c.Key, c => c.Value!.TrimEnd('/'), StringComparer.OrdinalIgnoreCase);
            _labKey = config["Watch:LabKey"];
            _shadowUser = config["Watch:ShadowUser"];
        }

        public WatchEngine Engine => _engine;

        /// <summary>Reglas de un usuario (las empuja la CLI o se le piden a su Lab al arrancar).</summary>
        public async Task ReplaceAsync(string user, IEnumerable<WatchRule> rules, IEnumerable<WatchSession>? sessions)
        {
            _engine.Replace(user, rules, sessions);
            await SyncSubscriptionsAsync();
            _wake.Release();
        }

        protected override async Task ExecuteAsync(CancellationToken ct)
        {
            _dx.QuoteReceived += OnQuote;
            _shadow.EventAdded += OnShadowEvent;
            try
            {
                await PullFromLabsAsync(ct);
                var last = DateTime.UtcNow;
                while (!ct.IsCancellationRequested)
                {
                    var now = DateTime.UtcNow;
                    foreach (var e in _engine.Due(now)) Enqueue(e);
                    if (_engine.SessionStartingAt(last, now) != null) ShadowOpenOfSession(now);
                    if (_engine.SessionClosingAt(last, now) != null) await CloseOfSessionAsync(now, ct);
                    CheckStale(now);
                    last = now;
                    await DeliverAsync(ct);

                    var next = _engine.NextWake(now);
                    var wait = next == null ? Timeout.InfiniteTimeSpan : Clamp(next.Value - now);
                    // En rueda y con reglas de precio, mira cada tanto que los precios sigan llegando (en el proceso, sin Python).
                    if (_subscribed.Count > 0 && _engine.InSession(now) && (wait == Timeout.InfiniteTimeSpan || wait > NoPriceAfter))
                        wait = NoPriceAfter;
                    if (!_pending.IsEmpty && _retry > TimeSpan.Zero && (wait == Timeout.InfiniteTimeSpan || _retry < wait))
                        wait = _retry;
                    await _wake.WaitAsync(wait, ct);
                }
            }
            catch (OperationCanceledException) when (ct.IsCancellationRequested) { }
            finally
            {
                _dx.QuoteReceived -= OnQuote;
                _shadow.EventAdded -= OnShadowEvent;
            }
        }

        private static TimeSpan Clamp(TimeSpan t) =>
            t < TimeSpan.FromSeconds(1) ? TimeSpan.FromSeconds(1) : t > TimeSpan.FromDays(1) ? TimeSpan.FromDays(1) : t;

        // ── datos ─────────────────────────────────────────────────

        private void OnQuote(string symbol, double bid, double ask)
        {
            if (!_subscribed.Contains(symbol) || bid <= 0 || ask <= 0 || ask < bid) return;
            _lastQuote[symbol] = DateTime.UtcNow;
            var fired = _engine.OnValue(symbol, "price", (bid + ask) / 2, DateTime.UtcNow);
            if (fired.Count == 0) return;
            foreach (var e in fired) Enqueue(e);
            _ = SyncSubscriptionsAsync();
        }

        /// <summary>Lo llama <see cref="GexWarmService"/> después de cada recálculo.</summary>
        public void OnGex(string symbol, double? gammaZero, double? callWall, double? putWall)
        {
            var now = DateTime.UtcNow;
            foreach (var (metric, value) in new[] { ("gamma_zero", gammaZero), ("call_wall", callWall), ("put_wall", putWall) })
                if (value != null)
                    foreach (var e in _engine.OnValue(symbol, metric, value.Value, now)) Enqueue(e);
        }

        private async Task SyncSubscriptionsAsync()
        {
            await _subLock.WaitAsync();
            try
            {
                var want = _engine.Symbols("price").ToHashSet(StringComparer.OrdinalIgnoreCase);
                var add = want.Where(s => !_subscribed.Contains(s)).ToList();
                var remove = _subscribed.Where(s => !want.Contains(s)).ToList();
                if (add.Count > 0)
                {
                    await _dx.SubscribeBatchAsync(add, new[] { "Quote" });
                    var now = DateTime.UtcNow;
                    foreach (var s in add) _lastQuote[s] = now;                 // desde acá corre el «sin precio»
                    _subscribed = new HashSet<string>(_subscribed.Concat(add), StringComparer.OrdinalIgnoreCase);
                }
                if (remove.Count > 0)
                {
                    await _dx.UnsubscribeBatchAsync(remove, new[] { "Quote" });
                    foreach (var s in remove) _lastQuote.TryRemove(s, out _);
                    _subscribed = new HashSet<string>(_subscribed.Except(remove, StringComparer.OrdinalIgnoreCase),
                        StringComparer.OrdinalIgnoreCase);
                }
            }
            catch (Exception ex)
            {
                _logger.LogWarning(ex, "Vigilancia: no se pudo actualizar la suscripción de precios");
                foreach (var s in _engine.Symbols("price").Where(s => !_subscribed.Contains(s)))
                    if (_seen.TryAdd($"subfail:{s}:{DateTime.UtcNow:yyyyMMddHH}", 0))
                        Health(s, $"GaleCore no pudo pedir los precios de {s}: sus reglas de precio no se están evaluando");
            }
            finally { _subLock.Release(); }
        }

        // ── SHADOW ────────────────────────────────────────────────

        private void OnShadowEvent(OperationalEvent evt)
        {
            if (!ShadowTypes.Contains(evt.EventType)
                && !(evt.EventType == "EVALUATION_COMPLETED" && _engine.HasEvaluationRule(evt.InstanceId))) return;
            _ = ShadowAsync(evt.InstanceId, evt.EventType.ToLowerInvariant(), evt.Timestamp);
        }

        /// <summary>
        /// Después de cada valuación de posiciones (<see cref="ShadowPositionMonitorService"/>): avisa una vez cuando una
        /// posición cruza a la mitad del stop o se queda sin precio en rueda; el resto del tiempo no hace nada.
        /// </summary>
        public void CheckPositions(DateTime nowUtc)
        {
            foreach (var p in _shadow.OpenPositions())
            {
                if (p.EntryCredit > 0 && p.LastSpreadValue is double v && (v - p.EntryCredit) / p.EntryCredit >= NearStopMultiple
                    && _seen.TryAdd($"near:{p.PositionId}", 0))
                    _ = ShadowAsync(p.InstanceId, "near_stop", nowUtc);
                var since = p.LastValuedAt ?? p.EntryAt;
                if (_engine.InSession(nowUtc) && nowUtc - since > NoPriceAfter
                    && _seen.TryAdd($"noprice:{p.PositionId}:{p.LastValuedAt:O}", 0))
                    _ = ShadowAsync(p.InstanceId, "no_price", nowUtc);
            }
        }

        private void ShadowOpenOfSession(DateTime now)
        {
            foreach (var instanceId in _shadow.OpenPositions().Select(p => p.InstanceId).Distinct())
                _ = ShadowAsync(instanceId, "session_open", now);      // eventos del calendario antes del vencimiento
        }

        private async Task ShadowAsync(string instanceId, string reason, DateTime at)
        {
            try
            {
                var user = await OwnerAsync(instanceId);
                if (user == null)
                {
                    _logger.LogWarning("Vigilancia: evento SHADOW {Reason} de {Instance} sin usuario (configurar Watch:ShadowUser)",
                        reason, instanceId);
                    return;
                }
                Enqueue(new WatchEvent(user, "shadow", at, Reason: reason));
                _wake.Release();
            }
            catch (Exception ex) { _logger.LogWarning(ex, "Vigilancia: evento SHADOW sin dueño ({Instance})", instanceId); }
        }

        private async Task<string?> OwnerAsync(string instanceId)
        {
            var by = _shadow.GetInstance(instanceId)?.DeployedBy;
            if (string.IsNullOrWhiteSpace(by) || by == "SYSTEM" || !Guid.TryParse(by, out var id)) return _shadowUser;
            if (_usernames.TryGetValue(by, out var cached)) return cached;
            var (name, _) = await _users.ReadProfileAsync(id, CancellationToken.None);
            if (name != null) _usernames[by] = name;
            return name;
        }

        // ── cierre de la rueda ────────────────────────────────────

        private async Task CloseOfSessionAsync(DateTime now, CancellationToken ct)
        {
            var symbols = _engine.Symbols("iv_rank");
            if (symbols.Count > 0)
            {
                using var scope = _scopes.CreateScope();
                var mediator = scope.ServiceProvider.GetRequiredService<IMediator>();
                foreach (var s in symbols)
                {
                    try
                    {
                        var r = await mediator.Send(new IVRankRequest { Symbol = s }, ct);
                        if (r != null)
                            foreach (var e in _engine.OnValue(s, "iv_rank", r.IVRank, now, requireSession: false)) Enqueue(e);
                    }
                    catch (Exception ex) when (ex is not OperationCanceledException)
                    { _logger.LogWarning(ex, "Vigilancia: IV rank de {Symbol} no se pudo leer", s); }
                }
            }
            // También a quien no tiene reglas: el resumen del día hace que su Lab renueve las ruedas que vienen.
            foreach (var user in _engine.Users().Union(_labs.Keys, StringComparer.OrdinalIgnoreCase))
                Enqueue(new WatchEvent(user, "day", now, Day: _engine.TakeDay(user)));
            var running = _shadow.RunningInstances().Select(i => i.InstanceId).ToList();
            foreach (var instanceId in running)
                _ = ShadowAsync(instanceId, "session_close", now);      // estrategia trabada: mismo motivo día tras día
        }

        // ── salud ─────────────────────────────────────────────────

        /// <summary>
        /// Con reglas de precio activas en rueda, un símbolo sin cotización hace más de <see cref="NoPriceAfter"/> se avisa
        /// una vez por hueco; si el calendario de ruedas que se conoce se acaba, también (antes eran fallas mudas).
        /// </summary>
        private void CheckStale(DateTime now)
        {
            if (_engine.SessionOpen(now) is DateTime open)
                foreach (var s in _subscribed)
                    if (_lastQuote.TryGetValue(s, out var last) && (last < open ? open : last) is var since
                        && now - since > NoPriceAfter && _seen.TryAdd($"stale:{s}:{since:O}", 0))
                        Health(s, $"Sin precio de {s} desde las {TimeZoneInfo.ConvertTimeFromUtc(since, NewYork):HH:mm} (NY): "
                                  + "sus reglas de precio no se están evaluando");
            var lastClose = _engine.LastKnownClose();
            if (_labs.Count > 0 && (lastClose == null || lastClose.Value - now < TimeSpan.FromDays(2))
                && _seen.TryAdd($"sessions:{lastClose:O}", 0))
                foreach (var user in _labs.Keys)
                    Enqueue(new WatchEvent(user, "health", now, Reason: lastClose == null
                        ? "GaleCore no tiene el calendario de ruedas: hasta que el Lab se lo pase no evalúa nada"
                        : $"El calendario de ruedas de GaleCore se acaba el {TimeZoneInfo.ConvertTimeFromUtc(lastClose.Value, NewYork):dd/MM}: "
                          + "hace falta que el Lab lo renueve"));
        }

        private void Health(string symbol, string reason)
        {
            _logger.LogWarning("Vigilancia: {Reason}", reason);
            foreach (var user in _engine.UsersWith(symbol, "price"))
                Enqueue(new WatchEvent(user, "health", DateTime.UtcNow, Reason: reason));
        }

        // ── entrega al Lab ────────────────────────────────────────

        private void Enqueue(WatchEvent e)
        {
            var list = _pending.GetOrAdd(e.User, _ => new List<WatchEvent>());
            lock (list)
            {
                if (e.Kind == "shadow" && list.Any(x => x.Kind == "shadow")) return;   // una corrida mira todo SHADOW
                list.Add(e);
            }
            _wake.Release();
        }

        public IReadOnlyList<WatchEvent> Pending(string user) =>
            _pending.TryGetValue(user, out var l) ? l.ToList() : new List<WatchEvent>();

        private async Task DeliverAsync(CancellationToken ct)
        {
            if (_pending.IsEmpty || DateTime.UtcNow < _nextTry || !await _deliverLock.WaitAsync(0, ct)) return;
            try
            {
                var failed = false;
                foreach (var user in _pending.Keys.ToList())
                {
                    if (!_pending.TryGetValue(user, out var list)) continue;
                    WatchEvent[] batch;
                    lock (list) batch = list.ToArray();
                    if (batch.Length == 0) { _pending.TryRemove(user, out _); continue; }
                    if (!_labs.TryGetValue(user, out var lab))
                    {
                        _logger.LogWarning("Vigilancia: {User} no tiene Lab configurado (Watch:Labs); {N} evento(s) sin entregar", user, batch.Length);
                        lock (list) list.RemoveAll(batch.Contains);
                        continue;
                    }
                    try
                    {
                        using var req = new HttpRequestMessage(HttpMethod.Post, lab + "/watch/event")
                        { Content = JsonContent.Create(new { events = batch }) };
                        if (!string.IsNullOrEmpty(_labKey)) req.Headers.Add("X-Watch-Key", _labKey);
                        using var res = await Deliver.SendAsync(req, ct);
                        res.EnsureSuccessStatusCode();
                        lock (list) list.RemoveAll(batch.Contains);
                    }
                    catch (Exception ex) when (ex is not OperationCanceledException)
                    {
                        failed = true;
                        _logger.LogWarning("Vigilancia: el Lab de {User} no respondió ({Error}); se reintenta", user, ex.Message);
                    }
                }
                _retry = failed ? TimeSpan.FromSeconds(Math.Min(Math.Max(_retry.TotalSeconds * 2, 30), 900)) : TimeSpan.Zero;
                _nextTry = DateTime.UtcNow + _retry;
            }
            finally { _deliverLock.Release(); }
        }

        private async Task PullFromLabsAsync(CancellationToken ct)
        {
            foreach (var (user, lab) in _labs)
            {
                try
                {
                    using var req = new HttpRequestMessage(HttpMethod.Get, lab + "/watch/rules");
                    if (!string.IsNullOrEmpty(_labKey)) req.Headers.Add("X-Watch-Key", _labKey);
                    using var res = await Http.SendAsync(req, ct);
                    res.EnsureSuccessStatusCode();
                    var body = await res.Content.ReadFromJsonAsync<WatchRulesBody>(cancellationToken: ct);
                    if (body != null) await ReplaceAsync(user, body.Rules ?? new(), body.Sessions);
                }
                catch (Exception ex) when (ex is not OperationCanceledException)
                {   // el Lab apagado empuja sus reglas al arrancar: no se reintenta en loop
                    _logger.LogInformation("Vigilancia: reglas de {User} sin leer de su Lab ({Error}); llegan cuando el Lab arranque", user, ex.Message);
                }
            }
        }
    }

    /// <summary>Cuerpo de PUT /App/Watch/Rules y de GET /watch/rules del Lab.</summary>
    public sealed class WatchRulesBody
    {
        public List<WatchRule>? Rules { get; set; }
        public List<WatchSession>? Sessions { get; set; }
    }
}
