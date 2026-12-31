"""Puente local entre GaleCore y TWS o Gateway en modo PAPER (WS-0157).

Escucha sólo en 127.0.0.1 y habla sólo con los puertos paper de IBKR. No conoce usuario ni clave: el login lo hace el trader en TWS. La cuenta
queda fijada en un archivo local y se compara al conectar y antes de cada envío. Una referencia se envía una sola vez: la orden se anota antes de
mandarla y, si algo se corta, se consulta; nunca se reenvía.

    python bridge.py pin DU1234567     # fija la cuenta paper (una vez)
    python bridge.py run [--tws-port 7497|4002] [--port 8795]
"""
from __future__ import annotations

import argparse, asyncio, contextvars, hmac, json, logging, os, re, secrets, threading
from contextlib import asynccontextmanager
from datetime import date, datetime, timedelta, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

PAPER_PORTS = {7497: "TWS", 4002: "Gateway"}   # 7496 y 4001 son los de las cuentas reales: no se aceptan
ACCOUNT = re.compile(r"^DU[A-Z]?\d{5,9}$")
REFERENCE = re.compile(r"^GCT-[0-9a-f]{12}$")
MAX_LOSS_USD, COST_PER_CONTRACT, MAX_ORDERS_PER_DAY, CLIENT_ID = 500.0, 0.65, 8, 57
FINAL = {"filled", "cancelled", "rejected"}
DONE = {"Filled", "Cancelled", "ApiCancelled", "Inactive"}   # estados de IBKR en los que la orden ya no está viva
LINK_LOST, LINK_BACK = {1100, 2110}, {1101, 1102}   # avisos de TWS: perdió o recuperó su conexión con IBKR
RESOLVE_AFTER = timedelta(minutes=2)
RECOVER_GAP = 10.0   # segundos entre dos búsquedas completas en IBKR por la misma orden: la API puede consultar cada dos
# Tope total de cada pedido, en segundos, siempre menor que la espera de la API (IbkrPaperBroker.cs): el puente termina y contesta antes de que la API corte.
BUDGET = {"account": 6, "submit": 16, "refresh": 8, "cancel": 12, "resolve": 20}
DEADLINE: contextvars.ContextVar[float | None] = contextvars.ContextVar("deadline", default=None)


def left(cap: float) -> float:
    end = DEADLINE.get()
    return cap if end is None else max(0.0, min(cap, end - asyncio.get_running_loop().time()))


async def ask(awaitable, cap: float = 6):
    """Espera a IBKR como mucho `cap` segundos y nunca más que lo que le queda al pedido."""
    return await asyncio.wait_for(awaitable, left(cap))


async def within(name: str, coro):
    DEADLINE.set(asyncio.get_running_loop().time() + BUDGET[name])
    return await coro
log = logging.getLogger("ibkr-bridge")


class Rejected(Exception):
    """La orden no salió: se sabe con certeza que IBKR no la recibió."""


def max_loss(legs: list[dict], credit: float) -> float:
    """Peor resultado al vencimiento, en USD y sin costos. Infinito si hay calls vendidas sin cubrir."""
    sign = lambda l: 1 if l["side"] == "BUY" else -1
    if sum(sign(l) for l in legs if l["right"] == "C") < 0:
        return float("inf")
    pay = lambda s: sum(sign(l) * max(0.0, (s - l["strike"]) if l["right"] == "C" else (l["strike"] - s)) for l in legs)
    return -min(credit + pay(s) for s in [0.0, *(l["strike"] for l in legs)]) * 100


def wrong_sign(legs: list[dict], credit: float, closing: bool, market: list[float]) -> str | None:
    """
    El límite es un crédito con signo: + cobra, − paga. Con el signo al revés, una orden que cobra 1,62 pagaría 1,62. Al abrir alcanza con las patas: tiene que
    poder ganar y poder perder. Al cerrar, pagar de más por la horquilla está permitido, así que se compara con el mercado que leyó la API: sin él no sale.
    """
    calls = sum((1 if l["side"] == "BUY" else -1) for l in legs if l["right"] == "C")
    pay = [sum((1 if l["side"] == "BUY" else -1) * max(0.0, (s - l["strike"]) if l["right"] == "C" else (l["strike"] - s)) for l in legs) for s in [0.0, *(l["strike"] for l in legs)]]
    best = float("inf") if calls > 0 else max(pay)
    if not closing and credit + best <= 0: return "a ese límite no puede ganar: revisá si cobra o paga"
    if not closing and credit + min(pay) >= 0: return "a ese límite no puede perder: no es un precio posible"
    if closing and credit > 0 and min(pay) >= 0: return "cerrar esa posición paga, no cobra: el signo del límite está al revés"
    if closing and not market: return "al cierre le falta el precio de mercado: sin él no se puede comprobar el signo"
    if market and credit and all(m * credit < 0 for m in market): return f"el mercado {'cobra' if credit < 0 else 'paga'} y el límite {'paga' if credit < 0 else 'cobra'}: el signo está al revés"
    return None


