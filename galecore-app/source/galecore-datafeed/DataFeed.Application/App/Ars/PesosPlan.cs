using System.Globalization;
using DataFeed.Application.App.Macro;
using DataFeed.Application.App.Trade;

namespace DataFeed.Application.App.Ars;

public record PesosItem(string Name, double Ars, string? Date);

/// <summary>
/// Lo que se declara para repartir pesos. <c>AvailableArs</c> es el saldo ya acreditado, con todo adentro: un sueldo ya cobrado no se suma de nuevo.
/// <c>Pending</c> es lo que todavía no entró. <c>NeedBy</c>: cuándo hace falta el excedente.
/// </summary>
public record PesosInput(double AvailableArs, string AsOf, string Source, List<PesosItem> Commitments, double ReserveArs, string? ReserveReason, List<PesosItem> Pending, string? NextIncomeOn, string? NeedBy, string Goal = "pesos")
{
    /// <summary>De lo cobrado, lo que se repite todos los meses y lo que no. Ya está en el saldo: no se suma.</summary>
    public double? RecurringArs { get; init; }
    public double? ExtraordinaryArs { get; init; }
}

/// <summary>Una opción para el excedente. <c>ResultArs</c> es una estimación bruta hasta <c>FreeOn</c>; null si falta la tasa o no llega a tiempo.</summary>
public record PesosAlternative(string Name, string? FreeOn, int? Days, double? RatePct, string RateKind, double? ResultArs, string Currency, string Risk, string Source, string? AsOf, string? Limit);

public record PesosDay(string Date, string Name, double Ars, double BalanceArs);

/// <summary>
/// Disponible − comprometido − reserva. Un faltante lleva importe y la primera fecha en que se toca la reserva (<c>ReserveTouchedOn</c>) y en que no
/// alcanza el efectivo (<c>ShortOn</c>).
/// </summary>
public record PesosResult(double AvailableArs, double CommittedArs, double ReserveArs, double SurplusArs, double ShortfallArs, string? ReserveTouchedOn, string? ShortOn, double PendingArs, double LaterArs,
    List<PesosDay> Days, List<PesosAlternative> Alternatives, List<string> Notes);

public record PesosShare(string Destination, double Ars);

/// <summary>Una intención guardada. No mueve saldos ni manda nada. <c>Actual</c>: lo que pasó de verdad, cargado al revisar.</summary>
public record PesosDecision(string Id, string RequestId, DateTime At, PesosInput Input, PesosResult Result, List<PesosShare> Shares, string Reason, string? ReviewOn)
{
    public List<PesosShare>? Actual { get; init; }
    public DateTime? ReviewedAt { get; init; }
    public string? ReviewNote { get; init; }
}

/// <summary>La cuenta de los pesos. No conoce Trade ni el mandato en dólares, y nada de acá los toca.</summary>
public static class PesosPlan
{
    private static DateOnly? Day(string? d) => DateOnly.TryParseExact(d, "yyyy-MM-dd", CultureInfo.InvariantCulture, DateTimeStyles.None, out var v) ? v : null;
    private static string Ars(double v) => v.ToString("N0", CultureInfo.GetCultureInfo("es-AR"));
    private static bool Money(double v) => double.IsFinite(v) && v >= 0 && v < 1e13;

