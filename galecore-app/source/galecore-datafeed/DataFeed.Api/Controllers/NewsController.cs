using DataFeed.Api.Controllers.Dtos;
using DataFeed.Application.App.News;
using DataFeed.Application.Shared;
using DataFeed.Infrastructure.Providers;
using DataFeed.Infrastructure.Providers.Tastytrade;
using Microsoft.AspNetCore.Mvc;

namespace DataFeed.Controllers
{
    /// <summary>
    /// Noticias del usuario ordenadas por relevancia, cada una con su motivo (WS-0117, fase 2). Es del usuario actual: sin
    /// usuario, 401. <c>signals</c> dice de dónde salió su universo y qué señal no se pudo leer.
    /// </summary>
    [ApiController]
    public class NewsController : ControllerBase
    {
        private readonly UserNewsService _service;
        private readonly ICurrentUser _currentUser;

        public NewsController(UserNewsService service, ICurrentUser currentUser)
        {
            _service = service;
            _currentUser = currentUser;
        }

        /// <param name="days">Ventana en días hacia atrás (1 a 30). Vacío = 3.</param>
        /// <param name="limit">Tope de noticias devueltas (1 a 200). Vacío = 30.</param>
        /// <param name="mentioned">Tickers que salieron en el chat, separados por coma.</param>
        [Tags("App.GaleCore")]
        [HttpGet("/App/GaleCore/News")]
        [ProducesResponseType(typeof(UserNewsResponse), StatusCodes.Status200OK)]
        [ProducesResponseType(typeof(ApiErrorResponse), StatusCodes.Status400BadRequest)]
        [ProducesResponseType(typeof(ApiErrorResponse), StatusCodes.Status502BadGateway)]
        public async Task<IActionResult> Get([FromQuery] int? days, [FromQuery] int? limit, [FromQuery] string? mentioned, CancellationToken ct)
        {
            if (_currentUser.UserId is not { } userId) return Unauthorized();
            try
            {
                return Ok(await _service.GetAsync(userId, days, limit, mentioned, ct));
            }
            catch (ValidationException ex)
            {
                return BadRequest(new ApiErrorResponse { Error = ex.Message, Code = "VALIDATION" });
            }
            catch (UpstreamSourceException ex)
            {
                return StatusCode(502, new ApiErrorResponse { Error = ex.Message, Code = UpstreamSourceException.Code });
            }
        }
    }
}
