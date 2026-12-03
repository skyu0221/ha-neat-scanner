/* Neat scanner: browse the saved scans, grouped by scan batch. Plain web component, no dependencies. */
const STYLE = `
:host { display: block; height: 100%; background: var(--primary-background-color); color: var(--primary-text-color);
  font-family: var(--paper-font-body1_-_font-family, Roboto, sans-serif); }
.bar { display: flex; align-items: center; gap: 12px; height: 56px; padding: 0 16px; box-sizing: border-box;
  background: var(--app-header-background-color, var(--primary-color)); color: var(--app-header-text-color, #fff); }
.bar h1 { flex: 1; margin: 0; font-size: 20px; font-weight: 400; }
.bar select, .bar button { font: inherit; padding: 6px 10px; border-radius: 6px; border: 1px solid rgba(255,255,255,.5);
  background: transparent; color: inherit; cursor: pointer; }
.bar option { color: #000; }
main { padding: 16px; height: calc(100% - 56px); overflow: auto; box-sizing: border-box; }
.hint { color: var(--secondary-text-color); font-size: 13px; margin: 0 0 12px; }
section { margin-bottom: 24px; }
h2 { font-size: 15px; font-weight: 500; margin: 0 0 8px; }
h2 span { color: var(--secondary-text-color); font-weight: 400; margin-left: 8px; }
.grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(150px, 1fr)); gap: 10px; }
.card { background: var(--card-background-color, #fff); border-radius: 8px; overflow: hidden; cursor: pointer;
  box-shadow: var(--ha-card-box-shadow, 0 1px 3px rgba(0,0,0,.25)); }
.card .img { height: 210px; display: flex; align-items: flex-start; justify-content: center; background: #eee; overflow: hidden; }
.card img { width: 100%; height: auto; display: block; }
.card .pdf { align-self: center; font-size: 36px; }
.card .cap { padding: 4px 8px; font-size: 12px; color: var(--secondary-text-color); display: flex; justify-content: space-between; }
.more { display: block; margin: 8px auto 24px; padding: 8px 20px; font: inherit; border-radius: 6px; cursor: pointer;
  border: 1px solid var(--divider-color); background: var(--card-background-color); color: var(--primary-text-color); }
.empty { text-align: center; color: var(--secondary-text-color); margin-top: 64px; }
.lb { position: fixed; inset: 0; background: rgba(0,0,0,.88); z-index: 9; display: flex; align-items: center; justify-content: center; }
.lb img { max-width: 92vw; max-height: 92vh; background: #fff; }
.lb button { position: absolute; background: rgba(255,255,255,.2); color: #fff; border: 0; border-radius: 50%; width: 44px; height: 44px;
  font-size: 22px; cursor: pointer; }
.lb .x { top: 16px; right: 16px; } .lb .p { left: 16px; top: 50%; } .lb .n { right: 16px; top: 50%; }
.lb .info { position: absolute; bottom: 12px; left: 0; right: 0; text-align: center; color: #fff; font-size: 13px; }
.lb a { color: #fff; margin-left: 12px; }
`;

class NeatScansPanel extends HTMLElement {
  constructor() {
    super();
    this.attachShadow({ mode: "open" });
    this._batches = [];
    this._total = 0;
    this._entry = null;
    this._flat = [];
  }

  set hass(hass) {
    const first = !this._hass;
    this._hass = hass;
    if (this._menu) this._menu.hass = hass;
    if (first) {
      this._build();
      this._load(true);
    }
  }

  set narrow(narrow) {
    this._narrow = narrow;
    if (this._menu) this._menu.narrow = narrow;
  }

  set panel(_panel) {}

  _build() {
    const root = this.shadowRoot;
    root.innerHTML = `<style>${STYLE}</style>
      <div class="bar"><span id="menu"></span><h1>Scans</h1><select id="entry" hidden></select>
        <button id="refresh">Refresh</button></div>
      <main><p class="hint" id="hint"></p><div id="list"></div><button class="more" id="more" hidden>Show older scans</button></main>`;
    this._menu = document.createElement("ha-menu-button");
    this._menu.hass = this._hass;
    this._menu.narrow = this._narrow;
    root.getElementById("menu").appendChild(this._menu);
    root.getElementById("refresh").onclick = () => this._load(true);
    root.getElementById("more").onclick = () => this._load(false);
    root.getElementById("entry").onchange = (ev) => {
      this._entry = ev.target.value;
      this._load(true);
    };
    this._onKey = (ev) => {
      if (!this._lb) return;
      if (ev.key === "Escape") this._close();
      if (ev.key === "ArrowLeft") this._step(-1);
      if (ev.key === "ArrowRight") this._step(1);
    };
    window.addEventListener("keydown", this._onKey);
  }

