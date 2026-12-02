// WLED Studio — studio page: layer list and layer editor, effect picker
// Ported from the v1 single-page app (www/index.html). Classic script: the
// studio files share one global scope and load in order (see studio.html).
"use strict";
// ---------- layer list ----------
function patternText(s) {
  const per = s.grp + s.spc;
  return s.spc ? `${s.grp} of every ${per}` : "all";
}
function rowHtml(s, i) {
  return `<input type="checkbox" class="chk" ${checked.has(i) ? "checked" : ""} title="Check to edit this layer together with the other checked ones">
    <span class="sw" style="background:${hex(s.col[0])}" title="Main color"></span>
    <span class="nm" title="Click to edit this layer">${esc(label(s, i))}</span>
    <span class="meta" title="LEDs ${s.start}–${s.stop - 1}, lighting ${s.spc ? s.grp + " of every " + (s.grp + s.spc) : "every LED"} · effect: ${esc(fxName(s.fx))}">${s.spc ? `${s.grp}/${s.grp + s.spc} · ` : ""}${esc(fxName(s.fx))}</span>
    <button class="mini eye" title="${s.on ? "Hide this layer (turn it off without deleting it)" : "Show this layer again"}">${s.on ? "On" : "Off"}</button>
    <button class="mini edit" title="Edit everything about this layer: name, LEDs, pattern, effect, colors…">✎<span class="lg"> Edit</span></button>`;
}
function renderList() {
  $("#layers").innerHTML = L.map((s, i) => `<div class="row${i === focus ? " focus" : ""}${s.on ? "" : " off"}" data-i="${i}">${rowHtml(s, i)}</div>`).join("") ||
    `<p class="muted">Nothing in your build yet. Start with <b>Build a pattern…</b>, or add a layer.</p>`;
  $("#lcount").textContent = L.length + " / " + MAXSEG;
}
function updateRow(i) {
  const el = $(`#layers .row[data-i="${i}"]`); if (!el) return;
  el.innerHTML = rowHtml(L[i], i); el.classList.toggle("off", !L[i].on);
}
$("#layers").addEventListener("click", e => {
  const row = e.target.closest(".row"); if (!row) return;
  const i = +row.dataset.i;
  if (e.target.classList.contains("chk")) { e.target.checked ? checked.add(i) : checked.delete(i); renderEditor(); drawBuild(); return; }
  if (e.target.closest(".edit")) { openLayer(i); return; }
  if (e.target.classList.contains("eye")) { mark(true); L[i].on = !L[i].on; updateRow(i); drawBuild(); changed(); return; }
  setFocus(i);
});
function openLayer(i) {
  setFocus(i);
  const d = $("#laydlg"); if (!d.open) d.showModal();
  renderEditor();
}
$("#laydone").onclick = () => $("#laydlg").close();
$("#laydlg").addEventListener("click", e => { if (e.target.id === "laydlg") $("#laydlg").close(); });
function setFocus(i) { focus = clamp(i, 0, Math.max(0, L.length - 1)); renderList(); renderEditor(); drawBuild(); $(`#layers .row[data-i="${focus}"]`)?.scrollIntoView({ block: "nearest" }); }

