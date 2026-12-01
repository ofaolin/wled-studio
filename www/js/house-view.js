// Dashboard "House view": a layout drawn with every controller's live lights.
//
//   const hv = createHouseView(el, { controllers: () => list, status: id => Status|undefined });
//   hv.refresh()          // controllers/statuses changed: re-evaluate who streams
//   hv.reload()           // the layouts changed on the server
//
// Live frames come from live-hub.js, so the cards' mini strips and this view
// share ONE websocket per controller. Streaming pauses while the view is
// off-screen or the tab is hidden.
import { api } from "./api.js";
import { subscribe } from "./sse.js";
import { icon, esc, h } from "./ui.js";
import { watchLive } from "./live-hub.js";
import { LayoutView } from "./layout/view.js";
import { normalizeLayout } from "./layout/model.js";

const LS_PICK = "wledStudio:houseLayout", LS_HIDE = "wledStudio:houseInviteHidden";
const lsGet = k => { try { return localStorage.getItem(k); } catch { return null; } };
const lsSet = (k, v) => { try { v == null ? localStorage.removeItem(k) : localStorage.setItem(k, v); } catch {} };

export function createHouseView(el, { controllers = () => [], status = () => null } = {}) {
  let list = null, layout = null, view = null, visible = false, loadSeq = 0;
  const watchers = new Map();      // controllerId → watcher
  el.classList.add("house");
  el.hidden = true;

  const ctl = id => controllers().find(c => c.id === id);
  const ledCount = id => status(id)?.info?.leds?.count || 0;

  async function reload() {
    const seq = ++loadSeq;
    try { list = (await api.layouts.list()).layouts; }
    catch (e) { if (seq === loadSeq && !layout) renderError(e); return; }
    if (seq !== loadSeq) return;
    if (!list.length) { setLayout(null); renderEmpty(); return; }
    const want = lsGet(LS_PICK);
    const pick = list.find(l => l.id === want) || list.slice().sort((a, b) => String(b.updatedAt || "").localeCompare(String(a.updatedAt || "")))[0];
    await show(pick.id, seq);
  }

  async function show(id, seq = ++loadSeq) {
    let full;
    try { full = normalizeLayout(await api.layouts.get(id)); }
    catch (e) { if (seq === loadSeq) renderError(e); return; }
    if (seq !== loadSeq) return;
    renderFrame();
    setLayout(full);
  }

  function setLayout(l) {
    layout = l;
    if (!l) { for (const w of watchers.values()) w.close(); watchers.clear(); view?.destroy(); view = null; return; }
    // one watcher per controller in the layout
    const ids = new Set(l.runs.map(r => r.controllerId).filter(Boolean));
    for (const [id, w] of watchers) if (!ids.has(id)) { w.close(); watchers.delete(id); view?.clearFrames(id); }
    for (const id of ids) if (!watchers.has(id)) {
      const w = watchLive(id, {
        onFrame: f => { if (w.wanted) view?.setFrame(id, f, ledCount(id)); },
        onMode: m => { if (m !== "live") view?.clearFrames(id); renderLegend(); },
      });
      watchers.set(id, w);
    }
    view.setOptions({ controllerColors: Object.fromEntries(controllers().map(c => [c.id, c.color])) });
    view.setLayout(l);
    view.fit();
    refresh();
  }

  /** controllers/statuses changed */
  function refresh() {
    if (!layout) { if (list && !list.length && !el.classList.contains("house-invite")) renderEmpty(); return; }
    for (const [id, w] of watchers) {
      const s = status(id);
      const want = visible && !document.hidden && !!s?.online && s.state?.on !== false && !!ctl(id);
      w.want(want);
      if (!want) view?.clearFrames(id);
    }
    renderLegend();
  }

  /* ------------------------------------------------------------ rendering */
  function renderFrame() {
    if (el.querySelector(".house-stage")) { renderHead(); return; }
    el.hidden = false;
    el.className = "card house";
    el.innerHTML = `
      <div class="card-head house-head">
        <span class="px-label" id="house-h">House view</span>
        <span class="house-pick"></span>
        <span class="spacer"></span>
        <a class="btn btn-xs btn-ghost" data-edit>${icon("edit")}<span>Edit layout</span></a>
      </div>
      <div class="house-stage"><div class="house-canvas"></div></div>
      <div class="house-legend" aria-live="polite"></div>`;
    el.setAttribute("aria-labelledby", "house-h");
    view?.destroy();
    view = new LayoutView(el.querySelector(".house-canvas"), { panZoom: false, showPaths: true, padding: 18, bg: null });
    view.canvas.style.touchAction = "auto";
    view.setMode("live");
    new ResizeObserver(() => view?.fit()).observe(el.querySelector(".house-stage"));
    io.observe(el.querySelector(".house-stage"));
    el.querySelector(".house-legend").addEventListener("click", e => {
      const b = e.target.closest("[data-take]"); if (b) watchers.get(b.dataset.take)?.take();
    });
    renderHead();
  }
  function renderHead() {
    const pick = el.querySelector(".house-pick"); if (!pick) return;
    if (list && list.length > 1) {
      pick.innerHTML = `<label class="sr-only" for="house-sel">Layout</label><select id="house-sel" class="select select-sm">${list.map(l =>
        `<option value="${esc(l.id)}"${l.id === layout?.id || l.id === lsGet(LS_PICK) ? " selected" : ""}>${esc(l.name || "Untitled")}</option>`).join("")}</select>`;
      pick.querySelector("select").onchange = e => { lsSet(LS_PICK, e.target.value); show(e.target.value); };
    } else pick.innerHTML = list?.[0] ? `<span class="house-name truncate">${esc(list[0].name || "Untitled")}</span>` : "";
    const id = layout?.id || list?.[0]?.id;
    el.querySelector("[data-edit]").href = "layout.html" + (id ? "?id=" + encodeURIComponent(id) : "");
  }
  function renderLegend() {
    const box = el.querySelector(".house-legend"); if (!box || !layout) return;
    renderHead();
    const items = [...watchers.keys()].map(id => {
      const c = ctl(id), s = status(id), w = watchers.get(id);
      if (!c) return `<span class="hl-item"><span class="mini-dot" style="background:#5d6574"></span><span class="dim">Removed controller</span></span>`;
      const [st, label] = !s ? ["unknown", "checking…"] : !s.online ? (c.outlet && s.outlet?.state === "off" ? ["off", "powered off"] : ["offline", "offline"])
        : s.state?.on === false ? ["off", "lights off"]
        : w.mode === "live" ? ["online", "live"] : w.mode === "elsewhere" ? ["warn", "watched elsewhere"]
        : w.mode === "error" ? ["error", "no live view"] : ["booting", "connecting…"];
      return `<span class="hl-item" title="${esc(c.name)}: ${esc(label)}"><span class="mini-dot" style="background:${esc(c.color || "#6aa8ff")}"></span><b class="truncate">${esc(c.name)}</b>
        <span class="hl-state" data-state="${st}">${esc(label)}</span>${w.mode === "elsewhere" && st === "warn" ? `<button class="btn btn-xs btn-subtle" type="button" data-take="${esc(id)}">Watch here</button>` : ""}</span>`;
    });
    box.innerHTML = items.join("") || `<span class="dim small">This layout has no lights mapped to a controller yet.</span>`;
  }
  function renderEmpty() {
    if (lsGet(LS_HIDE) || !controllers().length) { el.hidden = true; el.innerHTML = ""; return; }
    el.hidden = false;
    el.className = "card house house-invite";
    el.innerHTML = `
      <div class="house-invite-art" aria-hidden="true">${icon("layout", { size: 32 })}</div>
      <div class="house-invite-text"><b>See the whole house at once</b>
        <span>Draw your roofline, tree and windows, and watch every controller's lights live on one picture.</span></div>
      <div class="house-invite-actions">
        <a class="btn btn-sm btn-primary" href="layout.html">${icon("plus")}<span>Create a layout</span></a>
        <button class="icon-btn icon-btn-sm ghost" type="button" data-hide aria-label="Hide this suggestion" title="Hide">${icon("x")}</button>
      </div>`;
    el.querySelector("[data-hide]").onclick = () => { lsSet(LS_HIDE, "1"); el.hidden = true; };
  }
  function renderError(e) {
    el.hidden = false;
    el.className = "card house";
    el.innerHTML = `<div class="card-body"><div class="callout callout-bad">${icon("warning")}<div>Couldn't load the house view: ${esc(e.message)}
      <div class="callout-actions"><button class="btn btn-xs" type="button" data-retry>${icon("refresh")}<span>Try again</span></button></div></div></div></div>`;
    el.querySelector("[data-retry]").onclick = () => reload();
  }

  const io = new IntersectionObserver(es => { visible = es.some(e => e.isIntersecting); refresh(); }, { rootMargin: "40px" });
  document.addEventListener("visibilitychange", refresh);
  subscribe("layouts", () => reload());

  reload();
  return { refresh, reload, get layout() { return layout; } };
}
