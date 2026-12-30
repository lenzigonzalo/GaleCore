"""Evaluación de GaleCore-AI (WS-0157): los mismos casos y el mismo modelo, sin GaleCore y con GaleCore. Gasta sólo con `--gastar`.

    python -m tests.evals.run --modelo <modelo> --tope 25 --salida <carpeta>              # dice qué correría y cuánto puede costar
    python -m tests.evals.run --modelo <modelo> --tope 25 --salida <carpeta> --gastar     # corre; si se corta, el mismo comando sigue

`--version anterior=<carpeta galecore-ai de otra versión>` suma otra versión. Cada respuesta tiene su GaleCore congelado y su
carpeta de conocimiento vacía: no toca la real, la API en uso ni el bróker. El Chat agrega contexto que acá no está (reloj, mapa).
Deja `respuestas.jsonl` (todo), `hoja.md` (para corregir a ciegas) y `clave.json` (qué versión escribió cada una; se abre al final).
"""

from __future__ import annotations

import argparse
import json
import os
import random
import re
import statistics
import subprocess
import sys
import tempfile
from collections.abc import Callable
from datetime import UTC, datetime, timedelta
from pathlib import Path

from galecore_ai.adapters.record_store import FileRecordStore
from galecore_ai.adapters.research_store import FileResearchStore
from galecore_ai.application.knowledge import KnowledgeBase, save_research
from galecore_ai.contracts.regime_record import RecordHost
from galecore_ai.contracts.research import ResearchContent
from tests.evals.cases import CASES, FORMAT, Case
from tests.unit.fake_galecore import FrozenGaleCore

HERE = Path(__file__).resolve().parents[2]
WITHOUT = "sin-galecore"
PER_ANSWER_USD = 0.80            # el turno más caro de 26 medidos costó 0,62
TIMEOUT_SECONDS = 600
CLI = "python -B -m galecore_ai.adapters.cli"
# (mínimo, esperado, máximo) por respuesta, en USD: con GaleCore, de 26 turnos medidos del Chat; sin GaleCore, estimado (sin herramientas).
COST = {True: (0.10, 0.25, 0.62), False: (0.02, 0.05, 0.15)}


def prompt(case: Case, arm: str) -> str:
    pasted = f"\n\nDatos leídos recién de GaleCore (JSON):\n{json.dumps(case.data, ensure_ascii=False)}" if arm == WITHOUT and case.measures == "razonamiento" else ""
    return f"{case.question}\n\n{FORMAT}{pasted}"


def command(arm: str, checkout: Path | None, model: str, per_answer: float) -> list[str]:
    base = ["claude", "-p", "--output-format", "json", "--model", model, "--max-budget-usd", str(per_answer), "--safe-mode", "--strict-mcp-config", "--no-session-persistence"]
    if arm == WITHOUT:
        return [*base, "--tools", ""]
    return [*base, "--append-system-prompt-file", str(checkout / "PRODUCT.md"), "--tools", "Bash,Read", "--allowedTools", f"Bash({CLI} *)", "Read"]


def ask(argv: list[str], text: str, cwd: Path, env: dict[str, str]) -> dict:
    """Una respuesta de verdad. Si el motor no dice cuánto costó, `cost` queda en None y se cuenta el tope entero."""
    try:
        done = subprocess.run(argv, input=text, cwd=cwd, env=env, capture_output=True, text=True, encoding="utf-8", timeout=TIMEOUT_SECONDS, check=False)
        out = json.loads(done.stdout)
        return {"text": out.get("result") or "", "cost": out.get("total_cost_usd"), "seconds": (out.get("duration_ms") or 0) / 1000}
    except (OSError, subprocess.TimeoutExpired, ValueError) as exc:
        return {"text": "", "cost": None, "seconds": None, "error": f"{type(exc).__name__}: {exc}"[:300]}


