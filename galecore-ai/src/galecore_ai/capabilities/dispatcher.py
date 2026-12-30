"""CapabilityDispatcher — invokes GaleCore capabilities via REST.

Maps capability_id to GaleCore REST endpoints and returns structured results.
Phase 3: read-only (PURE_QUERY and COMPUTE only).

Endpoint mapping (from GaleCore controllers):
  market_data.quote         → GET /Data/Tastytrade/MarketData/Quote?symbol={symbol}  (GaleCore requires Symbol; 400 with symbols, 06/10)
  compute.gamma_exposure    → GET /App.Analytics/GammaExposure?symbol={symbol}[&MaxDTE={n}][&TargetDte={n}]
  compute.iv_rank           → GET /App.Analytics/IVRank?symbol={symbol}
  compute.implied_volatility → GET /App.Analytics/ImpliedVolatility?symbol={symbol}
  market_data.option_chains → GET /Data/Tastytrade/OptionChains?symbol={symbol}
  market_data.trade         → GET /Data/Tastytrade/MarketData/Trade?symbol={symbol}
  compute.put_skew          → GET /App.Analytics/PutSkew?symbol={symbol}
  market_data.volatility_metrics → GET /Data/Tastytrade/Market-metrics/VolatilityData?symbols={symbol}
  market_data.earnings_history → GET /Data/Tastytrade/Market-metrics/EarningsHistory?symbol={symbol}
  market_data.candles       → GET /Data/Tastytrade/MarketData/Candle?symbol={symbol}&interval=..&fromTime=..
  market_data.option_greeks → GET /Data/Tastytrade/MarketData/Greeks?symbol={OCC option symbol}
"""

from __future__ import annotations

import logging
import re
import time
from collections.abc import Callable
from datetime import datetime, timedelta
from typing import Any
from zoneinfo import ZoneInfo

import httpx

from galecore_ai.capabilities import paper_closed, trade_calc
from galecore_ai.capabilities.registry import (
    CapabilityNotAllowedError,
    CapabilityNotFoundError,
    CapabilityRegistry,
)

logger = logging.getLogger(__name__)


class DispatchError(Exception):
    """Error during capability dispatch."""

    def __init__(self, message: str, *, capability_id: str, status_code: int | None = None):
        super().__init__(message)
        self.capability_id = capability_id
        self.status_code = status_code


class CapabilityResult:
    """Result of a capability invocation."""

    __slots__ = ("capability_id", "data", "error", "latency_ms")

    def __init__(
        self,
        capability_id: str,
        *,
        data: dict | list | None = None,
        latency_ms: int = 0,
        error: str | None = None,
    ):
        self.capability_id = capability_id
        self.data = data
        self.latency_ms = latency_ms
        self.error = error

    @property
    def ok(self) -> bool:
        return self.error is None and self.data is not None


# ── Endpoint routing ──────────────────────────────────────────────

