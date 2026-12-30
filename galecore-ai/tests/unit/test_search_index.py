"""WS-0157: la búsqueda revalida sólo lo que cambió, sin dejar de detectar un archivo alterado."""

from __future__ import annotations

import json
import os

import pytest

from galecore_ai.adapters.evidence_store import FileEvidenceStore
from galecore_ai.adapters.research_store import FileResearchStore
from galecore_ai.application.knowledge import search
from galecore_ai.contracts.project import EntryKind, ProjectEntry, ProjectLog, compute_project_hash
from tests.unit.test_evidence import add
from tests.unit.test_knowledge import NOW, kb, save  # noqa: F401  (kb is a fixture)


@pytest.fixture
def loads(monkeypatch):
    """Cuántos archivos se validaron de nuevo."""
    seen: list[str] = []
    for store in (FileEvidenceStore, FileResearchStore):
        def counted(self, key, _real=store.load):
            seen.append(key)
            return _real(self, key)
        monkeypatch.setattr(store, "load", counted)
    return seen


@pytest.fixture
def filled(kb):  # noqa: F811
    add(kb, "ust-curve")
    add(kb, "vix-close")
    save(kb)
    search(kb)
    return kb


def refs(out: dict) -> set[str]:
    return {r["ref"] for r in out["results"]}


def test_what_did_not_change_is_not_validated_again(filled, loads):
    before = search(filled, text="year10")
    assert loads == [] and before["count"] >= 1


def test_the_index_answers_the_same_as_reading_everything(filled, monkeypatch, tmp_path):
    cached = search(filled, text="spy")
    monkeypatch.setenv("LOCALAPPDATA", str(tmp_path / "sin-indice"))
    assert search(filled, text="spy") == cached


def test_a_modified_file_is_reported(filled, loads):
    path = filled.base / "evidence" / "2026-09-23-vix-close.json"
    path.write_text(path.read_text(encoding="utf-8").replace("5.17", "9.99999"), encoding="utf-8")
    out = search(filled)
    assert [f["ref"] for f in out["integrity_failed"]] == ["evidence:2026-09-23-vix-close"]
    assert "evidence:2026-09-23-vix-close" not in refs(out) and loads == ["2026-09-23-vix-close"]


def test_a_file_altered_keeping_size_and_date_is_still_reported(filled):
    path = filled.base / "evidence" / "2026-09-23-vix-close.json"
    stat = path.stat()
    path.write_bytes(path.read_bytes().replace(b"5.17", b"5.18"))
    os.utime(path, ns=(stat.st_atime_ns, stat.st_mtime_ns))
    assert (path.stat().st_size, path.stat().st_mtime_ns) == (stat.st_size, stat.st_mtime_ns)
    out = search(filled)
    assert [f["ref"] for f in out["integrity_failed"]] == ["evidence:2026-09-23-vix-close"]
    assert [f["ref"] for f in search(filled)["integrity_failed"]] == ["evidence:2026-09-23-vix-close"]  # nunca queda guardado


def test_an_altered_investigation_is_reported(filled):
    path = next((filled.base / "research").glob("*.md"))
    path.write_bytes(path.read_bytes() + b"una linea agregada a mano\n")
    assert [f["status"] for f in search(filled)["integrity_failed"]] == ["INTEGRITY_FAILED"]


def test_a_deleted_file_disappears(filled):
    (filled.base / "evidence" / "2026-09-23-vix-close.json").unlink()
    out = search(filled)
    assert "evidence:2026-09-23-vix-close" not in refs(out) and "evidence:2026-09-23-ust-curve" in refs(out)


def test_an_added_file_appears_and_only_it_is_validated(filled, loads):
    add(filled, "spy-chain")
    loads.clear()
    assert "evidence:2026-09-23-spy-chain" in refs(search(filled))
    assert loads == ["2026-09-23-spy-chain"]


def test_a_broken_index_is_ignored(filled, tmp_path):
    for f in (tmp_path / "localappdata").rglob("*.json"):
        f.write_text("{roto", encoding="utf-8")
    assert "evidence:2026-09-23-vix-close" in refs(search(filled))


def test_a_note_that_links_a_project_is_checked_again_when_its_log_moves(filled, loads):
    """El enlace de la nota depende de dónde está el registro del proyecto, no sólo de sus bytes."""
    log = filled.base / "projects" / "spy_desk.json"
    log.parent.mkdir(exist_ok=True)
    entry = ProjectEntry(at=NOW, kind=EntryKind.DECISION, words="esperar", prompt="anotalo", prev="")
    entry = entry.model_copy(update={"hash": compute_project_hash(entry.hashable())})
    log.write_text(ProjectLog(name="spy_desk", entries=[entry]).model_dump_json(), encoding="utf-8")
    save(filled, slug="con-proyecto", antecedents=[{"ref": "project:spy_desk", "summary": "s", "bearing": "b"}])
    assert search(filled, kind="research")["integrity_failed"] == []
    loads.clear()
    search(filled, kind="research")
    assert loads == []
    moved = filled.base / "workspaces" / "spy_desk" / "memory" / "registro.json"
    moved.parent.mkdir(parents=True)
    log.rename(moved)
    out = search(filled, kind="research")
    assert [f["ref"] for f in out["integrity_failed"]] == ["research:2026-09-23-con-proyecto"]


@pytest.mark.parametrize("broken", ["{}", '{"sha": "same"}', '{"sha": "same", "item": []}', '{"sha": "same", "item": {}}', "7"])
def test_an_entry_with_a_broken_shape_is_validated_again(filled, loads, tmp_path, broken):
    before = refs(search(filled))
    for path in (tmp_path / "localappdata").rglob("*.json"):
        stored = json.loads(path.read_text(encoding="utf-8"))
        for name, kept in stored["files"].items():
            entry = json.loads(broken)
            if isinstance(entry, dict) and "sha" in entry:
                entry["sha"] = kept["sha"]
            stored["files"][name] = entry
        path.write_text(json.dumps(stored), encoding="utf-8")
    loads.clear()
    assert refs(search(filled)) == before and loads
