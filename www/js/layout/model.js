// Layout model — pure functions, no DOM. Works in browsers and in Node (tests).
//
// A Layout is a drawing of real lights (see docs/ARCHITECTURE.md, "Layout").
// Every update function returns a NEW layout object and leaves unchanged runs /
// sections as the same objects, so undo history is cheap and geometry can be
// cached per run (WeakMap keyed by the run object).

export const DEFAULT_CANVAS = Object.freeze({ w: 1600, h: 900 });
export const MAX_LEDS_PER_RUN = 20000;
export const MAX_POINTS = 5000;
export const DEFAULT_BULB_SIZE = 10;
const ORIGINS = ["tl", "tr", "bl", "br"];

// ---------- small helpers ----------
const isNum = v => typeof v === "number" && Number.isFinite(v);
const num = (v, d) => (isNum(v) ? v : isNum(+v) && v !== "" && v !== null ? +v : d);
const int = (v, d, lo = -Infinity, hi = Infinity) => Math.min(hi, Math.max(lo, Math.round(num(v, d))));
export const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const str = (v, d = "") => (typeof v === "string" ? v : v == null ? d : String(v));
const HEX = /^#[0-9a-f]{6}$/i;

let seq = 0;
/** Short url-safe id with a prefix: uid("r") → "r_k3j9x2". */
export function uid(prefix = "x") {
  seq = (seq + 1) % 1296;
  return `${prefix}_${Date.now().toString(36).slice(-5)}${seq.toString(36).padStart(2, "0")}${Math.random().toString(36).slice(2, 5)}`;
}

function normPoint(p) {
  if (Array.isArray(p) && isNum(+p[0]) && isNum(+p[1])) return [+p[0], +p[1]];
  if (p && typeof p === "object" && isNum(+p.x) && isNum(+p.y)) return [+p.x, +p.y];
  return null;
}
function normPoints(a) {
  if (!Array.isArray(a)) return [];
  const out = [];
  for (const p of a) { const q = normPoint(p); if (q) out.push(q); if (out.length >= MAX_POINTS) break; }
  return out;
}

// ---------- normalize / validate ----------
export function normalizeMatrix(m) {
  if (!m || typeof m !== "object") return null;
  return {
    x: num(m.x, 0), y: num(m.y, 0),
    w: Math.max(1, num(m.w, 160)), h: Math.max(1, num(m.h, 160)),
    cols: int(m.cols, 16, 1, 512), rows: int(m.rows, 16, 1, 512),
    serpentine: m.serpentine !== false,
    origin: ORIGINS.includes(m.origin) ? m.origin : "tl",
    vertical: !!m.vertical,
  };
}

export function normalizeRun(r, i = 0) {
  r = r && typeof r === "object" ? r : {};
  const shape = r.shape === "matrix" ? "matrix" : "path";
  const count = int(r.count, shape === "matrix" ? 256 : 50, 0, MAX_LEDS_PER_RUN);
  const skip = Array.isArray(r.skip)
    ? [...new Set(r.skip.map(v => Math.round(+v)).filter(v => Number.isFinite(v) && v >= 0 && v < count))].sort((a, b) => a - b)
    : [];
  const run = {
    id: str(r.id) || uid("r"),
    name: str(r.name, `Run ${i + 1}`).slice(0, 80) || `Run ${i + 1}`,
    controllerId: str(r.controllerId),
    start: int(r.start, 0, 0, 65535),
    count,
    reverse: !!r.reverse,
    shape,
    points: normPoints(r.points),
    closed: !!r.closed,
    matrix: shape === "matrix" ? normalizeMatrix(r.matrix || {}) : null,
    bulbs: Array.isArray(r.bulbs) ? normPoints(r.bulbs) : null,
    skip,
    bulbSize: clamp(num(r.bulbSize, DEFAULT_BULB_SIZE), 1, 200),
  };
  return run;
}

export function normalizeRanges(ranges) {
  if (!Array.isArray(ranges)) return [];
  const out = [];
  for (const r of ranges) {
    if (!Array.isArray(r)) continue;
    let a = Math.round(+r[0]), b = Math.round(+r[1]);
    if (!Number.isFinite(a) || !Number.isFinite(b)) continue;
    if (b < a) [a, b] = [b, a];
    a = Math.max(0, a);
    if (b > a) out.push([a, b]);
  }
  return mergeRanges(out);
}

export function normalizeSection(s, i = 0) {
  s = s && typeof s === "object" ? s : {};
  return {
    id: str(s.id) || uid("s"),
    name: str(s.name, `Section ${i + 1}`).slice(0, 80) || `Section ${i + 1}`,
    color: HEX.test(str(s.color)) ? s.color.toLowerCase() : SECTION_COLORS[i % SECTION_COLORS.length],
    controllerId: str(s.controllerId),
    ranges: normalizeRanges(s.ranges),
  };
}

export const SECTION_COLORS = ["#6aa8ff", "#f0b44c", "#4cc38a", "#ef5b6b", "#b48cff", "#4fd1d9", "#ff8fb4", "#c7d36b"];

