"""The trader's space (GC-AI-0021): bring what GaleCore-AI already knows into GaleCore, and read it back at the start.

`local_pieces` turns the local sources into pieces of the space: the scheduled agents (tasks) and the catalog's skills (shared: they are the team's methods). `sync` writes
only what changed (the version in GaleCore goes up only then). `context` is the short summary a session starts with.

Agents (GC-AI-0023): each agent piece also carries what the monitor's Agentes screen shows: whether its latest
result is current, the last run and its findings. The monitor cannot reach this PC, so turning an agent on or off
there is a request written into the piece (`request: {status, at}`); `apply_requests` carries it out here (pause or
resume through the scheduler, recorded in the task's events) before the pieces are published again.
"""

from __future__ import annotations

import hashlib
import json
import logging
import re
from datetime import UTC, date, datetime, timedelta

from galecore_ai.adapters.galecore_space import SpaceClient
from galecore_ai.adapters.research_store import ResearchIntegrityError
from galecore_ai.application import skill_space
from galecore_ai.application.knowledge import KnowledgeBase, KnowledgeError
from galecore_ai.contracts.task import Schedule
from galecore_ai.harness.assets import asset_root
from galecore_ai.harness.skill_source import is_space

log = logging.getLogger(__name__)


def _slug(text: str, limit: int = 48) -> str:
    s = re.sub(r"[^a-z0-9]+", "-", text.lower().translate(str.maketrans("áéíóúñü", "aeiounu"))).strip("-")
    return (s[:limit].rstrip("-") or "x")


FINDINGS_LIMIT = 12_000          # characters of the latest result shown in the monitor; the full one stays here
HISTORY_LIMIT = 20
HISTORY_FINDINGS_LIMIT = 6000   # bounded publication, never grows with the lifetime of a task


def _research_findings(kb: KnowledgeBase, ref: str, revision: int | None = None) -> str | None:
    """A research result as short markdown for the monitor: what was found, what is missing, what follows."""
    try:
        doc = kb.research.load(ref.removeprefix("research:"))
    except ResearchIntegrityError as exc:  # BF-0004: one broken file must not stop the whole publication
        log.warning("research %s skipped, integrity failed: %s", ref, exc)
        return None
    if doc is None:
        return None
    rev = next((r for r in doc.revisions if r.revision == revision), None) if revision is not None else doc.current
    if rev is None:
        return None
    c = rev.content
    lines = [f"**{c.title}**", "", *(f"- {s.text}" for s in c.statements)]
    for title, items in (("Falta", c.missing), ("Próximos pasos", c.next_steps), ("Límites", c.limitations)):
        if items:
            lines += ["", f"**{title}**", "", *(f"- {i}" for i in items)]
    return "\n".join(lines)


def _agent_history(kb: KnowledgeBase, task, outcomes: list[dict]) -> list[dict]:
    """Each row refers to its own stored revision, never the most recent successful result."""
    from galecore_ai.application import tasks as t

    followups = {r.id: r for r in t.runs(kb, task, limit=HISTORY_LIMIT)} if task.kind in t.CODE_RUNNERS else {}
    rows = []
    for e in reversed(outcomes[-HISTORY_LIMIT:]):
        findings = None
        if e.get("research") and e.get("revision") is not None:
            findings = _research_findings(kb, e["research"], e["revision"])
        elif e.get("script"):
            findings = _script_findings(e)
        elif rec := followups.get(e.get("followup")):
            lines = []
            for title, items in (("Atención", rec.attention), ("Funcionamiento", rec.operation),
                                 ("Resultados SHADOW", rec.shadow), ("Hipótesis", rec.hypothesis)):
                lines += [f"## {title}", *(f"- {x}" for x in items), ""]
            findings = "\n".join(lines)
        trimmed = bool(findings and len(findings) > HISTORY_FINDINGS_LIMIT)
        rows.append({**{k: e[k] for k in ("at", "result", "invoked_by", "duration_s", "model", "reason", "error", "reason_code",
                                    "cost_usd")
                        if e.get(k) is not None}, "failed": e["event"] == "run_failed",
                     "findings": findings[:HISTORY_FINDINGS_LIMIT] if findings else None, "truncated": trimmed})
    return rows


def _script_findings(outcome: dict) -> str:
    """WS-0119: what a script agent's run left, from its event (state, values, notices, error)."""
    lines = [f"Estado: {outcome.get('estado') or outcome.get('result')}"]
    lines += [f"- {k}: {v}" for k, v in (outcome.get("valores") or {}).items()]
    if outcome.get("avisos"):
        lines += ["", "Avisos:", *(f"- {a['titulo']}" for a in outcome["avisos"])]
    if outcome.get("error"):
        lines += ["", f"Error: {outcome['error']}"]
    return "\n".join(lines)


