"""Engine: reads the source sensors, integrates energy and cost, persists totals."""

from __future__ import annotations

from collections.abc import Callable
from datetime import datetime, timedelta
import logging
import math
from typing import Any

from homeassistant.const import (
    ATTR_UNIT_OF_MEASUREMENT,
    STATE_UNAVAILABLE,
    STATE_UNKNOWN,
)
from homeassistant.core import Event, HomeAssistant, callback
from homeassistant.helpers.event import (
    async_track_state_change_event,
    async_track_time_interval,
)
from homeassistant.helpers.storage import Store
from homeassistant.util import dt as dt_util

from .calc import (
    Flows,
    PowerSnapshot,
    compute_flows,
    split_inverter,
    split_other,
    to_eur_per_kwh,
    to_watts,
)
from .const import (
    CONF_BATTERY,
    CONF_BATTERY_INVERT,
    CONF_BATTERY_SOC,
    CONF_EV,
    CONF_EXTRA,
    CONF_GRID,
    CONF_GRID_EXPORT,
    CONF_GRID_INVERT,
    CONF_HEAT_PUMP,
    CONF_PRICE_EXPORT,
    CONF_PRICE_IMPORT,
    CONF_SOLAR,
    CONF_SOLAR_HAS_BATTERY,
    DOMAIN,
    FAST_INTERVAL_S,
    HOLD_S,
    MAX_GAP_S,
    SLOT_DAYS,
    SLOW_INTERVAL_S,
    STORAGE_VERSION,
)

_LOGGER = logging.getLogger(__name__)

# Energy counters (kWh) integrated from the flows
ENERGY_KEYS = (
    "house",
    "heat_pump",
    "ev",
    "other",
    "solar",
    "grid_import",
    "grid_export",
    "battery_charge",
    "battery_discharge",
    "solar_to_home",
    "solar_to_battery",
    "solar_to_grid",
    "grid_to_home",
    "grid_to_battery",
    "battery_to_home",
    "battery_to_grid",
)
# Money counters (currency) integrated from flows x price
COST_KEYS = ("import_cost", "export_revenue", "heat_pump_cost", "ev_cost", "other_cost")
# Counters that are also kept per quarter hour, for the card's day and cost charts
SLOT_KEYS = frozenset(
    {
        "house",
        "solar_to_home",
        "battery_to_home",
        "grid_to_home",
        "grid_import",
        "grid_export",
        "import_cost",
        "export_revenue",
        "unpriced_import",  # kWh imported while the price sensor had no value
    }
)


