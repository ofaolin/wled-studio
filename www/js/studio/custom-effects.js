// WLED Studio — studio page: custom (frame-by-frame) effects
// Ported from the v1 single-page app (www/index.html). Classic script: the
// studio files share one global scope and load in order (see studio.html).
"use strict";
// ---------- custom effects ----------
// WLED can't run new effect code, so a custom effect is a flip-book: every
// frame is one repeating block pattern (like the pattern builder's), saved on
// the controller as its own preset, and a playlist steps through the frames in
// a loop, so it runs with this page closed. Those presets are hidden from the
// Scenes and Playlists tabs (the Effects tab lists the effects instead), and
// the recipe is kept in the studio file so an effect can be reopened later.
const MOTIONS = [
  ["center", "Grow from center", "Each new color grows out from the middle of every block"],
  ["ends", "Close in from ends", "Each new color comes in from both ends of every block and meets in the middle"],
  ["right", "Wipe →", "Each new color wipes across every block, left to right"],
  ["left", "Wipe ←", "Each new color wipes across every block, right to left"],
  ["pingpong", "Back & forth", "Colors wipe across, alternating direction each time"],
  ["sparkle", "Sparkle in", "Each new color appears a few random LEDs at a time"],
  ["chase", "Chase", "The colors march along the block in a loop"],
  ["flash", "Flash", "Every block switches to the next color all at once"],
];
const MAXF = 64;
const r1 = v => Math.round(v * 10) / 10;
const effDefault = () => ({ pl: 0, name: "", motion: "center", colors: ["#ff0000", "#00ff00", "#ffffff"], block: 12, gap: 0, step: 1, time: 0.3, pause: 1, smooth: false, edited: false, frames: [] });
let eff = effDefault(), effPaint = 0;
const effOwned = () => new Set((store.effects || []).flatMap(e => [e.pl, ...e.frames]));
const effHex = (e, c) => c < 0 || c == null || !e.colors[c] || e.colors[c] === "off" ? null : e.colors[c];

// rank[i]: in which step LED i of a block takes the new color (lower = sooner)
function rankFor(motion, N, j) {
  const idx = [...Array(N).keys()];
  if (motion === "center" || motion === "ends") {
    const d = idx.map(i => Math.abs(i - (N - 1) / 2)), rings = [...new Set(d)].sort((a, b) => a - b), r = d.map(x => rings.indexOf(x));
    return motion === "center" ? r : r.map(x => rings.length - 1 - x);
  }
  if (motion === "sparkle") {        // a fixed shuffle per color change: looks random, saves the same every time
    let sd = 1234567 + j * 7919; const rnd = () => (sd = (sd * 16807) % 2147483647) / 2147483647;
    const order = idx.slice(); for (let i = N - 1; i > 0; i--) { const k = Math.floor(rnd() * (i + 1)); [order[i], order[k]] = [order[k], order[i]]; }
    const r = Array(N); order.forEach((pos, k) => r[pos] = k); return r;
  }
  const rightward = motion === "right" || (motion === "pingpong" && j % 2 === 0);
  return rightward ? idx : idx.map(i => N - 1 - i);
}
// The frames a motion makes. cells hold an index into colors (-1 = off).
function genFrames(e, N = e.block) {
  let cols = e.colors.map((_, i) => i);
  if (cols.length === 1) cols = [0, -1];            // one color: it grows in from dark, then back out
  const C = cols.length, step = Math.max(1, e.step), out = [], full = c => Array(N).fill(c);
  if (e.motion === "flash") return cols.map(c => ({ cells: full(c), hold: r1(e.time + e.pause) }));
  if (e.motion === "chase") {
    const w = Math.max(1, Math.round(N / C)), base = [...Array(N).keys()].map(i => cols[Math.floor(i / w) % C]);
    for (let sh = 0; sh < N; sh += step) out.push({ cells: base.map((_, i) => base[((i - sh) % N + N) % N]), hold: e.time });
    return out;
  }
  for (let j = 0; j < C; j++) {
    const a = cols[j], b = cols[(j + 1) % C], rank = rankFor(e.motion, N, j), T = Math.ceil((Math.max(...rank) + 1) / step);
    for (let t = 1; t <= T; t++) out.push({ cells: rank.map(r => r < t * step ? b : a), hold: t === T ? r1(e.time + e.pause) : e.time });
  }
  return out;
}
function effRuns(e, cells) {
  const out = []; let i = 0;
  while (i < cells.length) {
    let j = i; const h = effHex(e, cells[i]);
    while (j + 1 < cells.length && effHex(e, cells[j + 1]) === h) j++;
    if (h) out.push({ h, pos: i, w: j - i + 1 });
    i = j + 1;
  }
  return out;
}
// One frame as WLED segments; ids from the frame's own count up to clearTo are emptied
function effSegs(e, f, clearTo) {
  const P = e.block + e.gap, seg = effRuns(e, f.cells).map((x, k) => ({ id: k, start: x.pos, stop: COUNT, grp: x.w, spc: P - x.w, of: 0, on: true, bri: 255,
    fx: 0, pal: 0, rev: false, mi: false, sel: k === 0, frz: false, col: [rgb(x.h), [0, 0, 0], [0, 0, 0]] }));
  if (!seg.length) seg.push({ id: 0, start: 0, stop: COUNT, grp: 1, spc: 0, of: 0, on: true, bri: 255, fx: 0, pal: 0, sel: true, frz: false, col: [[0, 0, 0], [0, 0, 0], [0, 0, 0]] });
  for (let k = seg.length; k < clearTo; k++) seg.push({ id: k, stop: 0 });
  return seg;
}
const effMaxRuns = e => Math.max(1, ...e.frames.map(f => effRuns(e, f.cells).length));
const effLoop = e => r1(e.frames.reduce((a, f) => a + f.hold, 0));

