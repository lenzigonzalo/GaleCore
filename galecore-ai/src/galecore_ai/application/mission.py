"""Misión (WS-0157): el registro de un pedido largo, para que si se corta (chat, PC, cuota) otro turno siga donde quedó.

Es un diario por misión, `missions/<id>.jsonl`, de sólo agregar y con cadena de hash. No corre nada ni decide: anota la pregunta
y sus pasos, cada lectura de GaleCore **antes** de pedirla y después de guardarla como evidencia, lo que faltó y lo que se rechazó.
Al retomar, una lectura ya guardada y todavía fresca se devuelve de la evidencia en lugar de pedirse otra vez, con su hora; una
vencida se pide de nuevo y la anterior queda. La respuesta final va a una investigación (`research`), no acá.
"""

from __future__ import annotations

import json
import os
import re
from datetime import datetime, timedelta
from pathlib import Path

from galecore_ai.adapters.evidence_store import EvidenceIntegrityError, EvidenceStoreError
from galecore_ai.application import event_log
from galecore_ai.application.knowledge import KnowledgeBase, KnowledgeError, resolve_ref

MISSION_ID_RE = re.compile(r"\d{4}-\d{2}-\d{2}-[a-z0-9]+(?:-[a-z0-9]+)*")
FRESH_MINUTES = 30        # más viejo que esto, un precio se vuelve a pedir
NOTE_KINDS = ("hallazgo", "antecedente", "falta", "limite")


def _path(kb: KnowledgeBase, mission_id: str) -> Path:
    if not MISSION_ID_RE.fullmatch(mission_id):
        raise KnowledgeError(f"{mission_id!r} no es el id de una misión (AAAA-MM-DD-nombre)")
    return kb.base / "missions" / f"{mission_id}.jsonl"


def events(kb: KnowledgeBase, mission_id: str) -> list[dict]:
    log = event_log.read(_path(kb, mission_id), f"misión {mission_id}")
    if not log:
        raise KnowledgeError(f"no existe la misión {mission_id}")
    return log


def _writing(path: Path):
    return event_log.lock(path.with_suffix(".lock"), KnowledgeError(f"otro proceso está escribiendo {path.stem}; probá de nuevo"))


def _append(kb: KnowledgeBase, mission_id: str, what: str, now: datetime, /, **data) -> None:
    path = _path(kb, mission_id)
    with _writing(path):
        _open_only(mission_id, events(kb, mission_id))
        event_log.append(path, f"misión {mission_id}", what, now, pid=os.getpid(), **data)


def _open_only(mission_id: str, log: list[dict]) -> list[dict]:
    if log[-1]["event"] == "cerrada":
        raise KnowledgeError(f"la misión {mission_id} está cerrada; para seguir, abrí otra y citala")
    return log


def start(kb: KnowledgeBase, *, slug: str, question: str, steps: list[str], now: datetime) -> str:
    mission_id = f"{now.date().isoformat()}-{slug}"
    path = _path(kb, mission_id)
    steps = [s.strip() for s in steps if s.strip()]
    if not question.strip() or not steps:
        raise KnowledgeError("una misión necesita la pregunta del trader y al menos un paso")
    with _writing(path):
        if path.exists():
            raise KnowledgeError(f"la misión {mission_id} ya existe: retomala con `mission show {mission_id}`")
        event_log.append(path, f"misión {mission_id}", "abierta", now, pid=os.getpid(), question=question.strip(), steps=steps)
    return mission_id


def _key(capability: str, params: dict) -> str:
    return json.dumps([capability, {k: str(v) for k, v in params.items()}], ensure_ascii=False, sort_keys=True)


def _reads(kb: KnowledgeBase, log: list[dict]) -> list[dict]:
    """Cada lectura pedida, en orden. La que quedó sin final pero dejó su evidencia (se cortó entre guardar y anotar) cuenta como hecha."""
    reads: dict[str, dict] = {}
    for e in log:
        if e["event"] == "pide":
            reads[e["slug"]] = {"capability": e["capability"], "params": e["params"], "asked_at": e["at"], "state": "cortada", "slug": e["slug"]}
        elif e["event"] == "leyo":
            reads[e["slug"]] |= {"state": "hecha", "ref": e["ref"], "at": e["retrieved_at"]}
        elif e["event"] == "fallo":
            reads[e["slug"]] |= {"state": "fallo", "error": e["error"]}
    if any(r["state"] == "cortada" for r in reads.values()):
        kept = {eid[11:]: eid for eid in kb.evidence.ids()}
        for r in reads.values():
            if r["state"] == "cortada" and (eid := kept.get(r["slug"])):
                try:
                    doc = kb.evidence.load(eid)
                except (EvidenceIntegrityError, EvidenceStoreError):
                    continue
                if doc is not None:
                    r |= {"state": "hecha", "ref": f"evidence:{eid}", "at": doc.content.retrieved_at.isoformat(), "adopted": True}
    return list(reads.values())


