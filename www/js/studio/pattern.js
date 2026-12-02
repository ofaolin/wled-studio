// WLED Studio — studio page: pattern builder and color sets
// Ported from the v1 single-page app (www/index.html). Classic script: the
// studio files share one global scope and load in order (see studio.html).
"use strict";
// ---------- pattern designer ----------
// The pattern is one repeat ("unit") of cells, each a color index or -1 (off).
// Each run of same-colored cells becomes one WLED layer that lights `width` of
// every `unit` LEDs. The layer's start is moved to the run's position rather
// than using WLED's offset, which wraps around the segment and can misplace
// the first few LEDs when the strip isn't a whole number of repeats.
// Ready-made color sets for the pattern builder, grouped for the dropdown.
// "Off" can't be a color (black LEDs are just dark); use Quick fill's gaps
// for black. Holidays are in calendar order.
const SETS = {
  "Everyday": {
    "Rainbow": ["#ff0000", "#ff8000", "#ffff00", "#00ff00", "#0060ff", "#8000ff"],
    "Warm white": ["#ffb060", "#ff9a40"],
    "Cool white": ["#ffffff", "#c8dcff"],
    "Pastel": ["#ff9ad5", "#9ad0ff", "#b8ffb0", "#fff3a0"],
    "Sunset": ["#ff2a00", "#ff6a00", "#ff0060", "#a000ff"],
    "Ocean": ["#0030ff", "#00a0ff", "#00ffd0", "#0000a0"],
    "Forest": ["#00a000", "#40ff20", "#806000"],
    "Fire": ["#ff2000", "#ff6000", "#ffa000", "#ff0000"],
    "Ice": ["#ffffff", "#80d0ff", "#0060ff"],
    "Neon": ["#ff00a0", "#00ffff", "#a0ff00", "#ff6000"],
    "Northern lights": ["#00ff60", "#00c0a0", "#6000ff", "#a000ff"],
  },
  // Team colors, tuned for LEDs (black can't light, so it's left to Quick fill's
  // gaps; LED blues/reds are pushed a little brighter than the print colors).
  "Utah Utes": {
    "Crimson & white": ["#e00010", "#ffffff"],
    "Crimson": ["#e00010", "#ff3030"],
    "Game day": ["#e00010", "#ffffff", "#e00010", "#909090"],
  },
  "Utah Mammoth": {
    "Mountain blue & white": ["#4aa8ff", "#ffffff"],
    "Mountain blue": ["#4aa8ff", "#1a70e0"],
    "Ice night": ["#4aa8ff", "#ffffff", "#1a70e0"],
  },
  "Church year (liturgical colors)": {
    "All seasons": ["#6000c0", "#ffffff", "#c00020", "#00a020", "#ff60a0"],
    "Ordinary Time": ["#00a020", "#60ff40"],
  },
  "New Year's": {
    "Gold & silver": ["#ffb000", "#c8dcff"],
    "Midnight": ["#0010a0", "#ffb000", "#ffffff"],
    "Champagne": ["#ffc040", "#ffe0a0", "#ffffff"],
    "Neon party": ["#ff00c0", "#00e0ff", "#ffc000"],
  },
  "Epiphany": {
    "Star of Bethlehem": ["#ffc040", "#ffffff"],
    "Three Kings": ["#ffb000", "#8000c0", "#c00020"],
  },
  "Valentine's Day": {
    "Red & pink": ["#ff0000", "#ff2080"],
    "Candy hearts": ["#ff60a0", "#ff0000", "#ffffff", "#c080ff"],
    "Roses": ["#b00000", "#ff2050", "#ff90a0"],
  },
  "Mardi Gras": {
    "Purple, gold & green": ["#8000ff", "#ffb000", "#00c000"],
    "Carnival": ["#8000ff", "#ffb000", "#00c000", "#ff00a0"],
  },
  "St. Patrick's Day": {
    "Shamrock": ["#00c000", "#80ff40"],
    "Irish flag": ["#00c000", "#ffffff", "#ff6000"],
    "Pot of gold": ["#00c000", "#ffb000"],
  },
  "Lent & Ash Wednesday": {
    "Lenten purple": ["#6000c0", "#a060ff"],
    "Ashes": ["#6000c0", "#806080"],
  },
  "Palm Sunday": {
    "Palms": ["#00a020", "#60ff40"],
    "Palms & red": ["#00a020", "#c00020"],
  },
  "Holy Week & Good Friday": {
    "Passion red": ["#a00010", "#ff0000"],
    "Good Friday": ["#a00010", "#5000a0"],
  },
  "Easter": {
    "Pastel eggs": ["#ff9ad5", "#fff080", "#c8a0ff", "#a0ffc8", "#90d0ff"],
    "Spring": ["#c8a0ff", "#fff080", "#a0ffc8"],
    "Chicks & bunnies": ["#ffe000", "#ffffff", "#ff9ad5"],
    "He is risen: white & gold": ["#ffffff", "#ffc040"],
    "Easter sunrise": ["#ff6000", "#ffb000", "#ffffff", "#80c0ff"],
    "Lilies": ["#ffffff", "#fff0a0", "#40c040"],
  },
  "Ascension": {
    "Heavenward": ["#ffffff", "#80c0ff", "#ffc040"],
  },
  "Pentecost": {
    "Tongues of fire": ["#ff0000", "#ff6000", "#ffb000"],
    "Spirit": ["#ff0000", "#ffffff"],
  },
  "Trinity Sunday": {
    "Trinity": ["#ffffff", "#ffc040", "#00a020"],
  },
  "Earth Day": {
    "Earth": ["#00a000", "#0060ff", "#40ff20"],
    "Leaves": ["#00c000", "#80ff00", "#ffe000"],
  },
  "4th of July & patriotic": {
    "Red, white & blue": ["#ff0000", "#ffffff", "#0030ff"],
    "Fireworks": ["#ff0000", "#ffffff", "#0030ff", "#ffb000"],
    "Stars": ["#0030ff", "#ffffff"],
    "Stripes": ["#ff0000", "#ffffff"],
  },
  "Halloween": {
    "Pumpkin & purple": ["#ff5000", "#8000ff"],
    "Spooky": ["#ff5000", "#8000ff", "#20ff00"],
    "Candy corn": ["#ffd000", "#ff6000", "#ffffff"],
    "Haunted": ["#8000ff", "#20ff00"],
    "Blood moon": ["#ff0000", "#ff4000"],
    "Jack-o'-lantern": ["#ff5000", "#ffa000"],
  },
  "All Saints' Day": {
    "Saints": ["#ffffff", "#ffc040"],
    "Saints & martyrs": ["#ffffff", "#ffc040", "#c00020"],
  },
  "Thanksgiving & autumn": {
    "Harvest": ["#ff6000", "#ffa000", "#b00020", "#ffd060"],
    "Autumn leaves": ["#ff2000", "#ff7000", "#ffc000"],
    "Cranberry & gold": ["#c00030", "#ffb000"],
  },
  "Advent": {
    "Advent candles": ["#6000c0", "#6000c0", "#ff60a0", "#6000c0"],
    "Advent blue": ["#0020a0", "#4080ff", "#ffffff"],
    "Waiting & hope": ["#6000c0", "#ff60a0", "#ffffff"],
  },
  "St. Nicholas Day": {
    "Bishop's red & gold": ["#c00020", "#ffc040", "#ffffff"],
  },
  "Christmas": {
    "Red & green": ["#ff0000", "#00ff20"],
    "Red, green & white": ["#ff0000", "#00ff20", "#ffffff"],
    "Classic C9 multicolor": ["#ff0000", "#00c000", "#0040ff", "#ff8000", "#ff00a0"],
    "Old-fashioned": ["#ff0000", "#00c000", "#ffb000", "#0040ff"],
    "Candy cane": ["#ff0000", "#ffffff"],
    "Icicles": ["#ffffff", "#a0d8ff", "#4080ff"],
    "Gold & red": ["#ffb000", "#ff0000"],
    "Evergreen & gold": ["#00a020", "#ffb000"],
    "Warm white & red": ["#ffb060", "#ff0000"],
    "Nativity": ["#ffc040", "#ffffff", "#0020a0"],
    "Silent night": ["#0020a0", "#ffffff", "#ffc040"],
  },
  "Winter": {
    "Snow": ["#ffffff", "#c8e8ff"],
    "Frost": ["#ffffff", "#60c0ff", "#a000ff"],
  },
};
const setColors = v => { const [g, n] = v.split("|"); return SETS[g] && SETS[g][n]; };
let colors = SETS.Christmas["Red, green & white"].slice(), paint = 0, cells = [0, 1, 2];
const cellColor = i => i < 0 ? null : colors[i];
function runs() {
  const out = []; let i = 0;
  while (i < cells.length) { let j = i; while (j + 1 < cells.length && cells[j + 1] === cells[i]) j++; if (cells[i] >= 0) out.push({ c: cells[i], pos: i, w: j - i + 1 }); i = j + 1; }
  return out;
}
// The palette rail: one square per color (× in its corner removes it), a +
// square to add one, and the eraser ("off"). The selected square carries an
// invisible color input on top, so tapping it again opens the color picker.
const ERASER = `<svg viewBox="0 0 12 12" width="22" height="22" shape-rendering="crispEdges" aria-hidden="true">
  <rect x="5" y="1" width="2" height="1" fill="#ffd0e0"/><rect x="4" y="2" width="4" height="1" fill="#ff8fb4"/><rect x="3" y="3" width="5" height="1" fill="#ff8fb4"/>
  <rect x="8" y="2" width="1" height="2" fill="#d05a85"/><rect x="2" y="4" width="5" height="1" fill="#ff8fb4"/><rect x="7" y="4" width="1" height="1" fill="#d05a85"/>
  <rect x="1" y="5" width="4" height="1" fill="#f2f4f8"/><rect x="5" y="5" width="2" height="1" fill="#d05a85"/><rect x="1" y="6" width="3" height="1" fill="#f2f4f8"/>
  <rect x="4" y="6" width="2" height="1" fill="#a8b0bc"/><rect x="1" y="7" width="2" height="1" fill="#f2f4f8"/><rect x="3" y="7" width="2" height="1" fill="#a8b0bc"/>
  <rect x="2" y="8" width="2" height="1" fill="#a8b0bc"/><rect x="1" y="10" width="10" height="1" fill="#5a6478"/></svg>`;
