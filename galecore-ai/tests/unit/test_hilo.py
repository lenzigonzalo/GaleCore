"""WS-0107 (D-0018): what the project keeps says which chat and project it came from; old records keep their hash."""

from __future__ import annotations

import json
from pathlib import Path

import pytest

from galecore_ai.application import hilo, project, watch
from galecore_ai.application import tasks as t
from galecore_ai.contracts.project import ProjectEntry, compute_project_hash
from galecore_ai.contracts.strategy import compute_document_hash
from galecore_ai.contracts.supervision import WatchRule
from tests.unit.test_knowledge import NOW, kb  # noqa: F401  (kb is a fixture)
from tests.unit.test_strategy import (  # noqa: F401  (research_ref is a fixture)
    KEY,
    NAME,
    research_ref,
    stored,
)
from tests.unit.test_tasks import DAILY, FakeScheduler


@pytest.fixture
def inside(monkeypatch):
    monkeypatch.setenv("GALECORE_CHAT_ID", "chat-1")
    monkeypatch.setenv("GALECORE_PROJECT_ID", "proj-1")


@pytest.fixture
def outside(monkeypatch):
    monkeypatch.delenv("GALECORE_CHAT_ID", raising=False)
    monkeypatch.delenv("GALECORE_PROJECT_ID", raising=False)


def test_origin_reads_the_environment(inside, monkeypatch):
    assert hilo.origin() == ("chat-1", "proj-1")
    monkeypatch.setenv("GALECORE_CHAT_ID", " ")
    monkeypatch.setenv("GALECORE_PROJECT_ID", "")
    assert hilo.origin() is None and hilo.stamp() == {"from_chat": None, "project": None}


def test_a_note_keeps_its_chat_and_what_it_is_about(kb, research_ref, inside):  # noqa: F811
    stored(kb, research_ref)
    entry, _ = project.add(kb=kb, name=NAME, kind="thesis", words="Sube con el ciclo", prompt="Anotá", now=NOW,
                           about=["spy", " "])
    assert entry.from_chat == "chat-1" and entry.about == ["SPY"]
    assert project.load_log(kb, NAME).entries[-1].from_chat == "chat-1"


def test_a_note_outside_a_chat_is_as_before(kb, research_ref, outside):  # noqa: F811
    stored(kb, research_ref)
    entry, _ = project.add(kb=kb, name=NAME, kind="thesis", words="Sube", prompt="Anotá", now=NOW)
    assert entry.from_chat is None and entry.about == []
    assert "from_chat" not in entry.hashable() and "about" not in entry.hashable()
    # An entry stored before the fields (no keys in the file) still verifies.
    old = json.loads(entry.model_dump_json())
    old.pop("from_chat"), old.pop("about")
    assert compute_project_hash(ProjectEntry.model_validate(old).hashable()) == entry.hash


def test_a_rule_keeps_its_chat_and_project(kb, inside):  # noqa: F811
    rule = watch.add(kb, symbol="SPY", metric="price", condition="below", threshold=700, words="avisame", prompt="p",
                     now=NOW)
    assert (rule.from_chat, rule.project) == ("chat-1", "proj-1")
    assert watch.rules(kb)[0].project == "proj-1"


def test_a_rule_outside_a_chat_hashes_as_before(kb, outside):  # noqa: F811
    rule = watch.add(kb, symbol="SPY", metric="price", condition="below", threshold=700, words="avisame", prompt="p",
                     now=NOW)
    assert (rule.from_chat, rule.project) == (None, None)
    old = json.loads(rule.model_dump_json())
    old.pop("from_chat"), old.pop("project")
    assert WatchRule.model_validate(old).hashable_content() == rule.hashable_content()
    assert "from_chat" not in rule.hashable_content() and "project" not in rule.hashable_content()


def test_a_strategy_keeps_its_chat_and_project(kb, research_ref, inside):  # noqa: F811
    doc, _ = stored(kb, research_ref)
    assert (doc.from_chat, doc.project) == ("chat-1", "proj-1")
    assert kb.strategies.load(KEY).from_chat == "chat-1"


