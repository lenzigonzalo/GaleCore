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


# ── apply: several operations, one write ──────────────────────────────────────

def _add(pid, **extra):
    return {"op": "add", "piece": {**PIECE, "id": pid, **extra}}


def test_apply_creates_the_board_with_four_adds_in_one_write(kb):  # noqa: F811
    d = _workspace(kb, "p")
    ask = Ask()
    out = board.apply_ops(kb, "p", "nuevo", [_add(x) for x in "abcd"], ask, title="Nuevo", about=["SPY"], today=TODAY)
    # Decision: creating + applying is ONE write, so the new board is at version 1 (not 2) and leaves no backup.
    assert out["ok"] and out["created"] and out["version"] == 1 and out["pieces"] == ["a", "b", "c", "d"]
    assert [a["id"] for a in out["applied"]] == ["a", "b", "c", "d"] and out["failed"] == []
    assert not (d / "files" / ".boards").exists()
    assert board.show(kb, "p", "nuevo")["about"] == ["SPY"]
    assert len(ask.calls) == 1   # four pieces of the same capability and params -> one call


def test_apply_without_title_on_a_missing_board_is_refused(kb):  # noqa: F811
    _workspace(kb, "p")
    e = _refused("board_not_found", board.apply_ops, kb, "p", "nuevo", [_add("a")], Ask(), today=TODAY)
    assert "--title" in e.message


def test_apply_where_every_piece_fails_leaves_no_new_board(kb):  # noqa: F811
    d = _workspace(kb, "p")
    out = board.apply_ops(kb, "p", "nuevo", [{"op": "add_library", "key": "no-existe"}], Ask(), title="Nuevo", today=TODAY)
    assert out["ok"] is False and out["applied"] == [] and out["created"] is False
    assert not (d / "files" / "nuevo.board.json").exists()   # reintentar la plantilla no deja «nuevo-2» vacíos


def test_apply_memoizes_ask_per_capability_and_params(proj):
    kb, _ = proj  # noqa: F811
    ask = Ask()
    ops = [_add("a"), _add("b"), _add("c", params={"symbol": "SPY"})]
    board.apply_ops(kb, "p", "qqq", ops, ask, today=TODAY)
    assert [c[1]["symbol"] for c in ask.calls] == ["QQQ", "SPY"]


def test_apply_mixes_ok_and_failed_and_notes_the_gap(proj):
    kb, files = proj  # noqa: F811
    board.apply_ops(kb, "p", "qqq", [_add("a"), _add("b")], Ask(), today=TODAY)   # version 1 -> 2
    ops = [{"op": "remove", "id": "a"}, _add("x", capability="compute.nada", title="Magia")]
    out = board.apply_ops(kb, "p", "qqq", ops, Ask(), title="QQQ nuevo", today=TODAY)
    assert out["ok"] is False and out["pieces"] == ["b"] and out["version"] == 3
    assert out["applied"] == [{"i": 0, "op": "remove", "id": "a"}]
    (bad,) = out["failed"]
    assert (bad["i"], bad["op"], bad["id"], bad["error"]) == (1, "add", "x", "unknown_capability")
    assert bad["gap"]["id"] == "magia" and [g["id"] for g in gap_log.items(kb.base)] == ["magia"]
    assert _stored(files)["title"] == "QQQ nuevo" and (files / ".boards" / "qqq" / "v2.json").is_file()
    assert not (files / ".boards" / "qqq" / "v3.json").exists()   # one backup for the whole apply


def test_apply_with_nothing_applied_does_not_write(proj):
    kb, files = proj  # noqa: F811
    before = (files / "qqq.board.json").read_text(encoding="utf-8")
    ops = [{"op": "remove", "id": "nada"}, {"op": "bailar"}, {"op": "add"}, 7]
    out = board.apply_ops(kb, "p", "qqq", ops, Ask(), title="Otro título", today=TODAY)
    assert out["ok"] is False and out["applied"] == [] and out["created"] is False and out["version"] == 1
    assert [f["error"] for f in out["failed"]] == ["piece_not_found", "invalid_op", "invalid_op", "invalid_op"]
    assert out["failed"][0]["id"] == "nada" and [f["i"] for f in out["failed"]] == [0, 1, 2, 3]
    assert (files / "qqq.board.json").read_text(encoding="utf-8") == before


