using System.Globalization;
using DataFeed.Application.App.Shared;
using DataFeed.Application.App.Trade;
using Newtonsoft.Json;

namespace DataFeed.Application.App.Brokers
{
    /// <summary>Un motivo por el que no se puede medir. <see cref="Date"/> null = afecta todo el rango; si no, los períodos que incluyen ese día.</summary>
    public sealed record ReturnGap(string? Date, string Reason);

    /// <summary>En qué se abre la ganancia del período, en USD. Null = no se puede saber (ver los motivos).</summary>
    public sealed class ReturnBreakdownView
    {
        public decimal DepositsUsd { get; set; }
        public decimal WithdrawalsUsd { get; set; }
        /// <summary>Transferencias sin contraparte entre las cuentas medidas, con signo: son flujo.</summary>
        public decimal ExternalTransfersUsd { get; set; }
        /// <summary>Movido entre cuentas propias: no es aporte ni retiro.</summary>
        public decimal InternalTransfersUsd { get; set; }
        [JsonProperty(NullValueHandling = NullValueHandling.Ignore)] public decimal? DividendsUsd { get; set; }
        [JsonProperty(NullValueHandling = NullValueHandling.Ignore)] public decimal? InterestUsd { get; set; }
        /// <summary>Positivo = costo.</summary>
        [JsonProperty(NullValueHandling = NullValueHandling.Ignore)] public decimal? FeesUsd { get; set; }
        /// <summary>Positivo = costo.</summary>
        [JsonProperty(NullValueHandling = NullValueHandling.Ignore)] public decimal? TaxesUsd { get; set; }
        /// <summary>Efecto del MEP sobre lo que estaba en pesos al empezar cada día.</summary>
        [JsonProperty(NullValueHandling = NullValueHandling.Ignore)] public decimal? FxUsd { get; set; }
        /// <summary>Lo que queda de la ganancia. Con <see cref="FxUsd"/> null incluye el efecto del tipo de cambio.</summary>
        [JsonProperty(NullValueHandling = NullValueHandling.Ignore)] public decimal? MarketUsd { get; set; }
    }

    /// <summary>SPY retorno total con el mismo capital inicial y los mismos flujos.</summary>
    public sealed class BenchmarkView
    {
        public string Symbol { get; set; } = "SPY";
        [JsonProperty(NullValueHandling = NullValueHandling.Ignore)] public decimal? TwrPct { get; set; }
        [JsonProperty(NullValueHandling = NullValueHandling.Ignore)] public decimal? MwrPct { get; set; }
        [JsonProperty(NullValueHandling = NullValueHandling.Ignore)] public decimal? EndUsd { get; set; }
        [JsonProperty(NullValueHandling = NullValueHandling.Ignore)] public decimal? GainUsd { get; set; }
        [JsonProperty(NullValueHandling = NullValueHandling.Ignore)] public string? Reason { get; set; }
    }

    public sealed class PeriodReturnsView
    {
        public const string Ok = "ok", Doubtful = "doubtful", Unavailable = "unavailable";

        public string Id { get; set; } = "";
        [JsonProperty(NullValueHandling = NullValueHandling.Ignore)] public string? From { get; set; }
        [JsonProperty(NullValueHandling = NullValueHandling.Ignore)] public string? To { get; set; }
        public string Currency { get; set; } = "USD";
        /// <summary>Los depósitos, retiros y transferencias cuentan desde el inicio de su día (el cierre anterior).</summary>
        public string FlowConvention { get; set; } = "start_of_day";
        public string Status { get; set; } = Ok;
        public List<string> Reasons { get; set; } = new();
        /// <summary>Si no se puede medir el período entero: desde y hasta qué cierre sí.</summary>
        [JsonProperty(NullValueHandling = NullValueHandling.Ignore)] public string? ValidFrom { get; set; }
        [JsonProperty(NullValueHandling = NullValueHandling.Ignore)] public string? ValidTo { get; set; }
        [JsonProperty(NullValueHandling = NullValueHandling.Ignore)] public decimal? StartUsd { get; set; }
        [JsonProperty(NullValueHandling = NullValueHandling.Ignore)] public decimal? EndUsd { get; set; }
        [JsonProperty(NullValueHandling = NullValueHandling.Ignore)] public decimal? GainUsd { get; set; }
        /// <summary>Ponderado por tiempo, del período (no anualizado).</summary>
        [JsonProperty(NullValueHandling = NullValueHandling.Ignore)] public decimal? TwrPct { get; set; }
        /// <summary>Ponderado por dinero (XIRR llevado al período, no anualizado).</summary>
        [JsonProperty(NullValueHandling = NullValueHandling.Ignore)] public decimal? MwrPct { get; set; }
        [JsonProperty(NullValueHandling = NullValueHandling.Ignore)] public ReturnBreakdownView? Breakdown { get; set; }
        [JsonProperty(NullValueHandling = NullValueHandling.Ignore)] public BenchmarkView? Benchmark { get; set; }
    }