def validate(o: dict) -> dict:
    """Devuelve la orden normalizada o explica por qué no se manda."""
    try:
        legs = [{"side": str(l["side"]), "right": str(l["right"]), "strike": float(l["strike"])} for l in o["legs"]]
        out = {"reference": str(o["reference"]), "closing": o["closing"], "quantity": o["quantity"], "limitCredit": round(float(o["limitCredit"]), 2),
               "expiration": date.fromisoformat(o["expiration"]).isoformat(), "legs": legs}
    except (KeyError, TypeError, ValueError) as e:
        raise Rejected("la orden está incompleta") from e
    if not REFERENCE.match(out["reference"]): raise Rejected("referencia inválida")
    if type(out["quantity"]) is not int or out["quantity"] != 1: raise Rejected("sólo se opera un contrato")
    if type(out["closing"]) is not bool: raise Rejected("la orden está incompleta")
    if not 2 <= len(legs) <= 4 or any(l["side"] not in ("BUY", "SELL") or l["right"] not in ("C", "P") or not 0 < l["strike"] < 5000 for l in legs): raise Rejected("las patas no son válidas")
    if len({(l["right"], l["strike"]) for l in legs}) != len(legs): raise Rejected("hay patas repetidas")
    if not abs(out["limitCredit"]) < 100: raise Rejected("el límite no es válido")
    if abs(float(o["limitCredit"]) - out["limitCredit"]) > 1e-6: raise Rejected("el límite va de a un centavo")   # redondearlo sería cambiarlo
    try: market = [float(o[k]) for k in ("naturalCredit", "midCredit") if o.get(k) is not None]
    except (TypeError, ValueError) as e: raise Rejected("la orden está incompleta") from e
    if bad := wrong_sign(legs, out["limitCredit"], out["closing"], market): raise Rejected(bad)
    if not out["closing"]:
        loss = max_loss(legs, out["limitCredit"]) + 2 * COST_PER_CONTRACT * len(legs)
        if not loss <= MAX_LOSS_USD: raise Rejected(f"puede perder {loss:.0f} USD y el máximo es {MAX_LOSS_USD:.0f}")
    return out


def replaced(rows: dict[str, tuple]) -> dict[str, str]:
    """
    {ejecución vieja: la que la reemplaza}. IBKR corrige con otro execId, que sólo cambia el final: la anterior no se suma. Las patas de una combinada
    pueden compartir la raíz: sólo es corrección si coincide todo lo demás (`rows`: execId → lo que tiene que coincidir).
    """
    out = {}
    for i, same in rows.items():
        root, _, n = i.rpartition(".")
        newer = [j for j, other in rows.items() if root and j.rpartition(".")[0] == root and j.rpartition(".")[2] > n and other == same]
        if newer: out[i] = max(newer)
    return out


