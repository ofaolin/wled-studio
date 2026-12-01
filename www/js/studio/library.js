// WLED Studio — studio page: scenes, playlists and folders (WLED presets)
// Ported from the v1 single-page app (www/index.html). Classic script: the
// studio files share one global scope and load in order (see studio.html).
"use strict";
// ---------- scenes & playlists (WLED presets) ----------
const isPl = p => p && p.playlist;
const sceneIds = () => { const own = effOwned(); return Object.keys(presets).map(Number).filter(i => i > 0 && !own.has(i) && presets[i] && presets[i].n && !isPl(presets[i])).sort((x, y) => presets[x].n.localeCompare(presets[y].n)); };
const plIds = () => { const own = effOwned(); return Object.keys(presets).map(Number).filter(i => i > 0 && !own.has(i) && isPl(presets[i])).sort((x, y) => (presets[x].n || "").localeCompare(presets[y].n || "")); };
let presetsOk = false;      // a fresh presets.json has been read (so free slots are known)
async function loadPresets() {
  try { presets = await api("/presets.json", undefined, 20000); presetsOk = true; cacheSet("presets", presets); }
  catch (e) { status("Couldn't load scenes from the controller (" + e.message + "). Showing the last ones seen", true); }
  renderScenes(); renderPlaylists(); renderPlRows(); renderEffects();
}
function presetsReady() { if (presetsOk) return true; status("Still loading scenes from the controller. Try again in a moment", true); loadPresets(); return false; }
// Palette colors for the preview (WLED serves them in pages; 9 on this build).
async function loadPalettes(meta) {
  const out = {};
  try {
    const first = await api("/json/palx?page=0"); Object.assign(out, first.p);
    for (let pg = 1; pg <= (first.m || 0); pg++) Object.assign(out, (await api("/json/palx?page=" + pg)).p);
    if (meta) { meta.palx = out; cacheSet("meta", meta); }
  } catch {}
  simPalx = out; WledSim.setPalettes(out); drawBuild(); renderPalbar();
}
async function refreshPresetsSoon() { await sleep(700); await loadPresets(); }