_ROUTE_TABLE: dict[str, dict[str, Any]] = {
    "market_data.quote": {
        "method": "GET",
        "path": "/Data/Tastytrade/MarketData/Quote",
        "param_key": "symbol",
        "source_param": "symbol",
    },
    "market_data.option_chains": {
        "method": "GET",
        "path": "/Data/Tastytrade/OptionChains",
        "param_key": "symbol",
        "source_param": "symbol",
    },
    "compute.gamma_exposure": {
        "method": "GET",
        "path": "/App.Analytics/GammaExposure",
        "param_key": "symbol",
        "source_param": "symbol",
    },
    "compute.gex_analysis": {
        "method": "GET",
        "path": "/App/Gex/Analysis",
        "param_key": "symbol",
        "source_param": "symbol",
    },
    "compute.iv_rank": {
        "method": "GET",
        "path": "/App.Analytics/IVRank",
        "param_key": "symbol",
        "source_param": "symbol",
    },
    "compute.implied_volatility": {
        "method": "GET",
        "path": "/App.Analytics/ImpliedVolatility",
        "param_key": "symbol",
        "source_param": "symbol",
    },
    "compute.put_skew": {
        "method": "GET",
        "path": "/App.Analytics/PutSkew",
        "param_key": "symbol",
        "source_param": "symbol",
    },
    "market_data.trade": {
        "method": "GET",
        "path": "/Data/Tastytrade/MarketData/Trade",
        "param_key": "symbol",
        "source_param": "symbol",
    },
    "market_data.volatility_metrics": {
        "method": "GET",
        "path": "/Data/Tastytrade/Market-metrics/VolatilityData",
        "param_key": "symbols",
        "source_param": "symbol",
    },
    "market_data.earnings_history": {
        "method": "GET",
        "path": "/Data/Tastytrade/Market-metrics/EarningsHistory",
        "param_key": "symbol",
        "source_param": "symbol",
    },
    "market_data.candles": {
        "method": "GET",
        "path": "/Data/Tastytrade/MarketData/Candle",
        "param_key": "symbol",
        "source_param": "symbol",
    },
    "calendar.macro_releases": {"method": "GET", "path": "/Data/Fred/ReleaseDates", "param_key": "", "source_param": "",
                                "default_window_days": 60},
    "calendar.fomc_meetings": {"method": "GET", "path": "/Data/Fed/FomcMeetings", "param_key": "", "source_param": ""},
    # WS-0014: fuentes públicas servidas por GaleCore (Data.Sources).
    "history.index_daily": {"method": "GET", "path": "/Data/Cboe/IndexHistory", "param_key": "", "source_param": ""},
    "rates.treasury_curve": {"method": "GET", "path": "/Data/Treasury/YieldCurve", "param_key": "", "source_param": ""},
    "calendar.treasury_auctions": {"method": "GET", "path": "/Data/Treasury/Auctions/Upcoming", "param_key": "", "source_param": ""},
    "macro.fred_series": {"method": "GET", "path": "/Data/Fred/Series", "param_key": "", "source_param": ""},
    "macro.bls_series": {"method": "GET", "path": "/Data/Bls/Series", "param_key": "", "source_param": ""},
    # WS-0077: Argentina (BL-036).
    "argentina.dolares": {"method": "GET", "path": "/Data/Argentina/Dolares", "param_key": "", "source_param": ""},
    "argentina.series": {"method": "GET", "path": "/Data/Argentina/Series", "param_key": "", "source_param": ""},
    "argentina.bcra_variables": {"method": "GET", "path": "/Data/Bcra/Variables", "param_key": "", "source_param": ""},
    "argentina.bcra_series": {"method": "GET", "path": "/Data/Bcra/Series", "param_key": "", "source_param": ""},
    "argentina.bcra_cambiarias": {"method": "GET", "path": "/Data/Bcra/Cambiarias", "param_key": "", "source_param": ""},
    "argentina.indec_series": {"method": "GET", "path": "/Data/Indec/Series", "param_key": "", "source_param": ""},
    "argentina.byma_panel": {"method": "GET", "path": "/Data/Byma/Panel", "param_key": "", "source_param": ""},
    "argentina.a3_cotizaciones": {"method": "GET", "path": "/Data/A3/Cotizaciones", "param_key": "", "source_param": ""},
    "argentina.a3_futuros": {"method": "GET", "path": "/Data/A3/Futuros", "param_key": "", "source_param": ""},
    "argentina.a3_indices": {"method": "GET", "path": "/Data/A3/Indices", "param_key": "", "source_param": ""},
    "news.by_ticker": {"method": "GET", "path": "/Data/News", "param_key": "", "source_param": ""},
    "filings.sec_company": {"method": "GET", "path": "/Data/Sec/Company", "param_key": "", "source_param": ""},
    "filings.sec_filings": {"method": "GET", "path": "/Data/Sec/Filings", "param_key": "", "source_param": ""},
    "filings.sec_facts": {"method": "GET", "path": "/Data/Sec/Facts", "param_key": "", "source_param": ""},
    "filings.sec_document": {"method": "GET", "path": "/Data/Sec/Document", "param_key": "", "source_param": ""},
    # WS-0037: cuenta real (sólo lectura) y Macro.
    "account.overview": {"method": "GET", "path": "/App/GaleCore/Account/Overview", "param_key": "", "source_param": ""},
    "account.balances": {"method": "GET", "path": "/Data/Tastytrade/Account/Balances", "param_key": "", "source_param": ""},
    "account.positions": {"method": "GET", "path": "/Data/Tastytrade/Account/Positions", "param_key": "", "source_param": ""},
    "account.spreads": {"method": "GET", "path": "/Data/Tastytrade/Account/Spreads", "param_key": "", "source_param": ""},
    # WS-0108: todos los brokers del usuario; va con su sesión como todo account.* (BF-0026).
    "account.portfolio": {"method": "GET", "path": "/Data/Portfolio/Consolidated", "param_key": "", "source_param": ""},
    # WS-0120: fotos diarias de la cartera (cierre de NY) y exposición en vivo; también con la sesión del usuario (account.*).
    # Los parámetros opcionales (from, to, days, underlying) pasan tal cual a la consulta.
    "account.portfolio_changes": {"method": "GET", "path": "/Data/Portfolio/Changes", "param_key": "", "source_param": ""},
    "account.idle_cash": {"method": "GET", "path": "/Data/Portfolio/IdleCash", "param_key": "", "source_param": ""},
    "account.portfolio_history": {"method": "GET", "path": "/Data/Portfolio/History", "param_key": "", "source_param": ""},
    "account.exposure": {"method": "GET", "path": "/Data/Portfolio/Exposure", "param_key": "", "source_param": ""},
    # WS-0130 tramo B: operaciones reales y rendimiento por período (period y broker pasan tal cual).
    "account.activity": {"method": "GET", "path": "/Data/Portfolio/Activity", "param_key": "", "source_param": ""},
    # WS-0157: lo que la persona decidió en Trade y sus planes de pesos. Se leen con su sesión; escribirlos es de la pantalla.
    "account.trade_desk": {"method": "GET", "path": "/App/Trade/Desk", "param_key": "", "source_param": "", "timeout": 60},
    "account.trade_decisions": {"method": "GET", "path": "/App/Trade/Desk/History", "param_key": "", "source_param": "", "timeout": 120},
    "account.pesos_plans": {"method": "GET", "path": "/App/Ars/Plans", "param_key": "", "source_param": ""},
    # WS-0157: cerradas y lección, y nada más de esa respuesta (`project`); sin parámetros. Las rutas de órdenes siguen excluidas.
    "account.paper_closed": {"method": "GET", "path": "/App/Trade/Paper", "param_key": "", "source_param": "", "timeout": 60,
                             "no_params": True, "project": paper_closed.project},
    "macro.board": {"method": "GET", "path": "/App/Macro/Board", "param_key": "", "source_param": ""},
    "macro.catalog": {"method": "GET", "path": "/App/Macro/Catalog", "param_key": "", "source_param": ""},
    "argentina.board": {"method": "GET", "path": "/App/Macro/Argentina", "param_key": "", "source_param": ""},
    # WS-0157: POST porque lleva una lista; calcula y no guarda. `items`: "nombre:importe[:fecha];..." pasa a lista.
    "argentina.pesos_plan": {"method": "POST", "path": "/App/Ars/Calculate", "param_key": "", "source_param": "",
                             "items": ["commitments", "pending"], "timeout": 60},
    # La primera lectura del día junta un año de velas y puede pasar el minuto si un proveedor no responde.
    "trade.spy_state": {"method": "GET", "path": "/App/Trade/State", "param_key": "", "source_param": "", "timeout": 120},
    "trade.layers": {"method": "GET", "path": "/App/Trade/Layers", "param_key": "", "source_param": "", "timeout": 120},
    "trade.intelligence": {"method": "GET", "path": "/App/Trade/Intelligence", "param_key": "", "source_param": "", "timeout": 120},
    "trade.compare": {"method": "GET", "path": "/App/Trade/Compare", "param_key": "", "source_param": "", "timeout": 120},
    "trade.chain": {"method": "GET", "path": "/App/Trade/Chain", "param_key": "", "source_param": "", "timeout": 120},
    "trade.chain_photos": {"method": "GET", "path": "/App/Trade/Photos", "param_key": "", "source_param": ""},
    # WS-0157: las mismas cuentas que ve el trader. Las tres que van por POST llevan una estructura: calculan y no guardan, y son las
    # únicas de Trade permitidas (`test_trade_calc.py` revisa el controlador). `user`: leen el libro Paper o su mandato, van con su sesión.
    "trade.radar": {"method": "GET", "path": "/App/Trade/Radar", "param_key": "", "source_param": "", "timeout": 120, "no_params": True,
                    "project": trade_calc.radar},
    "trade.reading": {"method": "GET", "path": "/App/Trade/Reading", "param_key": "", "source_param": "", "timeout": 120,
                      "check": trade_calc.reading_query, "project": trade_calc.reading},
    "trade.implied": {"method": "GET", "path": "/App/Trade/Implied", "param_key": "", "source_param": "", "timeout": 120,
                      "check": trade_calc.implied_query, "project": trade_calc.implied},
    "trade.paper_review": {"method": "GET", "path": "/App/Trade/Position/Review", "param_key": "", "source_param": "", "timeout": 120,
                           "user": True, "check": trade_calc.review_query, "project": trade_calc.review},
    "trade.paper_stress": {"method": "POST", "path": "/App/Trade/Stress", "param_key": "", "source_param": "", "timeout": 120,
                           "user": True, "body": trade_calc.stress_body, "project": trade_calc.stress},
    "trade.scenarios": {"method": "POST", "path": "/App/Trade/Scenarios", "param_key": "", "source_param": "", "timeout": 120,
                        "user": True, "body": trade_calc.scenarios_body, "project": trade_calc.scenarios},
    "trade.search": {"method": "POST", "path": "/App/Trade/Search", "param_key": "", "source_param": "", "timeout": 120,
                     "user": True, "body": trade_calc.search_body, "project": trade_calc.search},
    "market_data.option_greeks": {
        "method": "GET",
        "path": "/Data/Tastytrade/MarketData/Greeks",
        "param_key": "symbol",
        "source_param": "symbol",
    },
}


