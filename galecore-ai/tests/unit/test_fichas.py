"""La ficha con estado (WS-0118, contrato.md §2): transiciones, guardado atómico, decidir y publicar sólo lo confirmado."""

# ruff: noqa: F811
from __future__ import annotations

import json
from datetime import UTC, datetime, timedelta

import pytest
from pydantic import ValidationError

from galecore_ai.application import fichas as f
from galecore_ai.contracts.ficha import Alternativa, CarteraReview
from tests.unit.test_knowledge import kb  # noqa: F401  (kb is a fixture)

T0 = datetime(2026, 12, 5, 21, 0, tzinfo=UTC)
ALT = Alternativa(titulo="Bajar SPY de 55 a 40 %", cambia="exposición −15 pts", hay_que_creer="que SPY ya no sube",
                  invalida="un dato nuevo de GaleCore")


def nueva(kb, clave="marca:ana:subyacente_max:SPY", **kw):
    return f.crear(kb, agente="cartera", origen="marca", clave=clave, disparo={"tipo": "subyacente_max", "dato": 55.0,
                                                                              "texto": "SPY pesa 55 %"}, now=T0, **kw)


def evaluada(ficha, estado="requiere_decision"):
    ficha = f.mover(ficha, "evaluada", "modelo", "revisión", T0)
    return f.mover(ficha, estado, "codigo", "propuesta", T0).model_copy(update={"alternativas": [ALT], "decision": "¿Bajar SPY?"})


def test_a_new_ficha_is_detected_with_its_history_and_saved(kb):
    ficha = nueva(kb)
    assert ficha.estado == "detectada" and ficha.publicada is False and ficha.id.startswith("20261205-")
    assert [(c.de, c.a, c.quien) for c in ficha.historial] == [(None, "detectada", "codigo")]
    assert f.cargar(kb, ficha.id) == ficha
    assert not list((kb.base / "fichas").glob("*.tmp"))
    assert nueva(kb).id != ficha.id                      # la misma clave el mismo día no pisa a la otra


def test_only_the_contract_transitions_are_valid(kb):
    ficha = nueva(kb)
    for bad in ("requiere_decision", "no_tocar", "en_seguimiento", "descartada", "pendiente_dato"):
        with pytest.raises(f.FichaError, match="no se pasa a"):
            f.mover(ficha, bad, "modelo", "x")
    ev = f.mover(ficha, "evaluada", "modelo", "x", T0)
    assert f.mover(ev, "pendiente_dato", "codigo", "x").estado == "pendiente_dato"
    back = f.mover(f.mover(ev, "pendiente_dato", "codigo", "x"), "evaluada", "codigo", "volvió el dato")
    assert [c.a for c in back.historial] == ["detectada", "evaluada", "pendiente_dato", "evaluada"]
    for closed in ("no_tocar", "en_seguimiento", "descartada"):
        assert f.TRANSICIONES[closed] == set()


def test_the_review_contract_needs_evidence_for_no_tocar_and_a_gap_for_pendiente():
    with pytest.raises(ValidationError, match="motivo_no_tocar"):
        CarteraReview(estado="no_tocar", sabe=["x"])
    with pytest.raises(ValidationError, match="falta"):
        CarteraReview(estado="pendiente_dato")
    with pytest.raises(ValidationError):
        CarteraReview(estado="requiere_decision", alternativas=[ALT, ALT, ALT])
    assert CarteraReview(estado="no_tocar", motivo_no_tocar="ninguna alternativa mejora lo actual").estado == "no_tocar"


def test_an_open_ficha_is_found_by_its_key_until_the_trader_closes_it(kb):
    ficha = nueva(kb)
    assert f.abierta(kb, ficha.clave).id == ficha.id
    assert f.abierta(kb, "marca:ana:subyacente_max:QQQ") is None
    f.guardar(kb, evaluada(ficha, "no_tocar"))
    assert f.abierta(kb, ficha.clave) is not None        # «no tocar» sigue abierta
    f.guardar(kb, f.mover(evaluada(ficha), "descartada", "trader", "no"))
    assert f.abierta(kb, ficha.clave) is None


