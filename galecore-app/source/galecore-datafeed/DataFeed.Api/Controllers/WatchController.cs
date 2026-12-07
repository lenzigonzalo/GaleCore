using DataFeed.Api.Infrastructure;
using DataFeed.Infrastructure.Providers.Tastytrade;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;

namespace DataFeed.Controllers
{
    /// <summary>
    /// Reglas del trader evaluadas por evento (WS-0118). La CLI de galecore-ai empuja la lista completa de reglas
    /// activas del usuario al crear o cancelar una y su Lab al arrancar; la API las evalúa en memoria y avisa al Lab
    /// cuando se cumplen. Nada de esto toca la base.
    /// </summary>
    [ApiController]
    [Route("App")]
    [Tags("App.GaleCore")]
    public class WatchController : ControllerBase
    {
        private readonly ICurrentUser _currentUser;
        private readonly UserStore _users;
        private readonly IServiceProvider _services;

        public WatchController(ICurrentUser currentUser, UserStore users, IServiceProvider services)
        {
            _currentUser = currentUser;
            _users = users;
            _services = services;
        }

        private WatchService? Service => _services.GetService<WatchService>();

        /// <summary>Reemplaza las reglas activas del usuario y las ruedas que vienen (idempotente).</summary>
        [Authorize]
        [HttpPut("Watch/Rules")]
        public async Task<IActionResult> Replace([FromBody] WatchRulesBody body, CancellationToken ct)
        {
            var user = await UsernameAsync(ct);
            if (user == null) return Unauthorized();
            if (Service == null) return StatusCode(503, new { error = "La vigilancia no está activa en esta API." });
            await Service.ReplaceAsync(user, body.Rules ?? new(), body.Sessions);
            return Ok(new { user, rules = Service.Engine.RulesOf(user).Count });
        }

        /// <summary>Lo que la API vigila para el usuario ahora y lo que tiene sin entregar a su Lab.</summary>
        [Authorize]
        [HttpGet("Watch/Rules")]
        public async Task<IActionResult> Status(CancellationToken ct)
        {
            var user = await UsernameAsync(ct);
            if (user == null) return Unauthorized();
            if (Service == null) return StatusCode(503, new { error = "La vigilancia no está activa en esta API." });
            var now = DateTime.UtcNow;
            return Ok(new { user, rules = Service.Engine.RulesOf(user), inSession = Service.Engine.InSession(now),
                            nextWake = Service.Engine.NextWake(now), pending = Service.Pending(user) });
        }

        private async Task<string?> UsernameAsync(CancellationToken ct)
        {
            var uid = _currentUser.UserId;
            if (uid == null) return null;
            await _users.EnsureUserAsync(uid.Value, _currentUser.Email, ct);
            var (name, _) = await _users.ReadProfileAsync(uid.Value, ct);
            return name;
        }
    }
}
