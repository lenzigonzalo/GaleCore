using System.Text.RegularExpressions;
using DataFeed.Application.Data.News;
using DataFeed.Infrastructure.Providers.News;

namespace DataFeed.Application.App.News
{
    /// <summary>Qué señal puso a un ticker en el universo del usuario.</summary>
    public enum NewsSignalKind { Position, Shadow, Watchlist, Interests, Mentioned, Macro }

    /// <summary>Un ticker de interés con su peso y el motivo que se le muestra al trader.</summary>
    public sealed record NewsSignal(string Ticker, double Weight, string Reason, NewsSignalKind Kind);

    /// <summary>Una noticia del usuario: los campos del <see cref="NewsItem"/> más su puntaje, el motivo y el ticker que pegó.</summary>
    public sealed record RankedNewsItem(string Id, string Title, string? Summary, string Publisher, string Source, string Kind,
        DateTime PublishedAt, string Url, IReadOnlyList<string> Tickers, double Score, string Reason, string? MatchedTicker);

    /// <summary>
    /// La lógica de relevancia de las noticias por usuario (WS-0117, fase 2), sin red ni base: pesos de cada señal, unión del
    /// universo, tope de tickers, puntaje con decaimiento y extracción conservadora de tickers de un texto. Lo que lee las
    /// señales y arma el pedido está en <see cref="UserNewsService"/>.
    /// </summary>
    public static class NewsRelevance
    {
        public const double WeightPosition = 1.0;
        public const double WeightShadow = 0.85;
        public const double WeightWatchlist = 0.6;
        public const double WeightMacro = 0.5;
        public const double WeightInterests = 0.45;
        public const double WeightMentioned = 0.45;

        /// <summary>Lo que suma un 8-K de una posición real: es el tipo de noticia que más le importa a quien la tiene.</summary>
        public const double FilingBonus = 0.3;

        /// <summary>Cada cuántas horas el puntaje de una noticia se reduce a la mitad.</summary>
        public const double HalfLifeHours = 24;

        /// <summary>
        /// Lo que vale una noticia de relleno (opinión o listado): se baja a la mitad, no se borra. Yahoo trae mucha nota de
        /// «5 acciones para comprar» que pega con un ticker pero no informa; el trader la ve más abajo, si le interesa.
        /// </summary>
        public const double FillerFactor = 0.5;

        /// <summary>Medios de opinión y listados (se compara sin distinguir mayúsculas, por «contiene»). Ajustable.</summary>
        public static readonly string[] FillerPublishers =
        {
            "Motley Fool", "24/7 Wall St", "GuruFocus", "Zacks", "InvestorPlace", "Benzinga Insights", "Simply Wall St",
            "Seeking Alpha", "TipRanks", "Insider Monkey", "Yahoo Finance Video",
            // Trefis: análisis atemporal («Bought QQQ at the 2000 top…»); copaba el top del demo el 01/12.
            "Trefis",
        };

        /// <summary>Titulares de listado u opinión («3 stocks to buy», «better buy», «passive income»…). Ajustable.</summary>
        public static readonly Regex FillerTitle = new(
            // 01/12, con Finnhub real: se suman los listados sin «to buy» («3 Nasdaq Stocks That…») y la opinión de
            // titular («Here's Why», «No-Brainer», «Value Trap», «Can't Stop Buying», «Undervalued»).
            @"\b\d+\s+(?:\w+\s+){0,2}(?:stocks?|etfs?)\b|\bpassive income\b|\bbetter buy\b|\bmillionaire|\bshould you buy\b|\bcould make you\b|\bdividend stocks\b|\bbest\b.*\bto buy\b|\bis it time to buy\b|\bwarren buffett\b|\bhere'?s why\b|\bno-brainer\b|\bvalue trap\b|\bcan'?t stop buying\b|\bundervalued\b",
            RegexOptions.IgnoreCase | RegexOptions.Compiled);

