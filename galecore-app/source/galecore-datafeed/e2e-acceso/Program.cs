using System.Net;
using System.Security.Cryptography;
using System.Text;
using DataFeed.Application.App.Shared;
using DataFeed.Controllers;
using DataFeed.Infrastructure;
using Microsoft.AspNetCore.Mvc.ApplicationParts;

// Levanta las rutas verdaderas de la API con sus dos controles de acceso y corta ahí: ningún controlador se ejecuta, así que no hay datos, base,
// proveedores ni bróker. Claves inventadas en el momento.   dotnet run --project e2e-acceso
const string General = "clave-general-falsa"; var ia = AiAccess.Prefix + Guid.NewGuid().ToString("N"); var user = Guid.NewGuid();
var b = WebApplication.CreateEmptyBuilder(new WebApplicationOptions { ContentRootPath = AppContext.BaseDirectory });
b.WebHost.UseKestrelCore().UseUrls("http://127.0.0.1:0");
b.Configuration.AddInMemoryCollection(new Dictionary<string, string?> { ["ApiKey"] = General, ["AiAccess:Keys:0:UserId"] = user.ToString(),
    ["AiAccess:Keys:0:Sha256"] = Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(ia))) });
b.Services.AddRoutingCore(); b.Services.AddAuthorization();
b.Services.AddControllers().ConfigureApplicationPartManager(m => { m.ApplicationParts.Clear(); m.ApplicationParts.Add(new AssemblyPart(typeof(TradeController).Assembly)); });
var app = b.Build();
app.UseRouting();
app.UseMiddleware<AiAccessMiddleware>();
app.UseMiddleware<ApiKeyMiddleware>();
app.Use((HttpContext c, RequestDelegate _) => { c.Response.StatusCode = 299; return c.Response.WriteAsync($"{c.User.FindFirst("sub")?.Value}|{c.User.FindFirst("role")?.Value}"); });
app.MapControllers();
await app.StartAsync();

using var http = new HttpClient { BaseAddress = new Uri(app.Urls.First()) };
int ok = 0, bad = 0; void Check(bool pass, string what) { if (pass) ok++; else { bad++; Console.WriteLine("FALLA " + what); } }
async Task<(int, string)> Send(string method, string path, string? header, string? value)
{
    var r = new HttpRequestMessage(new HttpMethod(method), app.Urls.First() + path); if (header != null) r.Headers.TryAddWithoutValidation(header, value);
    using var a = await http.SendAsync(r); return ((int)a.StatusCode, await a.Content.ReadAsStringAsync());
}
string Fill(string t) => "/" + System.Text.RegularExpressions.Regex.Replace(t.TrimStart('/'), @"\{[^}]*\}", m => m.Value.Contains("guid") ? Guid.NewGuid().ToString() : "x1");

var seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase); int open = 0, closed = 0, general = 0;
foreach (var e in ((IEndpointRouteBuilder)app).DataSources.SelectMany(d => d.Endpoints).OfType<RouteEndpoint>())
    foreach (var method in e.Metadata.GetMetadata<HttpMethodMetadata>()?.HttpMethods ?? new[] { "GET" })
    {
        var t = e.RoutePattern.RawText!; bool allowed = AiAccess.Allows(method, t); if (allowed) { seen.Add(t.Trim('/')); open++; } else closed++;
        if (args.Contains("--lista")) Console.WriteLine($"{(allowed ? "SI" : "no")} {method} {t}");
        if (method != "GET" && !allowed && (await Send(method, Fill(t), "X-API-KEY", General)).Item1 == 299) general++;
        foreach (var (h, v) in new[] { ("X-API-KEY", ia), ("Authorization", "Bearer " + ia) })
        {
            var (code, body) = await Send(method, Fill(t), h, v);
            Check(allowed ? code == 299 && body == $"{user}|{AiAccessMiddleware.Role}" : code == 403, $"{method} {t} con la clave de la IA en {h}: {code}");
        }
        if (method != "GET" && t.Trim('/') is var p && !AiAccess.Calculations.Contains(p)) Check(!allowed, $"{method} {t} escribe y está permitida");
    }
foreach (var r in AiAccess.Reads.Concat(AiAccess.Calculations)) Check(seen.Contains(r), "está en la lista y no existe en la API: " + r);
// Trucos con la forma del pedido, y que nada cambie para los demás.
var confirm = "App/Trade/Paper/Ticket/x1/Confirm";
foreach (var p in new[] { "/" + confirm.ToLowerInvariant(), "/" + confirm + "/", "/App/Trade/State/../Paper/Ticket/x1/Confirm", "/App/Trade/Paper/Ticket/x1/%43onfirm", "//" + confirm })
    Check((await Send("POST", p, "X-API-KEY", ia)).Item1 == 403, "truco de ruta: " + p);
foreach (var p in new[] { "/swagger/x", "/hubs/marketdata", "/mcp", "/no/existe" }) Check((await Send("POST", p, "X-API-KEY", ia)).Item1 == 403, "ruta sin plantilla permitida: " + p);
Check((await Send("GET", "/App/Trade/State", "X-API-KEY", AiAccess.Prefix + "otra")).Item1 == 401, "clave de la IA inventada");
Check((await Send("GET", "/App/Trade/State", null, null)).Item1 == 401, "sin credencial");
Check((await Send("POST", "/" + confirm, "X-API-KEY", General)).Item1 == 299, "la clave general sigue como estaba");
{
    var r = new HttpRequestMessage(HttpMethod.Post, "/" + confirm); r.Headers.Add("X-API-KEY", General); r.Headers.TryAddWithoutValidation("Authorization", "Bearer " + ia);
    Check((await http.SendAsync(r)).StatusCode == HttpStatusCode.Forbidden, "con las dos credenciales manda la de la IA");
}
// Dos rutas que guardaban con la clave de API sola: sin una persona no llegan a tocar nada (el resto del controlador está vacío a propósito).
{
    var c = (AppController)System.Runtime.CompilerServices.RuntimeHelpers.GetUninitializedObject(typeof(AppController)); var nobody = new Nobody();
    typeof(AppController).GetField("_currentUser", System.Reflection.BindingFlags.NonPublic | System.Reflection.BindingFlags.Instance)!.SetValue(c, nobody);
    async Task<int?> Code(Func<Task<Microsoft.AspNetCore.Mvc.IActionResult>> f) { try { return (await f() as Microsoft.AspNetCore.Mvc.ObjectResult)?.StatusCode; } catch (Exception) { return null; } }
    Check(await Code(() => c.RuntimeSpecRegister(default)) == 403, "registrar una estrategia sin persona");
    Check(await Code(() => c.StrategySettingsUpdate("x", new("SHADOW", "AUTO"), app.Services, nobody, default)) == 403, "cambiar una estrategia sin persona");
}
Console.WriteLine($"{open + closed} rutas: {open} abiertas a la IA, {closed} cerradas. La clave general, de la que hoy depende la IA, llega al controlador de {general} rutas que escriben. {ok} comprobaciones bien, {bad} mal.");
await app.StopAsync(); return bad == 0 ? 0 : 1;

sealed class Nobody : DataFeed.Infrastructure.Providers.Tastytrade.ICurrentUser { public Guid? UserId => null; public string? Email => null; }
