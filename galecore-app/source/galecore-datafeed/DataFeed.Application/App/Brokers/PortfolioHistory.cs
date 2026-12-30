using System.Globalization;
using Newtonsoft.Json;
using Newtonsoft.Json.Serialization;

namespace DataFeed.Application.App.Brokers
{
    // ── lo que se guarda ──────────────────────────────────────────────────────────────────────────────────────

    /// <summary>Lo que se guarda en <c>portfolio_snapshots.payload</c>: el slice de un broker tal como salió del consolidado, más el MEP usado.</summary>
    public sealed class SnapshotPayload
    {
        public decimal? TotalUsd { get; set; }
        public FxView? Fx { get; set; }
        public List<ConsolidatedPositionView> Positions { get; set; } = new();
        public List<ConsolidatedCashView> Cash { get; set; } = new();
        /// <summary>Cómo se valuó el broker en esta foto (ver <see cref="PortfolioHistory.ValuationOf"/>); las fotos viejas no lo traen = 1.</summary>
        public int? Valuation { get; set; }
    }

    /// <summary>Una fila de <c>portfolio_snapshots</c> (usuario, día de NY y broker) con su payload en JSON.</summary>
    public sealed record SnapshotRecord(Guid UserId, DateOnly Date, string BrokerId, DateTime? AsOf, string? ReportDate, string Status, string Payload);

    // ── respuestas ────────────────────────────────────────────────────────────────────────────────────────────

    public sealed class SkippedBrokerView
    {
        public string Broker { get; set; } = "";
        public string Reason { get; set; } = "";
    }

    public sealed class PortfolioChangeView
    {
        public string Broker { get; set; } = "";
        public string Symbol { get; set; } = "";
        public decimal QuantityBefore { get; set; }
        public decimal QuantityAfter { get; set; }
        public decimal Difference { get; set; }
        /// <summary>alta | baja | cambio.</summary>
        public string Kind { get; set; } = "";
        [JsonProperty(NullValueHandling = NullValueHandling.Ignore)] public decimal? Price { get; set; }
        [JsonProperty(NullValueHandling = NullValueHandling.Ignore)] public string? Currency { get; set; }
        /// <summary>Diferencia de cantidad por el valor de una unidad en la foto, en USD. Aproximado.</summary>
        [JsonProperty(NullValueHandling = NullValueHandling.Ignore)] public decimal? AmountUsd { get; set; }
    }

    /// <summary>Respuesta de <c>GET /Data/Portfolio/Changes</c>.</summary>
    public sealed class PortfolioChangesResponse
    {
        [JsonProperty(NullValueHandling = NullValueHandling.Ignore)] public string? From { get; set; }
        [JsonProperty(NullValueHandling = NullValueHandling.Ignore)] public string? To { get; set; }
        public List<PortfolioChangeView> Changes { get; set; } = new();
        public List<SkippedBrokerView> Skipped { get; set; } = new();
        public string Note { get; set; } = "";
    }

    public sealed class IdleCashLineView
    {
        public string Broker { get; set; } = "";
        [JsonProperty(NullValueHandling = NullValueHandling.Ignore)] public string? Account { get; set; }
        public string Currency { get; set; } = "";
        [JsonProperty(NullValueHandling = NullValueHandling.Ignore)] public decimal? Amount { get; set; }
        [JsonProperty(NullValueHandling = NullValueHandling.Ignore)] public decimal? AmountUsd { get; set; }
        /// <summary>Fecha más vieja desde la que el monto es el mismo en las fotos seguidas (yyyy-MM-dd).</summary>
        public string UnchangedSince { get; set; } = "";
        /// <summary>Días entre <see cref="UnchangedSince"/> y la última foto.</summary>
        public int Days { get; set; }
        /// <summary>true = «al menos»: la historia no alcanza para ver el último cambio.</summary>
        public bool AtLeast { get; set; }
    }

    public sealed class BrokerCashView
    {
        public string Broker { get; set; } = "";
        public decimal CashUsd { get; set; }
    }

    /// <summary>Respuesta de <c>GET /Data/Portfolio/IdleCash</c> (y capital en efectivo por broker, paso 3 de WS-0108).</summary>
    public sealed class IdleCashResponse
    {
        [JsonProperty(NullValueHandling = NullValueHandling.Ignore)] public string? Date { get; set; }
        [JsonProperty(NullValueHandling = NullValueHandling.Ignore)] public string? HistoryFrom { get; set; }
        [JsonProperty(NullValueHandling = NullValueHandling.Ignore)] public decimal? TotalUsd { get; set; }
        public List<BrokerCashView> Brokers { get; set; } = new();
        public List<IdleCashLineView> Lines { get; set; } = new();
        public List<SkippedBrokerView> Skipped { get; set; } = new();
        public string Note { get; set; } = "";
    }

