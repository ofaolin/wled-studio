// WLED Studio — studio page: layers, sending, the two strips and the live view
// Ported from the v1 single-page app (www/index.html). Classic script: the
// studio files share one global scope and load in order (see studio.html).
"use strict";
// ---------- layers ----------
function norm(s) {
  const col = (s.col || []).map(c => Array.isArray(c) ? c.slice(0, 3) : typeof c === "string" ? rgb("#" + c.slice(-6)) : [0, 0, 0]);
  while (col.length < 3) col.push([0, 0, 0]);
  return {
    n: s.n || "", start: s.start ?? 0, stop: s.stop ?? COUNT, grp: s.grp || 1, spc: s.spc || 0, of: s.of || 0,
    on: s.on !== false, bri: s.bri ?? 255, col, fx: s.fx || 0, sx: s.sx ?? 128, ix: s.ix ?? 128,
    c1: s.c1 ?? 128, c2: s.c2 ?? 128, c3: s.c3 ?? 16, pal: s.pal || 0, rev: !!s.rev, mi: !!s.mi,
    o1: !!s.o1, o2: !!s.o2, o3: !!s.o3,
  };
}
const newLayer = (o = {}) => norm({ start: 0, stop: COUNT, col: [[255, 150, 60]], ...o });
const label = (s, i) => s.n || "Layer " + (i + 1);
const look = s => ({ fx: s.fx, sx: s.sx, ix: s.ix, c1: s.c1, c2: s.c2, c3: s.c3, pal: s.pal, o1: s.o1, o2: s.o2, o3: s.o3, rev: s.rev, mi: s.mi });

function mark(force) {           // undo checkpoint (edits within ~0.8s collapse into one)
  const now = Date.now();
  if (force || now - lastMark > 800) { hist.push(JSON.stringify({ L, focus })); if (hist.length > 100) hist.shift(); }
  lastMark = now;
}
function undo() {
  const h = hist.pop(); if (!h) return;
  const s = JSON.parse(h); L = s.L; focus = s.focus; checked.clear(); lastMark = 0;
  renderAll(); changed();
}

// Is LED p lit by layer s?  WLED: in [start, stop), light `grp`, skip `spc`, repeat;
// `of` rotates that within the segment.
function covers(s, p) {
  if (p < s.start || p >= s.stop) return false;
  const len = s.stop - s.start, per = s.grp + s.spc;
  const v = (((p - s.start - s.of) % len) + len) % len;
  return v % per < s.grp;
}
function litList(s) { const out = []; for (let p = s.start; p < s.stop; p++) if (covers(s, p)) out.push(p); return out; }