def test_apply_move_and_set_inside_one_apply(proj):
    kb, files = proj  # noqa: F811
    board.apply_ops(kb, "p", "qqq", [_add("a"), _add("b"), _add("c")], Ask(), today=TODAY)
    ops = [{"op": "move", "id": "c", "to": 0}, {"op": "set", "id": "a", "piece": {k: v for k, v in PIECE.items() if k != "id"} | {"title": "Nueva"}},
           {"op": "move", "id": "b", "to": 9}, {"op": "add", "piece": {**PIECE, "id": "c"}}]
    out = board.apply_ops(kb, "p", "qqq", ops, Ask(), today=TODAY)
    assert out["pieces"] == ["c", "a", "b"] and [a["op"] for a in out["applied"]] == ["move", "set"]
    assert [f["error"] for f in out["failed"]] == ["bad_index", "piece_exists"]
    assert next(p for p in _stored(files)["pieces"] if p["id"] == "a")["title"] == "Nueva"


def test_apply_ops_must_be_a_non_empty_list(proj):
    kb, _ = proj  # noqa: F811
    for bad in ({"op": "add"}, [], "x"):
        _refused("invalid_ops", board.apply_ops, kb, "p", "qqq", bad, Ask(), today=TODAY)


# ── Layout, info and library (WS-0107 paso 4) ─────────────────────────────────

def _apply(kb, ops, ask=None):  # noqa: F811
    ask = ask or Ask()
    return board.apply_ops(kb, "p", "qqq", ops, ask, today=TODAY), ask


def test_layout_op_sets_positions_without_calling_galecore(proj):
    kb, _ = proj  # noqa: F811
    board.add_piece(kb, "p", "qqq", PIECE, Ask(), TODAY)
    ask = Ask()
    out, _ = _apply(kb, [{"op": "layout", "items": [{"id": "muros", "x": 6, "y": 2, "w": 6, "h": 3}]}], ask)
    assert out["ok"] and out["applied"] == [{"i": 0, "op": "layout", "id": "muros"}] and ask.calls == []
    assert board.show(kb, "p", "qqq")["pieces"][0]["layout"] == {"x": 6, "y": 2, "w": 6, "h": 3}


@pytest.mark.parametrize("item", [{"x": 8, "y": 0, "w": 6, "h": 3}, {"x": 0, "y": 0, "w": 13, "h": 3},
                                  {"x": 0, "y": 0, "w": 6, "h": 9}, {"x": 0, "y": -1, "w": 6, "h": 3},
                                  {"x": 0, "y": 0, "w": 2, "h": 3}, {"x": 0, "y": 0, "w": 6.5, "h": 3},
                                  {"x": 0, "y": 0, "w": 6}])
def test_layout_out_of_range_fails_that_op_only(proj, item):
    kb, _ = proj  # noqa: F811
    board.add_piece(kb, "p", "qqq", PIECE, Ask(), TODAY)
    out, _ = _apply(kb, [{"op": "layout", "items": [{"id": "muros", **item}]}])
    assert out["applied"] == [] and out["failed"][0]["error"] == "invalid_layout"
    assert "layout" not in board.show(kb, "p", "qqq")["pieces"][0]


def test_layout_below_the_minimum_says_the_minimum(proj):
    kb, _ = proj  # noqa: F811
    candles = {"id": "precio", "title": "Precio", "shape": "candles", "capability": "market_data.candles",
               "params": {"symbol": "QQQ", "interval": "1d", "fromTime": "-90d"}}
    board.add_piece(kb, "p", "qqq", candles, Ask({"data": []}), TODAY)
    out, _ = _apply(kb, [{"op": "layout", "items": [{"id": "precio", "x": 0, "y": 0, "w": 5, "h": 3}]}])
    assert "mínimo 6×3 para velas" in out["failed"][0]["message"]


