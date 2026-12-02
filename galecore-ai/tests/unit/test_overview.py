"""WS-0107 (D-0018): the project's front page reads agents with their runs, alerts, strategies, files and boards."""

from __future__ import annotations

import json

import pytest

from galecore_ai.application import overview, watch
from galecore_ai.application import tasks as t
from galecore_ai.application.knowledge import KnowledgeError
from tests.unit.test_knowledge import NOW, kb  # noqa: F401  (kb is a fixture)
from tests.unit.test_strategy import (  # noqa: F401  (research_ref is a fixture)
    HOST,
    KEY,
    NAME,
    approve,
    research_ref,
    stored,
)
from tests.unit.test_tasks import FakeScheduler, make


def _event(base, task_id, **data):
    path = t._dir(base, task_id) / "events.jsonl"
    with path.open("a", encoding="utf-8") as fh:
        fh.write(json.dumps({"prev": None, **data}) + "\n")


def _workspace(base, pid, **meta):
    d = base.base / "workspaces" / pid
    (d / "files").mkdir(parents=True)
    (d / "memory").mkdir()
    (d / "workspace.json").write_text(json.dumps({"id": pid, "label": pid.upper(), **meta}), encoding="utf-8")
    return d


@pytest.fixture
def populated(kb, research_ref, monkeypatch):  # noqa: F811
    monkeypatch.setenv("GALECORE_CHAT_ID", "chat-1")
    monkeypatch.setenv("GALECORE_PROJECT_ID", "proj-1")
    stored(kb, research_ref)
    d = _workspace(kb, "proj-1", strategies=[NAME])
    (d / "files" / "estudio.md").write_text("x", encoding="utf-8")
    (d / "files" / "tablero.html").write_text("<html></html>", encoding="utf-8")
    (d / "files" / "registro.json").write_text("{}", encoding="utf-8")
    (d / "files" / ".oculto").write_text("x", encoding="utf-8")
    (d / "memory" / "nota.md").write_text("x", encoding="utf-8")
    make(kb, FakeScheduler(), task_id="piso")
    _event(kb, "piso", at="2026-11-30T14:00:00+00:00", event="run_started", invoked_by="scheduler")
    _event(kb, "piso", at="2026-11-30T14:01:00+00:00", event="run_finished", result="OK", followup="f1", attention=[])
    _event(kb, "piso", at="2026-12-01T14:00:00+00:00", event="run_failed", result="FAILED", error="sin dato de SPY")
    _event(kb, "piso", at="2026-12-01T14:15:00+00:00", event="run_finished", result="DEGRADED", attention=["precio cerca"])
    _event(kb, "piso", at="2026-12-01T14:30:00+00:00", event="run_skipped",
           reason="outside the US session (09:30-16:00 New York, Mon-Fri)")
    _event(kb, "piso", at="2026-12-01T14:45:00+00:00", event="run_skipped", reason="corre en la PC")
    watch.add(kb, symbol="SPY", metric="price", condition="below", threshold=700, words="avisame", prompt="p", now=NOW)
    monkeypatch.setenv("GALECORE_PROJECT_ID", "proj-9")     # another project's rule and task
    watch.add(kb, symbol="QQQ", metric="price", condition="below", threshold=500, words="avisame", prompt="p", now=NOW)
    other = json.loads((t._dir(kb, "piso") / "task.json").read_text(encoding="utf-8"))
    other.update(id="ajena", strategy=None, project="proj-9")
    (t._dir(kb, "ajena")).mkdir()
    (t._dir(kb, "ajena") / "task.json").write_text(json.dumps(other), encoding="utf-8")
    return kb


def test_agents_of_the_project_with_their_last_runs(populated):
    out = overview.overview(populated, "proj-1", now=NOW)
    assert [a["id"] for a in out["agents"]] == ["piso"]
    a = out["agents"][0]
    assert (a["serves"], a["runs_on"], a["status"]) == (NAME, "pc", "active")
    assert a["schedule"] and a["name"]
    assert [(r["health"], r["at"][:16]) for r in a["runs"]] == [
        ("not_due", "2026-12-01T14:30"), ("no_data", "2026-12-01T14:15"), ("failed", "2026-12-01T14:00"),
        ("ok", "2026-11-30T14:01")]
    assert a["runs"][2]["summary"] == "sin dato de SPY"


