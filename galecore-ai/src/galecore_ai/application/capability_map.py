"""WS-0107: what the harness can measure, watch and build, assembled from the code (``catalog map``).

Only ``config/planteos.yaml`` is written by hand; everything else is read from KNOWN_CAPABILITIES, WatchMetric and the
catalog, and ``check_planteos`` fails when a planteo names a capability or a metric that does not exist.
"""

from __future__ import annotations

import re

import yaml

from galecore_ai.capabilities.contracts import KNOWN_CAPABILITIES
from galecore_ai.contracts.supervision import METRIC_LABELS, WatchMetric
from galecore_ai.harness.assets import asset_root
from galecore_ai.harness.catalog import Catalog

PLANTEOS_PATH = "planteos.yaml"
PARTS = ("datos", "vigila_solo", "capacidades", "armar", "planteos")
OTHERS = "otros"

# Families, in the order shown. Exceptions by exact id win over the prefix rule.
FAMILIES = ("precio y velas", "volatilidad", "opciones y posicionamiento", "eventos y calendario",
            "fundamentos SEC", "noticias", "macro EE. UU.", "Argentina", "cuenta real")
_BY_ID = {
    "market_data.volatility_metrics": "volatilidad", "compute.iv_rank": "volatilidad",
    "compute.implied_volatility": "volatilidad", "compute.put_skew": "volatilidad",
    "compute.gamma_exposure": "opciones y posicionamiento", "compute.gex_analysis": "opciones y posicionamiento",
    "market_data.option_chains": "opciones y posicionamiento", "market_data.option_greeks": "opciones y posicionamiento",
    "market_data.earnings_history": "eventos y calendario", "history.index_daily": "macro EE. UU.",
    "market_data.quote": "precio y velas", "market_data.trade": "precio y velas", "market_data.candles": "precio y velas",
}
_BY_PREFIX = {"calendar.": "eventos y calendario", "rates.": "macro EE. UU.", "macro.": "macro EE. UU.",
              "filings.": "fundamentos SEC", "news.": "noticias", "argentina.": "Argentina", "account.": "cuenta real",
              "trade.": "opciones y posicionamiento"}

# What each automatic watch reads (code, no model). Reminders read no market data.
_READS = {WatchMetric.PRICE: "market_data.quote", WatchMetric.GAMMA_ZERO: "compute.gex_analysis",
          WatchMetric.CALL_WALL: "compute.gex_analysis", WatchMetric.PUT_WALL: "compute.gex_analysis",
          WatchMetric.IV_RANK: "compute.iv_rank"}
NOT_WATCHED = ("no se vigila solo: cierres, medias, fuerza relativa, fundamentos → revisión manual o agente con modelo; "
               "un dato macro o la Fed: aviso el día (fecha), el resultado no se lee solo")

# How each thing is built and whether it stays alive. The entry must exist in the catalog.
_BUILD = {
    "tablero": ("tablero vivo: piezas con datos de GaleCore", "vivo; mirarlo no gasta modelo"),
    "html_board": ("tablero .html, datos embebidos", "foto a la fecha"),
    "capability_builder": ("agente o skill nueva", "vivo; el agente gasta modelo"),
    "scheduled_report": ("informe o vigilancia de símbolos, programado o a pedido", "vivo; gasta modelo"),
}
# Commands with no catalog entry (their entries were folded in BF-0024): the chat still has to know they exist.
_COMANDOS = (
    ("analyze pack", "análisis a pedido (macro, técnico, fundamental, flow) con datos de GaleCore",
     "analyze pack --kind macro|technical|fundamental|flow [--symbol SYM] --prompt \"<pedido>\""),
    ("capital", "capital disponible u ocioso, concentración y cómo repartir un monto contra los límites del diseño",
     "capital [--amount <USD>] [--strategy <name>]"),
    ("contrast pack", "contraste diario: historia del día, estrategias SHADOW y qué falta", "contrast pack [--symbol SPY]"),
    ("prepare gex|regime", "GEX o régimen diario de un símbolo preparado para interpretar y aceptar con controles",
     "prepare --symbol <SYM> --skill gex|regime; accept < {run_id, interpretation, host_provider, host_model}"),
    ("record / query", "registro del régimen diario: resultado, revisión del owner y consulta",
     "record outcome|review --symbol <SYM> --date <YYYY-MM-DD>; query --symbol <SYM> --since <YYYY-MM-DD>"),
)
_OWN_SKILL = {"como": "skill propia por espacio", "queda": "viva"}


def _short(text: str, limit: int) -> str:
    text = re.split(r"\s*[(;:]|, | — ", text.strip(), maxsplit=1)[0].rstrip(". ")
    if len(text) <= limit:
        return text
    return text[:limit].rsplit(" ", 1)[0].rstrip(" ,") + "…"


