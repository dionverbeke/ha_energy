"""Constants for Home Energy Monitor."""

from __future__ import annotations

DOMAIN = "home_energy_monitor"
VERSION = "1.8.0"

CARDS = ("home-energy-card.js", "home-price-card.js", "home-daylight-card.js")  # in the folder "frontend"

STORAGE_VERSION = 1

# Config keys
CONF_GRID = "grid_power"
CONF_GRID_EXPORT = "grid_export_power"
CONF_GRID_INVERT = "grid_invert"
CONF_SOLAR = "solar_power"
CONF_SOLAR_HAS_BATTERY = "solar_includes_battery"
CONF_BATTERY = "battery_power"
CONF_BATTERY_INVERT = "battery_invert"
CONF_BATTERY_SOC = "battery_soc"
CONF_HEAT_PUMP = "heat_pump_power"
CONF_EV = "ev_power"
CONF_EXTRA = "extra_power"  # list of sensors shown as a breakdown of "other"
CONF_PRICE_IMPORT = "price_import"
CONF_PRICE_EXPORT = "price_export"

# How often entity states are pushed to Home Assistant
FAST_INTERVAL_S = 10  # live power values
SLOW_INTERVAL_S = 60  # energy / cost totals

# Gaps longer than this (e.g. after a restart) are not integrated,
# so a long outage doesn't get filled with a stale power value.
MAX_GAP_S = 300

# A source that drops out keeps its last value this long; after that its power
# is unknown (not 0 W) and nothing that depends on it is counted.
HOLD_S = 60

# Quarter-hour figures for the card's day and cost charts are kept this long
SLOT_DAYS = 35
