"""WS-0107 tramo 3: what each pass leaves for any metric rule (loose or of a strategy) and the summary built from it.

Every pass of a rule appends one line to ``<kb>/supervision/runs/<rule id>.jsonl`` (the format of a strategy's runs:
``seguimiento.run_line``). The file is cut to its last ``KEEP`` lines once it passes ``LIMIT``. The summary is what the
monitor reads (the ``watches`` of the supervisor's piece) and what ``supervise explain <rule>`` prints: last pass, closest
valid reading, when it was met, failures apart from «not met», the last days and the sessions without a valid reading.
Reminders (date, evaluation, open positions) leave nothing. Code only, no model.
"""

from __future__ import annotations

import json
from datetime import UTC, datetime, timedelta
from pathlib import Path

from galecore_ai.application import seguimiento, watch
from galecore_ai.application.knowledge import KnowledgeBase, KnowledgeError
from galecore_ai.application.market_clock import NEW_YORK
from galecore_ai.contracts.supervision import REMINDERS, AlertKind, WatchRule

LIMIT, KEEP = 3000, 2000
MIN_BYTES = 100 * LIMIT // 2
DAYS_SHOWN, GAPS_SHOWN = 10, 10
ENDED_DAYS = 7


def _path(kb: KnowledgeBase, rule_id: str) -> Path:
    return kb.base / "supervision" / "runs" / f"{rule_id}.jsonl"


def note(kb: KnowledgeBase, rule: WatchRule, now: datetime, outcome: str, value: float | None,
         reason: str = "") -> None:
    """One line of this pass; a reminder leaves none."""
    if rule.metric in REMINDERS:
        return
    path = _path(kb, rule.id)
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("a", encoding="utf-8", newline="\n") as fh:
        fh.write(json.dumps(seguimiento.run_line(rule, now, outcome, value, reason), ensure_ascii=False) + "\n")
    if path.stat().st_size < MIN_BYTES:       # a line is over 100 bytes: under this the file cannot hold LIMIT lines
        return
    kept = path.read_text(encoding="utf-8").splitlines()
    if len(kept) > LIMIT:
        path.write_text("\n".join(kept[-KEEP:]) + "\n", encoding="utf-8", newline="\n")


def lines(kb: KnowledgeBase, rule_id: str) -> list[dict]:
    path = _path(kb, rule_id)
    if not path.is_file():
        return []
    out = []
    for raw in path.read_text(encoding="utf-8").splitlines():
        try:
            x = json.loads(raw)
        except ValueError:
            continue
        if isinstance(x, dict) and x.get("at") and x.get("outcome"):
            out.append(x)
    return out


def _day(x: dict) -> str:
    return datetime.fromisoformat(x["at"]).astimezone(NEW_YORK).date().isoformat()


def _near(rule: WatchRule, mine: list[dict]) -> dict | None:
    """The valid reading closest to the level: {at, value, distance_pct}."""
    if not mine:
        return None
    x = min(mine, key=lambda y: abs(seguimiento._closeness(rule, y)))
    dist = seguimiento._closeness(rule, x)
    return {"at": x["at"], "value": x["value"],
            "distance_pct": round(dist / abs(rule.threshold) * 100, 2) if rule.threshold else None}


def summary(rule: WatchRule, runs: list[dict], start: datetime, end: datetime) -> dict:
    """last · nearest · met_at · failures · days (newest first) · gaps, from the rule's lines between start and end."""
    valid = [x for x in runs if x["outcome"] in ("met", "not_met") and isinstance(x.get("value"), int | float)]
    last = max(runs, key=lambda x: datetime.fromisoformat(x["at"]), default=None)
    hit = next((x for x in valid if x["outcome"] == "met"), None)
    failed = [x for x in runs if x["outcome"] == "failed"]
    by_day: dict[str, list[dict]] = {}
    for x in runs:
        by_day.setdefault(_day(x), []).append(x)
    days = []
    for day in sorted(by_day, reverse=True)[:DAYS_SHOWN]:
        mine = by_day[day]
        near = _near(rule, [x for x in mine if x["outcome"] in ("met", "not_met") and x in valid])
        days.append({"day": day, "passes": len(mine), "met": any(x["outcome"] == "met" for x in mine),
                     "failed": sum(x["outcome"] == "failed" for x in mine),
                     "nearest": {"at": near["at"], "value": near["value"]} if near else None})
    gaps = seguimiento.sessions_without_reading(start, end, valid)
    return {
        "last": ({"at": last["at"], "outcome": last["outcome"], "value": last.get("value"),
                  **({"reason": last["reason"]} if last.get("reason") else {})} if last else None),
        "nearest": _near(rule, valid),
        "met_at": {"at": hit["at"], "value": hit["value"]} if hit else None,
        "failures": ({"count": len(failed), "last_at": failed[-1]["at"], "last_reason": failed[-1].get("reason", "")}
                     if failed else None),
        "days": days, "gaps": gaps[-GAPS_SHOWN:],
    }


