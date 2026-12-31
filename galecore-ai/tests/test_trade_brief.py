import sqlite3
from datetime import UTC, datetime
from types import SimpleNamespace

from galecore_ai.application.trade_brief import reserve, run, validate


def test_spy_brief_uses_only_candidates_and_known_signals():
    now = datetime.now(UTC)
    data = {"at": now.isoformat(), "search": "test", "quality": "parcial",
            "ideas": [{"id": "A"}], "signals": ["SPY > 100", "SPY < 95"]}
    pick = {"id": "A", "why": "Riesgo acotado", "against": "Costo alto",
            "trigger": "SPY > 100", "invalid": "SPY < 95"}
    out = {"context": "Volatilidad alta", "risk": "Falta volumen", "picks": [pick]}

    def reply(**kwargs):
        assert kwargs["allowed"] == []
        assert "## Decidir o pasar" in kwargs["prompt"]
        assert "no hay herramientas disponibles" in kwargs["prompt"]
        return SimpleNamespace(ok=True, structured=out, cost_usd=0.1)

    with sqlite3.connect(":memory:") as db:
        result = run(data, db, SimpleNamespace(run=reply))
        assert result["search"] == "test" and result["dayUsd"] == 0.1
        method, state, source, response = db.execute(
            "SELECT method,validation,input,response FROM brief_analysis").fetchone()
        assert method == "mesa_spy" and state == "accepted"
        assert '"search": "test"' in source and '"id": "A"' in response
        for _ in range(3):
            assert reserve(db, now) is not None
        assert reserve(db, now) is None
    for bad in ({"id": "B"}, {"trigger": "inventada"}, {"why": "Ganás 90%"}):
        assert not validate({**out, "picks": [{**pick, **bad}]}, ["A"], data["signals"])


def test_brief_rejects_stale_data_without_invoking_or_spending():
    data = {"at": "2020-01-01T00:00:00+00:00", "quality": "completa",
            "ideas": [{"id": "A"}], "signals": ["sube", "baja"]}
    with sqlite3.connect(":memory:") as db:
        assert "error" in run(data, db, None)
        assert not db.execute("SELECT name FROM sqlite_master WHERE type='table'").fetchall()


def test_brief_records_rejected_numbers_and_engine_failure_privately():
    data = {"at": datetime.now(UTC).isoformat(), "search": "test", "quality": "parcial",
            "ideas": [{"id": "A"}], "signals": ["sube", "baja"]}
    out = {"context": "Ganancia 99%", "risk": "Falta volumen", "picks": []}
    with sqlite3.connect(":memory:") as db:
        assert "error" in run(data, db, SimpleNamespace(run=lambda **_: SimpleNamespace(
            ok=True, structured=out, cost_usd=0.1)))
        assert db.execute("SELECT validation FROM brief_analysis").fetchone()[0] == "rejected"
        def fail(**kwargs):
            raise TimeoutError("motor")
        assert "error" in run(data, db, SimpleNamespace(run=fail))
        assert db.execute("SELECT validation FROM brief_analysis ORDER BY budget_id DESC").fetchone()[0] == "engine_error"
        assert db.execute("SELECT sum(cost) FROM brief").fetchone()[0] == 400000
