"""The diagram's BoardGraph: blocks from the understanding, connectivity from the
netlist. No API."""
import json
from pathlib import Path

import pytest

from pcb_assistant.analysis.board_graph import block_title, build_board_graph, purpose_markdown
from pcb_assistant.analysis.understanding import Block, Understanding
from pcb_assistant.ir.models import Component, Design, Net, Node

LOCAL = Path(__file__).resolve().parent / "fixtures" / "local" / "function_generator"


def N(ref, pin, fn=None, t=None, unit=None):
    return Node(ref=ref, pin=pin, pinfunction=f"{fn}_{pin}" if fn else None, pintype=t, unit=unit)


@pytest.fixture
def board() -> Design:
    """Jack -> LDO -> 3V3; an MCU (3V3 through a 0R) drives a DAC over SPI; a dual
    op-amp's halves buffer the DAC and a bias; a stray IC nobody grouped yet."""
    parts = {"J1": "Jack", "U1": "AP2112K", "C1": "1u", "R9": "0R", "U2": "ESP32", "U3": "MCP4822",
             "U4": "OPA2810", "J2": "Out", "R5": "10k", "U9": "NE555", "C9": "100n"}
    nets = {
        "+5V": [N("J1", "1", t="passive"), N("U1", "1", "VIN", "power_in")],
        "+3V3": [N("U1", "5", "VOUT", "power_out"), N("C1", "1", t="passive"), N("R9", "2", t="passive"),
                 N("U3", "1", "VDD", "power_in"), N("U4", "8", "V+", "power_in", "C")],
        "Net-(R9-Pad1)": [N("R9", "1", t="passive"), N("U2", "1", "3V3", "power_in")],
        "GND": [N("J1", "2", t="passive"), N("U1", "2", "GND", "power_in"), N("C1", "2", t="passive"),
                N("U2", "2", "GND", "power_in"), N("U4", "4", "V-", "power_in", "C"), N("C9", "2", t="passive")],
        "SCK": [N("U2", "10", "GPIO12", "bidirectional"), N("U3", "3", "SCK", "input")],
        "MOSI": [N("U2", "11", "GPIO11", "bidirectional"), N("U3", "4", "SDI", "input")],
        "CS": [N("U2", "12", "GPIO14", "bidirectional"), N("U3", "2", "~{CS}", "input")],
        "DAC_A": [N("U3", "8", "VOUTA", "output"), N("U4", "3", "IN+", "input", "A")],
        "AOUT": [N("U4", "1", "OUT", "output", "A"), N("J2", "1", t="passive")],
        "BIAS_IN": [N("R5", "1", t="passive"), N("U4", "5", "IN+", "input", "B")],
        "BIAS": [N("U4", "7", "OUT", "output", "B"), N("U3", "6", "VREF", "input")],
        "TRIG": [N("U9", "2", "TRIG", "input"), N("U2", "20", "GPIO5", "bidirectional"), N("C9", "1", t="passive")],
    }
    return Design(
        components=[Component(ref=r, value=v) for r, v in parts.items()],
        nets=[Net(name=k, nodes=v) for k, v in nets.items()],
    )


@pytest.fixture
def understanding() -> Understanding:
    return Understanding(version=2, netlist_hash="x", summary="A test board.", blocks=[
        Block(name="power-in", kind="power", refs=["J1", "U1", "C1", "R9"]),
        Block(name="mcu", kind="compute", refs=["U2", "U3"]),
        Block(name="dac", kind="analog", refs=["U3", "U4A"]),
        Block(name="bias", kind="analog", refs=["U4B", "R5"]),
        Block(name="output", kind="io", refs=["J2"]),
    ], parts={"U1": "3.3 V LDO"})


@pytest.fixture
def g(board, understanding):
    return build_board_graph(board, understanding)


def _block(g, bid):
    return next(b for b in g.blocks if b.id == bid)


def _rail(g, name):
    return next(r for r in g.rails if r.name == name)


def test_rail_leaves_from_the_part_that_makes_it(g):
    r = _rail(g, "+3V3")
    assert (r.source_part, r.source_block, r.source_kind) == ("U1", "power-in", "made")
    # the MCU's 3V3 pins behind the 0R are the same rail, not a rail of their own
    assert "Net-(R9-Pad1)" in r.nets and not any(x.name == "Net-(R9-Pad1)" for x in g.rails)
    assert set(r.loads) == {"mcu", "dac", "bias"}


def test_connector_brings_a_rail_in(g):
    r = _rail(g, "+5V")
    assert (r.source_part, r.source_kind) == ("J1", "input")


def test_ground_is_never_a_rail_or_link(g):
    assert not any(r.name == "GND" for r in g.rails)
    assert not any("GND" in lk.nets for lk in g.links)


def test_bus_is_one_link_labelled_by_protocol(g):
    spi = [lk for lk in g.links if lk.protocol == "SPI"]
    assert len(spi) == 1 and spi[0].source == "mcu" and spi[0].target == "dac"
    assert spi[0].label == "SPI ×3" and spi[0].nets == ["CS", "MOSI", "SCK"]