    public sealed class HistoryBrokerView
    {
        public string Broker { get; set; } = "";
        public string Status { get; set; } = "";
        [JsonProperty(NullValueHandling = NullValueHandling.Ignore)] public decimal? TotalUsd { get; set; }
    }

    public sealed class HistoryPointView
    {
        public string Date { get; set; } = "";
        /// <summary>false si algún broker cambió cómo se valúa desde su foto anterior: el salto no es rendimiento ni movimiento.</summary>
        public bool Comparable { get; set; } = true;
        [JsonProperty(NullValueHandling = NullValueHandling.Ignore)] public string? BreakNote { get; set; }
        /// <summary>Suma de los brokers con dato ese día.</summary>
        [JsonProperty(NullValueHandling = NullValueHandling.Ignore)] public decimal? TotalUsd { get; set; }
        /// <summary>false si algún broker de la foto no tuvo dato (caído o inválido): el total es de menos brokers.</summary>
        public bool Complete { get; set; }
        /// <summary>true = el MEP de esa foto está fuera de lugar. La foto queda como se guardó.</summary>
        public bool FxDoubtful { get; set; }
        [JsonProperty(NullValueHandling = NullValueHandling.Ignore)] public decimal? FxRate { get; set; }
        public List<HistoryBrokerView> Brokers { get; set; } = new();
    }

    /// <summary>Respuesta de <c>GET /Data/Portfolio/History</c>: el total en USD por día desde que se guardan las fotos.</summary>
    public sealed class PortfolioHistoryResponse
    {
        [JsonProperty(NullValueHandling = NullValueHandling.Ignore)] public string? From { get; set; }
        public List<HistoryPointView> Points { get; set; } = new();
        public string Note { get; set; } = "";
    }

    public sealed class ExposureRowView
    {
        public string Broker { get; set; } = "";
        [JsonProperty(NullValueHandling = NullValueHandling.Ignore)] public string? Account { get; set; }
        public string Symbol { get; set; } = "";
        [JsonProperty(NullValueHandling = NullValueHandling.Ignore)] public string? Type { get; set; }
        [JsonProperty(NullValueHandling = NullValueHandling.Ignore)] public decimal? Quantity { get; set; }
        /// <summary>value = valor de mercado en USD | delta = delta × cantidad × multiplicador × precio del subyacente.</summary>
        public string Method { get; set; } = "";
        public decimal ExposureUsd { get; set; }
        [JsonProperty(NullValueHandling = NullValueHandling.Ignore)] public decimal? Delta { get; set; }
        [JsonProperty(NullValueHandling = NullValueHandling.Ignore)] public decimal? Multiplier { get; set; }
        [JsonProperty(NullValueHandling = NullValueHandling.Ignore)] public decimal? UnderlyingPrice { get; set; }
    }

    public sealed class ExposureMissingView
    {
        public string Broker { get; set; } = "";
        public string Symbol { get; set; } = "";
        public string Reason { get; set; } = "";
    }

    /// <summary>Respuesta de <c>GET /Data/Portfolio/Exposure?underlying=</c>: lo expuesto a un subyacente, en vivo.</summary>
    public sealed class ExposureResponse
    {
        /// <summary>Hora de la cartera con la que se calculó (D-0022); la frescura de cada broker está en el consolidado.</summary>
        public DateTime AsOf { get; set; }
        public string Underlying { get; set; } = "";
        public decimal TotalUsd { get; set; }
        [JsonProperty(NullValueHandling = NullValueHandling.Ignore)] public decimal? PortfolioUsd { get; set; }
        [JsonProperty(NullValueHandling = NullValueHandling.Ignore)] public decimal? PctOfPortfolio { get; set; }
        public List<ExposureRowView> Rows { get; set; } = new();
        public List<ExposureMissingView> Missing { get; set; } = new();
        /// <summary>Brokers que no respondieron: con alguno acá, el total es parcial y una lista vacía no significa «no tenés».</summary>
        public List<string> Unavailable { get; set; } = new();
        public List<string> Notes { get; set; } = new();
    }

