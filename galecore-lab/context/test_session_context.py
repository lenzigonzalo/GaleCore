"""The real context entry point discovers coverage without another market request."""
import io
import json
import os
import runpy
import subprocess
import sys
import time
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

import pytest
from galecore_ai.capabilities.contracts import KNOWN_CAPABILITIES


class Output(io.StringIO):
    def reconfigure(self, **kwargs):
        pass


def context(listed):
    calls = []

    def start(args, **kwargs):
        command = args[4:]
        calls.append(command)
        if command == ["galecore", "list"]:
            data = listed
        elif command == ["clock"]:
            data = {"summary": "fixture", "now_ny": "2026-10-29T17:57:00-04:00"}
        else:
            data = {"data": []}
        return SimpleNamespace(returncode=0, communicate=lambda timeout=None: (json.dumps(data), ""))

    output = Output()
    with patch("subprocess.Popen", side_effect=start), patch.object(sys, "stdout", output), \
            patch.object(sys, "stdin", io.StringIO('{"prompt":"Qué pasó hoy en el mercado?"}')), \
            patch.dict(sys.modules, {"concepto": SimpleNamespace(es_concepto=lambda *args: False)}):
        runpy.run_path(str(Path(__file__).with_name("session_context.py")))
    return output.getvalue(), calls


def test_map_uses_canonical_coverage_without_fetching_board():
    caps = [{"id": c.capability_id, "what": c.description} for c in KNOWN_CAPABILITIES]
    text, calls = context({"capabilities": caps})
    board = next(c for c in caps if c["id"] == "macro.board")
    assert board["what"] in text
    assert len(text) <= 6000
    assert calls.count(["galecore", "list"]) == 1
    assert not any("macro.board" in command for command in calls)
    # Only board coverage is expanded; unrelated descriptions do not inflate the context.
    quote = next(c for c in caps if c["id"] == "market_data.quote")
    assert quote["what"] not in text


def test_map_shows_only_required_params_of_capabilities_without_symbol():  # BF-0016
    def cap(id_, *params):
        return {"id": id_, "params": [{"name": n, "required": r} for n, r in params]}

    text, _ = context({"capabilities": [
        cap("filings.sec_facts", ("Ticker", False), ("Tag", True)), cap("filings.sec_company", ("Ticker", False)),
        cap("market_data.quote", ("symbol", True)), cap("macro.board")]})
    assert "sec_facts(Tag)" in text and "sec_company" in text
    assert "sec_company(" not in text and "quote(" not in text and "board(" not in text


@pytest.mark.parametrize("listed", [{}, {"capabilities": "bad"}, {"capabilities": [{}]}])
def test_invalid_listing_keeps_existing_fallback(listed):
    text, _ = context(listed)
    assert "[mapa de GaleCore] no disponible" in text


def test_missing_board_description_does_not_invent_coverage():
    text, _ = context({"capabilities": [{"id": "macro.board"}]})
    assert "- macro: board" in text
    assert "- macro.board:" not in text


@pytest.fixture(autouse=True)
def _no_cache(monkeypatch):
    monkeypatch.delenv("GALECORE_KNOWLEDGE_DIR", raising=False)


def test_space_context_cache_fresh_skips_the_subprocess(tmp_path, monkeypatch):  # BF-0017
    monkeypatch.setenv("GALECORE_KNOWLEDGE_DIR", str(tmp_path))
    (tmp_path / ".local").mkdir()
    (tmp_path / ".local" / "space-context.txt").write_text("[espacio] cacheado", encoding="utf-8")
    text, calls = context({})
    assert "[espacio] cacheado" in text and ["space", "context"] not in calls


def test_space_context_cache_expired_runs_and_saves(tmp_path, monkeypatch):  # BF-0017
    monkeypatch.setenv("GALECORE_KNOWLEDGE_DIR", str(tmp_path))
    cache = tmp_path / ".local" / "space-context.txt"
    cache.parent.mkdir()
    cache.write_text("viejo", encoding="utf-8")
    os.utime(cache, (time.time() - 700, time.time() - 700))
    text, calls = context({})
    assert ["space", "context"] in calls and "viejo" not in text
    assert cache.read_text(encoding="utf-8") == '{"data": []}'


def test_a_hung_provider_does_not_take_the_rest_of_the_context():  # BF-0038
    killed = []

    def start(args, **kwargs):
        command = args[4:]
        if "market_data.candles" in command:
            def communicate(timeout=None):
                if command in killed:
                    return "", ""
                raise subprocess.TimeoutExpired(command, timeout)
            return SimpleNamespace(returncode=None, communicate=communicate, kill=lambda: killed.append(command))
        data = {"capabilities": []} if command == ["galecore", "list"] else {"data": []}
        if command == ["clock"]:
            data = {"summary": "fixture", "now_ny": "2026-10-29T17:57:00-04:00"}
        text = "[espacio] demo" if command[0] == "space" else json.dumps(data)
        return SimpleNamespace(returncode=0, communicate=lambda timeout=None: (text, ""))

    output = Output()
    with patch("subprocess.Popen", side_effect=start), patch.object(sys, "stdout", output), \
            patch.object(sys, "stdin", io.StringIO('{"prompt":"Qué pasó hoy en el mercado?"}')), \
            patch.dict(os.environ, {"GALECORE_KNOWLEDGE_DIR": ""}), \
            patch.dict(sys.modules, {"concepto": SimpleNamespace(es_concepto=lambda *args: False)}):
        runpy.run_path(str(Path(__file__).with_name("session_context.py")))
    text = output.getvalue()
    assert len(killed) == 1
    assert "[reloj] fixture" in text and "[calendario NY]" in text and "[espacio] demo" in text
    assert "SPY: consulta fallida" in text and "[mapa de GaleCore] Lo que GaleCore sirve" in text


def test_real_accounts_and_paper_are_told_apart_in_the_map():  # WS-0157
    text, _ = context({"capabilities": [{"id": c.capability_id, "params": []} for c in KNOWN_CAPABILITIES]})
    real = next(line for line in text.splitlines() if line.startswith("- account (REAL)"))
    assert "portfolio" in real and "trade_desk" not in real
    assert "- account (PAPER, simulado): trade_desk" in text
    # «REAL» lo dice cada contrato: una capacidad nueva de cuenta que no lo sea tiene que separarse en el mapa
    described = {c.capability_id: c.description for c in KNOWN_CAPABILITIES}
    names = [n.split("(")[0].strip() for n in real.split(": ", 1)[1].split(", ")]
    assert all(described["account." + n].startswith("REAL") for n in names)
