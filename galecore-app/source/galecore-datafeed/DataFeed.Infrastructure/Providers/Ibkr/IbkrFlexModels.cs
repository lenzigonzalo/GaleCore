using System.Globalization;
using System.Xml;
using System.Xml.Linq;

namespace DataFeed.Infrastructure.Providers.Ibkr
{
    /// <summary>Token de Flex y Query ID del usuario (el token nunca se loguea ni sale en mensajes).</summary>
    public sealed record IbkrCredentials(string Token, string QueryId);

    public sealed class IbkrPosition
    {
        public string Symbol { get; set; } = "";
        public string? Description { get; set; }
        public string? AssetCategory { get; set; }
        public string? ListingExchange { get; set; }
        public string? Currency { get; set; }
        public decimal? Quantity { get; set; }
        public decimal? Multiplier { get; set; }
        public decimal? MarkPrice { get; set; }
        public decimal? PositionValue { get; set; }
        public decimal? CostBasisPrice { get; set; }
        public decimal? CostBasisMoney { get; set; }
        public decimal? FifoPnlUnrealized { get; set; }
        public string? PutCall { get; set; }
        public decimal? Strike { get; set; }
        public string? Expiry { get; set; }
        public string? UnderlyingSymbol { get; set; }
        public decimal? FxRateToBase { get; set; }
    }

    public sealed class IbkrCash
    {
        public string Currency { get; set; } = "";
        public decimal? EndingCash { get; set; }
    }

    /// <summary>Un <c>FlexStatement</c> (una cuenta) del reporte.</summary>
    public sealed class IbkrStatement
    {
        public string Account { get; set; } = "";
        public string? FromDate { get; set; }
        public string? ToDate { get; set; }
        public DateTime? WhenGenerated { get; set; }
        public string? BaseCurrency { get; set; }
        public decimal? Nav { get; set; }
        public List<IbkrPosition> Positions { get; set; } = new();
        public List<IbkrCash> Cash { get; set; } = new();
        /// <summary>Secciones que trae la consulta Flex del usuario (la arma él en IBKR) y cuántas filas tiene cada una.</summary>
        public Dictionary<string, int> Sections { get; set; } = new();
        /// <summary>Ejecuciones de <c>Trades</c> (nivel EXECUTION; sin ids si la consulta no los incluye).</summary>
        public List<IbkrTrade> Trades { get; set; } = new();
        /// <summary><c>CashTransactions</c> (nivel DETAIL): depósitos/retiros, dividendos, retenciones, intereses y cargos.</summary>
        public List<IbkrCashTransaction> CashTransactions { get; set; } = new();
        /// <summary><c>Transfers</c>: títulos o caja que entran o salen sin pasar por una operación (ACATS, internas).</summary>
        public List<IbkrTransfer> Transfers { get; set; } = new();
        /// <summary><c>CorporateActions</c>: splits, fusiones, cambios de símbolo.</summary>
        public List<IbkrCorporateAction> CorporateActions { get; set; } = new();
        /// <summary>Valor de la cuenta (moneda base) al cierre de cada día del período (<c>EquitySummaryByReportDateInBase</c>).</summary>
        public List<IbkrNavPoint> NavHistory { get; set; } = new();
        /// <summary><c>ChangeInNAV</c> del período: cómo se compone el cambio de valor, con el TWR que calcula IBKR.</summary>
        public IbkrChangeInNav? ChangeInNav { get; set; }
    }

    public sealed record IbkrNavPoint(string Date, decimal Total);

    public sealed class IbkrTrade
    {
        public string? TradeId { get; set; }
        public string? TransactionId { get; set; }
        public string? OrderId { get; set; }
        public DateTime? DateTime { get; set; }
        public string? TradeDate { get; set; }
        public string Symbol { get; set; } = "";
        public string? UnderlyingSymbol { get; set; }
        public string? Description { get; set; }
        public string? AssetCategory { get; set; }
        public string? BuySell { get; set; }
        public string? OpenClose { get; set; }
        public decimal? Quantity { get; set; }
        public decimal? Price { get; set; }
        public decimal? Multiplier { get; set; }
        public decimal? Proceeds { get; set; }
        public decimal? Commission { get; set; }
        public decimal? NetCash { get; set; }
        public string? Currency { get; set; }
        public decimal? FxRateToBase { get; set; }
    }