// ---------- layer editor ----------
function targets() { return checked.size > 1 && checked.has(focus) ? [...checked].filter(i => i < L.length) : [focus]; }
function setField(key, val, idx) {
  mark();
  for (const i of targets()) { if (key === "col") L[i].col[idx] = val; else L[i][key] = val; if (key === "fx") adaptColors(L[i]); updateRow(i); }
  drawBuild(); changed();
}
function explain(s) {
  const lit = litList(s);
  if (!lit.length) return "This layer doesn't light any LEDs.";
  if (!s.spc) return `Lights <b>every LED from ${s.start} to ${s.stop - 1}</b> (${lit.length} LEDs).`;
  const per = s.grp + s.spc, first = lit.slice(0, 6 * s.grp);
  // collapse runs: 3,4 → 3–4
  const runs = []; for (const p of first) { const r = runs[runs.length - 1]; if (r && p === r[1] + 1) r[1] = p; else runs.push([p, p]); }
  return `Lights <b>${s.grp} LED${s.grp > 1 ? "s" : ""} out of every ${per}</b>: LEDs ${runs.slice(0, 5).map(([a, b]) => a === b ? a : a + "–" + b).join(", ")}… (${lit.length} in total).`;
}
// The layer editor comes in two sizes: the "Effect" card on the page (effect,
// its colors and sliders: what you change most) and the full editor popup
// (also name, LEDs, pattern, brightness, reorder/delete), opened with a
// layer's Edit button. Both share the same handlers (wireEditor).
function renderEditor() {
  const s = L[focus];
  $("#editor").innerHTML = s ? editorHtml(s, false) : `<h2><span class="px-label">Effect</span></h2><p class="muted">Pick a layer to choose its effect.</p>`;
  if ($("#laydlg").open) {
    if (!s) { $("#laydlg").close(); return; }
    $("#laytitle").textContent = `Edit ${label(s, focus)}`;
    $("#laybody").innerHTML = editorHtml(s, true);
  }
  renderPalbar(); renderFxChips(); renderEdFavs();
}
function editorHtml(s, full) {
  const m = meta(s.fx), t = targets(), per = s.grp + s.spc, repeating = s.spc > 0, cmode = colorMode(s.fx);
  // a palette built from the layer's colors needs the color pickers, even if the effect itself has none
  if (!m.colors.length && MYPALS().includes(s.pal)) { const n = PAL[s.pal] === "* Color 1" ? 1 : PAL[s.pal] === "* Colors 1&2" ? 2 : 3; m.colors = ["Color 1", "Color 2", "Color 3"].slice(0, n); }
  const slTip = { sx: "How fast the effect moves", ix: "How strong the effect is: size, density or amount, depending on the effect" };
  const F = x => full ? x : "";
  return `
    ${full ? `<p class="muted" style="margin:0 0 6px">Layer ${focus + 1} of ${L.length} (later layers paint on top)</p>`
      : `<h2><span class="px-label">Effect</span> <span class="muted">for ${esc(label(s, focus))}</span><span class="grow"></span>
          <button class="mini" data-act="openfull" title="Name, LEDs, pattern, brightness, duplicate/split/delete…">✎ All settings…</button></h2>`}
    ${t.length > 1 ? `<div class="editall">Editing ${t.length} checked layers together. Only the setting you change is copied to all of them.</div>` : ""}
    ${F(`<div class="f" title="A name to tell layers apart (also shown in WLED's UI)"><label>Name</label><input type="text" data-k="n" value="${esc(s.n)}" placeholder="${esc(label(s, focus))}"></div>
    <div class="f" title="The stretch of the strip this layer covers (LEDs are numbered from 0)"><label>LEDs</label><div class="inl">
      from <input type="number" data-k="start" min="0" max="${COUNT - 1}" value="${s.start}" title="First LED">
      to <input type="number" data-k="last" min="0" max="${COUNT - 1}" value="${s.stop - 1}" title="Last LED">
      <button class="mini" data-act="full" title="Cover every LED on the strip">Whole strip</button></div></div>
    <div class="f" title="Light the whole range, or only some LEDs in a repeating pattern"><label>Light</label><div class="inl">
      <select data-k="mode"><option value="all"${repeating ? "" : " selected"}>every LED in that range</option><option value="rep"${repeating ? " selected" : ""}>a repeating pattern</option></select>
      ${repeating ? `<input type="number" data-k="w" min="1" max="255" value="${s.grp}" style="width:50px" title="How many LEDs in a row this layer lights"><label>out of every</label><input type="number" data-k="per" min="2" max="255" value="${per}" style="width:50px" title="How long one repeat is, in LEDs">` : ""}
    </div></div>
    ${repeating && s.of ? `<div class="f" title="WLED's offset: rotates the pattern along the layer. Changing 'from' is usually easier"><label>Shift</label><div class="inl"><input type="number" data-k="of" min="0" max="${COUNT}" value="${s.of}"><span class="muted">moves the pattern along (easier: change "from")</span></div></div>` : ""}
    <div class="explain" title="Exactly which LEDs this layer lights">${explain(s)}</div>`)}
    <div class="f" title="The animation this layer runs"><label>Effect</label><div>
      <div class="inl"><button class="fxbtn" data-act="pickfx" title="Browse effects by group, search, and try them out">${esc(fxName(s.fx))} ▾</button>
        <button class="star${store.favFx.includes(s.fx) ? " on" : ""}" data-act="favfx" title="${store.favFx.includes(s.fx) ? "Remove from favorite effects" : "Add to favorite effects"}">${store.favFx.includes(s.fx) ? "★" : "☆"}</button></div>
      <div class="fxchips"></div></div></div>
    ${WledSim.supported(s.fx) ? "" : `<div class="f"><span></span><span class="muted">No browser preview for ${esc(fxName(s.fx))} yet, so your build shows it as still colors. Send it to see it move.</span></div>`}
    ${cmode === "fixed" ? `<div class="f"><span></span><span class="cnote fixed" title="${esc(MODE_TIP.fixed)}">${esc(fxName(s.fx))} has its own built-in colors, so the colors you pick aren't used.</span></div>` : ""}
    ${cmode === "palette" ? `<div class="f"><span></span><span class="cnote" title="${esc(MODE_TIP.palette)}">${MYPALS().includes(s.pal)
        ? `${esc(fxName(s.fx))} normally brings its own colors; it's using <b>your colors</b> through the “${esc(PAL[s.pal])}” palette. <button class="mini" data-act="owncol" title="Let the effect use its own palette instead">Use its own colors</button>`
        : `${esc(fxName(s.fx))} is using the <b>${esc(PAL[s.pal] || "Default")}</b> palette's colors, not yours. <button class="mini" data-act="mycol" title="Switch to a palette made from your colors">Use my colors</button>`}</span></div>` : ""}
    ${m.pal ? `<div class="f" title="Where the effect gets its colors. Default uses this layer's own colors; others use a ready-made gradient"><label>Palette</label><div>
      <select data-k="pal" style="width:100%">${PAL.map((n, i) => `<option value="${i}"${i === s.pal ? " selected" : ""}>${esc(n)}</option>`).join("")}</select>
      <div class="palbar"></div></div></div>` : ""}
    ${m.colors.length ? `<div class="f" title="The colors this effect uses (the strips show them as the lights will, after WLED's color correction)"><label>Colors</label><div class="inl">${m.colors.map((c, i) => c ? `<label class="slot${i === colSlot ? " sel" : ""}" data-slot="${i}" title="${esc(c)} color: click to change. Favorites below go into the highlighted color"><input type="color" data-k="col" data-idx="${i}" value="${hex(s.col[i])}"> ${esc(c)}</label>` : "").join("")}</div></div>
    <div class="f"><label title="Your favorite colors, shared with every device">Favorites</label><div class="favs edfavs"></div></div>` : ""}
    ${m.sliders.map(x => `<div class="f" title="${esc(slTip[x.key] || x.label + ": a setting specific to this effect")}"><label>${esc(x.label)}</label><div class="sl"><input type="range" data-k="${x.key}" min="0" max="${x.max}" value="${s[x.key]}"><output>${s[x.key]}</output></div></div>`).join("")}
    ${F(`<div class="f" title="This layer's own brightness, on top of the overall brightness"><label>Brightness</label><div class="sl"><input type="range" data-k="bri" min="0" max="255" value="${s.bri}"><output>${s.bri}</output></div></div>`)}
    <div class="f"><label>Options</label><div class="inl">
      <label title="Run the effect in the other direction"><input type="checkbox" data-k="rev"${s.rev ? " checked" : ""}> Reverse</label>
      <label title="Run the effect from the middle out, mirrored on both halves"><input type="checkbox" data-k="mi"${s.mi ? " checked" : ""}> Mirror</label>
      ${m.opts.map(o => `<label title="${esc(o.label)}: an option specific to this effect"><input type="checkbox" data-k="${o.key}"${s[o.key] ? " checked" : ""}> ${esc(o.label)}</label>`).join("")}</div></div>
    <div class="btns">
      <button data-act="lookall" title="Copy this layer's effect, palette and sliders to the checked layers (or all, if none are checked)">Copy look to ${checked.size > 1 ? "checked" : "all"}</button>
      ${F(`<button data-act="dup" title="Make a copy of this layer right after it">Duplicate</button>
      <button data-act="split" title="Cut this layer in half: two layers, each covering half the LEDs">Split in two</button>
      <button data-act="up" title="Move earlier (painted underneath)">↑</button>
      <button data-act="down" title="Move later (painted on top)">↓</button>
      <button data-act="del" class="danger" title="Remove this layer from your build">Delete</button>`)}
    </div>`;
}
// Small gradient preview of the selected palette (or the layer's colors for Default).
function renderPalbar() {
  const s = L[focus]; if (!s) return;
  const css = WledSim.paletteCss(s);
  document.querySelectorAll(".palbar").forEach(el => {
    el.style.background = css || `linear-gradient(90deg, ${hex(s.col[0])}, ${hex(s.col[0])})`;
    el.title = css ? (PAL[s.pal] || "Palette") + " palette colors" : "Default: the effect uses this layer's own colors";
    el.classList.toggle("default", !css);
  });
}
let colSlot = 0;   // which of the layer's colors a favorite goes into
function renderFxChips() {
  const cur = L[focus]?.fx;
  const html = store.favFx.filter(i => FX[i]).map(i => `<button data-fx="${i}" class="${i === cur ? "on" : ""}" title="Use ${esc(fxName(i))} (a favorite effect)">★ ${esc(fxName(i))}</button>`).join("") ||
    `<span class="muted">Star (☆) effects you like to get one-click buttons here.</span>`;
  document.querySelectorAll(".fxchips").forEach(el => el.innerHTML = html);
}
const favHtml = (addTitle) => store.favColors.map(c => `<span class="fav" data-c="${c}" style="background:${c}" title="${c}: click to use it"><i data-rm="${c}" title="Remove from favorites">×</i></span>`).join("") +
  `<button class="mini" data-add="1" title="${addTitle}">☆ Save</button>`;
