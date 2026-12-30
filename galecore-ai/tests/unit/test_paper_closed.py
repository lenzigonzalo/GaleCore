"""WS-0157: el Chat lee las operaciones Paper cerradas y su lección, y nada más: ni orden viva, ni ticket, ni ruta que escriba."""

from __future__ import annotations

import json

import httpx
import pytest

from galecore_ai.capabilities.contracts import KNOWN_CAPABILITIES
from galecore_ai.capabilities.dispatcher import _ROUTE_TABLE, CapabilityDispatcher
from galecore_ai.capabilities.registry import CapabilityRegistry

CAPABILITY = "account.paper_closed"

# Sintético, con la forma de `GET /App/Trade/Paper`.
VIEW = {
    "book": {
        "seq": 9, "enabled": True, "broker": "ibkr-paper",
        "open": {"position": {"positionId": "p-open"}, "orderRef": "ref-open"},
        "pending": {"ref": "ref-pending", "kind": "close"},
        "ticket": {"id": "ticket-secreto"},
        "closed": [
            {"position": {"positionId": "p1", "symbol": "SPY", "structure": "iron_condor", "status": "CLOSED",
                          "legs": [{"side": "sell", "type": "put", "strike": 560, "expiration": "2027-01-29", "occSymbol": "X"}],
                          "entryCredit": 1.5, "maxRisk": 350.0, "entryAt": "2026-12-01T15:00:00Z", "exitDebit": 0.7,
                          "exitAt": "2026-12-10T15:00:00Z", "exitReason": "TAKE_PROFIT", "realizedPnl": 78.4},
             "thesis": {"author": "trader", "summary": "rango", "for": ["a"], "against": ["b"], "invalidIf": "rompe 560", "thesisId": "t1"},
             "broker": "ibkr-paper", "orderRef": "ref-cerrada", "entry": {"ref": "ref-cerrada", "fills": [{"execId": "e1"}]},
             "costs": {"totalUsd": 2.6, "final": True}, "lesson": "Salir antes del CPI."},
            {"position": {"positionId": "p2", "symbol": "SPY", "structure": "put_credit_spread", "realizedPnl": None},
             "thesis": {"summary": "sin precio"}, "broker": "simulado", "lesson": None,
             "settlement": {"state": "pendiente_de_broker", "detail": "falta el resultado de TWS"}},
        ],
    },
    "brokers": [{"id": "ibkr-paper", "detail": "cuenta XYZ"}],
    "account": {"ok": True}, "ticketState": {"id": "ticket-secreto"},
}


def _dispatcher(user_auth=lambda: "Bearer tok") -> CapabilityDispatcher:
    registry = CapabilityRegistry()
    registry.register_many(KNOWN_CAPABILITIES)
    return CapabilityDispatcher(base_url="http://localhost:5000", registry=registry, user_auth=user_auth)


@pytest.fixture
def calls(monkeypatch):
    seen: list[tuple] = []

    async def get(self, url, params=None, headers=None):
        seen.append(("GET", url, params))
        return httpx.Response(200, json=VIEW, request=httpx.Request("GET", url))

    async def post(self, url, **kwargs):
        seen.append(("POST", url, kwargs))
        return httpx.Response(200, json={}, request=httpx.Request("POST", url))

    monkeypatch.setattr(httpx.AsyncClient, "get", get)
    monkeypatch.setattr(httpx.AsyncClient, "post", post)
    return seen


@pytest.mark.asyncio
async def test_the_closed_operations_and_their_lesson_are_read(calls):
    result = await _dispatcher().invoke(CAPABILITY, {})
    assert result.ok, result.error
    first, second = result.data["cerradas"]
    assert first["id"] == "p1" and first["leccion"] == "Salir antes del CPI." and first["resultado_usd"] == 78.4
    assert first["tesis"]["invalida_si"] == "rompe 560" and first["patas"][0]["strike"] == 560
    assert second["resultado_usd"] is None and second["leccion"] is None   # sin dato es null, nunca 0
    assert second["liquidacion"]["estado"] == "pendiente_de_broker"
    assert "simulado" in result.data["que_es"]


@pytest.mark.asyncio
async def test_nothing_about_live_orders_reaches_the_model(calls):
    result = await _dispatcher().invoke(CAPABILITY, {"ticket": "x", "path": "Paper/Run"})
    text = json.dumps(result.data)
    for secret in ("ticket-secreto", "ref-open", "ref-pending", "ref-cerrada", "p-open", "execId", "XYZ"):
        assert secret not in text
    assert calls == [("GET", "http://localhost:5000/App/Trade/Paper", {})]   # los parámetros no viajan


@pytest.mark.asyncio
async def test_it_needs_the_user_session(calls):
    result = await _dispatcher(user_auth=None).invoke(CAPABILITY, {})
    assert not result.ok and calls == []


@pytest.mark.asyncio
async def test_a_response_without_a_book_is_an_error_not_an_empty_history(monkeypatch):
    async def get(self, url, params=None, headers=None):
        return httpx.Response(200, json={"otra": 1}, request=httpx.Request("GET", url))

    monkeypatch.setattr(httpx.AsyncClient, "get", get)
    result = await _dispatcher().invoke(CAPABILITY, {})
    assert not result.ok and result.data is None


def test_no_capability_can_write_in_trade():
    trade = {k: r for k, r in _ROUTE_TABLE.items() if r["path"].startswith("/App/Trade")}
    # Las tres que calculan van por POST porque llevan una estructura; `test_trade_calc.py` revisa que su código no escriba.
    calculates = {k for k, r in trade.items() if r["method"] != "GET"}
    assert calculates == {"trade.search", "trade.scenarios", "trade.paper_stress"}
    assert trade and all("{" not in r["path"] for r in trade.values()), trade
    assert [r["path"] for r in trade.values() if r["path"].startswith("/App/Trade/Paper")] == ["/App/Trade/Paper"]


def test_a_book_of_someone_else_is_not_an_empty_history():
    text = "Todavía no conectaste tu cuenta Paper."
    data = _ROUTE_TABLE[CAPABILITY]["project"]({"book": {"closed": []}, "access": {"mine": False, "text": text}})
    assert data["sin_cuenta"] == text and data["cerradas"] == []
    assert "sin_cuenta" not in _ROUTE_TABLE[CAPABILITY]["project"](VIEW | {"access": {"mine": True, "text": None}})