    /// <summary>Un subyacente dentro de la exposición de toda la cartera (WS-0130).</summary>
    public sealed class UnderlyingExposureView
    {
        public string Underlying { get; set; } = "";
        public decimal ExposureUsd { get; set; }
        [JsonProperty(NullValueHandling = NullValueHandling.Ignore)] public decimal? PctOfPortfolio { get; set; }
        public List<ExposureRowView> Rows { get; set; } = new();
    }

    /// <summary>Lo que no se mide en delta: bonos, letras, ON y fondos, por tipo.</summary>
    public sealed class OutsideDeltaView
    {
        public string Kind { get; set; } = "";
        public decimal ValueUsd { get; set; }
        [JsonProperty(NullValueHandling = NullValueHandling.Ignore)] public decimal? PctOfPortfolio { get; set; }
        public List<string> Symbols { get; set; } = new();
    }

    /// <summary>Respuesta de <c>GET /Data/Portfolio/Exposure</c> sin subyacente: toda la cartera, una fila por subyacente.</summary>
    public sealed class PortfolioExposureResponse
    {
        /// <summary>Hora de la cartera con la que se calculó (D-0022); la frescura de cada broker está en el consolidado.</summary>
        public DateTime AsOf { get; set; }
        [JsonProperty(NullValueHandling = NullValueHandling.Ignore)] public decimal? PortfolioUsd { get; set; }
        public decimal CashUsd { get; set; }
        [JsonProperty(NullValueHandling = NullValueHandling.Ignore)] public decimal? CashPct { get; set; }
        public List<UnderlyingExposureView> Underlyings { get; set; } = new();
        public List<OutsideDeltaView> OutsideDelta { get; set; } = new();
        public List<ExposureMissingView> Missing { get; set; } = new();
        public List<string> Notes { get; set; } = new();
    }

    // ── cálculos ──────────────────────────────────────────────────────────────────────────────────────────────

    /// <summary>
    /// Cálculos puros sobre las fotos diarias y sobre el consolidado (WS-0120): qué filas se guardan, operaciones aproximadas,
    /// efectivo ocioso, historia del total y exposición por subyacente. Sin red ni base, para probarlos con datos de prueba.
    /// </summary>
    public static class PortfolioHistory
    {
        public const string ChangesNote = "Aproximado: cambió la cantidad entre dos fotos de cierre; el precio es el de la foto, no el de la ejecución.";
        public const string IdleNote = "Efectivo de la última foto; unchangedSince es la fecha más vieja en que el monto es el mismo en fotos seguidas.";

        private static readonly JsonSerializerSettings Json = new()
        {
            ContractResolver = new CamelCasePropertyNamesContractResolver(),
            NullValueHandling = NullValueHandling.Ignore,
        };

        /// <summary>Estados que se guardan en la foto. «excluded», «soon» y «missing» no son un dato del broker y quedan afuera.</summary>
        public static bool IsSaved(string status) => status is "ok" or "partial" or "error" or "invalid";

        /// <summary>Un broker con dato real ese día: sirve para comparar.</summary>
        public static bool HasData(string status) => status is "ok" or "partial";

        public static string Format(DateOnly d) => d.ToString("yyyy-MM-dd", CultureInfo.InvariantCulture);

        /// <summary>
        /// Versión de la valuación de cada broker. Se sube cuando cambia cómo se calcula el total, no las tenencias: el historial
        /// marca ese día como no comparable en vez de mostrar el salto como rendimiento (fotos viejas sin el campo = 1).
        /// IOL 2: fondos en dólares valuados en USD (WS-0130, 14/12).
        /// </summary>
        public static int ValuationOf(string brokerId) => brokerId == "iol" ? 2 : 1;

        private static readonly Dictionary<(string Broker, int Valuation), string> ValuationNotes = new()
        {
            [("iol", 2)] = "Corrección de valuación de IOL: los fondos en dólares se valúan en dólares.",
        };

        // ── qué guardar ───────────────────────────────────────────────────────────────────────────────────────

