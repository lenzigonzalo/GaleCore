using System.Text.Json;
using DataFeed.Application.App.Runtime;
using DataFeed.Application.Data.News;
using DataFeed.Application.Shared;
using DataFeed.Infrastructure.Providers;
using DataFeed.Infrastructure.Providers.Ibkr;
using DataFeed.Infrastructure.Providers.Iol;
using DataFeed.Infrastructure.Providers.Tastytrade;
using DataFeed.Repositories;
using Microsoft.EntityFrameworkCore;

namespace DataFeed.Application.App.News
{
    /// <summary>
    /// Qué pasó con una señal: ok | none (no hay nada cargado) | not_linked | credential_invalid | unavailable | error.
    /// Nunca falta una señal en la respuesta: si no dio tickers, dice por qué.
    /// </summary>
    public sealed record SignalGroup(string Status, IReadOnlyList<string> Tickers, string? Message, IReadOnlyList<BrokerSignal>? Brokers = null);

    public sealed record BrokerSignal(string Id, string Status, IReadOnlyList<string> Tickers, string? Message);

    public sealed record NewsSignals(SignalGroup Positions, SignalGroup Shadow, SignalGroup Watchlist, SignalGroup Interests,
        SignalGroup Mentioned, IReadOnlyList<string> Truncated);

    public sealed record UserNewsResponse(IReadOnlyList<RankedNewsItem> Items, NewsSignals Signals, IReadOnlyList<NewsSourceStatus> Sources);

    /// <summary>Un ticker que opera una estrategia SHADOW en RUNNING del usuario, con el nombre de la estrategia.</summary>
    public sealed record ShadowTicker(string Ticker, string Strategy);

    /// <summary>Una posición como ticker de EE.UU.; <paramref name="Local"/> es el ticker del broker si es otro (IOL: YPFD es el ADR YPF).</summary>
    public sealed record HeldTicker(string Ticker, string? Local = null);

    /// <summary>
    /// De dónde salen los tickers de las posiciones de un broker: el subyacente de cada posición (las opciones cuentan por el suyo).
    /// <paramref name="Included"/> dice si el usuario dejó el broker en su cartera (el interruptor «incluir»); sin él cuenta siempre.
    /// </summary>
    public sealed record BrokerPositionsReader(string Id, string Name, Func<Guid, CancellationToken, Task<IReadOnlyList<HeldTicker>>> Read,
        Func<Guid, CancellationToken, Task<bool>>? Included = null);

    /// <summary>Lo que guarda el espacio del usuario (<c>trader_space_items</c>) y las noticias leen: su watchlist y sus intereses.</summary>
    public interface INewsSignalStore
    {
        /// <summary>El contenido del ítem del usuario con ese tipo y clave; null si no existe.</summary>
        Task<string?> GetContentAsync(Guid ownerId, string kind, string key, CancellationToken ct);
    }

    public sealed class EfNewsSignalStore : INewsSignalStore
    {
        private readonly Func<GaleCoreDbContext> _newContext;

        public EfNewsSignalStore(Func<GaleCoreDbContext> newContext) => _newContext = newContext;

        public async Task<string?> GetContentAsync(Guid ownerId, string kind, string key, CancellationToken ct)
        {
            await using var db = _newContext();
            return await db.TraderSpaceItems.AsNoTracking()
                .Where(i => i.OwnerId == ownerId && i.Kind == kind && i.Key == key)
                .Select(i => i.Content)
                .FirstOrDefaultAsync(ct);
        }
    }

    /// <summary>
    /// Noticias del usuario ordenadas por relevancia, con su motivo (WS-0117, fase 2). Lee sus señales (posiciones de cada
    /// broker, estrategias SHADOW en RUNNING, watchlist, intereses y lo hablado en el chat), pide las noticias a
    /// <see cref="NewsHandler"/> con esos tickers y las puntúa con <see cref="NewsRelevance"/>. Un broker sin vincular o
    /// caído no tumba nada: queda dicho en <c>signals</c>. No hay nada periódico: cada pedido lee lo que necesita.
    /// </summary>
    public sealed class UserNewsService
    {
        public const int DefaultLimit = 30;