def _skill_scripts(kb: KnowledgeBase, task) -> dict:
    """WS-0073: the scripts of the agent's own skill folder and the last run of each (``skill run``, by this agent)."""
    from galecore_ai.application import tasks as t
    from galecore_ai.application.skill_run import last_runs

    if task.kind in t.CODE_RUNNERS or task.script is not None:
        return {"skill_scripts": None}
    try:
        entry = t.schedulable_entry(task.kind)
    except t.TaskError:   # its capability no longer exists: agent_state says so, visibly
        return {"skill_scripts": None}
    if is_space(entry.skill):   # the method lives in the author's space: the repo has no folder of scripts for it
        return {"skill_scripts": None}
    folder = (asset_root() / entry.skill).parent
    scripts = sorted(p.name for p in (folder / "scripts").glob("*.py")) if (folder / "scripts").is_dir() else []
    if not scripts:
        return {"skill_scripts": None}
    runs = last_runs(kb.base, f"agent:{task.id}")
    return {"skill_scripts": {"skill": folder.name, "scripts": [
        {"script": n, "last_run": next((r for k, r in runs.items() if k.endswith(f"/{n}")), None)} for n in scripts]}}


def agent_state(kb: KnowledgeBase, task_id: str, now: datetime | None = None) -> dict:
    """What the Agentes screen shows of one agent: definition, freshness, last run and its findings."""
    from galecore_ai.application import tasks as t  # lazy: tasks imports the CLI side lazily too

    task = t.load(kb, task_id)
    log = t.events(kb, task_id)
    gone = None   # a task whose capability left the catalog is shown with the reason, never silently or by breaking the screen
    modelled = task.kind not in t.CODE_RUNNERS and task.script is None     # a script agent runs with no model (WS-0119)
    if modelled:
        try:
            t.schedulable_entry(task.kind)
        except t.TaskError as exc:
            gone = str(exc)
    fresh = t.freshness(task, log, now or datetime.now(UTC))
    outcomes = [e for e in log if e["event"] in ("run_finished", "run_failed")]
    last = outcomes[-1] if outcomes else None
    findings = None
    if task.script is not None:
        latest = kb.base / "tasks" / task.id / "LATEST.md"
        findings = latest.read_text(encoding="utf-8") if latest.is_file() else None
    elif task.kind in t.CODE_RUNNERS and task.strategy:
        latest = kb.base / "followups" / task.strategy / "LATEST.md"
        findings = latest.read_text(encoding="utf-8") if latest.is_file() else None
    else:
        done = next((e for e in reversed(log) if e["event"] == "run_finished" and e.get("research")), None)
        findings = _research_findings(kb, done["research"]) if done else None
    if findings and len(findings) > FINDINGS_LIMIT:
        findings = findings[:FINDINGS_LIMIT].rstrip() + "\n\n… (recortado: el resultado completo queda en GaleCore-AI)"
    return {
        "capability": task.kind, "status": task.status, "runs_on": task.runs_on, **_skill_scripts(kb, task), "schedule": task.schedule.describe(),
        **({"script": task.script.ref} if task.script else {}),
        "strategy": task.strategy, "objective": task.objective,
        "model": task.model, "model_default": (t.schedulable_entry(task.kind).schedulable.model
                                                if modelled and gone is None else None),
        **({"capability_error": gone} if gone else {}),
        "editable": True, "model_editable": modelled,
        "schedule_spec": task.schedule.model_dump(exclude_none=True), "delivery": task.delivery,
        "tools": ((task.tools if task.tools is not None else t.available_tools(task.kind))
                  if modelled and gone is None else None),
        "tools_available": t.available_tools(task.kind) if modelled and gone is None else None,
        "history": _agent_history(kb, task, outcomes), "history_total": len(outcomes),
        "state": fresh["state"], "state_detail": fresh.get("detail"), "next_expected_at": fresh.get("next_expected_at"),
        "last_run": ({k: last[k] for k in ("at", "result", "invoked_by", "duration_s", "model", "reason", "error",
                                           "reason_code", "cost_usd", "estado") if last.get(k) is not None}
                     | {"failed": last["event"] == "run_failed"}
                     | ({"reason_text": t.reason_text(last)} if t.reason_text(last) else {})) if last else None,
        "runs": sum(1 for e in log if e["event"] == "run_finished"),
        "findings": findings,
        "result_ref": ((last or {}).get("research") or (last or {}).get("followup")),
    }


def _idea_key(prefix: str, ref: str) -> str:
    """Stable, valid key (`^[a-z0-9][a-z0-9._-]{0,63}$`) from an id; a long id keeps a short hash so two never collide."""
    slug = _slug(ref, 200)
    room = 64 - len(prefix) - 1
    if len(slug) > room:
        slug = f"{slug[:room - 7].rstrip('-')}-{hashlib.sha1(ref.encode('utf-8')).hexdigest()[:6]}"
    return f"{prefix}-{slug}"


def _idea_piece(source: str, key: str, text: str, created_at: str, **rest) -> dict:
    text = " ".join(str(text).split())
    title = text if len(text) <= 80 else text[:79].rstrip() + "…"
    content = {"source": source, "text": text, "created_at": created_at, **{k: v for k, v in rest.items() if v is not None}}
    return {"kind": "idea", "key": key, "title": title or source, "content": json.dumps(content, ensure_ascii=False),
            "format": "json", "visibility": "shared"}


