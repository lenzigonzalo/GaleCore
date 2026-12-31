"""Gitleaks 8.30.1. Nunca volcar la salida del escáner ni contenido de archivos."""
import argparse
import hashlib
import json
from pathlib import Path
import re
import subprocess
import sys

HERE = Path(__file__).resolve().parent


def reviewed():
    return {tuple(line.split()[:3]) for line in
            (HERE / "reviewed.txt").read_text(encoding="utf8").splitlines()}


def inspect(args):
    cmd = ["gitleaks", "--redact=100", "--ignore-gitleaks-allow", "--no-banner",
           "--report-format=json", "--report-path=-", "--exit-code=42",
           "--config", str(HERE / "gitleaks.toml"),
           "--gitleaks-ignore-path", str(HERE / "empty.ignore")]
    if args.tree:
        cmd.extend(["dir", "."])
    elif args.staged:
        cmd.extend(["git", "--pre-commit", "--staged", "."])
    else:
        if not re.fullmatch(r"[a-f0-9]{40}\.\.[a-f0-9]{40}", args.revisions):
            raise ValueError("rango inválido")
        # Gitleaks puede devolver cero si Git no encuentra una referencia.
        for revision in args.revisions.split(".."):
            subprocess.run(["git", "cat-file", "-e", revision + "^{commit}"],
                           capture_output=True, check=True)
        cmd.extend(["git", "--log-opts=--full-history -m " + args.revisions, "."])
    scan = subprocess.run(cmd, capture_output=True)
    if scan.returncode not in (0, 42):
        raise RuntimeError("falló el escáner")
    findings = json.loads(scan.stdout)
    if not isinstance(findings, list) or bool(findings) != (scan.returncode == 42):
        raise RuntimeError("informe incompleto")
    allowed = reviewed()
    blocked = 0
    for item in findings:
        rule = item["RuleID"]
        path = item["File"].replace("\\", "/")
        number = item["StartLine"]
        # Sólo se permite la misma línea completa, regla y ruta ya revisadas.
        if (number > 0 and number == item["EndLine"]
                and any((rule, path) == row[1:] for row in allowed)):
            if args.tree:
                content = Path(path).read_bytes()
            else:
                ref = "" if args.staged else item["Commit"]
                content = subprocess.check_output(["git", "show", f"{ref}:{path}"],
                                                  stderr=subprocess.DEVNULL)
            lines = content.split(b"\n")
            if number <= len(lines):
                digest = hashlib.sha256(lines[number-1].rstrip(b"\r")).hexdigest()
                if (digest, rule, path) in allowed:
                    continue
        blocked += 1
        # No registrar valores, mensajes de commit, autores ni nombres de archivos en CI.
        print(f"Posible secreto ({rule}), línea {number}.")
        if args.staged:
            print("Archivo local:", ascii(path))
    print(f"Gitleaks: {len(findings)} coincidencias, {blocked} sin revisar.")
    return int(blocked > 0)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument("--range", dest="revisions")
    mode.add_argument("--tree", action="store_true", help="checkout limpio de CI")
    mode.add_argument("--staged", action="store_true")
    try:
        sys.exit(inspect(parser.parse_args()))
    except Exception:
        sys.exit("Escaneo incompleto. Revisá Git, el rango y Gitleaks 8.30.1.")
