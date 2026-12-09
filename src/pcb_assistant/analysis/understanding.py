"""Board understanding: what each block, part and net is FOR.

One LLM call reads the deterministic circuit map (plus page 1 of each stored
datasheet, so it knows what the ICs are) and names the functional blocks, each
part's purpose and why each non-trivial net exists. Cached per netlist: it is
only redone when the schematic changes. Chat uses it to answer "why is this
connected?"; the high-depth review uses its blocks as the reviewer split; the
Diagram tab draws its blocks.

A part drawn as several symbol units (a dual switch, say) may have its units in
different blocks, written "SW3A". `part_refs` maps those back to whole parts for
callers that only care about parts.
"""
from __future__ import annotations

import hashlib
import json
from pathlib import Path
from typing import Literal, get_args

from pydantic import BaseModel, Field

from pcb_assistant.analysis import circuit as cm
from pcb_assistant.ir.models import Design
from pcb_assistant.jsonio import write_text
from pcb_assistant.reasoning._json import extract_json_object

_REL = Path(".pcb_assistant") / "circuit_understanding.json"

_PROMPT = """You are reading a PCB schematic to explain it to the engineer who \
designed it. Below are its power rails, its parts with every pin's connection, \
the circuit structures already recognised, and the first lines of each IC's \
datasheet.

Return ONLY a JSON object:
{{
  "summary": "<two sentences: what this board does>",
  "blocks": [{{"name": "<short-slug>", "purpose": "<one sentence>", "kind": "<kind>", "refs": ["U1", "L1", ...]}}],
  "parts": {{"<ref>": "<what this part does here, one sentence>"}},
  "nets": {{"<net name>": "<why this connection exists, one sentence>"}}
}}
Cover every IC, connector, diode and any passive with a specific job (feedback, \
termination, strap, current limit). Skip trivial nets (unconnected, plain \
GPIO-to-header). Only state what the netlist and datasheet lines support.

Each block's "kind" is one of: power (makes or switches a supply), compute (MCU, \
FPGA, processor), analog (signal conditioning, amplifiers, DACs/ADCs, references), \
comms (a bus or radio interface), ui (display, buttons, LEDs, encoders), io \
(connectors, outputs, relays to the outside world), other.

Put every part in one block. A part listed under "Multi-unit parts" may be split \
instead: put each unit in the block it serves, written as the ref plus the unit \
letter ("SW3A", "SW3B"). Only split when its units really serve different blocks; \
a unit with only supply pins needs no block.

{board}
"""

BlockKind = Literal["power", "compute", "analog", "comms", "ui", "io", "other"]
_KINDS = set(get_args(BlockKind))
# Bump when the prompt changes what a cached understanding holds; older caches are redone.
VERSION = 2


class Block(BaseModel):
    name: str
    purpose: str = ""
    refs: list[str] = Field(default_factory=list)
    kind: BlockKind | None = None


class Understanding(BaseModel):
    version: int = 1
    netlist_hash: str
    summary: str = ""
    blocks: list[Block] = Field(default_factory=list)
    parts: dict[str, str] = Field(default_factory=dict)
    nets: dict[str, str] = Field(default_factory=dict)


def netlist_hash(design: Design) -> str:
    """Changes when connectivity or part values change (not on cosmetic edits)."""
    key = json.dumps(
        [[(c.ref, c.value) for c in design.components],
         [(n.name, sorted((x.ref, x.pin) for x in n.nodes)) for n in design.nets]],
        sort_keys=True,
    )
    return hashlib.sha1(key.encode()).hexdigest()[:16]


def units(design: Design) -> dict[str, dict[str, list[str]]]:
    """ref -> unit -> its pin functions, for parts drawn as several symbol units."""
    out: dict[str, dict[str, list[str]]] = {}
    for net in design.nets:
        for n in net.nodes:
            if n.unit:
                out.setdefault(n.ref, {}).setdefault(n.unit, []).append(cm.pin_function(n) or n.pin)
    return {ref: dict(sorted(us.items())) for ref, us in sorted(out.items()) if len(us) > 1}


def split_unit_ref(ref: str, design: Design) -> tuple[str, str | None]:
    """'SW3B' -> ('SW3', 'B') when SW3 is a multi-unit part with a unit B; else (ref, None)."""
    if design.component(ref) is None and len(ref) > 1:
        base, unit = ref[:-1], ref[-1].upper()
        if design.component(base) is not None and unit in units(design).get(base, {}):
            return base, unit
    return ref, None


