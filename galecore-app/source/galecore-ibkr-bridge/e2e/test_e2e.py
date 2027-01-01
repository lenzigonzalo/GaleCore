"""Prueba integral de Trading en IBKR Paper, por red: la API y el puente verdaderos contra un IBKR de mentira.

    dotnet build host/Host.csproj -c Release -m:1
    python -m unittest test_e2e            (desde esta carpeta, con el Python del puente)

No toca TWS, la base, Tastytrade ni los puertos de uso: puertos libres y una carpeta temporal por caso. Los precios, la hora y la identidad son de
mentira (host/Host.cs). «Reiniciar» la API es matar el proceso; reiniciar el puente es armarlo de nuevo con lo que quedó en disco.
"""
import asyncio, http.client, json, os, shutil, socket, subprocess, sys, tempfile, threading, time, unittest
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
from decimal import Decimal
from http.server import ThreadingHTTPServer
from pathlib import Path
from types import SimpleNamespace as NS
AQUI = Path(__file__).resolve().parent; sys.path.insert(0, str(AQUI.parent))
import bridge as module
from bridge import Bridge, make_handler
from fake_ibkr import CLOSE, OPEN

HOST = AQUI / "host" / "bin" / "Release" / "net8.0" / "Host.dll"
YO, OTRO = "11111111-1111-1111-1111-111111111111", "22222222-2222-2222-2222-222222222222"
VENCE = "2027-02-05"
PATAS = [{"side": s, "type": t, "strike": k} for s, t, k in (("SELL", "P", 705), ("BUY", "P", 700), ("SELL", "C", 763), ("BUY", "C", 768))]
ORDEN = {"structure": "iron_condor", "expiration": VENCE, "legs": PATAS, "summary": "Caso de prueba", "invalidIf": "Sale del rango"}
INICIO = datetime(2026, 12, 28, 15, 19, 0, tzinfo=timezone.utc)
module.RESOLVE_AFTER = timedelta(0)   # la API ya exige dos minutos, con la hora de la prueba; el puente usa la real


def libre() -> int:
    with socket.socket() as s: s.bind(("127.0.0.1", 0)); return s.getsockname()[1]


class Cuenta:
    """Lo que vive en IBKR: sobrevive a los reinicios del puente."""
    def __init__(self): self.pos, self.fills, self.live, self.done, self.sent, self.shares, self.wait, self.fees, self.online = {}, [], [], [], [], 0, 0.0, True, True

    def ejecutar(self, t, legs=None):
        """Ejecuta la orden, entera o sólo algunas patas."""
        self.at = time.time()
        closing, prices = t.closing, CLOSE if t.closing else OPEN; rows = []
        for i, l in enumerate(t.contract.comboLegs):
            c = t.options[l.conId]; key = (c.right[:1], float(c.strike))
            if legs and key not in legs: continue
            price, fee = prices[key]; n = Decimal(1 if l.action == "BUY" else -1)
            rows.append(NS(contract=NS(symbol="SPY", secType="OPT", right=key[0], strike=key[1], lastTradeDateOrContractMonth=c.lastTradeDateOrContractMonth), fee=fee, commissionReport=NS(execId="", commissionAndFees=None, currency=""),
                           execution=NS(execId=f"{t.order.orderRef[-4:]}.{i}.01", orderRef=t.order.orderRef, price=price, shares=Decimal(1), side="BOT" if n > 0 else "SLD", time=datetime.now(timezone.utc), permId=len(self.sent), cumQty=Decimal(1))))
            self.pos[key] = self.pos.get(key, 0) + n
            if not self.pos[key]: del self.pos[key]
        self.fills += rows
        if self.fees: self.comisiones()
        if not legs:
            t.orderStatus.remaining, t.orderStatus.filled = 0, 1; t.orderStatus.avgFillPrice = sum(Decimal(str(f.execution.price)) * (1 if f.execution.side == "BOT" else -1) for f in rows); t.orderStatus.status = "Filled"
            if t in self.live: self.live.remove(t); self.done.append(t)

    def comisiones(self):
        for f in self.fills: f.commissionReport = NS(execId=f.execution.execId, commissionAndFees=f.fee, currency="USD")

    def corregir(self, right, strike, price):
        """IBKR reemplaza una ejecución: otra con el mismo identificador y distinto final."""
        old = next(f for f in self.fills if (f.contract.right, f.contract.strike) == (right, strike)); x = NS(**vars(old.execution)); x.execId, x.price = x.execId[:-1] + "2", price
        self.fills.append(NS(contract=old.contract, fee=old.fee, execution=x, commissionReport=NS(execId=x.execId, commissionAndFees=old.fee, currency="USD")))


