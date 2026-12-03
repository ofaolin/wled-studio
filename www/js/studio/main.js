// WLED Studio — studio page: popups, header controls, startup
// Ported from the v1 single-page app (www/index.html). Classic script: the
// studio files share one global scope and load in order (see studio.html).
"use strict";
// ---------- popups lock the page behind them ----------
// iOS Safari scrolls the page under a modal <dialog> until something inside it
// is tapped. While any popup is open the page is pinned in place (position:
// fixed at its current scroll offset) and restored when the last one closes.
let lockedY = null;
function syncScrollLock() {
  const anyOpen = !!document.querySelector("dialog[open]");
  if (anyOpen && lockedY === null) {
    lockedY = scrollY;
    Object.assign(document.body.style, { position: "fixed", top: -lockedY + "px", left: "0", right: "0" });
  } else if (!anyOpen && lockedY !== null) {
    Object.assign(document.body.style, { position: "", top: "", left: "", right: "" });
    scrollTo(0, lockedY); lockedY = null;
  }
}
const dlgObserver = new MutationObserver(syncScrollLock);
document.querySelectorAll("dialog").forEach(d => dlgObserver.observe(d, { attributes: true, attributeFilter: ["open"] }));

// ---------- header & send bar ----------
function renderPower() {
  const b = $("#power"); b.classList.toggle("on", power); b.setAttribute("aria-pressed", String(!!power));
  b.innerHTML = POWER_ICON + `<span>${power ? "On" : "Off"}</span>`;
}
const POWER_ICON = `<svg class="icon" aria-hidden="true" width="16" height="16" viewBox="0 0 16 16" fill="currentColor" shape-rendering="crispEdges"><path d="M7 1h2v7H7zM3 2h1v1H3zM12 2h1v1h-1zM2 3h2v1H2zM12 3h2v1h-2zM1 4h2v2H1zM13 4h2v2h-2zM1 6h2v4H1zM13 6h2v4h-2zM2 10h2v1H2zM12 10h2v1h-2zM2 11h3v1H2zM11 11h3v1h-3zM3 12h10v1H3zM5 13h6v1H5z"/></svg>`;
$("#power").onclick = async () => { try { await api("/json/state", { on: !power }); power = !power; renderPower(); } catch (e) { status(e.message, true); } };
let briT;
$("#bri").oninput = e => { clearTimeout(briT); briT = setTimeout(() => api("/json/state", { bri: +e.target.value }).catch(() => {}), 80); };
$("#tt").onchange = e => api("/json/state", { transition: Math.round((+e.target.value || 0) * 10) }).catch(() => {});
$("#send").onclick = send;
$("#auto").onchange = e => { autoSend = e.target.checked; if (autoSend && dirty) send(); renderSendState(); };
$("#undo").onclick = undo;
$("#grab").onclick = async () => { if (!confirmDiscard()) return; mark(true); await importState(); status("Your build now matches the lights"); };
addEventListener("keydown", e => {
  if ((e.metaKey || e.ctrlKey) && e.key === "z" && !e.shiftKey && !/INPUT|SELECT|TEXTAREA/.test(document.activeElement.tagName)) { e.preventDefault(); undo(); }
});
addEventListener("beforeunload", e => { if (dirty) e.preventDefault(); });

