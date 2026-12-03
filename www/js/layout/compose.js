// Views: several layouts placed on one canvas (the dashboard's Layout view).
// Pure helpers, no DOM (unit tested in test/layout/compose.test.js).
//
// A view item places one layout: the layout's origin (0, 0) lands on (x, y),
// the layout is scaled by `scale` and rotated by `rotation` degrees around
// that origin:   world = (x, y) + R(rotation) · (scale · p)
//
//   composeView(items, layoutsById) → one Layout for LayoutView: every run's
//     points / bulbs / matrix transformed (matrices become explicit bulbs plus
//     an `outline`), run ids prefixed with the layout id, and each shown
//     background in `backgrounds` (with `rotation` around its top-left corner).
import { computeGeometry, layoutBounds, runPositions } from "./model.js";

export const RUN_SEP = "~";
const RAD = Math.PI / 180;

/** 2D affine matrix of an item: world = [a·x + c·y + e, b·x + d·y + f]. */
export function itemMatrix(it) {
  const s = it.scale || 1, t = (it.rotation || 0) * RAD, cs = Math.cos(t) * s, sn = Math.sin(t) * s;
  return { a: cs, b: sn, c: -sn, d: cs, e: it.x || 0, f: it.y || 0 };
}
export const applyMatrix = (m, x, y) => [m.a * x + m.c * y + m.e, m.b * x + m.d * y + m.f];
export function invertMatrix(m) {
  const det = m.a * m.d - m.b * m.c || 1e-12;
  const a = m.d / det, b = -m.b / det, c = -m.c / det, d = m.a / det;
  return { a, b, c, d, e: -(a * m.e + c * m.f), f: -(b * m.e + d * m.f) };
}

const boundsCache = new WeakMap();
/** A layout's own content box (bulbs, paths, and its background when `withBackground`). */
export function localBounds(layout, withBackground = true) {
  let c = boundsCache.get(layout);
  if (!c) boundsCache.set(layout, (c = {}));
  const k = withBackground ? "bg" : "nobg";
  if (!c[k]) {
    const geom = c.geom || (c.geom = computeGeometry(layout));
    const b = layoutBounds(layout, geom, { includeBackground: withBackground });
    // nothing drawn yet: its canvas
    c[k] = b.empty ? { x: 0, y: 0, w: layout.canvas?.w || 1600, h: layout.canvas?.h || 900 } : { x: b.x, y: b.y, w: b.w, h: b.h };
  }
  return c[k];
}
/** World corners of an item's box: [tl, tr, br, bl]. */
export function itemCorners(it, lb) {
  const m = itemMatrix(it);
  return [[lb.x, lb.y], [lb.x + lb.w, lb.y], [lb.x + lb.w, lb.y + lb.h], [lb.x, lb.y + lb.h]].map(([x, y]) => applyMatrix(m, x, y));
}
export function aabb(points) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const [x, y] of points) { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); }
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

const tf = (m, pts) => pts.map(p => applyMatrix(m, p[0], p[1]));

/** One run of a placed layout, in world coordinates. */
function composeRun(r, m, s, prefix) {
  const base = { ...r, id: prefix + r.id, bulbSize: r.bulbSize * s, matrix: null };
  if (r.shape === "matrix" && r.matrix) {
    // a rotated grid isn't a matrix any more: explicit bulbs in LED order (+ the grid's outline)
    const p = runPositions(r, { includeSkipped: true }), bulbs = new Array(r.count);
    for (let k = 0; k < r.count; k++) bulbs[k] = Number.isFinite(p[k * 2]) ? applyMatrix(m, p[k * 2], p[k * 2 + 1]) : [NaN, NaN];
    const g = r.matrix;
    return { ...base, shape: "path", reverse: false, points: [], closed: false, bulbs, outline: tf(m, [[g.x, g.y], [g.x + g.w, g.y], [g.x + g.w, g.y + g.h], [g.x, g.y + g.h]]) };
  }
  // similarity transform: even spacing along the path stays even
  return { ...base, points: tf(m, r.points || []), bulbs: r.bulbs ? tf(m, r.bulbs) : null };
}