    /// <summary>TWR, MWR, apertura de la ganancia y comparación con SPY sobre la serie diaria de valor. Puro.</summary>
    public static class PortfolioReturns
    {
        /// <summary>Días corridos que puede tener de atraso el cierre de SPY que se usa para una fecha.</summary>
        public const int SpyMaxLagDays = 5;

        /// <summary>
        /// Crecimiento de un día con el flujo al inicio: valor / (valor anterior + flujo). Null si no se puede medir: base cero o
        /// negativa con valor, valor negativo, o la cuenta quedó en cero el día de un retiro (daría −100 % sólo por la convención).
        /// </summary>
        public static decimal? DayFactor(decimal previousUsd, ValuePointView day)
        {
            var basis = previousUsd + day.FlowUsd;
            if (basis == 0m && day.ValueUsd == 0m) return 1m;
            if (basis <= 0m || day.ValueUsd < 0m || (day.ValueUsd == 0m && day.FlowUsd < 0m)) return null;
            return day.ValueUsd / basis;
        }

        /// <summary>Días con movimientos a los que les falta la foto de una rueda anterior: el flujo no se puede ubicar.</summary>
        public static List<ReturnGap> Holes(IReadOnlyList<ValuePointView> series, string who)
        {
            var gaps = new List<ReturnGap>();
            for (var i = 1; i < series.Count; i++)
                if (series[i].FlowUsd != 0m && SessionsBetween(series[i - 1].Date, series[i].Date) > 0)
                    gaps.Add(new ReturnGap(series[i].Date, $"{who}: faltan fotos entre {series[i - 1].Date} y {series[i].Date} y en el medio hubo movimientos."));
            return gaps;
        }

        /// <summary>Ruedas de NYSE entre las dos fechas, sin contarlas.</summary>
        public static int SessionsBetween(string from, string to)
        {
            var n = 0;
            for (var d = Day(from).AddDays(1); d < Day(to); d = d.AddDays(1))
                if (d.DayOfWeek is not (DayOfWeek.Saturday or DayOfWeek.Sunday) && NyseCalendar.Kind(d) != NyseDay.Closed) n++;
            return n;
        }

