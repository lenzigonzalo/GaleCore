"""WS-0073 AC-4: check_propuesta.py (strategy-design) con cadena y cotizaciones inyectadas, sin red."""
import importlib.util
from datetime import UTC, datetime, timedelta
from pathlib import Path

import pytest

SCRIPT = Path(__file__).resolve().parents[2] / "config" / "skills" / "strategy-design" / "scripts" / "check_propuesta.py"
spec = importlib.util.spec_from_file_location("check_propuesta", SCRIPT)
cp = importlib.util.module_from_spec(spec)
spec.loader.exec_module(cp)


def quote(bid, ask, at):
    ms = int(datetime.fromisoformat(at).timestamp() * 1000)
    return {"bidPrice": bid, "askPrice": ask, "bidTime": 0, "askTime": 0, "greeksTime": ms, "greeksPrice": (bid + ask) / 2, "receivedAt": ms, "retrieved_at": at}   # así llega una opción


CHAIN = {"sharesPerContract": 100, "expirations": [{"expirationDate": "2026-11-20", "strikes": [
    {"strikePrice": "700.0", "putStreamerSymbol": ".SPY261120P700", "callStreamerSymbol": ".SPY261120C700"},
    {"strikePrice": "695.0", "putStreamerSymbol": ".SPY261120P695", "callStreamerSymbol": ".SPY261120C695"}]}]}
QUOTES = {".SPY261120P700": quote(1.86, 1.91, "2026-11-02T15:00:00+00:00"),
          ".SPY261120P695": quote(1.60, 1.65, "2026-11-02T15:00:02+00:00")}
MONDAY_OPEN = datetime(2026, 11, 2, 15, 0, tzinfo=UTC)   # 10:00 Nueva York


def spread(price=0.21, risk=479, short=700, fill="natural"):
    return {"underlying": "SPY", "structures": [{"id": "A", "kind": "credit", "price": price, "fill": fill,
            "max_risk_usd": risk, "legs": [
                {"expiration": "2026-11-20", "strike": short, "right": "put", "side": "sell", "qty": 1},
                {"expiration": "2026-11-20", "strike": 695, "right": "put", "side": "buy", "qty": 1}]}]}


def check(payload, quotes=QUOTES):
    return cp.run(payload, CHAIN, quotes.get, MONDAY_OPEN)


def test_put_spread_correcto_es_ok():
    out = check(spread())
    assert out["ok"] and not out["faltantes"]
    assert not out["operable_ahora"] and cp.run(spread(), CHAIN, QUOTES.get, MONDAY_OPEN, live=True)["operable_ahora"]   # sólo en vivo
    assert out["mercado_abierto"] and out["hora_consulta_ny"] == "2026-11-02 10:00:00"
    assert out["estructuras"][0]["separacion_patas_s"] == 2.0


def test_credito_alterado_falla_en_credito_y_riesgo_con_los_corregidos():
    s = check(spread(price=0.50, risk=450))["estructuras"][0]
    assert not s["ok"]
    assert s["corregidos"] == {"credit": 0.21, "riesgo": 479.0}


def test_un_credito_entre_natural_y_medio_es_valido():
    assert check(spread(price=0.24, risk=476))["ok"]


def test_pata_sin_cotizacion_sale_con_el_motivo():
    out = check(spread(), {".SPY261120P700": QUOTES[".SPY261120P700"]})
    assert not out["ok"] and "sin cotización" in out["faltantes"][0]["motivo"]


def test_cotizacion_cruzada_es_sin_propuesta():
    crossed = {**QUOTES, ".SPY261120P700": quote(2.0, 1.9, "2026-11-02T15:00:00+00:00")}
    out = check(spread(), crossed)
    assert not out["ok"] and "cruzada" in out["faltantes"][0]["motivo"]


def test_strike_inexistente():
    out = check(spread(short=701))
    assert not out["ok"] and "strike 701 inexistente" in out["faltantes"][0]["motivo"]


def test_mercado_cerrado_el_domingo():
    friday = {k: quote(q["bidPrice"], q["askPrice"], "2026-10-30T19:59:00+00:00") for k, q in QUOTES.items()}
    sunday = datetime(2026, 11, 1, 15, 0, tzinfo=UTC)
    seen = {k: {**q, "retrieved_at": sunday.isoformat(), "receivedAt": int(sunday.timestamp() * 1000)} for k, q in friday.items()}
    out = cp.run(spread(), CHAIN, seen.get, sunday)
    assert out["ok"] and not out["mercado_abierto"] and not out["operable_ahora"]


