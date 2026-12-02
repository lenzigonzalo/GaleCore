"""WS-0107 (D-0018): a board is a recipe; every piece is checked against one real answer before it is written."""

from __future__ import annotations

import json
from datetime import date

import pytest

from galecore_ai.application import board, gap_log, overview
from galecore_ai.application.knowledge import KnowledgeError
from tests.unit.test_knowledge import kb  # noqa: F401  (kb is a fixture)
from tests.unit.test_overview import _workspace

TODAY = date(2026, 12, 2)
GEX = {"gex": {"global": {"callWall": 620, "putWall": 580}, "strikes": [{"strike": 620, "netGex": 34147.27}]}}
PIECE = {"id": "muros", "title": "Muros", "shape": "numbers", "capability": "compute.gex_analysis",
         "params": {"symbol": "QQQ"},
         "fields": [{"path": "gex.global.callWall", "label": "Call wall", "format": "price"}]}


class Ask:
    def __init__(self, data=GEX, error=None):
        self.data, self.error, self.calls = data, error, []

    def __call__(self, capability, params):
        self.calls.append((capability, params))
        if self.error:
            raise RuntimeError(self.error)
        return self.data


@pytest.fixture
def proj(kb):  # noqa: F811
    d = _workspace(kb, "p")
    board.new(kb, "p", "qqq", title="QQQ", about=["QQQ"])
    return kb, d / "files"


def _stored(files):
    return json.loads((files / "qqq.board.json").read_text(encoding="utf-8"))


def _refused(code, fn, *a, **k):
    with pytest.raises(board.BoardError) as exc:
        fn(*a, **k)
    assert exc.value.code == code
    return exc.value


def test_new_add_show(proj):
    kb, _ = proj  # noqa: F811
    out = board.add_piece(kb, "p", "qqq", PIECE, Ask(), TODAY)
    assert out == {"ok": True, "board": "qqq", "path": "files/qqq.board.json", "version": 2, "pieces": ["muros"]}
    shown = board.show(kb, "p", "qqq")
    assert shown["schema"] == "galecore.board/1" and shown["about"] == ["QQQ"] and shown["updated_at"]
    assert shown["pieces"][0]["request"] == {"path": "/App/Gex/Analysis", "query": {"symbol": "QQQ"}}
    assert shown["pieces"][0]["refresh"] == "5m"
    _refused("board_exists", board.new, kb, "p", "qqq", title="otra")
    _refused("piece_exists", board.add_piece, kb, "p", "qqq", PIECE, Ask(), TODAY)


def test_unknown_project_is_refused(kb):  # noqa: F811
    with pytest.raises(KnowledgeError):
        board.new(kb, "nada", "x", title="X")


def test_symbol_becomes_ticker_when_the_capability_takes_ticker(proj):
    kb, _ = proj  # noqa: F811
    piece = {"title": "Facts", "shape": "number", "capability": "filings.sec_facts",
             "params": {"symbol": "QQQ", "Tag": "Revenues"}, "fields": [{"path": "gex.global.callWall"}]}
    board.add_piece(kb, "p", "qqq", piece, Ask(), TODAY)
    stored = board.show(kb, "p", "qqq")["pieces"][0]
    assert stored["id"] == "facts" and stored["params"]["Ticker"] == "QQQ" and "symbol" not in stored["params"]
    assert stored["request"]["query"]["Ticker"] == "QQQ"


def test_relative_dates_are_kept_and_resolved_to_validate(proj):
    kb, _ = proj  # noqa: F811
    ask = Ask(data={"data": [{"time": 1, "close": 5.0}]})
    piece = {"title": "Velas", "shape": "candles", "capability": "market_data.candles",
             "params": {"symbol": "QQQ", "interval": "1d", "fromTime": "-90d"}, "rows": "data"}
    board.add_piece(kb, "p", "qqq", piece, ask, TODAY)
    assert ask.calls[0][1]["fromTime"] == "2026-09-03"
    stored = board.show(kb, "p", "qqq")["pieces"][0]
    assert stored["request"]["query"]["fromTime"] == "-90d" and stored["request"]["relative"] == ["fromTime"]
    assert stored["refresh"] == "live"


def test_macro_calendar_default_window_is_relative(proj):
    kb, _ = proj  # noqa: F811
    piece = {"title": "Calendario", "shape": "list", "capability": "calendar.macro_releases", "rows": "items",
             "fields": [{"path": "name"}]}
    board.add_piece(kb, "p", "qqq", piece, Ask(data={"items": [{"name": "CPI"}]}), TODAY)
    req = board.show(kb, "p", "qqq")["pieces"][0]["request"]
    assert (req["query"]["From"], req["query"]["To"]) == ("-0d", "+60d") and req["relative"] == ["From", "To"]
    assert req["query"]["ReleaseIds"]


def test_live_is_refused_outside_quotes_and_candles(proj):
    kb, files = proj  # noqa: F811
    e = _refused("invalid_piece", board.add_piece, kb, "p", "qqq", {**PIECE, "refresh": "live"}, Ask(), TODAY)
    assert "live" in e.message
    assert _stored(files)["pieces"] == []


def test_shape_rules(proj):
    kb, _ = proj  # noqa: F811
    for bad in ({"shape": "number", "fields": []}, {"shape": "table"}, {"shape": "line", "rows": "gex.strikes"},
                {"shape": "cubos"}, {"unit_x": 1}, {"refresh": "cada rato"}):
        _refused("invalid_piece", board.add_piece, kb, "p", "qqq", {**PIECE, **bad}, Ask(), TODAY)