def build_query_params(route: dict, parameters: dict) -> dict:
    """Map capability parameters to query parameters for the REST call."""
    params: dict = {}
    source = route.get("source_param", "symbol")
    target = route.get("param_key", "symbol")

    if source and source in parameters:
        params[target] = parameters[source]

    # Pass through additional params (e.g. MaxDTE/TargetDte for gamma_exposure)
    for k, v in parameters.items():
        if k != source and v is not None:
            params[k] = v

    # Without a range GaleCore answers 500; a calendar asked "from now" gets the next N days (H5/H7: the call came bare).
    days = route.get("default_window_days")
    if days and not {k.lower() for k in params} & {"from", "to"}:
        today = datetime.now(ZoneInfo("America/New_York")).date()
        params["From"], params["To"] = today.isoformat(), (today + timedelta(days=days)).isoformat()
        # Only the market-moving releases (NFP, CPI, PPI, GDP, income/spending, retail): the full list takes ~40 s.
        params.setdefault("ReleaseIds", "50,10,46,53,54,9")

    return params


def _ars(key: str, value: object) -> float:
    """An amount in pesos. "700.000" means seven hundred thousand in Argentina: rejected, never read as 700."""
    if isinstance(value, str) and not re.fullmatch(r"\d+(\.\d{1,2})?", value.strip()):
        raise ValueError(f"{key}: amount {value!r} is ambiguous; use digits only, like 700000 or 700000.50")
    return float(value)


