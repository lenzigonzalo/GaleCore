namespace DataFeed.Application.App.Trade;

/// <summary>
/// Un dato que ayuda a distinguir las dos lecturas de una situación. <c>By</c>: «v» valor, «p» percentil de un año, «d» cambio de 5 ruedas en
/// veces su cambio típico. Si pasa <c>For</c>, apoya la lectura; si pasa <c>Against</c>, la contradice; en el medio no dice nada.
/// </summary>
public record EvidenceRule(string Hypothesis, string Metric, char By, double For, double Against)
{
    public bool Up => For > Against;
    public string Stance(double x) => Up ? x >= For ? "a_favor" : x <= Against ? "en_contra" : "neutral" : x <= For ? "a_favor" : x >= Against ? "en_contra" : "neutral";
}

/// <summary>
/// Catálogo de contrastes (WS-0159). Son convenciones descriptivas, escritas antes de mirar qué hizo SPY después: no están validadas contra
/// resultados, no suman puntaje y no entran en ninguna regla. Formato: «A medida p&gt;70&lt;30» = apoya A sobre 70 y la contradice bajo 30.
/// En un dato de sí o no, «&gt;0.5&lt;-1» apoya si está y no dice nada si falta.
/// </summary>
public static class TradeEvidence
{
    /// <summary>Datos que no son una medida del tablero y se calculan para el contraste.</summary>
    public static readonly IReadOnlyDictionary<string, (string Name, string Unit)> Derived = new Dictionary<string, (string, string)>
    {
        ["x.un_dia"] = ("Parte de la realizada de 21 ruedas que explica un solo día", "%"),
        ["x.rv5_rv21"] = ("Realizada de 5 menos la de 21 ruedas", "pts"),
        ["x.corr21"] = ("Correlación SPY y bonos, 21 ruedas", ""),
        ["x.eventos5"] = ("Datos por venir de empleo, inflación o Fed en los próximos 7 días", ""),
        ["x.trimestral"] = ("Vencimiento trimestral en la última rueda", ""),
        ["x.feriados5"] = ("Feriados o medios días en los próximos 7 días", ""),
    };