        private readonly INewsSignalStore? _store;
        private readonly IReadOnlyList<BrokerPositionsReader> _brokers;
        private readonly Func<Guid, IReadOnlyList<ShadowTicker>> _shadow;
        private readonly Func<string, CancellationToken, Task<bool>> _knownTicker;
        private readonly Func<NewsRequest, CancellationToken, Task<SourcedResponse<NewsResult>>> _news;
        private readonly Func<DateTime> _now;

        public UserNewsService(INewsSignalStore? store, IReadOnlyList<BrokerPositionsReader> brokers, Func<Guid, IReadOnlyList<ShadowTicker>> shadow,
            Func<string, CancellationToken, Task<bool>> knownTicker, Func<NewsRequest, CancellationToken, Task<SourcedResponse<NewsResult>>> news,
            Func<DateTime>? now = null)
        {
            _store = store;
            _brokers = brokers;
            _shadow = shadow;
            _knownTicker = knownTicker;
            _news = news;
            _now = now ?? (() => DateTime.UtcNow);
        }

        public async Task<UserNewsResponse> GetAsync(Guid userId, int? days, int? limit, string? mentioned, CancellationToken ct)
        {
            var window = days ?? 3;
            if (window is < 1 or > 30)
                throw new ValidationException("Days debe estar entre 1 y 30");
            var max = limit ?? DefaultLimit;
            if (max is < 1 or > 200)
                throw new ValidationException("Limit debe estar entre 1 y 200");

            var positionsTask = ReadPositionsAsync(userId, ct);
            var watchlistTask = ReadWatchlistAsync(userId, ct);
            var interestsTask = ReadInterestsAsync(userId, ct);
            var (positions, locals) = await positionsTask;
            var shadow = ReadShadow(userId, out var shadowSignals);
            var watchlist = await watchlistTask;
            var interests = await interestsTask;
            var mention = ReadMentioned(mentioned);

            // Orden de lectura = desempate a igual peso; el peso mayor gana en Merge.
            var signals = positions.Tickers.Select(t => NewsRelevance.Position(t, locals.GetValueOrDefault(t)))
                .Concat(shadowSignals)
                .Concat(watchlist.Tickers.Select(NewsRelevance.Watchlist))
                .Concat(interests.Tickers.Select(NewsRelevance.Interest))
                .Concat(mention.Tickers.Select(NewsRelevance.Mentioned))
                .ToList();

            if (signals.Count == 0)
                return new UserNewsResponse(Array.Empty<RankedNewsItem>(), new NewsSignals(positions, shadow, watchlist, interests, mention, Array.Empty<string>()),
                    Array.Empty<NewsSourceStatus>());

            var (requested, truncated) = NewsRelevance.PickTickers(signals);
            // Se piden todas las noticias de la ventana (sin el corte por fecha): se rankea primero y recién después se aplica `limit`,
            // así un 8-K de una posición no queda afuera por titulares más nuevos de otra fuente.
            var news = await _news(new NewsRequest { Tickers = string.Join(",", requested), Days = window, Unlimited = true }, ct);
            var universe = NewsRelevance.WithMacro(signals);
            var items = NewsRelevance.Rank(news.Data.Items, universe, _now(), max);
            return new UserNewsResponse(items, new NewsSignals(positions, shadow, watchlist, interests, mention, truncated), news.Data.Sources);
        }

        // ── señales ───────────────────────────────────────────────────────────────────────────────────────────

        private async Task<(SignalGroup Group, Dictionary<string, string> Locals)> ReadPositionsAsync(Guid userId, CancellationToken ct)
        {
            var locals = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
            var results = await Task.WhenAll(_brokers.Select(b => ReadBrokerAsync(b, userId, locals, ct)));
            var tickers = results.SelectMany(r => r.Tickers).Distinct().ToList();
            var status = results.Any(r => r.Status == "ok") ? "ok"
                : results.Any(r => r.Status is "error" or "credential_invalid") ? "error"
                : results.Any(r => r.Status == "excluded") ? "excluded" : "not_linked";
            var message = status == "ok" && tickers.Count == 0 ? "Hay un broker vinculado, pero sin posiciones." : null;
            return (new SignalGroup(status, tickers, message, results), locals);
        }