// ---- the dialog ----
function miniHtml(m) {     // three moments of the motion, drawn with red → green on 7 LEDs
  const fr = genFrames({ ...effDefault(), motion: m, colors: ["#e02020", "#20c040"], block: 7, step: 1 }), T = m === "flash" ? 2 : m === "chase" ? 7 : 4;
  const pick = m === "flash" ? [0, 1, 0] : [0, Math.floor(T / 2) - (m === "chase" ? 1 : 0), T - 1].map(i => Math.min(i, fr.length - 1));
  return `<span class="mini3">${pick.map(i => `<div>${fr[i].cells.map(c => `<i style="${c >= 0 ? "background:" + ["#e02020", "#20c040"][c] : ""}"></i>`).join("")}</div>`).join("")}</span>`;
}
function renderEffCols() {
  $("#effcols").innerHTML = eff.colors.map((c, i) => `<div class="pw">
      <button class="paint${c === "off" ? " dark" : ""}${i === effPaint ? " sel" : ""}" data-ep="${i}" style="${c === "off" ? "" : "background:" + c}"
        title="${c === "off" ? "Dark: the lights go off for this part of the cycle" : i === effPaint ? "Selected: tap again to change this color" : "Select this color (for painting frames); tap again to change it"}">${c === "off" ? "off" : ""}</button>
      ${i === effPaint && c !== "off" ? `<input type="color" class="pick" value="${c}" title="Change this color">` : ""}
      ${eff.colors.length > 1 ? `<span class="px" data-edel="${i}" title="Remove this color">×</span>` : ""}</div>`).join("") +
    `<div class="pw"><button class="paint add" data-eadd="color" title="Add a color (opens the color picker)">+</button></div>
     <button class="mini" data-eadd="off" title="Add a dark turn: the block goes off for that part of the cycle">+ Dark</button>
     <div class="pw"><button class="paint offc${effPaint === -1 ? " sel" : ""}" data-ep="-1" title="Eraser: paint frame boxes off">${ERASER}</button></div>`;
}
function renderEffFrames() {
  $("#effframes").innerHTML = eff.frames.map((f, i) => `<div class="efr${i === effCur ? " now" : ""}" data-f="${i}"><span class="n">${i + 1}</span>
    <div class="ecells">${f.cells.map((c, k) => { const h = effHex(eff, c); return `<i class="ec${h ? "" : " offc"}" data-k="${k}"${h ? ` style="background:${h}"` : ""}></i>`; }).join("")}</div>
    <input type="number" class="ehold" min="0.1" max="60" step="0.1" value="${f.hold}" title="Seconds to show this frame">
    <button class="mini" data-fa="dup" title="Duplicate this frame">⧉</button><button class="mini danger" data-fa="del" title="Delete this frame">×</button></div>`).join("");
}
// Counts, warnings and the save button state
function renderEffInfo() {
  const n = eff.frames.length, own = store.effects.find(e => e.pl === eff.pl), runs = effMaxRuns(eff);
  let free = 0; for (let i = 1; i <= 250; i++) if (!presets[i] || !Object.keys(presets[i]).length) free++;
  if (own) free += own.frames.length + 1;
  $("#effcount").textContent = `· ${n} frame${n === 1 ? "" : "s"} · ${effLoop(eff)} s per loop`;
  $("#effinfo").textContent = `${COUNT ? Math.ceil(COUNT / (eff.block + eff.gap)) : "?"} blocks · uses ${n + 1} of ${free} free preset slots`;
  const msgs = [];
  if (eff.edited) msgs.push("Frames have hand edits, so changing the motion, colors or sizes above won't redraw them. Press Redraw from motion to start over.");
  if (n > MAXF) msgs.push(`That's ${n} frames; the most is ${MAXF}. Use a bigger step, a smaller block or fewer colors.`);
  if (n + 1 > free) msgs.push(`Not enough free preset slots on the controller (${free}).`);
  if (runs > MAXSEG) msgs.push(`A frame has ${runs} color blocks; this controller allows ${MAXSEG} layers.`);
  if (!n) msgs.push("Add at least one frame.");
  $("#effmsg").innerHTML = msgs.map(esc).join("<br>");
  const bad = n > MAXF || n + 1 > free || runs > MAXSEG || !n;
  $("#effsave").disabled = bad; $("#effsavenew").disabled = bad; $("#efftry").disabled = !n || runs > MAXSEG;
  $("#effsave").textContent = own ? "Save changes" : "Save effect"; $("#effsavenew").hidden = !own;
  $("#efftitle").textContent = own ? "Edit " + own.name : "Custom effect";
  cacheSet("eff", eff.pl ? null : eff);       // an unsaved effect survives a reload
}
function renderEff() {
  $("#effmotions").innerHTML = MOTIONS.map(([k, n, tip]) => `<button class="motion${eff.motion === k ? " on" : ""}" data-m="${k}" title="${esc(tip)}">${miniHtml(k)}<span>${esc(n)}</span></button>`).join("");
  renderEffCols();
  for (const k of ["block", "gap", "step", "time", "pause"]) $("#e-" + k).value = eff[k];
  $("#effsmooth").checked = eff.smooth; $("#effname").value = eff.name;
  renderEffFrames(); renderEffInfo();
}
// A setting changed: redraw the frames from the motion unless they've been hand-edited
function effChanged() {
  if (!eff.edited) eff.frames = genFrames(eff);
  else eff.frames.forEach(f => { f.cells = f.cells.slice(0, eff.block).map(c => c < eff.colors.length ? c : -1); while (f.cells.length < eff.block) f.cells.push(-1); });
  effPaint = clamp(effPaint, -1, eff.colors.length - 1);
  renderEff();
}
function openEff(entry) {
  if (entry) eff = { ...effDefault(), ...structuredClone(entry.def || {}), pl: entry.pl, name: entry.name };
  if (!eff.frames.length) eff.frames = genFrames(eff);
  effPaint = 0; effT = 0; effCur = -1;
  $("#effdlg").showModal(); renderEff();
  if (!effRaf) effRaf = requestAnimationFrame(effTick);
}
// Only an effect's Edit button opens a saved effect. This button opens an
// unsaved one you were working on, or a fresh one.
$("#openeff").onclick = () => { if (eff.pl) eff = effDefault(); openEff(); };
$("#effnew").onclick = () => {
  if (!eff.pl && eff.edited && !confirm("Start a new effect? The unsaved one you were building will be cleared.")) return;
  eff = effDefault(); openEff();
};
// Redrawing from a motion or color set replaces the frames: ask first if they have hand edits
function okToRedraw(what) { return !eff.edited || confirm(`${what} redraws every frame, which erases the edits you made to the frames. Continue?`); }
$("#effclose").onclick = () => $("#effdlg").close();
$("#effdlg").addEventListener("close", () => stopTry());
$("#effdlg").addEventListener("click", e => { if (e.target.id === "effdlg") $("#effdlg").close(); });

