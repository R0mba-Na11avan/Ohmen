"""The board's block diagram as data (the Diagram tab draws it).

The LLM only decides meaning: which functional blocks exist, which parts sit in
each, and what kind each block is. That comes from the board understanding.
Everything about connectivity is computed here from the netlist, so the diagram
can never show a wire the schematic doesn't have:

  * links: signal nets between blocks, merged per block pair, drawn from the block
    that drives them, labelled with the bus they carry ("SPI ×4") when the pin
    names say so;
  * rails: each supply, the part it leaves from (a regulator's output, the
    connector it comes in on, or the switch/fuse/diode that passes it on) and the
    blocks it feeds. A net that only reaches a rail through a resistor, inductor
    or ferrite (an MCU's 3V3 pins through a 0R) is drawn as that same rail;
  * zones: a block that makes power and carries no signals sits in the power
    zone, where its rails are drawn as wires; everywhere else a rail is a flag.

Parts the understanding lists in several blocks get one home: the block their
nets reach most (ties go to the smaller block), with the others recorded as
`shared_with`. A multi-unit part (a dual switch) is drawn per unit when the
understanding placed its units ("SW3A", "SW3B") in different blocks.

Pure functions over a Design: no LLM, no I/O.
"""
from __future__ import annotations

import re
from collections import defaultdict
from typing import Literal

from pydantic import BaseModel, Field

from pcb_assistant.analysis import circuit as cm
from pcb_assistant.analysis.understanding import BlockKind, Understanding, split_unit_ref, units
from pcb_assistant.ir.models import Design, Net, Node

Zone = Literal["power", "signal"]
SourceKind = Literal["made", "input", "passed"]
UNGROUPED = "ungrouped"

# Drawn as a count ("+ 12 passives"), not a chip.
_PASSIVE = {"resistor", "capacitor", "inductor", "ferrite", "mechanical"}
# A supply through one of these is still the same rail...
_ALIAS_BRIDGE = {"resistor", "inductor", "ferrite"}
# ...through one of these it's a new rail that part passes on (switched, protected).
_SOURCE_BRIDGE = {"switch", "fuse", "diode", "transistor"}

# Which way a signal flows: from the block holding the strongest driver on the net.
_DRIVE = {"output": 3, "power_out": 3, "tri_state": 3, "bidirectional": 2, "open_collector": 2,
          "open_emitter": 2, "passive": 1}

_PROTOCOLS: list[tuple[str, set[str]]] = [
    ("CAN", {"CANH", "CANL"}),
    ("USB", {"D+", "D-", "DP", "DM", "USB_DP", "USB_DM", "USB_D+", "USB_D-"}),
    ("I²C", {"SDA", "SCL"}),
    ("SPI", {"SCLK", "SCK", "SLK", "SDATA", "SDIN", "SDI", "SDO", "MOSI", "MISO", "COPI", "CIPO",
             "CS", "~{CS}", "NCS", "/CS", "SS", "FSYNC", "SYNC", "*SYNC", "~{SYNC}"}),
    ("UART", {"TX", "RX", "TXD", "RXD"}),
]


class GraphPart(BaseModel):
    id: str = Field(description="'U6', or 'SW3A' for one unit of a part drawn per unit.")
    ref: str = Field(description="The whole part's refdes (empty for a proposed part with none).")
    unit: str | None = None
    label: str = Field(description="Value or MPN, as the schematic has it.")
    kind: str
    key: bool = Field(description="Drawn as a chip; passives are only counted.")
    purpose: str = ""
    shared_with: list[str] = Field(default_factory=list, description="Other blocks that also list this part.")
    siblings: list[str] = Field(default_factory=list, description="The other units' part ids.")


class GraphBlock(BaseModel):
    id: str
    name: str
    purpose: str = ""
    kind: BlockKind | None = None
    zone: Zone = "signal"
    parts: list[GraphPart] = Field(default_factory=list)


