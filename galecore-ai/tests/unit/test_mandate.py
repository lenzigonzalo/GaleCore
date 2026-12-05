"""El mandato (WS-0118, contrato.md §1): un archivo que el código valida, y los umbrales que salen de él."""

from __future__ import annotations

import json
import os
import subprocess
import sys
from datetime import date

import pytest
import yaml

from galecore_ai.adapters.knowledge_base import KNOWLEDGE_DIR_ENV
from galecore_ai.application import mandate as m
from tests.unit.test_knowledge import kb  # noqa: F401  (kb is a fixture)

DAY = date(2026, 12, 5)


def put(kb, field, value, text="lo dije yo"):  # noqa: F811
    return m.set_field(kb, field, value, text, today=DAY)


def test_set_saves_the_field_with_its_words_and_bumps_the_version(kb):  # noqa: F811
    first = put(kb, "limites.subyacente_max_pct.por_subyacente.SPY", "50", "no quiero más de 50 % en SPY")
    assert first.version == 1 and first.actualizado == DAY
    saved = yaml.safe_load((kb.base / "mandato.yaml").read_text(encoding="utf-8"))
    assert saved["limites"]["subyacente_max_pct"]["por_subyacente"] == {"SPY": 50}
    assert saved["textos"] == [{"campo": "limites.subyacente_max_pct.por_subyacente.SPY",
                                "texto": "no quiero más de 50 % en SPY", "fecha": "2026-12-05"}]
    second = put(kb, "limites.efectivo_quieto.pct", "15", "no más de 15 % parado")
    assert second.version == 2 and len(second.textos) == 2
    again = put(kb, "limites.efectivo_quieto.pct", "10", "mejor 10 %")      # el mismo campo reemplaza su texto
    assert again.version == 3 and [t.texto for t in again.textos if t.campo.endswith("quieto.pct")] == ["mejor 10 %"]


@pytest.mark.parametrize("field, value, why", [
    ("limites.subyacente_max_pct.default", "150", "less than or equal to 100"),
    ("limites.efectivo_quieto.pct", "-1", "greater than or equal to 0"),
    ("limites.subyacente_max_pct.por_subyacente.SPY", "abc", "valid number"),
    ("no_tocar", '[{"broker": "binance", "motivo": "x"}]', "broker"),
    ("objetivos", '[{"moneda": "EUR", "para": "x"}]', "moneda"),
    ("avisos.mail", "siempre", "mail"),
])
def test_an_invalid_value_is_not_saved_and_the_error_names_the_field(kb, field, value, why):  # noqa: F811
    put(kb, "limites.subyacente_max_pct.default", "40", "40 %")
    before = (kb.base / "mandato.yaml").read_text(encoding="utf-8")
    with pytest.raises(m.MandateError) as exc:
        put(kb, field, value)
    assert why in str(exc.value) and exc.value.campo
    assert (kb.base / "mandato.yaml").read_text(encoding="utf-8") == before


def test_an_unknown_field_or_a_missing_text_is_refused(kb):  # noqa: F811
    with pytest.raises(m.MandateError, match="no es un campo"):
        put(kb, "limites.inventado", "1")
    with pytest.raises(m.MandateError, match="falta --text"):
        put(kb, "limites.subyacente_max_pct.default", "40", text="  ")
    with pytest.raises(m.MandateError, match="no es un campo"):          # un ticker en minúsculas no es un ticker
        put(kb, "limites.subyacente_max_pct.por_subyacente.spy", "40")
    assert not (kb.base / "mandato.yaml").exists()


def test_lists_are_replaced_whole_with_a_json(kb):  # noqa: F811
    put(kb, "no_tocar", '[{"broker": "IBKR", "motivo": "largo plazo"}]', "IBKR no se toca")
    put(kb, "objetivos", '[{"moneda": "ars", "para": "gastos de 6 meses", "horizonte_meses": 6}]', "los pesos son para 6 meses")
    got = m.load(kb)
    assert got.no_tocar[0].broker == "ibkr" and got.objetivos[0].moneda == "ARS" and got.version == 2


def test_a_hand_edited_file_without_the_words_does_not_load(kb):  # noqa: F811
    (kb.base / "mandato.yaml").write_text("version: 1\nlimites:\n  perdida_spy_menos_10_max_pct: 8\n", encoding="utf-8")
    with pytest.raises(m.MandateError, match="falta el texto"):
        m.load(kb)
    out = m.check(kb)
    assert out["ok"] is False and "perdida_spy_menos_10_max_pct" in out["error"]


def test_thresholds_without_a_mandate_are_the_labelled_defaults():
    th = m.effective_thresholds(None)
    assert th["source"] == "por defecto, no es tu límite" and th["mandato_version"] is None
    assert (th["subyacente_max_pct"], th["efectivo_quieto_pct"], th["efectivo_quieto_dias"]) == (40, 20, 10)
    assert (th["cambio_pts"], th["posicion_pct"]) == (5, 5)
    assert m.subyacente_umbral(th, "SPY") == (40, "por defecto, no es tu límite")


def test_thresholds_take_the_mandate_where_it_speaks_and_the_defaults_elsewhere(kb):  # noqa: F811
    put(kb, "limites.subyacente_max_pct.default", "35", "35 % máximo")
    put(kb, "limites.subyacente_max_pct.por_subyacente.SPY", "50", "SPY hasta 50")
    th = m.effective_thresholds(m.load(kb))
    assert th["source"] == "mandato v2" and th["mandato_version"] == 2
    assert m.subyacente_umbral(th, "SPY") == (50, "mandato v2") and m.subyacente_umbral(th, "QQQ") == (35, "mandato v2")
    assert th["efectivo_quieto_pct"] == 20 and th["fuentes"]["efectivo_quieto_pct"] == "por defecto, no es tu límite"


def test_the_cli_shows_sets_and_refuses_with_code_3(kb):  # noqa: F811
    env = {**os.environ, KNOWLEDGE_DIR_ENV: str(kb.base)}

    def run(*args):
        r = subprocess.run([sys.executable, "-B", "-m", "galecore_ai.adapters.cli", "mandate", *args],
                           capture_output=True, text=True, timeout=60, check=False, env=env)
        return r.returncode, json.loads(r.stdout)
    assert run("show") == (0, {"exists": False})
    code, out = run("set", "--field", "limites.subyacente_max_pct.default", "--value", "40", "--text", "40 %")
    assert code == 0 and out["version"] == 1
    code, out = run("set", "--field", "limites.subyacente_max_pct.default", "--value", "400", "--text", "x")
    assert code == 3 and out["campo"] == "limites.subyacente_max_pct.default"
    code, out = run("show")
    assert out["exists"] and out["umbrales"]["source"] == "mandato v1"
    assert run("check")[0] == 0
