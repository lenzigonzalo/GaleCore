"""BF-0024: a skill that lives in its author's space is read from there, with provenance and without a fallback."""

import hashlib

import pytest

from galecore_ai.harness import skill_source
from galecore_ai.harness.catalog import load_catalog
from galecore_ai.harness.skill_source import SkillUnavailableError, load_skill, load_skill_source

SKILL = """---
name: market-story
version: 3.1.0
display_name: Historia del mercado
description: Qué pasó hoy.
output_contract: galecore_ai.contracts.research.ResearchContent
---
## Pasos
1. Leer el pack.

## Cómo responder
Corto.
"""


class Space:
    user = "yo"

    def __init__(self, items=(), shared=(), fail=None):
        self.rows = {"items": list(items), "shared": list(shared)}
        self.fail, self.reads = fail, 0

    def items(self, kind=None):
        self.reads += 1
        if self.fail:
            raise self.fail
        return self.rows


def piece(content=SKILL, **extra):
    return {"kind": "skill", "key": "market-story", "title": "Historia", "content": content, "format": "markdown",
            "visibility": "shared", "version": 4, **extra}


@pytest.fixture
def entry():
    return load_catalog().get("market_story")


def test_the_catalog_points_the_three_methods_to_the_space():
    skills = {e.id: e.skill for e in load_catalog().entries}
    assert skills["market_story"] == "space:market-story" and skills["company_research"] == "space:company-research"
    assert skills["research"] == "space:research"


def test_an_own_piece_is_parsed_with_the_repo_parser_and_has_provenance(entry):
    src = load_skill_source(entry, Space(items=[piece()]))
    assert src.definition.skill_id == "market_story" and src.definition.answer == "Corto."
    assert src.definition.system_prompt.startswith("## Pasos") or "Leer el pack" in src.definition.system_prompt
    assert (src.asset_id, src.version) == ("market_story", "3.1.0")   # same id as the revisions written before BF-0024
    assert src.content_hash == "sha256:" + hashlib.sha256(SKILL.encode("utf-8")).hexdigest()


def test_without_a_version_in_the_frontmatter_the_piece_version_is_used(entry):
    text = SKILL.replace("version: 3.1.0\n", "")
    assert load_skill_source(entry, Space(items=[piece(text)])).version == "v4"


def test_own_comes_first_then_the_shared_of_others(entry):
    other = piece(SKILL.replace("Hace", "x").replace("1. Leer el pack.", "1. De otro."), owner="gonza", isOwn=False)
    assert "De otro" in load_skill(entry, Space(shared=[other])).system_prompt
    mine = piece()
    assert "De otro" not in load_skill(entry, Space(items=[mine], shared=[other])).system_prompt
    assert load_skill_source(entry, Space(shared=[other])).author == "gonza"


def test_a_missing_piece_or_a_silent_space_is_a_clear_error_without_fallback(entry):
    with pytest.raises(SkillUnavailableError, match="vive en el espacio de su autor y no está disponible"):
        load_skill(entry, Space())
    with pytest.raises(SkillUnavailableError, match="el espacio no responde"):
        load_skill(entry, Space(fail=RuntimeError("caído")))
    with pytest.raises(SkillUnavailableError, match="no se puede leer"):
        load_skill(entry, Space(items=[piece("sin frontmatter")]))


def test_the_space_is_read_once_per_process(entry, monkeypatch):
    fake = Space(items=[piece()])
    monkeypatch.setattr(skill_source, "_client", lambda: fake)
    skill_source.reset_cache()
    load_skill(entry)
    load_skill(entry)
    assert fake.reads == 1


def test_a_skill_of_another_id_is_refused(entry):
    with pytest.raises(SkillUnavailableError, match="declara skill_id"):
        load_skill(entry, Space(items=[piece(SKILL.replace("name: market-story", "name: otra"))]))


def test_a_repo_skill_still_loads_from_its_file():
    src = load_skill_source(load_catalog().get("alert_analysis"))
    assert src.asset_id == "alert_analysis" and src.content_hash.startswith("sha256:")
