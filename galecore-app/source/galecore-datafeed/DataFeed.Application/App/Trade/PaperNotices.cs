using System.Text.Json;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.Logging;

namespace DataFeed.Application.App.Trade;

/// <summary><c>MayRepeat</c>: un intento anterior se cortó sin respuesta y pudo haber llegado. <c>Id</c> es el mismo en todos los intentos.</summary>
public record NoticeMessage(string Id, string Priority, string Text, bool MayRepeat);
/// <summary>Ok: el canal lo aceptó, que no es lo mismo que leído. Si contesta que no, seguro no salió; si lanza, no se sabe.</summary>
public record NoticeReceipt(bool Ok, string? Ref, string? Problem);

public interface INoticeChannel
{
    string Name { get; }
    Task<NoticeReceipt> SendAsync(NoticeMessage message, CancellationToken ct);
}
/// <summary>El vigilante de afuera, que avisa cuando deja de recibir señales. Es otro servicio y otra conexión: no puede depender del canal.</summary>
public interface ILifeSignal { Task SendAsync(LifeSign sign, CancellationToken ct); }

/// <summary>Un aviso y su constancia. State: pendiente, entregado, vencido (no llegó a tiempo), resuelto (dejó de pasar antes de salir).</summary>
public record Notice(string Id, string Key, string Priority, string Text, string Detail, DateTime At, DateTime ValidUntil)
{
    public string State { get; init; } = "pendiente";
    /// <summary>El mensaje en que viajó, junto con otros.</summary>
    public string? Message { get; init; }
    public int Attempts { get; init; }
    public DateTime? LastTryAt { get; init; }
    public string? LastError { get; init; }
    /// <summary>Se empezó a enviar y no se sabe si llegó.</summary>
    public bool Doubt { get; init; }
    public DateTime? DeliveredAt { get; init; }
    public string? Receipt { get; init; }
    public DateTime? SeenAt { get; init; }
    /// <summary>Desde cuándo dejó de pasar. Haberlo visto y la espera para insistir valen para ese episodio, no para el siguiente.</summary>
    public DateTime? GoneAt { get; init; }
    /// <summary>El aviso de «no llegaron» que ya contó éste.</summary>
    public string? MissedIn { get; init; }
}

public record NoticeBook
{
    public List<Notice> Notices { get; init; } = new();
    public int Failures { get; init; }
    public DateTime? RetryAt { get; init; }
    public string? LastError { get; init; }
    public DateTime? LastDeliveredAt { get; init; }
    /// <summary>La última señal de vida que salió bien.</summary>
    public LifeSign? Life { get; init; }
    public string? LifeError { get; init; }
}
public record NoticeView(bool Enabled, string? Channel, bool Failing, NoticeBook Book);

/// <summary>
/// El único registro de avisos de Trade (WS-0157, A9): <c>paper/notices.json</c>. Lo escribe antes de enviar y después, así un corte no pierde un aviso; si se
/// cortó en el medio lo manda de nuevo con el mismo número y lo dice. Apagado mientras no haya un canal configurado (<c>Trade:Notices:Channel</c>).
/// </summary>
public class PaperNotices(PaperCycle cycle, TradeFiles files, IConfiguration config, ILogger<PaperNotices> logger, IEnumerable<INoticeChannel> channels, IEnumerable<ILifeSignal> signals, TimeProvider? clock = null)
{
    public const int Keep = 500, MaxLines = 5;
    private const string Missed = "perdidos:";
    /// <summary>Lo que no es urgente espera para salir junto: como mucho un mensaje cada 15 minutos.</summary>
    public static readonly TimeSpan Together = TimeSpan.FromMinutes(15);
    private static readonly int[] RetryMinutes = { 1, 2, 5, 10, 15, 30 };
    /// <summary>Un cierre preparado vale 20 minutos: lo urgente no puede esperar 30 para volver a probar.</summary>
    private const int UrgentRetry = 5;
    private readonly SemaphoreSlim _lock = new(1, 1);
    private readonly INoticeChannel? _channel = channels.FirstOrDefault();
    private readonly DateTime _startedAt = (clock ?? TimeProvider.System).GetUtcNow().UtcDateTime;
    private NoticeBook? _book;
    private DateTime Now => (clock ?? TimeProvider.System).GetUtcNow().UtcDateTime;
    private string? FilePath => files.Folder("paper") is { } d ? Path.Combine(d, "notices.json") : null;
    /// <summary>El link abre GaleCore y nada más: no lleva identificadores ni ejecuta nada.</summary>
    private string? Link => config["Trade:Notices:Link"];
    private bool WithDetail => config.GetValue("Trade:Notices:Detail", false);