        private static async Task<BrokerSignal> ReadBrokerAsync(BrokerPositionsReader broker, Guid userId, Dictionary<string, string> locals, CancellationToken ct)
        {
            try
            {
                // El interruptor «incluir» de Configuración › Conexiones: un broker excluido no aporta posiciones y se dice.
                if (broker.Included != null && !await broker.Included(userId, ct))
                    return new BrokerSignal(broker.Id, "excluded", Array.Empty<string>(), $"Dejaste {broker.Name} fuera de tu cartera (Configuración › Conexiones › Brokers): no cuenta.");
                var held = await broker.Read(userId, ct);
                var tickers = new List<string>();
                foreach (var h in held)
                {
                    var t = Ticker(h.Ticker);
                    if (t == null || tickers.Contains(t))
                        continue;
                    tickers.Add(t);
                    if (!string.IsNullOrWhiteSpace(h.Local))
                        lock (locals)
                            locals.TryAdd(t, h.Local.Trim().ToUpperInvariant());
                }
                return new BrokerSignal(broker.Id, "ok", tickers, null);
            }
            catch (BrokerAccountNotLinkedException)
            {
                return new BrokerSignal(broker.Id, "not_linked", Array.Empty<string>(), $"No vinculaste {broker.Name}.");
            }
            catch (Exception ex) when (ex is BrokerCredentialInvalidException or IolCredentialInvalidException or IbkrCredentialInvalidException)
            {
                return new BrokerSignal(broker.Id, "credential_invalid", Array.Empty<string>(), $"{broker.Name} rechazó tu credencial: revisala en Configuración › Conexiones.");
            }
            catch (UpstreamSourceException ex)
            {
                return new BrokerSignal(broker.Id, "error", Array.Empty<string>(), $"{broker.Name} no respondió: {ex.Message}");
            }
            catch (Exception ex) when (ex is not OperationCanceledException || !ct.IsCancellationRequested)
            {
                // Una excepción inesperada de un broker tampoco tumba a los demás; el mensaje no incluye detalles del proveedor.
                return new BrokerSignal(broker.Id, "error", Array.Empty<string>(), $"{broker.Name}: falló la lectura ({ex.GetType().Name}).");
            }
        }

        private SignalGroup ReadShadow(Guid userId, out List<NewsSignal> signals)
        {
            signals = new();
            try
            {
                foreach (var s in _shadow(userId))
                {
                    var ticker = Ticker(s.Ticker);
                    if (ticker != null && !signals.Any(x => x.Ticker == ticker))
                        signals.Add(NewsRelevance.Shadow(ticker, s.Strategy));
                }
            }
            catch (Exception ex)
            {
                signals = new();
                return new SignalGroup("error", Array.Empty<string>(), $"No se pudieron leer tus estrategias SHADOW ({ex.GetType().Name}).");
            }
            var tickers = signals.Select(s => s.Ticker).ToList();
            return tickers.Count > 0 ? new SignalGroup("ok", tickers, null)
                : new SignalGroup("none", tickers, "No tenés estrategias SHADOW corriendo.");
        }

        private async Task<SignalGroup> ReadWatchlistAsync(Guid userId, CancellationToken ct)
        {
            if (_store == null)
                return new SignalGroup("unavailable", Array.Empty<string>(), "Este servidor no tiene base: no se puede leer tu watchlist.");
            try
            {
                var content = await _store.GetContentAsync(userId, "preference", "watchlist", ct);
                if (string.IsNullOrWhiteSpace(content))
                    return new SignalGroup("none", Array.Empty<string>(), "No tenés una watchlist guardada.");
                var tickers = ParseWatchlist(content);
                return tickers.Count > 0 ? new SignalGroup("ok", tickers, null)
                    : new SignalGroup("none", tickers, "Tu watchlist no tiene símbolos.");
            }
            catch (JsonException)
            {
                return new SignalGroup("error", Array.Empty<string>(), "Tu watchlist no tiene el formato esperado (groups con symbols).");
            }
            catch (Exception ex) when (ex is not OperationCanceledException || !ct.IsCancellationRequested)
            {
                return new SignalGroup("error", Array.Empty<string>(), $"No se pudo leer tu watchlist ({ex.GetType().Name}).");
            }
        }

