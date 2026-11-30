"""Is every capability complete? (GC-AI-0015, the capability template's validation).

A capability is complete when its skill and output contract load (``describe``), every
flow line is a command this CLI actually has (or a script that exists in the workspace),
every data need resolves to a source of the registry or says why none covers it, its
controls say what is NOT checked, and its skill history says what the version in force
changed and cites resolvable ``method`` feedback about that skill (GC-AI-0016), and, when it
is declared schedulable, nothing in its flow writes beyond its own result (GC-AI-0017). What
fails is listed per entry; nothing is fixed here.
"""

from __future__ import annotations

import argparse
import re
from collections.abc import Callable
from itertools import pairwise
from pathlib import Path

from galecore_ai.adapters.source_status_store import FileSourceStatusStore
from galecore_ai.application.skill_run import SCRIPT_SUFFIXES, SkillRunError, script_path
from galecore_ai.application.source_query import query_sources
from galecore_ai.contracts.sources import SourceRegistry
from galecore_ai.harness.assets import asset_root
from galecore_ai.harness.catalog import Catalog, CatalogEntry, describe
from galecore_ai.harness.skill_history import SkillHistoryError, load_skill_history
from galecore_ai.harness.skill_source import is_space

# (feedback refs, skill id, version that applies them) → problems; None when the knowledge base is unavailable.
FeedbackCheck = Callable[[list[str], str, str, str], list[str]]  # refs, skill id, version, owner_decision


def cli_commands(parser: argparse.ArgumentParser) -> dict[str, set[str]]:
    """Top-level subcommand → its own subcommands (empty set when it has none)."""
    def subcommands(p: argparse.ArgumentParser) -> dict[str, argparse.ArgumentParser]:
        for action in p._actions:  # argparse exposes no public accessor for subparsers
            if isinstance(action, argparse._SubParsersAction):
                return dict(action.choices)
        return {}

    return {name: set(subcommands(child)) for name, child in subcommands(parser).items()}


CHECKOUT = Path(__file__).resolve().parents[3]  # galecore-ai/, the checkout dir this code runs from


def _script_path(script: str, workspace: Path) -> Path:
    """A flow script: ``galecore-ai/...`` is this checkout's own file; anything
    else is relative to the product root."""
    head, _, rest = script.partition("/")
    return CHECKOUT / rest if head == "galecore-ai" and rest else workspace / script


def _flow_problems(entry: CatalogEntry, commands: dict[str, set[str]], workspace: Path) -> list[str]:
    problems = [] if entry.flow else ["flow: empty; a capability says which commands run it"]
    for line in entry.flow:
        tokens = line.split()
        if not tokens:
            problems.append("flow: blank line")
            continue
        if tokens[0] == "python":
            if len(tokens) < 2 or not tokens[1].endswith(".py") or not _script_path(tokens[1], workspace).is_file():
                problems.append(f"flow: script not found in the workspace: {line!r}")
            continue
        if tokens[0] not in commands:
            problems.append(f"flow: {tokens[0]!r} is not a command of this CLI")
            continue
        subs = commands[tokens[0]]
        if subs and (len(tokens) < 2 or tokens[1] not in subs):
            problems.append(f"flow: {' '.join(tokens[:2])!r} is not a command of this CLI "
                            f"(expected one of: {', '.join(sorted(subs))})")
    return problems


# What a scheduled run may do (GC-AI-0017). Reads, plus writing its own result; anything else (strategy save|approve|
# deploy, profile set, sources declare|check, feedback add, task changes, regime records, other scripts) is refused.
SCHEDULED_READS = {("catalog", None), ("kb", "search"), ("kb", "show"), 
                   ("sources", "list"), ("sources", "query"), ("followup", "history"), ("feedback", "list"),
                   ("query", None), ("prepare", None),
                   ("galecore", "list"), ("galecore", "get"), ("project", "show"),
                   ("performance", None), ("supervise", "list")}   # BF-0024: the follow-up's performance reading
SCHEDULED_RESULT_WRITES = {("followup", "run"), ("evidence", "add"), ("research", "save"), ("research", "revise"),
                           ("story", "pack")}   # the runner gathers the market pack before the model (GC-AI-0024)
SCHEDULED_SCRIPTS: set[str] = set()  # read-only scripts a run may call; none since WS-0014 (FRED and Fed by GaleCore)
SCHEDULED_SKILL_RUN = ("skill", "run")   # WS-0073: only a script of the capability's own skill (see own_script)
CODE_RUNNERS = ("strategy_followup",)   # capabilities a task runs without the model (application/tasks.py)


def own_script(entry: CatalogEntry, tokens: list[str]) -> str | None:
    """The script a flow line ``skill run <skill> <script> ...`` names, when it is a script of the capability's own
    skill folder (the only ``skill run`` a scheduled run may use); else None."""
    if len(tokens) < 4 or tokens[:2] != list(SCHEDULED_SKILL_RUN) or is_space(entry.skill):
        return None   # a skill of the space has no folder in the repo: no script of its own to run unattended
    skill = Path(entry.skill).parent.name
    if tokens[2] not in (skill, entry.id, skill.replace("-", "_")):
        return None
    try:
        script_path((asset_root() / entry.skill).parent, tokens[3])
    except SkillRunError:
        return None
    return tokens[3]


def flow_key(tokens: list[str], commands: dict[str, set[str]]) -> tuple[str, str | None]:
    """(command, subcommand or None) of a CLI flow line."""
    return tokens[0], (tokens[1] if commands.get(tokens[0]) and len(tokens) > 1 else None)


