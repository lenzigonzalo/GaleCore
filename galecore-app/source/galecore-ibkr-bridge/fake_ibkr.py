"""El puente verdadero, por red, contra un IBKR de mentira: sólo para pruebas. No importa ninguna conexión a TWS ni puede enviar órdenes.

    python fake_ibkr.py CARPETA [segundos hasta ejecutar] [segundos hasta informar la comisión]

Repite un condor como el de las pruebas, con precios y comisiones inventados. Escribe el puerto en la salida y termina cuando se cierra la entrada.
"""
import asyncio, sys, threading, time
from datetime import datetime, timezone
from decimal import Decimal
from http.server import ThreadingHTTPServer
from pathlib import Path
from types import SimpleNamespace as NS
from bridge import Bridge, make_handler
from test_bridge import FakeIB

# Precio y comisión de cada pata, al abrir y al cerrar.
OPEN = {("C", 768.0): (2.31, 0.6618), ("C", 763.0): (3.34, 0.668431), ("P", 705.0): (4.71, 0.671207), ("P", 700.0): (4.12, 0.6618)}
CLOSE = {("C", 768.0): (2.22, 0.666105), ("C", 763.0): (3.36, 0.6618), ("P", 705.0): (4.93, 0.6618), ("P", 700.0): (4.21, 0.670214)}


class CondorIB(FakeIB):
    def __init__(self, delay: float, late: float):
        super().__init__(status="Submitted"); self.delay, self.late, self.done = delay, late, []

    async def qualifyContractsAsync(self, *cs):
        self.legs = {}
        for c in await super().qualifyContractsAsync(*cs): self.legs[c.conId] = c
        return list(cs)

    def placeOrder(self, contract, o):
        t = super().placeOrder(contract, o); threading.Timer(self.delay, self.execute, (t, dict(self.legs))).start(); return t

    def execute(self, t, legs):
        if t.orderStatus.status == "Cancelled": return
        closing = bool(self._positions); prices, now, rows = CLOSE if closing else OPEN, datetime.now(timezone.utc), []
        for i, l in enumerate(t.contract.comboLegs):
            c = legs[l.conId]; price, fee = prices[(c.right[:1], float(c.strike))]; key = f"{t.order.orderRef[-4:]}.{i}.01"
            rows.append(NS(contract=NS(symbol="SPY", secType="OPT", right=c.right[:1], strike=float(c.strike), lastTradeDateOrContractMonth=c.lastTradeDateOrContractMonth), commissionReport=NS(execId="", commissionAndFees=None, currency=""),
                           execution=NS(execId=key, orderRef=t.order.orderRef, price=price, shares=Decimal(1), side="BOT" if l.action == "BUY" else "SLD", time=now, permId=len(self.sent), cumQty=Decimal(1))))
            threading.Timer(self.late, lambda f=rows[-1], fee=fee: setattr(f, "commissionReport", NS(execId=f.execution.execId, commissionAndFees=fee, currency="USD"))).start()
        self._positions = [] if closing else [NS(account="DU1234567", position=Decimal(-1 if f.execution.side == "SLD" else 1), avgCost=100.0, contract=f.contract) for f in rows]
        self.done += rows; self.executions = self.done
        t.orderStatus.remaining, t.orderStatus.avgFillPrice = 0, sum(Decimal(str(f.execution.price)) * (1 if f.execution.side == "BOT" else -1) for f in rows); t.orderStatus.status = "Filled"

    def fills(self): return self.done


async def serve(folder: Path, delay: float, late: float):
    (folder / "ibkr-account.txt").write_text("DU1234567", "utf-8"); (folder / "bridge.token").write_text("prueba", "utf-8")
    server = ThreadingHTTPServer(("127.0.0.1", 0), make_handler(Bridge(CondorIB(delay, late), folder, 7497), asyncio.get_running_loop(), "prueba"))
    threading.Thread(target=server.serve_forever, daemon=True).start(); print(server.server_address[1], flush=True)
    await asyncio.to_thread(sys.stdin.read); server.shutdown()


if __name__ == "__main__":
    asyncio.run(serve(Path(sys.argv[1]), *(float(x) for x in (sys.argv[2:] + ["1", "2"][len(sys.argv) - 2:])[:2])))
