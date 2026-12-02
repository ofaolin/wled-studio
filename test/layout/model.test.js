import { test, describe } from "node:test";
import assert from "node:assert/strict";
import * as M from "../../www/js/layout/model.js";

const close = (a, b, eps = 1e-6) => assert.ok(Math.abs(a - b) <= eps, `${a} ≈ ${b}`);
const pos = (p, k) => [p[k * 2], p[k * 2 + 1]];
const run = o => M.normalizeRun({ controllerId: "c1", ...o });

describe("normalizeLayout", () => {
  test("garbage in → valid empty layout", () => {
    for (const raw of [null, undefined, 5, "x", [], { runs: "no" }]) {
      const l = M.normalizeLayout(raw);
      assert.deepEqual(l.runs, []);
      assert.deepEqual(l.sections, []);
      assert.equal(l.canvas.w, 1600);
      assert.equal(l.background, null);
      assert.deepEqual(M.validateLayout(l), []);
    }
  });
  test("fills defaults, clamps and drops bad points", () => {
    const l = M.normalizeLayout({ id: "L1", name: "", runs: [{ count: -5, points: [[0, 0], ["a", 1], { x: 3, y: 4 }, [5]], bulbSize: 0 }] });
    const r = l.runs[0];
    assert.equal(l.name, "Layout");
    assert.equal(r.count, 0);
    assert.deepEqual(r.points, [[0, 0], [3, 4]]);
    assert.equal(r.bulbSize, 1);
    assert.equal(r.shape, "path");
    assert.equal(r.matrix, null);
    assert.ok(r.id.startsWith("r_"));
  });
  test("huge counts are capped", () => {
    assert.equal(run({ count: 1e9 }).count, M.MAX_LEDS_PER_RUN);
  });
  test("numeric strings are accepted", () => {
    const r = run({ count: "12", start: "3" });
    assert.equal(r.count, 12);
    assert.equal(r.start, 3);
  });
  test("skip is deduped, sorted and bounded to count", () => {
    assert.deepEqual(run({ count: 5, skip: [4, 1, 1, 9, -1, "2"] }).skip, [1, 2, 4]);
  });
  test("duplicate ids are made unique", () => {
    const l = M.normalizeLayout({ runs: [{ id: "a" }, { id: "a" }], sections: [{ id: "a" }] });
    const ids = [...l.runs, ...l.sections].map(x => x.id);
    assert.equal(new Set(ids).size, 3);
  });
  test("matrix defaults", () => {
    const r = run({ shape: "matrix", matrix: { cols: 0, rows: 9999, origin: "zz" } });
    assert.equal(r.matrix.cols, 1);
    assert.equal(r.matrix.rows, 512);
    assert.equal(r.matrix.origin, "tl");
    assert.equal(r.matrix.serpentine, true);
  });
  test("sections: ranges normalized + merged, color validated", () => {
    const s = M.normalizeSection({ ranges: [[10, 5], [5, 7], [20, 20], ["x", 1]], color: "red" }, 1);
    assert.deepEqual(s.ranges, [[5, 10]]);
    assert.equal(s.color, M.SECTION_COLORS[1]);
  });
  test("background keeps locked default true", () => {
    const l = M.normalizeLayout({ background: { src: "data:x", opacity: 4 } });
    assert.equal(l.background.opacity, 1);
    assert.equal(l.background.locked, true);
    assert.equal(M.normalizeLayout({ background: { src: "" } }).background, null);
  });
  test("normalize is idempotent", () => {
    const l = M.normalizeLayout({ runs: [{ points: [[1, 2], [3, 4]], count: 3, skip: [1] }], sections: [{ ranges: [[0, 2]] }] });
    assert.deepEqual(M.normalizeLayout(JSON.parse(JSON.stringify(l))), l);
  });
});

