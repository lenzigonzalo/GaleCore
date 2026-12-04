"""WS-0107: «Mis operaciones», la pieza data/operaciones del espacio del trader."""

from __future__ import annotations

import json
from datetime import UTC, datetime

import pytest

from galecore_ai.adapters.cli import build_parser
from galecore_ai.application import operacion
from galecore_ai.application.knowledge import KnowledgeError

NOW = datetime(2026, 11, 28, 15, 0, tzinfo=UTC)


class FakeClient:
    """Sólo lo que usa operacion: items(kind) y put(...), con la versión de la pieza."""

    def __init__(self):
        self.row = None
        self.puts = 0
        self.bump_on_read = False

    def items(self, kind=None):
        row = self.row
        if self.bump_on_read and row:
            self.row = {**row, "version": row["version"] + 1}   # el monitor escribió entre la lectura y la escritura
        return {"items": [row] if row else [], "shared": []}

    def put(self, kind, key, *, title, content, fmt="markdown", visibility="private"):
        self.puts += 1
        version = (self.row or {"version": 0})["version"] + 1
        self.row = {"kind": kind, "key": key, "title": title, "content": content, "format": fmt,
                    "visibility": visibility, "version": version}
        return self.row


def _op(**kw):
    base = {"symbol": "nvda", "side": "buy", "qty": 10, "price": 181.2, "at": "2026-11-28T11:00",
            "words": "compré 10 NVDA", "prompt": "registrá mi compra", "now": NOW}
    return operacion.build(**{**base, **kw})


def test_build_normalizes_and_takes_new_york_when_no_zone():
    op = _op(note="rompe el máximo", chat="c1", project="nvda")
    assert op["symbol"] == "NVDA" and op["side"] == "buy" and op["at"] == "2026-11-28T11:00:00-05:00"
    assert op["note"] == "rompe el máximo" and op["chat"] == "c1" and op["created_at"] == NOW.isoformat()
    assert op["id"].startswith("op-20261128150000-")
    assert "instrument" not in op   # lo que no vino, no se guarda vacío


def test_at_keeps_zone_and_accepts_a_date_alone():
    assert operacion.parse_at("2026-11-28T11:00:00+00:00") == "2026-11-28T11:00:00+00:00"
    assert operacion.parse_at("2026-11-28") == "2026-11-28"


@pytest.mark.parametrize("kw", [
    {"symbol": "nvda 1"}, {"side": "hold"}, {"qty": 0}, {"qty": -1}, {"price": 0}, {"price": float("nan")},
    {"at": "ayer"}, {"at": ""}, {"words": " "}, {"prompt": ""},
])
def test_build_refuses_what_is_wrong(kw):
    with pytest.raises(KnowledgeError):
        _op(**kw)


def test_add_list_remove_in_the_data_piece():
    client = FakeClient()
    a = operacion.add(client, _op())
    b = operacion.add(client, _op(symbol="amd", side="sell", price=140))
    assert client.row["kind"] == "data" and client.row["key"] == "operaciones" and client.row["format"] == "json"
    assert [o["id"] for o in json.loads(client.row["content"])["operations"]] == [a["id"], b["id"]]
    assert [o["symbol"] for o in operacion.listing(client, "amd")] == ["AMD"]
    assert len(operacion.listing(client)) == 2
    operacion.remove(client, a["id"])
    assert [o["id"] for o in operacion.listing(client)] == [b["id"]]
    with pytest.raises(KnowledgeError):
        operacion.remove(client, "op-no-existe")


def test_does_not_overwrite_a_piece_that_changed_meanwhile():
    client = FakeClient()
    operacion.add(client, _op())
    client.bump_on_read = True
    with pytest.raises(KnowledgeError, match="cambió"):
        operacion.add(client, _op(symbol="amd"))
    assert client.puts == 1


def test_unreadable_piece_is_an_error_not_empty():
    client = FakeClient()
    client.row = {"kind": "data", "key": "operaciones", "content": "no es json", "version": 1}
    with pytest.raises(KnowledgeError):
        operacion.listing(client)


def test_cli_declares_the_commands():
    p = build_parser()
    a = p.parse_args(["operacion", "add", "--symbol", "NVDA", "--side", "buy", "--qty", "10", "--price", "181.2",
                      "--at", "2026-11-28", "--text", "t", "--prompt", "p"])
    assert a.operacion_command == "add" and a.qty == 10
    assert p.parse_args(["operacion", "list", "--symbol", "NVDA"]).symbol == "NVDA"
    assert p.parse_args(["operacion", "remove", "op-1"]).id == "op-1"