// ---------- sending ----------
let pushT = null;
function changed() {
  dirty = true; renderSendState();
  if (autoSend) { clearTimeout(pushT); pushT = setTimeout(send, 150); }
}
function renderSendState() {
  const s = $("#sendstate");
  s.textContent = autoSend ? "Every change goes straight to the lights" : dirty ? "Not sent: the lights are showing something else" : "The lights are showing your build";
  s.classList.toggle("dirty", dirty && !autoSend);
  $("#send").disabled = autoSend;
  renderDraft();
}
// ---- the draft "cart": what's in the build, and what changed since it was last sent ----
let sentSnap = [];          // JSON of each layer as the lights last got it; null = lights show something else
function renderDraft() {
  const snap = sentSnap, rows = L.map((s, i) => {
    const st = snap === null ? "" : i >= snap.length ? "new" : JSON.stringify(s) !== snap[i] ? "changed" : "";
    const cols = colorMode(s.fx) === "fixed" ? `<span class="dstrip" style="background:${fixedCss(s.fx)}"></span>`
      : (s.pal && WledSim.paletteCss(s)) ? `<span class="dstrip" style="background:${WledSim.paletteCss(s)}"></span>`
      : `<span class="dcols">${s.col.filter((c, k) => k === 0 || !isBlack(c)).map(c => `<i style="background:${hex(c)}"></i>`).join("")}</span>`;
    return { st, html: `<div class="row${s.on ? "" : " off"}" data-i="${i}" title="Click to select this layer">${cols}
      <span class="nm">${esc(label(s, i))}</span><span class="meta">${s.spc ? s.grp + "/" + (s.grp + s.spc) + " · " : ""}${esc(fxName(s.fx))}</span>
      ${st ? `<span class="dtag ${st}" title="${st === "new" ? "Added since you last sent" : "Changed since you last sent"}">${st}</span>` : ""}${s.on ? "" : `<span class="dtag">off</span>`}</div>` };
  });
  const changedN = rows.filter(r => r.st === "changed").length, newN = rows.filter(r => r.st === "new").length;
  const removedN = snap === null ? 0 : Math.max(0, snap.length - L.length), n = changedN + newN + removedN;
  $("#draftlist").innerHTML = rows.map(r => r.html).join("") || `<p class="muted">Your draft is empty. Build a pattern or add a layer.</p>`;
  $("#draftsum").innerHTML = `<b>${L.length} layer${L.length === 1 ? "" : "s"}</b> · ${L.filter(s => s.on).length} on` +
    (snap === null ? ` · <span class="warn">the lights are showing something else</span>`
      : n ? ` · <span class="warn">${[changedN && changedN + " changed", newN && newN + " new", removedN && removedN + " removed"].filter(Boolean).join(", ")}</span>`
      : ` · <span class="ok">✓ on the lights</span>`);
  if (COUNT) cacheSet("draft", { L, focus, dirty: dirty && !autoSend });   // an unsent draft survives a reload
  const badge = snap === null ? "•" : n ? String(n) : "";
  $("#draftdot").hidden = !badge || autoSend; $("#draftdot").textContent = badge;
  $("#gocartlbl").innerHTML = dirty && !autoSend ? `Review &amp; send${badge && badge !== "•" ? ` (${badge})` : ""}` : "Draft build";
  $("#gocart").classList.toggle("primary", dirty && !autoSend);
  // still-colors strip of the draft
  if (COUNT) { const [ctx, W] = sizeCanvas($("#cvDraft"), 14); stripRow(ctx, W, 0, 14, p => gam(buildColorAt(p))); }
}
$("#draftlist").addEventListener("click", e => { const r = e.target.closest("[data-i]"); if (r) setFocus(+r.dataset.i); });

async function send() {
  const seg = L.map((s, i) => ({ id: i, ...s, sel: i === focus, frz: false }));
  for (let k = L.length; k < devSegs; k++) seg.push({ id: k, stop: 0 });
  try {
    await api("/json/state", { on: true, seg });
    devSegs = L.length; power = true; dirty = false; sentSnap = L.map(x => JSON.stringify(x)); renderPower(); renderSendState();
    // The lights now show the build: watch the real thing instead of the preview.
    if (livePaused) setLivePaused(false);
    if (animate && !autoSend) setAnimate(false);
    stopPreview();
  } catch (e) { status("Couldn't send: " + e.message, true); }
}

