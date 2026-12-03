// GET /api/controllers/:id/lights: one controller's lights across every layout
// (runs and sections of that controller, LEDs used, next free LED, overlaps).
import { test } from "node:test";
import assert from "node:assert/strict";
import { startApp, api } from "./helpers.js";
import { controllerLights } from "../lib/layouts.js";

test("lights: runs and sections of one controller across layouts", async () => {
  const s = await startApp();
  try {
    const a = (await api(s.base, "/api/controllers", "POST", { name: "A", host: "10.0.0.1" })).json();
    const b = (await api(s.base, "/api/controllers", "POST", { name: "B", host: "10.0.0.2" })).json();
    // nothing drawn yet
    let r = await api(s.base, `/api/controllers/${a.id}/lights`);
    assert.equal(r.status, 200);
    assert.deepEqual(r.json(), { controllerId: a.id, layouts: [], used: [], total: 0, nextFree: 0, overlaps: [] });

    const front = (await api(s.base, "/api/layouts", "POST", {
      name: "Front",
      runs: [
        { id: "r1", name: "Roof", controllerId: a.id, start: 0, count: 100, points: [[0, 0], [100, 0]] },
        { id: "r2", name: "Tree", controllerId: b.id, start: 0, count: 50, points: [[0, 0], [10, 0]] },
      ],
      sections: [
        { id: "s1", name: "Left", color: "#ff0000", controllerId: a.id, ranges: [[0, 50]] },
        { id: "s2", name: "Tree all", controllerId: b.id, ranges: [[0, 50]] },
      ],
    })).json();
    const side = (await api(s.base, "/api/layouts", "POST", {
      name: "Side",
      runs: [
        { id: "r3", name: "Side eave", controllerId: a.id, start: 100, count: 60, reverse: true, points: [[0, 0], [60, 0]] },
        { id: "r4", name: "Corner again", controllerId: a.id, start: 90, count: 20, points: [[0, 0], [20, 0]] },
        { id: "r5", name: "Far", controllerId: a.id, start: 200, count: 10, points: [[0, 0], [20, 0]] },
      ],
      sections: [],
    })).json();
    await api(s.base, "/api/layouts", "POST", { name: "Only B", runs: [{ id: "x", controllerId: b.id, start: 0, count: 5 }] });

    r = (await api(s.base, `/api/controllers/${a.id}/lights`)).json();
    assert.equal(r.controllerId, a.id);
    assert.deepEqual(r.layouts.map(l => l.id), [front.id, side.id], "only layouts with this controller");
    assert.deepEqual(r.layouts[0], {
      id: front.id, name: "Front", updatedAt: front.updatedAt,
      runs: [{ id: "r1", name: "Roof", start: 0, count: 100, reverse: false }],
      sections: [{ id: "s1", name: "Left", color: "#ff0000", ranges: [[0, 50]] }],
    });
    assert.deepEqual(r.layouts[1].runs.map(x => x.id), ["r3", "r4", "r5"]);
    assert.equal(r.layouts[1].runs[0].reverse, true);
    assert.deepEqual(r.used, [[0, 160], [200, 210]]);
    assert.equal(r.total, 170);
    assert.equal(r.nextFree, 210);
    assert.deepEqual(r.overlaps, [
      { a: 90, b: 100, runs: [{ layoutId: front.id, runId: "r1" }, { layoutId: side.id, runId: "r4" }] },
      { a: 100, b: 110, runs: [{ layoutId: side.id, runId: "r3" }, { layoutId: side.id, runId: "r4" }] },
    ]);

    // unknown controller → 404; wrong method → 405
    assert.equal((await api(s.base, "/api/controllers/c_nope/lights")).status, 404);
    assert.equal((await api(s.base, `/api/controllers/${a.id}/lights`, "POST", {})).status, 405);
  } finally { await s.close(); }
});

test("controllerLights: defaults and messy input", () => {
  const r = controllerLights([
    { id: "l1", name: "L", runs: [{ controllerId: "c" }, { controllerId: "c", shape: "matrix", start: 10 }, null], sections: [{ controllerId: "c", ranges: [[5, 2], [0, 3], "x", [1, 4]] }] },
  ], "c");
  assert.deepEqual(r.layouts[0].runs, [
    { id: "", name: "Run 1", start: 0, count: 50, reverse: false },
    { id: "", name: "Run 2", start: 10, count: 256, reverse: false },
  ]);
  assert.deepEqual(r.layouts[0].sections[0].ranges, [[0, 4]]);
  assert.deepEqual(r.used, [[0, 266]]);
  assert.equal(r.nextFree, 266);
});

test("GET /api/layouts?detail=1: runs and sections numbering, no drawing", async () => {
  const s = await startApp();
  try {
    await api(s.base, "/api/layouts", "POST", { name: "F", runs: [{ id: "r1", name: "Roof", controllerId: "c_a", start: 5, count: 10, points: [[0, 0], [1, 1]] }], sections: [{ id: "s1", controllerId: "c_a", ranges: [[5, 9]] }] });
    const plain = (await api(s.base, "/api/layouts")).json().layouts[0];
    assert.equal(plain.runs, undefined);
    const d = (await api(s.base, "/api/layouts?detail=1")).json().layouts[0];
    assert.deepEqual(d.runs, [{ id: "r1", name: "Roof", controllerId: "c_a", start: 5, count: 10, reverse: false }]);
    assert.deepEqual(d.sections, [{ id: "s1", name: "Section 1", color: "#6aa8ff", controllerId: "c_a", ranges: [[5, 9]] }]);
    assert.deepEqual(d.controllers, ["c_a"]);
  } finally { await s.close(); }
});