        /// <summary>
        /// Una fila por broker del consolidado que se guarda (ok, partial, error, invalid). Un broker con error o credencial inválida
        /// queda con su estado y SIN posiciones ni efectivo: no se confunde con «vendió todo».
        /// </summary>
        public static List<SnapshotRecord> PlanRows(Guid userId, DateOnly date, ConsolidatedPortfolioResponse consolidated)
        {
            var rows = new List<SnapshotRecord>();
            foreach (var b in consolidated.Brokers.Where(b => IsSaved(b.Status)))
            {
                var payload = new SnapshotPayload { Fx = consolidated.Fx, Valuation = ValuationOf(b.Id) };
                if (HasData(b.Status))
                {
                    payload.TotalUsd = b.TotalUsd;
                    payload.Positions = consolidated.Positions.Where(p => p.Broker == b.Id).ToList();
                    payload.Cash = consolidated.Cash.Where(c => c.Broker == b.Id).ToList();
                }
                rows.Add(new SnapshotRecord(userId, date, b.Id, b.AsOf, b.ReportDate, b.Status, JsonConvert.SerializeObject(payload, Json)));
            }
            return rows;
        }

        public static SnapshotPayload ParsePayload(SnapshotRecord row)
        {
            try { return JsonConvert.DeserializeObject<SnapshotPayload>(row.Payload, Json) ?? new SnapshotPayload(); }
            catch (JsonException) { return new SnapshotPayload(); }
        }

        // ── operaciones aproximadas ───────────────────────────────────────────────────────────────────────────

        /// <summary>Cantidad con signo: en Tastytrade los cortos vienen con cantidad positiva y valor de mercado negativo.</summary>
        public static decimal SignedQuantity(ConsolidatedPositionView p)
        {
            var q = p.Quantity ?? 0m;
            return q > 0 && p.MarketValue is < 0 ? -q : q;
        }

        private sealed record Agg(decimal Quantity, ConsolidatedPositionView Sample);

        private static Dictionary<string, Agg> BySymbol(SnapshotPayload payload)
        {
            var map = new Dictionary<string, Agg>(StringComparer.OrdinalIgnoreCase);
            foreach (var p in payload.Positions)
            {
                var key = p.OptionSymbol ?? p.Symbol;
                var q = SignedQuantity(p);
                map[key] = map.TryGetValue(key, out var a) ? new Agg(a.Quantity + q, a.Sample) : new Agg(q, p);
            }
            return map;
        }

        /// <summary>Valor en USD de una unidad de la posición (ya con multiplicador, escala y moneda), o null si no se puede.</summary>
        private static decimal? UnitValueUsd(ConsolidatedPositionView p) =>
            p.MarketValueUsd is { } v && p.Quantity is { } q && q != 0 ? Math.Abs(v) / Math.Abs(q) : null;

        /// <summary>
        /// Compara dos días de fotos: por broker y símbolo, la diferencia de cantidad a precio de la foto. Sólo entran los brokers con
        /// dato (ok/partial) en las dos; el resto va en <c>Skipped</c> con el motivo, para no leer una caída como «vendió todo».
        /// </summary>
        public static PortfolioChangesResponse Changes(DateOnly fromDate, IReadOnlyList<SnapshotRecord> from, DateOnly toDate, IReadOnlyList<SnapshotRecord> to)
        {
            var response = new PortfolioChangesResponse { From = Format(fromDate), To = Format(toDate), Note = ChangesNote };
            var brokers = from.Select(r => r.BrokerId).Concat(to.Select(r => r.BrokerId)).Distinct().OrderBy(b => b, StringComparer.Ordinal);
            foreach (var broker in brokers)
            {
                var a = from.FirstOrDefault(r => r.BrokerId == broker);
                var b = to.FirstOrDefault(r => r.BrokerId == broker);
                if (a == null || !HasData(a.Status))
                {
                    response.Skipped.Add(new SkippedBrokerView { Broker = broker, Reason = a == null ? $"Sin foto el {Format(fromDate)}." : $"Sin dato el {Format(fromDate)} ({a.Status})." });
                    continue;
                }
                if (b == null || !HasData(b.Status))
                {
                    response.Skipped.Add(new SkippedBrokerView { Broker = broker, Reason = b == null ? $"Sin foto el {Format(toDate)}." : $"Sin dato el {Format(toDate)} ({b.Status})." });
                    continue;
                }

                var before = BySymbol(ParsePayload(a));
                var after = BySymbol(ParsePayload(b));
                foreach (var key in before.Keys.Union(after.Keys, StringComparer.OrdinalIgnoreCase))
                {
                    before.TryGetValue(key, out var x);
                    after.TryGetValue(key, out var y);
                    var qBefore = x?.Quantity ?? 0m;
                    var qAfter = y?.Quantity ?? 0m;
                    var diff = qAfter - qBefore;
                    if (diff == 0) continue;
                    // Precio de la foto «to»; si la posición se cerró, el de la foto «from».
                    var sample = (y ?? x)!.Sample;
                    var unit = UnitValueUsd(sample);
                    response.Changes.Add(new PortfolioChangeView
                    {
                        Broker = broker,
                        Symbol = sample.Symbol,
                        QuantityBefore = qBefore,
                        QuantityAfter = qAfter,
                        Difference = diff,
                        Kind = qBefore == 0 ? "alta" : qAfter == 0 ? "baja" : "cambio",
                        Price = sample.LastPrice,
                        Currency = sample.Currency,
                        AmountUsd = unit == null ? null : Math.Round(diff * unit.Value, 2),
                    });
                }
            }
            response.Changes = response.Changes.OrderByDescending(c => Math.Abs(c.AmountUsd ?? 0m)).ThenBy(c => c.Broker, StringComparer.Ordinal).ThenBy(c => c.Symbol, StringComparer.Ordinal).ToList();
            return response;
        }