// ---------- viewers ----------
const cvLive = $("#cvLive"), cvBuild = $("#cvBuild");
const STRIP_H = 26, GAP = 6;
const laneH = () => L.length > 20 ? 6 : L.length > 10 ? 8 : 11;
function sizeCanvas(cv, H) {
  const W = cv.clientWidth, dpr = devicePixelRatio || 1, ctx = cv.getContext("2d");
  if (cv.width !== Math.round(W * dpr) || cv.height !== Math.round(H * dpr)) { cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr); cv.style.height = H + "px"; }
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0); ctx.clearRect(0, 0, W, H);
  return [ctx, W];
}
// theme colors for the canvases (tokens.css); re-read when the theme changes
let themeTok = null;
function tok(k) {
  if (!themeTok) {
    const cs = getComputedStyle(document.documentElement), v = (n, f) => cs.getPropertyValue(n).trim() || f;
    themeTok = { strip: v("--strip-bg", "#000"), row: v("--canvas-row", "#1b1f27"), rowFocus: v("--canvas-row-focus", "#24365a"),
      select: v("--canvas-select", "#6aa8ff"), text: v("--canvas-text", "#8a91a0") };
  }
  return themeTok[k];
}
document.addEventListener("themechange", () => { themeTok = null; draw(); });
function stripRow(ctx, W, y, h, colorAt) {
  const px = W / COUNT;
  ctx.fillStyle = tok("strip"); ctx.fillRect(0, y, W, h);
  for (let p = 0; p < COUNT; p++) { const c = colorAt(p); if (c) { ctx.fillStyle = `rgb(${c[0]},${c[1]},${c[2]})`; ctx.fillRect(p * px, y, Math.max(px, 1), h); } }
}
let rafL = 0, rafB = 0;
function drawLive() { if (!rafL) rafL = requestAnimationFrame(() => { rafL = 0; drawLiveNow(); }); }
function drawBuild() { lanesStale = true; if (!rafB) rafB = requestAnimationFrame(() => { rafB = 0; drawBuildNow(); if (typeof notifyBuild === "function") notifyBuild(); }); }
function draw() { drawLive(); drawBuild(); }
function drawLiveNow() {
  const [ctx, W] = sizeCanvas(cvLive, STRIP_H); if (!COUNT) return;
  if (!frame) { ctx.fillStyle = tok("strip"); ctx.fillRect(0, 0, W, STRIP_H); return; }
  const m = frame.length / 3;
  stripRow(ctx, W, 0, STRIP_H, p => { const j = Math.min(m - 1, Math.floor(p * m / COUNT)) * 3; return [frame[j], frame[j + 1], frame[j + 2]]; });
}
// The build strip is animated by effects.js (WledSim) — an in-browser look-alike
// of WLED's effects — or shows each layer's still color when animation is off.
// The per-layer rows below it only change when the build does, so they're
// drawn once into an offscreen canvas and copied in each frame.
let effPrev = null, playingPl = -1;   // saved effect previewed on this strip; playlist running on the lights (see Effects tab)
let animate = false, lanesCv = document.createElement("canvas"), lanesStale = true, t0 = performance.now();
function colorAt(layers, p) { for (let i = layers.length - 1; i >= 0; i--) if (layers[i].on && covers(layers[i], p)) return layers[i].col[0]; return null; }
const buildColorAt = p => colorAt(L, p);
function drawBuildNow() {
  const lh = laneH(), H = STRIP_H + GAP + Math.max(1, L.length) * (lh + 2) + 12;
  const [ctx, W] = sizeCanvas(cvBuild, H); if (!COUNT) return;
  if (effPrev) { const mix = effMixer(effPrev.e, (performance.now() - effPrev.t0) / 1000)[2], P = effPrev.e.block + effPrev.e.gap; stripRow(ctx, W, 0, STRIP_H, p => gam(mix(p % P))); }
  else if (animate) { const fr = WledSim.render(L, COUNT, (performance.now() - t0) / 1000); stripRow(ctx, W, 0, STRIP_H, p => gam(fr[p])); }
  else stripRow(ctx, W, 0, STRIP_H, p => gam(buildColorAt(p)));
  const dpr = devicePixelRatio || 1, LH = H - STRIP_H;
  if (lanesStale || lanesCv.width !== Math.round(W * dpr) || lanesCv.height !== Math.round(LH * dpr)) { drawLanes(W, LH, dpr); lanesStale = false; }
  ctx.drawImage(lanesCv, 0, STRIP_H, W, LH);
}
function drawLanes(W, LH, dpr) {
  lanesCv.width = Math.round(W * dpr); lanesCv.height = Math.round(LH * dpr);
  const ctx = lanesCv.getContext("2d"), lh = laneH(), px = W / COUNT, H = LH;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0); ctx.clearRect(0, 0, W, LH);
  L.forEach((s, i) => {
    const y = GAP + i * (lh + 2);
    ctx.fillStyle = i === focus ? tok("rowFocus") : tok("row"); ctx.fillRect(0, y, W, lh);
    ctx.globalAlpha = s.on ? 1 : .3; ctx.fillStyle = hex(gam(s.col[0]));
    for (let p = s.start; p < s.stop; p++) if (covers(s, p)) ctx.fillRect(p * px, y, Math.max(px, 1), lh);
    ctx.globalAlpha = 1;
    if (i === focus || checked.has(i)) { ctx.strokeStyle = tok("select"); ctx.globalAlpha = i === focus ? 1 : .55; ctx.lineWidth = 1; ctx.strokeRect(s.start * px + .5, y + .5, (s.stop - s.start) * px - 1, lh - 1); ctx.globalAlpha = 1; }
  });
  ctx.fillStyle = tok("text"); ctx.font = "10px system-ui"; ctx.textBaseline = "bottom";
  // index labels at least ~36 px apart, whatever the width (phones)
  const step = [5, 10, 25, 50, 100, 250, 500, 1000, 2500, 5000].find(s => s * px >= 36) || 10000;
  for (let p = 0; p <= COUNT; p += step) { ctx.fillText(p, Math.min(p * px, W - ctx.measureText(String(p)).width), H); }
}
let drag = null;
cvBuild.addEventListener("pointerdown", e => {
  if (!COUNT) return;
  const r = cvBuild.getBoundingClientRect(), x = e.clientX - r.left, y = e.clientY - r.top;
  const p = clamp(Math.floor(x / r.width * COUNT), 0, COUNT - 1);
  if (y < STRIP_H + GAP / 2) { for (let i = L.length - 1; i >= 0; i--) if (L[i].on && covers(L[i], p)) { setFocus(i); break; } return; }
  const i = Math.floor((y - STRIP_H - GAP) / (laneH() + 2));
  if (i < 0 || i >= L.length) return;
  setFocus(i); mark(true);
  drag = { i, a: p }; cvBuild.setPointerCapture(e.pointerId);
});
cvBuild.addEventListener("pointermove", e => {
  if (!drag) return;
  const r = cvBuild.getBoundingClientRect(), p = clamp(Math.floor((e.clientX - r.left) / r.width * COUNT), 0, COUNT - 1);
  const s = L[drag.i]; s.start = Math.min(drag.a, p); s.stop = Math.max(drag.a, p) + 1;
  drawBuild(); updateRow(drag.i); renderEditor();
});
cvBuild.addEventListener("pointerup", () => { if (drag) { drag = null; changed(); } });
addEventListener("resize", draw);   // the pattern tile redraws itself (pattern.js): it may not be loaded yet when a resize fires
// ~30 fps animation of the build strip while it's on screen
let lastAnim = 0;
function animLoop(ts) {
  requestAnimationFrame(animLoop);
  if (document.hidden || !COUNT || ts - lastAnim < 33) return;
  const fxOn = animFx && $("#fxdlg").open;
  if (!animate && !fxOn && !effPrev) return;
  lastAnim = ts;
  if (animate || effPrev) drawBuildNow();
  if (fxOn) drawFxPrev();
}
requestAnimationFrame(animLoop);
function setAnimate(v) { animate = v; $("#anim").checked = v; drawBuild(); }
$("#anim").onchange = e => { setAnimate(e.target.checked); ui.animate = e.target.checked; saveUi(); };
setAnimate(!!ui.animate);   // off unless you've turned it on in this browser

