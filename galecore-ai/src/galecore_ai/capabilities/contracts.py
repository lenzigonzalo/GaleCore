"""Capability contracts — defines what GaleCore capabilities the AI layer can invoke.

Phase 3 is read-only: only PURE_QUERY and COMPUTE capabilities.
No STATE_MUTATION, no EXTERNAL_ACTION.
"""

from __future__ import annotations

from enum import Enum

from pydantic import BaseModel, Field


class SemanticClass(str, Enum):
    """Capability classification per P0-CONTRACTS §4."""

    PURE_QUERY = "PURE_QUERY"
    COMPUTE = "COMPUTE"
    STATE_MUTATION = "STATE_MUTATION"
    EXTERNAL_ACTION = "EXTERNAL_ACTION"


# Phase 3 allowlist — only these semantic classes are permitted
PHASE3_ALLOWED_CLASSES = frozenset({SemanticClass.PURE_QUERY, SemanticClass.COMPUTE})


class CapabilityParameter(BaseModel):
    """A single parameter for a capability."""

    name: str
    type: str  # e.g. "string", "number", "boolean"
    required: bool = True
    description: str = ""


class CapabilityDefinition(BaseModel):
    """Definition of a GaleCore capability that can be invoked from the AI layer."""

    capability_id: str  # e.g. "market_data.quote"
    semantic_class: SemanticClass
    description: str
    parameters: list[CapabilityParameter] = Field(default_factory=list)
    returns: str = ""  # description of return type
    version: str = "1.0"

    def is_phase3_allowed(self) -> bool:
        """Check if this capability is allowed in Phase 3 (read-only)."""
        return self.semantic_class in PHASE3_ALLOWED_CLASSES


