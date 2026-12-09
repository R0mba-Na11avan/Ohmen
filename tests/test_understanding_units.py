"""Board understanding: unit-qualified refs, block kinds and the cache version. No API."""
import json

import pytest

from pcb_assistant.analysis import understanding as und
from pcb_assistant.ir.models import Component, Design, Net, Node


@pytest.fixture
def board():
    """A dual analog switch whose halves serve two channels."""
    return Design(
        components=[Component(ref="SW3", value="TS5A23157"), Component(ref="U6", value="AD9833"),
                    Component(ref="U7", value="AD9833")],
        nets=[
            Net(name="CH1_IN", nodes=[Node(ref="SW3", pin="10", pinfunction="COM1_10", unit="A"),
                                      Node(ref="U6", pin="10", pinfunction="VOUT_10", pintype="output")]),
            Net(name="CH2_IN", nodes=[Node(ref="SW3", pin="6", pinfunction="COM2_6", unit="B"),
                                      Node(ref="U7", pin="10", pinfunction="VOUT_10", pintype="output")]),
            Net(name="+3.3V", nodes=[Node(ref="SW3", pin="8", pinfunction="V+_8", pintype="power_in", unit="C")]),
        ],
    )


def test_part_refs_strip_units_and_dedupe(board):
    assert und.part_refs(["SW3A", "U6", "SW3B", "U6"], board) == ["SW3", "U6"]
    # a ref that is a real part keeps its name even if it ends in a letter
    d = Design(components=[Component(ref="SW3A")])
    assert und.part_refs(["SW3A"], d) == ["SW3A"]


def test_split_unit_ref(board):
    assert und.split_unit_ref("SW3B", board) == ("SW3", "B")
    assert und.split_unit_ref("U6", board) == ("U6", None)
    assert und.split_unit_ref("SW3Z", board) == ("SW3Z", None)  # no such unit: left as is


def test_board_text_lists_units(board, tmp_path):
    from pcb_assistant.analysis import circuit as cm

    text = und._board_text(board, cm.build_circuit_map(board), tmp_path)
    assert "SW3 unit A: COM1" in text and "SW3 unit B: COM2" in text


def _reply(blocks):
    return json.dumps({"summary": "A two-channel generator.", "blocks": blocks, "parts": {}, "nets": {}})


def test_kind_is_validated(board, tmp_path, monkeypatch):
    monkeypatch.setattr("pcb_assistant.providers.ask", lambda *a, **k: _reply([
        {"name": "ch1", "purpose": "", "refs": ["U6", "SW3A"], "kind": "analog"},
        {"name": "ch2", "purpose": "", "refs": ["U7", "SW3B"], "kind": "banana"},
    ]))
    u = und.understand(tmp_path, board, "x:y")
    assert [b.kind for b in u.blocks] == ["analog", None]
    assert u.blocks[0].refs == ["U6", "SW3A"]


def test_old_cache_version_is_redone(board, tmp_path, monkeypatch):
    calls = []
    monkeypatch.setattr("pcb_assistant.providers.ask",
                        lambda *a, **k: calls.append(1) or _reply([{"name": "all", "refs": ["U6"]}]))
    u = und.understand(tmp_path, board, "x:y")
    # simulate a cache written by the previous prompt
    stale = u.model_copy(update={"version": u.version - 1})
    (tmp_path / und._REL).write_text(stale.model_dump_json(), encoding="utf-8")
    assert und.load(tmp_path, board) is None
    und.understand(tmp_path, board, "x:y")
    assert len(calls) == 2


def test_review_split_uses_whole_parts(board, tmp_path, monkeypatch):
    monkeypatch.setattr("pcb_assistant.providers.ask", lambda *a, **k: _reply([
        {"name": "ch1", "purpose": "channel 1", "refs": ["U6", "SW3A"]},
    ]))
    from pcb_assistant.reasoning.review_team import blocks_from_understanding

    blocks = blocks_from_understanding(board, "x:y", tmp_path)
    assert blocks and "Parts: U6, SW3" in blocks[0][1] and "SW3A" not in blocks[0][1]
