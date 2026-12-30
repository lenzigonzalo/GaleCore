using System.Text.Json;
using DataFeed.Application.App.Connections;
using DataFeed.Application.Data.Argentina;
using DataFeed.Application.Data.Tastytrade.AccountBalances;
using DataFeed.Application.Data.Tastytrade.AccountPositions;
using DataFeed.Infrastructure.Providers;
using DataFeed.Infrastructure.Providers.Ibkr;
using DataFeed.Infrastructure.Providers.Iol;
using DataFeed.Infrastructure.Providers.Tastytrade;
using Microsoft.Extensions.Logging;
using Newtonsoft.Json;

namespace DataFeed.Application.App.Brokers
{
    public sealed class BrokerCheckView
    {
        public DateTime At { get; set; }
        public bool Ok { get; set; }
        public string Message { get; set; } = "";
    }

    /// <summary>Una fila de Configuración › Conexiones › Brokers. Nunca lleva credenciales, sólo el hint.</summary>
    public sealed class BrokerView
    {
        public string Id { get; set; } = "";
        public string Name { get; set; } = "";

        /// <summary>connected | missing | invalid | soon</summary>
        public string Status { get; set; } = "";

        /// <summary>¿Entra en la cartera consolidada?</summary>
        public bool Include { get; set; } = true;

        [JsonProperty(NullValueHandling = NullValueHandling.Ignore)]
        public string? Hint { get; set; }

        [JsonProperty(NullValueHandling = NullValueHandling.Ignore)]
        public BrokerCheckView? LastCheck { get; set; }

        public string Description { get; set; } = "";
    }

    public sealed record BrokerTestResult(bool Ok, string Status, string Message, DateTime At);

    public enum BrokerWriteOutcome { Ok, UnknownBroker, Invalid, Rejected, StorageUnavailable }

    /// <summary>
    /// Brokers del usuario en la cartera consolidada (WS-0108): estado, interruptor «incluir», credenciales de IOL e IBKR (cifradas con
    /// <see cref="ITokenProtector"/>, probadas contra el broker antes de guardar), prueba de conexión y la cartera de IOL e IBKR.
    /// Tastytrade sigue con su credencial en <c>accounts</c>. Nada de lo que devuelve ni loguea incluye contraseñas ni tokens.
    /// Sin base la API arranca igual: la lista sale con todo «missing» y las escrituras contestan «storage no disponible».
    /// </summary>
    public sealed class BrokersService
    {
        public const string Tastytrade = "tastytrade";
        public const string Ibkr = "ibkr";
        public const string Iol = "iol";
        public const int MaxFieldLength = 200;
        public const int MaxQueryIdLength = 16;

        private readonly IBrokerStore? _store;
        private readonly ITokenProtector _protector;
        private readonly IIolClient _iol;
        private readonly IIbkrFlexClient _ibkr;
        private readonly Func<CancellationToken, Task>? _tastytradeProbe;
        private readonly ILogger<BrokersService> _logger;
        private readonly Func<DateTime> _now;
        private readonly Func<CancellationToken, Task<(AccountBalancesResponse Balances, AccountPositionsResponse Positions)>>? _tastytradePortfolio;
        private readonly Func<CancellationToken, Task<DolarQuote?>>? _mep;
        private readonly Func<DateOnly, CancellationToken, Task<(List<DataFeed.Infrastructure.Providers.Tastytrade.Models.AccountTransactionModel> Transactions, List<NetLiqPoint>? History)>>? _tastytradeActivity;
        private readonly Func<Guid, DateOnly, CancellationToken, Task<IReadOnlyList<SnapshotRecord>>>? _snapshots;
        private readonly Func<CancellationToken, Task<MepContext>>? _mepContext;
        private readonly Func<CancellationToken, Task<IReadOnlyList<DataFeed.Application.App.Trade.DailyBar>?>>? _spy;

        /// <param name="tastytradeProbe">Lee los balances de Tastytrade del usuario actual (el mismo handler de Data/Tastytrade/Account/Balances).</param>
        /// <param name="tastytradePortfolio">Balances y posiciones de Tastytrade del usuario actual (cartera consolidada).</param>
        /// <param name="mep">Cotización MEP (casa «bolsa» de DolarAPI) para pasar pesos a dólares; null si no hay.</param>
        /// <param name="tastytradeActivity">Transacciones desde una fecha e historia del valor de la cuenta de Tastytrade del usuario actual (WS-0130 tramo B).</param>
        public BrokersService(IBrokerStore? store, ITokenProtector protector, IIolClient iol, IIbkrFlexClient ibkr,
            Func<CancellationToken, Task>? tastytradeProbe, ILogger<BrokersService> logger, Func<DateTime>? now = null,
            Func<CancellationToken, Task<(AccountBalancesResponse Balances, AccountPositionsResponse Positions)>>? tastytradePortfolio = null,
            Func<CancellationToken, Task<DolarQuote?>>? mep = null,
            Func<DateOnly, CancellationToken, Task<(List<DataFeed.Infrastructure.Providers.Tastytrade.Models.AccountTransactionModel> Transactions, List<NetLiqPoint>? History)>>? tastytradeActivity = null,
            Func<Guid, DateOnly, CancellationToken, Task<IReadOnlyList<SnapshotRecord>>>? snapshots = null,
            Func<CancellationToken, Task<MepContext>>? mepContext = null,
            Func<CancellationToken, Task<IReadOnlyList<DataFeed.Application.App.Trade.DailyBar>?>>? spy = null)
        {
            _spy = spy;
            _tastytradeActivity = tastytradeActivity;
            _snapshots = snapshots;
            _mepContext = mepContext;
            _tastytradePortfolio = tastytradePortfolio;
            _mep = mep;
            _store = store;
            _protector = protector;
            _iol = iol;
            _ibkr = ibkr;
            _tastytradeProbe = tastytradeProbe;
            _logger = logger;
            _now = now ?? (() => DateTime.UtcNow);
        }

