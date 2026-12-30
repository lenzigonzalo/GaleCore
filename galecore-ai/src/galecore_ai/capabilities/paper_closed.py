"""`account.paper_closed`: de `GET /App/Trade/Paper` sólo salen las operaciones cerradas y su lección (WS-0157).

La respuesta de GaleCore trae además la orden viva, la preparada con su identificador, las referencias del bróker y el
estado de la cuenta. Nada de eso llega al modelo: se copia campo por campo lo que está en esta lista y el resto se descarta.
"""

from __future__ import annotations

from typing import Any

_WHAT_IT_IS = (
    "Operaciones cerradas del ciclo Paper (simulado, sin dinero real), de sólo lectura. `resultado_usd` es el resultado "
    "neto, no un costo: de él, sólo lo de `comisiones` son comisiones, y lo demás no se explica sin evidencia. Con "
    "`nota_resultado` lo cargó el trader. Sin dato es null."
)


def _closed(c: dict[str, Any]) -> dict:
    position, thesis, costs = c.get("position") or {}, c.get("thesis") or {}, c.get("costs") or {}
    settlement = c.get("settlement") or None
    return {
        "id": position.get("positionId"),
        "destino": c.get("broker"),
        "simbolo": position.get("symbol"),
        "estructura": position.get("structure"),
        "patas": [{k: leg.get(k) for k in ("side", "type", "strike", "expiration")} for leg in position.get("legs") or []],
        "abierta": position.get("entryAt"),
        "cerrada": position.get("exitAt"),
        "motivo_salida": position.get("exitReason"),
        "credito_entrada_por_accion": position.get("entryCredit"),
        "debito_salida_por_accion": position.get("exitDebit"),
        "riesgo_maximo_usd": position.get("maxRisk"),
        "resultado_usd": position.get("realizedPnl"),
        "comisiones": {"entrada_usd": costs.get("entryUsd"), "entrada_informada_por_el_broker": costs.get("entryReal"),
                       "salida_usd": costs.get("exitUsd"), "salida_informada_por_el_broker": costs.get("exitReal")},
        "nota_resultado": c.get("resultNote"),
        "liquidacion": {"estado": settlement.get("state"), "detalle": settlement.get("detail")} if settlement else None,
        "tesis": {"id": thesis.get("thesisId"), "autor": thesis.get("author"), "resumen": thesis.get("summary"),
                  "a_favor": thesis.get("for"), "en_contra": thesis.get("against"), "invalida_si": thesis.get("invalidIf")},
        "leccion": c.get("lesson"),
    }


def project(data: Any) -> dict:
    """Sin el libro en la respuesta es un error, nunca «no hay operaciones»."""
    book = data.get("book") if isinstance(data, dict) else None
    if not isinstance(book, dict) or not isinstance(book.get("closed"), list):
        raise TypeError("la respuesta de GaleCore no trae el libro Paper")
    access = data.get("access") or {}
    if access.get("mine") is False:   # el libro es de otra persona: vacío no quiere decir que este usuario no haya operado
        return {"que_es": _WHAT_IT_IS, "sin_cuenta": access.get("text"), "cerradas": []}
    return {"que_es": _WHAT_IT_IS, "cerradas": [_closed(c) for c in book["closed"]]}