class Bridge:
    def __init__(self, ib, folder: Path, tws_port: int, today=lambda: datetime.now(timezone.utc).date().isoformat()):
        if tws_port not in PAPER_PORTS: raise SystemExit("Sólo se aceptan los puertos paper: 7497 (TWS) o 4002 (Gateway).")
        self.ib, self.folder, self.port, self.today = ib, folder, tws_port, today
        self.ledger_file = folder / "ibkr-orders.json"
        # Un registro ilegible frena el arranque: sin él no se sabe qué se mandó.
        self.ledger: dict[str, dict] = json.loads(self.ledger_file.read_text("utf-8")) if self.ledger_file.exists() else {}
        self.lock, self.nudge = asyncio.Lock(), asyncio.Event()
        self.problem, self.link = "conectando", True
        self.idle, self.last_try, self.cuts = False, None, 0
        if hasattr(ib, "errorEvent"): ib.errorEvent += self.on_error
        if hasattr(ib, "disconnectedEvent"): ib.disconnectedEvent += self.on_disconnect
        self.fills_file = folder / "ibkr-fills.json"
        self.searched: dict[str, float] = {}
        self.synced = self.kept = True   # synced: lo que se sabe de ejecuciones es posterior al último corte; kept: se pudo guardar
        for event in ("execDetailsEvent", "commissionReportEvent"):
            if hasattr(ib, event): setattr(ib, event, getattr(ib, event).connect(lambda *_: self.keep_fills()))

    def on_disconnect(self): self.cuts += 1; self.nudge.set()

    def unbroken(self, seen: int):
        """Lo leído sólo prueba algo si no hubo ningún corte en el medio, aunque la conexión ya haya vuelto."""
        if seen != self.cuts: raise Rejected("la conexión se cortó mientras IBKR contestaba: probá de nuevo")

    def on_error(self, _req, code, _message, _contract=None):
        """TWS puede seguir abierto sin conexión con IBKR: la sesión local contesta, pero con datos viejos."""
        if code in LINK_LOST: self.link = self.synced = False; self.cuts += 1; log.info("TWS perdió la conexión con IBKR")
        elif code in LINK_BACK: self.link = True; log.info("TWS recuperó la conexión con IBKR")

    def keep_fills(self):
        """
        Cada pata ejecutada con su precio, hora y comisión: IBKR sólo las informa en el día. La comisión llega después; hasta entonces es null.
        Es un registro aparte: si falla, no toca la orden. Sin número de cuenta.
        """
        try:
            seen = [f for f in self.ib.fills() if f.contract.secType == "OPT" and f.execution.orderRef in self.ledger] if hasattr(self.ib, "fills") else []
            if not seen: return
            try: was = json.loads(self.fills_file.read_text("utf-8")) if self.fills_file.exists() else {}
            except ValueError:   # dañado: se aparta sin borrarlo y se sigue con las de hoy, que IBKR no vuelve a dar mañana
                os.replace(self.fills_file, self.fills_file.with_name(f"ibkr-fills.danado-{datetime.now():%Y%m%d-%H%M%S}.json")); was = {}
                log.warning("el archivo de ejecuciones estaba dañado: se apartó")
            now = dict(was)
            for f in seen:
                c, x, paid = f.contract, f.execution, f.commissionReport
                fee = float(paid.commissionAndFees) if paid.execId and paid.commissionAndFees is not None else was.get(x.execId, {}).get("commission")
                now[x.execId] = {"ref": x.orderRef, "execId": x.execId, "occ": f"{c.symbol:<6}{c.lastTradeDateOrContractMonth[2:8]}{c.right[:1]}{round(float(c.strike) * 1000):08d}",
                                 "side": "SELL" if x.side == "SLD" else "BUY", "price": float(x.price), "quantity": float(x.shares), "executedAt": x.time.astimezone(timezone.utc).isoformat(),
                                 "commission": fee, "currency": paid.currency or None,
                                 "permId": x.permId, "cumulative": None if x.cumQty is None else float(x.cumQty)}
            for old, new in replaced({i: tuple(x.get(k) for k in ("ref", "occ", "side", "quantity", "permId", "cumulative")) for i, x in now.items()}).items(): now[old]["replacedBy"] = new
            if now != was: self.write_json(self.fills_file, now)
            self.kept = True
        except Exception as e: self.kept = False; log.warning("ejecuciones sin guardar: %s", type(e).__name__)

    # --- cuenta -----------------------------------------------------------------------------------------------------------------------
    def pinned(self) -> str | None:
        f = self.folder / "ibkr-account.txt"
        value = f.read_text("utf-8").strip() if f.exists() else ""
        return value if ACCOUNT.match(value) else None

    def check_account(self) -> str | None:
        """None si la sesión es exactamente la cuenta paper fijada."""
        if not self.ib.isConnected(): self.nudge.set(); return self.problem or "sin conexión con TWS"
        accounts = [a for a in self.ib.managedAccounts() if a]
        if any(not ACCOUNT.match(a) for a in accounts): return "la sesión de TWS no es paper: no se opera"
        pin = self.pinned()
        if pin is None: return f"falta fijar la cuenta paper (termina en {accounts[0][-3:]})" if len(accounts) == 1 else "falta fijar la cuenta paper"
        if accounts != [pin]: return "la cuenta conectada no es la fijada: no se opera"
        if not self.link: return "TWS está abierto pero sin conexión con IBKR"
        return None

    async def connect_loop(self):
        """Conectado, duerme hasta que TWS se corta. Desconectado, reintenta a los 15, 30 y 60 s y después sólo cuando la API pide algo."""
        wait = 15
        while True:
            refused = False
            self.nudge.clear()
            if not self.ib.isConnected():
                try:
                    self.link, self.synced = True, False
                    await self.ib.connectAsync("127.0.0.1", self.port, clientId=CLIENT_ID, timeout=10, account=self.pinned() or "")
                    self.problem, self.last_try = "", datetime.now(timezone.utc)
                    bad = self.check_account()
                    log.info("conectado a %s: %s", PAPER_PORTS[self.port], bad or "cuenta paper verificada")
                    if bad and "no es paper" in bad: self.ib.disconnect(); self.problem, refused = bad, True
                    else: wait = 15; self.keep_fills(); self.synced = True   # al conectar IBKR vuelve a informar las del día
                except Exception as e:
                    self.last_try = datetime.now(timezone.utc); self.problem = f"{PAPER_PORTS[self.port]} paper no está abierto o no tiene la API habilitada"
                    log.info("sin conexión: %s", type(e).__name__)
            if self.ib.isConnected(): await self.nudge.wait(); await asyncio.sleep(2); continue
            await asyncio.sleep(60 if refused else 5)   # piso entre intentos, aunque lo despierten
            if refused: self.nudge.clear()   # el aviso lo causó la propia desconexión: con una sesión que no es paper no se insiste
            self.idle = wait > 60
            try: await asyncio.wait_for(self.nudge.wait(), wait - 5 if wait <= 60 else None)
            except asyncio.TimeoutError: pass
            self.idle, wait = False, min(120, wait * 2)

    def status(self) -> dict:
        bad = self.check_account()
        return {"ready": bad is None, "detail": bad or f"Conectado, cuenta paper terminada en {self.pinned()[-3:]}",
                "link": "conectado" if self.ib.isConnected() else "en espera" if self.idle else "reintentando", "lastTryAt": self.last_try and self.last_try.isoformat()}

    async def holdings(self) -> tuple[dict, float]:
        """Lo que IBKR informa ahora de SPY: opciones {(vencimiento, tipo, strike): (cantidad, costo medio)} y acciones. Falla si no puede confirmarlo."""
        if bad := self.check_account(): raise Rejected(bad)
        try: rows = await ask(self.ib.reqPositionsAsync())
        except Exception as e: raise Rejected("IBKR no contestó las posiciones") from e
        if bad := self.check_account(): raise Rejected(bad)
        if rows is None: raise Rejected("IBKR no contestó las posiciones")
        out, shares = {}, 0.0
        for p in rows:
            c = p.contract
            if p.account != self.pinned() or not p.position or c.symbol != "SPY": continue
            if c.secType == "OPT":
                d = c.lastTradeDateOrContractMonth[:8]
                out[(f"{d[:4]}-{d[4:6]}-{d[6:]}", c.right[:1], float(c.strike))] = (float(p.position), float(p.avgCost))
            else: shares += float(p.position)   # acciones: llegan por asignación o ejercicio. Cualquier otra cosa de SPY también frena.
        return out, shares

    async def completed(self, ref: str):
        """La orden terminada según IBKR, o None. Falla si la conexión se cortó mientras contestaba."""
        rows = await ask(self.ib.reqCompletedOrdersAsync(False))
        if bad := self.check_account(): raise Rejected(bad)
        return next((t for t in rows or [] if t.order.orderRef == ref), None)

    @staticmethod
    def some_filled(trade) -> bool:
        return any(q and 0 < float(q) < 1e6 for q in (getattr(trade.order, "filledQuantity", None), trade.orderStatus.filled))

    async def open_orders(self) -> list:
        """Órdenes vivas de SPY en la cuenta, también las cargadas a mano en TWS."""
        try: rows = await ask(self.ib.reqAllOpenOrdersAsync())
        except Exception as e: raise Rejected("IBKR no contestó las órdenes") from e
        if bad := self.check_account(): raise Rejected(bad)   # un corte en el medio deja una foto que ya no prueba nada
        return [t for t in rows or [] if t.contract.symbol == "SPY" and t.order.account in ("", self.pinned()) and t.orderStatus.status not in DONE]

    async def account(self) -> dict:
        seen = self.cuts
        try: (held, shares), orders = await self.holdings(), await self.open_orders(); self.unbroken(seen)
        except Rejected as e: return {"known": False, "problem": str(e), "legs": [], "shares": 0, "orders": []}
        self.keep_fills()   # una comisión que llegó tarde o tras reconectar
        return {"known": True, "problem": None, "shares": shares, "orders": [t.order.orderRef or "sin referencia" for t in orders],
                "legs": [{"expiration": e, "right": r, "strike": k, "quantity": q} for (e, r, k), (q, _) in sorted(held.items())], "balances": self.balances()}

    def balances(self) -> dict | None:
        """Lo último que IBKR informó de la cuenta en USD. Es informativo: si falta o falla, None, y no frena nada."""
        try:
            tags = {"NetLiquidation": "netLiquidation", "TotalCashValue": "cash", "AvailableFunds": "availableFunds", "InitMarginReq": "initialMargin",
                    "MaintMarginReq": "maintenanceMargin", "ExcessLiquidity": "excessLiquidity"}
            out = {tags[v.tag]: float(v.value) for v in self.ib.accountValues(self.pinned()) if v.tag in tags and v.currency == "USD"} if hasattr(self.ib, "accountValues") else {}
            return {name: out.get(name) for name in tags.values()} if out else None
        except Exception as e: log.warning("saldos sin leer: %s", type(e).__name__); return None

    # --- registro ---------------------------------------------------------------------------------------------------------------------
    def save(self, ref: str, **change):
        was = self.ledger.get(ref, {}); now = {**was, **change}
        if any(was.get(k) != now.get(k) for k in ("state", "credit", "altered", "doubt")):   # el registro guarda el último estado; la historia, todos
            with open(self.folder / "ibkr-orders-history.jsonl", "a", encoding="utf-8") as f:
                f.write(json.dumps({"at": datetime.now(timezone.utc).isoformat(), "ref": ref, **{k: now.get(k) for k in ("state", "credit", "message", "altered", "doubt")}}, ensure_ascii=False) + "\n")
        if now == was: return   # la API consulta seguido: sin cambios no se escribe
        self.ledger[ref] = now
        self.write_json(self.ledger_file, self.ledger)

    @staticmethod
    def write_json(file: Path, value: dict):
        """En disco antes de reemplazar: un corte deja el archivo anterior o el nuevo, nunca uno a medias."""
        tmp = file.with_suffix(".tmp")
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump(value, f, ensure_ascii=False, indent=1); f.flush(); os.fsync(f.fileno())
        os.replace(tmp, file)

    def view(self, ref: str) -> dict:
        """El estado de la orden y sus ejecuciones. `received`: el puente la tiene anotada, aunque IBKR todavía no haya contestado. `live`: se leyó conectado a IBKR."""
        e = self.ledger[ref]
        return {"state": e["state"], "credit": e.get("credit"), "message": e.get("message"), "altered": e.get("altered"), "doubt": e.get("doubt"), "estimated": bool(e.get("estimated")),
                "received": True, "live": self.synced and self.kept and self.check_account() is None, "fills": self.fills_of(ref)}

    def fills_of(self, ref: str) -> list[dict]:
        """Lo que se ejecutó por pata. La comisión llega después: null hasta entonces. Si el archivo no se puede leer, no se inventa nada."""
        keep = ("execId", "occ", "side", "price", "quantity", "executedAt", "commission", "currency", "replacedBy")
        try: rows = json.loads(self.fills_file.read_text("utf-8")) if self.fills_file.exists() else {}
        except (ValueError, OSError): return []
        return [{k: x.get(k) for k in keep} for x in rows.values() if x.get("ref") == ref]

    async def poll(self, ref: str) -> dict:
        """La consulta repetida de la API. Lee lo que IBKR ya avisó; volver a buscar en IBKR, no más de una vez cada RECOVER_GAP."""
        e, now = self.ledger.get(ref), asyncio.get_running_loop().time()
        if e and e["state"] in FINAL:
            if not self.synced and not self.check_account():   # hubo un corte: lo que se tiene puede ser viejo
                try: seen = self.cuts; await ask(self.ib.reqExecutionsAsync()); self.synced = seen == self.cuts
                except Exception as x: log.info("ejecuciones sin releer: %s", type(x).__name__)
            self.keep_fills()
            # Una ejecución que llega después de darla por terminada la reabre. Si ya se había revisado a mano (`doubt`), no.
            if e["state"] == "filled" or e.get("doubt") or self.check_account() or not any(not x["replacedBy"] for x in self.fills_of(ref)): return self.view(ref)
            log.info("ejecución tardía: %s", ref); self.save(ref, state="unknown", message="IBKR informó una ejecución después de darla por terminada"); e = self.ledger[ref]
        trade = e and next((t for t in self.ib.trades() if t.order.orderRef == ref), None)
        if e and (trade is None or trade.orderStatus.status in DONE):
            if now - self.searched.get(ref, -RECOVER_GAP) < RECOVER_GAP: return self.view(ref)
            self.searched[ref] = now
        r = await self.refresh(ref)
        if r["state"] != "filled": return r
        self.keep_fills(); return {**r, "fills": self.fills_of(ref)}   # la primera respuesta «ejecutada» ya lleva el precio de cada pata

    @asynccontextmanager
    async def turn(self):
        """Una operación por vez. Si no llega el turno a tiempo, no se hizo nada."""
        try: await ask(self.lock.acquire(), 60)
        except asyncio.TimeoutError as e: raise Rejected("el puente está ocupado con otra orden") from e
        try: yield
        finally: self.lock.release()

    # --- órdenes ----------------------------------------------------------------------------------------------------------------------
    async def submit(self, raw: dict) -> dict:
        try: return await self._submit(raw)
        except Rejected as e: return {"state": "unknown" if raw.get("reference") in self.ledger else "rejected", "credit": None, "message": str(e)}

    async def _submit(self, raw: dict) -> dict:
        async with self.turn():
            try: o = validate(raw)
            except Rejected as e: return {"state": "rejected", "credit": None, "message": str(e)}
            ref = o["reference"]
            if ref in self.ledger:
                if self.ledger[ref]["order"] != o: return {"state": "unknown", "credit": None, "message": "esa referencia ya se usó para otra orden"}
                return await self.refresh(ref)
            seen = self.cuts
            try: contract = await self.prepare(o); self.unbroken(seen)
            except Rejected as e: return {"state": "rejected", "credit": None, "message": str(e)}
            if left(16) < 2: return {"state": "rejected", "credit": None, "message": "IBKR tardó demasiado en confirmar la cuenta: no se envió"}
            from ib_async import LimitOrder
            # Se compra el combo tal como está escrito: un crédito es un precio negativo. Sin «NonGuaranteed»: entran todas las patas o ninguna.
            order = LimitOrder("BUY", 1, round(-o["limitCredit"], 2), tif="DAY", orderRef=ref, account=self.pinned(), outsideRth=False, transmit=True)
            self.save(ref, order=o, state="unknown", day=self.today(), sentAt=datetime.now(timezone.utc).isoformat(), message="enviada, sin confirmar")
            try:
                trade = self.ib.placeOrder(contract, order)
                self.save(ref, orderId=trade.order.orderId)
                for _ in range(40):
                    if self.read_trade(ref, trade)["state"] in FINAL or left(1) < 1 or trade.orderStatus.status in DONE: break
                    await asyncio.sleep(0.2)
                if self.ledger[ref]["state"] not in FINAL and trade.orderStatus.status in DONE and left(4) >= 4: await self.recover(ref, trade)
            except Exception as e:
                log.exception("al enviar")
                self.save(ref, message=f"no se pudo confirmar el envío ({type(e).__name__})")
            return self.view(ref)

    async def prepare(self, o: dict):
        """Todo lo que se puede comprobar antes de mandar. Lo que falla acá seguro no salió."""
        from ib_async import ComboLeg, Contract, Option
        if bad := self.check_account(): raise Rejected(bad)
        alive = [r for r, e in self.ledger.items() if e["state"] not in FINAL]
        if alive: raise Rejected(f"hay otra orden sin resolver ({alive[0]})")
        # El tope diario frena entradas; nunca un cierre: dejaría a alguien adentro.
        if not o["closing"] and sum(e.get("day") == self.today() for e in self.ledger.values()) >= MAX_ORDERS_PER_DAY: raise Rejected("se llegó al máximo de órdenes por día")
        options = [Option("SPY", o["expiration"].replace("-", ""), l["strike"], l["right"], "SMART", multiplier="100", currency="USD", tradingClass="SPY") for l in o["legs"]]
        try: found = await ask(self.ib.qualifyContractsAsync(*options))
        except Exception as e: raise Rejected("IBKR no confirmó los contratos") from e
        if len(found) != len(options) or any(c is None or not c.conId for c in found): raise Rejected("IBKR no tiene alguna de las patas")
        held, shares = await self.holdings()
        if shares: raise Rejected(f"la cuenta tiene {shares:g} acciones de SPY: puede ser una asignación, resolvela en TWS")
        if await self.open_orders(): raise Rejected("la cuenta ya tiene una orden viva de SPY")
        if o["closing"]:
            for l in o["legs"]:
                need = -1 if l["side"] == "BUY" else 1
                if held.get((o["expiration"], l["right"], l["strike"]), (0, 0))[0] != need: raise Rejected("la cuenta no tiene la posición que se quiere cerrar")
            if len(held) != len(o["legs"]): raise Rejected("la cuenta tiene otras opciones de SPY además de la posición")
        elif held: raise Rejected("la cuenta ya tiene opciones de SPY abiertas")
        return Contract(symbol="SPY", secType="BAG", currency="USD", exchange="SMART",
                        comboLegs=[ComboLeg(conId=c.conId, ratio=1, action=l["side"], exchange="SMART") for c, l in zip(found, o["legs"])])

    def from_fills(self, ref: str, fills: list) -> bool:
        """Completa si se ejecutaron todas las patas. El precio sale de cada ejecución."""
        legs = self.ledger[ref]["order"]["legs"]; done: dict[tuple, float] = {}
        rows = {f.execution.execId: f for f in fills if f.contract.secType == "OPT"}
        old = replaced({i: (f.contract.right[:1], float(f.contract.strike), f.execution.side, float(f.execution.shares), getattr(f.execution, "permId", None), getattr(f.execution, "cumQty", None)) for i, f in rows.items()})
        fills = [f for i, f in rows.items() if i not in old]
        for f in fills: k = (f.contract.right[:1], float(f.contract.strike)); done[k] = done.get(k, 0) + float(f.execution.shares)
        if done != {(l["right"], l["strike"]): 1.0 for l in legs}: return False
        self.finish(ref, round(sum(float(f.execution.price) * float(f.execution.shares) * (1 if f.execution.side == "SLD" else -1) for f in fills), 4))
        return True

    def finish(self, ref: str, credit: float):
        limit = self.ledger[ref]["order"]["limitCredit"]
        if credit < limit - 0.005: self.alter(ref, f"se ejecutó a {credit:.2f}, peor que el límite confirmado de {limit:.2f}")
        self.save(ref, state="filled", credit=credit, message=None)

    def alter(self, ref: str, text: str):
        """Alguien cambió la orden fuera de GaleCore. Queda anotado y la API frena las entradas."""
        was = self.ledger[ref].get("altered")
        if text not in (was or ""): log.info("orden alterada %s: %s", ref, text); self.save(ref, altered=f"{was}; {text}" if was else text)

    def compare(self, ref: str, trade):
        """Límite y cantidad de la orden contra lo que confirmó el trader, también si ya terminó."""
        limit, price, size = self.ledger[ref]["order"]["limitCredit"], trade.order.lmtPrice, getattr(trade.order, "totalQuantity", 1)
        if price is not None and abs(float(price)) < 1000 and abs(float(price) + limit) > 0.005: self.alter(ref, f"el límite cambió fuera de GaleCore: de {limit:.2f} a {-float(price):.2f}")
        if size and 1 < float(size) < 1e6: self.alter(ref, f"la cantidad cambió fuera de GaleCore: de 1 a {float(size):g}")

    def read_trade(self, ref: str, trade) -> dict:
        """Lo que dice la orden. Si terminó y no trae con qué probar cómo, no concluye nada: lo hace `recover`."""
        s, fills = trade.orderStatus, list(getattr(trade, "fills", None) or [])
        errors = [f"{e.errorCode}: {e.message}"[:200] for e in trade.log if e.errorCode]
        # 201 y 321 son rechazos sin vuelta; el resto se comprueba en `recover` antes de darlo por rechazado.
        refused = self.refused(trade)
        self.compare(ref, trade)
        if s.status == "Filled":
            if s.remaining == 0 and s.avgFillPrice: self.finish(ref, round(-float(s.avgFillPrice), 4))
            elif not self.from_fills(ref, fills): self.save(ref, state="unknown", message="IBKR la da por ejecutada: falta el precio")
        elif s.status in ("Cancelled", "ApiCancelled"):
            if fills or s.filled:
                if not self.from_fills(ref, fills): self.save(ref, state="partial", message="se canceló con una parte ejecutada: revisá las patas en TWS")
            elif self.ledger[ref]["state"] == "partial": pass   # ya se sabía que se ejecutó una parte: una cancelación sin cantidades no lo borra
            elif not refused and (s.filled is None or self.cause(trade)): self.save(ref, state="unknown", message=errors[-1] if errors else None)
            else: self.save(ref, state="rejected" if refused else "cancelled", message=errors[-1] if errors else None)
        elif s.status == "Inactive":
            if refused: self.save(ref, state="rejected", message=errors[-1])
            elif self.ledger[ref]["state"] != "partial": self.save(ref, state="unknown", message=errors[-1] if errors else "IBKR la dejó inactiva")
        elif s.status in ("Submitted", "PreSubmitted", "PendingCancel", "ValidationError"): self.save(ref, state="working", message=errors[-1] if errors and s.status == "ValidationError" else None)
        elif errors: self.save(ref, state="unknown", message=errors[-1])
        return self.ledger[ref]

    @staticmethod
    def cause(trade):
        """El error que cortó la orden, si no fue un pedido de cancelación. Vale el último: un aviso anterior no explica cómo terminó."""
        last = next((e for e in reversed(trade.log) if e.errorCode), None)
        return last if last and last.errorCode not in (202, 399) else None

    @staticmethod
    def refused(trade) -> bool:
        return any(e.errorCode in (201, 321) or e.errorCode == 202 and "rejected" in e.message.lower() for e in trade.log)

    async def refresh(self, ref: str) -> dict:
        if ref not in self.ledger: return {"state": "unknown", "credit": None, "message": "el puente no registra esa orden"}
        e = self.ledger[ref]
        if e["state"] in FINAL: return self.view(ref)
        if bad := self.check_account(): return {**self.view(ref), "state": "unknown", "credit": None, "message": bad}
        trade = next((t for t in self.ib.trades() if t.order.orderRef == ref), None)
        if trade is not None: self.read_trade(ref, trade)
        if self.ledger[ref]["state"] not in FINAL and (trade is None or trade.orderStatus.status in DONE): await self.recover(ref, trade)
        return self.view(ref)

    def by_positions(self, ref: str, held: dict, shares: float) -> bool:
        """Con prueba de que se ejecutó, el resultado sale de la cuenta. True si la cuenta muestra exactamente eso."""
        o = self.ledger[ref]["order"]
        if shares: return False
        if o["closing"]:
            if held: return False
            self.save(ref, state="filled", credit=None, message="IBKR ya no tiene la posición; no informa el precio de cierre"); return True
        if {k: v[0] for k, v in held.items()} != self.whole(o): return False
        # El costo medio de IBKR ya descuenta comisiones y la API las resta aparte: se devuelven para no contarlas dos veces.
        credit = round(-sum(q * cost for q, cost in held.values()) / 100 + COST_PER_CONTRACT * len(o["legs"]) / 100, 4)
        if credit < o["limitCredit"] - 0.02: self.alter(ref, f"se ejecutó cerca de {credit:.2f}, peor que el límite confirmado de {o['limitCredit']:.2f}")
        self.save(ref, state="filled", credit=credit, estimated=True, message="precio estimado con el costo medio de IBKR: falta confirmarlo"); return True

    @staticmethod
    def whole(o: dict) -> dict:
        """Las patas que tiene la cuenta con la posición abierta."""
        return {(o["expiration"], l["right"], l["strike"]): (1 if l["side"] == "BUY" else -1) * (-1 if o["closing"] else 1) for l in o["legs"]}

    async def recover(self, ref: str, trade=None):
        """Tras un corte: ejecuciones de cada pata, órdenes vivas, órdenes terminadas y posiciones, en ese orden."""
        seen = self.cuts
        try:
            fills = [f for f in await ask(self.ib.reqExecutionsAsync()) if f.execution.orderRef == ref]; self.keep_fills()
            if self.from_fills(ref, fills): return
            alive = next((t for t in await self.open_orders() if t.order.orderRef == ref), None)
            if alive is not None: self.read_trade(ref, alive); return
            if fills: self.save(ref, state="partial", message="hay patas ejecutadas y otras no: revisalo en TWS"); return
            done = await self.completed(ref); self.unbroken(seen)
            if done is not None:
                self.compare(ref, done)
                if done.orderStatus.status in ("Cancelled", "ApiCancelled") and self.ledger[ref]["state"] != "partial":
                    if self.some_filled(done): self.save(ref, state="partial", message="se canceló con una parte ejecutada: revisá las patas en TWS")
                    else: self.save(ref, state="cancelled", message=None)
                    return
                if done.orderStatus.status == "Filled":
                    now = await self.holdings(); self.unbroken(seen)
                    if not self.by_positions(ref, *now): self.save(ref, state="unknown", message="IBKR la da por ejecutada y la cuenta no coincide: revisala en TWS")
                    return
            # IBKR la cortó con un error propio, no figura viva ni terminada y no hay ejecuciones: no entró.
            why = trade is not None and trade.orderStatus.status in ("Cancelled", "ApiCancelled") and self.cause(trade)
            if why and self.ledger[ref]["state"] != "partial": self.save(ref, state="rejected", message=f"{why.errorCode}: {why.message}"[:200]); return
        except Exception as e: log.info("recuperación: %s", type(e).__name__)
        if self.ledger[ref]["state"] != "partial": self.save(ref, state="unknown", message=self.ledger[ref].get("message") or "IBKR no informa esa orden: revisala en TWS")

    async def resolve(self, ref: str, told: dict | None = None) -> dict:
        """
        Destraba una orden sin confirmar, a pedido del trader y sólo con lo que IBKR muestra: órdenes vivas, ejecuciones y posiciones. Si no alcanza, sigue igual.
        `told`: qué orden era según la API (`closing`, `sentAt`); sólo se usa si el puente no la tiene anotada.
        """
        stay = lambda m: {"state": "partial" if self.ledger.get(ref, {}).get("state") == "partial" else "unknown", "credit": None, "message": m}
        try:
            async with self.turn(): return await self._resolve(ref, stay, told or {})
        except Rejected as x: return stay(str(x))
        except Exception as x: log.info("destrabar: %s", type(x).__name__); return stay("IBKR no contestó: probá de nuevo")

    async def _resolve(self, ref: str, stay, told: dict) -> dict:
        if not REFERENCE.match(ref): return stay("referencia inválida")
        e = self.ledger.get(ref)
        if e and e["state"] in FINAL: return self.view(ref)
        if bad := self.check_account(): return stay(bad)
        sent, seen = e and e.get("sentAt"), self.cuts
        if sent and datetime.now(timezone.utc) - datetime.fromisoformat(sent) < RESOLVE_AFTER: return stay("se envió hace menos de dos minutos: esperá")
        if any(t.order.orderRef == ref for t in await self.open_orders()): return stay("la orden sigue viva en IBKR: cancelala")
        fills = [f for f in await ask(self.ib.reqExecutionsAsync()) if f.execution.orderRef == ref]; self.keep_fills()
        held, shares = await self.holdings(); self.unbroken(seen)
        if shares: return stay(f"la cuenta tiene {shares:g} acciones de SPY: revisalo en TWS")
        if e is None:
            # El puente anota cada orden antes de mandarla: si no está y IBKR no la conoce, nunca salió. Pero el registro puede estar incompleto y IBKR sólo
            # informa las del día: una apertura con opciones en la cuenta pudo ser ésa, y de una de otra rueda ya no se sabe. Un cierre de hoy perdido
            # deja la posición intacta y sí se afirma.
            done = await self.completed(ref); self.unbroken(seen)
            if fills or done is not None: return stay("el puente no registra esa orden e IBKR sí: revisala en TWS")
            if held and not self.ledger_file.exists(): return stay("el puente no tiene su registro de órdenes y la cuenta tiene opciones de SPY: revisalo en TWS")
            if held and told.get("closing") is not True: return stay("el puente no registra esa apertura y la cuenta tiene opciones de SPY: pudo ejecutarse. Revisala en TWS; si la cerrás ahí, volvé a destrabar")
            if not self.ledger_file.exists(): doubt = "el puente no tiene su registro de órdenes: comprobá en TWS que no se haya ejecutado"
            elif self.day_of(told.get("sentAt")) != self.today(): doubt = "el puente no registra esa orden, es de una rueda anterior y IBKR ya no informa si se ejecutó: comprobalo en TWS"
            else: return {"state": "rejected", "credit": None, "message": "nunca salió: ni el puente ni IBKR la registran", "doubt": None}
            return {"state": "rejected", "credit": None, "message": "ni el puente ni IBKR la registran", "doubt": doubt}
        o = e["order"]; partial = bool(fills) or e["state"] == "partial"
        if fills and self.from_fills(ref, fills): return self.view(ref)   # el precio exacto, antes que el costo medio
        has_all, has_none = not shares and {k: v[0] for k, v in held.items()} == self.whole(o), not held
        if not has_all and not has_none: return stay("las posiciones de IBKR no coinciden con la orden: revisalas en TWS")
        done = await self.completed(ref); self.unbroken(seen); ended = done and done.orderStatus.status; partial = partial or bool(done and ended != "Filled" and self.some_filled(done))
        if has_all != o["closing"]: self.by_positions(ref, held, shares)
        elif ended == "Filled":
            if o["closing"]: return stay("IBKR la da por ejecutada y la posición sigue en la cuenta: revisala en TWS")
            self.save(ref, state="cancelled", message="se ejecutó y la posición ya no está", doubt="IBKR la da por ejecutada y la cuenta ya no tiene la posición: anotá el resultado que figura en TWS")
        elif partial: self.save(ref, state="cancelled", message="se había ejecutado una parte y ya no está", doubt="se ejecutó una parte y ese resultado no quedó registrado: buscalo en TWS")
        elif not o["closing"] and e.get("day") != self.today() and ended not in ("Cancelled", "ApiCancelled"):
            # IBKR sólo informa ejecuciones del día: pudo abrirse y cerrarse sin que se vea.
            self.save(ref, state="cancelled", message="no hay posición y ya no se puede saber si se ejecutó", doubt="la orden es de una rueda anterior y IBKR ya no informa si se ejecutó: comprobalo en TWS")
        else: self.save(ref, state="cancelled", message="IBKR no tiene la orden ni cambió la posición: no se ejecutó")
        log.info("resuelta por posiciones: %s %s", ref, self.ledger[ref]["state"])
        return self.view(ref)

    @staticmethod
    def day_of(at) -> str | None:
        """El día en que se envió, en UTC como `today`. None si no se sabe."""
        try: return datetime.fromisoformat(at).astimezone(timezone.utc).date().isoformat()
        except (TypeError, ValueError): return None

    async def cancel(self, ref: str) -> dict:
        try:
            async with self.turn():
                r = await self.refresh(ref)
                if r["state"] in FINAL or self.check_account(): return r
                # Se cancela toda orden que IBKR tenga viva, aunque su estado sea dudoso.
                trade = next((t for t in self.ib.trades() if t.order.orderRef == ref and t.order.orderId and t.orderStatus.status not in DONE), None)
                if trade is None: return {**r, "message": "la orden sigue viva y este puente no puede cancelarla: hacelo en TWS"} if r["state"] == "working" else r
                self.ib.cancelOrder(trade.order)
                for _ in range(40):
                    if self.read_trade(ref, trade)["state"] in FINAL or left(1) < 1: break
                    await asyncio.sleep(0.2)
                return self.view(ref)
        except Rejected: return self.view(ref) if ref in self.ledger else {"state": "unknown", "credit": None, "message": "el puente está ocupado"}


