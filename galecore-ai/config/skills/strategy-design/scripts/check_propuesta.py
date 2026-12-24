"""Chequeo de una propuesta de spreads contra GaleCore: strikes, vencimiento, crédito, riesgo y hora (WS-0073 AC-4).

Entra por stdin un JSON con las estructuras de la propuesta; trae de GaleCore la cadena (market_data.option_chains) y la
cotización de cada pata (market_data.quote, símbolo streamer). Sólo lee: no consulta otras fuentes ni toca la cuenta.
Imprime JSON; `ok` es false si algún número no coincide, si una estructura no tiene cotización usable o si su riesgo máximo
no se puede verificar (vencimientos distintos, pérdida sin tope, riesgo sin declarar): lo no verificable nunca se aprueba.
Tampoco se aprueba una cotización sin hora, con hora futura o vieja (BF-0039). Con el mercado cerrado `ok` sólo confirma los
números de la última rueda; `operable_ahora` dice si además se puede operar, y nunca es true con datos o reloj de prueba.

Entrada:
  {"underlying": "SPY", "structures": [{"id": "A", "legs": [{"expiration": "2026-11-20", "strike": 700,
   "right": "put", "side": "sell", "qty": 1}, ...], "kind": "credit"|"debit", "price": 0.95,
   "fill": "natural"|"mid", "max_risk_usd": 405}]}
Para pruebas sin red: --chain <cadena.json> --quotes <{streamer: {bidPrice, askPrice, bidTime, askTime, greeksTime, greeksPrice, receivedAt, retrieved_at}}.json> [--now ISO].
"""
import argparse
import json
import math
import subprocess
import sys
import tempfile
from datetime import UTC, datetime, timedelta
from pathlib import Path
from zoneinfo import ZoneInfo

from galecore_ai.application.market_clock import session

NY = ZoneInfo('America/New_York')
PRICE_TOL = 0.005   # redondeo a centavos del medio
RISK_TOL = 1.0      # USD
MAX_AGE = timedelta(minutes=15)   # con el mercado abierto, desde la última hora de mercado; en la foto del 18/12/2026 el atraso máximo fue de 4,1 min
CLOCK_SKEW = timedelta(seconds=5)   # diferencia tolerada entre el reloj de esta máquina y el del mercado
CLI = [sys.executable, '-B', '-m', 'galecore_ai.adapters.cli', 'galecore', 'get']


def galecore(capability, symbol, out):
    proc = subprocess.run(CLI + [capability, '--symbol', symbol, '--out', str(out)], capture_output=True, text=True,
                          encoding='utf-8', errors='replace', check=False)
    if proc.returncode != 0 or not Path(out).is_file():
        return None
    try:
        return json.loads(proc.stdout).get('retrieved_at')
    except ValueError:
        return None


def fetch_chain(underlying, folder):
    out = Path(folder) / 'chain.json'
    if galecore('market_data.option_chains', underlying, out) is None and not out.is_file():
        raise SystemExit(f'GaleCore market_data.option_chains {underlying}: sin respuesta')
    return json.loads(out.read_text(encoding='utf-8-sig'))


def fetch_quote(streamer, folder):
    out = Path(folder) / f'{streamer}.json'
    retrieved = galecore('market_data.quote', streamer, out)
    if not out.is_file():
        return None
    rows = json.loads(out.read_text(encoding='utf-8-sig')).get('data') or []
    row = rows[0] if rows else {}
    quote = {**{k: row.get(k) for k in ('bidPrice', 'askPrice', 'bidTime', 'askTime', 'receivedAt')}, 'retrieved_at': retrieved}
    if not market_times(quote):   # Tastytrade no manda la hora en la cotización de una opción; sí en sus griegas
        out = Path(folder) / f'{streamer}.greeks.json'
        galecore('market_data.option_greeks', streamer, out)
        rows = (json.loads(out.read_text(encoding='utf-8-sig')).get('data') or []) if out.is_file() else []
        quote |= {'greeksTime': rows[0].get('time'), 'greeksPrice': rows[0].get('price')} if rows else {}
    return quote


