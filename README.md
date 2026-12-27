# Home Energy Monitor for Home Assistant

Follow where your electricity goes: grid, solar panels, home battery, heat pump and car charger — live, per day, and in euros with a dynamic tariff. Includes a live energy-flow dashboard card and tracks the Flemish **capacity tariff** (monthly quarter-hour peak).

## What you get

**A dashboard card** (`custom:home-energy-card`), in Dutch and English:
- **Power streams** from solar, battery and grid through your home to the heat pump, car, separate devices and "other". The wider the stream, the more power.
- **The day**: what powered your home per quarter hour, with a slider and the previous days (up to 35).
- **Cost**: what each quarter hour cost or earned, coloured by price, plus today's total and the cost per hour right now.
- **Devices**: energy and cost per device today.
- The expected quarter-hour peak, and tiles for self-sufficiency, self-consumption, net cost, heat pump, car and this month's peak.

**Sensors** (device "Home Energy"):

| Group | Sensors |
|---|---|
| Live | House power (with all flows as attributes), other consumers power |
| Capacity tariff | Current quarter-hour peak, monthly peak (with the quarter it happened in) |
| Lifetime kWh | House, heat pump, car, other, solar, grid import/export, battery in/out, solar used directly, battery used by home, grid used by home |
| Today | House, heat pump, car, solar, import, export kWh; self-sufficiency %; self-consumption % |
| Costs | Import cost, export revenue, heat pump cost, car charging cost (lifetime); net cost, heat pump, car, other (today) |

Heat-pump and car costs only count the part of their power that came **from the grid** at that moment, at the price of that moment. Power from your panels or battery is free in this calculation, so you see what each device really costs you.

## Install

**With HACS (recommended)**
1. Put this folder in a GitHub repository (or use HACS → ⋮ → Custom repositories with your repo URL, type *Integration*).
2. Install **Home Energy Monitor** in HACS and restart Home Assistant.

**Manually**
1. Copy `custom_components/home_energy_monitor` into your Home Assistant `config/custom_components/` folder (e.g. with the File editor or Samba add-on).
2. Restart Home Assistant.

## Set up

1. **Settings → Devices & services → Add integration → Home Energy Monitor.**
2. Choose your sensors. Only the grid sensor is required.

| Field | What to pick | Typical source |
|---|---|---|
| Grid power | Net power, positive when importing | P1 / DSMR reader (HomeWizard, Slimmelezer) |
| Grid export power | Only if import and export are separate sensors | P1 reader |
| Solar power | PV production | Inverter integration (SMA, Fronius, SolarEdge, Huawei…) |
| Solar sensor includes the battery | Turn on if the solar sensor is the total AC output of a hybrid inverter with the battery behind it | SolarEdge with a DC battery |
| Battery power | Positive = discharging | Battery/hybrid inverter |
| Battery state of charge | % | Battery |
| Heat pump power | Heat pump consumption | Heat pump integration or a smart plug / sub-meter |
| Car charger power | Charger consumption | Charger integration (Wallbox, Easee, Alfen, Zaptec…) |
| Other devices | One or more power sensors to show separately within "Other" | Smart plugs, sub-meters |
| Electricity price | Current all-in price per kWh | Dynamic tariff sensor (Nord Pool, ENTSO-e, your supplier) |
| Feed-in price | Current price per exported kWh | Same, or a template sensor |

Units are converted automatically (W/kW, €/kWh, c€/kWh, €/MWh). If a sign is the wrong way round, toggle **Invert grid sign** / **Invert battery sign**. Change sensors any time via **Configure** on the integration.

> **Price sensor tip:** day-ahead sensors usually show the *market* price only. For realistic costs, make a template sensor with your all-in price. Example (adjust to your contract):
> ```yaml
> template:
>   - sensor:
>       - name: "Electricity price all-in"
>         unit_of_measurement: "€/kWh"
>         state: "{{ (states('sensor.nordpool_kwh_be_eur') | float(0) * 1.1 + 0.15) | round(4) }}"
> ```

> **Only showing power sensors without a device class?** The picker lists sensors with device class *power*. If yours is missing, give it `device_class: power` via **Customize** or a template sensor.

## Add the card