// live view over WLED's websocket ({"lv":true} → binary 'L' frames of RGB)
let ws = null;
let lastWsMsg = 0, lastFrame = 0, liveElsewhere = false, lastProbe = 0;
function takeLive() { if (ws && ws.readyState === 1) { ws.send(JSON.stringify({ lv: true })); lastFrame = performance.now(); } liveElsewhere = false; renderLivePause(); }
function connectWs() {
  if (ws) return;
  let me;
  try { me = ws = new WebSocket(WS_URL); } catch { return; }
  lastWsMsg = lastFrame = performance.now(); liveElsewhere = false;
  ws.binaryType = "arraybuffer";
  ws.onopen = () => { if (ws !== me) return; if (!livePaused) ws.send(JSON.stringify({ lv: true })); renderLivePause(); };
  ws.onmessage = ev => {
    if (ws !== me) return;
    lastWsMsg = performance.now();
    if (typeof ev.data === "string") {
      try {
        const d = JSON.parse(ev.data);
        if (d.state) { power = d.state.on; $("#bri").value = d.state.bri; renderPower(); setPlaying(d.state.on ? d.state.pl : -1); }
        if (d.info) {
          renderPowerChip(d.info);
          // frames stopped but the socket answers: the live view went to another device. Take it back once that one's gone.
          if (performance.now() - lastFrame > 6000 && !livePaused) {
            if (d.info.ws <= 1) takeLive(); else if (!liveElsewhere) { liveElsewhere = true; renderLivePause(); }
          }
        }
      } catch {}
      return;
    }
    lastFrame = performance.now();
    if (liveElsewhere) { liveElsewhere = false; renderLivePause(); }
    const b = new Uint8Array(ev.data);
    if (b[0] !== 76 || livePaused) return;       // 'L'
    frame = b.subarray(b[1] === 2 ? 4 : 2);      // v2 = 2D header with width/height
    drawLive();
    if (typeof notifyLive === "function") notifyLive();
  };
  const opened = performance.now();
  // The server ends the live view every few minutes (the studio server's controller proxy); reconnect
  // straight away after a long session, and wait a little after a quick failure.
  ws.onclose = () => {
    if (ws !== me) return; ws = null;
    const longLived = performance.now() - opened > 60000;
    if (!longLived) { $("#livedot").classList.remove("ok"); $("#livenote").textContent = "reconnecting…"; }
    setTimeout(() => { if (!document.hidden && !studioPoweredOff) connectWs(); }, longLived ? 0 : 3000);
  };
}
function dropWs() { const old = ws; ws = null; if (old) { old.onclose = null; try { old.close(); } catch {} } }
// A phone that slept can leave the socket looking open but dead: if the live
// view hasn't heard anything for a while, start a fresh connection.
// WLED streams the live view to one device at a time (whoever asked last), so
// when frames stop, first ask whether the socket is alive ({"v":true} gets a
// state+info reply) instead of reconnecting, which would grab the stream back
// from whoever is watching. No reply at all: the socket is dead, reconnect.
setInterval(() => {
  if (document.hidden || !ws || ws.readyState !== 1 || livePaused) return;
  const now = performance.now();
  if (now - lastWsMsg > 15000) { dropWs(); connectWs(); return; }
  if (now - lastFrame > 6000 && now - lastProbe > (liveElsewhere ? 10000 : 5000)) { lastProbe = now; ws.send('{"v":true}'); }
}, 3000);
// Changes made on other devices: presets.json's modified time is in /json/info
// (cheap to check); the studio file is small, so it's simply re-read.
let lastPmt = null;
setInterval(async () => {
  if (document.hidden || !COUNT || lockDepth || storeFlushing) return;
  try {
    const info = await api("/json/info"); renderPowerChip(info);
    const pmt = info.fs?.pmt;
    if (lastPmt !== null && pmt !== lastPmt) await loadPresets();
    lastPmt = pmt;
    const before = JSON.stringify(store);
    if (await loadStore() && JSON.stringify(store) !== before) renderStoreViews();
  } catch {}
}, 45000);
let hiddenAt = 0;
// The live view's connection is closed while the page is hidden (another tab,
// the app in the background, the phone locked): the controller only has room
// for a few connections, and a sleeping phone can hold one open for ages.
document.addEventListener("visibilitychange", () => {
  if (document.hidden) { hiddenAt = Date.now(); dropWs(); $("#livedot").classList.remove("ok"); $("#livenote").textContent = "paused while hidden"; return; }
  if (!ws || ws.readyState > 1) { dropWs(); connectWs(); }
  if (COUNT && Date.now() - hiddenAt > 60000) { loadPresets(); loadStore().then(renderStoreViews); }   // back after a while: catch up on changes made elsewhere
});
// Pausing stops the controller streaming frames to this page (the strip keeps
// its last frame); the lights themselves are unaffected.
let livePaused = false;
function renderLivePause() {
  const up = ws && ws.readyState === 1;
  $("#livedot").classList.toggle("ok", up && !livePaused && !liveElsewhere);
  $("#livenote").textContent = !up ? "reconnecting…" : livePaused ? "paused" : liveElsewhere ? "showing on another device" : "live";
  $("#livetake").hidden = !(up && liveElsewhere && !livePaused);
  $("#livepause").textContent = livePaused ? "Resume" : "Pause";
  $("#livepause").classList.toggle("on", livePaused);
}
function setLivePaused(v) {
  livePaused = v;
  if (ws && ws.readyState === 1 && (!v || !liveElsewhere)) ws.send(JSON.stringify({ lv: !v }));
  if (!v) { lastFrame = performance.now(); liveElsewhere = false; }
  renderLivePause();
}
$("#livepause").onclick = () => setLivePaused(!livePaused);
$("#livetake").onclick = takeLive;

