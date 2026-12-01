#!/usr/bin/env node
// Fake Home Assistant REST API for development and tests.
//
//   node emu/ha-mock.js --port 9200 --token test \
//     --link switch.roofline_outlet=http://127.0.0.1:9101 [--link ...] [--entity light.porch]
//
// Implements GET /api/, /api/config, /api/states, /api/states/:id,
// POST /api/states/:id, POST /api/services/{switch,light,input_boolean}/{turn_on,turn_off,toggle}.
// Every /api call needs "Authorization: Bearer <token>". Turning a linked
// entity on/off POSTs { on } to <emulator>/__emu/power (if the emulator
// isn't running that's logged and ignored).
// Test helpers: GET /__mock/calls (service calls so far),
// POST /__mock/fail { status, count = 1 } (fail the next `count` /api calls; status 0 or count 0 clears).
import http from "node:http";
import { fileURLToPath } from "node:url";

const DEFAULT_ENTITIES = ["light.porch_light", "input_boolean.holiday_mode", "switch.spare_outlet"];

export function createHaMock({ token = "test", links = {}, entities = DEFAULT_ENTITIES, initial = "on", log = () => {} } = {}) {
  const states = new Map();
  const now = () => new Date().toISOString();
  const add = (id, state = initial) => {
    const name = id.split(".")[1].replace(/_/g, " ").replace(/\b\w/g, c => c.toUpperCase());
    states.set(id, { entity_id: id, state, attributes: { friendly_name: name }, last_changed: now(), last_updated: now(), context: { id: Math.random().toString(36).slice(2) } });
  };
  for (const id of Object.keys(links)) add(id);
  for (const id of entities) if (!states.has(id)) add(id);
  const calls = [];
  let failNext = null, failCount = 0;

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

  const setState = (id, state) => {
    const s = states.get(id);
    if (s.state !== state) { s.state = state; s.last_changed = now(); }
    s.last_updated = now();
    return s;
  };

  const send = (res, status, body) => {
    const data = JSON.stringify(body);
    res.writeHead(status, { "content-type": "application/json", "content-length": Buffer.byteLength(data) });
    res.end(data);
  };
  const readBody = req => new Promise(resolve => {
    let b = ""; req.on("data", c => { b += c; if (b.length > 1e6) req.destroy(); });
    req.on("end", () => { try { resolve(b ? JSON.parse(b) : {}); } catch { resolve(null); } });
    req.on("error", () => resolve(null));
  });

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
    if (!p.startsWith("/api")) return send(res, 404, { message: "Not found" });
    if (req.headers.authorization !== "Bearer " + token) return send(res, 401, { message: "401: Unauthorized" });
    if (failNext) { const s = failNext; if (--failCount <= 0) failNext = null; return send(res, s, { message: "mock failure" }); }

    if (p === "/api/" && req.method === "GET") return send(res, 200, { message: "API running." });
    if (p === "/api/config" && req.method === "GET") return send(res, 200, { version: "2026.11.0-mock", location_name: "Mock Home", time_zone: process.env.TZ || "UTC", components: ["switch", "light", "input_boolean"] });
    if (p === "/api/states" && req.method === "GET") return send(res, 200, [...states.values()]);
    let m = /^\/api\/states\/([a-z_]+\.[a-z0-9_]+)$/.exec(p);
    if (m) {
      if (req.method === "GET") return states.has(m[1]) ? send(res, 200, states.get(m[1])) : send(res, 404, { message: "Entity not found." });
      if (req.method === "POST") {
        const b = await readBody(req);
        if (!b || typeof b.state !== "string") return send(res, 400, { message: "No state specified." });
        const created = !states.has(m[1]);
        if (created) add(m[1], b.state);
        return send(res, created ? 201 : 200, setState(m[1], b.state));
      }
    }
    m = /^\/api\/services\/(switch|light|input_boolean|homeassistant)\/(turn_on|turn_off|toggle)$/.exec(p);
    if (m && req.method === "POST") {
      const b = await readBody(req);
      if (!b) return send(res, 400, { message: "Invalid JSON specified." });
      const ids = [].concat(b.entity_id || []);
      const changed = [];
      for (const id of ids) {
        const s = states.get(id);
        if (!s) continue;
        if (m[1] !== "homeassistant" && id.split(".")[0] !== m[1]) continue;
        const on = m[2] === "turn_on" ? true : m[2] === "turn_off" ? false : s.state !== "on";
        calls.push({ at: now(), service: `${m[1]}.${m[2]}`, entity_id: id });
        changed.push(setState(id, on ? "on" : "off"));
        await powerEmu(id, on);
      }
      return send(res, 200, changed);
    }
    return send(res, 404, { message: "Not found" });
  });

  return {
    server, states, calls,
    listen(port = 9200, host) { return new Promise(r => server.listen(port, host, () => r(server.address().port))); },
    close() { return new Promise(r => { server.close(() => r()); server.closeAllConnections?.(); }); },
  };
}

function parseArgs(argv) {
  const o = { port: 9200, token: "test", links: {}, entities: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i], v = argv[i + 1];
    if (a === "--port") { o.port = +v; i++; }
    else if (a === "--token") { o.token = v; i++; }
    else if (a === "--link") { const j = v.indexOf("="); o.links[v.slice(0, j)] = v.slice(j + 1); i++; }
    else if (a === "--entity") { o.entities.push(v); i++; }
    else if (a === "--off") o.initial = "off";
    else if (a === "--help" || a === "-h") { console.log("usage: ha-mock.js [--port 9200] [--token test] [--link switch.x=http://127.0.0.1:9101]... [--entity light.y]... [--off]"); process.exit(0); }
    else { console.error("unknown argument: " + a); process.exit(2); }
  }
  return o;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const o = parseArgs(process.argv.slice(2));
  const mock = createHaMock({ token: o.token, links: o.links, entities: o.entities.length ? o.entities : DEFAULT_ENTITIES, initial: o.initial, log: m => console.log(m) });
  const port = await mock.listen(o.port);
  console.log(`ha-mock: fake Home Assistant on http://0.0.0.0:${port} (token "${o.token}")`);
  for (const [k, v] of Object.entries(o.links)) console.log(`ha-mock: ${k} → ${v}`);
  for (const s of ["SIGTERM", "SIGINT"]) process.on(s, () => { mock.close().then(() => process.exit(0)); setTimeout(() => process.exit(0), 1000).unref(); });
}
