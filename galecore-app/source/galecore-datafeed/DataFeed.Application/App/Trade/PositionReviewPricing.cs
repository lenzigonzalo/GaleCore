using System.Globalization;
using MathNet.Numerics.Distributions;

namespace DataFeed.Application.App.Trade;

/// <summary>El mercado visto por la posición: SPY, y por pata su volatilidad y su costo de financiación anual (tasa menos dividendo). Con esto cada pata vale exactamente su precio medio.</summary>
public record ReviewState(DateTime At, double Spot, double[] Iv, double[] Carry);

/// <summary>
/// Valuación común de la revisión, los escenarios y la atribución (WS-0157). Black sobre el forward de cada vencimiento. La volatilidad de cada pata se saca de su
/// precio medio, no del proveedor: la suya no usa el forward y separa call y put del mismo strike (frente «metodo», §1). El ejercicio anticipado no se modela: queda dentro
/// de la volatilidad de la pata y pesa centavos lejos del dinero.
/// </summary>
public static class ReviewPricing
{
    /// <summary>Costo de financiación anual que se supone cuando no hay paridad con qué medirlo.</summary>
    public const double DefaultCarry = MarketImplied.DiscountRate;
    public const double MinIv = 0.01;
    private const double ParityBand = 0.05, MinParityDays = 7, MaxCarry = 0.10;

    public static DateOnly? Day(string? s) => DateOnly.TryParseExact(s, "yyyy-MM-dd", CultureInfo.InvariantCulture, DateTimeStyles.None, out var d) ? d : null;
    public static DateTime CloseOf(DateOnly day) => TradeMarket.Utc(day, TradeMarket.CloseNy(day));
    public static double Years(ReviewLeg l, DateTime at) => Day(l.Expiration) is DateOnly e ? Math.Max(0, (CloseOf(e) - at).TotalDays / 365) : 0;

    /// <summary>Valor de una unidad de la pata. Vencida o al vencer: lo que está dentro del dinero.</summary>
    public static double Unit(ReviewLeg l, double spot, DateTime at, double iv, double carry)
    {
        if (l.IsStock) return spot;
        double t = Years(l, at), k = l.Strike!.Value; bool call = l.Type == "CALL";
        if (t <= 0) return Math.Max(0, call ? spot - k : k - spot);
        return Math.Exp(-MarketImplied.DiscountRate * t) * Black(call, spot * Math.Exp(carry * t), k, Math.Max(MinIv, iv) * Math.Sqrt(t));
    }

    public static double Value(IReadOnlyList<ReviewLeg> legs, ReviewState s)
    {
        double v = 0;
        for (int i = 0; i < legs.Count; i++) v += legs[i].Units * Unit(legs[i], s.Spot, s.At, s.Iv[i], s.Carry[i]);
        return v;
    }

    /// <summary>Lee la foto. Null si falta SPY, una punta o un precio compatible con alguna volatilidad; los motivos van en <paramref name="missing"/>.</summary>
    public static ReviewState? Read(IReadOnlyList<ReviewLeg> legs, ReviewSnapshot? photo, List<string> missing, List<string>? notes = null)
    {
        if (photo == null) { missing.Add("foto: no se guardó"); return null; }
        int before = missing.Count;
        if (photo.Spot is not > 0) missing.Add("SPY: no cotizó en esa lectura");
        if (photo.Quotes.Count != legs.Count) { missing.Add("patas: la foto no tiene las mismas que la posición"); return null; }
        for (int i = 0; i < legs.Count; i++) if (!legs[i].IsStock && photo.Quotes[i] is not { Usable: true }) missing.Add($"{legs[i].Name}: sin compra y venta utilizables");
        if (missing.Count > before) return null;
        double spot = photo.Spot!.Value; var iv = new double[legs.Count]; var carry = new double[legs.Count]; var byExpiry = new Dictionary<string, double>();
        foreach (var e in legs.Where(l => !l.IsStock).Select(l => l.Expiration!).Distinct())
        {
            double? c = Carry(legs, photo, spot, e);
            if (c == null) notes?.Add($"Vencimiento {e}: sin paridad utilizable, se supone una financiación de {DefaultCarry * 100:0.0} % anual.");
            byExpiry[e] = c ?? DefaultCarry;
        }
        for (int i = 0; i < legs.Count; i++)
        {
            var l = legs[i]; if (l.IsStock) continue;
            carry[i] = byExpiry[l.Expiration!]; double t = Years(l, photo.At), mid = photo.Quotes[i]!.Mid!.Value;
            if (t <= 0) { iv[i] = MinIv; continue; }
            double s = TotalVol(l.Type == "CALL", spot * Math.Exp(carry[i] * t), l.Strike!.Value, mid / Math.Exp(-MarketImplied.DiscountRate * t));
            if (double.IsNaN(s) || s / Math.Sqrt(t) < MinIv) missing.Add($"{l.Name}: su precio medio no corresponde a ninguna volatilidad"); else iv[i] = s / Math.Sqrt(t);
        }
        return missing.Count > before ? null : new ReviewState(photo.At, spot, iv, carry);
    }

