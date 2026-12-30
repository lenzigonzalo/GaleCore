using System.Text;
using System.Text.Json;
using DataFeed.Application.App.Runtime;

namespace DataFeed.Application.App.Trade;

/// <summary>
/// De Paper a la entrada propia de la revisión (WS-0157). Es lo único que conoce los dos lados. Lee las fotos del registro por el contrato publicado de
/// <c>paper/evidence.jsonl</c> (versión 2; de los renglones viejos toma lo que traen) y no por sus clases, así el registro puede crecer sin tocar las cuentas.
/// </summary>
public static class PositionReviewAdapter
{
    /// <summary>Más lejos que esto de la ejecución, una foto ya no es la de esa ejecución.</summary>
    public static readonly TimeSpan PhotoReach = TimeSpan.FromMinutes(10);

    /// <summary>Las de Paper con la salida por tiempo de esta posición. Si eligió una fecha, no hay otro límite; sin regla guardada, los 21 días.</summary>
    private static ReviewRules Rules(PaperPosition p) => p.Thesis.Exit is not { } x || p.ExitPlan is not { } plan ? ReviewRules.Paper
        : ReviewRules.Paper with { ExitDte = x.Kind == "fecha" ? null : new PaperExitPlan(null, x.On, x.On).Dte(p.Position.Legs.Select(l => l.Expiration).OfType<string>().Min(StringComparer.Ordinal)!), ExitRule = x.Name, ExitVersion = x.Version, ExitText = x.Text };

    public static (ReviewPosition Position, List<string> Notes) FromPaper(PaperPosition p, IEnumerable<string> evidence)
    {
        var s = p.Position; var notes = new List<string>(); var legs = s.Legs.Select(l => new ReviewLeg(l.Side, l.Quantity ?? 1, 100, l.Type, l.Strike, l.Expiration)).ToList(); var costs = p.Costs;
        bool closed = s.Status == "CLOSED"; DateTime entryAt = p.Entry == null ? s.EntryAt : PaperExecutions.At(p.Entry, s.EntryAt); DateTime? exitAt = !closed || s.ExitAt is not DateTime x ? null : p.Exit == null ? x : PaperExecutions.At(p.Exit, x);
        if (p.EstimatedEntry != null) notes.Add("El precio de entrada es una estimación: IBKR confirmó la posición pero no el precio exacto.");
        if (closed && p.ResultNote != null) notes.Add("El resultado lo cargó el trader en dólares: no hay precio de cierre con qué repartirlo.");
        var refs = new[] { p.OrderRef, p.Entry?.Ref, p.Exit?.Ref }.OfType<string>().ToHashSet(); var photos = new List<(string Moment, string? Kind, ReviewSnapshot Photo)>(); int broken = 0;
        foreach (var line in evidence)
            try
            {
                using var d = JsonDocument.Parse(line); var r = d.RootElement;
                if ((Text(r, "positionId") is not { } id || id != s.PositionId) && (Text(r, "orderRef") is not { } o || !refs.Contains(o))) continue;
                if (Photo(r, legs) is { } photo) photos.Add((Text(r, "moment") ?? "", Text(r, "kind"), photo));
            }
            catch (Exception e) when (e is JsonException or InvalidOperationException or FormatException) { broken++; }
        if (broken > 0) notes.Add($"{broken} renglones del registro no se pueden leer y no se usaron.");
        ReviewSnapshot? Near(DateTime? at, Func<string, string?, bool> moment) => at is not DateTime t ? null
            : photos.Where(f => moment(f.Moment, f.Kind) && (f.Photo.At - t).Duration() <= PhotoReach).OrderBy(f => ReviewPricing.Read(legs, f.Photo, new()) == null).ThenBy(f => (f.Photo.At - t).Duration()).Select(f => f.Photo).FirstOrDefault();
        var entry = Near(entryAt, (m, k) => k != "close" && m is "decidir" or "enviar" or "abrir"); var exit = Near(exitAt, (m, _) => m is "cerrar" or "preparar cierre" or "evaluar salida" or "seguimiento");
        // Una por rueda alcanza para repartir el resultado: la última completa de cada día.
        var path = photos.Where(f => f.Moment is "seguimiento" or "evaluar salida" && f.Photo.At > entryAt && (exitAt == null || f.Photo.At < exitAt) && ReviewPricing.Read(legs, f.Photo, new()) != null)
            .GroupBy(f => TradeMarket.TodayNy(f.Photo.At)).Select(g => g.MaxBy(f => f.Photo.At).Photo).OrderBy(f => f.At).ToList();
        return (new()
        {
            Id = s.PositionId, World = p.Broker, Legs = legs, Entry = new(entryAt, s.EntryCredit * 100, costs.EntryUsd, costs.EntryReal), AssumedExitFeeUsd = ShadowFillSimulator.OrderCost(s, TradeStructures.Terms),
            Exit = !closed ? null : new(exitAt, p.ResultNote == null && s.ExitDebit is double debit ? -debit * 100 : null, costs.ExitUsd, costs.ExitReal), DeclaredNetUsd = closed && (p.ResultNote != null || s.ExitDebit == null) ? s.RealizedPnl : null, ExitReason = s.ExitReason, ChosenExit = p.Thesis.ExitOn, BookNetUsd = closed || s.ValuationProblems?.Count > 0 ? null : s.UnrealizedPnl, Rules = Rules(p),
            Thesis = new(p.Thesis.Summary, p.Thesis.InvalidIf, Array.Empty<ThesisCondition>()), EntryPhoto = entry, ExitPhoto = exit, Path = path,
        }, notes);
    }