        public static PortfolioChangesResponse NoChanges(string note) => new() { Note = note };

        // ── efectivo ocioso ───────────────────────────────────────────────────────────────────────────────────

        /// <summary>
        /// Efectivo de la última foto por broker, cuenta y moneda, y desde cuándo el monto no cambia entre fotos seguidas. Si la historia
        /// no alcanza para ver el último cambio, sale «al menos» (<c>AtLeast</c>). Un día sin dato de ese broker no cuenta como cambio.
        /// </summary>
        public static IdleCashResponse IdleCash(IReadOnlyList<SnapshotRecord> window)
        {
            var response = new IdleCashResponse { Note = IdleNote };
            if (window.Count == 0)
            {
                response.Note = "Todavía no hay fotos de la cartera: el efectivo parado se ve a partir de la primera.";
                return response;
            }
            var dates = window.Select(r => r.Date).Distinct().OrderByDescending(d => d).ToList();
            var latest = dates[0];
            response.Date = Format(latest);
            response.HistoryFrom = Format(dates[^1]);

            var parsed = window.Where(r => HasData(r.Status)).ToDictionary(r => (r.Date, r.BrokerId), ParsePayload);
            foreach (var row in window.Where(r => r.Date == latest).OrderBy(r => r.BrokerId, StringComparer.Ordinal))
            {
                if (!HasData(row.Status))
                {
                    response.Skipped.Add(new SkippedBrokerView { Broker = row.BrokerId, Reason = $"Sin dato el {Format(latest)} ({row.Status})." });
                    continue;
                }
                var payload = parsed[(row.Date, row.BrokerId)];
                response.Brokers.Add(new BrokerCashView { Broker = row.BrokerId, CashUsd = Math.Round(payload.Cash.Sum(c => c.AmountUsd ?? 0m), 2) });
                foreach (var line in payload.Cash)
                {
                    var since = latest;
                    var atLeast = true;
                    foreach (var d in dates.Skip(1))
                    {
                        if (!parsed.TryGetValue((d, row.BrokerId), out var older)) continue; // sin dato ese día: no prueba nada
                        var match = older.Cash.FirstOrDefault(c => c.Account == line.Account && string.Equals(c.Currency, line.Currency, StringComparison.OrdinalIgnoreCase));
                        if (match == null || match.Amount != line.Amount) { atLeast = false; break; }
                        since = d;
                    }
                    response.Lines.Add(new IdleCashLineView
                    {
                        Broker = row.BrokerId,
                        Account = line.Account,
                        Currency = line.Currency,
                        Amount = line.Amount,
                        AmountUsd = line.AmountUsd,
                        UnchangedSince = Format(since),
                        Days = latest.DayNumber - since.DayNumber,
                        AtLeast = atLeast,
                    });
                }
            }
            if (response.Brokers.Count > 0) response.TotalUsd = Math.Round(response.Brokers.Sum(b => b.CashUsd), 2);
            response.Lines = response.Lines.OrderByDescending(l => l.AmountUsd ?? 0m).ToList();
            if (dates.Count == 1) response.Note += " Hay una sola foto: sin historia, los días son «al menos» (atLeast).";
            return response;
        }

        // ── historia del total ────────────────────────────────────────────────────────────────────────────────