class GraphLink(BaseModel):
    id: str
    source: str = Field(description="Block id the signals come from.")
    target: str
    label: str
    protocol: str | None = None
    nets: list[str] = Field(default_factory=list)
    both_ways: bool = False


class GraphRail(BaseModel):
    name: str
    voltage: float | None = None
    source_block: str | None = None
    source_part: str | None = Field(default=None, description="Part id whose tab the rail leaves from.")
    source_kind: SourceKind | None = None
    came_from: str | None = Field(default=None, description="A passed-on rail's input: a rail or a connector.")
    loads: list[str] = Field(default_factory=list, description="Blocks fed, drawn as flags.")
    wired: list[str] = Field(default_factory=list, description="Power-zone blocks fed by a drawn wire.")
    nets: list[str] = Field(default_factory=list, description="Every net drawn as this rail.")


class BoardGraph(BaseModel):
    mode: Literal["as_wired", "proposed"] = "as_wired"
    summary: str = ""
    blocks: list[GraphBlock] = Field(default_factory=list)
    links: list[GraphLink] = Field(default_factory=list)
    rails: list[GraphRail] = Field(default_factory=list)
    power_path: list[str] = Field(default_factory=list, description="Markdown lines, source first.")
    signals: list[str] = Field(default_factory=list, description="Markdown lines, one per bus or signal.")
    ungrouped: int = Field(default=0, description="Key parts the understanding doesn't place yet.")
    stale: bool = Field(default=False, description="The understanding predates the current netlist.")


# ---------- parts, and which block each lives in ----------

class _Parts:
    """Every drawable part (a whole part, or one unit of a split part) and its pins."""

    def __init__(self, design: Design, cmap: cm.CircuitMap, split: set[str]):
        self.cmap = cmap
        self.net_class = {name: info.net_class for name, info in cmap.nets.items()}
        self.ids: dict[str, list[str]] = {}  # ref -> drawn part ids
        self.ref_of: dict[str, str] = {}
        multi = units(design)
        for c in design.components:
            us = multi.get(c.ref)
            ids = [c.ref]
            if c.ref in split and us:
                # a unit with only supply/ground pins isn't drawn; its pins count for every unit
                drawn = [u for u in us if not self._supply_only(design, c.ref, u)]
                ids = [f"{c.ref}{u}" for u in drawn] or [c.ref]
            self.ids[c.ref] = ids
            for i in ids:
                self.ref_of[i] = c.ref

    def _supply_only(self, design: Design, ref: str, unit: str) -> bool:
        pins = [(n, net.name) for net in design.nets for n in net.nodes if n.ref == ref and n.unit == unit]
        return bool(pins) and all(
            n.pintype in ("power_in", "power_out") or self.net_class[name] == "ground" for n, name in pins
        )

    def of_pin(self, node: Node) -> list[str]:
        """The part ids a pin belongs to (every unit, for a pin shared by the units)."""
        ids = self.ids.get(node.ref, [node.ref])
        unit_id = f"{node.ref}{node.unit}" if node.unit else None
        return [unit_id] if len(ids) > 1 and unit_id in ids else ids

    def kind(self, pid: str) -> str:
        info = self.cmap.parts.get(self.ref_of.get(pid, pid))
        return info.kind if info else "other"

    def all(self) -> list[str]:
        return [i for ids in self.ids.values() for i in ids]


def _membership(design: Design, u: Understanding | None) -> tuple[dict[str, list[str]], set[str]]:
    """(part id -> blocks that list it, parts to draw per unit)."""
    claims: dict[str, list[str]] = defaultdict(list)
    split: set[str] = set()
    if u is None:
        return claims, split
    for b in u.blocks:
        for r in b.refs:
            base, unit = split_unit_ref(r, design)
            if design.component(base) is None:
                continue  # the model named a part that isn't on the board
            key = f"{base}{unit}" if unit else base
            if unit:
                split.add(base)
            if b.name not in claims[key]:
                claims[key].append(b.name)
    # The units of a split part that nobody named go where the whole part was listed.
    multi = units(design)
    for base in split:
        whole = claims.pop(base, [])
        for unit in multi.get(base, {}):
            if whole and not claims.get(f"{base}{unit}"):
                claims[f"{base}{unit}"] = list(whole)
    return claims, split


