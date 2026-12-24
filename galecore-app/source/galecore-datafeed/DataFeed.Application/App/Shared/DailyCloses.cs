using System.Collections.Concurrent;
using System.Globalization;
using System.Text.RegularExpressions;
using DataFeed.Infrastructure.Providers.Tastytrade;
using Newtonsoft.Json.Linq;

namespace DataFeed.Application.App.Shared;

/// <summary>Los cierres de horario regular por fecha y cuándo se leyeron.</summary>
public record RegularCloses(DateTime At, IReadOnlyDictionary<string, double> ByDate);

/// <summary>
/// El cierre negociado de una rueda terminada (BF-0041). La vela <c>{=d}</c> de dxFeed trae el de la víspera de cada fecha ex-dividendo con la
/// distribución ya restada, y el día ex la variación sale de más. La vela de horario regular (<c>tho=true</c>) no lo trae: cuando la diaria
/// queda por debajo de ella más de lo que explica la subasta de cierre, se usa la regular. No hace falta saber el monto de la distribución.
/// </summary>
public static class DailyCloses
{
    /// <summary>Diferencia normal entre la subasta y el último trade regular: mediana 1,3 pb y p99 11 pb (21.972 ruedas de 25 papeles).</summary>
    public const double Tolerance = 0.0012;
    private static readonly TimeSpan Ttl = TimeSpan.FromMinutes(30), RetryAfter = TimeSpan.FromMinutes(10), TurnRetry = TimeSpan.FromSeconds(30);
    private static readonly ConcurrentDictionary<string, RegularCloses> Cache = new();
    private static readonly ConcurrentDictionary<string, DateTime> Failed = new();
    /// <summary>Índices: no pagan y su vela diaria tiene otro horario.</summary>
    private static readonly HashSet<string> Indexes = new() { "VIX", "VIX9D", "VIX3M", "VIX6M", "VIX1D", "VVIX", "SKEW", "SPX", "XSP", "NDX", "XND", "RUT", "MRUT", "DJX", "OEX", "XEO", "RVX", "VXN", "VXD", "OVX", "GVZ", "MOVE", "COMP", "DJI" };

    /// <summary>Acciones y ETF: lo único que puede pagar una distribución.</summary>
    public static bool Pays(string symbol) => Regex.IsMatch(symbol, "^[A-Z]{1,5}(/[A-Z])?$") && !Indexes.Contains(symbol);

    /// <summary>
    /// Puro. El cierre que corresponde mostrar. Sólo corrige ruedas anteriores al día de la lectura: la de hoy se está formando y, después del
    /// cierre, su vela diaria sigue con las operaciones fuera de hora. Si la regular no está, queda la diaria.
    /// </summary>
    public static double Of(string date, double daily, RegularCloses? regular)
    {
        if (regular == null || !regular.ByDate.TryGetValue(date, out var close) || !(close > 0) || !Before(date, regular.At)) return daily;
        bool decimals = Math.Abs(daily * 200 - Math.Round(daily * 200)) > 0.04;   // un cierre oficial tiene centavos o medio centavo
        double below = (close - daily) / close;
        return below > Tolerance || (decimals && below > 0) ? close : daily;
    }

    private static string NyDate(DateTime utc) => NyseCalendar.NyDate(utc).ToString("yyyy-MM-dd", CultureInfo.InvariantCulture);
    internal static bool Before(string date, DateTime utc) => string.CompareOrdinal(date, NyDate(utc)) < 0;