// ---- folders (kept in the studio file; WLED itself has no folders) ----
const folderOf = (kind, id) => { const f = store.inFolder[kind][id]; return f && store.folders[kind].includes(f) ? f : ""; };
const isOpen = (kind, f) => !(ui.closed || []).includes(kind + "|" + f);
function moveSelect(kind, id) {
  const cur = folderOf(kind, id);
  return `<select class="mini mv" data-mv="${id}" title="Move to a folder">
    <option value="" disabled selected>📁</option>
    ${store.folders[kind].map(f => `<option value="${esc(f)}"${f === cur ? " disabled" : ""}>${esc(f)}</option>`).join("")}
    ${cur ? `<option value="__none">Out of “${esc(cur)}”</option>` : ""}<option value="__new">New folder…</option></select>`;
}
function libHtml(kind, ids, row, empty) {
  if (!ids.length && !store.folders[kind].length) return `<p class="muted">${empty}</p>`;
  const groups = [...store.folders[kind], ""];
  return groups.map(f => {
    const mine = ids.filter(i => folderOf(kind, i) === f);
    if (!f) return mine.length ? (store.folders[kind].length ? `<div class="muted" style="margin:8px 0 2px">Not in a folder</div>` : "") + mine.map(row).join("") : "";
    return `<details class="folder" data-f="${esc(f)}"${isOpen(kind, f) ? " open" : ""}>
      <summary title="Click to open or close this folder">📁 ${esc(f)} <span class="muted">${mine.length}</span><span class="grow"></span>
        <button class="mini" data-fact="ren" title="Rename this folder">✎</button><button class="mini danger" data-fact="del" title="Delete this folder (what's in it stays, just not in a folder)">×</button></summary>
      <div class="rows">${mine.map(row).join("") || `<p class="muted" style="margin:4px">Empty. Use 📁 on a ${kind === "scenes" ? "scene" : "playlist"} to move it here.</p>`}</div></details>`;
  }).join("");
}
function newFolder(kind, thenMove) {
  const n = (prompt("Folder name:", "") || "").trim(); if (!n) return null;
  updateStore(st => { setMember(st.folders[kind], n, true); if (thenMove != null) st.inFolder[kind][thenMove] = n; });
  return n;
}
function folderClick(kind, e) {
  const fb = e.target.closest("[data-fact]"); if (!fb) return false;
  e.preventDefault(); e.stopPropagation();
  const f = fb.closest("details").dataset.f;
  if (fb.dataset.fact === "ren") {
    const n = (prompt("Rename folder:", f) || "").trim(); if (!n || n === f) return true;
    updateStore(st => { const i = st.folders[kind].indexOf(f); if (i >= 0) st.folders[kind][i] = n; else setMember(st.folders[kind], n, true);
      for (const k in st.inFolder[kind]) if (st.inFolder[kind][k] === f) st.inFolder[kind][k] = n; });
  } else if (confirm(`Delete folder “${f}”? Everything in it stays; it's just no longer in a folder.`)) {
    updateStore(st => { setMember(st.folders[kind], f, false); for (const k in st.inFolder[kind]) if (st.inFolder[kind][k] === f) delete st.inFolder[kind][k]; });
  }
  return true;
}
function folderMove(kind, e) {
  const sel = e.target.closest("[data-mv]"); if (!sel) return;
  const id = sel.dataset.mv, v = sel.value;
  if (v === "__new") { if (!newFolder(kind, id)) renderStoreViews(); return; }
  updateStore(st => { if (v === "__none") delete st.inFolder[kind][id]; else st.inFolder[kind][id] = v; });
}
function folderToggle(kind, e) {
  const d = e.target; if (!d.matches || !d.matches("details.folder")) return;
  const key = kind + "|" + d.dataset.f; ui.closed = (ui.closed || []).filter(x => x !== key); if (!d.open) ui.closed.push(key); saveUi();
}
function renderFolderSelects() {
  for (const [id, kind] of [["#scfolder", "scenes"], ["#plfolder", "playlists"]]) {
    const el = $(id), cur = el.value;
    el.innerHTML = `<option value="">No folder</option>` + store.folders[kind].map(f => `<option value="${esc(f)}">${esc(f)}</option>`).join("");
    el.value = store.folders[kind].includes(cur) ? cur : "";
    el.hidden = !store.folders[kind].length;
  }
}

function renderScenes() {
  $("#scenes").innerHTML = libHtml("scenes", sceneIds(), i => `<div class="row" data-id="${i}">
    <span class="nm" data-act="edit" title="Open this scene in your build to change it">${esc(presets[i].n)}</span>
    <button class="mini" data-act="play" title="Show it on the lights (your build stays as it is)">Show</button>
    <button class="mini" data-act="edit" title="Open it in your build to change it">Edit</button>
    <button class="mini" data-act="over" title="Replace this scene with your build"><span class="lg">Save over</span><span class="sh">Save</span></button>
    ${moveSelect("scenes", i)}
    <button class="mini danger" data-act="del" title="Delete this scene from the controller">×</button></div>`, "No scenes saved yet.");
}
$("#scenes").addEventListener("change", e => folderMove("scenes", e));
$("#scenes").addEventListener("toggle", e => folderToggle("scenes", e), true);
$("#scnewf").onclick = () => newFolder("scenes");
function confirmDiscard() { return !dirty || confirm("Your build has unsent changes. Replace it anyway?"); }
$("#scenes").addEventListener("click", async e => {
  if (folderClick("scenes", e)) return;
  const a = e.target.dataset.act, row = e.target.closest(".row"); if (!a || !row) return;
  const id = +row.dataset.id, p = presets[id], name = p?.n;
  try {
    if (a === "play") { await api("/json/state", { ps: id }); dirty = true; sentSnap = null; renderSendState(); status("Showing " + name + " on the lights. Your build is unchanged"); }
    if (a === "edit") {
      if (!confirmDiscard()) return;
      mark(true); L = (p.seg || []).filter(s => (s.stop ?? COUNT) > (s.start ?? 0)).map(norm); focus = 0; checked.clear();
      $("#scname").value = name; renderAll(); changed();
      status(`Opened ${name} in your build. Send to lights to see it, or Save over when done.`);
    }
    if (a === "over") { if (!confirm(`Replace “${name}” with your build?`)) return; await saveScene(id, name); }
    if (a === "del") { if (!confirm(`Delete scene “${name}”?`)) return; await rewritePresets(file => { delete file[id]; }, "Deleting " + name); updateStore(st => { delete st.inFolder.scenes[id]; }); status("Deleted " + name); }
  } catch (err) { status(err.message, true); }
});
// A scene is saved from the draft itself (not read back from the lights), so
// someone else changing the lights meanwhile can't end up in it. Saving also
// shows it on the lights, as before. id 0 = a new slot.
function sceneObj(name) {
  const seg = L.map((x, i) => ({ id: i, ...x, sel: i === focus, frz: false }));
  for (let k = L.length; k < MAXSEG; k++) seg.push({ id: k, stop: 0 });
  return { n: name, on: true, bri: +$("#bri").value || 128, transition: Math.round((+$("#tt").value || 0) * 10), mainseg: focus, seg };
}
async function saveScene(id, name) {
  const obj = sceneObj(name);
  await send();
  id = await rewritePresets(file => {
    const slot = id || freeIn(file); if (!slot) throw new Error("no free preset slots left");
    file[slot] = obj; return slot;
  }, "Saving " + name);
  status("Saved scene " + name);
  return id;
}
$("#scsave").onclick = async () => {
  const name = $("#scname").value.trim(); if (!name) return $("#scname").focus();
  if (!presetsReady()) return;
  const f = $("#scfolder").value;
  try { const id = await saveScene(0, name); if (f) updateStore(st => { st.inFolder.scenes[id] = f; }); } catch (e) { status("Couldn't save: " + e.message, true); }
};

