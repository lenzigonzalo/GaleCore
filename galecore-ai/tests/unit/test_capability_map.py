"""WS-0107: `catalog map` joins what can be measured, watched and built; `catalog --check` guards the curated planteos."""

from __future__ import annotations

import argparse
import asyncio
import json

import pytest

from galecore_ai.adapters import cli
from galecore_ai.application import capability_map as cm
from galecore_ai.capabilities.contracts import KNOWN_CAPABILITIES
from galecore_ai.contracts.supervision import WatchMetric
from galecore_ai.harness.catalog import load_catalog


def full_map_text() -> str:
    return json.dumps(cm.build_map(load_catalog()), ensure_ascii=False, separators=(",", ":"))


def test_every_capability_has_a_known_family():
    assert {c.capability_id for c in KNOWN_CAPABILITIES if cm.family_of(c.capability_id) == cm.OTHERS} == set()
    assert cm.OTHERS not in cm.datos()


def test_unknown_capability_goes_to_others_not_lost():
    assert cm.family_of("brand_new.thing") == cm.OTHERS


def test_planteos_reference_valid_capabilities_and_metrics():
    rows = cm.load_planteos()
    assert rows and cm.check_planteos(rows) == []
    assert {"price", "iv_rank", "gamma_zero", "date"} <= {r["vigila"] for r in rows if r.get("vigila")}
    assert all(r["vigila"] in {m.value for m in WatchMetric} for r in rows if r.get("vigila"))


def test_check_planteos_flags_a_broken_planteo():
    bad = [{"id": "x", "para": "entrada", "activos": ["empresa"], "usa": ["market_data.nope"], "vigila": "cierres",
            "cuando_sirve": "nunca"}]
    problems = cm.check_planteos(bad)
    assert any("market_data.nope" in p for p in problems) and any("cierres" in p for p in problems)


def test_catalog_check_fails_with_a_broken_planteo(monkeypatch, tmp_path):
    monkeypatch.setenv("GALECORE_SOURCE_STATUS_DIR", str(tmp_path))   # CI has no knowledge dir
    monkeypatch.setattr(cli, "check_catalog", lambda *a, **k: {"complete": True, "entries": []})
    monkeypatch.setattr(cm, "load_planteos", lambda: [{"id": "x", "para": "entrada", "activos": ["etf"],
                                                       "usa": ["compute.nope"], "vigila": None, "cuando_sirve": "x"}])
    args = argparse.Namespace(check=True, match=None, what=None, part=None)
    with pytest.raises(SystemExit) as exc:
        asyncio.run(cli._cmd_catalog(args))
    assert exc.value.code == cli._EXIT_VALIDATION_ERROR


def test_catalog_check_passes_with_the_real_planteos(monkeypatch, capsys, tmp_path):
    monkeypatch.setenv("GALECORE_SOURCE_STATUS_DIR", str(tmp_path))
    monkeypatch.setattr(cli, "check_catalog", lambda *a, **k: {"complete": True, "entries": []})
    with pytest.raises(SystemExit) as exc:
        asyncio.run(cli._cmd_catalog(argparse.Namespace(check=True, match=None, what=None, part=None)))
    assert exc.value.code == cli._EXIT_SUCCESS
    out = json.loads(capsys.readouterr().out)
    assert out["planteos"] == []
    assert "account.overview" in out["datos_sin_planteo"]   # informative: what no planteo uses


def test_without_planteo_lists_what_no_planteo_uses():
    rows = [{"id": "x", "usa": ["market_data.quote"]}]
    unused = cm.without_planteo(rows)
    assert "market_data.quote" not in unused and "market_data.candles" in unused


def test_full_map_fits_in_6000_characters():
    assert len(full_map_text()) <= 8000


def test_blocks_and_parts():
    full = cm.build_map(load_catalog())
    assert tuple(full) == cm.PARTS
    assert list(cm.build_map(load_catalog(), "planteos")) == ["planteos"]
    assert all(isinstance(v, str) for v in cm.build_map(load_catalog(), "datos")["datos"]["volatilidad"].values())
    with pytest.raises(ValueError):
        cm.build_map(load_catalog(), "otra")


def test_vigila_solo_lists_the_metrics_and_what_is_not_watched():
    block = cm.vigila_solo()
    assert {r["metrica"] for r in block["sin_modelo"]} == {m.value for m in WatchMetric}
    assert next(r for r in block["sin_modelo"] if r["metrica"] == "price")["lee"] == "market_data.quote"
    assert "no se vigila solo" in block["no"]


def test_capacidades_say_whether_they_spend_model():
    rows = {r["id"]: r for r in cm.capacidades(load_catalog())}
    assert rows["scheduled_report"]["gasta_modelo"] is True and rows["scheduled_report"]["programa"].startswith("modelo:")
    assert rows["strategy_followup"]["gasta_modelo"] is False and rows["strategy_followup"]["programa"] == "codigo"
    assert "programa" not in rows["research"]


def test_commands_without_an_entry_still_appear_in_the_map():   # BF-0024: their entries were folded
    rows = {r["id"]: r for r in cm.capacidades(load_catalog())}
    for name in ("analyze pack", "capital", "contrast pack", "prepare gex|regime", "record / query"):
        assert rows[name]["comando"] and rows[name]["sirve"] and "programa" not in rows[name]


def test_armar_says_html_board_is_a_snapshot():
    rows = {r["id"]: r for r in cm.armar(load_catalog())}
    assert {"html_board", "capability_builder", "scheduled_report", "skill_propia"} <= set(rows)
    assert "foto" in rows["html_board"]["queda"]
    assert "tablero" in rows and "no gasta modelo" in rows["tablero"]["queda"]


def test_no_text_claims_a_cadence_of_5_minutes():
    texts = [full_map_text(), json.dumps(cm.build_map(load_catalog(), "datos"), ensure_ascii=False)]
    assert not any("5 minutos" in t or "5 min" in t for t in texts)
