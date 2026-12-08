"""WS-0107 (D-0018): the project's front page, read from what the harness already keeps.

``overview`` answers one question for a project: what runs for it (agents, with their last runs), what watches it
(alerts), which strategies it has, and which files and boards it keeps. Nothing is calculated for the screen beyond
mapping a run's recorded event to a health word; the health of a run is separate from what it found (D-0017 §4).
Chats are listed by the Lab. Read-only.
"""

from __future__ import annotations

import json
from datetime import UTC, datetime
from pathlib import Path

from galecore_ai.application import capital, seguimiento, tasks, watch
from galecore_ai.application.knowledge import KnowledgeBase, KnowledgeError

RUNS_SHOWN = 5
SUMMARY_CHARS = 160
SESSION_SKIP = "outside the US session"      # the one recorded skip that means "it was not due"
FILE_FOLDERS = ("files", "memory")
NOT_FILES = {"registro.json", "readme.md"}
BOARD_SUFFIX = ".board.json"


def _read(path: Path) -> dict | None:
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    return data if isinstance(data, dict) else None


def project_dir(kb: KnowledgeBase, project_id: str) -> Path | None:
    for folder in ("workspaces", "strategies"):
        d = kb.base / folder / project_id
        if (d / "workspace.json").is_file():
            return d
    return None


def project_strategies(meta: dict, project_id: str) -> list[str]:
    """The strategies of a project, as the Lab reads them: the list, or the one of a strategy-type project."""
    if isinstance(meta.get("strategies"), list):
        return list(dict.fromkeys(s for s in meta["strategies"] if isinstance(s, str) and s))
    if meta.get("type") == "strategy":
        name = meta.get("strategyName")
        return [name if isinstance(name, str) and name else project_id]
    return []


def _short(text: object) -> str:
    one = " ".join(str(text or "").split())
    return one if len(one) <= SUMMARY_CHARS else one[:SUMMARY_CHARS - 1] + "…"


def run_of(event: dict) -> dict | None:
    """One recorded event as a run: ``health`` ok | fired | failed | no_data | not_due, and its own words.

    Only the outcomes of a run count (run_finished, run_failed and the skip for being outside the session); starts,
    pauses and skips for another reason (the other side runs it, another run in progress) are not runs."""
    kind, result = event.get("event"), event.get("result")
    at = event.get("at")
    if kind == "run_failed":
        return {"at": at, "health": "failed", "summary": _short(event.get("error") or "falló")}
    if kind == "run_skipped":
        reason = str(event.get("reason") or "")
        return {"at": at, "health": "not_due", "summary": "mercado cerrado"} if SESSION_SKIP in reason else None
    if kind != "run_finished":
        return None
    if result == "ERROR":
        health = "failed"
    elif result in ("INCOMPLETE", "DEGRADED"):
        health = "no_data"
    elif (event.get("scan") or {}).get("findings") or event.get("attention"):
        health = "fired"
    else:
        health = "ok"
    attention = event.get("attention") or []
    text = event.get("reason") or (attention[0] if attention else None) or event.get("research") or event.get("followup") or ""
    return {"at": at, "health": health, "summary": _short(text)}


def _last_runs(kb: KnowledgeBase, task_id: str) -> list[dict]:
    path = kb.base / "tasks" / task_id / "events.jsonl"
    try:
        lines = path.read_text(encoding="utf-8").splitlines()
    except OSError:
        return []
    runs = []
    for line in reversed(lines):
        try:
            event = json.loads(line)
        except ValueError:
            continue
        if (run := run_of(event)) is not None:
            runs.append(run)
            if len(runs) == RUNS_SHOWN:
                break
    return runs


def _agents(kb: KnowledgeBase, project_id: str, strategies: list[str]) -> list[dict]:
    base = kb.base / "tasks"
    out = []
    for d in sorted(p for p in base.iterdir() if (p / "task.json").is_file()) if base.is_dir() else []:
        try:
            t = tasks.load(kb, d.name)
        except Exception:  # noqa: BLE001, S112 - one unreadable task must not hide the others
            continue
        if t.status == "cancelled" or not (t.project == project_id or (t.strategy and t.strategy in strategies)):
            continue
        out.append({"id": t.id, "name": _short(t.objective), "about": t.about, "from_chat": t.from_chat,
                    "serves": t.strategy, "schedule": t.schedule.describe(), "runs_on": t.runs_on, "status": t.status,
                    "runs": _last_runs(kb, t.id)})
    return out


