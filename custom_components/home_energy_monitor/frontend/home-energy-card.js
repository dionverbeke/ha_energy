/*
 * Home Energy Card — live energy view for the Home Energy Monitor integration.
 * Served automatically by the integration; add it to a dashboard with:
 *   type: custom:home-energy-card
 * Every option can be set in the visual editor.
 */
const CARD_VERSION = "1.8.0";
const STALE_MS = 5 * 60 * 1000; // warn when the grid sensor has been silent this long
const MIN_BILLED_PEAK_KW = 2.5; // Fluvius bills at least this much
const MAX_STREAMS = 16; // separate devices drawn as a stream; more stay in the device list
const MIN_W = 10; // less than this is not drawn as a stream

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
  battery: "#4caf6d", // fixed green: theme battery and grid colors can look identical
  charge: "#4caf6d",
  home: "var(--primary-text-color, #212121)",
  heat_pump: "#e57373",
  ev: "#26a69a",
  other: "#8b9299",
};
const EXTRA_COLORS = ["#ba68c8", "#7986cb", "#ffb74d", "#4fc3f7", "#aed581", "#f06292", "#a1887f"];
const extraColor = (i) => EXTRA_COLORS[i % EXTRA_COLORS.length];
const PRICE_COLORS = ["#4caf6d", "#488fc2", "#e57373"]; // cheap, normal, expensive

const NODES = {
  solar: { icon: "mdi:solar-power-variant", label: "Solar" },
  grid: { icon: "mdi:transmission-tower", label: "Grid" },
  battery: { icon: "mdi:battery-high", label: "Battery" },
  home: { icon: "mdi:home", label: "Home" },
  heat_pump: { icon: "mdi:heat-pump", label: "Heat pump" },
  ev: { icon: "mdi:ev-station", label: "Car" },
  other: { icon: "mdi:power-plug", label: "Other" },
};

// Parts of the card that can be hidden: config value -> label
const PARTS = {
  status: "Summary line",
  flow: "Power streams",
  quarter: "Quarter-hour peak",
  today: "The day",
  cost: "Cost",
  devices: "Devices",
  self_sufficiency: "Self-sufficiency",
  self_consumption: "Self-consumption",
  net_cost: "Net cost today",
  heat_pump: "Heat pump today",
  ev: "Car today",
  peak: "Peak this month",
  measured: "Measurement time",
  ages: "Time since last reading",
};
const TABS = ["today", "cost", "devices"];

const NL = {
  Solar: "Zon", Grid: "Net", Battery: "Batterij", Home: "Huis", "Heat pump": "Warmtepomp",
  Car: "Auto", Other: "Overig", import: "afname", export: "injectie", charging: "laden",
  "Self-sufficiency": "Zelfvoorziening", "Self-consumption": "Eigen verbruik",
  "Net cost today": "Netto kost vandaag", "Heat pump today": "Warmtepomp vandaag",
  "Car today": "Auto vandaag", "Peak this month": "Piek deze maand",
  "Summary line": "Samenvatting", "Power streams": "Stroomschema",
  "Quarter-hour peak": "Kwartierpiek", "The day": "De dag", Cost: "Kosten", Devices: "Toestellen",
  "Measurement time": "Tijdstip meting",
  Importing: "Afname van", Exporting: "Injectie van",
  "Running on your own power": "Je draait op eigen stroom",
  "uses the most": "verbruikt het meest",
  "This quarter-hour": "Dit kwartier", "heading for": "verwacht",
  "New monthly peak expected": "Nieuwe maandpiek verwacht",
  "Monthly peak": "Maandpiek",
  Measured: "Gemeten", "No new grid reading since": "Geen nieuwe netmeting sinds",
  "Time since last reading": "Tijd sinds laatste meting", "no data": "geen data",
  today: "vandaag", now: "nu", "your own power": "eigen stroom", spent: "betaald", earned: "verdiend",
  "Right now": "Op dit moment", "per hour": "per uur", "since midnight": "sinds middernacht",
  "Time of day": "Tijdstip", "Previous day": "Vorige dag", "Next day": "Volgende dag",
  "Recorded from": "Geregistreerd vanaf", "Up to": "Tot", Above: "Boven", Earned: "Verdiend",
  "Price unknown right now": "Prijs nu onbekend", "price unknown": "prijs onbekend",
  "Incomplete: no price for": "Onvolledig: geen prijs voor",
  "No quarter-hours recorded yet.": "Nog geen kwartieren geregistreerd.",
  "Choose your price sensors in the integration's settings to see costs.":
    "Kies je prijssensoren in de instellingen van de integratie om kosten te zien.",
  "Power streams from the sources through your home to the devices":
    "Stroom van de bronnen via je huis naar de toestellen",
  Title: "Titel", "Extra metrics (any sensor)": "Extra metingen (elke sensor)",
  "Hide these parts": "Verberg deze onderdelen", Names: "Namen", Icons: "Iconen",
  "House power sensor (optional, found automatically)": "Sensor vermogen huis (optioneel, wordt automatisch gevonden)",
  "Home Energy Monitor not found. Set it up under Settings → Devices & services.":
    "Home Energy Monitor niet gevonden. Stel het in via Instellingen → Apparaten & diensten.",
};

const translate = (s, lang) => ((lang || "en").startsWith("nl") ? NL[s] || s : s);

const esc = (s) =>
  String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

const sum = (list) => list.reduce((a, b) => a + b, 0);

const findMain = (hass) =>
  Object.values(hass?.entities || {}).find(
    (e) => e.platform === "home_energy_monitor" && e.translation_key === "house_power"
  )?.entity_id || "sensor.home_energy_house_power";

// Grid energy (kWh) that has no cost because the price sensor had no value
const priceGap = (slots) => {
  const missing = sum(
    slots.map((s) => s.unpriced_import ?? (s.import_cost == null ? s.grid_import || 0 : 0))
  );
  const some = missing >= 0.005;
  return { missing: some ? missing : 0, unknown: some && !slots.some((s) => s.import_cost != null) };
};

// Round step for at most four grid lines
const niceStep = (max) => {
  const base = 10 ** Math.floor(Math.log10(max / 4));
  return [1, 2, 5, 10].map((m) => m * base).find((s) => max / s <= 4);
};

const clock = (i) => `${String(Math.floor(i / 4)).padStart(2, "0")}:${String((i % 4) * 15).padStart(2, "0")}`;

