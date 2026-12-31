"""GC-AI-0021: the trader's space in GaleCore, read and written as the trader (against a fake GaleCore)."""

from __future__ import annotations

import json
import re

import httpx
import pytest

from galecore_ai.adapters.galecore_space import SpaceClient, SpaceError
from galecore_ai.application import space
from tests.unit.test_knowledge import kb  # noqa: F401  (fixture)
from tests.unit.test_strategy import research_ref  # noqa: F401  (fixture)
from tests.unit.test_tasks import env  # noqa: F401  (fixture)


class FakeGaleCore:
    """Login + /App/GaleCore/Space with the API's rules: own pieces editable, shared from others read-only."""

    def __init__(self):
        self.rows: dict[tuple, dict] = {}
        self.puts = 0
        self.keys = 0
        self.reads: list[str | None] = []   # the `kind` of each GET /Space (None = the whole space)
        self.rows[("skill", "ajena")] = {"kind": "skill", "key": "ajena", "title": "De otro", "content": "x",
                                         "format": "markdown", "visibility": "shared", "version": 1, "isOwn": False,
                                         "owner": "otro"}

    def __call__(self, request: httpx.Request) -> httpx.Response:
        path = request.url.path
        if path == "/App/GaleCore/Auth/Login":
            body = json.loads(request.content)
            ok = body == {"username": "demo", "password": "secreto"}
            return httpx.Response(200 if ok else 401, json={"accessToken": "tok"} if ok else {"error": "no"})
        if request.headers.get("Authorization") != "Bearer tok":
            return httpx.Response(401)
        if request.method == "GET" and path == "/App/GaleCore/Space":
            kind = request.url.params.get("kind")
            self.reads.append(kind)
            rows = [r for r in self.rows.values() if kind in (None, r["kind"])]
            return httpx.Response(200, json={"items": [r for r in rows if r["isOwn"]],
                                             "shared": [r for r in rows if not r["isOwn"]]})
        if request.method == "POST" and path == "/App/GaleCore/AgentKey":
            self.keys += 1
            return httpx.Response(200, json={"key": f"gca_key{self.keys}", "hint": "x", "created_at": "2026-11-09"})
        kind, key = path.split("/")[-2:]
        if request.method == "PUT":
            self.puts += 1
            body = json.loads(request.content)
            old = self.rows.get((kind, key))
            version = (old["version"] + 1) if old else 1
            self.rows[(kind, key)] = {"kind": kind, "key": key, **body, "version": version, "isOwn": True,
                                      "owner": "demo"}
            return httpx.Response(200, json={"kind": kind, "key": key, "version": version})
        if request.method == "DELETE":
            self.rows.pop((kind, key))
            return httpx.Response(204)
        return httpx.Response(405)


@pytest.fixture
def galecore(monkeypatch):
    monkeypatch.setenv("GALECORE_USERNAME", "demo")
    monkeypatch.setenv("GALECORE_PASSWORD", "secreto")
    fake = FakeGaleCore()
    return fake, SpaceClient("http://galecore.test", "k", transport=httpx.MockTransport(fake))


PIECES = [
    {"kind": "profile", "key": "perfil", "title": "Perfil (profile:v5)", "format": "json", "visibility": "private",
     "content": json.dumps({"version": 5, "reference_capital": {"amount": 10000, "currency": "USD"},
                            "horizon": "30 a 45 días", "risk_limits": ["5 % por operación"]})},
    {"kind": "objective", "key": "retorno", "title": "Retorno anual de 10 a 15 %", "content": "Retorno anual de 10 a 15 %",
     "format": "markdown", "visibility": "private"},
    {"kind": "agent", "key": "oportunidades", "title": "oportunidades (scheduled_report)", "content": "{}",
     "format": "json", "visibility": "private"},
]


def test_import_writes_only_what_changed(galecore):
    fake, client = galecore
    first = space.sync(client, PIECES)
    assert len(first["created"]) == 3 and fake.puts == 3
    again = space.sync(client, PIECES)
    assert again["created"] == [] and again["updated"] == [] and fake.puts == 3      # nothing new: no version bump
    changed = [{**PIECES[1], "content": "Retorno anual de 12 %"}]
    assert space.sync(client, changed)["updated"] == ["objective/retorno"]
    assert fake.rows[("objective", "retorno")]["version"] == 2


def test_the_session_starts_with_who_the_trader_is(galecore):
    _, client = galecore
    space.sync(client, PIECES)
    client.login()
    text = space.context(client)
    assert text.startswith("[espacio] demo") and "piezas propias" not in text and "compartido:" not in text
    assert "perfil" not in text and "30 a 45 días" not in text and "agentes" not in text   # WS-0058: no trading profile


def test_what_the_trader_operates_is_one_line_and_does_not_cut(galecore):  # WS-0128
    _, client = galecore
    cards = {"instruments": ["opciones", "etf", "inventado"], "markets": ["nyse", "cboe"], "risk_limits": ["2 %"]}
    space.sync(client, [{**PIECES[0], "content": json.dumps(cards)}])
    client.login()
    text = space.context(client)
    assert "  opera: opciones, ETF · mercados: NYSE, Cboe (ordena y elige ejemplos; lo demás se responde igual)" in text
    assert "2 %" not in text and "inventado" not in text
    assert space.universe_line(None) == "" and space.universe_line({"content": "no es json"}) == ""
    assert space.universe_line({"content": json.dumps({"instruments": []})}) == ""