def _alerts(kb: KnowledgeBase, project_id: str, strategies: list[str], now: datetime) -> list[dict]:
    try:
        rules = watch.rules(kb)
        met = watch._met(kb)
    except (KnowledgeError, OSError, ValueError):
        return []
    return [{"id": r.id, "symbol": r.symbol, "metric": r.metric.value, "condition": r.condition.value,
             "threshold": r.threshold, "from_chat": r.from_chat, "serves": r.strategies}
            for r in rules
            if (r.project == project_id or set(r.strategies) & set(strategies))
            and watch.status(kb, r, now, met) == "active"]


def _in_shadow(kb: KnowledgeBase, name: str, running: set[str]) -> bool:
    """True when GaleCore runs (RUNNING) an instance whose hash is that of an approved version of ``name``."""
    for key in kb.strategies.versions():
        if key.split("/")[0] != name:
            continue
        doc = kb.strategies.load(key)
        if doc is not None and doc.spec_hash in running and kb.strategies.load_approval(key):
            return True
    return False


def _strategies(kb: KnowledgeBase, names: list[str], running: set[str] | None = None) -> list[dict]:
    """Each declared strategy. ``mode`` "shadow" when GaleCore runs its approved version (``running`` = the hashes of
    the RUNNING SHADOW instances; None = GaleCore did not say, nothing is marked). A declared strategy without a ficha
    here (the shared copy that does not carry its design) is listed with ``stage`` None and ``shared_without_design``."""
    out = []
    for name in names:
        try:
            doc = seguimiento.latest(kb, name)
        except Exception:  # noqa: BLE001
            doc = None
        if doc is None:
            out.append({"id": name, "name": name, "stage": None, "mode": None, "symbol": None, "from_chat": None,
                        "updated": None, "shared_without_design": True})
            continue
        mode = None
        if (cur := seguimiento.current(kb, name)) is not None:
            if cur["invalidated"] is not None:
                mode = "invalidada"
            elif seguimiento.is_active(kb, name):
                mode = "seguimiento"
        if running and _in_shadow(kb, name, running):
            mode = "shadow"
        c = doc.content
        out.append({"id": name, "name": c.display_name, "stage": c.stage.value, "mode": mode, "symbol": c.symbol or None,
                    "from_chat": doc.from_chat, "updated": doc.recorded_at.isoformat()})
    return out


def _files(folder: Path) -> tuple[list[dict], list[dict]]:
    files, boards = [], []
    for sub in FILE_FOLDERS:
        base = folder / sub
        for f in sorted(base.iterdir()) if base.is_dir() else []:
            if not f.is_file() or f.name.startswith(".") or f.name.lower() in NOT_FILES:
                continue
            try:
                modified = datetime.fromtimestamp(f.stat().st_mtime, UTC).isoformat()
            except OSError:
                continue
            item = {"path": f"{sub}/{f.name}", "name": f.name, "modified": modified, "from_chat": None, "serves": None}
            if sub == "files" and f.name.lower().endswith(BOARD_SUFFIX):
                item["name"] = f.name[:-len(BOARD_SUFFIX)]
                item["kind"] = "board"
                meta = _read(f)
                if meta is None:
                    item.update(title=item["name"], broken=True)
                else:
                    item.update(title=meta.get("title") or item["name"], about=meta.get("about") or [],
                                from_chat=meta.get("from_chat"), serves=meta.get("serves"))
                boards.append(item)
            elif sub == "files" and f.suffix.lower() == ".html":
                boards.append({**item, "kind": "html"})
            else:
                files.append(item)
    return files, boards


def overview(kb: KnowledgeBase, project_id: str, now: datetime | None = None, read=None) -> dict:
    """``read``: GaleCore's reader (supervisor.api_reader()); without it SHADOW is not asked and is declared unknown."""
    now = now or datetime.now(UTC)
    folder = project_dir(kb, project_id)
    if folder is None:
        raise KnowledgeError(f"no project {project_id!r} (needs workspaces/{project_id}/workspace.json)")
    meta = _read(folder / "workspace.json") or {}
    names = project_strategies(meta, project_id)
    files, boards = _files(folder)
    running = capital._running_hashes(read) if read is not None else None   # None: GaleCore did not answer
    out = {"project": project_id, "label": meta.get("label"), "agents": _agents(kb, project_id, names),
           "alerts": _alerts(kb, project_id, names, now), "strategies": _strategies(kb, names, running),
           "files": files, "boards": boards}
    if running is None:
        out["shadow_unknown"] = True
    return out