export function normalizeBackground(b) {
  if (!b || typeof b !== "object" || typeof b.src !== "string" || !b.src) return null;
  return {
    src: b.src,
    x: num(b.x, 0), y: num(b.y, 0),
    w: Math.max(1, num(b.w, DEFAULT_CANVAS.w)), h: Math.max(1, num(b.h, DEFAULT_CANVAS.h)),
    opacity: clamp(num(b.opacity, 0.6), 0, 1),
    locked: b.locked !== false,
    // how it's shown: the photo itself, or `wire` — line art made from it (transparent PNG)
    style: b.style === "wireframe" ? "wireframe" : "photo",
    wire: typeof b.wire === "string" && /^data:image\/(png|webp);base64,/.test(b.wire) ? b.wire : null,
    detail: clamp(num(b.detail, 0.5), 0, 1),
    lineColor: LINE_COLORS[b.lineColor] ? b.lineColor : "accent",
  };
}
/** Wireframe line colors (background.lineColor) → RGB. */
export const LINE_COLORS = Object.freeze({ accent: [106, 168, 255], white: [228, 234, 244], warm: [255, 196, 122] });

/** Image pixel (of an image `pw`×`ph` stretched over the background rect) → layout coordinates. */
export function imageToLayout(bg, pw, ph, p) { return [bg.x + (p[0] * bg.w) / pw, bg.y + (p[1] * bg.h) / ph]; }
/** Layout coordinates → image pixel of a `pw`×`ph` image stretched over the background rect. */
export function layoutToImage(bg, pw, ph, p) { return [((p[0] - bg.x) * pw) / bg.w, ((p[1] - bg.y) * ph) / bg.h]; }

/**
 * Split `total` LEDs over paths of the given lengths, proportional to length
 * (largest remainder), each getting at least `min` while the total allows it.
 */
export function distributeLeds(lengths, total, min = 2) {
  const n = lengths.length;
  if (!n) return [];
  total = Math.max(0, Math.round(total));
  const sum = lengths.reduce((a, b) => a + Math.max(0, b), 0);
  const raw = lengths.map(l => (sum > 0 ? (Math.max(0, l) / sum) * total : total / n));
  const out = raw.map(Math.floor);
  let left = total - out.reduce((a, b) => a + b, 0);
  const order = raw.map((v, i) => [v - Math.floor(v), i]).sort((a, b) => b[0] - a[0] || a[1] - b[1]);
  for (let k = 0; left > 0; k = (k + 1) % n, left--) out[order[k][1]]++;
  // short paths get the minimum, taken from the longest ones
  const lo = Math.min(min, Math.floor(total / n));
  for (let i = 0; i < n; i++) {
    while (out[i] < lo) {
      let j = -1;
      for (let k = 0; k < n; k++) if (out[k] > lo && (j < 0 || out[k] > out[j])) j = k;
      if (j < 0) break;
      out[j]--; out[i]++;
    }
  }
  return out;
}

/** Fill in defaults, drop garbage, dedupe ids. Never throws. */
export function normalizeLayout(raw) {
  const l = raw && typeof raw === "object" ? raw : {};
  const runs = (Array.isArray(l.runs) ? l.runs : []).map(normalizeRun);
  const sections = (Array.isArray(l.sections) ? l.sections : []).map(normalizeSection);
  const seen = new Set();
  for (const x of [...runs, ...sections]) { while (seen.has(x.id)) x.id = uid(x.id[0] || "x"); seen.add(x.id); }
  return {
    id: str(l.id),
    name: str(l.name, "Layout").slice(0, 80) || "Layout",
    updatedAt: l.updatedAt ?? null,
    canvas: {
      w: clamp(num(l.canvas?.w, DEFAULT_CANVAS.w), 100, 20000),
      h: clamp(num(l.canvas?.h, DEFAULT_CANVAS.h), 100, 20000),
    },
    background: normalizeBackground(l.background),
    runs,
    sections,
  };
}

/**
 * Returns a list of problems `{ level: "error"|"warn", msg, runId?, sectionId? }`.
 * Errors make a layout unusable; warnings are shown to the user.
 */
export function validateLayout(l, { controllers = null } = {}) {
  const out = [];
  if (!l || typeof l !== "object") return [{ level: "error", msg: "Not a layout" }];
  if (!Array.isArray(l.runs)) out.push({ level: "error", msg: "runs must be an array" });
  if (!Array.isArray(l.sections)) out.push({ level: "error", msg: "sections must be an array" });
  if (out.length) return out;
  const known = controllers ? new Set(controllers.map(c => c.id)) : null;
  for (const r of l.runs) {
    if (!r.controllerId) out.push({ level: "warn", runId: r.id, msg: `${r.name}: no controller` });
    else if (known && !known.has(r.controllerId)) out.push({ level: "warn", runId: r.id, msg: `${r.name}: controller no longer exists` });
    if (r.shape === "path" && !r.bulbs && r.points.length < 1) out.push({ level: "warn", runId: r.id, msg: `${r.name}: no shape drawn` });
    if (r.shape === "path" && r.bulbs && r.bulbs.length < r.count) out.push({ level: "warn", runId: r.id, msg: `${r.name}: ${r.count - r.bulbs.length} LEDs have no position` });
    if (r.shape === "matrix" && r.matrix && r.count > r.matrix.cols * r.matrix.rows) out.push({ level: "warn", runId: r.id, msg: `${r.name}: more LEDs than matrix cells` });
  }
  for (const [a, b] of overlappingRuns(l)) out.push({ level: "warn", runId: b.id, msg: `${a.name} and ${b.name} share LED indexes on the same controller` });
  for (const s of l.sections) {
    if (!s.ranges.length) out.push({ level: "warn", sectionId: s.id, msg: `${s.name}: empty` });
  }
  return out;
}