        /// <summary>Hay base y la clave de cifrado sirve.</summary>
        public bool StorageReady()
        {
            if (_store == null) return false;
            try { _protector.Unprotect(_protector.Protect("x")); return true; }
            catch (Exception) { return false; }
        }

        // ── lista ─────────────────────────────────────────────────────────────────────────────────────────────

        public async Task<List<BrokerView>> ListAsync(Guid userId, CancellationToken ct)
        {
            var rows = await LoadRowsAsync(userId, ct);
            var list = new List<BrokerView>();
            foreach (var def in ConnectionCatalog.All.Where(c => c.Kind == ConnectionKind.Broker))
                list.Add(await BuildViewAsync(def, userId, rows, ct));
            return list;
        }

        public async Task<BrokerView?> GetAsync(Guid userId, string id, CancellationToken ct)
        {
            var def = FindBroker(id);
            return def == null ? null : await BuildViewAsync(def, userId, await LoadRowsAsync(userId, ct), ct);
        }

        private async Task<Dictionary<string, UserBrokerRow>> LoadRowsAsync(Guid userId, CancellationToken ct)
        {
            var rows = new Dictionary<string, UserBrokerRow>(StringComparer.OrdinalIgnoreCase);
            if (_store == null) return rows;
            try { foreach (var r in await _store.LoadAsync(userId, ct)) rows[r.Broker] = r; }
            catch (Exception ex) { _logger.LogWarning("Brokers: no se pudo leer la tabla ({Type}).", ex.GetType().Name); }
            return rows;
        }

        private async Task<BrokerView> BuildViewAsync(ConnectionDefinition def, Guid userId, Dictionary<string, UserBrokerRow> rows, CancellationToken ct)
        {
            rows.TryGetValue(def.Id, out var row);
            var view = new BrokerView
            {
                Id = def.Id,
                Name = def.Name,
                Description = def.Description,
                Include = row?.Include ?? true,
            };
            if (row?.LastCheckAt != null && row.LastCheckOk != null)
                view.LastCheck = new BrokerCheckView { At = row.LastCheckAt.Value, Ok = row.LastCheckOk.Value, Message = row.LastCheckMessage ?? "" };
            var failed = view.LastCheck is { Ok: false };

            switch (def.Id)
            {
                case Tastytrade:
                    var linked = false;
                    if (_store != null)
                    {
                        try { linked = await _store.HasTastytradeAccountAsync(userId, ct); }
                        catch (Exception ex) { _logger.LogWarning("Brokers: no se pudo leer las cuentas ({Type}).", ex.GetType().Name); }
                    }
                    view.Status = !linked ? "missing" : failed ? "invalid" : "connected";
                    break;
                case Iol:
                    var has = !string.IsNullOrEmpty(row?.SecretCipher);
                    view.Status = !has ? "missing" : failed ? "invalid" : "connected";
                    if (has) view.Hint = row!.SecretHint;
                    break;
                case Ibkr:
                    var hasIbkr = !string.IsNullOrEmpty(row?.SecretCipher);
                    view.Status = !hasIbkr ? "missing" : failed ? "invalid" : "connected";
                    if (hasIbkr) view.Hint = row!.SecretHint;
                    break;
                default:
                    view.Status = "soon";
                    break;
            }
            return view;
        }

        private static ConnectionDefinition? FindBroker(string id)
        {
            var def = ConnectionCatalog.Find(id);
            return def?.Kind == ConnectionKind.Broker ? def : null;
        }

        // ── escrituras ────────────────────────────────────────────────────────────────────────────────────────

        /// <summary>«••1a2b»: últimos 4 del usuario de IOL, sólo si tiene 8 o más caracteres.</summary>
        public static string? Hint(string username) => PlatformConnectionsService.Hint(username);

