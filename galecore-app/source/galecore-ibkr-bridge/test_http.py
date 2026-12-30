"""El puente por su conexión verdadera, con un IBKR de mentira: python -m unittest test_http

El 28/12/2026 una orden no salió porque el pedido viajaba sin tamaño, y ninguna prueba pasaba por la red. Acá se usa el servidor real del puente.
"""
import asyncio, http.client, json, socket, tempfile, threading, time, unittest
from datetime import datetime, timedelta, timezone
from decimal import Decimal
from http.server import ThreadingHTTPServer
from pathlib import Path
from types import SimpleNamespace as NS
from unittest import mock
import bridge as module
from bridge import Bridge, make_handler
from test_bridge import CONDOR, FakeIB, REF, execs, holding, order

CLOSE = [("BUY" if s == "SELL" else "SELL", r, k) for s, r, k in CONDOR]
REF2 = "GCT-aaaaaaaaaaaa"


def done(legs=CONDOR, ref=REF, fee=None):
    """Ejecuciones como las guarda ib_async; `fee` null: IBKR todavía no informó la comisión."""
    out = execs(legs, ref)
    for f in out:
        f.contract.symbol, f.contract.lastTradeDateOrContractMonth = "SPY", "20270129"
        f.execution.time, f.execution.permId, f.execution.cumQty = datetime(2026, 12, 28, 15, 10, tzinfo=timezone.utc), 7, Decimal(1)
        f.execution.execId = f"{ref[-2:]}{f.contract.right}{f.contract.strike:g}.01"
        f.commissionReport = NS(execId=f.execution.execId if fee else "", commissionAndFees=fee, currency="USD" if fee else "")
    return out


class HttpTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(); self.dir = Path(self.tmp.name); (self.dir / "ibkr-account.txt").write_text("DU1234567")
        self.loop = asyncio.new_event_loop(); threading.Thread(target=self.loop.run_forever, daemon=True).start()
        self.server = None

    def tearDown(self):
        self.stop(); self.loop.call_soon_threadsafe(self.loop.stop); self.tmp.cleanup()

    def stop(self):
        if self.server: self.server.shutdown(); self.server.server_close(); self.server = None

    def start(self, ib) -> Bridge:
        """Arranca el puente; llamarlo de nuevo es reiniciarlo: sólo queda lo que está en disco."""
        self.stop(); self.ib = ib
        async def make(): return Bridge(ib, self.dir, 7497)
        self.b = asyncio.run_coroutine_threadsafe(make(), self.loop).result(5)
        self.server = ThreadingHTTPServer(("127.0.0.1", 0), make_handler(self.b, self.loop, "t"))
        threading.Thread(target=self.server.serve_forever, daemon=True).start(); self.port = self.server.server_address[1]
        return self.b

    def ask(self, method, path, body=None):
        c = http.client.HTTPConnection("127.0.0.1", self.port, timeout=25)
        try:
            c.request(method, path, None if body is None else json.dumps(body), {"X-Bridge-Token": "t"}); r = c.getresponse()
            return r.status, json.loads(r.read())
        finally: c.close()

    def raw(self, head: str, body: bytes, wait=True) -> bytes:
        s = socket.create_connection(("127.0.0.1", self.port), 5)
        s.sendall(f"POST /orders HTTP/1.1\r\nHost: x\r\nX-Bridge-Token: t\r\n{head}\r\n".encode() + body)
        got = b""
        if wait: s.settimeout(5); got = s.recv(400)
        s.close(); return got

    def test_abrir_y_cerrar(self):
        ib = FakeIB(); self.start(ib)
        code, r = self.ask("POST", "/orders", order()); self.assertEqual((code, r["state"], r["credit"], r["received"]), (200, "filled", 1.25, True))
        ib._positions, ib.price = holding(), Decimal("1.86")
        code, r = self.ask("POST", "/orders", order(ref=REF2, legs=CLOSE, credit=-1.86, closing=True))
        self.assertEqual((code, r["state"], r["credit"], len(ib.sent)), (200, "filled", -1.86, 2))

    def test_el_tope_diario_no_impide_cerrar(self):
        ib = FakeIB(); b = self.start(ib); ib._positions, ib.price = holding(), Decimal("1.86")
        for i in range(8): b.ledger[f"GCT-{i:012x}"] = {"state": "cancelled", "day": b.today()}
        self.assertEqual(self.ask("POST", "/orders", order())[1]["state"], "rejected")
        self.assertEqual(self.ask("POST", "/orders", order(ref=REF2, legs=CLOSE, credit=-1.86, closing=True))[1]["state"], "filled")

    def test_sin_tamano_no_sale_y_se_nota(self):
        """El formato del 28/12: en partes y sin Content-Length."""
        body = json.dumps(order()).encode(); self.start(FakeIB())
        got = self.raw("Transfer-Encoding: chunked\r\nContent-Type: application/json\r\n", b"%x\r\n%s\r\n0\r\n\r\n" % (len(body), body))
        self.assertIn(b"404", got); self.assertEqual(self.ib.sent, []); self.assertEqual(self.b.ledger, {})

    def test_respuesta_perdida_no_duplica(self):
        ib = FakeIB(); self.start(ib); body = json.dumps(order()).encode()
        self.raw(f"Content-Length: {len(body)}\r\n", body, wait=False)   # el pedido entró y nadie escuchó la respuesta
        for _ in range(100):
            if self.b.ledger.get(REF, {}).get("state") == "filled": break
            time.sleep(0.05)
        self.assertEqual(self.ask("GET", f"/orders/{REF}")[1]["state"], "filled")
        self.assertEqual(self.ask("POST", "/orders", order())[1]["state"], "filled"); self.assertEqual(len(ib.sent), 1)

    def test_dos_pedidos_a_la_vez(self):
        ib = FakeIB(status="Submitted"); self.start(ib); out = []
        def go(ref): out.append(self.ask("POST", "/orders", order(ref=ref))[1])
        module.BUDGET["submit"], was = 3, module.BUDGET["submit"]
        try:
            ts = [threading.Thread(target=go, args=(x,)) for x in (REF, REF2)]; [t.start() for t in ts]; [t.join() for t in ts]
        finally: module.BUDGET["submit"] = was
        self.assertEqual(len(ib.sent), 1); self.assertEqual(sorted(r["state"] for r in out), ["rejected", "working"])

    def test_reinicio_y_ejecucion_tardia(self):
        """Quedó anotada sin respuesta, el puente se reinicia y IBKR informa después."""
        b = self.start(FakeIB()); b.save(REF, order=module.validate(order()), state="unknown", day=b.today(), sentAt=datetime.now(timezone.utc).isoformat())
        ib = FakeIB(); self.start(ib)
        r = self.ask("GET", f"/orders/{REF}")[1]; self.assertEqual((r["state"], r["received"], ib.sent), ("unknown", True, []))
        ib.executions = done(); r = self.ask("GET", f"/orders/{REF}")[1]; self.assertEqual(r["state"], "unknown")   # recién buscó: no insiste con TWS
        self.b.searched.clear(); r = self.ask("GET", f"/orders/{REF}")[1]; self.assertEqual((r["state"], r["credit"]), ("filled", 1.23)); self.assertEqual(ib.sent, [])

    def test_una_ejecucion_despues_de_cancelada_la_reabre(self):
        b = self.start(FakeIB()); b.save(REF, order=module.validate(order()), state="cancelled", day=b.today(), sentAt=datetime.now(timezone.utc).isoformat())
        self.assertEqual(self.ask("GET", f"/orders/{REF}")[1]["state"], "cancelled")
        self.ib.executions = done(); self.ib.fills = lambda: done()
        r = self.ask("GET", f"/orders/{REF}")[1]; self.assertEqual((r["state"], r["credit"], len(r["fills"])), ("filled", 1.23, 4)); self.assertEqual(self.ib.sent, [])

    def test_sin_conexion_no_reabre_y_consultar_no_reescribe(self):
        b = self.start(FakeIB()); b.save(REF, order=module.validate(order()), state="cancelled", day=b.today(), sentAt=datetime.now(timezone.utc).isoformat())
        self.ib.executions = done(); self.ib.fills = lambda: done(); b.keep_fills(); self.ib.up = False
        self.assertEqual(self.ask("GET", f"/orders/{REF}")[1]["state"], "cancelled")   # no queda una orden sin resolver que trabe los cierres
        self.ib.up = True; self.assertEqual(self.ask("GET", f"/orders/{REF}")[1]["state"], "filled")
        n = []; b.write_json = lambda *_: n.append(1); b.save(REF, state="filled"); self.assertEqual(n, [])

    def test_consultar_seguido_no_carga_a_tws(self):
        b = self.start(FakeIB()); b.save(REF, order=module.validate(order()), state="unknown", day=b.today(), sentAt=datetime.now(timezone.utc).isoformat())
        ib = FakeIB(); n = []; ib.reqExecutionsAsync = lambda: (n.append(1), _none())[1]; self.start(ib)
        for _ in range(10): self.ask("GET", f"/orders/{REF}")
        self.assertEqual(len(n), 1)

    def test_parcial_rechazo_y_cancelacion_que_llega_tarde(self):
        ib = FakeIB(status="Submitted"); b = self.start(ib); module.BUDGET["submit"], was = 3, module.BUDGET["submit"]
        try: self.assertEqual(self.ask("POST", "/orders", order())[1]["state"], "working")
        finally: module.BUDGET["submit"] = was
        ib.race = Decimal("-1.24"); r = self.ask("POST", f"/orders/{REF}/cancel")[1]; self.assertEqual((r["state"], r["credit"]), ("filled", 1.24))   # se ejecutó antes que la cancelación
        self.assertEqual(self.ask("POST", "/orders", order(ref=REF2, credit=0.01))[1]["state"], "rejected")
        b.save("GCT-bbbbbbbbbbbb", order=module.validate(order(ref="GCT-bbbbbbbbbbbb")), state="unknown", day=b.today()); ib.executions = done(ref="GCT-bbbbbbbbbbbb")[:2]
        self.assertEqual(self.ask("GET", "/orders/GCT-bbbbbbbbbbbb")[1]["state"], "partial")

    def test_la_comision_llega_despues_y_se_vuelve_a_pedir(self):
        ib = FakeIB(); rows = done(); ib.fills = lambda: rows; self.start(ib)
        self.ask("POST", "/orders", order()); r = self.ask("GET", f"/orders/{REF}")[1]
        self.assertEqual((len(r["fills"]), {x["commission"] for x in r["fills"]}), (4, {None}))
        rows[:] = done(fee=Decimal("0.6618")); r = self.ask("GET", f"/orders/{REF}")[1]
        self.assertEqual([(x["commission"], x["currency"]) for x in r["fills"]], [(0.6618, "USD")] * 4)
        self.start(FakeIB()); self.assertEqual(len(self.ask("GET", f"/orders/{REF}")[1]["fills"]), 4)   # tras reiniciar siguen

    def test_un_cierre_que_nunca_llego_al_puente_se_destraba_con_la_posicion_en_la_cuenta(self):
        """La API anotó el cierre y el pedido se perdió antes del puente: la posición sigue ahí y hay que poder cerrarla."""
        ib = FakeIB(); self.start(ib); self.ask("POST", "/orders", order()); ib._positions, ib.price = holding(), Decimal("1.86")
        self.start(ib); r = self.ask("POST", f"/orders/{REF2}/resolve", self.told(True))[1]; self.assertEqual(r["state"], "rejected"); self.assertIsNone(r["doubt"])
        r = self.ask("POST", "/orders", order(ref="GCT-cccccccccccc", legs=CLOSE, credit=-1.86, closing=True))[1]; self.assertEqual((r["state"], len(ib.sent)), ("filled", 2))

    @staticmethod
    def told(closing, days=0): return {"closing": closing, "sentAt": (datetime.now(timezone.utc) - timedelta(days=days)).isoformat()}

    def test_una_orden_que_el_puente_no_registra_solo_se_niega_si_consta(self):
        """Apertura o cierre, de hoy o de otra rueda, con o sin opciones en la cuenta. `duda`: termina, pero la API frena hasta que el trader lo revise."""
        ib = FakeIB(); self.start(ib); self.ask("POST", "/orders", order())   # el registro existe y no tiene la otra
        for closing, days, held, want in ((False, 0, False, "nunca"), (False, 0, True, "espera"), (False, 1, False, "duda"), (False, 1, True, "espera"),
                                          (True, 0, False, "nunca"), (True, 0, True, "nunca"), (True, 1, False, "duda"), (True, 1, True, "duda")):
            with self.subTest(cierre=closing, dias=days, opciones=held):
                ib._positions = holding() if held else []; r = self.ask("POST", f"/orders/{REF2}/resolve", self.told(closing, days))[1]
                self.assertEqual("espera" if r["state"] == "unknown" else "duda" if r["doubt"] else "nunca", want)
        # Una API anterior no dice qué orden era: no se afirma nada.
        ib._positions = holding(); self.assertEqual(self.ask("POST", f"/orders/{REF2}/resolve")[1]["state"], "unknown")
        ib._positions = []; self.assertTrue(self.ask("POST", f"/orders/{REF2}/resolve")[1]["doubt"])

    def test_dice_si_leyo_conectado_a_ibkr_y_relee_despues_de_un_corte(self):
        ib = FakeIB(); self.start(ib); self.ask("POST", "/orders", order()); live = lambda: self.ask("GET", f"/orders/{REF}")[1]["live"]; self.assertTrue(live())
        with mock.patch.object(ib, "isConnected", return_value=False): self.assertFalse(live())
        self.b.on_error(-1, 1100, ""); self.assertFalse(live())   # TWS abierto, sin IBKR
        self.b.on_error(-1, 1102, ""); asked = []; real = ib.reqExecutionsAsync
        async def again(): asked.append(1); return await real()
        with mock.patch.object(ib, "reqExecutionsAsync", again): self.assertTrue(live()); self.assertTrue(live())
        self.assertEqual(len(asked), 1)
        with mock.patch.object(self.b, "write_json", side_effect=OSError), mock.patch.object(ib, "fills", lambda: done(ref=REF, fee=9.0), create=True): self.assertFalse(live())

    def test_no_se_da_por_no_enviada_si_ibkr_la_conoce(self):
        ib = FakeIB(); self.start(ib); self.ask("POST", "/orders", order()); ib._positions = holding()
        ib.completed = [NS(contract=NS(symbol="SPY"), order=NS(orderRef=REF2, lmtPrice=1.86), orderStatus=NS(status="Filled", filled=1))]
        self.assertEqual(self.ask("POST", f"/orders/{REF2}/resolve")[1]["state"], "unknown")
        ib.completed, ib.executions = [], done(CLOSE, REF2); self.assertEqual(self.ask("POST", f"/orders/{REF2}/resolve")[1]["state"], "unknown")

    def test_una_pata_corregida_por_ibkr_no_deja_la_orden_parcial(self):
        """IBKR reemplaza una ejecución por otra: son cuatro patas, no cinco, y vale el precio nuevo."""
        b = self.start(FakeIB()); b.save(REF, order=module.validate(order()), state="unknown", day=b.today(), sentAt=datetime.now(timezone.utc).isoformat())
        rows = done(); fixed = done()[0]; fixed.execution.execId, fixed.execution.price = rows[0].execution.execId[:-1] + "2", 4.13; rows.append(fixed)
        self.ib.executions = rows; self.ib.fills = lambda: rows
        r = self.ask("GET", f"/orders/{REF}")[1]; self.assertEqual((r["state"], r["credit"]), ("filled", 1.24)); self.assertEqual(sum(not x["replacedBy"] for x in r["fills"]), 4)


async def _none(): return []

if __name__ == "__main__": unittest.main()
