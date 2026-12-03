// Home Assistant devices (devices.json): lights (Govee, Hue…), switches,
// outlets, input_booleans, fans driven through Home Assistant.
// Status comes from the live HA cache (lib/ha-live.js); commands go through
// HA's REST services API.
import crypto from "node:crypto";
import { HttpError } from "./http-util.js";
import { DEVICE_ENTITY_RE, entityStatus } from "./ha.js";
import { PALETTE, isId } from "./controllers.js";

const COLOR_RE = /^#[0-9a-fA-F]{6}$/;
export const MAX_DEVICES = 100;
export const MAX_ENTITIES = 16;
const bad = msg => { throw new HttpError(400, msg); };
const isInt = (v, a, b) => Number.isInteger(v) && v >= a && v <= b;

export const deviceKind = d => d.entities.every(e => e.startsWith("light.")) ? "light" : "switch";

export function validateDevice(input, existing, { knownEntity } = {}) {
  if (!input || typeof input !== "object" || Array.isArray(input)) bad("body must be an object");
  const out = existing ? { ...existing } : {};
  if (!existing || input.name !== undefined) {
    if (typeof input.name !== "string" || !input.name.trim()) bad("name is required");
    out.name = input.name.trim().slice(0, 60);
  }
  if (!existing || input.entities !== undefined) {
    const e = input.entities;
    if (!Array.isArray(e) || !e.length) bad("entities must list 1 to 16 Home Assistant entity ids");
    const list = [...new Set(e)];
    if (list.length > MAX_ENTITIES) bad(`a device can drive at most ${MAX_ENTITIES} entities`);
    for (const id of list) {
      if (typeof id !== "string" || !DEVICE_ENTITY_RE.test(id)) bad(`entities must be light.*, switch.*, input_boolean.* or fan.* ids (got ${JSON.stringify(id).slice(0, 60)})`);
      if (knownEntity && knownEntity(id) === false) bad(`Home Assistant has no entity ${id}`);
    }
    out.entities = list;
  }
  if (input.color !== undefined) {
    if (!COLOR_RE.test(String(input.color))) bad("color must be #rrggbb");
    out.color = input.color.toLowerCase();
  }
  return out;
}

// POST /api/devices/:id/command body
export function validateCommand(b) {
  if (!b || typeof b !== "object" || Array.isArray(b)) bad("body must be an object");
  const c = {};
  if (b.on !== undefined) { if (typeof b.on !== "boolean") bad("on must be true or false"); c.on = b.on; }
  if (b.brightness !== undefined && b.brightness !== null) { if (!isInt(b.brightness, 0, 255)) bad("brightness must be 0-255"); c.brightness = b.brightness; }
  if (b.rgb !== undefined && b.rgb !== null) {
    if (!Array.isArray(b.rgb) || b.rgb.length !== 3 || !b.rgb.every(v => isInt(v, 0, 255))) bad("rgb must be [r, g, b] with 0-255 values");
    c.rgb = b.rgb.slice();
  }
  if (b.kelvin !== undefined && b.kelvin !== null) { if (!isInt(b.kelvin, 1000, 20000)) bad("kelvin must be a whole number 1000-20000"); c.kelvin = b.kelvin; }
  if (b.effect !== undefined && b.effect !== null) { if (typeof b.effect !== "string" || !b.effect || b.effect.length > 100) bad("effect must be an effect name"); c.effect = b.effect; }
  if (b.transition !== undefined && b.transition !== null) { if (typeof b.transition !== "number" || !(b.transition >= 0 && b.transition <= 300)) bad("transition must be 0-300 seconds"); c.transition = b.transition; }
  if (b.entity_id !== undefined && b.entity_id !== null) { if (typeof b.entity_id !== "string" || !DEVICE_ENTITY_RE.test(b.entity_id)) bad("entity_id must be one of the device's entities"); c.entity_id = b.entity_id; }
  if (c.on === undefined && c.brightness === undefined && !c.rgb && c.kelvin === undefined && c.effect === undefined) bad("nothing to do: send on, brightness, rgb, kelvin or effect");
  return c;
}

// The HA service call(s) for one entity → { domain, service, data } | null.
// Options the entity can't do are dropped. `st` is its entityStatus().
export function planEntity(entityId, cmd, st) {
  const domain = entityId.split(".")[0];
  const sup = st.supports;
  const wantsLight = cmd.brightness !== undefined || cmd.rgb || cmd.kelvin !== undefined || cmd.effect !== undefined;
  let on = cmd.on;
  if (cmd.brightness === 0) on = false;
  else if (on === undefined && wantsLight) on = true;
  if (on === undefined) return null;
  if (domain !== "light") return { domain, service: on ? "turn_on" : "turn_off", data: { entity_id: entityId } };
  const data = { entity_id: entityId };
  if (cmd.transition !== undefined) data.transition = cmd.transition;
  if (!on) return { domain, service: "turn_off", data };
  if (cmd.brightness !== undefined && sup.brightness) data.brightness = cmd.brightness;
  // color: rgb and color temperature exclude each other in one call
  if (cmd.rgb && sup.rgb) data.rgb_color = cmd.rgb;
  else if (cmd.kelvin !== undefined && sup.kelvin) {
    const lo = st.min_kelvin ?? 1000, hi = st.max_kelvin ?? 20000;
    data.color_temp_kelvin = Math.max(lo, Math.min(hi, cmd.kelvin));
  } else if (cmd.kelvin !== undefined && !cmd.rgb && sup.rgb) data.rgb_color = kelvinToRgb(cmd.kelvin);   // e.g. rgb-only Govee segments: a white of that warmth
  if (cmd.effect !== undefined && sup.effect && st.effect_list.includes(cmd.effect)) data.effect = cmd.effect;
  return { domain, service: "turn_on", data };
}