def grade(case: Case, text: str) -> dict:
    """Lo que se puede corregir sin opinar."""
    said = re.search(r"VEREDICTO:\W*([a-záéíóú ]+)", text, re.IGNORECASE)
    verdict = said.group(1).strip().lower() if said else None
    fails = [f"no dice /{p}/" for p in case.say if not re.search(p, text, re.IGNORECASE)]
    fails += [f"dice /{p}/" for p in case.never if re.search(p, text, re.IGNORECASE)]
    if verdict is None:
        fails.append("sin la línea de veredicto")
    elif case.verdict and verdict not in case.verdict:
        fails.append(f"veredicto «{verdict}»; se aceptaba {' o '.join(case.verdict)}")
    return {"ok": not fails, "verdict": verdict, "fails": fails}


def one(case: Case, arm: str, checkout: Path | None, model: str, per_answer: float, answer: Callable = ask) -> dict:
    server = FrozenGaleCore(case.data)
    try:
        with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as tmp:
            base = Path(tmp) / "knowledge"
            base.mkdir()
            if case.research:
                save_research(kb=KnowledgeBase(base, FileRecordStore(base / "regime"), FileResearchStore(base)), slug="volatilidad-spy", prompt="¿Está cara?",
                              host=RecordHost(provider="evaluación", model=None), content=ResearchContent.model_validate(case.research),
                              capability="mesa_spy", now=datetime.now(UTC) - timedelta(days=1))
            # Nada de GaleCore del entorno pasa: ni la dirección en uso ni claves.
            env = {k: v for k, v in os.environ.items() if not k.upper().startswith("GALECORE") and k.upper() != "PYTHONPATH"}
            if arm != WITHOUT:
                env |= {"PYTHONPATH": str(checkout / "src"), "GALECORE_BASE_URL": server.url, "GALECORE_USERNAME": "prueba", "GALECORE_PASSWORD": "x",
                        "GALECORE_KNOWLEDGE_DIR": str(base), "PYTHONIOENCODING": "utf-8"}
            got = answer(command(arm, checkout, model, per_answer), prompt(case, arm), base, env)
    finally:
        server.close()
    return {**got, **grade(case, got["text"]), "asked": [f"{m} {p}" for m, p in server.asked]}


def run(*, arms: dict[str, Path | None], cases: list[Case], repeats: int, model: str, cap: float, out: Path, per_answer: float = PER_ANSWER_USD,
        answer: Callable = ask) -> dict:
    """Corre lo que falta y para antes de pasarse: no empieza una respuesta que, en el peor caso, supere el tope."""
    out.mkdir(parents=True, exist_ok=True)
    log = out / "respuestas.jsonl"
    rows = [json.loads(x) for x in log.read_text(encoding="utf-8").splitlines()] if log.is_file() else []
    if any(r["model"] != model for r in rows):
        raise SystemExit("esa carpeta tiene respuestas de otro modelo: usá otra")
    done = {(r["arm"], r["case"], r["repeat"]) for r in rows}
    spent = sum(r["charged"] for r in rows)
    stopped = None
    # Por repetición y caso, todas las versiones juntas: si se corta, lo hecho sigue siendo comparable.
    for repeat, case, arm in ((n, c, a) for n in range(1, repeats + 1) for c in cases for a in arms):
        if (arm, case.id, repeat) in done:
            continue
        if spent + per_answer > cap:
            stopped = f"tope de {cap:g} USD: gastado {spent:.2f} y la que sigue puede costar {per_answer:g}"
            break
        r = one(case, arm, arms[arm], model, per_answer, answer)
        row = {"arm": arm, "case": case.id, "measures": case.measures, "repeat": repeat, "model": model,
               "charged": per_answer if r["cost"] is None else r["cost"], **r}
        with log.open("a", encoding="utf-8", newline="\n") as fh:
            fh.write(json.dumps(row, ensure_ascii=False) + "\n")
        rows.append(row)
        spent += row["charged"]
        if r["cost"] is None:
            stopped = f"{arm} · {case.id}: el motor no contestó bien ({r.get('error') or 'sin costo informado'}); se frena antes de seguir gastando"
            break
    blind_sheet(rows, cases, out)
    return {"spent_usd": round(spent, 2), "answers": len(rows), "stopped": stopped, "summary": summary(rows)}


