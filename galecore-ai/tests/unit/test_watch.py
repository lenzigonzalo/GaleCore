"""P1-01b (U-69): «avisame si SPY baja a 760» is a rule the supervisor checks by code; the model never watches."""

from __future__ import annotations

import json
from datetime import timedelta

import pytest

from galecore_ai.application import supervisor, watch
from galecore_ai.application.knowledge import KnowledgeError
from galecore_ai.contracts.supervision import AlertKind
from tests.unit.test_knowledge import NOW, kb  # noqa: F401  (kb is a fixture)
from tests.unit.test_strategy import research_ref  # noqa: F401  (a fixture)

IN_SESSION = NOW.replace(hour=15)          # 11:00 New York, a Wednesday
PRE_MARKET = NOW.replace(hour=12)          # 08:00 New York


def quote(mid):
    return {"type": "FEED_DATA", "data": [{"eventType": "Quote", "eventSymbol": "SPY", "midPrice": mid}]}


def reader(*, mid=777.8, gex=None, calls=None, fail_quote=False):
    def read(path):
        if calls is not None:
            calls.append(path)
        if path == "/App/Runtime/Instances":
            return []
        if path.startswith("/Data/Tastytrade/MarketData/Quote"):
            if fail_quote:
                raise supervisor.SupervisorError("GET quote -> HTTP 502")
            return quote(mid)
        if path.startswith("/App/Gex/Analysis"):
            return {"gex": {"global": gex or {}}}
        if path.startswith("/App.Analytics/IVRank"):
            return {"ivRank": 16.5}
        raise AssertionError(path)
    return read


def add(kb, **kw):  # noqa: F811
    args = {"symbol": "SPY", "metric": "price", "condition": "below", "threshold": 760.0,
            "words": "avisame si SPY baja a 760", "prompt": "seteame una alerta si el spy baja a 760", "now": NOW}
    return watch.add(kb, **{**args, **kw})


def test_the_request_is_stored_as_a_rule_with_the_owners_words(kb):  # noqa: F811
    rule = add(kb)
    assert rule.content_hash and rule.words == "avisame si SPY baja a 760"
    [shown] = watch.view(kb, NOW)
    assert shown["status"] == "active" and shown["alert"] is None and shown["threshold"] == 760.0
    assert watch.describe(rule) == "precio de SPY ≤ 760"


def test_bad_symbols_and_the_same_active_rule_are_refused(kb):  # noqa: F811
    add(kb)
    with pytest.raises(KnowledgeError, match="already active"):
        add(kb)
    with pytest.raises(KnowledgeError, match="ticker"):
        add(kb, symbol="spy; rm")
    with pytest.raises(KnowledgeError):
        add(kb, metric="net_gex")
    with pytest.raises(KnowledgeError, match="finite"):
        add(kb, threshold=float("nan"))
    with pytest.raises(KnowledgeError, match="past"):
        add(kb, until=NOW - timedelta(days=1))


def test_above_the_level_is_quiet_and_the_cross_alerts_once(kb):  # noqa: F811
    add(kb)
    out = supervisor.scan(kb, reader(mid=777.8), IN_SESSION)
    assert out["new"] == [] and out["watched"] == 1 and out["problems"] == []
    out = supervisor.scan(kb, reader(mid=759.9), IN_SESSION + timedelta(minutes=5))
    [alert] = supervisor.alerts(kb)
    assert out["new"] == [alert.id] and alert.kind == AlertKind.WATCH
    assert alert.dato["value"] == 759.9 and "precio de SPY ≤ 760: ahora 759.9" in alert.motivo
    assert "avisame si SPY baja a 760" in alert.regla and alert.options == ["visto"]
    again = supervisor.scan(kb, reader(mid=755.0), IN_SESSION + timedelta(minutes=10))
    assert again["new"] == [] and again["watched"] == 0
    assert watch.view(kb, IN_SESSION)[0]["status"] == "met"


def test_only_the_regular_session_is_watched(kb):  # noqa: F811
    add(kb)
    calls = []
    out = supervisor.scan(kb, reader(mid=700.0, calls=calls), PRE_MARKET)
    assert out["new"] == [] and out["watched"] == 0 and calls == ["/App/Runtime/Instances"]


def test_a_number_galecore_cannot_give_is_a_problem_never_not_met(kb):  # noqa: F811
    add(kb)
    out = supervisor.scan(kb, reader(mid="NaN"), IN_SESSION)
    assert out["new"] == [] and "no dio precio de SPY" in out["problems"][0]
    out = supervisor.scan(kb, reader(fail_quote=True), IN_SESSION)
    assert "HTTP 502" in out["problems"][0]