// The palette sits level with the "Repeat Pattern" section and follows it as
// the popup scrolls, staying inside the popup (or the screen, on phones).
const phoneMQ = matchMedia("(max-width:700px)");
function dockRail() {
  const rail = $("#paints");
  if (phoneMQ.matches) { if (rail.parentElement.id !== "repeatwrap") $("#repeatwrap").prepend(rail); rail.style.top = ""; }
  else if (rail.parentElement.id !== "patdlg") $("#patdlg").prepend(rail);
}
phoneMQ.addEventListener("change", () => { dockRail(); placeRail(); });
function placeRail() {
  dockRail();
  const d = $("#patdlg"); if (!d.open || phoneMQ.matches) return;
  const rail = $("#paints"), head = $("#repeathead").getBoundingClientRect(), box = d.getBoundingClientRect();
  const top0 = box.top + 54, top1 = box.bottom - rail.offsetHeight - 12;
  rail.style.top = (clamp(head.top, top0, Math.max(top0, top1)) - box.top) + "px";
}
function renderPaints() {
  $("#paintlist").innerHTML = colors.map((c, i) => `<div class="pw">
      <button class="paint${i === paint ? " sel" : ""}" data-p="${i}" style="background:${c}" title="${i === paint ? "Painting with this color: tap again to change it" : "Paint with this color"}"></button>
      ${i === paint ? `<input type="color" class="pick" value="${c}" title="Change this color (boxes painted with it update too)">` : ""}
      ${colors.length > 1 ? `<span class="px" data-del="${i}" title="Remove this color (its boxes turn off)">×</span>` : ""}</div>`).join("") +
    `<div class="pw"><button class="paint add" data-addcolor="1" title="Add a color (opens the color picker)">+</button></div>
     <div class="rail-sep"></div>
     <div class="pw"><button class="paint offc${paint === -1 ? " sel" : ""}" data-p="-1" title="Eraser: paint boxes off (dark)">${ERASER}</button></div>`;
  placeRail();
}
$("#patdlg .patscroll").addEventListener("scroll", placeRail, { passive: true });
addEventListener("resize", () => { placeRail(); drawTile(); });
function renderCells() {
  $("#len").value = cells.length;
  $("#cells").innerHTML = cells.map((c, i) => `<div class="cell${c < 0 ? " offc" : ""}" data-c="${i}" style="${c >= 0 ? "background:" + colors[c] : ""}" title="LED ${i + 1} of the repeat: click or drag to paint">${i % 5 === 0 || i === cells.length - 1 ? `<span>${i + 1}</span>` : ""}</div>`).join("");
  renderPatInfo();
  drawTile();
}
// "· 2 lit, 1 off · repeats 100× · makes 2 layers" for the chosen Where, and a
// warning when the result wouldn't fit the controller's layer (segment) limit
function renderPatInfo() {
  const r = runs(), lit = cells.filter(c => c >= 0).length, rs = COUNT ? whereRanges() : [];
  const reps = rs.reduce((t, [a, b]) => t + Math.floor((b - a) / cells.length), 0);
  const n = COUNT ? patternLayers().length : r.length, add = $("#pmode").value === "add";
  $("#unitinfo").textContent = `· ${lit} lit, ${cells.length - lit} off · repeats ${COUNT ? reps : "?"}× · makes ${n} layer${n === 1 ? "" : "s"}`;
  $("#pmsg").textContent = (add ? L.length : 0) + n <= MAXSEG ? ""
    : add && n <= MAXSEG ? `On top of your ${L.length} layers that makes ${L.length + n}. This controller allows ${MAXSEG} layers, so pick Replace or simplify the pattern.`
    : `That's ${n} layers${rs.length > 1 ? ` (${r.length} color blocks × ${rs.length} ranges)` : ""}. This controller allows ${MAXSEG} layers, so simplify the pattern.`;
}
// The strip under the boxes: for the whole strip, a close-up of the pattern
// repeating; for part of it, the whole strip as it would look afterwards, the
// LEDs outside Where dimmed and Where's range(s) underlined.
function drawTile() {
  const cv = $("#tile"), H = 16, [ctx, W] = sizeCanvas(cv, H);
  ctx.fillStyle = "#000"; ctx.fillRect(0, 0, W, H);
  if ($("#pover").value === "all" || !COUNT) {
    const n = Math.max(cells.length * 4, 60), px = W / n;
    for (let p = 0; p < n; p++) { const c = cellColor(cells[p % cells.length]); if (c) { ctx.fillStyle = c; ctx.fillRect(p * px + .5, 2, Math.max(px - 1, 1), H - 4); } }
    return;
  }
  const rs = whereRanges(), layers = ($("#pmode").value === "add" ? L : []).concat(patternLayers()), px = W / COUNT;
  const inside = p => rs.some(([a, b]) => p >= a && p < b);
  for (let p = 0; p < COUNT; p++) {
    const c = colorAt(layers, p); if (!c) continue;
    ctx.globalAlpha = inside(p) ? 1 : .4; ctx.fillStyle = `rgb(${c[0]},${c[1]},${c[2]})`;
    ctx.fillRect(p * px, 1, Math.max(px, 1), H - 6);
  }
  ctx.globalAlpha = 1; ctx.fillStyle = "#6aa8ff";
  for (const [a, b] of rs) ctx.fillRect(a * px, H - 3, Math.max((b - a) * px, 1), 3);
}
$("#paints").addEventListener("click", e => {
  const del = e.target.closest("[data-del]");
  if (del) {
    const k = +del.dataset.del; colors.splice(k, 1); cells = cells.map(c => c === k ? -1 : c > k ? c - 1 : c);
    paint = paint === k ? Math.min(k, colors.length - 1) : paint > k ? paint - 1 : paint;
    renderPaints(); renderCells(); return;
  }
  if (e.target.closest("#patfavs") || e.target.id === "savemyset") return;    // handled separately
  if (e.target.closest("[data-addcolor]")) {
    colors.push("#ffffff"); paint = colors.length - 1; renderPaints();
    const pk = $("#paints .pick");
    try { pk.showPicker(); } catch { pk.click(); }
    return;
  }
  const b = e.target.closest(".paint[data-p]"); if (b) { paint = +b.dataset.p; renderPaints(); }
});
$("#paints").addEventListener("input", e => {
  if (!e.target.classList.contains("pick")) return;
  colors[paint] = e.target.value; e.target.previousElementSibling.style.background = colors[paint]; renderCells();
});
// ---- color-set picker: groups on the left, that group's sets on the right ----
// "★ My sets" are your own (shared, in the studio file). The chosen group is
// remembered in this browser so the list doesn't jump back to the top.
let setGroup = ui.setGroup || "Christmas", setPicked = null;
const groupSets = g => g === "★ My sets" ? Object.fromEntries(store.mySets.map(x => [x.name, x.colors])) : (SETS[g] || {});
const strip = cs => `<span class="strip">${cs.map(c => `<i style="background:${c}"></i>`).join("")}</span>`;
// The same picker appears in the pattern builder and, as a popup, in the custom
// effect builder; both remember the same group.
const groupsHtml = () => ["★ My sets", ...Object.keys(SETS)].map(g => `<button class="gi${g === setGroup ? " sel" : ""}" data-g="${esc(g)}" title="Show the ${esc(g)} color sets">${esc(g)}<span class="n">${Object.keys(groupSets(g)).length}</span></button>`).join("");
function setsHtml(isSel, emptyMine) {
  const sets = groupSets(setGroup), mine = setGroup === "★ My sets";
  return Object.entries(sets).map(([n, cs]) => `<button class="si${isSel(n, cs) ? " sel" : ""}" data-set="${esc(n)}" title="Use these colors: ${esc(n)}">${strip(cs)}<span class="nm">${esc(n)}</span>${mine ? `<span class="x" data-delset="${esc(n)}" title="Delete this set">×</span>` : ""}</button>`).join("") ||
    `<p class="muted" style="padding:6px">${mine ? emptyMine : "No sets."}</p>`;
}
function renderSetGroups() { for (const id of ["#setgroups", "#esetgroups"]) { const el = $(id); if (el) el.innerHTML = groupsHtml(); } }
function renderSetList() {
  $("#setlist").innerHTML = setsHtml(n => setPicked === setGroup + "|" + n, "No sets of your own yet. Pick colors below, then Save as my set…");
  $("#esetlist").innerHTML = setsHtml((n, cs) => cs.length === eff.colors.length && cs.every((c, i) => c.toLowerCase() === String(eff.colors[i]).toLowerCase()),
    "No sets of your own yet. Use Save current as my set… to keep the effect's colors as one.");
}
function pickGroup(e) {
  const b = e.target.closest("[data-g]"); if (!b) return;
  setGroup = ui.setGroup = b.dataset.g; saveUi(); renderSetGroups(); renderSetList();
}
function deleteMySet(e) {
  const del = e.target.closest("[data-delset]"); if (!del) return false;
  const n = del.dataset.delset; if (confirm(`Delete your set “${n}”?`)) updateStore(st => { st.mySets = st.mySets.filter(x => x.name !== n); });
  return true;
}
$("#setgroups").addEventListener("click", pickGroup);
$("#esetgroups").addEventListener("click", pickGroup);
$("#setlist").addEventListener("click", e => {
  if (deleteMySet(e)) return;
  const b = e.target.closest("[data-set]"); if (!b) return;
  const cs = groupSets(setGroup)[b.dataset.set]; if (!cs) return;
  colors = cs.slice(); paint = 0; setPicked = setGroup + "|" + b.dataset.set;
  quickFill();                  // redraw the boxes with the new colors (Quick fill's widths)
  renderPaints(); renderSetList();
});
$("#savemyset").onclick = () => {
  const name = (prompt("Name for this color set:", "") || "").trim(); if (!name) return;
  const cs = colors.slice();
  updateStore(st => { st.mySets = st.mySets.filter(x => x.name !== name); st.mySets.push({ name, colors: cs }); });
  setGroup = ui.setGroup = "★ My sets"; saveUi(); setPicked = setGroup + "|" + name; renderSetGroups(); renderSetList();
};
$("#patfavs").addEventListener("click", e => {
  if (e.target.dataset.rm) return updateStore(st => setMember(st.favColors, e.target.dataset.rm, false));
  if (e.target.dataset.add) { if (paint >= 0) { const c = colors[paint]; updateStore(st => setMember(st.favColors, c, true)); } return; }
  const f = e.target.closest(".fav"); if (!f) return;
  colors.push(f.dataset.c); paint = colors.length - 1; renderPaints(); renderCells();
});