def market_times(quote):
    """Horas de mercado en epoch ms (0 = no vino): la de la compra y la de la venta o, si falta alguna, la de las griegas."""
    sides = [t for t in (quote.get('bidTime'), quote.get('askTime')) if number(t) and t > 0]
    if len(sides) == 2:
        return sides
    greeks = quote.get('greeksTime')
    return [*sides, greeks] if number(greeks) and greeks > 0 else []


def matches_greeks(quote):
    """La hora de las griegas sólo vale para la cotización si su precio es el mismo: una compra-venta vieja no coincide. En la
    foto del 18/12/2026 pasa el 99,9 % y, si SPY se movió 0,3 % desde ese precio, no pasa ninguna."""
    price, bid, ask = quote.get('greeksPrice'), quote['bidPrice'], quote['askPrice']
    return number(price) and max(bid - price, price - ask, 0) <= max(ask - bid, 0.05, 0.03 * price)


def find_streamer(chain, leg):
    """Símbolo streamer de la pata, o un motivo si el vencimiento o el strike no existen en la cadena."""
    exp = next((e for e in chain['expirations'] if e['expirationDate'] == leg['expiration']), None)
    if exp is None:
        return None, f"vencimiento {leg['expiration']} inexistente"
    row = next((s for s in exp['strikes'] if abs(float(s['strikePrice']) - float(leg['strike'])) < 1e-9), None)
    if row is None:
        return None, f"strike {leg['strike']} inexistente en {leg['expiration']}"
    return row['callStreamerSymbol' if leg['right'] == 'call' else 'putStreamerSymbol'], None


def usable(quote):
    """Compra y venta positivas y no cruzadas; si no, el motivo."""
    if not quote or not number(quote.get('bidPrice')) or not number(quote.get('askPrice')):
        return 'sin cotización'
    if quote['bidPrice'] <= 0:
        return 'compra en 0'
    if quote['bidPrice'] > quote['askPrice']:
        return f"cotización cruzada (compra {quote['bidPrice']} > venta {quote['askPrice']})"
    return None


def market_open(now):
    hours = session(now.astimezone(NY).date())   # None en feriado o fin de semana; contempla los días cortos
    return bool(hours) and hours[0] <= now < hours[1]


def last_open(now):
    """Apertura de la última rueda que ya empezó."""
    day = now.astimezone(NY).date()
    while not (hours := session(day)) or hours[0] > now:
        day -= timedelta(days=1)
    return hours[0]


def stale(quote, now):
    """Por qué la hora de la cotización no sirve, o None. Cuenta la hora del mercado, no sólo la de la consulta."""
    try:
        asked = datetime.fromisoformat(quote['retrieved_at'])
        got = quote.get('receivedAt')   # cuándo le llegó este precio a GaleCore: sin eso, una hora ajena no alcanza
        arrived = datetime.fromtimestamp(got / 1000, UTC) if number(got) and got > 0 else None
        times = [datetime.fromtimestamp(t / 1000, UTC) for t in market_times(quote)]
        if asked.tzinfo is None or not times or arrived is None:
            raise ValueError
    except (KeyError, TypeError, ValueError, OverflowError, OSError):
        return 'cotización sin hora'
    if max(asked, arrived, *times) > now + CLOCK_SKEW:
        return 'cotización con hora futura'
    oldest = min(times)   # las dos puntas entran en el precio: manda la más vieja
    if asked < now - MAX_AGE or arrived < now - MAX_AGE:
        return f"cotización vieja (recibida {arrived.astimezone(NY):%Y-%m-%d %H:%M} NY)"
    if oldest < (now - MAX_AGE if market_open(now) else last_open(now)):
        return f"cotización vieja (hora de mercado {oldest.astimezone(NY):%Y-%m-%d %H:%M} NY)"
    if 'greeksTime' in quote and not matches_greeks(quote):
        return 'cotización que no coincide con el precio de sus griegas'
    return None


def row(field, declared, galecore_value, ok):
    return {'campo': field, 'declarado': declared, 'galecore': galecore_value, 'estado': 'ok' if ok else 'difiere'}


