// Views (the dashboard's Layout view): validation, If-Match conflicts,
// SSE, and deleting a layout takes it out of every view.
import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { startApp, request, api } from "./helpers.js";
import { validateView } from "../lib/views.js";

const json = { "content-type": "application/json" };
const put = (base, id, body, headers = {}) => request(base, `/api/views/${id}`, { method: "PUT", body, headers: { ...json, ...headers } });
const mkLayout = async (base, name) => (await api(base, "/api/layouts", "POST", { name })).json();

test("validateView: defaults, normalization, errors", () => {
  const v = validateView({ items: [{ layoutId: "l_a", x: 10, y: -5 }, { layoutId: "l_b", x: 0, y: 0, scale: 2, rotation: -90, z: -1, showBackground: false }] });
  assert.equal(v.name, "Layout view");
  assert.deepEqual(v.items[0], { layoutId: "l_a", x: 10, y: -5, scale: 1, rotation: 0, z: 1, showBackground: true });
  assert.deepEqual(v.items[1], { layoutId: "l_b", x: 0, y: 0, scale: 2, rotation: 270, z: 0, showBackground: false });
  assert.equal(v.canvas, undefined);
  assert.deepEqual(validateView({ items: [], canvas: { w: 100, h: 50 } }).canvas, { w: 100, h: 50 });
  const bad = [
    null, [], { items: {} }, { items: [1] }, { items: [{ layoutId: "../x", x: 0, y: 0 }] },
    { items: [{ layoutId: "l_a", x: "1", y: 0 }] }, { items: [{ layoutId: "l_a", x: 0, y: NaN }] },
    { items: [{ layoutId: "l_a", x: 0, y: 0, scale: 0 }] }, { items: [{ layoutId: "l_a", x: 0, y: 0, scale: -1 }] },
    { items: [{ layoutId: "l_a", x: 0, y: 0, rotation: "9" }] }, { items: [{ layoutId: "l_a", x: 0, y: 0, showBackground: "yes" }] },
    { items: [{ layoutId: "l_a", x: 0, y: 0 }, { layoutId: "l_a", x: 1, y: 1 }] },
    { items: Array.from({ length: 201 }, (_, i) => ({ layoutId: "l" + i, x: 0, y: 0 })) },
    { canvas: { w: 0, h: 5 } },
  ];
  for (const b of bad) assert.throws(() => validateView(b), e => e.status === 400, JSON.stringify(b)?.slice(0, 80));
  // unknown layouts are dropped (deleted while someone was editing)
  assert.deepEqual(validateView({ items: [{ layoutId: "l_a", x: 0, y: 0 }, { layoutId: "l_gone", x: 0, y: 0 }] }, { layoutExists: id => id !== "l_gone" }).items.map(i => i.layoutId), ["l_a"]);
});

test("GET/PUT /api/views: create, read back, persist across restart", async () => {
  let s = await startApp();
  const dataDir = s.dataDir;
  try {
    assert.deepEqual((await api(s.base, "/api/views")).json(), { views: [] });
    assert.equal((await api(s.base, "/api/views/main")).status, 404);
    const a = await mkLayout(s.base, "A"), b = await mkLayout(s.base, "B");
    const body = { name: "Layout view", items: [{ layoutId: a.id, x: 0, y: 0, scale: 1, z: 0 }, { layoutId: b.id, x: 1700, y: 40, scale: 0.5, rotation: 15, z: 1, showBackground: false }] };
    const r = await put(s.base, "main", body, { "if-none-match": "*" });
    assert.equal(r.status, 200);
    const v = r.json();
    assert.equal(v.id, "main");
    assert.ok(v.updatedAt);
    assert.deepEqual(v.items[1], { layoutId: b.id, x: 1700, y: 40, scale: 0.5, rotation: 15, z: 1, showBackground: false });
    assert.deepEqual((await api(s.base, "/api/views/main")).json(), v);
    assert.deepEqual((await api(s.base, "/api/views")).json().views, [v]);
    // bad bodies
    assert.equal((await put(s.base, "main", { items: [{ layoutId: a.id, x: 0, y: 0, scale: 0 }] })).status, 400);
    assert.equal((await put(s.base, "bad id!", body)).status, 400);
    assert.equal((await request(s.base, "/api/views", { method: "POST", body: {}, headers: json })).status, 405);
    await s.close();
    s = await startApp({ dataDir });
    assert.deepEqual((await api(s.base, "/api/views/main")).json(), v);
    assert.ok(fs.existsSync(path.join(dataDir, "views.json")));
  } finally { await s.close(); }
});

