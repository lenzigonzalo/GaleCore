using System.Globalization;
using DataFeed.Application.App.Shared;
using Newtonsoft.Json;

namespace DataFeed.Application.App.Brokers
{
    /// <summary>Algo que el total no tiene, o que tiene pero no es de hoy. Nada de esto se suma como dato actual.</summary>
    public sealed class TotalGapView
    {
        public string Broker { get; set; } = "";
        public string Name { get; set; } = "";
        /// <summary>down | invalid | disconnected | partial | stale.</summary>
        public string Kind { get; set; } = "";
        public string Reason { get; set; } = "";
        /// <summary>Último total bueno guardado de ese broker. Es informativo: no está en <c>totalUsd</c> (salvo en stale, que es el dato mostrado).</summary>
        [JsonProperty(NullValueHandling = NullValueHandling.Ignore)] public decimal? LastGoodUsd { get; set; }
        /// <summary>Día de Nueva York de la foto (yyyy-MM-dd).</summary>
        [JsonProperty(NullValueHandling = NullValueHandling.Ignore)] public string? LastGoodDate { get; set; }
        /// <summary>Hora del dato del broker en esa foto.</summary>
        [JsonProperty(NullValueHandling = NullValueHandling.Ignore)] public DateTime? LastGoodAt { get; set; }
        /// <summary>false si esa foto ya era parcial.</summary>
        [JsonProperty(NullValueHandling = NullValueHandling.Ignore)] public bool? LastGoodComplete { get; set; }
    }

    /// <summary>Qué le falta al total y qué tiene viejo. Puro.</summary>
    public static class PortfolioCompleteness
    {
        public const string Complete = "complete";
        public const string Partial = "partial";
        public const string Stale = "stale";
        /// <summary>Ruedas sin cerrar entre el reporte de un broker de cierre y hoy a partir de las cuales es viejo (una se tolera).</summary>
        public const int StaleAfterSessions = 2;
        /// <summary>Días hacia atrás en que se busca el último valor bueno.</summary>
        public const int LastGoodWindowDays = 45;

        /// <summary>Cuentas Paper de IBKR: empiezan con DU (o DF en las de asesor). Nunca entran en la cartera real.</summary>
        public static bool IsPaperAccount(string? account) =>
            account != null && (account.StartsWith("DU", StringComparison.OrdinalIgnoreCase) || account.StartsWith("DF", StringComparison.OrdinalIgnoreCase));

        /// <summary>Ruedas enteras entre el cierre informado y <paramref name="today"/>, sin contar ninguno de los dos.</summary>
        public static int SessionsBehind(DateOnly report, DateOnly today)
        {
            var n = 0;
            for (var d = report.AddDays(1); d < today; d = d.AddDays(1))
                if (d.DayOfWeek is not (DayOfWeek.Saturday or DayOfWeek.Sunday) && NyseCalendar.Kind(d) != NyseDay.Closed) n++;
            return n;
        }

        /// <summary>Completa <c>Gaps</c>, <c>TotalStatus</c> y <c>CurrentTotalUsd</c> con lo que dicen los slices.</summary>
        public static void Apply(ConsolidatedPortfolioResponse r)
        {
            var today = DateOnly.FromDateTime(CascadeUtils.TodayEt(new DateTimeOffset(DateTime.SpecifyKind(r.AsOf, DateTimeKind.Utc))));
            r.Gaps.Clear();
            foreach (var b in r.Brokers)
            {
                if (b.Status is "error" or "invalid")
                    r.Gaps.Add(Gap(b, b.Status == "error" ? "down" : "invalid", b.Message ?? "No respondió."));
                else if (b.Status == "partial")
                    r.Gaps.Add(Gap(b, "partial", string.Join(" ", b.Warnings.Where(w => !w.StartsWith("Dato del cierre", StringComparison.Ordinal)))));
                if (b.IsClose && b.TotalUsd != null && DateOnly.TryParseExact(b.ReportDate, "yyyy-MM-dd", CultureInfo.InvariantCulture, DateTimeStyles.None, out var report)
                    && SessionsBehind(report, today) >= StaleAfterSessions)
                {
                    b.Stale = true;
                    var gap = Gap(b, "stale", $"El dato es del cierre del {b.ReportDate}.");
                    gap.LastGoodUsd = b.TotalUsd;
                    gap.LastGoodDate = b.ReportDate;
                    gap.LastGoodAt = b.AsOf;
                    r.Gaps.Add(gap);
                }
            }
            Summarize(r);
        }

        /// <summary>
        /// Con las fotos recientes del usuario: agrega el último valor bueno de lo que falta y avisa de un broker que ya no está
        /// conectado pero que sumaba (no desaparece en silencio). No suma nada.
        /// </summary>
        public static void AddLastGood(ConsolidatedPortfolioResponse r, IReadOnlyList<SnapshotRecord> rows)
        {
            var good = rows.Where(x => PortfolioHistory.HasData(x.Status))
                .GroupBy(x => x.BrokerId)
                .Select(g => g.OrderByDescending(x => x.Date).Select(x => (Row: x, Total: PortfolioHistory.ParsePayload(x).TotalUsd)).FirstOrDefault(x => x.Total != null))
                .Where(x => x.Row != null)
                .ToDictionary(x => x.Row.BrokerId);
            foreach (var b in r.Brokers.Where(b => b.Status == "missing" && good.ContainsKey(b.Id)))
                r.Gaps.Add(Gap(b, "disconnected", "Sumaba en las fotos anteriores y ahora no está conectado."));
            foreach (var gap in r.Gaps.Where(g => g.Kind != "stale"))
            {
                if (!good.TryGetValue(gap.Broker, out var last)) continue;
                gap.LastGoodUsd = last.Total;
                gap.LastGoodDate = PortfolioHistory.Format(last.Row.Date);
                gap.LastGoodAt = last.Row.AsOf;
                gap.LastGoodComplete = last.Row.Status == "ok";
            }
            Summarize(r);
        }

        private static void Summarize(ConsolidatedPortfolioResponse r)
        {
            r.TotalIsPartial = r.Gaps.Any(g => g.Kind != "stale");
            var stale = r.Brokers.Where(b => b.Stale).ToList();
            r.TotalStatus = r.TotalIsPartial ? Partial : stale.Count > 0 ? Stale : Complete;
            r.CurrentTotalUsd = stale.Count > 0 && r.TotalUsd is { } t ? Math.Round(t - stale.Sum(b => b.TotalUsd ?? 0m), 2) : r.TotalUsd;
        }

        private static TotalGapView Gap(BrokerSliceView b, string kind, string reason) =>
            new() { Broker = b.Id, Name = b.Name, Kind = kind, Reason = reason };
    }
}