$("#effmotions").addEventListener("click", e => {
  const b = e.target.closest("[data-m]"); if (!b) return;
  if (!okToRedraw(`Switching to “${MOTIONS.find(m => m[0] === b.dataset.m)[1]}”`)) return;
  eff.motion = b.dataset.m; eff.edited = false; effChanged();
});
$("#effsetbtn").onclick = () => {
  renderSetGroups(); renderSetList(); $("#setdlg").showModal();
  $("#esetgroups .gi.sel")?.scrollIntoView({ block: "nearest", inline: "center" });   // on phones the groups are a sideways row
};
$("#esetclose").onclick = () => $("#setdlg").close();
$("#setdlg").addEventListener("click", e => { if (e.target.id === "setdlg") $("#setdlg").close(); });
$("#esetlist").addEventListener("click", e => {
  if (deleteMySet(e)) return;
  const b = e.target.closest("[data-set]"); if (!b) return;
  const n = b.dataset.set, cs = groupSets(setGroup)[n]; if (!cs) return;
  if (!okToRedraw(`Using the “${n}” colors`)) return;
  eff.colors = cs.slice(); effPaint = 0; eff.edited = false; effChanged();
  $("#setdlg").close();
  status(`Using the ${n} colors`);
});
$("#esetsave").onclick = () => {
  const name = (prompt("Name for this color set:", eff.name || "") || "").trim(); if (!name) return;
  const cs = eff.colors.filter(c => c !== "off"); if (!cs.length) return status("Add a color first", true);
  updateStore(st => { st.mySets = st.mySets.filter(x => x.name !== name); st.mySets.push({ name, colors: cs }); });
  setGroup = ui.setGroup = "★ My sets"; saveUi(); renderSetGroups(); renderSetList();
};
$("#effcols").addEventListener("click", e => {
  const del = e.target.closest("[data-edel]");
  if (del) {
    const k = +del.dataset.edel; eff.colors.splice(k, 1);
    eff.frames.forEach(f => f.cells = f.cells.map(c => c === k ? -1 : c > k ? c - 1 : c));
    if (effPaint >= k) effPaint = Math.max(0, effPaint - 1);
    return effChanged();
  }
  const add = e.target.closest("[data-eadd]");
  if (add) {
    const dark = add.dataset.eadd === "off";
    eff.colors.push(dark ? "off" : "#ffffff"); effPaint = eff.colors.length - 1; effChanged();
    if (!dark) { const pk = $("#effcols .pick"); try { pk.showPicker(); } catch { pk.click(); } }
    return;
  }
  const b = e.target.closest("[data-ep]"); if (b && +b.dataset.ep !== effPaint) { effPaint = +b.dataset.ep; renderEffCols(); }
});
$("#effcols").addEventListener("input", e => {
  if (!e.target.classList.contains("pick")) return;
  eff.colors[effPaint] = e.target.value; e.target.previousElementSibling.style.background = e.target.value; renderEffFrames();
});
const ES_LIM = { block: [1, 64], gap: [0, 32], step: [1, 32], time: [0.1, 10], pause: [0, 60] };
function setEffNum(k, v) {
  const [lo, hi] = ES_LIM[k], old = eff[k];
  v = clamp(k === "time" || k === "pause" ? r1(+v || 0) : Math.round(+v || 0), lo, hi);
  eff[k] = v;
  if (eff.edited && (k === "time" || k === "pause")) {        // keep hand-edited frames, but retime the ones that used the old values
    const was = k === "time" ? [old, r1(old + eff.pause)] : [eff.time, r1(eff.time + old)], now = [eff.time, r1(eff.time + eff.pause)];
    eff.frames.forEach(f => { if (f.hold === was[1]) f.hold = now[1]; else if (f.hold === was[0]) f.hold = now[0]; });
  }
  if (k === "gap") { $("#e-gap").value = v; renderEffInfo(); } else effChanged();
}
document.querySelector(".effnums").addEventListener("click", e => { const b = e.target.closest("[data-es]"); if (b) setEffNum(b.dataset.es, eff[b.dataset.es] + +b.dataset.d); });
for (const k of Object.keys(ES_LIM)) $("#e-" + k).addEventListener("change", e => setEffNum(k, e.target.value));
$("#effsmooth").onchange = e => { eff.smooth = e.target.checked; };
$("#effname").oninput = e => { eff.name = e.target.value; };
$("#effregen").onclick = () => { if (!okToRedraw("Redrawing from the motion")) return; eff.edited = false; effChanged(); };
$("#effaddfr").onclick = () => { const last = eff.frames[eff.frames.length - 1]; eff.frames.push(last ? structuredClone(last) : { cells: Array(eff.block).fill(-1), hold: eff.time }); eff.edited = true; renderEffFrames(); renderEffInfo(); };
$("#effframes").addEventListener("click", e => {
  const a = e.target.dataset.fa; if (!a) return;
  const i = +e.target.closest(".efr").dataset.f;
  if (a === "dup") eff.frames.splice(i + 1, 0, structuredClone(eff.frames[i]));
  if (a === "del") eff.frames.splice(i, 1);
  eff.edited = true; renderEffFrames(); renderEffInfo();
});
$("#effframes").addEventListener("change", e => {
  if (!e.target.classList.contains("ehold")) return;
  const f = eff.frames[+e.target.closest(".efr").dataset.f]; f.hold = clamp(r1(+e.target.value || 0.1), 0.1, 60); e.target.value = f.hold; eff.edited = true; renderEffInfo();
});
// painting frame boxes (tap or drag, across frames too)
let effPainting = false;
function paintEc(el) {
  const f = eff.frames[+el.closest(".efr").dataset.f], k = +el.dataset.k;
  if (!f || f.cells[k] === effPaint) return;
  f.cells[k] = effPaint; const h = effHex(eff, effPaint);
  el.className = "ec" + (h ? "" : " offc"); el.style.background = h || "";
  if (!eff.edited) { eff.edited = true; renderEffInfo(); }
}
$("#effframes").addEventListener("pointerdown", e => { const el = e.target.closest(".ec"); if (!el) return; effPainting = true; e.preventDefault(); paintEc(el); });
$("#effframes").addEventListener("pointermove", e => { if (!effPainting) return; const el = document.elementFromPoint(e.clientX, e.clientY)?.closest?.(".ec"); if (el) paintEc(el); });
addEventListener("pointerup", () => { if (effPainting) { effPainting = false; renderEffInfo(); } });

