"""Script agents (WS-0119): a skill's script run on a schedule with no model; the systemd user scheduler of the VPS."""

# ruff: noqa: F811
from __future__ import annotations

import json
import os
from datetime import UTC, datetime
from pathlib import Path

import pytest
from pydantic import ValidationError

from galecore_ai.application import space
from galecore_ai.application import supervisor as sv
from galecore_ai.application import task_service as svc
from galecore_ai.application import tasks as t
from galecore_ai.contracts.supervision import NEEDS_DECISION, AlertKind
from galecore_ai.contracts.task import ScriptSpec, TaskDefinition
from tests.unit.test_knowledge import kb  # noqa: F401  (kb is a fixture)
from tests.unit.test_tasks import DAILY, FakeScheduler

NY = "America/New_York"
WEEKDAYS = t.Schedule(frequency="weekdays", time="16:30", timezone=NY)
T0 = datetime(2026, 9, 28, 12, 0, tzinfo=UTC)
DUE = datetime(2026, 9, 28, 21, 0, tzinfo=UTC)       # 17:00 NY, after the 16:30 slot
SPEC = ScriptSpec(skill="gld-ief", script="ratio.py", args=["--ventana", "50"])


class Boom:
    """A model client that must never be used: a script agent runs with no model."""

    def __getattr__(self, name):
        raise AssertionError("a script agent never calls a model")


def make(kb, sch, **kw):
    args = {"task_id": "ratio-oro-bonos", "strategy": None, "objective": "Ratio GLD/IEF contra su media de 50",
            "expected_result": "estado y valores", "sources": [], "schedule": WEEKDAYS, "prompt": "Programalo",
            "now": T0, "runs_on": "vps", "script": SPEC}
    args.update(kw)
    return t.create(kb=kb, scheduler=sch, **args)


def script_json(**kw):
    body = {"estado": "evaluado", "valores": {"ratio": 1.23, "media_50": 1.2, "nota": "ok", "lista": [1, 2]},
            "avisos": [{"id": "cruce-2026-09-28", "titulo": "El ratio cruzó su media"},
                       {"id": "maximo-2026-09-28", "titulo": "Máximo de 50 ruedas"}], **kw}
    return {"ok": True, "version": "v1", "result": body}


def run(kb, runner, publish=None, now=DUE, **kw):
    published = []
    out = t.run(kb=kb, task_id="ratio-oro-bonos", now=now, commit=False, invoked_by="vps", slot=now.isoformat(),
                client=Boom(), script_runner=runner, publish=publish or (lambda *a: published.append(a)), **kw)
    return out, published


# ── contract ─────────────────────────────────────────────────────


def test_script_spec_validates_its_fields():
    assert ScriptSpec(skill="gld-ief", script="ratio.py").timeout_s == 120
    for bad in ({"skill": "Gld", "script": "a.py"}, {"skill": "a", "script": "sub/a.py"}, {"skill": "a", "script": "a.sh"},
                {"skill": "a", "script": "a.py", "args": ["x"] * 11}, {"skill": "a", "script": "a.py", "args": ["x" * 201]},
                {"skill": "a", "script": "a.py", "timeout_s": 9}, {"skill": "a", "script": "a.py", "timeout_s": 601},
                {"skill": "a", "script": "a.py", "extra": 1}):
        with pytest.raises(ValidationError):
            ScriptSpec(**bad)


def _definition(**kw):
    base = {"kind": "skill_script", "id": "x", "objective": "o", "sources": ["s"], "expected_result": "e",
            "schedule": WEEKDAYS, "created_at": T0, "updated_at": T0, "created_by_prompt": "p", "scheduler_name": "GaleCore-AI\\x",
            "code_path": ".", "script": SPEC}
    return TaskDefinition(**{**base, **kw})


def test_a_script_task_has_no_model_tools_scan_strategy_or_on_use():
    assert _definition().script.ref == "gld-ief/ratio.py"
    for bad in ({"kind": "scheduled_report"}, {"model": "haiku"}, {"tools": ["Read"]}, {"result_slug": "x"},
                {"strategy": "s"}, {"schedule": t.Schedule(frequency="on_use", minutes=60, timezone=NY)}):
        with pytest.raises(ValidationError):
            _definition(**bad)