// pattern effect (chosen in the effect picker)
let patFx = 0;
function setPatFx(id) {
  patFx = id; $("#peffbtn").textContent = fxName(id) + " ▾";
  const m = colorMode(id), el = $("#pefftag");
  el.textContent = m === "palette" ? "brings its own colors: the pattern's layers will use your colors through a “* Color” palette" : m === "fixed" ? "built-in colors: your pattern colors won't show" : "";
  el.className = "cnote" + (m === "fixed" ? " fixed" : "");
}
$("#peffbtn").onclick = () => openFx("pattern");

let painting = false;
function paintCell(el) { const i = +el.dataset.c; if (cells[i] === paint) return; cells[i] = paint; renderCells(); }
$("#cells").addEventListener("pointerdown", e => { const el = e.target.closest(".cell"); if (!el) return; painting = true; e.preventDefault(); paintCell(el); });
$("#cells").addEventListener("pointermove", e => {
  if (!painting) return;
  const el = document.elementFromPoint(e.clientX, e.clientY)?.closest?.(".cell"); if (el) paintCell(el);
});
addEventListener("pointerup", () => painting = false);
function setLen(n) {
  n = clamp(n | 0, 1, 64);
  if (n > cells.length) cells = cells.concat(Array(n - cells.length).fill(-1)); else cells = cells.slice(0, n);
  renderCells();
}
$("#len").onchange = e => setLen(+e.target.value);
$("#lenminus").onclick = () => setLen(cells.length - 1);
$("#lenplus").onclick = () => setLen(cells.length + 1);
document.querySelector(".qfill").addEventListener("click", e => {
  const b = e.target.closest("[data-step]"); if (!b) return;
  const el = $("#" + b.dataset.step); el.value = clamp((+el.value || 0) + +b.dataset.d, +el.min, +el.max);
  quickFill();
});
// the boxes follow the numbers as you type (no Fill button)
["#qw", "#qg"].forEach(id => $(id).addEventListener("input", quickFill));
function quickFill() {
  const w = Math.max(1, +$("#qw").value || 1), g = Math.max(0, +$("#qg").value || 0);
  cells = colors.flatMap((_, i) => Array(w).fill(i).concat(Array(g).fill(-1))).slice(0, 64);
  renderCells();
}

