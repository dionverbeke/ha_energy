/*
 * Home Energy Card — live energy view for the Home Energy Monitor integration.
 * Served automatically by the integration; add it to a dashboard with:
 *   type: custom:home-energy-card
 * Every option can be set in the visual editor.
 */
const CARD_VERSION = "1.4.2";
const STALE_MS = 5 * 60 * 1000; // warn when the grid sensor has been silent this long
const MIN_BILLED_PEAK_KW = 2.5; // Fluvius bills at least this much

const MAX_CIRCLES = 8; // separate devices drawn in the diagram; more stay in the list

// Positions in a 500-wide viewBox. Consumers sit on the right; with more than
// three they alternate between two columns and the diagram grows taller.
const layout = (consumers) => {
  const n = consumers.length;
  const wide = n > 3;
  // Two columns need 66 per row, so lines fit between a label and the next circle
  const height = Math.max(321, (wide ? 66 : 54) * (n - 1) + 103);
  const mid = (height - 23) / 2; // leaves room for the labels under the lowest circles
  const pos = {
    solar: [50, mid - 109],
    grid: [50, mid],
    battery: [50, mid + 109],
    home: [wide ? 200 : 245, mid],
  };
  consumers.forEach((key, i) => {
    const y = n > 1 ? 40 + (i * (height - 103)) / (n - 1) : mid;
    pos[key] = [wide && i % 2 ? 330 : 445, y];
  });
  return { pos, height, wide };
};

// Line from Home to a consumer in the two-column diagram. It goes up or down
// between Home and the inner column, then crosses that column through the gap
// under the inner device's label, so it never runs behind a circle or text.
const consumerPath = ([hx, hy], [x, y]) => {
  const outer = x > 400;
  const cross = outer && y > 40 ? y + 20 : y; // nothing sits above the top one
  const start = `M${hx} ${hy} C262 ${hy} 262 ${cross} 280 ${cross}`;
  return outer ? `${start} L380 ${cross} C410 ${cross} 415 ${y} ${x} ${y}` : `${start} L${x} ${y}`;
};

// "1P_Licht_Garage Power" -> "Licht Garage"
const shortName = (name) =>
  String(name)
    .replace(/_/g, " ")
    .replace(/^[1-3]P\s+/i, "")
    .replace(/\s+(power|vermogen)$/i, "")
    .trim() || String(name);

const COLOR = {
  solar: "var(--energy-solar-color, #ff9800)",
  grid: "var(--energy-grid-consumption-color, #488fc2)",
  export: "var(--energy-grid-return-color, #8353d1)",
  battery: "#66bb6a", // fixed green: theme battery and grid colors can look identical
  home: "var(--primary-text-color, #212121)",
  heat_pump: "#e57373",
  ev: "#26a69a",
  other: "var(--secondary-text-color, #727272)",
};
const EXTRA_COLORS = ["#ba68c8", "#7986cb", "#ffb74d", "#4fc3f7", "#aed581", "#f06292", "#a1887f"];

// line id -> [from, to, color, requires]
const LINES = {
  solar_to_home: ["solar", "home", COLOR.solar, ["solar"]],
  solar_to_grid: ["solar", "grid", COLOR.export, ["solar"]],
  solar_to_battery: ["solar", "battery", COLOR.solar, ["solar", "battery"]],
  grid_to_home: ["grid", "home", COLOR.grid, []],
  grid_battery: ["grid", "battery", COLOR.grid, ["battery"]],
  battery_to_home: ["battery", "home", COLOR.battery, ["battery"]],
  home_to_heat_pump: ["home", "heat_pump", COLOR.heat_pump, ["heat_pump"]],
  home_to_ev: ["home", "ev", COLOR.ev, ["ev"]],
  home_to_other: ["home", "other", COLOR.other, []],
};

const NODES = {
  solar: { icon: "mdi:solar-power-variant", label: "Solar", requires: ["solar"] },
  grid: { icon: "mdi:transmission-tower", label: "Grid", requires: [] },
  battery: { icon: "mdi:battery-high", label: "Battery", requires: ["battery"] },
  home: { icon: "mdi:home", label: "Home", requires: [], big: true },
  heat_pump: { icon: "mdi:heat-pump", label: "Heat pump", requires: ["heat_pump"] },
  ev: { icon: "mdi:ev-station", label: "Car", requires: ["ev"] },
  other: { icon: "mdi:power-plug", label: "Other", requires: [] },
};