    /// <summary>Financiación anual por paridad con las patas cercanas al precio que traen su par. Con menos de una semana el ruido la domina y no se usa.</summary>
    private static double? Carry(IReadOnlyList<ReviewLeg> legs, ReviewSnapshot photo, double spot, string expiration)
    {
        double sum = 0, weight = 0, t = 0;
        for (int i = 0; i < legs.Count; i++)
        {
            var l = legs[i]; var q = photo.Quotes[i];
            if (l.IsStock || l.Expiration != expiration || q?.PairMid is not double pair || q.Mid is not double own || Math.Abs(l.Strike!.Value / spot - 1) > ParityBand) continue;
            t = Years(l, photo.At); if (t * 365 < MinParityDays) return null;
            double call = l.Type == "CALL" ? own : pair, put = l.Type == "CALL" ? pair : own, w = 1 / Math.Pow(Math.Max(0.01, q.Ask!.Value - q.Bid!.Value + q.PairAsk!.Value - q.PairBid!.Value), 2);
            sum += w * (l.Strike.Value + (call - put) * Math.Exp(MarketImplied.DiscountRate * t)); weight += w;
        }
        if (weight == 0 || !(sum > 0)) return null;
        double c = Math.Log(sum / weight / spot) / t;
        return Math.Abs(c) <= MaxCarry ? c : null;
    }

    public static ReviewGreeks Greeks(IReadOnlyList<ReviewLeg> legs, ReviewState s)
    {
        double h = s.Spot * 0.001, v0 = Value(legs, s), up = Value(legs, s with { Spot = s.Spot + h }), dn = Value(legs, s with { Spot = s.Spot - h });
        double delta = (up - dn) / (2 * h);
        return new(R(delta), R(delta * s.Spot / 100), Math.Round((up - 2 * v0 + dn) / (h * h), 4), R(Value(legs, s with { At = s.At.AddDays(1) }) - v0),
            R((Value(legs, Shift(s, 0.005)) - Value(legs, Shift(s, -0.005)))));
    }

    /// <summary>La misma cantidad de puntos en todas las patas.</summary>
    public static ReviewState Shift(ReviewState s, double points) => s with { Iv = s.Iv.Select(v => v == 0 ? 0 : Math.Max(MinIv, v + points)).ToArray() };

    /// <summary>Lo que entra (+) o sale (−) al cerrar toda la posición a las puntas: se vende al bid y se compra al ask.</summary>
    public static double CloseCash(IReadOnlyList<ReviewLeg> legs, ReviewSnapshot photo) => legs.Select((l, i) => l.Units * (Quote(l, photo, i) is var q && l.Units > 0 ? q.Bid : q.Ask)).Sum();
    public static double MidValue(IReadOnlyList<ReviewLeg> legs, ReviewSnapshot photo) => legs.Select((l, i) => { var q = Quote(l, photo, i); return l.Units * (q.Bid + q.Ask) / 2; }).Sum();
    /// <summary>Lo que se cede contra el medio al cerrar todo.</summary>
    public static double Cross(IReadOnlyList<ReviewLeg> legs, ReviewSnapshot photo) => legs.Select((l, i) => { var q = Quote(l, photo, i); return Math.Abs(l.Units) * (q.Ask - q.Bid) / 2; }).Sum();
    private static (double Bid, double Ask) Quote(ReviewLeg l, ReviewSnapshot p, int i) => p.Quotes[i] is { Usable: true } q ? (q.Bid!.Value, q.Ask!.Value) : (p.Spot!.Value, p.Spot!.Value);

    public static double Black(bool call, double f, double k, double s)
    {
        double d1 = Math.Log(f / k) / s + s / 2;
        return call ? f * Normal.CDF(0, 1, d1) - k * Normal.CDF(0, 1, d1 - s) : k * Normal.CDF(0, 1, s - d1) - f * Normal.CDF(0, 1, -d1);
    }

    /// <summary>Volatilidad total de un precio sin descontar; NaN si está fuera de lo que puede valer la opción.</summary>
    private static double TotalVol(bool call, double f, double k, double price)
    {
        double a = 1e-5, b = 5; if (!(price > Black(call, f, k, a)) || !(price < Black(call, f, k, b))) return double.NaN;
        for (int i = 0; i < 60; i++) { double m = (a + b) / 2; if (Black(call, f, k, m) < price) a = m; else b = m; }
        return (a + b) / 2;
    }

    private static double R(double v) => Math.Round(v, 2);
}