# ── the systemd user scheduler ───────────────────────────────────


class FakeSystemctl(t.SystemdUserScheduler):
    def __init__(self, unit_dir, fail=False):
        super().__init__(unit_dir)
        self.calls: list[list[str]] = []
        self.fail = fail

    def _run(self, args, check=True):
        self.calls.append(args)
        if self.fail and check:
            raise t.TaskError(f"{t.NO_SYSTEMD_TEXT} (systemctl --user {args[0]}: Failed to connect to bus)")
        return "ActiveState=active\nNextElapseUSecRealtime=Mon 2026-09-28 16:30:00 EDT\nLastTriggerUSec=n/a" if args[0] == "show" else ""


NAME = "GaleCore-AI\\ratio-oro-bonos"


def _timer(sd, name=NAME):
    return sd._paths(name)[1].read_text(encoding="utf-8")


@pytest.mark.parametrize("schedule, expected", [
    (t.Schedule(frequency="daily", time="08:00", timezone=NY), "OnCalendar=*-*-* 08:00:00 America/New_York\nPersistent=true\n"),
    (WEEKDAYS, "OnCalendar=Mon..Fri *-*-* 16:30:00 America/New_York\nPersistent=true\n"),
    (t.Schedule(frequency="days", days=["wed", "mon"], time="09:15", timezone="Europe/Madrid"),
     "OnCalendar=Mon,Wed *-*-* 09:15:00 Europe/Madrid\nPersistent=true\n"),
    (t.Schedule(frequency="market_hours", minutes=30, timezone=NY), "OnCalendar=Mon..Fri *-*-* 09..15:00/30:00 America/New_York\nPersistent=true\n"),
    (t.Schedule(frequency="every_minutes", minutes=45, timezone=NY), "OnBootSec=1min\nOnUnitActiveSec=45min\n"),
])
def test_systemd_unit_files_per_frequency(tmp_path, schedule, expected):
    sd = FakeSystemctl(tmp_path)
    sd.create(NAME, ["/venv/bin/python", "-B", "/x y/tools/task_runner.py", "ratio-oro-bonos", "--vps"], schedule, None)
    timer, service = _timer(sd), sd._paths(NAME)[0].read_text(encoding="utf-8")
    assert expected in timer and "AccuracySec=30s" in timer and "WantedBy=timers.target" in timer
    assert ("Persistent" in timer) == (schedule.frequency != "every_minutes")
    assert (tmp_path / "galecore-task-ratio-oro-bonos.timer").is_file()
    assert "Type=oneshot" in service and "TimeoutStartSec=900" in service
    assert "ExecStart=/venv/bin/python -B '/x y/tools/task_runner.py' ratio-oro-bonos --vps\n" in service
    assert sd.calls == [["daemon-reload"], ["enable", "--now", "galecore-task-ratio-oro-bonos.timer"]]


def test_systemd_refuses_what_it_cannot_schedule(tmp_path):
    sd = FakeSystemctl(tmp_path)
    with pytest.raises(t.TaskError, match="hora"):
        sd.create(NAME, ["x"], t.Schedule(frequency="on_use", minutes=60, timezone=NY), None)
    with pytest.raises(t.TaskError, match="divide la hora"):
        sd.create(NAME, ["x"], t.Schedule(frequency="market_hours", minutes=90, timezone=NY), None)
    assert list(tmp_path.iterdir()) == [] and sd.calls == []


