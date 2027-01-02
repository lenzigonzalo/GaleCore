using System.Collections.Concurrent;
using System.Globalization;
using System.Text.Json;
using DataFeed.Application.App.GammaExposure;
using DataFeed.Application.App.Runtime;
using DataFeed.Application.App.Shared;
using DataFeed.Application.Data.Bls.ReleaseDates;
using DataFeed.Application.Data.Fred.ReleaseDates;
using DataFeed.Application.Data.Fed.FomcMeetings;
using DataFeed.Application.Data.Tastytrade.DividendHistory;
using DataFeed.Application.Data.Tastytrade.MarketDataCandle;
using DataFeed.Application.Data.Tastytrade.MarketMetricsVolatility;
using DataFeed.Application.Data.Tastytrade.OptionChains;
using DataFeed.Infrastructure.Providers.Tastytrade;
using MediatR;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using Newtonsoft.Json.Linq;

namespace DataFeed.Application.App.Trade;

/// <summary>
/// Lee el mercado para GaleCore Trade (WS-0157), sólo a pedido: sin nadie mirando no corre nada. La historia diaria se guarda en
/// <c>Trade:DataDirectory</c> (sin esa carpeta queda en memoria) y después sólo se piden las últimas ruedas.
/// </summary>
public partial class TradeMarket(IServiceScopeFactory scopes, IDxLinkStreamingService streaming, IConfiguration config, ILogger<TradeMarket> logger)
{
    /// <summary>Desde acá hay historia diaria de todo el universo en DXLink.</summary>
    private static readonly DateTime HistoryStart = new(2022, 12, 20, 0, 0, 0, DateTimeKind.Utc);
    private static readonly TimeSpan BarsTtl = TimeSpan.FromSeconds(60), ChainTtl = TimeSpan.FromSeconds(45), GreeksTtl = TimeSpan.FromMinutes(5);
    private static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web);

    private readonly SemaphoreSlim _barsLock = new(1, 1), _gexLock = new(1, 1);
    /// <summary>Tal como los manda el proveedor (<c>_raw</c>, lo que se guarda) y con cada precio puesto en claro (<c>_bars</c>, lo que se usa).</summary>
    private Dictionary<string, List<DailyBar>> _raw = new(), _bars = new();
    private Dictionary<string, TradeDividendList> _dividends = new();
    private DateTime _dividendsTriedAt = DateTime.MinValue;
    private HashSet<string> _doubtful = new();
    /// <summary>
    /// Con el proveedor caído, conectar se reintenta sin fin y el pedido no vence solo: acá se corta. Después de un corte no se vuelve a pedir historia
    /// por un rato, así lo que sale de disco (Práctica) no espera en cada consulta.
    /// </summary>
    internal TimeSpan ConnectGrace { get; init; } = TimeSpan.FromSeconds(10);
    private static readonly TimeSpan SilentFor = TimeSpan.FromSeconds(90);
    private DateTime _silentUntil;
    internal TimeSpan DividendsTimeout { get; init; } = TimeSpan.FromSeconds(20);
    private List<string> _barNotes = new(), _discarded = new();
    private DateTime _barsAt = DateTime.MinValue;
    private bool _diskRead;
    private bool _legacySpy;
    internal const string DailyBarsFileName = "daily-regular-spy.json";
    private const string LegacySpyNote = "SPY: la historia guardada incluye horario extendido. Falta actualizarla con la rueda regular.";
    private readonly ConcurrentDictionary<string, (DateTime At, double Spot, Task<ChainRead> Read)> _chains = new();
    /// <summary>Una lectura de la cadena: primero precios y griegas (<c>Base</c>); volumen, OI y paredes llegan después (<c>Full</c>).</summary>
    private sealed record ChainRead(TradeChain Base, Task<TradeChain> Full);
    private Task<(Dictionary<string, List<DailyBar>> Bars, DateTime At, List<string> Notes)>? _refreshing;
    private readonly object _expirationsLock = new();
    private (DateOnly Day, DateTime At, Task<List<(Expiration Exp, int Dte)>>? Read) _expirations;
    /// <summary>Cuánto espera la pantalla a la historia nueva y a lo que completa la cadena antes de mostrar lo que hay.</summary>
    internal TimeSpan QuickWait { get; init; } = TimeSpan.FromMilliseconds(500);
    internal TimeSpan ExtrasWait { get; init; } = TimeSpan.FromMilliseconds(700);
    private readonly ConcurrentDictionary<string, (DateTime At, GammaExposureResponse Gex)> _gex = new();
    private sealed record TermRead(DateTime At, double Spot, List<ExpirySummary> Rows);
    private TermRead? _term;

    public string? DataDirectory => string.IsNullOrWhiteSpace(config["Trade:DataDirectory"]) ? null : config["Trade:DataDirectory"];

    // ── Reloj de la rueda ──

    public static DateOnly TodayNy(DateTime utc) => DateOnly.FromDateTime(CascadeUtils.TodayEt(new DateTimeOffset(DateTime.SpecifyKind(utc, DateTimeKind.Utc))));

    public static TimeSpan TimeNy(DateTime utc) => CascadeUtils.NowEt(new DateTimeOffset(DateTime.SpecifyKind(utc, DateTimeKind.Utc))).TimeOfDay;

    /// <summary>abierto, antes, después, cerrado; «desconocido» si el calendario no tiene el año.</summary>
    public static string Phase(DateTime utc)
    {
        var day = TodayNy(utc);
        if (day.DayOfWeek is DayOfWeek.Saturday or DayOfWeek.Sunday) return "cerrado";
        var kind = NyseCalendar.Kind(day);
        if (kind == NyseDay.Unknown) return "desconocido";
        if (kind == NyseDay.Closed) return "cerrado";
        var t = TimeNy(utc);
        return t < new TimeSpan(9, 30, 0) ? "antes" : t >= CloseNy(day) ? "después" : "abierto";
    }

    public static TimeSpan CloseNy(DateOnly day) => NyseCalendar.Kind(day) == NyseDay.EarlyClose ? NyseCalendar.EarlyCloseTime : new TimeSpan(16, 0, 0);

    /// <summary>La hora UTC de un horario de Nueva York.</summary>
    public static DateTime Utc(DateOnly day, TimeSpan ny)
    {
        var noon = day.ToDateTime(new TimeOnly(17, 0), DateTimeKind.Utc);
        return day.ToDateTime(TimeOnly.MinValue, DateTimeKind.Utc) + ny + (new TimeSpan(17, 0, 0) - TimeNy(noon));
    }

    /// <summary>La próxima apertura después de <paramref name="utc"/>; null si el calendario no llega.</summary>
    public static DateTime? NextOpen(DateTime utc)
    {
        for (int i = 0; i < 10; i++)
        {
            var open = Utc(TodayNy(utc).AddDays(i), new TimeSpan(9, 30, 0));
            if (open > utc && Phase(open) == "abierto") return open;
        }
        return null;
    }

    // ── Historia diaria ──

    public virtual async Task<(Dictionary<string, List<DailyBar>> Bars, DateTime At, List<string> Notes)> BarsAsync(CancellationToken ct)
    {
        if (DateTime.UtcNow - _barsAt < BarsTtl) return (_bars, _barsAt, _barNotes);
        await _barsLock.WaitAsync(ct);
        try
        {
            if (DateTime.UtcNow - _barsAt < BarsTtl) return (_bars, _barsAt, _barNotes);
            if (!_diskRead)
            {
                _raw = ReadDailyDisk(out _legacySpy);
                _dividends = ReadDisk<TradeDividendList>(DividendsFile);
                _diskRead = true;
            }
            var now = DateTime.UtcNow;
            var today = TodayNy(now).ToString("yyyy-MM-dd");
            var next = _raw.ToDictionary(k => k.Key, k => k.Value.ToList());
            // Quien no tiene historia la pide entera; el resto, desde diez días antes de su última vela.
            var legacySpy = _legacySpy;
            var full = TradeUniverse.All.Where(s => !next.TryGetValue(s.Symbol, out var b) || b.Count < 300 || (legacySpy && s.Symbol == TradeUniverse.Spy)).ToList();
            var final = new HashSet<string>(_finalSpy);
            void Take(Dictionary<string, List<DailyBar>> fresh)
            {
                if (fresh.TryGetValue(TradeUniverse.Spy, out var spy))
                {
                    if (legacySpy && spy.Count < 300)
                        fresh.Remove(TradeUniverse.Spy);
                    else
                    {
                        if (legacySpy) next.Remove(TradeUniverse.Spy);
                        legacySpy = false;
                        foreach (var bar in spy.Where(b => string.CompareOrdinal(b.Date, today) < 0)) final.Add(bar.Date);
                    }
                }
                Merge(next, fresh);
            }
            var rest = TradeUniverse.All.Except(full).Select(s => (s.Symbol, Date(next[s.Symbol][^1].Date).AddDays(-10))).ToList();
            // Los dividendos y las tandas de velas van a la vez; las tandas, de a tres como mucho.
            var dividends = RefreshDividendsAsync(now);
            using var three = new SemaphoreSlim(3, 3);
            async Task<Dictionary<string, List<DailyBar>>> Gated(IEnumerable<(string, DateTime)> wanted, int seconds)
            {
                await three.WaitAsync(ct);
                try { return await CandlesAsync(wanted, TimeSpan.FromSeconds(seconds), ct); }
                finally { three.Release(); }
            }
            var chunks = full.Chunk(6).Select(c => (Wanted: c.Select(s => (s.Symbol, HistoryStart)).ToList(), Seconds: 25)).Concat(rest.Chunk(17).Select(c => (Wanted: c.ToList(), Seconds: 8))).ToList();
            try
            {
                // La primera va sola: con el proveedor caído se sabe ahí y las demás ya no se piden.
                foreach (var c in chunks.Take(1)) Take(await Gated(c.Wanted, c.Seconds));
                foreach (var fresh in await Task.WhenAll(chunks.Skip(1).Select(c => Gated(c.Wanted, c.Seconds)))) Take(fresh);
            }
            finally { await dividends; }   // no quedan solos aunque las velas se corten
            var notes = new List<string>(); var doubts = new List<string>();
            foreach (var s in TradeUniverse.All)
            {
                if (!next.TryGetValue(s.Symbol, out var b)) continue;
                var (clean, n) = TradeSeriesCleaner.Clean(s.Symbol, b, s.Group == "volatilidad");
                next[s.Symbol] = clean;
                // Sólo se avisa lo que cae en la ventana que usan los percentiles; lo más viejo no cambia nada de lo que se ve.
                var window = today[..4] is var y ? $"{int.Parse(y) - 2}{today[4..]}" : today;
                notes.AddRange(n.Where(x => string.CompareOrdinal(System.Text.RegularExpressions.Regex.Match(x, @"\d{4}-\d\d-\d\d").Value, window) > 0));
            }
            var (fixedBars, doubtful) = Adjust(next, _dividends, now, doubts);
            foreach (var n in notes.Except(_barNotes)) logger.LogInformation("GaleCore Trade: {Note}", n);
            _raw = next; _finalSpy = final; _bars = fixedBars;   // juntas: una lectura cortada no puede dejar la marca sin la vela
            _legacySpy = legacySpy;
            _doubtful = doubtful;
            // Lo descartado se recuerda; una duda dura lo que dure el problema.
            if (notes.Count > 0) _discarded = _discarded.Union(notes).ToList();
            _barNotes = _discarded.Concat(doubts).ToList();
            if (legacySpy) _barNotes.Add(LegacySpyNote);
            _barsAt = DateTime.UtcNow;
            if (!legacySpy) WriteDisk(next, today, Phase(now) is "abierto" or "antes");
            return (_bars, _barsAt, _barNotes);
        }
        finally { _barsLock.Release(); }
    }

    private static (Dictionary<string, List<DailyBar>> Bars, HashSet<string> Doubtful) Adjust(Dictionary<string, List<DailyBar>> raw, Dictionary<string, TradeDividendList> dividends, DateTime now, List<string> doubts)
    {
        var fixedBars = new Dictionary<string, List<DailyBar>>(); var doubtful = new HashSet<string>();
        foreach (var (symbol, bars) in raw)
        {
            if (TradeUniverse.All.All(s => s.Symbol != symbol || s.Group == "volatilidad")) { fixedBars[symbol] = bars; continue; }
            var (adjusted, n) = TradeAdjustments.Apply(symbol, bars, dividends.GetValueOrDefault(symbol), TodayNy(now).ToString("yyyy-MM-dd"), Phase(now) == "después");
            if (adjusted.Any(x => x.Doubtful)) doubtful.Add(symbol);
            fixedBars[symbol] = adjusted; doubts.AddRange(n.TakeLast(1));
        }
        return (fixedBars, doubtful);
    }

    /// <summary>
    /// Para la pantalla: la historia al día si llega en <see cref="QuickWait"/>; si no, la que ya había (en memoria o en disco), con su hora en <c>At</c>,
    /// mientras la lectura sigue. Sin nada guardado, espera. Quien decide o liquida usa <see cref="BarsAsync"/>.
    /// </summary>
    public virtual async Task<(Dictionary<string, List<DailyBar>> Bars, DateTime At, List<string> Notes)> QuickBarsAsync(CancellationToken ct)
    {
        if (DateTime.UtcNow - _barsAt < BarsTtl) return (_bars, _barsAt, _barNotes);
        var refresh = _refreshing is { IsCompleted: false } running ? running : _refreshing = BarsAsync(CancellationToken.None);
        if (await Task.WhenAny(refresh, Task.Delay(QuickWait, ct)) == refresh) return await refresh;
        _ = refresh.ContinueWith(t => logger.LogWarning(t.Exception, "GaleCore Trade: no se pudo actualizar la historia"), TaskContinuationOptions.OnlyOnFaulted);
        if (_bars.ContainsKey(TradeUniverse.Spy)) return (_bars, _barsAt, _barNotes);
        if (Saved() is { } saved) return saved;
        return await refresh.WaitAsync(ct);
    }

    private (Dictionary<string, List<DailyBar>> Bars, DateTime At, List<string> Notes)? _saved;

    /// <summary>Lo guardado en disco, sin pedir nada ni tocar el estado de la lectura en curso.</summary>
    private (Dictionary<string, List<DailyBar>> Bars, DateTime At, List<string> Notes)? Saved()
    {
        if (_saved != null) return _saved;
        var raw = ReadDailyDisk(out var legacy);
        if (!raw.TryGetValue(TradeUniverse.Spy, out var spy) || spy.Count == 0) return null;
        var doubts = new List<string>();
        var (bars, _) = Adjust(raw, ReadDisk<TradeDividendList>(DividendsFile), DateTime.UtcNow, doubts);
        if (legacy) doubts.Add(LegacySpyNote);
        return _saved = (bars, File.GetLastWriteTimeUtc((legacy ? LegacyBarsFile : BarsFile)!), doubts);
    }

    /// <summary>
    /// SPY para armar la cadena en pantalla, sin esperar la historia: con la rueda abierta, su cotización; cerrada, el último cierre guardado.
    /// <c>IsStale</c>: abierto y sin cotización, así que el precio es de un cierre y no es el de ahora.
    /// </summary>
    public virtual async Task<(double Spot, bool IsStale)> SpotAsync(CancellationToken ct)
    {
        bool open = Phase(DateTime.UtcNow) == "abierto";
        if (open)
            try
            {
                var live = await LiveAsync(new[] { TradeUniverse.Spy }, new[] { "Quote" }, TimeSpan.FromSeconds(3), ct);
                if (SpotOf(live.GetValueOrDefault((TradeUniverse.Spy, "Quote"))) is { } q) return ((q.Bid + q.Ask) / 2, false);
            }
            catch (Exception ex) when (ex is not OperationCanceledException) { logger.LogWarning(ex, "GaleCore Trade: sin cotización de SPY"); }
        var (bars, _, _) = await QuickBarsAsync(ct);
        if (!bars.TryGetValue(TradeUniverse.Spy, out var spy) || spy.Count == 0) throw new InvalidOperationException("No hay precios de SPY.");
        return (spy[^1].Close, open && (spy[^1].Date != TodayNy(DateTime.UtcNow).ToString("yyyy-MM-dd") || DateTime.UtcNow - _barsAt >= BarsTtl));
    }

    private HashSet<string> _finalSpy = new();
    /// <summary>
    /// Si la vela de SPY de esa fecha llegó en una lectura de otro día, con su rueda terminada. Si DXLink falla se sigue mostrando la última que
    /// había, que puede ser de media rueda: sirve para mirar, no para liquidar.
    /// </summary>
    public virtual bool ReadAfterSession(string date) => _finalSpy.Contains(date);

    private static DateTime Date(string d) => DateTime.SpecifyKind(DateTime.ParseExact(d, "yyyy-MM-dd", CultureInfo.InvariantCulture), DateTimeKind.Utc);

    private static void Merge(Dictionary<string, List<DailyBar>> into, Dictionary<string, List<DailyBar>> fresh)
    {
        foreach (var (symbol, bars) in fresh)
        {
            var known = into.TryGetValue(symbol, out var old) ? old.ToDictionary(b => b.Date) : new();
            foreach (var b in bars) known[b.Date] = b;
            into[symbol] = known.Values.OrderBy(b => b.Date, StringComparer.Ordinal).ToList();
        }
    }

    private async Task<Dictionary<string, List<DailyBar>>> CandlesAsync(IEnumerable<(string Symbol, DateTime From)> wanted, TimeSpan timeout, CancellationToken ct)
    {
        var subs = wanted.Select(w => (w.Symbol == TradeUniverse.Spy ? MarketDataCandleHandler.BuildCandleSymbol(w.Symbol, "d") : w.Symbol + "{=d}",
            "Candle", (long?)new DateTimeOffset(w.From).ToUnixTimeMilliseconds())).ToList();
        if (subs.Count == 0) return new();
        IReadOnlyList<JObject> items;
        if (DateTime.UtcNow < _silentUntil) return new();
        try { items = await streaming.RequestSnapshotAsync(subs, it => (((int?)it["eventFlags"] ?? 0) & 0x18) != 0, timeout, ct).WaitAsync(timeout + ConnectGrace, ct); }
        catch (TimeoutException) { _silentUntil = DateTime.UtcNow + SilentFor; logger.LogWarning("GaleCore Trade: DXLink no conecta; se sigue con la historia guardada"); return new(); }
        catch (Exception ex) when (ex is not OperationCanceledException) { logger.LogWarning(ex, "GaleCore Trade: DXLink no devolvió velas"); return new(); }
        return items.GroupBy(i => ((string?)i["eventSymbol"] ?? "").Split('{')[0]).Where(g => g.Key.Length > 0).ToDictionary(g => g.Key, g => g
            .Select(i => (Time: (long?)i["time"] ?? 0, O: Num(i["open"]), H: Num(i["high"]), L: Num(i["low"]), C: Num(i["close"]), V: Num(i["volume"])))
            .Where(x => x.Time > 0 && x.C is > 0)
            .GroupBy(x => DateTimeOffset.FromUnixTimeMilliseconds(x.Time).UtcDateTime.ToString("yyyy-MM-dd")).Select(d => d.Last() is var x
                ? new DailyBar(d.Key, x.O ?? x.C!.Value, x.H ?? x.C!.Value, x.L ?? x.C!.Value, x.C!.Value, x.V ?? 0) : null!)
            .OrderBy(b => b.Date, StringComparer.Ordinal).ToList());
    }

    private static double? Num(JToken? t)
    {
        if (t == null) return null;
        if (t.Type is JTokenType.Float or JTokenType.Integer) { var v = t.Value<double>(); return double.IsFinite(v) ? v : null; }
        return double.TryParse((string?)t, NumberStyles.Float, CultureInfo.InvariantCulture, out var d) && double.IsFinite(d) ? d : null;
    }

    private string? BarsFile => DataDirectory is { } d ? Path.Combine(d, "history", DailyBarsFileName) : null;
    private string? LegacyBarsFile => DataDirectory is { } d ? Path.Combine(d, "history", "daily.json") : null;

    private Dictionary<string, List<DailyBar>> ReadDailyDisk(out bool legacy)
    {
        var bars = ReadDisk<List<DailyBar>>(BarsFile);
        legacy = false;
        if (bars.Count != 0) return bars;
        bars = ReadDisk<List<DailyBar>>(LegacyBarsFile);
        legacy = bars.TryGetValue(TradeUniverse.Spy, out var spy) && spy.Count > 0;
        return bars;
    }

    private string? DividendsFile => DataDirectory is { } d ? Path.Combine(d, "history", "dividends.json") : null;

    /// <summary>
    /// Las distribuciones del universo, una vez por día de Nueva York y sólo cuando alguien mira; las de un símbolo con un cierre en duda se
    /// vuelven a pedir cada hora, por si la fuente las publicó tarde. Si falla se sigue con lo guardado y se reintenta a los diez minutos.
    /// Usa su propio límite de tiempo: que quien miraba cierre la pestaña no deja la lista a medias.
    /// </summary>
    private async Task RefreshDividendsAsync(DateTime now)
    {
        if (now - _dividendsTriedAt < TimeSpan.FromMinutes(10)) return;
        var due = TradeUniverse.All.Where(s => s.Group != "volatilidad" && (!_dividends.TryGetValue(s.Symbol, out var d) || TodayNy(d.At) < TodayNy(now)
            || (_doubtful.Contains(s.Symbol) && now - d.At > TimeSpan.FromHours(1)))).ToList();
        if (due.Count == 0) return;
        _dividendsTriedAt = now;
        using var limit = new CancellationTokenSource(DividendsTimeout);
        var token = limit.Token; var current = _dividends;
        var found = new ConcurrentDictionary<string, TradeDividendList>();
        var work = Task.WhenAll(due.Chunk((due.Count + 5) / 6).Select(async chunk =>
        {
            foreach (var s in chunk)
                try
                {
                    var r = await SendAsync(new DividendHistoryRequest { Symbol = s.Symbol, From = HistoryStart.ToString("yyyy-MM-dd") }, token);
                    var items = r.Items.Select(i => new TradeDividend(i.ExDate, (double)i.Amount)).ToList();
                    if (Plausible(s.Symbol, items, current.GetValueOrDefault(s.Symbol), now)) found[s.Symbol] = new(now, items);
                }
                catch (Exception ex) { logger.LogDebug(ex, "GaleCore Trade: sin distribuciones de {Symbol}", s.Symbol); }
        }));
        // El margen cubre a quien no atienda la cancelación (la renovación de OAuth): lo que llegó hasta acá se usa igual.
        await Task.WhenAny(work, Task.Delay(DividendsTimeout + TimeSpan.FromSeconds(2)));
        var arrived = found.ToArray();
        if (arrived.Length < due.Count) logger.LogWarning("GaleCore Trade: {Failed} de {Due} símbolos sin distribuciones nuevas", due.Count - arrived.Length, due.Count);
        if (arrived.Length == 0) return;
        var merged = new Dictionary<string, TradeDividendList>(current);
        foreach (var (symbol, list) in arrived) merged[symbol] = list;
        _dividends = merged;
        if (DividendsFile is not { } file) return;
        try
        {
            Directory.CreateDirectory(Path.GetDirectoryName(file)!);
            File.WriteAllText(file + ".tmp", JsonSerializer.Serialize(_dividends, Json));
            File.Move(file + ".tmp", file, true);
        }
        catch (Exception ex) { logger.LogWarning(ex, "GaleCore Trade: no se pudieron guardar las distribuciones"); }
    }

    /// <summary>
    /// Una lista vacía de quien paga, o que pierde distribuciones conocidas, es una falla de la fuente. Si insiste dos días, es una corrección
    /// suya y se acepta: rechazarla siempre dejaría la serie suspendida sin salida.
    /// </summary>
    internal static bool Plausible(string symbol, List<TradeDividend> items, TradeDividendList? known, DateTime now)
    {
        if (items.Count == 0 && !TradeAdjustments.NoDistributions.Contains(symbol)) return false;
        return known == null || now - known.At > TimeSpan.FromDays(2) || known.Items.All(k => string.CompareOrdinal(k.ExDate, HistoryStart.ToString("yyyy-MM-dd")) < 0 || items.Any(i => i.ExDate == k.ExDate));
    }

    private Dictionary<string, T> ReadDisk<T>(string? file)
    {
        try { return file is { } f && File.Exists(f) ? JsonSerializer.Deserialize<Dictionary<string, T>>(File.ReadAllText(f), Json) ?? new() : new(); }
        catch (Exception ex) { logger.LogWarning(ex, "GaleCore Trade: la historia guardada no se pudo leer; se vuelve a pedir"); return new(); }
    }

    /// <summary>Guarda una vez por rueda; la vela de hoy no se guarda mientras se está formando.</summary>
    private void WriteDisk(Dictionary<string, List<DailyBar>> bars, string today, bool open)
    {
        if (BarsFile is not { } file || bars.Count == 0) return;
        try
        {
            var closed = bars.ToDictionary(k => k.Key, k => k.Value.Where(b => string.CompareOrdinal(b.Date, today) < 0 || (!open && b.Date == today)).ToList());
            var stamp = closed.TryGetValue("SPY", out var spy) && spy.Count > 0 ? spy[^1].Date + ":" + closed.Values.Sum(v => v.Count) : "";
            if (stamp == _written) return;
            Directory.CreateDirectory(Path.GetDirectoryName(file)!);
            File.WriteAllText(file + ".tmp", JsonSerializer.Serialize(closed, Json));
            File.Move(file + ".tmp", file, true);
            _written = stamp;
        }
        catch (Exception ex) { logger.LogWarning(ex, "GaleCore Trade: no se pudo guardar la historia"); }
    }
    private string _written = "";

    // ── Cadena ──

    private async Task<T> SendAsync<T>(IRequest<T> request, CancellationToken ct)
    {
        using var scope = scopes.CreateScope();
        return await scope.ServiceProvider.GetRequiredService<IMediator>().Send(request, ct);
    }

    internal virtual async Task<List<(Expiration Exp, int Dte)>> ExpirationsAsync(CancellationToken ct)
    {
        var today = TodayNy(DateTime.UtcNow);
        OptionChainsResponse chain;
        try { chain = await SendAsync(new OptionChainsRequest { Symbol = TradeUniverse.Spy }, ct); }
        catch (Exception ex) when (ex is not OperationCanceledException) { throw new InvalidOperationException("Tastytrade no respondió: no hay cadena de opciones.", ex); }
        return (chain?.expirations ?? new()).Where(e => CreditSpreadCandidateBuilder.ExpirationTypes.Contains(e.ExpirationType)
                && !string.Equals(e.SettlementType, "AM", StringComparison.OrdinalIgnoreCase) && DateOnly.TryParse(e.ExpirationDate, CultureInfo.InvariantCulture, out _))
            .Select(e => (e, DateOnly.Parse(e.ExpirationDate, CultureInfo.InvariantCulture).DayNumber - today.DayNumber))
            .Where(e => e.Item2 >= 1).OrderBy(e => e.Item2).ToList();
    }

    /// <summary>La lista de vencimientos y strikes casi no cambia: se guarda cinco minutos.</summary>
    private async Task<List<(Expiration Exp, int Dte)>> CachedExpirationsAsync(CancellationToken ct)
    {
        Task<List<(Expiration Exp, int Dte)>> read;
        lock (_expirationsLock)
        {
            var now = DateTime.UtcNow;
            var today = TodayNy(now);
            var (day, at, cached) = _expirations;
            if (cached == null || day != today || cached.IsFaulted || cached.IsCanceled || now - at > GreeksTtl
                || cached.IsCompletedSuccessfully && cached.Result.Count == 0)
                _expirations = (today, now, cached = FetchExpirationsAsync());
            read = cached;
        }
        var list = await read.WaitAsync(ct);
        if (list.Count == 0)
            lock (_expirationsLock)
                if (_expirations.Read == read) _expirations = default;
        return list;
    }

    private async Task<List<(Expiration Exp, int Dte)>> FetchExpirationsAsync()
    {
        await Task.Yield();   // la consulta al proveedor queda fuera del candado
        return await ExpirationsAsync(CancellationToken.None);
    }

    /// <summary>Estructura temporal: el strike central de unos doce vencimientos, de una semana a cuatro meses (dos símbolos cada uno).</summary>
    public virtual async Task<List<ExpirySummary>> TermAsync(double spot, CancellationToken ct)
    {
        var cached = _term;
        if (cached != null && cached.Spot == spot && DateTime.UtcNow - cached.At < GreeksTtl) return cached.Rows;
        var all = await CachedExpirationsAsync(ct);
        var wanted = new[] { 2, 7, 14, 21, 28, 60, 90, 120 }.Select(t => all.OrderBy(e => Math.Abs(e.Dte - t)).FirstOrDefault())
            .Concat(all.Where(e => e.Dte is >= 30 and <= 45)).Where(e => e.Exp != null).DistinctBy(e => e.Exp.ExpirationDate).OrderBy(e => e.Dte).ToList();
        var picks = wanted.Select(e => (e.Exp, e.Dte, Strike: e.Exp.strikes.Where(s => s.CallStreamerSymbol != null && s.PutStreamerSymbol != null)
            .OrderBy(s => Math.Abs(double.Parse(s.StrikePrice, CultureInfo.InvariantCulture) - spot)).FirstOrDefault())).Where(p => p.Strike != null).ToList();
        var symbols = picks.SelectMany(p => new[] { p.Strike!.CallStreamerSymbol, p.Strike.PutStreamerSymbol }).ToList();
        var live = await LiveAsync(symbols, new[] { "Quote", "Greeks" }, TimeSpan.FromSeconds(8), ct);
        var rows = picks.Select(p =>
        {
            double k = double.Parse(p.Strike!.StrikePrice, CultureInfo.InvariantCulture);
            return TradeChainMath.Summarize(p.Exp.ExpirationDate, p.Dte, spot, new[] { Row(k, "C", p.Strike.CallStreamerSymbol, p.Strike.call, live), Row(k, "P", p.Strike.PutStreamerSymbol, p.Strike.put, live) });
        }).Where(r => r.AtmIv != null).ToList();
        if (rows.Count > 0) _term = new(DateTime.UtcNow, spot, rows);
        return rows;
    }

    internal virtual async Task<Dictionary<(string, string), JObject>> LiveAsync(IReadOnlyList<string> symbols, string[] types, TimeSpan timeout, CancellationToken ct)
    {
        var subs = symbols.SelectMany(s => types.Select(t => (s, t, (long?)null))).ToList();
        var items = await streaming.RequestSnapshotAsync(subs, _ => true, timeout, ct).WaitAsync(timeout + ConnectGrace * 2, ct);   // una cadena entera tarda más en suscribirse
        var map = new Dictionary<(string, string), JObject>();
        foreach (var i in items) map[((string?)i["eventSymbol"] ?? "", (string?)i["eventType"] ?? "")] = i;
        return map;
    }

    internal static OptionRow Row(double strike, string type, string streamer, string? occ, Dictionary<(string, string), JObject> live, GammaExposureStrike? g = null)
    {
        live.TryGetValue((streamer, "Quote"), out var q); live.TryGetValue((streamer, "Greeks"), out var k); live.TryGetValue((streamer, "Trade"), out var t);
        double? iv = Num(k?["volatility"]) ?? (g == null ? null : type == "C" ? g.CallIV : g.PutIV);
        double? delta = Num(k?["delta"]) ?? (g == null ? null : type == "C" ? g.CallDelta : g.PutDelta);
        long? oi = g == null ? null : type == "C" ? g.CallOI : g.PutOI;
        // Volumen: sólo el del día en curso; un evento Trade de otra rueda trae el volumen de aquélla.
        double? volume = Num(t?["dayVolume"]);
        if (volume != null && (long?)t!["dayId"] is long day && day != (TodayNy(DateTime.UtcNow).DayNumber - new DateOnly(1970, 1, 1).DayNumber)) volume = 0;
        return new OptionRow(strike, type, Num(q?["bidPrice"]), Num(q?["askPrice"]), iv is > 0 ? iv : null, iv is > 0 ? delta : null, Num(k?["gamma"]) ?? (type == "C" ? g?.CallGamma : g?.PutGamma),
            Num(k?["theta"]), Num(k?["vega"]), volume, oi is > 0 ? oi : null, streamer, occ) { BidSize = Num(q?["bidSize"]), AskSize = Num(q?["askSize"]), QuotedAt = QuotedAt(q) ?? ReceivedAt(q), ByReceipt = QuotedAt(q) == null && ReceivedAt(q) != null };
    }

    /// <summary>Cuándo llegó ese precio a GaleCore. Viaja con él aunque salga de la memoria: si la fuente se corta, envejece.</summary>
    private static DateTime? ReceivedAt(JObject? q) => Num(q?["receivedAt"]) is double ms && ms > 0 ? DateTimeOffset.FromUnixTimeMilliseconds((long)ms).UtcDateTime : null;
    private static DateTime? QuotedAt(JObject? q) => q == null ? null : DataFreshness.QuoteTime((long)(Num(q["bidTime"]) ?? 0), (long)(Num(q["askTime"]) ?? 0), (long)(Num(q["eventTime"]) ?? 0));

    /// <summary>La cotización de SPY; null si falta una punta o están cruzadas.</summary>
    internal static SpotQuote? SpotOf(JObject? q) =>
        Num(q?["bidPrice"]) is double bid && Num(q?["askPrice"]) is double ask && bid > 0 && ask >= bid ? new(bid, ask, Num(q!["bidSize"]), Num(q["askSize"]), QuotedAt(q) ?? ReceivedAt(q)) { ByReceipt = QuotedAt(q) == null && ReceivedAt(q) != null } : null;

    /// <summary>
    /// La cadena de un vencimiento (por defecto, el de 30 a 45 días más cercano a 37): cotización y volumen del momento, griegas y OI
    /// del cálculo de gamma que ya usa Mercado. Strikes a menos de 12 % del precio. Espera todo.
    /// </summary>
    public virtual async Task<TradeChain> ChainAsync(double spot, string? expiration, CancellationToken ct, bool fresh = false) =>
        await (await ReadChainAsync(spot, expiration, ct, fresh)).Full.WaitAsync(ct);

    /// <summary>
    /// La misma cadena para la pantalla: precios y griegas enseguida. Si volumen, OI y paredes no llegan en <see cref="ExtrasWait"/>, va sin ellos, lo dice y
    /// queda marcada <c>Loading</c>; el pedido siguiente ya los trae.
    /// </summary>
    public virtual async Task<TradeChain> ScreenChainAsync(double spot, string? expiration, CancellationToken ct)
    {
        var read = await ReadChainAsync(spot, expiration, ct, false);
        await Task.WhenAny(read.Full, Task.Delay(ExtrasWait, ct));
        return read.Full.IsCompletedSuccessfully ? read.Full.Result : read.Base;
    }

    private async Task<ChainRead> ReadChainAsync(double spot, string? expiration, CancellationToken ct, bool fresh)
    {
        var all = await CachedExpirationsAsync(ct);
        var (exp, dte) = expiration != null ? all.FirstOrDefault(e => e.Exp.ExpirationDate == expiration)
            : all.Where(e => e.Dte is >= 30 and <= 45).OrderBy(e => Math.Abs(e.Dte - 37)).FirstOrDefault();
        if (exp == null) throw new NoExpirationException(expiration == null ? "No hay vencimientos de 30 a 45 días." : $"No existe el vencimiento {expiration}.");
        var key = exp.ExpirationDate;
        Task<ChainRead> task;
        // Un candado corto: sólo para que dos pedidos del mismo vencimiento compartan la lectura.
        lock (_chains)
        {
            if (!fresh && _chains.TryGetValue(key, out var hit) && hit.Spot == spot && DateTime.UtcNow - hit.At < ChainTtl
                && !hit.Read.IsFaulted && !hit.Read.IsCanceled) task = hit.Read;
            else
            {
                task = FetchChainAsync(spot, exp, dte);
                _chains[key] = (DateTime.UtcNow, spot, task);
            }
        }
        var read = await task.WaitAsync(ct);
        // Sin ninguna cotización no se guarda: el pedido siguiente vuelve a leer.
        if (!read.Base.Rows.Any(r => r.Quoted))
            lock (_chains) if (_chains.TryGetValue(key, out var c) && c.Read == task) _chains.TryRemove(key, out _);
        return read;
    }

    private async Task<ChainRead> FetchChainAsync(double spot, Expiration exp, int dte)
    {
        await Task.Yield();   // nada de esto corre dentro del candado
        var key = exp.ExpirationDate;
        var strikes = exp.strikes.Select(s => (K: double.Parse(s.StrikePrice, CultureInfo.InvariantCulture), S: s))
            .Where(s => Math.Abs(s.K / spot - 1) <= 0.12 && s.S.CallStreamerSymbol != null && s.S.PutStreamerSymbol != null).OrderBy(s => s.K).ToList();
        var symbols = strikes.SelectMany(s => new[] { s.S.CallStreamerSymbol, s.S.PutStreamerSymbol }).ToList();
        // Precios primero en la cola de la fuente; volumen y gamma salen a la vez, sin frenarlos.
        var quoting = LiveAsync(symbols, new[] { "Quote", "Greeks" }, TimeSpan.FromSeconds(10), CancellationToken.None);
        // La mayoría de los strikes lejanos no operó en el día: sin evento Trade no se espera de más.
        var trading = LiveAsync(symbols, new[] { "Trade" }, TimeSpan.FromSeconds(4), CancellationToken.None);
        var exposing = GexAsync(key, dte);
        var live = await quoting;
        var at = DateTime.UtcNow;

        TradeChain Compose(Dictionary<(string, string), JObject> map, GammaExposureResponse? gex, List<string> notes, bool loading)
        {
            var byStrike = gex?.Strikes.ToDictionary(s => s.Strike) ?? new();
            var rows = strikes.SelectMany(s => new[]
            {
                Row(s.K, "C", s.S.CallStreamerSymbol, s.S.call, map, byStrike.GetValueOrDefault(s.K)),
                Row(s.K, "P", s.S.PutStreamerSymbol, s.S.put, map, byStrike.GetValueOrDefault(s.K)),
            }).ToList();
            int quoted = rows.Count(r => r.Quoted);
            if (quoted < rows.Count) notes.Add($"Cotizan {quoted} de {rows.Count} opciones de este vencimiento.");
            return new TradeChain(TradeChainMath.Summarize(key, dte, spot, rows), spot, at, rows, gex?.CallWall, gex?.PutWall, gex?.GammaZeroLevel, notes) { Loading = loading };
        }

        async Task<TradeChain> CompleteAsync()
        {
            var map = new Dictionary<(string, string), JObject>(live);
            var notes = new List<string>();
            try { foreach (var (k, v) in await trading) map[k] = v; }
            catch (TimeoutException) { notes.Add("Volumen: la fuente no respondió."); }
            var (gex, problem) = await exposing;
            if (problem != null) notes.Insert(0, problem);
            return Compose(map, gex, notes, false);
        }

        var full = CompleteAsync();
        _ = full.ContinueWith(t => logger.LogWarning(t.Exception, "GaleCore Trade: no se completó la cadena"), TaskContinuationOptions.OnlyOnFaulted);
        return new(Compose(live, null, new() { "Volumen, OI y paredes: cargando." }, true), full);
    }

    /// <summary>Gamma de un vencimiento (griegas de respaldo, OI y paredes). Es lo más lento: de a uno, con su propio límite y sin frenar precios.</summary>
    private async Task<(GammaExposureResponse? Gex, string? Problem)> GexAsync(string key, int dte)
    {
        if (_gex.TryGetValue(key, out var g) && DateTime.UtcNow - g.At < GreeksTtl) return (g.Gex, null);
        await _gexLock.WaitAsync();
        try
        {
            if (_gex.TryGetValue(key, out g) && DateTime.UtcNow - g.At < GreeksTtl) return (g.Gex, null);
            using var limit = new CancellationTokenSource(TimeSpan.FromSeconds(90));
            var gex = await SendAsync(new GammaExposureRequest { Symbol = TradeUniverse.Spy, TargetDte = dte, MaxDTE = dte, ExpirationTypes = CreditSpreadCandidateBuilder.ExpirationTypes }, limit.Token).WaitAsync(limit.Token);
            if (gex?.Expiration != key) return (null, "Griegas y OI: vinieron de otro vencimiento y no se usan.");
            _gex[key] = (DateTime.UtcNow, gex);
            return (gex, null);
        }
        catch (Exception ex) { logger.LogWarning(ex, "GaleCore Trade: sin griegas de {Exp}", key); return (null, "Griegas y OI: la fuente no respondió."); }
        finally { _gexLock.Release(); }
    }

    /// <summary>
    /// Precio de ahora de unas pocas opciones, para preparar, confirmar, seguir o cerrar una operación. No pide la cadena entera: responde en
    /// segundos, cuesta una docena de suscripciones y no toca el caché. SPY sale de su propia cotización; sin ella va el último cierre, marcado con <c>SpotIsClose</c>.
    /// </summary>
    public virtual async Task<TradeChain> LegsAsync(string expiration, IEnumerable<double> strikes, CancellationToken ct)
    {
        var chains = await LegsAsync(new Dictionary<string, IReadOnlyCollection<double>> { [expiration] = strikes.ToHashSet() }, ct);
        return chains.GetValueOrDefault(expiration) ?? throw new NoExpirationException($"No existe el vencimiento {expiration}.");
    }

    /// <summary>
    /// Lo mismo para patas de varios vencimientos, en un solo pedido: todas quedan con el mismo SPY y la misma hora. Leídas una por una, el SPY de cada vencimiento es otro y el resultado de un
    /// calendar se corre. Un vencimiento que no existe no vuelve.
    /// </summary>
    public virtual async Task<Dictionary<string, TradeChain>> LegsAsync(IReadOnlyDictionary<string, IReadOnlyCollection<double>> wanted, CancellationToken ct)
    {
        var found = (await CachedExpirationsAsync(ct)).Where(e => wanted.ContainsKey(e.Exp.ExpirationDate)).Select(e => (e.Exp, e.Dte, Strikes: e.Exp.strikes.Select(s => (K: double.Parse(s.StrikePrice, CultureInfo.InvariantCulture), S: s))
            .Where(s => wanted[e.Exp.ExpirationDate].Contains(s.K) && s.S.CallStreamerSymbol != null && s.S.PutStreamerSymbol != null).ToList())).ToList();
        if (found.Count == 0) return new();
        var symbols = found.SelectMany(f => f.Strikes).SelectMany(s => new[] { s.S.CallStreamerSymbol, s.S.PutStreamerSymbol }).ToList();
        var live = await LiveAsync(symbols.Append(TradeUniverse.Spy).ToList(), new[] { "Quote" }, TimeSpan.FromSeconds(3), ct);
        var at = DateTime.UtcNow;
        // Las griegas no deciden nada acá: si no llegan rápido, la estructura se muestra sin ellas.
        foreach (var (k, v) in await LiveAsync(symbols, new[] { "Greeks" }, TimeSpan.FromSeconds(2), ct)) live[k] = v;
        var quote = SpotOf(live.GetValueOrDefault((TradeUniverse.Spy, "Quote")));
        double spot = quote != null ? (quote.Bid + quote.Ask) / 2 : (await BarsAsync(ct)).Bars[TradeUniverse.Spy][^1].Close;
        return found.ToDictionary(f => f.Exp.ExpirationDate, f =>
        {
            var rows = f.Strikes.SelectMany(s => new[] { Row(s.K, "C", s.S.CallStreamerSymbol, s.S.call, live), Row(s.K, "P", s.S.PutStreamerSymbol, s.S.put, live) }).ToList();
            return new TradeChain(TradeChainMath.Summarize(f.Exp.ExpirationDate, f.Dte, spot, rows), spot, at, rows, null, null, null, new()) { SpotQuote = quote, SpotIsClose = quote == null };
        });
    }

    // ── Eventos ──

    /// <summary>Revisiones anuales que FRED lista bajo el mismo informe: no son la publicación del mes.</summary>
    private static readonly HashSet<string> Revisions = new() { "2023-02-10", "2024-01-10", "2024-02-09", "2024-08-21" };

    /// <summary>Eventos con fecha conocida a esa fecha, y qué no se pudo saber. FRED no publica fechas futuras: por eso PIB y PCE faltan.</summary>
    public virtual async Task<(List<TradeEvent> Events, List<string> Missing)> EventsAsync(DateOnly from, DateOnly to, bool live, CancellationToken ct)
    {
        var events = new List<TradeEvent>(); var missing = new List<string>();
        void Add(string name, string kind, DateOnly d, string? time, string source) { if (d >= from && d <= to) events.Add(new(name, kind, d.ToString("yyyy-MM-dd"), time, d.DayNumber - from.DayNumber, source)); }
        // El BLS no publica los meses ya pasados: para la práctica, las mismas fechas salen de FRED (10 = CPI, 50 = empleo).
        if (!live) try
        {
            var r = await SendAsync(new FredReleaseDatesRequest { From = from.ToDateTime(TimeOnly.MinValue), To = to.ToDateTime(TimeOnly.MinValue), ReleaseIds = "10,50" }, ct);
            foreach (var x in (r.Data ?? new()).Where(x => !Revisions.Contains(x.Date))) Add(x.ReleaseId == 10 ? "Inflación (CPI)" : "Empleo", "macro", DateOnly.ParseExact(x.Date, "yyyy-MM-dd", CultureInfo.InvariantCulture), "08:30", "FRED");
        }
        catch (Exception ex) when (ex is not OperationCanceledException) { logger.LogWarning(ex, "GaleCore Trade: sin fechas históricas de FRED"); missing.Add("Fechas de inflación y empleo: FRED no respondió."); }
        else try
        {
            var r = await SendAsync(new BlsReleaseDatesRequest { From = from.ToDateTime(TimeOnly.MinValue), To = to.ToDateTime(TimeOnly.MinValue) }, ct);
            foreach (var x in r.Data ?? new()) Add(x.Release switch { "cpi" => "Inflación (CPI)", "ppi" => "Precios mayoristas (PPI)", "empsit" => "Empleo", _ => x.Name }, "macro", DateOnly.Parse(x.Date, CultureInfo.InvariantCulture), x.Time, "BLS");
        }
        catch (Exception ex) when (ex is not OperationCanceledException) { logger.LogWarning(ex, "GaleCore Trade: sin calendario BLS"); missing.Add("Fechas de inflación y empleo: el BLS no respondió."); }
        try
        {
            var years = string.Join(",", Enumerable.Range(from.Year, to.Year - from.Year + 1));
            var r = await SendAsync(new FomcMeetingsRequest { Years = years }, ct);
            foreach (var m in r.Data ?? new()) Add("Decisión de la Fed", "fed", m.End, "14:00", "Reserva Federal");
        }
        catch (Exception ex) when (ex is not OperationCanceledException) { logger.LogWarning(ex, "GaleCore Trade: sin calendario FOMC"); missing.Add("Reuniones de la Fed: la fuente no respondió."); }
        if (live)
        {
            var giants = TradeUniverse.Of("gigante").ToList();
            try
            {
                var r = await SendAsync(new MarketMetricsVolatilityRequest { Symbols = string.Join(",", giants.Select(g => g.Symbol)) }, ct);
                foreach (var g in giants)
                {
                    var date = r?.Items?.FirstOrDefault(i => string.Equals(i.Symbol, g.Symbol, StringComparison.OrdinalIgnoreCase))?.Earnings?.ExpectedReportDate;
                    if (DateOnly.TryParseExact(date, "yyyy-MM-dd", CultureInfo.InvariantCulture, DateTimeStyles.None, out var d) && d >= from) Add($"Balance de {g.Name}", "balance", d, null, "Tastytrade");
                    else missing.Add($"Fecha del próximo balance de {g.Name}.");
                }
            }
            catch (Exception ex) when (ex is not OperationCanceledException) { logger.LogWarning(ex, "GaleCore Trade: sin balances"); missing.Add("Balances de las gigantes: la fuente no respondió."); }
        }
        else missing.Add("Balances de las gigantes: no hay fechas históricas guardadas.");
        for (var d = from; d <= to; d = d.AddDays(1))
        {
            if (d.DayOfWeek == DayOfWeek.Friday && d.Day is >= 15 and <= 21) Add(d.Month % 3 == 0 ? "Vencimiento trimestral" : "Vencimiento mensual", "vencimiento", d, null, "calendario");
            if (d.DayOfWeek is DayOfWeek.Saturday or DayOfWeek.Sunday) continue;
            var kind = NyseCalendar.Kind(d);
            if (kind == NyseDay.Closed) Add("Mercado cerrado", "feriado", d, null, "NYSE");
            else if (kind == NyseDay.EarlyClose) Add("Cierre a las 13:00 de Nueva York", "feriado", d, null, "NYSE");
        }
        missing.Add("PIB, ingresos y PCE: sus fechas futuras no están en las fuentes actuales.");
        return (events.OrderBy(e => e.Days).ThenBy(e => e.Time ?? "").ToList(), missing);
    }
}

/// <summary>Ese vencimiento no está en la cadena. No es una falla de los precios.</summary>
public class NoExpirationException(string message) : InvalidOperationException(message);
