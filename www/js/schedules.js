// Schedules: list (grouped by time of day), enable toggles, editor sheet,
// run now, the next 7 days, recent log.
import { mountShell, setPageActions } from "./shell.js";
import { api } from "./api.js";
import { subscribe } from "./sse.js";
import { icon, esc, h, toast, fmt, withBusy, confirmDialog, openDialog, DAYS, DAYS_LONG, sliderFill } from "./ui.js";
import { daysText, triggerText, actionText, actionIcon, triggerIcon, seasonText } from "./schedule-util.js";
import { presetList, cachedPresets } from "./presets.js";

const main = mountShell({ page: "schedules", title: "Schedules", subtitle: "Run on the server, so they work with every browser closed." });
const newBtn = h("button", { class: "btn btn-primary", type: "button" }); newBtn.innerHTML = `${icon("plus")}<span>New schedule</span>`;
setPageActions([newBtn]);

main.insertAdjacentHTML("beforeend", `
  <div id="locwarn"></div>
  <div class="sched">
    <section aria-labelledby="sl-h"><h2 id="sl-h" class="sr-only">Your schedules</h2><div id="list" aria-busy="true"></div></section>
    <aside class="sched-side" aria-label="Upcoming and recent">
      <section class="card">
        <div class="card-head"><span class="px-label">Next 7 days</span></div>
        <div class="card-body" id="week"><div class="sk-block"></div></div>
      </section>
      <section class="card">
        <div class="card-head"><span class="px-label">Recent runs</span></div>
        <div class="card-body" id="log"><div class="sk-line" style="width:80%"></div></div>
      </section>
    </aside>
  </div>`);
const $ = s => main.querySelector(s);
let schedules = [], controllers = [], settings = null, upcoming = [], sun = null, loaded = false;

async function load() {
  try {
    const [s, c, st] = await Promise.all([api.schedules.list(), api.controllers.list(), api.settings.get().catch(() => null)]);
    schedules = s.schedules; controllers = c.controllers.slice().sort((a, b) => (a.order ?? 0) - (b.order ?? 0)); settings = st;
    loaded = true; renderList(); renderWarn();
    // names for preset actions (cached per controller; one controller at a time)
    const need = [...new Set(schedules.filter(x => x.action?.type === "preset").flatMap(x => x.controllers))];
    Promise.allSettled(need.map(id => presetList(id, { maxAgeMs: 300000 }))).then(() => { renderList(); renderWeek(); });
  } catch (e) {
    $("#list").setAttribute("aria-busy", "false");
    $("#list").innerHTML = `<div class="empty"><div class="empty-art">${icon("wifi-off", { size: 64 })}</div><div class="empty-title">Couldn't load schedules</div>
      <p class="empty-text">${esc(e.message)}</p><div class="empty-actions"><button class="btn" data-retry>${icon("refresh")}<span>Try again</span></button></div></div>`;
    $("#list [data-retry]").onclick = ev => withBusy(ev.currentTarget, load());
  }
  loadSide();
}
async function loadSide() {
  try { const r = await api.schedules.upcoming(7); upcoming = r.next; renderWeek(); } catch (e) { $("#week").innerHTML = `<p class="small bad">${esc(e.message)}</p>`; }
  try {
    const { entries } = await api.log(30);
    const runs = entries.filter(e => e.kind === "schedule" || e.scheduleId);
    $("#log").innerHTML = runs.length ? `<ul class="log-list">${runs.slice(0, 15).map(e => `<li><span class="status-dot" data-state="${e.ok ? "online" : "error"}"></span>
      <span class="grow"><span class="act-msg">${esc(e.msg)}</span><span class="act-at" style="display:block">${esc(fmt.dateTime(e.at))}</span></span></li>`).join("")}</ul>` : `<p class="small dim">Nothing has run yet.</p>`;
  } catch (e) { $("#log").innerHTML = `<p class="small bad">${esc(e.message)}</p>`; }
}
function renderWarn() {
  const needs = schedules.some(s => s.trigger?.type === "sun") && !settings?.location;
  $("#locwarn").innerHTML = needs ? `<div class="callout callout-warn" style="margin-bottom:var(--s5)">${icon("warning")}<div><b>Sunrise and sunset need your location.</b>
    Schedules that follow the sun won't run until it's set. <div class="callout-actions"><a class="btn btn-sm" href="settings.html#location">${icon("pin")}<span>Set location</span></a></div></div></div>` : "";
}

