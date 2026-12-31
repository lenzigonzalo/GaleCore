"""WS-0157: `mesa` condensa la mesa de Trade sin inventar lo que faltó."""

from __future__ import annotations

import asyncio
from types import SimpleNamespace

from galecore_ai.application import mesa

DATA = {
    "trade.spy_state": {"spot": 740.2, "session": "2026-12-24", "marketPhase": "antes", "missing": ["$TICK"], "events": [
        {"name": "Empleo", "date": "2027-01-08", "source": "BLS"}, {"name": "Fed", "date": "2027-03-17", "source": "Fed"}]},
    "trade.intelligence": {"volatility": {"iv30": {"value": 13.2}, "realized": [{"label": "5 ruedas", "value": 10.5}]}, "situations": [
        {"title": "Calma", "sessionsActive": 2, "hypotheses": [{"id": "A", "text": "Con fundamento"}],
         "evidence": [{"text": "VIX 14", "stance": "en_contra", "hypothesis": "A"}], "watch": [{"text": "VIX sobre 20"}]}]},
    "trade.compare": [{"view": {"structure": "put_credit_spread", "expiration": "2027-02-05", "dte": 39, "credit": 0.34, "costs": 2.6,
                                "legs": [{"side": "SELL", "type": "PUT", "strike": 702.0}], "greeks": {"delta": 2.0}},
                       "riskUsd": 468.6, "rewardUsd": 31.4, "fits": True,
                       "history": {"winShare": 89.0, "averageUsd": -18.4, "worstTenthUsd": -455.7, "windows": 756, "independent": 28}}],
    "account.trade_desk": {"capital": {"mandate": {"example": True, "capitalUsd": 10000}, "positions": []}, "continuity": {"state": "libre"}, "theses": []},
    "account.trade_decisions": {"decisions": [{"id": "d2", "kind": "esperar", "reason": "CPI"}, {"id": "d1", "kind": "descartar"}],
                                "outcomes": [{"decisionId": "d2", "after1Pct": 0.4, "after5Pct": None}]},
    "account.exposure": {"totalUsd": 8198.7, "rows": [{"broker": "ibkr", "account": "U-SECRETA", "exposureUsd": 6896.4}], "unavailable": ["Tastytrade"]},
}


def run(fail=(), expiration=None, **changed):
    seen, data = {}, {**DATA, **{k.replace("__", "."): v for k, v in changed.items()}}

    async def invoke(capability, params):
        seen[capability] = params
        ok = capability not in fail
        return SimpleNamespace(ok=ok, data=data[capability] if ok else None, error=None if ok else "HTTP 503\ntraza")

    return asyncio.run(mesa.read(invoke, expiration)), seen


def test_same_numbers_as_the_screen_and_the_contrary_evidence():
    out, seen = run(expiration="2027-02-05")
    row = out["estructuras"][0]
    assert (row["riskUsd"], row["rewardUsd"], row["costos_usd"], row["patas"]) == (468.6, 31.4, 2.6, ["SELL PUT 702"])
    assert "winShare" not in str(out)     # cambia de signo según un supuesto: no llega al chat
    assert out["que_cambio"]["situaciones"][0]["evidencia"] == [{"texto": "VIX 14", "postura": "en_contra", "sobre": "Con fundamento"}]
    assert [e["name"] for e in out["eventos_hasta_el_vencimiento"]] == ["Empleo"]
    assert seen["trade.compare"] == {"expiration": "2027-02-05"} and set(out["falta"]) == {"estructuras_sin_armar"}
    assert "iron_condor" in out["falta"]["estructuras_sin_armar"] and "put_credit" not in out["falta"]["estructuras_sin_armar"]


def test_real_and_paper_stay_apart_and_a_partial_total_says_so():
    out, _ = run()
    assert out["real"]["incompleto_por"] == ["Tastytrade"] and "simulado" in out["paper"]["que_es"]
    assert "U-SECRETA" not in str(out)
    assert out["paper"]["mandato"]["de_ejemplo"] is True


