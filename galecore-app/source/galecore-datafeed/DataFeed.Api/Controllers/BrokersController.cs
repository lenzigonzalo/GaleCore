using DataFeed.Api.Controllers.Dtos;
using DataFeed.Application.App.Brokers;
using DataFeed.Infrastructure.Providers;
using DataFeed.Infrastructure.Providers.Ibkr;
using DataFeed.Infrastructure.Providers.Iol;
using DataFeed.Infrastructure.Providers.Tastytrade;
using Microsoft.AspNetCore.Mvc;

namespace DataFeed.Controllers
{
    /// <summary>
    /// Brokers del usuario (WS-0108): Configuración › Conexiones › Brokers (estado, credenciales de IOL e IBKR,
    /// interruptor «incluir», prueba) y la cartera de IOL e IBKR. Todo es del usuario actual: sin usuario, 401. Ninguna respuesta ni log
    /// lleva contraseñas ni tokens.
    /// </summary>
    [ApiController]
    public class BrokersController : ControllerBase
    {
        private readonly BrokersService _service;
        private readonly ICurrentUser _currentUser;
        private readonly PortfolioInsightsService _insights;

        public BrokersController(BrokersService service, ICurrentUser currentUser, PortfolioInsightsService insights)
        {
            _service = service;
            _currentUser = currentUser;
            _insights = insights;
        }

        public sealed class IolCredentialsRequest
        {
            public string? Username { get; set; }
            public string? Password { get; set; }
        }

        public sealed class IbkrCredentialsRequest
        {
            public string? Token { get; set; }
            public string? QueryId { get; set; }
        }

        public sealed class IncludeRequest
        {
            public bool? Include { get; set; }
        }

        [HttpGet("/App/GaleCore/Brokers")]
        public async Task<IActionResult> List(CancellationToken ct)
        {
            if (_currentUser.UserId is not { } userId) return Unauthorized();
            return Ok(await _service.ListAsync(userId, ct));
        }

        [HttpPut("/App/GaleCore/Brokers/iol/Credentials")]
        public async Task<IActionResult> SetIolCredentials([FromBody] IolCredentialsRequest? body, CancellationToken ct)
        {
            if (_currentUser.UserId is not { } userId) return Unauthorized();
            try
            {
                var (outcome, message) = await _service.SetIolCredentialsAsync(userId, body?.Username, body?.Password, ct);
                return outcome == BrokerWriteOutcome.Ok ? Ok(await _service.GetAsync(userId, BrokersService.Iol, ct)) : Failure(outcome, message);
            }
            catch (UpstreamSourceException ex) { return Upstream(ex); }
        }

        [HttpDelete("/App/GaleCore/Brokers/iol/Credentials")]
        public async Task<IActionResult> DeleteIolCredentials(CancellationToken ct)
        {
            if (_currentUser.UserId is not { } userId) return Unauthorized();
            var outcome = await _service.DeleteIolCredentialsAsync(userId, ct);
            return outcome == BrokerWriteOutcome.Ok ? Ok(await _service.GetAsync(userId, BrokersService.Iol, ct)) : Failure(outcome, null);
        }

        [HttpPut("/App/GaleCore/Brokers/ibkr/Credentials")]
        public async Task<IActionResult> SetIbkrCredentials([FromBody] IbkrCredentialsRequest? body, CancellationToken ct)
        {
            if (_currentUser.UserId is not { } userId) return Unauthorized();
            try
            {
                var (outcome, message) = await _service.SetIbkrCredentialsAsync(userId, body?.Token, body?.QueryId, ct);
                return outcome == BrokerWriteOutcome.Ok ? Ok(await _service.GetAsync(userId, BrokersService.Ibkr, ct)) : Failure(outcome, message);
            }
            catch (UpstreamSourceException ex) { return Upstream(ex); }
        }

        [HttpDelete("/App/GaleCore/Brokers/ibkr/Credentials")]
        public async Task<IActionResult> DeleteIbkrCredentials(CancellationToken ct)
        {
            if (_currentUser.UserId is not { } userId) return Unauthorized();
            var outcome = await _service.DeleteIbkrCredentialsAsync(userId, ct);
            return outcome == BrokerWriteOutcome.Ok ? Ok(await _service.GetAsync(userId, BrokersService.Ibkr, ct)) : Failure(outcome, null);
        }

        [HttpPut("/App/GaleCore/Brokers/{id}/Include")]
        public async Task<IActionResult> SetInclude(string id, [FromBody] IncludeRequest? body, CancellationToken ct)
        {
            if (_currentUser.UserId is not { } userId) return Unauthorized();
            if (body?.Include == null) return BadRequest(new { error = "Falta el campo include (true o false)." });
            var outcome = await _service.SetIncludeAsync(userId, id, body.Include.Value, ct);
            return outcome == BrokerWriteOutcome.Ok ? Ok(await _service.GetAsync(userId, id.ToLowerInvariant(), ct)) : Failure(outcome, null);
        }