def check_structure(s, chain, get_quote, clock):
    out = {'id': s.get('id') if isinstance(s, dict) else None, 'filas': [], 'ok': False, 'motivo': None}
    if why := malformed(s):
        out['motivo'] = f'sin propuesta: {why}'
        return out
    if len({leg['qty'] for leg in s['legs']}) > 1:   # el precio por spread no se puede comparar con patas de distinta cantidad
        out['motivo'] = 'sin propuesta: cantidades distintas entre patas, no se verifica'
        return out
    quotes, times = [], []
    for leg in s['legs']:
        streamer, why = find_streamer(chain, leg)
        label = f"{leg['side']} {leg['right']} {leg['strike']} {leg['expiration']}"
        if why:
            out['filas'].append(row(label, 'existe', why, False))
            out['motivo'] = f'sin propuesta: {why}'
            return out
        out['filas'].append(row(label, 'existe', streamer, True))
        quote = get_quote(streamer)
        bad = usable(quote) or stale(quote, clock())
        if bad:
            out['motivo'] = f'sin propuesta: {label}: {bad}'
            return out
        quotes.append(quote)
        times.append(quote.get('retrieved_at'))
    natural = sum((1 if l['side'] == 'sell' else -1) * (q['bidPrice'] if l['side'] == 'sell' else q['askPrice']) for l, q in zip(s['legs'], quotes))
    mid = sum((1 if l['side'] == 'sell' else -1) * (q['bidPrice'] + q['askPrice']) / 2 for l, q in zip(s['legs'], quotes))
    net = s['price'] if s['kind'] == 'credit' else -s['price']
    lo, hi = sorted((natural, mid))
    expected = natural if s.get('fill', 'natural') == 'natural' else mid
    real_kind = 'credit' if expected >= 0 else 'debit'
    kind_ok = real_kind == s['kind']
    credit_ok = kind_ok and lo - PRICE_TOL <= net <= hi + PRICE_TOL
    out['filas'].append(row(f"{s['kind']} ({s.get('fill', 'natural')})", s['price'], f'{real_kind} {abs(expected):.2f}', credit_ok))
    out['corregidos'] = {} if credit_ok else {real_kind: round(abs(expected), 2)}
    if not kind_ok:
        out['corregidos']['tipo'] = real_kind   # las patas dadas cobran o pagan al revés de lo declarado
    risk, why = max_risk(s, net if credit_ok else expected, chain.get('sharesPerContract'))   # el riesgo sigue al precio declarado si es válido
    declared = s.get('max_risk_usd')
    if risk is None:
        out['filas'].append({'campo': 'riesgo máximo', 'declarado': declared, 'galecore': None, 'estado': f'no verificable: {why}'})
        out['motivo'] = f'sin propuesta: riesgo máximo no verificable ({why})'
        risk_ok = False
    else:
        risk_ok = number(declared) and declared >= 0 and abs(declared - risk) <= RISK_TOL
        out['filas'].append(row('riesgo máximo (USD)', declared, round(risk, 2), risk_ok))
        if not risk_ok:
            out['corregidos']['riesgo'] = round(risk, 2)
    stamps = sorted(t for t in times if t)
    if len(stamps) > 1:
        out['separacion_patas_s'] = round((datetime.fromisoformat(stamps[-1]) - datetime.fromisoformat(stamps[0])).total_seconds(), 1)
    out['ok'] = credit_ok and risk_ok
    out['cotizaciones'] = quotes
    return out


def number(value):
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return False
    return math.isfinite(value) and abs(value) < 1e15 if isinstance(value, float) else abs(value) < 10**15


def malformed(s):
    """Por qué la estructura no se puede leer sin suponer nada, o None."""
    if not isinstance(s, dict) or not isinstance(s.get('id'), str) or not s['id']:
        return 'estructura sin id'
    if not s.get('legs') or not isinstance(s['legs'], list):
        return 'sin patas'
    for leg in s['legs']:
        if not isinstance(leg, dict):
            return 'pata ilegible'
        if leg.get('side') not in ('buy', 'sell') or leg.get('right') not in ('put', 'call'):
            return f"pata no soportada: {leg.get('side')} {leg.get('right')}"
        qty = leg.get('qty')   # sin suponer 1: una cobertura sin cantidad no cubre nada
        if isinstance(qty, bool) or not isinstance(qty, int) or qty <= 0:
            return f'pata sin cantidad válida: {qty}'
        if not number(leg.get('strike')) or leg['strike'] <= 0:
            return f"pata sin strike válido: {leg.get('strike')}"
        if not isinstance(leg.get('expiration'), str):
            return 'pata sin vencimiento'
    if s.get('kind') not in ('credit', 'debit'):
        return f"tipo no soportado: {s.get('kind')}"
    if s.get('fill', 'natural') not in ('natural', 'mid'):
        return f"llenado no soportado: {s.get('fill')}"
    if not number(s.get('price')) or s['price'] < 0:   # el signo lo da `kind`: un crédito negativo sería un débito
        return f"precio declarado inválido: {s.get('price')}"
    return None