    /// <summary>Los pasos del cierre que quedaron guardados: cuándo GaleCore vio la regla cumplida, cuándo preparó la orden, cuándo salió y cuándo se ejecutó.</summary>
    public static (List<ClosingStep> Steps, List<string> Missing) Sequence(PaperPosition p, IEnumerable<string> evidence)
    {
        var steps = new List<ClosingStep>(); var missing = new List<string>(); var s = p.Position;
        if (s.Status != "CLOSED" || p.ResultNote != null || p.Exit is not { } exit) { missing.Add("La secuencia del cierre: no la cerró una orden de GaleCore."); return (steps, missing); }
        double? Net(double? credit) => credit is double c && p.EstimatedEntry == null ? Math.Round((s.EntryCredit + c) * 100 - p.Costs.TotalUsd, 2) : null;
        var rows = new List<(string Moment, string? Reason, DateTime At, double? Market, double? Limit)>();
        foreach (var line in evidence)
            try { using var d = JsonDocument.Parse(line); var r = d.RootElement; if (Text(r, "positionId") == s.PositionId && Date(r, "at") is DateTime at && at <= exit.SentAt.AddSeconds(1)) rows.Add((Text(r, "moment") ?? "", Text(r, "reason"), at, Number(r, "netAtMarket"), Number(r, "limit"))); }
            catch (Exception e) when (e is JsonException or InvalidOperationException or FormatException) { }
        bool rule = s.ExitReason is "STOP_LOSS" or "TAKE_PROFIT" or "TIME_EXIT" or "ASSIGNMENT_RISK";
        var seen = rows.Where(r => r.Moment == "evaluar salida" && r.Reason == s.ExitReason).OrderBy(r => r.At).Select(r => ((DateTime At, double? Market)?)(r.At, r.Market)).FirstOrDefault();
        if (rule && seen is { } f) steps.Add(new(f.At, "GaleCore vio la regla cumplida", Net(f.Market))); else if (rule) missing.Add("Cuándo se cumplió la regla: no quedó guardado.");
        var ready = rows.Where(r => r.Moment == "preparar cierre").OrderBy(r => r.At).Select(r => ((DateTime At, double? Limit)?)(r.At, r.Limit)).LastOrDefault();
        if (ready is { } q) steps.Add(new(q.At, "Cierre preparado", Net(q.Limit))); else missing.Add("Cuándo se preparó el cierre: no quedó guardado.");
        steps.Add(new(exit.SentAt, "Orden enviada, a su límite", Net(exit.LimitCredit)));
        if (PaperExecutions.Valid(exit).Select(x => x.ExecutedAt).Max() is DateTime done) steps.Add(new(done, "Ejecutada", s.RealizedPnl)); else missing.Add("La hora de ejecución: el bróker no la informó.");
        if (rule) missing.Add("Lo que pasó con el precio entre una lectura y la siguiente: no se guarda.");
        return (steps, missing);
    }

    /// <summary>La lectura de ahora. Falta de SPY o de una pata queda en null: nunca el último cierre.</summary>
    public static ReviewSnapshot Photo(IReadOnlyList<ReviewLeg> legs, IReadOnlyDictionary<string, TradeChain> chains)
    {
        var first = chains.Values.First(); var at = chains.Values.Select(c => c.AsOf ?? default).Min();
        return new(at, first.SpotIsClose ? null : first.Spot, legs.Select(l => l.IsStock ? null : chains.TryGetValue(l.Expiration!, out var c) ? Quote(l, c) : null).ToList(), "tastytrade/dxlink", TradeMarket.Phase(at) == "abierto");
    }