    /// <summary>
    /// Los cierres regulares de quienes pueden pagar, con caché de media hora. Va en un pedido aparte porque el servicio agrupa por símbolo sin
    /// su agregación. Nunca hace fallar a quien llama: los que no llegaron vuelven en <c>Missing</c> y se muestran con la vela diaria.
    /// </summary>
    public static async Task<(Dictionary<string, RegularCloses> Closes, List<string> Missing)> ReadAsync(IDxLinkStreamingService streaming,
        IEnumerable<string> symbols, DateTime from, TimeSpan timeout, CancellationToken ct, DateTime? clock = null)
    {
        var now = clock ?? DateTime.UtcNow; var wanted = symbols.Where(Pays).Distinct().ToList();
        string start = from.ToString("yyyy-MM-dd");
        // Con el cambio de fecha entra una rueda más: lo leído ayer ya no alcanza.
        bool Fresh(string s) => Cache.TryGetValue(Key(s, start), out var c) && now - c.At < Ttl && c.At <= now && NyDate(c.At) == NyDate(now);
        var ask = wanted.Where(s => !Fresh(s) && !(Failed.TryGetValue(Key(s, start), out var f) && now - f < RetryAfter && now >= f)).ToList();
        if (ask.Count > 0)
        {
            IReadOnlyList<JObject> items = Array.Empty<JObject>();
            // El límite cubre también la espera del turno de cada símbolo, que el pedido no cuenta: esto es una mejora, no puede demorar la pantalla.
            using var limit = CancellationTokenSource.CreateLinkedTokenSource(ct); limit.CancelAfter(timeout + TimeSpan.FromSeconds(1));
            try
            {
                items = await streaming.RequestSnapshotAsync(ask.Select(s => (s + "{=d,tho=true}", "Candle", (long?)new DateTimeOffset(DateTime.SpecifyKind(from, DateTimeKind.Utc)).ToUnixTimeMilliseconds())).ToList(),
                    isSymbolComplete: Last, timeout: timeout, cancellationToken: limit.Token);
            }
            catch (Exception) when (!ct.IsCancellationRequested) { }
            ct.ThrowIfCancellationRequested();
            var found = items.Where(Regular).GroupBy(i => ((string)i["eventSymbol"]!).Split('{')[0]).ToDictionary(g => g.Key, g => g.ToList());
            foreach (var s in ask)
            {
                var closes = (found.GetValueOrDefault(s) ?? new()).Select(i => (Time: (long?)i["time"] ?? 0, Close: Num(i["close"]))).Where(x => x.Time > 0 && x.Close is > 0)
                    .GroupBy(x => DateTimeOffset.FromUnixTimeMilliseconds(x.Time).UtcDateTime.ToString("yyyy-MM-dd")).ToDictionary(g => g.Key, g => g.Last().Close!.Value);
                // Una respuesta cortada no sirve: podría faltar justo la víspera.
                bool whole = (found.GetValueOrDefault(s) ?? new()).Any(Last);
                if (closes.Count == 0 || !whole) { Failed[Key(s, start)] = limit.IsCancellationRequested ? now - RetryAfter + TurnRetry : now; continue; }   // sin turno no es una falla de la fuente: se reintenta enseguida
                Failed.TryRemove(Key(s, start), out _); Cache[Key(s, start)] = new(now, closes);
            }
            foreach (var old in Cache.Where(c => now - c.Value.At > TimeSpan.FromHours(6)).Select(c => c.Key).ToList()) Cache.TryRemove(old, out _);
        }
        var closesOf = new Dictionary<string, RegularCloses>();
        foreach (var s in wanted) if (Cache.TryGetValue(Key(s, start), out var hit) && NyDate(hit.At) == NyDate(now)) closesOf[s] = hit;
        return (closesOf, wanted.Where(s => !closesOf.ContainsKey(s)).ToList());
    }

    private static bool Regular(JObject i) => ((string?)i["eventSymbol"] ?? "").Contains("tho=true");
    /// <summary>El final de la respuesta de un símbolo. Un evento rezagado de otra agregación del mismo papel no la termina.</summary>
    private static bool Last(JObject i) => Regular(i) && (((int?)i["eventFlags"] ?? 0) & 0x18) != 0;

    private static string Key(string symbol, string from) => symbol + "@" + from;

    internal static void Clear() { Cache.Clear(); Failed.Clear(); }

    private static double? Num(JToken? t)
    {
        if (t == null) return null;
        if (t.Type is JTokenType.Float or JTokenType.Integer) { var v = t.Value<double>(); return double.IsFinite(v) ? v : null; }
        return double.TryParse((string?)t, NumberStyles.Float, CultureInfo.InvariantCulture, out var d) && double.IsFinite(d) ? d : null;
    }
}