        /// <summary>Total en USD por día (suma de los brokers con dato) y por broker, desde que se guardan las fotos.</summary>
        public static PortfolioHistoryResponse History(IReadOnlyList<SnapshotRecord> window)
        {
            var response = new PortfolioHistoryResponse { Note = "Desde que se guardan las fotos diarias (cierre de Nueva York); un día con algún broker sin dato sale con complete=false. "
                + "comparable=false: ese día un broker cambió cómo se valúa (breakNote dice cuál); la diferencia con el día anterior no es rendimiento ni depósito y no se mide cruzando ese día." };
            var lastValuation = new Dictionary<string, int>();
            foreach (var day in window.GroupBy(r => r.Date).OrderBy(g => g.Key))
            {
                var point = new HistoryPointView { Date = Format(day.Key), Complete = day.All(r => HasData(r.Status)) };
                var notes = new List<string>();
                foreach (var r in day.OrderBy(r => r.BrokerId, StringComparer.Ordinal))
                {
                    var payload = HasData(r.Status) ? ParsePayload(r) : null;
                    point.Brokers.Add(new HistoryBrokerView { Broker = r.BrokerId, Status = r.Status, TotalUsd = payload?.TotalUsd });
                    if (payload == null) continue;
                    var valuation = payload.Valuation ?? 1;
                    if (lastValuation.TryGetValue(r.BrokerId, out var before) && before != valuation)
                        notes.Add(ValuationNotes.GetValueOrDefault((r.BrokerId, valuation)) ?? $"Cambió la valuación de {r.BrokerId}.");
                    lastValuation[r.BrokerId] = valuation;
                }
                foreach (var gone in lastValuation.Keys.Where(k => day.All(r => r.BrokerId != k)).OrderBy(k => k, StringComparer.Ordinal))
                {
                    point.Complete = false;
                    notes.Add($"{gone} no está en la foto de este día y antes sumaba.");
                }
                if (notes.Count > 0) { point.Comparable = false; point.BreakNote = string.Join(" ", notes); }
                var totals = point.Brokers.Where(b => b.TotalUsd != null).Select(b => b.TotalUsd!.Value).ToList();
                if (totals.Count > 0) point.TotalUsd = Math.Round(totals.Sum(), 2);
                response.Points.Add(point);
            }
            MarkDoubtfulFx(response, window);
            response.From = response.Points.FirstOrDefault()?.Date;
            if (response.Points.Count == 0) response.Note = "Todavía no hay fotos de la cartera: la historia empieza con la primera.";
            return response;
        }

        /// <summary>
        /// Marca los días cuyo MEP está fuera de lugar. Sólo importa donde hay pesos; ese día y el siguiente no son
        /// comparables con el anterior (la diferencia es del tipo de cambio roto, no rendimiento).
        /// </summary>
        private static void MarkDoubtfulFx(PortfolioHistoryResponse response, IReadOnlyList<SnapshotRecord> window)
        {
            var days = window.Where(r => HasData(r.Status)).GroupBy(r => Format(r.Date)).Select(g =>
            {
                var payloads = g.Select(ParsePayload).ToList();
                var fx = payloads.Select(p => p.Fx).FirstOrDefault(f => f is { Rate: > 0 });
                var pesos = payloads.Any(p => p.Positions.Any(x => x.Currency == "ARS" && x.MarketValue is not (null or 0m))
                    || p.Cash.Any(c => c.Currency == "ARS" && c.Amount is not (null or 0m)));
                return (Date: g.Key, Fx: fx, Pesos: pesos);
            }).Where(d => d.Fx != null).OrderBy(d => d.Date, StringComparer.Ordinal).ToList();

            var doubtful = MepCheck.DoubtfulPhotos(days.Select(d => (d.Fx!.Rate, d.Fx.Status == MepCheck.Doubtful)).ToList());
            var points = response.Points.ToDictionary(p => p.Date);
            foreach (var d in days) points[d.Date].FxRate = d.Fx!.Rate;
            foreach (var (i, note) in doubtful.OrderBy(x => x.Key))
            {
                if (!days[i].Pesos) continue;
                var at = response.Points.FindIndex(p => p.Date == days[i].Date);
                response.Points[at].FxDoubtful = true;
                Break(response.Points[at], note);
                if (at + 1 < response.Points.Count) Break(response.Points[at + 1], "El día anterior tiene el MEP dudoso.");
            }

            static void Break(HistoryPointView p, string note)
            {
                p.Comparable = false;
                if (p.BreakNote == null) p.BreakNote = note;
                else if (!p.BreakNote.Contains(note, StringComparison.Ordinal)) p.BreakNote += " " + note;
            }
        }

