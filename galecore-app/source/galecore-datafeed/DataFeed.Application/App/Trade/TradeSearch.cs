using System.Globalization;

namespace DataFeed.Application.App.Trade;

/// <summary>
/// Todo lo que la búsqueda necesita saber, ya leído. <c>Book</c> y <c>Broker</c> null: no se pudo leer Paper, y entonces nada figura como operable. <c>Capital</c> null: sin sesión de una persona.
/// </summary>
public record SearchInput(IReadOnlyList<TradeChain> Chains, IReadOnlyList<TradeEvent> Events, IReadOnlyList<string> EventsMissing, DateTime Now)
{
    public CapitalView? Capital { get; init; }
    public BrokerBalances? Balances { get; init; }
    public PaperBook? Book { get; init; }
    public BrokerStatus? Broker { get; init; }
    public AccountCheck? Account { get; init; }
    public IReadOnlyList<string> Missing { get; init; } = Array.Empty<string>();
    /// <summary>Hasta qué día se pidió el calendario; null, cubre todo.</summary>
    public DateOnly? EventsTo { get; init; }
    public string Source { get; init; } = "tastytrade/dxlink";
}

/// <summary>
/// ¿Hay algo que justifique mirar, y qué opciones hay, incluida no operar? (WS-0157). Recorre la cadena vigente, dice por qué descarta y deja pocas que difieran de verdad.
/// Función pura: no lee, no guarda y no recomienda. Los importes salen de la valuación de la revisión (<see cref="PositionOutcomes"/>), no de una propia.
/// </summary>
public static class TradeSearch
{
    public const int MaxShown = 5;
    private static readonly string[] Up = { "alcista", "bajista", "rango", "movimiento", "volatilidad_sube", "volatilidad_baja", "valor_relativo", "cobertura", "" };
    private const string Rise = "sube", Fall = "baja", Same = "igual", VolUp = "vol_sube", VolDown = "vol_baja";
    private static readonly Dictionary<string, string> Reasons = new()
    {
        ["pop_baja"] = "POP inferior al mínimo elegido", ["sin_pop"] = "no se pudo estimar la POP al vencimiento",
        ["sin_precio"] = "a alguna pata le falta compra o venta", ["liquidez"] = "la horquilla se lleva más del 10 % de la pérdida máxima, o no hay compra para lo que se vende", ["excede_riesgo"] = "un contrato pierde más que el límite",
        ["sin_ganancia"] = "aun en su mejor precio no paga las comisiones y la horquilla", ["costo"] = "entrar y salir cuesta igual o más que el objetivo de tu plan", ["stop_al_nacer"] = "la horquilla ya supera el stop de tu plan",
        ["evento"] = "atraviesa un evento con fecha, y pediste evitarlos", ["sin_curva"] = "usa opciones dentro del dinero o fuera de la curva: ahí la diferencia puede ser el ejercicio anticipado, no el precio", ["valor"] = "lo que se aparta de la curva no paga ejecutarla", ["sin_volatilidad"] = "algún precio no corresponde a ninguna volatilidad", ["no_gana_en_su_caso"] = "pierde aun en el caso que buscás",
        ["dominada"] = "una de las que se muestran da igual o más en todos los criterios sin arriesgar más", ["parecida"] = "da casi lo mismo que una que se muestra", ["intermedia"] = "no es la mejor en ningún criterio",
    };

    /// <summary>Un criterio visible: con qué caso se mide y cómo se lee.</summary>
    private sealed record Criterion(string Text, Func<double[], double> Of);

    public static string? Problem(SearchRequest q, DateOnly today)
    {
        if (!Up.Contains(q.Intent)) return "Esa intención no existe.";
        if (q.ExitOn != null && (ReviewPricing.Day(q.ExitOn) is not DateOnly d || d <= today)) return "La salida va como AAAA-MM-DD y es posterior a hoy.";
        if (q.MovePct is double m && !(m is > 0 and <= 25)) return "El movimiento va entre 0 y 25 %.";
        if (q.MinPopPct is double pop && (!double.IsFinite(pop) || pop < 0 || pop > 100)) return "La POP mínima va de 0 a 100 %.";
        if (q.MaxLossUsd is double u && !(u > 0 && double.IsFinite(u))) return "La pérdida máxima tiene que ser mayor que cero.";
        if (q.Expirations is { } e && (e.Count > TradeSearchService.MaxExpirations || e.Any(x => ReviewPricing.Day(x) == null))) return $"Hasta {TradeSearchService.MaxExpirations} vencimientos, como AAAA-MM-DD.";
        if (q.Legs is { } l && (l.Count is < 1 or > 4 || l.Any(x => x == null || x.Side is not ("BUY" or "SELL") || x.Type is not ("PUT" or "CALL") || x.Strike is not > 0 || ReviewPricing.Day(x.Expiration) == null || x.Quantity != 1 || x.Multiplier != 100)
            || l.Select(x => (x.Type, x.Strike, x.Expiration)).Distinct().Count() != l.Count)) return "La estructura propia va por un contrato: de 1 a 4 opciones distintas, con tipo, strike y vencimiento.";
        if ((q.Expirations ?? new()).Concat(q.Legs?.Select(x => x.Expiration!) ?? Array.Empty<string>()).Distinct().Count() > TradeSearchService.MaxExpirations) return $"Hasta {TradeSearchService.MaxExpirations} vencimientos, contando los de tu estructura.";
        if (q.MaxContracts is < 1 or > 50) return "Los contratos van de 1 a 50.";
        return q.Gestion?.Problem;
    }

    /// <param name="ct">Corta la cuenta si quien la pidió ya se fue.</param>
    public static SearchView Build(SearchRequest q, SearchInput x, string? id = null, CancellationToken ct = default)
    {
        var chains = x.Chains.Where(c => c.AsOf != null && c.Rows.Count > 0).OrderBy(c => c.Expiry.Label, StringComparer.Ordinal).ToList(); var missing = x.Missing.ToList(); id ??= Guid.NewGuid().ToString("N");
        var pass = new SearchNothing("pasar", "Quedarse en efectivo: 0 USD en todos los casos, sin contar interés.", 0, null, null);
        SearchView None(string why, string? extra = null)
        {
            missing.Add(why); if (extra != null) missing.Add(extra);
            return new()
            {
                Id = id, Request = q, GeneratedAt = x.Now, Summary = "No se pudo buscar: " + why, Pass = pass, Wait = new("esperar", "Volver a buscar cuando haya datos.", 0, "Vuelven los precios de la cadena.", NextSession(x.Now)), Missing = missing.Distinct().ToList(),
                Trace = new(id, q.Intent, q.ExitOn, null, "sin_datos", new(), 0, new(), new()),
            };
        }
        if (q.Underlying != TradeUniverse.Spy) return None($"de {q.Underlying} no hay cadena, eventos ni curva verificados: hoy sólo SPY.");
        if (chains.Count == 0) return None("no hay ninguna cadena con precios.");
        if (chains[0].SpotIsClose) return None("SPY no cotiza: sólo hay un cierre anterior, y no sirve para valuar opciones.");
        return new Run(q, x, chains, missing, id, pass, ct).View() ?? None("no hay con qué comparar: falta el movimiento que descuenta la cadena, o ya pasó la salida de todos los vencimientos.", "Podés indicar el movimiento a mano.");
    }