// Parts of the card that can be hidden: config value -> label
const PARTS = {
  status: "Summary line",
  flow: "Flow diagram",
  quarter: "Quarter-hour peak",
  today: "Today's energy",
  devices: "Other devices",
  self_sufficiency: "Self-sufficiency",
  self_consumption: "Self-consumption",
  net_cost: "Net cost today",
  heat_pump: "Heat pump today",
  ev: "Car today",
  peak: "Peak this month",
  measured: "Measurement time",
  ages: "Time since last reading",
};

const NL = {
  Solar: "Zon", Grid: "Net", Battery: "Batterij", Home: "Huis", "Heat pump": "Warmtepomp",
  Car: "Auto", Other: "Overig", import: "afname", export: "injectie",
  charging: "laden", discharging: "ontladen", now: "nu", today: "vandaag",
  "Self-sufficiency": "Zelfvoorziening", "Self-consumption": "Eigen verbruik",
  "Net cost today": "Netto kost vandaag", "Heat pump today": "Warmtepomp vandaag",
  "Car today": "Auto vandaag", "Peak this month": "Piek deze maand",
  "Summary line": "Samenvatting", "Flow diagram": "Stroomschema",
  "Quarter-hour peak": "Kwartierpiek", "Today's energy": "Energie vandaag",
  "Other devices": "Overige toestellen", "Measurement time": "Tijdstip meting",
  Importing: "Afname van", Exporting: "Injectie van",
  "Running on your own power": "Je draait op eigen stroom",
  "uses the most": "verbruikt het meest",
  "This quarter-hour": "Dit kwartier", "heading for": "verwacht", "min left": "min resterend",
  "New monthly peak expected": "Nieuwe maandpiek verwacht",
  "Monthly peak": "Maandpiek",
  "Used today": "Verbruikt vandaag", "Came from": "Kwam van", "Went to": "Ging naar",
  Measured: "Gemeten", "No new grid reading since": "Geen nieuwe netmeting sinds",
  "Not measured separately": "Niet apart gemeten",
  "Time since last reading": "Tijd sinds laatste meting", ago: "geleden", "no data": "geen data",
  Title: "Titel", "Extra metrics (any sensor)": "Extra metingen (elke sensor)",
  "Hide these parts": "Verberg deze onderdelen", Names: "Namen", Icons: "Iconen",
  "House power sensor (optional, found automatically)": "Sensor vermogen huis (optioneel, wordt automatisch gevonden)",
  "Home Energy Monitor not found. Set it up under Settings → Devices & services.":
    "Home Energy Monitor niet gevonden. Stel het in via Instellingen → Apparaten & diensten.",
};

const translate = (s, lang) => ((lang || "en").startsWith("nl") ? NL[s] || s : s);

const esc = (s) =>
  String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

const batteryIcon = (soc, charging) => {
  if (soc == null || isNaN(soc)) return charging ? "mdi:battery-charging" : "mdi:battery-high";
  const step = Math.max(10, Math.min(100, Math.round(soc / 10) * 10));
  if (charging) return `mdi:battery-charging-${step}`;
  return step === 100 ? "mdi:battery" : `mdi:battery-${step}`;
};