  disconnectedCallback() {
    if (this._onKey) window.removeEventListener("keydown", this._onKey);
  }

  async _load(reset) {
    if (reset) {
      this._batches = [];
      this._total = 0;
    }
    const root = this.shadowRoot;
    try {
      const res = await this._hass.callWS({
        type: "neat_scanner/scans", entry_id: this._entry || undefined, offset: this._batches.length, limit: 20,
      });
      this._entry = res.entry_id;
      this._batches = this._batches.concat(res.batches);
      this._total = res.total;
      this._saveDir = res.save_dir;
      const sel = root.getElementById("entry");
      sel.hidden = res.entries.length < 2;
      sel.replaceChildren(...res.entries.map((e) => {
        const o = document.createElement("option");
        o.value = e.entry_id; o.textContent = e.title; o.selected = e.entry_id === res.entry_id;
        return o;
      }));
      this._render();
    } catch (err) {
      root.getElementById("list").textContent = "Cannot load the scans: " + (err.message || err.code || err);
    }
  }

  _render() {
    const root = this.shadowRoot;
    const list = root.getElementById("list");
    const fmt = new Intl.DateTimeFormat(this._hass.locale?.language, { dateStyle: "medium", timeStyle: "medium" });
    root.getElementById("hint").textContent = `${this._saveDir} · ${this._total} scan${this._total === 1 ? "" : "s"}`;
    this._flat = [];
    if (!this._batches.length) {
      list.innerHTML = '<div class="empty">No saved scans found in this directory yet.</div>';
    } else {
      list.replaceChildren(...this._batches.map((b) => {
        const sec = document.createElement("section");
        const h = document.createElement("h2");
        h.textContent = fmt.format(new Date(b.time));
        const sub = document.createElement("span");
        sub.textContent = `${b.files.length} file${b.files.length === 1 ? "" : "s"}`;
        h.appendChild(sub);
        const grid = document.createElement("div");
        grid.className = "grid";
        b.files.forEach((f, i) => {
          const idx = this._flat.push({ f, b, i }) - 1;
          const card = document.createElement("div");
          card.className = "card";
          const box = document.createElement("div");
          box.className = "img";
          if (f.thumb) {
            const img = document.createElement("img");
            img.loading = "lazy"; img.src = f.thumb; img.alt = f.name;
            box.appendChild(img);
          } else {
            const pdf = document.createElement("span");
            pdf.className = "pdf"; pdf.textContent = "PDF";
            box.appendChild(pdf);
          }
          const cap = document.createElement("div");
          cap.className = "cap";
          const left = document.createElement("span"); left.textContent = f.ext === "pdf" ? "PDF" : `Page ${i + 1}`;
          const right = document.createElement("span"); right.textContent = (f.size / 1024 / 1024).toFixed(2) + " MB";
          cap.append(left, right);
          card.append(box, cap);
          card.onclick = () => this._open(idx);
          grid.appendChild(card);
        });
        sec.append(h, grid);
        return sec;
      }));
    }
    root.getElementById("more").hidden = this._batches.length >= this._total;
  }

  _open(idx) {
    const item = this._flat[idx];
    if (item.f.ext === "pdf") { window.open(item.f.url, "_blank"); return; }
    this._idx = idx;
    if (!this._lb) {
      const lb = document.createElement("div");
      lb.className = "lb";
      lb.innerHTML = '<img><button class="x">✕</button><button class="p">‹</button><button class="n">›</button><div class="info"></div>';
      lb.onclick = (ev) => { if (ev.target === lb) this._close(); };
      lb.querySelector(".x").onclick = () => this._close();
      lb.querySelector(".p").onclick = () => this._step(-1);
      lb.querySelector(".n").onclick = () => this._step(1);
      this.shadowRoot.appendChild(lb);
      this._lb = lb;
    }
    const lb = this._lb;
    lb.querySelector("img").src = item.f.url;
    const info = lb.querySelector(".info");
    info.textContent = `${item.f.name}  (${idx + 1} of ${this._flat.length})`;
    const a = document.createElement("a");
    a.href = item.f.url; a.target = "_blank"; a.textContent = "Open original";
    info.appendChild(a);
  }

  _step(d) {
    const next = this._idx + d;
    if (next >= 0 && next < this._flat.length && this._flat[next].f.ext !== "pdf") this._open(next);
  }

  _close() {
    if (this._lb) { this._lb.remove(); this._lb = null; }
  }
}

customElements.define("neat-scans-panel", NeatScansPanel);