        /// <summary>
        /// Prueba el login en IOL y, sólo si anda, guarda usuario y contraseña cifrados. Si IOL lo rechaza no guarda nada y
        /// el mensaje es el motivo. Una caída de IOL sale como <see cref="DataFeed.Infrastructure.Providers.UpstreamSourceException"/>.
        /// </summary>
        public async Task<(BrokerWriteOutcome Outcome, string? Message)> SetIolCredentialsAsync(
            Guid userId, string? username, string? password, CancellationToken ct)
        {
            var user = username?.Trim();
            if (string.IsNullOrEmpty(user) || string.IsNullOrEmpty(password) || user.Length > MaxFieldLength || password.Length > MaxFieldLength)
                return (BrokerWriteOutcome.Invalid, "El usuario y la contraseña son obligatorios.");
            if (!StorageReady()) return (BrokerWriteOutcome.StorageUnavailable, "No se pueden guardar credenciales en este servidor.");

            var credentials = new IolCredentials(user, password);
            _iol.Forget(userId);
            try { await _iol.LoginAsync(userId, credentials, ct); }
            catch (IolCredentialInvalidException ex) { return (BrokerWriteOutcome.Rejected, ex.Message); }

            var cipher = _protector.Protect(System.Text.Json.JsonSerializer.Serialize(new { username = user, password }));
            var now = _now();
            await _store!.SaveSecretAsync(userId, Iol, cipher, Hint(user), now, ct);
            await _store.SaveCheckAsync(userId, Iol, now, true, "IOL aceptó el usuario y la contraseña.", ct);
            _logger.LogInformation("Credencial de IOL cargada por {UserId}.", userId);
            return (BrokerWriteOutcome.Ok, null);
        }

        public async Task<BrokerWriteOutcome> DeleteIolCredentialsAsync(Guid userId, CancellationToken ct)
        {
            if (_store == null) return BrokerWriteOutcome.StorageUnavailable;
            await _store.ClearSecretAsync(userId, Iol, _now(), ct);
            _iol.Forget(userId);
            _logger.LogInformation("Credencial de IOL borrada por {UserId}.", userId);
            return BrokerWriteOutcome.Ok;
        }

        /// <summary>
        /// Prueba el token y la Query ID de IBKR trayendo el reporte Flex y, sólo si anda, los guarda cifrados (el hint es la
        /// Query ID). Si IBKR los rechaza no guarda nada y el mensaje es el motivo. Una caída de IBKR sale como
        /// <see cref="DataFeed.Infrastructure.Providers.UpstreamSourceException"/>.
        /// </summary>
        public async Task<(BrokerWriteOutcome Outcome, string? Message)> SetIbkrCredentialsAsync(
            Guid userId, string? token, string? queryId, CancellationToken ct)
        {
            var tok = token?.Trim();
            var query = queryId?.Trim();
            if (string.IsNullOrEmpty(tok) || tok.Length > MaxFieldLength)
                return (BrokerWriteOutcome.Invalid, "El token de Flex es obligatorio.");
            if (string.IsNullOrEmpty(query) || query.Length > MaxQueryIdLength || !query.All(char.IsAsciiDigit))
                return (BrokerWriteOutcome.Invalid, "El Query ID es obligatorio y son sólo números.");
            if (!StorageReady()) return (BrokerWriteOutcome.StorageUnavailable, "No se pueden guardar credenciales en este servidor.");

            _ibkr.Forget(userId);
            try { await _ibkr.GetReportAsync(userId, new IbkrCredentials(tok, query), false, ct); }
            catch (IbkrCredentialInvalidException ex) { return (BrokerWriteOutcome.Rejected, ex.Message); }

            var cipher = _protector.Protect(System.Text.Json.JsonSerializer.Serialize(new { token = tok, queryId = query }));
            var now = _now();
            await _store!.SaveSecretAsync(userId, Ibkr, cipher, query, now, ct);
            await _store.SaveCheckAsync(userId, Ibkr, now, true, "IBKR devolvió el reporte Flex.", ct);
            _logger.LogInformation("Credencial de IBKR cargada por {UserId}.", userId);
            return (BrokerWriteOutcome.Ok, null);
        }

        public async Task<BrokerWriteOutcome> DeleteIbkrCredentialsAsync(Guid userId, CancellationToken ct)
        {
            if (_store == null) return BrokerWriteOutcome.StorageUnavailable;
            await _store.ClearSecretAsync(userId, Ibkr, _now(), ct);
            _ibkr.Forget(userId);
            _logger.LogInformation("Credencial de IBKR borrada por {UserId}.", userId);
            return BrokerWriteOutcome.Ok;
        }

        public async Task<BrokerWriteOutcome> SetIncludeAsync(Guid userId, string id, bool include, CancellationToken ct)
        {
            var def = FindBroker(id);
            if (def == null) return BrokerWriteOutcome.UnknownBroker;
            if (_store == null) return BrokerWriteOutcome.StorageUnavailable;
            await _store.SetIncludeAsync(userId, def.Id, include, _now(), ct);
            return BrokerWriteOutcome.Ok;
        }

        // ── prueba ────────────────────────────────────────────────────────────────────────────────────────────