const STYLE = `
  :host { display: block; }
  ha-card { padding: 10px 12px; overflow: hidden; color: var(--primary-text-color); }
  button { font: inherit; color: inherit; background: none; border: 0; padding: 0; margin: 0; text-align: inherit; cursor: pointer; }
  button:focus-visible { outline: 2px solid var(--primary-color, #03a9f4); outline-offset: 2px; border-radius: 8px; }
  .muted { color: var(--secondary-text-color); }
  .title { font-size: 1rem; font-weight: 500; margin-bottom: 4px; }
  .status { display: flex; flex-wrap: wrap; align-items: baseline; justify-content: space-between; gap: 0 12px; }
  .status b { font-size: 15px; font-weight: 600; }
  .status span { font-size: 12px; color: var(--secondary-text-color); }
  section:empty { display: none; }
  section { margin-top: 8px; }
  section.status { margin-top: 0; }

  .flowbox { container-type: inline-size; position: relative; width: 100%; max-width: 420px; margin: 0 auto; }
  svg { position: absolute; inset: 0; width: 100%; height: 100%; overflow: visible; }
  .track { fill: none; stroke: var(--divider-color, rgba(127,127,127,.25)); stroke-width: 1.5; }
  .line { fill: none; stroke-width: var(--w, 3); stroke-linecap: round; stroke-dasharray: 0.1 11;
          animation: dash var(--dur, 2s) linear infinite; }
  .line.rev { animation-direction: reverse; }
  .line.idle { opacity: 0; animation: none; }
  @keyframes dash { to { stroke-dashoffset: -11.1; } }
  @media (prefers-reduced-motion: reduce) {
    .line { animation: none; stroke-dasharray: none; opacity: .7; }
    .line.idle { opacity: 0; }
  }
  .node { position: absolute; transform: translate(-50%, -26px); display: flex; flex-direction: column; align-items: center; }
  .node.big { transform: translate(-50%, -31px); }
  .circle { width: 52px; height: 52px; border-radius: 50%; border: 2px solid var(--c); box-sizing: border-box; line-height: 1.15;
            background: var(--ha-card-background, var(--card-background-color, #fff));
            display: flex; flex-direction: column; align-items: center; justify-content: center; }
  .big .circle { width: 62px; height: 62px; border-width: 3px; }
  .circle ha-icon { --mdc-icon-size: 16px; color: var(--c); display: flex; }
  .val { font-size: 11px; font-weight: 600; white-space: nowrap; }
  .sub { font-size: 9px; color: var(--secondary-text-color); white-space: nowrap; }
  .sub:empty { display: none; }
  .lbl { margin-top: 1px; font-size: 10px; line-height: 13px; color: var(--secondary-text-color); white-space: nowrap;
         background: var(--ha-card-background, var(--card-background-color, #fff)); padding: 0 4px; border-radius: 4px; }
  .age { font-size: 9px; line-height: 11px; color: var(--secondary-text-color); white-space: nowrap; font-variant-numeric: tabular-nums;
         background: var(--ha-card-background, var(--card-background-color, #fff)); padding: 0 3px; border-radius: 4px; }
  .age:empty { display: none; }
  .age.warn { color: var(--warning-color, #ffa600); }
  .node[data-entity] .lbl { max-width: 84px; overflow: hidden; text-overflow: ellipsis; }
  @container (max-width: 400px) {
    .node { transform: translate(-50%, -23px); }
    .circle { width: 46px; height: 46px; }
    .circle ha-icon { --mdc-icon-size: 14px; }
    .val { font-size: 10px; }
    .node[data-entity] .lbl { max-width: 60px; }
  }
  .node.dim .circle { border-color: var(--divider-color, rgba(127,127,127,.4)); }
  .node.dim .circle > * { opacity: .5; }

  .row { display: flex; justify-content: space-between; gap: 12px; font-size: 12px; }
  .row b { font-weight: 600; }
  .bar { display: flex; height: 6px; border-radius: 3px; overflow: hidden; margin: 3px 0;
         background: var(--divider-color, rgba(127,127,127,.25)); }
  .bar i { display: block; height: 100%; min-width: 2px; }
  .warn { color: var(--warning-color, #ffa600); }
  .quarter button { display: block; width: 100%; }
  .legend { display: flex; flex-wrap: wrap; gap: 0 10px; font-size: 11px; color: var(--secondary-text-color); margin-bottom: 5px; }
  .legend i { display: inline-block; width: 7px; height: 7px; border-radius: 50%; margin-right: 4px; }

  .device { display: block; width: 100%; padding: 3px 0; }
  .device .n { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .device .p { min-width: 62px; text-align: right; font-weight: 600; }
  .device .bar { height: 4px; margin: 4px 0 0; }

  .stats { display: grid; grid-template-columns: repeat(auto-fit, minmax(92px, 1fr)); gap: 5px; }
  .stat { border-radius: 8px; padding: 4px 8px; min-width: 0; line-height: 1.3; background: var(--secondary-background-color, rgba(127,127,127,.08)); }
  .stat div { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .stat .k, .stat .s { font-size: 10px; color: var(--secondary-text-color); }
  .stat .v { font-size: 13px; font-weight: 600; }
  .stat .s:empty { display: none; }
  .measured { text-align: right; font-size: 10px; color: var(--secondary-text-color); margin-top: 5px; }
  .measured:empty { display: none; }
  .measured.warn { color: var(--warning-color, #ffa600); }
`;

