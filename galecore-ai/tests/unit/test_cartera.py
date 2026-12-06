"""Cartera (WS-0118): la foto por código, las marcas, la revisión con un modelo falso y el opt-in. Sin red ni motor.

Casos de cartera.md §8 (A, B, C, D, E, F, F2, F3, G) y 4 / 4b de contrato.md §5 (replay y caída entre guardar y publicar).
"""

# ruff: noqa: F811
from __future__ import annotations

import json
from datetime import UTC, datetime, timedelta

import pytest

from galecore_ai.adapters.galecore_space import SpaceError
from galecore_ai.application import cartera as c
from galecore_ai.application import fichas, model_run, space
from galecore_ai.application import mandate as mandate_app
from galecore_ai.application import tasks as t
from tests.unit.test_knowledge import kb  # noqa: F401  (kb is a fixture)
from tests.unit.test_space import galecore  # noqa: F401  (galecore is a fixture)
from tests.unit.test_tasks import FakeScheduler

FRI = datetime(2026, 12, 4, 22, 30, tzinfo=UTC)      # viernes 17:30 NY
MON = FRI + timedelta(days=3)
TUE = FRI + timedelta(days=4)
NEXT_WEEK = FRI + timedelta(days=14)                 # 10 días hábiles después


@pytest.fixture(autouse=True)
def user(monkeypatch):
    monkeypatch.setenv("GALECORE_USERNAME", "ana")
    monkeypatch.setenv("GALECORE_PASSWORD", "secreto")


# ── datos de prueba ─────────────────────────────────────────────


def portfolio(ibkr="ok", iol="ok", total=10000.0):
    def broker(name, status, usd):
        row = {"id": name, "name": name.upper(), "status": status, "totalUsd": usd if status == "ok" else None}
        if status not in ("ok", "excluded"):
            row["message"] = f"{name.upper()} no respondió"
        if name == "ibkr":
            row |= {"isClose": True, "reportDate": "2026-12-03"}
        return row
    return {"asOf": "2026-12-04T22:00:00Z", "totalUsd": total, "fx": {"rate": 1659.4, "asOf": "2026-12-03T21:00:00Z"},
            "brokers": [broker("tastytrade", "ok", 2000), broker("ibkr", ibkr, 5000), broker("iol", iol, 3000)],
            "positions": [{"broker": "ibkr", "symbol": "SPY", "type": "STK", "marketValueUsd": 3000},
                          {"broker": "iol", "symbol": "SPY", "type": "CEDEARS", "marketValueUsd": 1500},
                          {"broker": "tastytrade", "symbol": "SPY   261218P00700000", "type": "OPTION", "marketValueUsd": -200},
                          {"broker": "iol", "symbol": "GLD", "type": "CEDEARS", "marketValueUsd": 300}],
            "cash": [{"broker": "tastytrade", "account": "A", "currency": "USD", "amount": 2000, "amountUsd": 2000}]}


def exposure(ticker, pct, missing=()):
    if ticker != "SPY":
        return {"underlying": ticker, "totalUsd": 300, "pctOfPortfolio": 3.0, "rows": [
            {"broker": "iol", "symbol": ticker, "type": "CEDEARS", "method": "value", "exposureUsd": 300}], "missing": []}
    return {"underlying": "SPY", "totalUsd": pct * 100, "portfolioUsd": 10000, "pctOfPortfolio": pct, "rows": [
        {"broker": "ibkr", "symbol": "SPY", "type": "STK", "method": "value", "exposureUsd": pct * 100 * 0.6},
        {"broker": "iol", "symbol": "SPY", "type": "CEDEARS", "method": "value", "exposureUsd": pct * 100 * 0.3},
        {"broker": "tastytrade", "symbol": "SPY   261218P00700000", "type": "OPTION", "method": "delta",
         "exposureUsd": pct * 100 * 0.1}], "missing": [{"broker": "tastytrade", "symbol": s, "reason": "sin delta"} for s in missing]}


