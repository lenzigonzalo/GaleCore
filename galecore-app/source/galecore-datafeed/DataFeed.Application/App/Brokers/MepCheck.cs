using DataFeed.Application.Data.Argentina;

namespace DataFeed.Application.App.Brokers
{
    /// <summary>Un día de la serie de un dólar (compra y venta).</summary>
    public sealed record MepPoint(string Date, decimal? Compra, decimal Venta);

    /// <summary>Con qué se contrasta el MEP: el CCL del momento y la serie diaria del propio MEP.</summary>
    public sealed record MepContext(DolarQuote? Ccl, IReadOnlyList<MepPoint> Series);

    /// <summary>
    /// Marca un MEP fuera de lugar. No lo corrige: la cartera sigue valuada con el dato de la fuente, marcado como dudoso, y
    /// se informa además el último valor bueno. Dudoso si compra y venta se separan más de <see cref="MaxSpreadPct"/>, si se
    /// aparta del CCL más de <see cref="MaxGapCclPct"/>, o si salta más de <see cref="MaxJumpPct"/> contra la última referencia
    /// sana y no hay CCL que lo confirme. Una referencia con la compra y la venta rotas no sirve de referencia.
    /// </summary>
    public static class MepCheck
    {
        public const decimal MaxSpreadPct = 5m;
        public const decimal MaxJumpPct = 8m;
        public const decimal MaxGapCclPct = 8m;

        public const string Ok = "ok";
        public const string Doubtful = "doubtful";
        /// <summary>No había con qué contrastar: ni CCL ni serie.</summary>
        public const string Unchecked = "unchecked";

        public static bool BrokenSpread(decimal? compra, decimal venta) => compra is > 0 && Math.Abs(venta / compra.Value - 1m) * 100m > MaxSpreadPct;

        private static bool Apart(decimal a, decimal b, decimal pct) => b > 0 && Math.Abs(a / b - 1m) * 100m > pct;

        private static string Day(string? s) => s is { Length: >= 10 } ? s[..10] : s ?? "";

        public static void Assess(FxView fx, MepContext? context)
        {
            var reasons = new List<string>();
            var doubtful = false;
            if (BrokenSpread(fx.Buy, fx.Rate))
            {
                doubtful = true;
                reasons.Add($"Compra y venta se separan más de {MaxSpreadPct} %.");
            }

            var day = Day(fx.AsOf);
            var before = (context?.Series ?? Array.Empty<MepPoint>())
                .Where(p => p.Venta > 0 && (day == "" || string.CompareOrdinal(Day(p.Date), day) < 0))
                .OrderBy(p => p.Date, StringComparer.Ordinal).ToList();
            var reference = before.LastOrDefault(p => !BrokenSpread(p.Compra, p.Venta));
            if (before.Count > 0 && BrokenSpread(before[^1].Compra, before[^1].Venta))
                reasons.Add($"La referencia del {Day(before[^1].Date)} estaba rota y no se usó.");
            if (reference != null) { fx.ReferenceRate = reference.Venta; fx.ReferenceDate = Day(reference.Date); }

            var ccl = context?.Ccl is { Venta: > 0 } c && !BrokenSpread(c.Compra, c.Venta.Value) ? c.Venta : null;
            fx.Ccl = ccl;
            var jump = reference != null && Apart(fx.Rate, reference.Venta, MaxJumpPct);
            if (ccl != null && Apart(fx.Rate, ccl.Value, MaxGapCclPct))
            {
                doubtful = true;
                reasons.Add($"El MEP se aparta del CCL más de {MaxGapCclPct} %.");
            }
            else if (jump && ccl == null)
            {
                doubtful = true;
                reasons.Add($"Cambió más de {MaxJumpPct} % contra el {fx.ReferenceDate} y no hay CCL para confirmarlo.");
            }
            else if (jump) reasons.Add($"Cambió más de {MaxJumpPct} % contra el {fx.ReferenceDate}; el CCL lo acompaña.");

            fx.Status = doubtful ? Doubtful : reference == null && ccl == null ? Unchecked : Ok;
            fx.Reasons = reasons;
            if (doubtful && reference != null) { fx.LastGoodRate = reference.Venta; fx.LastGoodDate = fx.ReferenceDate; }
        }

        // ── fotos guardadas ───────────────────────────────────────────────────────────────────────────────────

        /// <summary>Fotos siguientes en las que un salto que vuelve se considera un dato roto y no una devaluación.</summary>
        public const int SpikeLookAhead = 5;

        /// <summary>
        /// Qué fotos tienen un MEP fuera de lugar. Un salto que se sostiene es un movimiento real; uno que vuelve dentro de
        /// <see cref="SpikeLookAhead"/> fotos, o el de la última (todavía sin confirmar), se marca. No reescribe nada.
        /// </summary>
        public static Dictionary<int, string> DoubtfulPhotos(IReadOnlyList<(decimal Rate, bool Stored)> photos)
        {
            var result = new Dictionary<int, string>();
            for (var i = 0; i < photos.Count; i++)
                if (photos[i].Stored) result[i] = "La foto se guardó con el MEP marcado como dudoso.";
            var first = photos.Select((p, i) => (p, i)).Where(x => !x.p.Stored).Select(x => (int?)x.i).FirstOrDefault();
            if (first == null) return result;
            var good = photos[first.Value].Rate;
            for (var i = first.Value + 1; i < photos.Count; i++)
            {
                if (photos[i].Stored) continue;
                if (!Apart(photos[i].Rate, good, MaxJumpPct)) { good = photos[i].Rate; continue; }
                var back = -1;
                for (var k = i + 1; k < photos.Count && k <= i + SpikeLookAhead; k++)
                    if (!Apart(photos[k].Rate, good, MaxJumpPct)) { back = k; break; }
                if (back >= 0)
                {
                    for (var k = i; k < back; k++) result[k] = "MEP fuera de lugar: saltó y volvió.";
                    i = back - 1;
                }
                else if (i == photos.Count - 1) result[i] = $"El MEP cambió más de {MaxJumpPct} % y todavía no hay otra foto que lo confirme.";
                else good = photos[i].Rate;
            }
            return result;
        }
    }
}