/* ---------------------------------------------------- list */
const minutesOf = s => {
  const t = s.trigger || {};
  if (t.type === "sun") return (t.event === "sunrise" ? 7 * 60 : 17 * 60) + (+t.offsetMin || 0);
  const [hh, mm] = String(t.time || "0:0").split(":").map(Number); return hh * 60 + mm;
};
const GROUPS = [["Morning", 300, 720], ["Afternoon", 720, 1020], ["Evening", 1020, 1320], ["Night", 1320, 1740]];
const groupOf = m => { const x = m < 300 ? m + 1440 : m; return GROUPS.find(([, a, b]) => x >= a && x < b)?.[0] || "Night"; };
const ctlName = id => controllers.find(c => c.id === id)?.name || "Removed controller";
const ctlDots = ids => ids.map(id => { const c = controllers.find(x => x.id === id); return `<span class="mini-dot" style="background:${esc(c?.color || "#5d6574")}"></span>`; }).join("");
const presetNameFor = s => ps => s.controllers.map(id => cachedPresets(id)?.list?.find(p => p.id === ps)?.name).find(Boolean);

function renderList() {
  const box = $("#list"); box.setAttribute("aria-busy", "false");
  if (!schedules.length) {
    box.innerHTML = `<div class="empty"><div class="empty-art">${icon("calendar", { size: 64 })}</div>
      <div class="empty-title">No schedules yet</div><p class="empty-text">Turn the lights on at sunset, play a scene on weekends, switch everything off at bedtime: the server does it even with every browser closed.</p>
      <div class="empty-actions"><button class="btn btn-primary" data-new>${icon("plus")}<span>New schedule</span></button></div></div>`;
    box.querySelector("[data-new]").onclick = () => openEditor();
    return;
  }
  const sorted = schedules.slice().sort((a, b) => minutesOf(a) - minutesOf(b));
  box.innerHTML = GROUPS.map(([g]) => {
    const items = sorted.filter(s => groupOf(minutesOf(s)) === g);
    if (!items.length) return "";
    return `<div class="sched-group"><span class="px-label">${g}</span><div class="list">${items.map(itemHtml).join("")}</div></div>`;
  }).join("");
}
function itemHtml(s) {
  const next = upcoming.find(u => u.scheduleId === s.id);
  const last = s.lastRun;
  return `<div class="sched-item${s.enabled ? "" : " is-disabled"}" data-id="${esc(s.id)}">
    <span class="sched-when" aria-hidden="true">${icon(triggerIcon(s.trigger))}</span>
    <div class="sched-text">
      <div class="sched-title"><b>${esc(s.name || "Untitled")}</b>${s.season ? `<span class="badge badge-outline" title="Only between these dates">${icon("calendar", { size: 16 })}${esc(seasonText(s.season))}</span>` : ""}</div>
      <div class="sched-meta">
        <span><b class="text-2" style="font-weight:600">${esc(triggerText(s.trigger))}</b> · ${esc(daysText(s.trigger?.days))}</span>
        <span>${icon(actionIcon(s.action))} ${esc(actionText(s.action, presetNameFor(s)))}</span>
        <span title="${esc(s.controllers.map(ctlName).join(", "))}">${ctlDots(s.controllers)} ${esc(s.controllers.length === 1 ? ctlName(s.controllers[0]) : s.controllers.length + " controllers")}</span>
      </div>
      <div class="sched-meta">
        ${s.enabled && next ? `<span>Next ${esc(fmt.dateTime(next.at))}</span>` : !s.enabled ? `<span>Paused</span>` : ""}
        ${last ? `<span class="sched-last ${last.ok ? "" : "bad"}" title="${esc(last.detail || "")}">${last.ok ? "Last ran" : "Failed"} ${esc(fmt.relTime(last.at))}${last.ok ? "" : ": " + esc(last.detail || "")}</span>` : ""}
      </div>
    </div>
    <div class="sched-end">
      <label class="sw-wrap"><input type="checkbox" class="switch" role="switch" data-toggle ${s.enabled ? "checked" : ""} aria-label="${esc((s.enabled ? "Pause " : "Enable ") + (s.name || "schedule"))}"></label>
      <button class="btn btn-sm btn-subtle" type="button" data-run>${icon("play")}<span>Run now</span></button>
      <button class="icon-btn icon-btn-sm ghost" type="button" data-edit aria-label="Edit ${esc(s.name)}">${icon("edit")}</button>
    </div></div>`;
}
$("#list").addEventListener("click", async e => {
  const row = e.target.closest("[data-id]"); if (!row) return;
  const s = schedules.find(x => x.id === row.dataset.id); if (!s) return;
  if (e.target.closest("[data-edit]")) return openEditor(s);
  const run = e.target.closest("[data-run]");
  if (run) {
    try { await withBusy(run, api.schedules.run(s.id)); toast(`Ran “${s.name}”`, { kind: "success" }); load(); }
    catch (err) { toast(`“${s.name}” failed: ${err.message}`, { kind: "error" }); }
  }
});
$("#list").addEventListener("change", async e => {
  const t = e.target.closest("[data-toggle]"); if (!t) return;
  const s = schedules.find(x => x.id === t.closest("[data-id]").dataset.id);
  const on = t.checked; s.enabled = on; t.setAttribute("aria-busy", "true"); t.disabled = true;
  t.closest(".sched-item").classList.toggle("is-disabled", !on);
  try { await api.schedules.update(s.id, { enabled: on }); toast(on ? `“${s.name}” is on` : `“${s.name}” paused`); loadSide(); }
  catch (err) { s.enabled = !on; t.checked = !on; t.closest(".sched-item").classList.toggle("is-disabled", on); toast(err.message, { kind: "error" }); }
  finally { t.removeAttribute("aria-busy"); t.disabled = false; }
});

