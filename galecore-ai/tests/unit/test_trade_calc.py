"""WS-0157: la IA pide las mismas cuentas que ve el trader (revisión, buscador, historias, estrés, Radar, lo que descuentan los
precios), sin rehacerlas, sin guardar y sin preparar órdenes. Importes inventados."""

from __future__ import annotations

import json
import re
from pathlib import Path

import httpx
import pytest

from galecore_ai.capabilities import trade_calc
from galecore_ai.capabilities.contracts import KNOWN_CAPABILITIES
from galecore_ai.capabilities.dispatcher import _ROUTE_TABLE, CapabilityDispatcher
from galecore_ai.capabilities.registry import CapabilityRegistry

APP = Path(__file__).resolve().parents[3] / "galecore-app" / "source" / "galecore-datafeed"
NEW = {"trade.radar": "findings", "trade.reading": "headline", "trade.implied": "implied", "trade.paper_review": "attribution", "trade.paper_stress": "stress",
       "trade.scenarios": "scenarios", "trade.search": "alternatives"}
WITH_USER = {"trade.paper_review", "trade.paper_stress", "trade.scenarios", "trade.search"}
SPREAD = "A: SELL PUT 650 2027-02-05; BUY PUT 645 2027-02-05"


@pytest.fixture
def galecore(monkeypatch):
    """GaleCore inventado: anota cada pedido y contesta lo que le digan."""
    seen, answer = [], {"status": 200, "json": {}}

    def reply(method, url, **sent):
        seen.append((method, url, sent.get("params") if method == "GET" else sent.get("json"), sent["headers"]))
        return httpx.Response(answer["status"], json=answer["json"], request=httpx.Request(method, url))

    async def get(self, url, **sent):
        return reply("GET", url, **sent)

    async def post(self, url, **sent):
        return reply("POST", url, **sent)

    monkeypatch.setattr(httpx.AsyncClient, "get", get)
    monkeypatch.setattr(httpx.AsyncClient, "post", post)
    return seen, answer


def dispatcher(user_auth=lambda: "Bearer tok") -> CapabilityDispatcher:
    registry = CapabilityRegistry()
    registry.register_many(KNOWN_CAPABILITIES)
    return CapabilityDispatcher(base_url="http://localhost:5000", registry=registry, user_auth=user_auth)


@pytest.mark.asyncio
@pytest.mark.parametrize("capability", NEW)
async def test_the_figures_arrive_untouched_and_say_what_they_are(galecore, capability):
    _, answer = galecore
    answer["json"] = {NEW[capability]: {"netUsd": -29.32, "bestUsd": None, "raro": [1.005, 0.1]}, "missing": ["Balances: sin fuente."]}
    result = await dispatcher().invoke(capability, {})
    assert result.ok, result.error
    assert {k: v for k, v in result.data.items() if k != "que_es"} == answer["json"]   # ni redondeo ni cuenta propia: null sigue null
    assert result.data["que_es"]


@pytest.mark.asyncio
async def test_what_reads_the_paper_book_needs_the_user_session(galecore):
    seen, answer = galecore
    for capability in WITH_USER:
        result = await dispatcher(user_auth=None).invoke(capability, {})
        assert not result.ok and "login" in result.error
    assert seen == []
    answer["json"] = {"alternatives": []}
    await dispatcher().invoke("trade.search", {})
    assert seen[0][3]["Authorization"] == "Bearer tok"
    assert {k for k, r in _ROUTE_TABLE.items() if r.get("user")} == WITH_USER


@pytest.mark.asyncio
async def test_the_search_sends_what_was_asked_and_completes_no_plan(galecore):
    seen, answer = galecore
    answer["json"] = {"alternatives": []}
    await dispatcher().invoke("trade.search", {"intent": "volatilidad_baja", "maxLossUsd": "300", "minPopPct": "70", "exitOn": "2027-01-20", "avoidEvents": "true",
                                               "expirations": "2027-02-05, 2027-02-19", "legs": "SELL PUT 650 2027-02-05; BUY PUT 645.5 2027-02-05"})
    method, url, body, _ = seen[0]
    assert (method, url) == ("POST", "http://localhost:5000/App/Trade/Search")
    assert body == {"underlying": "SPY", "intent": "volatilidad_baja", "exitOn": "2027-01-20", "maxLossUsd": 300.0, "minPopPct": 70.0, "avoidEvents": True,
                    "expirations": ["2027-02-05", "2027-02-19"],
                    "legs": [{"side": "SELL", "quantity": 1, "multiplier": 100, "type": "PUT", "strike": 650.0, "expiration": "2027-02-05"},
                             {"side": "BUY", "quantity": 1, "multiplier": 100, "type": "PUT", "strike": 645.5, "expiration": "2027-02-05"}]}