def make_handler(bridge: Bridge, loop: asyncio.AbstractEventLoop, token: str):
    class Handler(BaseHTTPRequestHandler):
        def log_message(self, *_): pass

        def reply(self, code: int, body: dict):
            data = json.dumps(body, ensure_ascii=False).encode()
            self.send_response(code); self.send_header("Content-Type", "application/json; charset=utf-8"); self.send_header("Content-Length", str(len(data))); self.end_headers(); self.wfile.write(data)

        def handle_request(self):
            if not hmac.compare_digest(self.headers.get("X-Bridge-Token") or "", token): return self.reply(401, {"message": "sin permiso"})
            parts = self.path.strip("/").split("/")
            async def go():
                if self.command == "GET" and parts == ["status"]: return bridge.status()
                if self.command == "GET" and parts == ["account"]: return await within("account", bridge.account())
                if self.command == "POST" and parts == ["orders"]:
                    size = int(self.headers.get("Content-Length") or 0)
                    if not 0 < size <= 8192: return None
                    return await within("submit", bridge.submit(json.loads(body)))
                if self.command == "GET" and len(parts) == 2 and parts[0] == "orders": return await within("refresh", bridge.poll(parts[1]))
                if self.command == "POST" and len(parts) == 3 and parts[0] == "orders" and parts[2] == "cancel": return await within("cancel", bridge.cancel(parts[1]))
                if self.command == "POST" and len(parts) == 3 and parts[0] == "orders" and parts[2] == "resolve": 
                    told = json.loads(body); return await within("resolve", bridge.resolve(parts[1], told if isinstance(told, dict) else None))
                return None
            size = int(self.headers.get("Content-Length") or 0)
            body = self.rfile.read(size) if 0 < size <= 8192 else b"{}"
            try: result = asyncio.run_coroutine_threadsafe(go(), loop).result(25)
            except Exception as e: log.warning("pedido: %s", type(e).__name__); return self.reply(500, {"message": "el puente no pudo responder"})
            try: self.reply(404, {"message": "no existe"}) if result is None else self.reply(200, result)
            except ConnectionError: log.warning("quien preguntó cortó antes de leer la respuesta: %s", self.path)

        do_GET = do_POST = handle_request
    return Handler