def _homes(design: Design, parts: _Parts, claims: dict[str, list[str]], order: list[str],
           size: dict[str, int]) -> tuple[dict[str, str], dict[str, list[str]]]:
    """Each part id's block, and the other blocks that also list it."""
    # The nets that say where a part belongs. For a key part, a bus to the MCU or a
    # shared rail says nothing (those are links and flags); its analog/local nets do.
    # A passive goes by everything it touches (a decoupling cap only touches a rail).
    nets_of: dict[str, list[str]] = defaultdict(list)  # part id -> telling nets
    on_net: dict[str, set[str]] = defaultdict(set)  # net -> part ids on it
    bus_pins = set().union(*(keys for _, keys in _PROTOCOLS))
    for net in design.nets:
        cls = parts.net_class[net.name]
        if cls == "ground":
            continue
        for n in net.nodes:
            for pid in parts.of_pin(n):
                on_net[net.name].add(pid)
                if parts.kind(pid) in _PASSIVE or (cls == "signal" and _fn(n) not in bus_pins):
                    nets_of[pid].append(net.name)

    home: dict[str, str] = {pid: c[0] for pid in parts.all() if len(c := claims.get(pid, [])) == 1}
    rank = {b: i for i, b in enumerate(order)}
    # How many key parts each block lists: a part is "the" part of a block that lists few.
    keys_in: dict[str, int] = defaultdict(int)
    for pid, cands in claims.items():
        if parts.kind(pid) not in _PASSIVE:
            for b in cands:
                keys_in[b] += 1

    def affinity(pid: str, block: str) -> int:
        return sum(1 for name in nets_of[pid] if any(home.get(o) == block for o in on_net[name] if o != pid))

    def best(pid: str, cands: list[str]) -> str:
        def score(b: str) -> tuple:
            own = -keys_in.get(b, 0) if parts.kind(pid) not in _PASSIVE else 0
            return own, affinity(pid, b), -size.get(b, 0), -rank.get(b, 0)
        return max(cands, key=score)

    shared: dict[str, list[str]] = {}
    multi = [pid for pid in parts.all() if len(claims.get(pid, [])) > 1]
    # Listed in several blocks: key parts first (each goes where it's the main part,
    # e.g. a DAC to "offset DAC" rather than a channel it feeds), then passives,
    # which follow the key parts their nets reach most.
    for pid in sorted(multi, key=lambda p: parts.kind(p) in _PASSIVE):
        home[pid] = best(pid, claims[pid])
        shared[pid] = [b for b in claims[pid] if b != home[pid]]
    for pid in parts.all():  # listed nowhere
        if pid in home:
            continue
        if parts.kind(pid) not in _PASSIVE:
            home[pid] = UNGROUPED  # a key part the understanding doesn't know yet
        elif order and affinity(pid, b := best(pid, order)) > 0:
            home[pid] = b  # a passive follows its neighbours
    return home, shared


# ---------- links ----------

def _fn(node: Node) -> str:
    return (cm.pin_function(node) or "").upper()


def _short_net(name: str) -> str | None:
    """'/Sheet/func_in' -> 'func_in'; KiCad's unnamed 'Net-(R3-Pad1)' -> None."""
    if name.startswith("Net-(") or name.lower().startswith("unconnected-"):
        return None
    return name.rstrip("/").split("/")[-1] or None


def _protocol(fns: set[str]) -> str | None:
    return next((p for p, keys in _PROTOCOLS if fns & keys), None)