describe("validateLayout", () => {
  test("warns about overlap, missing controller, empty shapes", () => {
    const l = M.normalizeLayout({
      runs: [
        { id: "a", name: "A", controllerId: "c1", start: 0, count: 10, points: [[0, 0], [10, 0]] },
        { id: "b", name: "B", controllerId: "c1", start: 5, count: 10, points: [[0, 0], [10, 0]] },
        { id: "c", name: "C", controllerId: "", count: 3 },
        { id: "d", name: "D", controllerId: "gone", count: 3, points: [[0, 0]] },
      ],
      sections: [{ name: "S", ranges: [] }],
    });
    const msgs = M.validateLayout(l, { controllers: [{ id: "c1" }] }).map(x => x.msg).join("|");
    assert.match(msgs, /A and B share/);
    assert.match(msgs, /C: no controller/);
    assert.match(msgs, /C: no shape/);
    assert.match(msgs, /D: controller no longer exists/);
    assert.match(msgs, /S: empty/);
  });
  test("adjacent runs don't overlap", () => {
    const l = M.normalizeLayout({ runs: [{ controllerId: "c", start: 0, count: 10 }, { controllerId: "c", start: 10, count: 5 }, { controllerId: "d", start: 0, count: 5 }] });
    assert.equal(M.overlappingRuns(l).length, 0);
  });
  test("rejects non-layouts", () => {
    assert.equal(M.validateLayout(null)[0].level, "error");
    assert.equal(M.validateLayout({ runs: 1, sections: [] })[0].level, "error");
  });
});

describe("path sampling", () => {
  test("pathLength open and closed", () => {
    const sq = [[0, 0], [10, 0], [10, 10], [0, 10]];
    assert.equal(M.pathLength(sq, false), 30);
    assert.equal(M.pathLength(sq, true), 40);
    assert.equal(M.pathLength([[0, 0], [3, 4]], true), 5); // 2 points can't close
  });
  test("even spacing includes both ends on open paths", () => {
    const p = M.samplePath([[0, 0], [100, 0]], false, 5);
    assert.deepEqual([...p], [0, 0, 25, 0, 50, 0, 75, 0, 100, 0]);
  });
  test("spacing by arc length across corners", () => {
    const p = M.samplePath([[0, 0], [10, 0], [10, 10]], false, 3);
    assert.deepEqual(pos(p, 1), [10, 0]);
    assert.deepEqual(pos(p, 2), [10, 10]);
    const q = M.samplePath([[0, 0], [10, 0], [10, 30]], false, 5); // L = 40, step 10
    assert.deepEqual(pos(q, 1), [10, 0]);
    assert.deepEqual(pos(q, 2), [10, 10]);
  });
  test("closed path: n points, no duplicate at the seam", () => {
    const p = M.samplePath([[0, 0], [10, 0], [10, 10], [0, 10]], true, 4);
    assert.deepEqual([...p], [0, 0, 10, 0, 10, 10, 0, 10]);
    const q = M.samplePath([[0, 0], [10, 0], [10, 10], [0, 10]], true, 8);
    assert.deepEqual(pos(q, 7), [0, 5]); // last segment back to the start
  });
  test("count 1 sits in the middle of an open path", () => {
    assert.deepEqual([...M.samplePath([[0, 0], [10, 0]], false, 1)], [5, 0]);
  });
  test("count 0 → empty", () => {
    assert.equal(M.samplePath([[0, 0], [10, 0]], false, 0).length, 0);
  });
  test("zero-length path stacks all bulbs on the point", () => {
    const p = M.samplePath([[5, 5], [5, 5]], false, 3);
    assert.deepEqual([...p], [5, 5, 5, 5, 5, 5]);
    assert.deepEqual([...M.samplePath([[7, 8]], true, 2)], [7, 8, 7, 8]);
  });
  test("no points → NaN positions (nothing drawn)", () => {
    const p = M.samplePath([], false, 2);
    assert.ok(p.every(Number.isNaN));
    const l = M.normalizeLayout({ runs: [{ controllerId: "c", count: 4 }] });
    assert.equal(M.computeGeometry(l).n, 0);
  });
  test("repeated vertices (zero-length segments) are harmless", () => {
    const p = M.samplePath([[0, 0], [0, 0], [10, 0], [10, 0], [20, 0]], false, 3);
    assert.deepEqual([...p], [0, 0, 10, 0, 20, 0]);
  });
  test("huge count stays on the path and is monotonic", () => {
    const p = M.samplePath([[0, 0], [1000, 0]], false, 20000);
    assert.equal(p.length, 40000);
    let prev = -1;
    for (let i = 0; i < 20000; i++) { assert.ok(p[i * 2] >= prev); prev = p[i * 2]; }
    close(p[39998], 1000);
  });
});

