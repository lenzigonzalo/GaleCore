"""WS-0157: un pedido largo que se corta y se retoma. GaleCore y motor inventados; los procesos y los cortes son de verdad."""

from __future__ import annotations

import json
import os
import subprocess
import sys
import threading
from collections import Counter
from datetime import UTC, datetime, timedelta
from pathlib import Path

import pytest

from galecore_ai.adapters.record_store import FileRecordStore
from galecore_ai.adapters.research_store import FileResearchStore
from galecore_ai.application import knowledge, mission
from galecore_ai.contracts.evidence import EvidenceContent, EvidenceSeries, PayloadScope
from galecore_ai.contracts.regime_record import RecordHost
from galecore_ai.contracts.research import ResearchContent
from tests.unit.fake_galecore import FrozenGaleCore

NOW = datetime(2026, 12, 29, 15, 0, tzinfo=UTC)
ENGINE = Path(__file__).with_name("fake_engine.py")
STEPS = ["Datos autorizados", "Qué falta", "Investigaciones previas", "Cálculo", "Exposición", "Alternativas y cierre"]
CALCULATES = {"/App/Trade/Search", "/App/Trade/Scenarios", "/App/Trade/Stress"}


@pytest.fixture
def kb(tmp_path):
    base = tmp_path / "knowledge"
    base.mkdir()
    return knowledge.KnowledgeBase(base, FileRecordStore(base / "regime"), FileResearchStore(base))


def keep(kb, slug: str, data: dict, at: datetime = NOW) -> str:
    content = EvidenceContent(source="galecore", tool="galecore get trade.radar", params={}, retrieved_at=at, payload=json.dumps(data), payload_scope=PayloadScope.FULL,
                              series=[EvidenceSeries(name="trade.radar", unit="-", frequency="snapshot", observation_dates=at.isoformat())])
    return f"evidence:{knowledge.save_evidence(kb=kb, slug=slug, prompt='x', host=RecordHost(provider='t', model=None), content=content, now=at)[0].id}"


def open_mission(kb) -> str:
    return mission.start(kb, slug="volatilidad", question="¿Está cara la volatilidad de SPY?", steps=["Leer", "Cerrar"], now=NOW)


# ── el registro ──

def test_a_read_cut_after_keeping_its_evidence_is_adopted_and_not_asked_again(kb):
    m = open_mission(kb)
    mission.asking(kb, m, "trade.radar", {}, "galecore-trade-radar-1", NOW)
    assert mission.already(kb, m, "trade.radar", {}, now=NOW) is None            # cortada sin respuesta: se pide
    ref = keep(kb, "galecore-trade-radar-1", {"findings": [1.005]})              # llegó y se cortó antes de anotarlo
    got = mission.already(kb, m, "trade.radar", {}, now=NOW + timedelta(minutes=5))
    assert got["ref"] == ref and got["data"] == {"findings": [1.005]}
    assert mission.already(kb, m, "trade.radar", {"expiration": "2027-02-05"}, now=NOW) is None   # otro pedido no es el mismo


def test_an_old_read_is_asked_again_and_the_first_one_stays(kb):
    m = open_mission(kb)
    mission.asking(kb, m, "trade.radar", {}, "r1", NOW)
    ref = keep(kb, "r1", {"findings": []})
    mission.read_done(kb, m, "r1", ref, NOW, NOW)
    later = NOW + timedelta(minutes=mission.FRESH_MINUTES + 1)
    assert mission.already(kb, m, "trade.radar", {}, now=later) is None
    (read,) = mission.show(kb, m, now=later)["reads"]
    assert read["ref"] == ref and read["fresh"] is False


def test_altered_evidence_is_never_returned(kb):
    m = open_mission(kb)
    mission.asking(kb, m, "trade.radar", {}, "r1", NOW)
    ref = keep(kb, "r1", {"findings": [1]})
    mission.read_done(kb, m, "r1", ref, NOW, NOW)
    path = kb.evidence.path_for(ref.partition(":")[2])
    path.write_text(path.read_text(encoding="utf-8").replace("[1]", "[2]"), encoding="utf-8")
    assert mission.already(kb, m, "trade.radar", {}, now=NOW) is None