        /// <summary>
        /// Rendimiento ponderado por dinero del período: el R que cumple inicial·(1+R) + Σ flujo·(1+R)^peso = final, con
        /// peso = fracción del período que el flujo estuvo invertido. Sin solución o con más de una, motivo y no número.
        /// </summary>
        public static (decimal? Pct, string? Reason) Mwr(decimal startUsd, IReadOnlyList<(double Weight, decimal Amount)> flows, decimal endUsd)
        {
            if (startUsd < 0m || endUsd < 0m) return (null, "MWR: valor inicial o final negativo.");
            if (startUsd == 0m && flows.All(f => f.Amount == 0m)) return (null, "MWR: no hubo capital en el período.");
            double F(double x) => (double)startUsd * x + flows.Sum(f => (double)f.Amount * Math.Pow(x, f.Weight)) - (double)endUsd;
            // Se retiró todo al empezar y no quedó nada invertido: cualquier R cumple la ecuación y no hubo ganancia.
            if (Math.Abs(F(0.5)) < 1e-9 && Math.Abs(F(2)) < 1e-9) return (0m, null);

            var roots = new List<double>();
            double a = 0, fa = F(0);
            // De −100 % a +999.900 %, en escala logarítmica.
            for (var k = 0; k <= 4000; k++)
            {
                var b = Math.Pow(10, -6 + k * 10.0 / 4000);
                var fb = F(b);
                if (Math.Abs(fb) < 1e-9) { if (roots.Count == 0 || b - roots[^1] > b * 0.01) roots.Add(b); }
                else if (Math.Abs(fa) >= 1e-9 && Math.Sign(fa) != Math.Sign(fb))
                {
                    double lo = a, hi = b, flo = fa;
                    for (var i = 0; i < 100; i++)
                    {
                        var mid = (lo + hi) / 2;
                        var fm = F(mid);
                        if (Math.Sign(fm) == Math.Sign(flo)) { lo = mid; flo = fm; } else hi = mid;
                    }
                    roots.Add((lo + hi) / 2);
                }
                (a, fa) = (b, fb);
            }
            // R = −100 % sólo cuenta si no hay otra solución (con retiros, cero también cumple la ecuación sin querer decir nada).
            if (roots.Count == 0 && Math.Abs(F(0)) < 1e-9) roots.Add(0);
            if (roots.Count == 0) return (null, "MWR: no tiene solución con estos flujos.");
            if (roots.Count > 1) return (null, "MWR: tiene más de una solución con estos flujos.");
            return (Math.Round((decimal)((roots[0] - 1) * 100), 2), null);
        }

