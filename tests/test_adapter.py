"""KiCad netlist adapter: reproduces the spike IR as typed models."""
from pcb_assistant.ir.models import Design


def test_counts_match_spike(design: Design):
    assert len(design.components) == 48
    assert len(design.nets) == 55


def test_meta_records_provenance(design: Design):
    assert design.meta.get("source") == "kicad_netlist"
    assert "netlist.xml" in design.meta.get("source_file", "")


def test_fields_captured(design: Design):
    # Every component's Datasheet field (when present) is pulled up.
    u1 = design.component("U1")
    assert u1 is not None
    assert u1.value and "51625" in u1.value


def test_canh_canl_resolve(design: Design):
    names = " ".join(n.name.upper() for n in design.nets)
    assert "CANH" in names and "CANL" in names


_MULTI_UNIT = """<?xml version="1.0" encoding="utf-8"?>
<export version="E">
  <components>
    <comp ref="SW3"><value>TS5A23157</value>
      <units>
        <unit name="A"><pins><pin num="10"/><pin num="1"/></pins></unit>
        <unit name="B"><pins><pin num="6"/><pin num="5"/></pins></unit>
        <unit name="C"><pins><pin num="8"/><pin num="3"/></pins></unit>
      </units>
    </comp>
    <comp ref="U6"><value>AD9833</value>
      <units><unit name="A"><pins><pin num="3"/></pins></unit></units>
    </comp>
  </components>
  <nets>
    <net code="1" name="CH1"><node ref="SW3" pin="10" pinfunction="COM1"/><node ref="U6" pin="3"/></net>
    <net code="2" name="CH2"><node ref="SW3" pin="6" pinfunction="COM2"/></net>
    <net code="3" name="+3.3V"><node ref="SW3" pin="8" pintype="power_in"/></net>
  </nets>
</export>
"""


def test_multi_unit_pins_carry_their_unit(tmp_path):
    from pcb_assistant.adapters.kicad_netlist import design_from_xml

    p = tmp_path / "n.xml"
    p.write_text(_MULTI_UNIT, encoding="utf-8")
    d = design_from_xml(p)
    unit = {(n.ref, n.pin): n.unit for net in d.nets for n in net.nodes}
    assert unit[("SW3", "10")] == "A" and unit[("SW3", "6")] == "B" and unit[("SW3", "8")] == "C"
    # a single-unit part has no unit to tell apart
    assert unit[("U6", "3")] is None