def _links(design: Design, parts: _Parts, home: dict[str, str]) -> list[GraphLink]:
    pairs: dict[tuple[str, str], dict] = {}
    for net in design.nets:
        if parts.net_class[net.name] != "signal":
            continue
        by_block: dict[str, list[Node]] = defaultdict(list)
        for n in net.nodes:
            for pid in parts.of_pin(n):
                if b := home.get(pid):
                    by_block[b].append(n)
        if len(by_block) < 2:
            continue

        def drive(b: str) -> tuple[int, int, int, str]:
            # strongest driver; then the side without input pins (the other side receives);
            # then the bigger part (an MCU over a peripheral)
            ns = by_block[b]
            pins = [len(parts.cmap.parts[n.ref].pins) for n in ns if n.ref in parts.cmap.parts]
            inputs = sum(1 for n in ns if n.pintype == "input")
            return max(_DRIVE.get(n.pintype or "", 0) for n in ns), -inputs, max(pins, default=0), b

        src = max(by_block, key=drive)
        for b in sorted(by_block):
            if b == src:
                continue
            key = (src, b)
            if key not in pairs and (b, src) in pairs:  # already flows the other way: one two-way link
                key = (b, src)
                pairs[key]["both"] = True
            p = pairs.setdefault(key, {"nets": [], "fns": set(), "both": False})
            p["nets"].append(net.name)
            p["fns"] |= {_fn(n) for n in net.nodes if n.pinfunction}

    out = []
    for i, ((a, b), p) in enumerate(sorted(pairs.items())):
        proto = _protocol(p["fns"])
        n = len(p["nets"])
        names = [s for s in (_short_net(x) for x in sorted(p["nets"])) if s]
        if proto:
            label = proto if n == 1 else f"{proto} ×{n}"
        elif names:
            label = names[0] if n == 1 else f"{names[0]} +{n - 1}"
        else:
            label = f"{n} net" + ("s" if n > 1 else "")
        out.append(GraphLink(id=f"L{i}", source=a, target=b, label=label, protocol=proto,
                             nets=sorted(p["nets"]), both_ways=p["both"]))
    return out


# ---------- rails ----------

class _Source(BaseModel):
    kind: SourceKind
    part: str
    came_from: str | None = None  # a passed rail's input: the rail or connector before the part


def _sources(design: Design, parts: _Parts, power: list[Net]) -> tuple[dict[str, _Source], dict[str, str]]:
    """(net -> how it's sourced, net -> the rail it is a branch of)."""
    cmap = parts.cmap
    names = {n.name for n in power}
    nodes_of = {n.name: n.nodes for n in design.nets}

    def far_nets(node: Node) -> list[str]:
        """The nets on the part's other (non-ground) pins: the far side of a switch or resistor."""
        info = cmap.parts.get(node.ref)
        if info is None or len(info.pins) > 4:
            return []
        return [p.net for p in info.pins if p.pin != node.pin and p.net_class != "ground"]

    def connector_on(net: str) -> str | None:
        return next((n.ref for n in nodes_of.get(net, []) if parts.kind(n.ref) == "connector"), None)

    source: dict[str, _Source] = {}
    alias: dict[str, str] = {}
    for net in power:
        made = next((n for n in net.nodes if n.pintype == "power_out"
                     or (n.pintype == "output" and cm._VOUT.match(cm.pin_function(n) or ""))), None)
        if made:
            source[net.name] = _Source(kind="made", part=parts.of_pin(made)[0])
            continue
        conn = next((n for n in net.nodes if parts.kind(n.ref) == "connector"), None)
        if conn:
            source[net.name] = _Source(kind="input", part=parts.of_pin(conn)[0])
            continue
        for n in net.nodes:
            kind = parts.kind(n.ref)
            for other in far_nets(n):
                if other == net.name:
                    continue
                # A switch/fuse/diode passes on a rail, or power straight off a connector.
                if kind in _SOURCE_BRIDGE and (other in names or connector_on(other)):
                    source[net.name] = _Source(kind="passed", part=parts.of_pin(n)[0],
                                               came_from=other if other in names else connector_on(other))
                    break
                if kind in _ALIAS_BRIDGE and other in names and net.name not in alias:
                    alias[net.name] = other
            if net.name in source:
                break
    return source, alias