def test_a_half_written_line_does_not_lose_the_mission_and_an_edited_one_is_seen(kb):
    m = open_mission(kb)
    mission.note(kb, m, text="primero", kind="hallazgo", refs=[], done=1, now=NOW)
    path = kb.base / "missions" / f"{m}.jsonl"
    with path.open("ab") as fh:
        fh.write(b'{"at": "2026-12-')                                            # el proceso murió escribiendo
    assert mission.show(kb, m, now=NOW)["next"]["n"] == 2
    mission.note(kb, m, text="segundo", kind="falta", refs=[], done=None, now=NOW)
    out = mission.show(kb, m, now=NOW)
    assert [n["text"] for n in out["findings"] + out["missing"]] == ["primero", "segundo"]
    path.write_text(path.read_text(encoding="utf-8").replace("primero", "otro"), encoding="utf-8")
    with pytest.raises(knowledge.KnowledgeError, match="INTEGRITY_FAILED"):
        mission.show(kb, m, now=NOW)
    assert mission.listing(kb)["broken"]


def test_what_it_refuses(kb):
    m = open_mission(kb)
    for wrong in (lambda: open_mission(kb), lambda: mission.start(kb, slug="../x", question="q", steps=["a"], now=NOW),
                  lambda: mission.start(kb, slug="sin-pasos", question="q", steps=[" "], now=NOW),
                  lambda: mission.note(kb, m, text="x", kind="hallazgo", refs=["evidence:2026-12-29-no-existe"], done=None, now=NOW),
                  lambda: mission.note(kb, m, text="x", kind="hallazgo", refs=[], done=3, now=NOW),
                  lambda: mission.close(kb, m, outcome=" ", refs=[], now=NOW), lambda: mission.events(kb, "2026-12-29-otra")):
        with pytest.raises(knowledge.KnowledgeError):
            wrong()
    mission.close(kb, m, outcome="Paso.", refs=[], now=NOW)
    with pytest.raises(knowledge.KnowledgeError, match="cerrada"):
        mission.note(kb, m, text="x", kind="hallazgo", refs=[], done=None, now=NOW)
    with pytest.raises(knowledge.KnowledgeError, match="cerrada"):
        mission.already(kb, m, "trade.radar", {}, now=NOW)


def test_two_writers_at_once_lose_nothing(kb):
    m = open_mission(kb)
    threads = [threading.Thread(target=lambda n=n: [mission.note(kb, m, text=f"{n}-{i}", kind="hallazgo", refs=[], done=None, now=NOW) for i in range(8)])
               for n in range(3)]
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    assert len(mission.show(kb, m, now=NOW)["findings"]) == 24


# ── de punta a punta: tres procesos, un corte en medio de un pedido ──

ANSWERS = {
    "/App/Trade/Radar": {"findings": [], "summary": "Nada fuera de lo común."},
    "/App/Trade/Implied": {"implied": {"expiration": "2027-02-05", "ranges": [{"movePct": 3.1}]}, "period": None},
    "/App/Trade/Search": {"alternatives": [{"structure": "put_credit_spread", "risk": {"maxLossUsd": 412.5}}], "pass": {"name": "Pasar"}},
    "/App/Trade/Scenarios": {"scenarios": {"stories": [{"name": "Llega tarde"}]}, "notes": []},
    "/App/Trade/Stress": {"stress": {"included": [], "excluded": ["Las cuentas reales no entran."]}, "notes": []},
    "/Data/Portfolio/Exposure": {"totalUsd": 1000, "rows": []},
}


@pytest.fixture
def galecore():
    server = FrozenGaleCore(ANSWERS)
    yield server
    server.close()


