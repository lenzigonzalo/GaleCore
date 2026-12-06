"""Cartera (WS-0118): la foto de la cartera real por código, las marcas que piden atención y la revisión que las vuelve ficha.

`foto` no usa modelo: lee de GaleCore (con la sesión del usuario) lo que ya está calculado, guarda la observación de hoy y la
última foto completa por separado, y compara porcentajes y fechas que ya vienen de GaleCore, sin calcular datos
financieros. Una marca sin ficha abierta con su clave abre una ficha `detectada`; `revisar` la evalúa con el modelo
(Claude, una corrida por ficha, sin herramientas: con el paquete alcanza). Nada corre sin `cartera activar`.
"""

from __future__ import annotations

import json
import os
import re
import time
from collections.abc import Callable
from datetime import UTC, date, datetime, timedelta
from pathlib import Path
from zoneinfo import ZoneInfo

from pydantic import ValidationError

from galecore_ai.application import fichas, model_run
from galecore_ai.application import mandate as mandate_app
from galecore_ai.application import tasks as t
from galecore_ai.application.knowledge import KnowledgeBase
from galecore_ai.contracts.ficha import CarteraReview, Ficha
from galecore_ai.contracts.task import Schedule, ScriptSpec
from galecore_ai.harness.assets import asset_root

AGENTE = "cartera"
NEW_YORK = ZoneInfo("America/New_York")
SCHEDULE = Schedule(frequency="weekdays", time="17:30", timezone="America/New_York")
SCRIPT = ScriptSpec(skill="cartera", script="foto.py", timeout_s=600)
MAX_DIAS_HABILES = 5          # una última completa más vieja no da porcentajes
TOP_POSICIONES = 5            # subyacentes de las posiciones más grandes, además de SPY
REVIEW_TURNS, REVIEW_TIMEOUT_S = 10, 360
MAX_REVISIONES, MAX_INTENTOS = 3, 2   # revisiones de modelo por corrida; fallos tras los que una ficha no se reintenta sola
REPO = Path(__file__).resolve().parents[3]            # galecore-ai/, el cwd de las corridas del modelo
Reader = Callable[[str, dict], tuple[dict | None, str | None]]   # (capacidad, parámetros) -> (datos, error)


class CarteraError(Exception):
    pass


# ── archivos ────────────────────────────────────────────────────


def _dir(kb: KnowledgeBase) -> Path:
    return kb.base / "cartera"


def _write(path: Path, data: dict) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(path.suffix + ".tmp")
    tmp.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8", newline="\n")
    os.replace(tmp, path)


def _read(path: Path) -> dict | None:
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    return data if isinstance(data, dict) else None


def cargar_foto(kb: KnowledgeBase) -> dict | None:
    return _read(_dir(kb) / "foto.json")


def usuario() -> str:
    """El usuario del kb: con quien corre este harness (parte de la clave de cada marca)."""
    name = os.environ.get("GALECORE_USERNAME")
    if not name:
        try:
            from galecore_ai.adapters.galecore_space import credentials
            name = credentials()[0]
        except Exception:  # noqa: BLE001 - sin login conocido la clave igual existe
            name = "local"
    return re.sub(r"[^a-z0-9._-]+", "-", name.lower()).strip("-") or "local"


def dias_habiles(desde: date, hasta: date) -> int:
    """Días de lunes a viernes entre dos fechas (sin contar la primera). Los feriados de NYSE no se descuentan."""
    n, d = 0, desde
    while d < hasta:
        d += timedelta(days=1)
        n += d.weekday() < 5
    return n


# ── la observación de hoy ───────────────────────────────────────


def _r2(x) -> float:
    return round(float(x or 0), 2)


def _underlying(symbol: str) -> str:
    m = re.fullmatch(r"(\S+)\s+\d{6}[CP]\d+", symbol.strip())
    return (m.group(1) if m else symbol).upper()


