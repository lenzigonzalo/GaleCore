using System.Text;
using System.Text.Json;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.Logging;

namespace DataFeed.Application.App.Trade;

/// <summary>
/// Los archivos de GaleCore Trade en <c>Trade:DataDirectory</c>. Todo con tope: el estado de una rueda pesa unos KB y se guarda uno por
/// día; la bitácora corta en <see cref="JournalMaxBytes"/>. Sin carpeta configurada no se guarda nada.
/// </summary>
public class TradeFiles(IConfiguration config, ILogger<TradeFiles> logger)
{
    public const long JournalMaxBytes = 20 * 1024 * 1024;
    public const int DailyMaxFiles = 800;
    public static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web);
    private readonly object _lock = new();

    public string? Root => string.IsNullOrWhiteSpace(config["Trade:DataDirectory"]) ? null : config["Trade:DataDirectory"];

    /// <summary>Quién es el dueño del libro Paper, si lo dice la configuración de esta PC.</summary>
    public string? PaperOwner => config[Trade.PaperOwner.Setting];

    public string? Folder(string name)
    {
        if (Root == null) return null;
        var d = Path.Combine(Root, name);
        Directory.CreateDirectory(d);
        return d;
    }

    /// <summary>Lo que hace falta para tener historia propia: medidas, situaciones y resumen de la cadena. Sin series, que se recalculan.</summary>
    public void SaveDaily(TradeState s, TradeChain? chain)
    {
        // Sólo la rueda terminada: un valor de media rueda ensuciaría la historia.
        if (s.MarketPhase != "después" || s.Session == null || chain == null) return;
        try
        {
            if (Folder("daily") is not { } dir) return;
            var file = Path.Combine(dir, s.Session + ".json");
            if (File.Exists(file) || Directory.EnumerateFiles(dir, "*.json").Count() >= DailyMaxFiles) return;
            Write(file, new
            {
                session = s.Session, savedAt = s.GeneratedAt, spot = s.Spot, metrics = s.Metrics.Select(m => new { m.Id, m.Value, m.Percentile }),
                situations = s.Situations.Select(x => new { x.Id, x.Percentile, x.New, x.SessionsActive }), term = s.Term, move = s.Move, chain = chain.Expiry,
                health = s.Health,
            });
        }
        catch (Exception ex) { logger.LogWarning(ex, "GaleCore Trade: no se guardó el estado del día"); }
    }

    /// <summary>Asimetría a delta 25 del vencimiento de 30 a 45 días en cada rueda guardada: la historia propia, que el proveedor no da.</summary>
    public List<(string Session, double? Put, double? Call)> SkewHistory()
    {
        var r = new List<(string, double?, double?)>();
        if (Root == null || Folder("daily") is not { } dir) return r;
        foreach (var file in Directory.EnumerateFiles(dir, "*.json").OrderBy(f => f, StringComparer.Ordinal))
            try
            {
                using var d = JsonDocument.Parse(Shared(file, long.MaxValue));
                if (!d.RootElement.TryGetProperty("chain", out var c) || c.ValueKind != JsonValueKind.Object) continue;
                double? V(string n) => c.TryGetProperty(n, out var v) && v.ValueKind == JsonValueKind.Number ? v.GetDouble() : null;
                r.Add((Path.GetFileNameWithoutExtension(file), V("putSkew"), V("callSkew")));
            }
            catch (Exception ex) when (ex is JsonException or IOException) { logger.LogWarning(ex, "GaleCore Trade: rueda guardada ilegible {File}", Path.GetFileName(file)); }
        return r;
    }

    public void Write(string file, object value)
    {
        lock (_lock)
        {
            using (var f = new FileStream(file + ".tmp", FileMode.Create, FileAccess.Write))
            {
                f.Write(JsonSerializer.SerializeToUtf8Bytes(value, value.GetType(), Json));
                f.Flush(true);   // en disco antes de reemplazar: un corte de luz deja el archivo anterior o el nuevo, nunca uno a medias
            }
            // Windows no deja reemplazar un archivo mientras otro lo lee: las lecturas duran milisegundos, se reintenta hasta un cuarto de segundo.
            for (int i = 0; ; i++)
                try { File.Move(file + ".tmp", file, true); return; }
                catch (Exception ex) when (i < 25 && ex is (UnauthorizedAccessException or IOException)) { Thread.Sleep(10); }
        }
    }

    public T? Read<T>(string file) where T : class => File.Exists(file) ? JsonSerializer.Deserialize<T>(Shared(file, long.MaxValue), Json) : null;

    /// <summary>Lee dejando agregar renglones a la vez. Reemplazar el archivo sí choca con un lector: por eso <see cref="Write"/> reintenta.</summary>
    private static string Shared(string file, long lastBytes)
    {
        using var f = new FileStream(file, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete);
        if (f.Length > lastBytes) f.Seek(-lastBytes, SeekOrigin.End);
        using var r = new StreamReader(f, Encoding.UTF8);
        if (f.Position > 0) r.ReadLine();   // el primer renglón puede estar cortado
        return r.ReadToEnd();
    }

    /// <summary>Los últimos renglones de una bitácora. Lee sólo el final y, si recién se archivó, completa con el archivo anterior.</summary>
    public List<string> Tail(string file, int take)
    {
        List<string> Of(string f) => Shared(f, 512 * 1024).Split('\n', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries).TakeLast(take).ToList();
        lock (_lock)
        {
            var lines = File.Exists(file) ? Of(file) : new();
            if (lines.Count < take && Directory.GetFiles(Path.GetDirectoryName(file)!, Path.GetFileNameWithoutExtension(file) + "-*.jsonl").Max() is { } old) lines = Of(old).Concat(lines).TakeLast(take).ToList();
            return lines;
        }
    }

    /// <summary>Todos los renglones de una bitácora que contengan alguno de esos textos, también los archivados.</summary>
    public List<string> Find(string file, params string[] texts)
    {
        var found = new List<string>();
        lock (_lock)
            foreach (var f in Directory.GetFiles(Path.GetDirectoryName(file)!, Path.GetFileNameWithoutExtension(file) + "-*.jsonl").Append(file).Where(File.Exists))
            {
                using var r = new StreamReader(new FileStream(f, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete), Encoding.UTF8);
                while (r.ReadLine() is { } line) if (texts.Any(line.Contains)) found.Add(line);
            }
        return found;
    }

    /// <summary>Un registro lleno no puede impedir un cierre: se archiva con su fecha, sin borrar nada, y se sigue en uno nuevo.</summary>
    public bool AppendArchiving(string file, object value, DateTime now)
    {
        lock (_lock)
        {
            if (File.Exists(file) && new FileInfo(file).Length > JournalMaxBytes - 1_000_000) File.Move(file, Path.ChangeExtension(file, null) + $"-{now:yyyyMMddHHmmss}.jsonl");
            return Append(file, value);
        }
    }

    /// <summary>Agrega una línea a un archivo que nunca se reescribe; false si llegó al tope.</summary>
    public bool Append(string file, object value)
    {
        lock (_lock)
        {
            if (File.Exists(file) && new FileInfo(file).Length > JournalMaxBytes) return false;
            File.AppendAllText(file, JsonSerializer.Serialize(value, Json) + "\n", new UTF8Encoding(false));
            return true;
        }
    }
}