/** Pairs of runs on the same controller whose LED ranges overlap. */
export function overlappingRuns(l) {
  const by = new Map(), out = [];
  for (const r of l.runs) {
    if (!r.controllerId || !r.count) continue;
    if (!by.has(r.controllerId)) by.set(r.controllerId, []);
    by.get(r.controllerId).push(r);
  }
  for (const list of by.values()) {
    list.sort((a, b) => a.start - b.start);
    for (let i = 1; i < list.length; i++)
      for (let j = 0; j < i; j++)
        if (list[j].start + list[j].count > list[i].start) out.push([list[j], list[i]]);
  }
  return out;
}

// ---------- geometry ----------
export function pathLength(points, closed = false) {
  let L = 0;
  const n = points.length;
  for (let i = 1; i < n; i++) L += Math.hypot(points[i][0] - points[i - 1][0], points[i][1] - points[i - 1][1]);
  if (closed && n > 2) L += Math.hypot(points[0][0] - points[n - 1][0], points[0][1] - points[n - 1][1]);
  return L;
}

/**
 * `n` points evenly spaced by arc length. Open paths include both ends
 * (n = 1 → the middle); closed paths start at the first vertex and don't
 * repeat it. Returns Float64Array [x0, y0, x1, y1, ...]; empty `points` → NaN.
 */
export function samplePath(points, closed, n) {
  const out = new Float64Array(n * 2);
  if (!n) return out;
  const m = points.length;
  if (!m) { out.fill(NaN); return out; }
  const pts = closed && m > 2 ? [...points, points[0]] : points;
  const L = pathLength(points, closed && m > 2);
  if (!(L > 0)) { for (let i = 0; i < n; i++) { out[i * 2] = points[0][0]; out[i * 2 + 1] = points[0][1]; } return out; }
  const isClosed = closed && m > 2;
  let seg = 0, segStart = 0, segLen = Math.hypot(pts[1][0] - pts[0][0], pts[1][1] - pts[0][1]);
  for (let i = 0; i < n; i++) {
    const d = isClosed ? (L * i) / n : n === 1 ? L / 2 : (L * i) / (n - 1);
    while (seg < pts.length - 2 && segStart + segLen < d) {
      segStart += segLen; seg++;
      segLen = Math.hypot(pts[seg + 1][0] - pts[seg][0], pts[seg + 1][1] - pts[seg][1]);
    }
    const t = segLen > 0 ? clamp((d - segStart) / segLen, 0, 1) : 0;
    out[i * 2] = pts[seg][0] + (pts[seg + 1][0] - pts[seg][0]) * t;
    out[i * 2 + 1] = pts[seg][1] + (pts[seg + 1][1] - pts[seg][1]) * t;
  }
  return out;
}

/** Grid cell (col,row) of geometric slot `s` in a matrix. null if outside. */
export function matrixCell(m, s) {
  const { cols, rows } = m;
  if (s < 0 || s >= cols * rows) return null;
  let col, row;
  if (!m.vertical) {
    row = Math.floor(s / cols); col = s % cols;
    if (m.serpentine && row % 2 === 1) col = cols - 1 - col;
  } else {
    col = Math.floor(s / rows); row = s % rows;
    if (m.serpentine && col % 2 === 1) row = rows - 1 - row;
  }
  if (m.origin === "tr" || m.origin === "br") col = cols - 1 - col;
  if (m.origin === "bl" || m.origin === "br") row = rows - 1 - row;
  return [col, row];
}

const geomCache = new WeakMap();
/**
 * Positions of a run's LEDs, in LED order (index 0 = LED `run.start`).
 * Float64Array(count*2); NaN for LEDs without a position or skipped.
 * Skipped LEDs keep their slot (the others don't move) — they're hidden,
 * e.g. LEDs running through a gutter.
 */
export function runPositions(run, { includeSkipped = false } = {}) {
  const key = includeSkipped ? "all" : "vis";
  let c = geomCache.get(run);
  if (c && c[key]) return c[key];
  const n = run.count;
  let slots;
  if (run.shape === "matrix" && run.matrix) {
    const m = run.matrix;
    slots = new Float64Array(n * 2).fill(NaN);
    const cw = m.w / m.cols, ch = m.h / m.rows;
    for (let s = 0; s < n; s++) {
      const cell = matrixCell(m, s);
      if (cell) { slots[s * 2] = m.x + (cell[0] + 0.5) * cw; slots[s * 2 + 1] = m.y + (cell[1] + 0.5) * ch; }
    }
  } else if (run.bulbs) {
    slots = new Float64Array(n * 2).fill(NaN);
    for (let s = 0; s < n && s < run.bulbs.length; s++) { slots[s * 2] = run.bulbs[s][0]; slots[s * 2 + 1] = run.bulbs[s][1]; }
  } else {
    slots = samplePath(run.points, run.closed, n);
  }
  let out = slots;
  if (run.reverse && n > 1) {
    out = new Float64Array(n * 2);
    for (let k = 0; k < n; k++) { out[k * 2] = slots[(n - 1 - k) * 2]; out[k * 2 + 1] = slots[(n - 1 - k) * 2 + 1]; }
  }
  if (!includeSkipped && run.skip?.length) {
    if (out === slots) out = slots.slice();
    for (const k of run.skip) if (k < n) { out[k * 2] = NaN; out[k * 2 + 1] = NaN; }
  }
  if (!c) geomCache.set(run, (c = {}));
  c[key] = out;
  return out;
}