class World:
    """Lo que responde GaleCore hoy; se cambia entre corridas. `read` es el lector que usa `foto`."""

    def __init__(self, spy=30.0, **kw):
        self.port, self.spy, self.missing, self.fail = portfolio(**kw), spy, (), set()
        self.idle = {"lines": []}
        self.changes = {"from": "2026-12-03", "to": "2026-12-04", "changes": [], "skipped": []}
        self.calls: list[str] = []

    def read(self, cap, params):
        self.calls.append(cap)
        if cap in self.fail:
            return None, "HTTP 404:"
        if cap == "account.exposure":
            return exposure(params["underlying"], self.spy, self.missing), None
        return {"account.portfolio": self.port, "account.idle_cash": self.idle,
                "account.portfolio_changes": self.changes}[cap], None


def review(estado="requiere_decision", **kw):
    base = {"estado": estado, "sabe": ["SPY 55 % (directo, CEDEAR y delta), cartera completa al 04/12"],
            "no_mide": ["efectivo por tipo", "sensibilidad por beta"], "vigilar": "avisame si SPY pasa 60 %"}
    if estado == "requiere_decision":
        base |= {"decision": "¿Bajar SPY de 55 a 40 %?", "alternativas": [
            {"titulo": "Bajar SPY a 40 %", "cambia": "exposición −15 pts", "hay_que_creer": "que SPY no sube más",
             "invalida": "un dato nuevo"}]}
    if estado == "no_tocar":
        base |= {"motivo_no_tocar": "ninguna alternativa mejora lo actual: costo y liquidez iguales"}
    if estado == "pendiente_dato":
        base |= {"falta": "el delta de 1 opción de Tastytrade"}
    return {**base, **kw}


class FakeModel:
    def __init__(self, *replies, cost=0.5):
        self.replies, self.cost, self.calls = list(replies), cost, []

    def run(self, **kw):
        self.calls.append(kw)
        r = self.replies.pop(0) if len(self.replies) > 1 else self.replies[0]
        if isinstance(r, model_run.ModelReply):
            return r
        return model_run.ModelReply(ok=True, structured=r, cost_usd=self.cost, turns=3)


class NoModel:
    def run(self, **_kw):
        raise AssertionError("sin marca no se llama al modelo")


def foto(kb, world, model, now=FRI, **kw):
    return c.foto(kb, read=world.read, client=model, now=now, **kw)


# ── A, C: la foto completa ──────────────────────────────────────


def test_a_the_three_brokers_answer_and_nothing_else_runs(kb):
    w = World()
    out = foto(kb, w, NoModel())
    obs = json.loads((kb.base / "cartera" / "foto.json").read_text(encoding="utf-8"))
    assert obs["ultima_completa"]["fecha"] == obs["observacion"]["fecha"] == "2026-12-04"
    o = obs["observacion"]
    assert o["completa"] and o["cubre"] == ["tastytrade", "ibkr", "iol"] and o["falta"] == [] and o["total_usd"] == 10000.0
    assert o["mep"] == {"rate": 1659.4, "fecha": "2026-12-03"} and o["marcas"] == []
    spy = next(e for e in o["exposiciones"] if e["subyacente"] == "SPY")
    assert (spy["directo_usd"], spy["cedear_usd"], spy["opciones_delta_usd"], spy["pct"]) == (1800.0, 900.0, 300.0, 30.0)
    assert [e["subyacente"] for e in o["exposiciones"]] == ["SPY", "GLD"]            # SPY y las más grandes, sin repetir
    assert o["efectivo"][0]["sin_clasificar"] is True and o["riesgo_cobertura"]["riesgo_completo"] is False
    assert (kb.base / "cartera" / "fotos" / "2026-12-04.json").is_file()
    assert out["valores"]["completa"] == "si" and out["valores"]["fichas_nuevas"] == 0 and out["valores"]["costo_usd"] == 0
    assert out["avisos"] == [] and out["estado"] == "evaluado" and fichas.listar(kb) == []


