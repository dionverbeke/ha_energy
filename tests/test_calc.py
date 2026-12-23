"""Tests for the pure power-flow maths."""

import importlib.util
import sys
from pathlib import Path

import pytest

_spec = importlib.util.spec_from_file_location(
    "calc", Path(__file__).parents[1] / "custom_components/home_energy_monitor/calc.py"
)
calc = importlib.util.module_from_spec(_spec)
sys.modules["calc"] = calc
_spec.loader.exec_module(calc)
S, compute = calc.PowerSnapshot, calc.compute_flows


def balanced(f, s):
    """Grid & battery measured must equal the sum of their flows."""
    assert f.grid_to_home + f.grid_to_battery - f.solar_to_grid - f.battery_to_grid == pytest.approx(s.grid)
    assert f.battery_to_home + f.battery_to_grid - f.solar_to_battery - f.grid_to_battery == pytest.approx(s.battery)
    assert f.solar_to_home + f.solar_to_battery + f.solar_to_grid == pytest.approx(s.solar)
    assert f.solar_to_home + f.battery_to_home + f.grid_to_home == pytest.approx(f.house)
    assert f.heat_pump + f.ev + f.other == pytest.approx(f.house)


def test_night_grid_only():
    s = S(grid=2500, heat_pump=1800)
    f = compute(s)
    assert f.house == 2500 and f.grid_to_home == 2500 and f.other == 700
    assert f.grid_share == 1.0
    balanced(f, s)


def test_sunny_export_and_charge():
    # 6 kW solar, house 1.5 kW, battery charging 2 kW, export 2.5 kW
    s = S(grid=-2500, solar=6000, battery=-2000)
    f = compute(s)
    assert f.house == 1500
    assert f.solar_to_home == 1500 and f.solar_to_battery == 2000 and f.solar_to_grid == 2500
    assert f.grid_share == 0
    balanced(f, s)


def test_battery_covers_evening_with_ev_from_grid():
    # battery 3 kW discharge, car 7.4 kW, grid makes up the rest
    s = S(grid=5000, battery=3000, ev=7400, heat_pump=400)
    f = compute(s)
    assert f.house == 8000
    assert f.battery_to_home == 3000 and f.grid_to_home == 5000
    assert f.ev == 7400 and f.heat_pump == 400 and f.other == 200
    assert f.grid_share == pytest.approx(0.625)
    balanced(f, s)


def test_grid_charges_battery_at_cheap_hour():
    s = S(grid=4000, battery=-3500)
    f = compute(s)
    assert f.house == 500 and f.grid_to_battery == 3500 and f.grid_to_home == 500
    balanced(f, s)


def test_battery_exports():
    s = S(grid=-2000, battery=2600)
    f = compute(s)
    assert f.house == 600 and f.battery_to_home == 600 and f.battery_to_grid == 2000
    balanced(f, s)


def test_submeters_clamped_to_house():
    f = compute(S(grid=1000, heat_pump=1200, ev=500))
    assert f.heat_pump == 1000 and f.ev == 0 and f.other == 0


@pytest.mark.parametrize("missing", ["grid", "solar", "battery"])
def test_missing_source_makes_house_unknown(missing):
    values = {"grid": 3000, "solar": 500, "battery": -1000, "heat_pump": 800, "ev": 0}
    f = compute(S(**{**values, missing: None}))
    assert f.house is None and f.other is None and f.grid_to_home is None
    assert f.grid_share is None
    # What is measured directly stays known
    assert f.heat_pump == 800 and f.ev == 0
    assert f.grid_import == (None if missing == "grid" else 3000)
    assert f.solar == (None if missing == "solar" else 500)
    assert f.battery_charge == (None if missing == "battery" else 1000)
    assert f.as_dict()["house"] is None


def test_missing_car_is_not_counted_as_other():
    f = compute(S(grid=8000, heat_pump=400, ev=None))
    assert f.house == 8000 and f.grid_to_home == 8000 and f.heat_pump == 400
    assert f.ev is None and f.other is None


def test_missing_heat_pump_is_not_counted_as_other():
    f = compute(S(grid=3000, heat_pump=None, ev=1000))
    assert f.house == 3000 and f.ev == 1000
    assert f.heat_pump is None and f.other is None


@pytest.mark.parametrize(
    ("inverter", "battery", "expected"),
    [
        (3000, 0, (3000, 0)),  # only sun
        (1000, -2000, (3000, -2000)),  # sun charges the battery
        (2500, 1500, (1000, 1500)),  # sun and battery together
        (582.4, 632, (0, 582.4)),  # night: 49.6 W is lost in the inverter
        (-3700, -3500, (0, -3700)),  # charging from the grid
        (-15, 0, (0, 0)),  # standby use is not charging
    ],
)
def test_hybrid_inverter(inverter, battery, expected):
    assert calc.split_inverter(inverter, battery) == pytest.approx(expected)


def test_hybrid_inverter_losses_are_not_house_use():
    solar, battery = calc.split_inverter(582.4, 632)
    f = compute(S(grid=3059, solar=solar, battery=battery))
    assert f.house == pytest.approx(3059 + 582.4)


def test_split_other():
    assert calc.split_other(500, {"a": 100, "b": -5}) == {"a": 100, "b": 0}
    assert calc.split_other(300, {"a": 400, "b": 200}) == pytest.approx({"a": 200, "b": 100})
    assert calc.split_other(0, {"a": 50}) == {"a": 0}
    assert calc.split_other(100, {}) == {}


def test_units():
    assert calc.to_watts(2.5, "kW") == 2500
    assert calc.to_watts(300, "W") == 300
    assert calc.to_eur_per_kwh(120, "€/MWh") == pytest.approx(0.12)
    assert calc.to_eur_per_kwh(25, "c€/kWh") == pytest.approx(0.25)
    assert calc.to_eur_per_kwh(0.31, "EUR/kWh") == pytest.approx(0.31)
    assert calc.to_eur_per_kwh(-0.02, "€/kWh") == pytest.approx(-0.02)