/**
 * Flattened geometry of a whole layout, built for fast rendering and hit tests.
 * {
 *   n, x: Float32Array, y, size, run: Int32Array (run index), led: Int32Array (absolute LED index),
 *   ctrl: Int32Array (index into controllers), controllers: [controllerId...],
 *   ledCount: { [controllerId]: highest LED index + 1 },
 *   index: Map(controllerId → Map(led → [bulb indexes]))  (built lazily: use bulbsForLed)
 * }
 * Hidden/skipped LEDs are not included.
 */
export function computeGeometry(layout) {
  const runs = layout?.runs || [];
  let total = 0;
  const per = runs.map(r => { const p = runPositions(r); total += r.count; return p; });
  const x = new Float32Array(total), y = new Float32Array(total), size = new Float32Array(total);
  const run = new Int32Array(total), led = new Int32Array(total), ctrl = new Int32Array(total);
  const controllers = [], cIdx = new Map(), ledCount = {};
  let n = 0;
  runs.forEach((r, ri) => {
    const cid = r.controllerId || "";
    if (!cIdx.has(cid)) { cIdx.set(cid, controllers.length); controllers.push(cid); }
    const ci = cIdx.get(cid), p = per[ri];
    ledCount[cid] = Math.max(ledCount[cid] || 0, r.start + r.count);
    for (let k = 0; k < r.count; k++) {
      const px = p[k * 2], py = p[k * 2 + 1];
      if (!Number.isFinite(px) || !Number.isFinite(py)) continue;
      x[n] = px; y[n] = py; size[n] = r.bulbSize; run[n] = ri; led[n] = r.start + k; ctrl[n] = ci; n++;
    }
  });
  return {
    n, x: x.subarray(0, n), y: y.subarray(0, n), size: size.subarray(0, n),
    run: run.subarray(0, n), led: led.subarray(0, n), ctrl: ctrl.subarray(0, n),
    controllers, ledCount, _index: null,
  };
}

/** Bulb indexes (into geometry) showing LED `led` of controller `controllerId`. */
export function bulbsForLed(geom, controllerId, led) {
  if (!geom._index) {
    const idx = new Map();
    for (let i = 0; i < geom.n; i++) {
      const cid = geom.controllers[geom.ctrl[i]];
      let m = idx.get(cid);
      if (!m) idx.set(cid, (m = new Map()));
      const a = m.get(geom.led[i]);
      if (a) a.push(i); else m.set(geom.led[i], [i]);
    }
    geom._index = idx;
  }
  return geom._index.get(controllerId)?.get(led) || [];
}

/** Position(s) of (controllerId, ledIndex): [[x, y], ...]. */
export function ledPositions(layout, controllerId, led, geom = computeGeometry(layout)) {
  return bulbsForLed(geom, controllerId, led).map(i => [geom.x[i], geom.y[i]]);
}

/** Which run holds (controllerId, led) and the run-relative index, or null. */
export function runForLed(layout, controllerId, led) {
  for (const r of layout.runs) if (r.controllerId === controllerId && led >= r.start && led < r.start + r.count) return { run: r, rel: led - r.start };
  return null;
}

/**
 * Color of LED `led` in a WLED RGB frame. WLED's live view downsamples long
 * strips, so the frame can hold fewer LEDs than the controller has: scale the
 * index like the v1 live strip. Returns the byte offset into `rgb` or -1.
 */
export function frameOffset(frameLen, ledCount, led) {
  const m = Math.floor(frameLen / 3);
  if (!m || led < 0) return -1;
  if (!ledCount || m >= ledCount) return led < m ? led * 3 : -1;
  return Math.min(m - 1, Math.floor((led * m) / ledCount)) * 3;
}

// ---------- bounds / hit testing ----------
export function layoutBounds(layout, geom = computeGeometry(layout), { includeBackground = true } = {}) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  const add = (x, y, pad = 0) => { if (!Number.isFinite(x) || !Number.isFinite(y)) return; x0 = Math.min(x0, x - pad); y0 = Math.min(y0, y - pad); x1 = Math.max(x1, x + pad); y1 = Math.max(y1, y + pad); };
  for (let i = 0; i < geom.n; i++) add(geom.x[i], geom.y[i], geom.size[i]);
  for (const r of layout.runs) {
    for (const p of r.points) add(p[0], p[1]);
    if (r.shape === "matrix" && r.matrix) { add(r.matrix.x, r.matrix.y); add(r.matrix.x + r.matrix.w, r.matrix.y + r.matrix.h); }
    if (r.outline) for (const p of r.outline) add(p[0], p[1]);
  }
  if (includeBackground) for (const b of layoutBackgrounds(layout)) for (const [x, y] of backgroundCorners(b)) add(x, y);
  if (x0 === Infinity) return { x: 0, y: 0, w: layout.canvas?.w || DEFAULT_CANVAS.w, h: layout.canvas?.h || DEFAULT_CANVAS.h, empty: true };
  return { x: x0, y: y0, w: Math.max(1, x1 - x0), h: Math.max(1, y1 - y0), empty: false };
}

/** Every background of a layout: `background` plus (composed views) `backgrounds`. */
export function layoutBackgrounds(layout) {
  const out = [];
  if (layout?.background) out.push(layout.background);
  if (Array.isArray(layout?.backgrounds)) for (const b of layout.backgrounds) if (b) out.push(b);
  return out;
}
/** A background's corners in layout units (`rotation`: degrees around its top-left corner, composed views). */
export function backgroundCorners(b) {
  const t = ((b.rotation || 0) * Math.PI) / 180, c = Math.cos(t), s = Math.sin(t);
  return [[0, 0], [b.w, 0], [b.w, b.h], [0, b.h]].map(([u, v]) => [b.x + u * c - v * s, b.y + u * s + v * c]);
}