test("PUT /api/views/:id with If-Match: only one of two concurrent saves wins; If-None-Match creates once", async () => {
  const s = await startApp();
  try {
    const a = await mkLayout(s.base, "A");
    const item = x => ({ items: [{ layoutId: a.id, x, y: 0 }] });
    const [c1, c2] = await Promise.all([put(s.base, "main", item(1), { "if-none-match": "*" }), put(s.base, "main", item(2), { "if-none-match": "*" })]);
    assert.deepEqual([c1.status, c2.status].sort(), [200, 409]);
    const base = (c1.status === 200 ? c1 : c2).json();
    const [p1, p2] = await Promise.all([put(s.base, "main", item(3), { "if-match": `"${base.updatedAt}"` }), put(s.base, "main", item(4), { "if-match": `"${base.updatedAt}"` })]);
    assert.deepEqual([p1.status, p2.status].sort(), [200, 409]);
    const lost = p1.status === 409 ? p1 : p2, won = p1.status === 200 ? p1 : p2;
    assert.equal(lost.json().updatedAt, won.json().updatedAt, "409 tells the current version");
    assert.match(lost.json().error, /another device/);
    assert.notEqual(won.json().updatedAt, base.updatedAt);
    // stale If-Match on a view that doesn't exist → 409; without headers: last write wins
    assert.equal((await put(s.base, "other", item(0), { "if-match": '"2020-01-01T00:00:00.000Z"' })).status, 409);
    assert.equal((await put(s.base, "main", item(9))).status, 200);
  } finally { await s.close(); }
});

test("deleting a layout removes it from every view (new version + SSE)", async () => {
  const s = await startApp();
  const events = [];
  const req = http.get(s.base + "/api/events", res => {
    let buf = "";
    res.on("data", c => {
      buf += c;
      let i;
      while ((i = buf.indexOf("\n\n")) >= 0) {
        const block = buf.slice(0, i); buf = buf.slice(i + 2);
        const ev = /^event: (.*)$/m.exec(block)?.[1], data = /^data: (.*)$/m.exec(block)?.[1];
        if (ev) events.push({ ev, data: data && JSON.parse(data) });
      }
    });
  });
  try {
    const a = await mkLayout(s.base, "A"), b = await mkLayout(s.base, "B");
    const v1 = (await put(s.base, "main", { items: [{ layoutId: a.id, x: 0, y: 0, z: 1 }, { layoutId: b.id, x: 5, y: 5, z: 0 }] })).json();
    const v2 = (await put(s.base, "second", { items: [{ layoutId: b.id, x: 0, y: 0 }] })).json();
    assert.equal((await api(s.base, `/api/layouts/${b.id}`, "DELETE")).status, 200);
    const main = (await api(s.base, "/api/views/main")).json();
    assert.deepEqual(main.items.map(i => [i.layoutId, i.z]), [[a.id, 0]]);
    assert.notEqual(main.updatedAt, v1.updatedAt);
    const second = (await api(s.base, "/api/views/second")).json();
    assert.deepEqual(second.items, []);
    assert.notEqual(second.updatedAt, v2.updatedAt);
    // deleting a layout no view uses doesn't touch the views
    assert.equal((await api(s.base, `/api/layouts/${a.id}`, "DELETE")).status, 200);
    const c = await mkLayout(s.base, "C");
    const before = (await api(s.base, "/api/views/second")).json().updatedAt;
    assert.equal((await api(s.base, `/api/layouts/${c.id}`, "DELETE")).status, 200);
    assert.equal((await api(s.base, "/api/views/second")).json().updatedAt, before);
    // saving with a layout that no longer exists drops it
    assert.deepEqual((await put(s.base, "main", { items: [{ layoutId: c.id, x: 0, y: 0 }] })).json().items, []);
    await new Promise(r => setTimeout(r, 100));
    const viewEvents = events.filter(e => e.ev === "views").map(e => e.data.id);
    assert.ok(viewEvents.filter(id => id === "main").length >= 3, JSON.stringify(viewEvents));
    assert.ok(viewEvents.includes("second"));
    // DELETE a view
    assert.equal((await api(s.base, "/api/views/second", "DELETE")).status, 200);
    assert.equal((await api(s.base, "/api/views/second")).status, 404);
  } finally { req.destroy(); await s.close(); }
});
