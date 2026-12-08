using System;
using System.Collections.Generic;
using System.Linq;
using System.Text.Json.Nodes;

namespace DataFeed.Application.App.Profile
{
    /// <summary>
    /// Lo que el trader opera (WS-0128): instrumentos y mercados que marca en su perfil (`profile/perfil`, claves
    /// `instruments` y `markets`, ids de las tarjetas). Es relevancia, no corte: ordena primero lo suyo y no oculta
    /// nada. Sin nada marcado, todo queda como estaba.
    /// </summary>
    public sealed record TraderUniverse(IReadOnlyCollection<string> Instruments, IReadOnlyCollection<string> Markets)
    {
        public static readonly TraderUniverse Empty = new(Array.Empty<string>(), Array.Empty<string>());

        public static readonly string[] InstrumentIds = { "acciones", "etf", "opciones", "futuros", "cedear", "bonos-ar", "on", "treasuries", "fci", "cauciones", "cripto", "monedas" };
        public static readonly string[] MarketIds = { "nyse", "nasdaq", "cboe", "cme", "byma", "mae", "a3", "cripto" };

        // Código MIC (`listed-market` de Tastytrade) → tarjeta de mercado.
        private static readonly Dictionary<string, string> MarketByMic = new(StringComparer.OrdinalIgnoreCase)
        {
            ["XNYS"] = "nyse", ["ARCX"] = "nyse", ["XASE"] = "nyse", ["AMEX"] = "nyse",
            ["XNAS"] = "nasdaq",
            ["BATS"] = "cboe", ["BZX"] = "cboe", ["EDGX"] = "cboe", ["XCBO"] = "cboe",
            ["XCME"] = "cme", ["XCBT"] = "cme", ["XNYM"] = "cme", ["XCEC"] = "cme",
        };

        // `instrument-type` de Tastytrade → tarjetas de instrumento que lo usan. Una acción sirve a quien opera
        // acciones, ETF (Tastytrade no los distingue), opciones (el subyacente) o CEDEAR (la acción de afuera).
        private static readonly Dictionary<string, string[]> InstrumentsByType = new(StringComparer.OrdinalIgnoreCase)
        {
            ["Equity"] = new[] { "acciones", "etf", "opciones", "cedear" },
            ["Index"] = new[] { "opciones", "futuros", "etf" },
            ["Future"] = new[] { "futuros" },
            ["Cryptocurrency"] = new[] { "cripto" },
            ["Bond"] = new[] { "treasuries" },
        };

        public bool IsEmpty => Instruments.Count == 0 && Markets.Count == 0;

        public static TraderUniverse Parse(string? profileJson)
        {
            if (string.IsNullOrWhiteSpace(profileJson)) return Empty;
            JsonNode? doc;
            try { doc = JsonNode.Parse(profileJson); } catch (System.Text.Json.JsonException) { return Empty; }
            return new TraderUniverse(Ids(doc?["instruments"], InstrumentIds), Ids(doc?["markets"], MarketIds));
        }

        private static string[] Ids(JsonNode? node, string[] known) =>
            (node as JsonArray)?.Select(x => x is JsonValue v && v.TryGetValue<string>(out var s) ? s.Trim().ToLowerInvariant() : null)
                .Where(s => s != null && known.Contains(s)).Distinct().ToArray()! ?? Array.Empty<string>();

        /// <summary>
        /// Si un resultado de búsqueda es de lo que opera. Un dato que falta (sin mercado o sin tipo) no lo baja:
        /// no saber no es saber que no es suyo.
        /// </summary>
        public bool Matches(string? instrumentType, string? listedMarket)
        {
            if (IsEmpty) return true;
            var isCrypto = string.Equals(instrumentType, "Cryptocurrency", StringComparison.OrdinalIgnoreCase);
            if (Instruments.Count > 0 && !string.IsNullOrWhiteSpace(instrumentType)
                && !(InstrumentsByType.TryGetValue(instrumentType, out var fits) && fits.Any(Instruments.Contains)))
                return false;
            if (Markets.Count > 0)
            {
                if (isCrypto) return Markets.Contains("cripto");
                if (!string.IsNullOrWhiteSpace(listedMarket)
                    && !(MarketByMic.TryGetValue(listedMarket, out var market) && Markets.Contains(market)))
                    return false;
            }
            return true;
        }
    }
}
