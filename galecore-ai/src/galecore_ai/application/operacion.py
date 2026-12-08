"""«Mis operaciones» (WS-0107): lo que el trader cuenta que compró o vendió, para marcarlo sobre el precio.

La fuente de verdad es una pieza del espacio del trader: kind ``data``, key ``operaciones``, contenido
``{"operations": [...]}``. No es la cuenta del broker ni SHADOW: es lo que el trader dijo, con sus palabras.
Se lee, se cambia y se escribe con el ``SpaceClient``; si la versión de la pieza cambió mientras tanto (el monitor
borró una), no se pisa: se pide repetir.
"""

from __future__ import annotations

import json
import math
import re
import uuid
from datetime import UTC, date, datetime
from zoneinfo import ZoneInfo

from galecore_ai.adapters.galecore_space import SpaceClient
from galecore_ai.application.knowledge import KnowledgeError

SYMBOL = re.compile(r"^[A-Z][A-Z0-9.]{0,9}$")   # el mismo de watch.py
KIND, KEY, TITLE = "data", "operaciones", "Mis operaciones"
NY = ZoneInfo("America/New_York")
SIDES = ("buy", "sell")


def parse_at(value: str) -> str:
    """Fecha («2026-11-28») o fecha y hora; sin zona se toma America/New_York. Devuelve ISO (con zona si trae hora)."""
    text = (value or "").strip()
    if not text:
        raise KnowledgeError("--at: la fecha de la operación (AAAA-MM-DD o AAAA-MM-DDTHH:MM)")
    try:
        if re.fullmatch(r"\d{4}-\d{2}-\d{2}", text):
            return date.fromisoformat(text).isoformat()
        at = datetime.fromisoformat(text)
    except ValueError:
        raise KnowledgeError(f"--at {value!r}: no es una fecha ISO (AAAA-MM-DD o AAAA-MM-DDTHH:MM)") from None
    return (at.replace(tzinfo=NY) if at.tzinfo is None else at).isoformat()


def build(*, symbol: str, side: str, qty: float, price: float, at: str, words: str, prompt: str,
          instrument: str | None = None, note: str | None = None, chat: str | None = None,
          project: str | None = None, now: datetime | None = None) -> dict:
    """Una operación validada; levanta KnowledgeError con lo que falta o está mal."""
    symbol = (symbol or "").strip().upper()
    if not SYMBOL.match(symbol):
        raise KnowledgeError(f"symbol {symbol!r}: a ticker such as SPY")
    if side not in SIDES:
        raise KnowledgeError("--side: buy o sell")
    for name, n in (("--qty", qty), ("--price", price)):
        if not isinstance(n, (int, float)) or not math.isfinite(n) or n <= 0:
            raise KnowledgeError(f"{name}: un número mayor que 0")
    if not (words or "").strip() or not (prompt or "").strip():
        raise KnowledgeError("una operación guarda las palabras del trader y su pedido (--text, --prompt)")
    now = now or datetime.now(UTC)
    op = {"id": f"op-{now:%Y%m%d%H%M%S}-{uuid.uuid4().hex[:6]}", "symbol": symbol, "side": side, "qty": qty,
          "price": price, "at": parse_at(at), "instrument": instrument, "note": note, "chat": chat,
          "project": project, "words": words.strip(), "created_at": now.isoformat()}
    return {k: v for k, v in op.items() if v not in (None, "")}


def _read(client: SpaceClient) -> tuple[list[dict], dict | None]:
    """(operaciones, pieza) tal como están hoy en el espacio; una pieza ilegible es un error, no «vacío»."""
    item = next((i for i in client.items(KIND)["items"] if i["key"] == KEY), None)
    if item is None:
        return [], None
    try:
        ops = json.loads(item["content"]).get("operations", [])
    except (ValueError, AttributeError):
        raise KnowledgeError("la pieza data/operaciones no es un JSON {operations: [...]}: no se toca") from None
    return [o for o in ops if isinstance(o, dict)], item


def _write(client: SpaceClient, ops: list[dict], seen: dict | None) -> None:
    """Escribe la lista; si la versión de la pieza ya no es la que se leyó, no pisa."""
    now_item = next((i for i in client.items(KIND)["items"] if i["key"] == KEY), None)
    if (now_item or {}).get("version") != (seen or {}).get("version"):
        raise KnowledgeError("la pieza de operaciones cambió mientras se escribía; repetí el comando")
    client.put(KIND, KEY, title=TITLE, content=json.dumps({"operations": ops}, ensure_ascii=False),
               fmt="json", visibility="private")


def add(client: SpaceClient, op: dict) -> dict:
    ops, item = _read(client)
    _write(client, [*ops, op], item)
    return op


def remove(client: SpaceClient, op_id: str) -> dict:
    ops, item = _read(client)
    gone = next((o for o in ops if o.get("id") == op_id), None)
    if gone is None:
        raise KnowledgeError(f"no hay una operación {op_id!r}")
    _write(client, [o for o in ops if o.get("id") != op_id], item)
    return gone


def listing(client: SpaceClient, symbol: str | None = None) -> list[dict]:
    ops, _ = _read(client)
    sym = (symbol or "").strip().upper()
    return [o for o in ops if not sym or o.get("symbol") == sym]