def test_c_a_broker_ticked_off_does_not_exist_for_the_portfolio(kb):
    o = foto(kb, World(iol="excluded"), NoModel())
    saved = json.loads((kb.base / "cartera" / "foto.json").read_text(encoding="utf-8"))["observacion"]
    assert saved["completa"] and saved["cubre"] == ["tastytrade", "ibkr"] and "iol" not in json.dumps(saved["falta"])
    assert o["avisos"] == []


# ── B: un broker caído ──────────────────────────────────────────


def test_b_a_broker_down_keeps_the_last_complete_photo_and_gives_no_portfolio_percentage(kb):
    foto(kb, World(spy=30.0), NoModel(), now=FRI)
    w = World(spy=70.0, ibkr="error")
    out = foto(kb, w, NoModel(), now=MON)
    saved = json.loads((kb.base / "cartera" / "foto.json").read_text(encoding="utf-8"))
    o, last = saved["observacion"], saved["ultima_completa"]
    assert o["completa"] is False and o["cubre"] == ["tastytrade", "iol"] and o["falta"] == [
        {"broker": "ibkr", "motivo": "IBKR no respondió"}]
    assert all(e["pct"] is None for e in o["exposiciones"]) and o["marcas"] == []        # ni siquiera SPY 70 % marca
    assert last["fecha"] == "2026-12-04" and last["dias_habiles"] == 1 and last["exposiciones"][0]["pct"] == 30.0
    assert out["avisos"] == [{"id": "broker-ibkr-2026-12-07", "titulo": "IBKR no respondió; tu cartera completa más reciente es del 04/12"}]
    assert out["valores"]["completa"] == "no" and out["valores"]["cubre"] == "tastytrade, iol"
    assert (kb.base / "cartera" / "fotos" / "2026-12-07.json").is_file()


def test_b_a_complete_photo_older_than_5_business_days_gives_no_percentage(kb):
    foto(kb, World(spy=30.0), NoModel(), now=FRI)
    foto(kb, World(ibkr="error"), NoModel(), now=NEXT_WEEK)
    last = json.loads((kb.base / "cartera" / "foto.json").read_text(encoding="utf-8"))["ultima_completa"]
    assert last["fecha"] == "2026-12-04" and last["dias_habiles"] == 10 and "no sé cuánto pesa hoy" in last["nota"]
    assert all(e["pct"] is None for e in last["exposiciones"])


def test_b_without_any_complete_photo_there_is_none_to_fall_back_on(kb):
    out = foto(kb, World(ibkr="invalid"), NoModel())
    assert json.loads((kb.base / "cartera" / "foto.json").read_text(encoding="utf-8"))["ultima_completa"] is None
    assert out["avisos"][0]["titulo"] == "IBKR no respondió; todavía no hay una cartera completa guardada"


def test_a_failed_read_is_noted_and_never_cuts_the_photo(kb):
    w = World()
    w.fail = {"account.idle_cash", "account.portfolio_changes", "account.exposure"}
    out = foto(kb, w, NoModel())
    assert out["valores"]["completa"] == "si" and out["estado"] == "evaluado"
    assert {e["lectura"] for e in out["errores"]} >= {"account.idle_cash", "account.portfolio_changes", "account.exposure SPY"}
    w.fail = {"account.portfolio"}
    down = foto(kb, w, NoModel(), now=MON)
    assert down["estado"] == "sin evaluar" and down["falta"] == [{"broker": "todos", "motivo": "HTTP 404:"}]


# ── D, F, F2: la marca y la revisión ────────────────────────────


