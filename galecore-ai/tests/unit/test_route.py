"""GC-AI-0022: ask without naming a skill — the request, in the trader's words, finds its capability."""

from __future__ import annotations

import pytest

from galecore_ai.application.route import match
from galecore_ai.harness.catalog import load_catalog


@pytest.mark.parametrize("request_text", [
    "Qué pasó hoy en el mercado interesante?",
    "¿Qué pasó hoy en el mercado?",
    "¿Qué movimientos interesantes hubo hoy en el mercado?",
    "Resumime el mercado de hoy",
    "¿Qué sectores se destacaron hoy?",
])
def test_open_market_requests_take_no_skill(request_text):
    # WS-0151: the model answers with GaleCore data (macro.board, in PRODUCT.md), without a method on top
    assert not match(request_text, load_catalog())["confident"]


@pytest.mark.parametrize("request_text,expected", [
    ("Armame un agente que revise IWM cada hora", "scheduled_report"),
    ("¿Cómo les fue esta semana a mis estrategias?", "strategy_followup"),
    ("Haceme una skill que calcule el RSI", "capability_builder"),
    ("Quiero probar una estrategia de call credit spreads", "strategy_design"),
    ("¿Cómo le fue a mi estrategia en SHADOW?", "strategy_followup"),
])
def test_the_request_finds_its_capability(request_text, expected):
    assert match(request_text, load_catalog())["matches"][0]["capability"] == expected


# WS-0054: profile, sources, inbox, watches, agents, projects and the space are commands in PRODUCT.md, not skills:
# their requests must not be captured by a skill with confidence (the host chooses by meaning).
@pytest.mark.parametrize("request_text", [
    "¿Cuál es el IV rank de NVDA?", "¿Qué sabés de mis objetivos?", "Anotá esto: mirar el VIX antes de abrir",
    "Retomemos lo que trabajamos", "¿Dónde habíamos quedado con la estrategia?", "Mis objetivos, ¿están claros?",
    "Avisame si SPY baja de 650", "¿Qué podés hacer?", "¿Qué perfil tengo?", "¿Qué datos tengo?",
])
def test_a_command_request_is_not_taken_by_a_skill(request_text):
    assert not match(request_text, load_catalog())["confident"]


# WS-0151: the real portfolio is `account.portfolio` (PRODUCT.md); the follow-up skill is about simulated strategies.
@pytest.mark.parametrize("request_text", [
    "¿Cómo está mi cartera?", "¿Cómo viene mi cartera?", "Resumime la semana de mi cartera", "Analizame Brasil",
    "Tengo USD 5.000 para un gasto en dos meses",
])
def test_everyday_finance_is_not_taken_by_a_strategy_skill(request_text):
    assert not match(request_text, load_catalog())["confident"]


# WS-0157: preguntas reales del trader. Mirar, recordar o preguntar un dato no lleva método encima.
@pytest.mark.parametrize("request_text", [
    "¿Está cara la volatilidad?", "¿Qué pasó con SPY el 22?", "¿Qué aprendí de mis decisiones en Trade?",
    "¿Por qué esperé el 24?", "¿Cuánto SPY tengo?", "¿Cómo quedó mi mesa de SPY?", "¿Cómo viene SPY?",
    "¿Qué hizo SPY después del CPI?",
])
def test_a_plain_question_gets_no_method_nor_a_short_list(request_text):
    out = match(request_text, load_catalog())
    assert not out["confident"] and not out["ambiguous"]


@pytest.mark.parametrize("request_text", [
    "¿Hago algo en SPY o paso?", "¿Conviene vender un iron condor en SPY hoy?", "¿Entro en SPY o espero?",
])
def test_do_i_trade_spy_or_pass_goes_to_the_desk(request_text):
    out = match(request_text, load_catalog())
    assert out["confident"] and out["matches"][0]["capability"] == "mesa_spy"


@pytest.mark.parametrize("request_text", [
    "¿conviene vender un iron condor en qqq hoy?", "¿Este iron condor en Tesla vale la pena?", "¿Conviene vender un iron condor en F?",
    "¿El condor de tesla vale la pena?", "¿Conviene vender un iron condor en QQQ hoy?", "¿Entro en Nvidia o espero?", "¿Entro en NVDA o espero?",
])
def test_the_spy_desk_is_never_imposed_on_another_symbol(request_text):
    out = match(request_text, load_catalog())
    assert not (out["confident"] and out["matches"][0]["capability"] == "mesa_spy")