class EnergyEngine:
    """Keeps live flows and accumulated energy/cost for one config entry."""

    def __init__(self, hass: HomeAssistant, entry_id: str, conf: dict[str, Any]) -> None:
        self.hass = hass
        self.conf = conf
        self._store: Store[dict[str, Any]] = Store(
            hass, STORAGE_VERSION, f"{DOMAIN}.{entry_id}"
        )
        # Finished quarter hours; a separate file that is only written every 15 min
        self._slot_store: Store[dict[str, Any]] = Store(
            hass, STORAGE_VERSION, f"{DOMAIN}.{entry_id}.quarters"
        )
        self.slots: list[dict[str, Any]] = []
        self.slot: dict[str, float] = {}  # the running one, starts at quarter_start

        self.totals: dict[str, float] = {}
        self.today: dict[str, float] = {}
        self.today_date: str | None = None
        self.month: str | None = None
        self.month_peak_kw: float = 0.0
        self.month_peak_start: str | None = None
        self.quarter_start: str | None = None
        self.quarter_kwh: float = 0.0

        # Nothing has been read yet, so start as unknown instead of 0 W
        self.snapshot = PowerSnapshot(
            grid=None, solar=None, battery=None, heat_pump=None, ev=None
        )
        # Last valid power per source and when it was seen: entity_id -> (W, time)
        self._last_valid: dict[str, tuple[float, datetime]] = {}
        self.flows: Flows = compute_flows(self.snapshot)
        self.price_import: float | None = None
        self.price_export: float | None = None
        self.battery_soc: float | None = None
        # Individually measured devices inside "other": entity_id -> W
        self.extra_ids: list[str] = list(conf.get(CONF_EXTRA) or [])
        self.extras: dict[str, float] = {}
        # When the grid sensor last reported a valid value
        self.measured_at: datetime | None = None
        # Last report per diagram node / extra device (None = no valid value now)
        self.reported: dict[str, str | None] = {}
        self.extras_reported: dict[str, str | None] = {}

        # entity_ids of our own sensors, keyed by sensor key (handed to the card)
        self.entity_ids: dict[str, str] = {}

        self._last_update: datetime | None = None
        self._unsubs: list[Callable[[], None]] = []
        self._fast_listeners: list[Callable[[], None]] = []
        self._slow_listeners: list[Callable[[], None]] = []

    # ------------------------------------------------------------------ config
    def has(self, key: str) -> bool:
        return bool(self.conf.get(key))

    @property
    def has_battery(self) -> bool:
        return self.has(CONF_BATTERY)

    @property
    def has_solar(self) -> bool:
        return self.has(CONF_SOLAR)

    @property
    def has_prices(self) -> bool:
        return self.has(CONF_PRICE_IMPORT)

    # ------------------------------------------------------------- persistence
    async def async_load(self) -> None:
        data = await self._store.async_load() or {}
        self.totals = {k: float(v) for k, v in data.get("totals", {}).items()}
        self.today = {k: float(v) for k, v in data.get("today", {}).items()}
        self.today_date = data.get("today_date")
        self.month = data.get("month")
        self.month_peak_kw = float(data.get("month_peak_kw", 0.0))
        self.month_peak_start = data.get("month_peak_start")
        self.quarter_start = data.get("quarter_start")
        self.quarter_kwh = float(data.get("quarter_kwh", 0.0))
        self.slot = {k: float(v) for k, v in data.get("slot", {}).items()}
        self.slots = list((await self._slot_store.async_load() or {}).get("slots", []))

    def _slots_to_save(self) -> dict[str, Any]:
        return {"slots": self.slots}

    def _data_to_save(self) -> dict[str, Any]:
        return {
            "totals": self.totals,
            "today": self.today,
            "today_date": self.today_date,
            "month": self.month,
            "month_peak_kw": self.month_peak_kw,
            "month_peak_start": self.month_peak_start,
            "quarter_start": self.quarter_start,
            "quarter_kwh": self.quarter_kwh,
            "slot": self.slot,
        }

    async def async_shutdown(self) -> None:
        for unsub in self._unsubs:
            unsub()
        self._unsubs.clear()
        self._process(dt_util.utcnow())
        await self._store.async_save(self._data_to_save())
        await self._slot_store.async_save(self._slots_to_save())

    # --------------------------------------------------------------- listeners
    @callback
    def async_add_listener(self, fast: bool, cb: Callable[[], None]) -> Callable[[], None]:
        target = self._fast_listeners if fast else self._slow_listeners
        target.append(cb)

        @callback
        def _remove() -> None:
            if cb in target:
                target.remove(cb)

        return _remove

    @callback
    def async_start(self) -> None:
        sources = [
            self.conf[k]
            for k in (
                CONF_GRID,
                CONF_GRID_EXPORT,
                CONF_SOLAR,
                CONF_BATTERY,
                CONF_BATTERY_SOC,
                CONF_HEAT_PUMP,
                CONF_EV,
                CONF_PRICE_IMPORT,
                CONF_PRICE_EXPORT,
            )
            if self.conf.get(k)
        ] + self.extra_ids
        self._unsubs.append(
            async_track_state_change_event(self.hass, sources, self._on_source_change)
        )
        self._unsubs.append(
            async_track_time_interval(
                self.hass, self._on_fast_tick, timedelta(seconds=FAST_INTERVAL_S)
            )
        )
        self._unsubs.append(
            async_track_time_interval(
                self.hass, self._on_slow_tick, timedelta(seconds=SLOW_INTERVAL_S)
            )
        )
        self._process(dt_util.utcnow())
        self._notify(self._fast_listeners)
        self._notify(self._slow_listeners)

    @callback
    def _on_source_change(self, _event: Event) -> None:
        self._process(dt_util.utcnow())

    @callback
    def _on_fast_tick(self, now: datetime) -> None:
        self._process(now)
        self._notify(self._fast_listeners)

    @callback
    def _on_slow_tick(self, now: datetime) -> None:
        self._process(now)
        self._notify(self._slow_listeners)
        self._store.async_delay_save(self._data_to_save, 30)

    @staticmethod
    def _notify(listeners: list[Callable[[], None]]) -> None:
        for cb in list(listeners):
            cb()

    # ------------------------------------------------------------------- core
    @callback
    def _process(self, now: datetime) -> None:
        """Integrate since the last update, handle period rollovers, re-read sources."""
        local = dt_util.as_local(now)
        if self._last_update is not None:
            dt = (now - self._last_update).total_seconds()
            if 0 < dt <= MAX_GAP_S:
                self._accumulate(dt / 3600.0)
        self._rollover(local)
        self._read_sources(now)
        self.flows = compute_flows(self.snapshot)
        # Devices without a valid value are left out, not counted as 0 W
        measured = {
            e: watts
            for e in self.extra_ids
            if (watts := self._entity_power(e, now)) is not None
        }
        if self.flows.other is None:
            self.extras = {e: max(watts, 0.0) for e, watts in measured.items()}
        else:
            self.extras = split_other(self.flows.other, measured)
        self._last_update = now

    def _add(self, key: str, value: float) -> None:
        self.totals[key] = self.totals.get(key, 0.0) + value
        self.today[key] = self.today.get(key, 0.0) + value
        if key in SLOT_KEYS:
            self.slot[key] = self.slot.get(key, 0.0) + value

    def _accumulate(self, hours: float) -> None:
        """Add energy/cost for the elapsed period using the flows that held during it.

        Unknown flows (None) are skipped, so an unavailable source never ends up
        as use by something else.
        """
        f = self.flows
        share = f.grid_share
        price = self.price_import

        def add_flow(key: str, watts: float | None, factor: float | None = 1.0) -> None:
            if watts is not None and factor is not None:
                self._add(key, watts / 1000.0 * hours * factor)

        for key in ENERGY_KEYS:
            add_flow(key, getattr(f, key))
        for entity_id, watts in self.extras.items():
            add_flow(f"extra:{entity_id}", watts)

        add_flow("import_cost", f.grid_import, price)
        if price is None and self.has_prices:
            add_flow("unpriced_import", f.grid_import)
        add_flow("export_revenue", f.grid_export, self.price_export)
        # Each consumer pays for the share of its power that came from the grid.
        grid_price = None if price is None or share is None else price * share
        add_flow("heat_pump_cost", f.heat_pump, grid_price)
        add_flow("ev_cost", f.ev, grid_price)
        add_flow("other_cost", f.other, grid_price)
        for entity_id, watts in self.extras.items():
            add_flow(f"extra_cost:{entity_id}", watts, grid_price)
        if price is not None:
            self.slot["price_import"] = price
        if self.price_export is not None:
            self.slot["price_export"] = self.price_export

        # Capacity tariff: average import power per quarter hour.
        self.quarter_kwh += (f.grid_import or 0.0) / 1000.0 * hours
        quarter_kw = self.quarter_kwh * 4
        if quarter_kw > self.month_peak_kw:
            self.month_peak_kw = quarter_kw
            self.month_peak_start = self.quarter_start

    def _rollover(self, local: datetime) -> None:
        date = local.date().isoformat()
        if self.today_date != date:
            self.today = {}
            self.today_date = date

        month = local.strftime("%Y-%m")
        if self.month != month:
            self.month = month
            self.month_peak_kw = 0.0
            self.month_peak_start = None

        q = local.replace(minute=local.minute // 15 * 15, second=0, microsecond=0)
        q_iso = q.isoformat()
        if self.quarter_start != q_iso:
            self._close_slot(local)
            self.quarter_start = q_iso
            self.quarter_kwh = 0.0

    def _close_slot(self, local: datetime) -> None:
        """Store the finished quarter hour and drop the ones that are too old."""
        if self.slot and self.quarter_start:
            start = self.quarter_start
            oldest = (local - timedelta(days=SLOT_DAYS)).date().isoformat()
            self.slots = [
                s for s in self.slots if s["start"] != start and s["start"][:10] >= oldest
            ]
            self.slots.append(self._slot_row())
            self._slot_store.async_delay_save(self._slots_to_save, 5)
        self.slot = {}

    def _slot_row(self) -> dict[str, Any]:
        return {"start": self.quarter_start, **{k: round(v, 5) for k, v in self.slot.items()}}

    def day(self, date: str | None = None) -> dict[str, Any]:
        """Quarter hours of one local day (today by default), for the card."""
        rows = list(self.slots)
        if self.slot and self.quarter_start:
            rows.append(self._slot_row())
        date = date or self.today_date
        return {
            "date": date,
            "today": self.today_date,
            "days": sorted({r["start"][:10] for r in rows}),
            "slots": [r for r in rows if r["start"][:10] == date],
        }

    def _read_sources(self, now: datetime) -> None:
        if self._number(CONF_GRID) is not None:
            self.measured_at = self.hass.states.get(self.conf[CONF_GRID]).last_reported
        self.reported = {
            node: self._last_reported(self.conf[key])
            for node, key in (
                ("grid", CONF_GRID),
                ("solar", CONF_SOLAR),
                ("battery", CONF_BATTERY),
                ("heat_pump", CONF_HEAT_PUMP),
                ("ev", CONF_EV),
            )
            if self.has(key)
        }
        self.extras_reported = {e: self._last_reported(e) for e in self.extra_ids}
        grid = self._power(CONF_GRID, now)
        grid_export = self._power(CONF_GRID_EXPORT, now)
        grid = None if grid is None or grid_export is None else grid - grid_export
        if grid is not None and self.conf.get(CONF_GRID_INVERT):
            grid = -grid

        # A hybrid inverter reports solar and battery together as one AC total
        hybrid = (
            self.has_solar and self.has_battery and self.conf.get(CONF_SOLAR_HAS_BATTERY)
        )
        solar = self._power(CONF_SOLAR, now)
        if solar is None and not hybrid:
            # Many inverters go offline at night; without sun it really is 0 W
            sun = self.hass.states.get("sun.sun")
            if sun is not None and sun.state == "below_horizon":
                solar = 0.0

        battery = self._power(CONF_BATTERY, now)
        if battery is not None and self.conf.get(CONF_BATTERY_INVERT):
            battery = -battery
        if hybrid:
            if battery is None:
                solar = None  # the inverter total alone doesn't say how much is solar
            elif solar is not None:
                solar, battery = split_inverter(solar, battery)

        self.snapshot = PowerSnapshot(
            grid=grid,
            solar=solar,
            battery=battery,
            heat_pump=self._power(CONF_HEAT_PUMP, now),
            ev=self._power(CONF_EV, now),
        )
        self.price_import = self._price(CONF_PRICE_IMPORT)
        self.price_export = self._price(CONF_PRICE_EXPORT)
        self.battery_soc = self._number(CONF_BATTERY_SOC)

    def _number(self, key: str) -> float | None:
        entity_id = self.conf.get(key)
        return self._entity_number(entity_id) if entity_id else None

    def _last_reported(self, entity_id: str) -> str | None:
        """When a source last reported, or None while it has no valid value."""
        if self._entity_number(entity_id) is None:
            return None
        return self.hass.states.get(entity_id).last_reported.isoformat()

    def _entity_power(self, entity_id: str, now: datetime) -> float | None:
        """Power in W; the last valid value during a short dropout, then None."""
        value = self._entity_number(entity_id)
        if value is None:
            last = self._last_valid.get(entity_id)
            if last and (now - last[1]).total_seconds() <= HOLD_S:
                return last[0]
            return None
        state = self.hass.states.get(entity_id)
        watts = to_watts(value, state.attributes.get(ATTR_UNIT_OF_MEASUREMENT))
        self._last_valid[entity_id] = (watts, now)
        return watts

    def name_of(self, entity_id: str) -> str:
        """Friendly name of a source sensor (falls back to its entity id)."""
        state = self.hass.states.get(entity_id)
        if state:
            return state.name
        return entity_id.split(".", 1)[-1].replace("_", " ").capitalize()

    def _entity_number(self, entity_id: str) -> float | None:
        state = self.hass.states.get(entity_id)
        if state is None or state.state in (STATE_UNKNOWN, STATE_UNAVAILABLE, ""):
            return None
        try:
            value = float(state.state)
        except ValueError:
            return None
        return value if math.isfinite(value) else None

    def _unit(self, key: str) -> str | None:
        state = self.hass.states.get(self.conf.get(key, ""))
        return state.attributes.get(ATTR_UNIT_OF_MEASUREMENT) if state else None

    def _power(self, key: str, now: datetime) -> float | None:
        """0 W for a source that isn't configured, None for one without a value."""
        entity_id = self.conf.get(key)
        return self._entity_power(entity_id, now) if entity_id else 0.0

    def _price(self, key: str) -> float | None:
        value = self._number(key)
        if value is None:
            return None
        return to_eur_per_kwh(value, self._unit(key))

    # ------------------------------------------------------------ derived values
    def today_value(self, key: str) -> float:
        return self.today.get(key, 0.0)

    def total_value(self, key: str) -> float:
        return self.totals.get(key, 0.0)

    def self_sufficiency_today(self) -> float | None:
        house = self.today_value("house")
        if house <= 0.001:
            return None
        return max(0.0, min(100.0, (house - self.today_value("grid_to_home")) / house * 100))

    def self_consumption_today(self) -> float | None:
        solar = self.today_value("solar")
        if solar <= 0.001:
            return None
        return max(0.0, min(100.0, (solar - self.today_value("solar_to_grid")) / solar * 100))

    def net_cost_today(self) -> float:
        return self.today_value("import_cost") - self.today_value("export_revenue")

    def quarter_kw(self) -> float:
        return self.quarter_kwh * 4

    def projected_quarter_kw(self) -> float | None:
        """Where this quarter hour ends up if the current grid import continues."""
        if self.flows.grid_import is None:
            return None
        start = dt_util.parse_datetime(self.quarter_start) if self.quarter_start else None
        if start is None or self._last_update is None:
            return self.quarter_kw()
        elapsed = (self._last_update - start).total_seconds()
        remaining_h = min(max(900 - elapsed, 0), 900) / 3600
        return (self.quarter_kwh + self.flows.grid_import / 1000.0 * remaining_h) * 4