        /// <summary>Los símbolos de <c>{groups:[{name,symbols}]}</c>, normalizados y sin repetir.</summary>
        public static List<string> ParseWatchlist(string json)
        {
            using var doc = JsonDocument.Parse(json);
            var symbols = new List<string>();
            if (doc.RootElement.ValueKind == JsonValueKind.Object && doc.RootElement.TryGetProperty("groups", out var groups) && groups.ValueKind == JsonValueKind.Array)
                foreach (var g in groups.EnumerateArray())
                    if (g.ValueKind == JsonValueKind.Object && g.TryGetProperty("symbols", out var list) && list.ValueKind == JsonValueKind.Array)
                        symbols.AddRange(list.EnumerateArray().Where(s => s.ValueKind == JsonValueKind.String).Select(s => s.GetString()!));
            return Normalize(symbols).ToList();
        }

        private async Task<SignalGroup> ReadInterestsAsync(Guid userId, CancellationToken ct)
        {
            if (_store == null)
                return new SignalGroup("unavailable", Array.Empty<string>(), "Este servidor no tiene base: no se pueden leer tus intereses.");
            try
            {
                var content = await _store.GetContentAsync(userId, "convention", "intereses", ct);
                if (string.IsNullOrWhiteSpace(content))
                    return new SignalGroup("none", Array.Empty<string>(), "No tenés intereses guardados en tu perfil.");
                var candidates = NewsRelevance.CandidateTickers(content);
                if (candidates.Count == 0)
                    return new SignalGroup("none", Array.Empty<string>(), "No se reconoció ningún ticker en tus intereses.");
                // Cada candidato se valida contra el mapa de tickers de la SEC; los ETF conocidos valen sin consultarla. Si el mapa
                // no está a mano no se adivina: es mejor perder los tickers de los intereses que meter falsos positivos, y se dice.
                var known = new List<string>();
                var secDown = false;
                foreach (var c in candidates)
                {
                    if (NewsRelevance.KnownEtfs.Contains(c))
                    {
                        known.Add(c);
                        continue;
                    }
                    if (secDown)
                        continue;
                    try
                    {
                        if (await _knownTicker(c, ct))
                            known.Add(c);
                    }
                    catch (Exception ex) when (ex is not OperationCanceledException || !ct.IsCancellationRequested)
                    {
                        secDown = true;
                    }
                }
                if (known.Count > 0)
                    return new SignalGroup("ok", known, secDown ? "No se pudieron validar los demás tickers de tus intereses contra la SEC: no se usan (sólo los ETF conocidos)." : null);
                return secDown ? new SignalGroup("unavailable", Array.Empty<string>(), "No se pudieron validar los tickers de tus intereses contra la SEC: no se usan.")
                    : new SignalGroup("none", known, "Ningún candidato de tus intereses está en la lista de tickers de la SEC.");
            }
            catch (Exception ex) when (ex is not OperationCanceledException || !ct.IsCancellationRequested)
            {
                return new SignalGroup("error", Array.Empty<string>(), $"No se pudieron leer tus intereses ({ex.GetType().Name}).");
            }
        }

        private static SignalGroup ReadMentioned(string? raw)
        {
            var parts = (raw ?? "").Split(',', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries);
            if (parts.Length == 0)
                return new SignalGroup("none", Array.Empty<string>(), "No se pasó ningún ticker en mentioned.");
            var valid = Normalize(parts).ToList();
            var ignored = parts.Where(p => Ticker(p) == null).ToList();
            return new SignalGroup(valid.Count > 0 ? "ok" : "none", valid,
                ignored.Count > 0 ? $"Se ignoraron por no ser tickers: {string.Join(", ", ignored)}." : null);
        }

