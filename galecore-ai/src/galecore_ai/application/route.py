"""Ask without naming a skill (GC-AI-0022): which capability serves a request, in the trader's words.

Deterministic and cheap: the request's words (folded, without scaffolding) are matched against each catalog entry's
`serves`, `example_requests` and id; a word that also appears in an example request counts double (examples are how
the owner asks). The host gets the best few with their flow and decides; when nothing matches it says so and offers
`capability_builder` instead of improvising. Below `MIN_SCORE` the word overlap is chance («en qué quedamos» ≠
performance): the answer then carries every capability in one line so the host picks by meaning (WS-0037).
"""

from __future__ import annotations

import re

import yaml

from galecore_ai.application.source_query import _STOPWORDS_FOLDED, _fold
from galecore_ai.harness.catalog import Catalog, CatalogEntry
from galecore_ai.harness.skill_source import SkillUnavailableError, load_skill

MIN_SCORE = 6  # below this the overlap is chance; the host chooses from `options`
MARGIN = 2  # a first that barely beats the second is a guess (batería MVP 17/10: «¿entra en mi cuenta?» → una vigilancia de símbolos)

_EXTRA_STOP = {_fold(w) for w in (
    "mi", "mis", "me", "te", "hoy", "ahora", "esta", "este", "semana", "quiero", "podes", "podés", "haceme", "armame",
    "decime", "fijate", "paso", "hay", "algo", "sobre", "con", "sin", "que", "cual", "cuales", "como", "a", "y", "o", "de",
)}


def _words(text: str) -> set[str]:
    out = set()
    for raw in re.findall(r"\w+", text):
        w = _fold(raw)
        if len(w) >= 3 and w not in _STOPWORDS_FOLDED and w not in _EXTRA_STOP:
            out.add(w[:6])                     # a crude stem: "oportunidades" ~ "oportunidad", "vender" ~ "venta"
    return out


def match(request: str, catalog: Catalog, limit: int = 3) -> dict:
    asked = _words(request)
    ranked = []
    for e in catalog.entries:
        if not _applies(e.id, request):
            continue
        examples = _words(" ".join(e.example_requests))
        described = _words(f"{e.serves} {e.id.replace('_', ' ')}")
        hits = asked & (examples | described)
        # The example closest to the request weighs most: that is how the owner asks for this capability.
        closest = max((len(asked & _words(r)) / len(asked | _words(r)) for r in e.example_requests if asked),
                      default=0.0)
        score = round(sum(2 if w in examples else 1 for w in hits) + 10 * closest, 2)
        if e.id == "research" and _asks_to_research(_fold(request)):
            score = round(score + MIN_SCORE, 2)
        if score:
            ranked.append((score, e.id, sorted(hits), e))
    ranked.sort(key=lambda r: (-r[0], r[1]))
    best = [{"capability": cid, "score": score, "matched": hits, "serves": e.serves.strip(), "flow": e.flow,
             "skill": e.skill, "model": _model(e)} for score, cid, hits, e in ranked[:limit]]
    strong = bool(best) and best[0]["score"] >= MIN_SCORE
    rival = best[1]["score"] if len(best) > 1 and best[1]["score"] >= MIN_SCORE else 0
    symbols = {_fold(s.lstrip("$"))[:6] for s in _SYMBOL.findall(request)}
    strong = strong and bool(set(best[0]["matched"]) - symbols)   # un símbolo solo no dice qué se pide («¿qué pasó con SPY?»)
    sure = strong and best[0]["score"] - rival >= MARGIN
    if sure and best[0]["capability"] == "mesa_spy":   # sin nombrar SPY puede ser otro activo: se ofrece y elige el modelo
        sure = bool(re.search(r"\bspy\b", _fold(request)))
    if sure:  # the method travels with the match (WS-0054): the host never has to look for skill files
        first = ranked[0][3]
        try:
            best[0]["pasos"] = _method(first)
        except SkillUnavailableError as exc:   # a skill of the space that does not answer: said, never replaced
            best[0]["pasos"] = None
            best[0]["pasos_error"] = str(exc)
    out = {"request": request, "matches": best, "missing": not best, "confident": sure,
           "next": ("Seguí los `pasos` y el `flow` de la primera: ahí está cómo se resuelve y se responde ese pedido."
                    if sure else
                    "El cruce de palabras no alcanza: elegí por el sentido del pedido entre `options` y corré "
                    "`catalog --match` con el ejemplo de esa capacidad para ver su flow; si ninguna sirve, respondé con lo "
                    "que hay; crearla con capability_builder, sólo si se va a repetir.")}
    if not sure:  # close call: only the candidates; nothing near: the whole catalog
        out["options"] = ([{"capability": m["capability"], "serves": m["serves"].split(". ")[0][:140]} for m in best]
                          if strong else options(catalog))
        out["ambiguous"] = strong
    return out