    public sealed class IbkrCashTransaction
    {
        public string? TransactionId { get; set; }
        /// <summary>«Deposits/Withdrawals», «Dividends», «Withholding Tax», «Broker Interest Received», «Other Fees», …</summary>
        public string? Type { get; set; }
        public DateTime? DateTime { get; set; }
        public string? Date { get; set; }
        public string? Symbol { get; set; }
        public string? Description { get; set; }
        public decimal? Amount { get; set; }
        public string? Currency { get; set; }
        public decimal? FxRateToBase { get; set; }
    }

    public sealed class IbkrTransfer
    {
        public string? TransactionId { get; set; }
        public string? Type { get; set; }
        public string? Direction { get; set; }
        public DateTime? DateTime { get; set; }
        public string? Date { get; set; }
        public string? Symbol { get; set; }
        public string? Description { get; set; }
        public decimal? Quantity { get; set; }
        /// <summary>Valor de lo transferido en moneda base: los títulos o, si no los hay, la caja. Null: el reporte no lo dice.</summary>
        public decimal? AmountInBase { get; set; }
        public string? Currency { get; set; }
    }

    public sealed class IbkrCorporateAction
    {
        public string? TransactionId { get; set; }
        public string? Type { get; set; }
        public DateTime? DateTime { get; set; }
        public string? Date { get; set; }
        public string? Symbol { get; set; }
        public string? Description { get; set; }
        public decimal? Quantity { get; set; }
        public decimal? Proceeds { get; set; }
        public string? Currency { get; set; }
    }

    public sealed class IbkrChangeInNav
    {
        public string? FromDate { get; set; }
        public string? ToDate { get; set; }
        public decimal? StartingValue { get; set; }
        public decimal? EndingValue { get; set; }
        public decimal? DepositsWithdrawals { get; set; }
        public decimal? Transfers { get; set; }
        public decimal? Mtm { get; set; }
        public decimal? Dividends { get; set; }
        public decimal? WithholdingTax { get; set; }
        public decimal? Interest { get; set; }
        public decimal? Commissions { get; set; }
        public decimal? OtherFees { get; set; }
        /// <summary>Rendimiento ponderado por tiempo del período, en % (ej. 4,6375).</summary>
        public decimal? Twr { get; set; }
    }

    public sealed class IbkrFlexReport
    {
        public List<IbkrStatement> Statements { get; set; } = new();
    }

    /// <summary>IBKR rechazó el token o la Query ID (códigos 1012 / 1013 / 1014 / 1015). Mismo <see cref="Code"/> que IOL y Tastytrade.</summary>
    public sealed class IbkrCredentialInvalidException : Exception
    {
        public const string Code = "broker_credential_invalid";

        public IbkrCredentialInvalidException(string message) : base(message)
        {
        }
    }

    /// <summary>
    /// Lee el XML del Flex Web Service de IBKR. Pura (sin red) para probarla con un fixture. Atributos faltantes quedan en
    /// null; los decimales se leen con cultura invariante.
    /// </summary>
    public static class IbkrFlexParser
    {
        /// <summary>Raíz del documento: <c>FlexQueryResponse</c> (el reporte) o <c>FlexStatementResponse</c> (estado o error).</summary>
        public static XDocument Load(string xml)
        {
            using var reader = XmlReader.Create(new StringReader(xml), new XmlReaderSettings { DtdProcessing = DtdProcessing.Prohibit, XmlResolver = null });
            return XDocument.Load(reader);
        }