    public static PesosResult Build(PesosInput i, DateOnly today, MacroArgentinaResponse? board = null)
    {
        if (!Money(i.AvailableArs) || !Money(i.ReserveArs)) throw new PracticeException("El saldo y la reserva tienen que ser importes en pesos.");
        if (Day(i.AsOf) is not DateOnly asOf || asOf > today) throw new PracticeException("Falta la fecha del saldo.");
        if (i.Commitments.Concat(i.Pending).Any(x => string.IsNullOrWhiteSpace(x.Name) || x.Name.Length > 80 || !(x.Ars > 0) || !Money(x.Ars) || (x.Date != null && Day(x.Date) == null))) throw new PracticeException("Cada gasto o ingreso necesita nombre, importe y una fecha válida.");
        if (i.Commitments.Count > 60 || i.Pending.Count > 20) throw new PracticeException("Demasiados renglones: agrupalos.");
        foreach (var d in new[] { i.NextIncomeOn, i.NeedBy }) if (!string.IsNullOrEmpty(d) && Day(d) == null) throw new PracticeException("Hay una fecha que no se entiende.");

        var notes = new List<string>(); var next = Day(i.NextIncomeOn);
        // Un gasto sin fecha cuenta como inmediato: es la lectura prudente.
        bool Now(PesosItem c) => Day(c.Date) is not DateOnly d || next == null || d <= next;
        var due = i.Commitments.Where(Now).OrderBy(c => c.Date ?? "", StringComparer.Ordinal).ToList(); double later = i.Commitments.Where(c => !Now(c)).Sum(c => c.Ars);
        double committed = due.Sum(c => c.Ars), left = i.AvailableArs - committed - i.ReserveArs, balance = i.AvailableArs; string? touched = null, shortOn = null; var days = new List<PesosDay>();
        foreach (var c in due)
        {
            balance -= c.Ars; var date = c.Date ?? today.ToString("yyyy-MM-dd"); days.Add(new(date, c.Name, -c.Ars, balance));
            if (balance < i.ReserveArs) touched ??= date;
            if (balance < 0) shortOn ??= date;
        }
        if (due.Count == 0 && balance < i.ReserveArs) touched = today.ToString("yyyy-MM-dd");
        int age = today.DayNumber - asOf.DayNumber; double pending = i.Pending.Sum(p => p.Ars);
        if (age > 2) notes.Add($"El saldo tiene {age} días: confirmalo antes de decidir.");
        if (i.Commitments.Count == 0) notes.Add("No cargaste ningún gasto: lo que sobra puede ser menos.");
        if (pending > 0) notes.Add("Lo que falta cobrar no está sumado.");
        if (later > 0) notes.Add("Hay gastos posteriores al próximo ingreso que no están descontados.");
        if (i.Commitments.GroupBy(c => (c.Name.Trim().ToLowerInvariant(), c.Ars, c.Date)).Any(g => g.Count() > 1)) notes.Add("Hay un gasto repetido con el mismo nombre, importe y fecha.");
        if (i.Commitments.Any(c => c.Name.Contains("reserva", StringComparison.OrdinalIgnoreCase)) && i.ReserveArs > 0) notes.Add("Un gasto se llama reserva: revisá que no esté contado dos veces.");
        if (i.RecurringArs is double month && committed > month) notes.Add($"Tus gastos hasta el próximo ingreso superan en ARS {Ars(committed - month)} lo que cobrás todos los meses.");
        if ((i.RecurringArs ?? 0) + (i.ExtraordinaryArs ?? 0) > i.AvailableArs + 0.5) notes.Add("El sueldo y el extra suman más que lo disponible: revisá si ya gastaste una parte o hay un importe de más.");
        if (i.ExtraordinaryArs is > 0) notes.Add("El ingreso extraordinario no se repite el mes que viene.");
        if (next == null) notes.Add("Sin fecha del próximo ingreso se descuentan todos los gastos.");
        double surplus = Math.Max(0, left);
        return new(i.AvailableArs, committed, i.ReserveArs, surplus, Math.Max(0, -left), touched, shortOn, pending, later, days, surplus > 0 ? Alternatives(surplus, i, today, board) : new(), notes);
    }

