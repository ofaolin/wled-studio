// Two devices saving one layout at once: If-Match makes the second one a 409
// instead of silently overwriting the first (e2e: multiuser layout test).
import { test } from "node:test";
import assert from "node:assert/strict";
import { startApp, request } from "./helpers.js";

const put = (base, id, body, ifMatch) => request(base, `/api/layouts/${id}`, {
  method: "PUT", body, headers: { "content-type": "application/json", ...(ifMatch ? { "if-match": `"${ifMatch}"` } : {}) },
});

test("PUT /api/layouts/:id with If-Match: only one of two concurrent saves wins", async () => {
  const s = await startApp();
  try {
    const l = (await request(s.base, "/api/layouts", { method: "POST", body: { name: "L" }, headers: { "content-type": "application/json" } })).json();
    const [a, b] = await Promise.all([put(s.base, l.id, { name: "A" }, l.updatedAt), put(s.base, l.id, { name: "B" }, l.updatedAt)]);
    const codes = [a.status, b.status].sort();
    assert.deepEqual(codes, [200, 409]);
    const lost = a.status === 409 ? a : b, won = a.status === 200 ? a : b;
    assert.equal(lost.json().updatedAt, won.json().updatedAt, "409 tells the current version");
    assert.match(lost.json().error, /another device/);
    // with the current version it goes through; without If-Match it always does (old clients)
    assert.equal((await put(s.base, l.id, { name: "C" }, won.json().updatedAt)).status, 200);
    assert.equal((await put(s.base, l.id, { name: "D" })).status, 200);
    assert.equal((await put(s.base, l.id, { name: "E" }, "*")).status, 200);
  } finally { await s.close(); }
});

test("updatedAt changes on every save, even within one millisecond", async () => {
  const s = await startApp();
  try {
    const l = (await request(s.base, "/api/layouts", { method: "POST", body: { name: "L" }, headers: { "content-type": "application/json" } })).json();
    const stamps = new Set([l.updatedAt]);
    const rs = await Promise.all(Array.from({ length: 10 }, (_, i) => put(s.base, l.id, { name: "n" + i })));
    for (const r of rs) stamps.add(r.json().updatedAt);
    assert.equal(stamps.size, 11);
  } finally { await s.close(); }
});