class HomeEnergyCard extends HTMLElement {
  static getStubConfig() {
    return {};
  }

  // Visual editor. Home Assistant versions without getConfigForm show the YAML editor.
  static getConfigForm() {
    const t = (s) => translate(s, document.documentElement.lang);
    const labels = {
      title: "Title",
      metrics: "Extra metrics (any sensor)",
      hide: "Hide these parts",
      entity: "House power sensor (optional, found automatically)",
    };
    const perNode = (selector) => Object.keys(NODES).map((name) => ({ name, selector }));
    return {
      schema: [
        { name: "title", selector: { text: {} } },
        { name: "metrics", selector: { entity: { multiple: true, reorder: true } } },
        {
          name: "hide",
          selector: {
            select: {
              multiple: true,
              mode: "list",
              options: Object.entries(PARTS).map(([value, label]) => ({ value, label: t(label) })),
            },
          },
        },
        { type: "expandable", name: "names", title: t("Names"), schema: perNode({ text: {} }) },
        { type: "expandable", name: "icons", title: t("Icons"), schema: perNode({ icon: {} }) },
        {
          name: "entity",
          selector: { entity: { filter: { integration: "home_energy_monitor", device_class: "power" } } },
        },
      ],
      computeLabel: (s) => t(labels[s.name] || NODES[s.name]?.label || s.title || s.name),
    };
  }

  setConfig(config) {
    this._config = { ...(config || {}) };
    this._hidden = new Set(this._config.hide || []);
    this._metrics = [].concat(this._config.metrics || []);
    this._sig = undefined;
    this._built = false;
    if (this._hass) this.hass = this._hass;
  }

  getCardSize() {
    return 9;
  }

  getGridOptions() {
    return { columns: 12, min_columns: 6, rows: "auto" };
  }

  // ---------------------------------------------------------------- helpers
  get _lang() {
    return this._hass?.locale?.language || this._hass?.language || "en";
  }

  _t(s) {
    return translate(s, this._lang);
  }

  _name(node) {
    return this._config.names?.[node] || this._t(NODES[node].label);
  }

  _num(value, digits) {
    return Number(value || 0).toLocaleString(this._lang, {
      minimumFractionDigits: digits,
      maximumFractionDigits: digits,
    });
  }

  _power(w) {
    if (w == null) return "–"; // unknown is not the same as 0 W
    const a = Math.abs(w || 0);
    return a < 1000 ? `${Math.round(a)} W` : `${this._num(a / 1000, a < 10000 ? 2 : 1)} kW`;
  }

  _time(iso, options) {
    const d = iso ? new Date(iso) : null;
    return !d || isNaN(d) ? "" : d.toLocaleString(this._lang, options);
  }

  _fmt(entityId) {
    const st = entityId && this._hass.states[entityId];
    if (!st || st.state === "unknown" || st.state === "unavailable") return "–";
    if (this._hass.formatEntityState) return this._hass.formatEntityState(st);
    const u = st.attributes.unit_of_measurement;
    return u ? `${st.state} ${u}` : st.state;
  }

  _mainEntity() {
    if (this._config.entity) return this._config.entity;
    if (this._discovered && this._hass.states[this._discovered]) return this._discovered;
    const hit = Object.values(this._hass.entities || {}).find(
      (e) => e.platform === "home_energy_monitor" && e.translation_key === "house_power"
    );
    this._discovered = hit ? hit.entity_id : "sensor.home_energy_house_power";
    return this._discovered;
  }

  _moreInfo(entityId) {
    if (!entityId) return;
    this.dispatchEvent(new CustomEvent("hass-more-info", { detail: { entityId }, bubbles: true, composed: true }));
  }

  _html(part, html) {
    // Only touch the page when something changed, so focus and taps aren't lost.
    this._last = this._last || {};
    if (this._last[part] === html) return;
    this._last[part] = html;
    this.shadowRoot.querySelector(`section.${part}`).innerHTML = html;
  }