/** Nearest bulb within `maxDist` (world units, also accepts its own radius). -1 if none. */
export function hitBulb(geom, x, y, maxDist = 10) {
  let best = -1, bd = Infinity;
  for (let i = 0; i < geom.n; i++) {
    const dx = geom.x[i] - x, dy = geom.y[i] - y, d = dx * dx + dy * dy;
    const lim = Math.max(maxDist, geom.size[i] / 2);
    if (d <= lim * lim && d < bd) { bd = d; best = i; }
  }
  return best;
}

/** Closest point on segment ab to p: { t, x, y, d }. */
export function closestOnSegment(ax, ay, bx, by, px, py) {
  const dx = bx - ax, dy = by - ay, L2 = dx * dx + dy * dy;
  const t = L2 > 0 ? clamp(((px - ax) * dx + (py - ay) * dy) / L2, 0, 1) : 0;
  const x = ax + dx * t, y = ay + dy * t;
  return { t, x, y, d: Math.hypot(px - x, py - y) };
}

/** Nearest edge of a polyline: { index (edge i → i+1, wraps when closed), t, x, y, d } or null. */
export function nearestEdge(points, closed, x, y) {
  const n = points.length;
  if (n < 2) return null;
  let best = null;
  const edges = closed && n > 2 ? n : n - 1;
  for (let i = 0; i < edges; i++) {
    const a = points[i], b = points[(i + 1) % n];
    const c = closestOnSegment(a[0], a[1], b[0], b[1], x, y);
    if (!best || c.d < best.d) best = { index: i, ...c };
  }
  return best;
}

/** Index of the vertex within `tol` of (x, y), or -1. */
export function hitVertex(points, x, y, tol) {
  let best = -1, bd = tol * tol;
  for (let i = 0; i < points.length; i++) {
    const d = (points[i][0] - x) ** 2 + (points[i][1] - y) ** 2;
    if (d <= bd) { bd = d; best = i; }
  }
  return best;
}

/** Topmost run under (x, y) within tol: its path, a bulb, or inside its matrix. Returns run index or -1. */
export function hitRun(layout, geom, x, y, tol) {
  const b = hitBulb(geom, x, y, tol);
  for (let ri = layout.runs.length - 1; ri >= 0; ri--) {
    const r = layout.runs[ri];
    if (r.shape === "matrix" && r.matrix) {
      const m = r.matrix;
      if (x >= m.x - tol && x <= m.x + m.w + tol && y >= m.y - tol && y <= m.y + m.h + tol) return ri;
    } else if (!r.bulbs) {
      const e = nearestEdge(r.points, r.closed, x, y);
      if (e && e.d <= tol) return ri;
      if (r.points.length === 1 && Math.hypot(r.points[0][0] - x, r.points[0][1] - y) <= tol) return ri;
    }
  }
  return b >= 0 ? geom.run[b] : -1;
}

export function pointInPolygon(poly, x, y) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i], [xj, yj] = poly[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/** Bulb indexes inside a lasso polygon. */
export function bulbsInPolygon(geom, poly) {
  const out = [];
  if (!poly || poly.length < 3) return out;
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const [x, y] of poly) { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); }
  for (let i = 0; i < geom.n; i++) {
    const x = geom.x[i], y = geom.y[i];
    if (x < x0 || x > x1 || y < y0 || y > y1) continue;
    if (pointInPolygon(poly, x, y)) out.push(i);
  }
  return out;
}

export function bulbsInRect(geom, x0, y0, x1, y1) {
  const ax = Math.min(x0, x1), bx = Math.max(x0, x1), ay = Math.min(y0, y1), by = Math.max(y0, y1), out = [];
  for (let i = 0; i < geom.n; i++) if (geom.x[i] >= ax && geom.x[i] <= bx && geom.y[i] >= ay && geom.y[i] <= by) out.push(i);
  return out;
}

// ---------- ranges / sections ----------
/** Merge/sort [start, stop) ranges. */
export function mergeRanges(ranges) {
  const a = ranges.filter(r => r[1] > r[0]).map(r => [r[0], r[1]]).sort((p, q) => p[0] - q[0] || p[1] - q[1]);
  const out = [];
  for (const r of a) {
    const last = out[out.length - 1];
    if (last && r[0] <= last[1]) last[1] = Math.max(last[1], r[1]);
    else out.push(r);
  }
  return out;
}

/** LED indexes → merged [start, stop) ranges. */
export function ledsToRanges(leds) {
  const s = [...new Set(leds)].filter(Number.isFinite).sort((a, b) => a - b), out = [];
  for (const v of s) {
    const last = out[out.length - 1];
    if (last && v === last[1]) last[1]++;
    else out.push([v, v + 1]);
  }
  return out;
}

export function rangesToLeds(ranges, limit = 1e6) {
  const out = [];
  for (const [a, b] of ranges) for (let i = a; i < b && out.length < limit; i++) out.push(i);
  return out;
}

export const rangesCount = ranges => ranges.reduce((n, [a, b]) => n + Math.max(0, b - a), 0);
export const rangesContain = (ranges, led) => ranges.some(([a, b]) => led >= a && led < b);

/** "0-49, 60, 70-79" (inclusive, as users write them) → [[0,50],[60,61],[70,80]]. Throws on bad input. */
export function parseRanges(text) {
  const out = [];
  for (const part of String(text).split(/[,;\s]+/).filter(Boolean)) {
    const m = /^(\d+)(?:\s*(?:-|–|\.\.)\s*(\d+))?$/.exec(part);
    if (!m) throw new Error(`"${part}" is not a number or range like 10-20`);
    const a = +m[1], b = m[2] != null ? +m[2] : a;
    out.push([Math.min(a, b), Math.max(a, b) + 1]);
  }
  return mergeRanges(out);
}

