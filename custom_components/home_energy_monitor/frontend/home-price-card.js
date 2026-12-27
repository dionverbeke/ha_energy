/*
 * Home Price Card — electricity prices per quarter-hour and the cheapest moment
 * to run an appliance, for the Home Energy Monitor integration.
 * Served automatically by the integration; add it to a dashboard with:
 *   type: custom:home-price-card
 * Every option can be set in the visual editor.
 */
const VERSION = "1.7.2";
const MINUTE = 60 * 1000;
const QUARTER = 15 * MINUTE;
const HISTORY = 8 * QUARTER; // how much of the past the chart shows
const MIN_SPREAD = 0.02; // when prices differ less than this, none is called cheap or expensive
const MIN_SAVING = 0.01; // waiting for less than this isn't worth it
const LEFT = 48; // room for the price labels left of the bars

// Typical cycles. The car assumes a 10 kW charger.
const DEVICES = [
  { name: "Washer", minutes: 180, kwh: 0.6 },
  { name: "Dryer", minutes: 105, kwh: 0.65 },
  { name: "Dishwasher", minutes: 190, kwh: 1.45 },
  { name: "Car", minutes: 120, kwh: 20 },
];
const DEADLINES = [null, 22, 7]; // the hour it must be finished

const LEVELS = { low: "Cheap", mid: "Normal", high: "Expensive" };

const NL = {
  Washer: "Wasmachine", Dryer: "Droogkast", Dishwasher: "Vaatwasser", Car: "Auto",
  Cheap: "Goedkoop", Normal: "Normaal", Expensive: "Duur",
  "per kWh now": "per kWh nu", now: "nu", today: "vandaag", tomorrow: "morgen",
  "Next cheap period: {time}": "Volgende goedkope periode: {time}",
  "Cheap until {time}": "Goedkoop tot {time}",
  "Prices hardly vary": "Prijzen verschillen nauwelijks",
  "Export pays {price}": "Injectie brengt {price} op",
  "use {price}": "afname {price}", "export {price}": "injectie {price}",
  "cheapest 25%": "goedkoopste 25%", normal: "normaal", "most expensive 25%": "duurste 25%",
  "what you get for export": "wat je krijgt voor injectie",
  "Price per quarter-hour": "Prijs per kwartier", Moment: "Tijdstip",
  Device: "Toestel", "Finished by": "Klaar tegen", "Any time": "Maakt niet uit", "By {time}": "Tegen {time}",
  "start now": "start nu", "start {time}": "start {time}",
  "Start now": "Start nu", "Start at {time}": "Start om {time}", "Done {time}.": "Klaar {time}.",
  "About {cost}; waiting won't make it cheaper.": "Ongeveer {cost}; wachten maakt het niet goedkoper.",
  "About {cost}; waiting saves less than 1 cent.": "Ongeveer {cost}; wachten bespaart minder dan 1 cent.",
  "About {cost} instead of {other} now.": "Ongeveer {cost} in plaats van {other} nu.",
  "About {cost}.": "Ongeveer {cost}.",
  "Not possible by {time}": "Lukt niet tegen {time}",
  "It takes {duration}. If you start now, it is done {time}.": "Het duurt {duration}. Als je nu start, is het klaar {time}.",
  "Not enough known prices": "Te weinig bekende prijzen",
  "It takes {duration}, and prices are only known until {time}.":
    "Het duurt {duration}, en prijzen zijn maar bekend tot {time}.",
  "Tomorrow's prices aren't known yet; they usually arrive between 14:00 and 17:00. The plan only uses prices until {time}.":
    "De prijzen van morgen zijn nog niet bekend; ze komen meestal tussen 14:00 en 17:00. De planning gebruikt alleen prijzen tot {time}.",
  "No electricity prices available right now.": "Er zijn nu geen stroomprijzen beschikbaar.",
  "{sensor} has no prices for this moment. The card continues as soon as they are back.":
    "{sensor} heeft geen prijzen voor dit moment. De kaart gaat verder zodra ze terug zijn.",
  "No price sensor found.": "Geen prijssensor gevonden.",
  "Choose one in this card's settings, or in the settings of Home Energy Monitor.":
    "Kies er een in de instellingen van deze kaart, of in de instellingen van Home Energy Monitor.",
  Title: "Titel", "Price sensor (optional, found automatically)": "Prijssensor (optioneel, wordt automatisch gevonden)",
  "Export price sensor (optional, found automatically)": "Sensor injectieprijs (optioneel, wordt automatisch gevonden)",
  Devices: "Toestellen", Name: "Naam", "Duration in minutes": "Duur in minuten", "Energy in kWh": "Energie in kWh",
};