def test_d_spy_55_against_a_40_mandate_opens_a_ficha_the_model_turns_into_a_decision(kb):
    mandate_app.set_field(kb, "limites.subyacente_max_pct.default", "40", "no más de 40 % en una sola cosa")
    model = FakeModel(review())
    out = foto(kb, World(spy=55.0), model)
    (ficha,) = fichas.listar(kb)
    assert ficha.clave == "marca:ana:subyacente_max:SPY" and ficha.origen == "marca"
    assert ficha.estado == "requiere_decision" and ficha.decision == "¿Bajar SPY de 55 a 40 %?" and len(ficha.alternativas) == 1
    assert [(h.a, h.quien) for h in ficha.historial] == [("detectada", "codigo"), ("evaluada", "modelo"),
                                                         ("requiere_decision", "codigo")]
    assert ficha.disparo["dato"] == 55.0 and ficha.disparo["umbral"] == 40 and ficha.disparo["umbral_fuente"] == "mandato v1"
    assert ficha.mandato_version == 1 and ficha.costo_usd == 0.5 and ficha.error is None and ficha.publicada is False
    assert out["valores"]["marcas"] == 1 and out["valores"]["fichas_nuevas"] == 1 and out["valores"]["costo_usd"] == 0.5
    assert out["avisos"] == [{"id": f"ficha-{ficha.id}", "titulo": "Cartera: hay una decisión para mirar — ¿Bajar SPY de 55 a 40 %?"}]
    (call,) = model.calls
    assert call["allowed"] == [] and call["max_turns"] == 10 and call["timeout_s"] == 360        # sin herramientas
    assert call["schema"]["title"] == "CarteraReview"
    assert "Modo revisión" in call["prompt"] and "mandato v1" in call["prompt"] and "umbral_fuente" in call["prompt"]
    paquete = json.loads(next((kb.base / "cartera" / "corridas").glob("*/paquete.json")).read_text(encoding="utf-8"))
    assert paquete["mandato"]["version"] == 1 and paquete["umbrales"]["source"] == "mandato v1" and "foto" in paquete


def test_without_a_mandate_the_default_threshold_is_labelled_as_not_the_traders_limit(kb):
    foto(kb, World(spy=55.0), FakeModel(review()))
    (ficha,) = fichas.listar(kb)
    assert ficha.disparo["umbral"] == 40 and ficha.disparo["umbral_fuente"] == "por defecto, no es tu límite"
    assert "por defecto, no es tu límite" in ficha.disparo["texto"] and ficha.mandato_version is None


def test_per_ticker_cap_from_the_mandate_beats_the_general_one(kb):
    mandate_app.set_field(kb, "limites.subyacente_max_pct.por_subyacente.SPY", "60", "SPY hasta 60")
    foto(kb, World(spy=55.0), NoModel())
    assert fichas.listar(kb) == []


def test_f_a_mark_without_a_defendible_alternative_is_no_tocar_with_its_evidence(kb):
    foto(kb, World(spy=55.0), FakeModel(review("no_tocar")))
    (ficha,) = fichas.listar(kb)
    assert ficha.estado == "no_tocar" and "costo y liquidez" in ficha.motivo_no_tocar and ficha.vigilar
    assert fichas.abierta(kb, ficha.clave) is not None


def test_f2_options_without_delta_is_pendiente_dato_and_is_reevaluated_alone_when_the_delta_returns(kb):
    w = World(spy=55.0)
    w.missing = ("SPY   261218P00700000",)
    model = FakeModel(review("pendiente_dato"), review())
    foto(kb, w, model, now=FRI)
    (ficha,) = fichas.listar(kb)
    assert ficha.estado == "pendiente_dato" and ficha.falta and ficha.cobertura == {"completa": True, "sin_delta": 1, "falta": []}
    assert len(model.calls) == 1

    out = foto(kb, w, model, now=MON)                       # el delta sigue sin estar: no se vuelve a revisar
    assert len(model.calls) == 1 and out["valores"]["fichas_revisadas"] == 0

    w.missing = ()                                          # vuelve el delta
    out = foto(kb, w, model, now=TUE)
    again = fichas.cargar(kb, ficha.id)
    assert len(model.calls) == 2 and again.estado == "requiere_decision" and out["valores"]["fichas_revisadas"] == 1
    assert [h.a for h in again.historial] == ["detectada", "evaluada", "pendiente_dato", "evaluada", "requiere_decision"]
    assert again.historial[3].quien == "codigo" and "volvió el dato" in again.historial[3].por_que