def folder() -> Path:
    path = Path(os.environ.get("GALECORE_TRADE_DIR") or Path.home() / "GaleCore-datos" / "dev" / "trade") / "paper"
    path.mkdir(parents=True, exist_ok=True)
    return path


def main():
    a = argparse.ArgumentParser(description="Puente local con IBKR Paper"); sub = a.add_subparsers(dest="cmd", required=True)
    pin = sub.add_parser("pin"); pin.add_argument("account")
    run = sub.add_parser("run"); run.add_argument("--tws-port", type=int, default=7497); run.add_argument("--port", type=int, default=8795)
    args = a.parse_args(); base = folder()
    if args.cmd == "pin":
        if not ACCOUNT.match(args.account): raise SystemExit("Una cuenta paper empieza con DU. No se guardó nada.")
        (base / "ibkr-account.txt").write_text(args.account, "utf-8"); print("Cuenta paper fijada."); return
    from ib_async import IB
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(message)s"); logging.getLogger("ib_async").setLevel(logging.ERROR)

    async def serve():
        bridge = Bridge(IB(), base, args.tws_port)
        token, token_file = secrets.token_hex(32), base / "bridge.token"
        ThreadingHTTPServer.allow_reuse_address = False   # en Windows dejaría abrir un segundo puente en el mismo puerto
        server = ThreadingHTTPServer(("127.0.0.1", args.port), make_handler(bridge, asyncio.get_running_loop(), token))
        token_file.write_text(token, "utf-8")
        threading.Thread(target=server.serve_forever, daemon=True).start()
        log.info("puente en 127.0.0.1:%s", args.port)
        try: await bridge.connect_loop()
        finally: token_file.unlink(missing_ok=True); server.shutdown(); bridge.ib.disconnect()
    try: asyncio.run(serve())
    except KeyboardInterrupt: pass


if __name__ == "__main__":
    main()