// ---- preview: the whole strip plus one block close up ----
let effRaf = 0, effT = 0, effLast = 0, effCur = -1, effPlaying = true, effDrawn = 0;
$("#effplay").onclick = () => { effPlaying = !effPlaying; $("#effplay").textContent = effPlaying ? "⏸ Pause" : "▶ Play"; };
function effFrameAt(e, t) {
  const total = e.frames.reduce((a, f) => a + f.hold, 0) || 1; t %= total;
  for (let i = 0; i < e.frames.length; i++) { if (t < e.frames[i].hold) return [i, t]; t -= e.frames[i].hold; }
  return [e.frames.length - 1, 0];
}
// An effect at time t: [frame index, seconds into it, q => color of LED q of a block]
function effMixer(e, t) {
  const n = e.frames.length, [i, into] = effFrameAt(e, t), f = e.frames[i], prev = e.frames[(i - 1 + n) % n];
  const tr = e.smooth ? Math.min(e.time, f.hold) : 0, k = tr ? Math.min(1, into / tr) : 1;
  const cAt = (fr, q) => { const h = q < e.block ? effHex(e, fr.cells[q]) : null; return h ? rgb(h) : [0, 0, 0]; };
  return [i, into, q => { const b = cAt(f, q); if (k >= 1) return b; const a = cAt(prev, q); return a.map((v, c) => v + (b[c] - v) * k); }];
}
function effTick(ts) {
  if (!$("#effdlg").open) { effRaf = 0; effLast = 0; return; }
  effRaf = requestAnimationFrame(effTick);
  if (effLast && effPlaying) effT += Math.min(0.25, (ts - effLast) / 1000);
  effLast = ts;
  if (ts - effDrawn < 33 || !COUNT || !eff.frames.length) return;
  effDrawn = ts;
  const n = eff.frames.length, [i, , mix] = effMixer(eff, effT), P = eff.block + eff.gap;
  const [ctx, W] = sizeCanvas($("#cvEff"), 22); stripRow(ctx, W, 0, 22, p => gam(mix(p % P)));
  const [bx, BW] = sizeCanvas($("#cvEffBlock"), 30), cw = Math.min(40, BW / P);
  bx.fillStyle = tok("strip"); bx.fillRect(0, 0, BW, 30);
  for (let q = 0; q < P; q++) { const c = gam(mix(q)); bx.fillStyle = `rgb(${c[0] | 0},${c[1] | 0},${c[2] | 0})`; bx.fillRect(q * cw + 1, 2, cw - 2, 26); }
  if (i !== effCur) {
    effCur = i; $("#efffr").textContent = `frame ${i + 1} of ${n}`;
    document.querySelectorAll("#effframes .efr.now").forEach(x => x.classList.remove("now"));
    $(`#effframes .efr[data-f="${i}"]`)?.classList.add("now");
  }
}