def test_the_context_never_downloads_the_whole_space(galecore):  # BF-0017
    fake, client = galecore
    space.sync(client, PIECES)
    client.login()
    fake.reads.clear()
    space.context(client)
    assert None not in fake.reads and sorted(fake.reads) == ["convention", "memory", "profile", "skill"]


def test_the_traders_own_skills_are_named_for_the_chat(galecore):  # WS-0054: created in the monitor, private
    _, client = galecore
    own = {"kind": "skill", "title": "Volatilidad de SPY", "format": "markdown", "visibility": "private",
           "content": "\nResume la volatilidad de SPY en una línea.\n\n## Pasos\n1. Traer los datos."}
    product = {**own, "key": "capital-risk", "title": "Riesgo y capital", "visibility": "shared"}
    space.sync(client, [{**own, "key": "volatilidad-spy"}, product])
    client.login()
    text = space.context(client)
    assert ("skill propia «Volatilidad de SPY» (`space show skill/volatilidad-spy`): "
            "Resume la volatilidad de SPY en una línea.") in text
    # BF-0024: own shared skills and the text skills others shared are named too, one line each
    assert "skill propia compartida «Riesgo y capital» (`space show skill/capital-risk`)" in text
    assert "skill compartida de otro «De otro» (`space show skill/ajena`): x" in text
    assert "desactivadas" not in text


def test_the_context_names_the_skills_the_trader_turned_off(galecore):  # BF-0024
    _, client = galecore
    space.sync(client, [{"kind": "convention", "key": "skills-desactivadas", "title": "Skills desactivadas",
                         "content": json.dumps(["market-story", "research"]), "format": "json", "visibility": "private"},
                        {"kind": "skill", "key": "metodo", "title": "Mi método", "format": "markdown", "visibility": "shared",
                         "content": "---\nname: metodo\ndescription: >\n  Hace algo útil.\n---\n## Pasos\n1. Algo."}])
    client.login()
    text = space.context(client)
    assert "skills desactivadas: market-story, research (no las uses)" in text
    assert "skill propia compartida «Mi método» (`space show skill/metodo`): Hace algo útil." in text
    assert space.disabled_skills({"content": "no es json"}) == [] and space.disabled_skills(None) == []


def test_the_context_brings_name_interests_and_memory_only(galecore):  # WS-0058
    _, client = galecore
    space.sync(client, [
        {"kind": "convention", "key": "como-te-llamo", "title": "Cómo te llamo", "content": "Llamame «socio-prueba».",
         "format": "markdown", "visibility": "private"},
        {"kind": "convention", "key": "intereses", "title": "Intereses", "content": "opciones sobre SPY",
         "format": "markdown", "visibility": "private"},
        {"kind": "convention", "key": "formato", "title": "Formato de respuesta", "content": "conclusión primero",
         "format": "markdown", "visibility": "private"},
        {"kind": "memory", "key": "riesgo", "title": "Riesgo por posición",
         "content": "nunca más del 20 % del riesgo del portfolio", "format": "markdown", "visibility": "private"},
    ])
    client.login()
    text = space.context(client)
    assert "nombre: Llamame «socio-prueba»." in text and "intereses: opciones sobre SPY" in text
    assert "memoria — Riesgo por posición: nunca más del 20 % del riesgo del portfolio" in text
    assert "Formato de respuesta" not in text and "memorias" not in text


def test_a_wrong_login_is_an_error_without_the_password(monkeypatch):
    monkeypatch.setenv("GALECORE_USERNAME", "demo")
    monkeypatch.setenv("GALECORE_PASSWORD", "otra-clave")
    client = SpaceClient("http://galecore.test", "k", transport=httpx.MockTransport(FakeGaleCore()))
    with pytest.raises(SpaceError) as exc:
        client.items()
    assert "otra-clave" not in str(exc.value)


def test_local_pieces_bring_agents_and_no_skills_and_no_profile(env):  # WS-0058  # noqa: F811
    kb_, sch, _ = env
    from galecore_ai.application import tasks as t
    from tests.unit.test_market_watch import MARKET
    from tests.unit.test_tasks import make
    make(kb_, sch, task_id="oportunidades", strategy=None, capability="scheduled_report", schedule=MARKET)
    make(kb_, sch, task_id="vieja", strategy=None, capability="scheduled_report", schedule=MARKET)
    t.cancel(kb=kb_, scheduler=sch, task_id="vieja", prompt="ya no")
    kinds = {}
    for p in space.local_pieces(kb_):
        kinds.setdefault(p["kind"], []).append(p)
    assert [p["key"] for p in kinds["agent"]] == ["oportunidades"]          # the cancelled one is history
    assert not {"profile", "objective", "convention"} & kinds.keys()   # the profile is name, interests and memory
    assert "skill" not in kinds                                         # BF-0024: the platform skills are read live from the repo


# ── GC-AI-0023: the monitor's Agentes screen ─────────────────────


def _now() -> str:
    from datetime import UTC, datetime, timedelta
    return (datetime.now(UTC) + timedelta(seconds=1)).isoformat()


def _agent(fake, key="oportunidades"):
    return json.loads(fake.rows[("agent", key)]["content"])


