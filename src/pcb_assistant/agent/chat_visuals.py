"""Visuals the chat agent shows in the thread (`.pcb_assistant/chat_visuals/`).

A visual is one self-contained HTML page the model writes (inline <style> and
<script>): a circuit step-through, a filter with sliders, a timing diagram. The
app shows it live in a sandboxed frame above (or below) the answer.

Two tools: `preview_visual` renders the page in the desktop app's hidden window
and hands the model a screenshot, its height and the console, so it can fix the
page before anyone sees it; `show_visual` stores the page and puts it in the
thread. The tool result names the stored id, which is how a reloaded chat finds
its visuals again (like footprint proposals) and how deleting a chat finds the
files to remove.
"""
from __future__ import annotations

import base64
import os
import re
import tempfile
import uuid
from pathlib import Path

import requests

VISUALS_REL = Path(".pcb_assistant") / "chat_visuals"
MAX_HTML_CHARS = 512_000
MIN_HEIGHT, MAX_HEIGHT = 80, 4000
DEFAULT_WIDTH = 728  # the reply column, in CSS px
MAX_PREVIEWS = 3  # per turn: a first look and two fixes, then show it

# Ids are generated here, never taken from input — so they are safe path parts.
_ID = re.compile(r"^[0-9a-f]{16}$")
# show_visual's result, parsed back by the UI (ChatPane) and by `delete`.
SHOWN = re.compile(r"^Visual shown \[([0-9a-f]{16})\] (\d+)px: (.*)$")


def visuals_dir(project: str | Path | None) -> Path:
    if project is None:
        return Path(tempfile.gettempdir()) / "pcb_assistant_chat_visuals"
    return Path(project) / VISUALS_REL


def check_html(html: str) -> str:
    """The page, trimmed; raises ValueError when it can't be a visual."""
    html = (html or "").strip()
    if not html:
        raise ValueError("empty page")
    if len(html) > MAX_HTML_CHARS:
        raise ValueError(f"page is over {MAX_HTML_CHARS // 1000} KB; draw it with less markup")
    return html


def save_visual(project: str | Path | None, html: str) -> str:
    """Store one page; return its id."""
    html = check_html(html)
    visual_id = uuid.uuid4().hex[:16]
    folder = visuals_dir(project)
    folder.mkdir(parents=True, exist_ok=True)
    (folder / f"{visual_id}.html").write_text(html, encoding="utf-8")
    return visual_id


def visual_path(project: str | Path | None, visual_id: str) -> Path | None:
    """The stored page for `visual_id`, or None if the id is malformed or unknown."""
    if not _ID.match(visual_id or ""):
        return None
    path = visuals_dir(project) / f"{visual_id}.html"
    return path if path.is_file() else None


def shown_ids(tools: list[dict]) -> list[str]:
    """Ids of the visuals a transcript turn's tool results show."""
    out = []
    for t in tools or []:
        if t.get("kind") == "result" and t.get("name") == "show_visual":
            if m := SHOWN.match(str(t.get("info", "")).split("\n")[0]):
                out.append(m.group(1))
    return out


def delete_visuals(folder: Path, visual_ids: list[str]) -> None:
    for visual_id in visual_ids:
        if _ID.match(visual_id or ""):
            (folder / f"{visual_id}.html").unlink(missing_ok=True)


# --- preview through the desktop app ---------------------------------------


class PreviewUnavailable(RuntimeError):
    """No desktop app to render in (tests, the CLI): visuals can't be checked."""


def preview_available() -> bool:
    return bool(os.environ.get("PCB_BROWSER_FETCH"))


def preview(html: str, width: int = DEFAULT_WIDTH, timeout: int = 40) -> dict:
    """Render the page in the app's hidden window.

    Returns {"png": bytes, "height": int, "console": [{"level", "text"}]}.
    """
    endpoint = os.environ.get("PCB_BROWSER_FETCH")
    if not endpoint:
        raise PreviewUnavailable("no desktop app to render in")
    url = endpoint.rsplit("/", 1)[0] + "/visual-preview"
    r = requests.post(
        url,
        json={"html": check_html(html), "width": width},
        headers={"X-Token": os.environ.get("PCB_BROWSER_FETCH_TOKEN", "")},
        timeout=timeout,
    )
    if r.status_code != 200:
        raise RuntimeError(f"preview failed: {r.text[:300]}")
    d = r.json()
    return {
        "png": base64.b64decode(d.get("png", "")),
        "height": int(d.get("height", 0)),
        "console": d.get("console", []),
    }