        /// <summary>
        /// Un resultado por período. Si a un período le faltan datos, además le saca el % y la ganancia a <paramref name="periods"/>
        /// y deja el motivo en su nota: la pantalla nunca muestra un número que no se puede sostener.
        /// </summary>
        /// <param name="scopeNotes">Avisos sobre lo que no entra (un broker caído): el número vale para lo medido y queda dudoso.</param>
        /// <param name="spy">Velas diarias de SPY con sus distribuciones; null si no hay.</param>
        public static List<PeriodReturnsView> Build(IReadOnlyList<PeriodPerformanceView> periods, IReadOnlyList<ValuePointView> series,
            IReadOnlyList<OperationView> operations, IReadOnlyList<ReturnGap> gaps, IReadOnlyList<string> scopeNotes, IReadOnlyList<DailyBar>? spy)
        {
            var list = new List<PeriodReturnsView>();
            var index = spy is { Count: > 0 } ? TradeAdjustments.TotalReturn(spy) : null;
            foreach (var p in periods)
            {
                var view = new PeriodReturnsView { Id = p.Id, From = p.From, To = p.To };
                list.Add(view);
                if (p.StartUsd == null || p.From == null || p.To == null)
                {
                    view.Status = PeriodReturnsView.Unavailable;
                    view.Reasons.Add(p.Note ?? "sin cierre anterior al período");
                    view.Reasons.AddRange(gaps.Where(g => g.Date == null).Select(g => g.Reason));
                    continue;
                }

                bool Within(string date) => string.CompareOrdinal(date, p.From) > 0 && string.CompareOrdinal(date, p.To) <= 0;
                var ops = operations.Where(o => Within(o.Date)).ToList();
                var blockers = gaps.Where(g => g.Date == null || Within(g.Date)).ToList();
                blockers.AddRange(operations.Where(o => OperationKinds.IsFlow(o.Kind) && o.AmountUsd == null && Within(o.Date))
                    .Select(o => new ReturnGap(o.Date, $"{o.Broker}: un movimiento del {o.Date} no se pudo pasar a dólares.")));
                if (blockers.Count > 0)
                {
                    view.Status = PeriodReturnsView.Unavailable;
                    view.Reasons.AddRange(blockers.Select(b => b.Reason).Distinct());
                    if (blockers.All(b => b.Date != null))
                    {
                        var last = blockers.Select(b => b.Date!).Max(StringComparer.Ordinal)!;
                        var valid = series.FirstOrDefault(s => string.CompareOrdinal(s.Date, last) >= 0 && string.CompareOrdinal(s.Date, p.To) < 0);
                        if (valid != null) { view.ValidFrom = valid.Date; view.ValidTo = p.To; }
                    }
                    p.TwrPct = null;
                    p.GainUsd = null;
                    p.Note = view.Reasons[0];
                    continue;
                }

                var range = series.Where(s => string.CompareOrdinal(s.Date, p.From) >= 0 && string.CompareOrdinal(s.Date, p.To) <= 0).ToList();
                var start = range[0];
                var end = range[^1];
                var flows = range.Skip(1).Sum(s => s.FlowUsd);
                var days = (double)Math.Max(1, Day(end.Date).DayNumber - Day(start.Date).DayNumber);
                var timed = new List<(double Weight, decimal Amount)>();
                for (var i = 1; i < range.Count; i++)
                    if (range[i].FlowUsd != 0m)
                        timed.Add(((Day(end.Date).DayNumber - Day(range[i - 1].Date).DayNumber) / days, range[i].FlowUsd));

                view.StartUsd = R(start.ValueUsd);
                view.EndUsd = R(end.ValueUsd);
                view.GainUsd = R(end.ValueUsd - start.ValueUsd - flows);
                view.TwrPct = p.TwrPct;
                if (p.TwrPct == null && p.Note != null) view.Reasons.Add(p.Note);
                var (mwr, mwrReason) = Mwr(start.ValueUsd, timed, end.ValueUsd);
                view.MwrPct = mwr;
                if (mwrReason != null) view.Reasons.Add(mwrReason);

                view.Breakdown = Breakdown(range, ops, end.ValueUsd - start.ValueUsd - flows, view.Reasons, out var opFlows);
                // La serie y los movimientos tienen que contar la misma plata. Si no, un depósito sin descontar se vería como ganancia: no hay número.
                if (Math.Abs(opFlows - flows) > Math.Max(1m, Math.Max(start.ValueUsd, end.ValueUsd) * 0.005m))
                {
                    view.Status = PeriodReturnsView.Unavailable;
                    view.Reasons.Insert(0, "Los depósitos y retiros de la historia del valor no coinciden con los movimientos.");
                    view.TwrPct = view.MwrPct = view.GainUsd = null;
                    view.Breakdown = null;
                    p.TwrPct = null;
                    p.GainUsd = null;
                    p.Note = view.Reasons[0];
                    continue;
                }
                view.Benchmark = Benchmark(range, timed, spy, index);

                if (view.TwrPct == null || view.MwrPct == null || scopeNotes.Count > 0) view.Status = PeriodReturnsView.Doubtful;
                view.Reasons.AddRange(scopeNotes);
            }
            return list;
        }