def idea_pieces(kb: KnowledgeBase) -> list[dict]:
    """Inbox ideas, gaps and feedback of this PC as shared `idea` pieces, so both users see them (owner 28/10)."""
    from galecore_ai.application import gap_log, inbox
    from galecore_ai.application.knowledge import feedback_status

    pieces: list[dict] = []
    found, _ = inbox.items(kb)
    for i in found:
        pieces.append(_idea_piece("inbox", _idea_key("inbox", i.id), i.words, i.recorded_at.isoformat(),
                                  id=i.id, status=i.status, context=i.context or None))
    for g in gap_log.items(kb.base, include_closed=True):
        pieces.append(_idea_piece("gap", _idea_key("gap", g["id"]), g["need"], g.get("first_seen", ""), id=g["id"],
                                  gap_kind=g.get("kind"), count=g.get("count"),
                                  status="closed" if "closed_at" in g else "pending"))
    for f in feedback_status(kb)["feedback"]:
        pieces.append(_idea_piece("feedback", _idea_key("feedback", f["ref"].removeprefix("feedback:")), f["words"],
                                  f["recorded_at"], ref=f["ref"], status=f["status"],
                                  classification=f["classification"], about=f["about"]))
    return pieces


def local_pieces(kb: KnowledgeBase, now: datetime | None = None, side: str | None = None) -> list[dict]:
    """Every piece the local sources hold today (agents and ideas; no skills since BF-0024, the platform ones are read live from the repo; no profile since WS-0058), as {kind, key, title, content, format, visibility}.

    With `side` ("pc" or "vps") only the agents that run on that side: each side publishes only what it runs."""
    from galecore_ai.application import tasks as t  # lazy: tasks imports the CLI side lazily too

    pieces: list[dict] = []
    for task in (x for x in t.list_tasks(kb) if x["status"] != "cancelled"
                 and (side is None or x["runs_on"] == side)):   # a cancelled task is history
        pieces.append({"kind": "agent", "key": _slug(task["id"]), "title": f"{task['id']} ({task['capability']})",
                       "content": json.dumps({"id": task["id"], **agent_state(kb, task["id"], now)},
                                             ensure_ascii=False),
                       "format": "json", "visibility": "private"})
    pieces += idea_pieces(kb)
    return pieces


def sync(client: SpaceClient, pieces: list[dict], seen: dict[tuple, int] | None = None,
         current_items: list[dict] | None = None) -> dict:
    """Write the pieces that are new or changed; return what was created, updated and left alone.

    `seen` (kind, key) -> version read before deciding: a piece whose version moved since (the monitor wrote a new
    request meanwhile) is not overwritten; the next pass picks it up.

    The current state is read only for the pieces' kind (BF-0017: the whole space is costly to download); with
    several kinds it is the whole space. `current_items` skips the read when the caller has a fresh one.
    """
    out = {"created": [], "updated": [], "unchanged": [], "deferred": []}
    if not pieces:
        return out
    if current_items is None:
        kinds = {p["kind"] for p in pieces}
        current_items = client.items(next(iter(kinds)))["items"] if len(kinds) == 1 else client.items()["items"]
    current = {(i["kind"], i["key"]): i for i in current_items}
    for p in pieces:
        before = current.get((p["kind"], p["key"]))
        same = before is not None and all(before.get(k) == p[k] for k in ("title", "content", "format", "visibility"))
        if same:
            out["unchanged"].append(f"{p['kind']}/{p['key']}")
            continue
        if seen is not None and before is not None and before.get("version") != seen.get((p["kind"], p["key"])):
            out["deferred"].append(f"{p['kind']}/{p['key']}")
            continue
        client.put(p["kind"], p["key"], title=p["title"], content=p["content"], fmt=p["format"],
                   visibility=p["visibility"])
        out["created" if before is None else "updated"].append(f"{p['kind']}/{p['key']}")
    return out


def _agent_items(client: SpaceClient, cloud: bool = False, rows: list[dict] | None = None) -> list[tuple[dict, dict]]:
    """The readable agent pieces: the PC's own, or with `cloud` the ones that run in the cloud (WS-0079).

    The PC publishes, applies requests to and deletes only its own: a `runs_on: "cloud"` piece belongs to the Lab's
    routine flow (`agent_cloud`) and is never touched here.
    """
    out = []
    for item in (rows if rows is not None else client.items("agent")["items"]):
        try:
            content = json.loads(item["content"])
        except (json.JSONDecodeError, TypeError):
            continue
        if isinstance(content, dict) and (content.get("runs_on") == "cloud") == cloud:
            out.append((item, content))
    return out


