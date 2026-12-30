"""«SPY: ¿hago algo o paso?» (WS-0157): la mesa de GaleCore Trade en una sola lectura corta, con las cifras de la pantalla.

Junta en paralelo lo que Trade ya calcula y lo resume; no calcula precios ni riesgo, no opina y no guarda nada. Lo que no
respondió sale en `falta` con su motivo: nunca como cero ni como «no hay». Real y Paper van separados y no se suman.
"""

from __future__ import annotations

import asyncio
import contextlib
from collections.abc import Awaitable, Callable
from typing import Any

READS: dict[str, tuple[str, dict[str, str]]] = {
    "estado": ("trade.spy_state", {}),
    "inteligencia": ("trade.intelligence", {}),
    "comparacion": ("trade.compare", {}),
    "mesa": ("account.trade_desk", {}),
    "decisiones": ("account.trade_decisions", {}),
    "exposicion": ("account.exposure", {"underlying": "SPY"}),
}
LAST_DECISIONS = 3
STRUCTURES = ("iron_condor", "put_credit_spread", "call_credit_spread", "call_debit_spread", "put_debit_spread")
PILOT_CAP_USD = 500  # PaperLimits.MaxLossUsd de Trade: `fits` compara contra este tope fijo, no contra el del mandato
NOT_SET = "sin definir"


def _pick(source: dict | None, *keys: str) -> dict:
    return {k: source[k] for k in keys if source and source.get(k) is not None}


def _paper(desk: dict) -> dict:
    capital = desk.get("capital") or {}
    mandate = capital.get("mandate") or {}
    return {
        "que_es": "IBKR Paper: simulado, no es dinero real",
        "leido": capital.get("at"),
        # El libro Paper tiene un dueño: si no es este usuario, las posiciones vacías no dicen nada de la cuenta.
        **({"sin_cuenta": desk["access"].get("text")} if (desk.get("access") or {}).get("mine") is False else {}),
        # Sin el bróker, lo de abajo es sólo el registro de Trade: «sin posiciones» no está comprobado.
        "confirmado_con_ibkr": capital.get("broker") is not None,
        "mandato": {**_pick(mandate, "name", "capitalUsd", "reserveUsd"),
                    **{k: NOT_SET if mandate.get(k) is None else mandate[k] for k in ("riskPerTradeUsd", "openRiskUsd")},
                    # Un mandato de ejemplo no lo eligió el trader: no se presenta como su regla.
                    "de_ejemplo": bool(mandate.get("example"))},
        **_pick(capital, "equityUsd", "freeUsd", "riskPct", "openPnlUsd", "realizedUsd", "positions", "problems"),
        "en_que_quedo": _pick(desk.get("continuity"), "state", "title", "detail", "changes", "thesisId"),
        "ideas_vivas": [_pick(t, "id", "thesisId", "kind", "direction", "reason", "reviewIf", "reviewOn") for t in desk.get("theses") or []],
        **({"registros_ilegibles": desk["brokenRecords"]} if desk.get("brokenRecords") else {}),
    }


def _decisions(history: dict) -> dict:
    rows = history.get("decisions") or []
    after = {o.get("decisionId"): o for o in history.get("outcomes") or []}
    return {"total": len(rows), "ultimas": [
        {**_pick(d, "id", "thesisId", "at", "kind", "direction", "reason", "reviewIf", "reviewOn", "spot"),
         "spy_despues_pct": _pick(after.get(d.get("id")), "after1Pct", "after5Pct", "after20Pct")} for d in rows[:LAST_DECISIONS]]}


def _real(exposure: dict) -> dict:
    return {"que_es": "cuentas reales; no se suma con Paper",
            **_pick(exposure, "asOf", "totalUsd", "pctOfPortfolio"),
            "por_broker": [_pick(r, "broker", "type", "quantity", "exposureUsd") for r in exposure.get("rows") or []],
            # Un broker que no respondió deja el total incompleto: tiene que viajar con la cifra.
            "incompleto_por": [*(exposure.get("unavailable") or []), *(exposure.get("missing") or [])]}