    private NoticeBook Read()
    {
        if (FilePath is not { } f) return new();
        try { return files.Read<NoticeBook>(f) ?? new(); }
        catch (JsonException ex)
        {
            // Sin este registro se repite algún aviso, pero no se pierde ninguno: se aparta y se sigue.
            logger.LogError(ex, "Avisos: registro ilegible, se aparta"); File.Move(f, f + $".ilegible-{Now:yyyyMMddHHmmss}", true); return new();
        }
    }
    private NoticeBook Save(NoticeBook b) { files.Write(FilePath!, b); return _book = b; }

    public NoticeView View() { var b = _book ?? (files.Root == null || !File.Exists(FilePath) ? new() : files.Read<NoticeBook>(FilePath!) ?? new()); return new(_channel != null, _channel?.Name, b.Failures > 0, b); }

    /// <summary>El trader lo vio: no se insiste con lo mismo.</summary>
    public async Task SeenAsync(string id, CancellationToken ct)
    {
        await _lock.WaitAsync(ct);
        try
        {
            if (cycle.Owned == null) throw new PracticeException("Otra API de GaleCore maneja los avisos.");
            var b = _book ??= Read(); var n = b.Notices.FirstOrDefault(x => x.Id == id) ?? throw new PracticeException("Ese aviso no existe.");
            Save(b with { Notices = b.Notices.Select(x => x.Key == n.Key && x.SeenAt == null ? x with { SeenAt = Now } : x).ToList() });
        }
        finally { _lock.Release(); }
    }

    /// <summary>Una pasada: qué hay que avisar, qué venció, qué se envía. Devuelve cuándo hace falta otra; null: cuando cambie el libro.</summary>
    public async Task<DateTime?> StepAsync(CancellationToken ct, IEnumerable<NoticeWatcher>? watchers = null)
    {
        await _lock.WaitAsync(ct);
        try
        {
            if (_channel == null || files.Root == null) return null;
            var now = Now; PaperBook? paper = null; string? unreadable = null;
            try { paper = cycle.Owned; if (paper == null) return null; }   // la dueña es otra API; si se cae y ésta toma el libro, el ciclo lo guarda y despierta
            catch (PracticeException ex) { unreadable = ex.Message; }
            var drafts = paper != null ? NoticeRules.From(paper, now, _startedAt, watchers)
                : new() { new($"libro:{TradeMarket.TodayNy(now):yyyyMMdd}", NoticeDraft.Urgent, "El libro no se puede leer: nadie está controlando la posición.", unreadable!, now.AddHours(24)) { RepeatAfter = NoticeRules.Insist } };
            var before = _book ??= Read();
            var b = Collect(before, drafts, paper != null, now);
            if (!ReferenceEquals(b, before)) Save(b);
            await DeliverAsync(ct);
            await SignalAsync(paper, ct);
            return Next(_book!, paper, Now);
        }
        finally { _lock.Release(); }
    }