        [HttpPost("/App/GaleCore/Brokers/{id}/Test")]
        public async Task<IActionResult> Test(string id, CancellationToken ct)
        {
            if (_currentUser.UserId is not { } userId) return Unauthorized();
            var result = await _service.TestAsync(userId, id, ct);
            if (result == null) return NotFound(new { error = $"No existe el broker {id}." });
            return Ok(new { ok = result.Ok, status = result.Status, message = result.Message, at = result.At });
        }

        // 409 como la cuenta de Tastytrade: el `code` es lo que le deja al tablero decir «cargá tu usuario» o «revisalo».
        // Una caída de IOL es 502 con su motivo, nunca una cartera vacía.
        [Tags("Data.Account")]
        [HttpGet("/Data/Iol/Account/Portfolio")]
        [ProducesResponseType(typeof(ApiErrorResponse), StatusCodes.Status409Conflict)]
        [ProducesResponseType(typeof(ApiErrorResponse), StatusCodes.Status502BadGateway)]
        public async Task<IActionResult> IolPortfolio(CancellationToken ct)
        {
            if (_currentUser.UserId is not { } userId) return Unauthorized();
            try
            {
                return Ok(await _service.GetIolPortfolioAsync(userId, ct));
            }
            catch (BrokerAccountNotLinkedException)
            {
                return Conflict(new ApiErrorResponse
                {
                    Error = "No cargaste tu usuario de IOL. Hacelo en Configuración › Conexiones › Brokers.",
                    Code = BrokerAccountNotLinkedException.Code,
                });
            }
            catch (IolCredentialInvalidException ex)
            {
                return Conflict(new ApiErrorResponse { Error = ex.Message, Code = IolCredentialInvalidException.Code });
            }
            catch (UpstreamSourceException ex)
            {
                return Upstream(ex);
            }
        }

        // Igual que IOL: 409 sin credencial o rechazada, 502 si IBKR no responde. El reporte es de cierre (no en vivo).
        [Tags("Data.Account")]
        [HttpGet("/Data/Ibkr/Account/Portfolio")]
        [ProducesResponseType(typeof(ApiErrorResponse), StatusCodes.Status409Conflict)]
        [ProducesResponseType(typeof(ApiErrorResponse), StatusCodes.Status502BadGateway)]
        public async Task<IActionResult> IbkrPortfolio(CancellationToken ct)
        {
            if (_currentUser.UserId is not { } userId) return Unauthorized();
            try
            {
                return Ok(await _service.GetIbkrPortfolioAsync(userId, ct));
            }
            catch (BrokerAccountNotLinkedException)
            {
                return Conflict(new ApiErrorResponse
                {
                    Error = "No cargaste tu token de IBKR. Hacelo en Configuración › Conexiones › Brokers.",
                    Code = BrokerAccountNotLinkedException.Code,
                });
            }
            catch (IbkrCredentialInvalidException ex)
            {
                return Conflict(new ApiErrorResponse { Error = ex.Message, Code = IbkrCredentialInvalidException.Code });
            }
            catch (UpstreamSourceException ex)
            {
                return Upstream(ex);
            }
        }

        // Nunca 502: cada broker informa su propio estado dentro de la respuesta.
        [Tags("Data.Account")]
        [HttpGet("/Data/Portfolio/Consolidated")]
        public async Task<IActionResult> Consolidated(CancellationToken ct)
        {
            if (_currentUser.UserId is not { } userId) return Unauthorized();
            return Ok(await _service.GetConsolidatedAsync(userId, ct));
        }

        // ── fotos diarias y exposición (WS-0120) ──────────────────────────────────────────────────────────────

        /// <summary>Operaciones aproximadas: qué cambió de cantidad entre dos fotos de cierre (por defecto las dos últimas). from/to: yyyy-MM-dd.</summary>
        [Tags("Data.Account")]
        [HttpGet("/Data/Portfolio/Changes")]
        public async Task<IActionResult> Changes([FromQuery] string? from, [FromQuery] string? to, CancellationToken ct)
        {
            if (_currentUser.UserId is not { } userId) return Unauthorized();
            if (!TryDate(from, out var fromDate) || !TryDate(to, out var toDate))
                return BadRequest(new { error = "Las fechas son yyyy-MM-dd." });
            return Ok(await _insights.ChangesAsync(userId, fromDate, toDate, ct));
        }

        /// <summary>Efectivo de la última foto por broker, cuenta y moneda, y desde cuándo no cambia. Incluye el efectivo en USD por broker.</summary>
        [Tags("Data.Account")]
        [HttpGet("/Data/Portfolio/IdleCash")]
        public async Task<IActionResult> IdleCash(CancellationToken ct)
        {
            if (_currentUser.UserId is not { } userId) return Unauthorized();
            return Ok(await _insights.IdleCashAsync(userId, ct));
        }