def test_patas_invertidas_marcan_el_tipo_y_no_inventan_un_credito():
    payload = spread(price=0.30, risk=470)
    legs = payload["structures"][0]["legs"]
    legs[0]["side"], legs[1]["side"] = "buy", "sell"   # comprado el 700 y vendido el 695: es un débito
    s = check(payload)["estructuras"][0]
    assert not s["ok"] and s["corregidos"]["tipo"] == "debit" and "credit" not in s["corregidos"]
    assert s["corregidos"]["debit"] == 0.31   # compra el 700 al ask 1,91 y vende el 695 al bid 1,60
    assert s["corregidos"]["riesgo"] < 100   # un débito arriesga lo que paga, no el ancho


def test_cantidades_distintas_no_se_confirman():
    payload = spread()
    payload["structures"][0]["legs"][1]["qty"] = 2   # 1 vendido contra 2 comprados: el crédito declarado no se puede confirmar
    out = check(payload)
    assert not out["ok"] and "cantidades distintas" in out["faltantes"][0]["motivo"]


# ── BF-0037: el riesgo se verifica en cualquier estructura de un vencimiento, y lo no verificable nunca da ok ──

NEAR, FAR = "2027-01-15", "2027-01-29"
MARKS = {("put", 690): 3.00, ("put", 710): 6.50, ("call", 750): 4.20, ("call", 770): 1.10, ("put", 730): 12.00, ("call", 730): 13.00}
CHAIN4 = {"sharesPerContract": 100, "expirations": [{"expirationDate": e, "strikes": [
    {"strikePrice": str(k), "putStreamerSymbol": f"{e}P{k}", "callStreamerSymbol": f"{e}C{k}"}
    for k in (690, 710, 730, 750, 770)]} for e in (NEAR, FAR)]}
QUOTES4 = {f"{e}{right[0].upper()}{k}": quote(m - 0.05, m + 0.05, "2026-12-28T15:00:00+00:00")
           for e in (NEAR, FAR) for (right, k), m in MARKS.items()}


def structure(legs, kind, price, risk, qty=1):
    return {"underlying": "SPY", "structures": [{"id": "A", "kind": kind, "price": price, "fill": "mid", "max_risk_usd": risk,
            "legs": [{"side": s, "right": r, "strike": k, "expiration": e, "qty": qty} for s, r, k, e in legs]}]}


def check4(payload):
    return cp.run(payload, CHAIN4, QUOTES4.get, datetime(2026, 12, 28, 15, 0, tzinfo=UTC))


def condor(outer, inner, exp=NEAR):
    return [(inner, "put", 710, exp), (outer, "put", 690, exp), (inner, "call", 750, exp), (outer, "call", 770, exp)]


# medio: 6,50 − 3,00 + 4,20 − 1,10 = 6,60 por spread, alas de 20
@pytest.mark.parametrize("legs, kind, price, risk, qty", [
    ([("buy", "put", 710, NEAR), ("sell", "put", 690, NEAR)], "debit", 3.50, 350, 1),
    ([("sell", "put", 710, NEAR), ("buy", "put", 690, NEAR)], "credit", 3.50, 1650, 1),
    ([("sell", "call", 750, NEAR), ("buy", "call", 770, NEAR)], "credit", 3.10, 1690, 1),
    (condor("sell", "buy"), "debit", 6.60, 660, 1),        # iron condor comprado: arriesga lo que paga
    (condor("buy", "sell"), "credit", 6.60, 1340, 1),      # vendido: un ala menos el crédito, no las dos
    (condor("buy", "sell"), "credit", 6.60, 2680, 2),
    ([("buy", "put", 730, NEAR), ("buy", "call", 730, NEAR)], "debit", 25.00, 2500, 1),
])
def test_riesgo_de_dos_y_cuatro_patas_se_calcula_y_se_exige(legs, kind, price, risk, qty):
    assert check4(structure(legs, kind, price, risk, qty))["ok"]
    wrong = check4(structure(legs, kind, price, risk - 100, qty))
    assert not wrong["ok"] and wrong["estructuras"][0]["corregidos"]["riesgo"] == risk


@pytest.mark.parametrize("legs, kind, price, why", [
    ([("sell", "call", 750, NEAR)], "credit", 4.20, "sin tope"),
    ([("sell", "put", 730, NEAR), ("sell", "call", 730, NEAR)], "credit", 25.00, "sin tope"),
    ([("sell", "put", 710, NEAR), ("buy", "put", 690, FAR)], "credit", 3.50, "distinto vencimiento"),
    (condor("buy", "sell")[:2] + condor("buy", "sell", FAR)[2:], "credit", 6.60, "distinto vencimiento"),
])
def test_un_riesgo_no_verificable_nunca_da_ok(legs, kind, price, why):
    out = check4(structure(legs, kind, price, 500))
    s = out["estructuras"][0]
    assert not out["ok"] and not s["ok"]
    assert why in out["faltantes"][0]["motivo"]
    assert s["filas"][-1]["campo"] == "riesgo máximo" and s["filas"][-1]["galecore"] is None