export const formatRanges = ranges => ranges.map(([a, b]) => (b - a === 1 ? `${a}` : `${a}-${b - 1}`)).join(", ");

/**
 * Selected bulbs → sections, one per controller: [{ controllerId, ranges }].
 */
export function bulbsToRanges(geom, bulbIdx) {
  const by = new Map();
  for (const i of bulbIdx) {
    const cid = geom.controllers[geom.ctrl[i]];
    if (!by.has(cid)) by.set(cid, []);
    by.get(cid).push(geom.led[i]);
  }
  return [...by].map(([controllerId, leds]) => ({ controllerId, ranges: ledsToRanges(leds) }));
}

/** Bulb indexes belonging to a section. */
export function sectionBulbs(geom, section) {
  const ci = geom.controllers.indexOf(section.controllerId), out = [];
  if (ci < 0) return out;
  for (let i = 0; i < geom.n; i++) if (geom.ctrl[i] === ci && rangesContain(section.ranges, geom.led[i])) out.push(i);
  return out;
}

/**
 * Sections of one controller → a WLED `seg` list for POST /json/state.
 * Each range becomes one segment (sorted by start). Segments beyond the new
 * list, up to `existing` (the controller's current segment count), are
 * deleted with `{id, stop:0}`.
 * Returns { seg, warnings, segments: [{ id, start, stop, name }] }.
 */
export function sectionsToSegments(layout, controllerId, { maxseg = 32, ledCount = Infinity, existing = 0 } = {}) {
  const warnings = [];
  const list = [];
  for (const s of layout.sections) {
    if (s.controllerId !== controllerId) continue;
    s.ranges.forEach(([a, b], k) => list.push({ start: a, stop: b, name: s.ranges.length > 1 ? `${s.name} ${k + 1}` : s.name }));
  }
  list.sort((p, q) => p.start - q.start || p.stop - q.stop);
  const segments = [];
  for (const r of list) {
    let { start, stop } = r;
    if (start >= ledCount) { warnings.push(`${r.name} starts after the last LED (${ledCount}), skipped`); continue; }
    if (stop > ledCount) { warnings.push(`${r.name} trimmed to the controller's ${ledCount} LEDs`); stop = ledCount; }
    const prev = segments[segments.length - 1];
    if (prev && start < prev.stop) warnings.push(`${r.name} overlaps ${prev.name}`);
    segments.push({ start, stop, name: r.name.slice(0, 32) });
  }
  if (segments.length > maxseg) {
    warnings.push(`The controller supports ${maxseg} segments; ${segments.length - maxseg} not applied`);
    segments.length = maxseg;
  }
  const seg = segments.map((s, id) => ({ id, start: s.start, stop: s.stop, n: s.name, on: true, sel: id === 0 }));
  segments.forEach((s, id) => (s.id = id));
  for (let id = segments.length; id < Math.min(existing, maxseg); id++) seg.push({ id, stop: 0 });
  return { seg, warnings, segments };
}

// ---------- immutable updates ----------
const touch = l => ({ ...l });
export function updateLayout(l, patch) { return { ...l, ...patch }; }
export function addRun(l, run) { const r = normalizeRun(run, l.runs.length); return { layout: { ...l, runs: [...l.runs, r] }, run: r }; }
export function updateRun(l, runId, patch) {
  let hit = false;
  const runs = l.runs.map((r, i) => {
    if (r.id !== runId) return r;
    hit = true;
    const p = typeof patch === "function" ? patch(r) : patch;
    return normalizeRun({ ...r, ...p, id: r.id }, i);
  });
  return hit ? { ...touch(l), runs } : l;
}
export function removeRun(l, runId) { return { ...l, runs: l.runs.filter(r => r.id !== runId) }; }
export function moveRunOrder(l, runId, dir) {
  const i = l.runs.findIndex(r => r.id === runId), j = i + dir;
  if (i < 0 || j < 0 || j >= l.runs.length) return l;
  const runs = l.runs.slice();
  [runs[i], runs[j]] = [runs[j], runs[i]];
  return { ...l, runs };
}
export function duplicateRun(l, runId, dx = 20, dy = 20) {
  const r = l.runs.find(x => x.id === runId);
  if (!r) return { layout: l, run: null };
  const copy = translateRun({ ...r, id: uid("r"), name: `${r.name} copy`, start: nextFreeIndex(l, r.controllerId) }, dx, dy);
  return addRun(l, copy);
}
export function translateRun(run, dx, dy) {
  const mv = a => a && a.map(([x, y]) => [x + dx, y + dy]);
  return normalizeRun({
    ...run,
    points: mv(run.points),
    bulbs: mv(run.bulbs),
    matrix: run.matrix ? { ...run.matrix, x: run.matrix.x + dx, y: run.matrix.y + dy } : null,
  });
}
export function setPoint(run, i, p) { const points = run.points.slice(); points[i] = [p[0], p[1]]; return { points }; }
export function insertPoint(run, edgeIndex, p) { const points = run.points.slice(); points.splice(edgeIndex + 1, 0, [p[0], p[1]]); return { points }; }
export function deletePoint(run, i) {
  const points = run.points.filter((_, k) => k !== i);
  return { points, closed: run.closed && points.length > 2 };
}

