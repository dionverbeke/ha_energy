/*
 * Home Daylight Card — day length through the year, for your home's location.
 * Everything is calculated in the browser; no internet or extra sensors needed.
 *   type: custom:home-daylight-card
 */
(() => {
  const NL = {
    "Day length": "Daglengte", Sunrise: "Zonsopkomst", Sunset: "Zonsondergang", "Highest sun": "Hoogste zon",
    "Play the year": "Speel het jaar af", Pause: "Pauze", Today: "Vandaag", "Day of the year": "Dag van het jaar",
    "same as today": "even lang als vandaag", "longer than today": "langer dan vandaag",
    "shorter than today": "korter dan vandaag", "per day": "per dag", Daylight: "Daglicht", Twilight: "Schemering",
    "Longest day": "Langste dag", "Shortest day": "Kortste dag",
    "Sunrise and sunset through the year": "Zonsopkomst en zonsondergang door het jaar",
    "Set your home's location in Home Assistant first.": "Stel eerst de locatie van je huis in Home Assistant in.",
  };
  const DAY = 86400000;
  const YEAR_SECONDS = 15; // how long playing the whole year takes
  const RAD = Math.PI / 180;
  const sin = (d) => Math.sin(d * RAD);
  const cos = (d) => Math.cos(d * RAD);

  // Sun times in minutes after local midnight; noonUtc is 12:00 UTC on that day
  const sunDay = (noonUtc, lat, lon, offset) => {
    const d = noonUtc / DAY + 2440587.5 - 2451545;
    const g = 357.529 + 0.98560028 * d;
    const q = 280.459 + 0.98564736 * d;
    const l = q + 1.915 * sin(g) + 0.02 * sin(2 * g);
    const declination = Math.asin(sin(23.439) * sin(l)) / RAD;
    const ascension = Math.atan2(cos(23.439) * sin(l), cos(l)) / RAD;
    const equation = ((((q - ascension + 180) % 360) + 360) % 360) - 180;
    const noon = 720 - 4 * (lon + equation) + offset;
    const half = (altitude) => {
      const c = (sin(altitude) - sin(lat) * sin(declination)) / (cos(lat) * cos(declination));
      return (4 * Math.acos(Math.max(-1, Math.min(1, c)))) / RAD;
    };
    const light = half(-0.833); // the sun's edge at the horizon, as in weather reports
    const dusk = half(-6);
    return {
      date: noonUtc, rise: noon - light, set: noon + light, dawn: noon - dusk, dusk: noon + dusk,
      length: 2 * light, height: 90 - Math.abs(lat - declination),
    };
  };

  const STYLE = `
    :host { display: block; }
    ha-card { padding: 14px 16px; color: var(--primary-text-color); font-variant-numeric: tabular-nums; }
    .row { display: flex; justify-content: space-between; align-items: baseline; flex-wrap: wrap; gap: 2px 8px; }
    .big { font-size: 26px; font-weight: 600; line-height: 1.2; }
    .date { font-size: 16px; font-weight: 600; }
    .muted { font-size: 13px; color: var(--secondary-text-color); }
    .legend { display: flex; gap: 14px; margin: 10px 0 6px; font-size: 12px; }
    .legend i { display: inline-block; width: 10px; height: 10px; margin-right: 5px; border-radius: 2px; }
    svg { display: block; width: 100%; overflow: visible; cursor: pointer; touch-action: pan-y; }
    svg text { fill: var(--secondary-text-color); font-size: 11px; }
    svg .hour { fill: var(--primary-text-color); stroke: var(--ha-card-background, var(--card-background-color, #fff)); stroke-width: 3px; stroke-linejoin: round; paint-order: stroke; }
    /* The thumb is 16px wide: 8px extra on both sides keeps it right under the marker */
    input { appearance: none; -webkit-appearance: none; display: block; width: calc(100% + 16px); height: 28px; margin: 2px -8px 0; cursor: pointer;
      background: linear-gradient(rgba(127,127,127,.4) 0 0) center / calc(100% - 16px) 4px no-repeat; }
    input::-webkit-slider-thumb { -webkit-appearance: none; width: 16px; height: 16px; border-radius: 50%; background: #ff9800; }
    input::-moz-range-thumb { width: 16px; height: 16px; border: 0; border-radius: 50%; background: #ff9800; }
    .facts { display: grid; grid-template-columns: repeat(3, 1fr); gap: 8px; margin-top: 6px; font-size: 12px; color: var(--secondary-text-color); }
    .facts b { display: block; font-size: 16px; font-weight: 600; color: var(--primary-text-color); }
    .buttons { display: flex; gap: 8px; margin-top: 12px; }
    button { font: inherit; color: inherit; border: 0; border-radius: 8px; min-height: 36px; padding: 0 14px; cursor: pointer; background: rgba(127,127,127,.18); }
    button:focus-visible, input:focus-visible { outline: 2px solid var(--primary-color, #03a9f4); outline-offset: 2px; }
  `;

  class HomeDaylightCard extends HTMLElement {
    static getStubConfig() {
      return {};
    }

    static getConfigForm() {
      return { schema: [{ name: "title", selector: { text: {} } }] };
    }

    setConfig(config) {
      this._config = config || {};
      this._key = undefined;
      if (this._hass) this.hass = this._hass;
    }

    getCardSize() {
      return 7;
    }

    getGridOptions() {
      return { columns: 12, min_columns: 6, rows: "auto" };
    }

    set hass(hass) {
      this._hass = hass;
      if (!this._config) return;
      const { latitude, longitude, time_zone: zone } = hass.config;
      this._lang = hass.locale?.language || hass.language || "en";
      // Today's date at home, which can differ from the browser's
      const today = new Intl.DateTimeFormat("en-CA", { timeZone: zone }).format(new Date());
      const key = [latitude, longitude, zone, this._lang, today].join("|");
      if (key === this._key) return;
      this._key = key;
      this._calculate(latitude, longitude, zone, today);
      this._build();
    }

    connectedCallback() {
      this._observer = new ResizeObserver(() => this._draw());
      this._observer.observe(this);
    }

    disconnectedCallback() {
      this._observer?.disconnect();
      this._stop();
    }

    _t(s) {
      return this._lang.startsWith("nl") ? NL[s] || s : s;
    }

    _calculate(lat, lon, zone, today) {
      const year = Number(today.slice(0, 4));
      const parts = new Intl.DateTimeFormat("en-US", {
        timeZone: zone, hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric",
      });
      const offset = (ms) => {
        const p = Object.fromEntries(parts.formatToParts(ms).map((x) => [x.type, Number(x.value)]));
        return (Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute) - ms) / 60000;
      };
      this._days = [];
      if (lat == null || lon == null) return;
      for (let ms = Date.UTC(year, 0, 1, 12); new Date(ms).getUTCFullYear() === year; ms += DAY)
        this._days.push(sunDay(ms, lat, lon, offset(ms)));
      this._today = this._days.findIndex((d) => new Date(d.date).toISOString().startsWith(today));
      this._picked = this._today;
    }

    _clock(minutes) {
      const m = (Math.round(minutes) + 1440) % 1440;
      return `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
    }

    _duration(minutes) {
      const m = Math.round(minutes);
      const hour = this._lang.startsWith("nl") ? "u" : "h";
      return m < 60 ? `${m} min` : `${Math.floor(m / 60)} ${hour} ${String(m % 60).padStart(2, "0")} min`;
    }

    _date(day, options = { day: "numeric", month: "long" }) {
      return new Date(day.date).toLocaleDateString(this._lang, { ...options, timeZone: "UTC" });
    }

    _build() {
      this._stop();
      if (!this.shadowRoot) this.attachShadow({ mode: "open" });
      if (!this._days.length) {
        this.shadowRoot.innerHTML = `<style>${STYLE}</style><ha-card>${this._t("Set your home's location in Home Assistant first.")}</ha-card>`;
        return;
      }
      const byLength = [...this._days].sort((a, b) => a.length - b.length);
      const extreme = (label, day) =>
        `<span>${this._t(label)}: ${this._date(day)}, ${this._duration(day.length)}</span>`;
      this.shadowRoot.innerHTML = `<style>${STYLE}</style>
        <ha-card>
          <div class="row"><span class="muted" id="title"></span><span class="date" id="date"></span></div>
          <div class="row"><span class="big" id="length"></span><span class="muted" id="change"></span></div>
          <div class="muted" id="compare"></div>
          <div class="legend muted"><span><i style="background:#e5a823"></i>${this._t("Daylight")}</span><span><i style="background:#7986cb"></i>${this._t("Twilight")}</span></div>
          <div id="chart"></div>
          <input type="range" min="0" max="${this._days.length - 1}" step="1" aria-label="${this._t("Day of the year")}">
          <div class="facts">
            <div>${this._t("Sunrise")}<b id="rise"></b></div>
            <div>${this._t("Sunset")}<b id="set"></b></div>
            <div>${this._t("Highest sun")}<b id="height"></b></div>
          </div>
          <div class="buttons"><button id="play"></button><button id="today">${this._t("Today")}</button></div>
          <div class="row muted" style="margin-top:12px">${extreme("Shortest day", byLength[0])}${extreme("Longest day", byLength.at(-1))}</div>
        </ha-card>`;
      const $ = (this._$ = (id) => this.shadowRoot.getElementById(id));
      $("title").textContent = this._config.title || this._t("Day length");
      this._slider = this.shadowRoot.querySelector("input");
      this._slider.addEventListener("input", () => this._pick(Number(this._slider.value)));
      $("today").addEventListener("click", () => this._pick(this._today));
      $("play").addEventListener("click", () => (this._frame ? this._stop() : this._play()));
      const point = (ev) => {
        if (!ev.buttons) return;
        const box = $("chart").getBoundingClientRect();
        this._pick(Math.floor(((ev.clientX - box.left) / box.width) * this._days.length));
      };
      $("chart").addEventListener("pointerdown", point);
      $("chart").addEventListener("pointermove", point);
      this._stop();
      this._draw();
    }

    _pick(i) {
      this._stop();
      this._picked = Math.max(0, Math.min(this._days.length - 1, i));
      this._update();
    }

    _play() {
      const from = this._picked;
      const start = performance.now();
      const step = (now) => {
        const passed = Math.floor(((now - start) / 1000 / YEAR_SECONDS) * this._days.length);
        this._picked = (from + passed) % this._days.length;
        this._update();
        if (passed >= this._days.length) return this._pick(from);
        this._frame = requestAnimationFrame(step);
      };
      this._frame = requestAnimationFrame(step);
      this._$("play").textContent = this._t("Pause");
    }

    _stop() {
      cancelAnimationFrame(this._frame);
      this._frame = undefined;
      const button = this.shadowRoot?.getElementById("play");
      if (button) button.textContent = this._t("Play the year");
    }

    // The chart itself only changes with the width; the marker moves separately
    _draw() {
      const box = this.shadowRoot?.getElementById("chart");
      const W = box?.clientWidth;
      if (!W || !this._days.length) return;
      const H = 210, bottom = 188, top = 6;
      const x = (i) => (i / this._days.length) * W;
      const y = (minutes) => bottom - (Math.max(0, Math.min(1440, minutes)) / 1440) * (bottom - top);
      const line = (field) => this._days.map((d, i) => `${x(i + 0.5).toFixed(1)} ${y(d[field]).toFixed(1)}`);
      const area = (upper, lower) => `M${line(upper).join("L")}L${line(lower).reverse().join("L")}Z`;
      const hours = [6, 12, 18]
        .map((h) => `<line x1="0" x2="${W}" y1="${y(h * 60)}" y2="${y(h * 60)}" stroke="var(--primary-text-color)" opacity=".2"/>
          <text class="hour" x="3" y="${y(h * 60) - 4}">${String(h).padStart(2, "0")}:00</text>`)
        .join("");
      const months = this._days
        .map((d, i) => ({ d, i }))
        .filter(({ d }) => new Date(d.date).getUTCDate() === 1)
        .map(({ d, i }) => `<text x="${x(i + 15)}" y="${H - 6}" text-anchor="middle">${this._date(d, { month: W < 380 ? "narrow" : "short" })}</text>`)
        .join("");
      const now = x(this._today + 0.5);
      box.innerHTML = `<svg viewBox="0 0 ${W} ${H}" height="${H}" role="img" aria-label="${this._t("Sunrise and sunset through the year")}">
        <rect x="0" y="${top}" width="${W}" height="${bottom - top}" rx="4" fill="#3949ab" opacity=".22"/>
        <path d="${area("dusk", "dawn")}" fill="#7986cb" opacity=".45"/>
        <path d="${area("set", "rise")}" fill="#ffb300" opacity=".75"/>
        ${hours}${months}
        <line x1="${now}" x2="${now}" y1="${top}" y2="${bottom}" stroke="var(--primary-text-color)" stroke-dasharray="2 3" opacity=".7"/>
        <line id="marker" y1="${top}" y2="${bottom}" stroke="var(--primary-text-color)" stroke-width="2"/>
        <circle id="up" r="4" fill="var(--primary-text-color)"/><circle id="down" r="4" fill="var(--primary-text-color)"/>
      </svg>`;
      this._x = x;
      this._y = y;
      this._update();
    }

    _update() {
      const $ = this._$;
      const day = this._days[this._picked];
      const before = this._days[(this._picked + this._days.length - 1) % this._days.length];
      const difference = Math.round(day.length - this._days[this._today].length);
      const change = (day.length - before.length) * 60;
      $("length").textContent = this._duration(day.length);
      $("date").textContent = this._date(day);
      $("compare").textContent = difference
        ? `${this._duration(Math.abs(difference))} ${this._t(difference > 0 ? "longer than today" : "shorter than today")}`
        : this._t("same as today");
      const seconds = Math.round(Math.abs(change));
      $("change").textContent = `${!seconds ? "" : change < 0 ? "−" : "+"}${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")} min ${this._t("per day")}`;
      $("rise").textContent = this._clock(day.rise);
      $("set").textContent = this._clock(day.set);
      $("height").textContent = `${Math.round(day.height)}°`;
      this._slider.value = this._picked;
      this._slider.setAttribute("aria-valuetext", `${this._date(day)}, ${this._duration(day.length)}`);
      if (!$("marker")) return;
      const x = this._x(this._picked + 0.5);
      $("marker").setAttribute("x1", x);
      $("marker").setAttribute("x2", x);
      for (const [id, minutes] of [["up", day.rise], ["down", day.set]]) {
        $(id).setAttribute("cx", x);
        $(id).setAttribute("cy", this._y(minutes));
      }
    }
  }

  if (!customElements.get("home-daylight-card")) {
    customElements.define("home-daylight-card", HomeDaylightCard);
    window.customCards = window.customCards || [];
    window.customCards.push({
      type: "home-daylight-card",
      name: "Home Daylight Card",
      description: "Day length, sunrise and sunset through the year, with a slider and playback.",
      preview: true,
    });
  }
})();
