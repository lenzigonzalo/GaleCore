"""Pruebas del puente con un IBKR de mentira. No abre ninguna conexión: python -m unittest test_bridge"""
import asyncio, json, tempfile, unittest
from datetime import datetime, timezone
from decimal import Decimal
from pathlib import Path
from types import SimpleNamespace as NS
import bridge as module
from bridge import BUDGET, Bridge, max_loss, validate, Rejected, within

REF = "GCT-0123456789ab"
CONDOR = [("SELL", "P", 707), ("BUY", "P", 702), ("SELL", "C", 761), ("BUY", "C", 766)]
def order(ref=REF, legs=CONDOR, credit=1.23, closing=False, **k):
    if closing: k = {"naturalCredit": credit, **k}   # la API manda siempre el mercado; al cerrar es obligatorio
    return {"reference": ref, "closing": closing, "quantity": 1, "limitCredit": credit, "expiration": "2027-01-29", "legs": [{"side": s, "right": r, "strike": x} for s, r, x in legs], **k}


class FakeIB:
    def __init__(self, accounts=("DU1234567",), status="Filled", price=Decimal("-1.25")):
        self.accounts, self.final, self.price, self.sent, self._trades, self._positions, self.up = list(accounts), status, price, [], [], [], True
        self.executions, self.completed, self.alive, self.fail, self.mute = [], [], [], False, False
        self.wait, self.connects = 0, 0
    def isConnected(self): return self.up
    async def connectAsync(self, *_, **__):
        self.connects += 1
        if self.fail: raise ConnectionRefusedError()
        self.up = True
    def disconnect(self): self.up = False
    def managedAccounts(self): return self.accounts
    async def reqPositionsAsync(self):
        await _sleep(self.wait)
        if self.mute: raise TimeoutError()
        return self._positions
    async def reqAllOpenOrdersAsync(self): await _sleep(self.wait); return self.alive
    def trades(self): return self._trades
    async def qualifyContractsAsync(self, *cs):
        await _sleep(self.wait)
        for c in cs: c.conId = int(c.strike * 10) + (c.right == "C")
        return list(cs)
    def placeOrder(self, contract, o):
        self.sent.append((contract, o)); o.orderId = len(self.sent)
        if self.fail: raise ConnectionError()
        done = self.final == "Filled"
        t = NS(contract=contract, order=o, log=[], fills=[], orderStatus=NS(status=self.final, remaining=0 if done else 1, filled=1 if done else 0, avgFillPrice=self.price if done else 0))
        self._trades.append(t); return t
    def cancelOrder(self, o):
        self.cancels = getattr(self, "cancels", 0) + 1; t = self._trades[-1]
        if getattr(self, "race", None): t.orderStatus.status, t.orderStatus.remaining, t.orderStatus.avgFillPrice = "Filled", 0, self.race   # se ejecutó justo antes
        else: t.orderStatus.status = "Cancelled"
    async def reqExecutionsAsync(self): await _sleep(self.wait); return self.executions
    async def reqCompletedOrdersAsync(self, _): await _sleep(self.wait); return self.completed


def holding(legs=CONDOR, expiration="20270129", cost=100.0, account="DU1234567"):
    return [NS(account=account, position=Decimal(-1 if s == "SELL" else 1), avgCost=cost, contract=NS(symbol="SPY", secType="OPT", right=r, strike=float(k), lastTradeDateOrContractMonth=expiration)) for s, r, k in legs]


def shares(n): return [NS(account="DU1234567", position=Decimal(n), avgCost=700.0, contract=NS(symbol="SPY", secType="STK", right="", strike=0.0, lastTradeDateOrContractMonth=""))]
def alive(ref="", symbol="SPY", limit=-1.23): return [NS(contract=NS(symbol=symbol), log=[], fills=[], order=NS(orderRef=ref, account="DU1234567", lmtPrice=limit), orderStatus=NS(status="Submitted"))]


PX = {("P", 707): 4.12, ("P", 702): 3.72, ("C", 761): 2.92, ("C", 766): 2.09}
def execs(legs=CONDOR, ref=REF): return [NS(contract=NS(secType="OPT", right=r, strike=float(k)), execution=NS(execId=f"{r}{k}", orderRef=ref, price=PX[(r, k)], shares=Decimal(1), side="SLD" if s == "SELL" else "BOT")) for s, r, k in legs]