def test_gex_levels_and_one_read_per_source(kb):  # noqa: F811
    add(kb, metric="gamma_zero", condition="above", threshold=770.0)
    add(kb, metric="put_wall", condition="below", threshold=750.0)
    calls = []
    out = supervisor.scan(kb, reader(gex={"gammaZeroLevel": 771.1, "putWall": 755.0}, calls=calls), IN_SESSION)
    assert [c for c in calls if c.startswith("/App/Gex")] == ["/App/Gex/Analysis?symbol=SPY"]
    [alert] = supervisor.alerts(kb)
    assert out["new"] == [alert.id] and alert.dato["metric"] == "gamma_zero"


def test_cancelled_and_expired_rules_are_not_watched(kb):  # noqa: F811
    rule = add(kb)
    add(kb, threshold=750.0, now=IN_SESSION - timedelta(hours=2), until=IN_SESSION - timedelta(hours=1))
    watch.cancel(kb, rule.id, words="sacala", prompt="sacá la alerta de 760", now=NOW)
    with pytest.raises(KnowledgeError, match="cancelled"):
        watch.cancel(kb, rule.id, words="", prompt="otra vez", now=NOW)
    out = supervisor.scan(kb, reader(mid=700.0), IN_SESSION)
    assert out["new"] == [] and out["watched"] == 0
    assert {r["status"] for r in watch.view(kb, IN_SESSION)} == {"cancelled", "expired"}


def test_an_edited_rule_stops_the_pass(kb):  # noqa: F811
    rule = add(kb)
    path = kb.base / "supervision" / "rules" / f"{rule.id}.json"
    data = json.loads(path.read_text(encoding="utf-8"))
    data["threshold"] = 900.0
    path.write_text(json.dumps(data), encoding="utf-8")
    with pytest.raises(KnowledgeError, match="INTEGRITY_FAILED"):
        supervisor.scan(kb, reader(), IN_SESSION)


def test_the_alert_is_shown_like_the_others_and_its_answer_goes_to_the_portfolio(kb):  # noqa: F811
    add(kb)
    supervisor.scan(kb, reader(mid=759.0), IN_SESSION)
    [shown] = supervisor.view(kb)
    assert shown["kind"] == "watch" and shown["needs_decision"] is False and shown["strategy"] == "Alerta SPY"
    out = supervisor.decide(kb=kb, alert_id=shown["id"], choice="visto", words="", prompt="visto", now=IN_SESSION)
    assert out["project"] == "portfolio"


@pytest.mark.parametrize("payload", [[1], {"gex": "s"}, {"data": "x"}, {"data": [1]}, None])
def test_a_payload_in_another_shape_is_a_problem_not_a_crash(kb, payload):  # noqa: F811
    add(kb)
    add(kb, metric="gamma_zero", condition="above", threshold=770.0)
    out = supervisor.scan(kb, lambda path: [] if path == "/App/Runtime/Instances" else payload, IN_SESSION)
    assert out["new"] == [] and len(out["problems"]) == 2


def test_a_bad_until_is_a_json_error(kb, capsys, monkeypatch):  # noqa: F811
    from galecore_ai.adapters import cli
    monkeypatch.setattr(cli, "_build_knowledge_base", lambda: kb)
    monkeypatch.setattr("sys.argv", ["galecore-ai", "supervise", "watch", "--symbol", "SPY", "--below", "760",
                                     "--until", "31/10", "--text", "x", "--prompt", "x"])
    with pytest.raises(SystemExit):
        cli.main()
    assert "--until" in capsys.readouterr().out


# ── WS-0016 (U-65): the condition that invalidates a thesis ─────


def test_a_thesis_invalidation_names_its_strategies_and_says_so_in_the_alert(kb, research_ref):  # noqa: F811
    from galecore_ai.application import project
    from tests.unit.test_strategy import NAME, stored
    with pytest.raises(KnowledgeError, match="no strategy named"):
        add(kb, thesis="la prima de varianza paga en calma", strategies=[NAME])
    stored(kb, research_ref)
    with pytest.raises(KnowledgeError, match="names the thesis"):
        add(kb, thesis="la prima de varianza paga en calma")
    with pytest.raises(KnowledgeError, match="names the thesis"):
        add(kb, strategies=[NAME])
    rule = add(kb, thesis="la prima de varianza paga en calma", strategies=[NAME],
               words="si SPY pierde 760 la calma se terminó")
    [entry] = project.strategy_project(kb, NAME)["log"]["thesis"]
    assert "Deja de servir «la prima de varianza paga en calma» si precio de SPY ≤ 760" in entry["words"]
    assert rule.id in entry["words"]
    supervisor.scan(kb, reader(mid=759.0), IN_SESSION)
    [alert] = supervisor.alerts(kb)
    assert alert.strategy == NAME
    assert f"Se cumple lo que invalida «la prima de varianza paga en calma»; dependen de esa tesis: {NAME}." in alert.motivo
    assert alert.propuesta.startswith("Revisá esas estrategias")


def test_rules_stored_before_the_thesis_fields_keep_their_hash(kb):  # noqa: F811
    rule = add(kb)
    path = kb.base / "supervision" / "rules" / f"{rule.id}.json"
    data = json.loads(path.read_text(encoding="utf-8"))
    del data["thesis"], data["strategies"]          # what a rule written before WS-0016 has
    path.write_text(json.dumps(data), encoding="utf-8")
    assert watch.view(kb, NOW)[0]["status"] == "active"


