"""The one place that turns a catalog entry's ``skill`` into a SkillDefinition (BF-0024).

``skill: skills/<name>/SKILL.md`` is a file of the repo (the platform's method). ``skill: space:<key>`` is the method
of a skill that belongs to its author: it lives in the author's GaleCore space (shared) and the owner edits it from the
monitor. A space skill has a single source: if the space does not answer there is no fallback, the capability says so.

The space is read once per process (``items("skill")``); `reset_cache` clears it (tests).
"""

from __future__ import annotations

import hashlib
from dataclasses import dataclass

import yaml

from galecore_ai.harness.assets import definition_hash, load_asset, skill_md
from galecore_ai.harness.definitions import SkillDefinition

SPACE_PREFIX = "space:"
_cache: dict | None = None


class SkillUnavailableError(ValueError):
    """A skill that lives in its author's space cannot be read now (or does not exist there)."""


@dataclass(frozen=True)
class SkillSource:
    """What a revision records about the method it followed."""

    definition: SkillDefinition
    asset_id: str
    version: str
    content_hash: str
    author: str | None = None      # space skills: who owns the method (None for the repo's own)


def is_space(skill: str) -> bool:
    return skill.startswith(SPACE_PREFIX)


def space_key(skill: str) -> str:
    return skill[len(SPACE_PREFIX):].strip()


def reset_cache() -> None:
    global _cache
    _cache = None


def _client():
    from galecore_ai.adapters.galecore_space import SpaceClient

    return SpaceClient()


def _space_skills(client=None) -> dict:
    global _cache
    if client is not None:
        return client.items("skill")
    if _cache is None:
        _cache = _client().items("skill")
    return _cache


def _find(skill: str, client=None) -> tuple[dict, bool]:
    key = space_key(skill)
    try:
        got = _space_skills(client)
    except Exception as exc:  # the space client raises its own errors; whatever it is, there is no fallback
        raise SkillUnavailableError(
            f"la skill {key} vive en el espacio de su autor y no está disponible: el espacio no responde ({exc})"
        ) from exc
    for item in got.get("items", []):
        if item.get("key") == key:
            return item, True
    for item in got.get("shared", []):
        if item.get("key") == key:
            return item, False
    raise SkillUnavailableError(
        f"la skill {key} vive en el espacio de su autor y no está disponible: no hay una pieza skill/{key} "
        "propia ni compartida con este usuario")


def load_space_skill(skill: str, *, expected_id: str | None = None, output_contract: str | None = None,
                     client=None) -> SkillSource:
    """Read ``space:<key>`` from the space and parse its markdown with the same parser as the repo's SKILL.md."""
    key = space_key(skill)
    item, own = _find(skill, client)
    content = str(item.get("content") or "")
    try:
        data = skill_md(content)
        data.setdefault("version", item.get("version") and f"v{item['version']}" or "v0")
        data["version"] = str(data["version"])
        if output_contract and not data.get("output_contract"):
            data["output_contract"] = output_contract
        definition = SkillDefinition.model_validate(data)
    except (ValueError, yaml.YAMLError) as exc:
        raise SkillUnavailableError(f"la skill {key} vive en el espacio de su autor y no está disponible: "
                                    f"su contenido no se puede leer ({exc})") from exc
    if expected_id and definition.skill_id != expected_id:
        raise SkillUnavailableError(f"la skill {key} del espacio declara skill_id {definition.skill_id!r}, "
                                    f"no {expected_id!r}")
    author = item.get("owner") or (getattr(client, "user", None) if own and client is not None else None)
    digest = hashlib.sha256(content.replace("\r\n", "\n").encode("utf-8")).hexdigest()
    return SkillSource(definition=definition, asset_id=definition.skill_id, version=definition.version,
                       content_hash="sha256:" + digest, author=author)


def load_skill_source(entry, client=None) -> SkillSource:
    """The skill of a catalog entry (a CatalogEntry) with its provenance, from the repo or from the space."""
    if is_space(entry.skill):
        return load_space_skill(entry.skill, expected_id=entry.id, output_contract=entry.output_contract, client=client)
    skill = load_asset(entry.skill, SkillDefinition)
    return SkillSource(definition=skill, asset_id=skill.skill_id, version=skill.version,
                       content_hash=definition_hash(skill))


def load_skill(entry, client=None) -> SkillDefinition:
    return load_skill_source(entry, client).definition