def test_min_size_by_shape():
    numbers = {"shape": "numbers", "fields": [{}] * 4}
    assert board.min_size(numbers) == (7, 2) and board.min_size({"shape": "numbers", "fields": [{}]}) == (3, 2)
    assert board.min_size({"shape": "table", "limit": 5}) == (4, 4) and board.min_size({"shape": "table"}) == (4, 4)
    assert [board.min_size({"shape": s}) for s in ("candles", "line", "number", "list", "gex_profile")] == [
        (6, 3), (3, 3), (3, 2), (4, 3), (4, 4)]
    # un vega de sólo textos se achica como una tarjeta de número (igual que el monitor)
    text = {"shape": "vega", "spec": {"layer": [{"mark": "text"}, {"mark": {"type": "text"}}]}}
    assert board.min_size(text) == (2, 2) and board.min_size({"shape": "vega", "spec": {"mark": "line"}}) == (4, 3)


def test_layout_bad_item_fails_the_whole_op_and_unknown_id(proj):
    kb, _ = proj  # noqa: F811
    board.add_piece(kb, "p", "qqq", PIECE, Ask(), TODAY)
    good = {"id": "muros", "x": 0, "y": 0, "w": 6, "h": 3}
    out, _ = _apply(kb, [{"op": "layout", "items": [good, {"id": "nada", "x": 0, "y": 0, "w": 6, "h": 3}]}])
    assert out["failed"][0]["error"] == "piece_not_found"
    assert "layout" not in board.show(kb, "p", "qqq")["pieces"][0]


def test_layout_in_add_is_validated_and_stored(proj):
    kb, _ = proj  # noqa: F811
    _refused("invalid_layout", board.add_piece, kb, "p", "qqq", {**PIECE, "layout": {"x": 0, "y": 0, "w": 1, "h": 2}},
             Ask(), TODAY)
    board.add_piece(kb, "p", "qqq", {**PIECE, "layout": {"x": 0, "y": 1, "w": 4, "h": 2}}, Ask(), TODAY)
    assert board.show(kb, "p", "qqq")["pieces"][0]["layout"] == {"x": 0, "y": 1, "w": 4, "h": 2}


def test_info_is_written_by_the_harness(proj):
    kb, _ = proj  # noqa: F811
    board.add_piece(kb, "p", "qqq", {**PIECE, "info": {"what": "inventado", "origin": "otro", "refresh": "x"}}, Ask(), TODAY)
    info = board.show(kb, "p", "qqq")["pieces"][0]["info"]
    assert info == {"what": PIECE["title"],
                    "origin": "GaleCore, sobre la cadena de Tastytrade", "refresh": "cada 5 min"}


def test_info_origin_by_route_and_default(proj):
    kb, _ = proj  # noqa: F811
    macro = {"title": "Releases", "shape": "table", "capability": "calendar.macro_releases", "rows": "data",
             "fields": [{"path": "date"}]}
    news = {"title": "News", "shape": "list", "capability": "news.by_ticker", "rows": "data", "refresh": "1h",
            "fields": [{"path": "title"}]}
    board.add_piece(kb, "p", "qqq", macro, Ask({"data": [{"date": "2026-12-04"}]}), TODAY)
    board.add_piece(kb, "p", "qqq", news, Ask({"data": [{"title": "t"}]}), TODAY)
    macro_info, news_info = (p["info"] for p in board.show(kb, "p", "qqq")["pieces"])
    assert macro_info["origin"] == "FRED" and macro_info["what"] == "Releases"
    assert news_info["origin"] == "GaleCore" and news_info["refresh"] == "cada hora"


def test_library_lists_groups_and_templates():
    lib = board.library()
    keys = {e["key"] for g in lib["groups"] for e in g["pieces"]}
    assert lib["ok"] and {"velas", "muros", "top-strikes", "vix"} <= keys
    assert all(k in keys for t in lib["templates"] for k in t["pieces"])