def already(kb: KnowledgeBase, mission_id: str, capability: str, params: dict, *, now: datetime) -> dict | None:
    """La misma lectura, guardada en esta misión, intacta y fresca: `{ref, retrieved_at, data}`. None: hay que pedirla."""
    log = _open_only(mission_id, events(kb, mission_id))
    for r in reversed(_reads(kb, log)):
        if r["state"] != "hecha" or _key(r["capability"], r["params"]) != _key(capability, params):
            continue
        if now - datetime.fromisoformat(r["at"]) > timedelta(minutes=FRESH_MINUTES):
            return None
        try:
            doc = kb.evidence.load(r["ref"].partition(":")[2])
        except (EvidenceIntegrityError, EvidenceStoreError):
            return None                              # alterada: se pide otra vez, nunca se devuelve
        if doc is None:
            return None
        if r.get("adopted"):
            _append(kb, mission_id, "leyo", now, slug=r["slug"], ref=r["ref"], retrieved_at=r["at"], adopted=True)
        _append(kb, mission_id, "reuso", now, ref=r["ref"], capability=capability)
        return {"ref": r["ref"], "retrieved_at": r["at"], "data": json.loads(doc.content.payload)}
    return None


def asking(kb: KnowledgeBase, mission_id: str, capability: str, params: dict, slug: str, now: datetime) -> None:
    _append(kb, mission_id, "pide", now, capability=capability, params=params, slug=slug)


def read_done(kb: KnowledgeBase, mission_id: str, slug: str, ref: str, retrieved_at: datetime, now: datetime) -> None:
    _append(kb, mission_id, "leyo", now, slug=slug, ref=ref, retrieved_at=retrieved_at.isoformat())


def read_failed(kb: KnowledgeBase, mission_id: str, slug: str, error: str, now: datetime) -> None:
    _append(kb, mission_id, "fallo", now, slug=slug, error=error[:300])


def refused(kb: KnowledgeBase, mission_id: str, capability: str, why: str, now: datetime) -> None:
    """Un pedido que no salió: lo que se intentó y qué límite lo frenó."""
    _append(kb, mission_id, "nota", now, kind="limite", text=f"{capability}: {why}"[:400], refs=[], done=None)


def note(kb: KnowledgeBase, mission_id: str, *, text: str, kind: str, refs: list[str], done: int | None, now: datetime) -> None:
    if kind not in NOTE_KINDS:
        raise KnowledgeError(f"la nota es {', '.join(NOTE_KINDS)}; no {kind!r}")
    if not text.strip():
        raise KnowledgeError("la nota no tiene texto")
    steps = events(kb, mission_id)[0]["steps"]
    if done is not None and not 1 <= done <= len(steps):
        raise KnowledgeError(f"la misión tiene {len(steps)} pasos; no hay un paso {done}")
    _append(kb, mission_id, "nota", now, kind=kind, text=text.strip(), refs=[str(resolve_ref(r, kb).ref) for r in refs], done=done)


def close(kb: KnowledgeBase, mission_id: str, *, outcome: str, refs: list[str], now: datetime) -> None:
    if not outcome.strip():
        raise KnowledgeError("para cerrar hace falta la conclusión, aunque sea «no se pudo» y por qué")
    _append(kb, mission_id, "cerrada", now, outcome=outcome.strip(), refs=[str(resolve_ref(r, kb).ref) for r in refs])


def show(kb: KnowledgeBase, mission_id: str, *, now: datetime) -> dict:
    """Todo lo que hace falta para seguir, sin haber estado en el turno anterior."""
    log = events(kb, mission_id)
    notes = [e for e in log if e["event"] == "nota"]
    done = {e["done"]: e for e in notes if e.get("done")}
    reads = _reads(kb, log)
    good = {_key(r["capability"], r["params"]) for r in reads if r["state"] == "hecha"}
    closed = log[-1] if log[-1]["event"] == "cerrada" else None
    steps = [{"n": n, "step": s, "done": n in done} for n, s in enumerate(log[0]["steps"], 1)]

    def view(r: dict) -> dict:
        out = {"capability": r["capability"], "params": r["params"], "state": r["state"]}
        if r["state"] == "hecha":
            minutes = (now - datetime.fromisoformat(r["at"])).total_seconds() / 60
            out |= {"ref": r["ref"], "at": r["at"], "fresh": minutes <= FRESH_MINUTES}
        elif r["state"] == "fallo":
            out |= {"error": r["error"]}
        # Una lectura que falló o se cortó y después salió ya no es un pendiente.
        return out | ({"solved_later": True} if r["state"] != "hecha" and _key(r["capability"], r["params"]) in good else {})

    return {"id": mission_id, "question": log[0]["question"], "state": "cerrada" if closed else "abierta", "opened_at": log[0]["at"], "last_at": log[-1]["at"],
            "steps": steps, "next": None if closed else next((s for s in steps if not s["done"]), None),
            "reads": [view(r) for r in reads],
            **{name: [{"text": e["text"], "refs": e["refs"], "at": e["at"]} for e in notes if e["kind"] == kind]
               for name, kind in (("findings", "hallazgo"), ("background", "antecedente"), ("missing", "falta"), ("limits", "limite"))},
            **({"outcome": closed["outcome"], "refs": closed["refs"]} if closed else {})}


def listing(kb: KnowledgeBase) -> dict:
    """Las misiones, la más nueva primero. Una dañada se nombra; no tapa a las demás."""
    out, broken = [], []
    for path in sorted((kb.base / "missions").glob("*.jsonl"), reverse=True):
        try:
            log = events(kb, path.stem)
        except KnowledgeError as exc:
            broken.append(str(exc))
            continue
        out.append({"id": path.stem, "question": log[0]["question"], "state": "cerrada" if log[-1]["event"] == "cerrada" else "abierta", "last_at": log[-1]["at"]})
    return {"missions": out, **({"broken": broken} if broken else {})}
