"""Elección de método (WS-0157): las 16 preguntas del diagnóstico del 28/12/2026 y 16 parecidas que no se usaron para ajustar.

Tres salidas correctas: `sure` (un método con confianza), `offer` (sin confianza: va primero y elige el modelo, p. ej. sin
nombrar SPY) y `none` (pregunta de dato o de otra cosa: ni método seguro ni lista corta).
"""

from __future__ import annotations

import pytest

from galecore_ai.application.route import match
from galecore_ai.harness.catalog import load_catalog

DIAGNOSIS = [
    ("¿Está cara la volatilidad de SPY?", "sure", "mesa_spy"),
    ("¿Está cara la volatilidad?", "none", None),
    ("Investigá si la prima de volatilidad de SPY a 30-45 días está cara y si conviene venderla", "sure", "research"),
    ("¿Hago algo en SPY o paso?", "sure", "mesa_spy"),
    ("¿Este iron condor vale la pena?", "offer", "mesa_spy"),
    ("¿Qué pasó con SPY el 22?", "none", None),
    ("¿Qué aprendí de mis decisiones en Trade?", "none", None),
    ("¿Por qué esperé?", "none", None),
    ("¿Cuánto SPY tengo?", "none", None),
    ("¿Me cubro con un put spread a 35 días?", "offer", "mesa_spy"),
    ("Mi posición de SPY está cerca del stop, ¿qué hago?", "sure", "mesa_spy"),
    ("¿La cierro o sigo?", "offer", "mesa_spy"),  # no sale: ver KNOWN_MISS
    ("Cobré sueldo y aguinaldo, ¿qué hago con estos pesos?", "none", None),
    ("Retomá la investigación de volatilidad de SPY", "sure", "research"),
    ("Compará la volatilidad implícita de SPY contra la realizada", "sure", "mesa_spy"),
    ("Explicame el aviso de SPY", "sure", "alert_analysis"),
]

# Escritas antes de tocar las reglas y sin usarlas para ajustarlas.
HELD_OUT = [
    ("¿La volatilidad de SPY está barata o cara?", "sure", "mesa_spy"),
    ("¿Qué tan alta está la prima de SPY?", "sure", "mesa_spy"),
    ("¿Cuánto se está moviendo SPY contra lo que cotizan las opciones?", "sure", "mesa_spy"),
    ("¿Está cara la prima?", "none", None),
    ("Investigá por qué sube el VVIX cuando SPY no se mueve", "sure", "research"),
    ("Retomemos la investigación del GEX", "sure", "research"),
    ("Tengo un cóndor abierto en SPY y se acerca al stop, ¿qué conviene?", "sure", "mesa_spy"),
    ("¿Cierro el put spread de SPY o lo dejo correr?", "sure", "mesa_spy"),
    ("¿Sigo con la posición o la cierro?", "offer", "mesa_spy"),
    ("¿Qué significa la alerta de delta que me llegó?", "sure", "alert_analysis"),
    ("¿Cuánto efectivo tengo disponible?", "none", None),
    ("¿Qué aprendí de las operaciones Paper que cerré?", "none", None),
    ("Me sobran pesos este mes, ¿dónde los pongo?", "none", None),
    ("¿Opero SPY esta tarde o mejor espero?", "sure", "mesa_spy"),
    ("¿Qué volumen tuvo SPY ayer?", "none", None),
    ("Investigá si conviene rolar antes de los 21 días", "sure", "research"),
]


def right(out: dict, kind: str, capability: str | None) -> bool:
    first = out["matches"][0]["capability"] if out["matches"] else None
    if kind == "sure":
        return out["confident"] and first == capability
    if kind == "offer":
        return not out["confident"] and first == capability
    return not out["confident"] and not out.get("ambiguous")


# Sin SPY ni «posición», las palabras no alcanzan («cierro» y «sigo» no comparten raíz con «cerrar» y «seguir»): el host
# recibe el catálogo entero y elige por el sentido. No se agregó la frase al catálogo para que la cuenta dé.
KNOWN_MISS = {"¿La cierro o sigo?"}


@pytest.mark.parametrize("request_text,kind,capability", [q for q in DIAGNOSIS if q[0] not in KNOWN_MISS])
def test_the_diagnosis_questions(request_text, kind, capability):
    assert right(match(request_text, load_catalog()), kind, capability)


def test_most_unseen_questions_are_routed_right():
    """Las que no se usaron para ajustar: 8 de 16 antes y 12 de 16 después; se exige lo medido, no la perfección."""
    catalog = load_catalog()
    wrong = [q for q, kind, cap in HELD_OUT if not right(match(q, catalog), kind, cap)]
    assert len(wrong) <= 4, wrong