def test_e_cash_25_percent_with_a_single_photo_has_no_idle_cash_mark(kb):
    w = World()
    w.idle = {"lines": [{"broker": "tastytrade", "currency": "USD", "amountUsd": 2500, "days": 0, "atLeast": True,
                         "unchangedSince": "2026-12-04"}]}
    foto(kb, w, NoModel())
    saved = json.loads((kb.base / "cartera" / "foto.json").read_text(encoding="utf-8"))["observacion"]
    assert saved["quieto"] == [{"broker": "tastytrade", "moneda": "USD", "monto_usd": 2500, "dias": 0, "al_menos": True,
                                "desde": "2026-12-04"}] and saved["marcas"] == []


def test_idle_cash_with_history_over_the_threshold_is_a_mark(kb):
    w = World()
    w.idle = {"lines": [{"broker": "tastytrade", "currency": "USD", "amountUsd": 2500, "days": 12, "atLeast": False,
                         "unchangedSince": "2026-11-20"}]}
    foto(kb, w, FakeModel(review("no_tocar")))
    (ficha,) = fichas.listar(kb)
    assert ficha.clave == "marca:ana:efectivo_quieto:efectivo" and ficha.disparo["dato"] == 25.0


def test_new_and_closed_positions_over_5_percent_are_marks_even_with_a_broker_down(kb):
    w = World(ibkr="error")
    w.changes["changes"] = [
        {"broker": "tastytrade", "symbol": "NVDA", "kind": "alta", "difference": 3, "amountUsd": 900},
        {"broker": "iol", "symbol": "GLD", "kind": "baja", "difference": -1, "amountUsd": -100},       # 1 %: no marca
        {"broker": "iol", "symbol": "YPFD", "kind": "cambio", "difference": 5, "amountUsd": 2000}]       # cambio: no marca
    out = foto(kb, w, FakeModel(review("no_tocar")))
    assert [m["clave"] for m in out["marcas"]] == ["marca:ana:posicion_nueva:NVDA@tastytrade"]
    assert "de lo cubierto" in out["marcas"][0]["texto"]


def test_exposure_change_of_5_points_against_the_last_ficha_is_a_mark(kb):
    foto(kb, World(spy=45.0), FakeModel(review("no_tocar")), now=FRI)                  # marca subyacente_max a 45
    foto(kb, World(spy=36.0), FakeModel(review("no_tocar")), now=MON)                  # ya no pasa el tope: 9 pts menos
    claves = sorted(f.clave for f in fichas.listar(kb))
    assert claves == ["marca:ana:cambio_exposicion:SPY", "marca:ana:subyacente_max:SPY"]
    cambio = next(f for f in fichas.listar(kb) if f.disparo["tipo"] == "cambio_exposicion")
    assert cambio.disparo["antes"] == 45.0 and cambio.disparo["dato"] == 36.0


# ── G, 4: el replay no duplica ──────────────────────────────────


def test_g_the_same_mark_the_next_day_creates_no_second_ficha_nor_notice(kb):
    model = FakeModel(review())
    first = foto(kb, World(spy=55.0), model, now=FRI)
    again = foto(kb, World(spy=55.0), model, now=MON)
    replay = foto(kb, World(spy=55.0), model, now=MON)
    assert len(fichas.listar(kb)) == 1 and len(model.calls) == 1
    assert len(first["avisos"]) == 1 and again["avisos"] == [] == replay["avisos"]
    assert again["valores"]["marcas"] == 1 and again["valores"]["fichas_nuevas"] == 0 and again["valores"]["costo_usd"] == 0


def test_a_mark_that_moves_5_points_or_leaves_and_returns_opens_a_new_ficha(kb):
    model = FakeModel(review("no_tocar"))
    foto(kb, World(spy=55.0), model, now=FRI)
    foto(kb, World(spy=61.0), model, now=MON)                           # se movió 6 pts desde la ficha
    assert len(fichas.listar(kb)) == 2
    foto(kb, World(spy=62.0), model, now=TUE)                           # 1 pt: sigue la misma
    assert len(fichas.listar(kb)) == 2
    foto(kb, World(spy=30.0), model, now=TUE + timedelta(days=1))       # la marca se fue (y la de cambio de exposición abre otra)
    n = len(fichas.listar(kb))
    foto(kb, World(spy=63.0), model, now=TUE + timedelta(days=2))       # y volvió
    assert len(fichas.listar(kb)) > n