describe("runPositions", () => {
  test("reverse puts LED 0 at the path's end", () => {
    const p = M.runPositions(run({ count: 3, points: [[0, 0], [20, 0]], reverse: true }));
    assert.deepEqual([...p], [20, 0, 10, 0, 0, 0]);
  });
  test("skip hides LEDs but keeps the others in place", () => {
    const p = M.runPositions(run({ count: 3, points: [[0, 0], [20, 0]], skip: [1] }));
    assert.deepEqual(pos(p, 0), [0, 0]);
    assert.ok(Number.isNaN(p[2]));
    assert.deepEqual(pos(p, 2), [20, 0]);
    const all = M.runPositions(run({ count: 3, points: [[0, 0], [20, 0]], skip: [1] }), { includeSkipped: true });
    assert.deepEqual(pos(all, 1), [10, 0]);
  });
  test("skip uses LED order even when reversed", () => {
    const p = M.runPositions(run({ count: 3, points: [[0, 0], [20, 0]], skip: [0], reverse: true }));
    assert.ok(Number.isNaN(p[0]));
    assert.deepEqual(pos(p, 2), [0, 0]);
  });
  test("explicit bulbs override spacing; missing ones are NaN", () => {
    const p = M.runPositions(run({ count: 3, points: [[0, 0], [100, 0]], bulbs: [[1, 1], [2, 2]] }));
    assert.deepEqual(pos(p, 0), [1, 1]);
    assert.deepEqual(pos(p, 1), [2, 2]);
    assert.ok(Number.isNaN(p[4]));
  });
  test("results are cached per run object", () => {
    const r = run({ count: 3, points: [[0, 0], [1, 0]] });
    assert.equal(M.runPositions(r), M.runPositions(r));
  });
});

describe("matrix", () => {
  const m = o => run({ shape: "matrix", count: 6, matrix: { x: 0, y: 0, w: 30, h: 20, cols: 3, rows: 2, ...o } });
  const cells = r => { const p = M.runPositions(r), out = []; for (let k = 0; k < r.count; k++) out.push([(p[k * 2] - 5) / 10, (p[k * 2 + 1] - 5) / 10]); return out; };
  test("row-major, serpentine, top-left", () => {
    assert.deepEqual(cells(m({})), [[0, 0], [1, 0], [2, 0], [2, 1], [1, 1], [0, 1]]);
  });
  test("progressive (not serpentine)", () => {
    assert.deepEqual(cells(m({ serpentine: false })), [[0, 0], [1, 0], [2, 0], [0, 1], [1, 1], [2, 1]]);
  });
  test("origin tr / bl / br", () => {
    assert.deepEqual(cells(m({ origin: "tr" }))[0], [2, 0]);
    assert.deepEqual(cells(m({ origin: "bl" }))[0], [0, 1]);
    assert.deepEqual(cells(m({ origin: "br" })), [[2, 1], [1, 1], [0, 1], [0, 0], [1, 0], [2, 0]]);
  });
  test("vertical serpentine", () => {
    assert.deepEqual(cells(m({ vertical: true })), [[0, 0], [0, 1], [1, 1], [1, 0], [2, 0], [2, 1]]);
  });
  test("more LEDs than cells → extras hidden; fewer → partial fill", () => {
    const r = run({ shape: "matrix", count: 8, matrix: { x: 0, y: 0, w: 30, h: 20, cols: 3, rows: 2 } });
    assert.equal(M.computeGeometry(M.normalizeLayout({ runs: [r] })).n, 6);
    const r2 = run({ shape: "matrix", count: 2, matrix: { x: 0, y: 0, w: 30, h: 20, cols: 3, rows: 2 } });
    assert.equal(M.computeGeometry(M.normalizeLayout({ runs: [r2] })).n, 2);
  });
  test("reverse on a matrix", () => {
    assert.deepEqual(cells(m({}).reverse ? m({}) : run({ ...m({}), reverse: true })), [[0, 1], [1, 1], [2, 1], [2, 0], [1, 0], [0, 0]]);
  });
  test("matrixCell out of range", () => {
    assert.equal(M.matrixCell({ cols: 2, rows: 2 }, 4), null);
    assert.equal(M.matrixCell({ cols: 2, rows: 2 }, -1), null);
  });
});