    public static ReviewQuote? Quote(ReviewLeg l, TradeChain chain)
    {
        OptionRow? Row(string type) => chain.Rows.FirstOrDefault(r => r.Strike == l.Strike && r.Type == type);
        var own = Row(l.Type == "PUT" ? "P" : "C"); var pair = Row(l.Type == "PUT" ? "C" : "P");
        return own == null ? null : new(own.Bid, own.Ask, own.Iv, own.QuotedAt, pair?.Bid, pair?.Ask);
    }

    /// <summary>Los renglones del registro que nombran la posición o sus órdenes, también en los archivos ya archivados después de abrirla: el nombre
    /// lleva la fecha en que se guardó. Lee sin frenar al que escribe. De lo más nuevo a lo más viejo y con tope: <c>Complete</c> false si no entró todo.</summary>
    public static (List<string> Lines, bool Complete) Evidence(string folder, PaperPosition p, CancellationToken ct = default, long maxBytes = 100L * 1024 * 1024, int maxLines = 20_000)
    {
        var keys = new[] { p.Position.PositionId, p.OrderRef, p.Entry?.Ref, p.Exit?.Ref }.Where(k => !string.IsNullOrEmpty(k)).Select(k => $"\"{k}\"").ToList(); var lines = new List<string>(); long bytes = 0;
        if (!Directory.Exists(folder)) return (lines, true);
        foreach (var file in Directory.EnumerateFiles(folder, "evidence*.jsonl").OrderByDescending(f => f, StringComparer.Ordinal))
        {
            if (DateTime.TryParseExact(Path.GetFileNameWithoutExtension(file).Split('-')[^1], "yyyyMMddHHmmss", System.Globalization.CultureInfo.InvariantCulture, System.Globalization.DateTimeStyles.None, out var saved) && saved < p.Position.EntryAt.AddDays(-1)) continue;
            using var stream = new FileStream(file, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete);
            if ((bytes += stream.Length) > maxBytes) return (lines, false);
            using var reader = new StreamReader(stream, Encoding.UTF8);
            while (reader.ReadLine() is { } line)
            {
                ct.ThrowIfCancellationRequested();
                if (!keys.Any(k => line.Contains(k, StringComparison.Ordinal))) continue;
                if (lines.Count >= maxLines) return (lines, false);
                lines.Add(line);
            }
        }
        return (lines, true);
    }

    private static ReviewSnapshot? Photo(JsonElement r, IReadOnlyList<ReviewLeg> legs)
    {
        DateTime? at = Date(r, "readAt") ?? Date(r, "at"); if (at is not DateTime t || !r.TryGetProperty("legs", out var rows) || rows.ValueKind != JsonValueKind.Array || rows.GetArrayLength() == 0) return null;
        string? common = Text(r, "expiration"); JsonElement pairs = r.TryGetProperty("pairs", out var x) ? x : default;
        JsonElement? Find(JsonElement list, string type, ReviewLeg l) => list.ValueKind != JsonValueKind.Array ? null
            : list.EnumerateArray().Where(q => Text(q, "type") == type && Number(q, "strike") == l.Strike && (Text(q, "expiration") ?? common) == l.Expiration).Select(q => (JsonElement?)q).FirstOrDefault();
        return new(t, Number(r, "spot"), legs.Select(l =>
        {
            if (l.IsStock || Find(rows, l.Type, l) is not { } q) return null;
            string other = l.Type == "PUT" ? "CALL" : "PUT"; var pair = Find(pairs, other, l) ?? Find(rows, other, l);
            return new ReviewQuote(Number(q, "bid"), Number(q, "ask"), Number(q, "iv"), Date(q, "quotedAt"), pair is { } b ? Number(b, "bid") : null, pair is { } c ? Number(c, "ask") : null);
        }).ToList(), Text(r, "source") ?? "registro de Paper", TradeMarket.Phase(t) == "abierto");
    }

    private static string? Text(JsonElement e, string name) => e.TryGetProperty(name, out var v) && v.ValueKind == JsonValueKind.String ? v.GetString() : null;
    private static double? Number(JsonElement e, string name) => e.TryGetProperty(name, out var v) && v.ValueKind == JsonValueKind.Number ? v.GetDouble() : null;
    private static DateTime? Date(JsonElement e, string name) => Text(e, name) is { } s && DateTimeOffset.TryParse(s, System.Globalization.CultureInfo.InvariantCulture, System.Globalization.DateTimeStyles.AssumeUniversal, out var d) ? d.UtcDateTime : null;
}