  // ----------------------------------------------------------------- render
  set hass(hass) {
    this._hass = hass;
    if (!this._config) return;
    const id = this._mainEntity();
    const main = hass.states[id];
    const map = main?.attributes.entities || {};
    const sig =
      [id, ...Object.values(map), ...this._metrics].map((e) => hass.states[e]?.last_updated || "-").join("|") +
      `${this._lang}|${Math.floor(Date.now() / 60000)}`;
    if (sig === this._sig) return;
    this._sig = sig;

    if (!this.shadowRoot) this.attachShadow({ mode: "open" });
    if (!main) {
      this._built = false;
      this.shadowRoot.innerHTML = `<ha-card><div style="padding:16px">${this._t(
        "Home Energy Monitor not found. Set it up under Settings → Devices & services."
      )}</div></ha-card>`;
      return;
    }
    this._map = map;
    const a = main.attributes;
    const circles = (a.extras || []).slice(0, MAX_CIRCLES);
    const buildSig =
      JSON.stringify([a.configured || {}, circles.map((x) => [x.entity, x.name])]) + this._lang;
    if (!this._built || this._buildSig !== buildSig) {
      this._build(a.configured || {}, circles);
      this._buildSig = buildSig;
    }
    const f = a.flows || {};
    const show = (part) => !this._hidden.has(part);
    if (show("status")) this._renderStatus(a, f);
    if (show("flow")) this._renderFlow(a, f);
    if (show("quarter")) this._renderQuarter();
    if (show("today")) this._renderToday(a);
    if (show("devices")) this._renderDevices(a, f);
    this._renderTiles(show);
    if (show("measured")) this._renderMeasured(a);
  }

  _build(conf, circles) {
    const ok = (req) => req.every((r) => conf[r]);
    const { pos, height, wide: twoColumns } = layout([
      ...["heat_pump", "ev"].filter((k) => conf[k]),
      ...circles.map((_, i) => `x${i}`),
      "other",
    ]);
    const extraColor = (i) => EXTRA_COLORS[i % EXTRA_COLORS.length];
    const lines = [
      ...Object.entries(LINES).filter(([, l]) => ok(l[3])),
      ...circles.map((_, i) => [`home_to_x${i}`, ["home", `x${i}`, extraColor(i)]]),
    ]
      .map(([id, [from, to, color]]) => {
        // Solar, grid and battery share a column, so solar -> battery curves around the grid
        let via = "L";
        if (id === "solar_to_battery") via = `Q${pos.grid[0] + 100} ${pos.grid[1]} `;
        const d =
          from === "home" && twoColumns
            ? consumerPath(pos.home, pos[to])
            : `M${pos[from].join(" ")} ${via}${pos[to].join(" ")}`;
        return `<path class="track" d="${d}"/><path class="line idle" data-line="${id}" d="${d}" style="stroke:${color}"/>`;
      })
      .join("");
    const nodes = [
      ...Object.entries(NODES)
        .filter(([, n]) => ok(n.requires))
        .map(([key, n]) => ({
          key, big: n.big, color: COLOR[key], name: this._name(key),
          icon: this._config.icons?.[key] || n.icon,
        })),
      ...circles.map((x, i) => ({
        key: `x${i}`, color: extraColor(i), name: shortName(x.name), entity: x.entity,
        icon: this._hass.states[x.entity]?.attributes.icon || "mdi:power-socket-eu",
      })),
    ]
      .map((n) => {
        const [x, y] = pos[n.key];
        return `<button class="node ${n.big ? "big" : ""}" data-node="${n.key}"
            ${n.entity ? `data-entity="${esc(n.entity)}"` : ""} title="${esc(n.name)}"
            style="left:${x / 5}%;top:${(y / height) * 100}%;--c:${n.color}">
            <span class="circle"><ha-icon icon="${esc(n.icon)}"></ha-icon>
              <span class="val">–</span><span class="sub"></span></span>
            <span class="lbl">${esc(n.name)}</span>
            <span class="age"></span>
          </button>`;
      })
      .join("");
    const flow = this._hidden.has("flow")
      ? ""
      : `<div class="flowbox" style="aspect-ratio:500/${height}"><svg viewBox="0 0 500 ${height}">${lines}</svg>${nodes}</div>`;

    this._last = {};
    this.shadowRoot.innerHTML = `
      <style>${STYLE}</style>
      <ha-card>
        ${this._config.title ? `<div class="title">${esc(this._config.title)}</div>` : ""}
        <section class="status"></section>
        <section class="flow">${flow}</section>
        <section class="quarter"></section>
        <section class="today"></section>
        <section class="devices"></section>
        <section class="stats"></section>
        <div class="measured"></div>
      </ha-card>`;
    this.shadowRoot.querySelector("ha-card").addEventListener("click", (ev) => {
      const el = ev.target.closest("[data-node], [data-entity]");
      if (el) this._moreInfo(el.dataset.entity || this._nodeEntity(el.dataset.node));
    });
    this._built = true;
  }