/**
 * items: [{ layoutId, x, y, scale, rotation, z, showBackground }]
 * layoutsById: Map | object of normalized layouts
 * → Layout { id: "view", runs, sections: [], background: null, backgrounds: [...], parts: [{ layoutId, from, to }] }
 *   (items drawn in z order; items whose layout is missing are skipped)
 */
export function composeView(items, layoutsById, { name = "Layout view", cache = null } = {}) {
  const get = id => (layoutsById instanceof Map ? layoutsById.get(id) : layoutsById[id]);
  const runs = [], backgrounds = [], parts = [];
  const sorted = items.map((it, i) => [it, i]).sort((a, b) => (a[0].z ?? a[1]) - (b[0].z ?? b[1]) || a[1] - b[1]).map(x => x[0]);
  for (const it of sorted) {
    const L = get(it.layoutId);
    if (!L) continue;
    // cache (a Map): an item that didn't move keeps its composed runs, so their geometry stays cached too
    const key = `${it.x},${it.y},${it.scale},${it.rotation},${it.showBackground !== false}`;
    let part = cache?.get(it.layoutId);
    if (!part || part.L !== L || part.key !== key) {
      const m = itemMatrix(it), s = it.scale || 1, bg = L.background;
      let pbg = null;
      if (bg && it.showBackground !== false) {
        const [x, y] = applyMatrix(m, bg.x, bg.y);
        pbg = { ...bg, x, y, w: bg.w * s, h: bg.h * s, rotation: it.rotation || 0, layoutId: it.layoutId };
      }
      part = { L, key, bg: pbg, runs: L.runs.map(r => composeRun(r, m, s, it.layoutId + RUN_SEP)) };
      cache?.set(it.layoutId, part);
    }
    if (part.bg) backgrounds.push(part.bg);
    const from = runs.length;
    runs.push(...part.runs);
    parts.push({ layoutId: it.layoutId, from, to: runs.length });
  }
  const box = sorted.length ? aabb(sorted.flatMap(it => { const L = get(it.layoutId); return L ? itemCorners(it, localBounds(L, it.showBackground !== false)) : []; })) : null;
  return {
    id: "view", name, updatedAt: null,
    canvas: box && Number.isFinite(box.w) ? { w: Math.max(100, box.w), h: Math.max(100, box.h) } : { w: 1600, h: 900 },
    background: null, backgrounds, runs, sections: [], parts,
  };
}

/** A first view when none was saved: every layout side by side, tops aligned, in the given order. */
export function defaultItems(layouts, gap = 120) {
  let cx = 0;
  return layouts.map((L, i) => {
    const b = localBounds(L, true);
    const it = { layoutId: L.id, x: cx - b.x, y: -b.y, scale: 1, rotation: 0, z: i, showBackground: true };
    cx += b.w + gap;
    return it;
  });
}

/** Where to put a layout that's added to a view: right of everything, tops aligned. */
export function placeNew(items, layoutsById, L, gap = 120) {
  const get = id => (layoutsById instanceof Map ? layoutsById.get(id) : layoutsById[id]);
  const b = localBounds(L, true);
  const boxes = items.map(it => { const l = get(it.layoutId); return l ? aabb(itemCorners(it, localBounds(l, it.showBackground !== false))) : null; }).filter(Boolean);
  const z = items.reduce((m, it) => Math.max(m, it.z ?? 0), -1) + 1;
  if (!boxes.length) return { layoutId: L.id, x: -b.x, y: -b.y, scale: 1, rotation: 0, z, showBackground: true };
  const all = aabb(boxes.flatMap(r => [[r.x, r.y], [r.x + r.w, r.y + r.h]]));
  return { layoutId: L.id, x: all.x + all.w + gap - b.x, y: all.y - b.y, scale: 1, rotation: 0, z, showBackground: true };
}

export const round = (v, d = 2) => { const k = 10 ** d; return Math.round(v * k) / k; };