    /// <summary>
    /// Despierta cuando cambia el libro o a la hora que pide <see cref="StepAsync"/>. Sin posición, orden ni aviso pendiente no despierta.
    /// </summary>
    public async Task RunAsync(CancellationToken ct)
    {
        using var changed = new SemaphoreSlim(0, 1);
        void Wake() { try { if (changed.CurrentCount == 0) changed.Release(); } catch (Exception ex) when (ex is SemaphoreFullException or ObjectDisposedException) { } }
        cycle.Saved += Wake;
        try
        {
            while (true)
            {
                DateTime? next;
                try { next = await StepAsync(ct); }
                catch (Exception ex) when (ex is not OperationCanceledException) { logger.LogError(ex, "Avisos de Trade"); next = Now.AddMinutes(5); }
                var wait = next is { } at ? at - Now : Timeout.InfiniteTimeSpan;
                if (next != null && wait < TimeSpan.FromSeconds(1)) wait = TimeSpan.FromSeconds(1);
                // Una pasada del ciclo guarda varias veces seguidas: se espera a que termine para juntarlo en un mensaje.
                if (await changed.WaitAsync(wait, ct)) await Task.Delay(TimeSpan.FromSeconds(3), ct);
            }
        }
        catch (OperationCanceledException) when (ct.IsCancellationRequested) { /* apagado de la API */ }
        finally { cycle.Saved -= Wake; }
    }

    /// <summary>Vence, da por resuelto y agrega. No envía nada.</summary>
    private NoticeBook Collect(NoticeBook b, List<NoticeDraft> drafts, bool complete, DateTime now)
    {
        bool changed = false; var list = b.Notices.ToList();
        void Set(int i, Notice n) { list[i] = n; changed = true; }
        for (int i = 0; i < list.Count; i++)
        {
            var n = list[i]; if (n.State != "pendiente") continue;
            if (now >= n.ValidUntil) Set(i, n with { State = "vencido" });
            else if (n.SeenAt != null || complete && !n.Key.StartsWith(Missed) && drafts.All(d => d.Key != n.Key)) Set(i, n with { State = "resuelto" });
        }
        // Con la bolsa cerrada casi todo deja de mirarse: no quiere decir que se haya resuelto.
        if (complete && TradeMarket.Phase(now) == "abierto")
            for (int i = 0; i < list.Count; i++)
                if (list[i] is { GoneAt: null, State: not "pendiente" } n && !n.Key.StartsWith(Missed) && drafts.All(d => d.Key != n.Key)) Set(i, n with { GoneAt = now });
        foreach (var d in drafts.Where(d => d.ValidUntil > now).DistinctBy(d => d.Key))
        {
            int at = list.FindLastIndex(n => n.Key == d.Key); var last = at < 0 ? null : list[at];
            bool another = last?.GoneAt is { } gone && now - gone >= NoticeRules.Calm;
            if (last?.GoneAt != null && !another) Set(at, last = last with { GoneAt = null });
            bool again = another || last is { State: not "pendiente", SeenAt: null } && (last.DeliveredAt == null || d.RepeatAfter is { } every && now - last.At >= every);
            if (last == null || again) { list.Add(New(d.Key, d.Priority, d.Text, d.Detail, now, d.ValidUntil)); changed = true; }
        }
        // Lo que venció sin salir no se manda como nuevo: se cuenta en un solo aviso, que sí dice que ya pasó.
        if (list.Any(n => Lost(n) && n.MissedIn == null))
        {
            int at = list.FindIndex(n => n.State == "pendiente" && n.Key.StartsWith(Missed)); string id = at >= 0 ? list[at].Id : NewId();
            for (int i = 0; i < list.Count; i++) if (Lost(list[i]) && list[i].MissedIn == null) list[i] = list[i] with { MissedIn = id };
            var lost = list.Where(n => n.MissedIn == id).ToList();
            var summary = (at >= 0 ? list[at] : New(Missed + id, NoticeDraft.Important, "", "", now, now)) with { Id = id, ValidUntil = now.AddHours(24), Detail = string.Join(" ", lost.Select(n => n.Id)),
                Text = $"{(lost.Count == 1 ? "Un aviso venció" : $"{lost.Count} avisos vencieron")} sin {(lost.Any(n => n.Doubt) ? "confirmar que te llegara" : "llegarte")}. El último, de las {NoticeRules.Hour(lost[^1].At)}: {Head(lost[^1].Text)}" };
            if (at >= 0) list[at] = summary; else list.Add(summary);
            changed = true;
        }
        if (!changed) return b;
        return b with { Notices = list.Where((n, i) => n.State == "pendiente" || i >= list.Count - Keep).ToList() };
    }
    private static bool Lost(Notice n) => n.State == "vencido" && !n.Key.StartsWith(Missed);
    /// <summary>La primera oración: el resto hablaba de un plazo que ya pasó.</summary>
    private static string Head(string text) => text.IndexOf(". ", StringComparison.Ordinal) is var i and > 0 ? text[..(i + 1)] : text;
    private static string NewId() => Guid.NewGuid().ToString("N")[..12];
    private static Notice New(string key, string priority, string text, string detail, DateTime at, DateTime until) => new(NewId(), key, priority, text, detail, at, until);

