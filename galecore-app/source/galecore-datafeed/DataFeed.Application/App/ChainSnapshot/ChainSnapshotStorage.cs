using System.Net;
using System.Net.Http.Headers;
using System.Security.Cryptography;
using Microsoft.Extensions.Configuration;
using Newtonsoft.Json.Linq;

namespace DataFeed.Application.App.ChainSnapshot
{
    /// <summary>
    /// Guarda las fotos de la cadena en un bucket privado de Supabase Storage (WS-0155). Entra con un usuario propio, no con la
    /// service_role: las reglas del bucket sólo le dejan agregar y leer, así que ni un error de acá puede borrar o pisar historia.
    /// </summary>
    public class ChainSnapshotStorage
    {
        public const string Bucket = "chain-snapshots";
        private static readonly TimeSpan Timeout = TimeSpan.FromSeconds(60);

        private readonly IHttpClientFactory _client;
        private readonly string _issuer, _anonKey, _email, _password;
        private string? _token;
        private DateTime _tokenUntil;

        public ChainSnapshotStorage(IConfiguration config, IHttpClientFactory client)
        {
            _client = client;
            _issuer = (config["Supabase:Issuer"] ?? "").TrimEnd('/');
            _anonKey = config["Supabase:AnonKey"] ?? "";
            _email = config["ChainSnapshot:Storage:Email"] ?? "";
            _password = config["ChainSnapshot:Storage:Password"] ?? "";
        }

        public bool Configured => _issuer.EndsWith("/auth/v1") && _anonKey != "" && _email != "" && _password != "";

        /// <summary>El archivo, o null si no está. Cualquier otra respuesta es un error, no «no está».</summary>
        public async Task<byte[]?> ReadAsync(string name, CancellationToken ct)
        {
            using var res = await SendAsync(HttpMethod.Get, $"object/authenticated/{Bucket}/{name}", null, ct);
            if (res.IsSuccessStatusCode) return await res.Content.ReadAsByteArrayAsync(ct);
            // Storage contesta 400 con el 404 adentro del cuerpo.
            var body = await res.Content.ReadAsStringAsync(ct);
            if (res.StatusCode == HttpStatusCode.NotFound || body.Contains("not_found") || body.Contains("NoSuchKey")) return null;
            throw new HttpRequestException($"Storage respondió {(int)res.StatusCode} al leer {name}.");
        }

        /// <summary>Sube sin pisar y relee para comprobar. Si ya estaba el mismo contenido, es un éxito; si es otro, falla.</summary>
        public async Task SaveAsync(string name, byte[] bytes, string contentType, CancellationToken ct)
        {
            var content = new ByteArrayContent(bytes);
            content.Headers.ContentType = new MediaTypeHeaderValue(contentType);
            using var res = await SendAsync(HttpMethod.Post, $"object/{Bucket}/{name}", content, ct);
            var status = (int)res.StatusCode;
            var saved = await ReadAsync(name, ct);
            if (saved == null) throw new HttpRequestException($"Storage respondió {status} y {name} no quedó guardado.");
            if (!SHA256.HashData(saved).AsSpan().SequenceEqual(SHA256.HashData(bytes)))
                throw new IOException($"{name} ya existe con otro contenido (Storage respondió {status}); no se pisa.");
        }

        private async Task<HttpResponseMessage> SendAsync(HttpMethod method, string path, HttpContent? content, CancellationToken ct)
        {
            var http = _client.CreateClient();
            http.Timeout = Timeout;
            var req = new HttpRequestMessage(method, _issuer[..^"/auth/v1".Length] + "/storage/v1/" + path) { Content = content };
            req.Headers.Authorization = new AuthenticationHeaderValue("Bearer", await TokenAsync(http, ct));
            req.Headers.Add("apikey", _anonKey);
            if (content != null) req.Headers.Add("x-upsert", "false");
            return await http.SendAsync(req, ct);
        }

        private async Task<string> TokenAsync(HttpClient http, CancellationToken ct)
        {
            if (_token != null && DateTime.UtcNow < _tokenUntil) return _token;
            if (!Configured) throw new InvalidOperationException("Falta configurar el usuario de Storage de las fotos (ChainSnapshot:Storage).");
            var req = new HttpRequestMessage(HttpMethod.Post, _issuer + "/token?grant_type=password")
            {
                Content = new StringContent(new JObject { ["email"] = _email, ["password"] = _password }.ToString(), System.Text.Encoding.UTF8, "application/json"),
            };
            req.Headers.Add("apikey", _anonKey);
            using var res = await http.SendAsync(req, ct);
            if (!res.IsSuccessStatusCode) throw new HttpRequestException($"Supabase rechazó el usuario de las fotos ({(int)res.StatusCode}).");
            var json = JObject.Parse(await res.Content.ReadAsStringAsync(ct));
            _tokenUntil = DateTime.UtcNow.AddSeconds((json.Value<int?>("expires_in") ?? 3600) - 120);
            return _token = json.Value<string>("access_token") ?? throw new HttpRequestException("Supabase no devolvió la sesión del usuario de las fotos.");
        }
    }
}