        private static ReturnBreakdownView Breakdown(IReadOnlyList<ValuePointView> range, IReadOnlyList<OperationView> ops, decimal gain,
            List<string> reasons, out decimal opFlows)
        {
            var b = new ReturnBreakdownView();
            var internalLegs = PortfolioActivity.InternalTransfers(ops);
            opFlows = 0m;
            foreach (var o in ops.Where(o => OperationKinds.IsFlow(o.Kind) && o.AmountUsd != null))
            {
                var amount = o.AmountUsd!.Value;
                opFlows += amount;
                if (internalLegs.Contains(o)) { if (amount < 0) b.InternalTransfersUsd -= R(amount); }
                else if (o.Kind == OperationKinds.Transfer) b.ExternalTransfersUsd += R(amount);
                else if (amount > 0) b.DepositsUsd += R(amount);
                else b.WithdrawalsUsd -= R(amount);
            }

            decimal? Sum(string kind)
            {
                var rows = ops.Where(o => o.Kind == kind).ToList();
                return rows.All(o => o.AmountUsd != null) ? R(rows.Sum(o => o.AmountUsd!.Value)) : null;
            }
            b.DividendsUsd = Sum(OperationKinds.Dividend);
            b.InterestUsd = Sum(OperationKinds.Interest);
            b.TaxesUsd = -Sum(OperationKinds.Tax);
            var charges = -Sum(OperationKinds.Fee);
            var commissions = ops.Where(o => o.Fees != null).Select(o => o.Currency == "USD" ? o.Fees
                : o.AmountUsd is { } usd && o.Amount != 0m ? o.Fees * usd / o.Amount : null).ToList();
            b.FeesUsd = charges != null && commissions.All(c => c != null) ? R(charges.Value + commissions.Sum(c => c!.Value)) : null;

            decimal? fx = 0m;
            for (var i = 1; i < range.Count && fx != null; i++)
            {
                var before = range[i - 1];
                if (before.ArsValue == 0m) continue;
                fx = before.ArsValue is { } ars && before.MepRate is > 0 && range[i].MepRate is > 0
                    ? fx + ars / range[i].MepRate!.Value - ars / before.MepRate!.Value : null;
            }
            b.FxUsd = fx is { } v ? R(v) : null;
            if (fx == null) reasons.Add("No se sabe qué parte estaba en pesos: el efecto del tipo de cambio queda dentro del resultado de mercado.");

            if (b.DividendsUsd != null && b.InterestUsd != null && b.TaxesUsd != null && b.FeesUsd != null)
                b.MarketUsd = R(gain) - b.DividendsUsd - b.InterestUsd + b.FeesUsd + b.TaxesUsd - (b.FxUsd ?? 0m);
            else reasons.Add("Hay cobros o cargos sin pasar a dólares: la apertura de la ganancia queda incompleta.");
            if (ops.Any(o => o.Broker == BrokersService.Iol && o.Kind == OperationKinds.Trade))
                reasons.Add("IOL no informa la comisión de cada operación: queda dentro del resultado de mercado.");
            return b;
        }

        private static BenchmarkView Benchmark(IReadOnlyList<ValuePointView> range, IReadOnlyList<(double Weight, decimal Amount)> flows,
            IReadOnlyList<DailyBar>? spy, double[]? index)
        {
            var view = new BenchmarkView();
            if (spy == null || index == null) { view.Reason = "Sin historia de SPY."; return view; }
            var levels = new decimal[range.Count];
            for (var i = 0; i < range.Count; i++)
            {
                var at = -1;
                for (var k = 0; k < spy.Count && string.CompareOrdinal(spy[k].Date, range[i].Date) <= 0; k++) at = k;
                if (at < 0 || Day(range[i].Date).DayNumber - Day(spy[at].Date).DayNumber > SpyMaxLagDays || !(index[at] > 0))
                { view.Reason = $"Sin cierre de SPY para el {range[i].Date}."; return view; }
                if (spy[at].Doubtful || spy[at].Unconfirmed)
                { view.Reason = $"El retorno total de SPY del {spy[at].Date} está sin confirmar."; return view; }
                levels[i] = (decimal)index[at];
            }
            view.TwrPct = Math.Round((levels[^1] / levels[0] - 1m) * 100m, 2);
            var units = range[0].ValueUsd / levels[0];
            for (var i = 1; i < range.Count; i++)
            {
                units += range[i].FlowUsd / levels[i - 1];
                if (units < 0m) { view.Reason = $"Con esos retiros SPY se habría quedado sin saldo el {range[i].Date}."; return view; }
            }
            var end = units * levels[^1];
            view.EndUsd = R(end);
            view.GainUsd = R(end - range[0].ValueUsd - range.Skip(1).Sum(s => s.FlowUsd));
            (view.MwrPct, view.Reason) = Mwr(range[0].ValueUsd, flows, end);
            return view;
        }

        private static DateOnly Day(string d) => DateOnly.ParseExact(d, "yyyy-MM-dd", CultureInfo.InvariantCulture);

        private static decimal R(decimal v) => Math.Round(v, 2);
    }
}