def part_refs(refs: list[str], design: Design) -> list[str]:
    """Whole-part refs: unit suffixes dropped, duplicates removed, order kept."""
    return list(dict.fromkeys(split_unit_ref(r, design)[0] for r in refs))


def _board_text(design: Design, cmap: cm.CircuitMap, project_dir: str | Path) -> str:
    from pcb_assistant.datasheets.identity import parts_needing_datasheets
    from pcb_assistant.datasheets.store import DatasheetLibrary

    lib = DatasheetLibrary.for_project(project_dir)
    heads = []
    for p in parts_needing_datasheets(design):
        pages = lib.pages(p.key)
        if pages:
            heads.append(f"{', '.join(p.refs)} {p.key}: " + " ".join(pages[0].split())[:300])
    parts = "\n".join(cm.describe_part(cmap, ref) for ref in cmap.parts)
    multi = "\n".join(
        f"{ref} unit {u}: {', '.join(fns)}" for ref, us in units(design).items() for u, fns in us.items()
    )
    return (
        f"{cm.describe_rails(cmap)}\n\nStructures:\n{cm.describe_structures(cmap)}\n\n"
        f"Parts:\n{parts}\n\n"
        + (f"Multi-unit parts:\n{multi}\n\n" if multi else "")
        + "Datasheet first lines:\n" + ("\n".join(heads) or "(none stored yet)")
    )


def load(project_dir: str | Path, design: Design) -> Understanding | None:
    """The cached understanding, if it matches the current netlist."""
    u, fresh = load_any(project_dir, design)
    return u if fresh else None


def load_any(project_dir: str | Path, design: Design) -> tuple[Understanding | None, bool]:
    """The cached understanding even if the schematic changed since (the diagram
    still draws its blocks, flagged stale), and whether it is current."""
    p = Path(project_dir) / _REL
    if not p.exists():
        return None, False
    try:
        u = Understanding.model_validate_json(p.read_text(encoding="utf-8"))
    except (ValueError, UnicodeDecodeError):
        return None, False
    return u, u.version == VERSION and u.netlist_hash == netlist_hash(design)


def understand(project_dir: str | Path, design: Design, model_spec: str, *, force: bool = False) -> Understanding:
    """Cached, else one LLM call (`force`: always redo it). Raises on provider failure."""
    from pcb_assistant.providers import ask

    cached = None if force else load(project_dir, design)
    if cached:
        return cached
    cmap = cm.build_circuit_map(design)
    raw = ask(model_spec, _PROMPT.format(board=_board_text(design, cmap, project_dir)))
    data = extract_json_object(raw)
    u = Understanding(
        version=VERSION,
        netlist_hash=netlist_hash(design),
        summary=str(data.get("summary", "")),
        blocks=[_block(b) for b in data.get("blocks", []) if isinstance(b, dict)],
        parts={str(k): str(v) for k, v in (data.get("parts") or {}).items()},
        nets={str(k): str(v) for k, v in (data.get("nets") or {}).items()},
    )
    write_text(Path(project_dir) / _REL, u.model_dump_json(indent=2))
    return u


def _block(raw: dict) -> Block:
    kind = raw.get("kind")
    return Block(
        name=str(raw.get("name", "")),
        purpose=str(raw.get("purpose") or ""),
        refs=[str(r) for r in raw.get("refs") or [] if r],
        kind=kind if kind in _KINDS else None,  # unknown: the diagram falls back to the name
    )


def _lists(block: Block, ref: str) -> bool:
    """The block lists this part, whole or as one of its units ('SW3A' for SW3)."""
    ref = ref.upper()
    return any(r.upper() == ref or (r.upper()[:-1] == ref and r[-1:].isalpha()) for r in block.refs)


def explain_part(cmap: cm.CircuitMap, u: Understanding | None, ref: str) -> str:
    facts = cm.describe_part(cmap, ref)
    if u is None:
        return facts
    purpose = u.parts.get(ref.upper()) or u.parts.get(ref)
    block = next((b for b in u.blocks if _lists(b, ref)), None)
    head = []
    if purpose:
        head.append(f"Purpose: {purpose}")
    if block:
        head.append(f"Block: {block.name} — {block.purpose}")
    return "\n".join(head + [facts])


def explain_net(cmap: cm.CircuitMap, u: Understanding | None, name: str) -> str:
    facts = cm.describe_net(cmap, name)
    why = (u.nets.get(name) if u else None) or next(
        (v for k, v in (u.nets.items() if u else []) if k.lower() == name.lower()), None
    )
    return (f"Why it exists: {why}\n" if why else "") + facts