class Sesion:
    """La conexión de un puente con esa cuenta: al reiniciar, ib_async sólo conoce lo que IBKR le vuelve a contar."""
    def __init__(self, c: Cuenta): self.c, self.mine, self.options, self.known = c, [], {}, []
    def isConnected(self): return self.c.online
    def managedAccounts(self): return ["DU1234567"]
    async def reqPositionsAsync(self):
        rows = [NS(account="DU1234567", position=Decimal(n), avgCost=100.0, contract=NS(symbol="SPY", secType="OPT", right=r, strike=k, lastTradeDateOrContractMonth="20270205")) for (r, k), n in self.c.pos.items()]
        return rows + ([NS(account="DU1234567", position=Decimal(self.c.shares), avgCost=700.0, contract=NS(symbol="SPY", secType="STK", right="", strike=0.0, lastTradeDateOrContractMonth=""))] if self.c.shares else [])
    async def reqAllOpenOrdersAsync(self): return list(self.c.live)
    async def reqExecutionsAsync(self): return list(self.c.fills)
    async def reqCompletedOrdersAsync(self, _): return list(self.c.done)
    def trades(self): return list(self.mine)
    def fills(self):
        if self.c.online: self.known = list(self.c.fills)
        return self.known   # sin conexión, lo último que se supo
    async def qualifyContractsAsync(self, *cs):
        for c in cs: c.conId = int(c.strike * 10) + (c.right == "C"); self.options[c.conId] = c
        return list(cs)
    def placeOrder(self, contract, o):
        self.c.sent.append(o); o.orderId = len(self.c.sent)
        t = NS(contract=contract, order=o, log=[], fills=[], options=dict(self.options), closing=bool(self.c.pos), orderStatus=NS(status="PendingSubmit", remaining=1, filled=0, avgFillPrice=0))
        self.c.live.append(t); self.mine.append(t)
        if self.c.wait is not None: threading.Timer(self.c.wait, self.c.ejecutar, (t,)).start()
        return t
    def cancelOrder(self, o):
        t = next(x for x in self.mine if x.order is o); t.orderStatus.status = "Cancelled"
        if t in self.c.live: self.c.live.remove(t); self.c.done.append(t)


def ajena(): return NS(contract=NS(symbol="SPY"), log=[], fills=[], order=NS(orderRef="", account="DU1234567", lmtPrice=1.0), orderStatus=NS(status="Submitted"))