function renderEdFavs() { const h = favHtml("Save the highlighted color to your favorites"); document.querySelectorAll(".edfavs").forEach(el => el.innerHTML = h); }
function renderPatFavs() {
  const el = $("#patfavs"); if (!el) return;
  el.innerHTML = store.favColors.map(c => `<span class="fav" data-c="${c}" style="background:${c}" title="${c}: tap to add it to your colors"><i data-rm="${c}" title="Remove from favorites">×</i></span>`).join("") +
    `<button class="favsave" data-add="1" title="Save the selected color to your favorites">☆</button>`;
  placeRail();
}

// ---- effect picker (one dialog, used by the layer editor and the pattern builder) ----
let fxMode = "layer", fxCatSel = ui.fxCat || "all";
function openFx(mode) {
  fxMode = mode; $("#fxsearch").value = "";
  $("#fxdlgtitle").textContent = mode === "layer" ? "Effect for " + (targets().length > 1 ? targets().length + " checked layers" : label(L[focus], focus)) : "Effect for the pattern";
  $("#cvFxPrev").title = mode === "layer" ? "Your build with this effect (approximate)" : "Your pattern with this effect (approximate)";
  renderFxDialog(); $("#fxdlg").showModal(); drawFxPrev();
  if (!phoneMQ.matches) $("#fxsearch").focus();      // on phones that would pop the keyboard over half the picker
}
const fxCurrent = () => fxMode === "layer" ? L[focus]?.fx : patFx;
function renderFxDialog() {
  const q = $("#fxsearch").value.trim().toLowerCase(), cur = fxCurrent();
  const inCat = c => EFFECTS.filter(([, i]) => c === "all" || (c === "fav" ? store.favFx.includes(i) : fxCat(i) === c));
  $("#fxcats").innerHTML = FX_CATS.map(([c, n]) => { const k = inCat(c).length; return (k || c === "fav") ? `<button class="gi${c === fxCatSel && !q ? " sel" : ""}" data-cat="${c}" title="Show ${esc(n)}">${esc(n)}<span class="n">${k}</span></button>` : ""; }).join("");
  let list = q ? EFFECTS.filter(([n]) => n.toLowerCase().includes(q)) : inCat(fxCatSel);
  if ($("#fxhidefixed").checked) list = list.filter(([, i]) => colorMode(i) !== "fixed" || i === cur);
  $("#fxlist").innerHTML = list.map(([n, i]) => `<div class="fxi${i === cur ? " sel" : ""}" data-fx="${i}" title="Use ${esc(n)}${WledSim.supported(i) ? "" : " (no browser preview: send it to see it move)"}">
      <button class="star${store.favFx.includes(i) ? " on" : ""}" data-star="${i}" title="${store.favFx.includes(i) ? "Remove from favorites" : "Add to favorites"}">${store.favFx.includes(i) ? "★" : "☆"}</button>
      <span class="nm">${esc(n)}</span>${MODE_TAG[colorMode(i)] ? `<span class="tag ${colorMode(i)}" title="${esc(MODE_TIP[colorMode(i)])}">${MODE_TAG[colorMode(i)]}</span>` : ""}${WledSim.supported(i) ? "" : `<span class="tag" title="No browser preview: send it to see it move">⊘</span>`}${colorMode(i) === "fixed" ? `<span class="fxstrip" style="background:${fixedCss(i)}" title="The colors ${esc(n)} uses"></span>` : ""}</div>`).join("") ||
    `<p class="muted" style="padding:6px">${fxCatSel === "fav" && !q ? "No favorites yet: tap ☆ on any effect." : "No effects match."}</p>`;
}
$("#fxcats").addEventListener("click", e => { const b = e.target.closest("[data-cat]"); if (!b) return; fxCatSel = ui.fxCat = b.dataset.cat; saveUi(); $("#fxsearch").value = ""; renderFxDialog(); });
$("#fxsearch").addEventListener("input", renderFxDialog);
$("#fxhidefixed").checked = !!ui.hideFixed;
$("#fxhidefixed").onchange = e => { ui.hideFixed = e.target.checked; saveUi(); renderFxDialog(); };
$("#fxlist").addEventListener("click", e => {
  const st = e.target.closest("[data-star]");
  if (st) { const id = +st.dataset.star, on = !store.favFx.includes(id); updateStore(x => setMember(x.favFx, id, on)); return; }
  const it = e.target.closest("[data-fx]"); if (!it) return;
  const id = +it.dataset.fx;
  if (fxMode === "layer") { setField("fx", id); renderEditor(); } else setPatFx(id);
  renderFxDialog(); drawFxPrev();
});
$("#fxdone").onclick = () => $("#fxdlg").close();
// the effect picker's own preview strip (it covers the page on phones); still colors unless Animate is on
// From the pattern builder it previews the pattern being built (as it would
// land in your build); from a layer, your whole build. It has its own
// Animate switch, remembered separately from the main one.
let animFx = !!ui.animFx;
function fxPrevLayers() {
  if (fxMode !== "pattern") return L;
  const pat = patternLayers();
  return $("#pmode").value === "add" ? [...L, ...pat] : pat;
}
function drawFxPrev() {
  if (!COUNT) return;
  const [ctx, W] = sizeCanvas($("#cvFxPrev"), 22), layers = fxPrevLayers();
  if (animFx) { const fr = WledSim.render(layers, COUNT, (performance.now() - t0) / 1000); stripRow(ctx, W, 0, 22, p => gam(fr[p])); }
  else stripRow(ctx, W, 0, 22, p => gam(colorAt(layers, p)));
}
$("#fxanim").checked = animFx;
$("#fxanim").onchange = e => { animFx = ui.animFx = e.target.checked; saveUi(); drawFxPrev(); };
$("#fxdlg").addEventListener("click", e => { if (e.target.id === "fxdlg") $("#fxdlg").close(); });

