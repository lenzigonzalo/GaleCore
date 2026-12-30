using System.Security.Cryptography;
using System.Text;

namespace DataFeed.Application.App.Shared;

/// <summary>Una credencial de la IA: se guarda su SHA-256 (hex), nunca la clave, y de qué usuario son los datos que puede leer.</summary>
public sealed class AiKey
{
    public string Sha256 { get; set; } = "";
    public Guid UserId { get; set; }
}

/// <summary>
/// Qué puede hacer la credencial de la IA (WS-0157, B9): leer y pedir cuentas que no guardan nada. Es una lista de permitidas: una ruta nueva
/// queda cerrada hasta que alguien la agregue acá. Se compara la plantilla de la ruta que resolvió ASP.NET, no el texto del pedido, así que no
/// se esquiva con mayúsculas, barras de más o caracteres codificados.
/// </summary>
public static class AiAccess
{
    public const string Prefix = "gcai_";

    /// <summary>Cuentas que van por POST porque llevan cuerpo. No guardan, no preparan órdenes y no cambian ningún interruptor.</summary>
    public static readonly IReadOnlySet<string> Calculations = Set(
        "App/Trade/Structure", "App/Trade/Exit", "App/Trade/Desk/Impact", "App/Trade/Photos/Follow", "App/Runtime/Specs/Check", "App/Ars/Calculate");

    /// <summary>
    /// Lecturas. Quedan afuera a propósito: claves y tokens de agentes, administración, búsqueda de usuarios, proyectos compartidos,
    /// dirección del Lab y <c>App/Macro/Snapshot</c>, que es GET pero guarda un archivo.
    /// </summary>
    public static readonly IReadOnlySet<string> Reads = Set(
        "App.Analytics/GammaExposure", "App.Analytics/IVRank", "App.Analytics/ImpliedVolatility", "App.Analytics/PutSkew",
        "App/GaleCore/Rules/Core", "App/GaleCore/Market/Summary", "App/GaleCore/Market/Premarket", "App/GaleCore/Lab/Suggestions", "App/GaleCore/News",
        "App/GaleCore/Account", "App/GaleCore/Account/Overview", "App/GaleCore/Account/StrikeAlerts", "App/GaleCore/Me", "App/GaleCore/Space",
        "App/GaleCore/Agents/Alerts", "App/GaleCore/Brokers", "App/GaleCore/Connections", "App/GaleCore/Services/{serviceId}/Switch",
        "App/Rpf/Rules", "App/Rpf/Switch", "App/Gex/Rules", "App/Gex/Scope", "App/Gex/Switch", "App/Gex/Analysis",
        "App/Runtime/Specs", "App/Runtime/Specs/{name}", "App/Runtime/Strategies/{name}/Card", "App/Runtime/Structures", "App/Runtime/Instances",
        "App/Runtime/Instances/{id}", "App/Runtime/Instances/{id}/Positions", "App/Runtime/Instances/{id}/Evaluations", "App/Runtime/Instances/{id}/Events",
        "App/Runtime/Status", "App/Runtime/Metrics", "App/Runtime/Performance", "App/Runtime/Performance/Data", "App/Runtime/Performance/Summary",
        "App/Runtime/Performance/Panel", "App/Runtime/Exposure", "App/Runtime/Allocation", "App/Strategies/Settings", "App/Ars/Plans",
        "App/Macro/Catalog", "App/Macro/Board", "App/Macro/Argentina", "App/Macro/Snapshots/{id}", "App/Macro/Series/{id}", "App/Macro/Events",
        "App/Trade/Desk", "App/Trade/Desk/History", "App/Trade/Desk/Method", "App/Trade/Layers", "App/Trade/Photos", "App/Trade/State", "App/Trade/Intelligence",
        "App/Trade/Chain", "App/Trade/Compare", "App/Trade/Paper", "App/Trade/Paper/Process", "App/Trade/Practice", "App/Trade/Practice/{id}",
        "App/Trade/Practice/{id}/State", "App/Trade/Practice/{id}/Chain", "App/Trade/Practice/{id}/Compare", "App/Trade/Practice/{id}/Intelligence",
        "Data/Iol/Account/Portfolio", "Data/Ibkr/Account/Portfolio", "Data/Portfolio/Consolidated", "Data/Portfolio/Changes", "Data/Portfolio/IdleCash",
        "Data/Portfolio/History", "Data/Portfolio/Exposure", "Data/Portfolio/Activity",
        "Data/Fred/ReleaseDates", "Data/Fred/Series", "Data/Bls/ReleaseDates", "Data/Bls/Series", "Data/Fed/FomcMeetings", "Data/Cboe/IndexHistory",
        "Data/Treasury/YieldCurve", "Data/Treasury/Auctions/Upcoming", "Data/Sec/Company", "Data/Sec/Filings", "Data/Sec/Document", "Data/Sec/Facts", "Data/News",
        "Data/Argentina/Dolares", "Data/Argentina/Series", "Data/Bcra/Variables", "Data/Bcra/Series", "Data/Bcra/Cambiarias", "Data/Indec/Series", "Data/Byma/Panel",
        "Data/A3/Cotizaciones", "Data/A3/Futuros", "Data/A3/Indices",
        "Data/Tastytrade/MarketData/ByType", "Data/Tastytrade/OptionChains", "Data/Tastytrade/Symbols/Search", "Data/Tastytrade/Market-metrics/VolatilityData",
        "Data/Tastytrade/Market-metrics/EarningsHistory", "Data/Tastytrade/MarketData/Candle", "Data/Tastytrade/MarketData/Trade",
        "Data/Tastytrade/MarketData/Quote", "Data/Tastytrade/MarketData/Greeks", "Data/Tastytrade/MarketData/TradeQuoteGreeks",
        "Data/Tastytrade/Account/Balances", "Data/Tastytrade/Account/Positions", "Data/Tastytrade/Account/Spreads");

