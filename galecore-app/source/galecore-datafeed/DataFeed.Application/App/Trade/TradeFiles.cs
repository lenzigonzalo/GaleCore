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

    public void Write(string file, object value)
    {
        lock (_lock)
        {
            using (var f = new FileStream(file + ".tmp", FileMode.Create, FileAccess.Write))
            {
                f.Write(JsonSerializer.SerializeToUtf8Bytes(value, value.GetType(), Json));
                f.Flush(true);   // en disco antes de reemplazar: un corte de luz deja el archivo anterior o el nuevo, nunca uno a medias
            }
            File.Move(file + ".tmp", file, true);
        }
    }

    public T? Read<T>(string file) where T : class => File.Exists(file) ? JsonSerializer.Deserialize<T>(File.ReadAllText(file), Json) : null;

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