# Known capability definitions for Phase 3
KNOWN_CAPABILITIES: list[CapabilityDefinition] = [
    CapabilityDefinition(
        capability_id="market_data.quote",
        semantic_class=SemanticClass.PURE_QUERY,
        description="Get current market quote for a symbol",
        parameters=[
            CapabilityParameter(name="symbol", type="string", description="Ticker symbol"),
        ],
        returns="Quote with bid, ask, last, volume; receivedAt (epoch ms) = when GaleCore received that price",
    ),
    CapabilityDefinition(
        capability_id="compute.gamma_exposure",
        semantic_class=SemanticClass.COMPUTE,
        description="Compute gamma exposure (GEX) for a symbol (single expiration)",
        parameters=[
            CapabilityParameter(name="symbol", type="string", description="Underlying symbol"),
            CapabilityParameter(name="MaxDTE", type="number", required=False, description="Max DTE: picks the highest-DTE expiration within this cap; default 60"),
            CapabilityParameter(name="TargetDte", type="number", required=False, description="Picks the expiration closest to this DTE (comparable series); default 0 = use MaxDTE"),
            CapabilityParameter(name="IncludeZeroDte", type="boolean", required=False, description="Include the same-day expiration (DTE 0); default false"),
        ],
        returns="Net GEX, call/put GEX, zero gamma level, walls, strikes",
    ),
    CapabilityDefinition(
        capability_id="compute.gex_analysis",
        semantic_class=SemanticClass.COMPUTE,
        description="Global GEX analysis across all expirations with macro regime context",
        parameters=[
            CapabilityParameter(name="symbol", type="string", description="Underlying symbol"),
            CapabilityParameter(name="Refresh", type="boolean", required=False, description="true = ignore the cache and re-scan the chain; default false"),
        ],
        returns="Global GEX scope (net/call/put, walls, coverage), macro regime, config",
    ),
    CapabilityDefinition(
        capability_id="compute.put_skew",
        semantic_class=SemanticClass.COMPUTE,
        description="25-delta put skew snapshot (iv_put_25delta / iv_atm) for a symbol",
        parameters=[
            CapabilityParameter(name="symbol", type="string", description="Underlying symbol"),
            CapabilityParameter(name="Delta", type="number", required=False, description="Target put delta magnitude; default 0.25"),
            CapabilityParameter(name="MaxDTE", type="number", required=False, description="Max DTE to filter expirations; default 60"),
        ],
        returns="Spot, ATM IV, 25-delta put IV, putSkew25d ratio, GaleCore level semaphore",
    ),
    CapabilityDefinition(
        capability_id="market_data.trade",
        semantic_class=SemanticClass.PURE_QUERY,
        description="Last trade print for a symbol or index (e.g. VIX, VVIX)",
        parameters=[
            CapabilityParameter(name="symbol", type="string", description="Symbol or index"),
        ],
        returns="Trade events with price and epoch-millisecond time",
    ),
    # GC-AI-0019: what GaleCore already served and the harness could not ask for (probed on GaleCore Dev, 03/10).
    CapabilityDefinition(
        capability_id="market_data.option_chains",
        semantic_class=SemanticClass.PURE_QUERY,
        description="Option chain of an underlying: every expiration with its strikes and OCC symbols (~1 MB for SPY)",
        parameters=[CapabilityParameter(name="symbol", type="string", description="Underlying symbol")],
        returns="symbol, sharesPerContract, expirations[expirationDate, daysToExpiration, settlementType, strikes[strikePrice, call, put]]",
    ),
    CapabilityDefinition(
        capability_id="compute.iv_rank",
        semantic_class=SemanticClass.COMPUTE,
        description="IV rank and IV percentile of an underlying over GaleCore's stored daily IV history",
        parameters=[CapabilityParameter(name="symbol", type="string", description="Underlying symbol")],
        returns="currentIV, ivRank, ivPercentile, tradingDays, history[date, iv]",
    ),
    CapabilityDefinition(
        capability_id="compute.implied_volatility",
        semantic_class=SemanticClass.COMPUTE,
        description="IV term structure (IV30 at 0/5/9/30/90 days) and expected daily move of an underlying",
        parameters=[CapabilityParameter(name="symbol", type="string", description="Underlying symbol")],
        returns="spot, iV30_0d..iV30_90d, dailyMove, dailyMoveDollar",
    ),
    CapabilityDefinition(
        capability_id="market_data.volatility_metrics",
        semantic_class=SemanticClass.PURE_QUERY,
        description="Tastytrade market metrics: IV index and its changes, IV percentile, HV, beta, liquidity; next earnings (date, AMC/BMO, estimated or confirmed, EPS consensus), sector, P/E and last ex-dividend",
        parameters=[CapabilityParameter(name="symbol", type="string", description="One or more symbols, comma-separated")],
        returns="items[symbol, impliedVolatilityIndex, impliedVolatilityPercentile, earnings{expectedReportDate, timeOfDay, estimated, consensusEps}, sector, industry, dividendExDate, ...]",
    ),
    CapabilityDefinition(
        capability_id="market_data.earnings_history",
        semantic_class=SemanticClass.PURE_QUERY,
        description="Past earnings reports of a symbol (last 3 years): report date and reported EPS, most recent first",
        parameters=[CapabilityParameter(name="symbol", type="string", description="Underlying symbol")],
        returns="symbol, items[occurredDate, eps]",
    ),
    CapabilityDefinition(
        capability_id="market_data.candles",
        semantic_class=SemanticClass.PURE_QUERY,
        description="OHLCV candles of a symbol from a start time (interval e.g. 1d, 1h, 5m)",
        parameters=[
            CapabilityParameter(name="symbol", type="string", description="Underlying symbol"),
            CapabilityParameter(name="interval", type="string", description="Candle period: 1d, 1h, 5m, ..."),
            CapabilityParameter(name="fromTime", type="string", description="ISO 8601 start (UTC)"),
            CapabilityParameter(name="toTime", type="string", required=False, description="ISO 8601 end (UTC)"),
        ],
        returns="DXLink FEED_DATA: data[Candle with time, open, high, low, close, volume]",
    ),
    CapabilityDefinition(
        capability_id="market_data.option_greeks",
        semantic_class=SemanticClass.PURE_QUERY,
        description="Greeks of ONE option contract (OCC symbol of 21 chars, or the DXLink streamer symbol such as .SPXW261026P6800; both come from market_data.option_chains)",
        parameters=[CapabilityParameter(name="symbol", type="string", description="OCC (21 chars) or DXLink streamer option symbol")],
        returns="DXLink Greeks event: price, volatility, delta, gamma, theta, rho, vega",
    ),
    # GC-0006 (GaleCore): calendario macro y del FOMC servidos por GaleCore, con procedencia (SourcedResponse).
    CapabilityDefinition(
        capability_id="calendar.macro_releases",
        semantic_class=SemanticClass.PURE_QUERY,
        description="Scheduled macro releases from FRED (NFP=50, CPI=10, PPI=46, GDP=53, income/spending=54, retail=9)",
        parameters=[
            CapabilityParameter(name="From", type="string", description="YYYY-MM-DD"),
            CapabilityParameter(name="To", type="string", description="YYYY-MM-DD, at most 180 days after From"),
            CapabilityParameter(name="ReleaseIds", type="string", required=False, description="Comma-separated ids"),
        ],
        returns="source, upstreamUrl, retrievedAt, notes, data[releaseId, releaseName, date]",
    ),
    CapabilityDefinition(
        capability_id="calendar.fomc_meetings",
        semantic_class=SemanticClass.PURE_QUERY,
        description="FOMC meetings from the Fed's public calendar (start, end, projections, scheduled)",
        parameters=[CapabilityParameter(name="Years", type="string", required=False, description="e.g. 2026,2027")],
        returns="source, upstreamUrl, retrievedAt, sha256, notes, data[year, start, end, projections, scheduled]",
    ),
    # WS-0014 (GaleCore): fuentes públicas servidas por GaleCore con la misma procedencia (SourcedResponse); una fuente
    # caída o que cambió de forma es 502, nunca una lista vacía.
    CapabilityDefinition(
        capability_id="history.index_daily",
        semantic_class=SemanticClass.PURE_QUERY,
        description="Official CBOE daily history of VIX (since 1990, OHLC), VVIX (since 2006) and SKEW (since 1990, close only)",
        parameters=[
            CapabilityParameter(name="Index", type="string", description="VIX, VVIX or SKEW"),
            CapabilityParameter(name="From", type="string", required=False, description="YYYY-MM-DD; default one year before To"),
            CapabilityParameter(name="To", type="string", required=False, description="YYYY-MM-DD; default today"),
        ],
        returns="source=cboe, upstreamUrl, asOf (last published day), sha256, notes, data[date, open, high, low, close]",
    ),
    CapabilityDefinition(
        capability_id="rates.treasury_curve",
        semantic_class=SemanticClass.PURE_QUERY,
        description="Official daily Treasury par yield curve, % by tenor (1M, 1.5M, 2M, 3M, 4M, 6M, 1Y ... 30Y)",
        parameters=[
            CapabilityParameter(name="From", type="string", required=False, description="YYYY-MM-DD; default 30 days before To"),
            CapabilityParameter(name="To", type="string", required=False, description="YYYY-MM-DD, at most today"),
        ],
        returns="source=treasury, asOf, sha256 per year, notes, data[date, rates{tenor: percent}]",
    ),
    CapabilityDefinition(
        capability_id="calendar.treasury_auctions",
        semantic_class=SemanticClass.PURE_QUERY,
        description="Announced upcoming Treasury auctions (bills, notes, bonds) from Fiscal Data",
        parameters=[],
        returns="source=treasury, asOf (record date), notes, data[securityType, securityTerm, auctionDate, issueDate, "
        "announcementDate, offeringAmount (USD, null until announced), cusip, reopening]",
    ),
    CapabilityDefinition(
        capability_id="macro.fred_series",
        semantic_class=SemanticClass.PURE_QUERY,
        description="Any FRED series with metadata and the vintage read (e.g. DGS10, DFII10, T10YIE, BAMLH0A0HYM2, CPIAUCSL)",
        parameters=[
            CapabilityParameter(name="SeriesId", type="string", description="FRED series id"),
            CapabilityParameter(name="From", type="string", required=False, description="YYYY-MM-DD; default one year before To"),
            CapabilityParameter(name="To", type="string", required=False, description="YYYY-MM-DD; default today"),
        ],
        returns="source=fred, upstreamUrl (no key), asOf (last observation with value), notes, data[id, title, units, "
        "frequency, seasonalAdjustment, lastUpdated, realtimeStart, realtimeEnd, observations[date, value|null]]",
    ),
    CapabilityDefinition(
        capability_id="macro.bls_series",
        semantic_class=SemanticClass.PURE_QUERY,
        description="Official BLS values (e.g. CPI CUUR0000SA0/CUSR0000SA0, unemployment LNS14000000, payrolls CES0000000001)",
        parameters=[
            CapabilityParameter(name="Ids", type="string", description="Comma-separated BLS series ids, up to 25"),
            CapabilityParameter(name="StartYear", type="string", required=False, description="default the year before EndYear"),
            CapabilityParameter(name="EndYear", type="string", required=False, description="default this year; at most 10 years"),
        ],
        returns="source=bls, asOf (year-period), notes, data[seriesId, observations[year, period, periodName, value, latest, footnotes]]",
    ),
    # WS-0077 (BL-036): Argentina. Fuentes públicas servidas por GaleCore; los futuros de dólar y agro salen de la web pública de A3 (WS-0090).
    CapabilityDefinition(
        capability_id="argentina.dolares",
        semantic_class=SemanticClass.PURE_QUERY,
        description="Argentine dollar quotes (oficial, blue, MEP=bolsa, CCL=contadoconliqui, cripto, tarjeta) with the gap (brecha) vs the official rate computed by GaleCore",
        parameters=[],
        returns="source=dolarapi, asOf, notes, data[casa, nombre, compra, venta, fechaActualizacion, brechaPct (% of venta vs oficial; only blue, bolsa, contadoconliqui)]",
    ),
    CapabilityDefinition(
        capability_id="argentina.series",
        semantic_class=SemanticClass.PURE_QUERY,
        description="ArgentinaDatos series: country risk (riesgo-pais, riesgo-pais-ultimo), monthly inflation, UVA, historical dollar by casa, "
        "LECAP/BONCAP letras with TNA/TEA/TEM (the peso curve) and fixed-term deposit rates (plazo-fijo)",
        parameters=[
            CapabilityParameter(
                name="Serie", type="string",
                description="riesgo-pais | riesgo-pais-ultimo | inflacion | uva | dolar | letras | plazo-fijo",
            ),
            CapabilityParameter(
                name="Casa", type="string", required=False,
                description="Only Serie=dolar: oficial, blue, bolsa, contadoconliqui, mayorista, cripto, tarjeta",
            ),
            CapabilityParameter(
                name="Desde", type="string", required=False,
                description="YYYY-MM-DD for the historical series (riesgo-pais, inflacion, uva, dolar); default the last year",
            ),
        ],
        returns="source=argentinadatos (community, not official), upstreamUrl, asOf, notes, data[fecha, valor] (compra/venta for dolar; "
        "letras: {letras[ticker, precioArs, tnaPorcentaje, teaPorcentaje, temPorcentaje, fechaVencimiento...]}; plazo-fijo: banks with tasas)",
    ),
    CapabilityDefinition(
        capability_id="argentina.bcra_variables",
        semantic_class=SemanticClass.PURE_QUERY,
        description="BCRA monetary variables list (v4.0, ~1600: reserves, monetary base, BADLAR, TAMAR, repo rates, inflation, REM) with last value and date",
        parameters=[
            CapabilityParameter(name="Texto", type="string", required=False, description="Filter by text in description or category (e.g. BADLAR, reservas)"),
        ],
        returns="source=bcra, asOf, notes, data[idVariable, descripcion, categoria, tipoSerie, periodicidad, unidadExpresion, moneda, primerFechaInformada, ultFechaInformada, ultValorInformado]",
    ),
    CapabilityDefinition(
        capability_id="argentina.bcra_series",
        semantic_class=SemanticClass.PURE_QUERY,
        description="History of one BCRA monetary variable by id; idVariable 29 is the REM (median expected inflation at 12 months, %)",
        parameters=[
            CapabilityParameter(name="IdVariable", type="string", description="Variable id from argentina.bcra_variables (29 = REM inflation expectation 12m)"),
            CapabilityParameter(name="Desde", type="string", required=False, description="YYYY-MM-DD; default one year ago"),
            CapabilityParameter(name="Hasta", type="string", required=False, description="YYYY-MM-DD; default today"),
        ],
        returns="source=bcra, asOf, notes, data{idVariable, detalle[fecha, valor] ascending}",
    ),
    CapabilityDefinition(
        capability_id="argentina.bcra_cambiarias",
        semantic_class=SemanticClass.PURE_QUERY,
        description="Official BCRA exchange rates: all currencies of the latest day, or one currency over a range (USD is the Comunicacion A3500 reference)",
        parameters=[
            CapabilityParameter(name="Moneda", type="string", required=False, description="ISO code (USD, EUR, BRL); empty = all currencies, latest day"),
            CapabilityParameter(name="Fecha", type="string", required=False, description="YYYY-MM-DD, without Moneda"),
            CapabilityParameter(name="Desde", type="string", required=False, description="With Moneda: YYYY-MM-DD; default 30 days ago"),
            CapabilityParameter(name="Hasta", type="string", required=False, description="With Moneda: YYYY-MM-DD; default today"),
        ],
        returns="source=bcra-cambiarias, asOf, notes, data{fecha, detalle[codigoMoneda, descripcion, tipoPase, tipoCotizacion]}; with Moneda, data[fecha, detalle[...]]",
    ),
    CapabilityDefinition(
        capability_id="argentina.indec_series",
        semantic_class=SemanticClass.PURE_QUERY,
        description="Official time series from datos.gob.ar (INDEC: CPI, EMAE, national accounts) by series id (e.g. 148.3_INIVELNAL_DICI_M_26 = CPI national level)",
        parameters=[
            CapabilityParameter(name="Ids", type="string", description="Comma-separated series ids, up to 10"),
            CapabilityParameter(name="Last", type="string", required=False, description="Last N values per series; default 12, at most 1000"),
        ],
        returns="source=indec, asOf, notes, data{fields[id, description, units, dataset, source], data[[date, value per series]]}",
    ),
    CapabilityDefinition(
        capability_id="argentina.byma_panel",
        semantic_class=SemanticClass.PURE_QUERY,
        description="BYMA open-data panel normalized (sovereign bonds, letras, corporate bonds, CEDEARs, leading equities, options, indices); ~20 min delayed, undocumented source",
        parameters=[
            CapabilityParameter(
                name="Panel", type="string",
                description="public-bonds | lebacs | negociable-obligations | cedears | leading-equity | options | index-price",
            ),
            CapabilityParameter(name="Plazo", type="string", required=False, description="CI or 24hs; default 24hs"),
        ],
        returns="source=byma, asOf (Buenos Aires time), notes, data[symbol, description, last, changePct, volume, amount, bid, ask, plazo, maturity, daysToMaturity, currency, time, open, high, low, prevClose, underlying, optionType]; "
        "large panels (cedears, public-bonds) weigh hundreds of KB: use `galecore get ... --out <file>`",
    ),
    CapabilityDefinition(
        capability_id="argentina.a3_cotizaciones",
        semantic_class=SemanticClass.PURE_QUERY,
        description="A3/MAE quotes by segment: OTC fixed income (AL30, GD, LECAP, BONCAP), forex, cauciones, repo, derivatives (empty today); needs the A3 key in GaleCore",
        parameters=[
            CapabilityParameter(name="Segmento", type="string", description="rentafija | forex | cauciones | repo | derivados"),
        ],
        returns="source=a3, asOf, notes, data[fecha, ticker, descripcion, plazo, moneda, precioUltimo, ultimaTasa, volumenAcumulado, montoAcumulado, variacion...] (repo: rueda, tasaPP, cantidad, volumen)",
    ),
    CapabilityDefinition(
        capability_id="argentina.a3_futuros",
        semantic_class=SemanticClass.PURE_QUERY,
        description="A3 dollar and agro futures from A3's public web (no key, undocumented source that can change without notice): quotes per maturity and, for DLR/<MONTH><YY>, implicit devaluation vs the A3500, TNA and TEA computed by GaleCore (maturity = last weekday of the month, holidays not discounted)",
        parameters=[],
        returns="source=a3-web, asOf, notes, data[referencia[a3500, a3500Fecha, mtr, mtrFecha], dolar[ticker, compra, venta, ultimo, ajuste, ajusteAnterior, contratos, interesAbierto, variacionPct, vencimiento, dias, devaluacionPct, tnaPct, teaPct], agro[same without the calculation]]",
    ),
    CapabilityDefinition(
        capability_id="argentina.a3_indices",
        semantic_class=SemanticClass.PURE_QUERY,
        description="A3 MtR indices (private A3 API, needs the MtR user in GaleCore Connections): last value only, no history. "
        "I.CAUCION = 1-day caución reference rate at the close (TNA %, with volume-weighted average, percentiles and projected month fixing); "
        "CAUC = partial intraday caución; I.CCL = A3's CCL index with R/NR representativeness and previous close; "
        "I.SOJA/I.MAIZ/I.TRIGO = continuous grain indices in USD/t; I.RFX20 = Rofex 20 with current portfolio; I.BTC/I.ETH in ARS",
        parameters=[
            CapabilityParameter(name="Simbolos", type="string", required=False,
                                description="comma list of I.CCL, I.CAUCION, CAUC, I.SOJA, I.MAIZ, I.TRIGO, I.RFX20, I.BTC, I.ETH; default all"),
        ],
        returns="source=a3-mtr, asOf, notes, data[simbolo, nombre, valor, fecha (UTC), representativo, cierre, fechaCierre, detalle{...}, error]; "
        "a missing value is null (never 0); an index that failed comes with error and no value",
    ),
    CapabilityDefinition(
        capability_id="filings.sec_company",
        semantic_class=SemanticClass.PURE_QUERY,
        description="SEC company by ticker: CIK and name",
        parameters=[CapabilityParameter(name="Ticker", type="string", description="e.g. AAPL (the handler takes no Cik)")],
        returns="source=sec, data[cik, ticker, name]",
    ),
    CapabilityDefinition(
        capability_id="filings.sec_filings",
        semantic_class=SemanticClass.PURE_QUERY,
        description="Recent SEC filings of a company (8-K items: 2.02 = earnings release), with document URLs",
        parameters=[
            CapabilityParameter(name="Ticker", type="string", required=False, description="Ticker or Cik: one is required"),
            CapabilityParameter(name="Cik", type="string", required=False, description="Ticker or Cik: one is required"),
            CapabilityParameter(name="Forms", type="string", required=False, description="e.g. 8-K,10-Q,10-K; default all"),
            CapabilityParameter(name="Since", type="string", required=False, description="YYYY-MM-DD; default 90 days ago"),
        ],
        returns="source=sec, asOf, notes, data[cik, name, sic, tickers, filings[form, filingDate, reportDate, "
        "acceptanceDateTime, accessionNumber, url, items]]",
    ),
    CapabilityDefinition(
        capability_id="news.by_ticker",
        semantic_class=SemanticClass.PURE_QUERY,
        description="Recent news of one or more tickers in one format: Finnhub and Yahoo news, SEC 8-K filings and Fed releases; "
        "`sources` says what happened with each source (a down source is declared, never filled)",
        parameters=[
            CapabilityParameter(name="tickers", type="string", required=False,
                                description="comma separated, e.g. AAPL,SPY (up to 30); empty = general market news"),
            CapabilityParameter(name="days", type="integer", required=False, description="window back in days, 1 to 30; default 3"),
            CapabilityParameter(name="day", type="string", required=False, description="yyyy-MM-dd: only that New York day (last 30 days); replaces days"),
            CapabilityParameter(name="limit", type="integer", required=False,
                                description="most recent items returned, 1 to 200; default 50 (a big ticker has ~80 a day)"),
        ],
        returns="source=news, asOf, notes, data[items[id, title, summary, publisher, source, kind(news|filing|fed), "
        "publishedAt, url, tickers], sources[id, status, message, count]]",
    ),
    CapabilityDefinition(
        capability_id="filings.sec_facts",
        semantic_class=SemanticClass.PURE_QUERY,
        description="Reported XBRL values of one concept for a company (e.g. Revenues, NetIncomeLoss, EarningsPerShareDiluted)",
        parameters=[
            CapabilityParameter(name="Ticker", type="string", required=False, description="Ticker or Cik: one is required"),
            CapabilityParameter(name="Cik", type="string", required=False, description="Ticker or Cik: one is required"),
            CapabilityParameter(name="Tag", type="string", description="XBRL concept"),
            CapabilityParameter(name="Taxonomy", type="string", required=False, description="default us-gaap"),
            CapabilityParameter(name="Since", type="string", required=False, description="period end from YYYY-MM-DD"),
        ],
        returns="source=sec, asOf (last filed), notes, data[cik, entityName, label, facts[unit, start, end, value, form, "
        "fiscalYear, fiscalPeriod, filed, frame, accession]]",
    ),
    CapabilityDefinition(
        capability_id="filings.sec_document",
        semantic_class=SemanticClass.PURE_QUERY,
        description="The latest 10-K (or 10-Q/20-F) of a company as text by item: 1 business (products, segments), "
        "1A risks, 7 management's discussion (net sales by product and region, margins); tables with cells split by |",
        parameters=[
            CapabilityParameter(name="Ticker", type="string", required=False, description="Ticker or Cik: one is required"),
            CapabilityParameter(name="Cik", type="string", required=False, description="Ticker or Cik: one is required"),
            CapabilityParameter(name="Form", type="string", required=False, description="default 10-K"),
            CapabilityParameter(name="Items", type="string", required=False, description="e.g. 1,1A,7 (default)"),
            CapabilityParameter(name="MaxChars", type="string", required=False, description="per item, default 30000"),
        ],
        returns="source=sec, upstreamUrl (the document), asOf (filing date), notes, data[cik, name, form, filingDate, "
        "reportDate, url, items[item, title, text, chars, truncated], notFound]",
    ),
    # WS-0037: la cuenta real (Tastytrade, sólo lectura) y Macro, que el monitor ya muestra. Cuenta real ≠ SHADOW:
    # nunca se suman ni se cruzan sus decisiones (PRODUCT.md «Límites»).
    CapabilityDefinition(
        capability_id="account.overview",
        semantic_class=SemanticClass.PURE_QUERY,
        description="REAL account (Tastytrade, read-only) at a glance: value, cash, buying power, today's and open "
        "result, max risk against the profile caps (`galecore get` passes them), SPY-equivalent exposure, theta, vega "
        "and what needs attention today",
        parameters=[
            CapabilityParameter(name="AccountNumber", type="string", required=False, description="Account number; default the configured account"),
            CapabilityParameter(name="maxRiskPerTradePct", type="number", required=False, description="Max loss per trade, % of net liq; default the user profile"),
            CapabilityParameter(name="maxOpenRiskPct", type="number", required=False, description="Max summed open risk, % of net liq; default the user profile"),
        ],
        returns="asOf, netLiq, cash, buyingPower, dayPnl, dayPnlPct, openPnl, maxRisk, maxRiskPct, maxRiskLimitPct, "
        "riskLimitsSource, "
        "exposure (SPY delta x beta, theta, vega), attention[], positions[], missing[]",
    ),
    CapabilityDefinition(
        capability_id="account.balances",
        semantic_class=SemanticClass.PURE_QUERY,
        description="REAL account (Tastytrade, read-only) balances: cash, derivative values, margin equity, buying power",
        parameters=[
            CapabilityParameter(name="AccountNumber", type="string", required=False, description="Account number; default the configured account"),
            CapabilityParameter(name="WithHistory", type="boolean", required=False, description="Add the last year of account value history"),
        ],
        returns="accountNumber, cashBalance, longDerivativeValue, shortDerivativeValue, marginEquity, equityBuyingPower, …",
    ),
    CapabilityDefinition(
        capability_id="account.positions",
        semantic_class=SemanticClass.PURE_QUERY,
        description="REAL account (Tastytrade, read-only) open positions, leg by leg",
        parameters=[
            CapabilityParameter(name="AccountNumber", type="string", required=False, description="Account number; default the configured account"),
        ],
        returns="positions[symbol, instrumentType, underlyingSymbol, quantity, quantityDirection, closePrice, "
        "averageOpenPrice, expiresAt, …]",
    ),
    CapabilityDefinition(
        capability_id="account.spreads",
        semantic_class=SemanticClass.PURE_QUERY,
        description="REAL account (Tastytrade, read-only) positions grouped as spreads, with max loss, probability of "
        "profit and net greeks computed by GaleCore",
        parameters=[
            CapabilityParameter(name="AccountNumber", type="string", required=False, description="Account number; default the configured account"),
        ],
        returns="spreads[id, underlyingSymbol, expiration, structure, contracts, width, short/long put/call strikes, "
        "initialCredit, currentNetCredit, hasLiveQuote, maxProfit, maxLoss, pop, openPnl, dayPnl, greeks]",
    ),
    # WS-0108: la cartera real de todos los brokers del usuario (Tastytrade, IBKR, IOL), en dólares.
    CapabilityDefinition(
        capability_id="account.portfolio",
        semantic_class=SemanticClass.PURE_QUERY,
        description="REAL portfolio across all the user's brokers (Tastytrade, IBKR, IOL; read-only), in USD: pesos at "
        "the MEP sell rate; each broker with its own status (one down does not hide the others); IBKR is close-of-day "
        "data (say so). check per broker: does GaleCore's total match the broker's own (net liq, NAV, IOL market "
        "value)? diff = say it, with both totals. Cash is not what is available to trade: availableUsd (Tastytrade "
        "derivative buying power, IOL t0) is null when the broker does not report it (IBKR): say so, never use cash "
        "instead. byScopeCurrency splits the portfolio by scope (exterior = US and CEDEAR and IOL's US account; local = "
        "Argentine market) and currency (USD/ARS, all valued in USD); each position in its instrument's currency (a USD fund "
        "in IOL's Argentine account is USD). Only real broker accounts: SHADOW never mixes in",
        parameters=[],
        returns="asOf, totalUsd, availableUsd, fx[rate, asOf], brokers[id, name, status, message, asOf, isClose, "
        "reportDate, totalUsd, availableUsd, brokerTotalUsd, check(ok|diff|none), checkDiffUsd, warnings], "
        "positions[broker, account, symbol, description, type, quantity, averageCost, lastPrice, marketValue, currency, "
        "marketValueUsd, pnl, pnlUsd, scope(exterior|local)], cash[broker, account, currency, amount, amountUsd, "
        "available, scope], byScopeCurrency[scope, currency, valueUsd, pctOfPortfolio], notes",
    ),
    # WS-0120: fotos diarias de la cartera real (una por broker y día, al cierre de NY) y exposición por subyacente en vivo.
    CapabilityDefinition(
        capability_id="account.portfolio_changes",
        semantic_class=SemanticClass.PURE_QUERY,
        description="REAL trades, APPROXIMATE (read-only): quantity changes per broker and symbol between two daily "
        "close snapshots of the user's portfolio, priced at the snapshot price, not the execution price (say so). "
        "Defaults to the last two snapshots; a broker that was down in either is listed in skipped, never read as "
        "'sold everything'. Needs at least two snapshots (history exists only since snapshots started)",
        parameters=[
            CapabilityParameter(name="from", type="string", required=False, description="YYYY-MM-DD snapshot date"),
            CapabilityParameter(name="to", type="string", required=False, description="YYYY-MM-DD snapshot date"),
        ],
        returns="from, to, changes[broker, symbol, quantityBefore, quantityAfter, difference, kind(alta|baja|cambio), "
        "price, currency, amountUsd], skipped[broker, reason], note",
    ),
    CapabilityDefinition(
        capability_id="account.idle_cash",
        semantic_class=SemanticClass.PURE_QUERY,
        description="REAL cash parked (read-only): cash of the last daily snapshot per broker/account/currency in USD "
        "and since when the amount has not changed (days; atLeast=true means 'at least', history too short to see the "
        "last change). Also the total cash in USD per broker. History exists only since snapshots started",
        parameters=[],
        returns="date, historyFrom, totalUsd, brokers[broker, cashUsd], lines[broker, account, currency, amount, "
        "amountUsd, unchangedSince, days, atLeast], skipped, note",
    ),
    CapabilityDefinition(
        capability_id="account.portfolio_history",
        semantic_class=SemanticClass.PURE_QUERY,
        description="REAL portfolio total in USD per day and per broker (read-only), from the daily close snapshots; "
        "only since snapshots started. A day with complete=false is missing a broker (down), so its total is lower. "
        "A day with comparable=false is a valuation correction (breakNote): the jump from the day before is not return, "
        "deposit or gain, and no change is measured across it",
        parameters=[CapabilityParameter(name="days", type="integer", required=False, description="window, default 90")],
        returns="from, points[date, totalUsd, complete, comparable, breakNote, brokers[broker, status, totalUsd]], note",
    ),
    CapabilityDefinition(
        capability_id="account.exposure",
        semantic_class=SemanticClass.PURE_QUERY,
        description="REAL exposure across all brokers (read-only), live, in USD and % of the consolidated portfolio: "
        "shares/ETF/CEDEAR by market value plus options by delta x quantity x multiplier x underlying price (delta from "
        "GaleCore, never from the broker). WITHOUT underlying: the whole portfolio in one call, one row per underlying, "
        "with bonds/letras/ON/funds apart by kind (not measured in delta) and cash apart ('what am I exposed to?'). "
        "WITH underlying: only that one. An option without delta is listed in missing and does not add",
        parameters=[CapabilityParameter(name="underlying", type="string", required=False,
                                        description="ticker, e.g. SPY; omit for the whole portfolio")],
        returns="without underlying: asOf, portfolioUsd, cashUsd, cashPct, underlyings[underlying, exposureUsd, "
        "pctOfPortfolio, rows[...]], outsideDelta[kind, valueUsd, pctOfPortfolio, symbols], missing, notes. "
        "With underlying: asOf, underlying, totalUsd, portfolioUsd, pctOfPortfolio, rows[broker, account, symbol, type, "
        "quantity, method(value|delta), exposureUsd, delta, multiplier, underlyingPrice], missing[broker, symbol, "
        "reason], notes",
    ),
    # WS-0130 tramo B: operaciones reales de cada broker y rendimiento del período sin depósitos ni retiros.
    CapabilityDefinition(
        capability_id="account.activity",
        semantic_class=SemanticClass.PURE_QUERY,
        description="REAL trades and performance of a period (read-only), from what each broker reports: Tastytrade "
        "transactions, IBKR Flex (close-of-day), IOL operations and movements. periods has the four (day = last closed "
        "day, week, month, year to date): gainUsd = end value - start value - deposits + withdrawals; twrPct chains each "
        "day counting a deposit/withdrawal from the start of its day (IBKR's own method; check per broker says whether "
        "GaleCore's % matches IBKR's: if ok=false, say both). Deposits and withdrawals are never gain. operations: real "
        "fills with the broker's id, grouped by order (legs/partial fills in items), plus dividends, interest, taxes, "
        "fees, deposits, withdrawals; amountUsd signed (pesos at the MEP of the day). For 'what did I trade' prefer this "
        "over account.portfolio_changes (approximate). A broker that is down or with an invalid credential is in "
        "brokers[status, message] and the total excludes it (say so). Only real accounts: SHADOW never mixes in",
        parameters=[
            CapabilityParameter(name="period", type="string", required=False,
                                description="day | week | month | year: series and operations only of that period "
                                "(recommended; without it, the whole year with every leg)"),
            CapabilityParameter(name="broker", type="string", required=False,
                                description="all (default) | tastytrade | ibkr | iol"),
        ],
        returns="asOf, scope, from, to, period, periods[id, label, from, to, startUsd, endUsd, depositsUsd, "
        "withdrawalsUsd, gainUsd, twrPct, note], series[date, valueUsd, flowUsd], brokers[id, name, status, message, "
        "series, periods, check[from, to, brokerTwrPct, twrPct, ok], warnings], operations[broker, id, kind(trade|deposit|"
        "withdrawal|dividend|interest|tax|fee|transfer|corporate_action|amortization|fx|other), date, underlying, "
        "amountUsd, items[symbol, description, side, quantity, price, amount, currency, amountUsd, fees]], warnings",
    ),
    CapabilityDefinition(
        capability_id="macro.board",
        semantic_class=SemanticClass.PURE_QUERY,
        description="Market overview: large-cap stocks, sectors and thematic baskets (fixed, partial universe), "
        "futures, rates, credit spreads, breakevens, currencies and commodities; day/week/month changes. "
        "Use each row's date and change unit; group ordering can be monthly (~140 KB: use --out).",
        parameters=[],
        returns="asOf (generation time), strip[rows], tabs[id, sections[groups[rows[id, name, symbol, unit, "
        "changeUnit, last, changeDay, changeWeek, changeMonth, asOf (data date), source]]]], missing",
    ),
    CapabilityDefinition(
        capability_id="argentina.board",
        semantic_class=SemanticClass.PURE_QUERY,
        description="Argentina in one answer, as the monitor's Argentina page: dollars with gap and daily change, country "
        "risk, inflation (monthly, 12 months, REM expectation), peso curve (letras), reserves, monetary base, rates, "
        "trade balance, dollar futures (implied devaluation and TNA) and agro futures; each block with its source, "
        "date and ok/error. Everything computed by GaleCore (~200 KB: use --out)",
        parameters=[],
        returns="asOf, blocks{dolares, riesgoPais, inflacion{mensual, interanual, rem}, curvaPesos, reservas, "
        "baseMonetaria, tasas, balanza, futurosDolar{referencia, contratos}, agro{referencia, contratos}}: each block "
        "[id, ok, error, source, asOf, notes, data]; series items [id, name, unit, last, date, changeAbs, changePct, "
        "series[fecha, valor]]",
    ),
    # WS-0157: el Lab lee lo que se decidió en Trade; la decisión vive una sola vez, allá.
    CapabilityDefinition(
        capability_id="account.trade_desk",
        semantic_class=SemanticClass.PURE_QUERY,
        description="Where the user stands in GaleCore Trade (SPY, IBKR Paper; not real money): mandate capital, open risk and "
        "position, what to do on return (continuity: conciliar, expuesto, borrador, esperando, cambio, cerrada, libre) and the "
        "ideas still alive (theses). Read-only: decisions and orders are made by the user on the screen",
        parameters=[],
        returns="capital[mandate, equityUsd, realizedUsd, openPnlUsd, riskPct, freeUsd, positions, problems], "
        "continuity[state, title, detail, changes, last, thesisId], theses[id, thesisId, kind, direction, reason, reviewIf, reviewOn]",
    ),
    CapabilityDefinition(
        capability_id="account.trade_decisions",
        semantic_class=SemanticClass.PURE_QUERY,
        description="Every decision the user recorded in GaleCore Trade about SPY (wait, discard, draft, review) with its "
        "reason, what was seen and the ids; quote id and thesisId, never invent a reason. outcomes is what SPY did 1, 5 and 20 "
        "sessions later, not the result of a trade. For 'why did I wait?' read this first",
        parameters=[
            CapabilityParameter(name="until", type="string", required=False, description="yyyy-MM-dd: only what was known up to that session"),
        ],
        returns="decisions[id, thesisId, version, at, session, kind, direction, reason, reviewIf, reviewOn, plan, alternatives, spot, "
        "origin[project, chat, title]] (newest first), outcomes[decisionId, after1Pct, after5Pct, after20Pct], summary",
    ),
    CapabilityDefinition(
        capability_id="account.paper_closed",
        semantic_class=SemanticClass.PURE_QUERY,
        description="Closed Paper (simulated) operations of GaleCore Trade with the lesson the user wrote on each. Net "
        "result and commissions apart. No live order, ticket or account; read-only",
        parameters=[],
        returns="que_es, cerradas[id, destino, simbolo, estructura, patas, abierta, cerrada, motivo_salida, resultado_usd, "
        "comisiones, liquidacion, tesis, leccion]",
    ),
    CapabilityDefinition(
        capability_id="account.pesos_plans",
        semantic_class=SemanticClass.PURE_QUERY,
        description="The user's saved plans for their pesos (Argentina, ARS): what they had, committed, reserve, surplus or "
        "shortfall, where they decided to put it, why, when to review and what really happened. Saved from the Argentina project",
        parameters=[],
        returns="[id, at, input[availableArs, asOf, commitments, reserveArs, pending, nextIncomeOn, needBy, goal], result[surplusArs, "
        "shortfallArs, ...], shares[destination, ars], reason, reviewOn, actual, reviewedAt, reviewNote] (newest first)",
    ),
    CapabilityDefinition(
        capability_id="argentina.pesos_plan",
        semantic_class=SemanticClass.COMPUTE,
        description="'I got paid, what do I do with these pesos?': reconciles in ARS what is available, committed until the "
        "next income, the extra reserve and the surplus or shortfall (amount and date), and compares local alternatives with "
        "term, published rate, date and source. Computed by GaleCore; saves nothing and moves no money. Ask the user for "
        "available, commitments and next income before calling it; never invent an amount. Does not involve SPY or Paper",
        parameters=[
            CapabilityParameter(name="availableArs", type="number", required=True, description="Pesos on hand today, already collected"),
            CapabilityParameter(name="asOf", type="string", required=True, description="yyyy-MM-dd of that balance"),
            CapabilityParameter(name="reserveArs", type="number", required=False, description="Extra reserve not to touch (0)"),
            CapabilityParameter(name="commitments", type="string", required=False,
                                description="name:amount[:yyyy-MM-dd];... e.g. Alquiler:700000:2027-01-05;Tarjeta:250000"),
            CapabilityParameter(name="pending", type="string", required=False,
                                description="Income not collected yet, same format; never counted as available"),
            CapabilityParameter(name="nextIncomeOn", type="string", required=False, description="yyyy-MM-dd of the next income"),
            CapabilityParameter(name="needBy", type="string", required=False, description="yyyy-MM-dd when the surplus is needed"),
            CapabilityParameter(name="goal", type="string", required=False, description="pesos (default) | dolares"),
            CapabilityParameter(name="recurringArs", type="number", required=False, description="Part that is the monthly salary"),
            CapabilityParameter(name="extraordinaryArs", type="number", required=False, description="Part that is bonus or one-off"),
        ],
        returns="availableArs, committedArs, reserveArs, surplusArs, shortfallArs, reserveTouchedOn, shortOn, pendingArs, "
        "days[date, name, ars, balanceArs], notes, alternatives[name, freeOn, days, ratePct, rateKind, resultArs (gross), "
        "currency, risk, source, asOf, limit]",
    ),
    CapabilityDefinition(
        capability_id="trade.spy_state",
        semantic_class=SemanticClass.PURE_QUERY,
        description="SPY as GaleCore Trade shows it: price with its session, volatility, term structure, coming events with "
        "time and source, what is out of the usual and what is missing (~100 KB: use --out)",
        parameters=[],
        returns="mode, session, generatedAt, marketPhase, spot, prices, averages, levels, metrics, term[label, dte, impliedPct], "
        "volatility, events[name, kind, date, time, days, source], situations, missing",
    ),
    CapabilityDefinition(
        capability_id="trade.layers",
        semantic_class=SemanticClass.PURE_QUERY,
        description="The layers of the SPY chart, one year of daily data each: VIX, RSP/SPY, US 2-year rate and high yield "
        "spread (bp), with last value, date, change, percentile, source and lag; past events by date. A layer that coincides "
        "with a move does not explain it",
        parameters=[],
        returns="at, layers[id, name, unit, points[t, v], last, lastDate, change5, percentile, question, source, lag, problem], "
        "pastEvents[name, kind, date, time, source], missing",
    ),
    CapabilityDefinition(
        capability_id="trade.intelligence",
        semantic_class=SemanticClass.PURE_QUERY,
        description="What changed in SPY and what supports or contradicts it, as the GaleCore Trade desk shows it: fixed "
        "calculations, no model. For 'do I do something or pass?' use the command `mesa`, which already condenses it (large: use --out)",
        parameters=[],
        returns="generatedAt, session, marketPhase, partial, quality, volatility[iv30, vix, vixMinusIv30, realized, expectedRealized], "
        "impliedMove, segments, situations[title, sessionsActive, magnitude, rarity, evidence[text, stance], antecedents, watch], ended, dismissed",
    ),
    CapabilityDefinition(
        capability_id="trade.compare",
        semantic_class=SemanticClass.COMPUTE,
        description="The five SPY structures of the GaleCore Trade desk side by side for one expiration, with costs, maximum loss "
        "and how each would have ended over past windows of the same length. It describes the past: it is not a probability nor a "
        "proven edge. Saves nothing and sends no order",
        parameters=[CapabilityParameter(name="expiration", type="string", required=False, description="yyyy-MM-dd; without it, the desk's")],
        returns="[view[structure, expiration, dte, legs, credit, maxLoss, maxGain, breakevens, costs, delta], width, riskUsd, rewardUsd, "
        "fits (within the per-trade cap), history[winShare, averageUsd, worstTenthUsd, windows, independent]]",
    ),
    CapabilityDefinition(
        capability_id="trade.chain",
        semantic_class=SemanticClass.PURE_QUERY,
        description="The SPY option chain of one expiration as the GaleCore Trade desk reads it: quotes, IV, greeks, volume and open "
        "interest by strike (large: use --out)",
        parameters=[CapabilityParameter(name="expiration", type="string", required=False, description="yyyy-MM-dd; without it, the desk's")],
        returns="spot, expiry[label, dte], expiries, rows by strike, with the time of the data",
    ),
    CapabilityDefinition(
        capability_id="trade.chain_photos",
        semantic_class=SemanticClass.PURE_QUERY,
        description="Stored photos of the SPY option chain: which sessions exist, whether taken with the market open, quality "
        "and missing sessions. A photo with the market closed is not a price",
        parameters=[],
        returns="photos[id, session, marketOpen, from, to, contracts, expirations, quotedPct, oiDate, problem], gaps",
    ),
    CapabilityDefinition(
        capability_id="trade.radar",
        semantic_class=SemanticClass.COMPUTE,
        description="What changed in SPY worth a look, as the GaleCore Trade radar shows it: each finding with what confirms it, what "
        "contradicts it, until when it holds and the search it opens. One per source variable; it may come empty. Not an entry signal",
        parameters=[],
        returns="session, spot, quality, summary, today[movePct, usualPct, kind, text], findings[title, changed, value, baseline, confirms, "
        "contradicts, sameOrigin, validUntil, study, lead[question, search]], leftOut, missing",
    ),
    CapabilityDefinition(
        capability_id="trade.reading",
        semantic_class=SemanticClass.COMPUTE,
        description="What the market around SPY is telling, over one and five sessions: rates, growth and credit, few companies or hedging, each with "
        "what supports it, what contradicts it, what would tell them apart and the next event that tests it. Not a forecast nor a proven cause",
        parameters=[CapabilityParameter(name="exitOn", type="string", required=False, description="Planned exit, yyyy-MM-dd: only events until that day count")],
        returns="session, quality, headline, detail, leading, week and last[spy, legs, explanations[title, status, why, for, against]], decider, event, "
        "chain, assumptions, missing",
    ),
    CapabilityDefinition(
        capability_id="trade.implied",
        semantic_class=SemanticClass.COMPUTE,
        description="What SPY option prices discount for one expiration: forward, expected move, risk-neutral chance below each price and the "
        "stretch between two expirations. Use these figures, never redo them: risk-neutral is not a real probability",
        parameters=[
            CapabilityParameter(name="expiration", type="string", required=False, description="yyyy-MM-dd; without it, the desk's"),
            CapabilityParameter(name="previous", type="string", required=False, description="Earlier expiration, for the stretch between both"),
            CapabilityParameter(name="target", type="string", required=False, description="Date before the expiration when the trade would be closed"),
            CapabilityParameter(name="cuts", type="string", required=False, description="Prices separated by commas, up to 12, e.g. 640,700"),
        ],
        returns="implied[expiration, asOf, spot, days, quality, reasons, forward, dispersion, below, ranges, quantiles], period, atTarget",
    ),
    CapabilityDefinition(
        capability_id="trade.paper_review",
        semantic_class=SemanticClass.COMPUTE,
        description="Review of a Paper (simulated) position with the figures of the screen: chosen, limit, planned and executed dates; what "
        "changed since entry; what remains to win or lose; state of the thesis; alternatives (hold, close, reduce, move a leg, roll); result by "
        "cause; and, if closed, plan against facts. Prepares no order",
        parameters=[
            CapabilityParameter(name="id", type="string", required=False, description="Position id (account.paper_closed gives the closed ones); without it, the open one"),
            CapabilityParameter(name="move", type="string", required=False, description="Try moving a leg, as leg:strike with the first leg 0, e.g. 0:695"),
            CapabilityParameter(name="roll", type="string", required=False, description="Try rolling to this later expiration, yyyy-MM-dd"),
        ],
        returns="review[dates, events, changes, risk, thesis, entryQuality, nowQuality], outcomes[target, stop, closeNowNetUsd, dates, gaps], "
        "attribution[state, netUsd, parts, unattributedUsd, cannotConclude], alternatives[], closing[plan, process, result, benchmark], notes; "
        "or sin_posicion",
    ),
    CapabilityDefinition(
        capability_id="trade.paper_stress",
        semantic_class=SemanticClass.COMPUTE,
        description="What the open Paper (simulated) position would change, alone and with what you want to add, if SPY falls, volatility "
        "rises or both. Real accounts are not in it. Saves nothing",
        parameters=[CapabilityParameter(name="structures", type="string", required=False, description="What to add, as name: legs separated by | , "
                                        "e.g. \"A: SELL PUT 650 2027-02-05; BUY PUT 645 2027-02-05\"")],
        returns="stress[quality, spot, included[maxLoss, greeks, stressLossUsd], excluded, shocks, rows[openUsd, newUsd, totalUsd], repeated, reads, missing], notes",
    ),
    CapabilityDefinition(
        capability_id="trade.scenarios",
        semantic_class=SemanticClass.COMPUTE,
        description="4 to 6 paths of SPY until the exit, the same for every structure, with the net result and the first thing that would make "
        "you exit; also continue against close. Up to four structures of any kind. A calculation on an assumed path, not a forecast (~40 KB: use --out)",
        parameters=[
            CapabilityParameter(name="structures", type="string", required=False, description="As name: legs separated by | , e.g. \"A: SELL PUT 650 2027-02-05; BUY PUT 645 2027-02-05 | B: BUY CALL 700 2027-02-05\""),
            CapabilityParameter(name="includeOpen", type="boolean", required=False, description="true adds the open Paper position"),
            CapabilityParameter(name="exitOn", type="string", required=False, description="Planned exit of the structures, yyyy-MM-dd"),
            CapabilityParameter(name="targetPct", type="number", required=False, description="Target, % of what was charged or paid"),
            CapabilityParameter(name="stopPct", type="number", required=False, description="Stop, % of what was charged or paid"),
            CapabilityParameter(name="exitDte", type="number", required=False, description="Exit with these days left; a choice of the trader, not a rule of the product"),
            CapabilityParameter(name="termPct", type="number", required=False, description="Exit when this % of the term has passed"),
            CapabilityParameter(name="own", type="string", required=False, description="One path of the trader's own, as \"name: 2027-01-08 -4; 2027-01-20 0\" (% from today's price)"),
            CapabilityParameter(name="nextDecisionOn", type="string", required=False, description="yyyy-MM-dd: until when to look in continue against close"),
        ],
        returns="scenarios[quality, spot, cases[operable, target, stop, closeNowNetUsd, belief, premium, hold, missing], stories[name, why, basis, path, "
        "results[exit, reads]], dropped, periods, assumptions, missing], notes",
    ),
    CapabilityDefinition(
        capability_id="trade.search",
        semantic_class=SemanticClass.COMPUTE,
        description="Which SPY option structures exist today for an intention, with waiting and passing among them: size, net cost, maximum loss "
        "and the result in the same cases. Says why the rest was discarded. Recommends nothing and prepares no order (~50 KB: use --out)",
        parameters=[
            CapabilityParameter(name="intent", type="string", required=False, description="alcista, bajista, rango, movimiento, volatilidad_sube, volatilidad_baja, valor_relativo or cobertura; without it, all"),
            CapabilityParameter(name="exitOn", type="string", required=False, description="Planned exit, yyyy-MM-dd"),
            CapabilityParameter(name="targetPct", type="number", required=False, description="Target, % of what was charged or paid"),
            CapabilityParameter(name="stopPct", type="number", required=False, description="Stop, % of what was charged or paid"),
            CapabilityParameter(name="exitDte", type="number", required=False, description="Exit with these days left; a choice of the trader, not a rule of the product"),
            CapabilityParameter(name="termPct", type="number", required=False, description="Exit when this % of the term has passed"),
            CapabilityParameter(name="movePct", type="number", required=False, description="Move to compare with; without it, the one the chain discounts"),
            CapabilityParameter(name="maxLossUsd", type="number", required=False, description="How much to risk: it only lowers the limits in force"),
            CapabilityParameter(name="minPopPct", type="number", required=False, description="Minimum estimated probability of profit at expiration, 0–100 percent"),
            CapabilityParameter(name="maxContracts", type="number", required=False, description="1 to 50; default 10"),
            CapabilityParameter(name="expirations", type="string", required=False, description="Up to 4, separated by commas, yyyy-MM-dd"),
            CapabilityParameter(name="avoidEvents", type="boolean", required=False, description="true discards what crosses a dated event"),
            CapabilityParameter(name="legs", type="string", required=False, description="An own structure for one contract, e.g. \"SELL PUT 650 2027-02-05; BUY PUT 645 2027-02-05\""),
        ],
        returns="quality, dataAt, spot, summary, compareOn, cases, criteria, alternatives[structure, contracts, legs, cashUsd, maxGainUsd, roundTripUsd, "
        "risk, size[operable, operableWhy], dates, events, cases, variants], proposal, wait, pass, discards, missing",
    ),
    CapabilityDefinition(
        capability_id="macro.catalog",
        semantic_class=SemanticClass.PURE_QUERY,
        description="What the Macro board covers: each series' definition, family, region, unit, source and frequency",
        parameters=[],
        returns="schemaVersion, methodologyVersion, seriesDefinitions[id, name, family, region, unit, source, frequency]",
    ),
]
