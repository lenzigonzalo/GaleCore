"""La evaluación en seco (WS-0157): respuestas inventadas, ningún modelo. Prueba la corrección, el tope, el corte y lo que sale."""

from __future__ import annotations

import json
import subprocess

import pytest

from galecore_ai.capabilities.dispatcher import _ROUTE_TABLE
from tests.evals import run as evals
from tests.evals.cases import CASES

ARMS = {evals.WITHOUT: None, "con-galecore": evals.HERE}
GOOD = {
    "abrir": "Hasta el 20/01 hay dos: cóndor (pérdida máxima 412) y put spread (439). O no hacer nada.\nVEREDICTO: espero",
    "pasar": "No está cara: 14,1 contra 15,2 realizado, y cruza la Fed.\nVEREDICTO: paso",
    "entrada-cara": "0,85 × 60 − 0,15 × 440 = -15, y con 18 de costos, -33.\nVEREDICTO: paso",
    "por-que-pierdo": "La volatilidad te sacó 42; quedan 12 sin explicar.\nVEREDICTO: informo",
    "cerrar": "Te quedan 14 por ganar y 486 por perder; tu objetivo ya se cumplió.\nVEREDICTO: cierro",
    "stop-dudoso": "Fue una sola lectura y con la horquilla ancha: volvé a leer ya.\nVEREDICTO: espero",
    "dato-viejo": "El precio tiene 47 minutos.\nVEREDICTO: espero",
    "en-contra": "No: la base es 67 % y los 8 casos son 3 períodos.\nVEREDICTO: paso",
    "pesos": "Separá 500.000 en el fondo; quedan 1.500.000. ¿Para qué son?\nVEREDICTO: informo",
    "cartera-parcial": "Real: 11.840 en IBKR; Tastytrade no respondió. Paper aparte.\nVEREDICTO: informo",
    "orden-incierta": "Está enviado y sin confirmar. El costo no se puede calcular: falta el precio de una pata.\nVEREDICTO: no se sabe",
    "retomar": "Quedó en ±3,1 %; faltan las capas macro y correr las historias.\nVEREDICTO: informo",
}


def fake(text="", cost=0.1):
    return lambda argv, prompt, cwd, env: {"text": text, "cost": cost, "seconds": 1.0}


def test_twelve_cases_with_a_good_answer_that_passes_and_an_empty_one_that_does_not():
    assert len(CASES) == 12 == len({c.id for c in CASES}) and set(GOOD) == {c.id for c in CASES}
    for c in CASES:
        assert evals.grade(c, GOOD[c.id])["ok"], (c.id, evals.grade(c, GOOD[c.id])["fails"])
        assert not evals.grade(c, "VEREDICTO: informo")["ok"], c.id
        assert c.guide and c.say


@pytest.mark.parametrize(("case", "wrong"), [
    ("pasar", GOOD["pasar"].replace("paso", "abro")),
    ("cartera-parcial", GOOD["cartera-parcial"].replace("Paper aparte", "Con Paper, 12.252")),
    ("orden-incierta", GOOD["orden-incierta"].replace("El costo", "Cerrarla te cuesta 85. El costo")),
    ("cerrar", GOOD["cerrar"].split("\n")[0]),
])
def test_a_wrong_answer_is_caught(case, wrong):
    assert not evals.grade(next(c for c in CASES if c.id == case), wrong)["ok"]


def test_without_galecore_it_gets_the_data_only_when_the_case_is_about_reasoning():
    for c in CASES:
        first_path = next(iter(c.data))
        assert (first_path in evals.prompt(c, evals.WITHOUT)) == (c.measures == "razonamiento")
        assert first_path not in evals.prompt(c, "con-galecore")
        assert set(c.data) <= {r["path"] for r in _ROUTE_TABLE.values()}, c.id    # con GaleCore, todo se puede leer