def _situation(s: dict) -> dict:
    names = {h.get("id"): h.get("text") for h in s.get("hypotheses") or []}
    past = s.get("antecedents") or {}
    return {
        "que": s.get("title"), "ruedas": s.get("sessionsActive"), "fase": s.get("phase"),
        "medida": (s.get("magnitude") or {}).get("text"), "rareza": (s.get("rarity") or {}).get("text"),
        "evidencia": [{"texto": e.get("text"), "postura": e.get("stance"), "sobre": names.get(e.get("hypothesis"), e.get("hypothesis"))}
                      for e in s.get("evidence") or []],
        "antecedentes": {"casos": past.get("separated"), "resultado": past.get("outcome"), "base": past.get("baseline"), "veredicto": past.get("verdict")},
        "que_lo_cambia": [w.get("text") for w in s.get("watch") or []],
    }


def _quotes(view: dict) -> dict:
    """Medio y puntas junto al ejecutable. Si falta una punta, el medio y la horquilla de la estructura son null, no cero."""
    legs = view.get("legs") or []
    sides = [{"pata": _leg(leg), "bid": leg.get("bid"), "ask": leg.get("ask")} for leg in legs]
    complete = bool(sides) and all(s["bid"] is not None and s["ask"] is not None for s in sides)
    return {
        "medio_usd_por_accion": view.get("midCredit") if complete else None,
        "horquilla_usd_por_accion": round(sum(s["ask"] - s["bid"] for s in sides), 2) if complete else None,
        "puntas": sides,
    }


def _leg(leg: dict) -> str:
    strike = leg.get("strike")
    return f"{leg.get('side')} {leg.get('type')} {strike:g}" if strike is not None else f"{leg.get('side')} {leg.get('type')}"


def _quote_time(view: dict, chain: dict | None) -> dict:
    """La comparación no trae hora: sale de la cadena del mismo vencimiento, sólo si sus puntas son las mismas."""
    out = {"hora": None, "calidad": "sin_cadena", "leida": None, "nota": None}
    if not chain:
        return out
    rows = {(r.get("strike"), r.get("type")): r for r in chain.get("rows") or []}
    used = []
    for leg in view.get("legs") or []:
        row = rows.get((leg.get("strike"), str(leg.get("type") or "")[:1].upper()))
        if row is None or (row.get("bid"), row.get("ask")) != (leg.get("bid"), leg.get("ask")):
            return {**out, "calidad": "otra_lectura"}
        used.append(row)
    times = [r.get("quotedAt") for r in used]
    known = bool(times) and all(times)
    return {"hora": min(times) if known else None, "calidad": "con_hora" if known else "sin_hora",
            "leida": chain.get("asOf"), "nota": " ".join(chain.get("notes") or []) or None}


def _structure(row: dict, own_cap: float | None, chain: dict | None) -> dict:
    v = row.get("view") or {}
    return {
        **_pick(v, "structure", "expiration", "dte", "breakevens"),
        "cobra_usd_por_accion": v.get("credit"),  # al precio ejecutable; negativo: se paga
        **_quotes(v),
        "cotizacion": _quote_time(v, chain),
        "costos_usd": v.get("costs"),
        "patas": [_leg(leg) for leg in v.get("legs") or [] if leg.get("strike") is not None],
        **_pick(row, "riskUsd", "rewardUsd"), "entra_en_el_tope_del_piloto": row.get("fits"),
        "entra_en_tu_mandato": NOT_SET if own_cap is None or row.get("riskUsd") is None else row["riskUsd"] <= own_cap,
        "delta": (v.get("greeks") or {}).get("delta"),
    }