def test_systemd_enable_disable_delete_and_query(tmp_path):
    sd = FakeSystemctl(tmp_path)
    assert sd.query(NAME) == {"registered": False}
    sd.create(NAME, ["x"], WEEKDAYS, None)
    sd.calls.clear()
    sd.set_enabled(NAME, False)
    sd.set_enabled(NAME, True)
    assert sd.calls == [["disable", "--now", "galecore-task-ratio-oro-bonos.timer"],
                        ["enable", "--now", "galecore-task-ratio-oro-bonos.timer"]]
    assert sd.query(NAME) == {"registered": True, "status": "active", "next_run": "Mon 2026-09-28 16:30:00 EDT",
                              "last_run": "n/a"}
    sd.calls.clear()
    sd.delete(NAME)
    assert sd.calls == [["disable", "--now", "galecore-task-ratio-oro-bonos.timer"], ["daemon-reload"]]
    assert list(tmp_path.iterdir()) == [] and sd.query(NAME) == {"registered": False}
    sd.delete(NAME)                       # already gone: fine


def test_systemctl_failure_says_the_agent_is_created_but_not_scheduled(tmp_path):
    with pytest.raises(t.TaskError, match="creado pero sin agendar.*loginctl enable-linger.*systemd/user"):
        FakeSystemctl(tmp_path, fail=True).create(NAME, ["x"], WEEKDAYS, None)
    missing = t.SystemdUserScheduler(tmp_path, systemctl=str(tmp_path / "no-such-systemctl"))   # the real _run
    with pytest.raises(t.TaskError, match="creado pero sin agendar"):
        missing.create(NAME, ["x"], WEEKDAYS, None)


# ── create and the scheduler calls ───────────────────────────────


def test_create_a_script_task_registers_it_on_the_vps_side_too(kb):
    sch = FakeScheduler()
    task = make(kb, sch)
    assert task.kind == "skill_script" and task.runs_on == "vps" and task.local_time is None and task.model is None
    assert task.sources == ["skill gld-ief"] and task.allowed == ["script gld-ief/ratio.py sin modelo: sólo lectura, hasta 120 s"]
    cmd = sch.tasks[task.scheduler_name]["command"]
    assert cmd[-3].endswith("task_runner.py") and cmd[-2:] == ["ratio-oro-bonos", "--vps"]
    assert t.list_tasks(kb)[0]["script"] == "gld-ief/ratio.py"
    assert t.load(kb, task.id).script == SPEC
    status = t.status(kb=kb, scheduler=sch, task_id=task.id, now=T0)
    assert status["script"] == "gld-ief/ratio.py" and status["scheduler"]["registered"] is True


def test_create_with_a_failing_scheduler_saves_logs_and_says_not_scheduled(kb):
    class Broken(FakeScheduler):
        def create(self, *a):
            raise t.TaskError(t.NO_SYSTEMD_TEXT)

    with pytest.raises(t.TaskNotScheduled, match="creado pero sin agendar"):
        make(kb, Broken())
    assert t.load(kb, "ratio-oro-bonos").script == SPEC
    assert [e["event"] for e in t.events(kb, "ratio-oro-bonos")] == ["created", "scheduler_error"]


def test_script_tasks_refuse_model_options_and_on_use(kb):
    sch = FakeScheduler()
    for kw in ({"model": "haiku"}, {"tools": ["Read"]}, {"strategy": "x"}, {"capability": "scheduled_report"}):
        with pytest.raises(t.TaskError, match="sin modelo"):
            make(kb, sch, **kw)
    with pytest.raises(t.TaskError, match="hora"):
        make(kb, sch, schedule=t.Schedule(frequency="on_use", minutes=60, timezone=NY))
    assert sch.calls == []


def test_pause_resume_cancel_and_frequency_of_a_script_task_call_the_scheduler(kb):
    sch = FakeScheduler()
    make(kb, sch)
    sch.calls.clear()
    t.pause(kb=kb, scheduler=sch, task_id="ratio-oro-bonos", prompt="p", now=T0)
    t.resume(kb=kb, scheduler=sch, task_id="ratio-oro-bonos", prompt="p", now=T0)
    t.set_frequency(kb=kb, scheduler=sch, task_id="ratio-oro-bonos", schedule=DAILY, prompt="p", now=T0)
    assert [c[0] for c in sch.calls] == ["enabled", "enabled", "create"]
    assert sch.calls[0][2] is False and sch.calls[1][2] is True
    t.cancel(kb=kb, scheduler=sch, task_id="ratio-oro-bonos", prompt="p", now=T0)
    assert sch.calls[-1] == ("delete", "GaleCore-AI\\ratio-oro-bonos")
    with pytest.raises(t.TaskError, match="cancelled"):
        t.pause(kb=kb, scheduler=sch, task_id="ratio-oro-bonos", prompt="p", now=T0)


