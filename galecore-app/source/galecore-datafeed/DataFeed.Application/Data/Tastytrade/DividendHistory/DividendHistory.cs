using System.Globalization;
using DataFeed.Infrastructure.Providers.Tastytrade;
using MediatR;
using Microsoft.Extensions.Configuration;

namespace DataFeed.Application.Data.Tastytrade.DividendHistory;

public class DividendHistoryRequest : IRequest<DividendHistoryResponse>
{
    public string Symbol { get; set; } = "";
    /// <summary>Primera fecha ex-dividendo (yyyy-MM-dd); sin ella, cinco años.</summary>
    public string? From { get; set; }
}

/// <summary>Una distribución en efectivo: fecha ex-dividendo y monto por acción tal como lo informa el proveedor.</summary>
public record DividendHistoryItem(string ExDate, decimal Amount);

public record DividendHistoryResponse(string Symbol, string Source, DateTime RetrievedAt, List<DividendHistoryItem> Items);

/// <summary>Distribuciones de un símbolo. Un renglón sin fecha o monto legible es un error: descartarlo callado escondería un faltante.</summary>
public class DividendHistoryHandler(IConfiguration config, ITastytradeOAuth auth, IHttpClientFactory client) : IRequestHandler<DividendHistoryRequest, DividendHistoryResponse>
{
    public async Task<DividendHistoryResponse> Handle(DividendHistoryRequest request, CancellationToken cancellationToken)
    {
        if (string.IsNullOrWhiteSpace(request.Symbol)) throw new Exception("DividendHistoryHandler Error: se requiere un símbolo.");
        var symbol = request.Symbol.Trim().ToUpperInvariant();
        var from = DateOnly.TryParseExact(request.From, "yyyy-MM-dd", CultureInfo.InvariantCulture, DateTimeStyles.None, out var f) ? f : DateOnly.FromDateTime(DateTime.UtcNow).AddYears(-5);
        var model = await new TastytradeApiProvider(config, auth, client).GetDividendsAsync(symbol, from, cancellationToken);
        var items = (model?.Data?.Items ?? throw new Exception($"DividendHistoryHandler Error: respuesta sin datos para {symbol}.")).Select(i =>
            DateOnly.TryParseExact(i.OccurredDate, "yyyy-MM-dd", CultureInfo.InvariantCulture, DateTimeStyles.None, out _)
            && decimal.TryParse(i.Amount, NumberStyles.Float, CultureInfo.InvariantCulture, out var amount) && amount > 0
                ? new DividendHistoryItem(i.OccurredDate, amount)
                : throw new Exception($"DividendHistoryHandler Error: distribución ilegible de {symbol} ({i.OccurredDate})."))
            .OrderBy(i => i.ExDate, StringComparer.Ordinal).ToList();
        return new DividendHistoryResponse(symbol, "Tastytrade", DateTime.UtcNow, items);
    }
}