describe("geometry + mapping", () => {
  const l = M.normalizeLayout({
    runs: [
      { id: "a", controllerId: "c1", start: 0, count: 3, points: [[0, 0], [20, 0]] },
      { id: "b", controllerId: "c2", start: 10, count: 2, points: [[0, 50], [10, 50]], bulbSize: 6 },
      { id: "c", controllerId: "c1", start: 3, count: 2, points: [[100, 0], [110, 0]], skip: [1] },
    ],
  });
  const g = M.computeGeometry(l);
  test("flattened bulbs across controllers", () => {
    assert.equal(g.n, 3 + 2 + 1);
    assert.deepEqual(g.controllers, ["c1", "c2"]);
    assert.deepEqual(g.ledCount, { c1: 5, c2: 12 });
    assert.deepEqual([...g.led], [0, 1, 2, 10, 11, 3]);
    assert.equal(g.size[3], 6);
  });
  test("(controllerId, led) → positions", () => {
    assert.deepEqual(M.ledPositions(l, "c2", 11, g), [[10, 50]]);
    assert.deepEqual(M.ledPositions(l, "c1", 4, g), []); // skipped
    assert.deepEqual(M.ledPositions(l, "c9", 0, g), []);
    assert.equal(M.runForLed(l, "c1", 4).run.id, "c");
    assert.equal(M.runForLed(l, "c1", 4).rel, 1);
    assert.equal(M.runForLed(l, "c1", 99), null);
  });
  test("same LED drawn twice (mirrored runs) returns both", () => {
    const l2 = M.normalizeLayout({ runs: [{ controllerId: "c", count: 1, points: [[0, 0]] }, { controllerId: "c", count: 1, points: [[9, 9]] }] });
    assert.equal(M.ledPositions(l2, "c", 0).length, 2);
  });
  test("frameOffset handles downsampled live frames", () => {
    assert.equal(M.frameOffset(300, 100, 5), 15);       // full frame
    assert.equal(M.frameOffset(300, 100, 100), -1);     // beyond
    assert.equal(M.frameOffset(300, 1000, 999), 297);   // 100 of 1000 → scaled
    assert.equal(M.frameOffset(300, 1000, 10), 3);
    assert.equal(M.frameOffset(0, 10, 0), -1);
    assert.equal(M.frameOffset(30, 0, 3), 9);           // unknown led count
  });
  test("bounds", () => {
    const b = M.layoutBounds(l, g);
    assert.ok(b.x <= 0 && b.y <= 0 && b.x + b.w >= 110 && b.y + b.h >= 50);
    assert.equal(M.layoutBounds(M.normalizeLayout({})).empty, true);
  });
});

