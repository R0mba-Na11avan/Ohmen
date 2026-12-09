"""The project's block diagram (Feature Spec §4.1).

Two modes:
  * as-wired: a schematic is loaded. The diagram is derived, not drawn: its blocks
    come from the board understanding (one cached LLM call, shared with chat and
    review) and its links and rails from the netlist (analysis.board_graph). It
    follows the schematic for free; only regrouping the blocks costs a call.
  * proposed: no schematic yet; the board was specced via chat (finalized parts in
    the BOM + intent in project memory). One LLM call sketches the same kind of
    graph from typical datasheet wiring; it's checked against the BOM and drawn as
    a proposal, not verified wiring.
"""
from __future__ import annotations

import json
import re
from typing import get_args

from pcb_assistant.analysis import board_graph as bg
from pcb_assistant.analysis.circuit import PartKind, rail_voltage_from_name
from pcb_assistant.analysis.understanding import _KINDS
from pcb_assistant.ir.models import Design
from pcb_assistant.providers import DEFAULT_MODEL, ask
from pcb_assistant.reasoning._json import extract_json_object

_PART_KINDS = set(get_args(PartKind))

_PROPOSED_PROMPT = """You sketch the block diagram of a PCB that has no schematic yet: \
only its parts list and the engineer's notes. Infer the typical reference-design \
wiring between these parts from standard datasheet practice. It is a proposal, \
not verified wiring.

{context}
{previous}
Return ONLY a JSON object:
{{
  "purpose": "<Markdown, scannable: one sentence opening with 'Proposed:' saying what the board is and does; then `**Power path**` and a numbered list in flow order, source first, one line per stage like `1. **LMR51625** — 24 V → 5 V buck for the logic rails`; then `**Signals**` and a bulleted list, one line per interface like `- **CAN** — TJA1051 ↔ ESP32; bus on J4`. Keep every item under ~15 words.>",
  "blocks": [{{"id": "<short-slug>", "name": "<Short title>", "kind": "<kind>", "purpose": "<one sentence>",
              "parts": [{{"name": "<a part exactly as listed>", "kind": "<part kind>"}}]}}],
  "links": [{{"source": "<block id>", "target": "<block id>", "label": "<what flows: SPI, CAN, UART, PWM, an analog signal's name>"}}],
  "rails": [{{"name": "+3.3V", "voltage": 3.3, "source_part": "<the part that makes it, or the connector it comes in on, exactly as listed>", "loads": ["<block id>"]}}]
}}
Block kind: power (makes or switches a supply), compute, analog, comms, ui, io, other.
Part kind: ic, connector, switch, diode, led, transistor, crystal, fuse, resistor, \
capacitor, inductor, ferrite, other.
- One block per function (power input, each regulator, MCU, each interface, user \
controls, headers). Put each listed part in exactly one block; leave out decoupling \
and bulk caps and pull-ups.
- Links carry signals only, pointing from the driving block. Never draw ground. \
Power is never a link: list each rail once, with the part that makes it and the \
blocks it feeds.
"""


class NothingToDiagram(ValueError):
    """No schematic and no BOM: there is nothing to draw yet."""


def _has_schematic(design: Design | None) -> bool:
    return design is not None and bool(design.components)


# ---------- proposed: an LLM sketch, checked against the BOM ----------

def _part_key(row) -> str:
    return (row.mpn or row.value or ", ".join(getattr(row, "refdes", None) or []) or "?").strip()


def _render_bom(bom_rows) -> str:
    lines = []
    for r in bom_rows:
        ref = ", ".join(r.refdes) if getattr(r, "refdes", None) else ""
        lines.append(f"- {_part_key(r)} x{r.qty} {r.footprint or ''} {('[' + ref + ']') if ref else ''}".rstrip())
    return "\n".join(lines)


def _slug(s: str) -> str:
    return re.sub(r"[^a-z0-9]+", "-", s.lower()).strip("-") or "block"


