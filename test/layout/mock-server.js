#!/usr/bin/env node
// Test server for the layout designer: serves www/, an in-memory /api (layouts,
// controllers, status, events) and fake WLED controllers at /c/:id/* (JSON API +
// /ws with binary 'L' live-view frames). No dependencies.
//
//   node test/layout/mock-server.js --port 16080 [--leds 300,200] [--downsample]
//   node test/layout/mock-server.js --wled 16101 --leds 300     (a standalone fake WLED, for the real server)
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../www");
const args = Object.fromEntries(process.argv.slice(2).map((a, i, all) => a.startsWith("--") ? [a.slice(2), all[i + 1] && !all[i + 1].startsWith("--") ? all[i + 1] : true] : null).filter(Boolean));
const MIME = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".png": "image/png", ".json": "application/json", ".wasm": "application/wasm", ".woff2": "font/woff2", ".webmanifest": "application/manifest+json" };

// ---------------------------------------------------------------- fake WLED
export function fakeWled({ name = "WLED", leds = 300, maxLive = Infinity } = {}) {
  const st = { on: true, bri: 128, transition: 7, ps: -1, pl: -1, seg: [{ id: 0, start: 0, stop: leds, len: leds, on: true, bri: 255, fx: 9, sx: 128, ix: 128, pal: 0, col: [[255, 160, 0], [0, 0, 0], [0, 0, 0]], n: "" }] };
  const posts = [];
  const clients = new Set();
  let liveClient = null;
  const info = () => ({ name, ver: "0.15.0", leds: { count: leds, maxseg: 32 }, ws: clients.size, ip: "127.0.0.1", mac: "000000000000", arch: "esp32" });
  function merge(body) {
    posts.push(body);
    for (const k of ["on", "bri", "transition", "ps", "pl"]) if (k in body) st[k] = body[k];
    if (Array.isArray(body.seg)) for (const s of body.seg) {
      const i = st.seg.findIndex(x => x.id === s.id);
      if (s.stop === 0) { if (i >= 0) st.seg.splice(i, 1); continue; }
      if (i >= 0) Object.assign(st.seg[i], s); else st.seg.push({ start: 0, stop: leds, on: true, bri: 255, fx: 0, col: [[255, 160, 0], [0, 0, 0], [0, 0, 0]], ...s });
    }
    st.seg.sort((a, b) => a.id - b.id);
    for (const c of clients) sendText(c, JSON.stringify({ state: st, info: info() }));
  }
  function frame(t) {
    const step = Math.max(1, Math.ceil(leds / maxLive)), n = Math.ceil(leds / step);
    const b = Buffer.alloc(2 + n * 3); b[0] = 76; b[1] = 1;
    for (let k = 0; k < n; k++) {
      const p = k * step;
      let c = [0, 0, 0];
      if (st.on) for (const s of st.seg) if (p >= s.start && p < s.stop && s.on !== false) {
        if (s.fx === 0) c = s.col[0];
        else { const h = ((p / leds) - t / 4000) % 1, a = (h + 1) % 1 * 6, i = Math.floor(a), f = a - i; c = [[1, f, 0], [1 - f, 1, 0], [0, 1, f], [0, 1 - f, 1], [f, 0, 1], [1, 0, 1 - f]][i].map(v => v * 255); }
      }
      const k2 = st.bri / 255;
      b[2 + k * 3] = c[0] * k2; b[3 + k * 3] = c[1] * k2; b[4 + k * 3] = c[2] * k2;
    }
    return b;
  }
  const timer = setInterval(() => { if (liveClient && !liveClient.destroyed) liveClient.write(wsFrame(frame(Date.now()), 2)); }, 50);
  timer.unref();
  return {
    st, posts, info, clients,
    handle(req, res, sub, body) {
      if (sub === "/json/state" && req.method === "POST") { merge(body || {}); return json(res, { success: true }); }
      if (sub === "/json/state") return json(res, st);
      if (sub === "/json/info") return json(res, info());
      if (sub === "/json/eff") return json(res, ["Solid", "Blink", "Breathe", "Wipe", "Wipe Random", "Random Colors", "Sweep", "Dynamic", "Colorloop", "Rainbow"]);
      if (sub === "/json/pal") return json(res, ["Default", "* Random Cycle", "* Color 1", "Party", "Cloud"]);
      if (sub === "/json" || sub === "/json/") return json(res, { state: st, info: info(), effects: ["Solid", "Blink", "Breathe", "Wipe", "Wipe Random", "Random Colors", "Sweep", "Dynamic", "Colorloop", "Rainbow"], palettes: ["Default"] });
      res.writeHead(404); res.end("not found");
    },
    upgrade(req, sock) {
      if (!acceptWs(req, sock)) return;
      clients.add(sock);
      sendText(sock, JSON.stringify({ state: st, info: info() }));
      let buf = Buffer.alloc(0);
      sock.on("data", d => {
        buf = Buffer.concat([buf, d]);
        for (;;) {
          const m = readFrame(buf); if (!m) break;
          buf = buf.subarray(m.used);
          if (m.op === 8) { sock.end(); return; }
          if (m.op !== 1) continue;
          let j; try { j = JSON.parse(m.data.toString()); } catch { continue; }
          if (j.lv === true) liveClient = sock;
          if (j.lv === false && liveClient === sock) liveClient = null;
          if (j.v) sendText(sock, JSON.stringify({ state: st, info: info() }));
        }
      });
      const bye = () => { clients.delete(sock); if (liveClient === sock) liveClient = null; };
      sock.on("close", bye); sock.on("error", bye);
    },
    close() { clearInterval(timer); for (const c of clients) c.destroy(); },
  };
}