def _create_agent(kb: KnowledgeBase, scheduler, item: dict, content: dict, create, req: dict, user, now) -> dict:
    """A new agent asked for in the monitor (WS-0055): the piece's key is the slug of its id; only skills that run
    through the model, read-only, from the catalog's schedulable ones."""
    from galecore_ai.application import tasks as t

    out = {"agent": item["key"], "status": None, "result": "refused"}
    try:
        at = datetime.fromisoformat(str(req.get("at", "")))
        if at.tzinfo is None or at > datetime.now(UTC) + timedelta(minutes=10):
            raise ValueError("pedido sin hora válida")
        if not isinstance(create, dict) or _slug(str(create.get("id", ""))) != item["key"] or set(create) - {"id", "kind", "objective", "schedule", "strategy", "model", "tools", "delivery"}:
            raise ValueError("pedido de alta inválido")
        kind = str(create.get("kind", ""))
        if t.schedulable_entry(kind).schedulable.runs != "model":
            raise t.TaskError("sólo se crean agentes de skills que corren por el modelo")
        t.create(kb=kb, scheduler=scheduler, task_id=item["key"], strategy=create.get("strategy"),
                 objective=str(create.get("objective", "")), sources=["GaleCore"],
                 expected_result=f"Una corrida completa de {kind} con su resultado guardado",
                 schedule=Schedule.model_validate(create.get("schedule") or {}), capability=kind,
                 prompt=f"Alta desde el monitor por {user} ({req['at']})", now=now, model=create.get("model"),
                 tools=create.get("tools"), delivery=create.get("delivery"))
        out["result"] = "applied"
    except (t.TaskError, OSError, ValueError) as exc:
        out["error"] = str(exc)[:300]
    return out


def _side_of(content: dict) -> str:
    """Which side runs the agent a piece describes; the pieces that predate WS-0079 say nothing: the PC."""
    return content.get("runs_on") or "pc"


def apply_requests(client: SpaceClient, kb: KnowledgeBase, scheduler, now: datetime | None = None,
                   items: list[tuple[dict, dict]] | None = None, side: str | None = None) -> list[dict]:
    """Carry out the on/off requests the monitor wrote into the agent pieces; return what was done or refused.

    Only an agent of this PC whose slug is the piece's key is touched (the id comes from GaleCore). A request older
    than the agent's last change is refused: the owner decided something later (on this PC or by chat).
    With `side`, the pieces of the other side are ignored (its own runner applies them).
    """
    from galecore_ai.application import tasks as t

    known = {_slug(x["id"]): x["id"] for x in t.list_tasks(kb)}
    done = []
    for item, content in (items if items is not None else _agent_items(client)):
        if side is not None and _side_of(content) != side:
            continue
        req = content.get("request") or {}
        if not isinstance(req, dict):
            continue
        wanted = req.get("status")
        settings = req.get("settings")
        create = req.get("create")
        if wanted not in ("active", "paused") and settings is None and create is None:
            continue
        if create is not None and item["key"] not in known:
            done.append(_create_agent(kb, scheduler, item, content, create, req, client.user, now))
            continue
        if create is not None:
            done.append({"agent": item["key"], "status": wanted, "result": "refused", "error": "el agente ya existe"})
            continue
        task_id = known.get(item["key"])
        if task_id is None or task_id != content.get("id"):
            done.append({"agent": item["key"], "status": wanted, "result": "refused",
                         "error": "este agente no existe en la PC donde corren los agentes"})
            continue
        try:
            task = t.load(kb, task_id)
            at = datetime.fromisoformat(str(req.get("at", "")))
            if at.tzinfo is None:
                raise ValueError("naive")
        except ValueError:
            done.append({"agent": item["key"], "status": wanted, "result": "refused", "error": "pedido sin hora válida"})
            continue
        if task.status == "cancelled":
            done.append({"agent": item["key"], "status": wanted, "result": "refused",
                         "error": "el agente está cancelado; se vuelve a crear desde el chat"})
            continue
        if settings is None and task.status == wanted:
            done.append({"agent": item["key"], "status": wanted, "result": "already"})
            continue
        if at > datetime.now(UTC) + timedelta(minutes=10):
            done.append({"agent": item["key"], "status": wanted, "result": "refused",
                         "error": "pedido con hora futura (¿reloj del navegador adelantado?)"})
            continue
        if at < task.updated_at:
            done.append({"agent": item["key"], "status": wanted, "result": "refused",
                         "error": f"superado por un cambio posterior ({task.updated_at:%Y-%m-%d %H:%M} UTC)"})
            continue
        try:
            prompt = f"Pedido desde el monitor por {client.user} ({req['at']})"
            if settings is not None:
                if wanted is not None or not isinstance(settings, dict):
                    raise t.TaskError("pedido de configuración inválido; enviá instrucciones/modelo por separado del estado")
                settings = dict(settings)
                schedule = Schedule.model_validate(settings.pop("schedule")) if "schedule" in settings else None
                if settings:
                    t.set_settings(kb=kb, task_id=task_id, settings=settings, prompt=prompt,
                                   expected_updated_at=task.updated_at, now=now)
                if schedule is not None:
                    t.set_frequency(kb=kb, scheduler=scheduler, task_id=task_id, schedule=schedule, prompt=prompt,
                                    now=now)
            else:
                change = t.resume if wanted == "active" else t.pause
                change(kb=kb, scheduler=scheduler, task_id=task_id, now=now, prompt=prompt)
            done.append({"agent": item["key"], "status": wanted, "result": "applied"})
        except (t.TaskError, OSError, ValueError) as exc:
            done.append({"agent": item["key"], "status": wanted, "result": "refused", "error": str(exc)[:300]})
    return done


SUPERVISOR_KEY = "supervisor"
ALERTS_SHOWN = 20