@pytest.mark.parametrize("risk", [None, float("nan"), "660", -660])
def test_un_riesgo_sin_declarar_no_da_ok_y_se_informa_el_calculado(risk):
    out = check4(structure(condor("sell", "buy"), "debit", 6.60, risk))
    assert not out["ok"] and out["estructuras"][0]["corregidos"]["riesgo"] == 660


@pytest.mark.parametrize("change", [{"side": "short"}, {"right": "stock"}, {"qty": 0}, {"qty": -1}, {"qty": 1.5}, {"qty": None},
                                    {"strike": None}, {"strike": "710"}, {"expiration": None}])
def test_una_pata_no_soportada_no_se_interpreta(change):
    payload = structure(condor("sell", "buy"), "debit", 6.60, 660)
    payload["structures"][0]["legs"][0].update(change)
    out = check4(payload)
    assert not out["ok"] and out["faltantes"]


def test_sin_estructuras_o_sin_patas_no_hay_ok():
    assert not check4({"underlying": "SPY", "structures": []})["ok"]
    assert not check4(structure([], "debit", 1.0, 100))["ok"]


@pytest.mark.parametrize("field", ["qty", "strike", "expiration", "side", "right"])
def test_una_pata_incompleta_se_rechaza_con_motivo_y_no_corta_el_chequeo(field):
    payload = structure(condor("buy", "sell"), "credit", 6.60, 1340)
    del payload["structures"][0]["legs"][1][field]   # la pata que cubre
    out = check4(payload)
    assert not out["ok"] and out["faltantes"]


@pytest.mark.parametrize("kind, risk", [("credit", 510), ("debit", 490)])
def test_un_precio_negativo_no_se_aprueba(kind, risk):
    # el intervalo ejecutable cruza cero: un crédito de −0,10 es un débito mal declarado
    wide = {".SPY261120P700": quote(1.86, 2.06, "2026-11-02T15:00:00+00:00"),
            ".SPY261120P695": quote(1.60, 2.06, "2026-11-02T15:00:00+00:00")}
    payload = spread(price=-0.10, risk=risk, fill="mid")
    payload["structures"][0]["kind"] = kind
    out = check(payload, wide)
    assert not out["ok"] and "precio declarado" in out["faltantes"][0]["motivo"]


@pytest.mark.parametrize("change", [{"price": None}, {"kind": None}, {"legs": None}, {"legs": [None]}, {"legs": "put"}])
def test_una_estructura_incompleta_se_rechaza(change):
    payload = structure(condor("buy", "sell"), "credit", 6.60, 1340)
    payload["structures"][0].update(change)
    assert not check4(payload)["ok"]


def test_un_contrato_ajustado_usa_sus_acciones_y_no_100():
    payload = structure(condor("buy", "sell"), "credit", 6.60, 1340)
    out = cp.run(payload, {**CHAIN4, "sharesPerContract": 10}, QUOTES4.get, datetime(2026, 12, 28, 15, 0, tzinfo=UTC))
    assert not out["ok"] and out["estructuras"][0]["corregidos"]["riesgo"] == 134


@pytest.mark.parametrize("shares", [None, 0, "100"])
def test_sin_las_acciones_por_contrato_el_riesgo_no_se_verifica(shares):
    out = cp.run(structure(condor("buy", "sell"), "credit", 6.60, 1340), {**CHAIN4, "sharesPerContract": shares}, QUOTES4.get, datetime(2026, 12, 28, 15, 0, tzinfo=UTC))
    assert not out["ok"] and "acciones" in out["faltantes"][0]["motivo"]


def test_un_riesgo_negativo_no_pasa_por_la_tolerancia():
    at = "2026-11-02T15:00:00+00:00"
    s = check(spread(price=4.994, risk=-0.4), {".SPY261120P700": quote(4.995, 4.995, at), ".SPY261120P695": quote(0.001, 0.001, at)})["estructuras"][0]
    assert not s["ok"] and s["filas"][-1] == {"campo": "riesgo máximo (USD)", "declarado": -0.4, "galecore": 0.6, "estado": "difiere"}


def test_una_estructura_sin_id_o_ilegible_se_rechaza_sin_cortar_las_demas():
    payload = structure(condor("buy", "sell"), "credit", 6.60, 1340)
    good = payload["structures"][0]
    out = check4({**payload, "structures": [{k: v for k, v in good.items() if k != "id"}, None, good]})
    assert not out["ok"] and [s["ok"] for s in out["estructuras"]] == [False, False, True]
    assert all("sin id" in f["motivo"] for f in out["faltantes"])


