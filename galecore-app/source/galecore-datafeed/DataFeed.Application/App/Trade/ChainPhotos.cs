using System.Collections.Concurrent;
using System.Globalization;
using System.Text.Json.Serialization;
using System.Text.RegularExpressions;
using DataFeed.Application.App.Shared;
using Microsoft.Extensions.Configuration;
using Parquet.Serialization;

namespace DataFeed.Application.App.Trade;

/// <summary>Las columnas que se leen de la foto de la cadena. Los nombres los fija el capturador (WS-0155).</summary>
public sealed class PhotoRow
{
    [JsonPropertyName("symbol")] public string Symbol { get; set; } = "";
    [JsonPropertyName("side")] public string Side { get; set; } = "";
    [JsonPropertyName("expiration")] public string Expiration { get; set; } = "";
    [JsonPropertyName("settlement")] public string Settlement { get; set; } = "";
    [JsonPropertyName("strike")] public float Strike { get; set; }
    [JsonPropertyName("multiplier")] public int Multiplier { get; set; }
    [JsonPropertyName("bid")] public float? Bid { get; set; }
    [JsonPropertyName("ask")] public float? Ask { get; set; }
    [JsonPropertyName("iv")] public float? Iv { get; set; }
    [JsonPropertyName("delta")] public float? Delta { get; set; }
    [JsonPropertyName("oi")] public int? Oi { get; set; }
    [JsonPropertyName("oi_day_id")] public int? OiDayId { get; set; }
    [JsonPropertyName("spot_bid")] public float? SpotBid { get; set; }
    [JsonPropertyName("spot_ask")] public float? SpotAsk { get; set; }
    [JsonPropertyName("batch_utc_ms")] public long? BatchUtcMs { get; set; }
}

/// <summary>
/// Una foto guardada. <c>Session</c>: la rueda a la que corresponde. <c>MarketOpen</c> false: se tomó con la bolsa cerrada y no sirve como precio.
/// <c>From</c>–<c>To</c>: el barrido tarda minutos, las patas no son simultáneas.
/// </summary>
public record PhotoInfo(string Id, string Session, bool MarketOpen, DateTime? From, DateTime? To, int Contracts, int Expirations, long Bytes, double? SpotLow, double? SpotHigh, double QuotedPct, string? OiDate, string? Problem);

public record PhotoContract(string Symbol, string Type, double Strike, double? Bid, double? Ask, double? Iv, double? Delta, int? OpenInterest);

/// <summary>Seguimiento de las mismas patas en cada foto. <c>Close</c>: débito por acción de cerrarla; null si falta una pata, y <c>Missing</c> dice cuál.</summary>
public record PhotoFollow(string Id, string Session, bool MarketOpen, double? Close, double? Mid, double? Spot, List<PhotoContract> Legs, List<string> Missing);

/// <summary>
/// Lee las fotos de la cadena de SPY que ya guardó el capturador. No captura, no escribe y no pide nada afuera. Los archivos se eligen de la lista
/// de la carpeta, nunca por una ruta que llegue de afuera.
/// </summary>
public class ChainPhotos(IConfiguration config)
{
    private const int MaxPhotos = 260, MaxFollow = 25; private const long MaxBytes = 20 * 1024 * 1024;
    private static readonly Regex Stamp = new(@"(20\d\d)-?(\d\d)-?(\d\d)(?:_(\d\d)(\d\d)(\d\d)Z)?");
    private readonly SemaphoreSlim _reading = new(1, 1);
    private readonly ConcurrentDictionary<string, (DateTime Written, PhotoInfo Info)> _infos = new();
    private (string Id, DateTime Written, IList<PhotoRow> Rows)? _last;

    public string? Folder => config["Trade:PhotosDirectory"] is { Length: > 0 } d ? d : config["Trade:DataDirectory"] is { Length: > 0 } t ? Path.Combine(Path.GetDirectoryName(t.TrimEnd('/', '\\'))!, "chain-snapshots") : null;