        // ── exposición por subyacente ─────────────────────────────────────────────────────────────────────────

        public static bool IsOption(ConsolidatedPositionView p) => p.OptionSymbol != null || p.Underlying != null;

        /// <summary>Opciones del consolidado cuyo subyacente es <paramref name="underlying"/>.</summary>
        public static List<ConsolidatedPositionView> OptionsOn(ConsolidatedPortfolioResponse consolidated, string underlying) =>
            consolidated.Positions.Where(p => IsOption(p) && string.Equals(p.Underlying, underlying, StringComparison.OrdinalIgnoreCase)).ToList();

        /// <summary>
        /// Exposición al subyacente: acciones, ETF y CEDEAR del mismo ticker por su valor en USD; opciones por delta × cantidad (con signo) ×
        /// multiplicador × precio del subyacente. <paramref name="deltas"/> es por símbolo OCC (de GaleCore, nunca del broker); una opción sin delta,
        /// sin OCC, sin multiplicador, sin precio del subyacente o que no esté en USD se lista en <c>Missing</c> y no suma.
        /// </summary>
        /// <summary>Se mide en delta: acciones, ETF, CEDEAR y opciones. Bonos, letras, ON y fondos quedan aparte.</summary>
        public static bool InDelta(ConsolidatedPositionView p) =>
            IsOption(p) || UnifiedOverview.KindOf(p.Broker, p.Type) is "Acción/ETF" or "CEDEAR" or "Acción";

        /// <summary>Subyacente de una posición en delta: el de la opción o el propio símbolo (un CEDEAR va con su acción de EE. UU.).</summary>
        public static string UnderlyingOf(ConsolidatedPositionView p) => (IsOption(p) ? p.Underlying ?? p.Symbol : p.Symbol).Trim().ToUpperInvariant();

        /// <summary>
        /// Exposición de toda la cartera (WS-0130): una fila por subyacente con el mismo cálculo que <see cref="Exposure"/>;
        /// bonos, letras, ON y fondos por tipo, fuera del delta; y el efectivo aparte.
        /// </summary>
        /// <param name="prices">Precio de cada subyacente con opciones; los demás no lo necesitan.</param>
        public static PortfolioExposureResponse ExposureAll(ConsolidatedPortfolioResponse consolidated,
            IReadOnlyDictionary<string, decimal?> deltas, IReadOnlyDictionary<string, decimal?> prices)
        {
            var portfolio = consolidated.TotalUsd;
            decimal? Pct(decimal v) => portfolio is > 0 ? Math.Round(v / portfolio.Value * 100m, 2) : null;
            var response = new PortfolioExposureResponse { AsOf = consolidated.AsOf, PortfolioUsd = portfolio };

            foreach (var p in consolidated.Positions.Where(p => IsOption(p) && p.Underlying == null))
                response.Missing.Add(new ExposureMissingView { Broker = p.Broker, Symbol = p.Symbol, Reason = "Opción sin subyacente." });
            var underlyings = consolidated.Positions.Where(p => InDelta(p) && (!IsOption(p) || p.Underlying != null))
                .Select(UnderlyingOf).Distinct().ToList();
            foreach (var u in underlyings)
            {
                var one = Exposure(u, consolidated, deltas, prices.TryGetValue(u, out var px) ? px : null);
                response.Missing.AddRange(one.Missing);
                if (one.Rows.Count == 0) continue;
                response.Underlyings.Add(new UnderlyingExposureView { Underlying = u, ExposureUsd = one.TotalUsd, PctOfPortfolio = Pct(one.TotalUsd), Rows = one.Rows });
            }
            response.Underlyings = response.Underlyings.OrderByDescending(x => Math.Abs(x.ExposureUsd)).ToList();

            foreach (var g in consolidated.Positions.Where(p => !InDelta(p)).GroupBy(p => UnifiedOverview.KindOf(p.Broker, p.Type)))
            {
                foreach (var p in g.Where(p => p.MarketValueUsd == null))
                    response.Missing.Add(new ExposureMissingView { Broker = p.Broker, Symbol = p.Symbol, Reason = "Sin valor en USD." });
                var value = Math.Round(g.Sum(p => p.MarketValueUsd ?? 0m), 2);
                response.OutsideDelta.Add(new OutsideDeltaView { Kind = g.Key, ValueUsd = value, PctOfPortfolio = Pct(value), Symbols = g.Select(p => p.Symbol).Distinct().ToList() });
            }
            response.OutsideDelta = response.OutsideDelta.OrderByDescending(x => x.ValueUsd).ToList();

            response.CashUsd = Math.Round(consolidated.Cash.Sum(c => c.AmountUsd ?? 0m), 2);
            response.CashPct = Pct(response.CashUsd);

            response.Notes.Add("Acciones, ETF y CEDEAR por valor de mercado en USD; opciones por delta × cantidad × multiplicador × precio del subyacente (delta de GaleCore).");
            response.Notes.Add("Bonos, letras, ON y fondos no se miden en delta: van aparte, por tipo y por valor.");
            if (response.Missing.Count > 0) response.Notes.Add("Lo que está en «missing» no suma: falta algún dato para calcularlo.");
            foreach (var b in consolidated.Brokers.Where(b => b.Status is "error" or "invalid"))
                response.Notes.Add($"{b.Name} no respondió: su parte no está incluida.");
            return response;
        }