def test_a_vps_task_without_script_still_never_calls_the_scheduler(kb):
    sch = FakeScheduler()
    t.create(kb=kb, scheduler=sch, task_id="resumen", strategy=None, objective="Resumen", expected_result="x",
             sources=["GaleCore"], schedule=WEEKDAYS, prompt="p", now=T0, capability="scheduled_report", runs_on="vps")
    t.pause(kb=kb, scheduler=sch, task_id="resumen", prompt="p", now=T0)
    t.resume(kb=kb, scheduler=sch, task_id="resumen", prompt="p", now=T0)
    t.cancel(kb=kb, scheduler=sch, task_id="resumen", prompt="p", now=T0)
    assert sch.calls == []


def test_a_script_task_cannot_be_moved_to_the_other_side(kb):
    sch = FakeScheduler()
    make(kb, sch)
    with pytest.raises(t.TaskError, match="agente de script corre en el lado donde se creó"):
        t.move(kb=kb, scheduler=sch, task_id="ratio-oro-bonos", to="pc", prompt="p", now=T0)


def test_tick_ignores_script_tasks(kb, tmp_path):
    make(kb, FakeScheduler())
    ran = []
    done = svc.tick(kb, now=DUE, directory=tmp_path / "slots", runner=lambda **kw: ran.append(kw) or {"status": "OK"})
    assert done == [] and ran == []


# ── the run ──────────────────────────────────────────────────────


def _alerts(kb):
    return sorted((a for a in sv.alerts(kb) if a.kind == AlertKind.SCRIPT), key=lambda a: a.key)


def test_run_ok_leaves_latest_event_and_one_alert_per_notice(kb):
    make(kb, FakeScheduler())
    seen = []
    out, published = run(kb, lambda task: seen.append(task.script.ref) or script_json())
    assert out["status"] == "OK" and seen == ["gld-ief/ratio.py"]
    ev = next(e for e in t.events(kb, "ratio-oro-bonos") if e["event"] == "run_finished")
    assert ev["script"] == "gld-ief/ratio.py" and ev["version"] == "v1" and ev["estado"] == "evaluado"
    assert ev["valores"] == {"ratio": 1.23, "media_50": 1.2, "nota": "ok"}          # a list is not a flat value
    assert [a["id"] for a in ev["avisos"]] == ["cruce-2026-09-28", "maximo-2026-09-28"] and ev["invoked_by"] == "vps"
    latest = (kb.base / "tasks" / "ratio-oro-bonos" / "LATEST.md").read_text(encoding="utf-8")
    assert "| ratio | 1.23 |" in latest and "El ratio cruzó su media" in latest and "Vigencia" in latest
    alerts = _alerts(kb)
    assert [a.key for a in alerts] == ["script:ratio-oro-bonos:cruce-2026-09-28", "script:ratio-oro-bonos:maximo-2026-09-28"]
    first = next(a for a in alerts if a.key.endswith("cruce-2026-09-28"))
    assert first.options == ["visto"] and first.motivo == "El ratio cruzó su media" and first.position_id == "ratio-oro-bonos"
    assert first.dato == {"ratio": 1.23, "media_50": 1.2, "nota": "ok"} and first.sources == ["skill:gld-ief/ratio.py"]
    assert first.regla == "Skill gld-ief, script ratio.py (versión v1)" and first.id.startswith("2026-09-28-script-ratio-oro-bonos-")
    assert first.strategy_ref is None and first.instance_id == "" and first.kind not in NEEDS_DECISION
    assert sv.CATEGORY[AlertKind.SCRIPT] == "mercado"
    assert len(published) == 1 and published[0][2] == "vps"                         # published right away


