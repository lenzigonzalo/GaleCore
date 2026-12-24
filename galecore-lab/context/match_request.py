"""Lleva el pedido del trader a la capacidad que corresponde (`catalog --match`). Lo corre el Lab en cada turno, para
cualquier motor (D-0014); recibe por stdin `{"prompt": ..., "cwd": ...}`."""
import json
import re
import subprocess
import sys
from pathlib import Path

from concepto import NOT_TICKERS, es_concepto

try:
    import yaml
except ImportError:  # sin PyYAML se pierde el «cómo responder», no el aviso de capacidad
    yaml = None

MIN_SCORE = 6  # debajo de esto el cruce de palabras es casualidad («hacer» ≠ perfil)
_HERE = Path(__file__).resolve()
_ROOT = _HERE.parents[2]  # galecore-lab/context/match_request.py → raíz del producto
SKILLS = _ROOT / "galecore-ai" / "config"
DESIGN = {"capability": "strategy_design", "skill": "skills/strategy-design/SKILL.md", "score": MIN_SCORE}
# «Tablero» sin el catálogo seguro («tablero de dólares en Argentina») es el tablero vivo; el .html lo nombra (WS-0107).
BOARD = {"capability": "tablero", "skill": "skills/tablero/SKILL.md", "score": MIN_SCORE}
# Una pregunta de opciones que el catálogo no cruza claro («¿qué pasa si mi put vence dentro del dinero?») va a la
# skill opciones, no a la lista para elegir, que no la trae (BF-0034).
OPTIONS = {"capability": "opciones", "skill": "skills/opciones/SKILL.md", "score": MIN_SCORE}
# Un pedido sobre el tablero (armar, cambiar, o «tablero de …» de entrada), no una mención al pasar («gracias por el
# tablero») ni una negación («no quiero un tablero», «tablero no»). Se mira frase por frase: «No quiero un informe.
# Armá un tablero» sí es un pedido de tablero.
BOARD_WORD = re.compile(r"^\W*tablero\b|\b(arm|hac|hag|sum|sac|agreg|quit|cambi|pon|cre|mostr|dej|mov|reemplaz|"
                        r"actualiz|modific|quiero|necesito)\w*\b(?:\W+\w+){0,6}?\W+tableros?\b", re.I)
BOARD_NO = re.compile(r"\bno\s+(?:\w+\s+){0,2}?(?:quiero|necesito|hace\s+falta|arm\w*|hag\w*|pid\w*|toqu\w*|cambi\w*|"
                      r"modifiqu\w*|actualic\w*|sum\w*|saqu\w*)\b.*\btablero|\btableros?\s+no\b", re.I)


def board_intent(text):
    return any(BOARD_WORD.search(c) and not BOARD_NO.search(c) for c in re.split(r"[.;!?\n]+", text))


# Skills que van enteras al turno: sin el método, el modelo explora (AGENTS.md, catálogo, --help) a ~30 mil tokens
# por paso antes de leerla (WS-0107, casos del 03/12: 2-4 min y 200-900 mil tokens por tablero).
FULL = {"html_board": "Tablero HTML", "tablero": "Tablero vivo"}

sys.stdout.reconfigure(encoding="utf-8")
try:
    event = json.load(sys.stdin)
except ValueError:
    sys.exit(0)
prompt = event.get("prompt", "")
if not prompt.strip():
    sys.exit(0)
# WS-0128: una definición de opciones («cómo funciona el ejercicio de una opción») no usa mercado, pero sí el método
# de la skill opciones (fuentes, cuenta chica); sólo su «Cómo responder», sin catálogo ni precarga. Las palabras
# propias de opciones alcanzan solas; las que también son de otra cosa (margen bruto, spread de un bono, ejercicio
# fiscal) sólo cuentan de a dos.
OPTIONS_SURE = re.compile(r"\b(puts?|calls?(?! cent)|strike|buying power|rolear|roleo|iron condor)\b", re.I)
OPTIONS_MAYBE = re.compile(r"\b(opci[oó]n|opciones|ejercicio|asignaci[oó]n|vencimiento|poder de compra|margen|"
                           r"spread|prima)\b", re.I)


def about_options(text):
    return bool(OPTIONS_SURE.search(text)) or len({m.lower() for m in OPTIONS_MAYBE.findall(text)}) >= 2


