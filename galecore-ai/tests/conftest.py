"""Tests use this checkout's ``src``, also in worktrees whose installed package points elsewhere (GC-AI-0007).

``sys.path`` covers in-process imports; ``PYTHONPATH`` covers the CLI subprocesses some tests start.
"""

import os
import sys
from pathlib import Path

SRC = str(Path(__file__).resolve().parents[1] / "src")
sys.path.insert(0, SRC)
os.environ["PYTHONPATH"] = os.pathsep.join([SRC, *filter(None, [os.environ.get("PYTHONPATH")])])


import pytest


@pytest.fixture(autouse=True)
def _isolated_session_cache(tmp_path, monkeypatch):
    """The API client caches its login token under %LOCALAPPDATA%: tests never read or write the real one."""
    monkeypatch.setenv("LOCALAPPDATA", str(tmp_path / "localappdata"))


SPACE_SKILLS = Path(__file__).resolve().parent / "fixtures" / "space_skills"


class FakeSkillSpace:
    """What `SpaceClient().items("skill")` gives for the three methods that live in the owner's space (BF-0024): no network."""

    user = "owner"

    def items(self, kind=None):
        pieces = [{"kind": "skill", "key": f.stem, "title": f.stem, "format": "markdown", "visibility": "shared",
                   "content": f.read_text(encoding="utf-8"), "version": 1}
                  for f in sorted(SPACE_SKILLS.glob("*.md"))]
        return {"items": pieces, "shared": []}


@pytest.fixture(autouse=True)
def _skills_of_the_space(monkeypatch):
    """Tests never reach the real space: the skills that live there come from tests/fixtures/space_skills."""
    from galecore_ai.harness import skill_source

    skill_source.reset_cache()
    monkeypatch.setattr(skill_source, "_client", lambda: FakeSkillSpace())
    yield
    skill_source.reset_cache()


@pytest.fixture
def space_env(tmp_path):
    """For a CLI subprocess: the env that points it at a local fake space serving the three methods (BF-0024). No network."""
    import json
    import threading
    from http.server import BaseHTTPRequestHandler, HTTPServer

    class Handler(BaseHTTPRequestHandler):
        def _send(self, body):
            data = json.dumps(body).encode("utf-8")
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)

        def do_GET(self):
            self._send(FakeSkillSpace().items())

        def do_POST(self):
            self.rfile.read(int(self.headers.get("Content-Length") or 0))
            self._send({"accessToken": "t", "expiresIn": 3600})

        def log_message(self, *args):
            pass

    server = HTTPServer(("127.0.0.1", 0), Handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    yield {"GALECORE_BASE_URL": f"http://127.0.0.1:{server.server_port}", "GALECORE_USERNAME": "owner",
           "GALECORE_PASSWORD": "x", "LOCALAPPDATA": str(tmp_path / "localappdata")}
    server.shutdown()