const translate = (text, lang, values = {}) =>
  ((lang || "en").startsWith("nl") ? NL[text] || text : text).replace(/\{(\w+)\}/g, (_, key) => values[key]);

const esc = (s) =>
  String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

const clock = (ms) => {
  const d = new Date(ms);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
};

// Local midnight, a number of days after the day of ms (a day can last 23 or 25 hours)
const midnight = (ms, days = 0) => {
  const d = new Date(ms);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + days).getTime();
};

// The next time the clock shows this hour
const nextHour = (now, hour) => {
  const at = (days) => new Date(midnight(now, days)).setHours(hour);
  return at(0) > now ? at(0) : at(1);
};

// The "data" attribute of a price sensor -> [{start, end, price}], times in ms
const readPrices = (state) =>
  (Array.isArray(state?.attributes?.data) ? state.attributes.data : [])
    .filter((d) => d?.price_per_kwh != null)
    .map((d) => ({ start: Date.parse(d.start_time), end: Date.parse(d.end_time), price: Number(d.price_per_kwh) }))
    .filter((d) => d.end > d.start && Number.isFinite(d.price))
    .sort((a, b) => a.start - b.start);

// Average price from one moment to another; null when part of it is unknown
const averagePrice = (slots, from, to) => {
  let known = 0;
  let total = 0;
  for (const s of slots) {
    const time = Math.min(s.end, to) - Math.max(s.start, from);
    if (time <= 0) continue;
    known += time;
    total += time * s.price;
  }
  return known === to - from ? total / known : null;
};

// The cheapest start: now, or on a later quarter-hour, finished by the deadline
const findBest = (slots, now, duration, deadline) => {
  let best = null;
  for (let start = now; start + duration <= deadline; start = (Math.floor(start / QUARTER) + 1) * QUARTER) {
    const price = averagePrice(slots, start, start + duration);
    if (price != null && (!best || price < best.price - 1e-9)) best = { start, price };
  }
  return best;
};

// Round step for at most four grid lines
const niceStep = (range) => {
  const base = 10 ** Math.floor(Math.log10(range / 4));
  return [1, 2, 5, 10].map((m) => m * base).find((s) => range / s <= 4);
};

const STYLE = `
  :host { display: block; }
  ha-card {
    --low: #23804a; --mid: #8b9fb0; --high: #bd5a14; --export: #8353d1; --on: #fff;
    padding: 16px; overflow: hidden; color: var(--primary-text-color); font-variant-numeric: tabular-nums;
  }
  ha-card.dark { --low: #5cc482; --mid: #6f8598; --high: #f0964e; --export: #b397f0; --on: #1c1e20; }
  [hidden] { display: none !important; }
  .title { font-size: 1rem; font-weight: 500; margin-bottom: 6px; }
  .row { display: flex; justify-content: space-between; align-items: baseline; flex-wrap: wrap; gap: 2px 12px; }
  .now { font-size: 32px; font-weight: 600; line-height: 1.15; }
  .now small { font-size: 14px; font-weight: 400; color: var(--secondary-text-color); }
  .level { font-size: 16px; font-weight: 600; }
  .level.mid { color: var(--secondary-text-color); }
  .level.low { color: var(--low); }
  .level.high { color: var(--high); }
  .muted { color: var(--secondary-text-color); font-size: 13px; }
  .chart { margin-top: 12px; }
  svg { display: block; width: 100%; cursor: crosshair; touch-action: pan-y; }
  svg text { fill: var(--secondary-text-color); font-size: 11px; }
  svg .start { fill: var(--low); font-weight: 600; }
  .grid { stroke: var(--divider-color, rgba(127,127,127,.25)); }
  .slider { display: block; height: 28px; box-sizing: border-box; accent-color: var(--primary-text-color); }
  .legend { display: flex; flex-wrap: wrap; gap: 2px 14px; margin-top: 4px; font-size: 12px; color: var(--secondary-text-color); }
  .legend i { display: inline-block; width: 9px; height: 9px; border-radius: 2px; margin-right: 5px; }
  .legend i.line { height: 2px; vertical-align: middle; }
  .note { margin-top: 8px; }
  .note:empty { display: none; }
  .plan { border-top: 1px solid var(--divider-color, rgba(127,127,127,.25)); margin-top: 12px; padding-top: 12px; }
  .choices { display: grid; grid-template-columns: repeat(auto-fit, minmax(110px, 1fr)); gap: 6px; }
  .choices + .choices { grid-template-columns: repeat(3, 1fr); margin-top: 8px; }
  button { font: inherit; color: inherit; background: rgba(127,127,127,.14); border: 0; border-radius: 8px; min-height: 40px; padding: 4px 8px; cursor: pointer; overflow-wrap: anywhere; }
  button[aria-pressed="true"] { background: var(--primary-text-color); color: var(--on); }
  button:focus-visible, input:focus-visible { outline: 2px solid var(--low); outline-offset: 2px; }
  .answer { margin-top: 14px; font-size: 20px; font-weight: 600; line-height: 1.25; }
`;