// ---- Where the pattern goes ----
// "all" (the whole strip), "focus" (the selected layer's LEDs), or a run or
// section of a layout that includes this controller ("r:<layout>:<run>",
// "s:<layout>:<section>"; server mode only, read from /api/layouts each time
// the builder opens). A section with several ranges gets the pattern in each
// range, every range starting with the pattern's first box, so the pieces
// (e.g. two windows) match.
let whereGroups = [];            // [{ name, runs: [{ v, label, ranges }], sections: [...] }]
const whereOpts = new Map();     // value → { label, ranges: [[start, stop)…] }
let pmodeTouched = false;        // the user picked a Result themselves since the builder opened
const ledsText = rs => "LEDs " + rs.slice(0, 3).map(([a, b]) => b - a > 1 ? `${a}–${b - 1}` : `${a}`).join(", ") + (rs.length > 3 ? ` +${rs.length - 3} more` : "");
// sorted, overlaps merged, clipped to the strip
function cleanRanges(rs) {
  const out = [];
  for (const [a, b] of rs.map(([a, b]) => [clamp(a | 0, 0, COUNT), clamp(b | 0, 0, COUNT)]).filter(([a, b]) => b > a).sort((x, y) => x[0] - y[0])) {
    const last = out[out.length - 1];
    if (last && a <= last[1]) last[1] = Math.max(last[1], b); else out.push([a, b]);
  }
  return out;
}
function whereRanges(v = $("#pover").value) {
  const src = L[focus];
  if (v === "focus" && src) return cleanRanges([[src.start, src.stop]]);
  const o = whereOpts.get(v);
  return cleanRanges(o ? o.ranges : [[0, COUNT]]);
}
async function loadWhere() {
  if (!SERVER_MODE || !CID) return;
  const get = async url => { const r = await fetch(url, { headers: { Accept: "application/json" } }); if (!r.ok) throw new Error("HTTP " + r.status); return r.json(); };
  try {
    const list = ((await get("/api/layouts")).layouts || []).filter(l => (l.controllers || []).includes(CID));
    const full = (await Promise.all(list.map(l => get("/api/layouts/" + encodeURIComponent(l.id)).catch(() => null)))).filter(Boolean);
    whereOpts.clear();
    whereGroups = full.map(lay => {
      const g = { name: lay.name || "Layout", runs: [], sections: [] };
      (lay.runs || []).forEach((r, i) => {
        if (r.controllerId !== CID || !(r.count > 0)) return;
        const ranges = [[r.start | 0, (r.start | 0) + (r.count | 0)]], v = `r:${lay.id}:${r.id ?? i}`, label = `${r.name || "Run"} · ${ledsText(ranges)}`;
        g.runs.push({ v, label }); whereOpts.set(v, { label, ranges });
      });
      (lay.sections || []).forEach((s, i) => {
        const ranges = (s.ranges || []).filter(x => Array.isArray(x) && x[1] > x[0]);
        if (s.controllerId !== CID || !ranges.length) return;
        const v = `s:${lay.id}:${s.id ?? i}`, label = `${s.name || "Section"} · ${ledsText(ranges)}`;
        g.sections.push({ v, label }); whereOpts.set(v, { label, ranges });
      });
      return g;
    }).filter(g => g.runs.length || g.sections.length);
  } catch { /* no layouts: just the strip and the selected layer */ }
}
function renderWhere() {
  const sel = $("#pover"), v = sel.value, s = L[focus];
  const opt = (v, t) => `<option value="${esc(v)}">${esc(t)}</option>`;
  sel.innerHTML = opt("all", `The whole strip${COUNT ? ` · LEDs 0–${COUNT - 1}` : ""}`) +
    (s ? opt("focus", `The selected layer: ${label(s, focus)} · ${ledsText([[s.start, s.stop]])}`) : "") +
    whereGroups.map(g => (g.runs.length ? `<optgroup label="${esc("Runs · " + g.name)}">${g.runs.map(o => opt(o.v, o.label)).join("")}</optgroup>` : "") +
      (g.sections.length ? `<optgroup label="${esc("Sections · " + g.name)}">${g.sections.map(o => opt(o.v, o.label)).join("")}</optgroup>` : "")).join("");
  sel.value = [...sel.options].some(o => o.value === v) ? v : "all";
}
// Anything but the whole strip adds on top by default, so the rest of your
// build isn't erased; unless you picked a Result yourself this time.
function syncResult() { if (!pmodeTouched) $("#pmode").value = $("#pover").value === "all" ? "replace" : "add"; }
function wherePicked() { renderPatInfo(); drawTile(); if ($("#fxdlg").open && typeof drawFxPrev === "function") drawFxPrev(); }
$("#pover").addEventListener("change", () => { syncResult(); wherePicked(); });
$("#pmode").addEventListener("change", () => { pmodeTouched = true; wherePicked(); });
function fits(n, replace) {
  if ((replace ? 0 : L.length) + n <= MAXSEG) return true;
  status(replace || n > MAXSEG ? `That makes ${n} layers; this controller allows ${MAXSEG}` : `That makes ${L.length + n} layers with your build; this controller allows ${MAXSEG}`, true);
  return false;
}

