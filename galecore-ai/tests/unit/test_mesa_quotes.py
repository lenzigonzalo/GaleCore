"""WS-0157: el Chat ve el medio y la horquilla además del precio ejecutable, con hora y calidad. Sin dato es null."""

from __future__ import annotations

import asyncio
import copy
from types import SimpleNamespace

from galecore_ai.application import mesa

LEGS = [{"side": "SELL", "type": "PUT", "strike": 702.0, "bid": 3.10, "ask": 3.14},
        {"side": "BUY", "type": "PUT", "strike": 697.0, "bid": 2.70, "ask": 2.76}]
COMPARE = [{"view": {"structure": "put_credit_spread", "expiration": "2027-02-05", "credit": 0.34, "midCredit": 0.39,
                     "legs": LEGS}, "riskUsd": 468.6}]
CHAIN = {"asOf": "2026-12-28T17:38:31Z", "notes": ["Cotizan 90 de 100 opciones de este vencimiento."], "rows": [
    {"strike": 702.0, "type": "P", "bid": 3.10, "ask": 3.14, "quotedAt": "2026-12-28T17:38:20Z"},
    {"strike": 697.0, "type": "P", "bid": 2.70, "ask": 2.76, "quotedAt": "2026-12-28T17:37:05Z"},
    {"strike": 702.0, "type": "C", "bid": 40.0, "ask": 41.0, "quotedAt": "2026-12-28T17:00:00Z"},
]}


def run(compare=COMPARE, chain=CHAIN, chain_fails=False):
    seen = []

    async def invoke(capability, params):
        seen.append((capability, params))
        data = {"trade.compare": compare, "trade.chain": chain}.get(capability, {"x": 1})
        ok = not (chain_fails and capability == "trade.chain")
        return SimpleNamespace(ok=ok, data=data if ok else None, error=None if ok else "HTTP 502")

    out = asyncio.run(mesa.read(invoke))
    return out["estructuras"][0], seen


def test_mid_spread_executable_time_and_quality():
    row, seen = run()
    assert (row["cobra_usd_por_accion"], row["medio_usd_por_accion"], row["horquilla_usd_por_accion"]) == (0.34, 0.39, 0.10)
    assert row["puntas"] == [{"pata": "SELL PUT 702", "bid": 3.10, "ask": 3.14}, {"pata": "BUY PUT 697", "bid": 2.70, "ask": 2.76}]
    assert row["cotizacion"] == {"hora": "2026-12-28T17:37:05Z", "calidad": "con_hora", "leida": "2026-12-28T17:38:31Z",
                                 "nota": "Cotizan 90 de 100 opciones de este vencimiento."}  # la pata más vieja
    assert ("trade.chain", {"expiration": "2027-02-05"}) in seen


def test_a_missing_quote_is_null_never_zero():
    compare = copy.deepcopy(COMPARE)
    compare[0]["view"]["legs"][1].pop("bid")
    row, _ = run(compare=compare)
    assert row["medio_usd_por_accion"] is None and row["horquilla_usd_por_accion"] is None and row["puntas"][1]["bid"] is None


def test_without_the_provider_time_it_is_said():
    chain = copy.deepcopy(CHAIN)
    chain["rows"][1].pop("quotedAt")
    row, _ = run(chain=chain)
    assert row["cotizacion"]["hora"] is None and row["cotizacion"]["calidad"] == "sin_hora"


def test_another_reading_does_not_lend_its_time():
    chain = copy.deepcopy(CHAIN)
    chain["rows"][0]["bid"] = 3.00
    row, _ = run(chain=chain)
    assert row["cotizacion"] == {"hora": None, "calidad": "otra_lectura", "leida": None, "nota": None}


def test_a_failed_chain_keeps_the_prices_and_says_the_time_is_unknown():
    row, _ = run(chain_fails=True)
    assert row["medio_usd_por_accion"] == 0.39 and row["cotizacion"]["calidad"] == "sin_cadena" and row["cotizacion"]["hora"] is None
