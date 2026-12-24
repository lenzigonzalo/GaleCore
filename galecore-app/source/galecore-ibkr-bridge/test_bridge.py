"""Pruebas del puente con un IBKR de mentira. No abre ninguna conexión: python -m unittest test_bridge"""
import asyncio, json, tempfile, unittest
from decimal import Decimal
from pathlib import Path
from types import SimpleNamespace as NS
from bridge import Bridge, max_loss, validate, Rejected

REF = "GCT-0123456789ab"
CONDOR = [("SELL", "P", 707), ("BUY", "P", 702), ("SELL", "C", 761), ("BUY", "C", 766)]
def order(ref=REF, legs=CONDOR, credit=1.23, closing=False, **k):
    return {"reference": ref, "closing": closing, "quantity": 1, "limitCredit": credit, "expiration": "2027-01-29", "legs": [{"side": s, "right": r, "strike": x} for s, r, x in legs], **k}


class FakeIB:
    def __init__(self, accounts=("DU1234567",), status="Filled", price=Decimal("-1.25")):
        self.accounts, self.final, self.price, self.sent, self._trades, self._positions, self.up = list(accounts), status, price, [], [], [], True
        self.executions, self.completed, self.alive, self.fail, self.mute = [], [], [], False, False
    def isConnected(self): return self.up
    def managedAccounts(self): return self.accounts
    async def reqPositionsAsync(self):
        if self.mute: raise TimeoutError()
        return self._positions
    async def reqAllOpenOrdersAsync(self): return self.alive
    def trades(self): return self._trades
    async def qualifyContractsAsync(self, *cs):
        for c in cs: c.conId = int(c.strike * 10) + (c.right == "C")
        return list(cs)
    def placeOrder(self, contract, o):
        self.sent.append((contract, o)); o.orderId = len(self.sent)
        if self.fail: raise ConnectionError()
        done = self.final == "Filled"
        t = NS(contract=contract, order=o, log=[], orderStatus=NS(status=self.final, remaining=0 if done else 1, filled=1 if done else 0, avgFillPrice=self.price if done else 0))
        self._trades.append(t); return t
    def cancelOrder(self, o): self._trades[-1].orderStatus.status = "Cancelled"
    async def reqExecutionsAsync(self): return self.executions
    async def reqCompletedOrdersAsync(self, _): return self.completed


def holding(legs=CONDOR, expiration="20270129", cost=100.0, account="DU1234567"):
    return [NS(account=account, position=Decimal(-1 if s == "SELL" else 1), avgCost=cost, contract=NS(symbol="SPY", secType="OPT", right=r, strike=float(k), lastTradeDateOrContractMonth=expiration)) for s, r, k in legs]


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
        px = {("P", 707): 4.12, ("P", 702): 3.72, ("C", 761): 2.92, ("C", 766): 2.09}
        ib.executions = [NS(contract=NS(secType="OPT", right=r, strike=float(k)), execution=NS(orderRef=REF, price=px[(r, k)], shares=Decimal(1), side="SLD" if s == "SELL" else "BOT")) for s, r, k in CONDOR]
        partial = ib.executions; ib.executions = partial[:2]; self.assertEqual((await b.refresh(REF))["state"], "unknown")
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
        r = await b.resolve(REF); self.assertEqual((r["state"], r["credit"]), ("filled", 1.204))

    async def test_no_destraba_si_no_se_puede_saber(self):
        ib, b = await self.stuck(); state = lambda: b.ledger[REF]["state"]
        ib._positions = holding(CONDOR[:2]); self.assertIn("no coinciden", (await b.resolve(REF))["message"])
        ib._positions = []; ib.alive = [NS(order=NS(orderRef=REF))]; self.assertIn("sigue viva", (await b.resolve(REF))["message"])
        ib.alive = []; ib.mute = True; self.assertEqual((await b.resolve(REF))["state"], "unknown"); ib.mute = False
        b.ledger[REF]["sentAt"] = __import__("datetime").datetime.now(__import__("datetime").timezone.utc).isoformat(); self.assertIn("dos minutos", (await b.resolve(REF))["message"])
        self.assertEqual(state(), "unknown")

    async def test_destraba_un_cierre_segun_la_cuenta(self):
        back = [("BUY" if s == "SELL" else "SELL", r, k) for s, r, k in CONDOR]
        ib, b = await self.stuck(legs=back, credit=-0.6, closing=True); self.assertEqual((await b.resolve(REF))["state"], "cancelled")
        self.tearDown(); self.setUp(); ib, b = await self.stuck(legs=back, credit=-0.6, closing=True); ib._positions = []
        r = await b.resolve(REF); self.assertEqual((r["state"], r["credit"]), ("filled", None))

    def test_riesgo(self):
        legs = lambda l: [{"side": s, "right": r, "strike": k} for s, r, k in l]
        self.assertAlmostEqual(max_loss(legs(CONDOR), 1.23), 377); self.assertEqual(max_loss(legs([("SELL", "C", 700), ("BUY", "P", 690)]), 1), float("inf"))
        for bad in (order(legs=[("SELL", "P", 707), ("BUY", "P", 697)]), order(quantity=2), order(quantity=True), order(credit=float("nan")), order(ref="x"), order(legs=CONDOR[:1]), {}):
            with self.assertRaises(Rejected): validate(bad)

    def test_registro_ilegible_frena_el_arranque(self):
        (self.dir / "ibkr-orders.json").write_text("{roto")
        with self.assertRaises(json.JSONDecodeError): self.bridge(FakeIB())


_sleep = asyncio.sleep
async def fast(_): await _sleep(0)
import unittest.mock
if __name__ == "__main__": unittest.main()
