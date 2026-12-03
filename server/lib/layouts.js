// Layouts (drawings of real lights). Validated loosely: the shape is checked
// enough to keep the file sane; unknown fields are kept for the web app.
import crypto from "node:crypto";
import { HttpError } from "./http-util.js";

export const MAX_LAYOUT_BYTES = 15 * 1024 * 1024;
const bad = msg => { throw new HttpError(400, msg); };
const num = v => typeof v === "number" && Number.isFinite(v);
const isObj = v => v && typeof v === "object" && !Array.isArray(v);
const isPt = p => Array.isArray(p) && p.length >= 2 && num(p[0]) && num(p[1]);
const ID_RE = /^[A-Za-z0-9_-]{1,40}$/;

export function validateLayout(l) {
  if (!isObj(l)) bad("layout must be an object");
  const name = typeof l.name === "string" ? l.name.trim().slice(0, 100) : "";
  if (!name) bad("name is required");
  const canvas = l.canvas === undefined ? { w: 1600, h: 900 } : l.canvas;
  if (!isObj(canvas) || !num(canvas.w) || !num(canvas.h) || canvas.w <= 0 || canvas.h <= 0 || canvas.w > 100000 || canvas.h > 100000) bad("canvas must be { w, h } with positive sizes");
  if (l.background != null) {
    const b = l.background;
    if (!isObj(b) || typeof b.src !== "string") bad("background must be null or { src, x, y, w, h, opacity }");
    if (!/^data:image\/(png|jpeg|webp|gif|svg\+xml);base64,/.test(b.src) && !/^https?:\/\//.test(b.src)) bad("background.src must be an image data URL");
  }
  const runs = l.runs === undefined ? [] : l.runs;
  if (!Array.isArray(runs) || runs.length > 2000) bad("runs must be a list (max 2000)");
  runs.forEach((r, i) => {
    const at = `runs[${i}]`;
    if (!isObj(r)) bad(`${at} must be an object`);
    if (r.controllerId != null && typeof r.controllerId !== "string") bad(`${at}.controllerId must be a string`);
    if (r.start !== undefined && !(Number.isInteger(r.start) && r.start >= 0)) bad(`${at}.start must be an LED index ≥ 0`);
    if (r.count !== undefined && !(Number.isInteger(r.count) && r.count >= 0 && r.count <= 20000)) bad(`${at}.count must be 0-20000`);
    if (r.shape !== undefined && r.shape !== "path" && r.shape !== "matrix") bad(`${at}.shape must be "path" or "matrix"`);
    if (r.points != null && (!Array.isArray(r.points) || r.points.length > 100000 || !r.points.every(isPt))) bad(`${at}.points must be [[x, y], ...]`);
    if (r.bulbs != null && (!Array.isArray(r.bulbs) || r.bulbs.length > 100000 || !r.bulbs.every(isPt))) bad(`${at}.bulbs must be null or [[x, y], ...]`);
    if (r.matrix != null && !isObj(r.matrix)) bad(`${at}.matrix must be null or an object`);
    if (r.skip !== undefined && (!Array.isArray(r.skip) || !r.skip.every(Number.isInteger))) bad(`${at}.skip must be a list of LED indexes`);
  });
  const sections = l.sections === undefined ? [] : l.sections;
  if (!Array.isArray(sections) || sections.length > 2000) bad("sections must be a list (max 2000)");
  sections.forEach((s, i) => {
    if (!isObj(s)) bad(`sections[${i}] must be an object`);
    if (s.ranges !== undefined && (!Array.isArray(s.ranges) || !s.ranges.every(r => Array.isArray(r) && r.length === 2 && Number.isInteger(r[0]) && Number.isInteger(r[1]) && r[0] >= 0 && r[1] >= r[0])))
      bad(`sections[${i}].ranges must be [[start, stop], ...]`);
  });
  return { ...l, name, canvas, background: l.background ?? null, runs, sections };
}

// updatedAt is the layout's version: never the same twice, even within a millisecond
function nextStamp(prev) {
  let t = Date.now();
  const p = prev ? Date.parse(prev) : NaN;
  if (Number.isFinite(p) && t <= p) t = p + 1;
  return new Date(t).toISOString();
}

export const layoutControllers = l => [...new Set([...(l.runs || []), ...(l.sections || [])].map(x => x.controllerId).filter(x => typeof x === "string"))];

export class Layouts {
  constructor({ store, emit }) { this.store = store; this.emit = emit || (() => {}); }

  // detail: also every run's and section's LED numbering (no drawing, no photo), so
  // pages can number lights across layouts without loading every full layout
  list({ detail = false } = {}) {
    return this.store.get().layouts.map(l => {
      const o = { id: l.id, name: l.name, updatedAt: l.updatedAt, controllers: layoutControllers(l) };
      if (detail) {
        o.runs = (l.runs || []).filter(Boolean).map((r, i) => ({
          id: String(r.id ?? ""), name: typeof r.name === "string" && r.name ? r.name : `Run ${i + 1}`, controllerId: typeof r.controllerId === "string" ? r.controllerId : "",
          start: int0(r.start, 0), count: Math.min(20000, int0(r.count, r.shape === "matrix" ? 256 : 50)), reverse: !!r.reverse,
        }));
        o.sections = (l.sections || []).filter(Boolean).map((x, i) => ({
          id: String(x.id ?? ""), name: typeof x.name === "string" && x.name ? x.name : `Section ${i + 1}`, color: typeof x.color === "string" ? x.color : "#6aa8ff",
          controllerId: typeof x.controllerId === "string" ? x.controllerId : "",
          ranges: mergeRanges((Array.isArray(x.ranges) ? x.ranges : []).filter(r => Array.isArray(r) && r.length === 2).map(r => [int0(r[0], 0), int0(r[1], 0)])),
        }));
      }
      return o;
    });
  }
  get(id) {
    const l = this.store.get().layouts.find(x => x.id === id);
    if (!l) throw new HttpError(404, "no such layout");
    return l;
  }
  async create(body) {
    const v = validateLayout(body);
    const l = await this.store.update(d => {
      if (d.layouts.length >= 200) throw new HttpError(400, "too many layouts (max 200)");
      const taken = new Set(d.layouts.map(x => x.id));
      let id;
      do id = "l_" + crypto.randomBytes(3).toString("hex"); while (taken.has(id));
      const l = { ...v, id, updatedAt: new Date().toISOString() };
      d.layouts.push(l);
      return l;
    });
    this.emit("layouts", { id: l.id });
    return l;
  }
  // ifMatch: the updatedAt the client's copy is based on. When given, the write
  // only happens if the layout is still at that version (checked inside the
  // store's write, so two devices saving at once can't both win): else 409.
  async put(id, body, { ifMatch = null } = {}) {
    if (!ID_RE.test(id)) throw new HttpError(400, "invalid layout id");
    const v = validateLayout(body);
    const l = await this.store.update(d => {
      const i = d.layouts.findIndex(x => x.id === id);
      const cur = i >= 0 ? d.layouts[i].updatedAt : null;
      if (ifMatch && cur !== ifMatch) throw new HttpError(409, "this layout was changed on another device", { updatedAt: cur });
      const l = { ...v, id, updatedAt: nextStamp(cur) };
      if (i < 0) {
        if (d.layouts.length >= 200) throw new HttpError(400, "too many layouts (max 200)");
        d.layouts.push(l);
      } else d.layouts[i] = l;
      return l;
    });
    this.emit("layouts", { id });
    return l;
  }
  lights(controllerId) { return controllerLights(this.store.get().layouts, controllerId); }
  async remove(id) {
    await this.store.update(d => {
      const i = d.layouts.findIndex(x => x.id === id);
      if (i < 0) throw new HttpError(404, "no such layout");
      d.layouts.splice(i, 1);
    });
    this.emit("layouts", { id, deleted: true });
  }
}

// ---------------------------------------------------------------- lights
// One controller's lights across every layout: the same physical LEDs can be
// drawn in several layouts (a front view and a side view), so LED indexes are
// per controller, not per layout. Used by the studio (layer targets) and the
// layout editor (next free LED, totals, overlaps).
//   GET /api/controllers/:id/lights
const int0 = (v, d) => (Number.isFinite(+v) && v !== null && v !== "" ? Math.max(0, Math.round(+v)) : d);
function mergeRanges(rs) {
  const a = rs.filter(r => r[1] > r[0]).map(r => [r[0], r[1]]).sort((p, q) => p[0] - q[0] || p[1] - q[1]);
  const out = [];
  for (const r of a) { const l = out[out.length - 1]; if (l && r[0] <= l[1]) l[1] = Math.max(l[1], r[1]); else out.push(r); }
  return out;
}
export function controllerLights(layouts, controllerId) {
  const out = { controllerId, layouts: [], used: [], total: 0, nextFree: 0, overlaps: [] };
  const spans = [];   // [a, b, layoutId, runId]
  for (const l of layouts) {
    const runs = (l.runs || []).map((r, i) => ({ r, i })).filter(({ r }) => r && r.controllerId === controllerId).map(({ r, i }) => {
      const start = int0(r.start, 0), count = Math.min(20000, int0(r.count, r.shape === "matrix" ? 256 : 50));
      if (count > 0) spans.push([start, start + count, l.id, String(r.id ?? "")]);
      return { id: String(r.id ?? ""), name: typeof r.name === "string" && r.name ? r.name : `Run ${i + 1}`, start, count, reverse: !!r.reverse };
    });
    const sections = (l.sections || []).map((s, i) => ({ s, i })).filter(({ s }) => s && s.controllerId === controllerId).map(({ s, i }) => ({
      id: String(s.id ?? ""), name: typeof s.name === "string" && s.name ? s.name : `Section ${i + 1}`,
      color: typeof s.color === "string" ? s.color : "#6aa8ff",
      ranges: mergeRanges((Array.isArray(s.ranges) ? s.ranges : []).filter(r => Array.isArray(r) && r.length === 2).map(r => [int0(r[0], 0), int0(r[1], 0)])),
    }));
    if (runs.length || sections.length) out.layouts.push({ id: l.id, name: l.name, updatedAt: l.updatedAt, runs, sections });
  }
  out.used = mergeRanges(spans.map(s => [s[0], s[1]]));
  out.total = out.used.reduce((n, [a, b]) => n + b - a, 0);
  out.nextFree = spans.reduce((n, s) => Math.max(n, s[1]), 0);
  // overlaps: sweep the run boundaries; every stretch covered by ≥ 2 runs
  const cuts = [...new Set(spans.flatMap(s => [s[0], s[1]]))].sort((x, y) => x - y);
  for (let k = 0; k + 1 < cuts.length; k++) {
    const a = cuts[k], b = cuts[k + 1];
    const who = spans.filter(s => s[0] <= a && s[1] >= b);
    if (who.length < 2) continue;
    const runs = who.map(s => ({ layoutId: s[2], runId: s[3] }));
    const key = JSON.stringify(runs), last = out.overlaps[out.overlaps.length - 1];
    if (last && last.b === a && JSON.stringify(last.runs) === key) last.b = b;
    else out.overlaps.push({ a, b, runs });
  }
  return out;
}