The card is bundled with the integration and loaded automatically (refresh the browser once after installing). Edit a dashboard → **Add card** → search **Home Energy Card**, or in YAML:

```yaml
type: custom:home-energy-card
title: Energy                      # everything below is optional
metrics:                           # any sensors you want as extra tiles
  - sensor.outdoor_temperature
hide:                              # status, flow, quarter, today, cost, devices, measured, ages,
  - self_consumption               # self_sufficiency, self_consumption, net_cost, heat_pump, ev, peak
names:
  ev: Tesla
  sensor.smart_plug_1_power: Washing machine   # a separate device, by its sensor
icons:
  ev: mdi:car-electric
```

All of these can also be set in the visual editor.

## Add the price card

The second bundled card shows the price of every known quarter-hour (buying and export) and finds the cheapest moment to run an appliance. Search **Home Price Card**, or in YAML:

```yaml
type: custom:home-price-card
title: Prices                      # everything below is optional
buy: sensor.my_price               # default: the price sensors chosen in the integration
sell: sensor.my_export_price
devices:                           # default: washer, dryer, dishwasher and car
  - name: Washing machine
    minutes: 150                   # rounded up to a quarter-hour
    kwh: 0.8
```

It needs price sensors with a list of prices in an attribute `data`, each with `start_time`, `end_time` and `price_per_kwh`, such as those of the EPEX Spot and Ecopower dynamic prices integrations. Only known prices are used: those of tomorrow usually arrive between 14:00 and 17:00. The costs assume that all power comes from the grid.

## Add the daylight card

The third bundled card shows sunrise, sunset and twilight for every day of the year at your home. Drag the slider or play the whole year to see the days get longer and shorter. Search **Home Daylight Card**, or in YAML:

```yaml
type: custom:home-daylight-card
title: Day length                  # optional
```

It uses the location and time zone set in Home Assistant and calculates everything itself, to within about a minute. No sensors or internet connection are needed.

## Use with the built-in Energy dashboard

The lifetime kWh sensors work in **Settings → Dashboards → Energy**: add *Heat pump energy*, *Car charger energy* and *Other consumers energy* as **individual devices**. If your inverter or meter doesn't provide kWh counters, you can also use *Solar energy*, *Grid import/export energy* and *Battery charged/discharged energy* there.

## How it calculates

- House consumption = solar + grid + battery (grid positive = import, battery positive = discharge).
- With **Solar sensor includes the battery** on, solar = inverter output − battery. Without sun, the battery counts for what the inverter delivers, so conversion losses are not counted as use by the house.
- The day and cost charts use quarter-hour figures that the integration records itself, so they start when you install version 1.5.0 (costs: when you choose a price sensor).
- Solar goes to the house first, then the battery, the rest is exported. The battery feeds the house before the grid. The grid supplies whatever is still missing.
- Energy is integrated from power every time a source sensor changes (and at least every 10 s). Gaps longer than 5 minutes (e.g. while Home Assistant is restarting) are skipped rather than guessed.
- A sensor that becomes unavailable keeps its last value for 60 seconds. After that it is unknown, not 0 W: without grid, solar or battery the house and "other" are unknown, without heat pump or car only that device and "other" are. Unknown power is not added to the totals. An unavailable solar sensor does count as 0 W while the sun is below the horizon, because many inverters switch off at night.
- While a price sensor has no value, no cost is added. The card then shows how many kWh have no price, instead of a total that is too low.
- Capacity tariff: grid import is averaged per quarter hour (:00, :15, :30, :45); the highest quarter of the month is the monthly peak. Fluvius bills a minimum of 2.5 kW.
- Totals survive restarts. Live sensors update every 10 s and totals every 60 s, to keep the database small.

## Files

```
custom_components/home_energy_monitor/
  __init__.py        setup, serves the cards
  config_flow.py     sensor picker (setup + Configure)
  engine.py          reading sensors, integrating energy & cost, persistence
  calc.py            power-flow maths (no HA dependencies)
  sensor.py          the sensors
  frontend/          home-energy-card.js, home-price-card.js, home-daylight-card.js
  translations/      en, nl
tests/test_calc.py   unit tests for the flow maths (pytest)
```
