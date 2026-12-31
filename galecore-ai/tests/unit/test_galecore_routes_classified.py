"""WS-0117: every route GaleCore serves is either connected to the harness or excluded with a reason.

A new endpoint in ``galecore-app`` fails this test until someone decides: connect it (contracts.py + dispatcher.py +
catalog.yaml) or list it in ``config/galecore_routes_excluded.yaml`` with why the harness does not use it.
"""

from __future__ import annotations

import os
import re
import warnings
from pathlib import Path

import pytest
import yaml

from galecore_ai.adapters.galecore_space import SPACE_ROUTES
from galecore_ai.capabilities.dispatcher import _ROUTE_TABLE

AI_ROOT = Path(__file__).resolve().parents[2]
APP_SOURCE = AI_ROOT.parent / "galecore-app" / "source"
EXCLUDED = AI_ROOT / "config" / "galecore_routes_excluded.yaml"

_ROUTE_ATTR = re.compile(r'\[Route\("([^"]*)"\)\]')
# Sin plantilla (`[HttpGet]`), la ruta es la del controlador: también se clasifica.
_HTTP_ATTR = re.compile(r'\[Http(Get|Post|Put|Delete|Patch)(?:\("([^"]*)"|\(\)|(?=[\],(]))')
_CLASS = re.compile(r'\bclass\s+(\w+)Controller\b')


def norm(method: str, path: str) -> str:
    path = re.sub(r"\{[^}]*\}", "{}", "/" + path.strip("/"))
    return f"{method.upper()} {path.lower()}"


def code_routes() -> dict[str, str]:
    """{normalized key: 'METHOD /Path as written'} of every action of every controller (a leading '/' is absolute)."""
    found: dict[str, str] = {}
    controllers = []
    for directory, dirs, files in os.walk(APP_SOURCE):
        dirs[:] = sorted(d for d in dirs if d not in {"bin", "obj", "node_modules", ".git"})
        if Path(directory).name == "Controllers":
            controllers.extend(Path(directory) / f for f in files if f.endswith(".cs"))
    for cs in sorted(controllers):
        text = cs.read_text(encoding="utf-8-sig")
        cls = _CLASS.search(text)
        if not cls:
            continue
        prefix = ""
        before = text[:cls.start()]
        if routes := _ROUTE_ATTR.findall(before):
            prefix = routes[-1].replace("[controller]", cls.group(1))
        for m in _HTTP_ATTR.finditer(text[cls.start():]):
            path = m.group(2) or ""
            full = path if path.startswith("/") else f"{prefix}/{path}"
            found[norm(m.group(1), full)] = f"{m.group(1).upper()} /{full.strip('/')}"
    return found


def connected_routes() -> set[str]:
    table = {norm(r["method"], r["path"]) for r in _ROUTE_TABLE.values()}
    return table | {norm(*r.split(" ", 1)) for r in SPACE_ROUTES}


def excluded() -> dict[str, str]:
    rows = yaml.safe_load(EXCLUDED.read_text(encoding="utf-8")) or []
    return {norm(*row["route"].split(" ", 1)): row["reason"] for row in rows}


pytestmark = pytest.mark.skipif(not APP_SOURCE.is_dir(), reason="galecore-app is not next to galecore-ai")


def test_every_galecore_route_is_connected_or_excluded_with_a_reason():
    code, connected, listed = code_routes(), connected_routes(), excluded()
    assert code, "no controller routes were read: the parser no longer matches the controllers"
    unclassified = sorted(code[k] for k in set(code) - connected - set(listed))
    assert not unclassified, (
        "GaleCore serves routes the harness neither uses nor excludes:\n  " + "\n  ".join(unclassified)
        + "\nConnect each to the harness (capabilities/contracts.py + capabilities/dispatcher.py + config/catalog.yaml), "
        "or add it to galecore-ai/config/galecore_routes_excluded.yaml with `route: \"METHOD /path\"` and `reason:` "
        "(why the harness does not use it).")
    pending = sorted(r for r, why in listed.items() if why.startswith("PENDIENTE"))
    if pending:
        warnings.warn("Read-only routes pending to connect:\n  " + "\n  ".join(f"{r}: {listed[r]}" for r in pending),
                      stacklevel=1)


def test_the_exclusion_list_does_not_rot():
    code, connected = code_routes(), connected_routes()
    gone = sorted(r for r in excluded() if r not in code)
    assert not gone, "excluded routes that no longer exist in GaleCore (remove them from galecore_routes_excluded.yaml):\n  " + "\n  ".join(gone)
    both = sorted(r for r in excluded() if r in connected)
    assert not both, "excluded routes that the harness now uses (remove the exclusion):\n  " + "\n  ".join(both)


def test_every_exclusion_says_why():
    rows = yaml.safe_load(EXCLUDED.read_text(encoding="utf-8")) or []
    assert all(str(r.get("reason", "")).strip() for r in rows)
    assert len({r["route"] for r in rows}) == len(rows), "duplicate routes in the exclusion list"


def test_the_space_adapter_really_calls_what_it_declares():
    src = (AI_ROOT / "src" / "galecore_ai" / "adapters" / "galecore_space.py").read_text(encoding="utf-8")
    for route in SPACE_ROUTES:
        path = route.split(" ", 1)[1]
        pattern = re.sub(r"\\{[^}]*\\}|\{[^}]*\}", r"\{[^}]*\}", re.escape(path).replace(r"\{", "{").replace(r"\}", "}"))
        assert re.search(pattern, src), f"{route} is declared in SPACE_ROUTES but not called"