    /// <summary><paramref name="template"/> es la plantilla de la ruta resuelta; null (no hay ruta) se rechaza.</summary>
    public static bool Allows(string method, string? template)
    {
        if (string.IsNullOrWhiteSpace(template)) return false;
        var route = template.Trim().TrimStart('~').Trim('/');
        return HttpIs(method, "GET") ? Reads.Contains(route) : HttpIs(method, "POST") && Calculations.Contains(route);
    }

    /// <summary>Lo que el pedido presenta como credencial de la IA, venga en X-API-KEY o en Authorization; null si no presenta ninguna.
    /// Una cabecera repetida puede llegar unida con comas: se mira cada parte.</summary>
    public static string? Presented(IEnumerable<string?> apiKeys, IEnumerable<string?> authorizations)
    {
        foreach (var k in apiKeys.SelectMany(Parts)) if (k?.Trim() is { } v && v.StartsWith(Prefix, StringComparison.OrdinalIgnoreCase)) return v;
        foreach (var a in authorizations.SelectMany(Parts))
            if (a?.Trim() is { } v && v.StartsWith("Bearer ", StringComparison.OrdinalIgnoreCase) && v[7..].Trim() is { } t && t.StartsWith(Prefix, StringComparison.OrdinalIgnoreCase)) return t;
        return null;
    }

    /// <summary>El usuario de esa clave, o null si no existe. Recorre todas y compara en tiempo constante.</summary>
    public static Guid? Resolve(string presented, IEnumerable<AiKey>? keys)
    {
        var hash = SHA256.HashData(Encoding.UTF8.GetBytes(presented)); Guid? found = null;
        foreach (var k in keys ?? Array.Empty<AiKey>())
        {
            byte[] stored; try { stored = Convert.FromHexString((k.Sha256 ?? "").Trim()); } catch (FormatException) { continue; }
            if (CryptographicOperations.FixedTimeEquals(stored, hash) && k.UserId != Guid.Empty) found = k.UserId;
        }
        return found;
    }

    private static IEnumerable<string> Parts(string? header) => header?.Split(',') ?? Array.Empty<string>();
    private static bool HttpIs(string a, string b) => string.Equals(a, b, StringComparison.OrdinalIgnoreCase);
    private static HashSet<string> Set(params string[] routes) => new(routes, StringComparer.OrdinalIgnoreCase);
}