        public static IbkrFlexReport ParseReport(XDocument doc)
        {
            var report = new IbkrFlexReport();
            foreach (var st in doc.Descendants("FlexStatement"))
            {
                var s = new IbkrStatement
                {
                    Account = Str(st, "accountId") ?? "",
                    FromDate = NormalizeDate(Str(st, "fromDate")),
                    ToDate = NormalizeDate(Str(st, "toDate")),
                    WhenGenerated = ParseDateTime(Str(st, "whenGenerated")),
                    BaseCurrency = st.Descendants("AccountInformation").Select(a => Str(a, "currency")).FirstOrDefault(c => c != null),
                    Sections = st.Elements().GroupBy(e => e.Name.LocalName).ToDictionary(g => g.Key, g => g.Sum(e => Math.Max(e.Elements().Count(), e.HasAttributes ? 1 : 0))),
                };
                foreach (var p in st.Descendants("OpenPosition"))
                {
                    // Con detalle por lote, las filas LOT repiten las SUMMARY: sólo se queda el resumen.
                    var level = Str(p, "levelOfDetail");
                    if (level != null && !level.Equals("SUMMARY", StringComparison.OrdinalIgnoreCase)) continue;
                    s.Positions.Add(new IbkrPosition
                    {
                        Symbol = Str(p, "symbol") ?? "",
                        Description = Str(p, "description"),
                        AssetCategory = Str(p, "assetCategory"),
                        ListingExchange = Str(p, "listingExchange"),
                        Currency = Str(p, "currency"),
                        Quantity = Dec(p, "position"),
                        Multiplier = Dec(p, "multiplier"),
                        MarkPrice = Dec(p, "markPrice"),
                        PositionValue = Dec(p, "positionValue"),
                        CostBasisPrice = Dec(p, "costBasisPrice"),
                        CostBasisMoney = Dec(p, "costBasisMoney"),
                        FifoPnlUnrealized = Dec(p, "fifoPnlUnrealized"),
                        PutCall = Str(p, "putCall"),
                        Strike = Dec(p, "strike"),
                        Expiry = NormalizeDate(Str(p, "expiry")),
                        UnderlyingSymbol = Str(p, "underlyingSymbol"),
                        FxRateToBase = Dec(p, "fxRateToBase"),
                    });
                }
                // Saldo por moneda. BASE_SUMMARY es el total en moneda base: sólo se usa si no hay filas por moneda (cuenta de
                // una sola moneda, visto con datos reales el 23/11), para no duplicarlo.
                var cashRows = st.Descendants("CashReportCurrency").Select(c => (Currency: Str(c, "currency"), Ending: Dec(c, "endingCash")))
                    .Where(c => c.Currency != null).ToList();
                foreach (var c in cashRows.Where(c => !IsBaseSummary(c.Currency)))
                    s.Cash.Add(new IbkrCash { Currency = c.Currency!, EndingCash = c.Ending });
                if (s.Cash.Count == 0 && s.BaseCurrency != null)
                    foreach (var c in cashRows.Where(c => IsBaseSummary(c.Currency)).Take(1))
                        s.Cash.Add(new IbkrCash { Currency = s.BaseCurrency, EndingCash = c.Ending });
                // NAV: la fila de reportDate más reciente (las fechas yyyyMMdd ordenan como texto).
                var nav = st.Descendants("EquitySummaryByReportDateInBase")
                    .OrderByDescending(e => Str(e, "reportDate") ?? "").FirstOrDefault();
                s.Nav = nav == null ? null : Dec(nav, "total");
                // Sin Cash Report en la query, el cash en base sale del mismo resumen del NAV.
                if (s.Cash.Count == 0 && nav != null && s.BaseCurrency != null && Dec(nav, "cash") is { } navCash)
                    s.Cash.Add(new IbkrCash { Currency = s.BaseCurrency, EndingCash = navCash });
                ParseActivity(st, s);
                report.Statements.Add(s);
            }
            return report;
        }