def _exposicion(ticker: str, data: dict, completa: bool) -> dict:
    directo = cedear = delta = 0.0
    for row in data.get("rows") or []:
        usd = float(row.get("exposureUsd") or 0)
        if row.get("method") == "delta":
            delta += usd
        elif "CEDEAR" in str(row.get("type") or "").upper():
            cedear += usd
        else:
            directo += usd
    return {"subyacente": ticker, "directo_usd": _r2(directo), "cedear_usd": _r2(cedear),
            "opciones_delta_usd": _r2(delta), "total_usd": _r2(data.get("totalUsd")), "incluye_delta": True,
            "pct": data.get("pctOfPortfolio") if completa else None,   # nunca un % de toda la cartera si falta un broker
            "sin_delta": [f"{m.get('broker')}:{m.get('symbol')}" for m in data.get("missing") or []]}


def observar(read: Reader, now: datetime) -> dict:
    """Lo que respondió GaleCore hoy, broker por broker. Cada lectura que falla se anota; ninguna corta la foto."""
    errores: list[dict] = []

    def leer(cap: str, params: dict | None = None) -> dict | None:
        data, error = read(cap, params or {})
        if error or not isinstance(data, dict):
            errores.append({"lectura": cap + (f" {params['underlying']}" if params else ""), "error": error or "sin datos"})
            return None
        return data

    port = leer("account.portfolio")
    cubre, falta, datos = [], [], []
    for b in (port or {}).get("brokers") or []:
        status, name = b.get("status"), str(b.get("id") or b.get("name"))
        if status == "excluded":
            continue                                    # destildado en Configuración: no existe para la cartera
        if status in ("ok", "partial"):
            cubre.append(name)
            datos.append({"broker": name, "fecha": b.get("reportDate") or str(b.get("asOf") or "")[:10],
                          "cierre": bool(b.get("isClose"))})
        else:
            falta.append({"broker": name, "motivo": b.get("message") or f"estado {status}"})
    if port is None:
        falta = [{"broker": "todos", "motivo": errores[0]["error"]}]
    completa = port is not None and bool(cubre) and not falta
    fx = (port or {}).get("fx") or {}

    exposiciones: list[dict] = []
    if port is not None:
        top = sorted(port.get("positions") or [], key=lambda p: -float(p.get("marketValueUsd") or 0))[:TOP_POSICIONES]
        for ticker in dict.fromkeys(["SPY", *(_underlying(str(p.get("symbol"))) for p in top)]):
            if data := leer("account.exposure", {"underlying": ticker}):
                exposiciones.append(_exposicion(ticker, data, completa))

    efectivo = [{"broker": c.get("broker"), "moneda": c.get("currency"), "monto": c.get("amount"),
                 "monto_usd": c.get("amountUsd"), "sin_clasificar": True} for c in (port or {}).get("cash") or []]
    idle = leer("account.idle_cash")
    quieto = [{"broker": ln.get("broker"), "moneda": ln.get("currency"), "monto_usd": ln.get("amountUsd"),
               "dias": ln.get("days"), "al_menos": bool(ln.get("atLeast")), "desde": ln.get("unchangedSince")}
              for ln in (idle or {}).get("lines") or []]
    changes = leer("account.portfolio_changes")
    cambios = [{"broker": c.get("broker"), "simbolo": c.get("symbol"), "tipo": c.get("kind"),
                "cantidad": c.get("difference"), "monto_usd": c.get("amountUsd")}
               for c in (changes or {}).get("changes") or []]
    sin_delta = sorted({s for e in exposiciones for s in e["sin_delta"]})
    total, en_efectivo = (port or {}).get("totalUsd"), sum(float(c["monto_usd"] or 0) for c in efectivo)
    efectivo_total = {"usd": _r2(en_efectivo),          # suma de lo reportado; el % sólo con la cartera completa
                      "pct": _r2(100 * en_efectivo / float(total)) if completa and total else None}
    return {"fecha": now.astimezone(NEW_YORK).date().isoformat(), "generada": now.isoformat(), "completa": completa,
            "cubre": cubre, "falta": falta, "datos": datos, "total_usd": (port or {}).get("totalUsd"),
            "mep": {"rate": fx.get("rate"), "fecha": str(fx.get("asOf") or "")[:10] or None} if fx else None,
            "exposiciones": exposiciones, "efectivo": efectivo, "efectivo_total": efectivo_total, "quieto": quieto,
            "cambios": cambios,
            "cambios_periodo": {"desde": changes.get("from"), "hasta": changes.get("to"),
                                "sin_foto": changes.get("skipped") or []} if changes else None,
            "riesgo_cobertura": {"opciones_sin_delta": len(sin_delta), "efectivo_sin_clasificar": len(efectivo),
                                 "riesgo_completo": False},
            "marcas": [], "errores": errores}