// ---- try it on the lights (streamed from this page while the window is open) ----
let effTry = null;
function stopTry() {
  if (!effTry) return;
  clearTimeout(effTry.timer); effTry = null;
  $("#efftry").textContent = "▶ Try on lights"; $("#efftry").classList.remove("on");
  devSegs = Math.max(devSegs, MAXSEG); dirty = true; sentSnap = null; renderSendState();
}
function tryStep() {
  if (!effTry || !eff.frames.length) return stopTry();
  const n = eff.frames.length, i = effTry.i % n, f = eff.frames[i];
  if (!effTry.busy) {           // the ESP32 is slow: skip a frame rather than queue them up
    effTry.busy = true;
    api("/json/state", { on: true, tt: eff.smooth ? Math.round(eff.time * 10) : 0, seg: effSegs(eff, f, effTry.i === 0 ? MAXSEG : effMaxRuns(eff)) })
      .catch(e => { status("Couldn't send: " + e.message, true); stopTry(); })
      .finally(() => { if (effTry) effTry.busy = false; });
  }
  effT = eff.frames.slice(0, i).reduce((a, x) => a + x.hold, 0) + 0.001;     // keep the preview in step
  effTry.i++; effTry.timer = setTimeout(tryStep, f.hold * 1000);
}
$("#efftry").onclick = () => {
  if (effTry) return stopTry();
  effTry = { i: 0, busy: false }; $("#efftry").textContent = "■ Stop"; $("#efftry").classList.add("on");
  status("Playing your effect on the lights from this page. Save it to have it run on its own"); tryStep();
};

