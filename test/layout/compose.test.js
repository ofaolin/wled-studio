import { test, describe } from "node:test";
import assert from "node:assert/strict";
import * as M from "../../www/js/layout/model.js";
import * as C from "../../www/js/layout/compose.js";

const close = (a, b, eps = 1e-6) => assert.ok(Math.abs(a - b) <= eps, `${a} ≈ ${b}`);
const L = (id, o = {}) => M.normalizeLayout({ id, name: id, ...o });

describe("compose: views of several layouts", () => {
  const a = L("l_a", {
    runs: [{ id: "r1", controllerId: "c1", start: 0, count: 3, points: [[0, 0], [100, 0]] }],
    background: { src: "data:image/png;base64,AA", x: -10, y: -10, w: 200, h: 100, opacity: 0.5, style: "wireframe", wire: "data:image/png;base64,BB" },
  });
  const b = L("l_b", { runs: [{ id: "r1", controllerId: "c1", start: 0, count: 4, shape: "matrix", matrix: { x: 0, y: 0, w: 20, h: 20, cols: 2, rows: 2, serpentine: false } }] });

  test("matrix round trip", () => {
    const m = C.itemMatrix({ x: 5, y: 7, scale: 2, rotation: 30 }), inv = C.invertMatrix(m);
    const [x, y] = C.applyMatrix(m, 3, -4), [u, v] = C.applyMatrix(inv, x, y);
    close(u, 3); close(v, -4);
  });

  test("runs and backgrounds follow the item's translate / scale / rotation; ids are prefixed", () => {
    const comp = C.composeView([{ layoutId: "l_a", x: 1000, y: 500, scale: 2, rotation: 90, z: 0 }, { layoutId: "l_b", x: 0, y: 0, scale: 1, z: 1, showBackground: false }], { l_a: a, l_b: b });
    assert.deepEqual(comp.runs.map(r => r.id), ["l_a~r1", "l_b~r1"]);
    // (100, 0) → scale 2 → (200, 0) → rotate 90° → (0, 200) → + (1000, 500)
    const p = comp.runs[0].points[1];
    close(p[0], 1000); close(p[1], 700);
    assert.equal(comp.runs[0].bulbSize, 20);
    assert.equal(comp.backgrounds.length, 1);
    const bg = comp.backgrounds[0];
    // top-left (-10, -10) → (-20, -20) → rotate → (20, -20) → + offset
    close(bg.x, 1020); close(bg.y, 480);
    assert.equal(bg.w, 400); assert.equal(bg.h, 200); assert.equal(bg.rotation, 90);
    assert.equal(bg.style, "wireframe"); assert.equal(bg.wire, "data:image/png;base64,BB");
    // the matrix became explicit bulbs (LED order kept) + an outline
    const mr = comp.runs[1];
    assert.equal(mr.shape, "path"); assert.equal(mr.bulbs.length, 4); assert.equal(mr.outline.length, 4);
    assert.deepEqual(mr.bulbs[0], [5, 5]); assert.deepEqual(mr.bulbs[1], [15, 5]);
    // geometry: one controller used by both layouts lights both
    const g = M.computeGeometry(comp);
    assert.equal(g.n, 7);
    assert.deepEqual(g.controllers, ["c1"]);
    // bounds include the rotated background
    const bb = M.layoutBounds(comp, g);
    close(bb.x, -5); assert.ok(bb.x + bb.w >= 1020 - 1e-6);
    close(bb.y + bb.h, 880);
  });

  test("z decides draw order; missing layouts are skipped", () => {
    const comp = C.composeView([{ layoutId: "l_a", x: 0, y: 0, z: 5 }, { layoutId: "l_b", x: 0, y: 0, z: 1 }, { layoutId: "l_x", x: 0, y: 0, z: 0 }], { l_a: a, l_b: b });
    assert.deepEqual(comp.parts.map(p => p.layoutId), ["l_b", "l_a"]);
  });

  test("defaultItems puts layouts side by side; placeNew goes right of everything", () => {
    const items = C.defaultItems([a, b], 100);
    assert.deepEqual(items.map(i => [i.layoutId, i.z]), [["l_a", 0], ["l_b", 1]]);
    // a's box starts at x -10 (background) → x = 10, so the box starts at 0
    close(items[0].x, 10); close(items[1].x, 200 + 100 + 5);   // b's box starts at -5 (bulbs padded by their size)
    const n = C.placeNew([items[0]], { l_a: a }, b, 50);
    close(n.x, 200 + 50 + 5); assert.equal(n.z, 1);
    const first = C.placeNew([], {}, b);
    assert.equal(first.x, 5); assert.equal(first.z, 0);
  });

  test("localBounds: with or without the background; empty layout → its canvas", () => {
    assert.deepEqual(C.localBounds(a, true), { x: -10, y: -10, w: 200, h: 100 });
    const nb = C.localBounds(a, false);
    close(nb.x, -10); close(nb.w, 120);       // bulbs padded by their size
    assert.deepEqual(C.localBounds(L("l_e"), true), { x: 0, y: 0, w: 1600, h: 900 });
  });
});