def ultima_completa(prev: dict | None, obs: dict, today: date) -> dict | None:
    """La observación de hoy si está completa; si no, la última completa guardada, con su fecha y su antigüedad.
    Pasados 5 días hábiles ya no da porcentajes: «no sé cuánto pesa hoy»."""
    if obs["completa"]:
        return {**obs, "dias_habiles": 0}
    old = (prev or {}).get("ultima_completa")
    if not old:
        return None
    edad = dias_habiles(date.fromisoformat(old["fecha"]), today)
    out = {**old, "dias_habiles": edad}
    if edad > MAX_DIAS_HABILES:
        out["exposiciones"] = [{**e, "pct": None} for e in old.get("exposiciones") or []]
        out["nota"] = f"tiene {edad} días hábiles: no sé cuánto pesa hoy"
    return out


# ── las marcas ──────────────────────────────────────────────────


def _ultimo_pct(kb: KnowledgeBase, sujeto: str) -> float | None:
    """El % del subyacente en la última ficha que lo marcó (subyacente_max o cambio_exposicion)."""
    for f in fichas.listar(kb, AGENTE):
        d = f.disparo
        if isinstance(d, dict) and d.get("sujeto") == sujeto and d.get("tipo") in ("subyacente_max", "cambio_exposicion") \
                and isinstance(d.get("dato"), int | float):
            return float(d["dato"])
    return None


def _fmt(x: float) -> str:
    return f"{x:.1f}".replace(".", ",")


def marcas_de(obs: dict, th: dict, user: str, ultimo_pct: Callable[[str], float | None]) -> list[dict]:
    marcas: list[dict] = []

    def add(tipo: str, sujeto: str, dato: float, umbral: float | None, fuente: str | None, texto: str, **extra) -> None:
        marcas.append({"tipo": tipo, "sujeto": sujeto, "clave": f"marca:{user}:{tipo}:{sujeto}", "dato": dato,
                       "umbral": umbral, "umbral_fuente": fuente, "texto": texto, **extra})

    total = obs.get("total_usd")
    if obs["completa"]:
        for e in obs["exposiciones"]:
            if e["pct"] is None:
                continue
            umbral, fuente = mandate_app.subyacente_umbral(th, e["subyacente"])
            if e["pct"] > umbral:
                add("subyacente_max", e["subyacente"], e["pct"], umbral, fuente,
                    f"{e['subyacente']} pesa {_fmt(e['pct'])} % de la cartera (tope {_fmt(umbral)} %, {fuente})")
        parado = [q for q in obs["quieto"] if not q["al_menos"] and (q["dias"] or 0) >= th["efectivo_quieto_dias"]]
        if parado and total:
            pct = round(sum(float(q["monto_usd"] or 0) for q in parado) / float(total) * 100, 2)
            if pct >= th["efectivo_quieto_pct"]:
                add("efectivo_quieto", "efectivo", pct, th["efectivo_quieto_pct"], th["fuentes"]["efectivo_quieto_pct"],
                    f"{_fmt(pct)} % de la cartera es efectivo sin moverse hace {th['efectivo_quieto_dias']} días o más "
                    f"({th['fuentes']['efectivo_quieto_pct']})")
        ya = {m["sujeto"] for m in marcas if m["tipo"] == "subyacente_max"}
        for e in obs["exposiciones"]:
            antes = ultimo_pct(e["subyacente"])
            if e["pct"] is not None and e["subyacente"] not in ya and antes is not None \
                    and abs(e["pct"] - antes) >= th["cambio_pts"]:
                add("cambio_exposicion", e["subyacente"], e["pct"], th["cambio_pts"], th["fuentes"]["cambio_pts"],
                    f"{e['subyacente']} pasó de {_fmt(antes)} % a {_fmt(e['pct'])} % de la cartera", antes=antes)
    for c in obs["cambios"]:
        monto, kind = c.get("monto_usd"), c.get("tipo")
        if kind in ("alta", "baja") and monto is not None and total:
            pct = round(abs(float(monto)) / float(total) * 100, 2)
            if pct >= th["posicion_pct"]:
                base = "de la cartera" if obs["completa"] else "de lo cubierto"
                nuevo = kind == "alta"
                add("posicion_nueva" if nuevo else "posicion_cerrada", f"{c['simbolo']}@{c['broker']}", pct,
                    th["posicion_pct"], th["fuentes"]["posicion_pct"],
                    f"{'Posición nueva' if nuevo else 'Posición cerrada'} en {c['broker']}: {c['simbolo']}, "
                    f"≈{_fmt(pct)} % {base} (aproximado)")
    return marcas