        /// <summary>Null si el id no es de un broker. Tastytrade: lee balances; IOL: token y saldos; IBKR: trae el reporte Flex. Guarda el resultado.</summary>
        public async Task<BrokerTestResult?> TestAsync(Guid userId, string id, CancellationToken ct)
        {
            var def = FindBroker(id);
            if (def == null) return null;
            var at = _now();
            BrokerTestResult result;
            try
            {
                result = def.Id switch
                {
                    Tastytrade => await TestTastytradeAsync(at, ct),
                    Iol => await TestIolAsync(userId, at, ct),
                    Ibkr => await TestIbkrAsync(userId, at, ct),
                    _ => new BrokerTestResult(false, "soon", $"{def.Name} todavía no se puede conectar.", at),
                };
            }
            catch (OperationCanceledException) when (!ct.IsCancellationRequested)
            {
                result = new BrokerTestResult(false, "invalid", $"{def.Name}: sin respuesta.", at);
            }
            catch (Exception ex) when (ex is not OperationCanceledException)
            {
                // Mensaje de la fuente (sin credenciales): el handler de Tastytrade lo envuelve y IOL ya lo arma sin ellas.
                result = new BrokerTestResult(false, "invalid", ex.Message, at);
            }

            if (_store != null && result.Status != "soon" && result.Status != "missing")
            {
                try { await _store.SaveCheckAsync(userId, def.Id, at, result.Ok, result.Message, ct); }
                catch (Exception ex) { _logger.LogWarning("Brokers: no se pudo guardar la prueba de {Id} ({Type}).", def.Id, ex.GetType().Name); }
            }
            return result;
        }

        private async Task<BrokerTestResult> TestTastytradeAsync(DateTime at, CancellationToken ct)
        {
            if (_tastytradeProbe == null) return new BrokerTestResult(false, "invalid", "Tastytrade no está disponible en este servidor.", at);
            try
            {
                await _tastytradeProbe(ct);
                return new BrokerTestResult(true, "connected", "Tastytrade respondió bien.", at);
            }
            catch (BrokerAccountNotLinkedException)
            {
                return new BrokerTestResult(false, "missing", "Todavía no vinculaste tu cuenta de Tastytrade.", at);
            }
            catch (BrokerCredentialInvalidException ex)
            {
                return new BrokerTestResult(false, "invalid", ex.Message, at);
            }
        }

        private async Task<BrokerTestResult> TestIolAsync(Guid userId, DateTime at, CancellationToken ct)
        {
            var credentials = await LoadIolCredentialsAsync(userId, ct);
            if (credentials == null) return new BrokerTestResult(false, "missing", "Todavía no cargaste tu usuario de IOL.", at);
            try
            {
                await _iol.GetBalancesAsync(userId, credentials, "AR", ct);
                return new BrokerTestResult(true, "connected", "IOL respondió bien.", at);
            }
            catch (IolCredentialInvalidException ex)
            {
                return new BrokerTestResult(false, "invalid", ex.Message, at);
            }
        }

        private async Task<BrokerTestResult> TestIbkrAsync(Guid userId, DateTime at, CancellationToken ct)
        {
            var credentials = await LoadIbkrCredentialsAsync(userId, ct);
            if (credentials == null) return new BrokerTestResult(false, "missing", "Todavía no cargaste tu token de IBKR.", at);
            try
            {
                await _ibkr.GetReportAsync(userId, credentials, false, ct);
                return new BrokerTestResult(true, "connected", "IBKR devolvió el reporte Flex.", at);
            }
            catch (IbkrCredentialInvalidException ex)
            {
                return new BrokerTestResult(false, "invalid", ex.Message, at);
            }
        }

        // ── cartera de IOL ────────────────────────────────────────────────────────────────────────────────────

        /// <summary>
        /// Saldos y posiciones de IOL (AR y US) en la forma de GaleCore. <see cref="BrokerAccountNotLinkedException"/> si el
        /// usuario no cargó su credencial; <see cref="IolCredentialInvalidException"/> si IOL la rechaza; una caída de IOL sale
        /// como <see cref="DataFeed.Infrastructure.Providers.UpstreamSourceException"/>.
        /// </summary>
        public async Task<IolPortfolioResponse> GetIolPortfolioAsync(Guid userId, CancellationToken ct)
        {
            var credentials = await LoadIolCredentialsAsync(userId, ct) ?? throw new BrokerAccountNotLinkedException();
            var asOf = _now();
            // Cada cuenta por separado: si una cae se sigue con la otra y queda un aviso (si caen las dos, sale la primera falla).
            var warnings = new List<string>();
            System.Runtime.ExceptionServices.ExceptionDispatchInfo? first = null;
            async Task<(IolBalances, IolPositions)?> Account(string country)
            {
                try
                {
                    var balances = await _iol.GetBalancesAsync(userId, credentials, country, ct);
                    var positions = await _iol.GetPositionsAsync(userId, credentials, country, ct);
                    return (balances, positions);
                }
                catch (UpstreamSourceException ex)
                {
                    first ??= System.Runtime.ExceptionServices.ExceptionDispatchInfo.Capture(ex);
                    warnings.Add($"Cuenta {country} de IOL: {ex.Message}");
                    return null;
                }
            }
            var ar = await Account("AR");
            var us = await Account("US");
            if (ar == null && us == null) first!.Throw();
            var response = IolPortfolioMapper.Map(asOf, ar?.Item1, us?.Item1, ar?.Item2, us?.Item2);
            response.Warnings.AddRange(warnings);
            return response;
        }