def test_a_failed_review_leaves_the_ficha_detected_with_the_error_visible_and_retries_next_run(kb):
    broken = [model_run.ModelReply(ok=False, error="time cap reached (6 min)", cost_usd=0.2),
              model_run.ModelReply(ok=True, structured={"estado": "no_tocar"}, cost_usd=0.1),          # sin motivo: inválido
              model_run.ModelReply(ok=True, structured=review(decision="Comprá ya"), cost_usd=0.1)]
    model = FakeModel(*broken)
    foto(kb, World(spy=55.0), model, now=FRI)
    (ficha,) = fichas.listar(kb)
    assert ficha.estado == "detectada" and "time cap" in ficha.error and ficha.costo_usd == 0.2
    out = foto(kb, World(spy=55.0), model, now=MON)                                                   # la reintenta
    ficha = fichas.cargar(kb, ficha.id)
    assert ficha.estado == "detectada" and "motivo_no_tocar" in ficha.error and out["valores"]["fichas_sin_revisar"] == 0
    assert ficha.intentos == 2
    foto(kb, World(spy=55.0), model, now=TUE)                                                         # con 2 fallos no se reintenta sola
    assert len(model.calls) == 2 and fichas.cargar(kb, ficha.id).intentos == 2
    c.revisar_ficha(kb, ficha.id, client=model, now=TUE)                                              # a mano sí
    ficha = fichas.cargar(kb, ficha.id)
    assert ficha.estado == "detectada" and "orden" in ficha.error and ficha.costo_usd == pytest.approx(0.4)
    assert ficha.intentos == 3


def test_dry_model_leaves_the_ficha_detected_with_a_reason(kb):
    foto(kb, World(spy=55.0), c.DryClient())
    (ficha,) = fichas.listar(kb)
    assert ficha.estado == "detectada" and ficha.error == "sin modelo en prueba"


# ── F3, opt-in ──────────────────────────────────────────────────


def test_f3_activating_creates_one_script_agent_and_runs_the_initial_diagnosis_without_marks(kb):
    sch, model = FakeScheduler(), FakeModel(review("no_tocar"))
    out = c.activar(kb, sch, read=World(spy=30.0).read, client=model, now=FRI)
    task = t.load(kb, "cartera")
    assert out["agente"] == "creado" and task.script.ref == "cartera/foto.py" and task.kind == "skill_script"
    assert task.schedule.frequency == "weekdays" and task.schedule.time == "17:30" and task.schedule.timezone == "America/New_York"
    assert task.script.timeout_s == 600 and task.runs_on == t.platform_side() and task.model is None
    (ficha,) = fichas.listar(kb)
    assert ficha.origen == "diagnostico" and ficha.clave == "diag:ana:cartera" and ficha.disparo == "diagnóstico inicial"
    assert ficha.estado == "no_tocar" and len(model.calls) == 1 and out["foto"]["valores"]["marcas"] == 0

    again = c.activar(kb, sch, read=World(spy=30.0).read, client=model, now=MON)             # idempotente
    assert again["agente"] == "ya activo" and len(sch.tasks) == 1 and len(fichas.listar(kb)) == 1 and len(model.calls) == 1


def test_activating_on_the_vps_and_deactivating_pauses_without_deleting_fichas(kb):
    sch = FakeScheduler()
    c.activar(kb, sch, read=World().read, client=c.DryClient(), vps=True, now=FRI)
    assert t.load(kb, "cartera").runs_on == "vps"
    assert c.desactivar(kb, sch) == {"agente": "paused"} and t.load(kb, "cartera").status == "paused"
    assert len(fichas.listar(kb)) == 1
    assert c.activar(kb, sch, read=World().read, client=c.DryClient(), vps=True, now=MON)["agente"] == "reanudado"


def test_nothing_is_created_without_activating(kb):
    foto_only = World()
    foto(kb, foto_only, NoModel())
    assert not (kb.base / "tasks").exists() and fichas.listar(kb) == []


