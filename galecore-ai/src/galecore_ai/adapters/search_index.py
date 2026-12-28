"""Índice local de lo que la búsqueda ya validó, para no volver a validar lo que no cambió (WS-0157).

Cada búsqueda lee los bytes de todos los archivos y compara su SHA-256: sólo reutiliza un resultado si el contenido es
exactamente el que ya pasó el control de integridad con este mismo código. Un archivo cambiado, aunque conserve tamaño y
fecha, se valida de nuevo; uno que falla la validación no se guarda nunca. No se confía en tamaño ni fecha.

El índice vive fuera de `knowledge/` (`%LOCALAPPDATA%/GaleCore-AI/index/`), se puede borrar sin perder nada y, si no se
puede leer o escribir, la búsqueda funciona igual, sólo que más lenta.
"""

from __future__ import annotations

import hashlib
import json
import os
import tempfile
from collections.abc import Callable
from functools import lru_cache
from pathlib import Path

import pydantic

_PACKAGE = Path(__file__).resolve().parents[1]


@lru_cache(maxsize=1)
def _code_fingerprint() -> str:
    """Los controles de integridad son código: si cambia, lo guardado ya no vale."""
    digest = hashlib.sha256(pydantic.VERSION.encode())
    for path in sorted(_PACKAGE.rglob("*.py")):
        digest.update(path.relative_to(_PACKAGE).as_posix().encode() + b"\0" + path.read_bytes())
    return digest.hexdigest()


def _sha(path: Path) -> str | None:
    try:
        return hashlib.sha256(path.read_bytes()).hexdigest()
    except OSError:
        return None


class SearchIndex:
    """Un índice por base y por tipo. `get` devuelve lo guardado o llama a `load`; `save` al terminar el recorrido."""

    def __init__(self, base: Path, kind: str) -> None:
        root = Path(os.environ.get("LOCALAPPDATA") or tempfile.gettempdir()) / "GaleCore-AI" / "index"
        self._path = root / f"{hashlib.sha256(str(base.resolve()).encode()).hexdigest()[:16]}-{kind}.json"
        self._old: dict = {}
        self._seen: dict = {}
        try:
            stored = json.loads(self._path.read_text(encoding="utf-8"))
            if stored["code"] == _code_fingerprint():
                self._old = dict(stored["files"])
        except (OSError, ValueError, KeyError, TypeError):
            pass

    def get(self, path: Path, load: Callable[[], dict | None],
            still_holds: Callable[[dict], bool] = lambda item: True) -> dict | None:
        """`load` valida el archivo (levanta si está roto). `still_holds`: lo que la validez mira fuera de sus bytes."""
        before = _sha(path)
        kept = self._old.get(path.name)
        try:
            valid = before is not None and kept["sha"] == before and isinstance(kept["item"], dict) and still_holds(kept["item"])
        except (KeyError, TypeError, AttributeError):  # no estaba, o el índice se rompió: se valida de nuevo
            valid = False
        if valid:
            self._seen[path.name] = kept
            return kept["item"]
        item = load()
        # Si el archivo cambió mientras se validaba, no se guarda: la próxima lo mira de nuevo.
        if item is not None and before is not None and _sha(path) == before:
            self._seen[path.name] = {"sha": before, "item": item}
        return item

    def save(self) -> None:
        if self._seen == self._old:
            return
        try:
            self._path.parent.mkdir(parents=True, exist_ok=True)
            handle, temporary = tempfile.mkstemp(dir=self._path.parent, suffix=".tmp")
            with os.fdopen(handle, "w", encoding="utf-8") as fh:
                json.dump({"code": _code_fingerprint(), "files": self._seen}, fh, ensure_ascii=False)
            os.replace(temporary, self._path)
        except OSError:
            pass