describe("hit testing", () => {
  const l = M.normalizeLayout({
    runs: [
      { id: "a", controllerId: "c1", count: 3, points: [[0, 0], [100, 0]] },
      { id: "m", controllerId: "c1", start: 3, shape: "matrix", count: 4, matrix: { x: 200, y: 200, w: 20, h: 20, cols: 2, rows: 2 } },
    ],
  });
  const g = M.computeGeometry(l);
  test("hitBulb nearest within distance", () => {
    assert.equal(M.hitBulb(g, 49, 2, 5), 1);
    assert.equal(M.hitBulb(g, 49, 30, 5), -1);
  });
  test("hitRun by path, matrix box", () => {
    assert.equal(M.hitRun(l, g, 30, 3, 5), 0);
    assert.equal(M.hitRun(l, g, 210, 210, 5), 1);
    assert.equal(M.hitRun(l, g, 500, 500, 5), -1);
  });
  test("vertices and edges", () => {
    assert.equal(M.hitVertex([[0, 0], [10, 0]], 9, 1, 3), 1);
    assert.equal(M.hitVertex([[0, 0], [10, 0]], 5, 5, 3), -1);
    const e = M.nearestEdge([[0, 0], [10, 0], [10, 10]], true, 4, 6);
    assert.equal(e.index, 2); // closing edge (10,10)→(0,0)
    assert.equal(M.nearestEdge([[0, 0]], false, 0, 0), null);
  });
  test("lasso and rect selection", () => {
    assert.deepEqual(M.bulbsInPolygon(g, [[-10, -10], [60, -10], [60, 10], [-10, 10]]), [0, 1]);
    assert.deepEqual(M.bulbsInPolygon(g, [[0, 0], [1, 1]]), []);
    assert.deepEqual(M.bulbsInRect(g, 190, 190, 230, 230).length, 4);
  });
});

describe("ranges + sections", () => {
  test("ledsToRanges / rangesToLeds round trip", () => {
    assert.deepEqual(M.ledsToRanges([5, 1, 2, 3, 7, 6, 2]), [[1, 4], [5, 8]]);
    assert.deepEqual(M.rangesToLeds([[1, 4], [5, 6]]), [1, 2, 3, 5]);
    assert.deepEqual(M.ledsToRanges([]), []);
  });
  test("parse / format ranges (inclusive for humans)", () => {
    assert.deepEqual(M.parseRanges("0-49, 60 70..72;80–81"), [[0, 50], [60, 61], [70, 73], [80, 82]]);
    assert.deepEqual(M.parseRanges("10-5"), [[5, 11]]);
    assert.deepEqual(M.parseRanges(""), []);
    assert.throws(() => M.parseRanges("a-b"));
    assert.equal(M.formatRanges([[0, 50], [60, 61]]), "0-49, 60");
  });
  test("merge overlapping and adjacent ranges", () => {
    assert.deepEqual(M.mergeRanges([[5, 10], [0, 5], [8, 12], [20, 21]]), [[0, 12], [20, 21]]);
    assert.equal(M.rangesCount([[0, 12], [20, 21]]), 13);
  });
  test("selected bulbs → one range set per controller", () => {
    const l = M.normalizeLayout({ runs: [
      { controllerId: "c1", start: 0, count: 4, points: [[0, 0], [30, 0]] },
      { controllerId: "c2", start: 0, count: 2, points: [[0, 9], [9, 9]] },
    ] });
    const g = M.computeGeometry(l);
    const r = M.bulbsToRanges(g, [0, 1, 3, 4]);
    assert.deepEqual(r, [{ controllerId: "c1", ranges: [[0, 2], [3, 4]] }, { controllerId: "c2", ranges: [[0, 1]] }]);
    const s = M.normalizeSection({ controllerId: "c1", ranges: [[1, 3]] });
    assert.deepEqual(M.sectionBulbs(g, s), [1, 2]);
    assert.deepEqual(M.sectionBulbs(g, { controllerId: "zz", ranges: [[0, 9]] }), []);
  });
  test("sections → WLED segments", () => {
    const l = M.normalizeLayout({ sections: [
      { name: "Right", controllerId: "c1", ranges: [[100, 150]] },
      { name: "Left", controllerId: "c1", ranges: [[0, 50], [60, 70]] },
      { name: "Other", controllerId: "c2", ranges: [[0, 10]] },
    ] });
    const { seg, warnings, segments } = M.sectionsToSegments(l, "c1", { existing: 5 });
    assert.deepEqual(warnings, []);
    assert.deepEqual(segments.map(s => [s.id, s.start, s.stop, s.name]), [[0, 0, 50, "Left 1"], [1, 60, 70, "Left 2"], [2, 100, 150, "Right"]]);
    assert.deepEqual(seg[0], { id: 0, start: 0, stop: 50, n: "Left 1", on: true, sel: true });
    assert.deepEqual(seg.slice(3), [{ id: 3, stop: 0 }, { id: 4, stop: 0 }]);
  });
  test("segments: trimmed to LED count, max segments, overlaps warned", () => {
    const l = M.normalizeLayout({ sections: [
      { name: "A", controllerId: "c", ranges: [[0, 10]] },
      { name: "B", controllerId: "c", ranges: [[5, 20]] },
      { name: "C", controllerId: "c", ranges: [[30, 40]] },
      { name: "D", controllerId: "c", ranges: [[50, 60]] },
    ] });
    const r = M.sectionsToSegments(l, "c", { ledCount: 35, maxseg: 2 });
    assert.equal(r.segments.length, 2);
    assert.ok(r.warnings.some(w => /overlaps/.test(w)));
    assert.ok(r.warnings.some(w => /starts after/.test(w)));
    assert.ok(r.warnings.some(w => /supports 2 segments/.test(w)));
  });
  test("no sections for controller → only deletions", () => {
    const r = M.sectionsToSegments(M.normalizeLayout({}), "c", { existing: 2 });
    assert.deepEqual(r.seg, [{ id: 0, stop: 0 }, { id: 1, stop: 0 }]);
  });
});