def active_watches(kb: KnowledgeBase, now: datetime | None = None, names: dict[str, str] | None = None) -> list[dict]:
    """What the supervisor's piece publishes (WS-0107 tramo 3): the active rules and those that ended in the last 7 days,
    each with its summary (last pass, closest reading, met, failures, days, gaps); no reminders, no raw lines."""
    from galecore_ai.application import watch_runs

    return watch_runs.published(kb, now, names)


def _watch_piece(kb: KnowledgeBase, item: dict | None, now: datetime | None = None) -> dict:
    content = json.loads(item["content"]) if item else {
        "id": SUPERVISOR_KEY, "capability": "supervisor", "status": "active", "state": "PENDING",
        "state_detail": "Sin pasada del supervisor publicada.", "last_run": None,
    }
    if not isinstance(content, dict):
        raise KnowledgeError("supervisor content is not an object")
    watches = active_watches(kb, now, content.get("names"))
    if not content.get("names"):
        previous = content.get("watches")
        previous = previous if isinstance(previous, list) else []
        labels = {w["id"]: w["label"] for w in previous
                  if isinstance(w, dict) and isinstance(w.get("id"), str)
                  and isinstance(w.get("label"), str) and w["label"].strip()}
        for rule in watches:
            if rule["id"] in labels:
                rule["label"] = labels[rule["id"]]
    content["watches"] = watches
    # The alerts and their analyses are refreshed from the local record too (WS-0119): a script agent's notice reaches the
    # monitor on the next publication, not on the supervisor's next pass.
    from galecore_ai.application import alert_analysis
    from galecore_ai.application import supervisor as sv

    shown = sv.view(kb, ALERTS_SHOWN, today=(now or datetime.now(UTC)).astimezone(sv.NEW_YORK).date(), today_only=True)
    content["alerts"] = shown
    content["analyses"] = alert_analysis.view(kb, [a["id"] for a in shown], now)
    return {"kind": "agent", "key": SUPERVISOR_KEY,
            "title": item["title"] if item else "Avisos y supervisión de estrategias",
            "content": json.dumps(content, ensure_ascii=False), "format": "json",
            "visibility": item.get("visibility", "private") if item else "private"}


def publish_watches(client: SpaceClient, kb: KnowledgeBase, now: datetime | None = None) -> dict:
    """Refresh only the chart's rules, without scanning the market or consuming monitor requests."""
    item = next((i for i in client.items("agent")["items"] if i["key"] == SUPERVISOR_KEY), None)
    piece = _watch_piece(kb, item, now)
    seen = {("agent", SUPERVISOR_KEY): item["version"]} if item else {}
    return sync(client, [piece], seen)


def supervisor_piece(kb: KnowledgeBase, scan: dict, response_errors: dict[str, str] | None = None,
                     now: datetime | None = None, unwatch_errors: dict[str, str] | None = None) -> dict:
    """The supervisor (WS-0007) as an agent piece: its last pass and the latest alerts with their decision.

    The monitor sounds for an alert it has not seen and shows its options; the owner's answer comes back in
    ``responses`` (alert id -> {choice, words, expected, review_by, at}) and `apply_responses` records it.
    ``analyses`` carries the stored analyses of the shown alerts (WS-0008); «Analizá este aviso» opens Claude Code in
    the monitor since P1-01c, so nothing comes back from the button.
    ``watches`` lists the active price rules (a price alert is not an agent; the pass just evaluates it) so the monitor
    draws them; deleting one comes back in ``unwatch`` (rule id -> {at}) and `apply_unwatch` cancels it.
    """
    from galecore_ai.application import alert_analysis
    from galecore_ai.application import supervisor as sv

    shown = sv.view(kb, ALERTS_SHOWN, today=(now or datetime.now(UTC)).astimezone(sv.NEW_YORK).date(), today_only=True)
    analyses = alert_analysis.view(kb, [a["id"] for a in shown], now)
    pending = [a for a in shown if a["decision"] is None and a["needs_decision"]]
    failed = "error" in scan or bool(scan.get("problems"))
    lines = [f"**{len(pending)} aviso(s) para decidir.**" if pending else "Nada para decidir.", ""]
    lines += [f"- {a['motivo']} — {a['propuesta']}" for a in pending]
    watches = active_watches(kb, now, scan.get("names"))
    content = {
        "id": SUPERVISOR_KEY, "capability": "supervisor", "status": "active", "schedule": "cada 5 minutos, sólo en rueda",
        "strategy": None,
        "objective": "Vigilar tus avisos de precio y las reglas de lo abierto en SHADOW (stop, cierres, precio, límite) y guardar tus decisiones",
        "state": "FAILED" if failed else "CURRENT",
        "state_detail": scan.get("error") or ("; ".join(scan["problems"]) if scan.get("problems") else None),
        "next_expected_at": None,
        "last_run": {"at": scan["at"], "result": scan.get("error") or
                     (f"{scan.get('checked', 0)} posición(es) revisadas, {len(scan.get('new', []))} aviso(s) nuevo(s)"
                      + (f"; sin leer: {'; '.join(scan['problems'])}" if scan.get("problems") else "")),
                     "invoked_by": "espacio-agentes", "failed": failed},
        "runs": 0, "findings": "\n".join(lines), "result_ref": None,
        "alerts": shown, "analyses": analyses, "watches": watches,
        **({"response_errors": response_errors} if response_errors else {}),
        **({"unwatch_errors": unwatch_errors} if unwatch_errors else {}),
    }
    return {"kind": "agent", "key": SUPERVISOR_KEY, "title": "Avisos y supervisión de estrategias",
            "content": json.dumps(content, ensure_ascii=False), "format": "json", "visibility": "private"}