MACRO = {"strip": [{"name": "S&P 500", "last": 7305.0, "unit": "pts", "changeDay": -1.49, "changeUnit": "%"}],
         "tabs": [{"sections": [{"groups": [{"name": "Acciones", "rows": [{"name": "S&P 500", "last": 7305.0, "unit": "pts",
                                                                            "changeDay": -1.49, "changeUnit": "%",
                                                                            "spark": [{"value": 1.0}]}]}]}]}]}


def test_group_unit_from_and_delta_are_checked_against_the_answer(proj):
    """§9: Macro como tablero; la tabla por pregunta (group), la unidad de cada fila (unit_from) y el cambio del número."""
    kb, _ = proj  # noqa: F811
    nums = {"id": "n", "title": "Mercado hoy", "shape": "numbers", "capability": "macro.board",
            "fields": [{"path": "strip.0.last", "label": "S&P", "label_from": "strip.0.name", "unit_from": "strip.0.unit",
                        "delta": {"path": "strip.0.changeDay", "unit_from": "strip.0.changeUnit"}}]}
    table = {"id": "t", "title": "Riesgo", "shape": "table", "capability": "macro.board",
             "rows": "tabs.0.sections.0.groups", "group": {"rows": "rows", "label": "name"},
             "fields": [{"path": "name"}, {"path": "last", "unit_from": "unit"},
                        {"path": "changeDay", "format": "change", "unit_from": "changeUnit"}, {"path": "spark", "format": "spark"}]}
    out, _ = _apply(kb, [{"op": "add", "piece": nums}, {"op": "add", "piece": table},
                         {"op": "add", "piece": {**table, "id": "x", "fields": [{"path": "name", "unit_from": "nada"}]}},
                         {"op": "add", "piece": {**nums, "id": "y", "group": {"rows": "rows"}}},
                         {"op": "add", "piece": {**nums, "id": "z", "fields": [{"path": "strip.0.last", "delta": {"path": "strip.0.x"}}]}}],
                    Ask(MACRO))
    assert [a["id"] for a in out["applied"]] == ["n", "t"]
    assert [(f["id"], f["error"]) for f in out["failed"]] == [("x", "bad_path"), ("y", "invalid_piece"), ("z", "bad_path")]


def test_board_templates_name_their_pieces_and_symbol():
    """§9: las plantillas de ＋ Abrir (Macro global, Argentina, Métricas) tienen título y sólo piezas de la biblioteca."""
    lib = board.library()
    entries = {e["key"]: e for g in lib["groups"] for e in g["pieces"]}
    made = {t["key"]: t for t in lib["templates"] if t.get("title")}
    assert {"macro-global", "argentina", "metricas"} <= set(made)
    for t in made.values():
        assert t["pieces"] and all(k in entries for k in t["pieces"])
        pieces = {entries[k]["piece"]["id"]: entries[k]["piece"] for k in t["pieces"]}
        assert {i["id"] for i in t["layout"]} == set(pieces)   # el orden de la página: cada pieza con su lugar
        for item in t["layout"]:
            board._check_layout({k: v for k, v in item.items() if k != "id"}, pieces[item["id"]])
        assert bool(t.get("needs_symbol")) == ("{symbol}" in t["title"]) == any(entries[k]["needs_symbol"] for k in t["pieces"])


def test_add_library_expands_with_symbol(proj):
    kb, _ = proj  # noqa: F811
    ask = Ask()
    out, _ = _apply(kb, [{"op": "add_library", "key": "muros", "symbol": "spy"},
                         {"op": "add_library", "key": "muros", "symbol": "QQQ"}], ask)
    assert out["ok"] and out["pieces"] == ["muros-spy", "muros-qqq"]
    piece = board.show(kb, "p", "qqq")["pieces"][0]
    assert piece["params"] == {"symbol": "SPY"} and piece["title"].startswith("SPY") and piece["info"]["origin"]


def test_add_library_without_symbol_or_unknown_key(proj):
    kb, _ = proj  # noqa: F811
    out, _ = _apply(kb, [{"op": "add_library", "key": "muros"}, {"op": "add_library", "key": "nada", "symbol": "SPY"}])
    assert [f["error"] for f in out["failed"]] == ["missing_symbol", "unknown_library_key"]
    assert "velas" in out["failed"][1]["message"] and out["applied"] == []


