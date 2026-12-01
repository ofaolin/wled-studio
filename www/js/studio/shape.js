// Studio ↔ layouts: when a layout contains this controller, show the build and
// the live lights on the drawn shape (#studio-layout), and offer "Layers from
// layout sections". ES module on top of the classic studio scripts; it only
// talks to them through window.studioBuild (js/studio/main.js).
//
// Strip / Shape is remembered per controller. The build view is animated with
// the same previews as the build strip (studioBuild.colors(t): the wasm engine
// or effects.js); the live view reuses the studio's own websocket frames
// (studioBuild.onLive), so no second socket is opened to the controller.
import { LayoutView } from "../layout/view.js";
import { normalizeLayout, layoutBounds } from "../layout/model.js";
import { confirmDialog, esc } from "../ui.js";

const SB = window.studioBuild;
const CID = SB?.controllerId;
const LS = k => "wledStudio:studioShape:" + k + ":" + CID;
const lsGet = k => { try { return localStorage.getItem(LS(k)); } catch { return null; } };
const lsSet = (k, v) => { try { localStorage.setItem(LS(k), v); } catch {} };
const $ = s => document.querySelector(s);
const hexRgb = h => { const m = /^#?([0-9a-f]{6})$/i.exec(h || ""); if (!m) return [255, 150, 60]; const v = parseInt(m[1], 16); return [v >> 16, (v >> 8) & 255, v & 255]; };

let layouts = [], layout = null, mode = "strip", liveView = null, buildView = null, raf = 0, lastT = 0, buf = null;
const mount = SB?.mount;

if (SB && CID && mount) init();

async function init() {
  try {
    const r = await fetch("/api/layouts", { headers: { Accept: "application/json" } });
    if (!r.ok) return;
    const d = await r.json();
    layouts = (d.layouts || []).filter(l => (l.controllers || []).includes(CID));
  } catch { return; }
  if (!layouts.length) return;
  const want = lsGet("layout");
  await pick((layouts.find(l => l.id === want) || layouts[0]).id);
  addToggle();
  addSectionsButton(); updateSectionsButton();
  setMode(lsGet("mode") || "shape");
  // the layout may change in the designer while the studio is open
  import("../sse.js").then(({ subscribe }) => subscribe("layouts", e => { if (!e?.id || e.id === layout?.id) pick(layout?.id || layouts[0].id, true); })).catch(() => {});
}

async function pick(id, quiet) {
  let full;
  try {
    const r = await fetch("/api/layouts/" + encodeURIComponent(id), { headers: { Accept: "application/json" } });
    if (!r.ok) throw new Error("HTTP " + r.status);
    full = normalizeLayout(await r.json());
  } catch (e) { if (!quiet) SB.status("Couldn't load the layout (" + e.message + ")", true); return; }
  // only this controller's runs, fitted tight (the rest of the house is on the dashboard)
  const runs = full.runs.filter(r => r.controllerId === CID);
  layout = { ...full, background: null, runs };
  lsSet("layout", id);
  sizeViews();
  if (liveView) { liveView.setLayout(layout); liveView.fit(); }
  if (buildView) { buildView.setLayout(layout); buildView.fit(); }
  renderHead();
  updateSectionsButton();
  if (mode === "shape") paintBuild(true);
}

/* ------------------------------------------------------------- views */
function build() {
  mount.innerHTML = `
    <div class="sl-head">
      <span class="px-label">Shape</span>
      <span class="sl-pick"></span>
      <span class="grow"></span>
      <a class="sl-edit" href="#">Edit layout</a>
    </div>
    <div class="sl-views">
      <figure class="sl-view"><figcaption>On the lights now</figcaption><div class="sl-canvas" data-live></div></figure>
      <figure class="sl-view"><figcaption>Your build</figcaption><div class="sl-canvas" data-build></div></figure>
    </div>`;
  const opts = { panZoom: false, padding: 14, bg: null, showPaths: true };
  liveView = new LayoutView(mount.querySelector("[data-live]"), opts);
  buildView = new LayoutView(mount.querySelector("[data-build]"), opts);
  for (const v of [liveView, buildView]) { v.canvas.style.touchAction = "auto"; v.setMode(v === liveView ? "live" : "preview"); v.setLayout(layout); }
  const ro = new ResizeObserver(() => { sizeViews(); liveView?.fit(); buildView?.fit(); });
  ro.observe(mount);
  sizeViews();
  SB.onLive(f => { if (mode === "shape" && f) liveView?.setFrame(CID, f, SB.count); });
  SB.onChange(() => { if (mode === "shape") paintBuild(true); });
  renderHead();
}
// as tall as the drawing needs at this width (a roofline is wide and low, a tree tall)
function sizeViews() {
  const box = mount.querySelector(".sl-canvas"); if (!box || !layout?.runs.length) return;
  const b = layoutBounds(layout, undefined, { includeBackground: false });
  if (!b || b.empty || !b.w) return;
  const w = box.clientWidth || mount.clientWidth / 2, hpx = Math.round(Math.min(340, Math.max(140, (w - 28) * (b.h / b.w) + 40)));
  mount.style.setProperty("--sl-h", hpx + "px");
}
function renderHead() {
  const box = mount.querySelector(".sl-pick"); if (!box || !layout) return;
  box.innerHTML = layouts.length > 1
    ? `<select aria-label="Layout">${layouts.map(l => `<option value="${esc(l.id)}"${l.id === layout.id ? " selected" : ""}>${esc(l.name)}</option>`).join("")}</select>`
    : `<span class="sl-name">${esc(layout.name)}</span>`;
  box.querySelector("select")?.addEventListener("change", e => pick(e.target.value));
  mount.querySelector(".sl-edit").href = "layout.html?id=" + encodeURIComponent(layout.id);
}

function paintBuild(force) {
  if (!buildView || !SB.ready) return;
  const n = SB.count, cols = SB.colors();
  if (!buf || buf.length !== n * 3) buf = new Uint8Array(n * 3);
  for (let p = 0; p < n; p++) { const c = cols[p]; buf[p * 3] = c ? c[0] : 0; buf[p * 3 + 1] = c ? c[1] : 0; buf[p * 3 + 2] = c ? c[2] : 0; }
  buildView.setFrame(CID, buf, n);
  if (force) loop();
}
// ~30 fps while the build animates and the shape is on screen
function loop() {
  if (raf) return;
  const tick = ts => {
    raf = 0;
    if (mode !== "shape" || !SB.animating) return;
    raf = requestAnimationFrame(tick);
    if (document.hidden || ts - lastT < 33) return;
    lastT = ts; paintBuild(false);
  };
  raf = requestAnimationFrame(tick);
}

/* ---------------------------------------------------- Strip / Shape */
function addToggle() {
  const head = $("#stage .vhead"); if (!head) return;
  const seg = document.createElement("span");
  seg.className = "segmented sl-toggle"; seg.setAttribute("role", "group"); seg.setAttribute("aria-label", "Show the lights as");
  seg.innerHTML = `<button type="button" data-m="strip" title="Show the lights as a strip">Strip</button><button type="button" data-m="shape" title="Show the lights on the shape drawn in the layout">Shape</button>`;
  seg.addEventListener("click", e => { const b = e.target.closest("[data-m]"); if (b) { setMode(b.dataset.m); lsSet("mode", b.dataset.m); } });
  head.insertBefore(seg, $("#livetake") || null);
}
function setMode(m) {
  mode = m === "shape" ? "shape" : "strip";
  document.querySelectorAll(".sl-toggle [data-m]").forEach(b => b.setAttribute("aria-pressed", String(b.dataset.m === mode)));
  if (mode === "shape" && !liveView) build();
  mount.hidden = mode !== "shape";
  document.body.classList.toggle("studio-shape", mode === "shape");
  if (mode === "shape") {
    liveView.fit(); buildView.fit();
    const f = SB.live(); if (f) liveView.setFrame(CID, f, SB.count);
    paintBuild(true);
  }
}

/* ------------------------------------------- layers from layout sections */
function sectionLayers() {
  if (!layout) return [];
  const out = [];
  for (const s of layout.sections || []) {
    if (s.controllerId !== CID) continue;
    const col = hexRgb(s.color);
    for (const [a, b] of s.ranges || []) {
      const start = Math.max(0, a), stop = Math.min(SB.count || b, b);
      if (stop > start) out.push({ n: s.name, start, stop, col: [col, [0, 0, 0], [0, 0, 0]] });
    }
  }
  return out;
}
function addSectionsButton() {
  const row = $("#openpat")?.parentElement; if (!row) return;
  const b = document.createElement("button");
  b.id = "fromsections"; b.type = "button"; b.hidden = true;
  b.title = "Make one layer per section of the layout (named after the section, in its color)";
  b.innerHTML = `<span class="lg">From layout sections…</span><span class="sh">Sections…</span>`;
  b.onclick = fromSections;
  row.insertBefore(b, $("#add"));
}
function updateSectionsButton() { const b = $("#fromsections"); if (b) b.hidden = !(layout?.sections || []).some(s => s.controllerId === CID && s.ranges?.length); }
async function fromSections() {
  if (!SB.ready) return SB.status("Wait for the controller to answer first", true);
  const list = sectionLayers();
  if (!list.length) return SB.status(`The layout “${layout?.name || ""}” has no sections on this controller`, true);
  if (list.length > SB.maxseg) return SB.status(`The sections make ${list.length} layers; this controller allows ${SB.maxseg}`, true);
  const cur = SB.getLayers().length, names = [...new Set(list.map(x => x.n))];
  const ok = await confirmDialog({
    title: "Replace your layers?",
    message: `Your build's ${cur} layer${cur === 1 ? "" : "s"} will be replaced by ${list.length} from the sections of “${layout.name}” (${names.slice(0, 4).join(", ")}${names.length > 4 ? "…" : ""}). You can undo this.`,
    confirmLabel: "Replace layers",
  });
  if (!ok) return;
  SB.replaceLayers(list);
  SB.status(`${list.length} layer${list.length === 1 ? "" : "s"} from the layout's sections. Send to lights when ready`);
}