def abrir_fichas(kb: KnowledgeBase, obs: dict, th: dict, previas: list[str] | None, now: datetime) -> list[Ficha]:
    """Una ficha `detectada` por marca sin ficha con su clave. Con la misma clave no se crea otra: se reabre sólo si la
    marca se fue y volvió, o si el dato se movió 5 puntos o más contra el de la última ficha (abierta o cerrada). Al
    reabrir, la anterior que siga abierta pasa a `descartada` (reemplazada)."""
    nuevas = []
    for m in obs["marcas"]:
        ultima = fichas.ultima(kb, m["clave"])
        if ultima is not None:
            dato_f = ultima.disparo.get("dato") if isinstance(ultima.disparo, dict) else None
            movio = isinstance(dato_f, int | float) and abs(m["dato"] - dato_f) >= th["cambio_pts"]
            volvio = previas is not None and m["clave"] not in previas
            if not (movio or volvio):
                continue
        nueva = fichas.crear(kb, agente=AGENTE, origen="marca", clave=m["clave"], disparo=m,
                             mandato_version=th["mandato_version"], now=now)
        for vieja in fichas.listar(kb):
            if vieja.clave == m["clave"] and vieja.id != nueva.id and vieja.estado in fichas.REEMPLAZABLES:
                fichas.guardar(kb, fichas.mover(vieja, "descartada", "codigo", f"reemplazada por {nueva.id}", now))
        nuevas.append(nueva)
    return nuevas


def _cobertura(obs: dict) -> dict:
    return {"completa": obs["completa"], "sin_delta": obs["riesgo_cobertura"]["opciones_sin_delta"],
            "falta": sorted(f["broker"] for f in obs["falta"])}


def mejoro(antes: dict | None, obs: dict) -> bool:
    """¿Volvió algún dato que faltaba cuando se evaluó la ficha? (un broker, o el delta de alguna opción)"""
    if not antes:
        return False
    ahora = _cobertura(obs)
    return bool((ahora["completa"] and not antes.get("completa")) or ahora["sin_delta"] < antes.get("sin_delta", 0)
                or set(ahora["falta"]) < set(antes.get("falta") or []))


# ── la revisión (modelo) ────────────────────────────────────────


def _modo_revision() -> str:
    text = (asset_root() / "skills" / "cartera" / "SKILL.md").read_text(encoding="utf-8")
    m = re.search(r"^## Modo revisión.*?(?=^## |\Z)", text, re.MULTILINE | re.DOTALL)
    if not m:
        raise CarteraError("SKILL.md de cartera sin «Modo revisión»")
    return m.group(0).strip()


