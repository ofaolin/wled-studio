import { test, after, before } from "node:test";
import assert from "node:assert/strict";
import net from "node:net";
import { startApp, fakeWled, api, deadPort, delay } from "./helpers.js";

let wled, studio, id;

before(async () => {
  wled = await fakeWled().listen();
  studio = await startApp({ wsOptions: { lifetimeMs: 1500, dialTimeoutMs: 400, maxPerController: 25 } });
  id = (await api(studio.base, "/api/controllers", "POST", { name: "Fake", host: wled.host })).json().id;
});
after(async () => { await studio.close(); await wled.close(); });

// Opens a raw upgrade request; resolves { sock, head (response text), next() }
function openWs(path) {
  return new Promise((resolve, reject) => {
    const sock = net.connect(studio.port, "127.0.0.1");
    let buf = Buffer.alloc(0), waiting = null, closed = false;
    sock.on("error", () => {});
    sock.on("close", () => { closed = true; waiting?.(null); });
    sock.on("data", d => {
      buf = Buffer.concat([buf, d]);
      if (!resolve.done) {
        const i = buf.indexOf("\r\n\r\n");
        if (i < 0) return;
        resolve.done = true;
        const head = buf.subarray(0, i).toString();
        buf = buf.subarray(i + 4);
        return resolve({
          sock, head,
          get closed() { return closed; },
          // waits for at least n bytes of payload
          async read(n, ms = 2000) {
            const t0 = Date.now();
            while (buf.length < n && !closed && Date.now() - t0 < ms) await new Promise(r => { waiting = r; setTimeout(r, 20); });
            const out = buf.subarray(0, n); buf = buf.subarray(n); return out.toString();
          },
          body: () => buf.toString(),
        });
      }
      waiting?.();
    });
    sock.write(`GET ${path} HTTP/1.1\r\nHost: studio\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n`);
    setTimeout(() => reject(new Error("no upgrade response")), 3000);
  });
}

const until = async (cond, ms = 2000) => { const t0 = Date.now(); while (!cond()) { if (Date.now() - t0 > ms) return false; await delay(10); } return true; };

test("upgrade is piped to the controller's /ws, data flows both ways", async () => {
  const ws = await openWs(`/c/${id}/ws`);
  assert.match(ws.head, /^HTTP\/1.1 101/);
  assert.equal(wled.st.lastUpgrade.url, "/ws");
  assert.equal(wled.st.lastUpgrade.headers.host, wled.host);
  assert.equal(wled.st.lastUpgrade.headers["sec-websocket-key"], "dGhlIHNhbXBsZSBub25jZQ==");
  ws.sock.write("hello");
  assert.equal(await ws.read(10), "echo:hello");
  const big = "x".repeat(200000);
  ws.sock.write(big);
  assert.equal((await ws.read(5 + 200000)).length, 200005);
  ws.sock.destroy();
  assert.ok(await until(() => wled.st.wsSockets.size === 0), "controller side closed");
  assert.equal(studio.app.controllers.link(id).wsSockets.size, 0);
});

test("controller closing ends the browser's socket", async () => {
  const ws = await openWs(`/c/${id}/ws`);
  assert.ok(await until(() => wled.st.wsSockets.size === 1));
  for (const s of wled.st.wsSockets) s.destroy();
  assert.ok(await until(() => ws.closed), "browser side closed");
  assert.equal(studio.app.controllers.link(id).wsSockets.size, 0);
});

test("closed after its lifetime", async () => {
  const ws = await openWs(`/c/${id}/ws`);
  const t0 = Date.now();
  assert.ok(await until(() => ws.closed, 4000));
  assert.ok(Date.now() - t0 >= 1200);
  assert.ok(await until(() => wled.st.wsSockets.size === 0));
});

test("controller down → 502 response, no leak", async () => {
  const port = await deadPort();
  const down = (await api(studio.base, "/api/controllers", "POST", { name: "Down", host: "127.0.0.1:" + port })).json().id;
  const ws = await openWs(`/c/${down}/ws`);
  assert.match(ws.head, /^HTTP\/1.1 502/);
  assert.ok(await until(() => ws.closed));
  assert.equal(studio.app.controllers.link(down).wsSockets.size, 0);
  await api(studio.base, `/api/controllers/${down}`, "DELETE");
});

test("unknown controller / wrong path / outlet off are refused", async () => {
  assert.match((await openWs(`/c/c_nope/ws`)).head, /^HTTP\/1.1 404/);
  assert.match((await openWs(`/c/${id}/other`)).head, /^HTTP\/1.1 404/);
  await api(studio.base, `/api/controllers/${id}`, "PATCH", { outlet: { entity_id: "switch.x" } });
  studio.app.controllers.statuses.get(id).outlet = { entity_id: "switch.x", state: "off" };
  const off = await openWs(`/c/${id}/ws`);
  assert.match(off.head, /^HTTP\/1.1 503/);
  assert.match(off.body(), /powered off/);
  await api(studio.base, `/api/controllers/${id}`, "PATCH", { outlet: null });
});

test("many sockets opened and closed leave nothing behind", async () => {
  const list = await Promise.all(Array.from({ length: 20 }, () => openWs(`/c/${id}/ws`)));
  assert.ok(list.every(w => /^HTTP\/1.1 101/.test(w.head)));
  assert.ok(await until(() => wled.st.wsSockets.size === 20));
  list.forEach((w, i) => i % 2 ? w.sock.end() : w.sock.destroy());
  assert.ok(await until(() => wled.st.wsSockets.size === 0));
  assert.equal(studio.app.controllers.link(id).wsSockets.size, 0);
});

test("pipes per controller are capped: extra pages get 503, the controller keeps sockets for HTTP", async () => {
  const s2 = await startApp({ wsOptions: { maxPerController: 3 } });
  try {
    const cid = (await api(s2.base, "/api/controllers", "POST", { name: "Capped", host: wled.host })).json().id;
    const open = () => new Promise((resolve) => {
      const sock = net.connect(s2.port, "127.0.0.1"); let buf = "";
      sock.on("error", () => {});
      sock.on("data", d => { buf += d; if (buf.includes("\r\n\r\n")) resolve({ sock, head: buf }); });
      sock.write(`GET /c/${cid}/ws HTTP/1.1\r\nHost: s\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n`);
    });
    const a = await Promise.all([open(), open(), open()]);
    assert.ok(a.every(w => /^HTTP\/1.1 101/.test(w.head)));
    assert.ok(await until(() => s2.app.controllers.link(cid).wsSockets.size === 3));
    const extra = await open();
    assert.match(extra.head, /^HTTP\/1.1 503/);
    assert.match(extra.head, /"busy":true/);
    a[0].sock.destroy();
    assert.ok(await until(() => s2.app.controllers.link(cid).wsSockets.size === 2));
    const again = await open();
    assert.match(again.head, /^HTTP\/1.1 101/);
    for (const w of [...a, extra, again]) w.sock.destroy();
  } finally { await s2.close(); }
});