// black-body approximation (Tanner Helland), what HA does for rgb-only lights
export function kelvinToRgb(k) {
  const t = k / 100;
  const c = v => Math.max(0, Math.min(255, Math.round(v)));
  const r = t <= 66 ? 255 : 329.698727446 * Math.pow(t - 60, -0.1332047592);
  const g = t <= 66 ? 99.4708025861 * Math.log(t) - 161.1195681661 : 288.1221695283 * Math.pow(t - 60, -0.0755148492);
  const b = t >= 66 ? 255 : t <= 19 ? 0 : 138.5177312231 * Math.log(t - 10) - 305.0447927307;
  return [c(r), c(g), c(b)];
}

function newId(taken) {
  for (;;) {
    const id = "d_" + crypto.randomBytes(4).toString("base64url").replace(/[-_]/g, "").slice(0, 4).toLowerCase();
    if (id.length === 6 && !taken.has(id)) return id;
  }
}

export class Devices {
  // store: JsonFile { devices: [] }    live: HaLive    ha(): HaClient | null
  constructor({ store, live, ha, emit, log, activity }) {
    this.store = store;
    this.live = live;
    this.ha = ha;
    this.emit = emit || (() => {});
    this.log = log;
    this.activity = activity || (() => {});
    this.last = new Map();      // id → { sig, status }
    this.sent = new Map();      // id → sig of the last `device` event
  }

  list() { return [...this.store.get().devices].sort((a, b) => (a.order ?? 0) - (b.order ?? 0)); }
  get(id) { return this.store.get().devices.find(d => d.id === id) || null; }
  must(id) { const d = this.get(id); if (!d) throw new HttpError(404, "no such device"); return d; }
  entityIds() { const s = new Set(); for (const d of this.store.get().devices) for (const e of d.entities) s.add(e); return s; }

  #changed() { this.emit("devices", { devices: this.list() }); }

  // false = Home Assistant is reachable and doesn't have it; true/undefined otherwise
  #knownEntity = id => this.live.reachable && this.live.states.size ? this.live.states.has(id) : undefined;