// ------------------------------------------------------------------- streams
const LANE = 4; // least room for a stream between two names
const BAR = 8;
const PAD = 5; // between a bar and its text
const MIN_WIDTH = 320; // narrower cards shrink this drawing
const MAX_WIDTH = 800;
const MAX_COLUMNS = 3;
const WIDE_TEXT = 115; // three columns only if the names in them stay this wide

// Text sizes, and the height for a name and a value
const streamsSize = (width) =>
  width >= 440 ? { name: 13, value: 14, slot: width >= 680 ? 34 : 31 } : { name: 12, value: 13, slot: 29 };

// Where the bars are, in a drawing of this width with this many columns on the right.
// text: width for the text in those columns.
const streamsX = (width, cols) => {
  const left = Math.min(110, Math.max(70, width * 0.175));
  const curve = Math.min(36, Math.max(14, width * 0.036)); // for streams between two columns
  let gap = Math.max(27, width * 0.08); // left and right of the home: half of its text
  const free = width - left - 2 * BAR - cols * (BAR + PAD) - (cols - 1) * curve;
  const text = Math.min(150, (free - 2 * gap) / cols);
  gap = (free - cols * text) / 2;
  const home = left + BAR + gap;
  const right = Array.from({ length: cols }, (_, i) => home + BAR + gap + i * (BAR + PAD + text + curve));
  return { width, left, home, right, text };
};

// Spreads the devices over as many columns as fit with readable names, if that makes
// the drawing clearly lower.
// main: how many stay in the first column, reserved: rows there for charging and export.
// The height only depends on the setup, so the card doesn't jump when the battery
// or export starts.
const streamsColumns = (width, devices, main, reserved) => {
  const { slot } = streamsSize(width);
  let best;
  for (let cols = 1; cols <= MAX_COLUMNS && (cols < 3 || streamsX(width, cols).text >= WIDE_TEXT); cols++)
    for (let first = cols > 1 ? Math.max(1, main) : devices; first <= devices - cols + 1; first++) {
      const counts = [first];
      for (let i = 0; i < cols - 1; i++) counts.push(Math.floor((devices - first + i) / (cols - 1)));
      const rows = counts.map((n, c) => (n + (c ? 0 : reserved)) * slot + sum(counts.slice(c + 1)) * LANE);
      const height = Math.max(180, Math.max(...rows) + (cols > 2 ? 54 : 22));
      if (!best || height < best.height * (cols > best.counts.length ? 0.93 : 1)) best = { counts, height };
    }
  return best;
};

// Places every bar and stream. left/right: [{key, w, col}], flows: [[from, to, watts]].
// All widths share one scale, so they can be compared.
const layoutStreams = ({ left, right, flows, house, height, x, row }) => {
  const bypass = (i) => i.key === "charge" || i.key === "export";
  // A column has a lane for every device in the columns after it, spread between
  // the names in the same order, so streams never cross or run through text.
  const columns = [];
  for (let c = x.right.length - 1; c >= 0; c--) {
    const items = right.filter((i) => i.col === c);
    const lanes = (columns[0] || []).map((i) => ({ ...i, lane: true }));
    const places = items.filter((i) => !bypass(i)).length + 1;
    for (let i = lanes.length - 1; i >= 0; i--)
      items.splice(Math.floor(((i + 0.5) / lanes.length) * places), 0, lanes[i]);
    columns.unshift(items);
  }

  const slot = (i, scale) => Math.max(i.lane ? LANE : row, i.w * scale + (i.lane ? 3 : 8));
  const need = (items, scale) => sum(items.map((i) => slot(i, scale)));
  let scale = Math.min(220, height - 70) / Math.max(500, sum(flows.map((f) => f[2])), sum(right.map((i) => i.w)));
  while (scale > 1e-6 && Math.max(...[left, ...columns].map((i) => need(i, scale))) > height - 12) scale *= 0.95;

  // spare: extra height for every item
  const place = (items, spare = 0) => {
    let y = (height - need(items, scale) - spare * items.length) / 2;
    return items.map((i) => {
      const s = slot(i, scale) + spare;
      const h = Math.max(2, i.w * scale);
      const placed = { ...i, h, y: y + (s - h) / 2, mid: y + s / 2, used: 0 };
      y += s;
      return placed;
    });
  };
  const L = place(left);
  const placed = columns.map((items, c) => place(items, c && (height - 12 - need(items, scale)) / items.length));
  const R = placed.flat().filter((i) => !i.lane);

  // In the middle: the home, with power that bypasses it running underneath
  const passing = ["charge", "export"]
    .map((key) => ({ key, h: sum(flows.filter((f) => f[1] === key).map((f) => f[2])) * scale, used: 0 }))
    .filter((p) => p.h > 0);
  const homeHeight = Math.max(2, house * scale);
  // The devices can use more than an unknown house, so leave room for their streams
  const room = Math.max(homeHeight, sum(right.filter((i) => !bypass(i)).map((i) => i.w)) * scale);
  let y = Math.max(38, (height - room - sum(passing.map((p) => p.h + 14))) / 2);
  const home = { y, h: homeHeight, in: 0, out: 0 };
  y += room + 14;
  for (const p of passing) {
    p.y = y;
    y += p.h + 14;
  }

  const bands = []; // points: the top edge of the stream, from left to right
  for (const [from, to, w] of flows) {
    const src = L.find((i) => i.key === from);
    if (!src) continue;
    const h = w * scale;
    const start = [x.left + BAR, src.y + src.used];
    src.used += h;
    if (to === "home") {
      bands.push({ points: [start, [x.home, home.y + home.in]], h, key: from, w });
      home.in += h;
      continue;
    }
    const p = passing.find((i) => i.key === to);
    const dest = R.find((i) => i.key === to);
    if (!p || !dest) continue;
    const py = p.y + p.used;
    bands.push({ points: [start, [x.home, py], [x.home + BAR, py], [x.right[0], dest.y + dest.used]], h, key: from, w });
    p.used += h;
    dest.used += h;
  }
  for (const i of placed[0]) {
    if (bypass(i) || i.w < MIN_W) continue;
    const h = i.w * scale;
    const points = [[x.home + BAR, home.y + home.out]];
    for (let c = 0; c <= i.col; c++) {
      const at = placed[c].find((d) => d.key === i.key);
      points.push([x.right[c], at.y]);
      if (at.lane) points.push([x.right[c] + BAR + PAD + x.text, at.y]); // straight past the text
    }
    bands.push({ points, h, key: i.key, w: i.w });
    home.out += h;
  }
  return { L, R, home, bands };
};

