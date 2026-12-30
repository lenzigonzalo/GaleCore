using System.Net.Http.Json;
using System.Text.Json;
using Microsoft.Extensions.Configuration;

namespace DataFeed.Application.App.Trade;

/// <summary>
/// Destino IBKR Paper: habla con el puente local (<c>source/galecore-ibkr-bridge</c>), que es quien se conecta a TWS o Gateway. El puente
/// exige una cuenta paper fijada y la compara antes de cada envío; acá no hay cuenta, usuario ni clave. Sólo direcciones de esta PC.
/// </summary>
public class IbkrPaperBroker(IHttpClientFactory http, IConfiguration config, TradeFiles files) : IPaperBroker
{
    public string BrokerId => "ibkr-paper";
    public bool NeedsConfirmation => true;
    private const string Name = "IBKR Paper";

    private sealed record StatusDto(bool Ready, string Detail, string? Link, DateTime? LastTryAt);
    private sealed record OrderDto(string State, double? Credit, string? Message, string? Altered, string? Doubt, bool Estimated = false, bool Received = false, bool Live = false, List<PaperFill>? Fills = null);

    private HttpRequestMessage Request(HttpMethod method, string path)
    {
        var url = config["Trade:IbkrBridgeUrl"] ?? throw new InvalidOperationException("sin configurar");
        var uri = new Uri(new Uri(url), path);
        if (!uri.IsLoopback) throw new InvalidOperationException("el puente tiene que estar en esta PC");
        var token = files.Folder("paper") is { } d && File.Exists(Path.Combine(d, "bridge.token")) ? File.ReadAllText(Path.Combine(d, "bridge.token")).Trim() : throw new InvalidOperationException("el puente no está corriendo");
        var r = new HttpRequestMessage(method, uri);
        r.Headers.Add("X-Bridge-Token", token);
        return r;
    }

    private async Task<T> SendAsync<T>(HttpRequestMessage request, int seconds, CancellationToken ct)
    {
        using var limit = CancellationTokenSource.CreateLinkedTokenSource(ct);
        limit.CancelAfter(TimeSpan.FromSeconds(seconds));
        using var response = await http.CreateClient().SendAsync(request, limit.Token);
        response.EnsureSuccessStatusCode();
        return await response.Content.ReadFromJsonAsync<T>(new JsonSerializerOptions(JsonSerializerDefaults.Web), limit.Token) ?? throw new InvalidOperationException("respuesta vacía del puente");
    }

    public async Task<BrokerStatus> StatusAsync(CancellationToken ct)
    {
        try { var s = await SendAsync<StatusDto>(Request(HttpMethod.Get, "/status"), 3, ct); return new(BrokerId, Name, s.Ready, s.Detail) { Link = s.Link, LastTryAt = s.LastTryAt }; }
        catch (OperationCanceledException) when (!ct.IsCancellationRequested) { return new(BrokerId, Name, false, "el puente tarda en contestar") { Link = "lento" }; }
        catch (Exception ex) when (!ct.IsCancellationRequested) { return new(BrokerId, Name, false, ex is InvalidOperationException ? ex.Message : "el puente no responde") { Link = "apagado" }; }
    }

    public async Task<OrderResult> SubmitAsync(string reference, StructureView s, bool closing, CancellationToken ct)
    {
        var request = Request(HttpMethod.Post, "/orders");
        request.Content = JsonContent.Create(new
        {
            reference, closing, quantity = 1, limitCredit = Math.Round(s.Credit, 2), naturalCredit = s.NaturalCredit, midCredit = s.NaturalCredit == null ? (double?)null : s.MidCredit, expiration = s.Expiration,
            legs = s.Legs.Select(l => new { side = l.Side, right = l.Type == "PUT" ? "P" : "C", strike = l.Strike }),
        });
        // El puente lee el tamaño del pedido: sin esto .NET lo manda en partes, sin tamaño, y la orden no sale.
        await request.Content.LoadIntoBufferAsync();
        return Map(reference, await SendAsync<OrderDto>(request, 20, ct));
    }

    public async Task<OrderResult> PollAsync(string reference, CancellationToken ct) => Map(reference, await SendAsync<OrderDto>(Request(HttpMethod.Get, $"/orders/{reference}"), 10, ct));
    public async Task<OrderResult> CancelAsync(string reference, CancellationToken ct) => Map(reference, await SendAsync<OrderDto>(Request(HttpMethod.Post, $"/orders/{reference}/cancel"), 15, ct));

    public async Task<OrderResult> ResolveAsync(PaperOrder order, CancellationToken ct)
    {
        string reference = order.Ref; var request = Request(HttpMethod.Post, $"/orders/{reference}/resolve");
        // Si el puente no la tiene anotada, sin esto no distingue un cierre de hoy que nunca llegó de una apertura vieja que sí se ejecutó.
        request.Content = JsonContent.Create(new { closing = order.Kind == "close", sentAt = order.SentAt.ToUniversalTime().ToString("yyyy-MM-dd'T'HH:mm:ss'+00:00'", System.Globalization.CultureInfo.InvariantCulture) });
        await request.Content.LoadIntoBufferAsync();
        return Map(reference, await SendAsync<OrderDto>(request, 24, ct));
    }
    public async Task<BrokerAccount?> AccountAsync(CancellationToken ct)
    {
        try { return await SendAsync<BrokerAccount>(Request(HttpMethod.Get, "/account"), 9, ct); }
        catch (Exception ex) when (!ct.IsCancellationRequested) { return new(false, ex is InvalidOperationException ? ex.Message : "el puente no responde", new()); }
    }

    private static OrderResult Map(string reference, OrderDto o) => Read(reference, o) with { Altered = o.Altered, Doubt = o.Doubt, Estimated = o.Estimated, Received = o.Received, Live = o.Live, Fills = o.Fills };
    private static OrderResult Read(string reference, OrderDto o) => o.State switch
    {
        "filled" or "partial" or "working" or "cancelled" or "rejected" => new(o.State, o.Credit, reference, o.Message),
        _ => new("unknown", null, reference, o.Message ?? "el puente no pudo confirmar el estado"),
    };
}