        /// <summary>Un cero en los títulos no es el valor de una transferencia de caja; la caja en otra moneda se pasa a la base con el cambio del reporte.</summary>
        private static decimal? TransferInBase(XElement t, string? baseCurrency)
        {
            if (Dec(t, "positionAmountInBase") is { } position && position != 0m) return position;
            if (Dec(t, "cashTransfer") is not { } cash || cash == 0m) return null;
            var currency = Str(t, "currency");
            return currency == null || currency == baseCurrency ? cash : Dec(t, "fxRateToBase") is { } rate && rate > 0m ? cash * rate : null;
        }

        /// <summary>
        /// Operaciones, movimientos de caja e historia del valor (WS-0130 tramo B). Cada sección sólo está si la consulta Flex
        /// del usuario la incluye; con detalle por lote u orden, sólo se toman las filas de ejecución (Trades) o de detalle
        /// (CashTransactions), que son las que tienen id propio.
        /// </summary>
        private static void ParseActivity(XElement st, IbkrStatement s)
        {
            static bool Level(XElement e, string wanted) => Str(e, "levelOfDetail") is not { } l || l.Equals(wanted, StringComparison.OrdinalIgnoreCase);
            foreach (var t in st.Elements("Trades").Elements("Trade").Where(t => Level(t, "EXECUTION")))
                s.Trades.Add(new IbkrTrade
                {
                    TradeId = Str(t, "tradeID"), TransactionId = Str(t, "transactionID"), OrderId = Str(t, "ibOrderID"),
                    DateTime = ParseDateTime(Str(t, "dateTime")), TradeDate = NormalizeDate(Str(t, "tradeDate")),
                    Symbol = Str(t, "symbol") ?? "", UnderlyingSymbol = Str(t, "underlyingSymbol"), Description = Str(t, "description"),
                    AssetCategory = Str(t, "assetCategory"), BuySell = Str(t, "buySell"), OpenClose = Str(t, "openCloseIndicator"),
                    Quantity = Dec(t, "quantity"), Price = Dec(t, "tradePrice"), Multiplier = Dec(t, "multiplier"),
                    Proceeds = Dec(t, "proceeds"), Commission = Dec(t, "ibCommission"), NetCash = Dec(t, "netCash"),
                    Currency = Str(t, "currency"), FxRateToBase = Dec(t, "fxRateToBase"),
                });
            foreach (var c in st.Elements("CashTransactions").Elements("CashTransaction").Where(c => Level(c, "DETAIL")))
                s.CashTransactions.Add(new IbkrCashTransaction
                {
                    TransactionId = Str(c, "transactionID"), Type = Str(c, "type"), DateTime = ParseDateTime(Str(c, "dateTime")),
                    Date = NormalizeDate(Str(c, "settleDate") ?? Str(c, "reportDate")), Symbol = Str(c, "symbol"), Description = Str(c, "description"),
                    Amount = Dec(c, "amount"), Currency = Str(c, "currency"), FxRateToBase = Dec(c, "fxRateToBase"),
                });
            foreach (var t in st.Elements("Transfers").Elements("Transfer"))
                s.Transfers.Add(new IbkrTransfer
                {
                    TransactionId = Str(t, "transactionID"), Type = Str(t, "type"), Direction = Str(t, "direction"),
                    DateTime = ParseDateTime(Str(t, "dateTime")), Date = NormalizeDate(Str(t, "date") ?? Str(t, "reportDate")),
                    Symbol = Str(t, "symbol"), Description = Str(t, "description"), Quantity = Dec(t, "quantity"),
                    AmountInBase = TransferInBase(t, s.BaseCurrency), Currency = Str(t, "currency"),
                });
            foreach (var a in st.Elements("CorporateActions").Elements("CorporateAction"))
                s.CorporateActions.Add(new IbkrCorporateAction
                {
                    TransactionId = Str(a, "transactionID"), Type = Str(a, "type"), DateTime = ParseDateTime(Str(a, "dateTime")),
                    Date = NormalizeDate(Str(a, "reportDate")), Symbol = Str(a, "symbol"), Description = Str(a, "description"),
                    Quantity = Dec(a, "quantity"), Proceeds = Dec(a, "proceeds"), Currency = Str(a, "currency"),
                });
            s.NavHistory = st.Descendants("EquitySummaryByReportDateInBase")
                .Select(e => (Date: NormalizeDate(Str(e, "reportDate")), Total: Dec(e, "total")))
                .Where(e => e.Date != null && e.Total != null)
                .GroupBy(e => e.Date!).Select(g => new IbkrNavPoint(g.Key, g.Last().Total!.Value))
                .OrderBy(p => p.Date, StringComparer.Ordinal).ToList();
            // Sin filas: los atributos vienen en el propio elemento (visto con datos reales el 15/12).
            if (st.Element("ChangeInNAV") is { } n)
            {
                var row = n.Elements().FirstOrDefault() ?? n;
                if (row.HasAttributes)
                    s.ChangeInNav = new IbkrChangeInNav
                    {
                        FromDate = NormalizeDate(Str(row, "fromDate")), ToDate = NormalizeDate(Str(row, "toDate")),
                        StartingValue = Dec(row, "startingValue"), EndingValue = Dec(row, "endingValue"),
                        DepositsWithdrawals = Dec(row, "depositsWithdrawals"), Transfers = Dec(row, "transfers"),
                        Mtm = Dec(row, "mtm"), Dividends = Dec(row, "dividends"), WithholdingTax = Dec(row, "withholdingTax"),
                        Interest = Dec(row, "interest"), Commissions = Dec(row, "commissions"), OtherFees = Dec(row, "otherFees"),
                        Twr = Dec(row, "twr"),
                    };
            }
        }