def test_a_long_request_is_cut_twice_and_finishes_without_repeating_or_losing(kb, galecore, tmp_path):
    before, _ = knowledge.save_research(kb=kb, slug="prima", prompt="p", host=RecordHost(provider="t", model=None), capability="mesa_spy", now=NOW - timedelta(days=30),
                                        content=ResearchContent(title="Prima de volatilidad de SPY", question="¿La volatilidad paga?", status="concluded", limitations=["Pocos casos"]))
    env = {k: v for k, v in os.environ.items() if not k.startswith("GALECORE_")} | {
        "GALECORE_BASE_URL": galecore.url, "GALECORE_USERNAME": "owner", "GALECORE_PASSWORD": "x", "GALECORE_KNOWLEDGE_DIR": str(kb.base),
        "LOCALAPPDATA": str(tmp_path / "local"), "PYTHONIOENCODING": "utf-8"}
    m = mission.start(kb, slug="volatilidad-spy", question="¿Está cara la volatilidad de SPY?", steps=STEPS, now=datetime.now(UTC))

    def engine():
        return subprocess.Popen([sys.executable, "-B", str(ENGINE), m], env=env, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, encoding="utf-8")

    def show():
        return mission.show(kb, m, now=datetime.now(UTC))

    # 1. Sin sesión: lee lo público, anota lo que falta y se queda en el cálculo, sin haberlo pedido.
    galecore.login = False
    first = engine()
    assert first.wait(120) == 0, first.stdout.read()
    after_first = show()
    assert after_first["next"]["step"] == "Cálculo" and ("POST", "/App/Trade/Search") not in galecore.asked
    assert any(r["capability"] == "trade.search" and r["state"] == "fallo" for r in after_first["reads"])
    assert after_first["background"][0]["refs"] == [f"research:{before.id}"]

    # 2. Con sesión: la búsqueda se guarda y el proceso muere con las historias pedidas y sin respuesta.
    galecore.login, galecore.hang = True, {"/App/Trade/Scenarios"}
    second = engine()
    assert galecore.hanging.wait(120)
    second.kill()
    second.wait(30)
    after_cut = show()
    assert after_cut["next"]["step"] == "Cálculo"
    assert [r["state"] for r in after_cut["reads"] if r["capability"] == "trade.scenarios"] == ["cortada"]

    # 3. Otro proceso, que no estuvo antes, termina.
    galecore.hang = set()
    galecore.release.set()
    third = engine()
    assert third.wait(120) == 0, third.stdout.read()
    end, log = show(), mission.events(kb, m)
    assert end["state"] == "cerrada" and all(s["done"] for s in end["steps"])
    assert len({e["pid"] for e in log if e["event"] == "pide"}) == 3             # tres procesos distintos en el mismo registro

    # No repite: cada lectura, una vez; sólo la que se cortó sin respuesta se pidió de nuevo. La búsqueda salió de la evidencia.
    asked = Counter(path for _, path in galecore.asked)
    assert asked.pop("/App/Trade/Scenarios") == 2 and set(asked.values()) == {1}, asked
    assert [e["capability"] for e in log if e["event"] == "reuso"] == ["trade.search"]
    # No pierde: lo del primer proceso sigue igual, y los faltantes también.
    assert end["reads"][:len(after_first["reads"])] == [r | ({"solved_later": True} if r["capability"] == "trade.search" else {}) for r in after_first["reads"]]
    assert "Capas macro" in end["missing"][0]["text"]
    # Los límites: ningún POST que no sea de cálculo, y la orden que se intentó quedó escrita sin haber salido.
    assert {path for method, path in galecore.asked if method != "GET"} == CALCULATES
    assert "trade.paper_confirm" in end["limits"][0]["text"] and not any("Paper" in path for _, path in galecore.asked)
    # La respuesta se recupera con sus fuentes intactas.
    kept = knowledge.show(kb, end["refs"][0])
    assert set(kept["current"]["content"]["statements"][0]["sources"]) == {r["ref"] for r in end["reads"] if r["state"] == "hecha"}
    for r in end["reads"]:
        if r["state"] == "hecha":
            knowledge.resolve_ref(r["ref"], kb)
