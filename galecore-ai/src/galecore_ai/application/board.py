"""WS-0107 (D-0018): a board as a recipe, ``files/<name>.board.json`` of a project.

A board is a list of pieces; each piece says which GaleCore capability to ask, how often, which shape draws it and
which paths of the answer fill it. The harness checks every piece against one real answer before writing anything, so
the monitor can redraw it from the recipe without calculating (API-first). Nothing is written if something fails.
"""

from __future__ import annotations

import contextlib
import copy
import json
import os
import re
import time
import uuid
from collections.abc import Callable
from datetime import UTC, date, datetime, timedelta
from pathlib import Path
from zoneinfo import ZoneInfo

import yaml

from galecore_ai.application import gap_log
from galecore_ai.application.knowledge import KnowledgeBase, KnowledgeError
from galecore_ai.application.overview import project_dir
from galecore_ai.capabilities.contracts import KNOWN_CAPABILITIES
from galecore_ai.capabilities.dispatcher import _ROUTE_TABLE, build_query_params
from galecore_ai.harness.assets import asset_root

SCHEMA = "galecore.board/1"
SUFFIX = ".board.json"
SHAPES = ("number", "numbers", "table", "line", "candles", "gex_profile", "list", "vega")
NEEDS_ROWS = ("table", "list", "line", "gex_profile", "vega")
REFRESHES = ("live", "1m", "5m", "15m", "1h", "1d", "manual")
LIVE_CAPABILITIES = ("market_data.quote", "market_data.trade", "market_data.candles")
UNITS = ("usd", "musd", "busd", "pct", "pts", "%", "pb")   # "%" y "pb": un nivel (tasa, brecha), sin signo ni color
# change: con signo y verde/rojo, en la unidad del campo; spark: la ruta es una lista de {value} y se dibuja en una línea.
FORMATS = ("price", "compact", "pct", "int", "date", "change", "spark")
FIELD_KEYS = {"path", "label", "unit", "format", "unit_from", "label_from", "delta"}
DELTA_KEYS = {"path", "unit", "unit_from"}
PIECE_KEYS = {"id", "title", "shape", "refresh", "capability", "params", "fields", "rows", "sort", "limit", "series",
              "layout", "info", "spec", "sources", "group"}
SOURCE_KEYS = {"name", "capability", "params", "rows"}
MAX_SOURCES = 3   # más la principal (main): hasta 4 datos por gráfico
# Vega-Lite: lo que arma un gráfico; sin datos de afuera (cada dato es una fuente de GaleCore con su nombre).
_VEGA_ROOTS = ("mark", "layer")
_VEGA_SPLIT = ("concat", "hconcat", "vconcat", "repeat", "facet")
_VEGA_BANNED = ("url", "href", "image", "signals", "usermeta")   # usermeta: opciones de vega-embed (config/loader de afuera)
LIBRARY_PATH = "board_library.yaml"
GRID_COLUMNS = 12
LAYOUT_W = (2, 12)
LAYOUT_H = (2, 8)
REFRESH_TEXT = {"live": "en vivo", "1m": "cada 1 min", "5m": "cada 5 min", "15m": "cada 15 min", "1h": "cada hora",
                "1d": "una vez al día", "manual": "a mano"}
# Where a capability's data comes from, by the first segment of its GaleCore route; not in the table → "GaleCore".
_ORIGIN_BY_ROUTE = {"/Data/Tastytrade": "Tastytrade", "/App.Analytics": "GaleCore, sobre la cadena de Tastytrade",
                    "/App/Gex": "GaleCore, sobre la cadena de Tastytrade", "/Data/Cboe": "Cboe", "/Data/Fred": "FRED",
                    "/Data/Bls": "BLS", "/Data/Treasury": "Tesoro de EE. UU.", "/Data/Fed": "Reserva Federal",
                    "/Data/Sec": "SEC", "/Data/Bcra": "BCRA", "/Data/Indec": "INDEC", "/Data/Byma": "BYMA",
                    "/Data/A3": "A3", "/App/GaleCore/Account": "Tastytrade"}
MAX_KEYS_SHOWN = 30
_RELATIVE = re.compile(r"^[+-]\d+d$")
_MISSING = object()


class BoardError(Exception):
    """A board operation was refused; ``code`` is the stable word, ``detail`` the extra facts for the model."""

    def __init__(self, code: str, message: str, **detail) -> None:
        super().__init__(message)
        self.code = code
        self.message = message
        self.detail = detail


Ask = Callable[[str, dict], object]   # (capability, params) -> the answer of GaleCore; raises when it fails


def _slug(text: str) -> str:
    return gap_log._slug(text)


def _name(name: str) -> str:
    slug = _slug(name or "")
    if slug == "faltante" and "faltante" not in (name or "").lower():
        raise BoardError("bad_name", f"nombre de tablero inválido: {name!r} (letras, números y guiones)")
    return slug