const STYLE = `
  :host { display: block; }
  ha-card { padding: 14px 16px; overflow: hidden; color: var(--primary-text-color); font-variant-numeric: tabular-nums; }
  button { font: inherit; color: inherit; background: none; border: 0; padding: 0; margin: 0; text-align: inherit; cursor: pointer; }
  button:focus-visible, input:focus-visible, .node:focus-visible { outline: 2px solid var(--primary-color, #03a9f4); outline-offset: 2px; border-radius: 6px; }
  .muted { color: var(--secondary-text-color); }
  .warn { color: var(--warning-color, #ffa600); }
  .title { font-size: 1rem; font-weight: 500; margin-bottom: 6px; }
  section { margin-top: 12px; }
  section:empty { display: none; }
  .row { display: flex; justify-content: space-between; align-items: baseline; gap: 4px 12px; flex-wrap: wrap; }
  .row b { font-weight: 600; }
  .status { margin-top: 0; }
  .status b { font-size: 17px; }
  .status span { font-size: 12px; color: var(--secondary-text-color); }
  svg { display: block; width: 100%; height: auto; }

  .streams { margin: 12px -11px 0; } /* text and streams can use most of the card's padding */
  .streams svg { overflow: visible; margin: 0 auto; }
  .streams text { fill: var(--primary-text-color); font-size: 13px; }
  .streams .n { font-size: 12px; fill: var(--secondary-text-color); }
  .streams .large .n { font-size: 13px; }
  .streams .large .v { font-size: 14px; }
  .streams [data-node="home"] text { paint-order: stroke; stroke: var(--ha-card-background, var(--card-background-color, #fff)); stroke-width: 4px; stroke-linejoin: round; }
  .streams .v { font-weight: 600; }
  .streams .v .age { font-size: 10px; font-weight: 400; fill: var(--secondary-text-color); }
  .streams .v .age.warn, .streams .v.old { fill: var(--warning-color, #ffa600); }
  .node { cursor: pointer; }
  .node.idle { opacity: .6; }
  .pulse { fill: none; stroke-linecap: round; stroke-dasharray: 1 17; animation: run linear infinite; }
  @keyframes run { to { stroke-dashoffset: -18; } }
  @media (prefers-reduced-motion: reduce) { .pulse { animation: none; opacity: 0; } }

  .quarter button { display: block; width: 100%; font-size: 13px; }
  .bar { position: relative; height: 8px; border-radius: 4px; margin-top: 6px; background: var(--divider-color, rgba(127,127,127,.25)); }
  .bar i { position: absolute; inset: 0 auto 0 0; border-radius: 4px; }
  .bar u { position: absolute; top: -3px; bottom: -3px; width: 2px; background: var(--primary-text-color); }

  .panel { border-top: 1px solid var(--divider-color, rgba(127,127,127,.25)); padding-top: 10px; }
  .panel[hidden], .slider[hidden], .nav[hidden] { display: none; }
  .tabs { display: flex; gap: 4px; }
  .tabs button { padding: 0 12px; min-height: 36px; border-radius: 8px; color: var(--secondary-text-color); }
  .tabs button[aria-selected="true"] { color: var(--primary-text-color); font-weight: 600; background: rgba(127,127,127,.22); }
  .nav { margin-left: auto; display: flex; align-items: center; font-size: 13px; }
  .nav button { width: 32px; min-height: 36px; text-align: center; font-size: 18px; }
  .nav button:disabled { opacity: .3; cursor: default; }
  .chart { margin-top: 10px; }
  .chart svg { margin-top: 8px; cursor: pointer; }
  .chart text { fill: var(--secondary-text-color); font-size: 11px; }
  .big { font-size: 24px; font-weight: 600; line-height: 1.2; }
  .slider { display: block; width: 100%; height: 28px; margin: 2px 0 0; box-sizing: border-box; accent-color: var(--primary-color, #03a9f4); }
  .split { display: grid; grid-template-columns: repeat(3, 1fr); gap: 8px; margin-top: 6px; font-size: 13px; }
  .split div { border-top: 3px solid var(--c); padding-top: 4px; }
  .split b { display: block; font-size: 15px; font-weight: 600; }
  .legend { display: flex; flex-wrap: wrap; gap: 2px 12px; font-size: 12px; color: var(--secondary-text-color); margin-top: 6px; }
  .legend i { display: inline-block; width: 9px; height: 9px; border-radius: 2px; margin-right: 5px; }
  .note { font-size: 12px; color: var(--secondary-text-color); margin-top: 6px; }
  .note.warn { color: var(--warning-color, #ffa600); }

  .device { display: grid; grid-template-columns: 24px minmax(0, 1fr) auto auto; align-items: center; gap: 0 10px; width: 100%; min-height: 44px; font-size: 13px; }
  .device ha-icon { --mdc-icon-size: 20px; color: var(--c); display: flex; }
  .device .n { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .device .e { min-width: 58px; text-align: right; }
  .device b { font-weight: 600; }
  .device small { display: block; font-size: 11px; color: var(--secondary-text-color); }
  .device .bar { grid-column: 2 / -1; height: 4px; margin: 0 0 4px; }

  .stats { display: grid; grid-template-columns: repeat(auto-fit, minmax(98px, 1fr)); gap: 6px; }
  .stat { border-radius: 8px; padding: 6px 10px; min-width: 0; line-height: 1.35; background: rgba(127,127,127,.14); }
  .stat div { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .stat .k, .stat .s { font-size: 11px; color: var(--secondary-text-color); }
  .stat .v { font-size: 14px; font-weight: 600; }
  .stat .s:empty { display: none; }
  .measured { text-align: right; font-size: 11px; color: var(--secondary-text-color); margin-top: 6px; }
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
    // Separate devices get their own name and icon field too, stored by entity id
    const hass = document.querySelector("home-assistant")?.hass;
    const devices = hass?.states?.[findMain(hass)]?.attributes.extras || [];
    for (const x of devices) labels[x.entity] = shortName(x.name);
    const perNode = (selector) =>
      [...Object.keys(NODES), ...devices.map((x) => x.entity)].map((name) => ({ name, selector }));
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
    return 13;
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

  _icon(node) {
    return this._config.icons?.[node] || NODES[node].icon;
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

  _money(value, digits = 2) {
    if (value == null) return "–";
    return Number(value).toLocaleString(this._lang, {
      style: "currency",
      currency: this._attr?.currency || "EUR",
      minimumFractionDigits: digits,
      maximumFractionDigits: digits,
    });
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
    this._discovered = findMain(this._hass);
    return this._discovered;
  }

  _moreInfo(entityId) {
    if (!entityId) return;
    this.dispatchEvent(new CustomEvent("hass-more-info", { detail: { entityId }, bubbles: true, composed: true }));
  }

  _$(selector) {
    return this.shadowRoot.querySelector(selector);
  }

  _html(part, html) {
    // Only touch the page when something changed, and keep the keyboard focus.
    if (this._last[part] === html) return;
    this._last[part] = html;
    const box = this._$(`[data-part="${part}"]`);
    const active = this.shadowRoot.activeElement;
    const key = active && box.contains(active) ? active.dataset.key : null;
    box.innerHTML = html;
    if (key) box.querySelector(`[data-key="${CSS.escape(key)}"]`)?.focus({ preventScroll: true });
  }

  // ----------------------------------------------------------------- render
  set hass(hass) {
    this._hass = hass;
    if (!this._config) return;
    const id = this._mainEntity();
    const main = hass.states[id];
    const map = main?.attributes.entities || {};
    const minute = Math.floor(Date.now() / 60000);
    const sig =
      [id, ...Object.values(map), ...this._metrics].map((e) => hass.states[e]?.last_updated || "-").join("|") +
      `${this._lang}|${minute}`;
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
    this._attr = main.attributes;
    const a = main.attributes;
    const f = a.flows || {};
    if (!this._built || this._builtLang !== this._lang) this._build();
    const show = (part) => !this._hidden.has(part);
    if (show("status")) this._renderStatus(a, f);
    if (show("flow")) this._renderStreams(a, f);
    if (show("quarter")) this._renderQuarter();
    this._renderPanel();
    this._renderTiles(show);
    if (show("measured")) this._renderMeasured(a);
    if (this._minute !== minute) {
      this._minute = minute;
      this._loadDay();
    }
  }

  _build() {
    this._tabs = TABS.filter((t) => !this._hidden.has(t));
    if (!this._tabs.includes(this._tab)) this._tab = this._tabs[0];
    this._last = {};
    this._minute = undefined;
    this.shadowRoot.innerHTML = `
      <style>${STYLE}</style>
      <ha-card>
        ${this._config.title ? `<div class="title">${esc(this._config.title)}</div>` : ""}
        <section class="status row" data-part="status"></section>
        <section class="streams" data-part="flow"></section>
        <section class="quarter" data-part="quarter"></section>
        <section class="panel" ${this._tabs.length ? "" : "hidden"}>
          <div class="row">
            <div class="tabs" role="tablist">${this._tabs
              .map((t) => `<button role="tab" data-tab="${t}">${this._t(PARTS[t])}</button>`)
              .join("")}</div>
            <div class="nav"><button data-step="-1" aria-label="${this._t("Previous day")}">‹</button><span></span><button
              data-step="1" aria-label="${this._t("Next day")}">›</button></div>
          </div>
          <div class="chart" data-part="chart"></div>
          <input class="slider" type="range" min="0" max="95" step="1" aria-label="${this._t("Time of day")}">
          <div data-part="detail"></div>
        </section>
        <section class="stats" data-part="stats"></section>
        <div class="measured"></div>
      </ha-card>`;
    const card = this._$("ha-card");
    card.addEventListener("click", (ev) => this._onClick(ev));
    card.addEventListener("keydown", (ev) => {
      if ((ev.key !== "Enter" && ev.key !== " ") || !ev.target.matches(".node")) return;
      ev.preventDefault();
      this._onClick(ev);
    });
    this._$(".slider").addEventListener("input", (ev) => this._select(Number(ev.target.value)));
    this._built = true;
    this._builtLang = this._lang;
  }

  _onClick(ev) {
    const tab = ev.target.closest("[data-tab]");
    if (tab) {
      this._tab = tab.dataset.tab;
      return this._renderPanel();
    }
    const step = ev.target.closest("[data-step]");
    if (step) return this._stepDay(Number(step.dataset.step));
    const chart = ev.target.closest(".chart svg");
    if (chart) {
      const box = chart.getBoundingClientRect();
      return this._select(Math.floor(((ev.clientX - box.left) / box.width) * 96));
    }
    const el = ev.target.closest("[data-entity], [data-node]");
    if (el) this._moreInfo(el.dataset.entity || this._nodeEntity(el.dataset.node));
  }

  _nodeEntity(node) {
    const map = this._map;
    return {
      solar: map.solar_today,
      grid: map.grid_import_today,
      export: map.grid_export_today,
      battery: map.battery_discharge_energy,
      charge: map.battery_charge_energy,
      home: this._mainEntity(),
      heat_pump: map.heat_pump_today,
      ev: map.ev_today,
      other: map.other_power,
    }[node];
  }

  // Heat pump, car, each separate device, then whatever is left of "other"
  _consumers(a, f) {
    const conf = a.configured || {};
    const d = a.today || {};
    const extras = (a.extras || []).map((x, i) => ({
      key: `x${i}`, name: this._config.names?.[x.entity] || shortName(x.name), entity: x.entity, color: extraColor(i),
      icon: this._config.icons?.[x.entity] || this._hass.states[x.entity]?.attributes.icon || "mdi:power-socket-eu",
      power: x.power, energy: x.today || 0, cost: x.cost || 0,
    }));
    const minus = (total, field) =>
      total == null ? null : Math.max(0, total - sum(extras.map((x) => x[field] || 0)));
    const node = (key, power, energy, cost) => ({
      key, name: this._name(key), icon: this._icon(key), color: COLOR[key], power, energy, cost,
    });
    return [
      ...["heat_pump", "ev"].filter((k) => conf[k]).map((k) => node(k, f[k], d[k] || 0, d[`${k}_cost`] || 0)),
      ...extras,
      node("other", minus(f.other, "power"), minus(d.other || 0, "energy"), minus(d.other_cost || 0, "cost")),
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
    const top = this._consumers(a, f)
      .filter((c) => c.key !== "other")
      .sort((x, y) => (y.power || 0) - (x.power || 0))[0];
    const share = top && f.house > 0 ? Math.round(((top.power || 0) / f.house) * 100) : 0;
    const detail = share >= 30 ? `${esc(top.name)} ${this._t("uses the most")} (${share}%)` : "";
    this._html("status", `<b>${head}</b><span>${detail}</span>`);
  }

  // ---------------------------------------------------------------- streams
  _renderStreams(a, f) {
    const conf = a.configured || {};
    const charging = conf.battery && f.battery_charge >= MIN_W;
    const exporting = f.grid_export >= MIN_W;
    const extra = a.battery_soc != null ? ` ${Math.round(a.battery_soc)}%` : ""; // never cut off
    const left = [];
    if (conf.solar) left.push({ key: "solar", name: this._name("solar"), value: f.solar });
    if (conf.battery && !charging)
      left.push({ key: "battery", name: this._name("battery"), extra, value: f.battery_discharge });
    if (!exporting) left.push({ key: "grid", name: this._name("grid"), value: f.grid_import });

    // Devices without their own stream stay in "other"
    const all = this._consumers(a, f);
    const streams = all.filter((c) => !c.entity).concat();
    const own = all.filter((c) => c.entity);
    const other = streams.pop();
    const hiddenPower = sum(own.slice(MAX_STREAMS).map((c) => c.power || 0));
    const right = [
      ...streams,
      ...own.slice(0, MAX_STREAMS),
      { ...other, power: other.power == null ? null : other.power + hiddenPower },
    ].map((c) => ({ ...c, value: c.power }));
    const width = Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, (this._width || 0) - 12));
    const reserved = (conf.battery ? 1 : 0) + (conf.solar || conf.battery ? 1 : 0);
    const { counts, height } = streamsColumns(width, right.length, streams.length, reserved);
    right.forEach((i, k) => (i.col = counts.findIndex((_, c) => k < sum(counts.slice(0, c + 1)))));
    const X = streamsX(width, counts.length);
    const size = streamsSize(width);
    const showAges = X.text >= size.value * 5.8; // room for the age of a reading too
    if (charging)
      right.push({ key: "charge", col: 0, node: "battery", name: this._name("battery"), extra, value: f.battery_charge,
        title: `${this._name("battery")}: ${this._t("charging")}` });
    if (exporting)
      right.push({ key: "export", col: 0, node: "grid", name: `${this._name("grid")} · ${this._t("export")}`, value: f.grid_export });
    const withWatts = (i) => ({ ...i, w: Math.max(0, i.value || 0) });

    const flows = [
      ["solar", "home", f.solar_to_home], ["battery", "home", f.battery_to_home], ["grid", "home", f.grid_to_home],
      ["solar", "charge", f.solar_to_battery], ["grid", "charge", f.grid_to_battery],
      ["solar", "export", f.solar_to_grid], ["battery", "export", f.battery_to_grid],
    ].filter(([, , w]) => w >= MIN_W);
    const { L, R, home, bands } = layoutStreams({
      left: left.map(withWatts), right: right.map(withWatts), flows, house: f.house || 0, height, x: X, row: size.slot,
    });
    const color = (key) => COLOR[key] || right.find((i) => i.key === key)?.color;
    const n = (v) => v.toFixed(1);
    // Cuts a name that is too wide
    const pen = (this._pen ||= document.createElement("canvas").getContext("2d"));
    pen.font = `${size.name}px ${getComputedStyle(this).fontFamily || "sans-serif"}`;
    const fit = (name, room, extra = "") => {
      let text = name;
      for (let i = name.length; i > 1 && pen.measureText(text + extra).width > room; i--)
        text = `${name.slice(0, i - 1).trim()}…`;
      return esc(text + extra);
    };

    // Curves through the points, dy lower
    const curve = (points, dy) =>
      points
        .map(([x, y], i) => {
          if (!i) return `${n(x)} ${n(y + dy)}`;
          const m = (x + points[i - 1][0]) / 2;
          return `C${n(m)} ${n(points[i - 1][1] + dy)} ${n(m)} ${n(y + dy)} ${n(x)} ${n(y + dy)}`;
        })
        .join(" ");
    const streamsSvg = bands
      .map(({ points, h, key, w }) => {
        const seconds = Math.max(0.5, 3 - Math.log10(w) * 0.6);
        // Start in step with the clock, so redrawing doesn't restart the movement
        const delay = -((performance.now() / 1000) % seconds);
        const c = color(key);
        return `<path d="M${curve(points, 0)} L${curve([...points].reverse(), h)}Z" style="fill:${c};opacity:.32"/>
          <path class="pulse" d="M${curve(points, h / 2)}" style="stroke:${c};stroke-width:${n(Math.min(4, Math.max(1.5, h / 3)))};animation-duration:${seconds.toFixed(2)}s;animation-delay:${delay.toFixed(2)}s"/>`;
      })
      .join("");
    const node = (i, side) => {
      const isLeft = side === "left";
      const x = isLeft ? X.left : X.right[i.col];
      const tx = isLeft ? x - PAD : x + BAR + PAD;
      const room = isLeft ? X.left - 1 : X.text + 2;
      const text = `x="${n(tx)}" text-anchor="${isLeft ? "end" : "start"}"`;
      return `<g class="node ${i.w < MIN_W ? "idle" : ""}" role="button" tabindex="0" data-node="${i.key}" data-key="${i.key}"
          ${i.entity ? `data-entity="${esc(i.entity)}"` : ""} aria-label="${esc(i.title || i.name + (i.extra || ""))}, ${this._power(i.value)}">
        <title>${esc(i.title || i.name + (i.extra || ""))}</title>
        <rect x="${isLeft ? 0 : n(x)}" y="${n(i.mid - size.slot / 2)}" width="${n(isLeft ? x + BAR : BAR + PAD + X.text)}" height="${size.slot}" fill="transparent"/>
        <rect x="${n(x)}" y="${n(i.y)}" width="${BAR}" height="${n(i.h)}" rx="2" style="fill:${color(i.key)}"/>
        <text class="n" y="${n(i.mid - 2)}" ${text}>${fit(i.name, room, i.extra)}</text>
        <text class="v" y="${n(i.mid + size.value - 1)}" ${text}>${this._power(i.value)}<tspan class="age" dx="4" data-age="${i.node || i.key}"></tspan></text>
      </g>`;
    };
    const hx = X.home + BAR / 2;
    this._html(
      "flow",
      `<svg class="${size.name > 12 ? "large" : ""}" viewBox="0 0 ${width} ${height}" style="max-width:${width}px" role="group" aria-label="${this._t(
        "Power streams from the sources through your home to the devices"
      )}">${streamsSvg}${L.map((i) => node(i, "left")).join("")}${R.map((i) => node(i, "right")).join("")}
        <g class="node" role="button" tabindex="0" data-node="home" data-key="home" aria-label="${esc(this._name("home"))}, ${this._power(f.house)}">
          <rect x="${n(X.home - 26)}" y="${n(home.y - 38)}" width="${BAR + 52}" height="36" fill="transparent"/>
          <rect x="${n(X.home)}" y="${n(home.y)}" width="${BAR}" height="${n(home.h)}" rx="2" style="fill:${COLOR.home}"/>
          <text class="n" x="${n(hx)}" y="${n(home.y - 8 - size.value)}" text-anchor="middle">${fit(this._name("home"), 70)}</text>
          <text class="v" x="${n(hx)}" y="${n(home.y - 7)}" text-anchor="middle">${this._power(f.house)}</text>
        </g></svg>`
    );

    // "Other" is calculated, so it is as fresh as the newest reading
    const reported = { ...(a.reported || {}) };
    (a.extras || []).forEach((x, i) => (reported[`x${i}`] = x.reported));
    const newest = Object.values(reported).filter(Boolean)
      .sort((x, y) => new Date(y) - new Date(x))[0];
    reported.other = f.other == null ? null : newest;
    this._reported = reported;
    this._showAges = showAges;
    this._updateAges();
  }

  connectedCallback() {
    clearInterval(this._timer);
    this._timer = setInterval(() => this._updateAges(), 1000);
    this._measure();
    this._resize = new ResizeObserver(() => requestAnimationFrame(() => this._measure()));
    this._resize.observe(this);
  }

  disconnectedCallback() {
    clearInterval(this._timer);
    this._resize?.disconnect();
  }

  // Draw the streams again when the width of the card changes
  _measure() {
    const width = Math.round(this.offsetWidth);
    if (!width || width === this._width) return;
    this._width = width;
    if (this._built && !this._hidden.has("flow")) this._renderStreams(this._attr, this._attr.flows || {});
  }

  _updateAges() {
    if (!this._built || !this._reported || this._hidden.has("ages")) return;
    this.shadowRoot.querySelectorAll("[data-age]").forEach((el) => {
      const at = this._reported[el.dataset.age];
      el.classList.toggle("warn", at === null);
      if (!at) {
        el.textContent = at === null ? this._t("no data") : "";
        return;
      }
      const s = Math.max(0, Math.round((Date.now() - new Date(at)) / 1000));
      if (!this._showAges) {
        // No room: color the value of a running device that has been silent for an hour
        el.textContent = "";
        el.parentNode.classList.toggle("old", s >= 3600 && !el.closest(".idle"));
        return;
      }
      el.textContent = s < 60 ? `${s}s` : s < 3600 ? `${Math.floor(s / 60)}m` : `${Math.floor(s / 3600)}h`;
    });
  }

  // ------------------------------------------------------ quarter-hour peak
  _renderQuarter() {
    const value = (key) => parseFloat(this._hass.states[this._map[key]]?.state);
    const expected = value("quarter_projected");
    const peak = value("month_peak");
    if (isNaN(expected) || isNaN(peak)) return this._html("quarter", "");
    const used = value("quarter_peak") || 0;
    const limit = Math.max(peak, MIN_BILLED_PEAK_KW);
    const over = expected > limit;
    const pct = (kw) => (kw / (Math.max(limit, expected) * 1.03)) * 100;
    const left = 15 - (new Date().getMinutes() % 15);
    const color = over ? "var(--warning-color, #ffa600)" : COLOR.grid;
    this._html(
      "quarter",
      `<button data-key="quarter" data-entity="${esc(this._map.quarter_projected)}">
        <div class="row"><span>${this._t("This quarter-hour")}: ${this._t("heading for")} <b>${this._num(expected, 2)} kW</b></span>
          <span class="${over ? "warn" : "muted"}">${
            over ? this._t("New monthly peak expected") : `${this._t("Monthly peak")} ${this._num(peak, 2)} kW`
          } · ${left} min</span></div>
        <div class="bar"><i style="width:${pct(expected)}%;background:${color};opacity:.45"></i><i style="width:${pct(
          Math.min(used, expected)
        )}%;background:${color}"></i><u style="left:${pct(limit)}%"></u></div>
      </button>`
    );
  }

  // ------------------------------------------------- the day, cost, devices
  async _loadDay() {
    // Device costs and tiles also need the day, to know whether a price is missing
    const needed = this._tabs.some((t) => t !== "devices") || this._attr.configured?.prices;
    if (!needed || !this._hass.callWS) return;
    // An older day doesn't change any more
    if (this._date && this._day?.date === this._date) return;
    const date = this._date;
    let day = null;
    try {
      day = await this._hass.callWS({ type: "home_energy_monitor/day", ...(date ? { date } : {}) });
    } catch (err) {
      console.warn("home-energy-card: could not load the quarter-hours", err);
    }
    if (date !== this._date) return; // another day was chosen in the meantime
    this._day = day;
    this._slots = new Map(
      (day?.slots || []).map((s) => [Number(s.start.slice(11, 13)) * 4 + Math.floor(Number(s.start.slice(14, 16)) / 15), s])
    );
    if (day && day.date === day.today) this._gap = priceGap(day.slots);
    if (!this._built) return;
    this._renderPanel();
    this._renderTiles((part) => !this._hidden.has(part));
  }

  _stepDay(step) {
    const day = this._day;
    if (!day) return;
    const days = [...new Set([...day.days, day.today])].sort();
    const next = days[days.indexOf(day.date) + step];
    if (!next || !days.includes(day.date)) return;
    this._date = next === day.today ? null : next;
    this._at = null;
    this._loadDay();
  }

  _select(index) {
    const last = this._lastSlot();
    if (last == null) return;
    const at = Math.max(0, Math.min(95, index));
    this._at = at >= last ? null : at; // null follows the newest quarter
    this._renderPanel();
  }

  _lastSlot() {
    return this._slots?.size ? Math.max(...this._slots.keys()) : null;
  }

  _renderPanel() {
    if (!this._tabs.length) return;
    this.shadowRoot.querySelectorAll("[data-tab]").forEach((b) =>
      b.setAttribute("aria-selected", String(b.dataset.tab === this._tab))
    );
    const charts = this._tab !== "devices";
    const last = this._lastSlot();
    const priced = this._tab !== "cost" || this._attr.configured?.prices;
    const slider = this._$(".slider");
    slider.hidden = !charts || last == null || !priced;
    this._$(".nav").hidden = !charts || !this._day;
    if (!charts) {
      this._html("chart", this._devicesHtml());
      return this._html("detail", "");
    }
    if (this._day) this._renderNav();
    if (!priced || last == null) {
      this._html("chart", `<div class="note">${this._t(
        priced ? "No quarter-hours recorded yet." : "Choose your price sensors in the integration's settings to see costs."
      )}</div>`);
      return this._html("detail", "");
    }
    const at = this._at ?? last;
    if (Number(slider.value) !== at) slider.value = at;
    slider.setAttribute("aria-valuetext", `${clock(at)}–${clock(at + 1)}`);
    const [chart, detail] = this._tab === "cost" ? this._costHtml(at) : this._dayHtml(at);
    const first = Math.min(...this._slots.keys());
    this._html("chart", chart);
    this._html("detail", detail + (first > 0 ? `<div class="note">${this._t("Recorded from")} ${clock(first)}</div>` : ""));
  }

  _renderNav() {
    const { date, today, days } = this._day;
    const [y, m, d] = date.split("-").map(Number);
    this._$(".nav span").textContent =
      date === today ? this._t("today") : new Date(y, m - 1, d).toLocaleDateString(this._lang, { day: "numeric", month: "short" });
    this._$('[data-step="-1"]').disabled = !days.some((x) => x < date);
    this._$('[data-step="1"]').disabled = date === today;
  }

  // A chart of 96 quarter-hours. bars: [{i, from, to, color}], in the unit of the axis
  _chart(bars, at, label, axis) {
    const W = 340, H = 170, TOP = 14, BOTTOM = 18;
    const min = Math.min(0, ...bars.map((b) => Math.min(b.from, b.to))) * 1.08;
    const max = Math.max(0, ...bars.map((b) => Math.max(b.from, b.to))) * 1.08 || (min < 0 ? 0 : 1);
    const y = (v) => TOP + ((max - v) / (max - min)) * (H - TOP - BOTTOM);
    const w = W / 96;
    let lines = "";
    const step = niceStep(max - min);
    for (let k = Math.ceil(min / step); k * step < max; k++) {
      if (!k) continue; // the zero line is drawn separately
      const v = k * step;
      lines += `<line x1="0" x2="${W}" y1="${y(v).toFixed(1)}" y2="${y(v).toFixed(1)}" style="stroke:var(--divider-color,rgba(127,127,127,.25))"/>
        <text x="${W}" y="${(y(v) - 3).toFixed(1)}" text-anchor="end">${axis(v, step)}</text>`;
    }
    const rects = bars
      .filter((b) => b.from !== b.to)
      .map((b) => {
        const top = y(Math.max(b.from, b.to));
        const h = y(Math.min(b.from, b.to)) - top;
        return `<rect x="${(b.i * w + 0.3).toFixed(2)}" y="${top.toFixed(2)}" width="${(w - 0.6).toFixed(2)}" height="${h.toFixed(2)}" style="fill:${b.color}${
          this._at != null && b.i !== at ? ";opacity:.45" : ""
        }"/>`;
      })
      .join("");
    const hours = [0, 6, 12, 18, 24]
      .map((h) => `<text x="${(h / 24) * W}" y="${H - 3}" text-anchor="${h === 0 ? "start" : h === 24 ? "end" : "middle"}">${String(h).padStart(2, "0")}:00</text>`)
      .join("");
    const mx = ((at + 0.5) * w).toFixed(1);
    return `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${label}">${lines}${rects}
      <line x1="0" x2="${W}" y1="${y(0).toFixed(1)}" y2="${y(0).toFixed(1)}" style="stroke:var(--secondary-text-color)"/>
      <line x1="${mx}" x2="${mx}" y1="${TOP}" y2="${H - BOTTOM}" style="stroke:var(--primary-text-color);opacity:.5"/>${hours}</svg>`;
  }

  _when(at) {
    const now = !this._date && at === this._lastSlot();
    return `${clock(at)}–${clock(at + 1)}${now ? ` (${this._t("now")})` : ""}`;
  }

  _dayHtml(at) {
    const conf = this._attr.configured || {};
    const parts = [["solar", "solar_to_home"], ["battery", "battery_to_home"], ["grid", "grid_to_home"]]
      .filter(([key]) => key === "grid" || conf[key]);
    // Average power over the quarter-hour; the running one is still filling up
    const bars = [];
    for (const [i, s] of this._slots) {
      let base = 0;
      for (const [key, field] of parts) {
        const kw = (s[field] || 0) * 4;
        bars.push({ i, from: base, to: base + kw, color: COLOR[key] });
        base += kw;
      }
    }
    const rows = [...this._slots.values()];
    const t = this._date ? null : this._attr.today;
    const house = t ? t.house : sum(rows.map((s) => s.house || 0));
    const grid = t ? t.grid_to_home : sum(rows.map((s) => s.grid_to_home || 0));
    const own = house > 0.05 ? `${Math.max(0, Math.round((1 - grid / house) * 100))}% ${this._t("your own power")}` : "";
    const s = this._slots.get(at);
    const kwh = (v) => (v == null ? "–" : `${this._num(v, 2)} kWh`);
    return [
      `<div class="row"><span class="big">${this._num(house, 1)} kWh</span><span class="muted">${own}</span></div>
       ${this._chart(bars, at, this._t("The day"), (v, step) => `${this._num(v, step < 1 ? 1 : 0)} kW`)}`,
      `<div class="row"><b>${this._when(at)}</b><span>${esc(this._name("home"))} <b>${s ? kwh(s.house) : this._t("no data")}</b></span></div>
       <div class="split">${parts
         .map(([key, field]) => `<div style="--c:${COLOR[key]}"><span class="muted">${esc(this._name(key))}</span><b>${kwh(s?.[field])}</b></div>`)
         .join("")}</div>`,
    ];
  }

  _costHtml(at) {
    const a = this._attr;
    const prices = [...this._slots.values()].map((s) => s.price_import).filter((p) => p != null);
    const low = Math.min(...prices);
    const spread = prices.length ? Math.max(...prices) - low : 0;
    const varies = spread >= 0.02; // a fixed price gets one color
    const limits = [low + spread / 3, low + (spread * 2) / 3];
    const priceColor = (p) => PRICE_COLORS[!varies || p == null ? 1 : p <= limits[0] ? 0 : p <= limits[1] ? 1 : 2];
    const bars = [];
    let total = 0;
    let until = 0;
    for (const [i, s] of [...this._slots].sort((x, y) => x[0] - y[0])) {
      const cost = s.import_cost || 0;
      const earned = s.export_revenue || 0;
      bars.push({ i, from: 0, to: cost, color: priceColor(s.price_import) });
      // A negative feed-in price means paying to export: that goes on top of the cost
      bars.push(earned >= 0 ? { i, from: 0, to: -earned, color: COLOR.export } : { i, from: cost, to: cost - earned, color: COLOR.export });
      total += cost - earned;
      if (i <= at) until = total;
    }
    const grid = a.grid_power;
    const price = grid >= 0 ? a.price_import : a.price_export;
    const rate = grid == null || price == null ? null : (grid / 1000) * price;
    const gap = priceGap([...this._slots.values()]);
    const s = this._slots.get(at);
    const net = s && s.import_cost != null ? s.import_cost - (s.export_revenue || 0) : null;
    const energy = [];
    if (s?.grid_import >= 0.005)
      energy.push(`${this._num(s.grid_import, 2)} kWh${s.price_import != null ? ` × ${this._money(s.price_import, 3)}` : ""}`);
    if (s?.grid_export >= 0.005)
      energy.push(`${this._num(s.grid_export, 2)} kWh ${this._t("export")}${s.price_export != null ? ` × ${this._money(s.price_export, 3)}` : ""}`);
    const legend = varies
      ? [
          [PRICE_COLORS[0], `${this._t("Up to")} ${this._money(limits[0])}`],
          [PRICE_COLORS[1], `${this._t("Up to")} ${this._money(limits[1])}`],
          [PRICE_COLORS[2], `${this._t("Above")} ${this._money(limits[1])}`],
        ]
      : [];
    if ([...this._slots.values()].some((x) => x.export_revenue)) legend.push([COLOR.export, this._t("export")]);
    return [
      `<div class="row"><span><span class="big">${gap.unknown ? "–" : this._money(Math.abs(total))}</span> <span class="muted">${this._t(
         gap.unknown ? "price unknown" : total < 0 ? "earned" : "spent"
       )}</span></span>
         ${
           this._date
             ? ""
             : rate == null
               ? `<span class="warn">${this._t(grid == null ? "no data" : "Price unknown right now")}</span>`
               : `<span class="muted">${this._t("Right now")} <b>${this._money(rate)}</b> ${this._t("per hour")}</span>`
         }</div>
       ${gap.missing ? `<div class="note warn">${this._t("Incomplete: no price for")} ${this._num(gap.missing, 2)} kWh</div>` : ""}
       ${this._chart(bars, at, this._t("Cost"), (v, step) => this._money(v, step < 0.01 ? 3 : 2))}
       ${legend.length ? `<div class="legend">${legend.map(([c, l]) => `<span><i style="background:${c}"></i>${l}</span>`).join("")}</div>` : ""}`,
      `<div class="row"><b>${this._when(at)}</b><b>${s ? this._money(net) : this._t("no data")}</b></div>
       <div class="row muted"><span>${energy.join(", ")}</span><span>${gap.unknown ? "–" : this._money(until)} ${this._t("since midnight")}</span></div>`,
    ];
  }

  _devicesHtml() {
    const a = this._attr;
    const list = this._consumers(a, a.flows || {}).sort((x, y) => (y.energy || 0) - (x.energy || 0));
    const top = Math.max(0.01, ...list.map((c) => c.energy || 0));
    const priced = a.configured?.prices;
    const gap = (priced && this._gap) || {};
    const note = gap.missing
      ? `<div class="note warn">${this._t("Incomplete: no price for")} ${this._num(gap.missing, 2)} kWh</div>`
      : "";
    return note + list
      .map(
        (c) => `<button class="device" style="--c:${c.color}" data-key="${c.key}" data-node="${c.key}" ${c.entity ? `data-entity="${esc(c.entity)}"` : ""}>
          <ha-icon icon="${esc(c.icon)}"></ha-icon>
          <span class="n">${esc(c.name)}<small>${this._power(c.power)} ${this._t("now")}</small></span>
          <span class="e"><b>${this._num(c.energy, 1)} kWh</b><small>${this._t("today")}</small></span>
          <span class="e">${priced ? `<b>${gap.unknown ? "–" : this._money(c.cost)}</b>` : ""}</span>
          <span class="bar"><i style="width:${((c.energy || 0) / top) * 100}%;background:${c.color}"></i></span></button>`
      )
      .join("");
  }

  // ------------------------------------------------------------------ tiles
  _renderTiles(show) {
    const map = this._map;
    const states = this._hass.states;
    const peakAt = this._time(states[map.month_peak]?.attributes.quarter_start, {
      day: "numeric", month: "short", hour: "2-digit", minute: "2-digit",
    });
    // Without any price today, a cost of 0.00 would be wrong
    const unknown = this._attr.configured?.prices && this._gap?.unknown;
    const cost = (e) => (!e ? "" : unknown ? this._t("price unknown") : this._fmt(e));
    const builtIn =
      this._config.show_stats === false // option from version 1.0
        ? []
        : [
            ["self_sufficiency", map.self_sufficiency_today, ""],
            ["self_consumption", map.self_consumption_today, ""],
            ["net_cost", map.net_cost_today, `${this._fmt(map.grid_import_today)} ${this._t("import")}`],
            ["heat_pump", map.heat_pump_today, cost(map.heat_pump_cost_today)],
            ["ev", map.ev_today, cost(map.ev_cost_today)],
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
            `<button class="stat" data-key="${esc(e)}" data-entity="${esc(e)}"><div class="k">${esc(label)}</div><div class="v">${esc(unknown && e === map.net_cost_today ? "–" : this._fmt(e))}</div><div class="s">${esc(sub)}</div></button>`
        )
        .join("")
    );
  }

  _renderMeasured(a) {
    const el = this._$(".measured");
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
    description: "Live power streams, the day and its cost per quarter-hour, and your own metrics.",
    preview: true,
  });
  console.info(`HOME-ENERGY-CARD v${CARD_VERSION}`);
}
