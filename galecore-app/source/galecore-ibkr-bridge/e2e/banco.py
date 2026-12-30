"""Banco de prueba de GaleCore Trade: la pantalla armada y la API verdadera, con una foto guardada de SPY y un IBKR de mentira. Todo queda en esta PC.

    python banco.py levantar DATOS PANTALLA     DATOS: carpeta con chain.json, daily.json y dividends.json · PANTALLA: carpeta build
    python banco.py apagar
    python banco.py caso '{"movePct": -2}'      mueve el mercado; lo que no se nombra vuelve a la foto
    python banco.py reiniciar                   apaga y prende la API y el puente, con el mismo libro
    python banco.py tardia                      ejecuta la última orden cancelada, como si IBKR avisara tarde
    python banco.py nuevo                       empieza de cero: libro, decisiones y hora

No usa TWS, la base, claves ni red: una orden sólo llega al IBKR de mentira, que la ejecuta cuando las puntas de la foto alcanzan el límite. Se apaga solo a las seis horas.
"""
import http.client, json, mimetypes, os, re, subprocess, sys, tempfile, threading, time, urllib.request
from datetime import datetime, timedelta, timezone
from decimal import Decimal
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from types import ModuleType, SimpleNamespace as NS

try: import ib_async
except ModuleNotFoundError:
    # Sin la biblioteca de IBKR el banco anda igual: contra el IBKR de mentira sólo hacen falta estos datos. El puente de verdad la exige.
    class Dato(NS):
        def __init__(self, *a, **k): super().__init__(**dict(zip(self.campos, a)), **k)
    m = sys.modules["ib_async"] = ModuleType("ib_async")
    for nombre, campos, fijos in (("LimitOrder", ("action", "totalQuantity", "lmtPrice"), {}), ("Contract", (), {}), ("ComboLeg", (), {}), ("Option", ("symbol", "lastTradeDateOrContractMonth", "strike", "right", "exchange"), {"secType": "OPT", "conId": 0})):
        setattr(m, nombre, type(nombre, (Dato,), {"campos": campos, "orderId": 0, "permId": 0, **fijos}))
import test_e2e as e2e

PUERTO, HORAS = int(os.environ.get("GC_BANCO_PUERTO", 3049)), 6   # otro puerto: dos bancos a la vez
VIVO, LOG = (Path(tempfile.gettempdir()) / f"galecore-banco-{PUERTO}.{x}" for x in ("json", "log"))
HORA = datetime(2026, 12, 28, 19, 0, tzinfo=timezone.utc)   # 14:00 de Nueva York: la foto es de 15:42 a 15:57, cuando Paper ya no abre operaciones
COMISION = 0.66
SESION = {"access_token": "prueba", "refresh_token": "prueba", "token_type": "bearer", "expires_in": 999999, "expires_at": 4102444800,
          "user": {"id": e2e.YO, "email": "prueba@banco.test", "aud": "authenticated", "app_metadata": {}, "user_metadata": {}, "created_at": "2026-01-01"}}


class Cuenta(e2e.Cuenta):
    """Ejecuta a las puntas de la foto y sólo si alcanzan el límite. `espera`: no ejecuta ni contesta. `puesta`: la da por recibida y no ejecuta. `parcial`: ejecuta sólo los puts y corta la orden."""
    def __init__(self): super().__init__(); self.banco, self.modo, self.venc = None, "", {}

    def ejecutar(self, t, legs=None):
        if self.modo in ("espera", "puesta") or t not in self.live:
            if t in self.live: threading.Timer(1, self.ejecutar, (t,)).start()
            return
        rows, exp = [], t.contract_exp; q = {(r["type"], r["strike"]): r for r in self.banco.pide("GET", f"/prueba/puntas?exp={exp}")[1]}; cost = 0.0
        for i, l in enumerate(t.contract.comboLegs):
            c = t.options[l.conId]; key = (c.right[:1], float(c.strike)); r = q[key]; price = r["ask"] if l.action == "BUY" else r["bid"]
            if price is None: threading.Timer(1, self.ejecutar, (t,)).start(); return
            n = 1 if l.action == "BUY" else -1; cost += n * price
            rows.append((key, n, NS(contract=NS(symbol="SPY", secType="OPT", right=key[0], strike=key[1], lastTradeDateOrContractMonth=c.lastTradeDateOrContractMonth), fee=COMISION, commissionReport=NS(execId="", commissionAndFees=None, currency=""),
                execution=NS(execId=f"{t.order.orderRef[-4:]}.{i}.01", orderRef=t.order.orderRef, price=price, shares=Decimal(1), side="BOT" if n > 0 else "SLD", time=self.banco.hora(), permId=len(self.sent), cumQty=Decimal(1)))))
        if round(cost, 2) > round(float(t.order.lmtPrice), 2): threading.Timer(1, self.ejecutar, (t,)).start(); return   # el mercado no llegó al límite
        if self.modo == "parcial": rows = [x for x in rows if x[0][0] == "P"]
        for key, n, f in rows:
            self.pos[key] = self.pos.get(key, 0) + n; self.venc[key] = f.contract.lastTradeDateOrContractMonth
            if not self.pos[key]: del self.pos[key]
            self.fills.append(f)
        if self.fees: self.comisiones()
        self.live.remove(t); self.done.append(t)
        if self.modo == "parcial": t.orderStatus.status, t.orderStatus.filled, t.fills = "Cancelled", 1, [x[2] for x in rows]; return
        t.orderStatus.remaining, t.orderStatus.filled, t.orderStatus.avgFillPrice, t.orderStatus.status = 0, 1, round(cost, 2), "Filled"