def test_decide_moves_to_seguimiento_or_discards_and_keeps_the_words(kb):
    ficha = evaluada(nueva(kb))
    f.guardar(kb, ficha)
    out = f.decidir(kb, ficha.id, "1", "dale, bajala", T0)
    assert out.estado == "en_seguimiento" and out.historial[-1].quien == "trader"
    assert "Bajar SPY" in out.historial[-1].por_que and "dale, bajala" in out.historial[-1].por_que
    assert f.cargar(kb, ficha.id).estado == "en_seguimiento" and out.publicada is False
    with pytest.raises(f.FichaError, match="sólo se decide"):
        f.decidir(kb, ficha.id, "1", "otra vez")

    otra = evaluada(nueva(kb, clave="marca:ana:efectivo_quieto:efectivo"))
    f.guardar(kb, otra)
    assert f.decidir(kb, otra.id, "no_tocar", "mejor no tocar", T0).estado == "en_seguimiento"
    tercera = evaluada(nueva(kb, clave="marca:ana:cambio_exposicion:QQQ"))
    f.guardar(kb, tercera)
    assert f.decidir(kb, tercera.id, "no_por_ahora", "ahora no", T0).estado == "descartada"


def test_decide_refuses_a_wrong_choice_or_no_words(kb):
    ficha = evaluada(nueva(kb))
    f.guardar(kb, ficha)
    for choice in ("0", "2", "x"):
        with pytest.raises(f.FichaError, match="--choice"):
            f.decidir(kb, ficha.id, choice, "sí")
    with pytest.raises(f.FichaError, match="--text"):
        f.decidir(kb, ficha.id, "1", " ")
    assert f.cargar(kb, ficha.id).estado == "requiere_decision"


def test_publication_lists_open_and_recently_closed_and_confirms_only_what_was_published(kb):
    abierta = nueva(kb)
    cerrada_hoy = f.mover(evaluada(nueva(kb, clave="marca:ana:a:1")), "descartada", "trader", "no", T0)
    cerrada_vieja = f.mover(evaluada(nueva(kb, clave="marca:ana:a:2")), "descartada", "trader", "no", T0 - timedelta(days=9))
    for x in (cerrada_hoy, cerrada_vieja.model_copy(update={"publicada": True})):
        f.guardar(kb, x)
    ajena = f.crear(kb, agente="otro", origen="marca", clave="marca:ana:z:1", disparo="x", now=T0)
    pub = f.para_publicar(kb, "cartera", T0 + timedelta(hours=1))
    assert {p["id"] for p in pub} == {abierta.id, cerrada_hoy.id} and ajena.id not in {p["id"] for p in pub}
    assert set(pub[0]) == set(f.PUBLICAR_CAMPOS)         # sólo lo que el front necesita; sin historial ni clave
    # una publicada=false cerrada hace tiempo se sigue ofreciendo hasta que el espacio la confirme
    sin_publicar = cerrada_vieja.model_copy(update={"publicada": False})
    f.guardar(kb, sin_publicar)
    assert sin_publicar.id in {p["id"] for p in f.para_publicar(kb, "cartera", T0 + timedelta(hours=1))}

    assert f.marcar_publicadas(kb, [p for p in pub if p["id"] == abierta.id]) == [abierta.id]
    assert f.cargar(kb, abierta.id).publicada is True and f.cargar(kb, cerrada_hoy.id).publicada is False
    f.guardar(kb, f.con_cambios(f.cargar(kb, abierta.id), T0 + timedelta(hours=2), error="x"))   # cambió después de armar la pieza
    assert f.marcar_publicadas(kb, [p for p in pub if p["id"] == abierta.id]) == []
    assert f.cargar(kb, abierta.id).publicada is False


def test_a_damaged_file_does_not_stop_the_listing(kb):
    ok = nueva(kb)
    (kb.base / "fichas" / "roto.json").write_text("{no es json", encoding="utf-8")
    assert [x.id for x in f.listar(kb)] == [ok.id]
    with pytest.raises(f.FichaError):
        f.cargar(kb, "roto")
    json.loads((kb.base / "fichas" / f"{ok.id}.json").read_text(encoding="utf-8"))
