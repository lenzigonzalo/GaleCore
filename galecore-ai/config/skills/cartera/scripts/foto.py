"""La foto diaria de la cartera real (WS-0118): delgado, llama a `cartera foto` y deja su JSON en la salida.

Es lo que corre el agente de script `cartera` (`skill run cartera foto.py`): no usa modelo salvo que la foto abra una ficha
y haya que revisarla (eso lo hace `cartera foto`, con Claude y su tope). Sale con el mismo código que la CLI.
"""
import subprocess
import sys

cmd = [sys.executable, '-B', '-m', 'galecore_ai.adapters.cli', 'cartera', 'foto']
proc = subprocess.run(cmd, capture_output=True, text=True, encoding='utf-8', errors='replace', check=False)
sys.stdout.write(proc.stdout)
if proc.stderr:
    sys.stderr.write(proc.stderr[-2000:])
sys.exit(proc.returncode)
