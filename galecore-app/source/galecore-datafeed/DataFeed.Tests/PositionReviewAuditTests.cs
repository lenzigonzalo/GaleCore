using DataFeed.Application.App.Shared;
using DataFeed.Application.App.Runtime.Contracts;
using DataFeed.Application.App.Trade;

namespace DataFeed.Tests;

/// <summary>Lo que encontró la auditoría 2 (WS-0157) en la revisión de posiciones y en la credencial de la IA. Datos inventados.</summary>
public class PositionReviewAuditTests
{
    private static readonly DateTime Entry = new(2026, 12, 28, 15, 0, 0, DateTimeKind.Utc), Open = new(2026, 12, 29, 16, 0, 0, DateTimeKind.Utc);

    /// <summary>El condor común con la hora de cada punta, leído con la bolsa abierta.</summary>
    private static ReviewSnapshot Photo(TimeSpan age) => ReviewCases.Photo(Open) with { MarketOpen = true, Quotes = ReviewCases.Photo().Quotes.Select(q => q! with { QuotedAt = Open - age }).ToArray() };

    [Fact]
    public void Con_puntas_de_hace_una_hora_nada_se_presenta_como_vigente()
    {
        var p = ReviewCases.Position(ReviewCases.Condor, 40, ReviewCases.Photo(Entry)) with
        {
            Thesis = new("prueba", null, new[] { new ThesisCondition("r", "otra", "pierde más de 1 USD", "resultado_usd", "<", -1) }),
        };
        var fresh = Photo(TimeSpan.FromSeconds(5)); var old = Photo(TimeSpan.FromHours(1)); var dates = PositionReview.Dates(p, Open);
        PositionReviewView View(ReviewSnapshot s) => PositionReview.Build(p, s, Array.Empty<TradeEvent>(), Array.Empty<string>(), new Dictionary<string, ReviewReading>(), Open);
        Assert.Equal("invalidada", View(fresh).Thesis.State); Assert.Equal("parcial", View(old).Thesis.State); Assert.Equal("dato_viejo", View(old).Thesis.Conditions[0].State);

        var now = PositionOutcomes.Build(p, fresh, dates, Open); var late = PositionOutcomes.Build(p, old, dates, Open);
        Assert.Equal("ok", now.Quality); Assert.Contains(now.Signals!.Structure, x => x == "El stop se cumple ahora.");
        Assert.Equal("con_reservas", late.Quality); Assert.DoesNotContain(late.Signals!.Structure, x => x.Contains("se cumple ahora")); Assert.Contains(late.Assumptions, x => x.Contains("no son vigentes"));

        Assert.DoesNotContain(PositionReviewAttribution.Build(p, fresh).Assumptions, x => x.Contains("no son vigentes")); Assert.Contains(PositionReviewAttribution.Build(p, old).Assumptions, x => x.Contains("no son vigentes"));
        Assert.All(PositionReviewAlternatives.Build(p, old, dates, Open, Array.Empty<ReviewChangeOrder>()).Where(a => a.Missing == null), a => Assert.Contains(a.Notes, x => x.Contains("no son vigentes")));
    }

    [Theory]
    [InlineData("sin_hora")]
    [InlineData("vieja")]
    [InlineData("cerrado")]
    public void Sin_precio_vigente_ninguna_senal_habla_de_ahora(string caso)
    {
        var p = ReviewCases.Position(ReviewCases.Condor, 40, ReviewCases.Photo(Entry)); var good = Photo(TimeSpan.FromSeconds(5));
        var s = caso switch
        {
            "sin_hora" => good with { Quotes = good.Quotes.Select((q, i) => i == 0 ? q! with { QuotedAt = null } : q).ToArray() },   // una sola pata sin hora ya alcanza para no saber
            "vieja" => Photo(TimeSpan.FromHours(1)),
            _ => good with { MarketOpen = false },
        };
        Assert.Contains(PositionOutcomes.Build(p, good, PositionReview.Dates(p, Open), Open).Signals!.Execution, x => x.Contains(" ahora"));
        var v = PositionOutcomes.Build(p, s, PositionReview.Dates(p, Open), Open);
        Assert.Equal("con_reservas", v.Quality); Assert.All(v.Signals!.Structure.Concat(v.Signals.Execution), x => Assert.DoesNotContain("ahora", x));
    }

