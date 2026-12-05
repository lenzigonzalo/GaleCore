"""El mandato (WS-0118, contrato.md §1): `<kb>/mandato.yaml`, validado por el código.

`set` cambia un solo campo con las palabras del trader, sube la versión y guarda sólo si todo el mandato sigue siendo
válido. `effective_thresholds` da los umbrales que usan las marcas de Cartera, cada uno con de dónde sale.
"""

from __future__ import annotations

import json
import os
import re
from datetime import UTC, date, datetime
from pathlib import Path

import yaml
from pydantic import ValidationError

from galecore_ai.application.knowledge import KnowledgeBase
from galecore_ai.contracts.mandate import Mandate

FILE = "mandato.yaml"
DEFAULTS_SOURCE = "por defecto, no es tu límite"
DEFAULTS = {"subyacente_max_pct": 40.0, "efectivo_quieto_pct": 20.0, "efectivo_quieto_dias": 10,
            "cambio_pts": 5.0, "posicion_pct": 5.0}

# Los campos que `set` acepta. Las listas (objetivos, no_tocar) se reemplazan enteras con un JSON.
_FIELD_RES = (re.compile(r"limites\.subyacente_max_pct\.default"),
              re.compile(r"limites\.subyacente_max_pct\.por_subyacente\.[A-Z][A-Z0-9.]{0,9}"),
              re.compile(r"limites\.efectivo_quieto\.(pct|dias_habiles)"),
              re.compile(r"limites\.perdida_spy_menos_10_max_pct"),
              re.compile(r"objetivos|no_tocar"),
              re.compile(r"avisos\.(ficha|mail)"))


class MandateError(Exception):
    def __init__(self, message: str, campo: str | None = None) -> None:
        super().__init__(message)
        self.campo = campo


def path_of(kb: KnowledgeBase) -> Path:
    return kb.base / FILE


def load(kb: KnowledgeBase) -> Mandate | None:
    """El mandato guardado, o None si no hay. Un archivo dañado es un error, no «sin mandato»."""
    path = path_of(kb)
    if not path.is_file():
        return None
    try:
        return Mandate.model_validate(yaml.safe_load(path.read_text(encoding="utf-8")) or {})
    except (ValidationError, yaml.YAMLError) as exc:
        raise MandateError(f"mandato.yaml inválido: {_first(exc)}", _campo(exc)) from exc


def _campo(exc: Exception) -> str | None:
    if isinstance(exc, ValidationError) and exc.errors():
        loc = [str(p) for p in exc.errors()[0]["loc"]]
        return ".".join(loc) or None
    return None


def _first(exc: Exception) -> str:
    if isinstance(exc, ValidationError) and exc.errors():
        e = exc.errors()[0]
        where = ".".join(str(p) for p in e["loc"])
        return f"{where}: {e['msg']}" if where else e["msg"]
    return str(exc)


def _save(kb: KnowledgeBase, mandate: Mandate) -> Path:
    path = path_of(kb)
    tmp = path.with_suffix(".yaml.tmp")
    tmp.write_text(yaml.safe_dump(mandate.model_dump(mode="json"), allow_unicode=True, sort_keys=False),
                   encoding="utf-8", newline="\n")
    os.replace(tmp, path)
    return path


def _parse(value: str):
    try:
        return json.loads(value)
    except ValueError:
        return value


def set_field(kb: KnowledgeBase, field: str, value: str, text: str, today: date | None = None) -> Mandate:
    """Cambia un campo con las palabras del trader; inválido no se guarda y el error nombra el campo."""
    if not any(r.fullmatch(field) for r in _FIELD_RES):
        raise MandateError(f"{field}: no es un campo del mandato", field)
    if not text.strip():
        raise MandateError(f"{field}: falta --text, lo que dijo el trader", field)
    today = today or datetime.now(UTC).date()
    data = (load(kb) or Mandate()).model_dump(mode="json")
    node = data
    *parents, leaf = field.split(".")
    for part in parents:
        if not isinstance(node.get(part), dict):
            node[part] = {}
        node = node[part]
    node[leaf] = _parse(value)
    data["textos"] = [t for t in data["textos"] if t["campo"] != field] + [
        {"campo": field, "texto": text.strip(), "fecha": today.isoformat()}]
    data["version"] = data["version"] + 1
    data["actualizado"] = today.isoformat()
    try:
        mandate = Mandate.model_validate(data)
    except ValidationError as exc:
        raise MandateError(_first(exc), _campo(exc) or field) from exc
    _save(kb, mandate)
    return mandate


def check(kb: KnowledgeBase) -> dict:
    try:
        m = load(kb)
    except MandateError as exc:
        return {"ok": False, "error": str(exc), "campo": exc.campo}
    return {"ok": True, "exists": m is not None, "version": m.version if m else None}


def effective_thresholds(mandate: Mandate | None) -> dict:
    """Umbrales de las marcas: los del mandato donde los hay, los de por defecto donde no, cada uno con su fuente.

    `source` dice de dónde sale el conjunto: «mandato v<N>» si hay mandato, «por defecto, no es tu límite» si no;
    `fuentes` lo dice umbral por umbral (un mandato puede fijar uno y dejar el resto por defecto).
    """
    lim = mandate.limites if mandate else None
    mv = f"mandato v{mandate.version}" if mandate else None
    sub = lim.subyacente_max_pct if lim else None
    quieto = lim.efectivo_quieto if lim else None
    perdida = lim.perdida_spy_menos_10_max_pct if lim else None

    def pick(value, key: str):
        return (value, mv) if value is not None else (DEFAULTS[key], DEFAULTS_SOURCE)

    sub_default, sub_src = pick(sub.default if sub else None, "subyacente_max_pct")
    q_pct, q_pct_src = pick(quieto.pct if quieto else None, "efectivo_quieto_pct")
    q_dias, q_dias_src = pick(quieto.dias_habiles if quieto else None, "efectivo_quieto_dias")
    por = dict(sub.por_subyacente) if sub else {}
    return {
        "source": mv or DEFAULTS_SOURCE,
        "mandato_version": mandate.version if mandate else None,
        "subyacente_max_pct": sub_default, "subyacente_por": por,
        "efectivo_quieto_pct": q_pct, "efectivo_quieto_dias": q_dias,
        "cambio_pts": DEFAULTS["cambio_pts"], "posicion_pct": DEFAULTS["posicion_pct"],
        "perdida_spy_menos_10_max_pct": perdida,
        "fuentes": {"subyacente_max_pct": sub_src, "efectivo_quieto_pct": q_pct_src,
                    "efectivo_quieto_dias": q_dias_src, "cambio_pts": DEFAULTS_SOURCE,
                    "posicion_pct": DEFAULTS_SOURCE, **({"perdida_spy_menos_10_max_pct": mv} if perdida is not None else {}),
                    **{f"subyacente_max_pct.{t}": mv for t in por}},
    }


def subyacente_umbral(th: dict, ticker: str) -> tuple[float, str]:
    """El tope de un subyacente y de dónde sale: el suyo si el mandato lo fija, si no el general."""
    if ticker in th["subyacente_por"]:
        return th["subyacente_por"][ticker], th["fuentes"][f"subyacente_max_pct.{ticker}"]
    return th["subyacente_max_pct"], th["fuentes"]["subyacente_max_pct"]
