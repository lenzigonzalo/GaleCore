"""WS-0118: GaleCore evaluates the owner's rules by event; galecore-ai gives it the list and handles what it reports."""

from __future__ import annotations

from datetime import date, time

from galecore_ai.application import supervisor, watch
from galecore_ai.contracts.supervision import AlertKind
from tests.unit.test_knowledge import NOW, kb  # noqa: F401  (kb is a fixture)
from tests.unit.test_watch import IN_SESSION, add, reader


def test_api_rules_lists_what_galecore_can_see_and_the_coming_sessions(kb):  # noqa: F811
    add(kb)
    watch.remind(kb, words="revisalo a las 13:50", prompt="recordame", on=date(2026, 9, 24), at=time(13, 50), now=NOW)
    watch.remind(kb, words="avisame cuando cierre", prompt="recordame", instance_id="inst-1", now=NOW)
    body = watch.api_rules(kb, NOW)
    by_metric = {r["metric"]: r for r in body["rules"]}
    assert by_metric["price"] == {"id": by_metric["price"]["id"], "symbol": "SPY", "metric": "price",
                                  "condition": "below", "threshold": 760.0}
    assert by_metric["date"]["dueAt"] == "2026-09-24T17:50:00+00:00"        # 13:50 New York (EDT)
    assert "open_positions" not in by_metric                                # read when SHADOW moves, not by GaleCore
    first = body["sessions"][0]
    assert first == {"openUtc": "2026-09-24T13:30:00+00:00", "closeUtc": "2026-09-24T20:00:00+00:00"}
    assert all(s["openUtc"] < s["closeUtc"] for s in body["sessions"])


def test_a_met_rule_uses_the_value_galecore_saw_and_reads_nothing(kb):  # noqa: F811
    rule = add(kb)
    calls: list[str] = []
    result = supervisor.on_events(kb, reader(mid=9999, calls=calls),
                                  [{"kind": "rule_met", "ruleId": rule.id, "value": 759.5}], IN_SESSION)
    [alert] = [a for a in supervisor.alerts(kb) if a.kind == AlertKind.WATCH]
    assert alert.dato["value"] == 759.5 and alert.id in result["new"]
    assert not any("Quote" in c for c in calls)                             # the tick already happened
    assert watch.api_rules(kb, IN_SESSION)["rules"] == []                   # met: GaleCore stops watching it


def test_the_same_event_twice_raises_one_alert(kb):  # noqa: F811
    rule = add(kb)
    ev = [{"kind": "rule_met", "ruleId": rule.id, "value": 759.5}]
    supervisor.on_events(kb, reader(), ev, IN_SESSION)
    again = supervisor.on_events(kb, reader(), ev, IN_SESSION)
    assert again["new"] == [] and len(supervisor.alerts(kb)) == 1


def test_a_shadow_event_looks_at_shadow_but_not_at_the_price_rules(kb):  # noqa: F811
    add(kb)
    calls: list[str] = []
    result = supervisor.on_events(kb, reader(calls=calls), [{"kind": "shadow", "reason": "position_closed"}], IN_SESSION)
    assert "/App/Runtime/Instances" in calls
    assert not any("Quote" in c for c in calls) and result["new"] == []
    assert result["events"] == ["shadow"]


def test_a_day_event_alone_reads_nothing(kb):  # noqa: F811
    rule = add(kb)
    calls: list[str] = []
    result = supervisor.on_events(kb, reader(calls=calls),
                                  [{"kind": "day", "day": [{"ruleId": rule.id, "readings": 3, "nearest": 761.2}]}],
                                  IN_SESSION)
    assert calls == [] and result["new"] == [] and result["events"] == ["day"]


def test_what_galecore_cannot_evaluate_shows_as_a_problem(kb):  # noqa: F811
    add(kb)
    reason = "Sin precio de SPY desde las 10:12 (NY): sus reglas de precio no se están evaluando"
    result = supervisor.on_events(kb, reader(), [{"kind": "health", "reason": reason}], IN_SESSION)
    assert reason in result["problems"] and result["new"] == []


def test_a_rule_galecore_did_not_get_is_not_announced_as_watched():
    from galecore_ai.adapters.cli import _watch_note
    assert "con cada dato" in _watch_note({"status": "PUBLISHED"})
    assert "todavía no la recibió" in _watch_note({"status": "PUBLISHED", "galecore": {"status": "PENDING"}})
