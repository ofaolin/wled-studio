// Custom effects library: validation, CRUD, If-Match conflicts, SSE, persistence.
import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { startApp, request, api } from "./helpers.js";
import { validateEffect } from "../lib/effects.js";

const json = { "content-type": "application/json" };
const sample = (o = {}) => ({ name: "Grow", motion: "center", colors: ["#ff0000", "off"], block: 4, gap: 1, step: 1, time: 0.3, pause: 1,
  frames: [{ cells: [0, 0, -1, 1], hold: 0.3 }, { cells: [1, 1, 1, 1], hold: 1.3 }], ...o });

test("validateEffect: defaults, normalization, errors", () => {
  const v = validateEffect({ name: "  x  " });
  assert.equal(v.name, "x");
  assert.equal(v.motion, "center");
  assert.deepEqual(v.frames, []);
  assert.deepEqual(v.installs, {});
  const w = validateEffect(sample({ time: 0.333, installs: { c_roof: { pl: 7, frames: [8, 9] } } }));
  assert.equal(w.time, 0.3);
  assert.equal(w.installs.c_roof.pl, 7);
  assert.ok(w.installs.c_roof.at);
  const bad = [
    null, [], {}, { name: "" }, sample({ motion: "spin" }), sample({ colors: [] }), sample({ colors: ["red"] }),
    sample({ block: 0 }), sample({ block: 65 }), sample({ time: 0 }), sample({ frames: {} }),
    sample({ frames: [{ cells: [5], hold: 1 }] }), sample({ frames: [{ cells: [0], hold: 0 }] }),
    sample({ frames: Array.from({ length: 65 }, () => ({ cells: [0], hold: 1 })) }),
    sample({ installs: { c_roof: { pl: 0, frames: [] } } }), sample({ installs: { "bad id": { pl: 1, frames: [] } } }),
  ];
  for (const b of bad) assert.throws(() => validateEffect(b), e => e.status === 400, JSON.stringify(b)?.slice(0, 80));
});

test("effects API: create, list, get, put with If-Match, delete, persist", async () => {
  let s = await startApp();
  const dataDir = s.dataDir;
  try {
    assert.deepEqual((await api(s.base, "/api/effects")).json(), { effects: [] });
    const r = await api(s.base, "/api/effects", "POST", sample());
    assert.equal(r.status, 201);
    const e = r.json();
    assert.match(e.id, /^e_[0-9a-f]{6}$/);
    assert.equal(e.frames.length, 2);
    assert.deepEqual((await api(s.base, "/api/effects/" + e.id)).json(), e);
    assert.equal((await api(s.base, "/api/effects")).json().effects.length, 1);
    assert.equal((await api(s.base, "/api/effects", "POST", { name: "" })).status, 400);
    assert.equal((await api(s.base, "/api/effects/e_nope")).status, 404);

    // PUT with the right version → new version; stale version → 409 with the current one
    const put = (body, ifMatch) => request(s.base, "/api/effects/" + e.id, { method: "PUT", body, headers: { ...json, ...(ifMatch ? { "if-match": `"${ifMatch}"` } : {}) } });
    const r2 = await put(sample({ name: "Grow 2" }), e.updatedAt);
    assert.equal(r2.status, 200);
    const e2 = r2.json();
    assert.equal(e2.name, "Grow 2");
    assert.notEqual(e2.updatedAt, e.updatedAt);
    const r3 = await put(sample({ name: "Stale" }), e.updatedAt);
    assert.equal(r3.status, 409);
    assert.equal(r3.json().updatedAt, e2.updatedAt);
    assert.equal((await put(sample({ name: "No header" }))).status, 200);

    await s.close();
    s = await startApp({ dataDir });
    assert.equal((await api(s.base, "/api/effects/" + e.id)).json().name, "No header");
    assert.equal((await api(s.base, "/api/effects/" + e.id, "DELETE")).status, 200);
    assert.equal((await api(s.base, "/api/effects/" + e.id)).status, 404);
    assert.equal((await api(s.base, "/api/effects/" + e.id, "DELETE")).status, 404);
  } finally { await s.close(); }
});

test("effects API: SSE event on change", async () => {
  const s = await startApp();
  try {
    const got = [];
    const req = http.get(s.base + "/api/events", res => {
      res.setEncoding("utf8");
      res.on("data", d => { for (const m of d.matchAll(/event: effects\ndata: (.*)\n/g)) got.push(JSON.parse(m[1])); });
    });
    await new Promise(r => setTimeout(r, 150));
    const e = (await api(s.base, "/api/effects", "POST", sample())).json();
    await api(s.base, "/api/effects/" + e.id, "DELETE");
    for (let i = 0; i < 40 && got.length < 2; i++) await new Promise(r => setTimeout(r, 25));
    req.destroy();
    assert.deepEqual(got, [{ id: e.id }, { id: e.id, deleted: true }]);
  } finally { await s.close(); }
});
