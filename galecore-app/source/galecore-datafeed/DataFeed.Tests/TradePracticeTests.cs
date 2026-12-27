using System.Globalization;
using System.IO.Compression;
using DataFeed.Application.App.Trade;
using DataFeed.Application.Functions;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.Logging.Abstractions;
using Xunit;

namespace DataFeed.Tests;

/// <summary>La salida planeada y el pase en la práctica (WS-0158), con ruedas y cadenas inventadas en una carpeta temporal.</summary>
public sealed class TradePracticeTests : IDisposable
{
    private static readonly DateOnly First = new(2024, 1, 1);
    private readonly string _root = Path.Combine(Path.GetTempPath(), "gc-practica-" + Guid.NewGuid().ToString("N"));

    private sealed class Market(List<DailyBar> spy) : TradeMarket(null!, null!, new ConfigurationBuilder().Build(), NullLogger<TradeMarket>.Instance)
    {
        public override Task<(Dictionary<string, List<DailyBar>> Bars, DateTime At, List<string> Notes)> BarsAsync(CancellationToken ct) =>
            Task.FromResult((new Dictionary<string, List<DailyBar>> { [TradeUniverse.Spy] = spy }, DateTime.UtcNow, new List<string>()));
    }

    private TradePractice Practice()
    {
        static string I(FormattableString s) => FormattableString.Invariant(s);
        var days = Enumerable.Range(0, 120).Select(First.AddDays).Where(d => d.DayOfWeek is not (DayOfWeek.Saturday or DayOfWeek.Sunday)).Take(36).ToList();
        Directory.CreateDirectory(Path.Combine(_root, "practice", "days"));
        File.WriteAllLines(Path.Combine(_root, "practice", "spy.csv"), days.Select(d => I($"{d:yyyy-MM-dd},700,700,700,700,1")).Prepend("h"));
        var expiration = First.AddDays(39);
        foreach (var d in days)
        {
            int dte = expiration.DayNumber - d.DayNumber; if (dte < 0) dte = 0;
            using var w = new StreamWriter(new GZipStream(File.Create(Path.Combine(_root, "practice", "days", $"{d:yyyy-MM-dd}.csv.gz")), CompressionLevel.Fastest));
            w.WriteLine("h");
            for (int k = 640; k <= 760; k++) foreach (var t in new[] { "C", "P" })
            {
                double price = BlackScholes.Price(t == "C", 700, 0.15, k, dte, 0), delta = dte == 0 ? 0 : t == "C" ? BlackScholes.CallGreeks(700, 0.15, k, dte, 0).Delta : BlackScholes.PutGreeks(700, 0.15, k, dte, 0).Delta;
                w.WriteLine(I($"{expiration:yyyy-MM-dd},{k},{t},{Math.Max(0, price - 0.01):0.00},{price + 0.01:0.00},0.15,{delta:0.0000},0,0,0,1,1"));
            }
        }
        // 400 velas previas: lo que exige la práctica para poder sortear la primera rueda.
        var spy = Enumerable.Range(1, 400).Select(i => First.AddDays(-i)).Reverse().Concat(days).Select(d => new DailyBar(d.ToString("yyyy-MM-dd", CultureInfo.InvariantCulture), 700, 700, 700, 700, 1)).ToList();
        var config = new ConfigurationBuilder().AddInMemoryCollection(new Dictionary<string, string?> { ["Trade:DataDirectory"] = _root }).Build();
        return new TradePractice(new Market(spy), new TradeFiles(config, NullLogger<TradeFiles>.Instance));
    }

    [Fact]
    public async Task Sorteo_trae_el_calendario_y_avanzar_se_frena_en_la_salida_planeada()
    {
        var p = Practice(); var v = await p.StartAsync(default);
        Assert.NotEmpty(v.Sessions!);
        int dte = 39 - (35 - v.Sessions!.Count);   // sólo se sortean las primeras cuatro ruedas, de lunes a jueves: una rueda, un día
        int exit = v.Sessions[2];
        v = await p.OpenAsync(v.Id, PracticePlan.Inverse, dte, 0.2, 5, null, "prueba", default, exit);
        Assert.Equal(exit, v.Position!.ExitDays);
        Assert.Equal((dte, exit), (v.Steps[^1].Dte, v.Steps[^1].ExitDays));
        v = await p.AdvanceAsync(v.Id, 5, default);
        Assert.Equal((3, 0), (v.Day, v.Position!.ExitDays));          // llegó: se frena y no cierra sola
        v = await p.AdvanceAsync(v.Id, 1, default);
        Assert.Equal(4, v.Day);                                        // y deja seguir
        Assert.True(v.Position!.ExitDays < 0);
        v = await p.CloseAsync(v.Id, "fin", default);
        Assert.Null(v.Position);
    }

    [Fact]
    public async Task El_pase_guarda_lo_que_se_miraba_y_una_salida_que_no_es_rueda_se_rechaza()
    {
        var p = Practice(); var v = await p.StartAsync(default); int dte = 39 - (35 - v.Sessions!.Count);
        v = await p.PassAsync(v.Id, "sin motivo", default, dte, v.Sessions[1]);
        Assert.Equal(("no opera", dte, v.Sessions![1]), (v.Steps[^1].Action, v.Steps[^1].Dte!.Value, v.Steps[^1].ExitDays!.Value));
        int closed = Enumerable.Range(1, 14).First(d => !v.Sessions.Contains(d));
        await Assert.ThrowsAsync<PracticeException>(() => p.PassAsync(v.Id, "x", default, dte, closed));
        await Assert.ThrowsAsync<PracticeException>(() => p.OpenAsync(v.Id, "iron_condor", dte, 0.2, 5, null, null, default, dte + 1));
    }

    public void Dispose() { try { Directory.Delete(_root, true); } catch (IOException) { /* carpeta temporal */ } }
}