def test_a_strategy_outside_a_chat_hashes_as_before(kb, research_ref, outside):  # noqa: F811
    doc, _ = stored(kb, research_ref)
    assert (doc.from_chat, doc.project) == (None, None)
    content = doc.hashable_content()
    assert "from_chat" not in content and "project" not in content
    assert compute_document_hash(content) == doc.content_hash
    assert kb.strategies.load(KEY).content_hash == doc.content_hash


def test_a_task_keeps_its_chat_and_what_it_is_about(kb, research_ref, inside):  # noqa: F811
    stored(kb, research_ref)
    task = t.create(kb=kb, scheduler=FakeScheduler(), task_id="seguimiento-x", strategy=NAME, objective="¿Qué hizo?",
                    expected_result="registro", sources=["GaleCore"], schedule=DAILY, prompt="p", now=NOW,
                    about=["qqq"])
    assert (task.from_chat, task.project, task.about) == ("chat-1", "proj-1", ["QQQ"])
    loaded = t.load(kb, "seguimiento-x")
    assert (loaded.from_chat, loaded.about) == ("chat-1", ["QQQ"])


def test_a_task_outside_a_chat_leaves_the_file_as_before(kb, research_ref, outside):  # noqa: F811
    stored(kb, research_ref)
    task = t.create(kb=kb, scheduler=FakeScheduler(), task_id="seguimiento-y", strategy=NAME, objective="¿Qué hizo?",
                    expected_result="registro", sources=["GaleCore"], schedule=DAILY, prompt="p", now=NOW)
    assert (task.from_chat, task.project) == (None, None)
    saved = json.loads((t._dir(kb, "seguimiento-y") / "task.json").read_text(encoding="utf-8"))
    assert not {"from_chat", "project"} & set(saved)


def _raw(path):
    return json.loads(Path(path).read_text(encoding="utf-8"))


def test_outside_a_chat_the_files_carry_no_new_keys(kb, research_ref, outside):  # noqa: F811
    _, spath = stored(kb, research_ref)
    _, npath = project.add(kb=kb, name=NAME, kind="thesis", words="Sube", prompt="Anotá", now=NOW)
    rule = watch.add(kb, symbol="SPY", metric="price", condition="below", threshold=700, words="avisame", prompt="p",
                     now=NOW)
    assert not {"from_chat", "project"} & set(_raw(spath))
    assert not {"about", "from_chat"} & set(_raw(npath)["entries"][-1])
    rpath = next(p for p in watch._dir(kb).rglob("*.json") if _raw(p).get("id") == rule.id)
    assert not {"from_chat", "project"} & set(_raw(rpath))


def test_inside_a_chat_the_files_carry_them(kb, research_ref, inside):  # noqa: F811
    _, spath = stored(kb, research_ref)
    _, npath = project.add(kb=kb, name=NAME, kind="thesis", words="Sube", prompt="Anotá", now=NOW, about=["spy"])
    rule = watch.add(kb, symbol="SPY", metric="price", condition="below", threshold=700, words="avisame", prompt="p",
                     now=NOW)
    assert _raw(spath)["from_chat"] == "chat-1" and _raw(spath)["project"] == "proj-1"
    last = _raw(npath)["entries"][-1]
    assert last["from_chat"] == "chat-1" and last["about"] == ["SPY"]
    rpath = next(p for p in watch._dir(kb).rglob("*.json") if _raw(p).get("id") == rule.id)
    assert _raw(rpath)["from_chat"] == "chat-1" and _raw(rpath)["project"] == "proj-1"


def test_adding_to_an_old_log_does_not_touch_the_old_entries(kb, research_ref, outside, inside, monkeypatch):  # noqa: F811
    stored(kb, research_ref)
    monkeypatch.delenv("GALECORE_CHAT_ID")
    monkeypatch.delenv("GALECORE_PROJECT_ID")
    _, npath = project.add(kb=kb, name=NAME, kind="thesis", words="Vieja", prompt="Anotá", now=NOW)
    project.add(kb=kb, name=NAME, kind="thesis", words="Otra", prompt="Anotá", now=NOW)
    entries = _raw(npath)["entries"]
    assert len(entries) == 2
    assert all(not {"about", "from_chat"} & set(e) for e in entries)
