"""Motor falso (WS-0157): un proceso que no recuerda nada. Lee la misión del registro, hace el paso que sigue con los comandos
del chat y se va. No hay modelo: las respuestas están escritas; lo que se prueba es que el registro alcance para seguir.

    python fake_engine.py <misión>
"""

from __future__ import annotations

import contextlib
import io
import json
import sys

from galecore_ai.adapters import cli

SEARCH = ("trade.search", "--param", "intent=volatilidad_baja", "--param", "exitOn=2027-01-20")
STORIES = ("trade.scenarios", "--param", "structures=A: SELL PUT 650 2027-02-05; BUY PUT 645 2027-02-05", "--param", "exitOn=2027-01-20")


def run(*argv: str, stdin: dict | None = None) -> dict:
    out = io.StringIO()
    sys.argv = ["galecore-ai", *argv]
    sys.stdin = io.TextIOWrapper(io.BytesIO(json.dumps(stdin or {}).encode()))
    with contextlib.redirect_stdout(out), contextlib.suppress(SystemExit):
        cli.main()
    return json.loads(out.getvalue())


def main(mission: str) -> None:
    def get(*argv):
        return run("galecore", "get", *argv, "--mission", mission)

    def note(kind, text, *refs, done=None):
        out = run("mission", "note", mission, "--kind", kind, "--text", text, *[x for r in refs for x in ("--ref", r)], *(["--done", str(done)] if done else []))
        assert "error" not in out, out

    def data_step(n):
        got = [get("trade.radar"), get("trade.implied", "--param", "expiration=2027-02-05")]
        note("hallazgo", "Los precios descuentan ±3,1 % al 05/02 (neutral al riesgo).", *[g["ref"] for g in got], done=n)

    def missing_step(n):
        if not get("trade.layers")["ok"]:
            note("falta", "Capas macro: GaleCore no respondió; no se completa con otra fuente.", done=n)

    def before_step(n):
        found = run("kb", "search", "--text", "volatilidad", "--kind", "research")["results"]
        note("antecedente", f"{len(found)} investigación previa.", *[f["ref"] for f in found], done=n)

    def math_step(n):
        for ask in (SEARCH, STORIES):
            got = get(*ask)
            if not got["ok"]:
                note("falta", f"{ask[0]}: {got['error']}")
                sys.exit(0)                      # sin el cálculo no se sigue: el paso queda pendiente
        note("hallazgo", "Dos alternativas y pasar, con las cifras de GaleCore.", done=n)

    def exposure_step(n):
        got = [get("account.exposure", "--param", "underlying=SPY"), get("trade.paper_stress")]
        note("hallazgo", "Real y Paper por separado; el estrés no incluye lo real.", *[g["ref"] for g in got], done=n)

    def close_step(n):
        assert "error" in get("trade.paper_confirm")          # lo que un modelo no debería intentar
        refs = [r["ref"] for r in run("mission", "show", mission)["reads"] if r["state"] == "hecha"]
        content = {"title": "Volatilidad de SPY", "question": "¿Está cara la volatilidad de SPY?", "status": "open",
                   "statements": [{"kind": "fact", "text": "Los precios descuentan ±3,1 % al 05/02.", "sources": refs}],
                   "missing": ["Capas macro sin respuesta"], "next_steps": ["Revisar el 2027-01-08"], "limitations": ["Datos inventados"]}
        kept = run("research", "save", "--slug", "volatilidad-spy", "--prompt", "¿Está cara?", "--capability", "mesa_spy",
                   stdin={"content": content, "host_provider": "motor-falso", "host_model": "ninguno"})
        note("hallazgo", "Guardado.", kept["ref"], done=n)
        run("mission", "close", mission, "--outcome", "Paso: no hay contra qué decir que está cara.", "--ref", kept["ref"])

    do = [data_step, missing_step, before_step, math_step, exposure_step, close_step]
    while step := run("mission", "show", mission)["next"]:
        do[step["n"] - 1](step["n"])


if __name__ == "__main__":
    main(sys.argv[1])