    private static string NextSession(DateTime now) => TradeMarket.TodayNy(TradeMarket.NextOpen(now) ?? now.AddDays(1)).ToString("yyyy-MM-dd", CultureInfo.InvariantCulture);

    /// <summary>Una búsqueda: no comparte nada con otra.</summary>
    private sealed class Run(SearchRequest q, SearchInput x, List<TradeChain> chains, List<string> missing, string id, SearchNothing pass, CancellationToken ct)
    {
        private readonly Dictionary<string, TradeChain> _by = chains.ToDictionary(c => c.Expiry.Label);
        private readonly Dictionary<string, MarketImpliedView> _implied = chains.ToDictionary(c => c.Expiry.Label, c => MarketImplied.From(c, Array.Empty<double>()));
        private readonly Dictionary<string, ReviewSmile> _smiles = new();
        private readonly Dictionary<ReviewLeg, ReviewQuote?> _quotes = new();
        private readonly Dictionary<string, (int Count, double Near, string? Example)> _out = new();
        private readonly DateTime _at = chains.Min(c => c.AsOf!.Value); private readonly double _spot = chains[0].Spot;
        private readonly Dictionary<ReviewLeg, (double[]? Net, double? Gap)> _legs = new();
        private SearchCase[] _cases = Array.Empty<SearchCase>(); private DateTime _compare; private double _budget; private string _budgetName = "";
        private Dictionary<string, (ReviewRules Rules, ReviewDates Dates)> _plan = new(); private HashSet<string> _eventful = new();

        public SearchView? View()
        {
            foreach (var (e, v) in _implied)
            {
                if (ReviewSmile.From(v) is { } s) _smiles[e] = s;
                if (v.Quality != MarketImplied.Ok) missing.Add($"Curva del {e}{(v.Curve == null ? "" : ", con reservas")}: {string.Join("; ", v.Reasons)}.");
            }
            foreach (var c in chains)
            {
                var rules = q.Gestion?.Rules(c.Expiry.Dte) ?? ReviewRules.None; var dates = PositionReview.Dates(Blank(rules, c.Expiry.Label), _at);
                if (q.ExitOn != null && string.CompareOrdinal(c.Expiry.Label, q.ExitOn) < 0) { missing.Add($"El vencimiento {c.Expiry.Label} es anterior a tu salida: no se miró como primera pata."); continue; }
                if (dates.Overdue || PositionReview.Horizon(dates, _at) <= _at) { missing.Add($"El vencimiento {c.Expiry.Label} ya pasó el límite de tu plan ({dates.Planned}): no se miró."); continue; }
                _plan[c.Expiry.Label] = (rules, dates);
                if (PositionReview.Events(Blank(rules, c.Expiry.Label), dates, x.Events, x.EventsMissing, _at).Crossed.Count > 0) _eventful.Add(c.Expiry.Label);
            }
            if (_plan.Count == 0) return null;
            if (x.EventsTo is DateOnly known && _plan.Values.Any(p => ReviewPricing.Day(p.Dates.PlannedSession) > known)) missing.Add($"Eventos: el calendario llega al {known:dd/MM/yyyy} y hay salidas posteriores.");
            _compare = _plan.Values.Min(p => PositionReview.Horizon(p.Dates, _at)); string on = TradeMarket.TodayNy(_compare).ToString("yyyy-MM-dd", CultureInfo.InvariantCulture);
            var (move, source) = Move(); if (move is not double m) return null;
            _cases = new[]
            {
                new SearchCase(Rise, $"SPY sube {m:0.0} %, a {_spot * (1 + m / 100):0}", m, 0), new SearchCase(Fall, $"SPY baja {m:0.0} %, a {_spot * (1 - m / 100):0}", -m, 0), new SearchCase(Same, "SPY y volatilidad como hoy", 0, 0),
                new SearchCase(VolUp, "SPY igual y volatilidad +5 puntos", 0, 5), new SearchCase(VolDown, "SPY igual y volatilidad −3 puntos", 0, -3),
            };
            var limits = Limits(1); var tight = limits.MinBy(l => l.ResidualUsd)!; (_budget, _budgetName) = (tight.ResidualUsd, tight.Name);

            var boards = chains.Select(c => (c, d: Deviation(c))).Where(b => b.d > 0).Select(b => new SearchBuild.Board(b.c, b.d)).ToList(); int looked = 0; var pool = new List<SearchCandidate>();
            foreach (var c in SearchBuild.All(q.Intent, boards, _spot).Where(c => _plan.ContainsKey(c.First))) { if (looked++ % 1024 == 0) ct.ThrowIfCancellationRequested(); if (Cheap(c) is { } why) Drop(why, c, why is "sin_precio" ? 0 : c.Loss ?? c.RoundTrip); else pool.Add(c); }
            var criteria = Criteria(q.Intent, m); var shown = Pick(Value(pool), criteria);
            var alternatives = shown.Select((s, i) => Finish(s.C, s.Stands, $"{i + 1}")).ToList(); var proposal = q.Legs == null ? null : Propose();
            var all = alternatives.Append(proposal?.Seen).OfType<SearchAlternative>().ToList();
            // Sin ninguna para mostrar, la vigencia la dicen las puntas que se miraron para descartarlas.
            var read = chains.SelectMany(c => c.Rows).Where(r => r.Quoted).ToList(); bool old = all.Count == 0 && read.Count(r => !PaperLimits.Fresh(r.QuotedAt, _at)) * 2 > read.Count;
            if (old) missing.Add("La mayoría de las puntas leídas no son vigentes: lo que se descartó puede cambiar con precios de ahora.");
            bool open = TradeMarket.Phase(_at) == "abierto", current = open && !old && all.All(a => a.Quality == "ok"); DateTime? oldest = (_quotes.Count > 0 ? _quotes.Values.Select(v => v?.QuotedAt) : read.Select(r => r.QuotedAt)).Where(t => t != null).Min();
            string quality = !open || !current ? "con_reservas" : missing.Count > 0 || x.EventsMissing.Count > 0 || chains.Any(c => _implied[c.Expiry.Label].Quality != MarketImplied.Ok) ? "parcial" : "completa";
            var discards = _out.OrderByDescending(d => d.Value.Count).Select(d => new SearchDiscard(d.Key, Reasons[d.Key], d.Value.Count, d.Value.Example)).ToList();
            string count = looked.ToString("N0", CultureInfo.InvariantCulture).Replace(',', '.');
            string summary = alternatives.Count == 0 ? $"Se miraron {count} combinaciones y ninguna pasa. Lo que más las frena: {string.Join("; ", discards.Take(2).Select(d => d.Text))}." : $"Se miraron {count} combinaciones; quedan {alternatives.Count} que se distinguen entre sí. No operar es otra opción.";
            return new()
            {
                Id = id, Request = q, Quality = quality, GeneratedAt = x.Now, DataAt = _at, OldestQuoteAt = oldest, Source = x.Source, Spot = Math.Round(_spot, 2), Summary = summary, CompareOn = on, MoveSource = source, Cases = _cases.ToList(),
                Criteria = criteria.Select(c => c.Text).Append("lo que cuesta ejecutarla").ToList(), BudgetUsd = _budget, BudgetName = _budgetName, Expirations = _plan.Keys.ToList(), Looked = looked, Discards = discards, Alternatives = alternatives, Proposal = proposal,
                Wait = Wait(on, m, open, discards), Pass = pass, Assumptions = Notes(on, open), Missing = missing.Concat(x.EventsMissing).Distinct().ToList(),
                Trace = new(id, q.Intent, q.ExitOn, _at, quality, _plan.Keys.ToList(), looked, discards.ToDictionary(d => d.Reason, d => d.Count), alternatives.Select(a => $"{a.Contracts}× {Say(a.Structure, a.Legs)}").ToList()),
            };
        }

