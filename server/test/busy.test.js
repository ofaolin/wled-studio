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
