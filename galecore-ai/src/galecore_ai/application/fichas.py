"""La ficha con estado (WS-0118, contrato.md §2 y §3): guardar, mover de estado, decidir y publicar.

`<kb>/fichas/<id>.json`, escritura atómica. Un estado sólo cambia por una transición válida y cada cambio queda en el
historial con quién lo hizo y por qué. Una ficha guardada pero no publicada (`publicada: false`) no cuenta como entregada.
"""

from __future__ import annotations

import hashlib
import json
import os
import re
from datetime import UTC, datetime, timedelta
from pathlib import Path

from pydantic import ValidationError

from galecore_ai.application.knowledge import KnowledgeBase
from galecore_ai.contracts.ficha import Cambio, Ficha

FOLDER = "fichas"
TRANSICIONES: dict[str, set[str]] = {
    "detectada": {"evaluada"},
    "evaluada": {"requiere_decision", "no_tocar", "pendiente_dato"},
    "requiere_decision": {"en_seguimiento", "descartada"},
    "pendiente_dato": {"evaluada"},
    "no_tocar": set(), "en_seguimiento": set(), "descartada": set(),
}
CERRADAS = ("descartada", "en_seguimiento")   # el resto está abierta (una ficha en «no tocar» sigue abierta)
REEMPLAZABLES = ("detectada", "evaluada", "requiere_decision", "pendiente_dato", "no_tocar")   # el código las descarta al reabrir
RECIENTES_DIAS = 7
DECIDIR = ("no_tocar", "no_por_ahora")
PUBLICAR_CAMPOS = ("id", "estado", "disparo", "sabe", "no_mide", "alternativas", "decision", "motivo_no_tocar",
                   "falta", "vigilar", "decidida", "actualizada", "error")


class FichaError(Exception):
    pass


def _dir(kb: KnowledgeBase) -> Path:
    return kb.base / FOLDER


def guardar(kb: KnowledgeBase, ficha: Ficha) -> Path:
    path = _dir(kb) / f"{ficha.id}.json"
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(".json.tmp")
    tmp.write_text(json.dumps(ficha.model_dump(mode="json"), ensure_ascii=False, indent=2), encoding="utf-8",
                   newline="\n")
    os.replace(tmp, path)
    return path


def cargar(kb: KnowledgeBase, ficha_id: str) -> Ficha:
    path = _dir(kb) / f"{ficha_id}.json"
    if not re.fullmatch(r"[A-Za-z0-9_-]+", ficha_id) or not path.is_file():
        raise FichaError(f"no hay una ficha {ficha_id}")
    try:
        return Ficha.model_validate_json(path.read_text(encoding="utf-8"))
    except ValidationError as exc:
        raise FichaError(f"ficha {ficha_id} dañada: {exc.errors()[0]['msg']}") from exc


def listar(kb: KnowledgeBase, agente: str | None = None, estado: str | None = None) -> list[Ficha]:
    """Las fichas, la más nueva primero. Una dañada se saltea: no frena las demás."""
    out = []
    for path in sorted(_dir(kb).glob("*.json")) if _dir(kb).is_dir() else []:
        try:
            ficha = Ficha.model_validate_json(path.read_text(encoding="utf-8"))
        except (ValidationError, OSError):
            continue
        if (agente is None or ficha.agente == agente) and (estado is None or ficha.estado == estado):
            out.append(ficha)
    return sorted(out, key=lambda f: f.creada, reverse=True)


def abierta(kb: KnowledgeBase, clave: str) -> Ficha | None:
    """La ficha abierta (ni descartada ni en seguimiento) con esa clave, si hay."""
    return next((f for f in listar(kb) if f.clave == clave and f.estado not in CERRADAS), None)


def ultima(kb: KnowledgeBase, clave: str) -> Ficha | None:
    """La ficha más nueva con esa clave, abierta o cerrada."""
    return next((f for f in listar(kb) if f.clave == clave), None)


def _id(kb: KnowledgeBase, clave: str, now: datetime) -> str:
    base = f"{now:%Y%m%d}-{hashlib.sha1(f'{clave}|{now:%Y%m%d}'.encode()).hexdigest()[:8]}"
    out, n = base, 1
    while (_dir(kb) / f"{out}.json").exists():
        n += 1
        out = f"{base}-{n}"
    return out