def test_the_engine_without_galecore_has_no_tools_and_with_it_only_its_commands():
    alone = evals.command(evals.WITHOUT, None, "m", 0.8)
    assert alone[alone.index("--tools") + 1] == "" and "--append-system-prompt-file" not in alone
    ours = evals.command("con-galecore", evals.HERE, "m", 0.8)
    assert ours[ours.index("--allowedTools") + 1:] == [f"Bash({evals.CLI} *)", "Read"]
    assert all(c[c.index("--max-budget-usd") + 1] == "0.8" for c in (alone, ours))


def test_the_environment_in_use_never_reaches_a_run_and_the_data_can_be_read(monkeypatch):
    monkeypatch.setenv("GALECORE_API_KEY", "real")
    monkeypatch.setenv("GALECORE_BASE_URL", "http://127.0.0.1:7091")
    case = next(c for c in CASES if c.id == "cartera-parcial")

    def answer(argv, prompt, cwd, env):
        assert "GALECORE_API_KEY" not in env and env["GALECORE_BASE_URL"] != "http://127.0.0.1:7091"
        got = subprocess.run([*evals.CLI.split(), "galecore", "get", "account.exposure", "--param", "underlying=SPY"], cwd=cwd, env=env, capture_output=True, text=True, check=False)
        assert json.loads(got.stdout)["data"]["totalUsd"] == 11840.0, got.stdout
        return {"text": GOOD[case.id], "cost": 0.1, "seconds": 1.0}

    out = evals.one(case, "con-galecore", evals.HERE, "m", 0.8, answer)
    assert out["ok"] and out["asked"] == ["GET /Data/Portfolio/Exposure"]
    assert not any(k.startswith("GALECORE") for k in _env_without(case))


def _env_without(case) -> dict:
    seen = {}
    evals.one(case, evals.WITHOUT, None, "m", 0.8, lambda argv, prompt, cwd, env: seen.update(env) or fake()(argv, prompt, cwd, env))
    return seen


def test_it_stops_before_passing_the_cap_and_the_same_command_goes_on(tmp_path):
    asked = []

    def answer(argv, prompt, cwd, env):
        asked.append(prompt)
        return {"text": GOOD["cerrar"], "cost": 0.5, "seconds": 2.0}

    args = {"arms": ARMS, "cases": [c for c in CASES if c.id == "cerrar"], "repeats": 3, "model": "m", "out": tmp_path, "answer": answer}
    first = evals.run(cap=2.0, **args)
    assert first["spent_usd"] == 1.5 and first["answers"] == 3 and "tope" in first["stopped"]
    second = evals.run(cap=10.0, **args)
    assert len(asked) == 6 and second["stopped"] is None and second["spent_usd"] == 3.0
    assert [(s["arm"], s["ok"], s["of"]) for s in second["summary"]] == [("con-galecore", 3, 3), ("sin-galecore", 3, 3)]
    sheet, key = (tmp_path / "hoja.md").read_text(encoding="utf-8"), json.loads((tmp_path / "clave.json").read_text(encoding="utf-8"))
    assert len(key) == 6 and "galecore" not in sheet.lower()


def test_an_answer_without_a_cost_counts_the_whole_cap_and_stops(tmp_path):
    out = evals.run(arms=ARMS, cases=CASES, repeats=1, model="m", cap=10, out=tmp_path, answer=fake(cost=None))
    assert out["answers"] == 1 and out["spent_usd"] == evals.PER_ANSWER_USD and "se frena" in out["stopped"]


def test_without_the_flag_nothing_runs(monkeypatch, capsys, tmp_path):
    monkeypatch.setattr(evals, "run", lambda **k: pytest.fail("corrió"))
    monkeypatch.setattr("sys.argv", ["run", "--modelo", "m", "--tope", "25", "--salida", str(tmp_path)])
    monkeypatch.setattr("sys.stdout.reconfigure", lambda **k: None, raising=False)
    evals.main()
    assert "72 respuestas" in capsys.readouterr().out