def apply_responses(kb: KnowledgeBase, content: dict, user: str | None) -> tuple[list[dict], dict[str, str]]:
    """Record the answers the owner gave in the monitor; return (what was done, alert id -> why it was refused)."""
    from galecore_ai.application import supervisor as sv

    done, errors = [], {}
    answered = sv.decisions(kb)
    for alert_id, r in (content.get("responses") or {}).items():
        if alert_id in answered or not isinstance(r, dict):
            continue
        try:
            review_by = date.fromisoformat(r["review_by"]) if r.get("review_by") else None
            sv.decide(kb=kb, alert_id=alert_id, choice=str(r.get("choice", "")), words=str(r.get("words") or ""),
                      expected=str(r.get("expected") or ""), review_by=review_by, source="monitor",
                      prompt=f"Respuesta desde el monitor por {user} ({r.get('at', 'sin hora')})")
            done.append({"alert": alert_id, "result": "recorded"})
        except (KnowledgeError, ValueError) as exc:
            errors[alert_id] = str(exc)[:300]
            done.append({"alert": alert_id, "result": "refused", "error": errors[alert_id]})
    return done, errors


def apply_unwatch(kb: KnowledgeBase, content: dict, user: str | None) -> dict[str, str]:
    """Cancel the price rules the owner deleted in the monitor; return rule id -> why it failed (gone = idempotent)."""
    from galecore_ai.application import watch

    errors = {}
    met = watch._met(kb)
    active = {r.id for r in watch.rules(kb) if watch.status(kb, r, met=met) == "active"}
    for rule_id, r in (content.get("unwatch") or {}).items():
        if rule_id not in active:
            continue
        at = r.get("at", "sin hora") if isinstance(r, dict) else "sin hora"
        try:
            watch.cancel(kb, rule_id, words="borrado desde el gráfico",
                         prompt=f"Borrado desde el monitor por {user} ({at})")
        except KnowledgeError as exc:
            errors[rule_id] = str(exc)[:300]
    return errors


def _ideas_stamp(pieces: list[dict]) -> str:
    return hashlib.sha256(json.dumps(pieces, sort_keys=True, ensure_ascii=False).encode("utf-8")).hexdigest()


def _ideas_stamp_path(kb: KnowledgeBase):
    return kb.workspace / ".local" / "space-ideas.sha256"     # `.local/` is per-PC and never versioned


def _read_ideas_stamp(kb: KnowledgeBase) -> str | None:
    try:
        return _ideas_stamp_path(kb).read_text(encoding="utf-8").strip()
    except OSError:
        return None


def _write_ideas_stamp(kb: KnowledgeBase, stamp: str) -> None:
    try:
        path = _ideas_stamp_path(kb)
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(stamp, encoding="utf-8")
    except OSError:
        pass