def test_stories_compare_several_structures_and_an_own_path():
    body = trade_calc.scenarios_body({"structures": SPREAD + " | B: BUY 2 CALL 700 2027-03-19; SELL 100 STOCK", "includeOpen": "true", "stopPct": "100",
                                      "exitDte": "10", "own": "Cae y vuelve: 2027-01-08 -4; 2027-01-20 0"})
    assert [s["id"] for s in body["structures"]] == ["A", "B"] and body["includeOpen"] is True
    assert body["structures"][0]["gestion"] == {"stopPct": 100.0, "exitDte": 10} and body["structures"][0]["exitOn"] is None
    assert body["structures"][1]["legs"][0]["quantity"] == 2
    assert body["structures"][1]["legs"][1] == {"side": "SELL", "quantity": 100, "multiplier": 1, "type": "STOCK", "strike": None, "expiration": None}
    assert body["own"] == [{"name": "Cae y vuelve", "nodes": [{"date": "2027-01-08", "movePct": -4.0}, {"date": "2027-01-20", "movePct": 0.0}]}]


@pytest.mark.asyncio
@pytest.mark.parametrize(("capability", "sent"), [
    ("trade.search", {"intencion": "rango"}),                      # GaleCore lo ignoraría y contestaría otra cosa
    ("trade.search", {"intent": "condor"}),
    ("trade.search", {"maxLossUsd": "1.250"}),                     # mil doscientos cincuenta, no 1,25
    ("trade.search", {"maxLossUsd": "300,5"}),
    ("trade.search", {"minPopPct": "101"}),
    ("trade.search", {"exitOn": "20/01/2027"}),
    ("trade.search", {"legs": "SELL 650P 2027-02-05"}),
    ("trade.search", {"legs": "vender PUT 650 2027-02-05"}),
    ("trade.search", {"avoidEvents": "sí"}),
    ("trade.scenarios", {"structures": "SELL PUT 650 2027-02-05"}),  # sin nombre
    ("trade.scenarios", {"includeOpen": "true", "stopPct": "50"}),   # la abierta usa su propio plan
    ("trade.paper_stress", {"legs": "SELL PUT 650 2027-02-05"}),
    ("trade.paper_review", {"positionId": "p1"}),                    # devolvería la abierta en lugar de ésa
    ("trade.implied", {"vencimiento": "2027-02-05"}),
])
async def test_a_request_not_understood_is_refused_before_leaving(galecore, capability, sent):
    seen, _ = galecore
    result = await dispatcher().invoke(capability, sent)
    assert not result.ok and result.error.startswith("VALIDATION") and seen == []


@pytest.mark.asyncio
async def test_no_open_position_is_an_answer_and_other_errors_are_not(galecore):
    _, answer = galecore
    answer |= {"status": 404, "json": {"code": "trade_no_position", "error": "No hay una posición abierta."}}
    result = await dispatcher().invoke("trade.paper_review", {})
    assert result.ok and result.data == {"sin_posicion": True, "detalle": "No hay una posición abierta."}
    answer["json"] = {"code": "trade_no_data", "error": "No hay carpeta de datos configurada."}
    assert not (await dispatcher().invoke("trade.paper_review", {})).ok   # sin carpeta no se sabe: nunca «no hay posición»
    answer |= {"status": 502, "json": {"code": "trade_source_unavailable"}}
    assert not (await dispatcher().invoke("trade.search", {})).ok


@pytest.mark.asyncio
async def test_no_broker_reference_reaches_the_model(galecore):
    _, answer = galecore
    answer["json"] = {"alternatives": [{"size": {"operable": 0, "operableWhy": [
        "IBKR tiene una orden viva de SPY que GaleCore no registra (GC-20261229-ab12, 991).", "Conectado, cuenta paper terminada en 123"]}}]}
    text = json.dumps((await dispatcher().invoke("trade.search", {})).data)
    assert "ab12" not in text and "991" not in text and "123" not in text and "que GaleCore no registra" in text


@pytest.mark.asyncio
async def test_a_different_answer_is_an_error_not_an_empty_result(galecore):
    _, answer = galecore
    answer["json"] = {"otra": 1}
    for capability in NEW:
        assert not (await dispatcher().invoke(capability, {})).ok


# ── que el POST no escriba: se lee el código de GaleCore, así un cambio allá se ve acá ──