  _nodeEntity(node) {
    const map = this._map;
    return {
      solar: map.solar_today,
      grid: map.grid_import_today,
      battery: map.battery_discharge_energy,
      home: this._mainEntity(),
      heat_pump: map.heat_pump_today,
      ev: map.ev_today,
      other: map.other_power,
    }[node];
  }

  _consumers(a, values, extraKey) {
    // Heat pump, car, each separate device, then whatever is left of "other"
    const extras = (a.extras || []).map((x, i) => ({
      name: shortName(x.name),
      value: x[extraKey] || 0,
      color: EXTRA_COLORS[i % EXTRA_COLORS.length],
    }));
    const rest = (values.other || 0) - extras.reduce((sum, x) => sum + x.value, 0);
    return [
      { name: this._name("heat_pump"), value: values.heat_pump || 0, color: COLOR.heat_pump },
      { name: this._name("ev"), value: values.ev || 0, color: COLOR.ev },
      ...extras,
      { name: this._name("other"), value: Math.max(0, rest), color: COLOR.other, rest: true },
    ];
  }

  _renderStatus(a, f) {
    const grid = a.grid_power;
    const head =
      grid == null
        ? `${esc(this._name("grid"))}: ${this._t("no data")}`
        : grid > 50
        ? `${this._t("Importing")} ${this._power(grid)}`
        : grid < -50
          ? `${this._t("Exporting")} ${this._power(grid)}`
          : this._t("Running on your own power");
    const top = this._consumers(a, f, "power")
      .filter((c) => !c.rest)
      .sort((x, y) => y.value - x.value)[0];
    const share = top && f.house > 0 ? Math.round((top.value / f.house) * 100) : 0;
    const detail = share >= 30 ? `${esc(top.name)} ${this._t("uses the most")} (${share}%)` : "";
    this._html("status", `<b>${head}</b><span>${detail}</span>`);
  }

  _setLine(id, watts, reverse = false) {
    const el = this.shadowRoot.querySelector(`[data-line="${id}"]`);
    if (!el) return;
    const w = Math.abs(watts || 0);
    el.classList.toggle("idle", w < 10);
    if (w < 10) return;
    el.classList.toggle("rev", reverse);
    el.style.setProperty("--dur", `${Math.max(0.35, 3 - Math.log10(w) * 0.7).toFixed(2)}s`);
    el.style.setProperty("--w", Math.min(6, 2.5 + w / 2000).toFixed(1));
  }

  _setNode(node, watts, { sub = "", icon = null, state = "" } = {}) {
    const el = this.shadowRoot.querySelector(`[data-node="${node}"]`);
    if (!el) return;
    el.querySelector(".val").textContent = this._power(watts);
    el.querySelector(".sub").textContent = sub;
    if (NODES[node]) el.querySelector(".lbl").textContent = this._name(node) + (state ? ` · ${state}` : "");
    if (icon && !this._config.icons?.[node]) el.querySelector("ha-icon").setAttribute("icon", icon);
    el.classList.toggle("dim", Math.abs(watts || 0) < 10);
  }

