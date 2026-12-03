// Custom effects library (the studio's own frame-by-frame effects). Stored on
// the server so they don't use up controller storage; a controller only gets
// an effect's frames (presets + a playlist) when it's installed there or used
// in a build. See docs/ARCHITECTURE.md "Effects library".
import crypto from "node:crypto";
import { HttpError } from "./http-util.js";

export const MAX_EFFECTS = 500, MAX_FRAMES = 64, MAX_CELLS = 64, MAX_COLORS = 32, MAX_EFFECT_BYTES = 512 * 1024;
const MOTIONS = new Set(["center", "ends", "right", "left", "pingpong", "sparkle", "chase", "flash"]);
const bad = msg => { throw new HttpError(400, msg); };
const num = v => typeof v === "number" && Number.isFinite(v);
const isObj = v => v && typeof v === "object" && !Array.isArray(v);
const ID_RE = /^[A-Za-z0-9_-]{1,40}$/;
const HEX_RE = /^#[0-9a-fA-F]{6}$/;
const r1 = v => Math.round(v * 10) / 10;

function numIn(v, def, lo, hi, at, { int = false } = {}) {
  if (v === undefined || v === null) return def;
  if (!num(v) || v < lo || v > hi) bad(`${at} must be a number ${lo}-${hi}`);
  return int ? Math.round(v) : r1(v);
}

export function validateEffect(e) {
  if (!isObj(e)) bad("effect must be an object");
  const name = typeof e.name === "string" ? e.name.trim().slice(0, 60) : "";
  if (!name) bad("name is required");
  const colors = e.colors === undefined ? ["#ff0000", "#00ff00", "#ffffff"] : e.colors;
  if (!Array.isArray(colors) || !colors.length || colors.length > MAX_COLORS || !colors.every(c => c === "off" || (typeof c === "string" && HEX_RE.test(c))))
    bad(`colors must be 1-${MAX_COLORS} of "#rrggbb" or "off"`);
  const motion = e.motion === undefined ? "center" : e.motion;
  if (!MOTIONS.has(motion)) bad(`motion must be one of ${[...MOTIONS].join(", ")}`);
  const block = numIn(e.block, 12, 1, MAX_CELLS, "block", { int: true });
  const gap = numIn(e.gap, 0, 0, 32, "gap", { int: true });
  const step = numIn(e.step, 1, 1, 32, "step", { int: true });
  const time = numIn(e.time, 0.3, 0.1, 10, "time");
  const pause = numIn(e.pause, 1, 0, 60, "pause");
  const frames = e.frames === undefined ? [] : e.frames;
  if (!Array.isArray(frames) || frames.length > MAX_FRAMES) bad(`frames must be a list (max ${MAX_FRAMES})`);
  const outFrames = frames.map((f, i) => {
    const at = `frames[${i}]`;
    if (!isObj(f)) bad(`${at} must be an object`);
    if (!Array.isArray(f.cells) || f.cells.length > MAX_CELLS || !f.cells.every(c => Number.isInteger(c) && c >= -1 && c < colors.length))
      bad(`${at}.cells must be up to ${MAX_CELLS} color indexes (-1 = off)`);
    return { cells: f.cells.slice(), hold: numIn(f.hold, time, 0.1, 60, `${at}.hold`) };
  });
  const installs = {};
  if (e.installs !== undefined && e.installs !== null) {
    if (!isObj(e.installs)) bad("installs must be an object");
    for (const [cid, v] of Object.entries(e.installs)) {
      if (!ID_RE.test(cid)) bad("installs keys must be controller ids");
      if (!isObj(v) || !Number.isInteger(v.pl) || v.pl < 1 || v.pl > 250 || !Array.isArray(v.frames) || !v.frames.every(x => Number.isInteger(x) && x >= 1 && x <= 250))
        bad(`installs.${cid} must be { pl, frames: [preset ids] }`);
      installs[cid] = { pl: v.pl, frames: v.frames.slice(), at: typeof v.at === "string" ? v.at.slice(0, 40) : new Date().toISOString() };
    }
  }
  return { name, motion, colors: colors.slice(), block, gap, step, time, pause, smooth: !!e.smooth, edited: !!e.edited, frames: outFrames, installs };
}

function nextStamp(prev) {
  let t = Date.now();
  const p = prev ? Date.parse(prev) : NaN;
  if (Number.isFinite(p) && t <= p) t = p + 1;
  return new Date(t).toISOString();
}

export class Effects {
  constructor({ store, emit }) { this.store = store; this.emit = emit || (() => {}); }

  list() { return this.store.get().effects; }
  get(id) {
    const e = this.store.get().effects.find(x => x.id === id);
    if (!e) throw new HttpError(404, "no such effect");
    return e;
  }
  async create(body) {
    const v = validateEffect(body);
    const e = await this.store.update(d => {
      if (d.effects.length >= MAX_EFFECTS) throw new HttpError(400, `too many effects (max ${MAX_EFFECTS})`);
      const taken = new Set(d.effects.map(x => x.id));
      let id;
      do id = "e_" + crypto.randomBytes(3).toString("hex"); while (taken.has(id));
      const e = { id, ...v, updatedAt: nextStamp(null) };
      d.effects.push(e);
      return e;
    });
    this.emit("effects", { id: e.id });
    return e;
  }
  // ifMatch: the updatedAt the client's copy is based on → 409 when it moved on.
  async put(id, body, { ifMatch = null } = {}) {
    if (!ID_RE.test(id)) throw new HttpError(400, "invalid effect id");
    const v = validateEffect(body);
    const e = await this.store.update(d => {
      const i = d.effects.findIndex(x => x.id === id);
      const cur = i >= 0 ? d.effects[i].updatedAt : null;
      if (ifMatch && cur !== ifMatch) throw new HttpError(409, "this effect was changed on another device", { updatedAt: cur });
      const e = { id, ...v, updatedAt: nextStamp(cur) };
      if (i < 0) {
        if (d.effects.length >= MAX_EFFECTS) throw new HttpError(400, `too many effects (max ${MAX_EFFECTS})`);
        d.effects.push(e);
      } else d.effects[i] = e;
      return e;
    });
    this.emit("effects", { id });
    return e;
  }
  async remove(id) {
    await this.store.update(d => {
      const i = d.effects.findIndex(x => x.id === id);
      if (i < 0) throw new HttpError(404, "no such effect");
      d.effects.splice(i, 1);
    });
    this.emit("effects", { id, deleted: true });
  }
}