def test_an_agent_is_published_with_its_last_run_and_findings(env, galecore):  # noqa: F811
    kb_, sch, _ = env
    fake, client = galecore
    from tests.unit.test_market_watch import MARKET
    from tests.unit.test_model_tasks import LATER, model_ok, output
    from tests.unit.test_tasks import make
    make(kb_, sch, task_id="oportunidades", strategy=None, capability="scheduled_report", schedule=MARKET,
         objective="Revisá SPY: IV rank > 30")
    first = space.publish_agents(client, kb_, sch, now=LATER)
    assert first["created"] == ["agent/oportunidades"] and _agent(fake)["last_run"] is None
    t_run = __import__("galecore_ai.application.tasks", fromlist=["run"]).run
    t_run(kb=kb_, task_id="oportunidades", commit=False, now=LATER, client=model_ok(output()),
          followup=lambda **kw: None)
    space.publish_agents(client, kb_, sch, now=LATER)
    a = _agent(fake)
    assert a["id"] == "oportunidades" and a["status"] == "active" and a["runs"] == 1
    assert a["last_run"]["result"] == "OK" and a["last_run"]["failed"] is False
    assert a["findings"].startswith("**") and a["result_ref"].startswith("research:")
    again = space.publish_agents(client, kb_, sch, now=LATER)
    assert again["updated"] == [] and again["unchanged"] == ["agent/oportunidades"]   # nothing new: no version bump


def test_each_side_publishes_only_its_own_agents(env, galecore):  # noqa: F811  # WS-0106
    kb_, sch, _ = env
    fake, client = galecore
    from galecore_ai.application import tasks as t
    from tests.unit.test_market_watch import MARKET
    from tests.unit.test_tasks import make
    make(kb_, sch, task_id="oportunidades", strategy=None, capability="scheduled_report", schedule=MARKET)
    make(kb_, sch, task_id="del-vps", strategy=None, capability="scheduled_report", schedule=MARKET)
    t.move(kb=kb_, scheduler=sch, task_id="del-vps", to="vps", prompt="Pasala")
    assert [p["key"] for p in space.local_pieces(kb_, side="pc") if p["kind"] == "agent"] == ["oportunidades"]
    assert [p["key"] for p in space.local_pieces(kb_, side="vps") if p["kind"] == "agent"] == ["del-vps"]
    space.publish_agents(client, kb_, sch, side="pc")
    assert ("agent", "oportunidades") in fake.rows and ("agent", "del-vps") not in fake.rows
    # the VPS side publishes its own and never deletes or answers the PC's piece (even with a request in it)
    client.put("agent", "oportunidades", title="x", fmt="json",
               content=json.dumps({**_agent(fake), "request": {"status": "paused", "at": _now()}}))
    out = space.publish_agents(client, kb_, sch, side="vps")
    assert out["requests"] == [] and "oportunidades" in {k for _, k in fake.rows}
    assert _agent(fake)["request"]["status"] == "paused" and ("agent", "del-vps") in fake.rows
    # a piece of the VPS is not deleted by the PC when its task is gone from this PC's base
    fake.rows[("agent", "otro-vps")] = {**fake.rows[("agent", "del-vps")], "key": "otro-vps"}
    space.publish_agents(client, kb_, sch, side="pc")
    assert ("agent", "otro-vps") in fake.rows
    space.publish_agents(client, kb_, sch, side="vps")
    assert ("agent", "otro-vps") not in fake.rows                       # its own side does clean it


def test_the_monitor_turns_an_agent_off_and_on(env, galecore):  # noqa: F811
    kb_, sch, _ = env
    fake, client = galecore
    from galecore_ai.application import tasks as t
    from tests.unit.test_market_watch import MARKET
    from tests.unit.test_tasks import make
    make(kb_, sch, task_id="oportunidades", strategy=None, capability="scheduled_report", schedule=MARKET)
    space.publish_agents(client, kb_, sch)
    # What the monitor writes: the piece as it was, plus the request.
    client.put("agent", "oportunidades", title="oportunidades (scheduled_report)",
               content=json.dumps({**_agent(fake), "request": {"status": "paused", "at": _now()}}),
               fmt="json")
    out = space.publish_agents(client, kb_, sch)
    assert out["requests"] == [{"agent": "oportunidades", "status": "paused", "result": "applied"}]
    assert t.load(kb_, "oportunidades").status == "paused" and sch.tasks[t.SCHEDULER_FOLDER + r"\oportunidades"][
        "enabled"] is False
    paused = [e for e in t.events(kb_, "oportunidades") if e["event"] == "paused"][-1]
    assert "monitor" in paused["prompt"] and "demo" in paused["prompt"]
    assert _agent(fake)["status"] == "paused" and "request" not in _agent(fake)    # applied: the request is gone
    client.put("agent", "oportunidades", title="x", fmt="json",
               content=json.dumps({**_agent(fake), "request": {"status": "active", "at": _now()}}))
    space.publish_agents(client, kb_, sch)
    assert t.load(kb_, "oportunidades").status == "active" and _agent(fake)["status"] == "active"


