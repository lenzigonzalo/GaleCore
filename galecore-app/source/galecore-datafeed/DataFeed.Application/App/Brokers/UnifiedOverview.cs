using DataFeed.Application.Data.Tastytrade.AccountOverview;

namespace DataFeed.Application.App.Brokers
{
    /// <summary>
    /// Inicio unificado (WS-0108, owner 23/11): la cartera de todos los brokers en un solo Inicio, con filtro por broker.
    /// Une el Inicio de Tastytrade (spreads, riesgo, avisos) con la cartera consolidada (todos los brokers en USD).
    /// Las posiciones se separan por mercado, no por broker: EE. UU. (se mide contra SPY) y Argentina (pesos, bonos).
    /// Pura, para probarla sin red.
    /// </summary>
    public static class UnifiedOverview
    {
        public const string All = "all";

        /// <summary>"all" o el id de un broker conocido; cualquier otra cosa es "all".</summary>
        public static string NormalizeScope(string? broker)
        {
            var b = broker?.Trim().ToLowerInvariant();
            return b is BrokersService.Tastytrade or BrokersService.Ibkr or BrokersService.Iol ? b : All;
        }

        /// <param name="tastytrade">El Inicio de Tastytrade si está en el filtro y respondió; null si no.</param>
        public static AccountOverviewResponse Build(string scope, AccountOverviewResponse? tastytrade, ConsolidatedPortfolioResponse consolidated)
        {
            bool InScope(string broker) => scope == All || broker == scope;
            var r = tastytrade ?? new AccountOverviewResponse { AsOf = consolidated.AsOf };
            r.Scope = scope;
            r.FxRate = consolidated.Fx is { } fx ? (double)fx.Rate : null;
            r.FxName = consolidated.Fx?.Name;
            r.FxStatus = consolidated.Fx?.Status;
            r.FxNotes = consolidated.Fx?.Reasons ?? new();
            r.Brokers = consolidated.Brokers.Where(b => b.Status != "excluded").Select(b => new OverviewBrokerDto
            {
                Id = b.Id, Name = b.Name, Status = b.Status, ValueUsd = D(b.TotalUsd), AvailableUsd = D(b.AvailableUsd), IsClose = b.IsClose, ReportDate = b.ReportDate,
                Check = b.Check, BrokerTotalUsd = D(b.BrokerTotalUsd), CheckDiffUsd = D(b.CheckDiffUsd),
                Message = b.Message ?? (b.Warnings.Count > 0 && b.Status == "partial" ? string.Join(" ", b.Warnings) : null),
            }).ToList();

            var gaps = consolidated.Gaps.Where(g => InScope(g.Broker)).ToList();
            r.TotalIsPartial = gaps.Any(g => g.Kind != "stale");
            r.TotalStatus = r.TotalIsPartial ? PortfolioCompleteness.Partial : gaps.Count > 0 ? PortfolioCompleteness.Stale : PortfolioCompleteness.Complete;
            r.Gaps = gaps;
            r.TotalIsDoubtful = consolidated.TotalIsDoubtful && consolidated.Positions.Select(p => (p.Broker, p.Currency))
                .Concat(consolidated.Cash.Select(c => (c.Broker, Currency: (string?)c.Currency)))
                .Any(x => InScope(x.Broker) && IsArs(x.Currency));

            var rows = consolidated.Positions.Where(p => InScope(p.Broker)).ToList();
            var cash = consolidated.Cash.Where(c => InScope(c.Broker) && c.Amount is { } a && a != 0m).ToList();
            var total = consolidated.Brokers.Where(b => InScope(b.Id) && b.TotalUsd != null).Sum(b => (double)b.TotalUsd!.Value);
            r.NetLiq = scope == BrokersService.Tastytrade && tastytrade != null ? tastytrade.NetLiq : Math.Round(total, 2);
            r.Cash = Math.Round(cash.Sum(c => (double)(c.AmountUsd ?? 0m)), 2);
            var available = consolidated.Brokers.Where(b => InScope(b.Id) && b.AvailableUsd != null).ToList();
            r.AvailableUsd = available.Count > 0 ? Math.Round(available.Sum(b => (double)b.AvailableUsd!.Value), 2) : null;

            // Las opciones de Tastytrade ya vienen armadas en spreads (Positions); sus acciones pasan a Holdings como las de
            // los otros brokers, para no mostrarlas dos veces.
            r.Positions = r.Positions.Where(p => p.Structure != "EQUITY").ToList();
            r.Holdings = rows.Where(p => !IsTastytradeOption(p)).Select(p => new HoldingLineDto
            {
                Broker = p.Broker, Market = MarketId(p.Scope, p.Broker, p.Type), Kind = KindOf(p.Broker, p.Type), Symbol = p.Symbol,
                Description = p.Description, Quantity = D(p.Quantity), Currency = p.Currency ?? "USD", LastPrice = D(p.LastPrice),
                MarketValue = D(p.MarketValue), MarketValueUsd = D(p.MarketValueUsd), Pnl = D(p.Pnl), PnlUsd = D(p.PnlUsd),
                WeightPct = p.MarketValueUsd is { } v && r.NetLiq > 0 ? Math.Round((double)v / r.NetLiq * 100, 1) : null,
            }).OrderBy(h => h.Market == "us" ? 0 : 1).ThenByDescending(h => h.MarketValueUsd ?? double.MinValue).ToList();
            r.CashLines = cash.Select(c => new CashLineDto
            {
                Broker = c.Broker, Market = c.Scope == PortfolioConsolidator.Local ? "ar" : c.Scope == PortfolioConsolidator.Exterior ? "us"
                    : c.Broker == BrokersService.Iol ? "ar" : "us", Currency = c.Currency,
                Amount = D(c.Amount), AmountUsd = D(c.AmountUsd),
            }).ToList();

            // Resultado de lo abierto, en USD. «Hoy» sólo lo da Tastytrade en vivo (IBKR es de cierre, IOL no lo trae): con
            // otro filtro no se muestra un «Hoy» que sería de un solo broker. Tampoco la historia, que es sólo de Tastytrade.
            var open = rows.Where(p => p.PnlUsd != null).Sum(p => (double)p.PnlUsd!.Value);
            r.OpenPnl = rows.Any(p => p.PnlUsd != null) ? Math.Round(open, 2) : null;
            if (scope != BrokersService.Tastytrade)
            {
                var cost = r.NetLiq - (r.OpenPnl ?? 0);
                r.Periods = new List<PeriodPnlDto>
                {
                    new() { Label = "Abierto", Pnl = r.OpenPnl, Pct = r.OpenPnl != null && cost > 0 ? Math.Round(r.OpenPnl.Value / cost * 100, 2) : null,
                            Basis = "Resultado no realizado de las posiciones abiertas, en USD (IBKR al cierre)." },
                };
                r.History = new();
                r.Intraday = new();
            }

            r.Markets = new[] { ("us", "EE. UU."), ("ar", "Argentina") }.Select(m =>
            {
                var hs = r.Holdings.Where(h => h.Market == m.Item1).ToList();
                var cs = r.CashLines.Where(c => c.Market == m.Item1).ToList();
                var options = m.Item1 == "us" ? rows.Where(IsTastytradeOption).ToList() : new();
                var value = hs.Sum(h => h.MarketValueUsd ?? 0) + cs.Sum(c => c.AmountUsd ?? 0) + options.Sum(o => (double)(o.MarketValueUsd ?? 0m));
                var pnl = hs.Where(h => h.PnlUsd != null).Sum(h => h.PnlUsd!.Value) + options.Where(o => o.PnlUsd != null).Sum(o => (double)o.PnlUsd!.Value);
                var pesos = hs.Where(h => IsArs(h.Currency)).Sum(h => h.MarketValueUsd ?? 0) + cs.Where(c => IsArs(c.Currency)).Sum(c => c.AmountUsd ?? 0);
                return new MarketTotalDto
                {
                    Id = m.Item1, Name = m.Item2, ValueUsd = Math.Round(value, 2), PnlUsd = Math.Round(pnl, 2), PesosUsd = Math.Round(pesos, 2),
                    Pct = r.NetLiq > 0 ? Math.Round(value / r.NetLiq * 100, 1) : null,
                };
            }).Where(m => m.ValueUsd != 0).ToList();
            return r;
        }

