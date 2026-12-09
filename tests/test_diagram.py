"""The Diagram tab's two modes, its cache and the agent's redraw. No API: the model
is a stub."""
import json

import pytest

from pcb_assistant.analysis.understanding import Block, Understanding, netlist_hash
from pcb_assistant.bom.models import BomRow
from pcb_assistant.bom.store import BomStore
from pcb_assistant.reasoning import diagram as dg
from pcb_assistant.reasoning.diagram_cache import has_previous, load_diagram, revert_diagram

SKETCH = {
    "purpose": "Proposed: an LED blinker.",
    "blocks": [
        {"id": "power", "name": "Power", "kind": "power", "parts": [{"name": "AP2112K", "kind": "ic"}]},
        {"id": "mcu", "name": "MCU", "kind": "compute", "parts": [{"name": "esp32-s3", "kind": "ic"},
                                                                    {"name": "NOT-ON-BOM", "kind": "ic"}]},
        {"id": "led", "name": "LED", "kind": "banana", "parts": [{"name": "WS2812B", "kind": "led"}]},
    ],
    "links": [{"source": "mcu", "target": "led", "label": "data"}, {"source": "mcu", "target": "ghost", "label": "x"},
              {"source": "mcu", "target": "power", "label": "SPI bus"}],
    "rails": [{"name": "+3.3V", "voltage": 3.3, "source_part": "AP2112K", "loads": ["mcu", "led", "ghost"]},
              {"name": "+5V", "source_part": "nothing like it", "loads": ["power"]}],
}


@pytest.fixture
def bom(tmp_path):
    store = BomStore.for_project(tmp_path)
    for mpn in ("AP2112K", "ESP32-S3", "WS2812B"):
        store.add(BomRow(id="", mpn=mpn, qty=1, source="manual"))
    return store


def _stub(monkeypatch, replies):
    calls = []

    def fake_ask(model, prompt):
        calls.append(prompt)
        return json.dumps(replies[min(len(calls), len(replies)) - 1])

    monkeypatch.setattr(dg, "ask", fake_ask)
    return calls


def test_proposed_sketch_is_checked_against_the_bom(bom):
    g = dg.proposed_graph(SKETCH, bom.list())
    assert g.mode == "proposed"
    parts = {p.id: b.id for b in g.blocks for p in b.parts}
    assert parts == {"AP2112K": "power", "ESP32-S3": "mcu", "WS2812B": "led"}  # NOT-ON-BOM dropped
    assert next(b for b in g.blocks if b.id == "led").kind is None  # unknown kind
    assert {(lk.source, lk.target) for lk in g.links} == {("mcu", "led"), ("mcu", "power")}
    assert next(lk for lk in g.links if lk.target == "power").protocol == "SPI"
    r33 = next(r for r in g.rails if r.name == "+3.3V")
    assert (r33.source_part, r33.source_block) == ("AP2112K", "power") and r33.loads == ["led", "mcu"]
    r5 = next(r for r in g.rails if r.name == "+5V")
    assert r5.source_part is None and r5.voltage == 5


def test_proposed_generate_saves_keeps_previous_and_skips_unchanged(tmp_path, bom, monkeypatch):
    calls = _stub(monkeypatch, [SKETCH])
    out = dg.generate_diagram(tmp_path, None, "fake", note="first draft", skip_if_unchanged=True)
    assert not out["unchanged"] and out["purpose"].startswith("Proposed:")
    assert load_diagram(tmp_path)["mode"] == "proposed" and load_diagram(tmp_path)["note"] == "first draft"
    # unchanged inputs (a price edit isn't a change): no second call
    row = bom.list()[0]
    bom.update(row.id, unit_price=0.4)
    assert dg.generate_diagram(tmp_path, None, "fake", skip_if_unchanged=True)["unchanged"]
    assert len(calls) == 1
    # an explicit redraw hands the earlier block ids back and keeps the old one for undo
    dg.generate_diagram(tmp_path, None, "fake", note="again")
    assert len(calls) == 2 and '"id": "power"' in calls[1] and has_previous(tmp_path)
    assert revert_diagram(tmp_path) and load_diagram(tmp_path)["note"] == "first draft"


def test_nothing_to_diagram(tmp_path):
    with pytest.raises(dg.NothingToDiagram):
        dg.generate_diagram(tmp_path, None, "fake")


def test_old_mermaid_save_reads_as_no_diagram(tmp_path):
    p = tmp_path / ".pcb_assistant" / "diagram.json"
    p.parent.mkdir(parents=True)
    p.write_text(json.dumps({"purpose": "p", "mermaid": "graph TD\n A-->B"}), encoding="utf-8")
    assert load_diagram(tmp_path)["graph"] is None
    cur = dg.current_diagram(tmp_path, None)
    assert cur["graph"] is None and cur["mode"] == "proposed"


def _write_understanding(tmp_path, design, blocks, fresh=True):
    u = Understanding(version=2, netlist_hash=netlist_hash(design) if fresh else "old", summary="CAN node.",
                      blocks=blocks)
    p = tmp_path / ".pcb_assistant" / "circuit_understanding.json"
    p.parent.mkdir(parents=True, exist_ok=True)
    p.write_text(u.model_dump_json(), encoding="utf-8")


def test_as_wired_is_live_and_free(tmp_path, design, monkeypatch):
    monkeypatch.setattr("pcb_assistant.providers.ask", lambda *a, **k: pytest.fail("no LLM call"))
    cur = dg.current_diagram(tmp_path, design)
    assert cur["needs_blocks"] and cur["graph"] is None  # never grouped: the tab asks for blocks

    _write_understanding(tmp_path, design, [Block(name="buck", kind="power", refs=["U1", "L1"])], fresh=False)
    cur = dg.current_diagram(tmp_path, design)
    g = cur["graph"]
    assert cur["mode"] == "as_wired" and g.stale and not cur["needs_blocks"]
    assert [b.id for b in g.blocks][:1] == ["buck"] and g.ungrouped > 0  # the rest wait in Ungrouped
    assert "**Power path**" in cur["purpose"]


def test_as_wired_generate_regroups_and_snapshots_for_chat(tmp_path, design, monkeypatch):
    reply = {"summary": "A CAN node.", "blocks": [
        {"name": "buck", "kind": "power", "refs": ["U1", "L1"]},
        {"name": "can", "kind": "comms", "refs": ["U3"]}], "parts": {}, "nets": {}}
    calls = []
    monkeypatch.setattr("pcb_assistant.providers.ask", lambda *a, **k: calls.append(1) or json.dumps(reply))
    out = dg.generate_diagram(tmp_path, design, "fake", note="regrouped")
    assert len(calls) == 1 and out["graph"].mode == "as_wired"
    dg.generate_diagram(tmp_path, design, "fake")  # grouping current: no call
    assert len(calls) == 1
    dg.generate_diagram(tmp_path, design, "fake", force=True)  # "Update blocks"
    assert len(calls) == 2

    from pcb_assistant.agent.stream import diagram_frame

    frame = diagram_frame(tmp_path)
    assert frame["type"] == "diagram" and frame["graph"]["mode"] == "as_wired"
    assert not has_previous(tmp_path)  # undo is only for proposed sketches