def test_a_request_that_cannot_be_applied_says_why(env, galecore):  # noqa: F811
    kb_, sch, _ = env
    fake, client = galecore
    from galecore_ai.application import tasks as t
    from tests.unit.test_market_watch import MARKET
    from tests.unit.test_tasks import make
    make(kb_, sch, task_id="oportunidades", strategy=None, capability="scheduled_report", schedule=MARKET)
    t.cancel(kb=kb_, scheduler=sch, task_id="oportunidades", prompt="ya no")
    client.put("agent", "oportunidades", title="x", fmt="json",
               content=json.dumps({"id": "oportunidades", "status": "active", "request": {"status": "active", "at": _now()}}))
    out = space.publish_agents(client, kb_, sch)
    assert out["requests"][0]["result"] == "refused" and "cancelado" in out["requests"][0]["error"]
    assert t.load(kb_, "oportunidades").status == "cancelled"
    row = _agent(fake)          # what the monitor reads: no longer running, and why the request did not happen
    assert row["status"] == "cancelled" and "request" not in row and "cancelado" in row["request_error"]


def test_an_old_request_does_not_undo_a_later_decision(env, galecore):  # noqa: F811
    # Internal review 04/10: a «Prender» from Monday applied on Thursday over the owner's Wednesday pause.
    kb_, sch, _ = env
    fake, client = galecore
    from galecore_ai.application import tasks as t
    from tests.unit.test_market_watch import MARKET
    from tests.unit.test_tasks import make
    make(kb_, sch, task_id="oportunidades", strategy=None, capability="scheduled_report", schedule=MARKET)
    space.publish_agents(client, kb_, sch)
    client.put("agent", "oportunidades", title="x", fmt="json",
               content=json.dumps({**_agent(fake), "request": {"status": "paused", "at": "2020-01-01T00:00:00Z"}}))
    out = space.publish_agents(client, kb_, sch)
    assert out["requests"][0]["result"] == "refused" and "posterior" in out["requests"][0]["error"]
    assert t.load(kb_, "oportunidades").status == "active" and "posterior" in _agent(fake)["request_error"]
    space.publish_agents(client, kb_, sch)
    assert "posterior" in _agent(fake)["request_error"]       # stays until the next request
    client.put("agent", "oportunidades", title="x", fmt="json",
               content=json.dumps({**_agent(fake), "request": {"status": "paused"}}))      # no time: refused
    assert space.publish_agents(client, kb_, sch)["requests"][0]["error"] == "pedido sin hora válida"
    client.put("agent", "oportunidades", title="x", fmt="json",
               content=json.dumps({**_agent(fake), "request": {"status": "paused", "at": "2999-01-01T00:00:00Z"}}))
    assert "futura" in space.publish_agents(client, kb_, sch)["requests"][0]["error"]
    assert t.load(kb_, "oportunidades").status == "active"


def test_a_piece_changed_while_publishing_is_left_for_the_next_pass(env, galecore):  # noqa: F811
    kb_, sch, _ = env
    fake, client = galecore
    from galecore_ai.application import tasks as t
    from tests.unit.test_market_watch import MARKET
    from tests.unit.test_tasks import make
    make(kb_, sch, task_id="oportunidades", strategy=None, capability="scheduled_report", schedule=MARKET)
    space.publish_agents(client, kb_, sch)
    real_sync = space.sync

    def monitor_writes_meanwhile(c, pieces, seen=None):
        c.put("agent", "oportunidades", title="x", fmt="json",
              content=json.dumps({**_agent(fake), "request": {"status": "paused", "at": _now()}}))
        return real_sync(c, pieces, seen)
    space.sync = monitor_writes_meanwhile
    try:
        out = space.publish_agents(client, kb_, sch)
    finally:
        space.sync = real_sync
    assert out["deferred"] == ["agent/oportunidades"] and _agent(fake)["request"]["status"] == "paused"
    space.publish_agents(client, kb_, sch)
    assert t.load(kb_, "oportunidades").status == "paused"


def test_a_broken_agent_piece_does_not_block_publishing(env, galecore):  # noqa: F811
    kb_, sch, _ = env
    fake, client = galecore
    from tests.unit.test_market_watch import MARKET
    from tests.unit.test_tasks import make
    make(kb_, sch, task_id="oportunidades", strategy=None, capability="scheduled_report", schedule=MARKET)
    client.put("agent", "oportunidades", title="x", fmt="json", content="no es json")
    assert space.publish_agents(client, kb_, sch)["updated"] == ["agent/oportunidades"]
    assert _agent(fake)["id"] == "oportunidades"


def test_a_piece_whose_id_is_not_its_agent_is_refused(env, galecore):  # noqa: F811
    kb_, sch, _ = env
    _, client = galecore
    from galecore_ai.application import tasks as t
    from tests.unit.test_market_watch import MARKET
    from tests.unit.test_tasks import make
    make(kb_, sch, task_id="oportunidades", strategy=None, capability="scheduled_report", schedule=MARKET)
    client.put("agent", "otra", title="x", fmt="json",
               content=json.dumps({"id": "oportunidades", "request": {"status": "paused", "at": _now()}}))
    out = space.apply_requests(client, kb_, sch)
    assert out[0]["result"] == "refused" and t.load(kb_, "oportunidades").status == "active"


def test_the_sync_task_runs_every_five_minutes(monkeypatch):
    from galecore_ai.application import tasks as t
    seen = {}
    monkeypatch.setattr(t.WindowsScheduler, "_run", lambda self, args: seen.setdefault("args", args) or "")
    t.WindowsScheduler().create_every(t.SYNC_TASK, t.sync_command(), t.SYNC_MINUTES)
    args = seen["args"]
    assert args[args.index("/tn") + 1] == r"GaleCore-AI\espacio-agentes"
    assert args[args.index("/sc") + 1] == "minute" and args[args.index("/mo") + 1] == "5"
    assert args[args.index("/tr") + 1].endswith("space_sync.py")