if es_concepto(prompt, event.get("cwd")):  # una explicación no usa mercado ni vigilancia (WS-0050)
    if about_options(prompt):
        found = re.search(r"(?ms)^## +Cómo responder *\n(.*?)(?=^## |\Z)",
                          (SKILLS / "skills" / "opciones" / "SKILL.md").read_text(encoding="utf-8"))
        if found:
            print("[capacidad para este pedido] opciones.\n[cómo responder]\n" + found.group(1).strip())
    sys.exit(0)
in_project = "strategies" in Path(event.get("cwd") or ".").parts
METHOD = SKILLS / "skills" / "strategy-design" / "method.md"  # sólo en turnos de idea o estrategia (WS-0050)


def skill_text(skill):
    """El texto de la skill: del repo, o del espacio de su autor si el catálogo dice `space:<clave>` (BF-0024)."""
    if not skill.startswith("space:"):
        return (SKILLS / skill).read_text(encoding="utf-8")
    out = subprocess.run([sys.executable, "-B", "-m", "galecore_ai.adapters.cli", "space", "show",
                          "skill/" + skill[len("space:"):].strip()], capture_output=True, text=True,
                         encoding="utf-8", errors="replace", timeout=20).stdout
    return json.loads(out)["pieces"][0]["content"]


def method():
    if METHOD.is_file():
        print(METHOD.read_text(encoding="utf-8").strip())


if in_project:
    method()


def preload(text):
    """Lo básico de cada ticker nombrado (hasta 3), traído por código en paralelo antes del turno (WS-0039: que el
    primer mensaje responda rápido y pregunte bien, sin que el modelo salga a buscar)."""
    seen = []
    for word in re.findall(r"\$?\b[A-Z]{1,5}\b", text):
        sym = word.lstrip("$")
        if sym not in NOT_TICKERS and sym not in seen:
            seen.append(sym)
    runs = {s: subprocess.Popen([sys.executable, "-B", "-m", "galecore_ai.adapters.cli", "galecore", "get",
                                 "market_data.volatility_metrics", "--symbol", s], stdout=subprocess.PIPE,
                                stderr=subprocess.DEVNULL, text=True, encoding="utf-8", errors="replace")
            for s in seen[:3]}
    lines = []
    for sym, proc in runs.items():
        try:
            raw = proc.communicate(timeout=20)[0]
            if proc.returncode:
                raise ValueError
            items = json.loads(raw)["data"]["items"]
            if not isinstance(items, list):
                raise ValueError
            if not items:  # vacío legítimo: no es una consulta fallida
                lines.append(f"- {sym}: sin resultados de volatilidad en GaleCore.")
                continue
            x = items[0]
            if not isinstance(x, dict):
                raise ValueError
            e = x.get("earnings") or {}
            parts = [f"{x.get('sector') or 's/sector'}"]
            if e.get("expectedReportDate"):
                hora = {"AMC": "después del cierre", "BMO": "antes de la apertura"}.get(e.get("timeOfDay"), "hora s/d")
                parts.append(f"próximo balance {e['expectedReportDate']} {hora}"
                             + (f", consenso EPS {e['consensusEps']}" if e.get("consensusEps") is not None else ""))
            if x.get("impliedVolatility30Day") is not None:
                hv = x.get("historicalVolatility30Day")
                vs = f" vs histórica {hv} %" if hv is not None else ""
                parts.append(f"IV 30 d {x['impliedVolatility30Day']} %{vs}")
            if x.get("priceEarningsRatio"):
                parts.append(f"P/E {round(x['priceEarningsRatio'], 1)}")
            lines.append(f"- {sym}: " + " · ".join(parts) + f" (GaleCore, {str(x.get('updatedAt', ''))[:16]} UTC)")
        except subprocess.TimeoutExpired:
            proc.kill()
            proc.communicate()
            lines.append(f"- {sym}: consulta de volatilidad agotó el tiempo; datos no disponibles.")
            continue
        except (ValueError, KeyError, IndexError, TypeError, AttributeError):
            lines.append(f"- {sym}: consulta de volatilidad fallida o respuesta no válida; datos no disponibles.")
            continue
    if lines:
        print("[ya traído por código, no lo vuelvas a pedir]\n" + "\n".join(lines))