        private static string Say(string structure, IEnumerable<ReviewLeg> legs) => $"{structure} {string.Join(" / ", legs.Select(l => $"{(l.Side == "BUY" ? "+" : "−")}{l.Strike:0.##}{(l.Type == "PUT" ? "P" : "C")}"))} {string.Join(" y ", legs.Select(l => l.Expiration).Distinct())}";

        private ReviewPosition Blank(ReviewRules rules, string expiration) => new() { Legs = new[] { new ReviewLeg("BUY", 1, 100, "CALL", _spot, expiration) }, Entry = new(x.Now, null, null, false), ChosenExit = q.ExitOn, Rules = rules };

        /// <summary>Un desvío hasta el vencimiento, en USD, según la cadena; sin curva, la volatilidad del strike central.</summary>
        private double Deviation(TradeChain c)
        {
            double days = (ReviewPricing.CloseOf(ReviewPricing.Day(c.Expiry.Label)!.Value) - _at).TotalDays;
            return (_implied[c.Expiry.Label].Dispersion?.CentralIvPct ?? c.Expiry.AtmIv) is double iv ? _spot * iv / 100 * Math.Sqrt(Math.Max(0, days) / 365) : 0;
        }

        private (double? Pct, string? Source) Move()
        {
            if (q.MovePct is double own) return (own, "lo elegiste vos");
            foreach (var c in chains.Where(c => ReviewPricing.CloseOf(ReviewPricing.Day(c.Expiry.Label)!.Value) >= _compare))
                if (_implied[c.Expiry.Label].Dispersion is { } d)
                    return (Math.Max(0.5, Math.Round(d.CentralIvPct * Math.Sqrt((_compare - _at).TotalDays / 365), 1)), $"un desvío hasta esa fecha con la volatilidad central que descuenta el vencimiento {c.Expiry.Label} ({d.CentralIvPct:0.0} %), repartida por días corridos; es un tamaño para comparar, no un pronóstico");
            return (null, null);
        }

        private List<SizeLimit> Limits(double loss)
        {
            var s = TradeCapital.Size(loss, x.Capital?.Mandate ?? new(), x.Capital?.Base.OpenRiskUsd ?? 0, x.Capital is { Mandate.Example: false } c ? c.EquityUsd : null, null, x.Balances).Limits;
            return q.MaxLossUsd is double own ? s.Append(new SizeLimit("Tu tope para esta búsqueda", own, 0, (int)Math.Floor(own / loss + 1e-9), "pedido")).ToList() : s;
        }

        private void Drop(string why, SearchCandidate c, double near = 0)
        {
            var had = _out.GetValueOrDefault(why, (0, double.MaxValue, null)); _out[why] = near < had.Item2 ? (had.Item1 + 1, near, Example(why, c)) : (had.Item1 + 1, had.Item2, had.Item3);
        }

        private string Example(string why, SearchCandidate c) => why switch
        {
            "excede_riesgo" => $"{c.Name}: {c.AtStake:0.0} USD contra {_budget:0} ({_budgetName.ToLowerInvariant()})", "costo" or "stop_al_nacer" or "sin_ganancia" or "liquidez" => $"{c.Name}: ejecutarla cuesta {c.RoundTrip:0} USD por contrato",
            "valor" => $"{c.Name}: se aparta {c.Gap:0.0} USD y ejecutarla cuesta {c.RoundTrip:0}", _ => c.Name,
        };

        /// <summary>Lo que se puede descartar sin valuar, en el orden en que importa: precio, liquidez, riesgo, costo.</summary>
        private string? Cheap(SearchCandidate c)
        {
            for (int i = 0; i < c.Rows.Length; i++) if (c.Rows[i] is not { Quoted: true }) return "sin_precio";
            for (int i = 0; i < c.Rows.Length; i++) if (c.Legs[i].Side == "SELL" ? !(c.Rows[i]!.Bid > 0) || c.Rows[i]!.BidSize == 0 : c.Rows[i]!.AskSize == 0) return "liquidez";
            c.Price();
            double loss = c.AtStake;
            if (!(loss > 0) || loss > _budget) return loss > 0 ? "excede_riesgo" : "sin_precio";   // sin nada que perder, las puntas no son de verdad
            if ((c.Mid - c.Natural) * 100 > (loss - 2 * c.Fees) * PaperLimits.MaxSlippageShare) return "liquidez";
            // La ganancia ya descuenta la horquilla y la comisión de entrar: faltan las de salir.
            if (c.Gain is double g && g - c.Fees - (c.Mid - c.Natural) * 100 <= 0) return "sin_ganancia";
            double premium = Math.Abs(c.Natural) * 100;
            if (q.Gestion?.TargetPct is double t && c.RoundTrip >= premium * t / 100) return "costo";
            if (q.Gestion?.StopPct is double s && (c.Mid - c.Natural) * 200 >= premium * s / 100) return "stop_al_nacer";
            if (q.AvoidEvents && _eventful.Contains(c.First)) return "evento";
            c.Contracts = c.Loss == null ? 1 : Whole(loss);
            return null;
        }

        /// <summary>Contratos enteros que entran en el límite, hasta el tope del pedido.</summary>
        private int Whole(double loss) => Math.Clamp((int)Math.Floor(_budget / loss + 1e-9), 1, q.MaxContracts);

        private ReviewQuote? Quote(ReviewLeg l)
        {
            var key = l with { Side = "", Quantity = 1 }; if (!_quotes.TryGetValue(key, out var known)) _quotes[key] = known = PositionReviewAdapter.Quote(l, _by[l.Expiration!]);
            return known;
        }
        private ReviewSnapshot Photo(IReadOnlyList<ReviewLeg> legs) => new(_at, _spot, legs.Select(Quote).ToList(), x.Source, TradeMarket.Phase(_at) == "abierto");
        private ReviewPosition Position(SearchCandidate c)
        {
            double fee = Math.Round(c.Fees * c.Contracts, 2);
            return new() { World = "analisis", Legs = c.Legs.Select(l => l with { Quantity = c.Contracts }).ToList(), Entry = new(_at, Math.Round(c.Natural * 100 * c.Contracts, 2), fee, false), AssumedExitFeeUsd = fee, ChosenExit = q.ExitOn, Rules = _plan[c.First].Rules };
        }

        /// <summary>Los casos, con la misma cuenta que muestra la revisión de una posición. False: algún precio no se puede leer.</summary>
        private bool Net(SearchCandidate c)
        {
            var p = Position(c); var photo = Photo(p.Legs); if (ReviewPricing.Read(p.Legs, photo, new()) is not { } s) return false;
            var m = new PositionOutcomes.Model(p, photo, s, _smiles); c.Net = _cases.Select(k => m.Gross(_spot * (1 + k.MovePct / 100), _compare, k.VolPoints / 100, PositionOutcomes.Strike) - m.Fees).ToArray();
            if (q.Intent == "valor_relativo") c.Gap = Gap(p.Legs, s);
            return true;
        }

        /// <summary>A favor (+): cuánto más vale la estructura con la curva de cada vencimiento que a su precio medio.</summary>
        private double? Gap(IReadOnlyList<ReviewLeg> legs, ReviewState s)
        {
            double sum = 0;
            foreach (var l in legs)
            {
                if (_implied[l.Expiration!].Curve is not { } v || l.Strike < v.Lowest || l.Strike > v.Highest || (l.Type == "PUT" ? l.Strike > v.Forward : l.Strike < v.Forward)) return null;
                double t = ReviewPricing.Years(l, s.At), iv = Math.Sqrt(v.W(Math.Log(l.Strike!.Value / v.Forward)) / t);
                sum += l.Units * (ReviewPricing.Unit(l, s.Spot, s.At, iv, Math.Log(v.Forward / s.Spot) / t) - Quote(l)!.Mid!.Value);
            }
            return sum;
        }

        /// <summary>
        /// Los mismos casos, sumando pata por pata cuentas ya hechas: valuar de nuevo cada combinación tardaba más de diez segundos. Sirve para elegir; lo que queda se vuelve a valuar
        /// entero con <see cref="Net"/>, que reparte la financiación entre las patas como la revisión, y eso es lo que se publica.
        /// </summary>
        private bool Screen(SearchCandidate c)
        {
            var net = new double[_cases.Length]; double gap = 0; bool relative = q.Intent == "valor_relativo", curve = true;
            foreach (var l in c.Legs)
            {
                if (!_legs.TryGetValue(l, out var known)) _legs[l] = known = Leg(l, relative); if (known.Net is not { } v) return false;
                for (int i = 0; i < net.Length; i++) net[i] += v[i];
                if (known.Gap is double g) gap += g; else curve = false;
            }
            for (int i = 0; i < net.Length; i++) net[i] = (net[i] + c.Natural * 100 - 2 * c.Fees) * c.Contracts;
            (c.Net, c.Gap) = (net, relative && curve ? gap * c.Contracts : null);
            return true;
        }

        private (double[]? Net, double? Gap) Leg(ReviewLeg l, bool relative)
        {
            var legs = new[] { l }; var photo = Photo(legs); if (ReviewPricing.Read(legs, photo, new()) is not { } s) return (null, null);
            var m = new PositionOutcomes.Model(new() { Legs = legs, Entry = new(_at, 0, 0, false) }, photo, s, _smiles);
            return (_cases.Select(k => m.Gross(_spot * (1 + k.MovePct / 100), _compare, k.VolPoints / 100, PositionOutcomes.Strike)).ToArray(), relative ? Gap(legs, s) : null);
        }

        private double? Pop(SearchCandidate c, List<ProfitBand>? bands = null)
        {
            if (!c.OneExpiration) return null;
            var expiry = _by[c.First].Expiry;
            var iv = expiry.AtmIv ?? _implied[c.First].Dispersion?.CentralIvPct;
            return SearchPop.Calculate(c.Legs, Math.Round(c.Natural * 100 * c.Contracts, 2),
                Math.Round(c.Fees * c.Contracts, 2), _spot, iv, expiry.Dte, bands, c.Contracts);
        }

        private List<SearchCandidate> Value(List<SearchCandidate> pool)
        {
            var kept = new List<SearchCandidate>();
            foreach (var (c, i) in pool.Select((c, i) => (c, i)))
            {
                if (i % 1024 == 0) ct.ThrowIfCancellationRequested();
                if (!Screen(c)) { Drop("sin_volatilidad", c); continue; }
                if (q.MinPopPct is > 0)
                {
                    var pop = Pop(c);
                    if (pop == null) { Drop("sin_pop", c); continue; }
                    if (pop < q.MinPopPct) { Drop("pop_baja", c); continue; }
                }
                if (q.Intent == "valor_relativo") { if (c.Gap is not double g) Drop("sin_curva", c); else if (g > c.RoundTrip * c.Contracts) kept.Add(c); else Drop("valor", c, c.RoundTrip * c.Contracts - g); }
                else if (Favour(c) > 0) kept.Add(c); else Drop("no_gana_en_su_caso", c, -Favour(c));
            }
            return kept;
        }

        /// <summary>El resultado en el caso que se busca; sin intención, en el que mejor le va.</summary>
        private double Favour(SearchCandidate c) => q.Intent switch
        {
            "alcista" => c.Net[0], "bajista" or "cobertura" => c.Net[1], "rango" => c.Net[2], "movimiento" => Math.Min(c.Net[0], c.Net[1]), "volatilidad_sube" => c.Net[3], "volatilidad_baja" => c.Net[4], _ => c.Net.Max(),
        };

        private static List<Criterion> Criteria(string intent, double m)
        {
            Criterion up = new($"si SPY sube {m:0.0} %", n => n[0]), down = new($"si SPY baja {m:0.0} %", n => n[1]), same = new("si nada cambia", n => n[2]), high = new("si la volatilidad sube 5 puntos", n => n[3]), low = new("si la volatilidad baja 3 puntos", n => n[4]),
                either = new($"en el peor de los dos movimientos de {m:0.0} %", n => Math.Min(n[0], n[1]));
            return intent switch
            {
                "alcista" => new() { up, same, down }, "bajista" or "cobertura" => new() { down, same, up }, "rango" => new() { same, either, high }, "movimiento" => new() { either, same, low },
                "volatilidad_sube" => new() { high, same, low }, "volatilidad_baja" => new() { low, same, high }, "valor_relativo" => new() { same, either }, _ => new() { up, down, same, high, low },
            };
        }

        /// <summary>
        /// La mejor en cada criterio, la mejor que Paper admite por plazo, forma y stop, la más barata de ejecutar y, si sobra lugar, la mejor de cada forma que no apareció. Empates: la que
        /// suma más en todos los criterios. Las que otra mostrada iguala o supera en todo sin arriesgar más se descartan.
        /// </summary>
        private List<(SearchCandidate C, List<string> Stands)> Pick(List<SearchCandidate> all, List<Criterion> criteria)
        {
            var shown = new List<(SearchCandidate C, List<string> Stands)>(); double unit = Math.Max(1, _budget / 100);
            // Diferencias de menos del 1 % del límite no distinguen dos alternativas.
            double[] Marks(SearchCandidate c) => criteria.Select(k => Math.Round(k.Of(c.Net) / unit)).Append(-Math.Round((c.Loss * c.Contracts ?? c.AtStake - 2 * c.Fees) / unit)).ToArray();
            var pool = all.Select(c => (C: c, M: Marks(c), Cost: c.RoundTrip * c.Contracts)).Select(x => (x.C, x.M, x.Cost, Sum: x.M.Sum())).OrderByDescending(x => x.Sum).ThenBy(x => x.Cost).ThenBy(x => x.C.Name, StringComparer.Ordinal).ToList();
            bool Beaten(SearchCandidate c, double[] m) => shown.Any(s => (s.C.Loss == null) == (c.Loss == null) && s.C != c && Marks(s.C) is var o && o.Zip(m).All(p => p.First >= p.Second));
            bool Alike(SearchCandidate a, SearchCandidate b) => a.Structure == b.Structure && a.First == b.First && a.Net.Zip(b.Net).All(p => Math.Abs(p.First - p.Second) <= 0.1 * _budget);
            // Lo que se muestra se valúa entero; si así ya no cumple, sale y sigue la próxima.
            void Add(Func<SearchCandidate, bool> among, Func<(SearchCandidate C, double[] M, double Cost, double Sum), double> by, Func<SearchCandidate, string> why)
            {
                while (true)
                {
                    int at = -1; for (int i = 0; i < pool.Count; i++) if (among(pool[i].C) && (at < 0 || by(pool[i]) > by(pool[at]))) at = i;
                    if (at < 0) return; var c = pool[at].C;
                    if (shown.FirstOrDefault(s => s.C == c).Stands is { } had) { had.Add(why(c)); return; }
                    if (shown.Count >= MaxShown || shown.Any(s => Alike(s.C, c))) return;
                    if (!Net(c)) Drop("sin_volatilidad", c); else if (q.Intent != "valor_relativo" && Favour(c) <= 0) Drop("no_gana_en_su_caso", c); else { shown.Add((c, new() { why(c) })); return; }
                    pool.RemoveAt(at);
                }
            }
            string Best(Criterion k, SearchCandidate c) => k.Of(c.Net) >= 0 ? $"la que más gana {k.Text}" : $"la que menos pierde {k.Text}";
            foreach (var (k, i) in criteria.Select((k, i) => (k, i)).ToList())
            {
                Add(_ => true, x => x.M[i], c => Best(k, c));
                if (i == 0 && !shown.Any(s => Sendable(s.C))) Add(Sendable, x => x.M[0], c => Best(k, c) + ", entre las que Paper admite por plazo, forma y stop");
            }
            var free = pool.Where(x => !Beaten(x.C, x.M)).Select(x => x.C).ToHashSet();
            Add(free.Contains, x => -x.Cost, _ => "la más barata de ejecutar");
            foreach (var form in SearchBuild.Shapes[q.Intent]) if (shown.All(s => s.C.Structure != form)) Add(c => c.Structure == form && free.Contains(c), x => x.M[0], _ => $"la mejor de su forma {criteria[0].Text}");
            var visible = shown.Select(s => s.C).ToHashSet();
            foreach (var x in pool.Where(x => !visible.Contains(x.C))) Drop(Beaten(x.C, x.M) ? "dominada" : shown.Any(s => Alike(s.C, x.C)) ? "parecida" : "intermedia", x.C);
            return shown;
        }

        /// <summary>Lo que Paper exige de la estructura, sin mirar si hoy hay lugar para otra operación.</summary>
        private bool Sendable(SearchCandidate c) => c.OneExpiration && c.Legs.Length is 2 or 4 && c.Legs.Count(l => l.Side == "SELL") * 2 == c.Legs.Length && _by[c.First].Expiry.Dte is >= PaperLimits.MinDte and <= PaperLimits.MaxDte && c.Loss is double loss && PaperCosts.StopProtects(c.Natural, loss - 2 * c.Fees);

        internal static string? Short(string stand) => stand.StartsWith("la mejor de su forma") ? null : stand.StartsWith("la más barata") ? "Más barata" : stand.Contains("en el peor de los dos") ? stand.StartsWith("la que menos") ? "Menor pérdida" : "Mejor si se mueve"
            : stand.Contains("si nada cambia") ? "Mejor sin cambios" : stand.Contains("SPY sube") ? "Mejor si sube" : stand.Contains("SPY baja") ? "Mejor si baja" : stand.Contains("volatilidad sube") ? "Mejor con más vol." : stand.Contains("volatilidad baja") ? "Mejor con menos vol." : null;

        // ── Una alternativa entera ──

        private SearchAlternative Finish(SearchCandidate c, List<string> stands, string key)
        {
            var bands = new List<ProfitBand>(); var pop = Pop(c, bands);
            var p = Position(c); var photo = Photo(p.Legs); var dates = _plan[c.First].Dates with { LastExpiration = c.Legs.Max(l => l.Expiration) }; var s = ReviewPricing.Read(p.Legs, photo, new()); int n = c.Contracts;
            var o = PositionOutcomes.Build(p, photo, dates, _at, _smiles); var worst = o.Gaps.MinBy(g => g.NetUsd); double trip = Math.Round(c.RoundTrip * n, 2); var view = Structure(c);
            var sold = p.Legs.Where(l => l.Side == "SELL").ToList(); double notional = (sold.Count > 0 ? sold : p.Legs.ToList()).GroupBy(l => l.Type).Max(g => g.Sum(l => l.Quantity * l.Multiplier * l.Strike!.Value));
            double? loss = c.Loss is double u && double.IsFinite(u) ? Math.Round(u * n, 2) : null, equity = x.Capital is { Mandate.Example: false } cap ? cap.EquityUsd : null; double? stress = worst == null ? null : Math.Min(worst.NetUsd, worst.WideNetUsd);
            string? open = loss != null ? null : c.Loss != null ? "vende un call sin una compra que venza igual o después: puede perder sin tope" : $"hay dos vencimientos: el contrato no fija la pérdida; se pueden perder {c.AtStake * n:0} USD y lo que cueste la horquilla al salir";
            double? Pct(double? v) => v is double a && equity is > 0 ? Math.Round(Math.Abs(Math.Min(0, a)) / equity.Value * 100, 2) : null;
            return new()
            {
                Id = key, Structure = c.Structure, Stands = stands, Best = Short(stands.FirstOrDefault() ?? ""), Contracts = n, Legs = p.Legs.ToList(), CashUsd = p.Entry.CashUsd!.Value,
                NetEntryUsd = p.Entry.CashUsd.Value, EstimatedMarginUsd = Power(c, loss).Usd,
                PopPct = pop, ProfitBands = bands,
                MaxGainUsd = c.Gain is double g && double.IsFinite(g) ? Math.Round(g * n, 2) : null,
                MaxGainNote = c.Gain == null ? "depende de cuánto valga la pata que sigue viva" : double.IsFinite(c.Gain.Value) ? "si vence en su mejor precio" : "sin tope si SPY sube", Breakevens = view?.Breakevens ?? new(), RoundTripUsd = trip,
                RoundTripPctOfTarget = o.Target is { GrossUsd: > 0 } t ? Math.Round(trip / t.GrossUsd * 100) : null, Target = o.Target, Stop = o.Stop, Dates = dates, Events = PositionReview.Events(p, dates, x.Events, x.EventsMissing, _at),
                Cases = Results(c.Net), TimeExitUnchangedUsd = o.TimeExitUnchangedUsd, CurveGapUsd = c.Gap is double gap ? Math.Round(gap, 2) : null, Greeks = s == null ? null : ReviewPricing.Greeks(p.Legs, s), Quality = o.Quality, Size = Size(c, view, photo), Variants = Variants(c),
                Risk = new(loss, open, Power(c, loss), Math.Round(notional, 0),
                    worst == null ? null : new(worst.NetUsd, worst.WideNetUsd, worst.MovePct, worst.VolShift), equity, equity == null ? "sin un capital confirmado no hay porcentajes" : "patrimonio del mandato", Pct(-loss), Pct(stress)),
            };
        }

        private List<SearchCaseResult> Results(double[] net) => net.Select((v, i) => new SearchCaseResult(_cases[i].Id, Math.Round(v) + 0.0)).ToList();

        private static SearchPower Power(SearchCandidate c, double? loss) => loss is not double l ? new("sin_dato", null, c.Loss != null ? "sin un riesgo acotado depende de la cuenta: lo informa el bróker" : "con dos vencimientos depende de la cuenta: lo informa el bróker")
            : new("estimado", Math.Round(l - 2 * c.Fees * c.Contracts, 2), "riesgo definido: lo que puede perder antes de comisiones; el que vale es el del bróker al recibir la orden");

        private StructureView? Structure(SearchCandidate c)
        {
            if (!c.OneExpiration) return null;
            var chain = _by[c.First]; var v = TradeStructures.Evaluate(c.Structure, chain.Expiry.Label, chain.Expiry.Dte, _spot, chain.Rows, c.Legs.Select(l => new StructureLeg(l.Side, l.Type == "PUT" ? "P" : "C", l.Strike!.Value)).ToList());
            return v.Problem == null ? v : null;
        }

        private SearchSize Size(SearchCandidate c, StructureView? view, ReviewSnapshot photo)
        {
            var why = new List<string>(); double? loss = c.Loss is double u && double.IsFinite(u) ? u : null; var size = TradeCapital.Size(loss ?? 0, x.Capital?.Mandate ?? new(), x.Capital?.Base.OpenRiskUsd ?? 0, null, null, x.Balances);
            var limits = loss is double l ? Limits(l) : new(); var tight = limits.MinBy(k => k.Contracts); int by = tight?.Contracts ?? 0;
            if (view == null) why.Add(c.OneExpiration ? "No se pudo armar como orden." : "Paper opera un solo vencimiento: ésta es sólo para analizar.");
            else why.AddRange(PaperEntry.Blocks(view, _by[c.First], photo, new(x.Capital, x.Balances, x.Book, x.Broker, x.Account, new()), x.Now));
            if (c.Loss is double.PositiveInfinity) why.Insert(0, "Puede perder sin tope: no entra ni un contrato.");
            if (loss != null && by < 1) why.Insert(0, $"No entra ni un contrato: {tight!.Name.ToLowerInvariant()}.");
            return new(loss, by, tight?.Name, why.Count == 0 ? Math.Min(by, PaperLimits.Contracts) : 0, why, limits, size.Unverified);
        }

        // ── Qué cambia si se modifica ──

        private OptionRow? Row(ReviewLeg l) => _by.TryGetValue(l.Expiration!, out var c) ? c.Rows.FirstOrDefault(r => r.Strike == l.Strike && r.Type == (l.Type == "PUT" ? "P" : "C")) : null;
        private double? Listed(ReviewLeg l, double strike) => _by[l.Expiration!].Rows.Where(r => r.Type == (l.Type == "PUT" ? "P" : "C") && r.Quoted).Select(r => (double?)r.Strike).MinBy(k => Math.Abs(k!.Value - strike));

        /// <summary>Un contrato de esas patas con todo calculado, o por qué no se puede.</summary>
        private (SearchCandidate? C, string? Missing) One(ReviewLeg[] legs)
        {
            var rows = legs.Select(Row).ToArray(); int bad = Array.FindIndex(rows, r => r is not { Quoted: true });
            if (bad >= 0) return (null, $"{legs[bad].Name}: sin compra y venta utilizables o fuera de lo que se leyó.");
            if (!_plan.ContainsKey(legs.Min(l => l.Expiration)!)) return (null, "Su vencimiento no entra en el plan de salida.");
            var c = new SearchCandidate(SearchBuild.NameOf(legs), legs, rows); c.Price();
            return Net(c) ? (c, null) : (null, "Algún precio no corresponde a ninguna volatilidad.");
        }

        private List<SearchVariant> Variants(SearchCandidate c)
        {
            var list = new List<SearchVariant>(); var (own, _) = One(c.Legs); if (own == null) return list;
            void Add(string kind, string text, ReviewLeg[]? legs, string? none = null)
            {
                if (legs == null || legs.SequenceEqual(c.Legs)) { list.Add(new(kind, text, new(), null, null, null, new(), null, null, none ?? "No hay otro strike con precio de ese lado.")); return; }
                var (v, why) = One(legs); if (v == null) { list.Add(new(kind, text, legs.ToList(), null, null, null, new(), null, null, why)); return; }
                double? risk = v.Loss - own.Loss; bool? fits = v.Loss is double l ? l <= _budget : null;
                list.Add(new(kind, text, legs.ToList(), Math.Round((v.Natural - own.Natural) * 100, 2), risk is double r && double.IsFinite(r) ? Math.Round(r, 2) : null, Math.Round(v.RoundTrip - own.RoundTrip, 2),
                    v.Net.Select((n, i) => new SearchCaseResult(_cases[i].Id, Math.Round(n - own.Net[i]) + 0.0)).ToList(), fits, fits == false ? _budgetName : null, risk is double k && double.IsFinite(k) ? null : v.Loss is double.PositiveInfinity ? "puede perder sin tope" : "la pérdida máxima no la fija el contrato"));
            }
            var outer = SearchBuild.Outer(c.Legs);
            if (outer.Count > 0) Add("ensanchar", "Cinco dólares más de ancho", Shift(c.Legs, outer, 5));
            Add("alejar", "Todos los strikes un 1 % más lejos del dinero", Shift(c.Legs, Enumerable.Range(0, c.Legs.Length), _spot * 0.01));
            if (c.OneExpiration) { var next = chains.Select(k => k.Expiry.Label).FirstOrDefault(e => string.CompareOrdinal(e, c.First) > 0); Add("alargar", next == null ? "El vencimiento siguiente" : $"Los mismos strikes, o el más cercano que cotice, al {next}", next == null ? null : c.Legs.Select(l => l with { Expiration = next }).Select(l => l with { Strike = Listed(l, l.Strike!.Value) ?? l.Strike }).ToArray(), "No se leyó un vencimiento posterior."); }
            return list;
        }

        /// <summary>Aleja esas patas del dinero (negativo: las acerca), al strike con precio más cercano.</summary>
        private ReviewLeg[] Shift(ReviewLeg[] legs, IEnumerable<int> which, double usd)
        {
            var r = legs.ToArray(); foreach (int i in which) r[i] = legs[i] with { Strike = Listed(legs[i], legs[i].Strike!.Value + (legs[i].Type == "PUT" ? -usd : usd)) ?? legs[i].Strike };
            return r;
        }

        private SearchProposal Propose()
        {
            var legs = q.Legs!.ToArray(); if (legs.FirstOrDefault(l => !_by.ContainsKey(l.Expiration!)) is { } off) return new(null, $"No se leyó el vencimiento {off.Expiration}.", null, null, null);
            var (c, why) = One(legs); if (c == null) return new(null, why, null, null, null);
            bool capless = c.Loss is double.PositiveInfinity; double loss = c.AtStake; c.Contracts = capless || loss <= 0 ? 1 : Whole(loss); Net(c); var seen = Finish(c, new(), "propia");
            if (loss <= _budget) return new(seen, null, null, null, null);
            string over = capless ? "Puede perder sin tope: no entra en ningún límite." : $"Un contrato puede perder {loss:0} USD y el límite es {_budget:0} ({_budgetName.ToLowerInvariant()}): cero contratos.";
            // Más angosta con las mismas patas de adentro: la más ancha que entra.
            var outer = SearchBuild.Outer(legs); ReviewLeg Inner(int i) => legs.First(l => l != legs[i] && l.Type == legs[i].Type); double Width(int i) => Math.Abs(Inner(i).Strike!.Value - legs[i].Strike!.Value); double wide = outer.Count == 0 ? 0 : outer.Max(Width);
            for (double w = Math.Floor(wide) - 1; w >= 1; w--)
            {
                // Con alas distintas, sólo se achica la que es más ancha que eso.
                var less = legs.ToArray(); foreach (int i in outer) if (Width(i) > w) less[i] = legs[i] with { Strike = Inner(i).Strike + (legs[i].Type == "PUT" ? -w : w) };
                if (One(less).C is not { Loss: double l } small || l > _budget || l <= 0) continue;
                var no = Cheap(small); Net(small);
                return no != null ? new(seen, null, over, null, $"Con {w:0} de ancho entra en el límite, pero {Reasons[no]}.") : new(seen, null, over, Finish(small, new() { "la más ancha con los mismos strikes de adentro que entra en el límite" }, "chica"), null);
            }
            return new(seen, null, over, null, outer.Count == 0 ? "No tiene un ancho que achicar." : "Ni con un dólar de ancho entra.");
        }

        // ── No operar ──

        private SearchNothing Wait(string on, double m, bool open, List<SearchDiscard> discards)
        {
            string range = $"SPY sale de {_spot * (1 - m / 100):0}–{_spot * (1 + m / 100):0}"; var today = TradeMarket.TodayNy(_at);
            if (!open) return new("esperar", "La bolsa está cerrada: con estos precios no se puede operar. Volver a buscar con precios vigentes.", 0, "La bolsa abre y las horquillas son de ese momento.", NextSession(x.Now));
            var e = x.Events.Where(k => k.Kind is "macro" or "fed" && ReviewPricing.Day(k.Date) is DateOnly d && d >= today && string.CompareOrdinal(k.Date, on) <= 0 && (d > today || TimeSpan.TryParse(k.Time, CultureInfo.InvariantCulture, out var h) && TradeMarket.Utc(d, h) > _at)).OrderBy(k => k.Date).ThenBy(k => k.Time).FirstOrDefault();
            if (e != null) return new("esperar", $"Esperar a {e.Name} del {ReviewPricing.Day(e.Date):dd/MM}: antes de la salida se atraviesa, y después el movimiento que descuenta la cadena ya no lo incluye.", 0, $"Sale {e.Name}, o antes {range}.", e.Date);
            return new("esperar", discards.FirstOrDefault()?.Reason is "costo" or "liquidez" ? "Esperar una horquilla más chica o que se mueva el precio." : "No hay un evento con fecha antes de la salida: lo que puede cambiar la búsqueda es el precio.", 0, $"{range}.", NextSession(x.Now));
        }

        private List<string> Notes(string on, bool open)
        {
            var n = new List<string>
            {
                "Pasar estos filtros no dice que la operación tenga ventaja ni qué tan probable es cada caso.", $"Todas se comparan el {on}, cerrando a las puntas con la horquilla de hoy y con comisiones. Cada opción conserva su volatilidad, salvo en los casos que la cambian.",
                $"Se comparan a riesgo parecido: tantos contratos enteros como entran en {_budget:0} USD ({_budgetName.ToLowerInvariant()}), hasta {q.MaxContracts}. Paper envía {PaperLimits.Contracts}. Diferencias de menos de {Math.Max(1, _budget / 100):0} USD no distinguen dos alternativas.", $"Strikes hasta {SearchBuild.Reach:0.0} desvíos del precio; en las de cuatro patas, alas iguales de hasta {SearchBuild.MaxWing:0} dólares.", SearchBuild.NotLooked,
                "El nocional es strike por acciones de lo vendido (o de lo comprado, si no hay ventas), del lado más grande.", "El estrés es el peor salto de una rueda que mira la revisión, sin poder salir en el medio. Cerrar ahí puede costar más que la pérdida máxima, que supone dejar vencer.",
            };
            if (q.Gestion == null) n.Add("No indicaste un plan de salida: no se mide el costo contra un objetivo ni contra un stop." + (q.ExitOn == null ? " Sin fecha, cada una llega a su primer vencimiento." : ""));
            if (q.Intent == "cobertura") n.Add("No se leyeron tus tenencias: se mira sólo la cobertura, no la suma con lo que cubre.");
            if (q.Intent == "valor_relativo") n.Add("La diferencia con la curva incluye el error del propio ajuste.");
            if (!open) n.Add("Bolsa cerrada: son las últimas puntas, sirven para estudiar y no para operar.");
            return n;
        }
    }
}

/// <summary>POP al vencimiento con lognormal de deriva aritmética cero e IV ATM constante.</summary>
internal static class SearchPop
{
    public static double? Calculate(IReadOnlyList<ReviewLeg> legs, double cashUsd, double entryFeesUsd, double spot, double? atmIv, int dte, List<ProfitBand>? bands = null, int contracts = 1)
    {
        if (legs.Count == 0 || legs.Any(l => l.IsStock || l.Strike is not > 0 || l.Multiplier <= 0 || l.Quantity <= 0 || l.Expiration != legs[0].Expiration)
            || !double.IsFinite(cashUsd) || !double.IsFinite(entryFeesUsd) || !(spot > 0) || !double.IsFinite(spot)
            || atmIv is not > 0 || !double.IsFinite(atmIv.Value) || dte <= 0) return null;

        // La IV ATM de ExpirySummary viene en puntos porcentuales. Al vencer sólo se paga la entrada.
        double pnlAtExpiry(double terminalSpot)
        {
            double pnl = cashUsd - entryFeesUsd;
            foreach (var leg in legs)
            {
                double intrinsic = leg.Type == "CALL" ? Math.Max(0, terminalSpot - leg.Strike!.Value) :
                    leg.Type == "PUT" ? Math.Max(0, leg.Strike!.Value - terminalSpot) : double.NaN;
                if (!double.IsFinite(intrinsic)) return double.NaN;
                pnl += (leg.Side == "BUY" ? 1 : leg.Side == "SELL" ? -1 : double.NaN) * leg.Quantity * leg.Multiplier * intrinsic * contracts;
            }
            return pnl;
        }

        double years = dte / 365.0, sigma = atmIv.Value / 100.0, variance = sigma * sigma * years, sd = Math.Sqrt(variance);
        if (!(sd > 0) || !double.IsFinite(sd)) return null;
        var boundaries = new[] { 0.0 }.Concat(legs.Select(l => l.Strike!.Value).Distinct().OrderBy(k => k)).Append(double.PositiveInfinity).ToArray();
        double probability = 0;
        void Count(double left, double right)
        {
            if (right <= left) return;
            probability += Cdf(right, spot, variance, sd) - Cdf(left, spot, variance, sd);
            if (bands == null) return;
            double? lower = left == 0 ? null : Math.Round(left, 2);
            double? upper = double.IsInfinity(right) ? null : Math.Round(right, 2);
            if (bands.Count > 0 && bands[^1].Upper == lower && pnlAtExpiry(left) > 0)
                bands[^1] = bands[^1] with { Upper = upper };
            else bands.Add(new(lower, upper));
        }
        for (int i = 0; i < boundaries.Length - 1; i++)
        {
            double lo = boundaries[i], hi = boundaries[i + 1];
            double x1 = lo, x2 = double.IsPositiveInfinity(hi) ? lo + Math.Max(1, Math.Abs(lo) * 0.01) : hi;
            double y1 = pnlAtExpiry(x1), y2 = pnlAtExpiry(x2);
            if (!double.IsFinite(y1) || !double.IsFinite(y2)) return null;
            double slope = (y2 - y1) / (x2 - x1), intercept = y1 - slope * x1;
            if (Math.Abs(slope) < 1e-12)
            {
                if (intercept > 0) Count(lo, hi);
                continue;
            }
            double root = -intercept / slope, crossing = Math.Clamp(root, lo, hi);
            if (slope > 0) Count(crossing, hi);
            else Count(lo, crossing);
        }
        return double.IsFinite(probability) ? Math.Round(Math.Clamp(probability, 0, 1) * 100, 1) : null;
    }

    private static double Cdf(double price, double spot, double variance, double sd)
    {
        if (price <= 0) return 0;
        if (double.IsPositiveInfinity(price)) return 1;
        double z = (Math.Log(price / spot) + variance / 2) / sd;
        double x = Math.Abs(z) / Math.Sqrt(2), t = 1 / (1 + 0.3275911 * x);
        double erf = 1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.Exp(-x * x);
        return 0.5 * (1 + Math.CopySign(erf, z));
    }
}