def test_settings_from_monitor_apply_once_and_preserve_schedule(env, galecore):  # noqa: F811
    kb_, sch, _ = env
    fake, client = galecore
    from galecore_ai.application import tasks as t
    from tests.unit.test_market_watch import MARKET
    from tests.unit.test_tasks import make
    task = make(kb_, sch, task_id="oportunidades", strategy=None, capability="scheduled_report", schedule=MARKET)
    space.publish_agents(client, kb_, sch)
    client.put("agent", task.id, title="x", fmt="json", content=json.dumps({**_agent(fake), "request": {
        "settings": {"objective": "Observar cambios de SPY", "model": "haiku"}, "at": _now()}}))
    assert space.publish_agents(client, kb_, sch)["requests"][0]["result"] == "applied"
    saved = t.load(kb_, task.id)
    assert saved.model == "haiku" and saved.objective == "Observar cambios de SPY"
    assert saved.schedule == task.schedule and saved.status == task.status and saved.allowed == task.allowed
    assert _agent(fake)["model"] == "haiku" and "request" not in _agent(fake)
    assert _agent(fake)["editable"] and _agent(fake)["model_editable"]
    space.publish_agents(client, kb_, sch)
    assert len([e for e in t.events(kb_, task.id) if e["event"] == "settings_changed"]) == 1


@pytest.mark.parametrize("settings", [{"model": "unknown"}, {"objective": " "}, {"schedule": {}},
                                     {"objective": "x" * 12001}])
def test_invalid_settings_are_refused_without_changing_task(env, galecore, settings):  # noqa: F811
    kb_, sch, _ = env
    fake, client = galecore
    from galecore_ai.application import tasks as t
    from tests.unit.test_market_watch import MARKET
    from tests.unit.test_tasks import make
    task = make(kb_, sch, task_id="oportunidades", strategy=None, capability="scheduled_report", schedule=MARKET)
    space.publish_agents(client, kb_, sch)
    client.put("agent", task.id, title="x", fmt="json", content=json.dumps({**_agent(fake), "request": {
        "settings": settings, "at": _now()}}))
    assert space.publish_agents(client, kb_, sch)["requests"][0]["result"] == "refused"
    assert t.load(kb_, task.id) == task
    assert _agent(fake)["request_error"]


def test_history_keeps_each_research_revision_and_does_not_reuse_it_for_failed_attempt(env):  # noqa: F811
    kb_, sch, _ = env
    from datetime import timedelta

    from galecore_ai.application import tasks as t
    from tests.unit.test_market_watch import MARKET
    from tests.unit.test_model_tasks import LATER, model_ok, output
    from tests.unit.test_tasks import make
    make(kb_, sch, task_id="oportunidades", strategy=None, capability="scheduled_report", schedule=MARKET)
    for i, title in enumerate(["Informe primero", "Informe segundo"]):
        t.run(kb=kb_, task_id="oportunidades", commit=False, now=LATER + timedelta(hours=i),
              client=model_ok(output(title=title)), followup=lambda **kw: None)
    t._append(kb_, "oportunidades", "run_finished", LATER + timedelta(hours=3), result="INCOMPLETE",
              reason="output refused: malformed reference")
    state = space.agent_state(kb_, "oportunidades", LATER + timedelta(hours=4))
    assert state["history_total"] == 3
    rows = state["history"]
    assert rows[0]["result"] == "INCOMPLETE" and rows[0]["findings"] is None
    assert "Informe segundo" in rows[1]["findings"] and "Informe primero" in rows[2]["findings"]
    for i in range(25):
        t._append(kb_, "oportunidades", "run_failed", LATER + timedelta(hours=5 + i), error="offline")
    bounded = space.agent_state(kb_, "oportunidades")
    assert len(bounded["history"]) == 20 and bounded["history_total"] == 28


def test_code_agent_rejects_model_selection(env):  # noqa: F811
    kb_, sch, _ = env
    from galecore_ai.application import tasks as t
    from tests.unit.test_tasks import make
    task = make(kb_, sch)
    with pytest.raises(t.TaskError, match="sin modelo"):
        t.set_settings(kb=kb_, task_id=task.id, settings={"model": "opus"}, prompt="monitor",
                       expected_updated_at=task.updated_at)
    assert t.load(kb_, task.id) == task


def test_combined_settings_and_current_status_are_refused_instead_of_discarded(env, galecore):  # noqa: F811
    kb_, sch, _ = env
    fake, client = galecore
    from galecore_ai.application import tasks as t
    from tests.unit.test_market_watch import MARKET
    from tests.unit.test_tasks import make
    task = make(kb_, sch, task_id="oportunidades", strategy=None, capability="scheduled_report", schedule=MARKET)
    space.publish_agents(client, kb_, sch)
    client.put("agent", task.id, title="x", fmt="json", content=json.dumps({**_agent(fake), "request": {
        "status": "active", "settings": {"objective": "Otra instrucción"}, "at": _now()}}))
    assert space.publish_agents(client, kb_, sch)["requests"][0]["result"] == "refused"
    assert t.load(kb_, task.id) == task
    assert "por separado" in _agent(fake)["request_error"]


# ── WS-0055: days, tools, delivery and new agents from the monitor ─────


def _market_agent(env_):
    kb_, sch, _ = env_
    from tests.unit.test_market_watch import MARKET
    from tests.unit.test_tasks import make
    return make(kb_, sch, task_id="oportunidades", strategy=None, capability="scheduled_report", schedule=MARKET)