def test_a_second_run_with_the_same_ids_raises_no_new_alerts(kb):
    make(kb, FakeScheduler())
    run(kb, lambda task: script_json())
    before = len(_alerts(kb))
    out, _ = run(kb, lambda task: script_json(), now=datetime(2026, 9, 29, 21, 0, tzinfo=UTC))
    assert out["status"] == "OK" and before == 2 and len(_alerts(kb)) == 2
    run(kb, lambda task: script_json(avisos=[{"id": "nuevo-2026-09-30", "titulo": "Otro"}]),
        now=datetime(2026, 9, 30, 21, 0, tzinfo=UTC))
    assert len(_alerts(kb)) == 3


def test_sin_evaluar_is_degraded_with_one_failure_alert_per_day(kb):
    make(kb, FakeScheduler())
    bad = {"ok": True, "version": "v1", "result": {"estado": "sin evaluar", "valores": {}}}
    out, _ = run(kb, lambda task: bad)
    assert out["status"] == "DEGRADED"
    run(kb, lambda task: bad, now=datetime(2026, 9, 28, 21, 30, tzinfo=UTC))
    alerts = _alerts(kb)
    assert len(alerts) == 1 and alerts[0].key == "script:ratio-oro-bonos:falla:2026-09-28"
    assert alerts[0].motivo == "El agente ratio-oro-bonos corrió pero no pudo evaluar" and alerts[0].dato["resultado"] == "DEGRADED"
    run(kb, lambda task: bad, now=datetime(2026, 9, 29, 21, 0, tzinfo=UTC))
    assert len(_alerts(kb)) == 2


def test_ok_false_or_no_json_is_failed_with_an_alert(kb):
    make(kb, FakeScheduler())
    out, _ = run(kb, lambda task: {"ok": False, "error": "timeout after 120s", "version": None})
    assert out["status"] == "FAILED"
    alert = _alerts(kb)[0]
    assert alert.motivo == "El agente ratio-oro-bonos no pudo correr su script" and alert.dato["error"] == "timeout after 120s"
    assert [e["event"] for e in t.events(kb, "ratio-oro-bonos")][-1] == "run_failed"
    out, _ = run(kb, lambda task: {"ok": True, "version": "v1"}, now=datetime(2026, 9, 29, 21, 0, tzinfo=UTC))   # no JSON from the script
    assert out["status"] == "FAILED" and "no devolvió JSON" in out["error"]
    out, _ = run(kb, lambda task: (_ for _ in ()).throw(RuntimeError("se rompió")), now=datetime(2026, 9, 30, 21, 0, tzinfo=UTC))
    assert out["status"] == "FAILED" and "RuntimeError: se rompió" in out["error"]


def test_a_failed_publication_is_an_event_and_does_not_change_the_result(kb):
    make(kb, FakeScheduler())

    def broken(*a):
        raise OSError("sin red")

    out, _ = run(kb, lambda task: script_json(), publish=broken)
    assert out["status"] == "OK"
    events = t.events(kb, "ratio-oro-bonos")
    assert [e["event"] for e in events][-2:] == ["run_finished", "publish_failed"] and "sin red" in events[-1]["error"]
    assert len(_alerts(kb)) == 2


def test_default_script_runner_builds_the_cli_call(kb, monkeypatch):
    task = make(kb, FakeScheduler())
    seen = {}

    class Done:
        returncode, stdout, stderr = 0, json.dumps({"ok": True, "result": {"estado": "ok"}}), ""

    def fake(cmd, **kw):
        seen.update(cmd=cmd, **kw)
        return Done()

    monkeypatch.setattr(t.subprocess, "run", fake)
    assert t.default_script_runner(task)["ok"] is True
    assert seen["cmd"][1:] == ["-B", "-m", "galecore_ai.adapters.cli", "skill", "run", "--timeout", "120", "gld-ief",
                               "ratio.py", "--ventana", "50"]
    assert seen["cwd"] == Path(task.code_path) and seen["timeout"] == 180
    assert seen["env"]["PYTHONPATH"].split(os.pathsep)[0] == str(Path(task.code_path) / "src")


# ── what the monitor sees ────────────────────────────────────────