def publish_agents(client: SpaceClient, kb: KnowledgeBase, scheduler, now: datetime | None = None,
                   supervise=None, side: str | None = None) -> dict:
    """Apply the monitor's requests, then publish every agent's state (only the ones that changed are written).

    A refusal stays in the piece (`request_error`) until the next request. A piece whose agent is cancelled or gone
    from this PC is removed from the space (WS-0063), unless a refused request must still be explained: then it is published as cancelled once.
    With `side` ("pc" or "vps") only the agents that run there are published, and the pieces of the other side are
    neither answered nor deleted: each runner owns its own (the VPS one no longer overwrites the PC's last run).
    """
    agent_rows = client.items("agent")["items"]    # one read for the pass (BF-0017)
    items = _agent_items(client, rows=agent_rows)
    # Every agent piece, readable or not: one with broken content must not stay deferred forever.
    seen = {("agent", i["key"]): i["version"] for i in agent_rows}
    requests = apply_requests(client, kb, scheduler, now, items, side)
    refused = {r["agent"]: r["error"] for r in requests if r["result"] == "refused"}
    kept = {i["key"]: c["request_error"] for i, c in items if c.get("request_error") and not c.get("request")}
    cloud_keys = {i["key"] for i, _ in _agent_items(client, cloud=True, rows=agent_rows)}
    pieces = [p for p in local_pieces(kb, now, side) if p["kind"] == "agent" and p["key"] not in cloud_keys]
    responses: list[dict] = []
    if supervise is not None:                    # WS-0007: answers first, then a pass, then the piece
        from galecore_ai.application import supervisor as sv

        mine = next((c for i, c in items if i["key"] == SUPERVISOR_KEY), {})
        at = (now or datetime.now(UTC)).isoformat()
        try:
            responses, errors = apply_responses(kb, mine, client.user)
            unwatch_errors = apply_unwatch(kb, mine, client.user)
            try:
                scan = sv.scan(kb, supervise, now)
            except sv.SupervisorError as exc:
                scan = {"at": at, "error": str(exc)}
            pieces.append(supervisor_piece(kb, scan, errors, now, unwatch_errors))
        except (KnowledgeError, ValueError) as exc:   # a damaged alert or log: the other agents still publish
            responses = [{"result": "refused", "error": str(exc)[:300]}]
            keep = {k: mine[k] for k in ("alerts", "responses", "analyses", "unwatch") if k in mine}
            pieces.append({"kind": "agent", "key": SUPERVISOR_KEY, "title": "Avisos y supervisión de estrategias",
                           "format": "json", "visibility": "private",
                           "content": json.dumps({**mine, **keep, "id": SUPERVISOR_KEY, "capability": "supervisor",
                                                  "status": "active", "state": "FAILED",
                                                  "state_detail": f"registro de avisos dañado: {str(exc)[:200]}",
                                                  "last_run": {"at": at, "result": "falló", "failed": True}},
                                                 ensure_ascii=False)})
    else:                                       # a plain sync refreshes chart rules, never a supervisor pass
        item = next((i for i, _ in items if i["key"] == SUPERVISOR_KEY), None)
        if item is not None or ("agent", SUPERVISOR_KEY) not in seen:
            try:
                if item is not None:
                    seen[("agent", SUPERVISOR_KEY)] = item["version"]
                piece = _watch_piece(kb, item, now)
                shown = json.loads(piece["content"])
                if item is not None or shown["watches"] or shown["alerts"]:
                    pieces.append(piece)
            except (KnowledgeError, ValueError, OSError):
                responses = [{"result": "refused", "error": "No se pudieron actualizar los avisos; "
                              "el supervisor publicado se conserva. Revisá sus registros locales."}]
    for p in pieces:
        error = refused.get(p["key"]) or kept.get(p["key"])
        if error:                                # the monitor shows why it did not happen
            p["content"] = json.dumps({**json.loads(p["content"]), "request_error": error}, ensure_ascii=False)
    live = {p["key"] for p in pieces}
    for item, content in items:
        if item["key"] == SUPERVISOR_KEY:          # not a task: it is refreshed above, never deleted here
            continue
        if side is not None and _side_of(content) != side:   # the other side's: its runner keeps it
            continue
        if item["key"] not in live and not refused.get(item["key"]):
            client.delete("agent", item["key"])    # WS-0063: a cancelled or gone task is history, not a piece in the space
            continue
        if item["key"] not in live and content.get("status") != "cancelled":
            gone = {k: content[k] for k in ("id", "capability", "schedule", "strategy", "objective") if k in content}
            pieces.append({"kind": "agent", "key": item["key"], "title": item["title"], "format": "json",
                           "visibility": item.get("visibility", "private"),
                           "content": json.dumps({**gone, "status": "cancelled", "state": "CANCELLED",
                                                  "request_error": refused.get(item["key"])}, ensure_ascii=False)})
    # No `current_items` here: the sync re-reads (filtered by kind) so a request the monitor wrote since `agent_rows`
    # changes the version and defers the piece instead of being overwritten.
    result = sync(client, pieces, seen)
    try:                                         # ideas: published as they are, never deleted from the space
        idea_list = idea_pieces(kb)
        stamp = _ideas_stamp(idea_list)
        if stamp != _read_ideas_stamp(kb):       # BF-0017: unchanged local ideas are not read back every pass
            ideas = sync(client, idea_list)
            result = {k: result[k] + ideas[k] for k in result}
            if not ideas["deferred"]:
                _write_ideas_stamp(kb, stamp)
    except (KnowledgeError, OSError, ValueError):   # a damaged local record must not stop the agents
        pass
    return {"requests": requests, "responses": responses, **result}


def ideas(client: SpaceClient, source: str | None = None, status: str | None = None, mine: bool = False) -> dict:
    """The `idea` pieces of everyone (own and shared by others), each with its author, newest first."""
    space = client.items("idea")
    rows = [(i, True) for i in space["items"]] + ([] if mine else [(i, False) for i in space["shared"]])
    out = []
    for item, own in rows:
        try:
            c = json.loads(item["content"])
        except (json.JSONDecodeError, TypeError):
            continue
        if not isinstance(c, dict) or (source and c.get("source") != source) or (status and c.get("status") != status):
            continue
        out.append({"author": item.get("owner") or (client.user if own else None), "own": own, "key": item["key"],
                    "title": item["title"], **c, "updated_at": item.get("updatedAt")})
    out.sort(key=lambda x: str(x.get("created_at", "")), reverse=True)
    by_author: dict[str, int] = {}
    for x in out:
        by_author[str(x["author"])] = by_author.get(str(x["author"]), 0) + 1
    return {"count": len(out), "by_author": by_author, "ideas": out}


DISABLED_KEY = "skills-desactivadas"   # convention of the trader: JSON list of the skill keys he turned off (BF-0024)