        /// <summary>Null si no hay credencial guardada (o no se puede leer: se trata como no vinculada).</summary>
        private async Task<IolCredentials?> LoadIolCredentialsAsync(Guid userId, CancellationToken ct)
        {
            if (_store == null) return null;
            var row = (await _store.LoadAsync(userId, ct)).FirstOrDefault(r => r.Broker == Iol);
            if (string.IsNullOrEmpty(row?.SecretCipher)) return null;
            try
            {
                using var doc = JsonDocument.Parse(_protector.Unprotect(row.SecretCipher));
                var user = doc.RootElement.GetProperty("username").GetString();
                var pass = doc.RootElement.GetProperty("password").GetString();
                return string.IsNullOrEmpty(user) || string.IsNullOrEmpty(pass) ? null : new IolCredentials(user, pass);
            }
            catch (Exception)
            {
                _logger.LogWarning("Brokers: no se pudo descifrar la credencial de IOL de {UserId}.", userId);
                return null;
            }
        }

        // ── cartera consolidada ───────────────────────────────────────────────────────────────────────────────

        private sealed record Fetch(BrokerView Broker, string Status, string? Message, Func<FxView?, SliceData>? Convert);

        private const string MissingMessage = "Conectalo en Configuración › Conexiones › Brokers.";
        private const string InvalidMessage = "Revisá la credencial en Configuración › Conexiones › Brokers.";

        /// <summary>
        /// Cartera de todos los brokers conectados e incluidos, en dólares. Los brokers y el MEP se piden en paralelo y un
        /// broker caído nunca tapa a los otros: sale con su estado y su motivo en <see cref="ConsolidatedPortfolioResponse.Brokers"/>.
        /// </summary>
        public async Task<ConsolidatedPortfolioResponse> GetConsolidatedAsync(Guid userId, CancellationToken ct)
        {
            var brokers = await ListAsync(userId, ct);
            var mepTask = FetchMepAsync(ct);
            var fetches = await Task.WhenAll(brokers.Select(b => FetchBrokerAsync(userId, b, ct)));
            var fx = await mepTask;
            var slices = fetches.Select(f => f.Convert != null
                ? f.Convert(fx)
                : PortfolioConsolidator.Empty(f.Broker, f.Status, f.Message));
            var response = PortfolioConsolidator.Combine(_now(), fx, slices);
            // Sólo lectura de las fotos, y sólo si algo falta o no está conectado.
            if (response.Gaps.Count > 0 || response.Brokers.Any(b => b.Status == "missing"))
                PortfolioCompleteness.AddLastGood(response, await RecentSnapshotsAsync(userId, PortfolioCompleteness.LastGoodWindowDays, ct));
            return response;
        }

        /// <summary>Fotos guardadas de los últimos días; vacío sin base o si la lectura falla.</summary>
        private async Task<IReadOnlyList<SnapshotRecord>> RecentSnapshotsAsync(Guid userId, int days, CancellationToken ct)
        {
            if (_snapshots == null) return Array.Empty<SnapshotRecord>();
            try { return await _snapshots(userId, DateOnly.FromDateTime(_now()).AddDays(-days), ct); }
            catch (Exception ex) when (ex is not OperationCanceledException)
            {
                _logger.LogWarning("Brokers: no se pudieron leer las fotos de la cartera ({Type}).", ex.GetType().Name);
                return Array.Empty<SnapshotRecord>();
            }
        }

        private async Task<FxView?> FetchMepAsync(CancellationToken ct)
        {
            if (_mep == null) return null;
            try
            {
                var quote = await _mep(ct);
                if (quote?.Venta is not > 0) return null;
                var fx = new FxView
                {
                    Rate = quote.Venta.Value, AsOf = string.IsNullOrEmpty(quote.FechaActualizacion) ? null : quote.FechaActualizacion,
                    Buy = quote.Compra, ReadAt = _now(),
                };
                MepContext? context = null;
                if (_mepContext != null)
                {
                    try { context = await _mepContext(ct); }
                    catch (Exception ex) when (ex is not OperationCanceledException || !ct.IsCancellationRequested)
                    {
                        _logger.LogWarning("Brokers: no se pudo contrastar el MEP ({Type}).", ex.GetType().Name);
                    }
                }
                MepCheck.Assess(fx, context);
                return fx;
            }
            catch (Exception ex) when (ex is not OperationCanceledException)
            {
                _logger.LogWarning("Brokers: no se pudo leer el MEP ({Type}).", ex.GetType().Name);
                return null;
            }
        }