    private static bool HoldsTogether(NoticeBook b, List<Notice> fresh, DateTime now) => b.LastDeliveredAt is { } last && now < last + Together && fresh.All(n => n.Priority != NoticeDraft.Urgent && n.ValidUntil > last + Together);

    private async Task DeliverAsync(CancellationToken ct)
    {
        var now = Now; var b = _book!; bool waiting = now < b.RetryAt;
        var fresh = b.Notices.Where(n => n is { State: "pendiente", Message: null }).ToList();
        // Con el canal caído lo no urgente espera su turno; algo urgente nuevo prueba igual, una vez.
        if (fresh.Count > 0 && !HoldsTogether(b, fresh, now) && (!waiting || fresh.Any(n => n.Priority == NoticeDraft.Urgent))) await SendAsync(NewId(), fresh, ct);
        foreach (var g in _book!.Notices.Where(n => n is { State: "pendiente", Message: not null, Attempts: > 0 } && n.LastTryAt < now).GroupBy(n => n.Message!).ToList())
            if (!(Now < _book!.RetryAt)) await SendAsync(g.Key, g.ToList(), ct);
    }

    private async Task SendAsync(string id, List<Notice> group, CancellationToken ct)
    {
        var ids = group.Select(n => n.Id).ToHashSet(); bool doubt = group.Any(n => n.Doubt); var now = Now;
        NoticeBook Mark(Func<Notice, Notice> f) => _book! with { Notices = _book!.Notices.Select(n => ids.Contains(n.Id) ? f(n) : n).ToList() };
        Save(Mark(n => n with { Message = id, Attempts = n.Attempts + 1, LastTryAt = now, Doubt = true }));   // antes de enviar: si se corta acá, al volver se sabe
        string problem; bool unsure = true;
        try
        {
            using var limit = CancellationTokenSource.CreateLinkedTokenSource(ct); limit.CancelAfter(TimeSpan.FromSeconds(15));
            var r = await _channel!.SendAsync(new(id, group.Any(n => n.Priority == NoticeDraft.Urgent) ? NoticeDraft.Urgent : NoticeDraft.Important, Text(group, doubt, now), doubt), limit.Token);
            if (r.Ok)
            {
                Save(Mark(n => n with { State = "entregado", DeliveredAt = Now, Receipt = r.Ref, Doubt = false, LastError = null }) with { Failures = 0, RetryAt = null, LastError = null, LastDeliveredAt = Now });
                return;
            }
            problem = r.Problem ?? "el canal lo rechazó"; unsure = doubt;
        }
        // Sólo el tipo: el mensaje de un error de red puede traer la dirección del canal, que lleva su clave.
        catch (Exception ex) when (!ct.IsCancellationRequested) { problem = "sin respuesta del canal (" + ex.GetType().Name + ")"; }
        int failures = _book!.Failures + 1;
        logger.LogWarning("Avisos: no salió el mensaje {Id}, intento {Attempt}: {Problem}", id, group.Max(n => n.Attempts) + 1, problem);
        Save(Mark(n => n with { Doubt = unsure, LastError = problem }) with { Failures = failures, LastError = problem, RetryAt = Now.AddMinutes(Math.Min(RetryMinutes[Math.Min(failures, RetryMinutes.Length) - 1], group.Any(n => n.Priority == NoticeDraft.Urgent) ? UrgentRetry : int.MaxValue)) });
    }