/* ---------------------------------------------------- 7 days */
function renderWeek() {
  const days = [...Array(7)].map((_, i) => { const d = new Date(); d.setHours(0, 0, 0, 0); d.setDate(d.getDate() + i); return d; });
  $("#week").innerHTML = `<div class="week">${days.map(d => {
    const evs = upcoming.filter(u => new Date(u.at).toDateString() === d.toDateString());
    return `<div class="week-day"><span class="wd">${d.toDateString() === new Date().toDateString() ? "<b>Today</b>" : `<b>${DAYS[d.getDay()]}</b>${d.getDate()}`}</span>
      <div class="week-track">${evs.map(u => {
        const s = schedules.find(x => x.id === u.scheduleId); if (!s) return "";
        const t = new Date(u.at), pct = (t.getHours() * 60 + t.getMinutes()) / 1440 * 100;
        const label = `${s.name}: ${actionText(s.action, presetNameFor(s))} at ${fmt.time(t)}`;
        return `<span class="week-ev" tabindex="0" role="img" data-kind="${s.action?.type === "power" && !s.action.on ? "off" : "on"}" style="left:${pct.toFixed(2)}%" title="${esc(label)}" aria-label="${esc(label)}">${icon(actionIcon(s.action))}</span>`;
      }).join("")}</div></div>`;
  }).join("")}
  <div class="week-ticks"><span></span><div><span>12a</span><span>6a</span><span>12p</span><span>6p</span><span>12a</span></div></div></div>
  ${upcoming.length ? "" : `<p class="small dim" style="margin-top:8px">Nothing scheduled in the next 7 days.</p>`}`;
  if (loaded) renderList();
}

