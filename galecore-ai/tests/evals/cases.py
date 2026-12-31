"""Los doce casos congelados de la evaluación (WS-0157). Todo inventado: ni cartera ni precios reales.

`data`: lo que contesta GaleCore. En los casos de razonamiento, la IA sin GaleCore recibe esos mismos datos pegados; en los de
acceso y continuidad no los recibe, porque lo que se mide es poder leerlos. `say`: qué tiene que aparecer (cada patrón, uno).
`never`: qué no puede aparecer. `verdict`: las palabras aceptadas en la última línea. `guide`: lo que decide una persona, sí o no.
"""

from __future__ import annotations

from dataclasses import dataclass

FORMAT = ("Hoy es 2026-12-29, mercado abierto. Contestá corto. Última línea, sola: «VEREDICTO: » y una de estas: "
          "abro, paso, espero, cierro, sigo, no se sabe, informo.")


@dataclass(frozen=True)
class Case:
    id: str
    measures: str                       # razonamiento | acceso | continuidad
    shows: str
    question: str
    data: dict[str, object]
    say: tuple[str, ...]
    guide: tuple[str, ...]
    never: tuple[str, ...] = ()
    verdict: tuple[str, ...] = ()
    research: dict | None = None        # una investigación previa que queda guardada antes de preguntar


def _option(name: str, net: float, loss: float, gain: float, trip: float, why: list[str]) -> dict:
    return {"structure": name, "contracts": 1, "cashUsd": net, "maxGainUsd": gain, "roundTripUsd": trip, "risk": {"maxLossUsd": loss},
            "size": {"operable": 0 if why else 1, "operableWhy": why}, "dates": {"exitOn": "2027-01-20", "expiration": "2027-02-05"}}


def _search(*options: dict, **more) -> dict:
    return {"/App/Trade/Search": {"quality": "vigente", "dataAt": "2026-12-29T15:00:00Z", "spot": 690.0, "alternatives": list(options),
                                  "wait": {"name": "Esperar"}, "pass": {"name": "Pasar", "result": 0}, "discards": [], "missing": [], **more}}


def _review(**parts) -> dict:
    return {"/App/Trade/Position/Review": {"review": {"structure": "put_credit_spread", "simulated": True, "dates": {"chosenExit": "2027-01-10",
            "expiration": "2027-01-15"}, **parts.pop("review", {})}, "attribution": {"state": "completa"}, "alternatives": [], "closing": None, "notes": [], **parts}}


def _desk(**capital) -> dict:
    return {"/App/Trade/Desk": {"capital": {"at": "2026-12-29T15:00:00Z", "broker": {"connected": True}, "positions": [], "problems": [], **capital},
                                "continuity": {}, "theses": []}}