class Sesion(e2e.Sesion):
    async def reqPositionsAsync(self):
        rows = await super().reqPositionsAsync()
        for r in rows:
            if r.contract.secType == "OPT": r.contract.lastTradeDateOrContractMonth = self.c.venc[(r.contract.right, r.contract.strike)]
        return rows

    def placeOrder(self, contract, o):
        wait, self.c.wait = self.c.wait, None; t = super().placeOrder(contract, o); self.c.wait = wait
        if self.c.modo == "puesta": t.orderStatus.status = "Submitted"   # IBKR la acusa y queda viva; «espera»: no contesta nada
        d = next(iter(t.options.values())).lastTradeDateOrContractMonth; t.contract_exp = f"{d[:4]}-{d[4:6]}-{d[6:]}"
        threading.Timer(1.5, self.c.ejecutar, (t,)).start(); return t


class Banco(e2e.Integral):
    def hora(self): return self.now + timedelta(seconds=time.time() - self.t0)
    persona, sin_lectura = e2e.YO, False
    def empezar(self): self.setUp(); self.cuenta.banco = self; self.persona, self.sin_lectura = e2e.YO, False
    def tardia(self): t = next(x for x in reversed(self.cuenta.done) if x.orderStatus.status == "Cancelled"); self.cuenta.done.remove(t); self.cuenta.live.append(t); self.cuenta.modo = ""; self.cuenta.ejecutar(t)


def pagina(b: Banco, html: bytes) -> bytes:
    """La página cree que es la hora del banco y que ya entró una persona de prueba."""
    guion = """<script>(()=>{const d=%d-Date.now(),R=Date;class D extends R{constructor(...a){a.length?super(...a):super(R.now()+d)}static now(){return R.now()+d}}window.Date=D;addEventListener('DOMContentLoaded',()=>{const r=document.createElement('div');r.textContent='Banco de prueba: precios de una foto e IBKR simulado';r.style='position:fixed;z-index:9999;bottom:8px;right:12px;padding:1px 12px;border-radius:6px;background:#f0c040;color:#111;font:600 13px/18px sans-serif;white-space:nowrap;pointer-events:none';document.body.append(r)});localStorage.setItem('sb-localhost-auth-token',%s)})()</script>"""
    return html.replace(b"<head>", b"<head>" + (guion % (b.hora().timestamp() * 1000, json.dumps(json.dumps(SESION)))).encode(), 1)