/* ---------------------------------------------------- editor */
function blank() {
  return { name: "", enabled: true, controllers: controllers.slice(0, 1).map(c => c.id), trigger: { type: "sun", event: "sunset", offsetMin: 0, days: [0, 1, 2, 3, 4, 5, 6] }, season: null, action: { type: "power", on: true } };
}
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
function openEditor(orig) {
  const s = structuredClone(orig || blank());
  if (!s.trigger.days) s.trigger.days = [0, 1, 2, 3, 4, 5, 6];
  const d = h("dialog", { class: "dialog sheet", "aria-labelledby": "se-t" });
  const mSel = (name, val) => `<select class="select" data-${name}-m aria-label="Month">${MONTHS.map((m, i) => `<option value="${i + 1}"${+val === i + 1 ? " selected" : ""}>${m}</option>`).join("")}</select>`;
  const [fm, fd] = (s.season?.from || "11-15").split("-"), [tm, td] = (s.season?.to || "01-10").split("-");
  d.innerHTML = `
    <div class="dialog-head"><h2 id="se-t">${orig ? "Edit schedule" : "New schedule"}</h2><button class="icon-btn ghost" type="button" data-close aria-label="Close">${icon("x")}</button></div>
    <div class="dialog-body stack gap-5">
      <div class="field"><label class="field-label" for="se-name">Name</label><input id="se-name" class="input" maxlength="60" placeholder="Evening lights" value="${esc(s.name)}"></div>
      <div class="field"><span class="field-label" id="se-ctl-l">Controllers</span>
        <div class="ctl-pick" role="group" aria-labelledby="se-ctl-l">${controllers.map(c => `<button type="button" class="chip" data-ctl="${esc(c.id)}" aria-pressed="${s.controllers.includes(c.id)}"><span class="swatch" style="background:${esc(c.color)}"></span><span>${esc(c.name)}</span></button>`).join("") || `<span class="small dim">Add a controller first.</span>`}</div></div>
      <div class="field"><span class="field-label" id="se-when-l">When</span>
        <div class="segmented" role="group" aria-labelledby="se-when-l" data-trig>
          <button type="button" data-v="time">${icon("clock")}Time</button><button type="button" data-v="sunrise">${icon("sunrise")}Sunrise</button><button type="button" data-v="sunset">${icon("sunset")}Sunset</button></div>
        <div data-time-f class="row wrap" style="margin-top:8px"><input type="time" class="input" style="max-width:160px" data-time value="${esc(s.trigger.time || "18:00")}" aria-label="Time"></div>
        <div data-sun-f class="row wrap" style="margin-top:8px">
          <div class="input-group" style="max-width:150px"><input type="number" class="input" min="0" max="240" step="5" data-off value="${Math.abs(+s.trigger.offsetMin || 0)}" aria-label="Offset in minutes"><span class="input-addon">min</span></div>
          <select class="select" style="max-width:200px" data-offdir aria-label="Before or after"><option value="-1"${(+s.trigger.offsetMin || 0) < 0 ? " selected" : ""}>before</option><option value="1"${(+s.trigger.offsetMin || 0) >= 0 ? " selected" : ""}>after</option></select>
          <span class="small dim" data-sun-name></span></div>
        <div data-sun-warn></div>
      </div>
      <div class="field"><span class="field-label" id="se-days-l">Days</span>
        <div class="day-chips" role="group" aria-labelledby="se-days-l">${[1, 2, 3, 4, 5, 6, 0].map(i => `<button type="button" class="chip" data-day="${i}" aria-label="${DAYS_LONG[i]}">${DAYS[i]}</button>`).join("")}</div>
        <div class="row wrap" style="margin-top:6px"><button type="button" class="btn btn-xs btn-ghost" data-days="0123456">Every day</button><button type="button" class="btn btn-xs btn-ghost" data-days="12345">Weekdays</button><button type="button" class="btn btn-xs btn-ghost" data-days="06">Weekends</button></div></div>
      <div class="field">
        <div class="form-row" style="min-height:0"><div class="form-row-text"><div class="form-row-title">Only part of the year</div><div class="form-row-sub">For a holiday season, e.g. Nov 15 – Jan 10.</div></div>
          <input type="checkbox" class="switch" role="switch" data-season-on aria-label="Only part of the year" ${s.season ? "checked" : ""}></div>
        <div class="form-grid" data-season-f ${s.season ? "" : "hidden"}>
          <div class="field"><span class="field-label">From</span><div class="row">${mSel("from", fm)}<input type="number" class="input" style="width:76px;flex:none" min="1" max="31" data-from-d value="${+fd}" aria-label="Day"></div></div>
          <div class="field"><span class="field-label">To</span><div class="row">${mSel("to", tm)}<input type="number" class="input" style="width:76px;flex:none" min="1" max="31" data-to-d value="${+td}" aria-label="Day"></div></div>
        </div></div>
      <div class="field"><span class="field-label" id="se-act-l">Do</span>
        <div class="segmented" role="group" aria-labelledby="se-act-l" data-act>
          <button type="button" data-v="on">${icon("power")}Turn on</button><button type="button" data-v="off">${icon("moon")}Turn off</button><button type="button" data-v="preset">${icon("play")}Preset</button><button type="button" data-v="brightness">${icon("sun")}Brightness</button></div>
        <div data-preset-f style="margin-top:8px"></div>
        <div data-bri-f class="row" style="margin-top:8px"><input type="range" class="slider" min="1" max="255" data-bri value="${s.action.bri ?? 128}" aria-label="Brightness"><output class="tnum small dim" style="width:40px;text-align:right"></output></div>
        <div class="field-hint" data-act-hint></div>
      </div>
      <div class="preview-line" data-preview aria-live="polite"></div>
      <p class="field-error" data-err role="alert" hidden></p>
    </div>
    <div class="dialog-foot">
      ${orig ? `<button class="btn btn-danger" type="button" data-del>${icon("trash")}<span>Delete</span></button><span class="spacer"></span>` : ""}
      <button class="btn btn-subtle" type="button" data-close>Cancel</button>
      <button class="btn btn-primary" type="button" data-save>${orig ? "Save" : "Create schedule"}</button>
    </div>`;
  document.body.append(d);
  const q = sel => d.querySelector(sel), qa = sel => [...d.querySelectorAll(sel)];
  d.querySelectorAll("[data-close]").forEach(b => b.onclick = () => d.close());
  d.addEventListener("close", () => d.remove());

  const trigKind = () => s.trigger.type === "time" ? "time" : s.trigger.event;
  const actKind = () => s.action.type === "power" ? (s.action.on ? "on" : "off") : s.action.type;
  function sync() {
    qa("[data-trig] button").forEach(b => b.setAttribute("aria-pressed", b.dataset.v === trigKind()));
    q("[data-time-f]").hidden = s.trigger.type !== "time"; q("[data-sun-f]").hidden = s.trigger.type !== "sun";
    q("[data-sun-name]").textContent = s.trigger.type === "sun" ? s.trigger.event : "";
    q("[data-sun-warn]").innerHTML = s.trigger.type === "sun" && !settings?.location ? `<div class="callout callout-warn" style="margin-top:8px">${icon("warning")}<div>Sunrise and sunset need your location. <a href="settings.html#location">Set it in Settings</a>.</div></div>` : "";
    qa("[data-day]").forEach(b => b.setAttribute("aria-pressed", s.trigger.days.includes(+b.dataset.day)));
    qa("[data-ctl]").forEach(b => b.setAttribute("aria-pressed", s.controllers.includes(b.dataset.ctl)));
    q("[data-season-f]").hidden = !q("[data-season-on]").checked;
    qa("[data-act] button").forEach(b => b.setAttribute("aria-pressed", b.dataset.v === actKind()));
    q("[data-preset-f]").hidden = s.action.type !== "preset"; q("[data-bri-f]").hidden = s.action.type !== "brightness";
    const bri = q("[data-bri]"); sliderFill(bri); bri.nextElementSibling.textContent = fmt.pct(+bri.value);
    q("[data-act-hint]").textContent = s.action.type === "power" ? (s.action.on ? "Switches the outlet on (if it has one), waits for WLED to boot, then turns the lights on." : "Fades the lights off, then switches the outlet off.") : "Turns the controller on first if it's off.";
    const ctlTxt = s.controllers.length ? s.controllers.map(ctlName).join(", ") : "no controllers";
    q("[data-preview]").innerHTML = `${icon(triggerIcon(s.trigger))}<span><b>${esc(daysText(s.trigger.days))}</b>, ${esc(triggerText(s.trigger).replace(/^At /, "at "))}: ${esc(actionText(s.action, presetNameFor(s)).toLowerCase())} · ${esc(ctlTxt)}${q("[data-season-on]").checked ? ` · ${esc(seasonText(readSeason()))}` : ""}</span>`;
  }
  const readSeason = () => ({ from: `${String(q("[data-from-m]").value).padStart(2, "0")}-${String(+q("[data-from-d]").value || 1).padStart(2, "0")}`, to: `${String(q("[data-to-m]").value).padStart(2, "0")}-${String(+q("[data-to-d]").value || 1).padStart(2, "0")}` });
  async function renderPresets() {
    const box = q("[data-preset-f]");
    if (s.action.type !== "preset") return;
    if (!s.controllers.length) { box.innerHTML = `<p class="small dim">Choose a controller first.</p>`; return; }
    box.innerHTML = `<div class="sk-line" style="width:60%"></div>`;
    const lists = await Promise.all(s.controllers.map(id => presetList(id, { maxAgeMs: 30000 }).catch(() => cachedPresets(id)?.list || null)));
    // one preset number is used on every chosen controller: list each number with its names
    const byId = new Map();
    lists.forEach((l, i) => (l || []).forEach(p => { if (!byId.has(p.id)) byId.set(p.id, []); byId.get(p.id).push({ ctl: s.controllers[i], name: p.name, playlist: p.playlist }); }));
    const ids = [...byId.keys()].sort((a, b) => a - b);
    const failed = s.controllers.filter((_, i) => !lists[i]);
    if (!ids.length) { box.innerHTML = `<p class="small dim">${failed.length ? "Couldn't load presets from " + esc(failed.map(ctlName).join(", ")) + "." : "These controllers have no presets yet. Save a scene in the studio first."}</p>`; return; }
    if (!(s.action.ps > 0)) s.action.ps = ids[0];
    box.innerHTML = `<select class="select" data-ps aria-label="Preset">${ids.map(id => {
      const n = byId.get(id), names = [...new Set(n.map(x => x.name))];
      const all = n.length === s.controllers.length;
      return `<option value="${id}"${id === s.action.ps ? " selected" : ""}>${esc(names.join(" / "))}${n.some(x => x.playlist) ? " (playlist)" : ""} · #${id}${all ? "" : " · not on every controller"}</option>`;
    }).join("")}${byId.has(s.action.ps) ? "" : `<option value="${s.action.ps}" selected>Preset #${s.action.ps}</option>`}</select>
    ${s.controllers.length > 1 ? `<div class="field-hint" style="margin-top:6px">WLED presets are numbered per controller; preset #${s.action.ps} is played on each one.</div>` : ""}
    ${failed.length ? `<div class="field-hint warn">Couldn't reach ${esc(failed.map(ctlName).join(", "))}.</div>` : ""}`;
    box.querySelector("[data-ps]").onchange = e => { s.action.ps = +e.target.value; renderPresets(); sync(); };
    sync();
  }

  q("[data-trig]").onclick = e => {
    const b = e.target.closest("button"); if (!b) return;
    const v = b.dataset.v;
    if (v === "time") s.trigger = { type: "time", time: q("[data-time]").value || "18:00", days: s.trigger.days };
    else s.trigger = { type: "sun", event: v, offsetMin: (+q("[data-off]").value || 0) * +q("[data-offdir]").value, days: s.trigger.days };
    sync();
  };
  q("[data-time]").oninput = e => { s.trigger.time = e.target.value; sync(); };
  const setOff = () => { s.trigger.offsetMin = (+q("[data-off]").value || 0) * +q("[data-offdir]").value; sync(); };
  q("[data-off]").oninput = setOff; q("[data-offdir]").onchange = setOff;
  d.querySelector(".day-chips").onclick = e => { const b = e.target.closest("[data-day]"); if (!b) return; const i = +b.dataset.day; s.trigger.days = s.trigger.days.includes(i) ? s.trigger.days.filter(x => x !== i) : [...s.trigger.days, i].sort(); sync(); };
  qa("[data-days]").forEach(b => b.onclick = () => { s.trigger.days = b.dataset.days.split("").map(Number); sync(); });
  d.querySelector(".ctl-pick").onclick = e => { const b = e.target.closest("[data-ctl]"); if (!b) return; const id = b.dataset.ctl; s.controllers = s.controllers.includes(id) ? s.controllers.filter(x => x !== id) : [...s.controllers, id]; sync(); renderPresets(); };
  q("[data-season-on]").onchange = sync;
  qa("[data-season-f] select, [data-season-f] input").forEach(x => x.oninput = sync);
  q("[data-act]").onclick = e => {
    const b = e.target.closest("button"); if (!b) return; const v = b.dataset.v;
    s.action = v === "on" || v === "off" ? { type: "power", on: v === "on" } : v === "brightness" ? { type: "brightness", bri: +q("[data-bri]").value } : { type: "preset", ps: s.action.ps || 0 };
    sync(); renderPresets();
  };
  q("[data-bri]").oninput = e => { s.action.bri = +e.target.value; sync(); };

  const err = q("[data-err]");
  q("[data-save]").onclick = async e => {
    err.hidden = true;
    s.name = q("#se-name").value.trim();
    const fail = m => { err.textContent = m; err.hidden = false; };
    if (!s.name) { q("#se-name").focus(); return fail("Give the schedule a name."); }
    if (!s.controllers.length) return fail("Choose at least one controller.");
    if (!s.trigger.days.length) return fail("Choose at least one day.");
    if (s.action.type === "preset" && !(s.action.ps > 0)) return fail("Choose a preset.");
    s.season = q("[data-season-on]").checked ? readSeason() : null;
    const { id, lastRun, ...body } = s;
    await withBusy(e.currentTarget, async () => {
      try {
        if (orig) await api.schedules.update(orig.id, body); else await api.schedules.create(body);
        toast(orig ? "Schedule saved" : "Schedule created", { kind: "success" }); d.close(); load();
      } catch (ex) { fail(ex.message); }
    });
  };
  q("[data-del]")?.addEventListener("click", async () => {
    if (!(await confirmDialog({ title: "Delete schedule?", message: `“${orig.name}” will stop running. This can't be undone.`, confirmLabel: "Delete", danger: true }))) return;
    try { await api.schedules.remove(orig.id); toast("Schedule deleted"); d.close(); load(); } catch (ex) { toast(ex.message, { kind: "error" }); }
  });
  sync(); renderPresets();
  openDialog(d); q("#se-name").focus();
}
newBtn.onclick = () => openEditor();

subscribe("schedules", () => { if (!document.querySelector("dialog[open]")) load(); else loadSide(); });
subscribe("controllers", () => load());
subscribe("log", () => loadSide());
let hellos = 0; subscribe("hello", () => { if (hellos++) load(); });
load().then(() => { if (location.hash === "#new") openEditor(); });