        public static ExposureResponse Exposure(string underlying, ConsolidatedPortfolioResponse consolidated,
            IReadOnlyDictionary<string, decimal?> deltas, decimal? underlyingPrice)
        {
            var response = new ExposureResponse { AsOf = consolidated.AsOf, Underlying = underlying, PortfolioUsd = consolidated.TotalUsd };
            foreach (var p in consolidated.Positions)
            {
                if (IsOption(p))
                {
                    if (!string.Equals(p.Underlying, underlying, StringComparison.OrdinalIgnoreCase)) continue;
                    string? reason = null;
                    decimal? delta = null;
                    if (p.OptionSymbol == null) reason = "Sin símbolo OCC para pedir el delta.";
                    else if (!deltas.TryGetValue(p.OptionSymbol, out delta) || delta == null) reason = "GaleCore no devolvió el delta.";
                    else if (underlyingPrice is not > 0) reason = "Sin precio del subyacente en GaleCore.";
                    else if (p.Multiplier is not > 0) reason = "Sin multiplicador.";
                    else if (!string.Equals(p.Currency, "USD", StringComparison.OrdinalIgnoreCase)) reason = "Moneda distinta de USD.";
                    if (reason != null)
                    {
                        response.Missing.Add(new ExposureMissingView { Broker = p.Broker, Symbol = p.Symbol, Reason = reason });
                        continue;
                    }
                    var exposure = delta!.Value * SignedQuantity(p) * p.Multiplier!.Value * underlyingPrice!.Value;
                    response.Rows.Add(new ExposureRowView
                    {
                        Broker = p.Broker, Account = p.Account, Symbol = p.Symbol, Type = p.Type, Quantity = SignedQuantity(p), Method = "delta",
                        ExposureUsd = Math.Round(exposure, 2), Delta = delta, Multiplier = p.Multiplier, UnderlyingPrice = underlyingPrice,
                    });
                }
                else if (string.Equals(p.Symbol, underlying, StringComparison.OrdinalIgnoreCase))
                {
                    if (p.MarketValueUsd is not { } value)
                    {
                        response.Missing.Add(new ExposureMissingView { Broker = p.Broker, Symbol = p.Symbol, Reason = "Sin valor en USD." });
                        continue;
                    }
                    response.Rows.Add(new ExposureRowView
                    {
                        Broker = p.Broker, Account = p.Account, Symbol = p.Symbol, Type = p.Type, Quantity = SignedQuantity(p), Method = "value", ExposureUsd = value,
                    });
                }
            }
            response.TotalUsd = Math.Round(response.Rows.Sum(r => r.ExposureUsd), 2);
            if (consolidated.TotalUsd is > 0) response.PctOfPortfolio = Math.Round(response.TotalUsd / consolidated.TotalUsd.Value * 100m, 2);
            response.Rows = response.Rows.OrderByDescending(r => Math.Abs(r.ExposureUsd)).ToList();
            response.Notes.Add("Acciones, ETF y CEDEAR por valor de mercado en USD; opciones por delta × cantidad × multiplicador × precio del subyacente (delta de GaleCore).");
            if (response.Missing.Count > 0) response.Notes.Add("Lo que está en «missing» no suma: falta algún dato para calcularlo.");
            foreach (var b in consolidated.Brokers.Where(b => b.Status is "error" or "invalid"))
            {
                response.Unavailable.Add(b.Name);
                response.Notes.Add($"{b.Name} no respondió: su parte no está incluida.");
            }
            return response;
        }
    }
}