def crear(kb: KnowledgeBase, *, agente: str, origen: str, clave: str, disparo: dict | str,
          mandato_version: int | None = None, now: datetime | None = None) -> Ficha:
    now = now or datetime.now(UTC)
    texto = disparo if isinstance(disparo, str) else str(disparo.get("texto") or disparo.get("tipo"))
    ficha = Ficha(id=_id(kb, clave, now), agente=agente, origen=origen, clave=clave, creada=now, actualizada=now,
                  disparo=disparo, mandato_version=mandato_version,
                  historial=[Cambio(at=now, de=None, a="detectada", quien="codigo", por_que=texto)])
    guardar(kb, ficha)
    return ficha


def mover(ficha: Ficha, a: str, quien: str, por_que: str, now: datetime | None = None) -> Ficha:
    """La ficha en el estado `a` (no guarda). Una transición que el contrato no permite es un error."""
    reemplazo = a == "descartada" and quien == "codigo" and ficha.estado in REEMPLAZABLES
    if a not in TRANSICIONES.get(ficha.estado, set()) and not reemplazo:
        raise FichaError(f"ficha {ficha.id}: de {ficha.estado} no se pasa a {a}")
    now = now or datetime.now(UTC)
    return ficha.model_copy(update={
        "estado": a, "actualizada": now, "publicada": False,
        "historial": [*ficha.historial, Cambio(at=now, de=ficha.estado, a=a, quien=quien, por_que=por_que)]})


def con_cambios(ficha: Ficha, now: datetime | None = None, **campos) -> Ficha:
    """Los mismos datos con otros campos (error, costo…); se vuelve a publicar."""
    return ficha.model_copy(update={**campos, "actualizada": now or datetime.now(UTC), "publicada": False})


def decidir(kb: KnowledgeBase, ficha_id: str, choice: str, text: str, now: datetime | None = None) -> Ficha:
    """El trader elige: una alternativa o «no tocar» → en seguimiento; «no por ahora» → descartada."""
    now = now or datetime.now(UTC)
    ficha = cargar(kb, ficha_id)
    if ficha.estado != "requiere_decision":
        raise FichaError(f"ficha {ficha_id}: está en {ficha.estado}, sólo se decide una en requiere_decision")
    if not text.strip():
        raise FichaError("falta --text: las palabras del trader")
    if choice == "no_por_ahora":
        a, que = "descartada", "no por ahora"
    elif choice == "no_tocar":
        a, que = "en_seguimiento", "no tocar"
    else:
        if not re.fullmatch(r"[1-9]\d*", choice) or not 1 <= int(choice) <= len(ficha.alternativas):
            raise FichaError(f"--choice: 1 a {len(ficha.alternativas)}, no_tocar o no_por_ahora")
        a, que = "en_seguimiento", f"alternativa {choice}: {ficha.alternativas[int(choice) - 1].titulo}"
    out = mover(ficha, a, "trader", f"{que}. Sus palabras: «{text.strip()}»", now)
    out = out.model_copy(update={"decidida": {"choice": choice, "texto": text.strip(), "at": now.isoformat()}})
    guardar(kb, out)
    return out


def para_publicar(kb: KnowledgeBase, agente: str, now: datetime | None = None) -> list[dict]:
    """Las fichas de un agente para su pieza: las abiertas, las cerradas en los últimos 7 días y las sin publicar."""
    now = now or datetime.now(UTC)
    desde = now - timedelta(days=RECIENTES_DIAS)
    out = []
    for f in listar(kb, agente):
        if f.estado not in CERRADAS or f.actualizada >= desde or not f.publicada:
            out.append({k: v for k, v in f.model_dump(mode="json").items() if k in PUBLICAR_CAMPOS})
    return out


def marcar_publicadas(kb: KnowledgeBase, publicadas: list[dict]) -> list[str]:
    """Las fichas que el espacio confirmó (las `para_publicar` que se publicaron). Una que cambió desde que se armó la
    pieza no se marca: lo publicado es lo viejo. No toca `actualizada`: marcar no es un cambio de la ficha."""
    marcadas = []
    for pub in publicadas:
        try:
            ficha = cargar(kb, str(pub.get("id")))
            igual = ficha.actualizada == datetime.fromisoformat(str(pub.get("actualizada")))
        except (FichaError, ValueError):
            continue
        if igual and not ficha.publicada:
            guardar(kb, ficha.model_copy(update={"publicada": True}))
            marcadas.append(ficha.id)
    return marcadas