def test_the_outcome_goes_with_its_decision():
    last = run()[0]["decisiones"]
    assert last["total"] == 2 and last["ultimas"][0]["spy_despues_pct"] == {"after1Pct": 0.4}


def test_a_failed_read_is_said_and_never_filled():
    out, _ = run(fail={"trade.compare", "account.trade_desk", "account.exposure"})
    assert set(out["falta"]) == {"comparacion", "mesa", "exposicion"} and out["falta"]["mesa"] == "HTTP 503"
    assert not {"estructuras", "paper", "real"} & set(out)
    assert len(out["eventos_hasta_el_vencimiento"]) == 2      # sin vencimiento no se recorta la agenda


def test_everything_down():
    out, _ = run(fail=set(DATA))
    assert set(out["falta"]) == set(mesa.READS) and set(out) == {"simbolo", "falta"}


def test_the_command_prints_on_a_windows_console(monkeypatch):
    import argparse
    import io
    import json
    import sys

    from galecore_ai.adapters import cli

    async def invoke(capability, params):
        return SimpleNamespace(ok=False, data=None, error="cayó −3 %")

    console = io.TextIOWrapper(io.BytesIO(), encoding="cp1252")
    monkeypatch.setattr(cli, "_build_dispatcher", lambda: SimpleNamespace(invoke=invoke))
    monkeypatch.setattr(sys, "stdout", console)
    code = 0
    try:
        asyncio.run(cli._cmd_mesa(argparse.Namespace(expiration=None)))
    except SystemExit as exc:
        code = exc.code
    console.flush()
    assert json.loads(console.buffer.getvalue())["falta"]["mesa"] == "cayó −3 %"
    assert code == 1     # nada respondió


def test_an_empty_answer_is_missing_not_nothing():
    out, _ = run(trade__compare=[], account__trade_desk=None)
    assert out["falta"] == {"comparacion": "respondió vacío", "mesa": "respondió vacío"}
    assert not {"estructuras", "paper"} & set(out)


def test_nulls_are_said():
    out, _ = run()
    assert out["que_cambio"]["volatilidad"] == {"iv30": 13.2, "vix": None, "vixMinusIv30": None}
    assert out["paper"]["mandato"]["riskPerTradeUsd"] == "sin definir" and out["estructuras"][0]["entra_en_tu_mandato"] == "sin definir"


def test_the_pilot_cap_is_not_the_mandate():
    desk = {"capital": {"mandate": {"riskPerTradeUsd": 300}, "broker": {"cash": 1}}}
    row = run(account__trade_desk=desk)[0]["estructuras"][0]
    assert row["entra_en_el_tope_del_piloto"] is True and row["entra_en_tu_mandato"] is False


def test_paper_without_the_broker_is_not_confirmed():
    assert run()[0]["paper"]["confirmado_con_ibkr"] is False
    assert run(account__trade_desk={"capital": {"broker": {"cash": 1}}})[0]["paper"]["confirmado_con_ibkr"] is True


def test_the_pilot_cap_is_the_one_in_trade():
    import re
    from pathlib import Path

    import pytest

    folder = Path(__file__).parents[3] / "galecore-app/source/galecore-datafeed/DataFeed.Application/App/Trade"
    if not folder.is_dir():
        pytest.skip("galecore-app is not next to galecore-ai")
    found = re.search(r"MaxLossUsd\s*=\s*(\d+)", "".join(p.read_text(encoding="utf-8") for p in folder.glob("*.cs")))
    assert found and int(found.group(1)) == mesa.PILOT_CAP_USD


def test_a_paper_book_of_someone_else_is_said():
    text = "Todavía no conectaste tu cuenta Paper."
    desk = DATA["account.trade_desk"] | {"access": {"mine": False, "text": text}}
    assert mesa._paper(desk)["sin_cuenta"] == text and "sin_cuenta" not in mesa._paper(DATA["account.trade_desk"])