// ---------- startup ----------
function renderAll() { renderList(); renderEditor(); drawBuild(); renderDraft(); }
async function importState() {
  const st = await api("/json/state");
  L = (st.seg || []).filter(s => s.stop > s.start).map(norm);
  devSegs = (st.seg || []).length;
  focus = clamp(st.mainseg ?? 0, 0, Math.max(0, L.length - 1)); checked.clear();
  power = st.on; $("#bri").value = st.bri; $("#tt").value = (st.transition ?? 7) / 10; renderPower(); setPlaying(st.on ? st.pl : -1);
  dirty = false; sentSnap = L.map(x => JSON.stringify(x)); renderSendState(); renderAll();
}
async function start() {
  showStartupError(null);
  renderPaints(); renderCells(); connectWs();
  try {
    const info = await api("/json/info");
    renderPowerChip(info);
    COUNT = info.leds.count; MAXSEG = info.leds.maxseg || 32;
    document.title = (info.name ? info.name + " · " : "") + "WLED Studio";
    // effect + palette names and settings: from the cache unless the firmware changed
    const key = [info.ver, info.vid, info.fxcount, info.palcount].join("|");
    let meta = cache.meta && cache.meta.key === key && cache.meta.eff ? cache.meta : null;
    if (!meta) { meta = { key, eff: await api("/json/eff"), fxd: await api("/json/fxdata"), pal: await api("/json/pal") }; cacheSet("meta", meta); }
    FX = meta.eff; FXM = meta.fxd; PAL = meta.pal;
    EFFECTS = FX.map((n, i) => [n, i]).filter(([n]) => n && n !== "RSVD" && n !== "-").sort((a, b) => a[1] === 0 ? -1 : b[1] === 0 ? 1 : a[0].localeCompare(b[0]));
    WledSim.setEffects(FX); WledSim.setColorMode(colorMode);
    if (cache.gamma) setGamma(cache.gamma);
    if (meta.palx) { simPalx = meta.palx; WledSim.setPalettes(meta.palx); }
    if (cache.presets) presets = cache.presets;          // last seen; refreshed below before any save
    if (cache.store) store = normStore(cache.store);
    const savedDraft = cache.draft, savedEff = cache.eff;
    lastPmt = info.fs?.pmt ?? null;
    await importState();
    if (savedDraft?.dirty && savedDraft.L?.length) {
      L = savedDraft.L.map(norm); focus = clamp(savedDraft.focus || 0, 0, L.length - 1);
      dirty = true; renderAll(); renderSendState();
    }
    if (savedEff && !savedEff.pl && savedEff.frames?.length) eff = { ...effDefault(), ...savedEff };
    renderCells(); renderStoreViews();
    status(savedDraft?.dirty && savedDraft.L?.length ? "Restored your unsent draft from last time. Send to lights when ready, or Copy lights to start over" : `${info.name || "WLED"} · ${COUNT} LEDs · WLED ${info.ver}`);
    // the rest, in the background (still one request at a time)
    const okStore = await loadStore();
    await loadPresets();
    renderStoreViews();
    if (!okStore) status("Couldn't load favorites/folders from the controller; showing the last ones seen", true);
    try { const cfg = await api("/cfg.json"); const g = cfg.light?.gc?.col || 1; if (g !== cache.gamma) { setGamma(g); cacheSet("gamma", g); drawBuild(); } } catch {}
    if (!meta.palx) await loadPalettes(meta);
    started = true;
  } catch (e) {
    if (e.poweredOff) { setPoweredOff(true); return; }
    status("Can't reach WLED (" + e.message + ")", true);
    if (!COUNT) showStartupError(e);
  }
}

// ---------- v2 additions ----------
let started = false, simPalx = null;

// The outlet went off (or came back) while the page is open: same banner as at startup, no
// background requests while off, and a fresh start (the unsent draft is kept) when it's back.
function setPoweredOff(off) {
  if (off === studioPoweredOff) return;
  studioPoweredOff = off;
  if (off) {
    dropWs(); renderLivePause();   // dropWs skips onclose, so update the live label here
    showStartupError(poweredOffError());
    status(`${CTL_NAME || "The controller"} is powered off`);
  } else {
    showStartupError(null);
    status("Power is back. Loading…");
    start();
  }
}
// server status pushes (SSE): the outlet's state, without waiting for a request to fail
if (SERVER_MODE && CID) import(new URL("js/sse.js", location.href).href).then(({ subscribe }) => subscribe("status", s => {
  if (!s || s.id !== CID) return;
  if (s.power === "off" || (!s.online && s.outlet?.state === "off")) setPoweredOff(true);
  else if (s.online && s.power !== "booting") setPoweredOff(false);
})).catch(() => {});

// Startup failed before anything loaded: say why, with a way forward (never a blank page).
function showStartupError(e) {
  const box = $("#startup-error"); if (!box) return;
  document.body.classList.toggle("studio-unreachable", !!e);
  if (!e) { box.hidden = true; return; }
  const off = !!e.poweredOff;
  box.hidden = false;
  if (CTL_UNKNOWN) {
    box.querySelector("[data-title]").textContent = "This controller isn't in the studio";
    box.querySelector("[data-msg]").textContent = "It may have been removed. Pick another one on the dashboard, or add it in Settings.";
    box.querySelector("[data-power]").hidden = true; $("#startup-retry").hidden = true;
    box.querySelector('a[href="index.html"]')?.classList.add("btn-primary");
    $("#status").textContent = "No controller with this id"; $("#status").classList.remove("err");
    document.body.classList.add("studio-unknown");
    return;
  }
  box.querySelector("[data-msg]").textContent = off
    ? "Its outlet is switched off. Turn it on to start the controller (it takes a few seconds to boot)."
    : "The controller didn't answer: " + e.message + ". Check that it's plugged in and on the Wi-Fi.";
  box.querySelector("[data-title]").textContent = off ? `${CTL_NAME || "This controller"} is powered off` : `Can't reach ${CTL_NAME || "the controller"}`;
  box.querySelector("[data-power]").hidden = !(SERVER_MODE && CID);
}
$("#startup-retry")?.addEventListener("click", () => { status("Connecting…"); start(); });
$("#startup-power")?.addEventListener("click", async e => {
  const b = e.currentTarget; b.setAttribute("aria-busy", "true"); b.disabled = true;
  status("Turning the controller on…");
  try {
    const r = await fetch("/api/controllers/" + encodeURIComponent(CID) + "/power", { method: "POST", headers: { "Content-Type": "application/json" }, body: '{"on":true}' });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(d.error || "HTTP " + r.status);
    studioPoweredOff = false;
    await start();
  } catch (err) { status("Couldn't turn it on: " + err.message, true); }
  finally { b.removeAttribute("aria-busy"); b.disabled = false; }
});