# ── WS-0107 tramo 3: every metric rule leaves its passes ─────────────────────


def test_a_loose_rule_leaves_a_line_per_pass_and_a_failed_read_too(kb):  # noqa: F811
    from galecore_ai.application import watch_runs
    rule = add(kb)
    supervisor.scan(kb, reader(mid=777.8), IN_SESSION)
    supervisor.scan(kb, reader(fail_quote=True), IN_SESSION + timedelta(minutes=5))
    supervisor.scan(kb, reader(mid=759.0), IN_SESSION + timedelta(minutes=10))
    lines = watch_runs.lines(kb, rule.id)
    assert [(x["outcome"], x["value"]) for x in lines] == [("not_met", 777.8), ("failed", None), ("met", 759.0)]
    assert set(lines[0]) == {"at", "rule", "outcome", "value", "threshold"} and "HTTP 502" in lines[1]["reason"]
    assert (kb.base / "supervision" / "runs" / f"{rule.id}.jsonl").is_file()


def test_reminders_leave_no_passes(kb):  # noqa: F811
    from datetime import date
    rule = watch.remind(kb, words="revisalo", prompt="revisalo", on=date(2026, 12, 30), now=NOW)
    supervisor.scan(kb, reader(), IN_SESSION)
    assert not (kb.base / "supervision" / "runs" / f"{rule.id}.jsonl").exists()


def test_the_rule_runs_are_cut_to_the_last_2000_over_3000(kb):  # noqa: F811
    from galecore_ai.application import watch_runs
    rule = add(kb)
    path = kb.base / "supervision" / "runs" / f"{rule.id}.jsonl"
    path.parent.mkdir(parents=True)
    path.write_text("".join(json.dumps({"at": (IN_SESSION + timedelta(seconds=i)).isoformat(), "rule": rule.id,
                                        "outcome": "not_met", "value": 770.0 + i, "threshold": 760.0}) + "\n"
                            for i in range(watch_runs.LIMIT)), encoding="utf-8")
    watch_runs.note(kb, rule, IN_SESSION + timedelta(days=1), "not_met", 999.0)       # line 3001: over the limit
    lines = watch_runs.lines(kb, rule.id)
    assert len(lines) == watch_runs.KEEP
    assert lines[-1]["value"] == 999.0 and lines[0]["value"] == 770.0 + watch_runs.LIMIT - watch_runs.KEEP + 1


def test_the_summary_says_closest_met_failures_days_and_gaps(kb):  # noqa: F811
    from galecore_ai.application import watch_runs
    rule = add(kb)                                    # created Wed 23/09; below 760
    next_day = IN_SESSION + timedelta(days=1)
    supervisor.scan(kb, reader(mid=770.0), IN_SESSION)
    supervisor.scan(kb, reader(fail_quote=True), IN_SESSION + timedelta(minutes=5))
    supervisor.scan(kb, reader(mid=767.0), IN_SESSION + timedelta(minutes=10))
    supervisor.scan(kb, reader(mid=758.0), next_day + timedelta(days=1))          # Friday 25: met; Thursday: no read
    item = watch_runs.explain(kb, rule.id, next_day + timedelta(days=2))
    assert item["status"] == "met" and item["met_at"]["value"] == 758.0
    assert item["nearest"]["value"] == 758.0 and item["nearest"]["distance_pct"] == -0.26
    assert item["failures"] == {"count": 1, "last_at": (IN_SESSION + timedelta(minutes=5)).isoformat(),
                                "last_reason": item["failures"]["last_reason"]} and "HTTP 502" in item["failures"]["last_reason"]
    assert item["last"]["outcome"] == "met" and item["valid_reads"] == 3
    assert [d["day"] for d in item["days"]] == ["2026-09-25", "2026-09-23"]
    wed = item["days"][1]
    assert wed["passes"] == 3 and wed["failed"] == 1 and wed["met"] is False and wed["nearest"]["value"] == 767.0
    assert item["gaps"] == ["2026-09-24"]


def test_explain_of_a_rule_never_read_or_a_reminder_or_an_unknown_one(kb):  # noqa: F811
    from datetime import date

    from galecore_ai.application import watch_runs
    rule = add(kb)
    out = watch_runs.explain(kb, rule.id, IN_SESSION)
    assert out["last"] is None and out["nearest"] is None and out["met_at"] is None and out["failures"] is None
    assert out["days"] == [] and out["valid_reads"] == 0
    remind = watch.remind(kb, words="x", prompt="x", on=date(2026, 12, 30), now=NOW)
    with pytest.raises(KnowledgeError, match="reminder"):
        watch_runs.explain(kb, remind.id)
    with pytest.raises(KnowledgeError, match="no rule"):
        watch_runs.explain(kb, "nada")