def _sentence(text: str, limit: int) -> str:
    """First sentence, cut at a word when longer than `limit` (with an ellipsis only if text follows)."""
    text = " ".join(text.split())
    first = re.split(r"(?<=[.?!])\s", text, maxsplit=1)[0]
    if len(first) <= limit:
        return first.rstrip(".")
    return first[:limit].rsplit(" ", 1)[0].rstrip(" ,;:") + "…"


def family_of(capability_id: str) -> str:
    if capability_id in _BY_ID:
        return _BY_ID[capability_id]
    return next((fam for prefix, fam in _BY_PREFIX.items() if capability_id.startswith(prefix)), OTHERS)


def datos(*, described: bool = True) -> dict[str, dict[str, str] | list[str]]:
    """Capabilities by family. Without `described` (the full map, which must stay small) only the ids."""
    out: dict[str, dict[str, str]] = {fam: {} for fam in (*FAMILIES, OTHERS)}
    for cap in KNOWN_CAPABILITIES:
        out[family_of(cap.capability_id)][cap.capability_id] = _short(cap.description, 70)
    return {fam: (caps if described else list(caps)) for fam, caps in out.items() if caps}


def vigila_solo() -> dict:
    watches = []
    for metric in WatchMetric:
        watches.append({"metrica": metric.value, "etiqueta": METRIC_LABELS[metric], "lee": _READS[metric]}
                       if metric in _READS else {"metrica": metric.value, "etiqueta": METRIC_LABELS[metric]})
    return {"sin_modelo": watches, "no": NOT_WATCHED}


def capacidades(catalog: Catalog) -> list[dict]:
    rows = []
    for entry in catalog.entries:
        sched = entry.schedulable
        programa = None if sched is None else ("codigo" if sched.runs == "code" else f"modelo:{sched.model}")
        row = {"id": entry.id, "sirve": _sentence(entry.serves, 90)}
        if programa:   # absent = not schedulable
            row["programa"] = programa
            row["gasta_modelo"] = sched.runs == "model"
        rows.append(row)
    rows += [{"id": name, "sirve": sirve, "comando": comando} for name, sirve, comando in _COMANDOS]
    return rows


def armar(catalog: Catalog) -> list[dict]:
    ids = {e.id for e in catalog.entries}
    rows = [{"id": key, "como": como, "queda": queda} for key, (como, queda) in _BUILD.items() if key in ids]
    rows.append({"id": "skill_propia", **_OWN_SKILL})
    return rows


def load_planteos() -> list[dict]:
    path = asset_root() / PLANTEOS_PATH
    data = yaml.safe_load(path.read_text(encoding="utf-8")) or {}
    return list(data.get("planteos") or [])


def check_planteos(rows: list[dict] | None = None) -> list[str]:
    """Problems of the curated planteos against the code: unknown capability, unknown metric, missing fields."""
    rows = load_planteos() if rows is None else rows
    known = {c.capability_id for c in KNOWN_CAPABILITIES}
    metrics = {m.value for m in WatchMetric}
    problems, seen = [], set()
    for row in rows:
        pid = row.get("id") or "<sin id>"
        if pid in seen:
            problems.append(f"planteo {pid}: id repetido")
        seen.add(pid)
        for field in ("id", "para", "activos", "usa", "cuando_sirve"):
            if not row.get(field):
                problems.append(f"planteo {pid}: falta {field}")
        problems += [f"planteo {pid}: la capacidad {c!r} no está en KNOWN_CAPABILITIES"
                     for c in row.get("usa") or [] if c not in known]
        vigila = row.get("vigila")
        if vigila is not None and vigila not in metrics:
            problems.append(f"planteo {pid}: la métrica {vigila!r} no está en WatchMetric")
    return problems


def without_planteo(rows: list[dict] | None = None) -> list[str]:
    """Capabilities no planteo uses: informative, so a new source is a decision and not forgotten."""
    used = {c for row in (load_planteos() if rows is None else rows) for c in row.get("usa") or []}
    return sorted(c.capability_id for c in KNOWN_CAPABILITIES if c.capability_id not in used)


def build_map(catalog: Catalog, part: str | None = None) -> dict:
    if part is not None and part not in PARTS:
        raise ValueError(f"--part is one of {PARTS}")
    blocks = {"datos": lambda: datos(described=part == "datos"), "vigila_solo": vigila_solo, "capacidades": lambda: capacidades(catalog),
              "armar": lambda: armar(catalog), "planteos": lambda: [{k: v for k, v in row.items() if v is not None} for row in load_planteos()]}
    return {name: blocks[name]() for name in PARTS if part in (None, name)}