// The build, for the embedded layout view (www/js/layout/ attaches to #studio-layout):
//   studioBuild.getLayers()  → copy of the layers (WLED segments: start/stop/grp/spc/of/col/fx/…)
//   studioBuild.count        → LEDs on the controller
//   studioBuild.onChange(fn) → called (rAF-batched) whenever the build changes; returns an unsubscribe
//   studioBuild.colors(tSec?) → [[r,g,b]|null] per LED as the build strip shows it (gamma applied)
//   studioBuild.live()       → latest live-view RGB bytes from the lights (Uint8Array) or null
//   studioBuild.onLive(fn)   → called on each live frame
//   studioBuild.controllerId, studioBuild.mount (the element to render into)
//   studioBuild.replaceLayers(list) → replace the build (undoable); .maxseg; .status(msg, err)
const buildListeners = new Set(), liveListeners = new Set();
function notifyBuild() { for (const fn of buildListeners) { try { fn(window.studioBuild); } catch (e) { console.warn(e); } } }
function notifyLive() { for (const fn of liveListeners) { try { fn(frame); } catch (e) { console.warn(e); } } }
window.studioBuild = {
  getLayers: () => structuredClone(L),
  get count() { return COUNT; },
  get focus() { return focus; },
  get animating() { return animate || !!effPrev; },
  controllerId: CID,
  mount: $("#studio-layout"),
  onChange(fn) { buildListeners.add(fn); return () => buildListeners.delete(fn); },
  onLive(fn) { liveListeners.add(fn); return () => liveListeners.delete(fn); },
  live: () => frame,
  get maxseg() { return MAXSEG; },
  get ready() { return !!COUNT; },
  /** replace every layer (undoable): [{ n, start, stop, col: [[r,g,b]] , ... }] */
  replaceLayers(list) {
    mark(true);
    L = list.map(o => newLayer(o)); focus = 0; checked.clear();
    renderAll(); changed();
  },
  status: (msg, err) => status(msg, err),
  colors(t) {
    if (!COUNT) return [];
    if (effPrev) { const mix = effMixer(effPrev.e, (performance.now() - effPrev.t0) / 1000)[2], P = effPrev.e.block + effPrev.e.gap; return Array.from({ length: COUNT }, (_, p) => gam(mix(p % P))); }
    if (animate) { const fr = WledSim.render(L, COUNT, t ?? (performance.now() - t0) / 1000); return fr.map(c => c && gam(c)); }
    return Array.from({ length: COUNT }, (_, p) => gam(buildColorAt(p)));
  },
};

// Real WLED effect previews: the wasm engine replaces window.WledSim when it's available.
// Loaded guarded: effects.js (already loaded) stays the fallback.
async function loadWasmSim() {
  const fallback = window.WledSim;
  try {
    await import(new URL("engine/wledsim-wasm.js", location.href).href);
    if (window.WledSim?.ready) await window.WledSim.ready;
  } catch (e) { window.WledSim = fallback; return; }
  if (!window.WledSim || window.WledSim === fallback) return;
  if (FX.length) { WledSim.setEffects(FX); WledSim.setColorMode(colorMode); }
  if (simPalx) WledSim.setPalettes(simPalx);
  drawBuild(); if (typeof renderPalbar === "function") renderPalbar();
}

// Controller name / WLED UI link (server mode), then start
const CTL_NAME_EL = $("#ctlname");
let CTL_NAME = qhost || "", CTL_UNKNOWN = false;
(async () => {
  if (SERVER_MODE && !CID) {      // studio.html without ?c=: open the first controller, or go to the dashboard
    try {
      const r = await fetch("/api/controllers"); const d = await r.json();
      const list = (d.controllers || []).slice().sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
      location.replace(list.length ? "studio.html?c=" + encodeURIComponent(list[0].id) : "index.html");
    } catch { location.replace("index.html"); }
    return;
  }
  if (SERVER_MODE) {
    try {
      const r = await fetch("/api/controllers"); const d = await r.json();
      const c = (d.controllers || []).find(x => x.id === CID);
      if (c) {
        CTL_NAME = c.name; CTL_NAME_EL.textContent = c.name;
        document.documentElement.style.setProperty("--ctl", c.color || "#6aa8ff");
        $("#wledui").href = "http://" + c.host + "/";
      } else if (r.ok) { CTL_NAME_EL.textContent = "Unknown controller"; CTL_UNKNOWN = true; }
    } catch {}
  } else CTL_NAME_EL.textContent = qhost;
  start();
  loadWasmSim();
})();