    private string Text(List<Notice> group, bool doubt, DateTime now)
    {
        var rows = group.OrderBy(n => n.Priority == NoticeDraft.Urgent ? 0 : 1).ThenBy(n => n.At).ToList();
        var lines = rows.Take(MaxLines).Select(n => (now - n.At > TimeSpan.FromMinutes(5) ? $"({NoticeRules.Hour(n.At)}) " : "") + n.Text + (WithDetail && n.Detail != "" && !n.Key.StartsWith(Missed) ? " " + n.Detail : "")).ToList();
        if (rows.Count > MaxLines) lines.Add($"Y {rows.Count - MaxLines} más en GaleCore.");
        return $"GaleCore Paper, {NoticeRules.Hour(now)}{(doubt ? " (puede estar repetido)" : "")}\n" + string.Join("\n", lines) + (string.IsNullOrWhiteSpace(Link) ? "" : "\n" + Link);
    }

    private async Task SignalAsync(PaperBook? paper, CancellationToken ct)
    {
        if (signals.FirstOrDefault() is not { } signal) return;
        var b = _book!; string? channel = b.Failures >= 2 ? "los avisos no salen" : null;
        var sign = paper == null ? new LifeSign(Now, "falla", "libro ilegible") : NoticeRules.Life(paper, Now, _startedAt, channel);
        if (sign == null || sign.State == "pausa" && b.Life?.State is null or "pausa" || b.Life is { } last && last.State == sign.State && sign.At - last.At < NoticeRules.Pulse - TimeSpan.FromSeconds(30)) return;
        try
        {
            using var limit = CancellationTokenSource.CreateLinkedTokenSource(ct); limit.CancelAfter(TimeSpan.FromSeconds(15));
            await signal.SendAsync(sign, limit.Token); Save(_book! with { Life = sign, LifeError = null });
        }
        catch (Exception ex) when (!ct.IsCancellationRequested) { logger.LogWarning("Avisos: no salió la señal de vida ({Problem})", ex.GetType().Name); Save(_book! with { LifeError = ex.GetType().Name }); }
    }

    private static DateTime? Next(NoticeBook b, PaperBook? paper, DateTime now)
    {
        var pending = b.Notices.Where(n => n.State == "pendiente").ToList();
        var at = new List<DateTime?> { paper == null ? now + NoticeRules.Pulse : NoticeRules.NextPulse(paper, now) };
        if (pending.Count > 0) { at.Add(b.RetryAt > now ? b.RetryAt : b.LastDeliveredAt + Together > now ? b.LastDeliveredAt + Together : now.AddMinutes(1)); at.Add(pending.Min(n => n.ValidUntil)); }
        return at.Min();
    }
}

/// <summary>Canal de prueba: escribe en <c>paper/notices-salida.jsonl</c> en vez de mandar afuera. Con el mismo número no escribe dos veces.</summary>
public class LocalNoticeChannel(TradeFiles files) : INoticeChannel, ILifeSignal
{
    public string Name => "local";
    private string Sink(string name) => Path.Combine(files.Folder("paper") ?? throw new InvalidOperationException("Sin carpeta de datos."), name);
    public Task<NoticeReceipt> SendAsync(NoticeMessage m, CancellationToken ct)
    {
        var f = Sink("notices-salida.jsonl");
        if (files.Tail(f, 200).Any(l => l.Contains(m.Id))) return Task.FromResult(new NoticeReceipt(true, m.Id, null));
        return Task.FromResult(files.Append(f, m) ? new NoticeReceipt(true, m.Id, null) : new(false, null, "sin lugar"));
    }
    public Task SendAsync(LifeSign s, CancellationToken ct) { files.Write(Sink("notices-vida.json"), s); return Task.CompletedTask; }
}