  _renderFlow(a, f) {
    for (const id of ["solar_to_home", "solar_to_grid", "solar_to_battery", "grid_to_home", "battery_to_home"]) {
      this._setLine(id, f[id]);
    }
    const gb = (f.grid_to_battery || 0) - (f.battery_to_grid || 0);
    this._setLine("grid_battery", gb, gb < 0);
    this._setLine("home_to_heat_pump", f.heat_pump);
    this._setLine("home_to_ev", f.ev);
    // Devices with their own circle are taken out of "other", so all circles add up to Home
    let other = f.other;
    (a.extras || []).slice(0, MAX_CIRCLES).forEach((x, i) => {
      other -= x.power;
      this._setLine(`home_to_x${i}`, x.power);
      this._setNode(`x${i}`, x.power);
    });
    other = f.other == null ? null : Math.max(0, other);
    this._setLine("home_to_other", other);

    const grid = a.grid_power;
    const bat = a.battery_power;
    const cur = !a.currency || a.currency === "EUR" ? "€" : `${a.currency} `;
    this._setNode("solar", f.solar);
    this._setNode("grid", grid, {
      sub: a.price_import != null ? `${cur}${this._num(a.price_import, 3)}` : "",
      state: grid > 10 ? this._t("import") : grid < -10 ? this._t("export") : "",
    });
    this._setNode("battery", bat, {
      sub: a.battery_soc != null ? `${Math.round(a.battery_soc)}%` : "",
      icon: batteryIcon(a.battery_soc, bat < -10),
      state: bat < -10 ? this._t("charging") : bat > 10 ? this._t("discharging") : "",
    });
    this._setNode("home", f.house);
    this._setNode("heat_pump", f.heat_pump);
    this._setNode("ev", f.ev);
    this._setNode("other", other);

    // Home and Other are calculated, so they are as fresh as the newest reading
    const reported = { ...(a.reported || {}) };
    (a.extras || []).slice(0, MAX_CIRCLES).forEach((x, i) => (reported[`x${i}`] = x.reported));
    const newest = Object.values(reported).filter(Boolean)
      .sort((x, y) => new Date(y) - new Date(x))[0];
    reported.home = f.house == null ? null : newest;
    reported.other = f.other == null ? null : newest;
    this._reported = reported;
    this._updateAges();
  }

  connectedCallback() {
    clearInterval(this._timer);
    this._timer = setInterval(() => this._updateAges(), 1000);
  }

  disconnectedCallback() {
    clearInterval(this._timer);
  }

  _updateAges() {
    if (!this._built || !this._reported || this._hidden.has("ages")) return;
    this.shadowRoot.querySelectorAll(".node").forEach((node) => {
      const at = this._reported[node.dataset.node];
      const el = node.querySelector(".age");
      el.classList.toggle("warn", at === null);
      if (!at) {
        el.textContent = at === null ? this._t("no data") : "";
        return;
      }
      const s = Math.max(0, Math.round((Date.now() - new Date(at)) / 1000));
      const age = s < 60 ? `${s}s` : s < 3600 ? `${Math.floor(s / 60)}m` : `${Math.floor(s / 3600)}h`;
      el.textContent = `${age} ${this._t("ago")}`;
    });
  }

  _renderQuarter() {
    const value = (key) => parseFloat(this._hass.states[this._map[key]]?.state);
    const expected = value("quarter_projected");
    const peak = value("month_peak");
    if (isNaN(expected) || isNaN(peak)) return this._html("quarter", "");
    const used = value("quarter_peak") || 0;
    const limit = Math.max(peak, MIN_BILLED_PEAK_KW);
    const over = expected > limit;
    const scale = Math.max(limit, expected);
    const now = new Date();
    const left = 15 - (now.getMinutes() % 15);
    const color = over ? "var(--warning-color, #ffa600)" : COLOR.grid;
    const usedPct = (Math.min(used, expected) / scale) * 100;
    const restPct = (Math.max(0, expected - used) / scale) * 100;
    this._html(
      "quarter",
      `<button data-entity="${esc(this._map.quarter_projected)}">
        <div class="row"><span>${this._t("This quarter-hour")}: ${this._t("heading for")} <b>${this._num(expected, 2)} kW</b></span>
          <span class="${over ? "warn" : "muted"}">${
            over ? this._t("New monthly peak expected") : `${this._t("Monthly peak")} ${this._num(peak, 2)} kW`
          } · ${left} min</span></div>
        <div class="bar"><i style="width:${usedPct}%;background:${color}"></i><i style="width:${restPct}%;background:${color};opacity:.45"></i></div>
      </button>`
    );
  }

  _bar(items) {
    const list = items.filter((i) => i.value >= 0.05);
    const total = list.reduce((sum, i) => sum + i.value, 0);
    if (!total) return "";
    const pct = (i) => (i.value / total) * 100;
    return `<div class="bar">${list.map((i) => `<i style="width:${pct(i)}%;background:${i.color}"></i>`).join("")}</div>
      <div class="legend">${list
        .map(
          (i) =>
            `<span><i style="background:${i.color}"></i>${esc(i.name)} ${this._num(i.value, 1)} kWh (${Math.round(pct(i))}%)</span>`
        )
        .join("")}</div>`;
  }