def test_health_is_separate_from_what_the_run_found():
    run = overview.run_of
    assert run({"event": "run_finished", "result": "OK", "scan": {"findings": ["SPY"]}})["health"] == "fired"
    assert run({"event": "run_finished", "result": "OK", "scan": {"findings": []}, "reason": "sin hallazgo"})["health"] == "ok"
    assert run({"event": "run_finished", "result": "OK", "attention": ["algo"]})["summary"] == "algo"
    assert run({"event": "run_finished", "result": "ERROR"})["health"] == "failed"
    assert run({"event": "run_finished", "result": "INCOMPLETE", "reason": "falta dato"})["health"] == "no_data"
    assert run({"event": "run_started"}) is None and run({"event": "paused"}) is None


def test_only_the_projects_alerts_strategies_files_and_boards(populated):
    out = overview.overview(populated, "proj-1", now=NOW)
    assert [(r["symbol"], r["threshold"], r["from_chat"]) for r in out["alerts"]] == [("SPY", 700.0, "chat-1")]
    s = out["strategies"][0]
    assert (s["id"], s["stage"], s["mode"], s["from_chat"]) == (NAME, "complete", None, "chat-1")
    assert s["updated"] and s["name"]
    assert sorted(f["path"] for f in out["files"]) == ["files/estudio.md", "memory/nota.md"]
    assert [b["path"] for b in out["boards"]] == ["files/tablero.html"]
    assert out["boards"][0]["from_chat"] is None and out["boards"][0]["modified"]
    assert out["boards"][0]["kind"] == "html"


def test_an_unknown_project_is_refused(kb):  # noqa: F811
    with pytest.raises(KnowledgeError):
        overview.overview(kb, "nada")


def _approved(kb, research_ref):  # noqa: F811
    doc, _ = stored(kb, research_ref)
    approve(kb=kb, key=KEY, spec_hash=doc.spec_hash, owner_words="Apruebo la 1.0.3 para SHADOW", host=HOST, now=NOW)
    _workspace(kb, "p", strategies=[NAME])
    return doc


def _reader(instances):
    def read(path):
        if isinstance(instances, Exception):
            raise instances
        return instances
    return read


def test_shadow_only_with_a_running_instance_of_the_approved_hash(kb, research_ref):  # noqa: F811
    doc = _approved(kb, research_ref)
    running = [{"mode": "SHADOW", "lifecycleState": "RUNNING", "versionHash": doc.spec_hash}]
    assert overview.overview(kb, "p", read=_reader(running))["strategies"][0]["mode"] == "shadow"
    other = [{"mode": "SHADOW", "lifecycleState": "RUNNING", "versionHash": "otro"}]
    stopped = [{"mode": "SHADOW", "lifecycleState": "STOPPED", "versionHash": doc.spec_hash}]
    for instances in (other, stopped, []):
        out = overview.overview(kb, "p", read=_reader(instances))
        assert out["strategies"][0]["mode"] is None and "shadow_unknown" not in out


def test_unapproved_version_is_not_shadow_even_with_the_same_hash(kb, research_ref):  # noqa: F811
    doc, _ = stored(kb, research_ref)
    _workspace(kb, "p", strategies=[NAME])
    running = [{"mode": "SHADOW", "lifecycleState": "RUNNING", "versionHash": doc.spec_hash}]
    assert overview.overview(kb, "p", read=_reader(running))["strategies"][0]["mode"] is None


def test_galecore_down_does_not_fail_and_is_declared(kb, research_ref):  # noqa: F811
    _approved(kb, research_ref)
    out = overview.overview(kb, "p", read=_reader(OSError("sin GaleCore")))
    assert out["shadow_unknown"] is True and out["strategies"][0]["mode"] is None
    assert overview.overview(kb, "p")["shadow_unknown"] is True


def test_declared_strategy_without_a_ficha_is_listed_as_shared_without_design(kb):  # noqa: F811
    _workspace(kb, "p", strategies=["reversion_contagio"])
    s = overview.overview(kb, "p")["strategies"][0]
    assert (s["id"], s["stage"], s["mode"], s["shared_without_design"]) == ("reversion_contagio", None, None, True)