# ── 4b, publicar ────────────────────────────────────────────────


def test_4b_a_crash_between_saving_and_publishing_leaves_one_ficha_published_after_the_retry(kb, galecore):
    fake, client = galecore
    sch = FakeScheduler()
    c.activar(kb, sch, read=World(spy=55.0).read, client=FakeModel(review()), now=FRI)
    (ficha,) = [f for f in fichas.listar(kb) if f.origen == "marca"]
    assert ficha.publicada is False                                               # guardada, no entregada
    later = FRI + timedelta(hours=1)

    real_put = client.put
    client.put = lambda *a, **k: (_ for _ in ()).throw(SpaceError("el espacio se cayó"))
    with pytest.raises(SpaceError):
        space.publish_agents(client, kb, sch, now=later, side=t.platform_side())
    assert all(f.publicada is False for f in fichas.listar(kb)) and fake.rows.get(("agent", "cartera")) is None

    client.put = real_put
    space.publish_agents(client, kb, sch, now=later, side=t.platform_side())
    space.publish_agents(client, kb, sch, now=later, side=t.platform_side())      # y otra vez: upsert, no inserta otra
    pieces = [r for (kind, key), r in fake.rows.items() if kind == "agent" and key == "cartera"]
    assert len(pieces) == 1 and pieces[0]["version"] == 1
    content = json.loads(pieces[0]["content"])
    assert {f["id"] for f in content["fichas"]} == {f.id for f in fichas.listar(kb)}
    shown = next(f for f in content["fichas"] if f["id"] == ficha.id)
    assert set(shown) == set(fichas.PUBLICAR_CAMPOS) and shown["estado"] == "requiere_decision"
    assert shown["alternativas"][0]["titulo"] == "Bajar SPY a 40 %" and shown["disparo"]["tipo"] == "subyacente_max"
    assert all(f.publicada for f in fichas.listar(kb))


def test_a_ficha_stays_unpublished_when_the_space_defers_the_piece(kb, galecore):
    _, client = galecore
    sch = FakeScheduler()
    c.activar(kb, sch, read=World(spy=55.0).read, client=FakeModel(review()), now=FRI)
    space.publish_agents(client, kb, sch, now=FRI, side=t.platform_side())
    decided = fichas.decidir(kb, next(f.id for f in fichas.listar(kb) if f.origen == "marca"), "no_tocar", "no toco", FRI)
    assert decided.publicada is False
    real = space.sync
    space.sync = lambda *a, **k: {"created": [], "updated": [], "unchanged": [], "deferred": ["agent/cartera"]}
    try:
        space.publish_agents(client, kb, sch, now=FRI, side=t.platform_side())
    finally:
        space.sync = real
    assert fichas.cargar(kb, decided.id).publicada is False
    space.publish_agents(client, kb, sch, now=FRI, side=t.platform_side())
    assert fichas.cargar(kb, decided.id).publicada is True


def test_agent_state_only_adds_fichas_for_an_agent_that_has_them(kb):
    sch = FakeScheduler()
    c.activar(kb, sch, read=World().read, client=c.DryClient(), now=FRI)
    t.create(kb=kb, scheduler=sch, task_id="otro", strategy=None, objective="otro", expected_result="x", sources=["s"],
             schedule=c.SCHEDULE, prompt="p", script=c.SCRIPT, now=FRI)
    assert [f["estado"] for f in space.agent_state(kb, "cartera", FRI)["fichas"]] == ["detectada"]
    assert "fichas" not in space.agent_state(kb, "otro", FRI)


# ── revisión de la pieza: reapertura, tope de costo y tiempo, lo decidido ──


def _decidir(kb, ficha, choice="no_tocar"):
    return fichas.decidir(kb, ficha.id, choice, "lo veo así", MON)


