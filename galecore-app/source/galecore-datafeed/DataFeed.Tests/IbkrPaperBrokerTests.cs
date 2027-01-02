using System.Net;
using System.Net.Sockets;
using System.Text;
using DataFeed.Application.App.Trade;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.Logging.Abstractions;
using Xunit;

namespace DataFeed.Tests;

/// <summary>El pedido real, por la red: el 28/12/2026 una orden Paper no salió porque viajaba sin tamaño y el puente contestaba 404.</summary>
public class IbkrPaperBrokerTests
{
    private sealed class Factory : IHttpClientFactory { public HttpClient CreateClient(string name) => new(); }

    [Fact]
    public async Task La_orden_viaja_con_su_tamano_y_entera()
    {
        var dir = Directory.CreateTempSubdirectory("puente").FullName;
        Directory.CreateDirectory(Path.Combine(dir, "paper")); File.WriteAllText(Path.Combine(dir, "paper", "bridge.token"), "prueba");
        var puente = new TcpListener(IPAddress.Loopback, 0); puente.Start();
        try
        {
            var config = new ConfigurationBuilder().AddInMemoryCollection(new Dictionary<string, string?>
            {
                ["Trade:DataDirectory"] = dir, ["Trade:IbkrBridgeUrl"] = $"http://127.0.0.1:{((IPEndPoint)puente.LocalEndpoint).Port}",
            }).Build();
            var broker = new IbkrPaperBroker(new Factory(), config, new TradeFiles(config, NullLogger<TradeFiles>.Instance));
            var recibido = Recibir(puente);
            var r = await broker.SubmitAsync("GCT-prueba", new StructureView { Credit = 1.5, Expiration = "2027-02-05", Legs = new() }, false, CancellationToken.None);

            var (tamano, cuerpo) = await recibido;
            Assert.Equal(cuerpo.Length, tamano);
            Assert.Contains("GCT-prueba", cuerpo);
            Assert.Equal("working", r.State);
        }
        finally { puente.Stop(); Directory.Delete(dir, true); }
    }

    /// <summary>Tardar y estar apagado se arreglan distinto: la pantalla no puede decir lo mismo.</summary>
    [Fact]
    public async Task Un_puente_que_tarda_no_se_confunde_con_uno_apagado()
    {
        var dir = Directory.CreateTempSubdirectory("puente").FullName;
        Directory.CreateDirectory(Path.Combine(dir, "paper")); File.WriteAllText(Path.Combine(dir, "paper", "bridge.token"), "prueba");
        var puente = new TcpListener(IPAddress.Loopback, 0); puente.Start(); int puerto = ((IPEndPoint)puente.LocalEndpoint).Port;
        try
        {
            var config = new ConfigurationBuilder().AddInMemoryCollection(new Dictionary<string, string?> { ["Trade:DataDirectory"] = dir, ["Trade:IbkrBridgeUrl"] = $"http://127.0.0.1:{puerto}" }).Build();
            var broker = new IbkrPaperBroker(new Factory(), config, new TradeFiles(config, NullLogger<TradeFiles>.Instance));
            var lento = await broker.StatusAsync(CancellationToken.None); Assert.False(lento.Ready); Assert.Equal("el puente tarda en contestar", lento.Detail); Assert.Equal("lento", lento.Link);
            puente.Stop(); var apagado = await broker.StatusAsync(CancellationToken.None); Assert.False(apagado.Ready); Assert.Equal("el puente no responde", apagado.Detail); Assert.Equal("apagado", apagado.Link);
        }
        finally { puente.Stop(); Directory.Delete(dir, true); }
    }

    /// <summary>Lee como el puente: sólo los bytes que declara Content-Length.</summary>
    private static async Task<(int? Tamano, string Cuerpo)> Recibir(TcpListener puente)
    {
        using var c = await puente.AcceptTcpClientAsync(); using var s = c.GetStream(); using var limite = new CancellationTokenSource(TimeSpan.FromSeconds(10));
        var cabecera = new StringBuilder(); var uno = new byte[1];
        while (!cabecera.ToString().EndsWith("\r\n\r\n")) { if (await s.ReadAsync(uno, limite.Token) == 0) break; cabecera.Append((char)uno[0]); }
        var linea = cabecera.ToString().Split("\r\n").FirstOrDefault(l => l.StartsWith("Content-Length:", StringComparison.OrdinalIgnoreCase));
        int? tamano = linea == null ? null : int.Parse(linea.Split(':')[1]); var cuerpo = new byte[tamano ?? 0];
        await s.ReadExactlyAsync(cuerpo, limite.Token);
        var json = "{\"state\":\"working\"}";
        await s.WriteAsync(Encoding.ASCII.GetBytes($"HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {json.Length}\r\nConnection: close\r\n\r\n{json}"), limite.Token);
        return (tamano, Encoding.UTF8.GetString(cuerpo));
    }
}