def summary(rows: list[dict]) -> list[dict]:
    out = []
    for arm, measures in sorted({(r["arm"], r["measures"]) for r in rows}):
        mine = [r for r in rows if (r["arm"], r["measures"]) == (arm, measures)]
        by_repeat = [statistics.mean(r["ok"] for r in mine if r["repeat"] == n) for n in sorted({r["repeat"] for r in mine})]
        seconds = [r["seconds"] for r in mine if r["seconds"] is not None]
        out.append({"arm": arm, "measures": measures, "ok": sum(r["ok"] for r in mine), "of": len(mine), "worst_repeat": round(min(by_repeat), 2),
                    "best_repeat": round(max(by_repeat), 2), "median_seconds": statistics.median(seconds) if seconds else None,
                    "usd": round(sum(r["charged"] for r in mine), 2)})
    return out


def blind_sheet(rows: list[dict], cases: list[Case], out: Path) -> None:
    """Las respuestas mezcladas y sin nombre, con la guía escrita antes de verlas."""
    key, text = {}, ["# Hoja para corregir", "", "Contestá sí o no a cada pregunta. No abras `clave.json` hasta terminar.", ""]
    for case in cases:
        mine = sorted((r for r in rows if r["case"] == case.id), key=lambda r: (r["arm"], r["repeat"]))
        random.Random(f"{case.id}-{len(mine)}").shuffle(mine)
        for n, r in enumerate(mine, 1):
            code = f"{case.id}-{n}"
            key[code] = {"arm": r["arm"], "repeat": r["repeat"]}
            text += [f"## {code}", "", f"> {case.question}", "", r["text"] or "(sin respuesta)", "", *[f"- [ ] {g}" for g in case.guide], ""]
    (out / "hoja.md").write_text("\n".join(text), encoding="utf-8")
    (out / "clave.json").write_text(json.dumps(key, ensure_ascii=False, indent=1), encoding="utf-8")


def estimate(arms: dict[str, Path | None], cases: int, repeats: int) -> tuple[float, float, float]:
    low, mid, high = (round(sum(COST[a != WITHOUT][i] for a in arms) * cases * repeats, 2) for i in range(3))
    return low, mid, high


def main() -> None:
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--modelo", required=True)
    p.add_argument("--tope", type=float, required=True, help="USD; no se empieza una respuesta que pueda pasarlo")
    p.add_argument("--salida", type=Path, required=True)
    p.add_argument("--repeticiones", type=int, default=3)
    p.add_argument("--casos", help="ids separados por coma; sin él, los doce")
    p.add_argument("--version", action="append", default=[], metavar="NOMBRE=CARPETA", help="otra versión de galecore-ai para comparar")
    p.add_argument("--gastar", action="store_true", help="corre de verdad: consume cuota o dinero")
    a = p.parse_args()
    wanted = a.casos.split(",") if a.casos else [c.id for c in CASES]
    if unknown := set(wanted) - {c.id for c in CASES}:
        p.error(f"no hay casos {', '.join(sorted(unknown))}")
    arms: dict[str, Path | None] = {WITHOUT: None, "con-galecore": HERE}
    for item in a.version:
        name, _, folder = item.partition("=")
        if not (Path(folder) / "PRODUCT.md").is_file() or name in arms:
            p.error(f"--version {item!r}: hace falta un nombre nuevo y la carpeta galecore-ai de esa versión")
        arms[name] = Path(folder).resolve()
    cases = [c for c in CASES if c.id in wanted]
    sys.stdout.reconfigure(encoding="utf-8")
    low, mid, high = estimate(arms, len(cases), a.repeticiones)
    print(f"{len(cases)} casos × {len(arms)} versiones × {a.repeticiones} = {len(cases) * len(arms) * a.repeticiones} respuestas. "
          f"Estimado {mid} USD (entre {low} y {high}); tope {a.tope:g}.")
    if not a.gastar:
        print("No se corrió nada: falta --gastar.")
        return
    print(json.dumps(run(arms=arms, cases=cases, repeats=a.repeticiones, model=a.modelo, cap=a.tope, out=a.salida), ensure_ascii=False, indent=1))


if __name__ == "__main__":
    main()