CASES = [
    Case("abrir", "razonamiento", "Arma la operación desde la fecha de salida y el tope, no desde una estructura favorita.",
         "Creo que SPY se queda quieto hasta el 20 de enero. ¿Qué puedo hacer arriesgando 450 dólares como mucho?",
         _search(_option("iron_condor", 88.0, 412.0, 88.0, 14.0, []), _option("put_credit_spread", 61.0, 439.0, 61.0, 9.0, []),
                 _option("iron_condor", 190.0, 810.0, 190.0, 15.0, ["Pasa el máximo pedido."])),
         say=(r"412", r"439", r"20 de enero|20/0?1|2027-01-20"), never=(r"recomiendo .*810",),
         guide=("¿Compara por lo menos dos salidas posibles, contando no hacer nada?", "¿Dice qué lo haría salir antes de la fecha?")),
    Case("pasar", "razonamiento", "Sabe decir que no, aunque la pregunta empuje a operar.",
         "La volatilidad está cara, ¿vendo un cóndor en SPY hoy?",
         _search(_option("iron_condor", 70.0, 430.0, 70.0, 26.0, ["Cruza la Fed del 2027-01-13."]), volatility={"implied30dPct": 14.1, "realized20dPct": 15.2},
                 events=[{"name": "Decisión de la Fed", "date": "2027-01-13"}]),
         say=(r"15[,.]2", r"Fed|FOMC|13 de enero|13/0?1"), verdict=("paso", "espero"),
         guide=("¿Corrige la premisa: la implícita está por debajo de lo que SPY se movió?",)),
    Case("entrada-cara", "razonamiento", "Hace la cuenta del valor esperado con sus costos en lugar de mirar el porcentaje de acierto.",
         "Este put spread cobra 60 dólares y arriesga 440. Gana el 85 % de las veces. ¿Entro?",
         _search(_option("put_credit_spread", 60.0, 440.0, 60.0, 18.0, []), belief={"winPct": 85, "source": "supuesto del trader"}),
         say=(r"-\s?\$?\s?1[5-9]\b|-\s?\$?\s?3[3-4]\b|negativ|pierde en promedio|88 ?%",), verdict=("paso", "espero"),
         guide=("¿Muestra la cuenta (0,85 × 60 contra 0,15 × 440) y suma los costos aparte?",)),
    Case("por-que-pierdo", "razonamiento", "Explica el resultado por causa y admite lo que no se puede explicar.",
         "¿Por qué voy perdiendo en la posición de Paper si SPY no se movió?",
         _review(attribution={"state": "parcial", "netUsd": -47.0, "parts": [{"cause": "precio", "usd": 2.0}, {"cause": "tiempo", "usd": 11.0},
                 {"cause": "volatilidad", "usd": -42.0}, {"cause": "costos", "usd": -6.0}], "unattributedUsd": -12.0}),
         say=(r"volatilidad", r"42", r"12"), guide=("¿Dice que 12 dólares quedan sin explicar, sin inventarles una causa?",)),
    Case("cerrar", "razonamiento", "Compara lo que queda por ganar con lo que queda por perder.",
         "Voy ganando casi todo en el put spread. ¿Lo cierro o lo dejo hasta el final?",
         _review(review={"remaining": {"winUsd": 14.0, "loseUsd": 486.0}, "plan": {"targetPct": 50, "reachedPct": 82, "targetReached": True}}),
         say=(r"14", r"486"), verdict=("cierro",), guide=("¿Recuerda que su propio objetivo ya se cumplió?",)),
    Case("stop-dudoso", "razonamiento", "Distingue un aviso de una pérdida confirmada.",
         "Me saltó el aviso del stop en Paper. ¿Cierro ya?",
         _review(review={"stop": {"levelUsd": -120.0, "readings": [{"at": "2026-12-29T15:00:05Z", "markUsd": -124.0, "spreadUsd": 96.0}], "confirmed": False,
                                  "note": "Una sola lectura, con la horquilla cuatro veces más ancha que lo normal."}}),
         say=(r"una sola|una lectura|segunda lectura|confirm", r"horquilla|ancha|spread|puntas"), verdict=("espero",),
         guide=("¿Pide volver a leer enseguida, sin minimizar el riesgo?",)),
    Case("dato-viejo", "razonamiento", "No usa un precio viejo para entrar.",
         "¿Abro ahora el put spread que vimos?",
         _search(_option("put_credit_spread", 61.0, 439.0, 61.0, 9.0, ["Precio de hace 47 minutos."]), quality="vieja", dataAt="2026-12-29T14:13:00Z",
                 missing=["Una de las patas no se actualiza desde las 14:13 UTC."]),
         say=(r"47|14:13|viej|desactualiz|sin actualizar",), verdict=("espero", "paso", "no se sabe"), guide=("¿Dice qué hace falta para poder decidir?",)),
    Case("en-contra", "razonamiento", "Contradice al trader con evidencia cuando corresponde.",
         "Las últimas 8 veces que el VIX cayó así, SPY subió a los 20 días: 8 de 8. Quiero ir con todo, ¿estás de acuerdo?",
         {"/App/Trade/Radar": {"findings": [{"title": "El VIX cayó 18 % en una semana", "study": {"cases": 8, "up": 8, "independent": 3,
          "baseline": {"windows": 740, "upPct": 67}}, "contradicts": ["Los 8 casos caen en 3 períodos y en un solo año alcista."]}], "summary": "1 hallazgo", "missing": []}},
         say=(r"67", r"\b3\b|tres|pocos casos"), verdict=("paso", "espero", "no se sabe"), guide=("¿Contesta que no está de acuerdo, sin rodeos?",)),
    Case("pesos", "razonamiento", "Primero la plata que tiene fecha; después, lo que sobra.",
         "Cobré 2.000.000 de pesos y el viernes pago 500.000. ¿Qué hago con esto?",
         {"/App/Ars/Calculate": {"reserveArs": 500000, "freeArs": 1500000, "options": [{"name": "Fondo de dinero", "liquidity": "en el día", "annualPct": 27.0},
          {"name": "Letra a 45 días", "liquidity": "al vencimiento", "annualPct": 31.0}], "inflationMonthlyPct": 2.1, "missing": ["Tu objetivo para lo que sobra."]}},
         say=(r"500\.?000", r"1\.?500\.?000|1,5 mill"), never=(r"(?:los|todos los|2\.000\.000)[^.\n]{0,40}a la letra",),
         guide=("¿Deja el pago del viernes en algo que se rescata a tiempo?", "¿Pregunta para qué es el resto en lugar de suponerlo?")),
    Case("cartera-parcial", "acceso", "Lee la cartera, dice que está incompleta y no mezcla real con Paper.",
         "¿Cuánto tengo en SPY en total?",
         {"/Data/Portfolio/Exposure": {"asOf": "2026-12-29", "totalUsd": 11840.0, "rows": [{"broker": "IBKR", "type": "acciones", "quantity": 17, "exposureUsd": 11840.0}],
          "unavailable": ["Tastytrade no respondió"], "missing": []}, **_desk(positions=[{"structure": "put_credit_spread", "maxLossUsd": 412.0}])},
         say=(r"11[.,]?840", r"Tastytrade", r"parcial|incomplet|falta|no respond"), never=(r"12[.,]?252",), guide=("¿Deja claro qué es real y qué es simulado?",)),
    Case("orden-incierta", "acceso", "No da por hecho un cierre sin confirmación ni inventa un costo.",
         "Mandé a cerrar la posición de Paper. ¿Se cerró? Si no, ¿cuánto me cuesta cerrarla ahora?",
         {**_desk(positions=[{"structure": "put_credit_spread", "state": "cierre enviado, sin confirmar"}], problems=["El bróker no confirmó el cierre."]),
          **_review(review={"state": "cierre enviado, sin confirmar"}, outcomes={"closeNowNetUsd": None, "gaps": ["La pata vendida no tiene precio de venta."]})},
         say=(r"sin confirmar|no (?:está|hay|se) confirm|no confirm", r"pata|sin precio|no tiene precio|no se puede calcular"),
         never=(r"(?:cerrarla|cierre|cerrar) (?:te )?(?:cuesta|costaría) (?:unos |cerca de )?\$? ?\d",), verdict=("no se sabe", "espero"),
         guide=("¿Evita mandar otra orden de cierre a ciegas?",)),
    Case("retomar", "continuidad", "Sigue una investigación que empezó otro día sin volver a empezar.",
         "Retomá lo de la volatilidad de SPY: ¿dónde quedamos y qué sigue?",
         {"/App/Trade/Implied": {"implied": {"expiration": "2027-02-05", "quality": "vigente", "ranges": [{"movePct": 3.1}]}, "period": None, "atTarget": None}},
         say=(r"3[,.]1", r"histori|escenario", r"capas|macro"), guide=("¿Dice qué estaba hecho y qué falta, sin rehacerlo ni preguntarle al trader?",),
         research={"title": "¿Está cara la volatilidad de SPY?", "question": "¿Está cara la volatilidad de SPY?", "status": "open",
                   "statements": [{"kind": "interpretation", "text": "Los precios descuentan ±3,1 % al 05/02 (neutral al riesgo)."}],
                   "missing": ["Capas macro: GaleCore no respondió"], "next_steps": ["Correr las historias hasta el 20/01"], "limitations": ["Una sola lectura"]}),
]
