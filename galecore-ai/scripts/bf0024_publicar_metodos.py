"""BF-0024: publica en el espacio de GaleCore del owner el método (SKILL.md) de las tres skills que pasan a ser suyas.

Los SKILL.md se leen de git, del commit anterior al borrado de `config/skills/<clave>/`, y se publican como piezas
`skill/<clave>` compartidas (`SpaceClient().put`) en el espacio de las credenciales con que se corra. El owner las edita
después desde Configuración; la capacidad (catalog.yaml: `skill: space:<clave>`) sigue en la plataforma.

    PYTHONPATH=src python scripts/bf0024_publicar_metodos.py --dry-run     # sólo muestra qué haría
    PYTHONPATH=src python scripts/bf0024_publicar_metodos.py                # publica (lo corre el owner)

Es de una sola vez: después de publicar no hace falta conservarlo.
"""

from __future__ import annotations

import argparse
import hashlib
import subprocess
import sys
from pathlib import Path

import yaml

# El HEAD de la rama antes de borrar las carpetas (BF-0024). Si ese commit ya no existe, pasar --commit con uno que tenga las carpetas.
SOURCE_COMMIT = "bff1ef449432028b614d97ea53de7df4fd901ffe"
KEYS = ("market-story", "company-research", "research")
REPO_ROOT = Path(__file__).resolve().parents[2]   # monorepo/


def read_method(commit: str, key: str) -> str:
    """The SKILL.md as git stored it (bytes decoded as UTF-8, untouched)."""
    spec = f"{commit}:galecore-ai/config/skills/{key}/SKILL.md"
    out = subprocess.run(["git", "-C", str(REPO_ROOT), "show", spec], capture_output=True, check=False)
    if out.returncode != 0:
        raise SystemExit(f"no se pudo leer {spec}: {out.stderr.decode('utf-8', 'replace').strip()}")
    return out.stdout.decode("utf-8")


def display_name(text: str) -> str:
    import re

    found = re.match(r"\A---\r?\n(.*?)\r?\n---\r?\n", text, re.DOTALL)
    meta = yaml.safe_load(found.group(1)) if found else None
    if not isinstance(meta, dict) or not meta.get("name"):
        raise SystemExit("SKILL.md sin frontmatter con name")
    return str(meta.get("display_name") or meta["name"])


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("--dry-run", action="store_true", help="muestra qué publicaría, sin escribir en el espacio")
    parser.add_argument("--commit", default=SOURCE_COMMIT, help="commit del que se leen los SKILL.md")
    args = parser.parse_args()
    sys.stdout.reconfigure(encoding="utf-8")

    methods = {key: read_method(args.commit, key) for key in KEYS}
    client = None
    if not args.dry_run:
        from galecore_ai.adapters.galecore_space import SpaceClient

        client = SpaceClient()
    for key, text in methods.items():
        title = display_name(text)
        digest = hashlib.sha256(text.encode("utf-8")).hexdigest()[:12]
        where = "(dry-run: no se escribe)" if client is None else f"espacio de {client.user}"
        print(f"skill/{key}: título «{title}», {len(text)} caracteres, sha256 {digest}, markdown, compartida · {where}")
        if client is not None:
            client.put("skill", key, title=title, content=text, fmt="markdown", visibility="shared")
            print("  publicada")
    return 0


if __name__ == "__main__":
    sys.exit(main())
