"""Arranque de GaleCore Trade en la PC del owner (WS-0157): iniciar, detener, estado y errores, sin depender de Claude Code.

Abrir con doble clic en `dev/GaleCore Trade.cmd`. Nada arranca solo con Windows. Desde una consola:

    python dev/galecore_trade.py               # la ventana; con --iniciar, además arranca
    python dev/galecore_trade.py preparar      # deja lista la versión del commit actual (compila una vez y termina)
    python dev/galecore_trade.py estado        # sólo mira
    python dev/galecore_trade.py detener [--confirmo]

Corre una versión preparada en dev/.local/trade/versiones, no el código que se está editando. Conserva la anterior.
TWS lo abre el owner con su login: acá sólo se mira si está.

Sin bucles que vigilen: Windows avisa cuando un programa termina y cuando falta memoria. La ventana se actualiza cada tres
segundos sólo mientras está a la vista. Cada programa corre con un tope de memoria; si se cae, vuelve hasta tres veces en
diez minutos. Al cerrar la ventana los programas pueden seguir: la próxima vez los reconoce por su número y hora de inicio.
"""

from __future__ import annotations

import argparse
import contextlib
import ctypes
import json
import os
import shutil
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.request
from collections.abc import Callable
from ctypes import wintypes
from dataclasses import dataclass, field
from datetime import datetime
from pathlib import Path

import psutil

os.environ.setdefault("GALECORE_DEV_SLOT", "9")
import galecore_dev as dev  # noqa: E402 - el puerto se elige antes de cargarlo

HOME = dev.LOCAL / "trade"
PYTHON = str(Path(sys.executable).with_name("python.exe"))
BRIDGE_PORT, TWS_PORT = 8795, 7497
API_PORT = int(dev.API_URL.rsplit(":", 1)[1])
LOG_MAX = 5 * 2**20
LOW_MB = 500
BUILD_MB = 1000
CREATE_SUSPENDED = 0x4
RETRY_AFTER, RETRY_WINDOW = (5, 15, 60), 600
NAMES = {"puente": "Puente con IBKR", "api": "API de GaleCore", "pantalla": "Pantalla"}
FINAL = {"filled", "cancelled", "rejected"}
k32 = ctypes.WinDLL("kernel32", use_last_error=True)
k32.CreateJobObjectW.restype = k32.OpenProcess.restype = k32.CreateMutexW.restype = wintypes.HANDLE
k32.CreateMemoryResourceNotification.restype = wintypes.HANDLE
k32.AssignProcessToJobObject.argtypes = [wintypes.HANDLE, wintypes.HANDLE]
k32.SetInformationJobObject.argtypes = [wintypes.HANDLE, ctypes.c_int, ctypes.c_void_p, wintypes.DWORD]
k32.WaitForSingleObject.argtypes = [wintypes.HANDLE, wintypes.DWORD]
k32.CloseHandle.argtypes = [wintypes.HANDLE]


class Problem(Exception):
    """Algo que el owner puede entender y resolver."""


@dataclass
class Program:
    name: str
    port: int
    command: list[str]
    cwd: Path
    limit_mb: int  # tope de memoria reservada; al pasarlo Windows le niega más y el programa se cae
    need_mb: int  # libre en la PC para arrancarlo
    env: dict = field(default_factory=dict)


class _Limits(ctypes.Structure):
    _fields_ = [("times", ctypes.c_int64 * 2), ("flags", wintypes.DWORD), ("ws", ctypes.c_size_t * 2),
                ("active", wintypes.DWORD), ("affinity", ctypes.c_size_t), ("priority", wintypes.DWORD * 2),
                ("io", ctypes.c_uint64 * 6), ("process_memory", ctypes.c_size_t), ("job_memory", ctypes.c_size_t),
                ("peaks", ctypes.c_size_t * 2)]


def cap_memory(proc: subprocess.Popen, limit_mb: int) -> None:
    """El tope vale para el programa y sus hijos, y sigue aunque se cierre esta ventana."""
    job = k32.CreateJobObjectW(None, None)
    limits = _Limits(flags=0x200, job_memory=limit_mb * 2**20)  # JOB_OBJECT_LIMIT_JOB_MEMORY
    if not (k32.SetInformationJobObject(job, 9, ctypes.byref(limits), ctypes.sizeof(limits))
            and k32.AssignProcessToJobObject(job, int(proc._handle))):  # noqa: SLF001
        raise Problem(f"Windows no aceptó el tope de memoria (error {ctypes.get_last_error()})")
    k32.CloseHandle(job)