// ---- save: one preset per frame, plus the playlist that plays them ----
// Writing many presets: WLED writes each preset that's sent with its own
// content ("o") to flash immediately, from inside the web request, and its
// source warns this "often causes presets.json corruption", especially while a
// playlist is reading the same file. So effects never do that: they stop any
// running playlist, read presets.json (refusing to touch a damaged one), keep a
// backup of it on the controller, and write the new version in one upload
// (WLED's own "restore presets" route, which also refreshes its preset cache).
const PRESET_BACKUP = "/wled-studio-presets-backup.json";
// returns the playlist that was running (so it can be restarted), or 0
async function stopPlaylist() {
  const st = await api("/json/state");
  if (st.pl < 0) return 0;
  const s0 = (st.seg || []).find(x => x.stop > x.start) || st.seg?.[0];
  if (s0) await api("/json/state", { seg: [{ id: s0.id, fx: s0.fx }] });   // setting an effect by hand ends WLED's playlist; same effect = no visible change
  await sleep(400);
  return st.pl;
}
const freeIn = (file, taken = new Set()) => { for (let i = 1; i <= 250; i++) if (!taken.has(i) && (!file[i] || !Object.keys(file[i]).length)) { taken.add(i); return i; } return null; };
// edit(file): changes the parsed presets object in place; it's handed the
// freshest copy, under the lock, so it should pick any new slots itself
// (freeIn). Whatever it returns is passed back. A playlist that was playing is
// restarted afterwards if it still exists.
function rewritePresets(edit, what) { return withLock(what.toLowerCase(), check => rewritePresetsLocked(edit, what, check)); }
async function rewritePresetsLocked(edit, what, check) {
  status(what + ": reading the controller's presets…");
  let text = await queued(async () => { const r = await timedFetch(BASE + "/presets.json", { cache: "no-store" }, 20000); if (!r.ok) throw new Error("presets.json → HTTP " + r.status); return r.text(); });
  let file;
  try { file = JSON.parse(text); } catch { throw new Error("the controller's presets.json is damaged, so nothing was written. It needs repairing first"); }
  const result = edit(file);
  if (!file["0"]) file["0"] = {};
  status(what + ": pausing anything that's playing…");
  const wasPlaying = await stopPlaylist();   // nothing may read the file while it's rewritten
  await uploadFile(PRESET_BACKUP, text);
  await check();
  status(what + ": writing presets…");
  await uploadFile("/presets.json", JSON.stringify(file));
  await sleep(500);
  const back = await api("/presets.json", undefined, 20000);       // read back: must parse and match
  for (const k of Object.keys(file)) if (JSON.stringify(back[k] || {}) !== JSON.stringify(file[k])) throw new Error("preset " + k + " didn't read back correctly (a backup is in " + PRESET_BACKUP + ")");
  presets = back; presetsOk = true; cacheSet("presets", presets); lastPmt = -1;
  renderScenes(); renderPlaylists(); renderPlRows(); renderEffects();
  if (wasPlaying && back[wasPlaying]?.playlist) await api("/json/state", { ps: wasPlaying });
  return result;
}
async function saveEff(asNew) {
  const name = eff.name.trim(); if (!name) { $("#effname").focus(); return status("Give the effect a name first", true); }
  if (!presetsReady()) return;
  stopTry();
  const own = asNew ? null : store.effects.find(e => e.pl === eff.pl);
  const btns = [$("#effsave"), $("#effsavenew")]; btns.forEach(b => b.disabled = true);
  try {
    const clear = effMaxRuns(eff), pad = String(eff.frames.length).length;
    const { pl, ids } = await rewritePresets(file => {
      // reuse this effect's own slots first, then free ones in the freshest file
      const taken = new Set(), reuse = own ? [own.pl, ...own.frames] : [];
      const next = () => { while (reuse.length) { const id = reuse.shift(); if (!taken.has(id)) { taken.add(id); return id; } } return freeIn(file, taken); };
      const pl = next(), ids = eff.frames.map(() => next());
      if (!pl || ids.includes(null)) throw new Error("not enough free preset slots on the controller");
      if (own) for (const id of [own.pl, ...own.frames]) if (!taken.has(id)) delete file[id];
      ids.forEach((id, i) => { file[id] = { n: `${name} · ${String(i + 1).padStart(pad, "0")}`, on: true, seg: effSegs(eff, eff.frames[i], i === 0 ? MAXSEG : clear) }; });
      file[pl] = { n: name, on: true, playlist: { ps: ids, dur: eff.frames.map(f => Math.max(1, Math.round(f.hold * 10))),
        transition: eff.frames.map(() => eff.smooth ? Math.round(eff.time * 10) : 0), repeat: 0, end: 0 } };
      return { pl, ids };
    }, "Saving " + name);
    const def = structuredClone({ ...eff, pl: undefined, name: undefined });
    eff.pl = pl;
    updateStore(st => { st.effects = st.effects.filter(e => e.pl !== pl); st.effects.push({ name, pl, frames: ids, def }); });
    cacheSet("eff", null);
    status(`Saved ${name} (${ids.length} frames). It's in the Effects tab; Play starts it on the lights`);
    renderEffInfo();
  } catch (e) { status("Couldn't save the effect: " + e.message, true); }
  finally { renderEffInfo(); }
}
$("#effsave").onclick = () => saveEff(false);
$("#effsavenew").onclick = () => saveEff(true);