        private static bool IsTastytradeOption(ConsolidatedPositionView p) =>
            p.Broker == BrokersService.Tastytrade && (p.Type ?? "").Contains("Option", StringComparison.OrdinalIgnoreCase);

        /// <summary>El ámbito que fijó el consolidado (la cuenta de EE. UU. de IOL es exterior); sin él, por broker y tipo.</summary>
        private static string MarketId(string scope, string broker, string? type) =>
            scope == PortfolioConsolidator.Local ? "ar" : scope == PortfolioConsolidator.Exterior ? "us" : MarketOf(broker, type);

        /// <summary>IOL: los CEDEAR se mueven con su subyacente de EE. UU.; el resto es mercado argentino. IBKR y Tastytrade: EE. UU.</summary>
        public static string MarketOf(string broker, string? type) =>
            broker == BrokersService.Iol && !(type ?? "").Contains("CEDEAR", StringComparison.OrdinalIgnoreCase) ? "ar" : "us";

        public static string KindOf(string broker, string? type)
        {
            var t = (type ?? "").ToUpperInvariant();
            if (broker != BrokersService.Iol)
                return t is "OPT" or "FOP" || t.Contains("OPTION") ? "Opción" : t is "BOND" ? "Bono" : t is "FUND" ? "Fondo" : "Acción/ETF";
            if (t.Contains("CEDEAR")) return "CEDEAR";
            if (t.Contains("LETRA")) return "Letra";
            if (t.Contains("PUBLICO") || t.Contains("BONO")) return "Bono";
            if (t.Contains("OBLIGACION")) return "ON";
            if (t.Contains("FONDO") || t.Contains("FCI")) return "Fondo";
            if (t.Contains("ACCION")) return "Acción";
            return type ?? "";
        }

        private static bool IsArs(string? currency) => string.Equals(currency?.Trim(), "ARS", StringComparison.OrdinalIgnoreCase);
        private static double? D(decimal? v) => v == null ? null : (double)v.Value;
    }
}