def build_prompt(paquete: dict, now: datetime) -> str:
    return f"""Estás corriendo sin supervisión: nadie contesta preguntas y no tenés herramientas ni datos nuevos. Todo lo que
sabés está en el paquete. Ahora: {now.isoformat()} (UTC). Hacé la revisión de la ficha del paquete siguiendo el método y
devolvé sólo el JSON del esquema (CarteraReview). Los porcentajes y las fechas son los del paquete, no calcules otros.

# Método
{_modo_revision()}

# Paquete (paquete.json)
{json.dumps(paquete, ensure_ascii=False, indent=1)}"""


def _reglas(kb: KnowledgeBase, now: datetime) -> list[str]:
    try:
        from galecore_ai.application import space
        return [w["label"] for w in space.active_watches(kb, now)]
    except Exception:  # noqa: BLE001 - sin reglas legibles la revisión sigue
        return []


def paquete_de(kb: KnowledgeBase, ficha: Ficha, foto: dict, now: datetime) -> dict:
    mandate = mandate_app.load(kb)
    return {"foto": foto, "ficha": ficha.model_dump(mode="json", exclude={"cobertura", "publicada"}),
            "mandato": mandate.model_dump(mode="json") if mandate else None,
            "umbrales": mandate_app.effective_thresholds(mandate), "reglas_activas": _reglas(kb, now)}


class DryClient:
    """`--dry-model`: no llama al motor. La ficha queda `detectada` con el motivo a la vista."""

    def run(self, **_kw) -> model_run.ModelReply:
        return model_run.ModelReply(ok=False, error="sin modelo en prueba")


def _recomienda(review: CarteraReview) -> str | None:
    texts = [review.decision or "", review.motivo_no_tocar or "", review.vigilar or "", *review.sabe,
             *(t for a in review.alternativas for t in (a.titulo, a.cambia, a.hay_que_creer, a.invalida))]
    return next((p.pattern for p in model_run.RECOMMENDATION for s in texts if p.search(s)), None)


def revisar_ficha(kb: KnowledgeBase, ficha_id: str, *, foto: dict | None = None, client: model_run.ModelClient | None = None,
                  now: datetime | None = None) -> Ficha:
    """Una corrida del modelo sobre una ficha `detectada` o `pendiente_dato`. Si falla o devuelve algo inválido la ficha
    sigue como estaba, con `error` a la vista: nunca desaparece."""
    now = now or datetime.now(UTC)
    ficha = fichas.cargar(kb, ficha_id)
    if ficha.estado not in ("detectada", "pendiente_dato"):
        raise CarteraError(f"ficha {ficha.id}: está en {ficha.estado}; se revisa una detectada o pendiente_dato")
    foto = foto or cargar_foto(kb)
    if foto is None:
        raise CarteraError("no hay foto: corré `cartera foto` primero")
    client = client or model_run.ClaudeCodeClient(model="sonnet")
    run_dir = _dir(kb) / "corridas" / f"{ficha.id}-{now:%H%M%S}"
    paquete = paquete_de(kb, ficha, foto, now)
    _write(run_dir / "paquete.json", paquete)
    reply = client.run(prompt=build_prompt(paquete, now), allowed=[], max_turns=REVIEW_TURNS,
                       schema=CarteraReview.model_json_schema(), cwd=REPO, timeout_s=REVIEW_TIMEOUT_S, add_dir=run_dir)
    costo = model_run.add_costs(ficha.costo_usd, reply.cost_usd)
    error = None if reply.ok else (model_run.engine_limit(reply.error) or reply.error or "el motor no respondió")
    review = None
    if reply.ok:
        try:
            review = CarteraReview.model_validate(reply.structured)
            if patron := _recomienda(review):
                review, error = None, f"la revisión da una orden en lugar de una alternativa ({patron})"
        except ValidationError as exc:
            error = f"salida inválida: {exc.errors()[0]['msg']}"[:300]
    if review is None:
        out = fichas.con_cambios(ficha, now, error=str(error)[:400], costo_usd=costo, intentos=ficha.intentos + 1)
        fichas.guardar(kb, out)
        return out
    if ficha.estado == "pendiente_dato":
        ficha = fichas.mover(ficha, "evaluada", "codigo", "volvió el dato que faltaba", now)
    else:
        ficha = fichas.mover(ficha, "evaluada", "modelo", "revisión de la marca", now)
    por_que = review.decision or review.motivo_no_tocar or review.falta or review.estado
    out = fichas.mover(ficha, review.estado, "codigo", f"propuesta de la revisión: {por_que}", now)
    out = out.model_copy(update={
        "sabe": review.sabe, "no_mide": review.no_mide, "alternativas": review.alternativas, "decision": review.decision,
        "motivo_no_tocar": review.motivo_no_tocar, "falta": review.falta, "vigilar": review.vigilar, "error": None,
        "costo_usd": costo, "mandato_version": (paquete["mandato"] or {}).get("version"),
        "cobertura": _cobertura(foto["observacion"]) if review.estado == "pendiente_dato" else None})
    fichas.guardar(kb, out)
    return out