function acceptWs(req, sock) {
  const key = req.headers["sec-websocket-key"];
  if (!key) { sock.destroy(); return false; }
  const acc = crypto.createHash("sha1").update(key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").digest("base64");
  sock.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${acc}\r\n\r\n`);
  sock.setNoDelay(true);
  return true;
}
function wsFrame(data, op) {
  const len = data.length;
  const head = len < 126 ? Buffer.from([0x80 | op, len]) : len < 65536 ? Buffer.from([0x80 | op, 126, len >> 8, len & 255]) : (() => { const b = Buffer.alloc(10); b[0] = 0x80 | op; b[1] = 127; b.writeBigUInt64BE(BigInt(len), 2); return b; })();
  return Buffer.concat([head, data]);
}
const sendText = (sock, s) => { if (!sock.destroyed) sock.write(wsFrame(Buffer.from(s), 1)); };
function readFrame(b) {
  if (b.length < 2) return null;
  const op = b[0] & 15, masked = b[1] & 128;
  let len = b[1] & 127, off = 2;
  if (len === 126) { if (b.length < 4) return null; len = b.readUInt16BE(2); off = 4; }
  else if (len === 127) { if (b.length < 10) return null; len = Number(b.readBigUInt64BE(2)); off = 10; }
  const mask = masked ? b.subarray(off, off + 4) : null; if (masked) off += 4;
  if (b.length < off + len) return null;
  const data = Buffer.from(b.subarray(off, off + len));
  if (mask) for (let i = 0; i < data.length; i++) data[i] ^= mask[i & 3];
  return { op, data, used: off + len };
}
function json(res, v, code = 200) { const s = JSON.stringify(v); res.writeHead(code, { "Content-Type": "application/json", "Cache-Control": "no-store" }); res.end(s); }
function readBody(req) { return new Promise(r => { const c = []; req.on("data", d => c.push(d)); req.on("end", () => { const t = Buffer.concat(c).toString(); try { r(t ? JSON.parse(t) : null); } catch { r(null); } }); }); }

// ---------------------------------------------------------------- studio mock
export function createMockServer({ leds = [300, 200], maxLive = Infinity, offline = [] } = {}) {
  const colors = ["#6aa8ff", "#f0b44c", "#4cc38a"], names = ["Roofline", "Tree", "Garage"];
  const controllers = leds.map((n, i) => ({ id: `c_${i + 1}`, name: names[i] || `WLED ${i + 1}`, host: `10.0.0.${50 + i}`, color: colors[i % 3], outlet: null, order: i }));
  const wleds = new Map(controllers.map((c, i) => [c.id, fakeWled({ name: c.name, leds: leds[i], maxLive })]));
  const offlineSet = new Set(offline);
  const layouts = new Map();
  const sse = new Set();
  const emit = (ev, data) => { for (const r of sse) r.write(`event: ${ev}\ndata: ${JSON.stringify(data)}\n\n`); };
  let nid = 1;
  const state = { controllers, wleds, layouts, offline: offlineSet, failPut: false, emit };

  const server = http.createServer(async (req, res) => {
    const u = new URL(req.url, "http://x");
    const p = decodeURIComponent(u.pathname);
    try {
      if (p.startsWith("/api/")) {
        const body = ["POST", "PUT", "PATCH"].includes(req.method) ? await readBody(req) : null;
        if (p === "/api/events") {
          res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-store", Connection: "keep-alive" });
          res.write(`event: hello\ndata: {}\n\n`); sse.add(res); req.on("close", () => sse.delete(res)); return;
        }
        if (p === "/api/health") return json(res, { ok: true, version: "mock", uptime: 1 });
        if (p === "/api/controllers") return json(res, { controllers });
        if (p === "/api/status") return json(res, Object.fromEntries(controllers.map(c => [c.id, { id: c.id, online: !offlineSet.has(c.id), info: offlineSet.has(c.id) ? null : wleds.get(c.id).info(), power: "on" }])));
        if (p === "/api/layouts" && req.method === "GET") return json(res, { layouts: [...layouts.values()].map(l => ({ id: l.id, name: l.name, updatedAt: l.updatedAt, controllers: [] })) });
        if (p === "/api/layouts" && req.method === "POST") {
          if (!body?.name) return json(res, { error: "name is required" }, 400);
          const l = { ...body, id: `l_${nid++}`, updatedAt: new Date().toISOString() };
          layouts.set(l.id, l); emit("layouts", { id: l.id }); return json(res, l);
        }
        const m = /^\/api\/layouts\/([\w-]+)$/.exec(p);
        if (m) {
          const id = m[1];
          if (req.method === "GET") return layouts.has(id) ? json(res, layouts.get(id)) : json(res, { error: "no such layout" }, 404);
          if (req.method === "PUT") {
            if (state.failPut) return json(res, { error: "disk full" }, 500);
            if (!body?.name) return json(res, { error: "name is required" }, 400);
            const l = { ...body, id, updatedAt: new Date(Math.max(Date.now(), Date.parse(layouts.get(id)?.updatedAt || 0) + 1)).toISOString() };
            layouts.set(id, l); emit("layouts", { id }); return json(res, l);
          }
          if (req.method === "DELETE") { layouts.delete(id); emit("layouts", { id, deleted: true }); return json(res, { ok: true }); }
        }
        return json(res, { error: "not found" }, 404);
      }
      const c = /^\/c\/([\w-]+)(\/.*)$/.exec(p);
      if (c) {
        if (offlineSet.has(c[1]) || !wleds.has(c[1])) return json(res, { error: "controller offline" }, 503);
        const body = req.method === "POST" ? await readBody(req) : null;
        return wleds.get(c[1]).handle(req, res, c[2], body);
      }
      // static
      let f = path.normalize(path.join(ROOT, p === "/" ? "index.html" : p));
      if (!f.startsWith(ROOT)) { res.writeHead(403); return res.end(); }
      fs.stat(f, (err, s) => {
        if (err || !s.isFile()) { res.writeHead(404); return res.end("not found"); }
        res.writeHead(200, { "Content-Type": MIME[path.extname(f)] || "application/octet-stream", "Cache-Control": "no-store" });
        fs.createReadStream(f).pipe(res);
      });
    } catch (e) { json(res, { error: String(e.message) }, 500); }
  });
  server.on("upgrade", (req, sock) => {
    const m = /^\/c\/([\w-]+)\/ws/.exec(req.url);
    if (!m || offlineSet.has(m[1]) || !wleds.has(m[1])) { sock.destroy(); return; }
    wleds.get(m[1]).upgrade(req, sock);
  });
  const ping = setInterval(() => { for (const r of sse) r.write(`event: ping\ndata: {}\n\n`); }, 25000); ping.unref();
  return { server, state, close: () => { for (const w of wleds.values()) w.close(); for (const r of sse) r.end(); server.closeAllConnections?.(); return new Promise(r => server.close(r)); } };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const leds = String(args.leds || "300,200").split(",").map(Number);
  if (args.wled) {
    const w = fakeWled({ leds: leds[0], name: args.name || "Fake WLED" });
    const s = http.createServer(async (req, res) => w.handle(req, res, new URL(req.url, "http://x").pathname, req.method === "POST" ? await readBody(req) : null));
    s.on("upgrade", (req, sock) => w.upgrade(req, sock));
    s.listen(+args.wled, () => console.log(`fake WLED on :${args.wled}`));
  } else {
    const { server } = createMockServer({ leds, maxLive: args.downsample ? 100 : Infinity });
    const port = +(args.port || 16080);
    server.listen(port, () => console.log(`layout mock on http://127.0.0.1:${port}/layout.html`));
  }
}