    private static readonly Dictionary<string, string[]> Text = new()
    {
        ["precio.ret1.alto"] = new[] { "A interna.sectores p>70<30", "A macro.credito p>70<30", "B vol.sinprecio p>70<30" },
        ["precio.ret1.bajo"] = new[] { "A vol.corta v>1<0.92", "A macro.credito p<30>70", "B vol.sinprecio p<30>70" },
        ["precio.ret5.alto"] = new[] { "A interna.sectores p>70<30", "A interna.iguales p>70<30", "B precio.sma50 p>90<60" },
        ["precio.ret5.bajo"] = new[] { "A macro.credito p<30>70", "A vol.larga v>1<0.92", "B vol.vvix p>90<50" },
        ["precio.ret21.alto"] = new[] { "A interna.sectores p>70<30", "A macro.credito p>60<30", "B vol.vix p<20>60", "B precio.sma50 p>90<60" },
        ["precio.ret21.bajo"] = new[] { "A precio.sma200 v<0>3", "A vol.larga v>1<0.92", "B macro.credito p>50<20" },
        ["precio.sma50.alto"] = new[] { "A interna.sectores p>70<30", "B interna.sectores d<-1>1", "B vol.vix p<20>60" },
        ["precio.sma50.bajo"] = new[] { "A precio.sma200 v<0>3", "A macro.credito p<30>70", "B vol.vvix p>90<50" },
        ["precio.volumen.alto"] = new[] { "A x.trimestral v<0.5>0.5", "B x.trimestral v>0.5<0.5" },
        ["vol.vix.alto"] = new[] { "A vol.rv21 p<60>90", "A vol.corta v>1<0.92", "B vol.prima p>80<30" },
        ["vol.vix.bajo"] = new[] { "A vol.rv10 p<30>70", "A interna.dispersion p<50>80", "B vol.prima p<30>70", "B vol.vvix p>60<30" },
        ["vol.rv21.alto"] = new[] { "A vol.rv10 p>70<40", "A vol.vix p>70<40", "B x.un_dia v>40<20", "B x.rv5_rv21 v<-3>3" },
        ["vol.rv21.bajo"] = new[] { "A vol.vvix p<40>70", "A vol.vix p<40>70", "B interna.dispersion p>70<30" },
        ["vol.prima.alto"] = new[] { "A vol.corta p>70<30", "A vol.vvix p>70<30", "A x.eventos5 v>0.5<0.5", "B vol.rv10 p<40>70" },
        ["vol.prima.bajo"] = new[] { "A vol.vvix p>70<30", "A x.rv5_rv21 v>3<-3", "B x.rv5_rv21 v<-3>3", "B x.un_dia v>40<20" },
        ["vol.corta.alto"] = new[] { "A x.eventos5 v>0.5<0.5", "B vol.larga v<0.95>1", "B vol.vix d<-1>1" },
        ["vol.corta.bajo"] = new[] { "A x.eventos5 v<0.5>0.5", "B x.feriados5 v>0.5<0.5" },
        ["vol.larga.alto"] = new[] { "A macro.credito p<30>70", "A interna.sectores p<30>70", "B vol.vvix p>95<70" },
        ["vol.larga.bajo"] = new[] { "A vol.vix p<30>70", "A vol.rv10 p<40>70" },
        ["vol.vvix.alto"] = new[] { "A vol.sinprecio p>70<30", "B vol.vix p<50>80" },
        ["vol.vvix.bajo"] = new[] { "A vol.rv10 p<40>70", "A vol.vix p<40>70", "B interna.dispersion p>70<30", "B vol.prima p<30>70" },
        ["vol.sinprecio.alto"] = new[] { "A macro.credito p<30>70", "A vol.vvix p>70<30", "B x.feriados5 v>0.5<-1" },
        ["vol.sinprecio.bajo"] = new[] { "A macro.credito p>70<30", "A vol.vvix p<30>70", "B vol.prima p<30>70" },
        ["macro.credito.alto"] = new[] { "A vol.vix d<-1>1", "A interna.sectores p>50<20", "B vol.rv10 p>70<30" },
        ["macro.credito.bajo"] = new[] { "A interna.chicas p<30>70", "A vol.larga p>70<30", "B macro.bonos p<30>70" },
        ["macro.bonos.alto"] = new[] { "A interna.defensivos p>70<30", "A interna.chicas p<30>70", "B precio.ret5 p>60<30" },
        ["macro.bonos.bajo"] = new[] { "A precio.ret5 p<30>70", "B interna.chicas p>60<30", "B interna.defensivos p<30>70" },
        ["macro.dolar.alto"] = new[] { "A macro.oro p>70<30", "A vol.vix p>70<30", "B macro.bonos p<30>70" },
        ["macro.dolar.bajo"] = new[] { "A precio.ret5 p>60<30", "A macro.credito p>60<30", "B macro.bonos p<30>70", "B macro.oro p>70<30" },
        ["macro.oro.alto"] = new[] { "A vol.vix p>60<30", "B macro.bonos p>70<30" },
        ["macro.oro.bajo"] = new[] { "A vol.vix p<40>70", "B precio.ret5 p<20>50" },
        ["macro.petroleo.alto"] = new[] { "A macro.bonos p<30>70", "B interna.chicas p>60<30" },
        ["macro.petroleo.bajo"] = new[] { "A interna.chicas p<30>70", "A macro.credito p<30>70" },
        ["macro.corr.alto"] = new[] { "A x.corr21 v>0.2<-0.1", "B x.corr21 v<0>0.3" },
        ["macro.corr.bajo"] = new[] { "A x.corr21 v<-0.2>0.1", "B vol.rv21 p>80<50" },
        ["interna.iguales.alto"] = new[] { "A interna.sectores p>60<30", "B interna.gigantes p<30>60" },
        ["interna.iguales.bajo"] = new[] { "A interna.sectores p<30>70", "A interna.dispersion p>70<30", "B macro.credito p>50<30" },
        ["interna.chicas.alto"] = new[] { "A macro.credito p>60<30", "B interna.sectores p<40>70" },
        ["interna.chicas.bajo"] = new[] { "A macro.credito p<30>70", "B macro.bonos p<30>70" },
        ["interna.gigantes.alto"] = new[] { "A interna.sectores p>60<30", "B interna.dispersion p>70<30" },
        ["interna.gigantes.bajo"] = new[] { "A interna.sectores p>60<30", "B precio.ret21 p<30>60" },
        ["interna.sectores.alto"] = new[] { "A interna.iguales p>50<30", "B precio.sma50 p>90<60" },
        ["interna.sectores.bajo"] = new[] { "A macro.credito p<30>70", "A interna.iguales p<30>70", "B vol.vvix p>80<40" },
        ["interna.dispersion.alto"] = new[] { "A vol.rv10 p<40>70" },
        ["interna.dispersion.bajo"] = new[] { "A x.eventos5 v>0.5<0.5", "B vol.rv10 p<30>70" },
        ["interna.defensivos.alto"] = new[] { "A interna.chicas p<30>70", "A macro.credito p<30>70", "B macro.bonos p>70<30" },
        ["interna.defensivos.bajo"] = new[] { "A macro.credito p>60<30", "A interna.sectores p>60<30", "B interna.dispersion p>70<30", "B interna.gigantes p>70<30" },
        ["div.maximo-angosto"] = new[] { "A interna.dispersion p>70<30", "B macro.credito p>60<30" },
        ["div.suben-juntos"] = new[] { "A vol.vvix p>70<30", "A macro.credito p<30>70" },
    };

    public static readonly IReadOnlyDictionary<string, List<EvidenceRule>> Rules = Text.ToDictionary(t => t.Key, t => t.Value.Select(Parse).ToList());

    private static EvidenceRule Parse(string s)
    {
        var m = System.Text.RegularExpressions.Regex.Match(s, @"^([AB]) (\S+) ([vpd])([<>])(-?[\d.]+)[<>](-?[\d.]+)$");
        if (!m.Success) throw new InvalidOperationException("Contraste mal escrito: " + s);
        double N(int g) => double.Parse(m.Groups[g].Value, System.Globalization.CultureInfo.InvariantCulture);
        var r = new EvidenceRule(m.Groups[1].Value, m.Groups[2].Value, m.Groups[3].Value[0], N(5), N(6));
        // Dato sí o no: los dos cortes coinciden y el sentido sale del signo escrito.
        if (r.For == r.Against) r = m.Groups[4].Value == ">" ? r with { Against = Math.BitDecrement(r.For) } : r with { Against = Math.BitIncrement(r.For) };
        if (r.Up != (m.Groups[4].Value == ">")) throw new InvalidOperationException("Cortes al revés: " + s);
        return r;
    }
}