    private List<FileInfo> Files() => Folder is { } d && Directory.Exists(d) ? new DirectoryInfo(d).EnumerateFiles("*.parquet", SearchOption.AllDirectories).Where(f => Stamp.IsMatch(f.Name)).OrderByDescending(f => f.Name, StringComparer.Ordinal).Take(MaxPhotos).ToList() : new();

    private async Task<IList<PhotoRow>> RowsAsync(FileInfo f, CancellationToken ct)
    {
        if (_last is { } hit && hit.Id == f.Name && hit.Written == f.LastWriteTimeUtc) return hit.Rows;
        if (f.Length > MaxBytes) throw new InvalidDataException("el archivo supera el tamaño esperado");
        await using var s = new FileStream(f.FullName, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete);
        var rows = (await ParquetSerializer.DeserializeAsync<PhotoRow>(s, cancellationToken: ct)).Data;
        _last = (f.Name, f.LastWriteTimeUtc, rows);   // una sola en memoria: unas 9.000 filas
        return rows;
    }

    private static DateTime? Time(long? ms) => ms is long v ? DateTimeOffset.FromUnixTimeMilliseconds(v).UtcDateTime : null;

    private async Task<PhotoInfo> InfoAsync(FileInfo f, CancellationToken ct)
    {
        if (_infos.TryGetValue(f.Name, out var known) && known.Written == f.LastWriteTimeUtc) return known.Info;
        var m = Stamp.Match(f.Name); PhotoInfo info;
        try
        {
            var rows = await RowsAsync(f, ct); DateTime? from = Time(rows.Min(r => r.BatchUtcMs)), to = Time(rows.Max(r => r.BatchUtcMs));
            DateTime? named = m.Groups[4].Success ? new DateTime(int.Parse(m.Groups[1].Value), int.Parse(m.Groups[2].Value), int.Parse(m.Groups[3].Value), int.Parse(m.Groups[4].Value), int.Parse(m.Groups[5].Value), int.Parse(m.Groups[6].Value), DateTimeKind.Utc) : null;
            var session = (from ?? named) is DateTime t ? TradeMarket.TodayNy(t).ToString("yyyy-MM-dd") : $"{m.Groups[1].Value}-{m.Groups[2].Value}-{m.Groups[3].Value}";
            bool open = from is DateTime a && to is DateTime b && TradeMarket.Phase(a) == "abierto" && TradeMarket.Phase(b) == "abierto"; int? day = rows.Max(r => r.OiDayId);
            int quoted = rows.Count(r => r.Bid is >= 0 && r.Ask is > 0 && r.Ask >= r.Bid);
            string? problem = rows.Count == 0 ? "La foto está vacía." : f.Name.Contains("partial") ? "Quedó incompleta." : rows.Select(r => r.Symbol).Distinct().Count() < rows.Count ? "Tiene contratos repetidos." : null;
            info = new(f.Name, session, open, from, to, rows.Count, rows.Select(r => r.Expiration).Distinct().Count(), f.Length, rows.Min(r => r.SpotBid), rows.Max(r => r.SpotAsk), rows.Count == 0 ? 0 : Math.Round(100.0 * quoted / rows.Count, 1),
                day is int o ? new DateOnly(1970, 1, 1).AddDays(o).ToString("yyyy-MM-dd") : null, problem);
        }
        catch (Exception ex) when (ex is not OperationCanceledException)
        {
            info = new(f.Name, $"{m.Groups[1].Value}-{m.Groups[2].Value}-{m.Groups[3].Value}", false, null, null, 0, 0, f.Length, null, null, 0, null, "No se puede leer: el archivo está incompleto o dañado.");
            if (ex.GetType() == typeof(IOException)) return info;   // en uso por otro programa: se vuelve a leer la próxima vez
        }
        _infos[f.Name] = (f.LastWriteTimeUtc, info);
        return info;
    }

    public async Task<List<PhotoInfo>> ListAsync(CancellationToken ct)
    {
        await _reading.WaitAsync(ct);
        try { var list = new List<PhotoInfo>(); foreach (var f in Files()) list.Add(await InfoAsync(f, ct)); return list; }
        finally { _reading.Release(); }
    }

