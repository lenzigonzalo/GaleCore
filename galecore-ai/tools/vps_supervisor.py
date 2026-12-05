r"""Entry point of the VPS supervisor — the Linux equivalent of space_sync.py (WS-0093).

    /srv/galecore/ai/venv/bin/python -B /srv/galecore/ai/galecore-ai/tools/vps_supervisor.py

Runs as a systemd oneshot (galecore-supervisor@<user>.timer, every 5 min). Outside the US session (`supervisor.pass_due`)
it exits at once, without reading GaleCore nor the space (Supabase): BF-0020. In session, with no active rule/reminder
nor SHADOW instance or open position (`anything_to_watch`), it skips the pass and only refreshes the piece (WS-0118). Does the same as the
Windows ``espacio-agentes`` task without the Windows bits (winreg, %LOCALAPPDATA%, schtasks):

1. Builds a KnowledgeBase from $GALECORE_KNOWLEDGE_DIR (per-user on the VPS).
2. Calls supervisor.scan() — reads SHADOW positions from the local API, applies rules, writes alerts.
3. Calls publish_agents() — publishes the supervisor state to the Space (the monitor polls it).
4. Applies responses the trader made in the monitor (apply_requests inside publish_agents).

Errors go to stderr (journald captures them via the systemd unit).
"""

import sys
from datetime import UTC, datetime
from pathlib import Path

REPO = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(REPO / "src"))

from galecore_ai.adapters.galecore_space import SpaceClient
from galecore_ai.adapters.knowledge_base import knowledge_dir
from galecore_ai.adapters.record_store import FileRecordStore, default_records_dir
from galecore_ai.adapters.research_store import FileResearchStore
from galecore_ai.application.knowledge import KnowledgeBase
from galecore_ai.application.space import publish_agents
from galecore_ai.application.supervisor import anything_to_watch, api_reader, pass_due
from galecore_ai.application.tasks import VpsScheduler


def main() -> int:
    if not pass_due(datetime.now(UTC)):
        return 0
    base = knowledge_dir()
    kb = KnowledgeBase(
        base=base,
        records=FileRecordStore(default_records_dir()),
        research=FileResearchStore(base),
    )
    read = api_reader()
    if not anything_to_watch(kb, read, datetime.now(UTC)):
        print("supervisor: sin nada que vigilar, no hay pasada", file=sys.stderr)
        publish_agents(SpaceClient(), kb, VpsScheduler(), side="vps")   # the piece is still published, without a scan
        return 0
    publish_agents(SpaceClient(), kb, VpsScheduler(), supervise=read, side="vps")
    return 0


if __name__ == "__main__":
    sys.exit(main())