def _rail_order(r: GraphRail) -> tuple:
    v = r.voltage
    return (2, 0, r.name) if v is None else (0 if v >= 0 else 1, -abs(v), r.name)


def _rails(design: Design, parts: _Parts, home: dict[str, str]) -> tuple[list[GraphRail], dict[str, list[str]]]:
    """The rails, and for each rail the part ids that draw from it."""
    power = [n for n in design.nets if parts.net_class[n.name] == "power"]
    by_name = {n.name: n for n in power}
    source, alias = _sources(design, parts, power)

    def root(name: str) -> str:
        seen: set[str] = set()
        while name in alias and name not in seen and name not in source:
            seen.add(name)
            name = alias[name]
        return name

    groups: dict[str, list[str]] = defaultdict(list)
    for net in power:
        groups[root(net.name)].append(net.name)

    rails, users = [], {}
    for name, members in groups.items():
        s = source.get(name)
        kind, src = (s.kind, s.part) if s else (None, None)
        src_block = home.get(src) if src else None
        fed: list[str] = []
        for m in members:
            for n in by_name[m].nodes:
                if parts.kind(n.ref) in _PASSIVE or n.pintype == "power_out":
                    continue
                fed += [pid for pid in parts.of_pin(n) if pid != src and pid not in fed]
        loads = sorted({home[pid] for pid in fed if home.get(pid)} - {src_block})
        users[name] = fed
        rails.append(GraphRail(
            name=name, voltage=parts.cmap.nets[name].voltage, source_block=src_block, source_part=src,
            source_kind=kind, came_from=s.came_from if s else None, loads=loads, nets=sorted(members),
        ))
    rails.sort(key=_rail_order)
    return rails, users


# ---------- the side panel's text ----------

def _power_path(rails: list[GraphRail], users: dict[str, list[str]], labels: dict[str, str]) -> list[str]:
    """One line per part that puts out a rail, in tree order: the input first."""
    outs: dict[str, list[GraphRail]] = defaultdict(list)
    for r in rails:
        if r.source_part:
            outs[r.source_part].append(r)
    ins = {pid: [r.name for r in rails if pid in users.get(r.name, [])] for pid in outs}
    maker = {r.name: r.source_part for r in rails if r.source_part}
    done: list[str] = []
    todo = list(outs)
    while todo:  # Kahn's order; a loop (shouldn't happen) just keeps list order
        ready = [p for p in todo if all(maker.get(i) in done or maker.get(i) in (None, p) for i in ins[p])]
        for p in ready or todo[:1]:
            todo.remove(p)
            done.append(p)
    lines = []
    for i, pid in enumerate(done, 1):
        first = outs[pid][0]
        made = " / ".join(r.name for r in outs[pid])
        frm = " / ".join(ins[pid]) or (f"{first.came_from} in" if first.came_from else "")
        what = f"{made} in" if first.source_kind == "input" else (f"{frm} → {made}" if frm else made)
        lines.append(f"{i}. **{(pid + ' ' + labels.get(pid, '')).strip()}** — {what}")
    return lines


def _signal_lines(blocks: list[GraphBlock], links: list[GraphLink]) -> list[str]:
    names = {b.id: b.name for b in blocks}
    grouped: dict[tuple[str, str], list[GraphLink]] = defaultdict(list)
    for lk in links:
        grouped[(lk.protocol or lk.label, lk.source)].append(lk)
    out = []
    for (what, src), lks in grouped.items():
        arrow = "↔" if any(lk.both_ways for lk in lks) else "→"
        out.append(f"- **{what}** — {names.get(src, src)} {arrow} {', '.join(names.get(lk.target, lk.target) for lk in lks)}")
    return out


