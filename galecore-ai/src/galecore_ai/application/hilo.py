"""WS-0107 (D-0018): the thread. What the project keeps says where it came from: the chat and the project that were
open when it was created. The Lab passes both to the engine as environment variables; every creation reads them here."""

from __future__ import annotations

import os


def origin() -> tuple[str, str] | None:
    """(chat id, project id) of the conversation this process runs in, or None outside one."""
    chat = os.environ.get("GALECORE_CHAT_ID", "").strip()
    project = os.environ.get("GALECORE_PROJECT_ID", "").strip()
    return (chat, project) if chat or project else None


def stamp() -> dict[str, str | None]:
    """``from_chat`` and ``project`` for a new record: empty values are None, so old and new hash the same."""
    chat, project = origin() or ("", "")
    return {"from_chat": chat or None, "project": project or None}
