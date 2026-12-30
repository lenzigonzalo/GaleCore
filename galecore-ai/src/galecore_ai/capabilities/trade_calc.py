"""Las cuentas de Trade que la IA pide y no rehace (WS-0157): revisión de la posición Paper, buscador, historias, estrés, Radar y
lo que descuentan los precios.

Dos cosas viven acá. El cuerpo de las tres rutas que van por POST porque llevan una estructura (calculan, no guardan ni preparan
órdenes): un parámetro desconocido o una pata que no se entiende se rechaza, nunca se manda a medias. Y lo que llega al modelo: la
respuesta entera de GaleCore, con qué es cada cosa y sin referencias de órdenes ni de la cuenta del bróker.
"""

from __future__ import annotations

import re
from typing import Any

INTENTS = ("alcista", "bajista", "rango", "movimiento", "volatilidad_sube", "volatilidad_baja", "valor_relativo", "cobertura")
_PLAN = {"targetPct": float, "stopPct": float, "exitDte": int, "termPct": float}
_DATE = re.compile(r"\d{4}-\d{2}-\d{2}")
LEGS_FORMAT = "patas separadas por «;», cada una «SELL PUT 650 2027-02-05» (con cantidad: «SELL 2 PUT 650 2027-02-05»; acciones: «BUY 100 STOCK»)"


def _fail(message: str) -> ValueError:
    return ValueError(f"VALIDATION: {message}")


def _number(key: str, value: object, kind: type = float) -> float | int:
    """«1.250» es mil doscientos cincuenta para quien escribe en castellano: con coma o con miles se rechaza, no se adivina."""
    text = str(value).strip()
    if not re.fullmatch(r"-?\d+" if kind is int else r"-?\d+(\.\d{1,2}|\.\d{4,})?", text):
        raise _fail(f"{key}: {value!r} no se entiende; va con dígitos y punto decimal, como 1250 o 2.5")
    return kind(text)


def _day(key: str, value: object) -> str:
    if not _DATE.fullmatch(str(value).strip()):
        raise _fail(f"{key}: la fecha va como AAAA-MM-DD, no {value!r}")
    return str(value).strip()


def _flag(key: str, value: object) -> bool:
    text = str(value).strip().lower()
    if text not in ("true", "false"):
        raise _fail(f"{key}: true o false, no {value!r}")
    return text == "true"


def _leg(text: str) -> dict:
    parts = text.split()
    side = parts[0].upper() if parts else ""
    quantity = _number("cantidad", parts.pop(1), int) if len(parts) > 2 and parts[1].isdigit() else 1
    kind = parts[1].upper() if len(parts) > 1 else ""
    if side not in ("BUY", "SELL") or quantity < 1:
        raise _fail(f"no se entiende la pata {text!r}: {LEGS_FORMAT}")
    if kind == "STOCK" and len(parts) == 2:
        return {"side": side, "quantity": quantity, "multiplier": 1, "type": kind, "strike": None, "expiration": None}
    if kind not in ("PUT", "CALL") or len(parts) != 4:
        raise _fail(f"no se entiende la pata {text!r}: {LEGS_FORMAT}")
    return {"side": side, "quantity": quantity, "multiplier": 100, "type": kind,
            "strike": _number("strike", parts[2]), "expiration": _day("vencimiento", parts[3])}


def _legs(text: object) -> list[dict]:
    legs = [_leg(t) for t in str(text).split(";") if t.strip()]
    if not legs:
        raise _fail(f"faltan las patas: {LEGS_FORMAT}")
    return legs


def _named(key: str, text: object) -> list[tuple[str, str]]:
    """«A: … | B: …» → [(A, …), (B, …)]."""
    out = []
    for piece in str(text).split("|"):
        name, sep, rest = piece.partition(":")
        if not sep or not name.strip() or not rest.strip():
            raise _fail(f"{key}: cada una va con su nombre, «A: …», separadas por «|»")
        out.append((name.strip(), rest))
    return out


def _known(parameters: dict, allowed: tuple[str, ...]) -> dict:
    given = {k: v for k, v in parameters.items() if v is not None and str(v).strip() != ""}
    if extra := sorted(set(given) - set(allowed)):
        # Se rechaza: GaleCore lo ignoraría y la cuenta saldría de otro pedido, sin avisar.
        raise _fail(f"parámetro desconocido: {', '.join(extra)}; acepta {', '.join(allowed)}")
    return given


def _plan(given: dict) -> dict | None:
    return {k: _number(k, given[k], t) for k, t in _PLAN.items() if k in given} or None


def _structures(given: dict) -> list[dict]:
    if "structures" not in given:
        return []
    plan, exit_on = _plan(given), _day("exitOn", given["exitOn"]) if "exitOn" in given else None
    return [{"id": name, "name": name, "legs": _legs(legs), "gestion": plan, "exitOn": exit_on}
            for name, legs in _named("structures", given["structures"])]


SEARCH_PARAMS = ("intent", "exitOn", *_PLAN, "movePct", "maxLossUsd", "minPopPct", "maxContracts", "expirations", "avoidEvents", "legs")
SCENARIOS_PARAMS = ("structures", "includeOpen", "exitOn", *_PLAN, "own", "nextDecisionOn")
STRESS_PARAMS = ("structures",)