def purpose_markdown(g: BoardGraph) -> str:
    """The side panel's summary: what the board is, its power path, its signals."""
    out = [g.summary.strip()] if g.summary.strip() else []
    if g.power_path:
        out.append("**Power path**\n" + "\n".join(g.power_path))
    if g.signals:
        out.append("**Signals**\n" + "\n".join(g.signals))
    return "\n\n".join(out)


# ---------- the graph ----------

_UPPER_WORDS = re.compile(r"(ch\d+|mcu|ui|dac|adc|io|i/o|usb|can|spi|i2c|uart|led|rf|ldo|esd|tvs|\d+v\d*|v\d+)", re.I)


def block_title(slug: str) -> str:
    """'ch1-signal-chain' -> 'CH1 signal chain'; '3v3-logic-rail' -> '3V3 logic rail'."""
    words = [w for w in re.split(r"[-_\s]+", slug.strip()) if w]
    out = [w.upper() if _UPPER_WORDS.fullmatch(w) else (w[:1].upper() + w[1:] if i == 0 else w)
           for i, w in enumerate(words)]
    return " ".join(out) or slug


def finish(g: BoardGraph) -> BoardGraph:
    """Zones and wired rails, from the blocks, links and rails already in place."""
    linked = {x for lk in g.links for x in (lk.source, lk.target)}
    sourcing = {r.source_block for r in g.rails if r.source_block}
    for b in g.blocks:
        b.zone = "power" if b.id in sourcing and b.id not in linked else "signal"
    zone = {b.id: b.zone for b in g.blocks}
    for r in g.rails:
        both = r.wired + r.loads
        if r.source_block and zone.get(r.source_block) == "power":
            r.wired = [x for x in both if zone.get(x) == "power"]
            r.loads = [x for x in both if zone.get(x) != "power"]
        else:
            r.wired, r.loads = [], both
    g.signals = _signal_lines(g.blocks, g.links)
    return g


def build_board_graph(design: Design, u: Understanding | None, *, stale: bool = False) -> BoardGraph:
    """The as-wired diagram: blocks from the understanding, connectivity from the netlist."""
    cmap = cm.build_circuit_map(design)
    claims, split = _membership(design, u)
    parts = _Parts(design, cmap, split)
    order = [b.name for b in u.blocks] if u else []
    size = {b.name: len(b.refs) for b in u.blocks} if u else {}
    home, shared = _homes(design, parts, claims, order, size)

    labels: dict[str, str] = {}
    by_block: dict[str, list[GraphPart]] = defaultdict(list)
    for pid in parts.all():
        if not (b := home.get(pid)):
            continue
        ref = parts.ref_of[pid]
        comp = design.component(ref)
        labels[pid] = (comp.mpn or comp.value or "") if comp else ""
        ids = parts.ids[ref]
        by_block[b].append(GraphPart(
            id=pid, ref=ref, unit=pid[len(ref):] or None, label=labels[pid], kind=parts.kind(pid),
            key=parts.kind(pid) not in _PASSIVE, purpose=u.parts.get(ref, "") if u else "",
            shared_with=shared.get(pid, []), siblings=[s for s in ids if s != pid] if len(ids) > 1 else [],
        ))

    blocks = [GraphBlock(id=b.name, name=block_title(b.name), purpose=b.purpose, kind=b.kind, parts=by_block[b.name])
              for b in (u.blocks if u else []) if by_block.get(b.name)]
    if by_block.get(UNGROUPED):
        blocks.append(GraphBlock(id=UNGROUPED, name="Ungrouped", parts=by_block[UNGROUPED],
                                 purpose="Parts the board understanding hasn't placed in a block yet."))

    rails, users = _rails(design, parts, home)
    g = BoardGraph(
        mode="as_wired", summary=u.summary if u else "", blocks=blocks,
        links=_links(design, parts, home), rails=rails,
        ungrouped=sum(1 for p in by_block.get(UNGROUPED, []) if p.key), stale=stale,
    )
    g.power_path = _power_path(rails, users, labels)
    return finish(g)