        private async Task<Fetch> FetchBrokerAsync(Guid userId, BrokerView broker, CancellationToken ct)
        {
            if (!broker.Include) return new Fetch(broker, "excluded", null, null);
            if (broker.Status != "connected")
            {
                return broker.Status switch
                {
                    "missing" => new Fetch(broker, "missing", MissingMessage, null),
                    "invalid" => new Fetch(broker, "invalid", InvalidMessage, null),
                    _ => new Fetch(broker, "soon", $"{broker.Name} todavía no se puede conectar.", null),
                };
            }

            try
            {
                switch (broker.Id)
                {
                    case Tastytrade:
                        if (_tastytradePortfolio == null) return new Fetch(broker, "error", "No disponible en este servidor.", null);
                        var (balances, positions) = await _tastytradePortfolio(ct);
                        return new Fetch(broker, "ok", null, fx => PortfolioConsolidator.FromTastytrade(broker, balances, positions, fx, _now()));
                    case Iol:
                        var iol = await GetIolPortfolioAsync(userId, ct);
                        return new Fetch(broker, "ok", null, fx => PortfolioConsolidator.FromIol(broker, iol, fx));
                    case Ibkr:
                        var ibkr = await GetIbkrPortfolioAsync(userId, ct);
                        return new Fetch(broker, "ok", null, fx => PortfolioConsolidator.FromIbkr(broker, ibkr, fx));
                    default:
                        return new Fetch(broker, "soon", $"{broker.Name} todavía no se puede conectar.", null);
                }
            }
            catch (BrokerAccountNotLinkedException) { return new Fetch(broker, "missing", MissingMessage, null); }
            catch (Exception ex) when (ex is IolCredentialInvalidException or IbkrCredentialInvalidException or BrokerCredentialInvalidException)
            {
                return new Fetch(broker, "invalid", InvalidMessage, null);
            }
            catch (UpstreamSourceException ex) { return new Fetch(broker, "error", ex.Message, null); }
            catch (Exception ex) when (ex is not OperationCanceledException || !ct.IsCancellationRequested)
            {
                // Sólo el tipo: nunca el mensaje, que podría arrastrar datos de la credencial.
                _logger.LogWarning("Brokers: {Id} no respondió en la cartera consolidada ({Type}).", broker.Id, ex.GetType().Name);
                return new Fetch(broker, "error", "No respondió.", null);
            }
        }

        // ── operaciones y rendimiento (WS-0130 tramo B) ───────────────────────────────────────────────────────

        private sealed record ActivityFetch(BrokerView Broker, string Status, string? Message, BrokerActivityData? Data);

