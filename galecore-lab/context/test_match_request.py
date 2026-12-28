"""El contexto de generación usa la misma skill canónica para todos los motores."""
import contextlib
import io
import json
import runpy
import sys
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

import pytest


class Output(io.StringIO):
    def reconfigure(self, **kwargs):
        pass


SCRIPT = Path(__file__).with_name("match_request.py")
CONFIG = SCRIPT.parents[2] / "galecore-ai" / "config"


def run(prompt, found):
    catalog = SimpleNamespace(returncode=0, stdout=json.dumps(found))
    output = Output()
    with patch("subprocess.run", return_value=catalog), patch.object(sys, "stdout", output), \
            patch.object(sys, "stdin", io.StringIO(json.dumps({"prompt": prompt}))), \
            patch.dict(sys.modules, {"concepto": SimpleNamespace(NOT_TICKERS=set(), es_concepto=lambda *a: False)}), \
            contextlib.suppress(SystemExit):  # sin capacidad clara el script corta después de listar opciones
        runpy.run_path(str(SCRIPT))
    return output.getvalue()


@pytest.mark.parametrize("provider", ["claude", "codex"])
@pytest.mark.parametrize("capability,skill", [
    ("html_board", "html-board"),
    ("tablero", "tablero"),
    ("strategy_followup", "strategy-followup"),
])
def test_generation_context(provider, capability, skill):
    entry = {"capability": capability, "skill": f"skills/{skill}/SKILL.md", "score": 10}
    with patch.dict("os.environ", {"GALECORE_HOST_PROVIDER": provider}):
        text = run("armame un tablero de SPY", {"confident": True, "matches": [entry]})
    source = (CONFIG / entry["skill"]).read_text(encoding="utf-8").strip()
    if capability in ("html_board", "tablero"):
        assert source in text
        assert "prioridad sobre skills genéricas del host" in text
    else:
        assert "[cómo responder]" in text
        assert source not in text
        assert "[método completo de" not in text


def test_board_word_without_confident_catalog():
    """«Tablero de dólares» no cruza claro en el catálogo: igual va el tablero vivo entero, no la lista de opciones."""
    unsure = {"confident": False, "options": [{"capability": "research", "serves": "x", "example": "y"}]}
    text = run("tablero de dólares en Argentina", unsure)
    assert "[capacidad para este pedido] tablero" in text
    assert (CONFIG / "skills/tablero/SKILL.md").read_text(encoding="utf-8").strip() in text
    assert "[capacidad para este pedido]" not in run("abrí el tablero html de la macro", unsure)


@pytest.mark.parametrize("prompt", ["Gracias por el tablero", "No quiero un tablero, reescribí este párrafo",
                                    "No cambies el tablero, sólo explicame el informe", "Tablero no, sólo un resumen"])
def test_board_mention_without_intent(prompt):
    """Una mención al pasar o una negación no cargan la skill (revisión de Codex, 04/12)."""
    unsure = {"confident": False, "options": [{"capability": "research", "serves": "x", "example": "y"}]}
    assert "[capacidad para este pedido] tablero" not in run(prompt, unsure)


@pytest.mark.parametrize("prompt", ["Actualizá el tablero del proyecto",
                                    "No quiero un informe. Armá un tablero de seguimiento"])
def test_board_request_in_any_sentence(prompt):
    unsure = {"confident": False, "options": [{"capability": "research", "serves": "x", "example": "y"}]}
    assert "[capacidad para este pedido] tablero" in run(prompt, unsure)


def concept(prompt):
    output = Output()
    with patch("subprocess.run") as catalog, patch.object(sys, "stdout", output), \
            patch.object(sys, "stdin", io.StringIO(json.dumps({"prompt": prompt}))), \
            patch.dict(sys.modules, {"concepto": SimpleNamespace(NOT_TICKERS=set(), es_concepto=lambda *a: True)}), \
            contextlib.suppress(SystemExit):
        runpy.run_path(str(SCRIPT))
    assert not catalog.called  # una definición no va al catálogo ni precarga mercado
    return output.getvalue()


def test_an_options_definition_brings_the_options_skill():  # WS-0128
    text = concept("¿qué es una opción call?")
    assert text.startswith("[capacidad para este pedido] opciones.\n[cómo responder]\nRespondé la duda concreta")
    assert concept("¿qué es un dividendo?") == ""


@pytest.mark.parametrize("prompt", ["¿cómo funciona el ejercicio de una opción?", "¿qué es el strike?",
                                    "¿qué pasa con el margen si vendo un put?"])
def test_options_definitions(prompt):  # WS-0128
    assert concept(prompt).startswith("[capacidad para este pedido] opciones.")


@pytest.mark.parametrize("prompt", ["¿qué es el margen bruto de una empresa?", "¿qué es el spread de un bono?",
                                    "¿qué es el ejercicio fiscal?", "¿qué es la asignación de activos?",
                                    "¿qué es un call center?", "¿qué opción me conviene para ahorrar?"])
def test_words_shared_with_other_topics_do_not_bring_it(prompt):  # WS-0128, revisión
    assert concept(prompt) == ""


@pytest.mark.parametrize("prompt", ["¿qué pasa si mi put vence dentro del dinero?",
                                    "¿cuánto buying power me ocupa un iron condor?",
                                    "me pueden asignar antes del vencimiento la opción que vendí?"])
def test_an_options_question_the_catalog_is_unsure_of(prompt):  # BF-0034
    unsure = {"confident": False, "options": [{"capability": "research", "serves": "x", "example": "y"}]}
    text = run(prompt, unsure)
    assert "[capacidad para este pedido] opciones." in text
    assert "Respondé la duda concreta" in text


def test_a_trade_question_without_a_symbol_offers_the_spy_desk():  # WS-0157: elige el modelo, no la palabra «condor»
    row = {"capability": "mesa_spy", "serves": "Decidir si hoy hay algo para hacer en SPY", "score": 9}
    text = run("¿este iron condor vale la pena?", {"confident": False, "ambiguous": True, "matches": [row], "options": [row]})
    assert "- mesa_spy: Decidir" in text and "[capacidad para este pedido]" not in text


@pytest.mark.parametrize("prompt", ["¿qué margen bruto tiene MSFT?", "¿cómo viene el spread de los bonos?"])
def test_other_topics_the_catalog_is_unsure_of_get_no_method(prompt):  # BF-0034; sin la lista entera desde WS-0157
    unsure = {"confident": False, "options": [{"capability": "research", "serves": "x", "example": "y"}]}
    text = run(prompt, unsure)
    assert "[capacidad para este pedido]" not in text and "- research" not in text
    assert "respondé directo" in text
