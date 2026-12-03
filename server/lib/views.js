// Views: saved compositions of layouts (the dashboard's Layout view). Each item
// places one layout on a shared canvas: its origin at (x, y), scaled by
// `scale`, rotated by `rotation` degrees around that origin.
import { HttpError } from "./http-util.js";

const bad = msg => { throw new HttpError(400, msg); };
const num = v => typeof v === "number" && Number.isFinite(v);
const isObj = v => v && typeof v === "object" && !Array.isArray(v);
const ID_RE = /^[A-Za-z0-9_-]{1,40}$/;
export const MAX_VIEWS = 20, MAX_ITEMS = 200, MAX_VIEW_BYTES = 256 * 1024;
const COORD = 1e7;

export function validateView(v, { layoutExists = () => true } = {}) {
  if (!isObj(v)) bad("view must be an object");
  const name = (typeof v.name === "string" ? v.name.trim().slice(0, 100) : "") || "Layout view";
  const items = v.items === undefined ? [] : v.items;
  if (!Array.isArray(items) || items.length > MAX_ITEMS) bad(`items must be a list (max ${MAX_ITEMS})`);
  const seen = new Set();
  const out = [];
  items.forEach((it, i) => {
    const at = `items[${i}]`;
    if (!isObj(it)) bad(`${at} must be an object`);
    if (typeof it.layoutId !== "string" || !ID_RE.test(it.layoutId)) bad(`${at}.layoutId must be a layout id`);
    if (seen.has(it.layoutId)) bad(`${at}: layout ${it.layoutId} is placed twice`);
    seen.add(it.layoutId);
    for (const k of ["x", "y"]) if (!num(it[k]) || Math.abs(it[k]) > COORD) bad(`${at}.${k} must be a number`);
    const scale = it.scale === undefined ? 1 : it.scale;
    if (!num(scale) || scale < 0.001 || scale > 1000) bad(`${at}.scale must be 0.001-1000`);
    const rot = it.rotation === undefined || it.rotation === null ? 0 : it.rotation;
    if (!num(rot) || Math.abs(rot) > 1e6) bad(`${at}.rotation must be degrees`);
    const z = it.z === undefined ? i : it.z;
    if (!num(z)) bad(`${at}.z must be a number`);
    if (it.showBackground !== undefined && typeof it.showBackground !== "boolean") bad(`${at}.showBackground must be true or false`);
    // a layout deleted while someone was editing: drop it quietly
    if (!layoutExists(it.layoutId)) return;
    const rotation = ((rot % 360) + 360) % 360;
    out.push({ layoutId: it.layoutId, x: it.x, y: it.y, scale, rotation: Math.round(rotation * 1000) / 1000, z, showBackground: it.showBackground !== false });
  });
  // z: dense 0..n-1 in the order given by the client's z (ties keep list order)
  out.map((it, i) => [it, i]).sort((a, b) => a[0].z - b[0].z || a[1] - b[1]).forEach(([it], k) => { it.z = k; });
  let canvas;
  if (v.canvas != null) {
    if (!isObj(v.canvas) || !num(v.canvas.w) || !num(v.canvas.h) || v.canvas.w <= 0 || v.canvas.h <= 0 || v.canvas.w > COORD || v.canvas.h > COORD) bad("canvas must be { w, h } with positive sizes");
    canvas = { w: v.canvas.w, h: v.canvas.h };
  }
  return { name, items: out, ...(canvas ? { canvas } : {}) };
}

// updatedAt is the view's version: never the same twice
function nextStamp(prev) {
  let t = Date.now();
  const p = prev ? Date.parse(prev) : NaN;
  if (Number.isFinite(p) && t <= p) t = p + 1;
  return new Date(t).toISOString();
}

export class Views {
  /** layoutExists(id) → bool (the layouts store) */
  constructor({ store, emit, layoutExists = () => true }) { this.store = store; this.emit = emit || (() => {}); this.layoutExists = layoutExists; }

  list() { return this.store.get().views; }
  get(id) {
    const v = this.store.get().views.find(x => x.id === id);
    if (!v) throw new HttpError(404, "no such view");
    return v;
  }
  // ifMatch: the updatedAt the client's copy is based on → 409 when it moved on.
  // ifNoneMatch "*": create only (409 if someone else created it meanwhile).
  async put(id, body, { ifMatch = null, ifNoneMatch = false } = {}) {
    if (!ID_RE.test(id)) throw new HttpError(400, "invalid view id");
    const val = validateView(body, { layoutExists: this.layoutExists });
    const v = await this.store.update(d => {
      const i = d.views.findIndex(x => x.id === id);
      const cur = i >= 0 ? d.views[i].updatedAt : null;
      if ((ifMatch && cur !== ifMatch) || (ifNoneMatch && i >= 0)) throw new HttpError(409, "this view was changed on another device", { updatedAt: cur });
      const v = { id, ...val, updatedAt: nextStamp(cur) };
      if (i < 0) {
        if (d.views.length >= MAX_VIEWS) throw new HttpError(400, `too many views (max ${MAX_VIEWS})`);
        d.views.push(v);
      } else d.views[i] = v;
      return v;
    });
    this.emit("views", { id, updatedAt: v.updatedAt });
    return v;
  }
  async remove(id) {
    await this.store.update(d => {
      const i = d.views.findIndex(x => x.id === id);
      if (i < 0) throw new HttpError(404, "no such view");
      d.views.splice(i, 1);
    });
    this.emit("views", { id, deleted: true });
  }
  /** A layout was deleted: take it out of every view (a new version of each view that had it). */
  async removeLayout(layoutId) {
    if (!this.store.get().views.some(v => v.items.some(it => it.layoutId === layoutId))) return;
    const changed = await this.store.update(d => {
      const out = [];
      for (const v of d.views) {
        const n = v.items.length;
        v.items = v.items.filter(it => it.layoutId !== layoutId);
        if (v.items.length === n) continue;
        v.items.slice().sort((a, b) => a.z - b.z).forEach((it, k) => { it.z = k; });
        v.updatedAt = nextStamp(v.updatedAt);
        out.push({ id: v.id, updatedAt: v.updatedAt });
      }
      return out;
    });
    for (const c of changed) this.emit("views", c);
  }
}