def test_link_flows_from_the_driver(g):
    bias = next(lk for lk in g.links if "BIAS" in lk.nets)
    assert (bias.source, bias.target) == ("bias", "dac")


def test_units_split_into_their_blocks(g):
    dac, bias = _block(g, "dac"), _block(g, "bias")
    assert [p.id for p in dac.parts if p.ref == "U4"] == ["U4A"]
    u4b = next(p for p in bias.parts if p.ref == "U4")
    assert u4b.id == "U4B" and u4b.unit == "B" and u4b.siblings == ["U4A"]
    # the supply-only unit isn't drawn, but its rail still feeds both halves' blocks
    assert not any(p.id == "U4C" for b in g.blocks for p in b.parts)


def test_part_listed_twice_goes_where_it_is_the_main_part(g):
    u3 = next(p for p in _block(g, "dac").parts if p.id == "U3")
    assert u3.shared_with == ["mcu"]
    assert not any(p.id == "U3" for p in _block(g, "mcu").parts)


def test_unlisted_key_part_is_ungrouped_and_passive_follows_neighbours(g):
    ung = _block(g, "ungrouped")
    assert [p.id for p in ung.parts if p.key] == ["U9"] and g.ungrouped == 1
    # C9 sits on TRIG with U9 and the MCU: it follows a neighbour rather than vanishing
    assert any(p.id == "C9" for b in g.blocks for p in b.parts)


def test_power_zone_and_wires(board, understanding):
    understanding.blocks.append(Block(name="ldo2", kind="power", refs=["U8"]))
    board.components.append(Component(ref="U8", value="LDO2"))
    board.nets.append(Net(name="+1V8", nodes=[N("U8", "5", "VOUT", "power_out"), N("U2", "30", "VDD18", "power_in")]))
    board.nets[1].nodes.append(N("U8", "1", "VIN", "power_in"))  # LDO2 runs off +3V3
    g = build_board_graph(board, understanding)
    assert _block(g, "power-in").zone == "power" and _block(g, "ldo2").zone == "power"
    assert _block(g, "mcu").zone == "signal"
    r = _rail(g, "+3V3")
    assert r.wired == ["ldo2"] and "ldo2" not in r.loads and "mcu" in r.loads


def test_purpose_has_power_path_in_order_and_signals(g):
    text = purpose_markdown(g)
    assert text.startswith("A test board.")
    assert "1. **J1 Jack** — +5V in" in text and "2. **U1 AP2112K** — +5V → +3V3" in text
    assert "- **SPI** — MCU → DAC" in text


def test_no_understanding_puts_key_parts_in_ungrouped(board):
    g = build_board_graph(board, None)
    assert [b.id for b in g.blocks] == ["ungrouped"]


def test_unknown_refs_from_the_model_are_ignored(board, understanding):
    understanding.blocks[0].refs.append("U99")
    g = build_board_graph(board, understanding)
    assert not any(p.id == "U99" for b in g.blocks for p in b.parts)


@pytest.mark.parametrize("slug,title", [
    ("ch1-signal-chain", "CH1 signal chain"), ("3v3-logic-rail", "3V3 logic rail"),
    ("mcu-ui", "MCU UI"), ("power-input", "Power input"),
])
def test_block_title(slug, title):
    assert block_title(slug) == title


# --- golden: a real two-channel function generator (local fixture, not committed) ---

@pytest.fixture
def real():
    if not (LOCAL / "design.json").exists():
        pytest.skip("local board fixture not present")
    d = Design.model_validate_json((LOCAL / "design.json").read_text(encoding="utf-8"))
    u = Understanding.model_validate(json.loads((LOCAL / "understanding.json").read_text(encoding="utf-8")))
    return build_board_graph(d, u)


def test_golden_function_generator(real):
    zones = {b.id: b.zone for b in real.blocks}
    assert {b for b, z in zones.items() if z == "power"} == {"power-input", "analog-rails", "3v3-logic-rail"}
    rails = {r.name: (r.source_part, r.source_kind) for r in real.rails}
    assert rails == {"+12C": ("SW2", "passed"), "+12V": ("U2", "made"), "-12V": ("U2", "made"),
                     "+5V": ("U3", "made"), "+3.3V": ("U16", "made")}
    home = {p.id: b.id for b in real.blocks for p in b.parts}
    assert home["SW3A"] == "ch1-signal-chain" and home["SW3B"] == "ch2-signal-chain"
    assert home["U17"] == "offset-dac" and home["U2"] == "analog-rails"
    # with the switch split per channel, the channels no longer link to each other
    assert not any({lk.source, lk.target} == {"ch1-signal-chain", "ch2-signal-chain"} for lk in real.links)
    spi = {lk.target for lk in real.links if lk.protocol == "SPI"}
    assert spi == {"ch1-signal-chain", "ch2-signal-chain", "offset-dac"}
    offs = [lk for lk in real.links if lk.target == "ch1-signal-chain" and "dc_offset" in lk.label]
    assert offs and offs[0].source == "offset-dac"
    assert real.power_path[0].startswith("1. **SW2")