def test_library_piece_says_what_in_spanish_and_set_keeps_layout(proj):
    kb, _ = proj  # noqa: F811
    ask = Ask({"gex": {"global": {"callWall": 700, "putWall": 650}}})
    _apply(kb, [{"op": "add_library", "key": "muros", "symbol": "spy"}], ask)
    _apply(kb, [{"op": "layout", "items": [{"id": "muros-spy", "x": 6, "y": 0, "w": 6, "h": 2}]}], ask)
    piece = board.show(kb, "p", "qqq")["pieces"][0]
    assert "SPY" in piece["info"]["what"] and "gamma" in piece["info"]["what"]
    bare = {k: v for k, v in piece.items() if k not in ("request", "info", "layout")}
    _apply(kb, [{"op": "set", "id": "muros-spy", "piece": {**bare, "title": "Muros"}}], ask)
    assert board.show(kb, "p", "qqq")["pieces"][0]["layout"] == {"x": 6, "y": 0, "w": 6, "h": 2}


def test_strategy_project_without_workspace_json(kb):  # noqa: F811
    """El Lab abre un proyecto de estrategia (strategies/<id>) aunque no tenga workspace.json: el tablero va ahí."""
    (kb.base / "strategies" / "spy_gex").mkdir(parents=True)
    board.new(kb, "spy_gex", "spy", title="SPY", about=["SPY"])
    assert (kb.base / "strategies" / "spy_gex" / "files" / "spy.board.json").is_file()
    with pytest.raises(KnowledgeError):
        board.new(kb, "../spy_gex", "spy", title="SPY")
    with pytest.raises(KnowledgeError):
        board.new(kb, "no_existe", "spy", title="SPY")


CANDLES = {"candles": [{"time": "2026-12-01", "close": 600.0}, {"time": "2026-12-02", "close": 606.0}]}
VEGA = {"id": "spy-qqq", "title": "SPY contra QQQ", "shape": "vega", "capability": "market_data.candles",
        "params": {"symbol": "SPY", "interval": "1d", "fromTime": "-90d"}, "rows": "candles",
        "sources": [{"name": "qqq", "capability": "market_data.candles", "params": {"symbol": "QQQ", "interval": "1d", "fromTime": "-90d"},
                     "rows": "candles"}],
        "spec": {"layer": [{"data": {"name": "main"}, "mark": "line", "encoding": {"x": {"field": "time"}}},
                           {"data": {"name": "qqq"}, "mark": "line", "encoding": {"x": {"field": "time"}}}]}}


def test_vega_piece_validates_every_source(proj):
    kb, files = proj  # noqa: F811
    ask = Ask(CANDLES)
    board.add_piece(kb, "p", "qqq", VEGA, ask, TODAY)
    assert [c[1].get("symbol") for c in ask.calls] == ["SPY", "QQQ"]
    piece = _stored(files)["pieces"][0]
    assert piece["request"]["path"] == piece["sources"][0]["request"]["path"]
    assert piece["sources"][0]["request"]["query"]["symbol"] == "QQQ"
    assert board.min_size(piece) == (4, 3)


@pytest.mark.parametrize("change, words", [
    ({"spec": {"mark": "line", "data": {"url": "https://x"}}}, "data es"),
    ({"spec": {"mark": {"type": "image", "url": "https://x"}}}, "no lleva"),
    ({"spec": {"layer": [{"data": {"name": "otra"}, "mark": "bar"}]}}, "data es"),
    ({"spec": {"encoding": {}}}, "necesita spec"),
    ({"spec": {"vconcat": [{"mark": "text"}, {"mark": "line"}]}}, "un solo gráfico"),
    ({"sources": [{"name": "main", "capability": "market_data.candles", "rows": "candles"}]}, "sources"),
    ({"spec": {"mark": "line", "usermeta": {"embedOptions": {"config": "https://x/c.json"}}}}, "no lleva"),
    ({"sources": [{"name": f"s{i}", "capability": "market_data.candles", "rows": "candles"} for i in range(4)]},
     "hasta 3"),   # más main: 4 datos por gráfico
])
def test_vega_refuses_outside_data_and_unknown_names(proj, change, words):
    kb, _ = proj  # noqa: F811
    err = _refused("invalid_piece", board.add_piece, kb, "p", "qqq", {**VEGA, **change}, Ask(CANDLES), TODAY)
    assert words in err.message


