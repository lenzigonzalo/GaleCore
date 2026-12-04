"""Entry point that the scheduler runs for a recurring task (GC-AI-0009).

    pythonw.exe -B <checkout>\\tools\\task_runner.py <task-id>          (Windows Task Scheduler)
    python -B <checkout>/tools/task_runner.py <task-id> --vps          (a systemd user timer on the VPS, WS-0119)

The Windows scheduler starts it in C:\\Windows\\system32 with no console, so every path is absolute and nothing is
printed: the result goes to the task's events log and follow-up record in the knowledge base. If even that is
impossible (no knowledge base, broken install), the error is appended to %LOCALAPPDATA%\\GaleCore-AI\\task_runner.log
(on Linux ~/.local/state/galecore-ai/task_runner.log).
"""

import json
import os
import sys
import traceback
from datetime import UTC, datetime
from pathlib import Path

REPO = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(REPO / "src"))


def _fallback_log() -> Path:
    if os.environ.get("LOCALAPPDATA"):
        return Path(os.environ["LOCALAPPDATA"]) / "GaleCore-AI" / "task_runner.log"
    if os.name == "nt":
        return REPO / "GaleCore-AI" / "task_runner.log"
    return Path.home() / ".local" / "state" / "galecore-ai" / "task_runner.log"


def main(argv: list[str]) -> int:
    vps = "--vps" in argv
    task_id = next((a for a in argv if not a.startswith("--")), "")
    try:
        from galecore_ai.adapters.knowledge_base import knowledge_dir
        from galecore_ai.adapters.record_store import FileRecordStore, default_records_dir
        from galecore_ai.adapters.research_store import FileResearchStore
        from galecore_ai.application.knowledge import KnowledgeBase
        from galecore_ai.application.tasks import last_due, load, platform_scheduler, run

        base = knowledge_dir()
        kb = KnowledgeBase(base=base, records=FileRecordStore(default_records_dir()), research=FileResearchStore(base))
        if vps:     # the VPS's own run: the slot is the due time it covers (a script agent's timer)
            now = datetime.now(UTC)
            slot = last_due(load(kb, task_id).schedule, now) or now
            result = run(kb=kb, task_id=task_id, scheduler=platform_scheduler(), invoked_by="vps", slot=slot.isoformat())
        else:
            result = run(kb=kb, task_id=task_id, scheduler=platform_scheduler(), invoked_by="scheduler")
        return 0 if result["status"] in ("OK", "DEGRADED", "SKIPPED") else 1
    except Exception:  # noqa: BLE001 - last resort: never fail silently
        log = _fallback_log()
        log.parent.mkdir(parents=True, exist_ok=True)
        with log.open("a", encoding="utf-8") as fh:
            fh.write(json.dumps({"at": datetime.now(UTC).isoformat(), "task": task_id,
                                 "error": traceback.format_exc()[-1500:]}) + "\n")
        return 2


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
