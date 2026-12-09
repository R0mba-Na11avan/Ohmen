"""Rail detection in the circuit map: negative rails, odd rail names, and nets that
are supplies by their pins rather than their name. No API."""
import pytest

from pcb_assistant.analysis import circuit as cm
from pcb_assistant.ir.models import Component, Design, Net, Node


def _design(nets: dict[str, list[tuple[str, str, str | None, str | None]]], parts: dict[str, str]) -> Design:
    return Design(
        components=[Component(ref=r, value=v) for r, v in parts.items()],
        nets=[
            Net(name=name, nodes=[Node(ref=r, pin=p, pinfunction=f, pintype=t) for r, p, f, t in nodes])
            for name, nodes in nets.items()
        ],
    )


@pytest.fixture
def board():
    """A ±12 V converter, a switched input and an MCU fed through a 0 Ω link."""
    return _design(
        {
            "-12V": [("U2", "8", "-VOUT_8", "output"), ("U4", "4", "V-_4", "power_in"), ("C9", "1", None, "passive")],
            "+12V": [("U2", "6", "+VOUT_6", "output"), ("U4", "8", "V+_8", "power_in")],
            "+12C": [("SW2", "2", "B_2", "passive"), ("U2", "1", "+VIN_1", "power_in")],
            "+3.3V": [("U16", "5", "VOUT_5", "power_out"), ("R31", "2", None, "passive"), ("U6", "1", "VCC_1", "power_in")],
            "Net-(R31-Pad1)": [("R31", "1", None, "passive"), ("U1", "1", "3V3_1", "power_in"), ("U1", "2", "3V3_2", "power_in")],
            "SIG": [("U1", "5", "GPIO5_5", "bidirectional"), ("U6", "3", "SDATA_3", "input")],
            "Net-(R7-Pad1)": [("R7", "1", None, "passive"), ("U6", "4", "FSYNC_4", "input")],
            "GND": [("U2", "2", "GND_2", "power_in"), ("U4", "3", "GND_3", "power_in")],
        },
        {"U2": "TMR 6-1222", "U4": "OPA2810", "C9": "100n", "SW2": "ON_OFF", "U16": "AP2112K-3.3",
         "R31": "0R", "U6": "AD9833", "U1": "ESP32-S3", "R7": "10k"},
    )


def test_negative_rail_is_power_with_negative_voltage(board):
    cmap = cm.build_circuit_map(board)
    assert cmap.nets["-12V"].net_class == "power"
    assert cmap.nets["-12V"].voltage == -12
    assert cmap.nets["+12V"].voltage == 12


def test_rail_name_without_a_v_still_reads_its_voltage(board):
    cmap = cm.build_circuit_map(board)
    assert cmap.nets["+12C"].net_class == "power"
    assert cmap.nets["+12C"].voltage == 12


def test_net_feeding_only_supply_pins_is_power(board):
    cmap = cm.build_circuit_map(board)
    assert cmap.nets["Net-(R31-Pad1)"].net_class == "power"


def test_signals_stay_signals(board):
    cmap = cm.build_circuit_map(board)
    assert cmap.nets["SIG"].net_class == "signal"
    # an input pin behind a resistor is not a supply
    assert cmap.nets["Net-(R7-Pad1)"].net_class == "signal"
    assert cmap.nets["GND"].net_class == "ground"


def test_a_dac_output_named_vout_is_a_signal():
    d = _design(
        {"DAC_OUT": [("U3", "8", "VOUTA_8", "output"), ("U4", "3", "IN+_3", "input")],
         "VREG": [("U1", "5", "VOUT_5", "output"), ("U4", "8", "V+_8", "power_in")]},
        {"U3": "MCP4822", "U4": "OPA2810", "U1": "LDO"},
    )
    cmap = cm.build_circuit_map(d)
    assert cmap.nets["DAC_OUT"].net_class == "signal"
    assert cmap.nets["VREG"].net_class == "power"


@pytest.mark.parametrize("name,v", [("-5V", -5), ("-3V3", -3.3), ("+5V", 5), ("+12C", 12), ("+24VA", 24), ("VBAT", None)])
def test_rail_voltage_from_name(name, v):
    assert cm.rail_voltage_from_name(name) == (pytest.approx(v) if v is not None else None)
