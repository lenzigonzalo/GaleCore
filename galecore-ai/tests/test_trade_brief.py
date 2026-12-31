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
        return SimpleNamespace(ok=True, structured=out, cost_usd=0.1)

    with sqlite3.connect(":memory:") as db:
        result = run(data, db, SimpleNamespace(run=reply))
        assert result["search"] == "test" and result["dayUsd"] == 0.1
        for _ in range(3):
            assert reserve(db, now) is not None
        assert reserve(db, now) is None
    for bad in ({"id": "B"}, {"trigger": "inventada"}, {"why": "Ganás 90%"}):
        assert not validate({**out, "picks": [{**pick, **bad}]}, ["A"], data["signals"])