def servir(datos: Path, pantalla: Path):
    e2e.Cuenta, e2e.Sesion, e2e.INICIO, Banco.foto = Cuenta, Sesion, HORA, [str(datos)]
    b = Banco("setUp"); b.empezar(); fin = threading.Event(); turno = threading.Lock()

    class H(BaseHTTPRequestHandler):
        def log_message(self, *a): pass
        def out(self, code, body, kind="application/json"):
            self.send_response(code); self.send_header("Content-Type", kind); self.send_header("Content-Length", str(len(body))); self.send_header("Cache-Control", "no-store"); self.end_headers(); self.wfile.write(body)
        def pasa(self, path, body, method):
            c = http.client.HTTPConnection("127.0.0.1", b.api_port, timeout=120); c.request(method, path, body, {"Content-Type": "application/json", "X-Persona": b.persona}); r = c.getresponse(); self.out(r.status, r.read(), r.getheader("Content-Type") or "application/json")
        def go(self):
            n = int(self.headers.get("Content-Length") or 0); body = self.rfile.read(n) if n else None; p = self.path.split("?")[0]
            try:
                if p == "/App/Trade/Reading" and b.sin_lectura: return self.out(502, b'{"error":"La lectura no respondio."}')
                if p.startswith("/App/Trade"): return self.pasa(self.path, body, self.command)
                if p == "/banco/lecturas": return self.pasa("/prueba/lecturas", None, "GET")
                if p == "/banco/caso":
                    k = json.loads(body); b.cuenta.modo = k.pop("ibkr", ""); b.cuenta.online = k.pop("conectado", True); b.corte = k.pop("corte", None); b.cuenta.fees = k.pop("comisiones", True); b.persona = e2e.OTRO if k.pop("otra", False) else e2e.YO; b.cuenta.fees and b.cuenta.comisiones(); b.cuenta.fills += list(b.cuenta.fills) if k.pop("repetir", False) else []; b.sin_lectura = k.pop("sinLectura", False); b.now += timedelta(seconds=k.get("advanceSeconds", 0)); return self.pasa("/prueba", json.dumps(k), "POST")
                if p == "/banco/nuevo":
                    with turno: b.tearDown(); b.empezar()
                    return self.out(200, b'{"ok":true}')
                if p == "/banco/reiniciar":
                    with turno: b.reiniciar_todo()
                    return self.out(200, b'{"ok":true}')
                if p == "/banco/tardia": b.tardia(); return self.out(200, b'{"ok":true}')
                if p == "/banco/enviadas": return self.out(200, json.dumps({"enviadas": len(b.cuenta.sent), "ejecuciones": [{"orden": f.execution.orderRef, "side": "BUY" if f.execution.side == "BOT" else "SELL", "right": f.contract.right, "strike": f.contract.strike, "price": f.execution.price} for f in b.cuenta.fills]}).encode())
                if p == "/banco/apagar": self.out(200, b'{"ok":true}'); fin.set(); return
                if p == "/banco/hora": return self.out(200, json.dumps({"utc": b.hora().isoformat()}).encode())
                if p.startswith(("/App", "/api", "/auth", "/hubs", "/rest", "/lab")): return self.out(404, '{"message":"No está en el banco de prueba","error":"No está en el banco de prueba."}'.encode())
                f = (pantalla / p.lstrip("/")).resolve(); f = f if f.is_file() and pantalla.resolve() in f.parents else pantalla / "index.html"; raw = f.read_bytes()
                if f.suffix == ".js": raw = re.sub(rb"http://localhost:3\d{3}", b"http://localhost:%d" % PUERTO, raw)   # la misma compilación sirve en cualquier puerto
                self.out(200, pagina(b, raw) if f.name == "index.html" else raw, mimetypes.guess_type(f.name)[0] or "text/html")
            except OSError as e: self.out(502, json.dumps({"error": f"El banco no contestó ({type(e).__name__})."}).encode())
        do_GET = do_POST = do_PUT = do_DELETE = do_PATCH = go

    ThreadingHTTPServer.allow_reuse_address = False
    s = ThreadingHTTPServer(("127.0.0.1", PUERTO), H); threading.Thread(target=s.serve_forever, daemon=True).start()
    VIVO.write_text(json.dumps({"pid": os.getpid(), "api": b.api_port})); print("LISTO", flush=True)
    try: fin.wait(HORAS * 3600)
    finally: s.shutdown(); b.tearDown(); VIVO.unlink(missing_ok=True)


def pedir(path, body=None):
    r = urllib.request.Request(f"http://127.0.0.1:{PUERTO}{path}", None if body is None else body.encode(), {"Content-Type": "application/json"}); return urllib.request.urlopen(r, timeout=90).read().decode()


if __name__ == "__main__":
    que = sys.argv[1] if len(sys.argv) > 1 else ""
    if que == "servir": servir(Path(sys.argv[2]), Path(sys.argv[3]))
    elif que == "levantar":
        try: pedir("/banco/hora"); sys.exit(f"Ya está levantado: http://localhost:{PUERTO}")
        except OSError: pass
        with open(LOG, "wb") as f: p = subprocess.Popen([sys.executable, __file__, "servir", str(Path(sys.argv[2]).resolve()), str(Path(sys.argv[3]).resolve())], stdout=f, stderr=f, stdin=subprocess.DEVNULL, creationflags=0x08000000 if os.name == "nt" else 0)
        for _ in range(120):
            if p.poll() is not None: sys.exit("No arrancó: " + LOG.read_text("utf-8", "replace")[-1500:])
            if b"LISTO" in LOG.read_bytes(): print(f"Listo: http://localhost:{PUERTO} (proceso {p.pid})"); break
            time.sleep(0.5)
        else: p.kill(); sys.exit("No arrancó en un minuto.")
    elif que == "apagar":
        try: pedir("/banco/apagar", "{}"); print("Apagado.")
        except OSError: print("No estaba levantado.")
    elif que == "caso": print(pedir("/banco/caso", sys.argv[2]))
    elif que in ("nuevo", "reiniciar", "tardia"): print(pedir("/banco/" + que, "{}"))
    else: print(__doc__)