        /// <summary>
        /// Un 8-K y la Fed nunca son relleno; el resto, si el medio o el titular lo delatan. Finnhub no se exime: con la
        /// clave real (01/12) la mayoría de lo suyo es Yahoo reempaquetado («publisher» = Yahoo), con el mismo relleno.
        /// </summary>
        public static bool IsFiller(NewsItem item)
        {
            if (item.Kind is "filing" or "fed")
                return false;
            return FillerPublishers.Any(p => item.Publisher.Contains(p, StringComparison.OrdinalIgnoreCase))
                || FillerTitle.IsMatch(item.Title);
        }

        public const string MacroReason = "Macro: mueve el mercado";

        /// <summary>Se piden siempre (con exposición): las noticias del mercado en general.</summary>
        public static readonly string[] RequestedMacro = { "SPY", "QQQ" };

        /// <summary>Los que, nombrados en una noticia, la vuelven macro.</summary>
        public static readonly string[] MacroTickers = { "SPY", "QQQ", "IWM", "DIA" };

        /// <param name="local">El ticker local si el de EE.UU. es su ADR (IOL): «Tenés YPFD (YPF)».</param>
        public static NewsSignal Position(string ticker, string? local = null)
            => new(ticker, WeightPosition, string.IsNullOrEmpty(local) || string.Equals(local, ticker, StringComparison.OrdinalIgnoreCase)
                ? $"Tenés {ticker}" : $"Tenés {local} ({ticker})", NewsSignalKind.Position);
        public static NewsSignal Shadow(string ticker, string strategy) => new(ticker, WeightShadow, $"{ticker}: tu estrategia {strategy}", NewsSignalKind.Shadow);
        public static NewsSignal Watchlist(string ticker) => new(ticker, WeightWatchlist, $"Seguís {ticker}", NewsSignalKind.Watchlist);
        public static NewsSignal Interest(string ticker) => new(ticker, WeightInterests, "Está en tus intereses", NewsSignalKind.Interests);
        public static NewsSignal Mentioned(string ticker) => new(ticker, WeightMentioned, "Lo hablaste en el chat", NewsSignalKind.Mentioned);
        public static NewsSignal Macro(string ticker) => new(ticker, WeightMacro, MacroReason, NewsSignalKind.Macro);

        /// <summary>Un ticker por señal: si aparece en varias, queda la de mayor peso (a igual peso, la primera que llegó).</summary>
        public static Dictionary<string, NewsSignal> Merge(IEnumerable<NewsSignal> signals)
        {
            var universe = new Dictionary<string, NewsSignal>(StringComparer.OrdinalIgnoreCase);
            foreach (var s in signals)
                if (!universe.TryGetValue(s.Ticker, out var current) || s.Weight > current.Weight)
                    universe[s.Ticker] = s with { Ticker = s.Ticker.ToUpperInvariant() };
            return universe;
        }

        /// <summary>
        /// El universo con lo macro: sólo si el usuario tiene algo expuesto al mercado, es decir una posición real o una
        /// estrategia SHADOW (la watchlist, los intereses y lo hablado en el chat no son exposición).
        /// SPY, QQQ, IWM y DIA entran con peso 0,5, y si ya son una posición o una estrategia gana el peso mayor.
        /// </summary>
        public static Dictionary<string, NewsSignal> WithMacro(IEnumerable<NewsSignal> signals)
        {
            var list = signals.ToList();
            if (list.Any(s => s.Kind is NewsSignalKind.Position or NewsSignalKind.Shadow))
                list.AddRange(MacroTickers.Select(Macro));
            return Merge(list);
        }

        /// <summary>
        /// Los tickers que se piden a las fuentes: SPY y QQQ siempre y, con el resto de los de peso mayor, hasta
        /// <see cref="NewsHandler.MaxTickers"/>. Lo que no entra se devuelve aparte para decirlo, no se pierde en silencio.
        /// </summary>
        public static (List<string> Requested, List<string> Truncated) PickTickers(IEnumerable<NewsSignal> signals)
        {
            var universe = Merge(signals);
            var rest = universe.Values
                .Where(s => !RequestedMacro.Contains(s.Ticker, StringComparer.OrdinalIgnoreCase))
                .OrderByDescending(s => s.Weight).ThenBy(s => s.Ticker, StringComparer.Ordinal)
                .Select(s => s.Ticker).ToList();
            var room = Math.Max(0, NewsHandler.MaxTickers - RequestedMacro.Length);
            var requested = rest.Take(room).Concat(RequestedMacro).ToList();
            return (requested, rest.Skip(room).ToList());
        }