export function addSection(l, s) { const sec = normalizeSection(s, l.sections.length); return { layout: { ...l, sections: [...l.sections, sec] }, section: sec }; }
export function updateSection(l, id, patch) {
  return { ...l, sections: l.sections.map((s, i) => (s.id === id ? normalizeSection({ ...s, ...(typeof patch === "function" ? patch(s) : patch), id }, i) : s)) };
}
export function removeSection(l, id) { return { ...l, sections: l.sections.filter(s => s.id !== id) }; }

/** First LED index after every run on that controller. */
export function nextFreeIndex(l, controllerId) {
  let n = 0;
  for (const r of l.runs) if (r.controllerId === controllerId) n = Math.max(n, r.start + r.count);
  return n;
}

/** Freeze a path run's current positions as explicit bulbs (so they can be moved one by one). */
export function runToExplicitBulbs(run) {
  const p = runPositions(run, { includeSkipped: true });
  const bulbs = [];
  // stored in slot order: undo `reverse` so the flag keeps meaning the same thing
  for (let s = 0; s < run.count; s++) {
    const k = run.reverse ? run.count - 1 - s : s;
    bulbs.push(Number.isFinite(p[k * 2]) ? [round2(p[k * 2]), round2(p[k * 2 + 1])] : [NaN, NaN]);
  }
  const valid = bulbs.filter(b => Number.isFinite(b[0]));
  return { bulbs: valid.length === bulbs.length ? bulbs : valid, count: valid.length === bulbs.length ? run.count : valid.length };
}
const round2 = v => Math.round(v * 100) / 100;

/** Suggested LED count for a path so bulbs are ~`spacing` apart. */
export function suggestCount(points, closed, spacing = 12) {
  const L = pathLength(points, closed);
  if (!(L > 0)) return 1;
  return Math.max(1, Math.min(MAX_LEDS_PER_RUN, Math.round(L / spacing) + (closed ? 0 : 1)));
}

// ---------- shape helpers (produce path points) ----------
export function rectPoints(x0, y0, x1, y1) {
  const ax = Math.min(x0, x1), bx = Math.max(x0, x1), ay = Math.min(y0, y1), by = Math.max(y0, y1);
  return [[ax, ay], [bx, ay], [bx, by], [ax, by]];
}
export function ellipsePoints(cx, cy, rx, ry, segments = 48, startAngle = -Math.PI / 2) {
  const out = [];
  for (let i = 0; i < segments; i++) {
    const a = startAngle + (i / segments) * Math.PI * 2;
    out.push([cx + Math.cos(a) * rx, cy + Math.sin(a) * ry]);
  }
  return out;
}
export function polygonPoints(cx, cy, r, sides = 6, rot = -Math.PI / 2) {
  const n = Math.max(3, Math.round(sides)), out = [];
  for (let i = 0; i < n; i++) { const a = rot + (i / n) * Math.PI * 2; out.push([cx + Math.cos(a) * r, cy + Math.sin(a) * r]); }
  return out;
}
/** Window/door arch inside a box: up the left leg, half-ellipse over the top, down the right leg (open at the bottom). */
export function archPoints(x0, y0, x1, y1, segments = 24) {
  const ax = Math.min(x0, x1), bx = Math.max(x0, x1), ay = Math.min(y0, y1), by = Math.max(y0, y1);
  const w = bx - ax, h = by - ay, rx = w / 2, ry = Math.min(rx, h), spring = ay + ry, cx = ax + rx;
  const out = [[ax, by]];
  if (by > spring) out.push([ax, spring]);
  for (let i = 1; i < segments; i++) { const a = Math.PI + (i / segments) * Math.PI; out.push([cx + Math.cos(a) * rx, spring + Math.sin(a) * ry]); }
  out.push([bx, spring]);
  if (by > spring) out.push([bx, by]);
  return dedupe(out);
}
/** Cone spiral (a wrapped tree), bottom → top, as seen from the side. */
export function spiralConePoints(cx, baseY, topY, baseR, turns = 6, perTurn = 24) {
  const out = [], total = Math.max(1, Math.round(turns * perTurn));
  for (let i = 0; i <= total; i++) {
    const t = i / total, a = t * turns * Math.PI * 2, r = baseR * (1 - t);
    out.push([cx + Math.sin(a) * r, baseY + (topY - baseY) * t + Math.cos(a) * r * 0.12]);
  }
  return out;
}
function dedupe(pts) { return pts.filter((p, i) => i === 0 || Math.hypot(p[0] - pts[i - 1][0], p[1] - pts[i - 1][1]) > 1e-6); }

