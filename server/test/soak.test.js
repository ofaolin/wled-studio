// Soak: 500 mixed requests across 3 flaky fake controllers. Afterwards
// nothing may be left open (sockets, queue entries, websocket pipes) and
// memory must be stable.
import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import net from "node:net";
import v8 from "node:v8";
import vm from "node:vm";
import crypto from "node:crypto";
import { startApp, fakeWled, request, api, delay } from "./helpers.js";

v8.setFlagsFromString("--expose-gc");
const gc = vm.runInNewContext("gc");

const tcpHandles = () => process.getActiveResourcesInfo().filter(r => /TCP|Pipe/.test(r)).length;
const until = async (f, ms = 5000) => { const t0 = Date.now(); while (!f()) { if (Date.now() - t0 > ms) return false; await delay(20); } return true; };
const serverConns = server => new Promise(r => server.getConnections((e, n) => r(e ? -1 : n)));

test("500 mixed requests across 3 flaky controllers: no leaks, stable memory", { timeout: 120000 }, async (t) => {
  const fakes = await Promise.all([0, 1, 2].map(i => fakeWled({ latencyMs: 2 + i * 2, failRate: 0.15, name: "F" + i }).listen()));
  const studio = await startApp({ linkOptions: { headerTimeoutMs: 1000, idleTimeoutMs: 500, queueWaitMs: 5000, maxQueue: 40 }, wsOptions: { lifetimeMs: 400 } });
  const ids = [];
  for (const f of fakes) ids.push((await api(studio.base, "/api/controllers", "POST", { name: f.st.name ?? "F", host: f.host })).json().id);
  const baseHandles = tcpHandles();

  const upload = crypto.randomBytes(64 * 1024);
  const one = async (i) => {
    const id = ids[i % 3];
    const kind = i % 10;
    try {
      if (kind === 0) {
        const r = await request(studio.base, `/c/${id}/upload`, { method: "POST", body: upload, headers: { "content-type": "application/octet-stream", "content-length": upload.length } });
        if (r.status === 200) assert.equal(r.json().len, upload.length);
        return r.status;
      }
      if (kind === 1) return (await request(studio.base, `/c/${id}/presets.json`, { headers: { "accept-encoding": "gzip" } })).status;
      if (kind === 2) return (await request(studio.base, `/c/${id}/json/state`, { method: "POST", body: JSON.stringify({ bri: i % 255 }), headers: { "content-type": "application/json" } })).status;
      if (kind === 3) {   // browser gives up quickly
        return await new Promise(resolve => {
          const u = new URL(`/c/${id}/json/si`, studio.base);
          const req = http.request({ hostname: u.hostname, port: u.port, path: u.pathname, agent: false });
          req.on("error", () => resolve("aborted"));
          req.on("response", res => { res.resume(); res.on("end", () => resolve(res.statusCode)); res.on("error", () => resolve("aborted")); });
          req.end();
          setTimeout(() => req.destroy(), Math.random() * 30);
        });
      }
      if (kind === 4) {   // websocket, sometimes left to expire
        return await new Promise(resolve => {
          const s = net.connect(studio.port, "127.0.0.1");
          s.on("error", () => resolve("ws-error"));
          s.on("close", () => resolve("ws-closed"));
          s.write(`GET /c/${id}/ws HTTP/1.1\r\nHost: x\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n`);
          s.once("data", () => { s.write("ping"); if (i % 20 === 4) setTimeout(() => s.destroy(), 50); });
        });
      }
      if (kind === 5) return (await api(studio.base, `/api/controllers/${id}/status`)).status;
      if (kind === 6) { await studio.app.controllers.poll(id); return "poll"; }
      if (kind === 7) return (await request(studio.base, `/c/${id}/hang`)).status;
      return (await request(studio.base, `/c/${id}/json/info`)).status;
    } catch (e) { return "client-error:" + e.message; }
  };

  const round = async (from, n, conc) => {
    const results = [];
    let next = from;
    await Promise.all(Array.from({ length: conc }, async () => { while (next < from + n) results.push(await one(next++)); }));
    return results;
  };

  await round(0, 60, 20);       // warm up
  await delay(600);
  gc(); gc();
  const heap0 = process.memoryUsage().heapUsed;

  const results = await round(1000, 500, 30);
  const counts = {};
  for (const r of results) counts[r] = (counts[r] || 0) + 1;
  // every request got an answer of a known kind (no hangs, no 500s)
  for (const k of Object.keys(counts)) assert.ok(/^(200|502|503|504|poll|aborted|ws-closed|ws-error)$/.test(k), `unexpected result ${k} ×${counts[k]}: ${JSON.stringify(counts)}`);
  assert.ok(counts[200] > 150, JSON.stringify(counts));
  t.diagnostic("results: " + JSON.stringify(counts));

  // let websockets expire and sockets close
  for (const f of fakes) f.st.hang = false;
  assert.ok(await until(() => ids.every(id => studio.app.controllers.link(id).wsSockets.size === 0)), "websocket pipes closed");
  assert.ok(await until(() => ids.every(id => { const l = studio.app.controllers.link(id); return l.inflight === 0 && l.queue.length === 0 && !l.queue.busy; })), "queues drained");
  assert.ok(await until(() => fakes.every(f => f.sockets.size === 0 && f.st.wsSockets.size === 0), 5000), "no sockets left on the controllers: " + fakes.map(f => f.sockets.size + "/" + f.st.wsSockets.size));
  let conns;
  assert.ok(await until(() => { serverConns(studio.app.server).then(n => { conns = n; }); return conns === 0; }), `studio server connections: ${conns}`);
  assert.ok(await until(() => tcpHandles() <= baseHandles), `tcp handles ${tcpHandles()} > ${baseHandles}`);

  gc(); gc();
  await delay(100);
  gc();
  const grown = process.memoryUsage().heapUsed - heap0;
  t.diagnostic(`heap growth: ${(grown / 1048576).toFixed(2)} MB`);
  assert.ok(grown < 15 * 1024 * 1024, `heap grew ${(grown / 1048576).toFixed(1)} MB`);

  await studio.close();
  await Promise.all(fakes.map(f => f.close()));
});