@pytest.mark.parametrize(("change", "why"), [
    ({"receivedAt": 0}, "sin hora"), ({"receivedAt": None}, "sin hora"),
    ({"receivedAt": int((MONDAY_OPEN - timedelta(minutes=16)).timestamp() * 1000)}, "vieja"),
    ({"greeksPrice": 2.40}, "no coincide"), ({"greeksPrice": None}, "no coincide"),
    ({"bidTime": int((MONDAY_OPEN - timedelta(hours=2)).timestamp() * 1000), "askTime": int(MONDAY_OPEN.timestamp() * 1000)}, "vieja"),
    ({"greeksTime": 0}, "sin hora"), ({"greeksTime": None}, "sin hora"),
    ({"retrieved_at": None}, "sin hora"), ({"retrieved_at": "2026-11-02T15:00:00"}, "sin hora"),
    ({"bidTime": int((MONDAY_OPEN + timedelta(minutes=1)).timestamp() * 1000)}, "futura"),
    ({"retrieved_at": "2026-11-02T15:01:00+00:00"}, "futura"),
    ({"retrieved_at": "2026-11-02T14:40:00+00:00"}, "vieja"),
    ({"greeksTime": int((MONDAY_OPEN - timedelta(minutes=16)).timestamp() * 1000)}, "vieja"),
])
def test_una_cotizacion_sin_hora_futura_o_vieja_nunca_da_ok(change, why):   # BF-0039
    out = cp.run(spread(), CHAIN, {**QUOTES, ".SPY261120P700": {**QUOTES[".SPY261120P700"], **change}}.get, MONDAY_OPEN, live=True)
    assert not out["ok"] and not out["operable_ahora"] and why in out["faltantes"][0]["motivo"]


def test_con_el_mercado_cerrado_no_vale_una_cotizacion_de_una_rueda_anterior():
    sunday = datetime(2026, 11, 1, 15, 0, tzinfo=UTC)
    old = {k: {**quote(q["bidPrice"], q["askPrice"], "2026-10-29T19:59:00+00:00"), "retrieved_at": sunday.isoformat(), "receivedAt": int(sunday.timestamp() * 1000)} for k, q in QUOTES.items()}
    assert "vieja" in cp.run(spread(), CHAIN, old.get, sunday)["faltantes"][0]["motivo"]


@pytest.mark.parametrize("moment", ["2026-12-25T15:00:00+00:00", "2026-12-24T18:30:00+00:00"])
def test_feriado_y_dia_corto_cuentan_como_cerrado(moment):
    assert not cp.market_open(datetime.fromisoformat(moment))


def test_la_hora_sale_de_las_griegas_si_la_cotizacion_no_la_trae(monkeypatch, tmp_path):
    at = "2026-11-02T15:00:00+00:00"
    rows = {"market_data.quote": {"bidPrice": 1.0, "askPrice": 1.1, "bidTime": 0, "askTime": 0, "receivedAt": 1793631600000}, "market_data.option_greeks": {"time": 1793631600000, "price": 1.05}}

    def fake(capability, symbol, out):
        out.write_text(cp.json.dumps({"data": [rows[capability]]}), encoding="utf-8")
        return at

    monkeypatch.setattr(cp, "galecore", fake)
    got = cp.fetch_quote(".SPY261120P700", tmp_path)
    assert got["greeksTime"] == 1793631600000 and cp.stale(got, MONDAY_OPEN) is None


def test_todas_las_estructuras_se_revisan_a_la_hora_final(monkeypatch):
    class Clock(datetime):
        ticks = iter([MONDAY_OPEN] * 4 + [MONDAY_OPEN + timedelta(minutes=16)])

        @classmethod
        def now(cls, tz=None):
            return next(cls.ticks)

    monkeypatch.setattr(cp, "datetime", Clock)
    one = spread()["structures"][0]
    out = cp.run({"structures": [one, {**one, "id": "B"}]}, CHAIN, QUOTES.get, live=True)
    assert not out["ok"] and not out["operable_ahora"] and ["vieja" in f["motivo"] for f in out["faltantes"]] == [True, True]


@pytest.mark.parametrize("bad", [True, float("nan"), float("inf"), None])
def test_un_precio_que_no_es_numero_no_es_cotizacion(bad):
    out = check(spread(), {**QUOTES, ".SPY261120P695": {**QUOTES[".SPY261120P695"], "bidPrice": bad, "askPrice": bad}})
    assert not out["ok"] and "sin cotización" in out["faltantes"][0]["motivo"]


def test_un_llenado_desconocido_no_se_toma_como_medio():
    out = check(spread(fill="bad"))
    assert not out["ok"] and "llenado no soportado" in out["faltantes"][0]["motivo"]


@pytest.mark.parametrize("field", ["price", "max_risk_usd"])
def test_un_numero_desmedido_no_corta_las_demas(field):
    one = spread()["structures"][0]
    out = check({"structures": [{**one, field: 10**309}, {**one, "id": "B"}]})
    assert [s["ok"] for s in out["estructuras"]] == [False, True]