def proposed_graph(raw: dict, bom_rows) -> bg.BoardGraph:
    """Check the model's sketch against the BOM: parts that aren't on it, links
    between blocks that don't exist and rails from unknown parts are dropped."""
    rows = {_part_key(r).lower(): r for r in bom_rows}

    def match(name: str):
        n = str(name).strip().lower()
        if not n:
            return None
        if n in rows:
            return rows[n]
        return next((r for k, r in rows.items() if n in k or k in n), None)

    blocks: list[bg.GraphBlock] = []
    seen_parts: dict[str, str] = {}  # part id -> block id
    for b in raw.get("blocks") or []:
        if not isinstance(b, dict):
            continue
        bid = _slug(str(b.get("id") or b.get("name") or ""))
        if any(x.id == bid for x in blocks):
            continue
        parts = []
        for p in b.get("parts") or []:
            name, kind = (p.get("name"), p.get("kind")) if isinstance(p, dict) else (p, None)
            row = match(name or "")
            if row is None or _part_key(row) in seen_parts:
                continue
            pid = _part_key(row)
            seen_parts[pid] = bid
            kind = kind if kind in _PART_KINDS else "other"
            parts.append(bg.GraphPart(
                id=pid, ref=", ".join(row.refdes or []), label=row.mpn or row.value or pid, kind=kind,
                key=kind not in bg._PASSIVE, purpose=row.why or "",
            ))
        if parts:
            kind = b.get("kind")
            blocks.append(bg.GraphBlock(
                id=bid, name=str(b.get("name") or bg.block_title(bid)), purpose=str(b.get("purpose") or ""),
                kind=kind if kind in _KINDS else None, parts=parts,
            ))
    ids = {b.id for b in blocks}

    links: list[bg.GraphLink] = []
    for lk in raw.get("links") or []:
        if not isinstance(lk, dict):
            continue
        s, t = _slug(str(lk.get("source", ""))), _slug(str(lk.get("target", "")))
        if s in ids and t in ids and s != t:
            label = str(lk.get("label") or "signal")
            proto = next((p for p, _ in bg._PROTOCOLS if p.lower() in label.lower().replace("i2c", "i²c")), None)
            links.append(bg.GraphLink(id=f"L{len(links)}", source=s, target=t, label=label, protocol=proto))

    rails: list[bg.GraphRail] = []
    for r in raw.get("rails") or []:
        if not isinstance(r, dict) or not r.get("name"):
            continue
        name = str(r["name"])
        row = match(r.get("source_part") or "")
        src = _part_key(row) if row is not None and _part_key(row) in seen_parts else None
        volts = r.get("voltage")
        rails.append(bg.GraphRail(
            name=name,
            voltage=float(volts) if isinstance(volts, (int, float)) else rail_voltage_from_name(name),
            source_part=src, source_block=seen_parts.get(src) if src else None,
            source_kind="made" if src else None,
            loads=sorted({_slug(str(x)) for x in r.get("loads") or []} & ids - {seen_parts.get(src or "")}),
        ))
    rails.sort(key=bg._rail_order)
    return bg.finish(bg.BoardGraph(mode="proposed", blocks=blocks, links=links, rails=rails))


def describe_proposed(
    bom_rows, memory: str = "", model_spec: str = DEFAULT_MODEL, previous: dict | None = None
) -> tuple[bg.BoardGraph, str]:
    """(graph, purpose) for a board with no schematic yet. One LLM call."""
    blocks = ["Parts (BOM), name them exactly as written:\n" + _render_bom(bom_rows)]
    if memory.strip():
        blocks.append("Project intent & decisions (memory):\n" + memory.strip())
    prev = ""
    if previous and previous.get("blocks"):
        keep = [{"id": b["id"], "parts": [p["id"] for p in b.get("parts", [])]} for b in previous["blocks"]]
        prev = ("\nThis replaces an earlier sketch. Keep its block ids and groupings where the "
                f"parts haven't changed:\n{json.dumps(keep)}\n")
    raw = ask(model_spec, _PROPOSED_PROMPT.format(context="\n\n".join(blocks), previous=prev))
    obj = extract_json_object(raw)
    g = proposed_graph(obj, bom_rows)
    return g, str(obj.get("purpose", ""))


# ---------- both modes ----------