def free_mb() -> int:
    return psutil.virtual_memory().available // 2**20


def listener(port: int) -> int | None:
    """Quién escucha en ese puerto."""
    return next((c.pid for c in psutil.net_connections("tcp") if c.status == "LISTEN" and c.laddr.port == port), None)


def readable(line: bytes) -> str:
    """La API escribe los acentos con el código de la consola y los demás en UTF-8."""
    try:
        return line.decode("utf-8")
    except UnicodeDecodeError:
        return line.decode("cp850")


def write_json(path: Path, value: object) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps(value, ensure_ascii=False, indent=1), encoding="utf-8")
    patiently(lambda: os.replace(tmp, path))


def patiently(action: Callable[[], object]) -> object:
    """Windows niega un archivo que otro tiene abierto en ese instante: se insiste hasta un segundo."""
    for i in range(40):
        try:
            return action()
        except PermissionError:
            if i == 39:
                raise
            time.sleep(0.025)
    return None


class Launcher:
    def __init__(self, home: Path, trade_dir: Path, programs: Callable[[], list[Program]]):
        self.home, self.trade_dir, self.programs = home, trade_dir, programs
        self.logs, self.state_file = home / "registros", home / "estado.json"
        self.lock = threading.RLock()
        self.fails: dict[str, list[float]] = {}
        self.watched: set[int] = set()
        self.timers: dict[str, threading.Timer] = {}
        self.logs.mkdir(parents=True, exist_ok=True)

    # --- registro -----------------------------------------------------------------------------------------------------

    def note(self, text: str) -> None:
        file = self.logs / "eventos.log"
        self.rotate(file)
        with file.open("a", encoding="utf-8") as f:
            f.write(f"{datetime.now():%d/%m %H:%M:%S}  {text}\n")

    @staticmethod
    def rotate(file: Path) -> None:
        with contextlib.suppress(OSError):  # abierto por un programa que sigue vivo: se rota en el próximo arranque
            if file.exists() and file.stat().st_size > LOG_MAX:
                os.replace(file, file.with_suffix(".anterior.log"))

    def errors(self, lines: int = 60) -> str:
        """Lo último que pasó y los errores de cada programa."""
        def tail(file: Path) -> list[str]:
            if not file.exists():
                return []
            with file.open("rb") as f:
                f.seek(max(0, file.stat().st_size - 200_000))
                return [readable(x) for x in f.read().splitlines()]

        out = ["QUÉ PASÓ", *(tail(self.logs / "eventos.log")[-lines:] or ["Sin novedades."])]
        marks = ("fail:", "crit:", "warn:", "error", "exception", "traceback", "out of memory")
        for name, title in NAMES.items():
            bad = [x[:400] for x in tail(self.logs / f"{name}.log") if any(m in x.lower() for m in marks)
                   and "LuckyPenny" not in x]  # aviso de licencia, no es un error
            out += ["", title.upper(), *(bad[-lines:] or ["Sin errores."])]
        return "\n".join(out)

    # --- quién está vivo ----------------------------------------------------------------------------------------------

    def state(self) -> dict:
        """Lo que arrancó GaleCore. Que no exista es «nada»; que no se pueda leer es un problema y se dice."""
        try:
            with self.lock:
                return json.loads(str(patiently(lambda: self.state_file.read_text(encoding="utf-8"))))
        except FileNotFoundError:
            return {}
        except (OSError, json.JSONDecodeError) as e:
            raise Problem(f"No se pudo leer {self.state_file}: no se sabe qué está abierto "
                          "por GaleCore. Cerrá el puente, la API y la pantalla desde el Administrador de tareas y borrá ese "
                          "archivo.") from e

    def mark(self, name: str, **change: object) -> None:
        with self.lock:
            state = self.state()
            state[name] = {**state.get(name, {}), **change}
            write_json(self.state_file, state)

    def process(self, name: str) -> psutil.Process | None:
        """El programa que arrancó GaleCore, y no otro que Windows haya puesto con el mismo número."""
        saved = self.state().get(name, {})
        with contextlib.suppress(psutil.Error, KeyError, TypeError):
            p = psutil.Process(saved["pid"])
            if abs(p.create_time() - saved["created"]) < 0.05 and p.status() != psutil.STATUS_ZOMBIE:
                return p
        return None

    @staticmethod
    def family(p: psutil.Process) -> list[psutil.Process]:
        with contextlib.suppress(psutil.Error):
            return [p, *p.children(recursive=True)]
        return []

    def status(self) -> list[dict]:
        up = {c.laddr.port for c in psutil.net_connections("tcp") if c.status == "LISTEN"}
        rows = [{"name": "tws", "title": "TWS (lo abrís vos)", "state": "abierto" if TWS_PORT in up else "cerrado"}]
        saved = self.state()
        for p in self.programs():
            row = {"name": p.name, "title": NAMES[p.name], "state": "detenido", "mb": None, "since": None}
            if proc := self.process(p.name):
                mb = 0
                for x in self.family(proc):
                    with contextlib.suppress(psutil.Error):
                        mb += x.memory_info().private
                late = time.time() - proc.create_time() > 90
                row |= {"state": "funcionando" if p.port in up else "no responde" if late else "arrancando",
                        "mb": mb // 2**20, "since": datetime.fromtimestamp(proc.create_time())}
            elif p.name in self.timers:
                row["state"] = "se cayó: vuelve a arrancar"
            elif saved.get(p.name, {}).get("wanted"):
                row["state"] = "caído"
            elif p.port in up:
                row["state"] = "abierto por otro programa"
            rows.append(row)
        return rows

    # --- iniciar y detener --------------------------------------------------------------------------------------------

    def start(self, only: str | None = None) -> None:
        for p in self.programs():
            if only in (None, p.name):
                self.start_one(p)

    def start_one(self, p: Program) -> None:
        with self.lock:
            if self.process(p.name):
                self.mark(p.name, wanted=True)
                return
            if pid := listener(p.port):
                with contextlib.suppress(psutil.Error):
                    who = f"{psutil.Process(pid).name()}, número {pid}"
                    raise Problem(f"{NAMES[p.name]}: ya hay otra copia abierta ({who}). Cerrala antes de iniciar.")
                raise Problem(f"{NAMES[p.name]}: el puerto {p.port} está ocupado.")
            if (free := free_mb()) < p.need_mb:
                raise Problem(f"{NAMES[p.name]}: hay {free} MB libres y hacen falta {p.need_mb}. Cerrá algún programa.")
            log = self.logs / f"{p.name}.log"
            self.rotate(log)
            with log.open("a", encoding="utf-8") as out:
                proc = subprocess.Popen(p.command, cwd=p.cwd, env={**os.environ, **p.env}, stdin=subprocess.DEVNULL,
                                        stdout=out, stderr=out, creationflags=subprocess.CREATE_NO_WINDOW | CREATE_SUSPENDED)
            try:  # nace detenido: recién corre con su tope puesto y anotado, así no queda ninguno suelto
                cap_memory(proc, p.limit_mb)
                p_new = psutil.Process(proc.pid)
                self.mark(p.name, pid=proc.pid, created=p_new.create_time(), wanted=True)
                p_new.resume()
            except (Problem, psutil.Error, OSError) as e:
                proc.kill()
                raise Problem(f"{NAMES[p.name]} no arrancó: {e}") from e
            self.note(f"{NAMES[p.name]}: iniciado")
            self.watch(p.name)

    def watch(self, name: str) -> None:
        """Espera el aviso de Windows de que el programa terminó. No consume mientras tanto."""
        proc = self.process(name)
        if proc is None or proc.pid in self.watched:
            return
        self.watched.add(proc.pid)

        def wait() -> None:
            code = None
            with contextlib.suppress(psutil.Error):
                code = proc.wait()
            self.watched.discard(proc.pid)
            try:
                self.ended(name, proc.pid, code)
            except (Problem, OSError) as e:
                self.note(f"{NAMES[name]}: terminó y no se pudo recuperar. {e}")

        threading.Thread(target=wait, daemon=True, name=f"espera-{name}").start()

    def ended(self, name: str, pid: int, code: int | None) -> None:
        with self.lock:
            saved = self.state().get(name, {})
            if not saved.get("wanted") or saved.get("pid") != pid:
                return
            now = time.time()
            fails = self.fails[name] = [t for t in self.fails.get(name, []) if now - t < RETRY_WINDOW] + [now]
            self.note(f"{NAMES[name]}: se cayó (código {code}, {free_mb()} MB libres en la PC)")
            self.retry(name, len(fails))

    def retry(self, name: str, count: int) -> None:
        if count > len(RETRY_AFTER):
            self.note(f"{NAMES[name]}: se cayó {count} veces en diez minutos. No se reintenta: mirá los errores.")
            return

        def again() -> None:
            with self.lock:  # mirar si se quiere y arrancar es un solo paso: Detener no puede meterse en el medio
                self.timers.pop(name, None)
                try:
                    if self.state().get(name, {}).get("wanted"):
                        self.start(name)
                except (Problem, OSError, SystemExit) as e:  # galecore_dev corta con sys.exit
                    self.note(f"{e} Se reintenta.")
                    self.fails[name].append(time.time())
                    self.retry(name, len(self.fails[name]))

        self.timers[name] = t = threading.Timer(RETRY_AFTER[count - 1], again)
        t.daemon = True
        t.start()

    def adopt(self) -> None:
        """Al abrir la ventana: reconoce lo que sigue vivo y anota lo que se cayó mientras no estaba."""
        for name, saved in self.state().items():
            if self.process(name):
                self.watch(name)
            elif saved.get("wanted"):
                self.note(f"{NAMES.get(name, name)}: se cerró mientras esta ventana no estaba")
                self.mark(name, wanted=False)
        threading.Thread(target=self.watch_memory, daemon=True, name="memoria").start()

    def watch_memory(self) -> None:
        """Windows avisa cuando la PC se queda sin memoria y cuando se recupera."""
        low, high = (k32.CreateMemoryResourceNotification(x) for x in (0, 1))
        while True:
            k32.WaitForSingleObject(low, 0xFFFFFFFF)
            if (free := free_mb()) < LOW_MB:  # el aviso de Windows a veces se adelanta
                self.note(f"La PC se está quedando sin memoria: {free} MB libres")
            k32.WaitForSingleObject(high, 0xFFFFFFFF)
            time.sleep(60)  # para no llenar el registro si va y viene

    def stop(self) -> None:
        """Cierre ordenado, de la pantalla al puente. Sólo lo que arrancó GaleCore. No cancela ni cierra nada en IBKR."""
        for name in ("pantalla", "api", "puente"):
            with self.lock:
                self.mark(name, wanted=False)
                if t := self.timers.pop(name, None):
                    t.cancel()
                proc = self.process(name)
            if proc is None:
                continue
            family = self.family(proc)
            # Se le pide que termine (Ctrl+Break: Ctrl+C se hereda ignorado según quién abrió la ventana). Lo hace otro
            # proceso porque Windows avisa a toda la consola. La API termina lo que tenía entre manos.
            subprocess.run([PYTHON, "-c", ASK_TO_END, str(proc.pid)], creationflags=subprocess.DETACHED_PROCESS,
                           check=False, timeout=20)
            _, alive = psutil.wait_procs(family, timeout=20)
            for p in alive:
                with contextlib.suppress(psutil.Error):
                    p.kill()
            self.note(f"{NAMES[name]}: detenido" + (" a la fuerza: no contestó en 20 segundos" if alive else ""))
        (self.trade_dir / "paper" / "bridge.token").unlink(missing_ok=True)

    # --- qué queda sin seguimiento --------------------------------------------------------------------------------------

    def pending(self) -> list[str]:
        """Órdenes y posiciones que quedarían sin nadie mirándolas. Lo que no se puede comprobar también se avisa."""
        out: list[str] = []
        paper = self.trade_dir / "paper"
        book: dict = {}
        try:
            if (paper / "book.json").exists():
                book = json.loads((paper / "book.json").read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError):
            out.append("No se pudo leer el libro de GaleCore: mirá en TWS si hay órdenes o posiciones.")
        order, position = book.get("pending"), book.get("open")
        if order:
            what = "de cierre" if order.get("kind") == "close" else "de apertura"
            out.append(f"Orden {what} en curso: {describe(order.get('structure'))}.")
        if position:
            out.append(f"Posición abierta: {describe(position.get('position'))}.")
        if book.get("blocked"):
            out.append(f"Hay una inconsistencia sin revisar: {book['blocked'].get('detail')}")
        if book.get("enabled"):
            out.append("El ciclo automático está encendido.")
        try:
            file = paper / "ibkr-orders.json"
            ledger = json.loads(file.read_text(encoding="utf-8")) if file.exists() else {}
            known = order.get("ref") if order else None
            out += [f"El puente tiene una orden sin resolver ({ref})." for ref, e in ledger.items()
                    if e.get("state") not in FINAL and ref != known]
        except (OSError, json.JSONDecodeError):
            out.append("No se pudo leer el registro de órdenes del puente: mirá TWS.")
        account = self.account() if self.process("puente") else None
        if account is None or not account.get("known"):
            out.append("No se pudo consultar la cuenta de IBKR: comprobá en TWS si hay órdenes o posiciones.")
            return out
        if account["orders"] and not (order and book.get("broker") != "simulado"):
            out.append(f"IBKR tiene {len(account['orders'])} orden(es) viva(s) de SPY que GaleCore no registra.")
        real = position and (position.get("broker") or book.get("broker")) != "simulado"
        if (account["legs"] or account["shares"]) and not real:
            out.append("IBKR tiene opciones o acciones de SPY que GaleCore no registra.")
        return out

    def account(self) -> dict | None:
        try:
            token = (self.trade_dir / "paper" / "bridge.token").read_text(encoding="utf-8")
            req = urllib.request.Request(f"http://127.0.0.1:{BRIDGE_PORT}/account", headers={"X-Bridge-Token": token})
            with urllib.request.urlopen(req, timeout=8) as r:
                return json.load(r)
        except (OSError, ValueError):
            return None


ASK_TO_END = """
import ctypes, sys, time
k = ctypes.windll.kernel32
if k.AttachConsole(int(sys.argv[1])):
    k.GenerateConsoleCtrlEvent(1, 0); time.sleep(0.5)
"""


def describe(s: dict | None) -> str:
    legs = (s or {}).get("legs") or []
    names = {"put_credit_spread": "put spread", "call_credit_spread": "call spread", "iron_condor": "iron condor"}
    text = names.get((s or {}).get("structure", ""), (s or {}).get("structure") or "estructura sin identificar")
    strikes = "/".join(f"{leg.get('strike', 0):g}" for leg in legs)
    expiration = (legs[0].get("expiration") if legs else None) or (s or {}).get("expiration")
    return f"SPY {text} {strikes}" + (f", vence {expiration}" if expiration else "")


# --- versiones ----------------------------------------------------------------------------------------------------------


def git(*args: str) -> str:
    return subprocess.run(["git", *args], cwd=dev.ROOT, capture_output=True, text=True, encoding="utf-8", check=True,
                          creationflags=subprocess.CREATE_NO_WINDOW).stdout.strip()


def current(which: str = "version.txt") -> Path | None:
    """La versión preparada; con «en-uso.txt», la que está corriendo: una caída vuelve con la misma."""
    try:
        folder = HOME / "versiones" / (HOME / which).read_text(encoding="utf-8").strip()
    except OSError:
        return None
    return folder if (folder / "lista.txt").exists() else None


def newer() -> bool:
    """Hay código confirmado más nuevo que la versión preparada."""
    now = current()
    try:
        return now is None or git("log", "-1", "--format=%h", "--", "source", "dev") != now.name
    except (OSError, subprocess.SubprocessError):
        return False  # sin git se usa la versión que ya está


def screen(folder: Path) -> None:
    """La pantalla de este commit: la de la versión anterior si no cambió; si no, se compila."""
    before = current()
    same = before and (before / "pantalla-verificada").exists() and not git(
        "diff", "--name-only", before.name, "HEAD", "--", "source/galecore-monitor")
    if same:
        shutil.copytree(before / "pantalla", folder / "pantalla")
    else:
        with (HOME / "preparar.log").open("a", encoding="utf-8") as log:
            code = subprocess.run([PYTHON, "dev/galecore_dev.py", "build"], cwd=dev.ROOT, stdin=subprocess.DEVNULL,
                                  stdout=log, stderr=log, check=False, creationflags=subprocess.CREATE_NO_WINDOW).returncode
        if code:
            raise Problem(f"La pantalla no compiló: el detalle está en {HOME / 'preparar.log'}")
        shutil.copytree(dev.MONITOR / "build", folder / "pantalla")
    dev.check_bundle(folder / "pantalla")
    if not any(dev.API_URL in f.read_text(encoding="utf-8", errors="replace")
               for f in (folder / "pantalla" / "static" / "js").glob("*.js")):
        raise Problem(f"La pantalla no apunta a la API de esta instalación ({dev.API_URL}).")
    (folder / "pantalla-verificada").touch()


def prepare() -> str:
    """Compila el commit actual en su propia carpeta. No toca lo que está funcionando: se usa en el próximo inicio."""
    if git("status", "--porcelain", "-uno", "--", "."):
        raise Problem("Hay cambios sin guardar en el código: sólo se prepara una versión confirmada.")
    commit = git("log", "-1", "--format=%h", "--", "source", "dev")
    folder = HOME / "versiones" / commit
    if not (folder / "lista.txt").exists():
        if (free := free_mb()) < BUILD_MB:  # compilar con la PC justa fue lo que acompañó las dos caídas del 24/12
            raise Problem(f"Para preparar una versión hacen falta {BUILD_MB} MB libres y hay {free}. Cerrá algún programa.")
        env = {**os.environ, "UseSharedCompilation": "false", "MSBUILDDISABLENODEREUSE": "1"}  # nada queda abierto
        if folder.exists():
            shutil.rmtree(folder)
        folder.mkdir(parents=True)
        with (HOME / "preparar.log").open("w", encoding="utf-8") as log:
            code = subprocess.run(["dotnet", "publish", str(dev.API_CSPROJ), "-c", "Release", "-nologo", "-v", "q",
                                   "-o", str(folder / "api")], env=env, stdout=log, stderr=log, check=False,
                                  creationflags=subprocess.CREATE_NO_WINDOW).returncode
        if code:
            raise Problem(f"No compiló: el detalle está en {HOME / 'preparar.log'}")
        screen(folder)
        (folder / "puente").mkdir()
        shutil.copy2(dev.ROOT / "source" / "galecore-ibkr-bridge" / "bridge.py", folder / "puente")
        (folder / "lista.txt").write_text(f"{commit} {datetime.now():%d/%m/%Y %H:%M}", encoding="utf-8")
    before = current()
    (HOME / "version.txt").write_text(commit, encoding="utf-8")
    using = current("en-uso.txt")
    keep = {commit, *(x.name for x in (before, using) if x)}
    for old in (HOME / "versiones").iterdir():
        if old.name not in keep:
            shutil.rmtree(old, ignore_errors=True)  # la anterior queda para volver atrás
    return commit


def begin(app: Launcher) -> None:
    """Iniciar: si no hay nada abierto, pasa a la última versión preparada."""
    if current() is None:
        prepare()
    if not any(app.process(n) for n in NAMES):
        (HOME / "en-uso.txt").write_text(current().name, encoding="utf-8")
    app.start()


def programs() -> list[Program]:
    folder = current("en-uso.txt") or current() or HOME / "versiones" / "ninguna"
    api_env = {
        **dev.api_env(dev.load_env()),
        "Logging__LogLevel__Default": "Warning",  # con todo a la vista el registro crecía 70 KB por minuto
        "Logging__Console__FormatterName": "simple",
        "Logging__Console__FormatterOptions__SingleLine": "true",
        "Logging__Console__FormatterOptions__TimestampFormat": "dd/MM HH:mm:ss ",
        "DOTNET_gcServer": "0",  # un solo usuario: el modo servidor reserva memoria por procesador
        "DOTNET_GCHeapHardLimit": f"{450 * 2**20:x}",
    }
    venv = dev.LOCAL / "ibkr-venv" / "Scripts" / "python.exe"
    return [
        Program("puente", BRIDGE_PORT, [str(venv), "bridge.py", "run", "--tws-port", str(TWS_PORT)], folder / "puente",
                limit_mb=200, need_mb=200, env={"GALECORE_TRADE_DIR": str(dev.LAB_DATA / "trade"), "PYTHONUNBUFFERED": "1"}),
        Program("api", API_PORT, [str(folder / "api" / "DataFeed.Api.exe")], folder / "api",
                limit_mb=800, need_mb=500, env=api_env),
        Program("pantalla", dev.MONITOR_PORT, [PYTHON, "-m", "http.server", str(dev.MONITOR_PORT), "--bind", "127.0.0.1",
                "--directory", str(folder / "pantalla")], folder / "pantalla", limit_mb=100, need_mb=100),
    ]


# --- ventana --------------------------------------------------------------------------------------------------------------

TITLE = "GaleCore Trade · IBKR Paper"
KEEP = "Lo que haya en IBKR sigue ahí. Con GaleCore detenido nadie lo sigue ni prepara el cierre."


def window(app: Launcher, start_now: bool = False) -> None:
    import tkinter as tk
    from tkinter import messagebox, scrolledtext, ttk

    root = tk.Tk()
    root.title(TITLE)
    root.resizable(False, False)
    style = ttk.Style(root)
    style.configure(".", font=("Segoe UI", 10))
    style.configure("Big.TLabel", font=("Segoe UI Semibold", 12))
    box = ttk.Frame(root, padding=18)
    box.grid()
    cells: dict[str, tuple] = {}
    for i, (name, title) in enumerate([("tws", "TWS (lo abrís vos)"), *NAMES.items()]):
        ttk.Label(box, text=title, width=22).grid(row=i, column=0, sticky="w", pady=4)
        state, detail = tk.Label(box, width=26, anchor="w", font=("Segoe UI Semibold", 10)), ttk.Label(box, width=26)
        state.grid(row=i, column=1, sticky="w")
        detail.grid(row=i, column=2, sticky="w")
        cells[name] = (state, detail)
    alert = tk.Label(box, justify="left", anchor="w", wraplength=580, fg="#9a5b00", font=("Segoe UI", 10))
    alert.grid(row=8, column=0, columnspan=3, sticky="w", pady=(12, 0))
    bar = ttk.Frame(box)
    bar.grid(row=9, column=0, columnspan=3, sticky="we", pady=(14, 0))
    busy = {"text": ""}

    def work(text: str, job: Callable[[], object], done: Callable[[object], None] | None = None) -> None:
        """Lo que tarda corre aparte para que la ventana no se congele."""
        if busy["text"]:
            return
        busy["text"] = text
        box_result: list = []

        def run() -> None:
            try:
                box_result.append((None, job()))
            except (Exception, SystemExit) as e:  # noqa: BLE001 - se muestra; galecore_dev corta con sys.exit
                box_result.append((e, None))

        t = threading.Thread(target=run, daemon=True)
        t.start()

        def poll() -> None:
            if t.is_alive():
                root.after(200, poll)
                return
            busy["text"] = ""
            error, value = box_result[0]
            if error:
                app.note(str(error))
                messagebox.showerror(TITLE, str(error), parent=root)
            elif done:
                done(value)
            paint()

        poll()
        paint()

    def start() -> None:
        work("Iniciando…" if current() else "Preparando la primera versión: tarda unos minutos…", lambda: begin(app))

    def ask_stop(then: Callable[[], None] = lambda: None) -> None:
        def decide(found: list[str]) -> None:
            if found and not messagebox.askyesno(
                    TITLE, "Antes de detener:\n\n• " + "\n• ".join(found) + f"\n\n{KEEP}\n\n¿Detener igual?",
                    icon="warning", default="no", parent=root):
                return
            if found:
                app.note("Detenido por el trader con avisos: " + " | ".join(found))
            work("Deteniendo…", app.stop, lambda _: then())

        work("Revisando órdenes y posiciones…", app.pending, decide)

    def updated(commit: object) -> None:
        has_newer["value"] = False
        messagebox.showinfo(TITLE, f"Versión {commit} lista. Se usa la próxima vez que inicies.", parent=root)

    def update() -> None:
        work("Preparando la versión nueva: tarda unos minutos…", prepare, updated)

    def show_errors() -> None:
        w = tk.Toplevel(root)
        w.title("Errores de GaleCore Trade")
        text = scrolledtext.ScrolledText(w, width=120, height=32, font=("Consolas", 9), wrap="word")
        text.insert("1.0", app.errors())
        text.configure(state="disabled")
        text.pack(fill="both", expand=True)
        ttk.Button(w, text="Abrir la carpeta", command=lambda: os.startfile(app.logs)).pack(pady=8)

    buttons = {
        "Iniciar": start, "Detener": ask_stop,
        "Abrir GaleCore": lambda: os.startfile(f"http://localhost:{dev.MONITOR_PORT}"),
        "Ver errores": show_errors, "Actualizar versión": update,
    }
    made = {}
    for i, (text, fn) in enumerate(buttons.items()):
        made[text] = ttk.Button(bar, text=text, command=fn)
        made[text].grid(row=0, column=i, padx=(0, 8))
    colors = {"funcionando": "#1d7a46", "abierto": "#1d7a46", "arrancando": "#4a5568", "detenido": "#6b7280"}
    has_newer = {"value": newer()}

    def paint() -> None:
        rows = app.status()
        for row in rows:
            state, detail = cells[row["name"]]
            state.configure(text=row["state"].capitalize(), fg=colors.get(row["state"], "#b42318"))
            detail.configure(text=f"{row['mb']} MB · desde {row['since']:%H:%M}" if row.get("since") else "")
        states = {r["name"]: r["state"] for r in rows}
        mine = [states[n] for n in NAMES]
        notes = [busy["text"]] if busy["text"] else []
        if free_mb() < LOW_MB:
            notes.append(f"A la PC le quedan {free_mb()} MB de memoria: cerrá algún programa.")
        if states["tws"] == "cerrado" and "funcionando" in mine:
            notes.append("Abrí TWS en modo paper: sin TWS no se puede operar ni confirmar la cuenta.")
        if "caído" in mine:
            notes.append("Un programa se cayó y no volvió. Mirá los errores y tocá Iniciar.")
        alert.configure(text="\n".join(notes))
        idle = not busy["text"]
        for name, on in [("Iniciar", idle and any(s in ("detenido", "caído") for s in mine)),
                         ("Detener", idle and any(s not in ("detenido", "abierto por otro programa") for s in mine)),
                         ("Abrir GaleCore", states["pantalla"] == "funcionando"),
                         ("Actualizar versión", idle and has_newer["value"])]:
            made[name].configure(state="normal" if on else "disabled")

    def tick() -> None:
        if root.state() == "normal":  # minimizada no hace nada
            try:
                paint()
            except (Problem, psutil.Error, OSError) as e:
                alert.configure(text=str(e))
        root.after(3000, tick)

    def close() -> None:
        if busy["text"]:
            return
        if not any(app.process(n) for n in NAMES):
            if any(x.get("wanted") for x in app.state().values()):  # se cayó todo: lo que haya en IBKR quedó sin seguimiento
                ask_stop(root.destroy)
            else:
                root.destroy()
            return
        answer = messagebox.askyesnocancel(
            TITLE, "GaleCore sigue funcionando.\n\nSí: detenerlo y cerrar.\nNo: cerrar sólo esta ventana. Sigue "
            "funcionando, pero si un programa se cae no vuelve solo.", parent=root)
        if answer:
            ask_stop(root.destroy)
        elif answer is False:
            app.note("Ventana cerrada; los programas siguen")
            root.destroy()

    root.protocol("WM_DELETE_WINDOW", close)
    tick()
    if start_now:
        root.after(200, start)
    root.mainloop()


def single() -> bool:
    """Una sola ventana. La segunda trae la primera al frente y termina."""
    k32.CreateMutexW(None, False, f"Local\\GaleCoreTrade-{dev.SLOT}")
    if ctypes.get_last_error() != 183:  # ERROR_ALREADY_EXISTS
        return True
    user = ctypes.windll.user32
    if hwnd := user.FindWindowW(None, TITLE):
        user.ShowWindow(hwnd, 9)
        user.SetForegroundWindow(hwnd)
    return False


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("accion", nargs="?", choices=["ventana", "preparar", "estado", "detener"], default="ventana")
    parser.add_argument("--confirmo", action="store_true", help="detener aunque haya órdenes o posiciones")
    parser.add_argument("--iniciar", action="store_true", help="abrir la ventana e iniciar")
    args = parser.parse_args()
    if sys.stdout:
        sys.stdout.reconfigure(encoding="utf-8")
    app = Launcher(HOME, dev.LAB_DATA / "trade", programs)
    if args.accion == "ventana":
        if single():
            try:
                app.programs()  # si falta la configuración, se dice; sin consola, un error acá no se vería
                app.adopt()
                window(app, args.iniciar)
            except (Exception, SystemExit) as e:  # noqa: BLE001
                app.note(f"No abrió: {e}")
                ctypes.windll.user32.MessageBoxW(None, f"GaleCore Trade no pudo abrir.\n\n{e}", TITLE, 0x10)
                return 1
        return 0
    if args.accion == "preparar":
        try:
            print("versión lista:", prepare())
        except (Problem, subprocess.SubprocessError) as e:
            sys.exit(str(e))
        return 0
    if args.accion == "estado":
        for r in app.status():
            print(f"{r['title']}: {r['state']}" + (f", {r['mb']} MB" if r.get("mb") else ""))
    found = app.pending()
    print("\n".join(f"AVISO: {x}" for x in found) or "Sin órdenes ni posiciones, en GaleCore y en IBKR.")
    if args.accion == "detener":
        if found and not args.confirmo:
            sys.exit(f"{KEEP} Para detener igual: --confirmo")
        app.stop()
        print("detenido")
    return 0


if __name__ == "__main__":
    sys.exit(main())