describe("immutable updates", () => {
  const base = M.normalizeLayout({ runs: [{ id: "a", controllerId: "c", count: 3, points: [[0, 0], [10, 0]] }, { id: "b", controllerId: "c", start: 3, count: 2, points: [[0, 0]] }] });
  test("updateRun replaces only that run", () => {
    const l = M.updateRun(base, "a", { count: 5 });
    assert.notEqual(l, base);
    assert.equal(l.runs[0].count, 5);
    assert.equal(base.runs[0].count, 3);
    assert.equal(l.runs[1], base.runs[1]);
    assert.equal(M.updateRun(base, "nope", { count: 1 }), base);
    assert.equal(M.updateRun(base, "a", r => ({ count: r.count + 1 })).runs[0].count, 4);
  });
  test("add / remove / reorder / duplicate", () => {
    const { layout, run: r } = M.addRun(base, { controllerId: "c", points: [[1, 1]] });
    assert.equal(layout.runs.length, 3);
    assert.equal(M.removeRun(layout, r.id).runs.length, 2);
    assert.deepEqual(M.moveRunOrder(base, "b", -1).runs.map(x => x.id), ["b", "a"]);
    assert.equal(M.moveRunOrder(base, "a", -1), base);
    const d = M.duplicateRun(base, "a", 5, 5);
    assert.equal(d.run.start, 5);
    assert.deepEqual(d.run.points[0], [5, 5]);
  });
  test("vertex edits", () => {
    const r = base.runs[0];
    assert.deepEqual(M.insertPoint(r, 0, [5, 5]).points, [[0, 0], [5, 5], [10, 0]]);
    assert.deepEqual(M.setPoint(r, 1, [9, 9]).points, [[0, 0], [9, 9]]);
    const tri = run({ points: [[0, 0], [1, 0], [1, 1]], closed: true });
    assert.deepEqual(M.deletePoint(tri, 0), { points: [[1, 0], [1, 1]], closed: false });
    assert.deepEqual(r.points, [[0, 0], [10, 0]]); // untouched
  });
  test("translate path, matrix, bulbs", () => {
    const m = M.translateRun(run({ shape: "matrix", matrix: { x: 1, y: 2 } }), 10, 10);
    assert.equal(m.matrix.x, 11);
    const b = M.translateRun(run({ bulbs: [[0, 0]], count: 1 }), 1, 2);
    assert.deepEqual(b.bulbs, [[1, 2]]);
  });
  test("sections add/update/remove", () => {
    const { layout, section } = M.addSection(base, { name: "S", controllerId: "c", ranges: [[0, 2]] });
    const l2 = M.updateSection(layout, section.id, { name: "T" });
    assert.equal(l2.sections[0].name, "T");
    assert.equal(layout.sections[0].name, "S");
    assert.equal(M.removeSection(l2, section.id).sections.length, 0);
  });
  test("nextFreeIndex", () => {
    assert.equal(M.nextFreeIndex(base, "c"), 5);
    assert.equal(M.nextFreeIndex(base, "other"), 0);
  });
  test("runToExplicitBulbs keeps positions (reverse too)", () => {
    const r = run({ count: 3, points: [[0, 0], [20, 0]], reverse: true });
    const p = M.runToExplicitBulbs(r);
    const r2 = run({ ...r, ...p });
    assert.deepEqual([...M.runPositions(r2)], [...M.runPositions(r)]);
  });
});