    /// <summary>Ruedas sin ninguna foto con la bolsa abierta, desde la primera que hay hasta la última terminada.</summary>
    public static List<string> Gaps(IEnumerable<PhotoInfo> photos, DateOnly today)
    {
        var good = photos.Where(p => p.MarketOpen && p.Problem == null).Select(p => p.Session).ToHashSet(); var gaps = new List<string>();
        if (good.Count == 0) return gaps;
        for (var d = DateOnly.ParseExact(good.Min()!, "yyyy-MM-dd", CultureInfo.InvariantCulture); d < today; d = d.AddDays(1))
            if (d.DayOfWeek is not (DayOfWeek.Saturday or DayOfWeek.Sunday) && NyseCalendar.Kind(d) != NyseDay.Closed && !good.Contains(d.ToString("yyyy-MM-dd"))) gaps.Add(d.ToString("yyyy-MM-dd"));
        return gaps;
    }

    /// <summary>
    /// Las mismas patas, por contrato, en cada foto desde <paramref name="from"/>: aunque ya no sean las del centro. Una foto por rueda, la última. Una
    /// pata que no está es un hueco, no un cero, y nunca se cambia por otro strike.
    /// </summary>
    public async Task<List<PhotoFollow>> FollowAsync(string expiration, IReadOnlyList<StructureLeg> legs, string from, CancellationToken ct)
    {
        await _reading.WaitAsync(ct);
        try
        {
            var infos = new List<(FileInfo File, PhotoInfo Info)>(); foreach (var f in Files()) infos.Add((f, await InfoAsync(f, ct)));
            var wanted = infos.Where(x => x.Info.Contracts > 0 && string.CompareOrdinal(x.Info.Session, from) >= 0 && string.CompareOrdinal(x.Info.Session, expiration) <= 0)
                .GroupBy(x => x.Info.Session).Select(g => g.OrderByDescending(x => x.Info.MarketOpen).ThenByDescending(x => x.Info.To).First()).OrderBy(x => x.Info.Session, StringComparer.Ordinal).Take(MaxFollow).ToList();
            var result = new List<PhotoFollow>();
            foreach (var (file, info) in wanted)
            {
                var rows = await RowsAsync(file, ct); var found = new List<PhotoContract>(); var missing = new List<string>(); double close = 0, mid = 0;
                foreach (var l in legs)
                {
                    var r = rows.FirstOrDefault(x => x.Expiration == expiration && x.Side == l.Type && Math.Abs(x.Strike - l.Strike) < 0.001 && x.Settlement != "AM" && x.Multiplier == 100); string name = $"{l.Strike:0.##}{l.Type}";
                    if (r == null) { missing.Add(name + " no está en la foto"); continue; }
                    found.Add(new(r.Symbol, r.Side, l.Strike, Price(r.Bid), Price(r.Ask), Price(r.Iv, 4), Price(r.Delta, 4), r.Oi));
                    if (!(r.Bid is >= 0 && r.Ask is > 0 && r.Ask >= r.Bid)) { missing.Add(name + " no cotiza"); continue; }
                    bool buying = l.Side == "SELL"; close += buying ? r.Ask!.Value : -r.Bid!.Value; mid += (buying ? 1 : -1) * (r.Bid!.Value + r.Ask!.Value) / 2;
                }
                double? spot = rows.Select(r => (double?)(r.SpotBid + r.SpotAsk) / 2).LastOrDefault(x => x != null);
                result.Add(new(info.Id, info.Session, info.MarketOpen, missing.Count == 0 ? Math.Round(close, 2) : null, missing.Count == 0 ? Math.Round(mid, 3) : null, spot is double s ? Math.Round(s, 2) : null, found, missing));
            }
            return result;
        }
        finally { _reading.Release(); }
    }

    private static double? Price(float? v, int digits = 2) => v is float x && float.IsFinite(x) ? Math.Round(x, digits) : null;
}
