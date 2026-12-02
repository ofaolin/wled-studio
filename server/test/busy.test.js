// A busy controller (503s, dropped connections) is not "offline" (e2e: flaky porch).
import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { Controllers } from "../lib/controllers.js";
import { JsonFile } from "../lib/store.js";
import { tmpDir, silent } from "./helpers.js";
import path from "node:path";

function busyWled() {
  const st = { mode: "ok", seen: 0, busyLeft: 0 };
  const si = JSON.stringify({ state: { on: true, bri: 9, ps: -1, pl: -1 }, info: { name: "B", ver: "x", leds: { count: 3, maxseg: 1 } } });
  const server = http.createServer((req, res) => {
    st.seen++;
    if (st.busyLeft > 0 || st.mode === "busy") {
      st.busyLeft--;
      if (st.drop) return req.socket.destroy();
      res.writeHead(503, { "content-type": "application/json" }); return res.end('{"error":2}');
    }
    res.writeHead(200, { "content-type": "application/json" }); res.end(si);
  });
  return new Promise(r => server.listen(0, "127.0.0.1", () => r({ st, server, host: "127.0.0.1:" + server.address().port })));
}
async function make(host) {
  const store = new JsonFile(path.join(tmpDir(), "c.json"), { controllers: [] }).load();
  store.data.controllers = [{ id: "c_b", name: "B", host, outlet: null, order: 0 }];
  const events = [];
  const c = new Controllers({ store, ha: () => null, emit: (e, d) => events.push([e, d]), log: silent, busyRetryMs: 20 });
  return { c, events };
}

test("one 503 (or a dropped connection) during a poll is retried, not reported offline", async () => {
  const w = await busyWled();
  const { c, events } = await make(w.host);
  try {
    assert.equal((await c.poll("c_b")).online, true);
    w.st.busyLeft = 1;
    assert.equal((await c.poll("c_b")).online, true);
    w.st.busyLeft = 2; w.st.drop = true;
    assert.equal((await c.poll("c_b")).online, true);
    w.st.drop = false;
    assert.ok(!events.some(([e, d]) => e === "status" && d.online === false), "never emitted offline");
  } finally { c.stop(); w.server.close(); }
});

test("a controller that keeps answering 503 stays online (busy) but one that stops answering goes offline", async () => {
  const w = await busyWled();
  const { c } = await make(w.host);
  try {
    await c.poll("c_b");
    w.st.mode = "busy";
    const s = await c.poll("c_b");
    assert.equal(s.online, true, "recently seen + answering 503: busy, not offline");
    w.server.close(); w.server.closeAllConnections?.();
    await new Promise(r => setTimeout(r, 50));
    assert.equal((await c.poll("c_b")).online, false);
  } finally { c.stop(); }
});

test("never seen + only 503s → not online", async () => {
  const w = await busyWled();
  w.st.mode = "busy";
  const { c } = await make(w.host);
  try { assert.equal((await c.poll("c_b")).online, false); } finally { c.stop(); w.server.close(); }
});

test("proxied reads answered 503 are retried while holding the turn; writes are not", async () => {
  const { startApp, request } = await import("./helpers.js");
  const w = await busyWled();
  const s = await startApp({ linkOptions: { busyRetryMs: 10 } });
  try {
    const id = (await request(s.base, "/api/controllers", { method: "POST", body: { name: "B", host: w.host }, headers: { "content-type": "application/json" } })).json().id;
    w.st.busyLeft = 2; w.st.seen = 0;
    const r = await request(s.base, `/c/${id}/presets.json`);
    assert.equal(r.status, 200);
    assert.equal(w.st.seen, 3);
    w.st.busyLeft = 5; w.st.seen = 0;
    assert.equal((await request(s.base, `/c/${id}/json/info`)).status, 503, "gives up after 2 retries");
    assert.equal(w.st.seen, 3);
    w.st.busyLeft = 1; w.st.seen = 0;
    const p = await request(s.base, `/c/${id}/json/state`, { method: "POST", body: "{}", headers: { "content-type": "application/json" } });
    assert.equal(p.status, 503, "a POST is passed through as is");
    assert.equal(w.st.seen, 1);
  } finally { w.server.close(); await s.close(); }
});

test("server-side writes (power, schedules) retry a controller's 503 instead of failing", async () => {
  const w = await busyWled();
  const { c } = await make(w.host);
  c.links.get("c_b").opts.busyRetryMs = 10;
  try {
    w.st.busyLeft = 2; w.st.seen = 0;
    const s = await c.setPower("c_b", false);
    assert.equal(w.st.seen, 3);
    assert.ok(s);
    w.st.busyLeft = 3; w.st.seen = 0;
    await assert.rejects(c.setPower("c_b", true), /HTTP 503/);
  } finally { c.stop(); w.server.close(); }
});
