import { test } from "node:test";
import assert from "node:assert/strict";
import { nextFreeAcross, controllerTotals, overlapsWith, splitRange, runSpans } from "../../www/js/layout/model.js";

const LS = [
  { id: "l1", name: "Front", runs: [{ id: "a", name: "Roof", controllerId: "c1", start: 0, count: 100 }, { id: "b", name: "Tree", controllerId: "c2", start: 0, count: 50 }] },
  { id: "l2", name: "Side", runs: [{ id: "c", name: "Eave", controllerId: "c1", start: 100, count: 60 }, { id: "d", name: "Corner", controllerId: "c1", start: 90, count: 20 }, { id: "e", name: "Empty", controllerId: "c1", start: 500, count: 0 }] },
];

test("nextFreeAcross counts every layout", () => {
  assert.equal(nextFreeAcross(LS, "c1"), 160);
  assert.equal(nextFreeAcross(LS, "c1", { exclude: "c" }), 110);
  assert.equal(nextFreeAcross(LS, "c2"), 50);
  assert.equal(nextFreeAcross(LS, "nope"), 0);
  assert.equal(runSpans(LS, "c1").length, 3, "runs without LEDs don't count");
});

test("controllerTotals adds up across layouts", () => {
  const t = controllerTotals(LS);
  assert.deepEqual(t.c1, { leds: 160, first: 0, last: 159, nextFree: 160, runs: 3, layouts: 2, used: [[0, 160]] });
  assert.equal(t.c2.layouts, 1);
});

test("overlapsWith finds shared LEDs in other layouts", () => {
  const o = overlapsWith(LS, LS[1].runs[1]);
  assert.deepEqual(o.map(x => [x.runId, x.a, x.b, x.layoutName]), [["a", 90, 100, "Front"], ["c", 100, 110, "Side"]]);
  assert.deepEqual(overlapsWith(LS, LS[0].runs[1]), []);
});

test("splitRange", () => {
  assert.deepEqual(splitRange(0, 10, 3), [[0, 4], [4, 7], [7, 10]]);
  assert.deepEqual(splitRange(5, 7, 5), [[5, 6], [6, 7]]);
  assert.deepEqual(splitRange(0, 10, 1), [[0, 10]]);
});