        /// <summary><c>peso × 0,5^(horas / 24)</c>, más <see cref="FilingBonus"/> si es un 8-K de una posición real.</summary>
        public static double Score(double weight, DateTime publishedAt, DateTime now, bool filingOfPosition)
        {
            var hours = Math.Max(0, (now - publishedAt).TotalHours);
            return weight * Math.Pow(0.5, hours / HalfLifeHours) + (filingOfPosition ? FilingBonus : 0);
        }

        /// <summary>Cuántas noticias de un mismo ticker entran, a lo sumo, en las primeras del top; el resto va después.</summary>
        public const int MaxPerTicker = 3;

        /// <summary>
        /// Puntúa y ordena. De cada noticia se toma el ticker de mayor peso del universo; los comunicados de la Fed (kind
        /// <c>fed</c>) valen como macro. Lo que no pega con nada del universo no se devuelve.
        /// 01/12: los índices (<see cref="MacroTickers"/>) pesan como macro (tope <see cref="WeightMacro"/>) aunque sean una
        /// posición o una estrategia: con SPY en cartera casi toda nota de mercado general lo nombra y copaba el top. El
        /// motivo y el ticker siguen siendo los de la señal original. Además, a lo sumo <see cref="MaxPerTicker"/> por ticker
        /// van primero; las que sobran no se borran, completan el <paramref name="limit"/> al final, en su mismo orden.
        /// </summary>
        public static List<RankedNewsItem> Rank(IEnumerable<NewsItem> items, IReadOnlyDictionary<string, NewsSignal> universe, DateTime now, int limit)
        {
            static double Effective(NewsSignal s)
                => MacroTickers.Contains(s.Ticker, StringComparer.OrdinalIgnoreCase) ? Math.Min(s.Weight, WeightMacro) : s.Weight;

            var ranked = new List<RankedNewsItem>();
            foreach (var item in items)
            {
                var best = item.Tickers
                    .Select(t => universe.TryGetValue(t, out var s) ? s : null)
                    .Where(s => s != null)
                    .OrderByDescending(s => Effective(s!))
                    .FirstOrDefault();
                var bestWeight = best == null ? 0 : Effective(best);
                // La Fed mueve a todo el mercado: aunque no nombre ningún ticker, cuenta como macro (si el universo lo tiene).
                if (item.Kind == "fed" && universe.ContainsKey(MacroTickers[0]) && (best == null || WeightMacro > bestWeight))
                {
                    best = new NewsSignal("", WeightMacro, MacroReason, NewsSignalKind.Macro);
                    bestWeight = WeightMacro;
                }
                if (best == null)
                    continue;
                var filingOfPosition = item.Kind == "filing" && best.Kind == NewsSignalKind.Position;
                var score = Score(bestWeight, item.PublishedAt, now, filingOfPosition);
                score = Math.Round(IsFiller(item) ? score * FillerFactor : score, 4);
                ranked.Add(new RankedNewsItem(item.Id, item.Title, item.Summary, item.Publisher, item.Source, item.Kind, item.PublishedAt,
                    item.Url, item.Tickers, score, best.Reason, best.Ticker.Length == 0 ? null : best.Ticker));
            }
            var sorted = ranked.OrderByDescending(r => r.Score).ThenByDescending(r => r.PublishedAt).ToList();
            var counts = new Dictionary<string, int>(StringComparer.OrdinalIgnoreCase);
            var first = new List<RankedNewsItem>();
            var rest = new List<RankedNewsItem>();
            foreach (var r in sorted)
            {
                var key = r.MatchedTicker ?? "";
                counts[key] = counts.GetValueOrDefault(key) + 1;
                (counts[key] <= MaxPerTicker ? first : rest).Add(r);
            }
            return first.Concat(rest).Take(limit).ToList();
        }

