"""Un registro de sólo agregar con cadena de hash y un cierre entre procesos. Lo usan las tareas (`tasks`) y las misiones (`mission`)."""

from __future__ import annotations

import hashlib
import json
import os
import time
from collections.abc import Iterator
from contextlib import contextmanager
from datetime import datetime
from pathlib import Path

from galecore_ai.application.knowledge import KnowledgeError

LOCK_TIMEOUT_SECONDS = 15
LOCK_STALE_SECONDS = 120


def _whole(path: Path) -> bytes:
    """Hasta el último renglón entero: uno sin terminar es de un proceso que se cortó escribiendo y nunca llegó a ser un registro."""
    head, end, _ = path.read_bytes().rpartition(b"\n")
    return head + end


def read(path: Path, name: str) -> list[dict]:
    """Los registros, el más viejo primero. Una línea editada o quitada rompe la cadena y se ve."""
    if not path.is_file():
        return []
    out, prev = [], None
    for n, line in enumerate(_whole(path).decode("utf-8").splitlines(), 1):
        try:
            ev = json.loads(line)
            intact = ev.get("prev") == prev
        except (ValueError, AttributeError):
            intact = False
        if not intact:
            raise KnowledgeError(f"{name}: {path.name} line {n} breaks the hash chain (INTEGRITY_FAILED)")
        prev = hashlib.sha256(line.encode("utf-8")).hexdigest()
        out.append(ev)
    return out


def append(path: Path, name: str, what: str, now: datetime, /, **data) -> dict:
    """Agrega un registro; quien llama tiene el cierre."""
    before = read(path, name)
    whole = _whole(path) if path.is_file() else b""
    if whole != (path.read_bytes() if path.is_file() else b""):
        os.truncate(path, len(whole))                # la línea a medias de un proceso cortado
    prev = hashlib.sha256(whole.splitlines()[-1]).hexdigest() if before else None
    ev = {"at": now.isoformat(), "event": what, "prev": prev, **data}
    with path.open("a", encoding="utf-8", newline="\n") as fh:
        fh.write(json.dumps(ev, ensure_ascii=False, sort_keys=True) + "\n")
    return ev


@contextmanager
def lock(path: Path, busy: Exception, timeout: float = LOCK_TIMEOUT_SECONDS) -> Iterator[None]:
    """Una escritura por vez entre procesos; `busy` es lo que se lanza si no se consigue."""
    path.parent.mkdir(parents=True, exist_ok=True)
    deadline = time.monotonic() + timeout
    while True:
        try:
            fd = os.open(path, os.O_CREAT | os.O_EXCL | os.O_WRONLY)
            break
        except (FileExistsError, PermissionError):   # Windows niega la creación mientras otro proceso lo borra
            try:
                stale = time.time() - path.stat().st_mtime > LOCK_STALE_SECONDS
            except OSError:
                stale = False
            if stale:
                path.unlink(missing_ok=True)         # el que lo tenía murió; su escritura nunca terminó
                continue
            if time.monotonic() > deadline:
                raise busy from None
            time.sleep(0.05)
    try:
        os.close(fd)
        yield
    finally:
        path.unlink(missing_ok=True)