def disabled_skills(piece: dict | None) -> list[str]:
    """The skill keys the trader turned off, from his `skills-desactivadas` convention (absent or malformed: none)."""
    try:
        data = json.loads((piece or {}).get("content") or "[]")
    except (TypeError, ValueError):
        return []
    return [str(k) for k in data if str(k).strip()] if isinstance(data, list) else []


def _skill_blurb(piece: dict) -> str:
    """One line of what a text skill is for: the description of its frontmatter, else its first line."""
    text = str(piece.get("content", ""))
    try:
        return skill_space.frontmatter(text)["description"][:140]
    except Exception:  # noqa: BLE001 - a skill without frontmatter is still named
        return next((ln.strip() for ln in text.splitlines() if ln.strip()), "")[:140]


def _skill_with_code_line(label: str, piece: dict, folder: dict) -> str:
    scripts = " | ".join(skill_space.scripts_of(folder)) or "sin scripts"
    return (f"  skill {label} «{folder.get('name') or piece['title']}» (con scripts: `skill run {piece['key']} "
            f"<{scripts}>`): {str(folder.get('description', ''))[:140]}")


INSTRUMENTS = {"acciones": "acciones", "etf": "ETF", "opciones": "opciones", "futuros": "futuros", "cedear": "CEDEAR",
               "bonos-ar": "bonos argentinos", "on": "obligaciones negociables", "treasuries": "Treasuries",
               "fci": "FCI", "cauciones": "cauciones", "cripto": "cripto", "monedas": "monedas"}
MARKETS = {"nyse": "NYSE", "nasdaq": "Nasdaq", "cboe": "Cboe", "cme": "CME", "byma": "BYMA", "mae": "MAE",
           "a3": "A3 Mercados", "cripto": "cripto"}


def universe_line(piece: dict | None) -> str:
    """WS-0128: what the trader operates (cards in `profile/perfil`), one line. It orders and picks examples; it does
    not cut: anything else is answered just as fully."""
    try:
        data = json.loads(piece["content"]) if piece else {}
    except (ValueError, TypeError):
        return ""
    if not isinstance(data, dict):
        return ""
    parts = []
    for key, names, label in (("instruments", INSTRUMENTS, "opera"), ("markets", MARKETS, "mercados")):
        chosen = [names[i] for i in data.get(key) or [] if isinstance(i, str) and i in names]
        if chosen:
            parts.append(f"{label}: {', '.join(chosen)}")
    return f"  {' · '.join(parts)} (ordena y elige ejemplos; lo demás se responde igual)" if parts else ""


def context(client: SpaceClient) -> str:
    """The session's opening summary: the trader's name, interests and memory (the whole profile, WS-0058), and what they have.
    BF-0017: only the kinds it uses (convention, memory, skill, profile), one call each, not the whole space."""
    got = [client.items(k) for k in ("convention", "memory", "skill", "profile")]
    own = [i for g in got for i in g["items"]]
    shared = [i for g in got for i in g["shared"]]
    by_kind: dict[str, list[dict]] = {}
    for i in own:
        by_kind.setdefault(i["kind"], []).append(i)
    lines = [f"[espacio] {client.user}"]
    conventions = {c["key"]: c for c in by_kind.get("convention", [])}
    for key, label in {"como-te-llamo": "nombre", "intereses": "intereses"}.items():
        if text := " ".join(str(conventions.get(key, {}).get("content", "")).split()):
            lines.append(f"  {label}: {text}")
    if line := universe_line(next((p for p in by_kind.get("profile", []) if p["key"] == "perfil"), None)):
        lines.append(line)
    for m in by_kind.get("memory", []):  # title + one line each: short enough to go whole
        lines.append(f"  memoria — {m['title']}: " + " ".join(str(m.get("content", "")).split()))
    if by_kind.get("skill"):
        lines.append(f"  además: {len(by_kind['skill'])} skills")
    # The trader's own skills (created in the monitor) and the shared ones are not all in the catalog: name them so a
    # request can use one (WS-0054); BF-0024: the owner's methods (market-story, company-research, research) are shared
    # pieces of his space and are named here, one line each, so is every text skill shared by someone else.
    for s in by_kind.get("skill", []):
        folder = skill_space.parse_piece(s)
        if folder is not None:   # WS-0099: a skill with code, own (private or shared): its description, how to run it
            lines.append(_skill_with_code_line("propia", s, folder))
        else:
            label = "propia compartida" if s.get("visibility") == "shared" else "propia"
            lines.append(f"  skill {label} «{s['title']}» (`space show skill/{s['key']}`): {_skill_blurb(s)}")
    for s in (i for i in shared if i["kind"] == "skill"):   # others' shared skills are named too
        who = f"compartida de {s.get('owner') or 'otro'}"
        if (folder := skill_space.parse_piece(s)) is not None:
            lines.append(_skill_with_code_line(who, s, folder))
        else:
            lines.append(f"  skill {who} «{s['title']}» (`space show skill/{s['key']}`): {_skill_blurb(s)}")
    if off := disabled_skills(conventions.get(DISABLED_KEY)):
        lines.append(f"  skills desactivadas: {', '.join(off)} (no las uses)")
    lines.append("  detalle: `space list [--kind K]` · `space show K/clave`")
    return "\n".join(lines)