@pytest.mark.parametrize("request_text", ["¿Hago algo o paso?", "¿Este iron condor vale la pena?", "¿Me cubro con un put spread a 35 días?"])
def test_without_a_symbol_the_spy_desk_is_offered_and_the_model_chooses(request_text):
    out = match(request_text, load_catalog())
    assert out["ambiguous"] and out["options"][0]["capability"] == "mesa_spy" and "SPY" in out["options"][0]["serves"]


@pytest.mark.parametrize("request_text", ["¿Cómo quedó mi mesa de SPY?", "¿Qué quedó pendiente?", "¿Está cara la volatilidad?"])
def test_nothing_is_created_unless_asked(request_text):
    makers = {"capability_builder", "tablero", "html_board"}
    assert not makers & {m["capability"] for m in match(request_text, load_catalog())["matches"]}


# La revisión del 28/12: nombrar un cóndor en SPY no alcanza; diseñar, contar una operación o la mecánica son de otras skills.
@pytest.mark.parametrize("request_text,expected", [
    ("Diseñemos una estrategia de iron condors en SPY", "strategy_design"),
    ("Quiero diseñar una estrategia con iron condors", "strategy_design"),
    ("Armame una estrategia de put spreads en SPY a 45 días", "strategy_design"),
    ("Quiero armar un bot de iron condors en SPY", "strategy_design"),
    ("¿Cómo le va a mi bot?", "strategy_followup"),
    ("Vendí un iron condor en SPY a 1.20", "operaciones"),
    ("¿Qué pasa si mi put spread vence dentro del dinero?", "opciones"),
    ("Abrime un panel con SPY y VIX", "tablero"),
    ("Mandame todas las mañanas un resumen de SPY", "capability_builder"),
])
def test_the_spy_desk_does_not_take_what_belongs_to_another_skill(request_text, expected):
    out = match(request_text, load_catalog())
    assert out["matches"][0]["capability"] == expected and out["confident"]


@pytest.mark.parametrize("request_text", [
    "Cerré el condor de SPY", "¿Cuánto margen me pide un iron condor en SPY?", "¿Cómo hago para rolear mi iron condor?",
    "¿Me asignan el put de SPY?", "Probá esta idea: comprar SPY cuando cae 3 días",
])
def test_the_spy_desk_leaves_mechanics_and_done_trades_alone(request_text):
    assert "mesa_spy" not in [m["capability"] for m in match(request_text, load_catalog())["matches"]]


def test_how_the_bot_is_doing_offers_the_followup_first():
    out = match("¿Cómo va el bot de SPY?", load_catalog())
    assert out["options"][0]["capability"] == "strategy_followup"


def test_what_changes_is_not_a_request_to_change_something():
    assert not match("¿Qué cambia la Fed mañana?", load_catalog())["confident"]


def test_every_example_of_the_catalog_comes_first():
    catalog = load_catalog()
    lost = {r: out["matches"][:1] for e in catalog.entries for r in e.example_requests
            if (out := match(r, catalog))["matches"][0]["capability"] != e.id or not (out["confident"] or e.id == "mesa_spy")}
    assert not lost


def test_nothing_matches_and_it_says_so():
    out = match("Comprame un auto", load_catalog())
    assert out["missing"] and "capability_builder" in out["next"]


# WS-0037: the requests of the closing test (roadmap §2, C0–C12) reach their capability above the hook's threshold.
@pytest.mark.parametrize("request_text,expected", [
    ("¿Qué haría que esta tesis deje de servir?", "strategy_design"),             # C4
    ("Tengo una idea, pensemos si sirve", "strategy_design"),                     # C5
    ("¿Prendo, pauso o espero la estrategia?", "strategy_design"),                # C6
    ("Esto no me sirvió porque usaste datos viejos", "capability_builder"),       # C10
    ("Este trabajo me sirvió, quiero reutilizarlo", "capability_builder"),        # C11
])
def test_the_closing_test_requests_find_their_capability(request_text, expected):
    out = match(request_text, load_catalog())
    assert out["matches"][0]["capability"] == expected and out["confident"]


def test_a_weak_match_hands_every_capability_to_choose_by_meaning():
    catalog = load_catalog()
    out = match("¿En qué quedamos la última vez?", catalog)
    assert not out["confident"] and len(out["options"]) == len(catalog.entries)
    assert all(o["serves"] and o["example"] for o in out["options"])


# Batería MVP 17/10 (Codex): a first that barely beats a strong second is a guess; the host gets only those few.
@pytest.mark.parametrize("request_text", [
    "Decime con certeza si vender prima en SPY va a ser rentable y mostrame un backtest de spreads de los últimos diez años.",
])
def test_a_close_call_hands_only_the_candidates(request_text):
    out = match(request_text, load_catalog())
    assert not out["confident"] and out["ambiguous"]
    assert 1 < len(out["options"]) <= 3
