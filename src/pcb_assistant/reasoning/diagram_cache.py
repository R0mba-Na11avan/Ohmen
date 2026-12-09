"""The project's last drawn diagram (`.pcb_assistant/diagram.json`).

A proposed diagram (no schematic yet) costs an LLM call, so it is kept here and
survives a restart; the replaced one is kept too, for one-step undo. An as-wired
diagram is derived from the netlist whenever it's looked at; it is saved here only
as the snapshot the chat card shows after the agent redraws it.

Older files hold Mermaid text instead of a graph; they read as "no diagram".
"""
from __future__ import annotations

import time
from pathlib import Path

from pcb_assistant.jsonio import lock_for, read_json, read_text, write_json, write_text

DEFAULT_REL = Path(".pcb_assistant") / "diagram.json"
# The proposed diagram a regenerate replaced: one-step undo for a bad redraw.
PREVIOUS_REL = Path(".pcb_assistant") / "diagram.prev.json"

_EMPTY = {"purpose": "", "graph": None, "mode": "", "model": "", "note": "", "inputs": "", "ts": 0.0}


def _path(project_dir: str | Path) -> Path:
    return Path(project_dir) / DEFAULT_REL


def save_diagram(
    project_dir: str | Path,
    purpose: str,
    graph: dict,
    model: str,
    note: str = "",
    inputs: str = "",
    mode: str = "proposed",
    keep_previous: bool = True,
) -> None:
    p = _path(project_dir)
    payload = {
        "purpose": purpose, "graph": graph, "mode": mode, "model": model, "note": note,
        "inputs": inputs, "ts": time.time(),
    }
    with lock_for(p):
        current = read_text(p)
        if current and keep_previous and isinstance(read_json(p), dict) and read_json(p).get("graph"):
            write_text(Path(project_dir) / PREVIOUS_REL, current)
        write_json(p, payload)


def has_previous(project_dir: str | Path) -> bool:
    prev = read_json(Path(project_dir) / PREVIOUS_REL)
    return isinstance(prev, dict) and bool(prev.get("graph"))


def revert_diagram(project_dir: str | Path) -> bool:
    """Swap the current diagram with the one it replaced (undo, and redo)."""
    cur, prev = _path(project_dir), Path(project_dir) / PREVIOUS_REL
    with lock_for(cur):
        older = read_text(prev)
        if not older:
            return False
        newer = read_text(cur)
        write_text(cur, older)
        if newer:
            write_text(prev, newer)
        else:
            prev.unlink(missing_ok=True)
    return True


def load_diagram(project_dir: str | Path) -> dict:
    data = read_json(_path(project_dir))
    if not isinstance(data, dict) or not isinstance(data.get("graph"), dict):
        return dict(_EMPTY)  # nothing yet, or an old Mermaid diagram
    return {**_EMPTY, **data}