        /// <summary>
        /// Operaciones, depósitos/retiros, valor diario y rendimiento de los brokers del filtro (<paramref name="scope"/>: all o
        /// el id de uno). Se lee hasta ayer (IOL e IBKR dan cierres) y desde lo que pidan los cuatro períodos. Como la cartera
        /// consolidada, un broker caído nunca tapa a los otros: sale con su estado y el total avisa que no lo incluye.
        /// </summary>
        public async Task<PortfolioActivityResponse> GetActivityAsync(Guid userId, string scope, CancellationToken ct, string? period = null)
        {
            var nowUtc = DateTime.SpecifyKind(_now(), DateTimeKind.Utc);
            var today = DateOnly.FromDateTime(DataFeed.Application.App.Shared.CascadeUtils.TodayEt(new DateTimeOffset(nowUtc)));
            var to = today.AddDays(-1);
            var from = PortfolioActivity.RangeStart(to);
            var brokers = (await ListAsync(userId, ct)).Where(b => scope == UnifiedOverview.All || b.Id == scope).ToList();
            var mepTask = FetchMepAsync(ct);
            var spyTask = FetchSpyAsync(ct);
            var fetches = await Task.WhenAll(brokers.Select(b => FetchActivityAsync(userId, b, from, to, mepTask, ct)));

            var response = new PortfolioActivityResponse
            {
                AsOf = nowUtc,
                Scope = scope,
                From = from.ToString("yyyy-MM-dd", System.Globalization.CultureInfo.InvariantCulture),
                To = to.ToString("yyyy-MM-dd", System.Globalization.CultureInfo.InvariantCulture),
            };
            var spy = await spyTask;
            var ok = new List<BrokerActivityData>();
            var measured = new List<(string Name, BrokerActivityData Data, List<ReturnGap> Gaps)>();
            var outside = new List<string>();
            foreach (var f in fetches)
            {
                var view = new BrokerActivityView { Id = f.Broker.Id, Name = f.Broker.Name, Status = f.Status, Message = f.Message };
                if (f.Data is { } d)
                {
                    view.Series = d.Series;
                    view.Periods = PortfolioActivity.Periods(d.Series, d.Operations, today);
                    view.Check = d.Check;
                    view.Warnings = d.Warnings;
                    if (d.Series.Count == 0) view.Status = "partial";
                    ok.Add(d);
                    var gaps = d.Gaps.Concat(PortfolioReturns.Holes(d.Series, f.Broker.Name)).ToList();
                    // La nota y el número de cada cuenta salen con el mismo criterio que el total.
                    PortfolioReturns.Build(view.Periods, d.Series, d.Operations, gaps, Array.Empty<string>(), null);
                    if (d.Series.Count > 0) measured.Add((f.Broker.Name, d, gaps));
                    else outside.Add($"El rendimiento no incluye a {f.Broker.Name}: sin historia del valor.");
                }
                else if (f.Status is "error" or "invalid")
                {
                    response.Warnings.Add($"{f.Broker.Name} no respondió: el total no lo incluye.");
                    outside.Add($"El rendimiento no incluye a {f.Broker.Name}: no respondió.");
                }
                response.Brokers.Add(view);
            }
            response.Series = PortfolioActivity.Combine(ok.Select(d => (IReadOnlyList<ValuePointView>)d.Series).ToList());
            var allOps = ok.SelectMany(d => d.Operations).ToList();
            response.Periods = PortfolioActivity.Periods(response.Series, allOps, today);
            var allGaps = measured.SelectMany(m => m.Gaps).ToList();
            // Lo esperado es el cierre de ayer: se cuentan las ruedas hasta él inclusive.
            var expected = today.ToString("yyyy-MM-dd", System.Globalization.CultureInfo.InvariantCulture);
            foreach (var (name, data, _) in measured)
            {
                // Un broker con el cierre atrasado queda quieto en la suma: si después movió plata, el total no se puede medir.
                var until = data.Series[^1].Date;
                if (PortfolioReturns.SessionsBetween(until, expected) == 0) continue;
                // Si la suma llega más lejos que su cierre y después movió plata, su valor quieto ya no la refleja.
                var moved = string.CompareOrdinal(response.Series[^1].Date, until) > 0
                    && data.Operations.Any(o => OperationKinds.IsFlow(o.Kind) && string.CompareOrdinal(o.Date, until) > 0);
                var text = $"{name}: su último cierre es del {until}.";
                if (moved) allGaps.Add(new ReturnGap(null, text + " Después hubo movimientos de plata."));
                else outside.Add(text);
            }
            var counted = measured.SelectMany(m => m.Data.Operations).ToList();
            outside.AddRange(response.Brokers.Where(b => b.Check is { Ok: false })
                .Select(b => $"{b.Name}: nuestro rendimiento no coincide con el que informa el broker."));
            response.Returns = PortfolioReturns.Build(response.Periods, response.Series, counted, allGaps, outside, spy);
            response.Operations = PortfolioActivity.Group(allOps);
            if (period != null) PortfolioActivity.KeepPeriod(response, period);
            return response;
        }

        /// <summary>Si SPY no llega, la comparación sale con su motivo y el resto igual.</summary>
        private async Task<IReadOnlyList<DataFeed.Application.App.Trade.DailyBar>?> FetchSpyAsync(CancellationToken ct)
        {
            if (_spy == null) return null;
            try { return await _spy(ct); }
            catch (Exception ex) when (ex is not OperationCanceledException || !ct.IsCancellationRequested)
            {
                _logger.LogWarning("Brokers: no se pudo leer SPY ({Type}).", ex.GetType().Name);
                return null;
            }
        }

        private async Task<ActivityFetch> FetchActivityAsync(Guid userId, BrokerView broker, DateOnly from, DateOnly to,
            Task<FxView?> mepTask, CancellationToken ct)
        {
            if (!broker.Include) return new ActivityFetch(broker, "excluded", null, null);
            if (broker.Status != "connected")
                return broker.Status switch
                {
                    "missing" => new ActivityFetch(broker, "missing", MissingMessage, null),
                    "invalid" => new ActivityFetch(broker, "invalid", InvalidMessage, null),
                    _ => new ActivityFetch(broker, "soon", $"{broker.Name} todavía no se puede conectar.", null),
                };
            try
            {
                switch (broker.Id)
                {
                    case Tastytrade:
                        if (_tastytradeActivity == null) return new ActivityFetch(broker, "error", "No disponible en este servidor.", null);
                        var (transactions, history) = await _tastytradeActivity(from, ct);
                        return new ActivityFetch(broker, "ok", null,
                            PortfolioActivity.FromTastytrade(transactions, history?.Select(h => (h.Time, h.Close)).ToList(), from, to));
                    case Ibkr:
                        var ibkrCredentials = await LoadIbkrCredentialsAsync(userId, ct) ?? throw new BrokerAccountNotLinkedException();
                        var report = await _ibkr.GetReportAsync(userId, ibkrCredentials, from, to, true, ct);
                        if (report.Statements.Count != 1)
                            return new ActivityFetch(broker, "error", report.Statements.Count == 0
                                ? "El reporte Flex no trae ninguna cuenta." : "El reporte Flex trae más de una cuenta; todavía no se suman.", null);
                        if (PortfolioCompleteness.IsPaperAccount(report.Statements[0].Account))
                            return new ActivityFetch(broker, "excluded", "La cuenta del reporte es Paper; no entra en la cartera.", null);
                        return new ActivityFetch(broker, "ok", null, PortfolioActivity.FromIbkr(report.Statements[0], from));
                    case Iol:
                        return new ActivityFetch(broker, "ok", null, await FetchIolActivityAsync(userId, from, to, mepTask, ct));
                    default:
                        return new ActivityFetch(broker, "soon", $"{broker.Name} todavía no se puede conectar.", null);
                }
            }
            catch (BrokerAccountNotLinkedException) { return new ActivityFetch(broker, "missing", MissingMessage, null); }
            catch (Exception ex) when (ex is IolCredentialInvalidException or IbkrCredentialInvalidException or BrokerCredentialInvalidException)
            {
                return new ActivityFetch(broker, "invalid", InvalidMessage, null);
            }
            catch (UpstreamSourceException ex) { return new ActivityFetch(broker, "error", ex.Message, null); }
            catch (Exception ex) when (ex is not OperationCanceledException || !ct.IsCancellationRequested)
            {
                // Sólo el tipo: nunca el mensaje, que podría arrastrar datos de la credencial.
                _logger.LogWarning("Brokers: {Id} no respondió en la actividad ({Type}).", broker.Id, ex.GetType().Name);
                return new ActivityFetch(broker, "error", "No respondió.", null);
            }
        }