// ---- Effects tab ----
// Preview: a saved effect plays on the "Your build" strip (in the browser only)
function startPreview(ent) {
  const e = { ...effDefault(), ...structuredClone(ent.def || {}) };
  if (!e.frames.length) e.frames = genFrames(e);
  effPrev = { pl: ent.pl, e, t0: performance.now() };
  $("#prevnote").textContent = "Previewing " + ent.name; $("#prevnote").hidden = $("#prevstop").hidden = false;
  renderEffects(); drawBuild();
}
function stopPreview() {
  if (!effPrev) return;
  effPrev = null; $("#prevnote").hidden = $("#prevstop").hidden = true;
  renderEffects(); drawBuild();
}
$("#prevstop").onclick = stopPreview;
// The playlist running on the lights (WLED's state.pl, -1 = none), for the Now playing mark
function setPlaying(pl) { pl = pl ?? -1; if (pl === playingPl) return; playingPl = pl; renderEffects(); }
function renderEffects() {
  const el = $("#efflist"); if (!el) return;
  const list = (store.effects || []).slice().sort((a, b) => a.name.localeCompare(b.name));
  el.innerHTML = list.map(e => {
    const d = e.def || {}, mo = MOTIONS.find(m => m[0] === d.motion), gone = Object.keys(presets).length && !presets[e.pl];
    return `<div class="row" data-pl="${e.pl}">
      <span class="dcols">${(d.colors || []).map(c => `<i style="background:${c === "off" ? "#000" : c}"></i>`).join("")}</span>
      <span class="nm" data-act="edit" title="Open it in the effect builder">${esc(e.name)}</span>
      ${e.pl === playingPl ? `<span class="playing" title="This effect is playing on the lights now">Now playing</span>` : ""}
      <span class="meta">${gone ? `<span class="warn">missing on the controller</span>` : `${mo ? esc(mo[1]) + " · " : ""}${e.frames.length} frames`}</span>
      <button class="mini${effPrev?.pl === e.pl ? " on" : ""}" data-act="prev" title="${effPrev?.pl === e.pl ? "Stop the preview" : "Preview it on the Your build strip (the lights are unchanged)"}">${effPrev?.pl === e.pl ? "■ Stop" : "Preview"}</button>
      <button class="mini" data-act="play" title="Start it on the lights">Play</button>
      <button class="mini" data-act="edit" title="Open it in the effect builder">Edit</button>
      <button class="mini danger" data-act="del" title="Delete this effect and its frames from the controller">×</button></div>`;
  }).join("") || `<p class="muted">No custom effects yet. Press + New effect to make one.</p>`;
}
$("#efflist").addEventListener("click", async e => {
  const a = e.target.dataset.act, row = e.target.closest(".row"); if (!a || !row) return;
  const ent = store.effects.find(x => x.pl === +row.dataset.pl); if (!ent) return;
  try {
    if (a === "prev") { if (effPrev?.pl === ent.pl) stopPreview(); else startPreview(ent); }
    if (a === "play") { await api("/json/state", { ps: ent.pl }); setPlaying(ent.pl); dirty = true; sentSnap = null; renderSendState(); status("Playing " + ent.name + " on the lights"); }
    if (a === "edit") openEff(ent);
    if (a === "del") {
      if (!confirm(`Delete effect “${ent.name}” and its ${ent.frames.length} frames from the controller?`)) return;
      status("Deleting " + ent.name + "…");
      await rewritePresets(file => { for (const id of [ent.pl, ...ent.frames]) delete file[id]; }, "Deleting " + ent.name);
      if (effPrev?.pl === ent.pl) stopPreview();
      updateStore(st => { st.effects = st.effects.filter(x => x.pl !== ent.pl); });
      if (eff.pl === ent.pl) eff.pl = 0;
      status("Deleted " + ent.name);
    }
  } catch (err) { status(err.message, true); }
});

