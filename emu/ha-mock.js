#!/usr/bin/env node
// Fake Home Assistant (REST + WebSocket API) for development and tests.
//
//   node emu/ha-mock.js --port 9200 --token test \
//     --link switch.roofline_outlet=http://127.0.0.1:9101 [--link ...] [--entity light.porch] [--no-demo] [--off]
//
// REST: GET /api/, /api/config, /api/states, /api/states/:id,
//   POST /api/states/:id { state, attributes? },
//   POST /api/services/{switch,light,input_boolean,fan,homeassistant}/{turn_on,turn_off,toggle}
//   (light.turn_on takes brightness, brightness_pct, rgb_color, color_temp_kelvin, effect, transition).
// WebSocket /api/websocket: auth_required → auth {access_token} → auth_ok | auth_invalid;
//   then {id, type}: ping → pong, subscribe_events (state_changed events), unsubscribe_events,
//   get_states, get_config, call_service, config/entity_registry/list, config/device_registry/list.
// Every /api call needs "Authorization: Bearer <token>". Turning a linked
// entity on/off POSTs { on } to <emulator>/__emu/power (if the emulator
// isn't running that's logged and ignored).
//
// Entities: the --link ones, the --entity ones (default: three plain ones) and,
// unless --no-demo, DEMO_ENTITIES: Govee-like lights (rgb + color temp + scene
// effects, a strip whose segments are separate lights of one HA device), a Hue
// lamp (color temp only), a smart plug, an input_boolean and a fan.
//
// Test helpers: GET /__mock/calls (service calls so far: { at, service, entity_id, data }),
// POST /__mock/fail { status, count = 1 } (fail the next `count` /api calls; status 0 or count 0 clears),
// POST /__mock/ws { enabled?: bool, drop?: true, pong?: bool } (refuse WebSocket upgrades / close every
//   socket now / stop answering pings), POST /__mock/delay { ms } (delay every /api answer),
// POST /__mock/state { entity_id, state?, attributes? } (change an entity as if a device did; emits state_changed).
import http from "node:http";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";

const DEFAULT_ENTITIES = ["light.porch_light", "input_boolean.holiday_mode", "switch.spare_outlet"];
const GOVEE_SCENES = ["Sunrise", "Aurora", "Christmas", "Rainbow"];
const GOVEE_DEV = "9a1f3c0de0vee0001";

// Realistic entities, as HA's Govee / Hue / plug integrations show them.
export const DEMO_ENTITIES = [
  { entity_id: "light.govee_porch_strip", name: "Govee Porch Strip", state: "on", device_id: "9a1f3c0de0vee0002", device_name: "Govee H619A", manufacturer: "Govee", model: "H619A", platform: "govee_light_local",
    attributes: { supported_color_modes: ["color_temp", "rgb"], color_mode: "rgb", brightness: 200, rgb_color: [255, 120, 40],
      min_color_temp_kelvin: 2000, max_color_temp_kelvin: 9000, effect_list: GOVEE_SCENES, effect: null, supported_features: 4 } },
  ...[1, 2, 3].map(n => ({ entity_id: `light.govee_strip_seg_${n}`, name: `Govee Strip Segment ${n}`, state: "on", device_id: GOVEE_DEV, device_name: "Govee H6199 Strip", manufacturer: "Govee", model: "H6199", platform: "govee",
    attributes: { supported_color_modes: ["rgb"], color_mode: "rgb", brightness: 180, rgb_color: [[255, 0, 0], [0, 255, 0], [0, 0, 255]][n - 1], supported_features: 0 } })),
  { entity_id: "light.hue_lamp", name: "Hue Lamp", state: "off", device_id: "hue0lamp0000001", device_name: "Hue White Ambiance", manufacturer: "Signify", model: "LTA001", platform: "hue",
    attributes: { supported_color_modes: ["color_temp"], color_mode: null, brightness: null, color_temp_kelvin: null, min_color_temp_kelvin: 2200, max_color_temp_kelvin: 6500, supported_features: 40 } },
  { entity_id: "switch.patio_plug", name: "Patio Plug", state: "off", device_id: "plug0patio00001", device_name: "Patio Plug", manufacturer: "TP-Link", model: "KP115", platform: "tplink",
    attributes: { device_class: "outlet" } },
  { entity_id: "input_boolean.holiday_mode", name: "Holiday Mode", state: "on", attributes: { editable: true, icon: "mdi:pine-tree" } },
  { entity_id: "fan.porch_fan", name: "Porch Fan", state: "off", device_id: "fan0porch000001", device_name: "Porch Fan", manufacturer: "Hunter", model: "Ceiling", platform: "bond",
    attributes: { percentage: 0, percentage_step: 33.3, preset_modes: null, supported_features: 1 } },
];