def _files_dir(kb: KnowledgeBase, project_id: str) -> Path:
    folder = project_dir(kb, project_id)
    if folder is None and re.fullmatch(r"[A-Za-z0-9_-]+", project_id or "") and (kb.base / "strategies" / project_id).is_dir():
        folder = kb.base / "strategies" / project_id   # proyecto de estrategia: el Lab lo abre sin workspace.json
    if folder is None:
        raise KnowledgeError(f"no project {project_id!r} (needs workspaces/{project_id}/workspace.json)")
    return folder / "files"


def _path(kb: KnowledgeBase, project_id: str, name: str) -> Path:
    files = _files_dir(kb, project_id)
    path = files / f"{_name(name)}{SUFFIX}"
    _inside(path, files.parent, name)
    return path


def _inside(path: Path, project: Path, name: str) -> None:
    """Lo que se lee o escribe queda en el proyecto aunque files/, .boards/ o el archivo sea un enlace (Codex, 04/12)."""
    if not path.resolve().is_relative_to(project.resolve()):
        raise BoardError("bad_name", f"el tablero {name!r} apunta fuera del proyecto")


def _load(path: Path, name: str) -> dict:
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except OSError:
        raise BoardError("board_not_found", f"no existe el tablero {name!r}") from None
    except ValueError:
        raise BoardError("board_broken", f"el tablero {name!r} no se puede leer (JSON roto)") from None
    if not isinstance(data, dict) or not isinstance(data.get("pieces"), list):
        raise BoardError("board_broken", f"el tablero {name!r} no tiene el formato esperado")
    return data