def test_schedule_tools_and_delivery_are_edited_from_the_monitor(env, galecore):  # noqa: F811
    kb_, sch, _ = env
    fake, client = galecore
    from galecore_ai.application import tasks as t
    task = _market_agent(env)
    space.publish_agents(client, kb_, sch)
    published = _agent(fake)
    assert published["tools_available"] and published["tools"] == published["tools_available"]
    fewer = published["tools_available"][:2]
    settings = {"schedule": {"frequency": "days", "days": ["wed", "mon"], "time": "10:00",
                             "timezone": "America/New_York"}, "tools": fewer, "delivery": ["historial", "biblioteca"]}
    client.put("agent", task.id, title="x", fmt="json",
               content=json.dumps({**published, "request": {"settings": settings, "at": _now()}}))
    assert space.publish_agents(client, kb_, sch)["requests"][0]["result"] == "applied"
    saved = t.load(kb_, task.id)
    assert saved.schedule.days == ["mon", "wed"] and saved.tools == fewer and saved.delivery == ["historial", "biblioteca"]
    assert "lunes y miércoles" in saved.schedule.describe()
    assert sch.calls[-1][2] == "days"
    assert _agent(fake)["schedule_spec"]["days"] == ["mon", "wed"]


@pytest.mark.parametrize("settings", [{"tools": ["Bash(rm:*)"]}, {"tools": "abc"}, {"delivery": ["biblioteca"]},
                                     {"schedule": {"frequency": "days", "days": [], "time": "10:00",
                                                   "timezone": "America/New_York"}}])
def test_tools_outside_the_skill_and_bad_schedule_are_refused(env, galecore, settings):  # noqa: F811
    kb_, sch, _ = env
    fake, client = galecore
    from galecore_ai.application import tasks as t
    task = _market_agent(env)
    space.publish_agents(client, kb_, sch)
    client.put("agent", task.id, title="x", fmt="json", content=json.dumps({**_agent(fake), "request": {
        "settings": settings, "at": _now()}}))
    assert space.publish_agents(client, kb_, sch)["requests"][0]["result"] == "refused"
    assert t.load(kb_, task.id) == task


def test_a_new_agent_is_created_from_a_monitor_request(env, galecore):  # noqa: F811
    kb_, sch, _ = env
    fake, client = galecore
    from galecore_ai.application import tasks as t
    create = {"id": "gamma-qqq", "kind": "scheduled_report", "objective": "Mirar el gamma de QQQ",
              "schedule": {"frequency": "days", "days": ["tue", "thu"], "time": "09:00", "timezone": "America/New_York"},
              "delivery": ["historial", "biblioteca"]}
    client.put("agent", "gamma-qqq", title="x", fmt="json",
               content=json.dumps({"request": {"create": create, "at": _now()}}))
    assert space.publish_agents(client, kb_, sch)["requests"][0]["result"] == "applied"
    task = t.load(kb_, "gamma-qqq")
    assert task.kind == "scheduled_report" and task.schedule.days == ["tue", "thu"] and "Alta desde el monitor" in task.created_by_prompt
    assert _agent(fake, "gamma-qqq")["objective"] == "Mirar el gamma de QQQ"
    bad = {**create, "id": "otro", "kind": "strategy_followup"}
    client.put("agent", "otro", title="x", fmt="json", content=json.dumps({"request": {"create": bad, "at": _now()}}))
    assert space.publish_agents(client, kb_, sch)["requests"][0]["result"] == "refused"
    client.put("agent", "gamma-qqq", title="x", fmt="json", content=json.dumps({"request": {"create": create, "at": _now()}}))
    again = [r for r in space.publish_agents(client, kb_, sch)["requests"] if r["agent"] == "gamma-qqq"]
    assert again and again[0]["result"] == "refused" and "ya existe" in again[0]["error"]


def test_a_cancelled_agent_leaves_the_space(env, galecore):  # noqa: F811
    # WS-0063: a cancelled task is history; it no longer stays listed in the space as «cancelled».
    kb_, sch, _ = env
    fake, client = galecore
    from galecore_ai.application import tasks as t
    from tests.unit.test_market_watch import MARKET
    from tests.unit.test_tasks import make
    make(kb_, sch, task_id="oportunidades", strategy=None, capability="scheduled_report", schedule=MARKET)
    space.publish_agents(client, kb_, sch)
    assert ("agent", "oportunidades") in fake.rows
    t.cancel(kb=kb_, scheduler=sch, task_id="oportunidades", prompt="ya no")
    space.publish_agents(client, kb_, sch)
    assert ("agent", "oportunidades") not in fake.rows
    client.put("agent", "vieja", title="x", fmt="json", content=json.dumps({"id": "vieja", "status": "cancelled"}))
    space.publish_agents(client, kb_, sch)                      # one already published as cancelled goes too
    assert ("agent", "vieja") not in fake.rows


# -- session token cache (the API allows 10 logins per 5 minutes)

def _jwt(exp: float) -> str:
    import base64
    body = base64.urlsafe_b64encode(json.dumps({"exp": exp}).encode()).decode().rstrip("=")
    return f"h.{body}.s"