PRELOAD_FOR = {"strategy_design", "company_research", "research"}
# Por la intención del turno, no por el lugar ni por una palabra suelta (revisión de Astra, 16/10): «armemos una
# estrategia» es diseño; «¿por qué perdió esta estrategia?» no. En un proyecto de estrategia, diseño es el default
# cuando el catálogo no reconoce otra cosa clara. Exige una estrategia nueva («una/otra/nueva»): «quiero ver cómo va
# la estrategia» o «cambiar de tema» no son diseño (revisión interna, 16/10).
BUILD = re.compile(r"\b(armar|arm[aá]|armemos|hacer|hagamos|desarrollar|desarroll[aá]|dise[nñ]ar|crear|construir|"
                   r"pensar|pensemos)\b\s+(?:\w+\s+){0,3}?(?:una|otra|nueva)\s+(?:\w+\s+){0,2}?estrateg", re.I)
if BUILD.search(prompt):
    top = DESIGN
else:
    out = subprocess.run([sys.executable, "-B", "-m", "galecore_ai.adapters.cli", "catalog", "--match", prompt],
                         capture_output=True, text=True, encoding="utf-8", errors="replace")
    try:
        if out.returncode:
            raise ValueError
        found = json.loads(out.stdout)
        if not isinstance(found, dict):
            raise ValueError
    except ValueError:
        print("[capacidades] consulta al catálogo fallida o respuesta no válida; capacidad sin verificar.")
        sys.exit(0)
    if found.get("confident"):
        top = found["matches"][0]
    elif board_intent(prompt) and not re.search(r"\bhtml\b", prompt, re.I):
        top = BOARD
    elif about_options(prompt) and not in_project:  # en un proyecto de estrategia sigue mandando el diseño
        top = OPTIONS
    elif found.get("ambiguous"):  # dos o tres parecidas (batería 17/10): la lista corta, sin forzar diseño
        print("[capacidades] Puede ser una de estas; elegí por el sentido del pedido "
              "(`catalog --match` trae su flujo; no busques archivos de skills):")
        for o in found.get("options", []):
            print(f"- {o['capability']}: {o['serves'][:90]}")
        sys.exit(0)
    elif in_project:
        top = DESIGN
    else:  # el cruce de palabras no alcanza: que el modelo elija por el sentido (WS-0037)
        if len(prompt.split()) < 3:  # «sí», «dale», «gracias»: respuesta dentro de la conversación, no un pedido nuevo
            sys.exit(0)
        print("[capacidades] Ninguna coincide clara con el pedido. Elegí por el sentido, o ninguna: respondé "
              "con lo que ya tenés; "
              "después `catalog --match \"<el ejemplo de esa capacidad>\"` trae su flujo "
              "(no busques archivos de skills):")
        for o in found.get("options", []):
            print(f"- {o['capability']}: {o['serves'][:70]} (p. ej. «{o['example']}»)")
        sys.exit(0)
# La precarga sólo cuando aporta: una idea o un análisis de un símbolo, no una pregunta de cartera ni una explicación.
if top["capability"] in PRELOAD_FOR:
    preload(prompt)
if top["score"] >= MIN_SCORE:
    print(f"[capacidad para este pedido] {top['capability']}. Su «cómo responder» va abajo; "
          "`catalog --match` sólo cuando necesites su flujo completo (comandos, guardar). "
          "Al empezar, decí en una línea qué skill usás (PRODUCT.md).")
    answer = None
    try:  # el «cómo responder» corto de la skill (decisión del owner 13/10: la sesión casi nunca lee la skill)
        text = skill_text(top["skill"])
        if top["capability"] in FULL:
            # Ambos motores reciben el método y el diseño canónicos, no sólo la línea de entrega.
            answer = text
        elif top["skill"].endswith(".md") or top["skill"].startswith("space:"):  # su «Cómo responder» (WS-0054)
            found = re.search(r"(?ms)^## +Cómo responder *\n(.*?)(?=^## |\Z)", text.replace("\r\n", "\n"))
            answer = found.group(1) if found else None
        elif yaml is not None:
            answer = (yaml.safe_load(text) or {}).get("answer")
    except (OSError, KeyError, IndexError, TypeError, AttributeError, ValueError, subprocess.SubprocessError):
        answer = None
    if answer:
        label = (f"[método completo de {FULL[top['capability']]}] Aplicá esta skill (ya la tenés entera: no la "
                 "busques ni explores antes); sus criterios de generación y diseño tienen prioridad sobre skills "
                 "genéricas del host." if top["capability"] in FULL else "[cómo responder]")
        print(label + "\n" + answer.strip())
    if top["capability"] == "strategy_design":
        print(f"[método de diseño] Si necesitás la skill completa: {SKILLS / top['skill']} "
              "(única copia; no busques otra).")
        if not in_project:
            method()