def test_agent_state_of_a_script_agent_and_publication_of_its_alerts(kb):
    make(kb, FakeScheduler())
    run(kb, lambda task: script_json())
    state = space.agent_state(kb, "ratio-oro-bonos", DUE)
    assert state["script"] == "gld-ief/ratio.py" and state["model"] is None and state["model_editable"] is False
    assert state["tools"] is None and state["state"] == "CURRENT" and "El ratio cruzó su media" in state["findings"]
    assert state["last_run"]["estado"] == "evaluado" and "Estado: evaluado" in state["history"][0]["findings"]
    pieces = space.local_pieces(kb, DUE, side="vps")
    assert [p["key"] for p in pieces if p["kind"] == "agent"] == ["ratio-oro-bonos"]


def test_watch_piece_refreshes_the_alerts_from_the_local_record(kb):
    make(kb, FakeScheduler())
    old = {"id": "supervisor", "capability": "supervisor", "status": "active", "alerts": [{"id": "viejo"}], "names": {}}
    item = {"title": "Avisos", "content": json.dumps(old), "visibility": "private"}
    assert json.loads(space._watch_piece(kb, item, DUE)["content"])["alerts"] == []
    run(kb, lambda task: script_json())
    content = json.loads(space._watch_piece(kb, item, DUE)["content"])
    assert {a["kind"] for a in content["alerts"]} == {"script"} and len(content["alerts"]) == 2
    assert content["alerts"][0]["category"] == "mercado" and content["alerts"][0]["needs_decision"] is False
    assert "analyses" in content


# ── CLI ──────────────────────────────────────────────────────────


def _cli(monkeypatch, capsys, *argv):
    from galecore_ai.adapters import cli

    monkeypatch.setattr("sys.argv", ["galecore-ai", "task", *argv])
    with pytest.raises(SystemExit) as exit_:
        cli.main()
    return exit_.value.code, json.loads(capsys.readouterr().out)


CREATE = ["create", "--id", "ratio-oro-bonos", "--objective", "Ratio GLD/IEF", "--script", "gld-ief/ratio.py",
          "--script-arg=--ventana", "--script-arg", "50", "--frequency", "weekdays", "--time", "16:30", "--timezone", NY,
          "--prompt", "Programalo"]


def test_cli_task_create_script_needs_no_expected_or_source(kb, monkeypatch, capsys):
    sch = FakeScheduler()
    monkeypatch.setattr(t, "platform_scheduler", lambda: sch)
    monkeypatch.setattr(t, "platform_side", lambda: "vps")
    code, out = _cli(monkeypatch, capsys, *CREATE, "--script-timeout", "60")
    assert code == 0 and out["status"] == "CREATED" and out["task"]["script"] == {
        "skill": "gld-ief", "script": "ratio.py", "args": ["--ventana", "50"], "timeout_s": 60}
    assert out["task"]["runs_on"] == "vps" and out["task"]["model"] is None and any(k.endswith("ratio-oro-bonos") for k in sch.tasks)


def test_cli_task_create_script_refuses_a_model_and_reports_not_scheduled(kb, monkeypatch, capsys):
    monkeypatch.setattr(t, "platform_scheduler", FakeScheduler)
    code, out = _cli(monkeypatch, capsys, *CREATE, "--model", "haiku")
    assert code == 3 and out["status"] == "REJECTED" and "sin modelo" in out["error"]

    class Broken(FakeScheduler):
        def create(self, *a):
            raise t.TaskError(t.NO_SYSTEMD_TEXT)

    monkeypatch.setattr(t, "platform_scheduler", Broken)
    code, out = _cli(monkeypatch, capsys, *CREATE)
    assert code == 3 and out["status"] == "CREATED_NOT_SCHEDULED" and "creado pero sin agendar" in out["error"]
    code, out = _cli(monkeypatch, capsys, "create", "--id", "otro", "--objective", "o", "--frequency", "daily", "--time", "08:00",
                     "--timezone", NY, "--prompt", "p")
    assert code == 3 and "--expected y --source" in out["error"]