// The layers the pattern builder would make (fx defaults to the builder's effect):
// in each of Where's ranges, one WLED segment per color block, lighting the
// block's width out of every repeat
function patternLayers(fx = patFx, ranges = whereRanges()) {
  const r = runs(), src = L[focus];
  const N = cells.length, tpl = src && src.fx === fx ? look(src) : { fx };
  const names = {}, out = [];
  for (const [a, b] of ranges) for (const x of r) {
    if (a + x.pos >= b) continue;
    names[x.c] = (names[x.c] || 0) + 1;
    out.push(newLayer({ ...structuredClone(tpl), n: `Color ${x.c + 1}${names[x.c] > 1 ? " #" + names[x.c] : ""}`,
      start: a + x.pos, stop: b, grp: x.w, spc: N - x.w, of: 0, col: [rgb(colors[x.c]), [0, 0, 0], [0, 0, 0]] }));
    adaptColors(out[out.length - 1]);
  }
  if (N === 1) out.forEach(s => s.spc = 0);
  return out;
}
$("#puse").onclick = () => {
  const r = runs(); if (!r.length) return status("The pattern is all off. Paint some colors first", true);
  const replace = $("#pmode").value === "replace", out = patternLayers();
  if (!out.length) return status("There are no LEDs there for the pattern", true);
  if (!fits(out.length, replace)) return;
  mark(true);
  if (replace) { L = out; focus = 0; } else { L.push(...out); focus = L.length - out.length; }
  checked.clear(); if (out.length > 1) out.forEach((_, i) => checked.add(focus + i));
  renderAll(); changed();
  patdlg.close();
  status(`Pattern added as ${out.length} layer${out.length === 1 ? "" : "s"}. They're checked, so the editor changes them all together. Press Send to lights when ready.`);
};
$("#pload").onclick = () => {
  const idx = (checked.size > 1 ? [...checked] : L.map((_, i) => i)).filter(i => L[i] && L[i].on);
  if (!idx.length) return;
  const per = L[idx[0]].grp + L[idx[0]].spc;
  if (per > 64 || idx.some(i => L[i].grp + L[i].spc !== per)) return status("Those layers don't share one repeat length, so they can't be shown as a single pattern", true);
  const a = Math.min(...idx.map(i => L[i].start));
  const cols = [], next = Array(per).fill(-1);
  for (const i of idx) {
    const s = L[i], h = hex(s.col[0]); let c = cols.indexOf(h); if (c < 0) { cols.push(h); c = cols.length - 1; }
    const pos = (((s.start - a + s.of) % per) + per) % per;
    for (let j = 0; j < s.grp; j++) next[(pos + j) % per] = c;
  }
  colors = cols; cells = next; paint = 0; setPatFx(L[idx[0]].fx);
  renderPaints(); renderCells(); status("Loaded the layers into the pattern builder");
};
const patdlg = $("#patdlg");
// Opening the builder: Where starts on the selected layer if it covers only
// part of the strip, else the whole strip; Result follows Where (syncResult).
$("#openpat").onclick = () => {
  renderWhere();
  const s = L[focus];
  $("#pover").value = s && (s.start > 0 || s.stop < COUNT) ? "focus" : "all";
  pmodeTouched = false; syncResult();
  patdlg.showModal(); renderPatInfo(); drawTile(); placeRail();
  loadWhere().then(() => { if (!patdlg.open) return; renderWhere(); wherePicked(); });
};
$("#closepat").onclick = () => patdlg.close();
patdlg.addEventListener("click", e => { if (e.target === patdlg) patdlg.close(); });   // click on the backdrop
$("#zones").onclick = () => {
  // one block per color in each of Where's ranges
  const n = colors.length, replace = $("#pmode").value === "replace", rs = whereRanges();
  const gap = Math.max(0, +$("#zgap").value || 0), fx = patFx, out = [];
  for (const [a, b] of rs) {
    const size = (b - a - gap * (n - 1)) / n;
    if (size < 1) return status("Not enough LEDs for that many zones", true);
    colors.forEach((c, i) => out.push(newLayer({ fx, n: "Zone " + (out.length + 1), start: Math.round(a + i * (size + gap)), stop: i === n - 1 ? b : Math.round(a + i * (size + gap) + size), col: [rgb(c), [0, 0, 0], [0, 0, 0]] })));
  }
  if (!out.length || !fits(out.length, replace)) return;
  out.forEach(adaptColors);
  mark(true);
  if (replace) { L = out; focus = 0; } else { L.push(...out); focus = L.length - out.length; }
  checked.clear(); out.forEach((_, i) => checked.add(focus + i));
  renderAll(); changed(); patdlg.close();
};