class CountingGaleCore:
    def __init__(self, token: str):
        self.logins, self.token, self.valid = 0, token, True

    def __call__(self, request: httpx.Request) -> httpx.Response:
        if request.url.path == "/App/GaleCore/Auth/Login":
            self.logins += 1
            return httpx.Response(200, json={"accessToken": self.token})
        if not self.valid or request.headers.get("Authorization") != f"Bearer {self.token}":
            return httpx.Response(401)
        return httpx.Response(200, json={"items": [], "shared": []})


def _client(fake, monkeypatch, base="http://galecore.test"):
    monkeypatch.setenv("GALECORE_USERNAME", "demo")
    monkeypatch.setenv("GALECORE_PASSWORD", "secreto")
    return SpaceClient(base, "k", transport=httpx.MockTransport(fake))


def test_the_token_is_reused_across_clients_until_it_expires(monkeypatch):
    import time
    fake = CountingGaleCore(_jwt(time.time() + 3600))
    for _ in range(3):                      # three "CLI calls" = three clients
        _client(fake, monkeypatch).items()
    assert fake.logins == 1
    from galecore_ai.adapters.galecore_space import session_file
    assert "secreto" not in session_file().read_text(encoding="utf-8")


def test_a_token_about_to_expire_is_not_reused(monkeypatch):
    import time
    fake = CountingGaleCore(_jwt(time.time() + 30))   # inside the 60 s margin
    _client(fake, monkeypatch).items()
    _client(fake, monkeypatch).items()
    assert fake.logins == 2


def test_expires_in_is_used_when_the_token_has_no_exp(monkeypatch):
    from galecore_ai.adapters import galecore_space as gs
    assert gs._token_expiry("opaque", 120) - __import__("time").time() == pytest.approx(120, abs=2)
    assert gs._token_expiry("opaque") - __import__("time").time() == pytest.approx(gs.SESSION_FALLBACK_TTL, abs=2)


def test_the_cache_is_per_user_and_base_url(monkeypatch):
    import time
    fake = CountingGaleCore(_jwt(time.time() + 3600))
    _client(fake, monkeypatch).items()
    _client(fake, monkeypatch, base="http://otro.test").items()
    assert fake.logins == 2
    _client(fake, monkeypatch).items()
    _client(fake, monkeypatch, base="http://otro.test").items()
    assert fake.logins == 2


def test_a_401_with_a_cached_token_logs_in_once_more(monkeypatch):
    import time
    fake = CountingGaleCore(_jwt(time.time() + 3600))
    _client(fake, monkeypatch).items()
    fake.token = _jwt(time.time() + 7200)           # the server revoked the old one
    _client(fake, monkeypatch).items()
    assert fake.logins == 2


def test_a_persistent_401_raises_after_a_single_retry(monkeypatch):
    import time
    fake = CountingGaleCore(_jwt(time.time() + 3600))
    fake.valid = False
    with pytest.raises(SpaceError) as err:
        _client(fake, monkeypatch).items()
    assert err.value.status == 401 and fake.logins == 2


def test_an_unwritable_cache_does_not_break_the_call(monkeypatch, tmp_path):
    import time
    blocker = tmp_path / "file"
    blocker.write_text("x")
    monkeypatch.setenv("LOCALAPPDATA", str(blocker))    # a file where a folder is needed
    fake = CountingGaleCore(_jwt(time.time() + 3600))
    assert _client(fake, monkeypatch).items() == {"items": [], "shared": []}


# ── Ideas, faltantes y feedback compartidos (owner 28/10) ─────────


def test_ideas_are_published_shared_and_not_rewritten_when_unchanged(kb, galecore):  # noqa: F811
    from galecore_ai.application import gap_log, inbox
    from tests.unit.test_feedback import comment
    from tests.unit.test_knowledge import save
    fake, client = galecore
    inbox.add(kb=kb, words="Mostrar el IV rank junto a cada candidato " + "x" * 80, prompt="anotá")
    gap_log.add(kb.base, need="Próximo balance de NVDA", kind="data")
    save(kb)
    comment(kb)
    pieces = [p for p in space.local_pieces(kb) if p["kind"] == "idea"]
    assert {json.loads(p["content"])["source"] for p in pieces} == {"inbox", "gap", "feedback"}
    for p in pieces:
        assert p["visibility"] == "shared" and p["format"] == "json" and len(p["title"]) <= 80
        assert re.fullmatch(r"[a-z0-9][a-z0-9._-]{0,63}", p["key"])
    assert sorted(p["key"].split("-")[0] for p in pieces) == ["feedback", "gap", "inbox"]
    first = space.sync(client, pieces)
    assert len(first["created"]) == 3 and fake.puts == 3
    assert space.sync(client, pieces)["unchanged"] and fake.puts == 3


def test_ideas_lists_everyones_with_author(kb, galecore):  # noqa: F811
    fake, client = galecore
    mk = lambda key, who, own, status, created: fake.rows.__setitem__(("idea", key), {
        "kind": "idea", "key": key, "title": key, "format": "json", "visibility": "shared", "version": 1,
        "isOwn": own, "owner": who, "content": json.dumps({"source": "inbox", "text": key, "status": status,
                                                           "created_at": created})})
    mk("inbox-a", "demo", True, "pending", "2026-10-01")
    mk("inbox-b", "ejemplo-b", False, "pending", "2026-10-02")
    mk("inbox-c", "ejemplo-b", False, "roadmap", "2026-10-03")
    client.login()
    out = space.ideas(client, status="pending")
    assert [(i["author"], i["key"]) for i in out["ideas"]] == [("ejemplo-b", "inbox-b"), ("demo", "inbox-a")]
    assert out["by_author"] == {"ejemplo-b": 1, "demo": 1}
    assert [i["key"] for i in space.ideas(client, mine=True)["ideas"]] == ["inbox-a"]
    assert space.ideas(client, source="gap")["count"] == 0