def _schedule_problems(entry: CatalogEntry, commands: dict[str, set[str]]) -> list[str]:
    s = entry.schedulable
    if s is None:
        return []
    problems = []
    if s.runs == "code" and entry.id not in CODE_RUNNERS:
        problems.append(f"schedulable: no code runner for {entry.id} (runs: code exists for {CODE_RUNNERS})")
    if s.runs == "model" and entry.stored_as != "research":
        problems.append("schedulable: a model run keeps its result as research; stored_as must be research")
    for line in entry.flow:
        tokens = line.split()
        if not tokens:
            continue
        if tokens[0] == "python":
            if len(tokens) < 2 or tokens[1] not in SCHEDULED_SCRIPTS:
                problems.append(f"schedulable: {line!r} is not a read-only script a scheduled run may use")
            continue
        key = flow_key(tokens, commands)
        if key in SCHEDULED_READS:
            continue
        if key == SCHEDULED_SKILL_RUN:
            if own_script(entry, tokens) is None:
                problems.append(f"schedulable: {line!r} must run a script of this capability's own skill folder")
            continue
        if key not in SCHEDULED_RESULT_WRITES:
            problems.append(f"schedulable: {' '.join(tokens[:2])!r} writes beyond the capability's own result")
        elif key[0] == "research" and not any(a == "--capability" and b == entry.id
                                              for a, b in pairwise(tokens)):
            problems.append(f"schedulable: {' '.join(tokens[:2])!r} must keep its own result "
                            f"(--capability {entry.id})")
    return problems


def _data_problems(entry: CatalogEntry, registry: SourceRegistry, status_store: FileSourceStatusStore) -> list[str]:
    problems = []
    for need in entry.data_needs:
        covered = not query_sources(need.need, registry, status_store).missing
        if not covered and not need.missing:
            problems.append(f"data need {need.need!r}: no source in the registry covers it; "
                            "declare why (missing) or add the source")
        if covered and need.missing:
            problems.append(f"data need {need.need!r}: declared missing but the registry covers it")
    return problems


def _history_problems(entry: CatalogEntry, described: dict, feedback_check: FeedbackCheck | None) -> list[str]:
    if is_space(entry.skill):   # its method and versions live in the author's space; checked when it loads
        return []
    try:
        history = load_skill_history(entry.skill)
    except SkillHistoryError as exc:
        return [f"history: {exc}"]
    problems = [] if history.skill_id == entry.id else [f"history: declares skill_id {history.skill_id!r}"]
    versions = [v.version for v in history.versions]
    problems += [f"history: version {v} appears more than once" for v in sorted(set(versions)) if versions.count(v) > 1]
    in_force = (described.get("skill_asset") or {}).get("version")
    if in_force and history.get(in_force) is None:
        problems.append(f"history: no entry for the version in force {in_force}; say what it changed")
    for note in history.versions:
        if not note.feedback:
            continue
        if feedback_check is None:
            problems.append(f"history {note.version}: cites feedback but the knowledge base is not available")
            continue
        problems += [f"history {note.version}: {p}" for p in feedback_check(note.feedback, entry.id, note.version,
                                                                          note.owner_decision)]
    return problems


def _folder_problems(entry: CatalogEntry) -> list[str]:
    """A skill folder (WS-0073): scripts/ holds only supported scripts, and what SKILL.md points at exists."""
    if is_space(entry.skill):
        return []
    skill_file = asset_root() / entry.skill
    folder = skill_file.parent
    problems = []
    scripts = folder / "scripts"
    if scripts.is_dir():
        problems += [f"folder: scripts/{f.name} is not a supported script ({', '.join(SCRIPT_SUFFIXES)})"
                     for f in sorted(scripts.iterdir()) if f.name != "__pycache__" and
                     (not f.is_file() or f.suffix not in SCRIPT_SUFFIXES)]
    if skill_file.is_file():
        text = skill_file.read_text(encoding="utf-8")
        for ref in sorted(set(re.findall(r"`((?:references|scripts|assets)/[\w.\-/]+\.\w+)`", text))):
            if not (folder / ref).is_file():
                problems.append(f"folder: SKILL.md cites {ref} and it does not exist")
    return problems


def check_entry(entry: CatalogEntry, described: dict, *, commands: dict[str, set[str]], workspace: Path,
                registry: SourceRegistry, status_store: FileSourceStatusStore,
                feedback_check: FeedbackCheck | None = None) -> list[str]:
    problems = [] if described.get("available") else [f"skill or contract: {described.get('error')}"]
    problems += _flow_problems(entry, commands, workspace)
    problems += _folder_problems(entry)
    problems += _data_problems(entry, registry, status_store)
    if not any(c.lower().startswith("not checked") and c[len("not checked"):].strip(" -–:") for c in entry.controls):
        problems.append("controls: none says what is NOT checked")
    problems += _history_problems(entry, described, feedback_check)
    problems += _schedule_problems(entry, commands)
    return problems


def check_catalog(catalog: Catalog, *, commands: dict[str, set[str]], workspace: Path,
                  registry: SourceRegistry, status_store: FileSourceStatusStore,
                  feedback_check: FeedbackCheck | None = None) -> dict:
    described = {d["id"]: d for d in describe(catalog)}
    results = []
    for entry in catalog.entries:
        problems = check_entry(entry, described[entry.id], commands=commands, workspace=workspace,
                               registry=registry, status_store=status_store, feedback_check=feedback_check)
        results.append({"id": entry.id, "complete": not problems, "problems": problems})
    out = {"complete": all(r["complete"] for r in results), "entries": results}
    in_space = [e.id for e in catalog.entries if is_space(e.skill)]
    if in_space:   # BF-0024: no file or history.yaml to check; the space is read when the skill loads
        out["skills_en_el_espacio"] = {"entradas": in_space,
                                       "nota": "su método vive en el espacio de su autor: no se exige archivo ni history.yaml "
                                               "y se valida al cargar (sin red no se lee)"}
    return out