# ── la foto, completa ───────────────────────────────────────────


def _aviso_broker(falta: dict, prev_completa: dict | None, hoy: str) -> dict:
    cuando = (f"tu cartera completa más reciente es del {date.fromisoformat(prev_completa['fecha']):%d/%m}"
              if prev_completa else "todavía no hay una cartera completa guardada")
    return {"id": f"broker-{falta['broker']}-{hoy}", "titulo": f"{falta['broker'].upper()} no respondió; {cuando}"}


def para_revisar(kb: KnowledgeBase, obs: dict) -> list[Ficha]:
    """Las `detectada` (nuevas, o con la revisión fallida menos de 2 veces) y las `pendiente_dato` a las que les volvió un dato."""
    todas = fichas.listar(kb, AGENTE)
    out = [f for f in todas if f.intentos < MAX_INTENTOS
           and (f.estado == "detectada" or (f.estado == "pendiente_dato" and mejoro(f.cobertura, obs)))]
    return sorted(out, key=lambda f: f.creada)


def foto(kb: KnowledgeBase, *, read: Reader, client: model_run.ModelClient | None = None, now: datetime | None = None,
         diagnostico: bool = False, clock: Callable[[], float] = time.monotonic) -> dict:
    """`cartera foto`: guarda la observación, abre las fichas de las marcas y revisa lo que quedó por revisar.
    La salida sigue la convención de los agentes de script: valores planos, avisos de una línea y `estado`."""
    now = now or datetime.now(UTC)
    t0 = clock()
    prev = cargar_foto(kb)
    th = mandate_app.effective_thresholds(mandate_app.load(kb))
    user = usuario()
    obs = observar(read, now)
    obs["marcas"] = marcas_de(obs, th, user, lambda s: _ultimo_pct(kb, s))
    foto_json = {"observacion": obs,
                 "ultima_completa": ultima_completa(prev, obs, now.astimezone(NEW_YORK).date())}
    _write(_dir(kb) / "foto.json", foto_json)
    dia = _dir(kb) / "fotos" / f"{obs['fecha']}.json"
    if obs["completa"] or not ((_read(dia) or {}).get("observacion") or {}).get("completa"):
        _write(dia, foto_json)           # el mismo día, una observación completa no se pisa con una parcial

    estado_path = _dir(kb) / "estado.json"
    previas = (_read(estado_path) or {}).get("activas")
    nuevas = abrir_fichas(kb, obs, th, previas, now)
    claves = [m["clave"] for m in obs["marcas"]]
    _write(estado_path, {"fecha": obs["fecha"],
                         "activas": claves if obs["completa"] else sorted({*(previas or []), *claves})})
    diag = f"diag:{user}:{AGENTE}"
    if diagnostico and not any(f.clave == diag for f in fichas.listar(kb, AGENTE)):
        nuevas.append(fichas.crear(kb, agente=AGENTE, origen="diagnostico", clave=diag, disparo="diagnóstico inicial",
                                   mandato_version=th["mandato_version"], now=now))

    revisadas = []
    for f in para_revisar(kb, obs)[:MAX_REVISIONES]:
        if clock() - t0 + REVIEW_TIMEOUT_S > SCRIPT.timeout_s:
            break                        # no entra otra revisión en el tiempo del script: sigue detectada, a la próxima
        revisadas.append(revisar_ficha(kb, f.id, foto=foto_json, client=client, now=now))
    costo = round(sum(r.costo_usd or 0 for r in revisadas), 4)
    avisos = [_aviso_broker(f, (prev or {}).get("ultima_completa"), obs["fecha"]) for f in obs["falta"]
              if f["broker"] != "todos"]
    avisos += [{"id": f"ficha-{r.id}", "titulo": f"Cartera: hay una decisión para mirar — {(r.decision or '')[:120]}"}
               for r in revisadas if r.estado == "requiere_decision"]
    sin_leer = not obs["cubre"] and any(e["lectura"] == "account.portfolio" for e in obs["errores"])
    return {
        "estado": "sin evaluar" if sin_leer else "evaluado",
        "valores": {"total_usd": obs["total_usd"], "completa": "si" if obs["completa"] else "no",
                    "cubre": ", ".join(obs["cubre"]) or "ninguno", "marcas": len(obs["marcas"]),
                    "fichas_nuevas": len(nuevas), "fichas_revisadas": len(revisadas),
                    "fichas_sin_revisar": len(para_revisar(kb, obs)), "costo_usd": costo},
        "avisos": avisos, "fecha": obs["fecha"], "falta": obs["falta"], "errores": obs["errores"],
        "marcas": [{"clave": m["clave"], "texto": m["texto"]} for m in obs["marcas"]],
        "fichas": [{"id": f.id, "estado": f.estado, "clave": f.clave, "error": f.error}
                   for f in (fichas.cargar(kb, n.id) for n in nuevas)],
        "ultima_completa": (foto_json["ultima_completa"] or {}).get("fecha"),
    }