let plSteps = [];
function sceneOptions(sel, none) {
  const opt = i => `<option value="${i}"${i === sel ? " selected" : ""}>${esc(presets[i].n)}</option>`, ids = sceneIds();
  return (none ? `<option value="0">${none}</option>` : "") +
    store.folders.scenes.map(f => { const m = ids.filter(i => folderOf("scenes", i) === f); return m.length ? `<optgroup label="📁 ${esc(f)}">${m.map(opt).join("")}</optgroup>` : ""; }).join("") +
    ids.filter(i => !folderOf("scenes", i)).map(opt).join("");
}
function renderPlRows() {
  $("#plrows").innerHTML = plSteps.map((s, i) => `<div class="pl-row" data-i="${i}">
    <select data-k="ps" title="Scene to show in this step">${sceneOptions(s.ps)}</select>
    <input type="number" data-k="dur" min="1" step="1" value="${s.dur}" title="Seconds to show this scene">
    <input type="number" data-k="tr" min="0" step="0.1" value="${s.tr}" title="Seconds to fade into this scene">
    <button class="mini danger" data-k="x" title="Remove this step">×</button></div>`).join("") || `<p class="muted">Add steps: each one shows a scene for a while, then fades to the next.</p>`;
  const end = +$("#plend").value || 0;
  $("#plend").innerHTML = sceneOptions(end, "Stay on the last scene");
  $("#plover").hidden = !editPl;
}
$("#plrows").addEventListener("input", e => {
  const i = +e.target.closest(".pl-row").dataset.i, k = e.target.dataset.k;
  if (k === "ps") plSteps[i].ps = +e.target.value; if (k === "dur") plSteps[i].dur = +e.target.value; if (k === "tr") plSteps[i].tr = +e.target.value;
});
$("#plrows").addEventListener("click", e => { if (e.target.dataset.k === "x") { plSteps.splice(+e.target.closest(".pl-row").dataset.i, 1); renderPlRows(); } });
$("#pladd").onclick = () => { const ids = sceneIds(); if (!ids.length) return status("Save a scene first", true); plSteps.push({ ps: ids[plSteps.length % ids.length], dur: 30, tr: 1 }); renderPlRows(); };
$("#plclear").onclick = () => { plSteps = []; editPl = null; $("#plname").value = ""; renderPlRows(); };
function plObj() {
  return { ps: plSteps.map(s => s.ps), dur: plSteps.map(s => Math.round(s.dur * 10)), transition: plSteps.map(s => Math.round(s.tr * 10)),
           repeat: Math.max(0, +$("#plrep").value || 0), r: $("#plshuf").checked, end: +$("#plend").value || 0 };
}
$("#plplay").onclick = async () => { if (!plSteps.length) return; try { await api("/json/state", { on: true, playlist: plObj() }); status("Playing playlist"); } catch (e) { status(e.message, true); } };
// id 0 = a new slot
async function savePl(id) {
  const name = $("#plname").value.trim(); if (!name) return $("#plname").focus();
  if (!plSteps.length) return status("Add at least one step", true);
  if (!presetsReady()) return;
  const obj = { n: name, on: true, playlist: plObj() };
  id = await rewritePresets(file => {
    const slot = id || freeIn(file); if (!slot) throw new Error("no free preset slots left");
    file[slot] = obj; return slot;
  }, "Saving " + name);
  const f = $("#plfolder").value; updateStore(st => { if (f) st.inFolder.playlists[id] = f; else delete st.inFolder.playlists[id]; });
  editPl = id; renderPlRows(); status("Saved playlist " + name);
}
$("#plsave").onclick = () => savePl(0).catch(e => status("Couldn't save: " + e.message, true));
$("#plover").onclick = () => editPl && savePl(editPl).catch(e => status("Couldn't save: " + e.message, true));
function renderPlaylists() {
  $("#playlists").innerHTML = libHtml("playlists", plIds(), i => `<div class="row" data-id="${i}">
    <span class="nm" data-act="edit" title="Load this playlist above to change it">${esc(presets[i].n || "Playlist " + i)}</span>
    <button class="mini" data-act="play" title="Start this playlist on the lights">Play</button><button class="mini" data-act="edit" title="Load this playlist above to change it">Edit</button>
    ${moveSelect("playlists", i)}
    <button class="mini danger" data-act="del" title="Delete this playlist from the controller">×</button></div>`, "No playlists saved yet.");
}
$("#playlists").addEventListener("change", e => folderMove("playlists", e));
$("#playlists").addEventListener("toggle", e => folderToggle("playlists", e), true);
$("#plnewf").onclick = () => newFolder("playlists");
$("#playlists").addEventListener("click", async e => {
  if (folderClick("playlists", e)) return;
  const a = e.target.dataset.act, row = e.target.closest(".row"); if (!a || !row) return;
  const id = +row.dataset.id, p = presets[id];
  try {
    if (a === "play") { await api("/json/state", { ps: id }); status("Playing " + (p.n || id)); }
    if (a === "del") { if (!confirm(`Delete playlist “${p.n || id}”?`)) return; await rewritePresets(file => { delete file[id]; }, "Deleting " + (p.n || "playlist")); if (editPl === id) editPl = null; updateStore(st => { delete st.inFolder.playlists[id]; }); status("Deleted " + (p.n || "playlist")); }
    if (a === "edit") {
      const pl = p.playlist, arr = (v, i, d) => Array.isArray(v) ? (v[i] ?? v[v.length - 1] ?? d) : (v ?? d);
      plSteps = (pl.ps || []).map((ps, i) => ({ ps, dur: arr(pl.dur, i, 300) / 10, tr: arr(pl.transition, i, 7) / 10 }));
      $("#plname").value = p.n || ""; $("#plrep").value = pl.repeat || 0; $("#plshuf").checked = !!pl.r;
      editPl = id; renderPlRows(); $("#plend").value = pl.end || 0; $("#plfolder").value = folderOf("playlists", id);
    }
  } catch (err) { status(err.message, true); }
});



// Scenes / Playlists tabs (the open one is remembered in this browser)
function setLibTab(t) {
  document.querySelectorAll("[data-lib]").forEach(b => b.classList.toggle("on", b.dataset.lib === t));
  document.querySelectorAll("[data-libpane]").forEach(p => p.hidden = p.dataset.libpane !== t);
  ui.libTab = t; saveUi();
}
document.querySelectorAll("[data-lib]").forEach(b => b.onclick = () => setLibTab(b.dataset.lib));
setLibTab(ui.libTab || "draft");
$("#gocart").onclick = () => { setLibTab("draft"); $(".saved").scrollIntoView({ behavior: "smooth", block: "start" }); };
$("#draftsave").onclick = () => { setLibTab("scenes"); $("#scname").focus(); };