# Crear una skill, un agente o un tablero sólo si lo pide (WS-0157): «¿cómo quedó mi mesa?» compartía una palabra con
# «¿qué feedback quedó pendiente?» y terminaba en el creador de skills. Se mira el pedido sin acentos.
_MAKERS = {"capability_builder", "tablero", "html_board"}
_ASKS_TO_MAKE = re.compile(
    r"\b(skills?|agentes?|capacidad|tableros?|panel|html|feedback|regla|tarea|crea\w*|arma\w*|hace(?:me|lo)|hagamos|mandame|agrega\w*|"
    r"(?<!que )(?:suma|saca|quita|cambia)\w*|reemplaza\w*|retira\w*|reutiliza\w*|automatiza\w*|quiero (?:una?|que)|cada (?:manana|dia|semana|hora)|"
    r"todos los dias|todas las (?:mananas|tardes|noches|semanas)|(?:no )?me sirvio|le falto|ya no vale)\b")
# Pedir que se investigue ya nombra el método: no es la mesa ni diseño, salvo que hable de una estrategia o un bot.
_ASKS_TO_RESEARCH = re.compile(r"\binvestig\w*")
_DESIGN_WORDS = re.compile(r"\b(estrateg\w*|bots?)\b")
# Analizar un aviso es sólo eso: sin nombrar un aviso o una alerta, «cerca del stop, ¿qué hago?» es una decisión.
_ALERT_WORDS = re.compile(r"\b(avis\w*|alert\w*)\b")
_SYMBOL = re.compile(r"\$?\b[A-Z]{2,5}\b")
# Diseñar, contar una operación hecha o preguntar cómo funciona son de otras skills aunque nombren un cóndor en SPY.
_NOT_THE_DESK = re.compile(
    r"\b(disen\w*|estrateg\w*|bots?|ideas?|backtest\w*|proba\w*|probemos|vendi|compre|cerre|abri|margen|buying power|poder de compra|"
    r"role\w*|asign\w*|ejerc\w*|vence[nr]?|vencio|venza)\b")

def _applies(entry_id: str, request: str) -> bool:
    """Lo que las palabras sueltas no ven: crear algo tiene que estar pedido, y la mesa no diseña ni explica reglas."""
    folded = _fold(request)
    if entry_id in _MAKERS:
        return bool(_ASKS_TO_MAKE.search(folded))
    if entry_id == "alert_analysis":
        return bool(_ALERT_WORDS.search(folded))
    if entry_id in ("mesa_spy", "strategy_design") and _asks_to_research(folded) and not _DESIGN_WORDS.search(folded):
        return False
    if entry_id == "mesa_spy":
        return not _NOT_THE_DESK.search(folded)
    return True


def _asks_to_research(folded: str) -> bool:
    return bool(_ASKS_TO_RESEARCH.search(folded)) and not _ASKS_TO_MAKE.search(folded)


def _method(entry: CatalogEntry) -> str | None:
    try:
        return load_skill(entry).system_prompt or None
    except SkillUnavailableError:
        raise
    except (OSError, ValueError, yaml.YAMLError):
        return None


def options(catalog: Catalog) -> list[dict]:
    """Every capability in one line, with one example in the owner's words: what the host chooses from by meaning."""
    return [{"capability": e.id, "serves": e.serves.strip().split(". ")[0][:140],
             "example": e.example_requests[0] if e.example_requests else None} for e in catalog.entries]


def _model(e) -> str:
    """Which model the work needs (GC-AI-0025): the host uses it when it delegates; it never renames the chat's."""
    s = e.schedulable
    if s is None:
        return "el de la sesión (en sesión)"
    return "código, sin modelo" if s.runs == "code" else s.route_reason()