def inputs_fingerprint(design: Design | None, bom_rows, memory: str) -> str:
    """Hash of what a diagram is drawn from. Prices/links/notes are excluded:
    editing a unit price doesn't change the board's architecture."""
    import hashlib

    rows = sorted(
        (
            r.mpn or "", r.value or "", r.footprint or "", r.qty, r.status,
            ",".join(getattr(r, "refdes", None) or []),
        )
        for r in bom_rows
    )
    blob = json.dumps(
        {
            "design": design.model_dump(mode="json") if design is not None else None,
            "bom": rows,
            "memory": memory.strip(),
        },
        sort_keys=True,
        default=str,
    )
    return hashlib.sha256(blob.encode("utf-8")).hexdigest()


def current_diagram(project_dir, design: Design | None) -> dict:
    """What the Diagram tab shows right now, with no LLM call.

    As-wired: rebuilt from the netlist and whatever understanding is cached (even
    one from before the schematic changed: then `stale`); `needs_blocks` when there
    is none yet. Proposed: the last sketch.
    """
    from pcb_assistant.analysis.understanding import load_any
    from pcb_assistant.reasoning.diagram_cache import has_previous, load_diagram

    last = load_diagram(project_dir)
    if _has_schematic(design):
        u, fresh = load_any(project_dir, design)
        if u is None:
            return {"graph": None, "purpose": "", "note": "", "mode": "as_wired", "needs_blocks": True,
                    "has_previous": False}
        g = bg.build_board_graph(design, u, stale=not fresh)
        return {"graph": g, "purpose": bg.purpose_markdown(g), "mode": "as_wired", "needs_blocks": False,
                "note": last["note"] if last["mode"] == "as_wired" else "", "has_previous": False}
    if last["mode"] == "proposed" and last["graph"]:
        return {"graph": bg.BoardGraph.model_validate(last["graph"]), "purpose": last["purpose"],
                "note": last["note"], "mode": "proposed", "needs_blocks": False,
                "has_previous": has_previous(project_dir)}
    return {"graph": None, "purpose": "", "note": "", "mode": "proposed", "needs_blocks": False,
            "has_previous": has_previous(project_dir)}


def generate_diagram(
    project_dir,
    design: Design | None,
    model_spec: str,
    note: str = "",
    skip_if_unchanged: bool = False,
    force: bool = False,
) -> dict:
    """Bring the diagram up to date and save it as the last drawn diagram.

    As-wired: (re)groups the blocks (the understanding call, skipped while the
    cached one is current unless `force`), then builds the graph. Proposed: one
    LLM sketch from the BOM + memory. Shared by the Diagram tab and the agent's
    update_diagram tool. With `skip_if_unchanged` (the agent path), an up-to-date
    diagram is returned as-is: `unchanged` is then True.
    """
    from pcb_assistant.analysis.understanding import understand
    from pcb_assistant.bom.store import BomStore
    from pcb_assistant.project_memory.store import ProjectMemory
    from pcb_assistant.reasoning.diagram_cache import load_diagram, save_diagram

    bom = BomStore.for_project(project_dir).list()
    if not _has_schematic(design) and not bom:
        raise NothingToDiagram(
            "nothing to diagram yet — draw the schematic, or build the BOM via chat first"
        )
    memory = ProjectMemory.for_project(project_dir).read()
    fp = inputs_fingerprint(design, bom, memory)
    last = load_diagram(project_dir)
    if skip_if_unchanged and not force and last["graph"] and last["inputs"] == fp:
        g = bg.BoardGraph.model_validate(last["graph"])
        return {"graph": g, "purpose": last["purpose"], "note": last["note"], "unchanged": True}

    if _has_schematic(design):
        u = understand(project_dir, design, model_spec, force=force)
        g = bg.build_board_graph(design, u)
        purpose = bg.purpose_markdown(g)
        save_diagram(project_dir, purpose, g.model_dump(mode="json"), model_spec, note=note, inputs=fp,
                     mode="as_wired", keep_previous=False)
    else:
        previous = last["graph"] if last["mode"] == "proposed" else None
        g, purpose = describe_proposed(bom, memory, model_spec, previous=previous)
        save_diagram(project_dir, purpose, g.model_dump(mode="json"), model_spec, note=note, inputs=fp,
                     mode="proposed")
    return {"graph": g, "purpose": purpose, "note": note, "unchanged": False}