        /// <summary>Total de la cartera en USD por día (y por broker) desde que se guardan las fotos.</summary>
        [Tags("Data.Account")]
        [HttpGet("/Data/Portfolio/History")]
        public async Task<IActionResult> History([FromQuery] int? days, CancellationToken ct)
        {
            if (_currentUser.UserId is not { } userId) return Unauthorized();
            return Ok(await _insights.HistoryAsync(userId, days, ct));
        }

        /// <summary>Exposición en vivo. Sin underlying: toda la cartera (una fila por subyacente; bonos, letras y fondos aparte; efectivo). Con underlying (ej. SPY): sólo ese. Acciones/ETF/CEDEAR por valor y opciones por delta, en USD y % de la cartera.</summary>
        [Tags("Data.Account")]
        [HttpGet("/Data/Portfolio/Exposure")]
        public async Task<IActionResult> Exposure([FromQuery] string? underlying, [FromQuery] string? broker, CancellationToken ct)
        {
            if (_currentUser.UserId is not { } userId) return Unauthorized();
            var symbol = underlying?.Trim().ToUpperInvariant();
            // broker (tastytrade|ibkr|iol): sólo esa cuenta, sin subyacente (WS-0130: el detalle filtrado tiene la misma forma).
            var only = string.IsNullOrWhiteSpace(broker) || broker.Trim().Equals("all", StringComparison.OrdinalIgnoreCase) ? null : broker.Trim().ToLowerInvariant();
            if (only != null && only is not (BrokersService.Tastytrade or BrokersService.Ibkr or BrokersService.Iol))
                return BadRequest(new { error = "broker inválido (tastytrade, ibkr o iol)." });
            if (only != null && !string.IsNullOrEmpty(symbol))
                return BadRequest(new { error = "broker va sin underlying: con underlying la exposición es de toda la cartera." });
            if (string.IsNullOrEmpty(symbol)) return Ok(await _insights.ExposureAllAsync(userId, ct, only));
            if (symbol.Length > 12 || !symbol.All(c => char.IsAsciiLetterOrDigit(c) || c is '.' or '-' or '/'))
                return BadRequest(new { error = "underlying inválido (ej. SPY)." });
            return Ok(await _insights.ExposureAsync(userId, symbol, ct));
        }

        /// <summary>
        /// Operaciones reales (con el id del broker), depósitos y retiros, valor diario y rendimiento Hoy/Semana/Mes/Año
        /// descontando los flujos (WS-0130 tramo B). broker: all (default), tastytrade, ibkr o iol. period (opcional: day,
        /// week, month o year): la serie y las operaciones sólo de ese período. Nunca 502: cada broker informa su estado
        /// dentro de la respuesta.
        /// </summary>
        [Tags("Data.Account")]
        [HttpGet("/Data/Portfolio/Activity")]
        public async Task<IActionResult> Activity([FromQuery] string? broker, [FromQuery] string? period, CancellationToken ct)
        {
            if (_currentUser.UserId is not { } userId) return Unauthorized();
            var scope = string.IsNullOrWhiteSpace(broker) ? UnifiedOverview.All : broker.Trim().ToLowerInvariant();
            if (scope is not (UnifiedOverview.All or BrokersService.Tastytrade or BrokersService.Ibkr or BrokersService.Iol))
                return BadRequest(new { error = "broker inválido (all, tastytrade, ibkr o iol)." });
            var only = string.IsNullOrWhiteSpace(period) ? null : period.Trim().ToLowerInvariant();
            if (only != null && !PortfolioActivity.PeriodIds.Any(p => p.Id == only))
                return BadRequest(new { error = "period inválido (day, week, month o year)." });
            return Ok(await _service.GetActivityAsync(userId, scope, ct, only));
        }

        private static bool TryDate(string? raw, out DateOnly? date)
        {
            date = null;
            if (string.IsNullOrWhiteSpace(raw)) return true;
            if (!DateOnly.TryParseExact(raw.Trim(), "yyyy-MM-dd", System.Globalization.CultureInfo.InvariantCulture, System.Globalization.DateTimeStyles.None, out var d)) return false;
            date = d;
            return true;
        }

        private ObjectResult Upstream(UpstreamSourceException ex) =>
            StatusCode(502, new ApiErrorResponse { Error = ex.Message, Code = UpstreamSourceException.Code });

        private IActionResult Failure(BrokerWriteOutcome outcome, string? message) => outcome switch
        {
            BrokerWriteOutcome.UnknownBroker => NotFound(new { error = "No existe ese broker." }),
            BrokerWriteOutcome.Invalid => BadRequest(new { error = message ?? "Datos inválidos." }),
            BrokerWriteOutcome.Rejected => BadRequest(new { error = message ?? "El broker rechazó las credenciales." }),
            _ => StatusCode(503, new { error = "No se pueden guardar datos de brokers en este servidor." }),
        };
    }
}