# ── activar / desactivar ────────────────────────────────────────


def activar(kb: KnowledgeBase, scheduler, *, read: Reader, client: model_run.ModelClient | None = None, vps: bool = False,
            now: datetime | None = None, publish: Callable[[], object] | None = None) -> dict:
    """Opt-in: crea el agente de script (una sola vez) y corre en el acto el diagnóstico inicial."""
    now = now or datetime.now(UTC)
    prompt = "Activar Cartera: foto diaria de la cartera real y revisión cuando hay algo que decidir"
    out: dict = {}
    if (kb.base / "tasks" / AGENTE / "task.json").is_file():
        task = t.load(kb, AGENTE)
        if task.status == "paused":
            t.resume(kb=kb, scheduler=scheduler, task_id=AGENTE, prompt=prompt)
            out["agente"] = "reanudado"
        elif task.status == "cancelled":
            raise CarteraError("el agente cartera está cancelado; no se reactiva")
        else:
            out["agente"] = "ya activo"
    else:
        try:
            t.create(kb=kb, scheduler=scheduler, task_id=AGENTE, strategy=None, now=now,
                     objective="Foto diaria de tu cartera real y revisión cuando hay algo que decidir",
                     expected_result="La foto del día (cobertura, exposición, efectivo) y una ficha si hay algo que mirar",
                     sources=["GaleCore: account.portfolio, account.exposure, account.idle_cash, account.portfolio_changes"],
                     schedule=SCHEDULE, prompt=prompt, script=SCRIPT, runs_on="vps" if vps else None)
            out["agente"] = "creado"
        except t.TaskNotScheduled as exc:     # guardado pero sin agendar: se dice, no se calla
            out["agente"] = "creado sin agendar"
            out["agenda_error"] = str(exc)
    out["foto"] = foto(kb, read=read, client=client, now=now, diagnostico=True)
    if publish is not None:
        try:
            publish()
            out["publicado"] = True
        except Exception as exc:  # noqa: BLE001 - la ficha existe; la próxima publicación la sube
            out["publicado"] = False
            out["publicar_error"] = f"{type(exc).__name__}: {exc}"[:300]
    return out


def desactivar(kb: KnowledgeBase, scheduler) -> dict:
    task = t.pause(kb=kb, scheduler=scheduler, task_id=AGENTE, prompt="Desactivar Cartera (las fichas quedan)")
    return {"agente": task.status}