class Integral(unittest.TestCase):
    foto: list[str] = []   # carpeta con una foto de precios verdaderos: la usa banco.py
    def setUp(self):
        self.assertTrue(HOST.exists(), "falta compilar host/Host.csproj")
        self.dir = Path(tempfile.mkdtemp(prefix="gc-e2e-")); self.paper = self.dir / "paper"; self.paper.mkdir(); (self.paper / "ibkr-account.txt").write_text("DU1234567"); (self.paper / "bridge.token").write_text("prueba")
        self.api_port, self.bridge_port = libre(), libre(); self.cuenta, self.corte = Cuenta(), None; self.now, self.api, self.server = INICIO, None, None
        self.dueno = YO   # Trade:PaperOwner; vacío, el dueño sale de la bitácora
        self.loop = asyncio.new_event_loop(); threading.Thread(target=self.loop.run_forever, daemon=True).start()
        self.puente(); self.arrancar(); self.put("/App/Trade/Paper/Switch", {"enabled": False, "broker": "ibkr-paper"})

    def tearDown(self):
        self.matar(); self.apagar_puente(); self.loop.call_soon_threadsafe(self.loop.stop); shutil.rmtree(self.dir, ignore_errors=True)

    # --- procesos
    def apagar_puente(self):
        if self.server: self.server.shutdown(); self.server.server_close(); self.server = None

    def puente(self):
        self.apagar_puente()
        async def make(): return Bridge(Sesion(self.cuenta), self.paper, 7497, today=lambda: self.now.date().isoformat())
        self.b = asyncio.run_coroutine_threadsafe(make(), self.loop).result(5); base, test = make_handler(self.b, self.loop, "prueba"), self
        class Corta(base):
            """`antes`: el pedido se pierde sin llegar al puente. `despues`: el puente lo procesa y se pierde la respuesta."""
            def do_POST(self):
                how = test.corte if self.path == "/orders" else None
                if how == "antes": self.close_connection = True; self.connection.shutdown(socket.SHUT_RDWR); return
                if how == "despues": self.reply = lambda *_: self.connection.shutdown(socket.SHUT_RDWR)
                self.handle_request()
        # POSIX conserva el puerto en TIME_WAIT al reiniciar; Windows mantiene la exclusividad.
        ThreadingHTTPServer.allow_reuse_address = os.name != "nt"
        self.server = ThreadingHTTPServer(("127.0.0.1", self.bridge_port), Corta); threading.Thread(target=self.server.serve_forever, daemon=True).start()

    def arrancar(self):
        self.log = open(self.dir / "api.log", "ab"); env = {k: v for k, v in os.environ.items() if not k.upper().startswith(("ASPNETCORE", "CONNECTIONSTRINGS", "TRADE", "GC_E2E"))}; env["GC_E2E_DUENO"] = self.dueno
        self.api = subprocess.Popen(["dotnet", str(HOST), str(self.api_port), str(self.dir), f"http://127.0.0.1:{self.bridge_port}", self.now.isoformat(), *self.foto], stdout=self.log, stderr=subprocess.STDOUT, env=env); self.t0 = time.time()
        for _ in range(150):
            try: self.pide("GET", "/App/Trade/Paper"); return
            except OSError: self.assertIsNone(self.api.poll(), "la API no arrancó: " + (self.dir / "api.log").read_text("utf-8", "replace")[-1500:]); time.sleep(0.2)
        self.fail("la API no contestó")

    def matar(self):
        if self.api: self.now += timedelta(seconds=time.time() - self.t0); self.api.kill(); self.api.wait(10); self.log.close(); self.api = None

    def reiniciar_todo(self): self.matar(); self.puente(); self.arrancar()

    # --- pedidos
    def pide(self, method, path, body=None, who=YO):
        c = http.client.HTTPConnection("127.0.0.1", self.api_port, timeout=60)
        try:
            c.request(method, path, None if body is None else json.dumps(body), {"Content-Type": "application/json", **({"X-Persona": who} if who else {})}); r = c.getresponse(); raw = r.read()
            return r.status, json.loads(raw) if raw else None
        finally: c.close()

    def put(self, path, body=None, code=200, who=YO):
        got, r = self.pide("POST", path, body if body is not None else {}, who); self.assertEqual(got, code, r); return r

    def ver(self): return self.pide("GET", "/App/Trade/Paper")[1]
    def libro(self): return self.ver()["book"]
    def correr(self): return self.put("/App/Trade/Paper/Run")
    def perilla(self, advance=0, **k): self.now += timedelta(seconds=advance); self.put("/prueba", {"advanceSeconds": advance, **k})
    def preparar(self): return self.put("/App/Trade/Paper/Ticket", ORDEN)["book"]["ticket"]["id"]
    def confirmar(self, ticket, code=200): return self.put(f"/App/Trade/Paper/Ticket/{ticket}/Confirm", code=code)
    def cerrar(self): p = self.libro()["open"]["position"]["positionId"]; return self.put(f"/App/Trade/Paper/Position/{p}/Close")["book"]["ticket"]["id"]
    def capital(self, who=YO): return self.pide("GET", "/App/Trade/Desk", who=who)[1]["capital"]
    def renglones(self): return [json.loads(l) for l in (self.paper / "evidence.jsonl").read_text("utf-8").splitlines()]

    def hasta(self, ok, seconds=30, run=True, what=""):
        end = time.time() + seconds
        while True:
            b = self.correr()["book"] if run else self.libro()
            if ok(b): return b
            self.assertLess(time.time(), end, "no llegó: " + what); time.sleep(1)

    def abierta(self): self.confirmar(self.preparar()); return self.hasta(lambda b: b["open"], what="abrir")["open"]

    # --- recorridos
    def test_01_el_condor_completo_con_el_reloj_de_la_api(self):
        """Sin apretar nada: el reloj de la API encuentra la ejecución, valúa, cierra con la comisión tarde y todo sobrevive a un reinicio."""
        self.cuenta.wait, self.cuenta.fees = 12, False; time.sleep(41)   # el reloj de la API espera 40 s al arrancar
        ticket = self.preparar(); self.confirmar(ticket); v = self.ver()
        self.assertEqual((v["book"]["pending"]["state"], v["possibleRiskUsd"]), ("received", 344.2))
        b = self.hasta(lambda b: b["open"], 20, run=False, what="que el reloj vea la apertura"); took = time.time() - self.cuenta.at; self.assertLess(took, 5); p = b["open"]["position"]
        self.assertEqual((p["entryCredit"], [l["entryPrice"] for l in p["legs"]]), (1.62, [4.71, 4.12, 3.34, 2.31]))
        self.hasta(lambda b: b["open"]["position"]["lastValuedAt"], 20, run=False, what="la primera valuación"); self.cuenta.comisiones()
        self.perilla(700, closing=True); self.cuenta.fees = False; self.confirmar(self.cerrar()); b = self.hasta(lambda b: b["closed"], 25, run=False, what="el cierre"); x = b["closed"][0]
        self.assertEqual((x["position"]["exitDebit"], x["costs"]["final"]), (1.86, False)); self.cuenta.comisiones()
        x = self.hasta(lambda b: b["closed"][0]["costs"]["final"], 30, run=False, what="la comisión")["closed"][0]
        self.assertEqual((x["position"]["realizedPnl"], x["costs"]["totalUsd"], [l["exitPrice"] for l in x["position"]["legs"]]), (-29.32, 5.32, [4.93, 4.21, 3.36, 2.22]))
        self.assertEqual((self.capital()["equityUsd"], self.capital()["realizedUsd"], len(self.cuenta.sent)), (9970.68, -29.32, 2))
        self.reiniciar_todo(); v = self.ver(); self.assertEqual((v["results"]["realizedUsd"], self.capital()["equityUsd"], v["book"]["open"], v["book"]["pending"]), (-29.32, 9970.68, None, None))
        self.perilla(180); self.assertEqual(self.ver()["account"]["state"], "igual")
        rows = self.renglones(); self.assertEqual([r["moment"] for r in rows if r["moment"] not in ("costos", "seguimiento", "evaluar salida")], ["decidir", "enviar", "ejecutar", "abrir", "preparar cierre", "cerrar", "ejecutar"])
        done = rows[-1]; self.assertIsNotNone(done["dates"]["executedAt"]); self.assertEqual((done["dates"]["methodLimit"], done["links"]["resultId"], done["signals"]["executed"]), ("2027-01-15", done["positionId"], True))
        self.assertTrue(all(r["quality"]["state"] == "completa" for r in rows if r["legs"])); print(f"\n  apertura vista {took:.1f} s después de ejecutarse; bytes por renglón:", [(r["moment"], len(l.encode())) for r, l in zip(rows, (self.paper / "evidence.jsonl").read_text("utf-8").splitlines())])

    def test_02_dos_confirmaciones_a_la_vez_mandan_una(self):
        ticket = self.preparar()
        with ThreadPoolExecutor(6) as pool: codes = sorted(r[0] for r in pool.map(lambda i: self.pide("POST", f"/App/Trade/Paper/Ticket/{ticket}/Confirm", {}, YO if i % 2 else OTRO), range(6)))
        self.assertEqual((codes, len(self.cuenta.sent)), ([200] + [403] * 3 + [409] * 2, 1))   # la otra persona ni siquiera llega al libro

    def test_03_se_pierde_la_respuesta_del_cierre_y_se_reinicia_todo(self):
        self.abierta(); self.perilla(180, closing=True); ticket = self.cerrar(); self.corte = "despues"; self.confirmar(ticket, code=200); self.assertEqual(self.libro()["pending"]["kind"], "close")
        self.corte = None; self.reiniciar_todo(); x = self.hasta(lambda b: b["closed"], what="recuperar el cierre")["closed"][0]
        self.assertEqual((x["position"]["realizedPnl"], len(self.cuenta.sent), self.cuenta.pos), (-29.32, 2, {}))

    def test_04_el_cierre_no_llega_al_puente_y_se_puede_volver_a_cerrar(self):
        self.abierta(); self.perilla(180, closing=True); ticket = self.cerrar(); self.corte = "antes"; self.confirmar(ticket); b = self.libro(); self.assertEqual((b["pending"]["kind"], b["pending"]["state"]), ("close", "unknown"))
        self.corte = None; self.reiniciar_todo(); b = self.correr()["book"]; self.assertIsNotNone(b["open"]); ref = b["pending"]["ref"]   # no se afirma nada solo
        self.perilla(130, closing=True); b = self.put(f"/App/Trade/Paper/Order/{ref}/Resolve")["book"]; self.assertIsNone(b["pending"]); self.assertIsNotNone(b["open"]); self.assertEqual(len(self.cuenta.sent), 1)
        self.confirmar(self.cerrar()); x = self.hasta(lambda b: b["closed"], what="cerrar")["closed"][0]; self.assertEqual((x["position"]["realizedPnl"], len(self.cuenta.sent)), (-29.32, 2))

    def test_05_se_ejecuta_despues_de_cancelada(self):
        self.cuenta.wait = None; self.confirmar(self.preparar()); ref = self.libro()["pending"]["ref"]; b = self.put(f"/App/Trade/Paper/Order/{ref}/Cancel")["book"]; self.assertEqual((b["pending"], b["open"], len(b["watched"])), (None, None, 1))
        self.cuenta.ejecutar(self.cuenta.done[0]); b = self.hasta(lambda b: b["open"], what="la ejecución tardía"); self.assertEqual((b["open"]["position"]["entryCredit"], b["watched"], len(self.cuenta.sent)), (1.62, [], 1))

    def test_06_patas_sueltas_frenan_y_el_resultado_se_carga_a_mano(self):
        self.cuenta.wait = None; self.confirmar(self.preparar()); t = self.cuenta.live[0]; self.cuenta.ejecutar(t, legs=[("P", 705.0), ("P", 700.0)]); t.orderStatus.status = "Cancelled"; t.orderStatus.filled = 1; self.cuenta.live.clear(); self.cuenta.done.append(t); t.fills = [f for f in self.cuenta.fills]
        v = self.correr(); self.assertEqual((v["book"]["pending"]["state"], v["book"]["blocked"]["state"], v["possibleRiskUsd"]), ("partial", "parcial", 344.2)); ref = v["book"]["pending"]["ref"]
        self.pide("POST", "/App/Trade/Paper/Ticket", ORDEN); self.assertEqual(len(self.cuenta.sent), 1)
        self.perilla(130); self.put(f"/App/Trade/Paper/Order/{ref}/Resolve", code=409); self.cuenta.pos.clear()   # el trader las cerró en TWS
        v = self.put(f"/App/Trade/Paper/Order/{ref}/Resolve"); b = v["book"]; self.assertEqual((b["pending"], b["blocked"]["state"]), (None, "sin_comprobar")); seen = b["blocked"]["at"]
        self.put("/App/Trade/Paper/Unblock", {"seenAt": seen}, code=409); v = self.put("/App/Trade/Paper/Unblock", {"seenAt": seen, "resultMissing": True, "pnlUsd": -18.4, "note": "Puts cerradas en TWS a mano"}); self.assertEqual((v["book"]["blocked"], v["results"]["realizedUsd"]), (None, -18.4))

    def test_07_una_orden_cargada_a_mano_en_tws_frena_el_envio(self):
        ticket = self.preparar(); self.cuenta.live.append(ajena()); r = self.confirmar(ticket, code=409); self.assertIn("orden viva de SPY", r["error"]); self.assertEqual(self.cuenta.sent, []); self.assertEqual(self.ver()["book"]["blocked"]["state"], "orden_ajena")

    def test_08_asignacion_con_acciones_hasta_el_resultado(self):
        p = self.abierta()["position"]["positionId"]; self.perilla(180); del self.cuenta.pos[("P", 705.0)]; self.cuenta.shares = 100
        v = self.correr(); self.assertEqual((v["book"]["blocked"]["state"], v["account"]["state"], v["openState"]["canClose"]), ("acciones", "acciones", False)); self.put(f"/App/Trade/Paper/Position/{p}/Close", code=409); self.assertEqual(len(self.cuenta.sent), 1)
        self.cuenta.pos.clear(); self.cuenta.shares = 0; v = self.put(f"/App/Trade/Paper/Position/{p}/ClosedOutside", {}); self.assertEqual((v["unpricedCloses"], v["results"]["realizedUsd"], self.capital()["equityUsd"]), (1, 0, None))
        self.put(f"/App/Trade/Paper/Closed/{p}/Price", {"pnlUsd": -340, "note": "Asignación y venta de acciones según TWS"}); self.assertEqual(self.ver()["results"]["realizedUsd"], -340)

    def test_09_ibkr_corrige_despues_del_resultado_definitivo(self):
        self.abierta(); self.perilla(180, closing=True); self.confirmar(self.cerrar()); self.assertEqual(self.hasta(lambda b: b["closed"] and b["closed"][0]["costs"]["final"], what="cerrar")["closed"][0]["position"]["realizedPnl"], -29.32)
        self.cuenta.corregir("P", 705.0, 4.72); self.perilla(6 * 3600); x = self.hasta(lambda b: b["closed"][0]["entry"]["reviewedAt"], what="el repaso")["closed"][0]; self.assertEqual((x["position"]["entryCredit"], x["position"]["realizedPnl"]), (1.63, -28.32))

    def test_12_el_repaso_con_tws_cerrado_no_se_da_por_hecho(self):
        self.abierta(); self.perilla(180, closing=True); self.confirmar(self.cerrar()); self.hasta(lambda b: b["closed"] and b["closed"][0]["costs"]["final"], what="cerrar")
        self.cuenta.online = False; self.cuenta.corregir("P", 705.0, 4.72); self.perilla(6 * 3600); x = self.correr()["book"]["closed"][0]; self.assertEqual((x["position"]["realizedPnl"], x["entry"]["reviewedAt"]), (-29.32, None))
        self.cuenta.online = True; x = self.hasta(lambda b: b["closed"][0]["entry"]["reviewedAt"], what="el repaso")["closed"][0]; self.assertEqual(x["position"]["realizedPnl"], -28.32)

    def test_13_apertura_de_ayer_que_el_puente_no_registra(self):
        """Se ejecutó y se perdieron la respuesta y el renglón del puente. IBKR ya no la informa: sigue en duda hasta cargar el resultado."""
        self.corte = "despues"; ticket = self.preparar(); self.confirmar(ticket); self.corte = None; time.sleep(1); self.assertTrue(self.cuenta.pos); ref = self.libro()["pending"]["ref"]
        self.matar(); f = self.paper / "ibkr-orders.json"; rows = json.loads(f.read_text("utf-8")); del rows[ref]; f.write_text(json.dumps(rows), "utf-8"); (self.paper / "ibkr-fills.json").unlink(missing_ok=True)
        self.cuenta.fills, self.cuenta.done = [], []; self.now += timedelta(days=1); self.puente(); self.arrancar()
        self.put(f"/App/Trade/Paper/Order/{ref}/Resolve", code=409); v = self.ver(); self.assertEqual((v["book"]["pending"]["ref"], v["possibleRiskUsd"]), (ref, 344.2))
        self.cuenta.pos.clear(); b = self.put(f"/App/Trade/Paper/Order/{ref}/Resolve")["book"]; self.assertEqual((b["pending"], b["blocked"]["state"]), (None, "sin_comprobar"))   # la cerró en TWS
        self.put("/App/Trade/Paper/Unblock", {"seenAt": b["blocked"]["at"]}, code=409); v = self.put("/App/Trade/Paper/Unblock", {"seenAt": b["blocked"]["at"], "resultMissing": True, "pnlUsd": -40, "note": "Cerrada en TWS a mano"})
        self.assertEqual((v["results"]["realizedUsd"], self.renglones()[-1]["moment"], self.renglones()[-1]["pnl"], len(self.cuenta.sent)), (-40, "resultado", -40, 1))

    def test_10_puente_apagado_y_sin_precios(self):
        self.abierta(); self.perilla(400, down=True); v = self.correr(); self.assertIn("precios", v["book"]["open"]["position"]["valuationProblems"][0]); self.assertEqual(self.renglones()[-1]["quality"]["state"], "sin_lectura")
        self.apagar_puente(); self.perilla(400, shock=3); v = self.correr(); self.assertEqual((v["account"]["state"], v["book"]["ticket"]), ("sin_confirmar", None)); self.assertIsNotNone(v["book"]["open"]["position"]["unrealizedPnl"])
        self.puente(); self.perilla(400, shock=3); b = self.correr()["book"]; self.assertIsNone(b["ticket"]); self.assertIn("stop_por_confirmar", [a["id"] for a in b["open"]["alerts"]])   # la primera lectura avisa
        b = self.hasta(lambda b: b["ticket"], what="confirmar el stop"); self.assertEqual(b["ticket"]["reason"], "STOP_LOSS")   # la segunda prepara el cierre; no lo manda
        self.assertEqual(len(self.cuenta.sent), 1)

    def test_11_una_clave_de_api_no_confirma_ni_cierra(self):
        ticket = self.preparar(); self.put(f"/App/Trade/Paper/Ticket/{ticket}/Confirm", code=403, who=None); self.assertEqual(self.cuenta.sent, [])


    def limite(self, ticket, credit, code=200, who=YO): return self.put(f"/App/Trade/Paper/Ticket/{ticket}/Limit", {"limitCredit": credit}, code, who)

    def test_14_limite_elegido_al_abrir_y_al_cerrar_con_su_costo(self):
        """Condor a un límite del trader, de punta a punta. IBKR recibe un precio negativo cuando se cobra y positivo cuando se paga."""
        first = self.preparar(); v = self.ver()["ticketState"]; self.assertEqual((v["cost"]["state"], v["cost"]["totalUsd"], v["cost"]["pctOfPremium"], v["cost"]["pctOfTarget"], v["limitRange"]), ("vigente", 17.2, 10.7, 21.4, {"min": 1.55, "max": 1.73, "step": 0.01}))
        for bad in (-1.62, 1.625, 162, 0): self.limite(first, bad, code=409)
        self.limite(first, 1.62, code=403, who=None); v = self.limite(first, 1.62); t = v["book"]["ticket"]; self.assertEqual((t["structure"]["credit"], t["structure"]["maxLoss"], v["ticketState"]["cost"]["limitChosen"], t["structure"]["naturalCredit"]), (1.62, 338, True, 1.61))
        self.confirmar(first, code=409); self.assertEqual(self.cuenta.sent, []); self.confirmar(t["id"]); p = self.hasta(lambda b: b["open"], what="abrir")["open"]; self.assertEqual((p["position"]["entryCredit"], float(self.cuenta.sent[0].lmtPrice), p["executionCost"]["entry"]["slipUsd"]), (1.62, -1.62, 5))
        self.perilla(180, closing=True); ticket = self.cerrar(); self.limite(ticket, 1.86, code=409); v = self.limite(ticket, -1.88); self.assertEqual((v["book"]["ticket"]["structure"]["credit"], v["ticketState"]["cost"]["summary"] is not None), (-1.88, True))
        self.confirmar(ticket, code=409); self.confirmar(v["book"]["ticket"]["id"]); x = self.hasta(lambda b: b["closed"] and b["closed"][0]["costs"]["final"], what="cerrar")["closed"][0]; c = x["executionCost"]
        self.assertEqual((float(self.cuenta.sent[1].lmtPrice), x["position"]["exitDebit"], x["position"]["realizedPnl"], len(self.cuenta.sent), self.libro()["blocked"]), (1.88, 1.86, -29.32, 2, None)); self.assertEqual((c["marketUsd"], c["slipUsd"], c["feesUsd"], c["netUsd"], c["exit"]["limitCredit"]), (-13, 11, 5.32, -29.32, -1.88))
        sent = [r for r in self.renglones() if r["moment"] in ("enviar", "cerrar")]; self.assertEqual([(r["limit"], r["limitChosen"], r["netAtMarket"]) for r in sent], [(1.62, True, 1.61), (-1.88, True, -1.86)])

    def test_15_un_limite_que_no_se_ejecuta_se_cancela_solo_y_no_se_reenvia(self):
        self.cuenta.wait = None; v = self.put("/App/Trade/Paper/Ticket", {**ORDEN, "limitCredit": 1.68}); self.confirmar(v["book"]["ticket"]["id"]); w = self.ver()["pendingState"]; self.assertEqual((w["limitCredit"], w["naturalCredit"], w["limitChosen"], w["kind"]), (1.68, 1.61, True, "open")); self.assertIsNotNone(w["cancelAt"])
        self.perilla(660); b = self.hasta(lambda b: b["pending"] is None, what="cancelar"); self.assertEqual((b["lastUnfilled"]["reason"], b["lastUnfilled"]["limitCredit"], b["open"], len(self.cuenta.sent)), ("sin_ejecutar_a_tiempo", 1.68, None, 1))
        self.perilla(60); self.correr(); self.assertEqual((len(self.cuenta.sent), self.cuenta.live, self.libro()["ticket"]), (1, [], None))

    # --- de quién es el libro
    def recorrer(self, ids: dict, cuerpos: dict | None = None):
        """Otra persona y la clave general, por todas las rutas que publica la API: lo que cambia el libro da 403 y ninguna respuesta nombra algo del dueño. Una ruta nueva entra sola."""
        antes, rutas, codigos = self.libro(), self.pide("GET", "/prueba/rutas")[1], {}
        P = "/App/Trade/Paper/"; idea = {"structure": "iron_condor", "summary": "otra", "invalidIf": "otra"}
        cuerpos = {P + "Ticket": {**idea, "expiration": VENCE, "legs": PATAS}, P + "Thesis": {**idea, "author": "otro", "delta": 0.2, "width": 5}, P + "Lesson": {"positionId": ids["posicion"], "text": "otra"}, P + "Settlement/Verify": {"spyClose": 700, "source": "otra"}, P + "Switch": {"enabled": True, "broker": "simulado"}, P + "Unblock": {"seenAt": "2026-12-28T15:00:00Z"}, **(cuerpos or {})}
        ajeno = [str(v) for v in ids.values()] + [ORDEN["summary"], ORDEN["invalidIf"], YO]
        for r in rutas:
            path = r["path"]
            for k, v in (("{reference}", ids["ref"]), ("{positionId}", ids["posicion"]), ("Ticket/{id}", "Ticket/" + ids["ticket"]), ("Position/{id}", "Position/" + ids["posicion"]), ("{id}", "x1")): path = path.replace(k, v)
            for who in (OTRO, None):
                code, body = self.pide(r["method"], path, None if r["method"] == "GET" else cuerpos.get(r["path"], {}), who); text = json.dumps(body, ensure_ascii=False); codigos.setdefault(f"{r['method']} {r['path']}", []).append(code)
                if r["method"] != "GET" and r["path"].startswith("/App/Trade/Paper"): self.assertEqual((code, body.get("code")), (403, "trade_not_owner" if who else "trade_person_required"), r)
                for x in ajeno: self.assertNotIn(x, text, r)
        for path in ("/App/Trade/Position/Review", "/App/Trade/Position/Review?id=" + ids["posicion"]): code, body = self.pide("GET", path, who=OTRO); self.assertEqual((code, body["code"]), (404, "trade_no_position"))
        self.assertEqual({k: v for k, v in self.libro().items() if k != "lastRunAt"}, {k: v for k, v in antes.items() if k != "lastRunAt"}); return codigos

    def test_16_otra_persona_no_ve_ni_toca_nada_por_ninguna_ruta(self):
        p = self.abierta(); self.perilla(180, closing=True); ticket = self.cerrar(); codes = self.recorrer({"posicion": p["position"]["positionId"], "ref": p["orderRef"], "ticket": ticket}); self.assertGreater(len(codes), 50)
        v = self.pide("GET", "/App/Trade/Paper", who=OTRO)[1]; self.assertEqual((v["access"]["mine"], v["access"]["text"], v["events"], v["brokers"], v["capabilities"]["open"]["can"]), (False, "Todavía no conectaste tu cuenta Paper.", [], [], False))
        d = self.pide("GET", "/App/Trade/Desk", who=OTRO)[1]; self.assertEqual((d["access"]["mine"], d["capital"]["positions"], d["capital"]["broker"]), (False, [], None)); self.assertEqual(len(self.cuenta.sent), 1)
        self.confirmar(ticket); self.hasta(lambda b: b["closed"], what="que cierre su dueño")

    def viejo(self, dueno=""):
        """Reinicia con el libro como lo dejaba la versión anterior: sin la clave del dueño."""
        self.matar(); f = self.paper / "book.json"; b = json.loads(f.read_text("utf-8")); b.pop("owner", None); raw = json.dumps(b).encode(); f.write_bytes(raw); self.dueno = dueno; self.puente(); self.arrancar(); return raw

    def test_17_un_libro_viejo_es_de_quien_confirmo_con_posicion_y_sin_ella(self):
        self.abierta(); raw = self.viejo(); v = self.ver(); self.assertTrue(v["access"]["mine"]); self.assertIsNotNone(v["book"]["open"]); self.assertEqual(self.pide("GET", "/App/Trade/Paper", who=OTRO)[1]["book"]["open"], None)
        self.perilla(180, closing=True); self.confirmar(self.cerrar()); self.hasta(lambda b: b["closed"], what="cerrar sin tocar la configuración"); self.assertEqual(self.libro()["owner"], YO)
        copias = list(self.paper.glob("book-antes-del-dueno-*.json")); self.assertEqual([c.read_bytes() for c in copias if c.read_bytes() == raw], [raw])
        self.viejo(); self.assertTrue(self.ver()["access"]["mine"]); self.assertEqual(self.pide("POST", "/App/Trade/Paper/Ticket", ORDEN, OTRO)[0], 403)

    def test_18_con_dos_que_confirmaron_se_resuelve_y_se_cierra(self):
        p = self.abierta()["position"]; j = self.paper / "journal.jsonl"; row = next(l for l in j.read_text("utf-8").splitlines() if "Confirmada por el trader" in l); j.write_text(j.read_text("utf-8") + row.replace(YO, OTRO) + "\n", "utf-8"); self.viejo()
        for who in (YO, OTRO):
            v = self.pide("GET", "/App/Trade/Paper", who=who)[1]; self.assertEqual((v["access"]["state"], v["book"]["open"]), ("sin_definir", None)); self.assertIn("setx Trade__PaperOwner " + who, v["access"]["step"]); self.assertIn("se cierra en TWS", v["access"]["text"])
            self.assertEqual(self.pide("POST", f"/App/Trade/Paper/Position/{p['positionId']}/Close", {}, who)[0], 403)
        self.perilla(400, closing=True); time.sleep(45); b = json.loads((self.paper / "book.json").read_text("utf-8")); self.assertIsNotNone(b["open"]["position"]["lastValuedAt"])   # el reloj la sigue
        self.viejo(YO); self.confirmar(self.cerrar()); self.hasta(lambda b: b["closed"], what="cerrar"); self.assertEqual((len(self.cuenta.sent), self.pide("GET", "/App/Trade/Paper", who=OTRO)[1]["access"]["mine"]), (2, False))

    def test_19_un_libro_sin_uso_no_es_del_primero_que_entra(self):
        self.viejo()
        for who in (YO, OTRO): self.assertEqual(self.pide("POST", "/App/Trade/Paper/Switch", {"enabled": False, "broker": "ibkr-paper"}, who)[0], 403); self.assertEqual(self.pide("GET", "/App/Trade/Paper", who=who)[1]["access"]["state"], "sin_definir")
        self.assertIsNone(json.loads((self.paper / "book.json").read_text("utf-8")).get("owner")); self.viejo(YO); self.preparar()

    def test_21_se_opera_sin_escribir_nada(self):
        """Ni idea ni invalidación: la fecha, el objetivo y el stop siguen siendo la regla de la posición."""
        v = self.put("/App/Trade/Paper/Ticket", {k: x for k, x in ORDEN.items() if k not in ("summary", "invalidIf")}); self.assertEqual(v["ticketState"]["exitPlan"]["effective"], "2027-01-15"); self.assertTrue(v["ticketState"]["canConfirm"])
        self.confirmar(v["book"]["ticket"]["id"]); o = self.hasta(lambda b: b["open"], what="abrir")["open"]; self.assertEqual((o["thesis"]["summary"], o["thesis"]["exit"]["value"], o["exitPlan"]["effective"]), ("", 21, "2027-01-15"))
        self.perilla(180, closing=True); self.confirmar(self.cerrar()); c = self.hasta(lambda b: b["closed"], what="cerrar")["closed"][0]; code, r = self.pide("GET", "/App/Trade/Position/Review?id=" + c["position"]["positionId"]); self.assertEqual(code, 200)
        ids = [x["id"] for x in r["closing"]["plan"]]; self.assertIn("fecha", ids); self.assertIn("stop", ids); self.assertNotIn("tesis", ids); self.assertNotIn("invalidacion", ids)

    def test_20_la_salida_se_elige_al_abrir_y_despues_solo_se_adelanta(self):
        """Parte del plazo, guardada en el libro: a los 21 días no pasa nada, se puede adelantar y no correr."""
        T, X = "/App/Trade/Paper/Ticket", "/App/Trade/Paper/Position/{}/Exit"
        for malo in ({"exitOn": VENCE}, {"exit": {"exitDte": 0}}, {"exit": {"termPct": 50}, "exitOn": "2027-01-12"}, {"exit": {"targetPct": 80, "exitDte": 10}}):
            code, body = self.pide("POST", T, {**ORDEN, **malo}); self.assertEqual((code, body["code"]), (409, "trade_rejected"), malo)
        v = self.put(T, {**ORDEN, "exit": {"termPct": 80}}); plan = v["ticketState"]["exitPlan"]; self.assertEqual((plan["effective"], plan["ruleText"]), ("2027-01-28", "al 80 % del plazo"))
        self.confirmar(v["book"]["ticket"]["id"]); o = self.hasta(lambda b: b["open"], what="abrir")["open"]; pid = o["position"]["positionId"]; self.assertEqual((o["thesis"]["exit"]["kind"], o["thesis"]["exit"]["on"], o["thesis"]["exit"]["name"]), ("plazo", "2027-01-28", "paper.salida_plazo"))
        for malo in ("2027-01-28", "2027-02-01", "2026-12-28"): self.assertEqual(self.pide("POST", X.format(pid), {"exitOn": malo})[0], 409, malo)
        self.assertEqual(self.pide("POST", X.format(pid), {"exitOn": "2027-01-12"}, OTRO)[0], 403)
        self.put(X.format(pid), {"exitOn": "2027-01-12"}); self.matar(); self.puente(); self.arrancar(); self.assertEqual(self.ver()["book"]["open"]["exitPlan"]["effective"], "2027-01-12")


if __name__ == "__main__": unittest.main()