const editorEls = [$("#editor"), $("#laybody")];
function refreshExplain() { if (L[focus]) document.querySelectorAll(".explain").forEach(x => x.innerHTML = explain(L[focus])); }
editorEls.forEach(el => el.addEventListener("input", e => {
  const el = e.target, k = el.dataset.k; if (!k || el.tagName === "SELECT") return;
  if (k === "col") { setField("col", rgb(el.value), +el.dataset.idx); return renderPalbar(); }
  if (el.type === "checkbox") return setField(k, el.checked);
  if (k === "n") return setField("n", el.value);
  const v = +el.value; if (el.value === "" || Number.isNaN(v)) return;
  const out = el.parentElement.querySelector("output"); if (out) out.textContent = v;
  mark();
  for (const i of targets()) {
    const s = L[i];
    if (k === "start") { s.start = clamp(v, 0, COUNT - 1); if (s.stop <= s.start) s.stop = s.start + 1; }
    else if (k === "last") { s.stop = clamp(v, 0, COUNT - 1) + 1; if (s.stop <= s.start) s.start = s.stop - 1; }
    else if (k === "w") { const per = s.grp + s.spc; s.grp = clamp(v, 1, per - 1); s.spc = per - s.grp; }
    else if (k === "per") { const per = Math.max(2, v); s.grp = Math.min(s.grp, per - 1); s.spc = per - s.grp; }
    else s[k] = v;
    updateRow(i);
  }
  refreshExplain(); drawBuild(); changed();
}));
editorEls.forEach(el => el.addEventListener("change", e => {
  const k = e.target.dataset.k;
  if (k === "fx") { setField("fx", +e.target.value); renderEditor(); }
  if (k === "pal") { setField("pal", +e.target.value); renderPalbar(); }
  if (k === "mode") {
    mark(true);
    for (const i of targets()) { const s = L[i]; if (e.target.value === "all") { s.spc = 0; s.of = 0; } else if (!s.spc) { s.grp = 1; s.spc = 2; } updateRow(i); }
    renderEditor(); drawBuild(); changed();
  }
  if (["start", "last", "w", "per"].includes(k)) renderEditor();   // normalise shown values
}));
editorEls.forEach(el => el.addEventListener("click", e => {
  const slot = e.target.closest("[data-slot]"); if (slot) { colSlot = +slot.dataset.slot; document.querySelectorAll(".slot").forEach(x => x.classList.toggle("sel", +x.dataset.slot === colSlot)); }
  if (e.target.closest(".edfavs")) {
    if (e.target.dataset.rm) return updateStore(st => setMember(st.favColors, e.target.dataset.rm, false));
    if (e.target.dataset.add) { const c = hex(L[focus].col[colSlot]); return updateStore(st => setMember(st.favColors, c, true)); }
    const fav = e.target.closest(".fav"); if (fav) { setField("col", rgb(fav.dataset.c), colSlot); renderEditor(); }
    return;
  }
  const chip = e.target.closest("[data-fx]");
  if (chip && chip.closest(".fxchips")) { setField("fx", +chip.dataset.fx); renderEditor(); return; }
  const a = e.target.dataset.act; if (!a) return;
  if (a === "pickfx") return openFx("layer");
  if (a === "openfull") return openLayer(focus);
  if (a === "mycol" || a === "owncol") {
    mark(true);
    for (const i of targets()) { const x = L[i]; if (colorMode(x.fx) !== "palette") continue; x.pal = a === "mycol" ? Math.max(0, myColorsPal(x)) : fxDefaultPal(x.fx); updateRow(i); }
    renderEditor(); drawBuild(); changed(); return;
  }
  if (a === "favfx") { const id = L[focus].fx, on = !store.favFx.includes(id); updateStore(st => setMember(st.favFx, id, on)); return renderEditor(); }
  const s = L[focus]; mark(true);
  if (a === "full") { for (const i of targets()) { L[i].start = 0; L[i].stop = COUNT; } }
  if (a === "dup") { if (!room(1)) return; L.splice(focus + 1, 0, structuredClone(s)); focus++; }
  if (a === "split") {
    if (!room(1) || s.stop - s.start < 2) return;
    const mid = Math.floor((s.start + s.stop) / 2), b = structuredClone(s);
    s.stop = mid; b.start = mid; L.splice(focus + 1, 0, b);
  }
  if (a === "lookall") { const lk = look(s); const to = checked.size > 1 ? [...checked] : L.map((_, i) => i); for (const i of to) Object.assign(L[i], structuredClone(lk)); }
  if (a === "up" && focus > 0) { [L[focus - 1], L[focus]] = [L[focus], L[focus - 1]]; focus--; checked.clear(); }
  if (a === "down" && focus < L.length - 1) { [L[focus + 1], L[focus]] = [L[focus], L[focus + 1]]; focus++; checked.clear(); }
  if (a === "del") { L.splice(focus, 1); checked.clear(); focus = Math.min(focus, L.length - 1); $("#laydlg").close(); }
  renderAll(); changed();
}));
function room(n) { if (L.length + n <= MAXSEG) return true; status(`This controller allows ${MAXSEG} layers`, true); return false; }

$("#add").onclick = () => { if (!room(1)) return; mark(true); L.push(newLayer()); focus = L.length - 1; renderAll(); changed(); };
$("#chkall").onclick = () => { L.forEach((_, i) => checked.add(i)); renderAll(); };
$("#chknone").onclick = () => { checked.clear(); renderAll(); };

