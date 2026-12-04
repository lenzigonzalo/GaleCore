"""Commitea en el git de knowledge/ lo que cambió en el turno. Lo corre el Lab al terminar cada turno, para cualquier
motor (D-0014). Después lo sube a su remoto `origin` si tiene uno: el respaldo privado de quien usa esta PC
(owner 26/10: «si pierdo la compu pierdo todo»). Sin remoto queda local. Si algo falla lo dice en una línea por stdout,
que el Lab muestra en el chat: un respaldo que no anda nunca queda callado (WS-0113)."""
import datetime
import os
import subprocess
import sys

KB = os.environ.get("GALECORE_KNOWLEDGE_DIR") or os.path.join(os.path.expanduser("~"), "GaleCore-datos", "knowledge")

sys.stdout.reconfigure(encoding="utf-8")


def git(*args):
    return subprocess.run(["git", "-C", KB, *args], capture_output=True, text=True, encoding="utf-8", errors="replace")


def first_line(result):
    lines = [x.strip() for x in (result.stderr + result.stdout).splitlines() if x.strip()]
    return lines[0] if lines else f"código {result.returncode}"


def main():
    if git("rev-parse", "--is-inside-work-tree").returncode != 0:
        print(f"este turno no se respaldó: {KB} no es un repositorio git.")
        return
    if git("status", "--porcelain").stdout.strip():
        project = os.path.basename(os.getcwd().rstrip("\/")) or "knowledge"
        git("add", "-A")
        result = git("commit", "-m", f"lab({project}): {datetime.date.today().isoformat()}")
        if result.returncode != 0:
            print(f"este turno no se guardó en el historial ({first_line(result)}).")
            return
    if git("remote", "get-url", "origin").returncode == 0:
        try:
            pushed = subprocess.run(["git", "-C", KB, "push", "-q", "origin", "main"], capture_output=True, text=True,
                                    encoding="utf-8", errors="replace", timeout=50)
            if pushed.returncode != 0:
                print(f"no se pudo subir a GitHub ({first_line(pushed)}); "
                      "queda guardado acá y se reintenta el próximo turno.")
        except subprocess.TimeoutExpired:
            print("subir a GitHub tardó más de 50 s; queda guardado acá y se reintenta el próximo turno.")


main()