// ------------------------------------------------- websocket (from wled-emu) ---
// Minimal RFC 6455 server side: text frames, ping/pong, close.
function wsAccept(req, socket, onMessage, onClose) {
  const key = req.headers["sec-websocket-key"];
  if (!key || String(req.headers.upgrade || "").toLowerCase() !== "websocket") { socket.destroy(); return null; }
  const accept = crypto.createHash("sha1").update(key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").digest("base64");
  socket.write("HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: " + accept + "\r\n\r\n");
  socket.setNoDelay(true);
  let buf = Buffer.alloc(0), closed = false, frag = null;
  const ws = {
    socket,
    get open() { return !closed && !socket.destroyed; },
    send(data) {
      if (!ws.open) return;
      const payload = Buffer.from(data, "utf8");
      const n = payload.length;
      const head = n < 126 ? Buffer.from([0x81, n]) : n < 65536 ? Buffer.from([0x81, 126, n >> 8, n & 255]) : (() => { const h = Buffer.alloc(10); h[0] = 0x81; h[1] = 127; h.writeBigUInt64BE(BigInt(n), 2); return h; })();
      try { socket.write(Buffer.concat([head, payload])); } catch {}
    },
    close(code = 1000) {
      if (closed) return; closed = true;
      try { socket.end(Buffer.from([0x88, 2, code >> 8, code & 255])); } catch {}
      setTimeout(() => socket.destroy(), 500).unref();
      onClose();
    },
  };
  socket.on("data", chunk => {
    buf = Buffer.concat([buf, chunk]);
    for (;;) {
      if (buf.length < 2) return;
      const fin = buf[0] & 0x80, op = buf[0] & 0x0f, masked = buf[1] & 0x80;
      let len = buf[1] & 0x7f, off = 2;
      if (len === 126) { if (buf.length < 4) return; len = buf.readUInt16BE(2); off = 4; }
      else if (len === 127) { if (buf.length < 10) return; const big = buf.readBigUInt64BE(2); if (big > 1n << 24n) { ws.close(1009); return; } len = Number(big); off = 10; }
      if (len > 1 << 20) { ws.close(1009); return; }
      const mOff = off; if (masked) off += 4;
      if (buf.length < off + len) return;
      const payload = Buffer.from(buf.subarray(off, off + len));
      if (masked) for (let i = 0; i < len; i++) payload[i] ^= buf[mOff + (i & 3)];
      buf = buf.subarray(off + len);
      if (op === 0x8) { ws.close(); return; }
      if (op === 0x9) { try { socket.write(Buffer.concat([Buffer.from([0x8a, payload.length & 0x7f]), payload.subarray(0, 125)])); } catch {} continue; }
      if (op === 0xa) continue;
      if (op === 0x0 && frag) { frag.data.push(payload); if (fin) { const f = frag; frag = null; onMessage(Buffer.concat(f.data)); } continue; }
      if (op === 0x1 || op === 0x2) {
        if (!fin) { frag = { op, data: [payload] }; continue; }
        onMessage(payload);
      }
    }
  });
  const end = () => { if (!closed) { closed = true; onClose(); } };
  socket.on("close", end);
  socket.on("error", end);
  return ws;
}

// rough black-body color for a color temperature (what HA reports as rgb_color in color_temp mode)
function kelvinToRgb(k) {
  const t = k / 100;
  const clamp = v => Math.max(0, Math.min(255, Math.round(v)));
  const r = t <= 66 ? 255 : 329.7 * Math.pow(t - 60, -0.1332);
  const g = t <= 66 ? 99.47 * Math.log(t) - 161.12 : 288.12 * Math.pow(t - 60, -0.0755);
  const b = t >= 66 ? 255 : t <= 19 ? 0 : 138.52 * Math.log(t - 10) - 305.04;
  return [clamp(r), clamp(g), clamp(b)];
}

const nameOf = id => id.split(".")[1].replace(/_/g, " ").replace(/\b\w/g, c => c.toUpperCase());
const LIGHT_OFF_ATTRS = ["brightness", "rgb_color", "hs_color", "xy_color", "color_temp_kelvin", "color_temp", "effect", "color_mode"];

export function createHaMock({ token = "test", links = {}, entities = DEFAULT_ENTITIES, demo = false, initial = "on", log = () => {}, version = "2026.11.0-mock" } = {}) {
  const states = new Map();
  const registry = new Map();      // entity_id → { device_id, platform }
  const devices = new Map();       // device_id → { id, name, manufacturer, model }
  const memory = new Map();        // light entity → last on-attributes (restored by turn_on)
  const now = () => new Date().toISOString();
  const ctx = () => ({ id: crypto.randomBytes(13).toString("hex"), parent_id: null, user_id: null });
  const add = (def, state = initial) => {
    const d = typeof def === "string" ? { entity_id: def } : def;
    const id = d.entity_id;
    const attrs = { ...(d.attributes || {}) };
    if (id.startsWith("light.") && !attrs.supported_color_modes) Object.assign(attrs, { supported_color_modes: ["brightness"], color_mode: "brightness", brightness: 255, supported_features: 0 });
    attrs.friendly_name = d.name || attrs.friendly_name || nameOf(id);
    const st = d.state ?? state;
    if (id.startsWith("light.") && st !== "on") for (const k of LIGHT_OFF_ATTRS) if (k in attrs) attrs[k] = null;
    const t = now();
    states.set(id, { entity_id: id, state: st, attributes: attrs, last_changed: t, last_reported: t, last_updated: t, context: ctx() });
    registry.set(id, { device_id: d.device_id || null, platform: d.platform || id.split(".")[0] });
    if (d.device_id && !devices.has(d.device_id)) devices.set(d.device_id, { id: d.device_id, name: d.device_name || attrs.friendly_name, manufacturer: d.manufacturer || null, model: d.model || null });
  };
  for (const id of Object.keys(links)) add(id);
  for (const e of entities) if (!states.has(typeof e === "string" ? e : e.entity_id)) add(e);
  if (demo) for (const e of DEMO_ENTITIES) if (!states.has(e.entity_id)) add(e);
  const calls = [];
  let failNext = null, failCount = 0, delayMs = 0;
  const wsCfg = { enabled: true, pong: true };
  const clients = new Set();       // authenticated WebSocket clients: { ws, subs: Map<id, event_type|null> }

  async function powerEmu(entity, on) {
    const base = links[entity];
    if (!base) return;
    try {
      const r = await fetch(base.replace(/\/$/, "") + "/__emu/power", {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ on }), signal: AbortSignal.timeout(3000),
      });
      log(`ha-mock: ${entity} → ${base}/__emu/power ${on} (${r.status})`);
    } catch (e) { log(`ha-mock: ${entity}: emulator at ${base} not reachable (${e.cause?.code || e.message})`); }
  }

  function broadcast(event_type, data) {
    const event = { event_type, data, origin: "LOCAL", time_fired: now(), context: ctx() };
    for (const c of clients) for (const [id, type] of c.subs) if (type === null || type === event_type) c.ws.send(JSON.stringify({ id, type: "event", event }));
  }

  // Changes an entity (state and/or attributes) like HA's state machine:
  // last_changed only when the state changes, nothing at all when nothing changed.
  const setState = (id, state, attributes) => {
    const old = states.get(id);
    const next = { ...old, attributes: { ...old.attributes, ...(attributes || {}) } };
    if (state !== undefined) next.state = state;
    if (next.state === old.state && JSON.stringify(next.attributes) === JSON.stringify(old.attributes)) return old;
    const t = now();
    if (next.state !== old.state) next.last_changed = t;
    next.last_updated = next.last_reported = t;
    next.context = ctx();
    states.set(id, next);
    broadcast("state_changed", { entity_id: id, old_state: old, new_state: next });
    return next;
  };

  // light.turn_on data → new attributes (only what the light supports changes)
  function lightOn(id, data) {
    const s = states.get(id), a = s.attributes;
    const modes = a.supported_color_modes || [];
    const rgbMode = modes.find(m => ["rgb", "rgbw", "rgbww", "hs", "xy"].includes(m));
    const mem = memory.get(id) || {};
    const next = {};
    const wasOff = s.state !== "on";
    if (wasOff) { for (const k of LIGHT_OFF_ATTRS) if (k in a) next[k] = mem[k] ?? null; }
    if (modes.some(m => m !== "onoff")) {
      if (data.brightness !== undefined) next.brightness = Math.max(1, Math.min(255, Math.round(data.brightness)));
      else if (data.brightness_pct !== undefined) next.brightness = Math.max(1, Math.round(data.brightness_pct * 2.55));
      else if (wasOff) next.brightness = mem.brightness ?? 255;
    }
    if (Array.isArray(data.rgb_color) && rgbMode) {
      Object.assign(next, { color_mode: rgbMode, rgb_color: data.rgb_color.map(v => Math.max(0, Math.min(255, v | 0))) });
      if ("color_temp_kelvin" in a) next.color_temp_kelvin = null;
    } else if (data.color_temp_kelvin !== undefined && modes.includes("color_temp")) {
      const k = Math.max(a.min_color_temp_kelvin || 2000, Math.min(a.max_color_temp_kelvin || 6500, Math.round(data.color_temp_kelvin)));
      Object.assign(next, { color_mode: "color_temp", color_temp_kelvin: k, rgb_color: kelvinToRgb(k) });
    }
    if (typeof data.effect === "string" && Array.isArray(a.effect_list) && a.effect_list.includes(data.effect)) next.effect = data.effect;
    if (!("color_mode" in next) && wasOff && !mem.color_mode) next.color_mode = rgbMode || modes[0] || "onoff";
    return next;
  }

  function lightOff(id) {
    const a = states.get(id).attributes;
    if (states.get(id).state === "on") memory.set(id, Object.fromEntries(LIGHT_OFF_ATTRS.filter(k => k in a).map(k => [k, a[k]])));
    return Object.fromEntries(LIGHT_OFF_ATTRS.filter(k => k in a).map(k => [k, null]));
  }

  // → changed states
  async function callService(domain, service, data = {}) {
    const ids = [].concat(data.entity_id || data.target?.entity_id || []);
    const changed = [];
    for (const id of ids) {
      const s = states.get(id);
      if (!s) continue;
      const ed = id.split(".")[0];
      if (domain !== "homeassistant" && ed !== domain) continue;
      const on = service === "turn_on" ? true : service === "turn_off" ? false : s.state !== "on";
      const { entity_id, ...rest } = data;
      calls.push({ at: now(), service: `${domain}.${service}`, entity_id: id, data: rest });
      let attrs;
      if (ed === "light") attrs = on ? lightOn(id, service === "turn_on" ? rest : {}) : lightOff(id);
      else if (ed === "fan") attrs = { percentage: on ? (s.attributes.percentage || 100) : 0 };
      changed.push(setState(id, on ? "on" : "off", attrs));
      await powerEmu(id, on);
    }
    return changed;
  }

  const send = (res, status, body) => {
    const data = JSON.stringify(body);
    const go = () => { if (res.destroyed) return; res.writeHead(status, { "content-type": "application/json", "content-length": Buffer.byteLength(data) }); res.end(data); };
    if (delayMs && res.req?.url?.startsWith("/api")) setTimeout(go, delayMs); else go();
  };
  const readBody = req => new Promise(resolve => {
    let b = ""; req.on("data", c => { b += c; if (b.length > 1e6) req.destroy(); });
    req.on("end", () => { try { resolve(b ? JSON.parse(b) : {}); } catch { resolve(null); } });
    req.on("error", () => resolve(null));
  });

  const config = () => ({ version, location_name: "Mock Home", time_zone: process.env.TZ || "UTC", unit_system: { temperature: "°C" },
    components: ["switch", "light", "input_boolean", "fan", "homeassistant"], state: "RUNNING" });
  const entityRegistry = () => [...registry].map(([entity_id, r]) => ({ entity_id, device_id: r.device_id, platform: r.platform, name: null,
    original_name: states.get(entity_id)?.attributes.friendly_name ?? null, disabled_by: null, hidden_by: null, area_id: null, id: crypto.createHash("md5").update(entity_id).digest("hex") }));
  const deviceRegistry = () => [...devices.values()].map(d => ({ ...d, name_by_user: null, area_id: null, disabled_by: null }));

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, "http://x");
    const p = url.pathname;
    if (p === "/__mock/calls") return send(res, 200, { calls });
    if (p === "/__mock/fail" && req.method === "POST") {
      const b = (await readBody(req)) || {};
      failNext = b.status === 0 ? null : b.status || 500;
      failCount = failNext ? (b.count === undefined ? 1 : Math.max(0, b.count | 0)) : 0;
      if (!failCount) failNext = null;
      return send(res, 200, { ok: true });
    }
    if (p === "/__mock/ws" && req.method === "POST") {
      const b = (await readBody(req)) || {};
      if (typeof b.enabled === "boolean") wsCfg.enabled = b.enabled;
      if (typeof b.pong === "boolean") wsCfg.pong = b.pong;
      if (b.drop || b.enabled === false) for (const c of [...allSockets]) c.close(1001);
      return send(res, 200, { ok: true, clients: clients.size });
    }
    if (p === "/__mock/delay" && req.method === "POST") { delayMs = Math.max(0, Number(((await readBody(req)) || {}).ms) || 0); return send(res, 200, { ok: true }); }
    if (p === "/__mock/state" && req.method === "POST") {
      const b = (await readBody(req)) || {};
      if (!states.has(b.entity_id)) return send(res, 404, { message: "Entity not found." });
      return send(res, 200, setState(b.entity_id, b.state, b.attributes));
    }
    if (!p.startsWith("/api")) return send(res, 404, { message: "Not found" });
    if (req.headers.authorization !== "Bearer " + token) return send(res, 401, { message: "401: Unauthorized" });
    if (failNext) { const s = failNext; if (--failCount <= 0) failNext = null; return send(res, s, { message: "mock failure" }); }

    if (p === "/api/" && req.method === "GET") return send(res, 200, { message: "API running." });
    if (p === "/api/config" && req.method === "GET") return send(res, 200, config());
    if (p === "/api/states" && req.method === "GET") return send(res, 200, [...states.values()]);
    let m = /^\/api\/states\/([a-z_]+\.[a-z0-9_]+)$/.exec(p);
    if (m) {
      if (req.method === "GET") return states.has(m[1]) ? send(res, 200, states.get(m[1])) : send(res, 404, { message: "Entity not found." });
      if (req.method === "POST") {
        const b = await readBody(req);
        if (!b || typeof b.state !== "string") return send(res, 400, { message: "No state specified." });
        const created = !states.has(m[1]);
        if (created) add({ entity_id: m[1], attributes: b.attributes }, b.state);
        return send(res, created ? 201 : 200, created ? states.get(m[1]) : setState(m[1], b.state, b.attributes));
      }
    }
    m = /^\/api\/services\/(switch|light|input_boolean|fan|homeassistant)\/(turn_on|turn_off|toggle)$/.exec(p);
    if (m && req.method === "POST") {
      const b = await readBody(req);
      if (!b) return send(res, 400, { message: "Invalid JSON specified." });
      return send(res, 200, await callService(m[1], m[2], b));
    }
    return send(res, 404, { message: "Not found" });
  });

  const allSockets = new Set();
  server.on("upgrade", (req, socket) => {
    socket.on("error", () => {});
    const u = new URL(req.url, "http://x");
    if (u.pathname !== "/api/websocket" || !wsCfg.enabled) { socket.end("HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"); return; }
    let client = null;
    const ws = wsAccept(req, socket, raw => {
      let msg;
      try { msg = JSON.parse(raw.toString()); } catch { return; }
      const reply = o => ws.send(JSON.stringify(o));
      if (!client) {
        if (msg.type === "auth" && msg.access_token === token) {
          client = { ws, subs: new Map() };
          clients.add(client);
          reply({ type: "auth_ok", ha_version: version });
        } else {
          reply({ type: "auth_invalid", message: "Invalid access token or password" });
          ws.close(1000);
        }
        return;
      }
      const id = msg.id;
      const result = (r, success = true, error) => reply(success ? { id, type: "result", success: true, result: r ?? null } : { id, type: "result", success: false, error });
      switch (msg.type) {
        case "ping": if (wsCfg.pong) reply({ id, type: "pong" }); return;
        case "subscribe_events": client.subs.set(id, msg.event_type || null); return result(null);
        case "unsubscribe_events": client.subs.delete(msg.subscription); return result(null);
        case "get_states": return result([...states.values()]);
        case "get_config": return result(config());
        case "supported_features": return result(null);
        case "config/entity_registry/list": return result(entityRegistry());
        case "config/device_registry/list": return result(deviceRegistry());
        case "call_service":
          callService(msg.domain, msg.service, { ...(msg.service_data || {}), ...(msg.target || {}) })
            .then(() => result({ context: ctx() }), e => result(null, false, { code: "unknown_error", message: e.message }));
          return;
        default: return result(null, false, { code: "unknown_command", message: "Unknown command." });
      }
    }, () => { if (client) clients.delete(client); allSockets.delete(ws); });
    if (!ws) return;
    allSockets.add(ws);
    ws.send(JSON.stringify({ type: "auth_required", ha_version: version }));
  });

  return {
    server, states, calls, clients, setState, ws: wsCfg,
    dropSockets() { for (const c of [...allSockets]) c.close(1001); },
    listen(port = 9200, host) { return new Promise(r => server.listen(port, host, () => r(server.address().port))); },
    close() {
      for (const c of [...allSockets]) { try { c.socket.destroy(); } catch {} }
      return new Promise(r => { server.close(() => r()); server.closeAllConnections?.(); });
    },
  };
}

