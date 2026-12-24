"""El arranque propio con programas de verdad, chicos y en otros puertos. No toca los de GaleCore ni a IBKR."""
import json
import shutil
import socket
import sys
import tempfile
import threading
import time
import unittest
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path
from unittest.mock import patch

import psutil

import galecore_trade as gt

SERVE = "import http.server,sys;http.server.HTTPServer(('127.0.0.1',int(sys.argv[1])),http.server.BaseHTTPRequestHandler).serve_forever()"
HUNGRY = SERVE.replace("import http.server,sys;", "import http.server,sys;x=bytearray(120*2**20);")


def port() -> int:
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


def until(check, seconds=12):
    end = time.time() + seconds
    while time.time() < end:
        if value := check():
            return value
        time.sleep(0.05)
    raise AssertionError("no pasó a tiempo")


class LauncherTests(unittest.TestCase):
    def setUp(self):
        self.dir = Path(tempfile.mkdtemp(prefix="gctrade-"))
        (self.dir / "trade" / "paper").mkdir(parents=True)
        self.code = dict.fromkeys(gt.NAMES, SERVE)
        self.list = [self.program(n) for n in gt.NAMES]
        self.app = self.launcher()
        self.retries = patch.object(gt, "RETRY_AFTER", (0.1, 0.1, 0.1))
        self.retries.start()

    def program(self, name, **k):
        p = port()
        return gt.Program(name, p, [gt.PYTHON, "-c", self.code[name], str(p)], self.dir, **{"limit_mb": 80, "need_mb": 1, **k})

    def launcher(self):
        return gt.Launcher(self.dir / "home", self.dir / "trade", lambda: self.list)

    def tearDown(self):
        self.app.stop()
        self.retries.stop()
        shutil.rmtree(self.dir, ignore_errors=True)

    def alive(self, name, other_than=None):
        p = self.app.process(name)
        return p if p and p.pid != other_than and gt.listener(next(x.port for x in self.list if x.name == name)) else None

    def events(self):
        f = self.app.logs / "eventos.log"
        return f.read_text("utf-8") if f.exists() else ""

    def test_inicia_informa_y_detiene_en_orden(self):
        self.app.start()
        procs = [until(lambda n=n: self.alive(n)) for n in gt.NAMES]
        rows = {r["name"]: r for r in self.app.status()}
        self.assertTrue(all(rows[n]["state"] == "funcionando" and rows[n]["mb"] > 0 for n in gt.NAMES))
        self.app.start()   # repetir no duplica
        self.assertEqual([self.app.process(n).pid for n in gt.NAMES], [p.pid for p in procs])
        self.app.stop()
        self.assertEqual(psutil.wait_procs(procs, timeout=1)[1], [])
        self.assertNotIn("a la fuerza", self.events())
        self.assertNotIn("se cayó", self.events())
        self.assertEqual({r["state"] for r in self.app.status() if r["name"] != "tws"}, {"detenido"})

    def test_si_se_cae_vuelve_y_a_la_cuarta_se_rinde(self):
        self.app.start("puente")
        for _ in range(3):
            first = until(lambda: self.alive("puente"))
            first.kill()
            until(lambda pid=first.pid: self.alive("puente", pid))
        self.app.process("puente").kill()
        until(lambda: "No se reintenta" in self.events())
        time.sleep(0.5)
        self.assertIsNone(self.app.process("puente"))
        self.assertEqual(next(r for r in self.app.status() if r["name"] == "puente")["state"], "caído")
        self.assertIn("se cayó", self.app.errors())

    def test_detener_no_se_confunde_con_una_caida(self):
        self.app.start("api")
        until(lambda: self.alive("api"))
        self.app.stop()
        time.sleep(0.6)
        self.assertIsNone(self.app.process("api"))

    def test_pasarse_de_memoria_corta_solo_a_ese_programa(self):
        self.code["api"] = HUNGRY
        self.list[1] = self.program("api")
        self.app.start("pantalla")
        self.app.start("api")
        until(lambda: "No se reintenta" in self.events())
        self.assertIn("MemoryError", self.app.errors())
        self.assertIsNotNone(until(lambda: self.alive("pantalla")))
        self.list[1] = self.program("api", limit_mb=300)   # con lugar, entra
        self.app.start("api")
        until(lambda: self.alive("api"))

    def test_no_abre_otra_copia_ni_toca_lo_ajeno(self):
        server = HTTPServer(("127.0.0.1", self.list[1].port), BaseHTTPRequestHandler)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        with self.assertRaisesRegex(gt.Problem, "ya hay otra copia"):
            self.app.start("api")
        self.assertEqual(next(r for r in self.app.status() if r["name"] == "api")["state"], "abierto por otro programa")
        self.app.stop()
        self.assertTrue(gt.listener(self.list[1].port))
        server.shutdown()
        server.server_close()

    def test_sin_memoria_no_arranca(self):
        self.list[1] = self.program("api", need_mb=10**7)
        with self.assertRaisesRegex(gt.Problem, "MB libres"):
            self.app.start("api")
        self.assertIsNone(self.app.process("api"))

    def test_cerrar_la_ventana_y_volver_a_abrirla(self):
        self.app.start("puente")
        p = until(lambda: self.alive("puente"))
        self.app = self.launcher()
        with patch.object(self.app, "watch_memory"):
            self.app.adopt()
        self.assertEqual(self.app.process("puente").pid, p.pid)
        p.kill()   # la ventana nueva también lo recupera
        until(lambda: self.alive("puente", p.pid))

    def test_un_numero_reciclado_no_es_nuestro(self):
        me = psutil.Process()
        self.app.mark("api", pid=me.pid, created=me.create_time() - 60, wanted=True)
        self.assertIsNone(self.app.process("api"))
        self.app.stop()   # no puede matar a este proceso

    def test_leer_y_escribir_el_estado_a_la_vez_no_pierde_nada(self):
        self.app.mark("api", pid=1, created=0, wanted=True)
        other, stop, bad = self.launcher(), threading.Event(), []   # otra ventana u otra consola: no comparte el candado

        def read():
            while not stop.is_set():
                if not other.state().get("api"):
                    bad.append(1)

        t = threading.Thread(target=read)
        t.start()
        for i in range(300):
            self.app.mark("api", pid=i)
        stop.set()
        t.join()
        self.assertEqual((bad, self.app.state()["api"]["pid"]), ([], 299))
        self.app.mark("api", wanted=False)

    def test_estado_ilegible_no_se_toma_como_nada_abierto(self):
        self.app.state_file.write_text("{", "utf-8")
        for action in (self.app.status, lambda: self.app.start("api")):
            with self.assertRaisesRegex(gt.Problem, "no se sabe qué está abierto"):
                action()
        self.app.state_file.unlink()

    def test_si_no_se_puede_anotar_no_queda_suelto(self):
        with patch.object(self.app, "mark", side_effect=PermissionError("tomado")), self.assertRaisesRegex(gt.Problem, "no arrancó"):
            self.app.start("api")
        time.sleep(0.5)
        self.assertIsNone(gt.listener(self.list[1].port))

    def test_detener_mientras_espera_para_volver(self):
        with patch.object(gt, "RETRY_AFTER", (0.4, 0.4, 0.4)):
            self.app.start("api")
            until(lambda: self.alive("api")).kill()
            until(lambda: self.app.timers)
            self.app.stop()
            time.sleep(0.8)
        self.assertIsNone(gt.listener(self.list[1].port))

    def test_registro_lleno_se_rota(self):
        f = self.app.logs / "api.log"
        f.write_bytes(b"x" * (gt.LOG_MAX + 1))
        self.app.start("api")
        until(lambda: self.alive("api"))
        self.assertLess(f.stat().st_size, 10_000)
        self.assertTrue((self.app.logs / "api.anterior.log").exists())


class PendingTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.paper = Path(self.tmp.name) / "paper"
        self.paper.mkdir()
        self.app = gt.Launcher(Path(self.tmp.name) / "home", Path(self.tmp.name), list)

    def tearDown(self):
        self.tmp.cleanup()

    def book(self, **k):
        (self.paper / "book.json").write_text(json.dumps(k), "utf-8")
        return " | ".join(self.app.pending())

    LEGS = [{"strike": 700, "expiration": "2027-01-29"}, {"strike": 695, "expiration": "2027-01-29"}]

    def test_sin_nada_no_avisa(self):
        clean = {"known": True, "orders": [], "legs": [], "shares": 0}
        with patch.object(self.app, "process", return_value=object()), patch.object(self.app, "account", return_value=clean):
            self.assertEqual(self.app.pending(), [])
            self.assertEqual(self.book(enabled=False, open=None, pending=None), "")

    def test_sin_ibkr_nunca_dice_que_no_hay_nada(self):
        self.assertIn("No se pudo consultar la cuenta de IBKR", self.book(open=None, pending=None))

    def test_una_simulada_no_tapa_lo_real(self):
        real = {"known": True, "orders": ["x"], "legs": ["x"], "shares": 0}
        with patch.object(self.app, "process", return_value=object()), patch.object(self.app, "account", return_value=real):
            text = self.book(broker="simulado", open={"broker": "simulado", "position": {}}, pending={"ref": "r"})
            self.assertIn("IBKR tiene opciones", text)
            self.assertIn("viva(s) de SPY que GaleCore no registra", text)
            self.assertNotIn("no registra", self.book(broker="ibkr-paper", open={"position": {}}, pending={"ref": "r"}))

    def test_avisa_orden_posicion_ciclo_y_freno(self):
        s = {"structure": "put_credit_spread", "legs": self.LEGS}
        self.assertIn("Orden de apertura en curso: SPY put spread 700/695, vence 2027-01-29", self.book(pending={"kind": "open", "ref": "r", "structure": s}))
        self.assertIn("Orden de cierre", self.book(pending={"kind": "close", "ref": "r", "structure": s}))
        self.assertIn("Posición abierta: SPY put spread 700/695", self.book(open={"position": s}))
        self.assertIn("comprobá en TWS", self.book(open={"position": s}))
        self.assertIn("ciclo automático", self.book(enabled=True))
        self.assertIn("inconsistencia", self.book(blocked={"detail": "acciones"}))

    def test_lo_ilegible_se_avisa(self):
        (self.paper / "book.json").write_text("{", "utf-8")
        (self.paper / "ibkr-orders.json").write_text("{", "utf-8")
        self.assertEqual(len(self.app.pending()), 3)

    def test_orden_del_puente_que_el_libro_no_tiene(self):
        (self.paper / "ibkr-orders.json").write_text(json.dumps({"a": {"state": "filled"}, "b": {"state": "unknown"}, "c": {"state": "partial"}}), "utf-8")
        self.assertEqual(len(self.app.pending()), 3)

    def test_lo_que_ibkr_tiene_y_galecore_no(self):
        with patch.object(self.app, "process", return_value=object()):
            for account, n in [({"known": True, "orders": ["x"], "legs": [], "shares": 0}, 1), ({"known": True, "orders": [], "legs": [], "shares": 100}, 1),
                               ({"known": True, "orders": [], "legs": [], "shares": 0}, 0), (None, 1)]:
                with patch.object(self.app, "account", return_value=account):
                    self.assertEqual(len(self.app.pending()), n, account)

    def test_detener_por_consola_pide_confirmacion(self):
        self.book(open={"position": {"structure": "iron_condor", "legs": []}})
        with patch.object(gt, "Launcher", return_value=self.app), patch.object(self.app, "stop") as stop, patch.object(self.app, "status", return_value=[]):
            with patch.object(sys, "argv", ["x", "detener"]), self.assertRaises(SystemExit):
                gt.main()
            stop.assert_not_called()
            with patch.object(sys, "argv", ["x", "detener", "--confirmo"]):
                gt.main()
            stop.assert_called_once()


class WindowTests(unittest.TestCase):
    def test_sin_configuracion_se_muestra_el_motivo(self):
        with tempfile.TemporaryDirectory() as d:
            app = gt.Launcher(Path(d), Path(d), lambda: sys.exit("falta env.json"))
            with patch.object(gt, "Launcher", return_value=app), patch.object(gt, "single", return_value=True), \
                    patch.object(sys, "argv", ["x"]), patch.object(gt.ctypes.windll.user32, "MessageBoxW") as box:
                self.assertEqual(gt.main(), 1)
            self.assertIn("falta env.json", box.call_args.args[1])


if __name__ == "__main__":
    unittest.main()