def test_unknown_capability_writes_nothing_and_notes_the_gap(proj):
    kb, files = proj  # noqa: F811
    e = _refused("unknown_capability", board.add_piece, kb, "p", "qqq",
                 {**PIECE, "capability": "compute.nada", "title": "Magia"}, Ask(), TODAY)
    assert _stored(files)["pieces"] == []
    noted = gap_log.items(kb.base)
    assert [(g["id"], g["kind"]) for g in noted] == [("magia", "data")] and e.detail["gap"]["id"] == "magia"
    assert noted[0]["occurrences"][0]["why"] == "tablero p/qqq"


def test_missing_params_before_calling(proj):
    kb, _ = proj  # noqa: F811
    ask = Ask()
    _refused("missing_params", board.add_piece, kb, "p", "qqq", {**PIECE, "params": {}}, ask, TODAY)
    assert ask.calls == []


def test_bad_path_lists_what_is_there_and_writes_nothing(proj):
    kb, files = proj  # noqa: F811
    piece = {**PIECE, "fields": [{"path": "gex.global.callWal"}]}
    e = _refused("bad_path", board.add_piece, kb, "p", "qqq", piece, Ask(), TODAY)
    assert "callWall" in e.detail["available"] and "callWall" in e.message
    _refused("bad_path", board.add_piece, kb, "p", "qqq", {**PIECE, "shape": "table", "rows": "gex.nada"}, Ask(), TODAY)
    assert _stored(files)["pieces"] == []


def test_rows_fields_are_looked_up_in_the_first_row_and_indexes_work(proj):
    kb, _ = proj  # noqa: F811
    table = {"title": "Strikes", "shape": "table", "capability": "compute.gex_analysis", "params": {"symbol": "QQQ"},
             "rows": "gex.strikes", "fields": [{"path": "strike"}, {"path": "netGex", "unit": "musd"}]}
    board.add_piece(kb, "p", "qqq", table, Ask(), TODAY)
    first = {**PIECE, "id": "primero", "shape": "number", "fields": [{"path": "gex.strikes.0.netGex"}]}
    board.add_piece(kb, "p", "qqq", first, Ask(), TODAY)
    _refused("bad_path", board.add_piece, kb, "p", "qqq", {**table, "id": "otra", "fields": [{"path": "precio"}]},
             Ask(), TODAY)


def test_api_error_writes_nothing(proj):
    kb, files = proj  # noqa: F811
    e = _refused("api_error", board.add_piece, kb, "p", "qqq", PIECE, Ask(error="HTTP 500: boom\ntrace"), TODAY)
    assert "boom" in e.message and "trace" not in e.message
    assert _stored(files)["pieces"] == [] and _stored(files)["version"] == 1


def test_set_keeps_the_previous_version_and_bumps_it(proj):
    kb, files = proj  # noqa: F811
    board.add_piece(kb, "p", "qqq", PIECE, Ask(), TODAY)
    out = board.set_piece(kb, "p", "qqq", "muros", {**PIECE, "title": "Muros nuevos"}, Ask(), TODAY)
    assert out["version"] == 3
    assert board.show(kb, "p", "qqq")["pieces"][0]["title"] == "Muros nuevos"
    old = json.loads((files / ".boards" / "qqq" / "v2.json").read_text(encoding="utf-8"))
    assert old["pieces"][0]["title"] == "Muros" and (files / ".boards" / "qqq" / "v1.json").is_file()
    _refused("piece_not_found", board.set_piece, kb, "p", "qqq", "nada", PIECE, Ask(), TODAY)
    _refused("invalid_piece", board.set_piece, kb, "p", "qqq", "muros", {**PIECE, "id": "otro"}, Ask(), TODAY)


def test_remove_and_move_do_not_call_galecore(proj):
    kb, _ = proj  # noqa: F811
    for pid in ("a", "b", "c"):
        board.add_piece(kb, "p", "qqq", {**PIECE, "id": pid}, Ask(), TODAY)
    assert board.move_piece(kb, "p", "qqq", "c", 0)["pieces"] == ["c", "a", "b"]
    assert board.remove_piece(kb, "p", "qqq", "a")["pieces"] == ["c", "b"]
    _refused("piece_not_found", board.remove_piece, kb, "p", "qqq", "a")
    _refused("bad_index", board.move_piece, kb, "p", "qqq", "c", 5)


def test_list_boards(proj):
    kb, files = proj  # noqa: F811
    (files / "roto.board.json").write_text("{", encoding="utf-8")
    out = board.list_boards(kb, "p")["boards"]
    assert [(b["name"], b.get("broken")) for b in out] == [("qqq", None), ("roto", True)]


def test_overview_lists_boards_with_kind_and_the_broken_one(proj):
    kb, files = proj  # noqa: F811
    board.add_piece(kb, "p", "qqq", PIECE, Ask(), TODAY)
    (files / "roto.board.json").write_text("{", encoding="utf-8")
    (files / "viejo.html").write_text("<html></html>", encoding="utf-8")
    boards = {b["name"]: b for b in overview.overview(kb, "p")["boards"]}
    assert set(boards) == {"qqq", "roto", "viejo.html"}
    assert (boards["qqq"]["kind"], boards["qqq"]["title"], boards["qqq"]["about"]) == ("board", "QQQ", ["QQQ"])
    assert boards["qqq"]["path"] == "files/qqq.board.json"
    assert boards["roto"]["broken"] is True and boards["roto"]["title"] == "roto"
    assert boards["viejo.html"]["kind"] == "html" and "broken" not in boards["viejo.html"]