function parseArgs(argv) {
  const o = { port: 9200, token: "test", links: {}, entities: [], demo: true };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i], v = argv[i + 1];
    if (a === "--port") { o.port = +v; i++; }
    else if (a === "--token") { o.token = v; i++; }
    else if (a === "--link") { const j = v.indexOf("="); o.links[v.slice(0, j)] = v.slice(j + 1); i++; }
    else if (a === "--entity") { o.entities.push(v); i++; }
    else if (a === "--no-demo") o.demo = false;
    else if (a === "--off") o.initial = "off";
    else if (a === "--help" || a === "-h") { console.log("usage: ha-mock.js [--port 9200] [--token test] [--link switch.x=http://127.0.0.1:9101]... [--entity light.y]... [--no-demo] [--off]"); process.exit(0); }
    else { console.error("unknown argument: " + a); process.exit(2); }
  }
  return o;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const o = parseArgs(process.argv.slice(2));
  const mock = createHaMock({ token: o.token, links: o.links, entities: o.entities.length ? o.entities : DEFAULT_ENTITIES, demo: o.demo, initial: o.initial, log: m => console.log(m) });
  const port = await mock.listen(o.port);
  console.log(`ha-mock: fake Home Assistant on http://0.0.0.0:${port} (REST + WebSocket, token "${o.token}", ${mock.states.size} entities)`);
  for (const [k, v] of Object.entries(o.links)) console.log(`ha-mock: ${k} → ${v}`);
  for (const s of ["SIGTERM", "SIGINT"]) process.on(s, () => { mock.close().then(() => process.exit(0)); setTimeout(() => process.exit(0), 1000).unref(); });
}