  async create(input) {
    const v = validateDevice(input, null, { knownEntity: this.#knownEntity });
    const d = await this.store.update(data => {
      if (data.devices.length >= MAX_DEVICES) bad(`too many devices (max ${MAX_DEVICES})`);
      const taken = new Set(data.devices.map(x => x.id));
      const d = { id: newId(taken), name: v.name, color: v.color || PALETTE[(data.devices.length + 3) % PALETTE.length], entities: v.entities,
        order: data.devices.reduce((m, x) => Math.max(m, (x.order ?? 0) + 1), 0) };
      data.devices.push(d);
      return d;
    });
    this.#changed();
    this.refresh([d.id]);
    return d;
  }

  async update(id, input) {
    const d = await this.store.update(data => {
      const i = data.devices.findIndex(x => x.id === id);
      if (i < 0) throw new HttpError(404, "no such device");
      data.devices[i] = validateDevice(input, data.devices[i], { knownEntity: this.#knownEntity });
      return data.devices[i];
    });
    this.#changed();
    this.refresh([id]);
    return d;
  }

  async remove(id) {
    await this.store.update(data => {
      const i = data.devices.findIndex(x => x.id === id);
      if (i < 0) throw new HttpError(404, "no such device");
      data.devices.splice(i, 1);
    });
    this.last.delete(id);
    this.sent.delete(id);
    this.#changed();
  }

  async reorder(ids) {
    if (!Array.isArray(ids) || !ids.every(isId)) bad("ids must be a list of device ids");
    await this.store.update(data => {
      const byId = new Map(data.devices.map(d => [d.id, d]));
      const listed = [...new Set(ids)].filter(id => byId.has(id));
      const rest = [...data.devices].sort((a, b) => (a.order ?? 0) - (b.order ?? 0)).map(d => d.id).filter(id => !listed.includes(id));
      [...listed, ...rest].forEach((id, n) => { byId.get(id).order = n; });
    });
    this.#changed();
    return this.list();
  }

  // ---------- status ----------

  #compute(d) {
    const live = this.live;
    const entities = d.entities.map(e => entityStatus(e, live.get(e)));
    const known = entities.filter(e => e.on !== null);
    const st = {
      id: d.id, kind: deviceKind(d),
      available: live.reachable && entities.some(e => e.available),
      on: known.length ? known.some(e => e.on) : null,
      entities,
      error: !live.configured ? "Home Assistant isn't set up" : !live.reachable ? (live.lastError || "Home Assistant is not reachable") : null,
    };
    return st;
  }

  status(id) {
    const d = this.get(id);
    if (!d) return null;
    const st = this.#compute(d);
    const sig = JSON.stringify(st);
    const prev = this.last.get(id);
    if (prev && prev.sig === sig) return prev.status;
    const status = { ...st, updatedAt: new Date().toISOString() };
    this.last.set(id, { sig, status });
    return status;
  }

  allStatus() { const o = {}; for (const d of this.list()) o[d.id] = this.status(d.id); return o; }

  // Recomputes the given devices (default all) and sends `device` for each change.
  refresh(ids) {
    for (const d of this.list()) {
      if (ids && !ids.includes(d.id)) continue;
      const s = this.status(d.id);
      const sig = this.last.get(d.id).sig;
      if (this.sent.get(d.id) !== sig) { this.sent.set(d.id, sig); this.emit("device", s); }
    }
  }

  // live cache changed for these entities
  onEntities(changed) {
    const ids = this.list().filter(d => d.entities.some(e => changed.has(e))).map(d => d.id);
    if (ids.length) this.refresh(ids);
  }

  // ---------- commands ----------

  // → DeviceStatus. Throws HttpError (409 no HA, 502 HA failed).
  async command(id, input, { source } = {}) {
    const d = this.must(id);
    const cmd = validateCommand(input);
    const targets = cmd.entity_id ? [cmd.entity_id] : d.entities;
    if (cmd.entity_id && !d.entities.includes(cmd.entity_id)) bad(`${cmd.entity_id} is not part of ${d.name}`);
    const ha = this.ha();
    if (!ha) throw new HttpError(409, `${d.name}: Home Assistant isn't set up`);
    // one HA call per distinct (service, data): a Govee strip's 12 segments get one call
    const groups = new Map();
    const before = new Map();
    for (const e of targets) {
      const cur = this.live.states.get(e);
      before.set(e, cur?.last_updated);
      const plan = planEntity(e, cmd, entityStatus(e, cur || null));
      if (!plan) continue;
      const { entity_id, ...rest } = plan.data;
      const key = `${plan.domain}.${plan.service} ${JSON.stringify(rest)}`;
      if (!groups.has(key)) groups.set(key, { ...plan, ids: [] });
      groups.get(key).ids.push(entity_id);
    }
    const errors = [];
    await Promise.all([...groups.values()].map(async g => {
      const { entity_id, ...rest } = g.data;
      try {
        await ha.callService(g.domain, g.service, { entity_id: g.ids.length === 1 ? g.ids[0] : g.ids, ...rest });
        for (const e of g.ids) this.live.optimistic(e, st => applyGuess(st, g.service, rest), before.get(e));
      } catch (e) { errors.push(`${g.domain}.${g.service} ${g.ids.join(", ")}: ${e.message}`); }
    }));
    const onOff = cmd.on !== undefined || cmd.brightness === 0;
    if (errors.length) {
      this.activity({ kind: "device", deviceId: id, ok: false, msg: `${d.name}: ${errors.join("; ")}` });
      throw new HttpError(502, `${d.name}: ${errors.join("; ")}`);
    }
    if (onOff && source !== "schedule" && groups.size) this.activity({ kind: "device", deviceId: id, ok: true, msg: `${d.name} turned ${cmd.on === false || cmd.brightness === 0 ? "off" : "on"}` });
    this.refresh([id]);
    return this.status(id);
  }
}

// Optimistic guess of the new HA state after a service call.
function applyGuess(st, service, data) {
  const a = st.attributes;
  if (service === "turn_off") {
    st.state = "off";
    if (st.entity_id.startsWith("light.")) for (const k of ["brightness", "rgb_color", "color_temp_kelvin", "effect", "color_mode", "hs_color", "xy_color"]) if (k in a) a[k] = null;
    return;
  }
  st.state = "on";
  if (data.brightness !== undefined) a.brightness = data.brightness;
  else if (st.entity_id.startsWith("light.") && a.brightness == null && Array.isArray(a.supported_color_modes) && a.supported_color_modes.some(m => m !== "onoff")) a.brightness = 255;
  if (data.rgb_color) { a.rgb_color = data.rgb_color; a.color_temp_kelvin = null; a.color_mode = (a.supported_color_modes || []).find(m => ["rgb", "rgbw", "rgbww", "hs", "xy"].includes(m)) || "rgb"; }
  if (data.color_temp_kelvin !== undefined) { a.color_temp_kelvin = data.color_temp_kelvin; a.color_mode = "color_temp"; }
  if (data.effect !== undefined) a.effect = data.effect;
}