/** Ramer–Douglas–Peucker simplification (for freehand drawing). */
export function simplify(points, tol = 2) {
  if (points.length < 3) return points.slice();
  const keep = new Uint8Array(points.length);
  keep[0] = keep[points.length - 1] = 1;
  const stack = [[0, points.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop();
    let md = -1, mi = -1;
    for (let i = a + 1; i < b; i++) {
      const d = closestOnSegment(points[a][0], points[a][1], points[b][0], points[b][1], points[i][0], points[i][1]).d;
      if (d > md) { md = d; mi = i; }
    }
    if (md > tol) { keep[mi] = 1; stack.push([a, mi], [mi, b]); }
  }
  return points.filter((_, i) => keep[i]);
}

/** Snap the direction from `a` to `b` to multiples of `stepDeg`, keeping the length. */
export function snapAngle(a, b, stepDeg = 15) {
  const dx = b[0] - a[0], dy = b[1] - a[1], L = Math.hypot(dx, dy);
  if (!L) return [b[0], b[1]];
  const step = (stepDeg * Math.PI) / 180, ang = Math.round(Math.atan2(dy, dx) / step) * step;
  return [a[0] + Math.cos(ang) * L, a[1] + Math.sin(ang) * L];
}
export const snapGrid = (p, size) => (size > 0 ? [Math.round(p[0] / size) * size, Math.round(p[1] / size) * size] : [p[0], p[1]]);

// ---------- history ----------
/** Undo/redo over immutable states. `push(state, key)` coalesces consecutive pushes with the same key (e.g. typing in a field). */
export class History {
  constructor(initial, limit = 200) { this.stack = [initial]; this.i = 0; this.limit = limit; this.lastKey = null; this.lastAt = 0; }
  get current() { return this.stack[this.i]; }
  get canUndo() { return this.i > 0; }
  get canRedo() { return this.i < this.stack.length - 1; }
  push(state, key = null, now = Date.now()) {
    if (state === this.current) return state;
    this.stack.length = this.i + 1;
    if (key && key === this.lastKey && now - this.lastAt < 1500 && this.i > 0) this.stack[this.i] = state;
    else { this.stack.push(state); this.i++; }
    this.lastKey = key; this.lastAt = now;
    if (this.stack.length > this.limit) { const drop = this.stack.length - this.limit; this.stack.splice(0, drop); this.i -= drop; }
    return state;
  }
  undo() { if (this.canUndo) this.i--; this.lastKey = null; return this.current; }
  redo() { if (this.canRedo) this.i++; this.lastKey = null; return this.current; }
  reset(state) { this.stack = [state]; this.i = 0; this.lastKey = null; }
}

/** Controller ids used by a layout (runs + sections), in first-use order. */
export function layoutControllers(l) {
  const s = new Set();
  for (const r of l.runs) if (r.controllerId) s.add(r.controllerId);
  for (const x of l.sections) if (x.controllerId) s.add(x.controllerId);
  return [...s];
}

/** Total LEDs and per-controller LED range needs. */
export function layoutStats(l) {
  const per = {};
  let leds = 0;
  for (const r of l.runs) { leds += r.count; const c = r.controllerId || ""; per[c] = Math.max(per[c] || 0, r.start + r.count); }
  return { runs: l.runs.length, leds, sections: l.sections.length, perController: per };
}

// ---------- one controller's lights across layouts ----------
// The same controller's LEDs can be drawn in several layouts (front view, side
// view…). LED indexes belong to the controller, not to a layout, so numbering,
// totals and overlaps are worked out across every layout. `layouts` may be full
// layouts or the summaries from GET /api/layouts?detail=1 (runs/sections with
// controllerId, start, count; no drawing).

/** Every run with LEDs, as [start, stop) spans: [{ a, b, layoutId, layoutName, runId, runName, controllerId }]. */
export function runSpans(layouts, controllerId = null) {
  const out = [];
  for (const l of layouts || []) for (const r of l?.runs || []) {
    if (!r || (controllerId != null && r.controllerId !== controllerId)) continue;
    const a = Math.max(0, Math.round(+r.start || 0)), n = Math.max(0, Math.round(+r.count || 0));
    if (n > 0) out.push({ a, b: a + n, layoutId: l.id, layoutName: l.name, runId: r.id, runName: r.name, controllerId: r.controllerId || "" });
  }
  return out;
}

/** First LED after every run on the controller, in every layout (optionally ignoring one run). */
export function nextFreeAcross(layouts, controllerId, { exclude = null } = {}) {
  let n = 0;
  for (const s of runSpans(layouts, controllerId)) if (s.runId !== exclude) n = Math.max(n, s.b);
  return n;
}

/** Per controller: { leds (distinct LEDs drawn), first, last, nextFree, runs, layouts (count), used: merged ranges }. */
export function controllerTotals(layouts) {
  const by = {};
  for (const s of runSpans(layouts)) {
    const t = by[s.controllerId] || (by[s.controllerId] = { spans: [], layoutIds: new Set() });
    t.spans.push([s.a, s.b]); t.layoutIds.add(s.layoutId);
  }
  const out = {};
  for (const [cid, t] of Object.entries(by)) {
    const used = mergeRanges(t.spans);
    out[cid] = { leds: rangesCount(used), first: used[0][0], last: used[used.length - 1][1] - 1, nextFree: used[used.length - 1][1], runs: t.spans.length, layouts: t.layoutIds.size, used };
  }
  return out;
}

/** Other runs (any layout) that use some of the same LEDs as `run`: [{ a, b, layoutId, layoutName, runId, runName }]. */
export function overlapsWith(layouts, run) {
  if (!run || !run.count || !run.controllerId) return [];
  const a0 = run.start, b0 = run.start + run.count, out = [];
  for (const s of runSpans(layouts, run.controllerId)) {
    if (s.runId === run.id) continue;
    const a = Math.max(a0, s.a), b = Math.min(b0, s.b);
    if (b > a) out.push({ ...s, a, b });
  }
  return out;
}

/** [start, stop) split into n nearly equal parts (earlier parts get the extra LEDs). */
export function splitRange(a, b, n) {
  const len = Math.max(0, b - a); n = Math.max(1, Math.min(Math.round(n) || 1, len || 1));
  const out = []; let at = a;
  for (let k = 0; k < n; k++) { const w = Math.floor(len / n) + (k < len % n ? 1 : 0); if (w > 0) out.push([at, at + w]); at += w; }
  return out;
}
