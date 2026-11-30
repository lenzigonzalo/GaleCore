"""WS-0073 AC-6: `skill run` for scheduled agents (only their own skill) and the record of every run."""

from __future__ import annotations

import argparse
import json
from pathlib import Path

import pytest

from galecore_ai.adapters import cli
from galecore_ai.application import model_run as mr
from galecore_ai.application import skill_run as sr
from galecore_ai.application.catalog_check import _schedule_problems, cli_commands, own_script
from galecore_ai.harness.catalog import load_catalog

DEMO = Path(__file__).resolve().parents[1] / "fixtures" / "skills" / "demo-folder"


def test_a_flow_may_only_run_a_script_of_its_own_skill_folder():
    """No platform skill with scripts is schedulable now: the guard is checked on a copy of an entry (BF-0024)."""
    commands = cli_commands(cli.build_parser())
    base = load_catalog().get("scheduled_report").model_copy(update={"skill": "skills/strategy-design/SKILL.md"})
    mine = base.model_copy(update={"flow": ["skill run strategy-design check_propuesta.py"]})
    assert own_script(mine, mine.flow[0].split()) == "check_propuesta.py"
    assert not [p for p in _schedule_problems(mine, commands) if "own skill folder" in p]
    for line in ("skill run alert-analysis calc.py", "skill run strategy-design ../otro.py",
                 "skill run strategy-design no_existe.py"):
        bad = base.model_copy(update={"flow": [line]})
        assert own_script(bad, line.split()) is None
        assert any("own skill folder" in p for p in _schedule_problems(bad, commands)), line
    assert not [r for r in mr.allowed_tools(load_catalog().get("scheduled_report"), commands) if "skill run" in r]


def _run_cli(monkeypatch, tmp_path, script, run_dir=None):
    monkeypatch.setattr(cli, "knowledge_dir", lambda: tmp_path)
    def fake_skill_dir(ref):
        if ref != "demo-folder":
            raise sr.SkillRunError(f"No skill {ref!r} in the catalog")
        return DEMO
    monkeypatch.setattr(sr, "skill_dir", fake_skill_dir)
    if run_dir:
        monkeypatch.setenv(sr.RUN_DIR_ENV, str(run_dir))
    else:
        monkeypatch.delenv(sr.RUN_DIR_ENV, raising=False)
    skill = "demo-folder" if script != "otra" else "otra-skill"
    with pytest.raises(SystemExit) as stop:
        cli._cmd_skill(argparse.Namespace(skill=skill, script=script if script != "otra" else "x.py",
                                          script_args=["2", "3"] if script == "calc.py" else [], timeout=30))
    return stop.value.code


def test_an_agent_run_is_recorded_with_the_file_hash(monkeypatch, tmp_path):
    run_dir = tmp_path / "runs" / "swing-agente" / "20261101T120000Z"
    assert _run_cli(monkeypatch, tmp_path, "calc.py", run_dir) == 0
    [row] = [json.loads(x) for x in (tmp_path / sr.RUNS_FILE).read_text(encoding="utf-8").splitlines()]
    assert row["by"] == "agent:swing-agente" and row["skill"] == "demo-folder" and row["script"] == "calc.py"
    assert row["ok"] and row["exit_code"] == 0 and row["args"] == ["2", "3"] and row["error"] is None
    import hashlib
    assert row["sha256"] == hashlib.sha256((DEMO / "scripts" / "calc.py").read_bytes()).hexdigest()
    assert row["duration_ms"] >= 0 and row["at"]


def test_a_failing_script_leaves_a_record_with_its_error(monkeypatch, tmp_path):
    assert _run_cli(monkeypatch, tmp_path, "falla.py", tmp_path / "runs" / "a1" / "s") != 0
    row = json.loads((tmp_path / sr.RUNS_FILE).read_text(encoding="utf-8").splitlines()[0])
    assert not row["ok"] and row["exit_code"] == 3 and "salió mal" in row["error"] and row["by"] == "agent:a1"


def test_a_refused_run_is_recorded_too_and_chat_is_told_apart(monkeypatch, tmp_path):
    assert _run_cli(monkeypatch, tmp_path, "otra") != 0
    row = json.loads((tmp_path / sr.RUNS_FILE).read_text(encoding="utf-8").splitlines()[0])
    assert not row["ok"] and row["by"] == "chat" and row["sha256"] is None and "otra-skill" in row["error"]