def max_risk(s, net, shares):
    """(pérdida máxima al vencimiento en USD, None) o (None, motivo). `net` por spread: positivo cobra, negativo paga.

    El resultado es lineal entre strikes: el peor caso está en 0, en un strike o, si quedan más calls vendidas que
    compradas, no tiene tope.
    """
    legs = s['legs']
    if isinstance(shares, bool) or not isinstance(shares, int) or shares <= 0:
        return None, 'la cadena no informa cuántas acciones tiene cada contrato'
    if len({leg['expiration'] for leg in legs}) != 1:
        return None, 'patas de distinto vencimiento'
    sign = {'buy': 1, 'sell': -1}
    if sum(sign[leg['side']] for leg in legs if leg['right'] == 'call') < 0:
        return None, 'pérdida sin tope: más calls vendidas que compradas'

    def value(spot):
        return sum(sign[leg['side']] * max(0.0, spot - float(leg['strike']) if leg['right'] == 'call' else float(leg['strike']) - spot)
                   for leg in legs)

    worst = min(value(spot) for spot in {0.0, *(float(leg['strike']) for leg in legs)})
    return max(0.0, -(worst + net)) * shares * legs[0]['qty'], None


def run(payload, chain, get_quote, now=None, live=False):
    clock = (lambda: now) if now else (lambda: datetime.now(UTC))   # en vivo, la hora de cada pata: se consultan después de arrancar
    structures = [check_structure(s, chain, get_quote, clock) for s in payload['structures']]
    end = clock()   # una sola hora de decisión: lo primero que se trajo envejece mientras llega el resto
    for s in structures:
        late = next((why for q in s.pop('cotizaciones', []) if (why := stale(q, end))), None)
        if s['ok'] and late:
            s['ok'], s['motivo'] = False, f'sin propuesta: {late}'
    ok = bool(structures) and all(s['ok'] for s in structures)
    return {'ok': ok, 'operable_ahora': ok and live and market_open(end), 'en_vivo': live, 'estructuras': structures,
            'hora_consulta_ny': end.astimezone(NY).strftime('%Y-%m-%d %H:%M:%S'), 'mercado_abierto': market_open(end),
            'faltantes': [{'id': s['id'], 'motivo': s['motivo']} for s in structures if s['motivo']]}


def main():
    p = argparse.ArgumentParser()
    p.add_argument('--chain', type=Path, help='prueba sin red: cadena ya traída')
    p.add_argument('--quotes', type=Path, help='prueba sin red: {streamer: {bidPrice, askPrice, bidTime, askTime, greeksTime, greeksPrice, receivedAt, retrieved_at}}')
    p.add_argument('--now', help='prueba: hora ISO en lugar de la actual')
    a = p.parse_args()
    payload = json.loads(sys.stdin.read())
    now = datetime.fromisoformat(a.now) if a.now else None
    with tempfile.TemporaryDirectory(prefix='check-propuesta-') as folder:
        if a.chain:
            chain = json.loads(a.chain.read_text(encoding='utf-8-sig'))
        else:
            chain = fetch_chain(payload['underlying'], folder)
        injected = json.loads(a.quotes.read_text(encoding='utf-8-sig')) if a.quotes else None
        get_quote = (lambda sym: injected.get(sym)) if injected is not None else (lambda sym: fetch_quote(sym, folder))
        print(json.dumps(run(payload, chain, get_quote, now, live=not (a.chain or a.quotes or a.now)), ensure_ascii=False, indent=2))


if __name__ == '__main__':
    main()