describe("shape helpers", () => {
  test("rect, ellipse, polygon, arch, spiral", () => {
    assert.deepEqual(M.rectPoints(10, 10, 0, 0), [[0, 0], [10, 0], [10, 10], [0, 10]]);
    const e = M.ellipsePoints(0, 0, 10, 10, 4);
    close(e[0][1], -10);
    assert.equal(M.polygonPoints(0, 0, 10, 2).length, 3);
    const a = M.archPoints(0, 0, 100, 200);
    assert.deepEqual(a[0], [0, 200]);
    assert.deepEqual(a[a.length - 1], [100, 200]);
    assert.ok(a.every(p => p[1] >= -1e-9 && p[1] <= 200));
    const s = M.spiralConePoints(100, 500, 100, 80, 3, 10);
    assert.equal(s.length, 31);
    close(s[30][1], 100);
  });
  test("simplify keeps corners and drops noise", () => {
    const pts = [];
    for (let i = 0; i <= 100; i++) pts.push([i, i % 2 ? 0.3 : 0]);
    for (let i = 1; i <= 100; i++) pts.push([100, i]);
    const s = M.simplify(pts, 1);
    assert.deepEqual(s, [[0, 0], [100, 0], [100, 100]]);
    assert.deepEqual(M.simplify([[0, 0]]), [[0, 0]]);
  });
  test("snapAngle + snapGrid", () => {
    const p = M.snapAngle([0, 0], [10, 1]);
    close(p[1], 0); close(p[0], Math.hypot(10, 1));
    const q = M.snapAngle([0, 0], [10, 9], 45);
    close(q[0], q[1]);
    assert.deepEqual(M.snapGrid([14, 26], 10), [10, 30]);
    assert.deepEqual(M.snapGrid([14, 26], 0), [14, 26]);
  });
  test("suggestCount", () => {
    assert.equal(M.suggestCount([[0, 0], [120, 0]], false, 12), 11);
    assert.equal(M.suggestCount([[0, 0]], false), 1);
  });
});

describe("History", () => {
  test("undo/redo and branch truncation", () => {
    const h = new M.History(1);
    h.push(2); h.push(3);
    assert.equal(h.undo(), 2);
    assert.equal(h.undo(), 1);
    assert.equal(h.undo(), 1);
    assert.equal(h.redo(), 2);
    h.push(9);
    assert.equal(h.canRedo, false);
    assert.equal(h.undo(), 2);
  });
  test("coalesces same key within 1.5 s", () => {
    const h = new M.History("a");
    h.push("ab", "name", 1000); h.push("abc", "name", 1500); h.push("abcd", "name", 5000);
    assert.equal(h.stack.length, 3);
    assert.equal(h.undo(), "abc");
  });
  test("limit", () => {
    const h = new M.History(0, 5);
    for (let i = 1; i <= 10; i++) h.push(i);
    assert.equal(h.stack.length, 5);
    assert.equal(h.current, 10);
  });
});