        private static string? Str(XElement e, string name)
        {
            var v = (string?)e.Attribute(name);
            return string.IsNullOrWhiteSpace(v) ? null : v.Trim();
        }

        private static decimal? Dec(XElement e, string name) =>
            decimal.TryParse(Str(e, name), NumberStyles.Float, CultureInfo.InvariantCulture, out var d) ? d : null;

        /// <summary>yyyyMMdd o yyyy-MM-dd → yyyy-MM-dd; lo que no se entienda queda como vino.</summary>
        public static string? NormalizeDate(string? raw)
        {
            if (raw == null) return null;
            return DateTime.TryParseExact(raw, new[] { "yyyyMMdd", "yyyy-MM-dd" }, CultureInfo.InvariantCulture, DateTimeStyles.None, out var d)
                ? d.ToString("yyyy-MM-dd", CultureInfo.InvariantCulture) : raw;
        }

        private static bool IsBaseSummary(string? currency) =>
            currency != null && currency.Equals("BASE_SUMMARY", StringComparison.OrdinalIgnoreCase);

        /// <summary>
        /// «20251121;163045», «20251121, 163045» o sólo la fecha. IBKR lo manda en hora de Nueva York (con datos reales:
        /// «17:47» generado a las 22:47 UTC); se devuelve en UTC.
        /// </summary>
        public static DateTime? ParseDateTime(string? raw)
        {
            if (raw == null) return null;
            var formats = new[] { "yyyyMMdd;HHmmss", "yyyyMMdd, HHmmss", "yyyyMMdd HHmmss", "yyyyMMdd;HH:mm:ss", "yyyyMMdd", "yyyy-MM-dd;HH:mm:ss", "yyyy-MM-dd" };
            if (!DateTime.TryParseExact(raw, formats, CultureInfo.InvariantCulture, DateTimeStyles.None, out var d)) return null;
            return TimeZoneInfo.ConvertTimeToUtc(DateTime.SpecifyKind(d, DateTimeKind.Unspecified), NewYork.Value);
        }

        private static readonly Lazy<TimeZoneInfo> NewYork = new(() =>
        {
            try { return TimeZoneInfo.FindSystemTimeZoneById("America/New_York"); }
            catch (TimeZoneNotFoundException) { return TimeZoneInfo.FindSystemTimeZoneById("Eastern Standard Time"); }
        });
    }
}