    [Fact]
    public void Un_resultado_cargado_por_el_trader_se_muestra_sin_repartirlo()
    {
        var closed = new PaperPosition(new ShadowPosition
        {
            PositionId = "p9", Status = "CLOSED", EntryCredit = 1.20, EntryAt = Entry, ExitAt = Open, ExitReason = "MANUAL", RealizedPnl = -42,
            Legs = ReviewCases.Condor.Select(l => new ShadowLeg { Side = l.Side, Type = l.Type, Strike = l.Strike!.Value, Expiration = l.Expiration, Quantity = 1 }).ToList(),
        }, new PaperThesis("trader", "iron_condor", 0.2, 5, "prueba", new(), new(), "texto"), "ibkr-paper", "GCT-X", new(), new()) { ResultNote = "Resultado que figura en TWS" };
        var (p, _) = PositionReviewAdapter.FromPaper(closed, Array.Empty<string>()); var v = PositionReviewClosing.Build(p)!;
        Assert.Equal((-42d, "perdida"), (v.NetUsd!.Value, v.Result)); Assert.True(v.Attribution.Final);
        Assert.Null(v.Attribution.GrossUsd); Assert.Equal("sin_atribuir", v.Attribution.State); Assert.Null(p.Exit!.CashUsd);
        Assert.Contains(v.Attribution.CannotConclude, x => x.Contains("cargó el trader")); Assert.Equal(-42, Math.Round(v.Attribution.Parts.Sum(x => x.Usd) + v.Attribution.UnattributedUsd!.Value, 2));
    }

    [Fact]
    public void Los_archivos_guardados_antes_de_abrir_la_posicion_no_se_leen()
    {
        var dir = Directory.CreateTempSubdirectory("review").FullName;
        try
        {
            foreach (var f in new[] { "evidence-20261101120000.jsonl", "evidence-20261229120000.jsonl", "evidence-sinfecha.jsonl", "evidence.jsonl" }) File.WriteAllText(Path.Combine(dir, f), "{\"positionId\":\"p9\",\"f\":\"" + f + "\"}\n");
            var p = new PaperPosition(new ShadowPosition { PositionId = "p9", EntryAt = Entry }, new PaperThesis("trader", "iron_condor", 0.2, 5, "prueba", new(), new(), "texto"), "ibkr-paper", "GCT-X", new(), new());
            var (lines, complete) = PositionReviewAdapter.Evidence(dir, p); Assert.True(complete); Assert.Equal(3, lines.Count);
            // Con tope: avisa que falta algo y se puede cortar.
            var few = PositionReviewAdapter.Evidence(dir, p, maxLines: 1); Assert.False(few.Complete); Assert.Single(few.Lines); Assert.False(PositionReviewAdapter.Evidence(dir, p, maxBytes: 60).Complete);
            Assert.ThrowsAny<OperationCanceledException>(() => PositionReviewAdapter.Evidence(dir, p, new CancellationToken(true))); Assert.DoesNotContain(lines, l => l.Contains("20261101"));
        }
        finally { Directory.Delete(dir, true); }
    }

    [Fact]
    public void La_regla_de_salida_se_nombra_igual_que_en_el_registro() =>
        Assert.Equal($"{PaperLimits.ExitRule} {PaperLimits.ExitRuleVersion}", PositionReview.Dates(ReviewCases.Position(ReviewCases.Condor, 120), Open).RuleVersion);

    [Theory]
    [InlineData("otra, gcai_a", null)]
    [InlineData("gcai_a,gcai_a", null)]
    [InlineData(null, "Basic x, Bearer gcai_a")]
    public void Una_cabecera_combinada_no_esconde_la_clave_de_la_IA(string? key, string? authorization) => Assert.Equal("gcai_a", AiAccess.Presented(new[] { key }, new[] { authorization }));

    [Fact]
    public void Una_lectura_que_guarda_un_archivo_no_esta_en_la_lista() => Assert.False(AiAccess.Allows("GET", "App/Macro/Snapshot"));
}