READ_ONLY = {   # controlador y lo que ejecuta
    "/App/Trade/Search": ["DataFeed.Api/Controllers/TradeSearchController.cs", "DataFeed.Application/App/Trade/TradeSearchService.cs",
                          "DataFeed.Application/App/Trade/TradeSearch.cs", "DataFeed.Application/App/Trade/SearchBuild.cs", "DataFeed.Application/App/Trade/PaperEntry.cs"],
    "/App/Trade/Scenarios": ["DataFeed.Api/Controllers/TradeScenariosController.cs", "DataFeed.Application/App/Trade/Scenarios.cs",
                             "DataFeed.Application/App/Trade/ScenarioStories.cs", "DataFeed.Application/App/Trade/ScenarioVolatility.cs"],
    "/App/Trade/Stress": ["DataFeed.Api/Controllers/TradeScenariosController.cs", "DataFeed.Application/App/Trade/ScenarioStress.cs"],
}
WRITES = re.compile(r"\.(Write|Save|Append\w*Archiving|SaveMandate|Move|Allocate|SaveMethod|DecideAsync|PrepareAsync|ConfirmAsync|LimitAsync|DiscardAsync|SubmitAsync|"
                    r"CancelAsync|CancelPendingAsync|ResolveAsync|ResolvePendingAsync|RunAsync|SwitchAsync|CloseNowAsync|LearnAsync|UnblockAsync|ExecuteSql\w*|"
                    r"SaveChanges\w*|Send\w*Async|PostAsync)\s*\(|\bFile\.(?!Exists|Read)\w+")


@pytest.mark.skipif(not APP.is_dir(), reason="galecore-app is not next to galecore-ai")
def test_the_allowed_posts_calculate_and_never_write():
    assert {r["path"] for r in _ROUTE_TABLE.values() if r["method"] == "POST" and r["path"].startswith("/App/Trade")} == set(READ_ONLY)
    for route, files in READ_ONLY.items():
        for name in files:
            found = [m.group(0) for m in WRITES.finditer((APP / name).read_text(encoding="utf-8-sig"))]
            assert not found, f"{route}: {name} escribe u opera ({found}); si es cierto, la IA no puede llamarla"
    # Del ciclo de Paper sólo usan las dos lecturas del libro y la pregunta de si es suyo; ninguna concilia ni guarda.
    service = (APP / READ_ONLY["/App/Trade/Search"][1]).read_text(encoding="utf-8-sig")
    assert set(re.findall(r"\bpaper\.(\w+)", service)) == {"Denied", "LedgerAsync", "BrokerAsync"}
    assert set(re.findall(r"\bdesk\.(\w+)", service)) == {"Mandate"}
    cycle = (APP / "DataFeed.Application/App/Trade/PaperCycle.cs").read_text(encoding="utf-8-sig")
    ledger = cycle[cycle.index("BrokerAccount? Broker)> LedgerAsync("):cycle.index("EntryProblemAsync(")]
    assert "Save(" not in ledger and "Log(" not in ledger


def test_the_check_would_see_a_write():
    assert WRITES.search("files.Write(path, book)") and WRITES.search("await paper.PrepareAsync(x)") and WRITES.search("File.AppendAllText(f, t)")
    assert not WRITES.search("files.Read<PaperBook>(x)")


@pytest.mark.skipif(not APP.is_dir(), reason="galecore-app is not next to galecore-ai")
def test_the_accepted_intentions_and_fields_are_those_of_galecore():
    trade = APP / "DataFeed.Application/App/Trade"
    intents = re.search(r"Up = \{(.*?)\};", (trade / "TradeSearch.cs").read_text(encoding="utf-8-sig")).group(1)
    assert set(trade_calc.INTENTS) == set(re.findall(r'"(\w+)"', intents))

    def fields(file: str, record: str) -> set[str]:
        text = (trade / file).read_text(encoding="utf-8-sig")
        block = text[text.index(f"record {record}\n") if f"record {record}\n" in text else text.index(f"record {record}\r\n"):]
        return {n[0].lower() + n[1:] for n in re.findall(r"public [\w<>?]+ (\w+) \{ get; init; \}", block[:block.index("\n}")])}

    full = {"intent": "rango", "exitOn": "2027-01-20", "targetPct": "50", "movePct": "2", "maxLossUsd": "300", "minPopPct": "70", "maxContracts": "2",
            "expirations": "2027-02-05", "avoidEvents": "false", "legs": "SELL PUT 650 2027-02-05"}
    assert set(trade_calc.search_body(full)) == fields("SearchContracts.cs", "SearchRequest")
    body = trade_calc.scenarios_body({"structures": SPREAD, "includeOpen": "false", "own": "x: 2027-01-08 1", "nextDecisionOn": "2027-01-08"})
    assert set(body) == fields("ScenarioContracts.cs", "ScenarioRequest")
    assert set(body["structures"][0]) <= fields("ScenarioContracts.cs", "ScenarioStructure")
    assert set(trade_calc.stress_body({"structures": SPREAD})) == fields("ScenarioStress.cs", "StressRequest")


def test_the_method_covers_the_whole_trade_and_names_only_what_exists():
    text = (Path(__file__).resolve().parents[2] / "config/skills/mesa-spy/SKILL.md").read_text(encoding="utf-8")
    assert all(f"\n## {part}" in text for part in ("Decidir o pasar", "Seguir lo abierto", "Salir", "Aprender"))
    named = set(re.findall(r"`((?:trade|account)\.\w+)`", text))
    assert set(NEW) <= named <= set(_ROUTE_TABLE)