def _ended_at(kb: KnowledgeBase, rule: WatchRule, status: str, detected: dict[str, datetime]) -> datetime | None:
    if status == "met":
        return detected.get(f"watch:{rule.id}")
    if status == "cancelled":
        return seguimiento._cancelled_at(kb, rule)
    return rule.until if status == "expired" else None


def _display(kb: KnowledgeBase, rule: WatchRule) -> str | None:
    """The strategy's name as the trader wrote it («NVDA rebote»), not its key (``nvda_rebote``)."""
    from galecore_ai.application import seguimiento
    doc = seguimiento.latest(kb, rule.strategies[0]) if rule.strategies else None
    return doc.content.display_name if doc is not None else None


def item(kb: KnowledgeBase, rule: WatchRule, status: str, now: datetime, names: dict[str, str] | None = None,
         ended: datetime | None = None) -> dict:
    """One rule as the monitor reads it (contract §2): the fields it always had plus the summary."""
    return {"id": rule.id, "symbol": rule.symbol, "metric": rule.metric.value, "condition": rule.condition.value,
            "threshold": rule.threshold, "words": rule.words, "created_at": rule.created_at.isoformat(),
            "label": watch.describe(rule, names), "status": status,
            "until": rule.until.isoformat() if rule.until else None,
            "strategy": rule.strategies[0] if rule.strategies else None, "strategy_name": _display(kb, rule),
            "role": rule.role or None,
            "project": rule.project, "from_chat": rule.from_chat,
            **summary(rule, lines(kb, rule.id), rule.created_at, ended or now)}


def published(kb: KnowledgeBase, now: datetime | None = None, names: dict[str, str] | None = None) -> list[dict]:
    """The active rules and those that ended (met, cancelled, expired) in the last 7 days. A reminder is published
    only while active (the monitor lists it as armed); it leaves no passes."""
    from galecore_ai.application import supervisor
    now = now or datetime.now(UTC)
    alerts = [a for a in supervisor.alerts(kb) if a.kind == AlertKind.WATCH]
    met = {a.key.removeprefix("watch:"): a.id for a in alerts}
    detected = {a.key: a.detected_at for a in alerts}
    out = []
    for rule in watch.rules(kb):
        st = watch.status(kb, rule, now, met=met)
        if rule.metric in REMINDERS and st != "active":
            continue
        ended = None if st == "active" else _ended_at(kb, rule, st, detected)
        if st != "active" and (ended is None or ended < now - timedelta(days=ENDED_DAYS)):
            continue
        out.append(item(kb, rule, st, now, names, ended))
    return out


def explain(kb: KnowledgeBase, rule_id: str, now: datetime | None = None) -> dict:
    """«¿Por qué no entré?» of a loose rule: the same numbers as the piece, from its own lines. «No se cumplió»
    (``nearest``, ``gaps``) is apart from «falló el sistema» (``failures``)."""
    from galecore_ai.application import supervisor
    now = now or datetime.now(UTC)
    rule = next((r for r in watch.rules(kb) if r.id == rule_id), None)
    if rule is None:
        raise KnowledgeError(f"no rule {rule_id}")
    if rule.metric in REMINDERS:
        raise KnowledgeError(f"{rule_id} is a reminder: it leaves no passes to explain")
    detected = {a.key: a.detected_at for a in supervisor.alerts(kb) if a.kind == AlertKind.WATCH}
    st = watch.status(kb, rule, now)
    runs = lines(kb, rule.id)
    return {**item(kb, rule, st, now, ended=_ended_at(kb, rule, st, detected)),
            "valid_reads": sum(x["outcome"] in ("met", "not_met") for x in runs), "passes": len(runs)}