        // ── tickers en texto libre ────────────────────────────────────────────────────────────────────────────

        /// <summary>
        /// ETF líquidos conocidos: valen como ticker aunque no estén en el mapa de la SEC (que lista empresas, no fondos) y
        /// aunque la SEC no responda. Corta a propósito: los que falten se agregan acá.
        /// </summary>
        public static readonly HashSet<string> KnownEtfs = new(StringComparer.Ordinal)
        {
            "SPY", "QQQ", "IWM", "DIA", "VOO", "VTI",                                                  // índices
            "XLK", "XLF", "XLE", "XLV", "XLY", "XLP", "XLI", "XLU", "XLB", "XLRE", "XLC", "SMH", "SOXX", // sectores
            "TLT", "IEF", "SHY", "BND", "AGG", "HYG", "LQD",                                           // bonos
            "GLD", "IAU", "SLV",                                                                       // oro y plata
            "EEM", "EFA", "EWZ", "ARGT", "FXI",                                                        // internacionales
            "VXX", "UVXY",                                                                             // volatilidad
            "USO", "UNG", "DBC",                                                                       // commodities
        };

        // Mayúsculas de 1 a 5 letras sueltas (con o sin $ delante): «NVDA», «$AAPL». No toma pedazos de palabras.
        private static readonly Regex Candidate = new(@"(?<![\p{L}\p{N}$])\$?(?<t>[A-Z]{1,5})(?![\p{L}\p{N}])", RegexOptions.Compiled);

        // Siglas que se escriben en mayúsculas y no son un ticker de una empresa. Es mejor perder uno que meter un falso positivo.
        private static readonly HashSet<string> NotTickers = new(StringComparer.Ordinal)
        {
            "ETF", "ETFS", "USA", "USD", "EEUU", "EUR", "ARS", "UK", "EU", "UE", "CEO", "CFO", "COO", "CTO", "IA", "AI", "ML",
            "PCS", "CCS", "DTE", "IV", "IVR", "GEX", "RPF", "OTM", "ITM", "ATM", "DTC", "ROI", "ROE", "EPS", "PE", "IPO", "SPAC",
            "FED", "FOMC", "CPI", "PCE", "GDP", "PIB", "NFP", "SEC", "IRS", "FDA", "FOMO", "IOL", "IBKR", "TT", "MEP", "CCL",
            "OK", "VS", "NO", "SI", "SHADOW", "LONG", "SHORT", "CALL", "PUT", "BUY", "SELL", "HOLD", "THE", "AND", "FOR", "YTD",
            "TODO", "NADA", "SOLO", "MUY", "PARA", "CON", "SIN", "LOS", "LAS", "UNA", "UNO", "QUE", "POR", "DEL", "TIPS", "NEWS",
        };

        /// <summary>
        /// Candidatos a ticker de un texto libre: mayúsculas de 2 a 5 letras (una sola sólo con <c>$</c> delante), sin la lista de
        /// siglas conocidas. Todavía no son tickers: falta validarlos (<see cref="ExtractTickers"/>).
        /// </summary>
        public static List<string> CandidateTickers(string? text)
        {
            var found = new List<string>();
            foreach (Match m in Candidate.Matches(text ?? ""))
            {
                var t = m.Groups["t"].Value;
                var dollar = m.Value.StartsWith('$');
                if ((t.Length < 2 && !dollar) || NotTickers.Contains(t) || found.Contains(t))
                    continue;
                found.Add(t);
            }
            return found;
        }

        /// <summary>Los candidatos que son un ETF conocido o que <paramref name="isKnown"/> reconoce (el mapa de tickers de la SEC). Sin validador sólo quedan los ETF.</summary>
        public static List<string> ExtractTickers(string? text, Func<string, bool>? isKnown)
            => CandidateTickers(text).Where(t => KnownEtfs.Contains(t) || (isKnown?.Invoke(t) ?? false)).ToList();
    }
}
