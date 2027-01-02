using System.Text.Json;

namespace DataFeed.Application.App.Trade;

/// <summary>
/// Lo que escribe cada persona (mandato, ficha, decisiones, pesos), en su propia carpeta y aparte del libro de Paper. Dos programas pueden usar la
/// misma carpeta: cada escritura toma un candado entre procesos.
/// </summary>
public class UserFiles(TradeFiles files)
{
    public bool Ready => files.Root != null;

    private string Folder(Guid user) => files.Folder(Path.Combine("personas", user.ToString("N"))) ?? throw new PracticeException("Sin carpeta de datos.");

    public T Locked<T>(Guid user, Func<string, T> action)
    {
        var dir = Folder(user); FileStream? gate = null;
        for (int i = 0; gate == null; i++)
            try { gate = new FileStream(Path.Combine(dir, "escritura.lock"), FileMode.OpenOrCreate, FileAccess.ReadWrite, FileShare.None); }
            catch (IOException) when (i < 100) { Thread.Sleep(20); }
            catch (IOException) { throw new PracticeException("Otro programa está guardando: probá de nuevo."); }
        using (gate) return action(dir);
    }

    public T? Read<T>(Guid user, string name) where T : class => files.Read<T>(Path.Combine(Folder(user), name));
    public void Write(string folder, string name, object value) => files.Write(Path.Combine(folder, name), value);

    /// <summary>Todos los renglones que se entienden y cuántos no. Un renglón cortado por un apagón no puede tapar a los demás.</summary>
    public (List<T> Items, int Broken) Lines<T>(Guid user, string name) where T : class
    {
        var dir = Folder(user); var items = new List<T>(); int broken = 0; string stem = Path.GetFileNameWithoutExtension(name);
        foreach (var f in Directory.GetFiles(dir, stem + "-*.jsonl").OrderBy(x => x, StringComparer.Ordinal).Append(Path.Combine(dir, name)).Where(File.Exists))
        {
            using var s = new FileStream(f, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete); using var r = new StreamReader(s);
            while (r.ReadLine() is { } line)
                if (line.Length > 0) try { if (JsonSerializer.Deserialize<T>(line, TradeFiles.Json) is { } x) items.Add(x); } catch (JsonException) { broken++; }
        }
        return (items, broken);
    }

    public void Append(string folder, string name, object value, DateTime now)
    {
        var file = Path.Combine(folder, name);
        // Si el último renglón quedó cortado, el nuevo empieza en el siguiente.
        if (File.Exists(file)) { using var f = new FileStream(file, FileMode.Open, FileAccess.ReadWrite); if (f.Length > 0) { f.Seek(-1, SeekOrigin.End); if (f.ReadByte() != '\n') f.WriteByte((byte)'\n'); } }
        if (!files.AppendArchiving(file, value, now)) throw new PracticeException("No se pudo guardar: el registro está lleno.");
    }
}
