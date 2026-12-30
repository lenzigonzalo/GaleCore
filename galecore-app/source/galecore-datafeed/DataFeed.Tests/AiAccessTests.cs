using System.Security.Cryptography;
using System.Text;
using DataFeed.Application.App.Shared;

namespace DataFeed.Tests;

/// <summary>La credencial de la IA: lista de permitidas (WS-0157, B9). Contra todas las rutas verdaderas se prueba con <c>e2e-acceso</c>.</summary>
public class AiAccessTests
{
    [Theory]
    [InlineData("POST", "App/Trade/Paper/Ticket/{id}/Confirm")]
    [InlineData("POST", "App/Trade/Paper/Ticket")]
    [InlineData("POST", "App/Trade/Paper/Thesis")]
    [InlineData("POST", "App/Trade/Paper/Switch")]
    [InlineData("PUT", "App/Strategies/Settings/{name}")]
    [InlineData("POST", "App/Runtime/Deploy")]
    [InlineData("DELETE", "App/GaleCore/Space/{kind}/{key}")]
    [InlineData("POST", "App/GaleCore/Auth/Login")]
    [InlineData("GET", "App/GaleCore/AgentKey")]
    [InlineData("GET", "App/GaleCore/Agents/{key}/FireToken")]
    [InlineData("GET", "App/GaleCore/Admin/Users")]
    [InlineData("GET", "App/Trade/Una/Ruta/Nueva")]
    [InlineData("GET", null)]
    [InlineData("HEAD", "App/Trade/State")]
    [InlineData("PUT", "App/Trade/Desk/Method")]
    public void Lo_que_no_esta_en_la_lista_no_pasa(string method, string? route) => Assert.False(AiAccess.Allows(method, route));

    [Theory]
    [InlineData("GET", "App/Trade/State")]
    [InlineData("GET", "/app/trade/paper/")]
    [InlineData("GET", "App/GaleCore/Space")]
    [InlineData("POST", "App/Trade/Structure")]
    public void Leer_y_calcular_pasa(string method, string route) => Assert.True(AiAccess.Allows(method, route));

    [Fact]
    public void Ningun_calculo_es_una_ruta_que_ordena_o_guarda() =>
        Assert.DoesNotContain(AiAccess.Calculations, r => new[] { "Paper", "Practice", "Deploy", "Switch", "Decision", "Space", "Account", "Plans" }.Any(r.Contains));

    [Fact]
    public void La_clave_se_reconoce_en_las_dos_cabeceras_y_las_demas_no()
    {
        Assert.Equal("gcai_a", AiAccess.Presented(new[] { " gcai_a " }, Array.Empty<string?>()));
        Assert.Equal("gcai_a", AiAccess.Presented(new[] { "clave general" }, new[] { "bearer gcai_a" }));
        Assert.Null(AiAccess.Presented(new[] { "clave general", null }, new[] { "Bearer eyJhbGciOi", null }));
    }

    [Fact]
    public void Solo_vale_la_clave_cuyo_hash_esta_configurado()
    {
        var user = Guid.NewGuid(); string Hash(string k) => Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(k)));
        var keys = new[] { new AiKey { Sha256 = "no es hex", UserId = user }, new AiKey { Sha256 = Hash("gcai_sin_usuario") }, new AiKey { Sha256 = Hash("gcai_a").ToLowerInvariant(), UserId = user } };
        Assert.Equal(user, AiAccess.Resolve("gcai_a", keys));
        Assert.Null(AiAccess.Resolve("gcai_b", keys));
        Assert.Null(AiAccess.Resolve("gcai_sin_usuario", keys));
        Assert.Null(AiAccess.Resolve("gcai_a", null));
    }
}