        private async Task<BrokerActivityData> FetchIolActivityAsync(Guid userId, DateOnly from, DateOnly to, Task<FxView?> mepTask, CancellationToken ct)
        {
            var credentials = await LoadIolCredentialsAsync(userId, ct) ?? throw new BrokerAccountNotLinkedException();
            var operations = await _iol.GetOperationsAsync(userId, credentials, from, to, ct);
            var activities = await _iol.GetActivitiesAsync(userId, credentials, from, to, ct);
            var histories = new List<IolPortfolioHistory>();
            var warnings = new List<string>();
            foreach (var country in new[] { "AR", "US" })
            {
                try
                {
                    var h = await _iol.GetPortfolioHistoryAsync(userId, credentials, country, from, to, ct);
                    // Con datos reales (15/12) un pedido vino vacío y «partial» y al repetirlo, completo: se repite una vez.
                    if (h.History.Count == 0 && h.Status == "partial")
                        h = await _iol.GetPortfolioHistoryAsync(userId, credentials, country, from, to, ct);
                    histories.Add(h);
                }
                catch (UpstreamSourceException ex) { warnings.Add($"IOL: la historia de la cuenta {country} no respondió ({ex.Message})."); }
            }
            var mep = (await mepTask)?.Rate;
            var data = PortfolioActivity.FromIol(operations, activities, histories, mep, from);
            data.Warnings.InsertRange(0, warnings);
            data.Gaps.AddRange(warnings.Select(w => new ReturnGap(null, w)));
            return data;
        }


        // ── cartera de IBKR ───────────────────────────────────────────────────────────────────────────────────

        /// <summary>
        /// Posiciones, saldos y NAV del reporte Flex de IBKR (dato de cierre, con cache de 10 minutos).
        /// <see cref="BrokerAccountNotLinkedException"/> si el usuario no cargó su token; <see cref="IbkrCredentialInvalidException"/>
        /// si IBKR lo rechaza; una caída de IBKR sale como <see cref="DataFeed.Infrastructure.Providers.UpstreamSourceException"/>.
        /// </summary>
        public async Task<IbkrPortfolioResponse> GetIbkrPortfolioAsync(Guid userId, CancellationToken ct)
        {
            var credentials = await LoadIbkrCredentialsAsync(userId, ct) ?? throw new BrokerAccountNotLinkedException();
            var report = await _ibkr.GetReportAsync(userId, credentials, true, ct);
            return IbkrPortfolioMapper.Map(report);
        }

        /// <summary>Null si no hay credencial guardada (o no se puede leer: se trata como no vinculada).</summary>
        private async Task<IbkrCredentials?> LoadIbkrCredentialsAsync(Guid userId, CancellationToken ct)
        {
            if (_store == null) return null;
            var row = (await _store.LoadAsync(userId, ct)).FirstOrDefault(r => r.Broker == Ibkr);
            if (string.IsNullOrEmpty(row?.SecretCipher)) return null;
            try
            {
                using var doc = JsonDocument.Parse(_protector.Unprotect(row.SecretCipher));
                var token = doc.RootElement.GetProperty("token").GetString();
                var query = doc.RootElement.GetProperty("queryId").GetString();
                return string.IsNullOrEmpty(token) || string.IsNullOrEmpty(query) ? null : new IbkrCredentials(token, query);
            }
            catch (Exception)
            {
                _logger.LogWarning("Brokers: no se pudo descifrar la credencial de IBKR de {UserId}.", userId);
                return null;
            }
        }
    }
}