def search_body(parameters: dict) -> dict:
    """Sin plan de salida no se completa uno: la cuenta sale sin objetivo ni stop y lo dice."""
    given = _known(parameters, SEARCH_PARAMS)
    intent = str(given.get("intent", "")).strip()
    if intent and intent not in INTENTS:
        raise _fail(f"intent: {', '.join(INTENTS)}, o vacío; no {intent!r}")
    body: dict[str, Any] = {"underlying": "SPY", "intent": intent}
    if plan := _plan(given):
        body["gestion"] = plan
    for key, read in (("exitOn", _day), ("movePct", _number), ("maxLossUsd", _number), ("avoidEvents", _flag)):
        if key in given:
            body[key] = read(key, given[key])
    if "minPopPct" in given:
        floor = _number("minPopPct", given["minPopPct"])
        if not 0 <= floor <= 100:
            raise _fail("minPopPct debe estar entre 0 y 100")
        body["minPopPct"] = floor
    if "maxContracts" in given:
        body["maxContracts"] = _number("maxContracts", given["maxContracts"], int)
    if "expirations" in given:
        body["expirations"] = [_day("expirations", d) for d in str(given["expirations"]).split(",") if d.strip()]
    if "legs" in given:
        body["legs"] = _legs(given["legs"])
    return body


def scenarios_body(parameters: dict) -> dict:
    given = _known(parameters, SCENARIOS_PARAMS)
    if "structures" not in given and (loose := [k for k in ("exitOn", *_PLAN) if k in given]):
        raise _fail(f"{', '.join(loose)}: es el plan de las estructuras que pasás; la posición Paper abierta usa el suyo")
    body: dict[str, Any] = {"underlying": "SPY", "structures": _structures(given),
                            "includeOpen": _flag("includeOpen", given["includeOpen"]) if "includeOpen" in given else False}
    if "own" in given:
        body["own"] = []
        for name, nodes in _named("own", given["own"]):
            points = [n.split() for n in nodes.split(";") if n.strip()]
            if not points or any(len(p) != 2 for p in points):
                raise _fail("own: «nombre: AAAA-MM-DD -4; AAAA-MM-DD 0», con el % desde el precio de hoy")
            body["own"].append({"name": name, "nodes": [{"date": _day("own", d), "movePct": _number("own", m)} for d, m in points]})
    if "nextDecisionOn" in given:
        body["nextDecisionOn"] = _day("nextDecisionOn", given["nextDecisionOn"])
    return body


def stress_body(parameters: dict) -> dict:
    return {"underlying": "SPY", "structures": _structures(_known(parameters, STRESS_PARAMS))}


def review_query(parameters: dict) -> dict:
    """Un `id` mal escrito devolvería la posición abierta en lugar de la pedida: por eso se rechaza lo desconocido."""
    return _known(parameters, ("id", "move", "roll"))


def reading_query(parameters: dict) -> dict:
    return _known(parameters, ("exitOn",))


def implied_query(parameters: dict) -> dict:
    return _known(parameters, ("expiration", "previous", "target", "cuts"))


# Un control que no pasa puede nombrar la orden viva del bróker o el final de la cuenta: al modelo le alcanza con saber que no pasa.
_BROKER_TEXT = ((re.compile(r"(que GaleCore no registra) \([^)]*\)"), r"\1"),
                (re.compile(r"(cuenta paper) terminada en \S+", re.IGNORECASE), r"\1"))


def _scrub(value: Any) -> Any:
    if isinstance(value, str):
        for pattern, clean in _BROKER_TEXT:
            value = pattern.sub(clean, value)
        return value
    if isinstance(value, list):
        return [_scrub(v) for v in value]
    if isinstance(value, dict):
        return {k: _scrub(v) for k, v in value.items()}
    return value


def _answer(what_it_is: str, needs: str):
    def project(data: Any) -> dict:
        if not isinstance(data, dict) or needs not in data:
            raise TypeError(f"la respuesta de GaleCore no trae «{needs}»")
        return {"que_es": what_it_is, **_scrub(data)}
    return project


review = _answer("Posición de Paper (simulado, sin dinero real), calculada por GaleCore. No recomienda ni prepara órdenes. null es sin dato, no "
                 "cero; `missing` y `notes` dicen qué falta.", "attribution")
search = _answer("Alternativas que existen hoy en la cadena de SPY, con esperar y pasar. No es una recomendación ni una orden; los casos comparan, no "
                 "dicen qué tan probable es cada uno. `popPct` estima ganancia al vencimiento con IV central constante y sin gestión anticipada. `discards` dice por qué quedó afuera lo demás.", "alternatives")
scenarios = _answer("Historias de SPY hasta la salida, las mismas para todas las estructuras: cuentas sobre un recorrido supuesto, no un pronóstico. "
                    "Lo neutral al riesgo sale de precios y no es una probabilidad real.", "scenarios")
stress = _answer("Golpes inmediatos sobre la posición Paper (simulado) y lo que se quiera sumar. Las cuentas reales no entran.", "stress")
reading = _answer("Qué cuenta el mercado alrededor de SPY: pocas explicaciones, lo que apoya y contradice a cada una y qué las distingue. Coincidir no es "
                  "causar, y no es un pronóstico ni una señal de entrada.", "headline")
radar = _answer("Qué cambió en SPY, con lo que lo contradice y hasta cuándo vale. No es una señal de entrada; que dos cosas pasen a la vez no prueba "
                "una causa.", "findings")
implied = _answer("Lo que descuentan los precios de las opciones de SPY: neutral al riesgo, incluye primas y no es un pronóstico ni una probabilidad "
                  "real.", "implied")