def test_spec_only_with_vega(proj):
    kb, _ = proj  # noqa: F811
    _refused("invalid_piece", board.add_piece, kb, "p", "qqq", {**PIECE, "spec": {"mark": "bar"}}, Ask(), TODAY)


def test_vega_source_with_bad_rows(proj):
    kb, _ = proj  # noqa: F811
    bad = {**VEGA, "sources": [{**VEGA["sources"][0], "rows": "nada"}]}
    _refused("bad_path", board.add_piece, kb, "p", "qqq", bad, Ask(CANDLES), TODAY)


def test_apply_keeps_an_edit_saved_while_it_was_asking_galecore(proj):
    """Codex 04/12: el chat agrega una pieza y, mientras espera a GaleCore, el monitor guarda un layout; no se pierde."""
    kb, files = proj  # noqa: F811
    board.apply_ops(kb, "p", "qqq", [_add("a")], Ask(), today=TODAY)

    class Slow(Ask):
        def __call__(self, capability, params):
            if not self.calls:   # the monitor saves its layout in the middle
                board.apply_ops(kb, "p", "qqq", [{"op": "layout", "items": [{"id": "a", "x": 6, "y": 0, "w": 6, "h": 4}]}],
                                Ask(), today=TODAY)
            return super().__call__(capability, params)

    ask = Slow()
    out = board.apply_ops(kb, "p", "qqq", [_add("b")], ask, today=TODAY)
    assert out["pieces"] == ["a", "b"] and len(ask.calls) == 1   # the second pass uses the answer in hand
    assert _stored(files)["pieces"][0]["layout"]["x"] == 6
    assert not list(files.glob("*.tmp")) and not list(files.glob("*.lock"))


def test_a_board_that_points_outside_the_project_is_refused(proj, tmp_path):
    kb, files = proj  # noqa: F811
    outside = tmp_path / "afuera.board.json"
    outside.write_text('{"pieces": []}', encoding="utf-8")
    link = files / "fuga.board.json"
    try:
        link.symlink_to(outside)
    except OSError:
        pytest.skip("sin permiso para crear enlaces en esta PC")
    _refused("bad_name", board.show, kb, "p", "fuga")


def test_a_down_block_does_not_refuse_the_piece(proj):
    """Owner 08/12: INDEC caído (bloque ``ok: false``, ``data: null``) no es un camino mal escrito: la pieza entra y
    muestra la caída al dibujarse; un camino mal escrito en un bloque que sí respondió se sigue rechazando."""
    kb, files = proj  # noqa: F811
    down = {"blocks": {"balanza": {"id": "balanza", "ok": False, "error": "indec: respondió 521", "data": None},
                       "tasas": {"ok": True, "data": [{"name": "BADLAR", "last": 30}]}}}
    nums = {"id": "balanza", "title": "Balanza", "shape": "numbers", "capability": "argentina.board",
            "fields": [{"path": "blocks.balanza.data.0.last", "label_from": "blocks.balanza.data.0.name"}]}
    board.add_piece(kb, "p", "qqq", nums, Ask(down), TODAY)
    chart = {"id": "grafico", "title": "Balanza", "shape": "table", "capability": "argentina.board",
             "rows": "blocks.balanza.data.0.series", "fields": [{"path": "valor"}]}
    board.add_piece(kb, "p", "qqq", chart, Ask(down), TODAY)
    assert [p["id"] for p in _stored(files)["pieces"]] == ["balanza", "grafico"]
    _refused("bad_path", board.add_piece, kb, "p", "qqq",
             {**nums, "id": "tasas", "fields": [{"path": "blocks.tasas.data.0.ultimo"}]}, Ask(down), TODAY)