def _write(path: Path, board: dict, *, backup: bool) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    if backup and path.is_file():
        old = path.read_text(encoding="utf-8")
        version = json.loads(old).get("version", 1)
        saved = path.parent / ".boards" / path.name.removesuffix(SUFFIX) / f"v{version}.json"
        _inside(saved, path.parent.parent, path.name)
        saved.parent.mkdir(parents=True, exist_ok=True)
        saved.write_text(old, encoding="utf-8")
        board["version"] = version + 1
    board["updated_at"] = datetime.now(UTC).isoformat(timespec="seconds")
    tmp = path.with_name(f"{path.name}.{uuid.uuid4().hex[:8]}.tmp")   # two writers never share the temp
    tmp.write_text(json.dumps(board, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    for attempt in range(20):   # Windows: falla mientras otro proceso (el Lab, el monitor) lo tiene abierto para leer
        try:
            tmp.replace(path)
            return
        except PermissionError:
            if attempt == 19:
                tmp.unlink(missing_ok=True)
                raise BoardError("board_busy", "el tablero está abierto en otro lado; probá de nuevo") from None
            time.sleep(0.05)


def _result(path: Path, board: dict) -> dict:
    return {"ok": True, "board": path.name.removesuffix(SUFFIX), "path": f"files/{path.name}",
            "version": board["version"], "pieces": [p["id"] for p in board["pieces"]]}


# ── Piece checks ──────────────────────────────────────────────────────────────

def default_refresh(capability: str) -> str:
    if capability in LIVE_CAPABILITIES:
        return "live"
    if capability.startswith("compute.") or capability == "market_data.option_chains":
        return "5m"
    if capability.startswith(("history.", "macro.", "rates.", "argentina.")):
        return "1d"
    if capability.startswith(("calendar.", "news.")):
        return "1h"
    return "15m"


def _relative_date(value: str, today: date) -> str:
    return (today + timedelta(days=int(value[:-1]))).isoformat()


def _check_shape(piece: dict) -> None:
    shape, fields = piece["shape"], piece.get("fields")
    if shape not in SHAPES:
        raise BoardError("invalid_piece", f"forma desconocida {shape!r}; válidas: {', '.join(SHAPES)}")
    if piece["refresh"] not in REFRESHES:
        raise BoardError("invalid_piece", f"refresh desconocido {piece['refresh']!r}; válidos: {', '.join(REFRESHES)}")
    if piece["refresh"] == "live" and piece["capability"] not in LIVE_CAPABILITIES:
        raise BoardError("invalid_piece", f"«live» sólo vale para {', '.join(LIVE_CAPABILITIES)}; "
                                          f"{piece['capability']} se refresca por tiempo (1m, 5m, 15m, 1h, 1d) o manual")
    if fields is not None:
        if not isinstance(fields, list) or not all(isinstance(f, dict) and isinstance(f.get("path"), str) and f["path"]
                                                   and set(f) <= FIELD_KEYS for f in fields):
            raise BoardError("invalid_piece", "fields es una lista de {path, label, unit?, format?, unit_from?, label_from?, "
                                              "delta?}")
        for f in fields:
            _check_field(f)
            delta = f.get("delta")
            if delta is not None:
                if not (isinstance(delta, dict) and isinstance(delta.get("path"), str) and set(delta) <= DELTA_KEYS):
                    raise BoardError("invalid_piece", "delta es {path, unit?, unit_from?}: el cambio que va abajo del número")
                _check_field(delta)
    if shape == "number" and len(fields or []) != 1:
        raise BoardError("invalid_piece", "«number» lleva exactamente 1 campo en fields")
    if shape == "numbers" and not 1 <= len(fields or []) <= 6:
        raise BoardError("invalid_piece", "«numbers» lleva de 1 a 6 campos en fields")
    if shape == "gex_profile" and len(fields or []) != 2:
        raise BoardError("invalid_piece", "«gex_profile» lleva 2 campos en fields: el strike y la gamma")
    group = piece.get("group")
    if group is not None and not (shape == "table" and isinstance(group, dict) and set(group) <= {"rows", "label"}
                                  and isinstance(group.get("rows"), str) and group["rows"]):
        raise BoardError("invalid_piece", "group va sólo en «table»: {rows, label?}; rows es la lista de cada grupo y label "
                                          "su subtítulo")
    if shape in NEEDS_ROWS and not (isinstance(piece.get("rows"), str) and piece["rows"]):
        raise BoardError("invalid_piece", f"«{shape}» necesita rows: la ruta a la lista dentro de la respuesta")
    if shape == "line":
        series = piece.get("series")
        if not (isinstance(series, dict) and isinstance(series.get("x"), str) and isinstance(series.get("y"), str)):
            raise BoardError("invalid_piece", "«line» necesita series: {x, y} con rutas dentro de cada fila")
    if shape == "vega":
        _check_vega(piece)
    elif piece.get("spec") is not None or piece.get("sources") is not None:
        raise BoardError("invalid_piece", "spec y sources van sólo con la forma «vega»")
    if piece.get("sort") is not None and not (isinstance(piece["sort"], dict) and isinstance(piece["sort"].get("by"), str)):
        raise BoardError("invalid_piece", "sort es {by, abs?, desc?}")
    if piece.get("limit") is not None and not (isinstance(piece["limit"], int) and not isinstance(piece["limit"], bool)
                                               and piece["limit"] > 0):
        raise BoardError("invalid_piece", "limit es un entero positivo")


def _check_field(f: dict) -> None:
    if f.get("unit") is not None and f["unit"] not in UNITS:
        raise BoardError("invalid_piece", f"unit desconocida {f['unit']!r}; válidas: {', '.join(UNITS)}")
    if f.get("format") is not None and f["format"] not in FORMATS:
        raise BoardError("invalid_piece", f"format desconocido {f['format']!r}; válidos: {', '.join(FORMATS)}")
    for key in ("unit_from", "label_from"):
        if f.get(key) is not None and not (isinstance(f[key], str) and f[key]):
            raise BoardError("invalid_piece", f"{key} es la ruta (dentro de la misma fila) de donde sale "
                                              f"{'la unidad' if key == 'unit_from' else 'el rótulo'}")


def _walk(node: object):
    """Every (key, value) of a JSON tree."""
    if isinstance(node, dict):
        for k, v in node.items():
            yield k, v
            yield from _walk(v)
    elif isinstance(node, list):
        for v in node:
            yield from _walk(v)


def _check_vega(piece: dict) -> None:
    spec, sources = piece.get("spec"), piece.get("sources") or []
    if isinstance(spec, dict) and any(k in spec for k in _VEGA_SPLIT):
        raise BoardError("invalid_piece", "una pieza es un solo gráfico (mark o layer): para varias vistas, una pieza por "
                                          "vista en la grilla (los números grandes, una pieza aparte)")
    if not isinstance(spec, dict) or not any(k in spec for k in _VEGA_ROOTS):
        raise BoardError("invalid_piece", "«vega» necesita spec: un gráfico de Vega-Lite (mark o layer) sin data de afuera")
    if not isinstance(sources, list) or len(sources) > MAX_SOURCES or not all(
            isinstance(x, dict) and set(x) <= SOURCE_KEYS and isinstance(x.get("name"), str)
            and re.fullmatch(r"[a-z][a-z0-9_]{0,30}", x["name"]) and x["name"] != "main"
            and isinstance(x.get("capability"), str) and isinstance(x.get("rows"), str) and x["rows"] for x in sources):
        raise BoardError("invalid_piece", f"sources es una lista de hasta {MAX_SOURCES} {{name, capability, params, rows}}; "
                                          "name en minúsculas y distinto de «main»")
    names = {"main", *(x["name"] for x in sources)}
    if len(names) != len(sources) + 1:
        raise BoardError("invalid_piece", "dos sources con el mismo name")
    for key, value in _walk(spec):
        if key in _VEGA_BANNED:
            raise BoardError("invalid_piece", f"el spec no lleva {key!r}: los datos vienen de GaleCore (data: {{name}})")
        if key == "data" and not (isinstance(value, dict) and set(value) == {"name"} and value["name"] in names):
            raise BoardError("invalid_piece", f"data es {{\"name\": X}} con X en {', '.join(sorted(names))}; "
                                              "cálculos con transform, no con data")
        if key == "datasets":
            raise BoardError("invalid_piece", "el spec no lleva datasets: los pone el monitor con cada fuente")


def _only_text(spec: object) -> bool:
    """A vega made only of text marks (a figure and its date): it shrinks like a number card."""
    if not isinstance(spec, dict):
        return False
    if isinstance(spec.get("layer"), list):
        return bool(spec["layer"]) and all(_only_text(x) for x in spec["layer"])
    mark = spec.get("mark")
    return (mark.get("type") if isinstance(mark, dict) else mark) == "text"


def min_size(piece: dict) -> tuple[int, int]:
    """Smallest (w, h) in grid cells where the piece still draws well (the monitor uses the same numbers)."""
    shape = piece.get("shape")
    if shape == "candles":
        return 6, 3
    if shape == "numbers":
        return max(3, 2 * len(piece.get("fields") or []) - 1), 2
    if shape == "vega" and _only_text(piece.get("spec")):
        return 2, 2
    if shape == "table":
        return 4, 4   # 4 rows visible whatever the limit (limit <= 5 needs 4; more rows scroll inside)
    return {"line": (3, 3), "number": (3, 2), "list": (4, 3), "gex_profile": (4, 4), "vega": (4, 3)}.get(shape, (3, 2))


_SHAPE_NAME = {"candles": "velas", "numbers": "números", "table": "tabla", "line": "línea", "number": "número",
               "list": "lista", "gex_profile": "perfil de gamma", "vega": "gráfico"}


def _check_layout(layout: object, piece: dict) -> dict:
    """The layout as stored ({x, y, w, h} integers) or a BoardError."""
    keys = ("x", "y", "w", "h")
    if not (isinstance(layout, dict) and set(layout) == set(keys)
            and all(isinstance(layout[k], int) and not isinstance(layout[k], bool) for k in keys)):
        raise BoardError("invalid_layout", "layout es {x, y, w, h}, cuatro enteros")
    x, y, w, h = (layout[k] for k in keys)
    if not (LAYOUT_W[0] <= w <= LAYOUT_W[1] and LAYOUT_H[0] <= h <= LAYOUT_H[1]):
        raise BoardError("invalid_layout", f"w va de {LAYOUT_W[0]} a {LAYOUT_W[1]} y h de {LAYOUT_H[0]} a {LAYOUT_H[1]}")
    if not (0 <= x < GRID_COLUMNS and x + w <= GRID_COLUMNS and y >= 0):
        raise BoardError("invalid_layout", f"la grilla tiene {GRID_COLUMNS} columnas: x de 0 a {GRID_COLUMNS - 1}, "
                                           f"x + w hasta {GRID_COLUMNS} e y desde 0")
    min_w, min_h = min_size(piece)
    if w < min_w or h < min_h:
        raise BoardError("invalid_layout", f"mínimo {min_w}×{min_h} para {_SHAPE_NAME.get(piece.get('shape'), 'esta pieza')}"
                                           f" (pediste {w}×{h})")
    return {k: layout[k] for k in keys}


def _info(what: str, route: dict, refresh: str) -> dict:
    origin = next((o for prefix, o in _ORIGIN_BY_ROUTE.items() if route["path"].startswith(prefix)), "GaleCore")
    return {"what": what, "origin": origin, "refresh": REFRESH_TEXT[refresh]}


def _get(data: object, path: str) -> tuple[object, list[str] | None]:
    """The value at a dotted path (numeric segments index lists); when it does not exist, ``(_MISSING, keys)`` where
    ``keys`` are what that level has."""
    cur = data
    for part in path.split("."):
        if isinstance(cur, dict) and part in cur:
            cur = cur[part]
        elif isinstance(cur, list) and part.isdigit() and int(part) < len(cur):
            cur = cur[int(part)]
        else:
            if isinstance(cur, dict):
                keys = [str(k) for k in cur][:MAX_KEYS_SHOWN]
            elif isinstance(cur, list):
                keys = [str(i) for i in range(min(len(cur), MAX_KEYS_SHOWN))]
            else:
                keys = []
            return _MISSING, keys
    return cur, None


def _down(data: object, path: str | None) -> bool:
    """True when a block on the path came marked as down (``ok: false``, as in the Argentina board when INDEC does
    not answer): its data says nothing about the shape, so the piece is kept and shows the outage when it is drawn."""
    cur = data
    for part in (path or "").split("."):
        if isinstance(cur, dict) and cur.get("ok") is False:
            return True
        if isinstance(cur, dict) and part in cur:
            cur = cur[part]
        elif isinstance(cur, list) and part.isdigit() and int(part) < len(cur):
            cur = cur[int(part)]
        else:
            return False
    return False


def _need_path(data: object, path: str, what: str) -> object:
    value, keys = _get(data, path)
    if value is _MISSING:
        raise BoardError("bad_path", f"{what} {path!r} no existe en la respuesta; en ese nivel hay: "
                                     f"{', '.join(keys) if keys else '(nada: no es un objeto ni una lista)'}",
                         path=path, available=keys)
    return value


def _check_paths(piece: dict, data: object) -> None:
    base = data
    if piece.get("rows"):
        rows = _need_path(data, piece["rows"], "rows")
        if not isinstance(rows, list):
            raise BoardError("bad_path", f"rows {piece['rows']!r} no es una lista en la respuesta", path=piece["rows"],
                             available=None)
        base = rows[0] if rows else None
        group = piece.get("group")
        if group and base is not None:   # rows es la lista de grupos; cada uno trae su lista de filas
            if group.get("label"):
                _need_path(base, group["label"], "group.label")
            inner = _need_list(base, group["rows"], "group.rows")
            base = inner[0] if inner else None
    if base is None:
        return   # an empty list cannot say what a row looks like
    for f in piece.get("fields") or []:
        _need_path(base, f["path"], "el campo")
        for key in ("unit_from", "label_from"):
            if f.get(key):
                _need_path(base, f[key], key)
        for key in ("path", "unit_from"):
            if (f.get("delta") or {}).get(key):
                _need_path(base, f["delta"][key], f"delta.{key}")
    for axis in (piece.get("series") or {}).values():
        _need_path(base, axis, "series")


def _known(capability: str, kb: KnowledgeBase, project_id: str, name: str, need: str) -> None:
    contract = next((c for c in KNOWN_CAPABILITIES if c.capability_id == capability), None)
    if contract is None or _ROUTE_TABLE.get(capability) is None:
        noted = gap_log.add(Path(kb.base), need=need or capability, kind="data",
                            why=f"tablero {project_id}/{name}", instead="no se agregó la pieza", project=project_id)
        raise BoardError("unknown_capability", f"GaleCore no tiene la capacidad {capability!r}; la pieza no se agregó",
                         gap={"id": noted["id"], "count": noted["count"]})


def _ask_source(capability: str, raw: dict, ask: Ask, today: date, label: str | None = None) -> tuple[dict, dict, object, dict]:
    """(params as stored, request, GaleCore's answer, route) of one source; asks GaleCore once."""
    if not isinstance(raw, dict):
        raise BoardError("invalid_piece", "params es un objeto {Nombre: valor}")
    contract = next(c for c in KNOWN_CAPABILITIES if c.capability_id == capability)
    route = _ROUTE_TABLE[capability]
    declared = {p.name.lower() for p in contract.parameters}
    params = dict(raw)
    if "symbol" in raw and "symbol" not in declared and "ticker" in declared:
        params = {("Ticker" if k == "symbol" else k): v for k, v in raw.items()}   # as `galecore get --symbol`
    query = build_query_params(route, params)
    passed = {k.lower() for k in [*params, *query]}
    missing = [p.name for p in contract.parameters if p.required and p.name.lower() not in passed]
    if missing:
        raise BoardError("missing_params", f"faltan parámetros{' de ' + label if label else ''}: {', '.join(missing)}",
                         missing_params=missing, accepted_params=[p.name for p in contract.parameters])

    # Relative dates ("-90d") are kept as they are in the request and resolved to today only to validate.
    source, target = route.get("source_param"), route.get("param_key")
    relative = [target if k == source and target else k for k, v in params.items()
                if isinstance(v, str) and _RELATIVE.match(v)]
    resolved = {k: _relative_date(v, today) if isinstance(v, str) and _RELATIVE.match(v) else v for k, v in params.items()}
    window = route.get("default_window_days")
    if window and not {k.lower() for k in params} & {"from", "to"}:
        query["From"], query["To"] = "-0d", f"+{window}d"
        relative += ["From", "To"]
    request = {"path": route["path"], "query": query}
    if relative:
        request["relative"] = relative
    try:
        data = ask(capability, resolved)
    except Exception as exc:
        first = str(exc).strip().splitlines()[0][:300] if str(exc).strip() else exc.__class__.__name__
        raise BoardError("api_error", f"GaleCore no respondió{' (' + label + ')' if label else ''}: {first}") from exc
    return params, request, data, route


def _need_list(data: object, path: str, what: str) -> list:
    rows = _need_path(data, path, what)
    if not isinstance(rows, list):
        raise BoardError("bad_path", f"{what} {path!r} no es una lista en la respuesta", path=path, available=None)
    return rows


def _prepare(piece: dict, ask: Ask, kb: KnowledgeBase, project_id: str, name: str, today: date,
             what: str | None = None) -> dict:
    """The piece as it is stored (with its ``request``), or a BoardError; calls GaleCore once."""
    if not isinstance(piece, dict):
        raise BoardError("invalid_piece", "la pieza es un objeto JSON")
    extra = sorted(set(piece) - PIECE_KEYS)
    if extra:
        raise BoardError("invalid_piece", f"campos que la pieza no lleva: {', '.join(extra)}")
    capability = piece.get("capability")
    if not isinstance(capability, str) or not capability:
        raise BoardError("invalid_piece", "la pieza necesita capability")
    title = piece.get("title")
    if not isinstance(title, str) or not title.strip():
        raise BoardError("invalid_piece", "la pieza necesita title")
    raw = piece.get("params") or {}
    if not isinstance(raw, dict):
        raise BoardError("invalid_piece", "params es un objeto {Nombre: valor}")
    _known(capability, kb, project_id, name, str(title))
    refresh = piece.get("refresh") or default_refresh(capability)
    if piece.get("shape") == "vega" and refresh == "live":
        refresh = "5m"   # un gráfico calculado se redibuja por tiempo; en vivo es sólo el precio por socket
    stored = {**piece, "title": title.strip(), "refresh": refresh, "capability": capability, "params": dict(raw)}
    stored["id"] = _slug(piece["id"]) if piece.get("id") else _slug(title)
    if not isinstance(piece.get("shape"), str):
        raise BoardError("invalid_piece", f"la pieza necesita shape: {', '.join(SHAPES)}")
    _check_shape(stored)
    if piece.get("layout") is not None:
        stored["layout"] = _check_layout(piece["layout"], stored)
    else:
        stored.pop("layout", None)

    stored["params"], stored["request"], data, route = _ask_source(capability, raw, ask, today)
    if not any(_down(data, p) for p in [stored.get("rows"), *(f.get("path") for f in stored.get("fields") or [])]):
        _check_paths(stored, data)
    if stored.get("sources"):
        sources = []
        for src in stored["sources"]:
            _known(src["capability"], kb, project_id, name, f"{title} · {src['name']}")
            params, request, answer, _ = _ask_source(src["capability"], src.get("params") or {}, ask, today, src["name"])
            if not _down(answer, src["rows"]):
                _need_list(answer, src["rows"], f"rows de {src['name']}")
            sources.append({**src, "params": params, "request": request})
        stored["sources"] = sources
    stored["info"] = _info(what or stored["title"], route, refresh)   # the library says it in Spanish; else the title
    return stored


def _new_board(title: str, about: list[str] | None, from_chat: str | None, serves: str | None) -> dict:
    return {"schema": SCHEMA, "title": title, "about": list(about or []), "from_chat": from_chat, "serves": serves,
            "pieces": [], "version": 1, "updated_at": None}


def _today() -> date:
    return datetime.now(ZoneInfo("America/New_York")).date()


# ── Operations (what the CLI calls) ───────────────────────────────────────────

def new(kb: KnowledgeBase, project_id: str, name: str, *, title: str, about: list[str] | None = None,
        from_chat: str | None = None, serves: str | None = None) -> dict:
    path = _path(kb, project_id, name)
    if path.exists():
        raise BoardError("board_exists", f"ya existe el tablero {path.name.removesuffix(SUFFIX)!r}")
    if not title.strip():
        raise BoardError("invalid_piece", "el tablero necesita title")
    board = _new_board(title.strip(), about, from_chat, serves)
    _write(path, board, backup=False)
    return _result(path, board)


def show(kb: KnowledgeBase, project_id: str, name: str) -> dict:
    return _load(_path(kb, project_id, name), name)


def list_boards(kb: KnowledgeBase, project_id: str) -> dict:
    out = []
    folder = _files_dir(kb, project_id)
    for f in sorted(folder.glob(f"*{SUFFIX}")) if folder.is_dir() else []:
        if not f.resolve().is_relative_to(folder.parent.resolve()):
            continue
        try:
            b = _load(f, f.name)
        except BoardError:
            out.append({"name": f.name.removesuffix(SUFFIX), "title": f.name.removesuffix(SUFFIX), "broken": True})
            continue
        out.append({"name": f.name.removesuffix(SUFFIX), "title": b.get("title"), "about": b.get("about") or [],
                    "version": b.get("version"), "pieces": [p.get("id") for p in b["pieces"]]})
    return {"ok": True, "boards": out}


def _one(kb: KnowledgeBase, project_id: str, name: str, op: dict, ask: Ask | None, today: date | None) -> dict:
    """A single command (add, set, remove, move) goes through apply_ops: the same lock and re-read, so it never
    overwrites what the monitor or the chat saved meanwhile (revisión de Codex, 04/12)."""
    out = apply_ops(kb, project_id, name, [op], ask or (lambda capability, params: None), today=today)
    if out["failed"]:
        bad = out["failed"][0]
        detail = {k: v for k, v in bad.items() if k not in ("i", "op", "id", "error", "message")}
        raise BoardError(bad["error"], bad["message"], **detail)
    return _result(_path(kb, project_id, name), {"version": out["version"],
                                                 "pieces": [{"id": i} for i in out["pieces"]]})


def add_piece(kb: KnowledgeBase, project_id: str, name: str, piece: dict, ask: Ask, today: date | None = None) -> dict:
    if not isinstance(piece, dict):
        raise BoardError("invalid_piece", "la pieza es un objeto JSON")
    return _one(kb, project_id, name, {"op": "add", "piece": piece}, ask, today)


def set_piece(kb: KnowledgeBase, project_id: str, name: str, piece_id: str, piece: dict, ask: Ask,
              today: date | None = None) -> dict:
    if not isinstance(piece, dict):
        raise BoardError("invalid_piece", "la pieza es un objeto JSON")
    return _one(kb, project_id, name, {"op": "set", "id": piece_id, "piece": piece}, ask, today)


def remove_piece(kb: KnowledgeBase, project_id: str, name: str, piece_id: str) -> dict:
    return _one(kb, project_id, name, {"op": "remove", "id": piece_id}, None, None)


def move_piece(kb: KnowledgeBase, project_id: str, name: str, piece_id: str, to: int) -> dict:
    return _one(kb, project_id, name, {"op": "move", "id": piece_id, "to": to}, None, None)


def _memoized(ask: Ask) -> Ask:
    """One call to GaleCore per (capability, resolved params) within a batch; a failure is remembered too."""
    seen: dict[str, tuple[bool, object]] = {}

    def cached(capability: str, params: dict) -> object:
        key = f"{capability}|{json.dumps(params, sort_keys=True, default=str)}"
        if key not in seen:
            try:
                seen[key] = (True, ask(capability, params))
            except Exception as exc:  # noqa: BLE001  (the same failure is replayed to each piece)
                seen[key] = (False, exc)
        ok, value = seen[key]
        if not ok:
            raise value  # type: ignore[misc]
        return value

    return cached


# ── Library (pieces and boards ready to add, no model) ────────────────────────

def library() -> dict:
    """``config/board_library.yaml``: groups of template pieces (``{symbol}`` where the ticker goes) and board templates."""
    data = yaml.safe_load((asset_root() / LIBRARY_PATH).read_text(encoding="utf-8"))
    return {"ok": True, "groups": data.get("groups") or [], "templates": data.get("templates") or []}


def _fill(value: object, symbol: str) -> object:
    if isinstance(value, str):
        return value.replace("{symbol}", symbol)
    if isinstance(value, list):
        return [_fill(v, symbol) for v in value]
    if isinstance(value, dict):
        return {k: _fill(v, symbol) for k, v in value.items()}
    return value


def _library_piece(key: object, symbol: object) -> tuple[dict, str | None]:
    """The library piece ``key`` with its symbol filled in, ready for ``_prepare``, and what it shows."""
    entries = {e["key"]: e for g in library()["groups"] for e in g.get("pieces", [])}
    if not isinstance(key, str) or key not in entries:
        raise BoardError("unknown_library_key", f"no hay una pieza {key!r} en la biblioteca; hay: {', '.join(entries)}")
    entry = entries[key]
    if not entry.get("needs_symbol"):
        return copy.deepcopy(entry["piece"]), entry.get("what")
    if not isinstance(symbol, str) or not re.fullmatch(r"[A-Za-z0-9.^-]{1,12}", symbol.strip()):
        raise BoardError("missing_symbol", f"la pieza {key!r} necesita symbol (un ticker, p. ej. SPY)")
    symbol = symbol.strip().upper()
    return _fill(copy.deepcopy(entry["piece"]), symbol), _fill(entry.get("what"), symbol)   # type: ignore[return-value]


def _apply_layout(op: dict, board: dict) -> str:
    """Positions only, no call to GaleCore; all the items are checked before any is set."""
    items = op.get("items")
    if not isinstance(items, list) or not items or not all(isinstance(i, dict) for i in items):
        raise BoardError("invalid_op", "layout lleva items: lista de {id, x, y, w, h}")
    new = []
    for item in items:
        piece_id = item.get("id")
        if not isinstance(piece_id, str) or not piece_id:
            raise BoardError("invalid_op", "cada item de layout lleva id (texto)")
        piece = board["pieces"][_index(board, piece_id)]
        new.append((piece, _check_layout({k: v for k, v in item.items() if k != "id"}, piece)))
    for piece, layout in new:
        piece["layout"] = layout
    return ", ".join(str(i["id"]) for i in items)


def _apply_op(op: dict, board: dict, ask: Ask, kb: KnowledgeBase, project_id: str, name: str, today: date) -> str:
    """Apply one operation to the in-memory board; returns the id it touched or raises BoardError."""
    kind = op.get("op")
    pieces = board["pieces"]
    if kind == "layout":
        return _apply_layout(op, board)
    if kind in ("add", "add_library"):
        what = None
        if kind == "add_library":
            piece, what = _library_piece(op.get("key"), op.get("symbol"))
        elif isinstance(op.get("piece"), dict):
            piece = op["piece"]
        else:
            raise BoardError("invalid_op", "add lleva piece (objeto JSON)")
        stored = _prepare(piece, ask, kb, project_id, name, today, what)
        if any(p["id"] == stored["id"] for p in pieces):
            raise BoardError("piece_exists", f"ya hay una pieza {stored['id']!r} en el tablero (usá set para cambiarla)")
        pieces.append(stored)
        return stored["id"]
    piece_id = op.get("id")
    if not isinstance(piece_id, str) or not piece_id:
        raise BoardError("invalid_op", f"{kind} lleva id (texto)")
    index = _index(board, piece_id)
    if kind == "set":
        piece = op.get("piece")
        if not isinstance(piece, dict):
            raise BoardError("invalid_op", "set lleva piece (objeto JSON)")
        if piece.get("id") not in (None, piece_id):
            raise BoardError("invalid_piece", f"el id de la pieza ({piece['id']!r}) no coincide con el id {piece_id!r}")
        pieces[index] = _prepare({"layout": pieces[index].get("layout"), **piece, "id": piece_id}, ask, kb, project_id,
                                 name, today)   # a set without layout keeps where the piece was
    elif kind == "remove":
        del pieces[index]
    else:  # move
        to = op.get("to")
        if not isinstance(to, int) or isinstance(to, bool):
            raise BoardError("invalid_op", "move lleva to (entero, 0 = primero)")
        if not 0 <= to < len(pieces):
            raise BoardError("bad_index", f"to va de 0 a {len(pieces) - 1}")
        pieces.insert(to, pieces.pop(index))
    return piece_id


@contextlib.contextmanager
def _locked(path: Path, wait: float = 20.0, stale: float = 60.0):
    """An exclusive lock next to the board while it is re-read, changed and written (chat and monitor apply at once)."""
    lock = path.with_name(path.name + ".lock")
    lock.parent.mkdir(parents=True, exist_ok=True)
    end, mine = time.monotonic() + wait, uuid.uuid4().hex
    while True:
        try:
            fd = os.open(lock, os.O_CREAT | os.O_EXCL | os.O_WRONLY)
            os.write(fd, mine.encode())
            os.close(fd)
            break
        except FileExistsError:
            try:   # left by a process that died: whoever renames it first takes it away, the other keeps waiting
                if time.time() - lock.stat().st_mtime > stale:
                    gone = lock.with_name(f"{lock.name}.{mine}.stale")
                    lock.rename(gone)
                    gone.unlink(missing_ok=True)
                    continue
            except OSError:
                pass
            if time.monotonic() > end:
                raise BoardError("board_busy", "el tablero se está guardando desde otro lado; probá de nuevo") from None
            time.sleep(0.05)
    try:
        yield
    finally:
        try:   # only our own lock: never the one another process took after ours went stale
            if lock.read_text(encoding="utf-8") == mine:
                lock.unlink(missing_ok=True)
        except OSError:
            pass



def _run_ops(board: dict, ops: list, ask: Ask, kb: KnowledgeBase, project_id: str, board_name: str,
             day: date) -> tuple[list[dict], list[dict]]:
    applied: list[dict] = []
    failed: list[dict] = []
    for i, op in enumerate(ops):
        kind = op.get("op") if isinstance(op, dict) else None
        touched = op.get("id") if isinstance(op, dict) and isinstance(op.get("id"), str) else None
        if touched is None and kind == "add" and isinstance(op.get("piece"), dict)                 and isinstance(op["piece"].get("id"), str):
            touched = op["piece"]["id"]
        try:
            if kind not in ("add", "add_library", "set", "remove", "move", "layout"):
                raise BoardError("invalid_op", f"operación desconocida {kind!r}; válidas: add, add_library, set, remove, "
                                               "move, layout"
                                 if isinstance(op, dict) else "cada operación es un objeto JSON")
            touched = _apply_op(op, board, ask, kb, project_id, board_name, day)
            applied.append({"i": i, "op": kind, "id": touched})
        except BoardError as exc:
            entry = {"i": i, "op": kind}
            if touched:
                entry["id"] = touched
            failed.append({**entry, "error": exc.code, "message": exc.message, **exc.detail})
    return applied, failed


def apply_ops(kb: KnowledgeBase, project_id: str, name: str, ops: object, ask: Ask, *, title: str | None = None,
              about: list[str] | None = None, from_chat: str | None = None, serves: str | None = None,
              today: date | None = None) -> dict:
    """Several operations in one go: applied in order on a copy, the failing ones are skipped and reported, and the
    board is written once (one version, one backup) if something applied; a new board where nothing applied is not
    written (a template whose pieces all failed leaves no empty board behind).

    GaleCore is asked first, outside the lock (it can take seconds); then, locked, the board is read again as it is
    now and the same operations run on it with the answers already in hand, so an edit saved meanwhile (the layout
    from the monitor while the chat adds a piece) is kept."""
    if not isinstance(ops, list) or not ops:
        raise BoardError("invalid_ops", "ops es una lista JSON no vacía de operaciones")
    path = _path(kb, project_id, name)
    board_name = path.name.removesuffix(SUFFIX)

    def current() -> tuple[dict, bool]:
        created = not path.exists()
        if created:
            if not title or not title.strip():
                raise BoardError("board_not_found", f"no existe el tablero {board_name!r}; pasá --title para crearlo")
            return _new_board(title.strip(), about, from_chat, serves), True
        board = _load(path, name)
        if title and title.strip():
            board["title"] = title.strip()
        if about is not None:
            board["about"] = list(about)
        if from_chat is not None:
            board["from_chat"] = from_chat
        if serves is not None:
            board["serves"] = serves
        return board, False

    ask, day = _memoized(ask), today or _today()
    _run_ops(current()[0], ops, ask, kb, project_id, board_name, day)   # the slow part: every call to GaleCore
    with _locked(path):
        board, created = current()
        applied, failed = _run_ops(board, ops, ask, kb, project_id, board_name, day)
        if applied:
            _write(path, board, backup=True)
    return {**_result(path, board), "ok": not failed, "created": created and bool(applied), "applied": applied,
            "failed": failed}


def _index(board: dict, piece_id: str) -> int:
    for i, p in enumerate(board["pieces"]):
        if p.get("id") == piece_id:
            return i
    raise BoardError("piece_not_found", f"no hay una pieza {piece_id!r} en el tablero; hay: "
                                        f"{', '.join(str(p.get('id')) for p in board['pieces']) or '(ninguna)'}")