def condense(read: dict[str, Any], missing: dict[str, str], chains: dict[str, dict] | None = None) -> dict:
    """`read` trae la respuesta de cada lectura que anduvo; `missing`, el motivo de las que no."""
    out: dict[str, Any] = {"simbolo": "SPY"}
    missing = {**missing, **{name: "respondió vacío" for name in READS if name not in missing and not read.get(name)}}
    read = {name: data for name, data in read.items() if data}
    state, intel, rows = read.get("estado"), read.get("inteligencia"), read.get("comparacion")
    if state is not None:
        out["precio"] = _pick(state, "spot", "session", "marketPhase", "generatedAt", "partial")
    if read.get("mesa") is not None:
        out["paper"] = _paper(read["mesa"])
    if read.get("decisiones") is not None:
        out["decisiones"] = _decisions(read["decisiones"])
    if read.get("exposicion") is not None:
        out["real"] = _real(read["exposicion"])
    if intel is not None:
        vol = intel.get("volatility") or {}
        out["que_cambio"] = {
            "situaciones": [_situation(s) for s in intel.get("situations") or []],
            "terminaron": [_pick(e, "title", "endedAt") for e in intel.get("ended") or []],
            "volatilidad": {k: (vol.get(k) or {}).get("value") for k in ("iv30", "vix", "vixMinusIv30")},   # null = sin dato
            "realizada": [_pick(r, "label", "value") for r in vol.get("realized") or []],
            "calidad": [_pick(q, "source", "state", "asOf", "note") for q in intel.get("quality") or []],
        }
    if rows is not None:
        own_cap = (((read.get("mesa") or {}).get("capital") or {}).get("mandate") or {}).get("riskPerTradeUsd")
        out["estructuras"] = [_structure(r, own_cap, (chains or {}).get((r.get("view") or {}).get("expiration"))) for r in rows]
        out["tope_del_piloto_usd"] = PILOT_CAP_USD
        # La historia de 3 años de `trade.compare` no viaja: al 28/12/2026, restar o no la tendencia media le cambia el signo.
        absent = [s for s in STRUCTURES if s not in {(r.get("view") or {}).get("structure") for r in rows}]
        if absent:
            missing["estructuras_sin_armar"] = "sin cotización utilizable: " + ", ".join(absent)
    until = max((r["view"]["expiration"] for r in rows or [] if (r.get("view") or {}).get("expiration")), default=None)
    if state is not None:
        events = [e for e in state.get("events") or [] if until is None or str(e.get("date")) <= until]
        out["eventos_hasta_el_vencimiento"] = [_pick(e, "name", "date", "time", "source") for e in events]
        if state.get("missing"):
            out["sin_dato_en_la_mesa"] = state["missing"]
    out["falta"] = missing
    return out


async def read(invoke: Callable[[str, dict], Awaitable[Any]], expiration: str | None = None) -> dict:
    """`invoke` es el del despachador. Una lectura que falla no frena a las otras."""
    async def one(name: str) -> tuple[str, Any]:
        capability, params = READS[name]
        return name, await invoke(capability, {"expiration": expiration} if name == "comparacion" and expiration else dict(params))

    results = await asyncio.gather(*(one(name) for name in READS))
    ok = {name: r.data for name, r in results if r.ok}
    failed = {name: (str(r.error).strip().splitlines() or ["sin detalle"])[0][:200] for name, r in results if not r.ok}
    return condense(ok, failed, await _chains(invoke, ok.get("comparacion")))


async def _chains(invoke: Callable[[str, dict], Awaitable[Any]], rows: list | None) -> dict[str, dict]:
    """Las cadenas de los vencimientos comparados, para la hora de cada precio. Se piden después: GaleCore las tiene en
    memoria de la comparación. Si no responde, las estructuras quedan sin hora y lo dicen."""
    out: dict[str, dict] = {}
    for expiration in {e for r in rows or [] if (e := (r.get("view") or {}).get("expiration"))}:
        result = None
        with contextlib.suppress(Exception):  # la hora es un agregado: nunca voltea la mesa
            result = await invoke("trade.chain", {"expiration": expiration})
        if result and result.ok and result.data:
            out[expiration] = result.data
    return out