  _renderToday(a) {
    const d = a.today;
    if (!d || !(d.house >= 0.05)) return this._html("today", "");
    const sources = [
      { name: this._name("solar"), value: d.solar_to_home || 0, color: COLOR.solar },
      { name: this._name("battery"), value: d.battery_to_home || 0, color: COLOR.battery },
      { name: this._name("grid"), value: d.grid_to_home || 0, color: COLOR.grid },
    ];
    this._html(
      "today",
      `<div class="row"><span>${this._t("Used today")} <b>${this._num(d.house, 1)} kWh</b></span>
         <span class="muted">${this._t("Came from")}</span></div>${this._bar(sources)}
       <div class="row muted" style="justify-content:flex-end">${this._t("Went to")}</div>${this._bar(this._consumers(a, d, "today"))}`
    );
  }

  _renderDevices(a, f) {
    const extras = a.extras || [];
    // Devices that already have a circle aren't repeated here
    const skip = this._hidden.has("flow") ? 0 : MAX_CIRCLES;
    if (extras.length <= skip) return this._html("devices", "");
    const pct = (w) => (f.other > 0 ? Math.min(100, (w / f.other) * 100) : 0);
    const rows = extras
      .map((x, i) => ({ ...x, color: EXTRA_COLORS[i % EXTRA_COLORS.length] }))
      .slice(skip)
      .sort((x, y) => y.power - x.power)
      .map(
        (x) => `<button class="device" data-entity="${esc(x.entity)}">
          <div class="row"><span class="n">${esc(shortName(x.name))}</span>
            <span class="muted">${this._num(x.today, 2)} kWh ${this._t("today")}</span>
            <span class="p">${this._power(x.power)}</span></div>
          <div class="bar"><i style="width:${pct(x.power)}%;background:${x.color}"></i></div></button>`
      );
    const rest = f.other == null ? null : Math.max(0, f.other - extras.reduce((sum, x) => sum + x.power, 0));
    rows.push(
      `<div class="device"><div class="row muted"><span class="n">${this._t("Not measured separately")}</span>
        <span class="p">${this._power(rest)}</span></div></div>`
    );
    this._html("devices", rows.join(""));
  }

  _renderTiles(show) {
    const map = this._map;
    const states = this._hass.states;
    const peakAt = this._time(states[map.month_peak]?.attributes.quarter_start, {
      day: "numeric", month: "short", hour: "2-digit", minute: "2-digit",
    });
    const builtIn =
      this._config.show_stats === false // option from version 1.0
        ? []
        : [
            ["self_sufficiency", map.self_sufficiency_today, ""],
            ["self_consumption", map.self_consumption_today, ""],
            ["net_cost", map.net_cost_today, `${this._fmt(map.grid_import_today)} ${this._t("import")}`],
            ["heat_pump", map.heat_pump_today, map.heat_pump_cost_today ? this._fmt(map.heat_pump_cost_today) : ""],
            ["ev", map.ev_today, map.ev_cost_today ? this._fmt(map.ev_cost_today) : ""],
            ["peak", map.month_peak, peakAt],
          ].filter(([part, e]) => show(part) && states[e]);
    const tiles = [
      ...builtIn.map(([part, e, sub]) => [this._t(PARTS[part]), e, sub]),
      ...this._metrics.map((e) => [states[e]?.attributes.friendly_name || e, e, ""]),
    ];
    this._html(
      "stats",
      tiles
        .map(
          ([label, e, sub]) =>
            `<button class="stat" data-entity="${esc(e)}"><div class="k">${esc(label)}</div><div class="v">${esc(this._fmt(e))}</div><div class="s">${esc(sub)}</div></button>`
        )
        .join("")
    );
  }

  _renderMeasured(a) {
    const el = this.shadowRoot.querySelector(".measured");
    const at = this._time(a.measured_at, {
      day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", second: "2-digit",
    });
    const stale = at && Date.now() - new Date(a.measured_at) > STALE_MS;
    el.classList.toggle("warn", Boolean(stale));
    el.textContent = at ? `${this._t(stale ? "No new grid reading since" : "Measured")} ${at}` : "";
  }
}

if (!customElements.get("home-energy-card")) {
  customElements.define("home-energy-card", HomeEnergyCard);
  window.customCards = window.customCards || [];
  window.customCards.push({
    type: "home-energy-card",
    name: "Home Energy Card",
    description: "Live energy flows, today's use, quarter-hour peak and your own metrics.",
    preview: true,
  });
  console.info(`HOME-ENERGY-CARD v${CARD_VERSION}`);
}