@pytest.mark.parametrize("choice", ["no_tocar", "no_por_ahora"])
def test_a_decided_ficha_does_not_reopen_with_the_same_mark(kb, choice):
    model = FakeModel(review())
    foto(kb, World(spy=55.0), model, now=FRI)
    (ficha,) = fichas.listar(kb)
    decidida = _decidir(kb, ficha, choice)
    assert decidida.estado in ("en_seguimiento", "descartada") and decidida.decidida["choice"] == choice
    out = foto(kb, World(spy=56.0), model, now=TUE)
    assert len(fichas.listar(kb)) == 1 and out["valores"]["fichas_nuevas"] == 0 and len(model.calls) == 1


def test_a_decided_ficha_reopens_when_the_mark_leaves_and_returns_or_moves_5_points(kb):
    model = FakeModel(review("no_tocar"))
    foto(kb, World(spy=55.0), model, now=FRI)
    (ficha,) = fichas.listar(kb)
    fichas.guardar(kb, ficha.model_copy(update={"estado": "en_seguimiento"}))
    foto(kb, World(spy=61.0), model, now=MON)                           # +6 pts contra la ficha cerrada
    assert len([f for f in fichas.listar(kb) if f.clave == ficha.clave]) == 2
    foto(kb, World(spy=30.0), model, now=TUE)                           # la marca se fue
    n = len(fichas.listar(kb))
    foto(kb, World(spy=62.0), model, now=TUE + timedelta(days=1))       # y volvió: ficha nueva
    assert len(fichas.listar(kb)) > n


def test_reopening_by_movement_discards_the_still_open_one_as_replaced(kb):
    model = FakeModel(review("no_tocar"))
    foto(kb, World(spy=55.0), model, now=FRI)
    foto(kb, World(spy=61.0), model, now=MON)
    viejas = [f for f in fichas.listar(kb) if f.estado == "descartada"]
    abiertas = [f for f in fichas.listar(kb) if f.estado != "descartada"]
    (vieja,), (nueva,) = viejas, abiertas
    assert vieja.historial[-1].quien == "codigo" and vieja.historial[-1].por_que == f"reemplazada por {nueva.id}"
    assert len([f for f in fichas.listar(kb) if f.estado not in fichas.CERRADAS]) == 1


def test_a_run_makes_at_most_3_model_reviews(kb):
    w = World()
    w.changes["changes"] = [{"broker": "tastytrade", "symbol": s, "kind": "alta", "difference": 3, "amountUsd": 900}
                            for s in ("AAA", "BBB", "CCC", "DDD", "EEE")]
    model = FakeModel(review("no_tocar"))
    out = foto(kb, w, model)
    assert len(model.calls) == 3 and out["valores"]["fichas_revisadas"] == 3 and out["valores"]["fichas_sin_revisar"] == 2


def test_a_review_only_starts_if_it_fits_in_the_script_time(kb):
    ticks = iter([0.0, 300.0, 300.0, 300.0])                 # 300 s + 360 s de la revisión no entran en los 600 s
    model = FakeModel(review("no_tocar"))
    out = foto(kb, World(spy=55.0), model, clock=lambda: next(ticks))
    assert model.calls == [] and out["valores"]["fichas_revisadas"] == 0 and out["valores"]["fichas_sin_revisar"] == 1


def test_the_decision_is_published_and_a_numeric_choice_must_be_plain_digits(kb):
    foto(kb, World(spy=55.0), FakeModel(review()), now=FRI)
    (ficha,) = fichas.listar(kb)
    with pytest.raises(fichas.FichaError):
        fichas.decidir(kb, ficha.id, "１", "x", MON)
    with pytest.raises(fichas.FichaError):
        fichas.decidir(kb, ficha.id, "0", "x", MON)
    _decidir(kb, ficha, "1")
    (pub,) = fichas.para_publicar(kb, c.AGENTE, MON)
    assert pub["decidida"]["choice"] == "1" and pub["decidida"]["texto"] == "lo veo así" and "at" in pub["decidida"]


def test_recommendation_is_also_caught_in_the_other_review_fields(kb):
    foto(kb, World(spy=55.0), FakeModel(review(vigilar="Comprá ya")), now=FRI)
    (ficha,) = fichas.listar(kb)
    assert ficha.estado == "detectada" and "orden" in ficha.error