class HomePriceCard extends HTMLElement {
  static getStubConfig() {
    return {};
  }

  // Visual editor. Home Assistant versions without getConfigForm show the YAML editor.
  static getConfigForm() {
    const t = (s) => translate(s, document.documentElement.lang);
    const labels = {
      title: "Title",
      buy: "Price sensor (optional, found automatically)",
      sell: "Export price sensor (optional, found automatically)",
      devices: "Devices",
    };
    const number = (step) => ({ number: { min: step, step, mode: "box" } });
    return {
      schema: [
        { name: "title", selector: { text: {} } },
        { name: "buy", selector: { entity: { filter: { domain: "sensor" } } } },
        { name: "sell", selector: { entity: { filter: { domain: "sensor" } } } },
        {
          name: "devices",
          selector: {
            object: {
              multiple: true,
              label_field: "name",
              fields: {
                name: { label: t("Name"), required: true, selector: { text: {} } },
                minutes: { label: t("Duration in minutes"), required: true, selector: number(1) },
                kwh: { label: t("Energy in kWh"), required: true, selector: number(0.01) },
              },
            },
          },
        },
      ],
      computeLabel: (s) => t(labels[s.name] || s.name),
    };
  }

  setConfig(config) {
    this._config = { ...(config || {}) };
    // An entry that is still being filled in is skipped
    const own = [].concat(this._config.devices || []).filter((d) => d?.name && d.minutes > 0 && d.kwh > 0);
    this._devices = (own.length ? own : DEVICES).map((d) => ({
      name: String(d.name),
      own: own.length > 0,
      duration: Math.ceil(d.minutes / 15) * QUARTER,
      kwh: Number(d.kwh),
    }));
    this._device = Math.min(this._device || 0, this._devices.length - 1);
    this._deadline ??= 0; // position in DEADLINES
    this._picked ??= null; // start of the chosen quarter-hour; null follows the current one
    this._built = false;
    this._render();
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

  _t(text, values) {
    return translate(text, this._lang, values);
  }

  _money(value, digits) {
    const rounded = Number(value.toFixed(digits)) || 0; // no "-0.00"
    return rounded.toLocaleString(this._lang, {
      style: "currency",
      currency: this._hass.config?.currency || "EUR",
      minimumFractionDigits: digits,
      maximumFractionDigits: digits,
    });
  }

  _day(ms) {
    if (ms >= midnight(this._now) && ms < midnight(this._now, 1)) return this._t("today");
    if (ms >= midnight(this._now, 1) && ms < midnight(this._now, 2)) return this._t("tomorrow");
    return new Date(ms).toLocaleDateString(this._lang, { weekday: "long" });
  }

  // "17:15", with the day when that isn't today. Midnight at the end of today is just 00:00.
  _when(ms) {
    const today = ms >= midnight(this._now) && ms <= midnight(this._now, 1);
    return today ? clock(ms) : `${clock(ms)} ${this._day(ms)}`;
  }

  _length(ms) {
    const hours = Math.floor(ms / (4 * QUARTER));
    const minutes = (ms / MINUTE) % 60;
    const h = this._lang.startsWith("nl") ? "u" : "h";
    return [hours ? `${hours} ${h}` : "", minutes ? `${minutes} min` : ""].filter(Boolean).join(" ");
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

  // ------------------------------------------------------------------- data
  // The sensors from this card's settings, or else the ones chosen in the integration
  _sensors() {
    const { states, entities } = this._hass;
    if (!states[this._main])
      this._main = Object.values(entities || {}).find(
        (e) => e.platform === "home_energy_monitor" && e.translation_key === "house_power"
      )?.entity_id;
    const found = states[this._main]?.attributes.price_sensors || {};
    return { buy: this._config.buy || found.import, sell: this._config.sell || found.export };
  }

  set hass(hass) {
    this._hass = hass;
    if (!this._config) return;
    const { buy, sell } = this._sensors();
    const seen = [buy, hass.states[buy], hass.states[sell], this._lang, hass.themes?.darkMode];
    if (this._seen?.every((value, i) => value === seen[i])) return;
    this._seen = seen;
    this._render();
  }

  connectedCallback() {
    this._tick();
    this._resize = new ResizeObserver(() => requestAnimationFrame(() => this._measure()));
    this._resize.observe(this);
  }

  disconnectedCallback() {
    clearTimeout(this._timer);
    this._resize?.disconnect();
  }

  // Every minute, just after the clock changes
  _tick() {
    clearTimeout(this._timer);
    this._render();
    this._timer = setTimeout(() => this._tick(), MINUTE - (Date.now() % MINUTE) + 50);
  }

  _measure() {
    if (this._slots?.length && this._$(".chart").clientWidth !== this._width) this._renderChart();
  }

  // ----------------------------------------------------------------- render
  _render() {
    if (!this._hass || !this._config) return;
    if (!this._built || this._builtLang !== this._lang) this._build();
    this._$("ha-card").classList.toggle("dark", Boolean(this._hass.themes?.darkMode));

    const { buy, sell } = this._sensors();
    const state = this._hass.states[buy];
    this._now = Math.floor(Date.now() / MINUTE) * MINUTE;
    const sold = new Map(readPrices(this._hass.states[sell]).map((s) => [s.start, s.price]));
    this._slots = readPrices(state).map((s) => ({ ...s, sell: sold.get(s.start) ?? null }));
    const ahead = this._slots.filter((s) => s.end > this._now);
    if (!ahead.length) this._slots = [];
    this._$(".body").hidden = !ahead.length;
    this._html("message", ahead.length ? "" : this._messageHtml(buy, state));
    if (!ahead.length) return;

    // Cheap and expensive are relative to the prices that are still to come
    const sorted = ahead.map((s) => s.price).sort((a, b) => a - b);
    const varies = sorted.at(-1) - sorted[0] >= MIN_SPREAD;
    const cheap = sorted[Math.floor(sorted.length * 0.25)];
    const dear = sorted[Math.floor(sorted.length * 0.75)];
    this._level = (price) => (!varies ? "mid" : price <= cheap ? "low" : price >= dear ? "high" : "mid");
    this._varies = varies;
    this._current = ahead[0].start <= this._now ? ahead[0] : null;
    this._shown = this._slots.filter((s) => s.end > Math.floor(this._now / QUARTER) * QUARTER - HISTORY);
    this._until = this._slots.at(-1).end;

    this._renderNow(ahead);
    this._renderPlan();
    this._renderChart();
  }

  _build() {
    if (!this.shadowRoot) this.attachShadow({ mode: "open" });
    this._last = {};
    this.shadowRoot.innerHTML = `
      <style>${STYLE}</style>
      <ha-card>
        ${this._config.title ? `<div class="title">${esc(this._config.title)}</div>` : ""}
        <div data-part="message"></div>
        <div class="body">
          <div data-part="now"></div>
          <div class="chart" data-part="chart"></div>
          <input class="slider" type="range" min="0" step="1" aria-label="${this._t("Moment")}">
          <div class="row"><b class="when"></b><span class="read"></span></div>
          <div class="legend" data-part="legend"></div>
          <div class="note muted" data-part="note"></div>
          <div class="plan">
            <div class="choices" data-part="devices" role="group" aria-label="${this._t("Device")}"></div>
            <div class="choices" data-part="deadlines" role="group" aria-label="${this._t("Finished by")}"></div>
            <div data-part="answer" aria-live="polite"></div>
          </div>
        </div>
      </ha-card>`;
    this._$(".slider").addEventListener("input", (ev) => this._pick(Number(ev.target.value)));
    const point = (ev) => {
      const box = this._$(".chart").getBoundingClientRect();
      const from = this._shown[0].start;
      const at = from + ((ev.clientX - box.left - LEFT) / (box.width - LEFT)) * (this._until - from);
      const index = this._shown.findIndex((s) => s.end > at);
      this._pick(index < 0 ? this._shown.length - 1 : index);
    };
    this._$(".chart").addEventListener("pointerdown", point);
    this._$(".chart").addEventListener("pointermove", point);
    this._$(".plan").addEventListener("click", (ev) => {
      const { choice, index } = ev.target.closest("button")?.dataset || {};
      if (!choice) return;
      this[choice] = Number(index);
      this._render();
    });
    this._built = true;
    this._builtLang = this._lang;
  }

  _messageHtml(buy, state) {
    const [title, text] = buy
      ? [
          "No electricity prices available right now.",
          "{sensor} has no prices for this moment. The card continues as soon as they are back.",
        ]
      : ["No price sensor found.", "Choose one in this card's settings, or in the settings of Home Energy Monitor."];
    const sensor = esc(state?.attributes.friendly_name || buy);
    return `<b>${this._t(title)}</b><div class="muted">${this._t(text, { sensor })}</div>`;
  }

  _renderNow(ahead) {
    const now = this._current;
    const level = now && this._level(now.price);
    const later = ahead.find((s) => s !== now && (this._level(s.price) === "low") !== (level === "low"));
    const next = !this._varies
      ? this._t("Prices hardly vary")
      : level === "low"
        ? this._t("Cheap until {time}", { time: this._when(later ? later.start : this._until) })
        : later
          ? this._t("Next cheap period: {time}", { time: this._when(later.start) })
          : "";
    const sell = now?.sell == null ? "" : this._t("Export pays {price}", { price: this._money(now.sell, 3) });
    this._html(
      "now",
      `<div class="row"><div class="now">${now ? this._money(now.price, 3) : "–"} <small>${this._t("per kWh now")}</small></div>
        <div class="level ${level || ""}">${level ? this._t(LEVELS[level]) : ""}</div></div>
      <div class="row muted"><span>${next}</span><span>${sell}</span></div>`
    );
  }

  // ------------------------------------------------------------------- plan
  _renderPlan() {
    const now = this._now;
    const device = this._devices[this._device];
    const { duration, kwh } = device;
    const deadlines = DEADLINES.map((hour) => (hour == null ? null : nextHour(now, hour)));
    const deadline = deadlines[this._deadline] ?? Infinity;
    const best = findBest(this._slots, now, duration, Math.min(deadline, this._until));
    const nowPrice = averagePrice(this._slots, now, now + duration);
    const saving = best && nowPrice != null ? (nowPrice - best.price) * kwh : Infinity;
    const start = best && saving < MIN_SAVING ? now : best?.start;
    this._plan = best && { start, end: start + duration };

    let answer;
    let detail;
    if (now + duration > deadline) {
      answer = this._t("Not possible by {time}", { time: clock(deadline) });
      detail = this._t("It takes {duration}. If you start now, it is done {time}.", {
        duration: this._length(duration), time: this._when(now + duration),
      });
    } else if (!best) {
      answer = this._t("Not enough known prices");
      detail = this._t("It takes {duration}, and prices are only known until {time}.", {
        duration: this._length(duration), time: this._when(this._until),
      });
    } else {
      const isNow = start === now;
      const cost = this._money((isNow ? nowPrice : best.price) * kwh, 2);
      const text = isNow
        ? best.start === now
          ? "About {cost}; waiting won't make it cheaper."
          : "About {cost}; waiting saves less than 1 cent."
        : nowPrice == null
          ? "About {cost}."
          : "About {cost} instead of {other} now.";
      answer = isNow ? this._t("Start now") : this._t("Start at {time}", { time: `${clock(start)} ${this._day(start)}` });
      detail = `${this._t("Done {time}.", { time: this._when(start + duration) })} ${this._t(text, {
        cost, other: nowPrice == null ? "" : this._money(nowPrice * kwh, 2),
      })}`;
    }

    const buttons = (choice, names) =>
      names
        .map((name, i) => `<button data-key="${i}" data-choice="${choice}" data-index="${i}" aria-pressed="${i === this[choice]}">${esc(name)}</button>`)
        .join("");
    const deviceName = (d) => (d.own ? d.name : this._t(d.name) + (d.name === "Car" ? `, ${d.kwh} kWh` : ""));
    this._html("devices", buttons("_device", this._devices.map(deviceName)));
    this._html("deadlines", buttons("_deadline", deadlines.map((d) =>
      d == null ? this._t("Any time") : this._t("By {time}", { time: clock(d) })
    )));
    this._html("answer", `<div class="answer">${answer}</div><div class="muted">${detail}</div>`);
    this._html(
      "note",
      this._until > midnight(now, 1)
        ? ""
        : this._t(
            "Tomorrow's prices aren't known yet; they usually arrive between 14:00 and 17:00. The plan only uses prices until {time}.",
            { time: clock(this._until) }
          )
    );
  }

  // ------------------------------------------------------------------ chart
  _renderChart() {
    const slots = this._shown;
    const from = slots[0].start;
    this._width = this._$(".chart").clientWidth;
    const W = Math.max(200, this._width);
    const H = 190, TOP = 24, BOTTOM = 168;
    const x = (ms) => LEFT + ((ms - from) / (this._until - from)) * (W - LEFT);
    const prices = slots.flatMap((s) => (s.sell == null ? [s.price] : [s.price, s.sell]));
    const min = Math.min(0, ...prices) * 1.08;
    const max = Math.max(0.01, ...prices) * 1.08;
    const y = (price) => BOTTOM - ((price - min) / (max - min)) * (BOTTOM - TOP);
    const n = (value) => value.toFixed(1);

    let svg = "";
    const step = niceStep(max - min);
    for (let k = Math.ceil(min / step); k * step <= max; k++)
      svg += `<line class="grid" x1="${LEFT}" x2="${W}" y1="${n(y(k * step))}" y2="${n(y(k * step))}"/>
        <text x="${LEFT - 6}" y="${n(y(k * step) + 4)}" text-anchor="end">${this._money(k * step, step < 0.01 ? 3 : 2)}</text>`;

    // A label that stays inside the chart; the ones that come first have priority
    const taken = [];
    const label = (ms, text, attributes, room = taken) => {
      const half = text.length * 3.2 + 2;
      const at = Math.min(W - half, Math.max(LEFT + half - 8, x(ms)));
      if (room.some(([a, b]) => at + half > a && at - half < b)) return "";
      room.push([at - half - 4, at + half + 4]);
      return `<text x="${n(at)}" text-anchor="middle" ${attributes}>${text}</text>`;
    };

    if (this._plan) {
      const { start, end } = this._plan;
      const box = `x="${n(x(start))}" width="${n(x(end) - x(start))}" style="fill:var(--low)"`;
      svg += `<rect ${box} y="${TOP - 4}" height="${BOTTOM - TOP + 4}" opacity=".25"/><rect ${box} y="${TOP - 6}" height="3"/>`;
      const text = start === this._now ? this._t("start now") : this._t("start {time}", { time: clock(start) });
      svg += label((start + end) / 2, text, 'class="start" y="12"', []);
    }
    for (const s of slots) {
      const width = Math.max(0.5, x(s.end) - x(s.start) - 0.6);
      const top = y(Math.max(0, s.price));
      svg += `<rect class="bar" x="${x(s.start).toFixed(2)}" y="${n(top)}" width="${width.toFixed(2)}" height="${n(
        Math.max(1, y(Math.min(0, s.price)) - top)
      )}" style="fill:var(--${this._level(s.price)})" opacity="${s.end <= this._now ? 0.35 : 1}"/>`;
    }
    if (min < 0) svg += `<line x1="${LEFT}" x2="${W}" y1="${n(y(0))}" y2="${n(y(0))}" style="stroke:var(--secondary-text-color)"/>`;

    // The export price, interrupted where it is unknown
    let line = "";
    slots.forEach((s, i) => {
      const before = slots[i - 1];
      if (s.sell != null)
        line += `${before?.sell != null && before.end === s.start ? "L" : "M"}${n(x((s.start + s.end) / 2))} ${n(y(s.sell))}`;
    });
    if (line)
      svg += `<path d="${line}" fill="none" style="stroke:var(--card-background-color, #fff)" stroke-width="4"/>
        <path d="${line}" fill="none" style="stroke:var(--export)" stroke-width="1.8"/>`;

    const tomorrow = midnight(this._now, 1);
    const hourLabels = [[this._now, this._t("now")]];
    if (tomorrow < this._until) {
      svg += `<line x1="${n(x(tomorrow))}" x2="${n(x(tomorrow))}" y1="${TOP}" y2="${BOTTOM}" style="stroke:var(--secondary-text-color)" stroke-dasharray="2 3"/>`;
      hourLabels.push([tomorrow, this._t("tomorrow")]);
    }
    for (const { start } of slots) if (/^(06|12|18):00$/.test(clock(start))) hourLabels.push([start, clock(start)]);
    for (const [ms, text] of hourLabels) svg += label(ms, text, `y="${H - 5}"`);

    svg += `<line class="marker" y1="${TOP}" y2="${BOTTOM}" style="stroke:var(--primary-text-color)" stroke-width="1.5"/>`;
    this._x = x;
    this._html("chart", `<svg viewBox="0 0 ${W} ${H}" height="${H}" role="img" aria-label="${this._t("Price per quarter-hour")}">${svg}</svg>`);

    const color = (level, text) => `<span><i style="background:var(--${level})"></i>${this._t(text)}</span>`;
    this._html(
      "legend",
      (this._varies ? color("low", "cheapest 25%") + color("mid", "normal") + color("high", "most expensive 25%") : "") +
        (line ? `<span><i class="line" style="background:var(--export)"></i>${this._t("what you get for export")}</span>` : "")
    );
    this._renderPicked();
  }

  _pick(index) {
    const slot = this._shown[index];
    this._picked = slot === this._current ? null : slot.start;
    this._renderPicked();
  }

  // The marker, the slider and the prices of the chosen quarter-hour
  _renderPicked() {
    const slots = this._shown;
    let index = slots.findIndex((s) => s.start === this._picked);
    if (index < 0) {
      this._picked = null; // it has left the chart
      index = slots.findIndex((s) => s.end > this._now); // now, or the first known quarter-hour after it
    }
    const s = slots[index];
    const center = this._x((s.start + s.end) / 2);
    const marker = this._$(".marker");
    marker.setAttribute("x1", center);
    marker.setAttribute("x2", center);

    const time = `${clock(s.start)}–${clock(s.end)} ${this._day(s.start)}`;
    const slider = this._$(".slider");
    slider.max = slots.length - 1;
    slider.value = index;
    slider.setAttribute("aria-valuetext", time);
    // The thumb is 16px wide; this keeps it right under the marker
    const half = (this._x(slots[0].end) - LEFT) / 2;
    slider.style.marginLeft = `${LEFT + half - 8}px`;
    slider.style.width = `calc(100% - ${LEFT + 2 * half - 16}px)`;

    this._$(".when").textContent = time;
    this._$(".read").textContent = [
      this._t("use {price}", { price: this._money(s.price, 3) }),
      s.sell == null ? "" : this._t("export {price}", { price: this._money(s.sell, 3) }),
    ].filter(Boolean).join(" · ");
  }
}

if (!customElements.get("home-price-card")) {
  customElements.define("home-price-card", HomePriceCard);
  window.customCards = window.customCards || [];
  window.customCards.push({
    type: "home-price-card",
    name: "Home Price Card",
    description: "Electricity prices per quarter-hour, and the cheapest moment to run an appliance.",
    preview: true,
  });
  console.info(`HOME-PRICE-CARD v${VERSION}`);
}