class BridgeTest(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(); self.dir = Path(self.tmp.name); (self.dir / "ibkr-account.txt").write_text("DU1234567")
    def tearDown(self): self.tmp.cleanup()
    def bridge(self, ib): return Bridge(ib, self.dir, 7497)

    def test_puertos_reales_no_se_aceptan(self):
        for p in (7496, 4001, 80):
            with self.assertRaises(SystemExit): Bridge(FakeIB(), self.dir, p)

    async def test_cuenta_real_otra_o_varias_no_operan(self):
        for accounts in (["U1234567"], ["DU7654321"], ["DU1234567", "U1234567"], ["DU1234567", "DU7654321"], []):
            ib = FakeIB(accounts); b = self.bridge(ib)
            self.assertFalse(b.status()["ready"], accounts)
            self.assertEqual((await b.submit(order()))["state"], "rejected"); self.assertEqual(ib.sent, [])

    async def test_sin_cuenta_fijada_no_opera(self):
        (self.dir / "ibkr-account.txt").unlink(); ib = FakeIB(); b = self.bridge(ib)
        self.assertIn("falta fijar", b.status()["detail"]); await b.submit(order()); self.assertEqual(ib.sent, [])

    async def test_una_sola_orden_combinada_con_credito_negativo(self):
        ib = FakeIB(); r = await self.bridge(ib).submit(order()); c, o = ib.sent[0]
        self.assertEqual((r["state"], r["credit"]), ("filled", 1.25)); self.assertEqual(len(ib.sent), 1)
        self.assertEqual((c.secType, o.action, float(o.lmtPrice), o.account, o.orderRef, o.totalQuantity, o.orderType), ("BAG", "BUY", -1.23, "DU1234567", REF, 1, "LMT"))
        self.assertEqual([l.action for l in c.comboLegs], ["SELL", "BUY", "SELL", "BUY"]); self.assertFalse(o.smartComboRoutingParams)

    async def test_repetir_la_referencia_no_reenvia_ni_tras_reiniciar(self):
        ib = FakeIB(status="Submitted"); b = self.bridge(ib)
        with unittest.mock.patch("asyncio.sleep", new=fast): await b.submit(order())
        self.assertEqual((await b.submit(order()))["state"], "working")
        self.assertEqual((await b.submit(order(credit=1.0)))["state"], "unknown")
        await self.bridge(ib).submit(order()); self.assertEqual(len(ib.sent), 1)

    async def test_corte_al_enviar_queda_sin_confirmar_y_frena_otras(self):
        ib = FakeIB(); ib.fail = True; b = self.bridge(ib)
        self.assertEqual((await b.submit(order()))["state"], "unknown"); ib.fail = False
        r = await b.submit(order(ref="GCT-aaaaaaaaaaaa")); self.assertEqual(r["state"], "rejected"); self.assertIn("sin resolver", r["message"]); self.assertEqual(len(ib.sent), 1)

    async def test_recupera_la_ejecucion_por_patas(self):
        ib = FakeIB(); ib.fail = True; b = self.bridge(ib); await b.submit(order())
        partial = execs(); ib.executions = partial[:2]; self.assertEqual((await b.refresh(REF))["state"], "partial")
        ib.executions = partial; r = await b.refresh(REF); self.assertEqual((r["state"], r["credit"]), ("filled", 1.23))

    async def test_rechazo_y_cancelacion(self):
        ib = FakeIB(status="Submitted"); b = self.bridge(ib)
        with unittest.mock.patch("asyncio.sleep", new=fast): await b.submit(order())
        self.assertEqual((await b.cancel(REF))["state"], "cancelled")

    async def test_cerrar_exige_tener_la_posicion_y_abrir_no_tenerla(self):
        ib = FakeIB(price=0.6); b = self.bridge(ib); back = [("BUY" if s == "SELL" else "SELL", r, k) for s, r, k in CONDOR]
        self.assertIn("no tiene la posición", (await b.submit(order(legs=back, credit=-0.6, closing=True)))["message"])
        ib._positions = holding()
        self.assertIn("ya tiene opciones", (await b.submit(order()))["message"])
        self.assertEqual((await b.submit(order(legs=back, credit=-0.6, closing=True)))["credit"], -0.6)

    async def test_corte_entre_tws_e_ibkr_no_opera_ni_informa_posiciones(self):
        ib = FakeIB(); b = self.bridge(ib); b.on_error(-1, 1100, "")
        self.assertIn("sin conexión con IBKR", b.status()["detail"]); self.assertFalse((await b.account())["known"])
        self.assertEqual((await b.submit(order()))["state"], "rejected"); self.assertEqual(ib.sent, [])
        b.on_error(-1, 1102, ""); self.assertTrue(b.status()["ready"])

    async def test_la_cuenta_informa_patas_o_dice_que_no_sabe(self):
        ib = FakeIB(); ib._positions = holding() + holding(account="DU7654321", expiration="20270219"); b = self.bridge(ib)
        a = await b.account(); self.assertEqual(sorted((l["right"], l["strike"], l["quantity"]) for l in a["legs"]), sorted((r, float(k), -1.0 if s == "SELL" else 1.0) for s, r, k in CONDOR))
        self.assertEqual({l["expiration"] for l in a["legs"]}, {"2027-01-29"})
        ib.mute = True; a = await b.account(); self.assertEqual((a["known"], a["legs"]), (False, [])); self.assertIn("IBKR no contestó", (await b.submit(order()))["message"])

    async def stuck(self, **k):
        """Una orden que se cortó al enviar y quedó sin confirmar, hace más de dos minutos."""
        ib = FakeIB(); b = self.bridge(ib)
        if k.get("closing"): ib._positions = holding()
        ib.fail = True; await b.submit(order(**k)); ib.fail = False; b.ledger[REF]["sentAt"] = "2026-12-24T12:00:00+00:00"
        return ib, b

    async def test_destraba_una_apertura_segun_la_cuenta(self):
        ib, b = await self.stuck(); r = await b.resolve(REF); self.assertEqual(r["state"], "cancelled")
        self.assertEqual((await b.submit(order(ref="GCT-aaaaaaaaaaaa")))["state"], "filled")
        self.tearDown(); self.setUp(); ib, b = await self.stuck(); ib._positions = holding(); costs = iter((411.35, 372.65, 291.35, 209.65))
        for p in ib._positions: p.avgCost = next(costs)
        r = await b.resolve(REF); self.assertEqual((r["state"], r["credit"]), ("filled", 1.23))

    async def test_no_destraba_si_no_se_puede_saber(self):
        ib, b = await self.stuck(); state = lambda: b.ledger[REF]["state"]
        ib._positions = holding(CONDOR[:2]); self.assertIn("no coinciden", (await b.resolve(REF))["message"])
        ib._positions = []; ib.alive = alive(REF); self.assertIn("sigue viva", (await b.resolve(REF))["message"])
        ib.alive = []; ib.mute = True; self.assertEqual((await b.resolve(REF))["state"], "unknown"); ib.mute = False
        b.ledger[REF]["sentAt"] = __import__("datetime").datetime.now(__import__("datetime").timezone.utc).isoformat(); self.assertIn("dos minutos", (await b.resolve(REF))["message"])
        self.assertEqual(state(), "unknown")

    async def test_destraba_un_cierre_segun_la_cuenta(self):
        back = [("BUY" if s == "SELL" else "SELL", r, k) for s, r, k in CONDOR]
        ib, b = await self.stuck(legs=back, credit=-0.6, closing=True); self.assertEqual((await b.resolve(REF))["state"], "cancelled")
        self.tearDown(); self.setUp(); ib, b = await self.stuck(legs=back, credit=-0.6, closing=True); ib._positions = []
        r = await b.resolve(REF); self.assertEqual((r["state"], r["credit"]), ("filled", None))

    async def test_acciones_de_spy_frenan_todo(self):
        """Hallazgo 1: 100 acciones por una asignación no se veían y dejaban abrir otra posición."""
        back = [("BUY" if s == "SELL" else "SELL", r, k) for s, r, k in CONDOR]
        for n in (100, -100):
            ib = FakeIB(); ib._positions = holding() + shares(n); b = self.bridge(ib); a = await b.account()
            self.assertEqual((a["known"], a["shares"], len(a["legs"])), (True, n, 4))
            for o in (order(), order(legs=back, credit=-0.6, closing=True)): self.assertIn("acciones de SPY", (await b.submit(o))["message"])
            self.assertEqual(ib.sent, [])

    async def test_una_orden_ajena_frena_y_se_informa(self):
        ib = FakeIB(); ib.alive = alive() + alive("otra", "AAPL"); b = self.bridge(ib)
        self.assertEqual((await b.account())["orders"], ["sin referencia"]); self.assertIn("orden viva", (await b.submit(order()))["message"]); self.assertEqual(ib.sent, [])

    async def test_cerrar_exige_exactamente_la_posicion(self):
        back = [("BUY" if s == "SELL" else "SELL", r, k) for s, r, k in CONDOR]; close = order(legs=back, credit=-0.6, closing=True)
        ib = FakeIB(); b = self.bridge(ib); ib._positions = holding() + holding([("BUY", "P", 650)]); self.assertIn("otras opciones", (await b.submit(close))["message"])
        ib._positions = holding(); ib._positions[0].position = Decimal(-2); self.assertIn("no tiene la posición", (await b.submit(close))["message"]); self.assertEqual(ib.sent, [])

    async def test_cada_pedido_termina_antes_que_la_api(self):
        """Hallazgos 2 y 3: los topes del puente quedan por debajo de los de IbkrPaperBroker.cs y se cumplen con IBKR lento."""
        import re
        cs = (Path(__file__).parents[1] / "galecore-datafeed/DataFeed.Application/App/Trade/IbkrPaperBroker.cs").read_text("utf-8")
        for name, pattern in {"account": r'"/account"\), (\d+)', "submit": r"\(request, (\d+)", "refresh": r'/orders/\{reference\}"\), (\d+)', "cancel": r'/cancel"\), (\d+)', "resolve": r'(?s)/resolve"\);.*?\(request, (\d+)'}.items():
            self.assertLess(BUDGET[name] + 1, int(re.search(pattern, cs)[1]), name)
        ib, b = await self.stuck(); ib.wait = 0.15; loop = asyncio.get_running_loop()
        with unittest.mock.patch.dict(BUDGET, {k: 0.4 for k in BUDGET}):
            start = loop.time(); r = await asyncio.create_task(within("resolve", b.resolve(REF))); self.assertLess(loop.time() - start, 0.7); self.assertEqual((r["state"], b.ledger[REF]["state"]), ("unknown", "unknown"))
            b.ledger.clear(); sent = len(ib.sent); r = await asyncio.create_task(within("submit", b.submit(order(ref="GCT-bbbbbbbbbbbb")))); self.assertEqual((r["state"], len(ib.sent) - sent), ("rejected", 0))

    async def test_turno_ocupado_no_envia(self):
        ib = FakeIB(); b = self.bridge(ib); await b.lock.acquire()
        with unittest.mock.patch.dict(BUDGET, {"submit": 0.1}): r = await asyncio.create_task(within("submit", b.submit(order())))
        self.assertEqual((r["state"], ib.sent), ("rejected", [])); self.assertIn("ocupado", r["message"])

    async def test_orden_que_nunca_salio(self):
        """La API anotó la orden y se cayó antes de llegar al puente."""
        ib = FakeIB(); b = self.bridge(ib); self.assertEqual((await b.refresh(REF))["state"], "unknown"); self.assertEqual((await b.resolve(REF))["state"], "rejected")
        ib.alive = alive(REF); self.assertEqual((await b.resolve(REF))["state"], "unknown")

    async def test_reinicio_del_puente_con_orden_viva(self):
        ib = FakeIB(status="Submitted"); b = self.bridge(ib)
        with unittest.mock.patch("asyncio.sleep", new=fast): await b.submit(order())
        again = FakeIB(); again.alive = alive(REF); b2 = self.bridge(again)
        self.assertEqual((await b2.refresh(REF))["state"], "working"); self.assertIn("sin resolver", (await b2.submit(order(ref="GCT-cccccccccccc")))["message"]); self.assertEqual(again.sent, [])
        self.assertIn("hacelo en TWS", (await b2.cancel(REF))["message"])

    async def test_se_reconecta_solo_y_conectado_no_mira_el_reloj(self):
        ib = FakeIB(); ib.up = False; b = self.bridge(ib)
        with unittest.mock.patch("asyncio.sleep", new=fast):
            loop = asyncio.create_task(b.connect_loop())
            for _ in range(20): await _sleep(0)
            self.assertEqual((ib.connects, b.status()["ready"]), (1, True))
            ib.up = False; self.assertFalse(b.status()["ready"])   # el pedido de estado también lo despierta
            for _ in range(20): await _sleep(0)
            self.assertEqual((ib.connects, b.status()["ready"]), (2, True)); loop.cancel()

    # --- resiliencia ---
    async def working(self):
        ib = FakeIB(status="Submitted"); b = self.bridge(ib)
        with unittest.mock.patch("asyncio.sleep", new=fast): await b.submit(order())
        return ib, b

    async def test_parcial_nunca_figura_cancelada_y_sigue_frenando(self):
        ib, b = await self.working(); t = ib._trades[0]; t.fills = execs()[:2]
        self.assertEqual((await b.refresh(REF))["state"], "working")   # viva: las patas pueden estar llegando
        t.orderStatus.status = "Cancelled"; self.assertEqual((await b.refresh(REF))["state"], "partial")
        self.assertIn("sin resolver", (await b.submit(order(ref="GCT-dddddddddddd")))["message"]); self.assertEqual(len(ib.sent), 1)
        b.ledger[REF]["sentAt"] = "2026-12-24T12:00:00+00:00"; ib.executions = execs()[:2]; ib._positions = holding(CONDOR[:2])
        self.assertEqual((await b.resolve(REF))["state"], "partial")
        ib._positions = []; r = await b.resolve(REF); self.assertEqual(r["state"], "cancelled"); self.assertIn("una parte", r["message"])

    async def test_cancelada_con_todas_las_patas_es_ejecutada(self):
        ib, b = await self.working(); t = ib._trades[0]; t.fills = execs() + execs()[:1]; t.orderStatus.status = "Cancelled"   # con un aviso repetido
        r = await b.refresh(REF); self.assertEqual((r["state"], r["credit"]), ("filled", 1.23))

    async def test_cancelaciones_concurrentes_y_carrera_con_la_ejecucion(self):
        ib, b = await self.working(); rs = await asyncio.gather(*(b.cancel(REF) for _ in range(5)))
        self.assertEqual(({r["state"] for r in rs}, ib.cancels), ({"cancelled"}, 1))
        self.tearDown(); self.setUp(); ib, b = await self.working(); ib.race = -1.25
        r = await b.cancel(REF); self.assertEqual((r["state"], r["credit"]), ("filled", 1.25))

    async def test_envios_simultaneos_de_la_misma_intencion(self):
        ib = FakeIB(); b = self.bridge(ib); rs = await asyncio.gather(*(b.submit(order()) for _ in range(8)))
        self.assertEqual((len(ib.sent), {r["state"] for r in rs}), (1, {"filled"}))

    async def test_dos_intenciones_simultaneas_sale_una(self):
        ib = FakeIB(status="Submitted"); b = self.bridge(ib)
        with unittest.mock.patch("asyncio.sleep", new=fast): rs = await asyncio.gather(b.submit(order()), b.submit(order(ref="GCT-eeeeeeeeeeee")))
        self.assertEqual((len(ib.sent), sorted(r["state"] for r in rs)), (1, ["rejected", "working"]))

    async def test_limite_cambiado_en_tws_se_informa(self):
        ib, b = await self.working(); self.assertIsNone((await b.refresh(REF))["altered"])
        ib._trades[0].order.lmtPrice = -1.10; r = await b.refresh(REF); self.assertEqual(r["state"], "working"); self.assertIn("de 1.23 a 1.10", r["altered"])
        self.tearDown(); self.setUp(); ib = FakeIB(price=Decimal("-1.10")); r = await self.bridge(ib).submit(order()); self.assertEqual(r["state"], "filled"); self.assertIn("peor que el límite", r["altered"])

    async def test_corte_en_cada_paso_del_envio(self):
        """Antes de mandar: rechazada con certeza. Después: sin confirmar, y no se repite."""
        for step in ("qualifyContractsAsync", "reqPositionsAsync", "reqAllOpenOrdersAsync"):
            self.tearDown(); self.setUp(); ib = FakeIB(); b = self.bridge(ib)
            with unittest.mock.patch.object(ib, step, side_effect=ConnectionError()): r = await b.submit(order())
            self.assertEqual((r["state"], ib.sent, b.ledger), ("rejected", [], {}), step)
        ib = FakeIB(); ib.fail = True; b = self.bridge(ib); self.assertEqual((await b.submit(order()))["state"], "unknown"); ib.fail = False
        ib.up = False; self.assertEqual((await b.submit(order()))["state"], "unknown"); ib.up = True; ib.executions = execs()
        self.assertEqual(((await self.bridge(ib).submit(order()))["state"], len(ib.sent)), ("filled", 1))

    # --- revisión interna del 24/12 ---
    def echo(self, status, filled=None, limit=-1.23, **k):
        """Como reconstruye ib_async una orden que terminó durante un corte: estado final, sin cantidades ni precio."""
        o = NS(orderRef=REF, orderId=0, account="DU1234567", lmtPrice=limit, totalQuantity=Decimal(0), filledQuantity=filled, **k)
        return NS(contract=NS(symbol="SPY"), order=o, log=[], fills=[], orderStatus=NS(status=status, remaining=None, filled=None, avgFillPrice=None))

    async def test_ejecutada_durante_un_corte_no_queda_viva(self):
        ib, b = await self.working(); ib._trades = [self.echo("Filled")]; ib.executions = execs()   # ejecuciones del día
        r = await b.refresh(REF); self.assertEqual((r["state"], r["credit"]), ("filled", 1.23))
        self.tearDown(); self.setUp(); ib, b = await self.working(); ib._trades = [self.echo("Filled")]; ib._trades[0].fills = execs(); ib.executions = []
        self.assertEqual((await b.refresh(REF))["credit"], 1.23)
        self.tearDown(); self.setUp(); ib, b = await self.working(); ib._trades = ib.completed = [self.echo("Filled")]   # sin ejecuciones: vale la cuenta
        self.assertEqual((await b.refresh(REF))["state"], "unknown"); ib._positions = holding(cost=100)
        for p, cost in zip(ib._positions, (411.35, 372.65, 291.35, 209.65)): p.avgCost = cost
        r = await b.refresh(REF); self.assertEqual((r["state"], r["credit"]), ("filled", 1.23))

    async def test_terminada_cancelada_durante_un_corte(self):
        ib, b = await self.working(); ib._trades = []; ib.completed = [self.echo("Cancelled", Decimal(0))]; self.assertEqual((await b.refresh(REF))["state"], "cancelled")
        self.tearDown(); self.setUp(); ib, b = await self.working(); ib._trades = ib.completed = [self.echo("Cancelled", Decimal(1))]; self.assertEqual((await b.refresh(REF))["state"], "partial")
        self.tearDown(); self.setUp(); ib, b = await self.working(); ib._trades = ib.completed = [self.echo("Cancelled")]; ib.executions = execs()[:1]; self.assertEqual((await b.refresh(REF))["state"], "partial")

    async def test_se_cancela_toda_orden_viva_aunque_su_estado_sea_dudoso(self):
        for status in ("PendingSubmit", "ValidationError"):
            self.tearDown(); self.setUp(); ib, b = await self.working(); ib._trades[0].orderStatus.status = status; ib._trades[0].log = [NS(errorCode=399, message="aviso")]
            self.assertEqual(((await b.cancel(REF))["state"], ib.cancels), ("cancelled", 1), status)
        self.tearDown(); self.setUp(); ib, b = await self.working(); ib._trades = [self.echo("Filled")]; await b.cancel(REF); self.assertEqual(getattr(ib, "cancels", 0), 0)

    async def test_rechazo_informado_como_inactiva(self):
        ib, b = await self.working(); t = ib._trades[0]; t.orderStatus.status = "Inactive"; t.log = [NS(errorCode=201, message="sin margen")]
        r = await b.refresh(REF); self.assertEqual(r["state"], "rejected"); self.assertIn("sin margen", r["message"])

    async def test_destrabar_una_de_ayer_no_afirma_que_no_se_ejecuto(self):
        ib, b = await self.stuck(); b.ledger[REF]["day"] = "2026-12-01"; r = await b.resolve(REF); self.assertEqual(r["state"], "cancelled"); self.assertIn("rueda anterior", r["doubt"])
        self.tearDown(); self.setUp(); ib, b = await self.stuck(); b.ledger[REF]["day"] = "2026-12-01"; ib.completed = [self.echo("Cancelled")]; self.assertIsNone((await b.resolve(REF))["doubt"])
        self.tearDown(); self.setUp(); ib = FakeIB(); b = self.bridge(ib); self.assertIn("registro", (await b.resolve(REF))["doubt"]); ib._positions = holding(); self.assertEqual((await b.resolve(REF))["state"], "unknown")

    async def test_cambios_que_se_ven_recien_al_ejecutarse(self):
        ib, b = await self.working(); o = ib._trades[0]; o.order.lmtPrice = -1.10; s = o.orderStatus; s.status, s.remaining, s.avgFillPrice = "Filled", 0, Decimal("-1.24")
        r = await b.refresh(REF); self.assertEqual((r["state"], r["credit"]), ("filled", 1.24)); self.assertIn("de 1.23 a 1.10", r["altered"])
        self.tearDown(); self.setUp(); ib, b = await self.working(); ib._trades[0].order.totalQuantity = Decimal(2); self.assertIn("cantidad", (await b.refresh(REF))["altered"])
        self.tearDown(); self.setUp(); ib, b = await self.stuck(); ib._positions = holding()
        for p, cost in zip(ib._positions, (370, 372.65, 291.35, 209.65)): p.avgCost = cost
        self.assertIn("peor que el límite", (await b.resolve(REF))["altered"])

    async def test_enviar_y_cancelar_respetan_el_tope_de_tiempo(self):
        loop = asyncio.get_running_loop(); ib = FakeIB(status="Submitted"); b = self.bridge(ib)
        with unittest.mock.patch.dict(BUDGET, {"submit": 3, "cancel": 1.5}):
            start = loop.time(); r = await asyncio.create_task(within("submit", b.submit(order()))); self.assertEqual(r["state"], "working"); self.assertLess(loop.time() - start, 2.8)
            ib.cancelOrder = lambda o: setattr(ib, "cancels", 1); start = loop.time(); r = await asyncio.create_task(within("cancel", b.cancel(REF))); self.assertLess(loop.time() - start, 1.4); self.assertEqual((r["state"], ib.cancels), ("working", 1))

    async def test_la_cuenta_cambia_mientras_ibkr_contesta(self):
        for step in ("reqPositionsAsync", "reqAllOpenOrdersAsync"):
            self.tearDown(); self.setUp(); ib = FakeIB(); b = self.bridge(ib); real = getattr(ib, step)
            async def switch(): ib.accounts = ["DU7654321"]; return await real()
            with unittest.mock.patch.object(ib, step, switch): r = await b.submit(order())
            self.assertEqual((r["state"], ib.sent), ("rejected", []), step)
        ib = FakeIB(); b = self.bridge(ib)
        async def change(): ib.accounts = ["DU7654321"]; return []
        ib.reqPositionsAsync = change; self.assertFalse((await b.account())["known"])

    async def test_cancelar_espera_su_turno(self):
        ib, b = await self.working(); await b.lock.acquire()
        with unittest.mock.patch.dict(BUDGET, {"cancel": 0.1}): r = await asyncio.create_task(within("cancel", b.cancel(REF)))
        self.assertEqual((r["state"], getattr(ib, "cancels", 0)), ("working", 0)); self.assertEqual((await self.busy_resend(b))["state"], "unknown")
    async def busy_resend(self, b):
        with unittest.mock.patch.dict(BUDGET, {"submit": 0.1}): return await asyncio.create_task(within("submit", b.submit(order())))

    async def test_maximo_de_ordenes_por_dia(self):
        ib = FakeIB(); b = self.bridge(ib)
        for i in range(8): self.assertEqual((await b.submit(order(ref=f"GCT-{i:012x}")))["state"], "filled")
        self.assertIn("máximo", (await b.submit(order()))["message"]); self.assertEqual(len(ib.sent), 8)

    async def test_la_historia_guarda_cada_estado(self):
        ib, b = await self.working(); await b.cancel(REF)
        self.assertEqual([json.loads(l)["state"] for l in (self.dir / "ibkr-orders-history.jsonl").read_text("utf-8").splitlines()], ["unknown", "working", "cancelled"])

    async def test_sin_tws_deja_de_reintentar_hasta_que_se_lo_pidan(self):
        ib = FakeIB(); ib.up, ib.fail = False, True; b = self.bridge(ib); waits = []
        async def wait_for(aw, t): waits.append(t); aw.close() if t else None; (await aw) if t is None else (_ for _ in ()).throw(asyncio.TimeoutError());
        with unittest.mock.patch("asyncio.sleep", new=fast), unittest.mock.patch("asyncio.wait_for", new=wait_for), unittest.mock.patch.object(module.log, "info"):
            b.connects = 0; loop = asyncio.create_task(b.connect_loop())
            async def failing(*_, **__): ib.connects += 1; raise ConnectionRefusedError()
            ib.connectAsync = failing
            for _ in range(60): await _sleep(0)
            self.assertEqual((waits, ib.connects), ([10, 25, 55, None], 4))
            b.status()
            for _ in range(20): await _sleep(0)
            self.assertEqual(ib.connects, 5); loop.cancel()

    async def test_rechazo_inmediato_conserva_el_motivo(self):
        """Como lo deja ib_async: cancelada, sin cantidades y con el error en el registro de la orden."""
        for code in (110, 200, 201):
            self.tearDown(); self.setUp(); ib = FakeIB(status="Cancelled"); real = ib.placeOrder; b = self.bridge(ib)
            def refuse(c, o, code=code): t = real(c, o); t.log = [NS(errorCode=code, message="precio inválido")]; t.orderStatus.filled = t.orderStatus.remaining = None; return t
            ib.placeOrder = refuse; r = await b.submit(order()); self.assertEqual(r["state"], "rejected", code); self.assertIn("precio inválido", r["message"])
        self.tearDown(); self.setUp(); ib = FakeIB(status="Cancelled"); real = ib.placeOrder; ib.placeOrder = refuse; ib.executions = execs(); code = 110; b = self.bridge(ib)
        ib.placeOrder = lambda c, o: refuse(c, o, 110); self.assertEqual((await b.submit(order()))["state"], "filled")   # si hay ejecuciones, mandan

    async def test_destrabar_no_niega_lo_que_ibkr_da_por_ejecutado(self):
        ib, b = await self.stuck(); ib.completed = [self.echo("Filled")]; r = await b.resolve(REF); self.assertEqual(r["state"], "cancelled"); self.assertIn("anotá el resultado", r["doubt"])

    async def test_dos_cambios_se_informan_juntos_y_una_vez(self):
        ib, b = await self.working(); o = ib._trades[0].order; o.lmtPrice, o.totalQuantity = -1.10, Decimal(2)
        for _ in range(5): r = await b.refresh(REF)
        self.assertIn("límite", r["altered"]); self.assertIn("cantidad", r["altered"]); self.assertLessEqual(len((self.dir / "ibkr-orders-history.jsonl").read_text("utf-8").splitlines()), 4)

    async def test_sesion_que_no_es_paper_no_se_insiste(self):
        ib = FakeIB(accounts=("U1234567",)); ib.up = False; b = self.bridge(ib); pauses = []
        ib.disconnect = lambda: (setattr(ib, "up", False), b.nudge.set())
        async def pause(t): pauses.append(t); await _sleep(0)
        async def expired(aw, t):
            if t is None: return await aw
            aw.close(); raise asyncio.TimeoutError()
        with unittest.mock.patch("asyncio.sleep", new=pause), unittest.mock.patch("asyncio.wait_for", new=expired):
            loop = asyncio.create_task(b.connect_loop())
            for _ in range(80): await _sleep(0)
            self.assertEqual((ib.connects, set(pauses), b.idle), (4, {60}, True)); loop.cancel()

    # --- revisión de Codex del 24/12 ---
    async def test_parcial_de_otra_rueda_ya_desarmada_exige_anotar_el_resultado(self):
        for day in ("2026-12-01", None):
            self.tearDown(); self.setUp(); ib, b = await self.stuck(); ib.completed = [self.echo("Cancelled", Decimal(1))]
            if day: b.ledger[REF]["day"] = day
            r = await b.resolve(REF); self.assertEqual(r["state"], "cancelled"); self.assertIn("una parte", r["doubt"])

    async def test_un_corte_durante_la_consulta_no_deja_una_cuenta_confirmada(self):
        ib, b = await self.stuck()
        for step in ("reqPositionsAsync", "reqAllOpenOrdersAsync"):
            async def drop(): b.on_error(-1, 1100, ""); return []
            with unittest.mock.patch.object(ib, step, drop): self.assertFalse((await b.account())["known"], step)
            b.on_error(-1, 1102, "")
        async def drop_completed(_): b.on_error(-1, 1100, ""); return []
        with unittest.mock.patch.object(ib, "reqCompletedOrdersAsync", drop_completed): self.assertEqual((await b.resolve(REF))["state"], "unknown")
        self.assertEqual(b.ledger[REF]["state"], "unknown")

    async def test_un_corte_al_recuperar_por_posiciones_no_concluye(self):
        ib, b = await self.working(); ib._trades = ib.completed = [self.echo("Filled")]
        async def drop(): b.on_error(-1, 1100, ""); return holding()
        with unittest.mock.patch.object(ib, "reqPositionsAsync", drop): self.assertEqual((await b.refresh(REF))["state"], "unknown")
        self.tearDown(); self.setUp(); ib, b = await self.working(); ib._trades = ib.completed = [self.echo("Filled")]
        async def switch(): ib.accounts[:] = ["DU7654321"]; return holding()   # otra cuenta, sin aviso de corte
        with unittest.mock.patch.object(ib, "reqPositionsAsync", switch): self.assertEqual((await b.refresh(REF))["state"], "unknown")

    # --- tercera pasada del reviewer ---
    async def test_un_corte_que_vuelve_enseguida_tambien_invalida_lo_leido(self):
        def blink(b, value):
            async def f(*_): b.on_error(-1, 1100, ""); b.on_error(-1, 1102, ""); return value
            return f
        ib, b = await self.stuck()
        for step in ("reqPositionsAsync", "reqAllOpenOrdersAsync"):
            with unittest.mock.patch.object(ib, step, blink(b, [])): self.assertFalse((await b.account())["known"], step)
        for step in ("reqAllOpenOrdersAsync", "reqExecutionsAsync", "reqPositionsAsync", "reqCompletedOrdersAsync"):
            with unittest.mock.patch.object(ib, step, blink(b, [])): r = await b.resolve(REF)
            self.assertEqual((r["state"], b.ledger[REF]["state"]), ("unknown", "unknown"), step)
        self.assertEqual((await b.resolve(REF))["state"], "cancelled")   # sin corte, sí concluye
        self.tearDown(); self.setUp(); ib, b = await self.working(); ib._trades = []; done = [self.echo("Cancelled")]
        with unittest.mock.patch.object(ib, "reqCompletedOrdersAsync", blink(b, done)): self.assertEqual((await b.refresh(REF))["state"], "unknown")
        self.tearDown(); self.setUp(); ib = FakeIB(); b = self.bridge(ib)
        with unittest.mock.patch.object(ib, "reqAllOpenOrdersAsync", blink(b, [])): self.assertEqual(((await b.submit(order()))["state"], ib.sent), ("rejected", []))
        seen = b.cuts; b.on_disconnect(); self.assertEqual(b.cuts, seen + 1)

    async def test_un_error_desconocido_no_alcanza_para_dar_por_cancelada(self):
        ib, b = await self.working(); t = ib._trades[0]; t.orderStatus.status, t.orderStatus.filled, t.log = "Cancelled", Decimal(0), [NS(errorCode=9999, message="aviso raro")]
        ib.alive = [NS(contract=NS(symbol="SPY"), order=t.order, log=[], fills=[], orderStatus=NS(status="Submitted", remaining=1, filled=0, avgFillPrice=0))]
        self.assertEqual((await b.refresh(REF))["state"], "working")   # IBKR la sigue mostrando viva

    async def test_un_aviso_viejo_no_impide_reconocer_una_cancelacion(self):
        ib, b = await self.working(); t = ib._trades[0]; t.orderStatus.status, t.orderStatus.filled = "Cancelled", Decimal(0)
        t.log = [NS(errorCode=10349, message="se ajustó el plazo"), NS(errorCode=202, message="Order Canceled")]
        b.read_trade(REF, t); self.assertEqual(b.ledger[REF]["state"], "cancelled")

    async def test_una_parcial_no_pierde_la_marca(self):
        ib, b = await self.working(); b.save(REF, state="partial"); ib._trades = ib.completed = [self.echo("Cancelled")]
        self.assertEqual((await b.refresh(REF))["state"], "partial"); b.ledger[REF]["sentAt"] = "2026-12-24T12:00:00+00:00"; self.assertIn("una parte", (await b.resolve(REF))["doubt"])

    # --- ejecuciones por pata ---
    def fill(self, right="P", strike=700, side="SLD", fee=None, exec_id="0001.01", ref=REF, sec="OPT", total=1):
        from ib_async import CommissionReport, Contract, Execution, Fill
        at = datetime(2026, 12, 28, 15, 5, tzinfo=timezone.utc)
        return Fill(Contract(secType=sec, symbol="SPY", right=right, strike=float(strike), lastTradeDateOrContractMonth="20270129"),
                    Execution(execId=exec_id, time=at, acctNumber="DU1234567", side=side, shares=Decimal(1), price=Decimal("2.41"), orderRef=ref, permId=77, cumQty=Decimal(total)),
                    CommissionReport() if fee is None else CommissionReport(execId=exec_id, commissionAndFees=Decimal(fee), currency="USD"), at)

    async def test_guarda_cada_ejecucion_y_completa_la_comision(self):
        from ib_async import IB
        ib = IB(); b = self.bridge(ib); b.ledger[REF] = {"state": "filled"}; f = self.fill(); ib.wrapper.fills[f.execution.execId] = f
        ib.wrapper.fills.update(x=self.fill(exec_id="x", ref="otra"), y=self.fill(exec_id="y", sec="BAG"))
        ib.execDetailsEvent.emit(None, f); read = lambda: json.loads((self.dir / "ibkr-fills.json").read_text("utf-8"))
        self.assertEqual(read(), {"0001.01": {"ref": REF, "execId": "0001.01", "occ": "SPY   270129P00700000", "side": "SELL", "price": 2.41, "quantity": 1.0,
                                              "executedAt": "2026-12-28T15:05:00+00:00", "commission": None, "currency": None, "permId": 77, "cumulative": 1.0}})
        f.commissionReport.execId, f.commissionReport.commissionAndFees, f.commissionReport.currency = "0001.01", Decimal("0.66"), "USD"
        ib.commissionReportEvent.emit(None, f, f.commissionReport); self.assertEqual(read()["0001.01"]["commission"], 0.66)
        ib.wrapper.fills.clear(); again = self.fill(); ib.wrapper.fills["0001.01"] = again; b.keep_fills()   # tras reiniciar, sin comisión todavía
        self.assertEqual(read()["0001.01"]["commission"], 0.66); self.assertNotIn("DU1234567", (self.dir / "ibkr-fills.json").read_text("utf-8"))

    async def test_no_poder_guardar_ejecuciones_no_toca_la_orden(self):
        ib = FakeIB(); f = self.fill(); ib.fills = lambda: [f]; b = self.bridge(ib); real = b.write_json
        def full(file, value):
            if file == b.fills_file: raise OSError("disco lleno")
            real(file, value)
        b.write_json = full; r = await b.submit(order()); self.assertEqual(r["state"], "filled"); b.keep_fills(); self.assertTrue((await b.account())["known"])

    async def test_dos_patas_o_dos_parciales_con_la_misma_raiz_no_son_correccion(self):
        ib = FakeIB(); ib.fills = lambda: [self.fill(exec_id="0001.01"), self.fill(strike=695, side="BOT", exec_id="0001.02"), self.fill(exec_id="0001.03", total=2)]
        b = self.bridge(ib); b.ledger[REF] = {"state": "filled"}; b.keep_fills(); saved = json.loads(b.fills_file.read_text("utf-8"))
        self.assertEqual((len(saved), [x for x in saved.values() if "replacedBy" in x]), (3, []))

    async def test_un_archivo_de_ejecuciones_danado_se_aparta(self):
        ib = FakeIB(); f = self.fill(); ib.fills = lambda: [f]; b = self.bridge(ib); b.ledger[REF] = {"state": "filled"}; b.fills_file.write_text("{"); b.keep_fills()
        self.assertEqual([x.read_text() for x in self.dir.glob("ibkr-fills.danado-*.json")], ["{"]); self.assertIn("0001.01", json.loads(b.fills_file.read_text("utf-8")))

    async def test_una_ejecucion_corregida_marca_la_anterior(self):
        ib = FakeIB(); ib.fills = lambda: [self.fill(exec_id="0001.01.01"), self.fill(exec_id="0001.01.02"), self.fill(exec_id="0001.02.01")]
        b = self.bridge(ib); b.ledger[REF] = {"state": "filled"}; b.keep_fills()
        self.assertEqual({k: v.get("replacedBy") for k, v in json.loads(b.fills_file.read_text("utf-8")).items()}, {"0001.01.01": "0001.01.02", "0001.01.02": None, "0001.02.01": None})

    async def test_precio_por_costo_medio_se_informa_como_estimado(self):
        ib, b = await self.stuck(); ib._positions = holding()
        for p, cost in zip(ib._positions, (411.35, 372.65, 291.35, 209.65)): p.avgCost = cost
        self.assertTrue((await b.resolve(REF))["estimated"]); self.tearDown(); self.setUp(); self.assertFalse((await self.bridge(FakeIB()).submit(order()))["estimated"])

    async def test_sin_poder_anotar_no_manda(self):
        ib = FakeIB(); b = self.bridge(ib)
        with unittest.mock.patch("bridge.os.replace", side_effect=OSError("disco lleno")):
            with self.assertRaises(OSError): await b.submit(order())
        self.assertEqual(ib.sent, []); self.assertFalse(b.lock.locked())

    def test_riesgo(self):
        legs = lambda l: [{"side": s, "right": r, "strike": k} for s, r, k in l]
        self.assertAlmostEqual(max_loss(legs(CONDOR), 1.23), 377); self.assertEqual(max_loss(legs([("SELL", "C", 700), ("BUY", "P", 690)]), 1), float("inf"))
        for bad in (order(legs=[("SELL", "P", 707), ("BUY", "P", 697)]), order(quantity=2), order(quantity=True), order(credit=float("nan")), order(ref="x"), order(legs=CONDOR[:1]), {}):
            with self.assertRaises(Rejected): validate(bad)

    async def test_un_limite_con_el_signo_al_reves_no_sale(self):
        """+ cobra, − paga, al abrir y al cerrar. Los de dos puntos de ancho pasaban el control de pérdida máxima aunque pagaran por cobrar."""
        vende, compra = [("SELL", "P", 700), ("BUY", "P", 698)], [("BUY", "P", 700), ("SELL", "P", 698)]; market = lambda n, m: {"naturalCredit": n, "midCredit": m}
        bad = [order(legs=vende, credit=-0.60), order(legs=compra, credit=0.60), order(legs=vende, credit=2.00), order(legs=compra, credit=-2.00),
               order(legs=compra, credit=0.60, closing=True), order(legs=vende, credit=-0.60, closing=True, **market(0.60, 0.65)), order(legs=vende, credit=-0.60, **market(0.60, 0.65))]
        for o in bad:
            ib = FakeIB(); ib._positions = holding(vende if o["legs"][0]["side"] == "BUY" else compra) if o["closing"] else []
            r = await self.bridge(ib).submit(o); self.assertEqual((r["state"], ib.sent), ("rejected", []), o)
        good = [order(legs=vende, credit=0.60, **market(0.55, 0.60)), order(legs=compra, credit=-0.60), order(legs=compra, credit=-0.60, closing=True), order(legs=vende, credit=0.60, closing=True),
                order(legs=compra, credit=-2.30, closing=True, **market(-2.30, -1.90)), order(legs=vende, credit=-0.01, closing=True, **market(-0.01, 0.01))]   # más que el ancho y un centavo por la horquilla: se permiten
        for o in good: self.assertEqual(validate(o)["limitCredit"], o["limitCredit"])

    def test_un_cierre_sin_precio_de_mercado_no_sale(self):
        with self.assertRaisesRegex(Rejected, "precio de mercado"): validate(order(legs=[("SELL", "P", 700), ("BUY", "P", 698)], credit=-0.60, closing=True, naturalCredit=None))

    def test_el_limite_no_se_redondea_y_el_riesgo_se_cuenta_con_el(self):
        with self.assertRaisesRegex(Rejected, "centavo"): validate(order(credit=1.235))
        with self.assertRaisesRegex(Rejected, "puede perder"): validate(order(credit=0.05))   # el condor de cinco puntos, a un límite peor, pasa los 500
        self.assertNotIn("naturalCredit", validate(order(naturalCredit=1.20, midCredit=1.30)))   # la orden anotada no cambia: la misma referencia sigue siendo la misma orden

    def test_registro_ilegible_frena_el_arranque(self):
        (self.dir / "ibkr-orders.json").write_text("{roto")
        with self.assertRaises(json.JSONDecodeError): self.bridge(FakeIB())


_sleep = asyncio.sleep
async def fast(_): await _sleep(0)
import unittest.mock
if __name__ == "__main__": unittest.main()