def build_json_body(route: dict, parameters: dict) -> dict:
    """Parameters as the JSON body of a POST capability; ``name:amount[:date];...`` becomes a list of items."""
    if "body" in route:
        return route["body"](parameters)
    body = {"source": "chat", "reserveArs": 0, "goal": "pesos", **{k: v for k, v in parameters.items() if v is not None}}
    for key in route.get("items", []):
        rows = [r.split(":") for r in str(body.get(key) or "").split(";") if r.strip()]
        if any(len(r) not in (2, 3) for r in rows):
            raise ValueError(f"{key}: use name:amount[:yyyy-MM-dd];...")
        body[key] = [{"name": r[0].strip(), "ars": _ars(key, r[1]), "date": r[2].strip() if len(r) == 3 else None} for r in rows]
    return {k: _ars(k, v) if k.endswith("Ars") else v for k, v in body.items()}


class CapabilityDispatcher:
    """Dispatches capability invocations to GaleCore REST endpoints.

    Args:
        base_url: GaleCore API base URL (e.g. "http://localhost:5000")
        registry: CapabilityRegistry for validation
        api_key: Optional API key for GaleCore authentication
        timeout: HTTP timeout in seconds
        user_auth: returns the user's ``Authorization`` header; the real account (``account.*``) is only asked with it
    """

    def __init__(
        self,
        *,
        base_url: str,
        registry: CapabilityRegistry,
        api_key: str | None = None,
        timeout: float = 15.0,
        user_auth: Callable[[], str] | None = None,
    ) -> None:
        self._base_url = base_url.rstrip("/")
        self._registry = registry
        self._api_key = api_key
        self._timeout = timeout
        self._user_auth = user_auth

    async def invoke(
        self,
        capability_id: str,
        parameters: dict[str, Any],
        *,
        agent_allowed: list[str] | None = None,
    ) -> CapabilityResult:
        """Invoke a GaleCore capability via REST.

        Args:
            capability_id: The capability to invoke (e.g. "market_data.quote")
            parameters: Capability parameters (e.g. {"symbol": "SPY"})
            agent_allowed: Optional agent-level allowlist for validation
        """
        t0 = time.monotonic()

        # Validate access
        try:
            self._registry.validate_access(capability_id, agent_allowed=agent_allowed)
        except (CapabilityNotFoundError, CapabilityNotAllowedError) as exc:
            return CapabilityResult(
                capability_id,
                error=str(exc),
                latency_ms=int((time.monotonic() - t0) * 1000),
            )

        # Resolve route
        route = _ROUTE_TABLE.get(capability_id)
        if route is None:
            return CapabilityResult(
                capability_id,
                error=f"No route configured for capability: {capability_id}",
                latency_ms=int((time.monotonic() - t0) * 1000),
            )

        # Build request
        url = f"{self._base_url}{route['path']}"
        query_params = {} if route.get("no_params") else self._build_query_params(route, parameters)
        headers = self._build_headers()
        if capability_id.startswith("account.") or route.get("user"):
            # BF-0026: without the user GaleCore answers with its system account, which is another trader's.
            try:
                if self._user_auth is None:
                    raise ValueError("no user session")
                headers["Authorization"] = self._user_auth()
            except Exception as exc:  # noqa: BLE001 - any failure means: no user, so no account
                return CapabilityResult(
                    capability_id,
                    error=f"This read needs the user's GaleCore login and there is none ({exc}); not answered",
                    latency_ms=int((time.monotonic() - t0) * 1000),
                )

        # Execute
        try:
            if "check" in route:
                query_params = route["check"](parameters)
            async with httpx.AsyncClient(timeout=max(self._timeout, route.get("timeout", 0))) as client:
                if route["method"] == "POST":
                    response = await client.post(url, json=build_json_body(route, parameters), headers=headers)
                else:
                    response = await client.get(url, params=query_params, headers=headers)

            elapsed = int((time.monotonic() - t0) * 1000)

            if response.status_code == 404 and "trade_no_position" in response.text:
                # «No hay una posición abierta» es una respuesta, no una falla de la API.
                return CapabilityResult(capability_id, data={"sin_posicion": True, "detalle": response.json().get("error")}, latency_ms=elapsed)
            if response.status_code != 200:
                return CapabilityResult(
                    capability_id,
                    error=f"HTTP {response.status_code}: {response.text[:500]}",
                    latency_ms=elapsed,
                )

            data = response.json()
            if "project" in route:
                data = route["project"](data)
            return CapabilityResult(capability_id, data=data, latency_ms=elapsed)

        except httpx.TimeoutException:
            return CapabilityResult(
                capability_id,
                error=f"Timeout after {max(self._timeout, route.get('timeout', 0))}s calling {capability_id}",
                latency_ms=int((time.monotonic() - t0) * 1000),
            )
        except httpx.HTTPError as exc:
            return CapabilityResult(
                capability_id,
                error=f"HTTP error calling {capability_id}: {exc}",
                latency_ms=int((time.monotonic() - t0) * 1000),
            )
        except (ValueError, KeyError, TypeError) as exc:
            return CapabilityResult(
                capability_id,
                error=str(exc) if str(exc).startswith("VALIDATION") else f"Unexpected error calling {capability_id}: {exc}",
                latency_ms=int((time.monotonic() - t0) * 1000),
            )

    def _build_query_params(self, route: dict, parameters: dict) -> dict:
        """Map capability parameters to query parameters for the REST call."""
        return build_query_params(route, parameters)

    def _build_headers(self) -> dict:
        headers: dict = {"Accept": "application/json"}
        if self._api_key:
            headers["X-Api-Key"] = self._api_key
        return headers