    private static List<PesosAlternative> Alternatives(double ars, PesosInput i, DateOnly today, MacroArgentinaResponse? board)
    {
        var list = new List<PesosAlternative> { new("Dejarlo líquido en la cuenta", today.ToString("yyyy-MM-dd"), 0, null, "", 0, "ARS", "Pierde contra la inflación", "", null, null) };
        var need = Day(i.NeedBy); T? Data<T>(string id) where T : class => board != null && board.Blocks.TryGetValue(id, out var b) && b.Ok ? b.Data as T : null;
        if (Data<ArgentinaInflacion>("inflacion")?.Rem is { Ok: true, Last: decimal rem } expected) list[0] = list[0] with { Risk = $"Pierde contra la inflación: {rem.ToString("0.#", CultureInfo.GetCultureInfo("es-AR"))} % esperada a 12 meses", Source = "BCRA, REM", AsOf = expected.Date };
        list.Add(new("Fondo de liquidez", null, null, null, "", null, "ARS", "La cuotaparte puede variar", "", null, "Sin fuente de tasa conectada: mirá rescate y comisión en tu bróker."));
        if (Data<List<ArgentinaSeriesItem>>("tasas")?.FirstOrDefault(x => x.Id == "plazoFijo30") is { Ok: true, Last: decimal pf } item)
        {
            var free = today.AddDays(30);
            list.Add(new("Plazo fijo a 30 días", free.ToString("yyyy-MM-dd"), 30, Math.Round((Math.Pow(1 + (double)pf / 100 * 30 / 365, 365 / 30.0) - 1) * 100, 2), $"TEA, de una TNA de {pf.ToString("0.##", CultureInfo.GetCultureInfo("es-AR"))} %", need is DateOnly n && free > n ? null : Math.Round(ars * (double)pf / 100 * 30 / 365, 0), "ARS", "No se puede retirar antes", "BCRA", item.Date, need is DateOnly m && free > m ? "Vence después de la fecha en que lo necesitás." : null));
        }
        if (Data<List<ArgentinaLetra>>("curvaPesos") is { } letras)
        {
            var ok = letras.Where(l => l.TeaPct is > 0 && Day(l.Vencimiento) is DateOnly v && v > today && (need == null || v <= need)).OrderBy(l => l.Vencimiento, StringComparer.Ordinal).ToList();
            // Con fecha de necesidad, la más larga que llega; sin fecha, la más corta.
            if ((need == null ? ok.FirstOrDefault() : ok.LastOrDefault()) is { } l)
            {
                int d = Day(l.Vencimiento)!.Value.DayNumber - today.DayNumber;
                list.Add(new($"Letra {l.Ticker}", l.Vencimiento, d, (double)l.TeaPct!.Value, "TEA al precio publicado", Math.Round(ars * (Math.Pow(1 + (double)l.TeaPct.Value / 100, d / 365.0) - 1), 0), "ARS", "Antes de vencer, el precio varía", board!.Blocks["curvaPesos"].Source ?? "", board.Blocks["curvaPesos"].AsOf, "Sin comisión del bróker ni impuestos."));
            }
            else list.Add(new("Letra del Tesoro", null, null, null, "", null, "ARS", "", board!.Blocks["curvaPesos"].Source ?? "", board.Blocks["curvaPesos"].AsOf, "Ninguna vence antes de la fecha en que lo necesitás."));
        }
        if (i.Goal == "dolares")
        {
            var mep = Data<List<ArgentinaDolar>>("dolares")?.FirstOrDefault(x => x.Casa == "bolsa");
            // Un salto así en un día suele ser un dato roto: no se calculan dólares con él.
            bool odd = mep?.VarDiariaPct is decimal move && Math.Abs(move) > 8 || mep?.Dudoso == true;
            list.Add(odd ? new("Dólar MEP", null, null, (double?)mep!.Venta, "ARS por USD, venta", null, "USD", "El tipo de cambio puede bajar", board!.Blocks["dolares"].Source ?? "", mep.FechaActualizacion, mep.Dudoso ? "Dato a verificar: la compra y la venta vienen muy separadas." : $"Dato a verificar: cambió {mep.VarDiariaPct:0.#} % en un día.") : mep?.Venta is decimal px and > 0 ? new($"Dólar MEP · USD {ars / (double)px:0.##}", null, null, (double)px, "ARS por USD, venta", null, "USD", "El tipo de cambio puede bajar", board!.Blocks["dolares"].Source ?? "", mep.FechaActualizacion, "Referencia: el precio real sale de comprar y vender el bono, con comisión y parking.")
                : new("Dólar MEP", null, null, null, "", null, "USD", "El tipo de cambio puede bajar", "", null, "Sin cotización ahora."));
        }
        if (board == null) list.Add(new("Tasas en pesos", null, null, null, "", null, "ARS", "", "", null, "La fuente no respondió: la comparación queda parcial."));
        return list;
    }

    public static void Check(PesosResult r, List<PesosShare> shares, string reason)
    {
        if (string.IsNullOrWhiteSpace(reason) || reason.Length > 600) throw new PracticeException("Escribí por qué, en hasta 600 caracteres.");
        if (shares.Any(s => string.IsNullOrWhiteSpace(s.Destination) || s.Destination.Length > 80 || !(s.Ars > 0) || !Money(s.Ars)) || shares.Count > 12) throw new PracticeException("Cada destino necesita nombre e importe.");
        double sum = shares.Sum(s => s.Ars);
        if (sum > r.SurplusArs + 0.5) throw new PracticeException($"Repartís ARS {Ars(sum - r.SurplusArs)} más que el excedente.");
    }
}
