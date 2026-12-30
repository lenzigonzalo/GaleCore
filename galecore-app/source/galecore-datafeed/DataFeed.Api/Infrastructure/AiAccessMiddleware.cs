using System.Security.Claims;
using DataFeed.Application.App.Shared;

namespace DataFeed.Infrastructure
{
    /// <summary>
    /// La credencial de la IA (WS-0157, B9). Si el pedido la trae, sólo pasa a las rutas de <see cref="AiAccess"/>; el resto es 403 antes de llegar
    /// al controlador. Sin <c>AiAccess:Keys</c> configurado no existe ninguna y nada cambia para los demás. Va después de la autenticación (pisa
    /// cualquier sesión de persona que venga en el mismo pedido: manda lo más restringido) y antes de <see cref="ApiKeyMiddleware"/>.
    /// </summary>
    public class AiAccessMiddleware
    {
        public const string Role = "ia";
        private readonly RequestDelegate _next;

        public AiAccessMiddleware(RequestDelegate next) => _next = next;

        public async Task InvokeAsync(HttpContext context, IConfiguration configuration)
        {
            var presented = AiAccess.Presented(context.Request.Headers["X-API-KEY"], context.Request.Headers.Authorization);
            if (presented == null) { await _next(context); return; }

            if (AiAccess.Resolve(presented, configuration.GetSection("AiAccess:Keys").Get<List<AiKey>>()) is not { } userId)
            {
                await Refuse(context, 401, "invalid_ai_key", "Credencial de la IA inválida."); return;
            }
            var template = (context.GetEndpoint() as RouteEndpoint)?.RoutePattern.RawText;
            if (!AiAccess.Allows(context.Request.Method, template))
            {
                await Refuse(context, 403, "ai_read_only", "La IA puede leer y calcular. Esto lo hace una persona desde GaleCore."); return;
            }
            context.User = new ClaimsPrincipal(new ClaimsIdentity(new[] { new Claim("sub", userId.ToString()), new Claim("role", Role) }, "AiKey"));
            await _next(context);
        }

        private static Task Refuse(HttpContext context, int status, string code, string error)
        {
            context.Response.StatusCode = status;
            return context.Response.WriteAsJsonAsync(new { code, error });
        }
    }
}