        // ── tickers ───────────────────────────────────────────────────────────────────────────────────────────

        /// <summary>El ticker en mayúsculas si tiene la forma que aceptan las fuentes; null si no (un futuro «/ES», un par «BTC/USD»…).</summary>
        private static string? Ticker(string? symbol)
        {
            var t = (symbol ?? "").Trim().ToUpperInvariant();
            return NewsHandler.IsTicker(t) ? t : null;
        }

        private static List<string> Normalize(IEnumerable<string> symbols)
            => symbols.Select(Ticker).Where(t => t != null).Select(t => t!).Distinct().ToList();

        // ── lectura de posiciones por broker ──────────────────────────────────────────────────────────────────

        /// <summary>Subyacente de una posición de Tastytrade: el de la opción, o el símbolo mismo si es una acción.</summary>
        public static string? UnderlyingOf(string? symbol, string? underlying)
            => string.IsNullOrWhiteSpace(underlying) ? FirstToken(symbol) : underlying;

        /// <summary>Subyacente de una posición de IBKR: el campo del reporte, o la primera palabra del símbolo de la opción («AAPL 240119C00150000»).</summary>
        public static string? FirstToken(string? symbol)
            => (symbol ?? "").Split(' ', StringSplitOptions.RemoveEmptyEntries).FirstOrDefault();

        /// <summary>
        /// ADR de EE.UU. de las acciones argentinas principales, por ticker de IOL. Tabla chica y explícita a propósito: un
        /// ticker local que no está acá (y no es un CEDEAR) no tiene noticias en EE.UU. y queda afuera. Null = sin ADR.
        /// </summary>
        public static readonly IReadOnlyDictionary<string, string?> IolAdrs = new Dictionary<string, string?>(StringComparer.OrdinalIgnoreCase)
        {
            ["YPFD"] = "YPF", ["GGAL"] = "GGAL", ["PAMP"] = "PAM", ["BMA"] = "BMA", ["BBAR"] = "BBAR", ["SUPV"] = "SUPV",
            ["CEPU"] = "CEPU", ["TGSU2"] = "TGS", ["TEO"] = "TEO", ["TECO2"] = "TEO", ["LOMA"] = "LOMA", ["CRES"] = "CRESY",
            ["EDN"] = "EDN", ["IRSA"] = "IRS", ["TXAR"] = null, ["ALUA"] = null,
        };

        /// <summary>
        /// El ticker de EE.UU. de una posición de IOL: el ADR si está en <see cref="IolAdrs"/>; el mismo símbolo si es un CEDEAR
        /// (SPY, GLD, AAPL…); null para lo demás (bonos, letras, cauciones, FCI, dólar), que no tiene noticias de EE.UU.
        /// </summary>
        public static HeldTicker? IolTickerOf(string? symbol, string? type)
        {
            var local = (symbol ?? "").Trim().ToUpperInvariant();
            if (local.Length == 0)
                return null;
            if (IolAdrs.TryGetValue(local, out var adr))
                return adr == null ? null : new HeldTicker(adr, local);
            return (type ?? "").Contains("CEDEAR", StringComparison.OrdinalIgnoreCase) ? new HeldTicker(local) : null;
        }

        /// <summary>Las instancias RUNNING del usuario y los símbolos de su universo, para leer las estrategias SHADOW sin base.</summary>
        public static IReadOnlyList<ShadowTicker> ShadowTickersOf(ShadowRuntimeStore store, Guid userId)
        {
            var deployedBy = ShadowRuntimeOwner.DeployedByOf(userId);
            var result = new List<ShadowTicker>();
            foreach (var instance in store.RunningInstances().Where(i => i.DeployedBy == deployedBy))
            {
                var spec = store.SpecFor(instance);
                var name = !string.IsNullOrWhiteSpace(spec?.Identity.DisplayName) ? spec!.Identity.DisplayName : instance.SpecName;
                foreach (var symbol in spec?.Universe.Symbols ?? new List<string>())
                    result.Add(new ShadowTicker(symbol, name));
            }
            return result;
        }
    }
}