describe("misc", () => {
  test("layoutControllers + stats", () => {
    const l = M.normalizeLayout({ runs: [{ controllerId: "b", count: 4 }, { controllerId: "a", count: 2, start: 10 }], sections: [{ controllerId: "z" }] });
    assert.deepEqual(M.layoutControllers(l), ["b", "a", "z"]);
    assert.deepEqual(M.layoutStats(l), { runs: 2, leds: 6, sections: 1, perController: { b: 4, a: 12 } });
  });
  test("geometry of 3000 bulbs is fast", () => {
    const runs = [];
    for (let i = 0; i < 30; i++) runs.push({ controllerId: `c${i % 3}`, start: (i / 3 | 0) * 100, count: 100, points: [[0, i * 10], [500, i * 10], [800, i * 10 + 200]] });
    const l = M.normalizeLayout({ runs });
    const t = performance.now();
    const g = M.computeGeometry(l);
    assert.equal(g.n, 3000);
    assert.ok(performance.now() - t < 100);
  });
});

describe("background: photo & wireframe", () => {
  const PNG = "data:image/png;base64,iVBORw0KGgo=";
  test("old layouts default to the photo style", () => {
    const b = M.normalizeLayout({ background: { src: "data:image/jpeg;base64,xx", x: 1, y: 2, w: 3, h: 4 } }).background;
    assert.deepEqual({ style: b.style, wire: b.wire, detail: b.detail, lineColor: b.lineColor }, { style: "photo", wire: null, detail: 0.5, lineColor: "accent" });
  });
  test("wireframe fields are kept and cleaned", () => {
    const b = M.normalizeLayout({ background: { src: "data:image/jpeg;base64,xx", style: "wireframe", wire: PNG, detail: 0.8, lineColor: "warm" } }).background;
    assert.deepEqual({ style: b.style, wire: b.wire, detail: b.detail, lineColor: b.lineColor }, { style: "wireframe", wire: PNG, detail: 0.8, lineColor: "warm" });
    const bad = M.normalizeLayout({ background: { src: "data:x", style: "sketch", wire: "javascript:1", detail: 7, lineColor: "pink" } }).background;
    assert.deepEqual({ style: bad.style, wire: bad.wire, detail: bad.detail, lineColor: bad.lineColor }, { style: "photo", wire: null, detail: 1, lineColor: "accent" });
  });
  test("normalize stays idempotent with a wireframe", () => {
    const l = M.normalizeLayout({ background: { src: "data:x", style: "wireframe", wire: PNG, detail: 0.3, lineColor: "white" } });
    assert.deepEqual(M.normalizeLayout(JSON.parse(JSON.stringify(l))), l);
  });
  test("image pixels ↔ layout coordinates through the background rect", () => {
    const bg = { x: 100, y: 50, w: 800, h: 400 };
    assert.deepEqual(M.imageToLayout(bg, 1200, 600, [600, 300]), [500, 250]);
    assert.deepEqual(M.imageToLayout(bg, 1200, 600, [0, 0]), [100, 50]);
    assert.deepEqual(M.layoutToImage(bg, 1200, 600, [900, 450]), [1200, 600]);
  });
});

describe("distributeLeds", () => {
  test("proportional to length, exact total", () => {
    assert.deepEqual(M.distributeLeds([100, 300], 100), [25, 75]);
    const c = M.distributeLeds([10, 20, 30], 7);
    assert.equal(c.reduce((a, b) => a + b, 0), 7);
    assert.ok(c[2] >= c[1] && c[1] >= c[0]);
  });
  test("every path gets the minimum when the total allows it", () => {
    assert.deepEqual(M.distributeLeds([1, 1000], 50, 2).map(v => v >= 2), [true, true]);
    assert.equal(M.distributeLeds([1, 1000], 50, 2).reduce((a, b) => a + b, 0), 50);
    assert.deepEqual(M.distributeLeds([5, 5, 5], 2, 2).reduce((a, b) => a + b, 0), 2);
    assert.deepEqual(M.distributeLeds([], 10), []);
  });
});