def test_publish_agents_also_publishes_ideas(env, galecore):  # noqa: F811
    from galecore_ai.application import inbox
    kb_, sch, _ = env
    _, client = galecore
    inbox.add(kb=kb_, words="una idea", prompt="anotá")
    out = space.publish_agents(client, kb_, sch)
    assert any(x.startswith("idea/inbox-") for x in out["created"])
    assert space.publish_agents(client, kb_, sch)["created"] == []


def test_sync_and_publish_agents_never_read_the_whole_space(env, galecore):  # noqa: F811  # BF-0017
    kb_, sch, _ = env
    fake, client = galecore
    client.login()
    space.sync(client, [p for p in PIECES if p["kind"] == "objective"])
    assert fake.reads == ["objective"]
    fake.reads.clear()
    space.sync(client, [])
    assert fake.reads == []
    space.sync(client, PIECES)                       # several kinds: the whole space, as before
    assert fake.reads == [None]
    fake.reads.clear()
    space.sync(client, PIECES[:1], current_items=[])  # a fresh read from the caller: no request at all
    assert fake.reads == []
    space.publish_agents(client, kb_, sch)
    assert None not in fake.reads
    assert fake.reads.count("agent") <= 2


def test_unchanged_ideas_are_not_read_back_on_every_pass(env, galecore):  # noqa: F811  # BF-0017
    from galecore_ai.application import inbox
    kb_, sch, _ = env
    fake, client = galecore
    inbox.add(kb=kb_, words="una idea", prompt="anotá")
    space.publish_agents(client, kb_, sch)
    fake.reads.clear()
    space.publish_agents(client, kb_, sch)
    assert "idea" not in fake.reads
    inbox.add(kb=kb_, words="otra idea", prompt="anotá")
    out = space.publish_agents(client, kb_, sch)
    assert "idea" in fake.reads
    assert sum(x.startswith("idea/inbox-") for x in out["created"]) == 1


def test_a_broken_research_file_is_skipped_and_the_rest_is_published(env, caplog):  # noqa: F811  # BF-0004
    import logging

    from galecore_ai.adapters.research_store import ResearchIntegrityError

    kb_, _, _ = env

    class Broken:
        def load(self, ref):
            raise ResearchIntegrityError(ref, ["markdown body disagrees with the frontmatter record"])

    from types import SimpleNamespace
    kb_ = SimpleNamespace(research=Broken())
    with caplog.at_level(logging.WARNING, logger="galecore_ai.application.space"):
        assert space._research_findings(kb_, "research:2026-10-26-curaduria") is None
    assert "curaduria" in caplog.text and "skipped" in caplog.text


def _load_space_sync():
    import importlib.util
    from pathlib import Path

    path = Path(__file__).resolve().parents[2] / "tools" / "space_sync.py"
    spec = importlib.util.spec_from_file_location("space_sync_tool", path)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def test_the_sync_uses_the_production_connection_of_the_lab():  # BF-0004
    mod = _load_space_sync()
    env_ = {"GALECORE_BASE_URL": "http://localhost:7001", "GALECORE_API_KEY": "dev-key",
            "GALECORE_USERNAME": "dev", "GALECORE_PASSWORD": "dev-pw"}
    user = {"GALECORE_LAB_BASE_URL": "https://prod.example", "GALECORE_LAB_API_KEY": "prod-key"}
    assert mod.apply_lab_connection(env_, user_env=user.get) is True
    assert env_ == {"GALECORE_BASE_URL": "https://prod.example", "GALECORE_API_KEY": "prod-key",
                    "GALECORE_ALLOWED_BASE_URL": "https://prod.example"}  # no Dev login mixed with the prod URL


def test_the_sync_keeps_dev_without_lab_base_url():  # BF-0004
    mod = _load_space_sync()
    env_ = {"GALECORE_BASE_URL": "http://localhost:7001", "GALECORE_API_KEY": "dev-key"}
    before = dict(env_)
    assert mod.apply_lab_connection(env_, user_env=lambda name: None) is False
    assert env_ == before


def test_news_of_the_trader_goes_with_their_session_and_only_the_given_filters(galecore):  # WS-0117
    fake, client = galecore
    seen = []

    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == "/App/GaleCore/News":
            seen.append((request.headers.get("Authorization"), dict(request.url.params)))
            return httpx.Response(200, json={"items": [{"title": "t", "reason": "Tenés SPY"}], "sources": []})
        return fake(request)

    client = SpaceClient("http://galecore.test", "k", transport=httpx.MockTransport(handler))
    out = client.news(days=2, mentioned="NVDA")
    assert out["items"][0]["reason"] == "Tenés SPY"
    assert seen == [("Bearer tok", {"days": "2", "mentioned": "NVDA"})]


def test_news_without_a_session_is_a_space_error():  # WS-0117
    client = SpaceClient("http://galecore.test", "k", transport=httpx.MockTransport(lambda r: httpx.Response(401)))
    client._headers["Authorization"] = "Bearer x"
    with pytest.raises(SpaceError) as exc:
        client.news()
    assert exc.value.status == 401
