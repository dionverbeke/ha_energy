"""Pure power-flow maths (no Home Assistant imports, so it is easy to test).

Sign conventions used throughout:
  grid    > 0  importing from the grid,   < 0 exporting
  battery > 0  battery discharging,       < 0 charging
  solar, heat_pump, ev are always >= 0
All values in watts. None means "not known right now" (source unavailable), which
is different from 0 W: everything that depends on it becomes None as well.
"""

from __future__ import annotations

from dataclasses import asdict, dataclass


@dataclass
class PowerSnapshot:
    grid: float | None = 0.0
    solar: float | None = 0.0
    battery: float | None = 0.0
    heat_pump: float | None = 0.0
    ev: float | None = 0.0


@dataclass
class Flows:
    house: float | None = None
    heat_pump: float | None = None
    ev: float | None = None
    other: float | None = None
    solar: float | None = None
    grid_import: float | None = None
    grid_export: float | None = None
    battery_charge: float | None = None
    battery_discharge: float | None = None
    solar_to_home: float | None = None
    solar_to_battery: float | None = None
    solar_to_grid: float | None = None
    grid_to_home: float | None = None
    grid_to_battery: float | None = None
    battery_to_home: float | None = None
    battery_to_grid: float | None = None

    @property
    def grid_share(self) -> float | None:
        """Fraction of the current house consumption supplied by the grid."""
        if self.house is None or self.grid_to_home is None:
            return None
        if self.house <= 0:
            return 0.0
        return min(self.grid_to_home / self.house, 1.0)

    def as_dict(self) -> dict[str, float | None]:
        return {k: None if v is None else round(v, 1) for k, v in asdict(self).items()}


def _positive(value: float | None) -> float | None:
    return None if value is None else max(value, 0.0)


def _negative(value: float | None) -> float | None:
    return None if value is None else max(-value, 0.0)


def compute_flows(s: PowerSnapshot) -> Flows:
    """Split the measured powers into flows between grid, solar, battery and home.

    Priority used when allocating: solar feeds the house first, then the
    battery, and only the remainder is exported. The battery feeds the house
    before it feeds the grid. Whatever the house still needs comes from the grid.

    Without grid, solar or battery the house power is unknown, so only the
    values that are measured directly are returned. Without heat pump or car,
    only that device and "other" are unknown.
    """
    if s.grid is None or s.solar is None or s.battery is None:
        return Flows(
            heat_pump=_positive(s.heat_pump),
            ev=_positive(s.ev),
            solar=_positive(s.solar),
            grid_import=_positive(s.grid),
            grid_export=_negative(s.grid),
            battery_charge=_negative(s.battery),
            battery_discharge=_positive(s.battery),
        )

    solar = max(s.solar, 0.0)
    grid_import = max(s.grid, 0.0)
    grid_export = max(-s.grid, 0.0)
    bat_dis = max(s.battery, 0.0)
    bat_chg = max(-s.battery, 0.0)

    # Energy balance: everything going in minus everything going out.
    house = max(solar + s.grid + s.battery, 0.0)

    solar_to_home = min(solar, house)
    solar_left = solar - solar_to_home

    solar_to_battery = min(solar_left, bat_chg)
    solar_left -= solar_to_battery
    grid_to_battery = max(bat_chg - solar_to_battery, 0.0)

    battery_to_home = min(bat_dis, max(house - solar_to_home, 0.0))
    battery_to_grid = max(bat_dis - battery_to_home, 0.0)

    solar_to_grid = max(solar_left, 0.0)
    grid_to_home = max(house - solar_to_home - battery_to_home, 0.0)

    # Sub-meters can never exceed the total (sensor timing noise).
    heat_pump = None if s.heat_pump is None else min(max(s.heat_pump, 0.0), house)
    ev = None if s.ev is None else min(max(s.ev, 0.0), max(house - (heat_pump or 0.0), 0.0))
    other = (
        None if heat_pump is None or ev is None else max(house - heat_pump - ev, 0.0)
    )

    return Flows(
        house=house,
        heat_pump=heat_pump,
        ev=ev,
        other=other,
        solar=solar,
        grid_import=grid_import,
        grid_export=grid_export,
        battery_charge=bat_chg,
        battery_discharge=bat_dis,
        solar_to_home=solar_to_home,
        solar_to_battery=solar_to_battery,
        solar_to_grid=solar_to_grid,
        grid_to_home=grid_to_home,
        grid_to_battery=grid_to_battery,
        battery_to_home=battery_to_home,
        battery_to_grid=battery_to_grid,
    )


def split_inverter(inverter: float, battery: float) -> tuple[float, float]:
    """Solar and battery power behind a hybrid inverter that reports one AC total.

    inverter > 0 is delivered to the house, < 0 is taken from it (charging from
    the grid). solar + battery always equals what the inverter delivers, so
    conversion losses are not counted as use by the house.
    """
    solar = inverter - battery
    if solar >= 0:
        return solar, battery
    # No sun: the difference is conversion loss, so use the AC side of the battery.
    # An idle inverter's own standby use is not battery charging.
    return 0.0, inverter if battery < 0 else max(inverter, 0.0)


def split_other(other: float, extras: dict[str, float]) -> dict[str, float]:
    """Fit individually measured devices inside the "other" power.

    Scaled down together when they add up to more than "other" (timing noise).
    """
    clean = {k: max(v, 0.0) for k, v in extras.items()}
    total = sum(clean.values())
    if total <= other or total <= 0:
        return clean
    factor = max(other, 0.0) / total
    return {k: v * factor for k, v in clean.items()}


def to_watts(value: float, unit: str | None) -> float:
    """Normalise a power reading to W."""
    factor = {"kW": 1000.0, "MW": 1_000_000.0, "mW": 0.001}.get((unit or "W").strip(), 1.0)
    return value * factor


def to_eur_per_kwh(value: float, unit: str | None) -> float:
    """Normalise a price to <currency>/kWh. Handles /MWh, /Wh and cent prices."""
    u = (unit or "").replace(" ", "")
    if "MWh" in u:
        value /= 1000.0
    elif "/Wh" in u:
        value *= 1000.0
    lower = u.lower()
    if lower.startswith(("ct", "c€", "cent", "c/")):
        value /= 100.0
    return value
