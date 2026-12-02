import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { edgeMap, wireframe, traceRoofline, chainSegments, snapSegment } from "../../www/js/layout/vision.js";
import { makeHouse, STYLES } from "./synth.js";
import { evaluate } from "./metrics.js";
import { encodePNG, decodePNG } from "./png.js";
import { listPhotos, loadPhoto } from "./photos.js";

const blank = (w, h, rgba = [0, 0, 0, 0]) => {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < w * h; i++) data.set(rgba, i * 4);
  return { width: w, height: h, data };
};
const house = makeHouse("front-gable", { seed: 3 });

describe("API shapes", () => {
  test("edgeMap", () => {
    const r = edgeMap(house.img);
    assert.equal(r.width, house.img.width); assert.equal(r.height, house.img.height);
    assert.ok(r.edges instanceof Uint8Array && r.edges.length === r.width * r.height);
    assert.ok(r.mag instanceof Float32Array && r.mag.length === r.width * r.height);
    const on = r.edges.reduce((a, v) => a + v, 0);
    assert.ok(on > 1000 && on < r.edges.length * 0.15, `edge count ${on}`);
    assert.ok(r.edges.every(v => v === 0 || v === 1));
  });
  test("wireframe: same size, transparent background, line colour", () => {
    const r = wireframe(house.img, { color: [10, 20, 30] });
    assert.equal(r.width, house.img.width); assert.equal(r.height, house.img.height);
    assert.ok(r.data instanceof Uint8ClampedArray && r.data.length === house.img.data.length);
    let opaque = 0, transparent = 0;
    for (let i = 3; i < r.data.length; i += 4) { if (r.data[i] === 0) transparent++; else opaque++; }
    assert.ok(transparent > opaque * 3, "mostly transparent");
    assert.ok(opaque > 1000, "has lines");
    // strongest pixel uses the requested hue (lifted toward white at most ~18%)
    let best = 0;
    for (let i = 3; i < r.data.length; i += 4) if (r.data[i] > r.data[best + 3]) best = i - 3;
    assert.ok(r.data[best] < 60 && r.data[best + 2] < 80);
  });
  test("wireframe: glow off draws fewer pixels; alpha scales", () => {
    const g = wireframe(house.img, { glow: true }), n = wireframe(house.img, { glow: false }), a = wireframe(house.img, { glow: false, alpha: 0.3 });
    const count = d => { let c = 0; for (let i = 3; i < d.length; i += 4) if (d[i]) c++; return c; };
    assert.ok(count(g.data) > count(n.data));
    const max = d => { let m = 0; for (let i = 3; i < d.length; i += 4) m = Math.max(m, d[i]); return m; };
    assert.ok(max(a.data) <= 0.3 * 255 + 6);
  });
  test("traceRoofline", () => {
    const r = traceRoofline(house.img);
    assert.ok(Array.isArray(r.segments) && Array.isArray(r.skyline));
    assert.ok(r.segments.length > 0);
    const ids = new Set();
    for (const s of r.segments) {
      assert.match(s.id, /^s\d+$/); ids.add(s.id);
      assert.equal(s.a.length, 2); assert.equal(s.b.length, 2);
      assert.ok([...s.a, ...s.b].every(Number.isFinite));
      assert.ok(s.score >= 0 && s.score <= 1);
      assert.ok(s.kind === "roof" || s.kind === "edge");
      assert.equal(typeof s.selected, "boolean");
      if (s.selected) assert.equal(s.kind, "roof");
    }
    assert.equal(ids.size, r.segments.length);
    for (const p of r.skyline) { assert.equal(p.length, 2); assert.ok(p[0] >= 0 && p[0] < house.img.width && p[1] >= 0 && p[1] <= house.img.height); }
  });
  test("detail changes the amount of output", () => {
    const lo = edgeMap(house.img, { detail: 0 }).edges.reduce((a, v) => a + v, 0);
    const hi = edgeMap(house.img, { detail: 1 }).edges.reduce((a, v) => a + v, 0);
    assert.ok(hi > lo * 1.3, `${lo} → ${hi}`);
  });
});

describe("determinism", () => {
  test("same input → identical output", () => {
    assert.deepEqual(traceRoofline(house.img), traceRoofline(house.img));
    assert.deepEqual(wireframe(house.img).data, wireframe(house.img).data);
  });
  test("input is not mutated", () => {
    const copy = Uint8ClampedArray.from(house.img.data);
    wireframe(house.img); traceRoofline(house.img); edgeMap(house.img);
    assert.deepEqual(house.img.data, copy);
  });
});

describe("edge cases", () => {
  test("empty / tiny images", () => {
    for (const [w, h] of [[0, 0], [1, 1], [2, 5], [3, 3], [8, 8]]) {
      const img = blank(w, h, [200, 100, 50, 255]);
      const e = edgeMap(img), f = wireframe(img), t = traceRoofline(img);
      assert.equal(e.edges.length, w * h); assert.equal(f.data.length, w * h * 4);
      assert.deepEqual(t.segments, []);
    }
  });
  test("uniform and transparent images → nothing found", () => {
    for (const img of [blank(300, 200, [128, 128, 128, 255]), blank(300, 200)]) {
      assert.equal(edgeMap(img).edges.reduce((a, v) => a + v, 0), 0);
      assert.ok(wireframe(img).data.every(v => v === 0));
      assert.deepEqual(traceRoofline(img).segments, []);
    }
  });
  test("sky only / noise only → no selected rooflines, no crash", () => {
    const sky = blank(400, 300, [120, 170, 230, 255]);
    for (let y = 0; y < 300; y++) for (let x = 0; x < 400; x++) sky.data[(y * 400 + x) * 4 + 2] = 200 + y / 10;
    assert.equal(traceRoofline(sky).segments.filter(s => s.selected).length, 0);
    let seed = 1;
    const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    const noise = blank(400, 300);
    for (let i = 0; i < noise.data.length; i++) noise.data[i] = i % 4 === 3 ? 255 : rnd() * 255;
    const r = traceRoofline(noise);
    assert.ok(r.segments.filter(s => s.selected).length <= 1);
  });
  test("bad input throws a TypeError", () => {
    assert.throws(() => edgeMap(null), TypeError);
    assert.throws(() => wireframe({ width: 10, height: 10, data: new Uint8ClampedArray(4) }), TypeError);
  });
  test("box: restricts the search, clamps at image edges, ignores bad boxes", () => {
    const { img, roof } = makeHouse("side-gable", { seed: 2 });
    const xs = roof.flatMap(l => [l[0], l[2]]), ys = roof.flatMap(l => [l[1], l[3]]);
    const box = { x: Math.min(...xs) - 40, y: Math.min(...ys) - 40, w: Math.max(...xs) - Math.min(...xs) + 80, h: Math.max(...ys) - Math.min(...ys) + 80 };
    const r = traceRoofline(img, { box });
    assert.ok(r.segments.length > 0);
    for (const s of r.segments) for (const [x, y] of [s.a, s.b]) assert.ok(x >= box.x - 1 && x <= box.x + box.w + 1 && y >= box.y - 1 && y <= box.y + box.h + 1);
    // no segment hugging the box border
    for (const s of r.segments) {
      const onEdge = v => Math.abs(v - box.y) < 3 || Math.abs(v - box.y - box.h) < 3;
      assert.ok(!(onEdge(s.a[1]) && onEdge(s.b[1]) && Math.abs(s.a[1] - s.b[1]) < 3), "box border reported as a segment");
    }
    assert.ok(evaluate(r.segments, roof).recall >= 0.8);
    // boxes hanging off the image / negative sizes / degenerate
    for (const b of [{ x: -100, y: -50, w: 400, h: 300 }, { x: img.width - 50, y: img.height - 50, w: 500, h: 500 }, { x: 600, y: 400, w: -300, h: -200 }, { x: 10, y: 10, w: 0, h: 50 }, { x: NaN, y: 0, w: 10, h: 10 }])
      assert.doesNotThrow(() => traceRoofline(img, { box: b }));
    assert.deepEqual(traceRoofline(img, { box: { x: 10, y: 10, w: 5, h: 5 } }).segments, []);
  });
  test("huge image is processed (trace downsamples internally) and coordinates map back", () => {
    const { img } = makeHouse("hip", { seed: 4, w: 2400, h: 1800 });
    const t0 = performance.now();
    const r = traceRoofline(img);
    assert.ok(performance.now() - t0 < 5000);
    const sel = r.segments.filter(s => s.selected);
    assert.ok(sel.length >= 2);
    assert.ok(sel.some(s => Math.max(s.a[0], s.b[0]) > 1200), "coordinates are in full-size px");
  });
});

describe("synthetic accuracy", () => {
  const seeds = [1, 2, 3, 4, 5];
  let tr = 0, tp = 0, n = 0;
  for (const style of STYLES) {
    test(style, () => {
      let r = 0, p = 0;
      for (const seed of seeds) {
        const { img, roof } = makeHouse(style, { seed });
        const e = evaluate(traceRoofline(img).segments, roof, { distTol: 6, angTol: 5 });
        r += e.recall; p += e.precision;
        tr += e.recall; tp += e.precision; n++;
      }
      assert.ok(r / seeds.length >= 0.6, `${style} recall ${(r / seeds.length).toFixed(2)}`);
      assert.ok(p / seeds.length >= 0.5, `${style} precision ${(p / seeds.length).toFixed(2)}`);
    });
  }
  test("window, door and garage-door tops are not selected by default", () => {
    let bad = 0, tot = 0;
    for (const style of STYLES) for (const seed of seeds) {
      const { img, openings } = makeHouse(style, { seed });
      for (const s of traceRoofline(img).segments) {
        if (!s.selected || Math.abs(s.a[1] - s.b[1]) > 6) continue;
        tot++;
        const y = (s.a[1] + s.b[1]) / 2, x0 = Math.min(s.a[0], s.b[0]), x1 = Math.max(s.a[0], s.b[0]);
        if (openings.some(o => Math.abs(o[1] - y) < 6 && Math.min(o[2], x1) - Math.max(o[0], x0) > 0.5 * (o[2] - o[0]))) bad++;
      }
    }
    assert.ok(bad <= Math.max(2, tot * 0.04), `${bad} of ${tot} selected horizontals are opening tops`);
  });
  test("overall recall ≥ 80%, precision ≥ 70%", () => {
    assert.ok(tr / n >= 0.8, `recall ${(tr / n).toFixed(3)}`);
    assert.ok(tp / n >= 0.7, `precision ${(tp / n).toFixed(3)}`);
  });
});

describe("chainSegments", () => {
  const near = (p, q, eps = 1e-6) => Math.hypot(p[0] - q[0], p[1] - q[1]) <= eps;
  test("gable: two rakes snap to their intersection, ordered left→right", () => {
    // rakes stop 4 px short of the true apex (100, 0)
    const segs = [{ a: [196, 96], b: [104, 4] }, { a: [0, 100], b: [96, 4] }];
    const out = chainSegments(segs, { joinDist: 12 });
    assert.equal(out.length, 1);
    assert.equal(out[0].length, 3);
    assert.ok(near(out[0][0], [0, 100]) && near(out[0][2], [196, 96]));
    assert.ok(near(out[0][1], [100, 0], 1e-6), JSON.stringify(out[0][1]));
  });
  test("eave + rakes chain into one polyline; far segment stays separate", () => {
    const segs = [{ a: [10, 100], b: [100, 10] }, { a: [190, 100], b: [100, 10] }, { a: [190, 102], b: [300, 101] }, { a: [500, 50], b: [600, 50] }];
    const out = chainSegments(segs, { joinDist: 8 });
    assert.equal(out.length, 2);
    const long = out.find(c => c.length === 4), lone = out.find(c => c.length === 2);
    assert.ok(long && lone);
    assert.ok(long[0][0] < long[3][0]);
    assert.ok(near(lone[0], [500, 50]) && near(lone[1], [600, 50]));
  });
  test("parallel/collinear join uses the midpoint; far intersections are clamped", () => {
    const out = chainSegments([{ a: [0, 0], b: [50, 0] }, { a: [54, 0], b: [100, 0] }], { joinDist: 10 });
    assert.equal(out.length, 1); assert.equal(out[0].length, 3);
    assert.ok(near(out[0][1], [52, 0]));
    // nearly parallel lines meeting far away → midpoint, not a distant spike
    const o2 = chainSegments([{ a: [0, 0], b: [100, 0] }, { a: [104, 1], b: [200, 3] }], { joinDist: 10 });
    assert.ok(Math.abs(o2[0][1][0] - 102) < 1e-6 && Math.abs(o2[0][1][1] - 0.5) < 1e-6);
  });
  test("closed loop repeats its first point; garbage is ignored", () => {
    const sq = [{ a: [0, 0], b: [10, 0] }, { a: [10, 0], b: [10, 10] }, { a: [10, 10], b: [0, 10] }, { a: [0, 10], b: [0, 0] }];
    const out = chainSegments(sq, { joinDist: 2 });
    assert.equal(out.length, 1); assert.equal(out[0].length, 5);
    assert.ok(near(out[0][0], out[0][4]));
    assert.deepEqual(chainSegments([]), []);
    assert.deepEqual(chainSegments(null), []);
    assert.deepEqual(chainSegments([{ a: [1, 1], b: [1, 1] }, { a: [NaN, 0], b: [1, 2] }, {}]), []);
  });
  test("works on traced output", () => {
    const { img } = makeHouse("hip", { seed: 1 });
    const sel = traceRoofline(img).segments.filter(s => s.selected);
    const out = chainSegments(sel, { joinDist: 14 });
    assert.ok(out.length >= 1 && out.length <= sel.length);
    assert.ok(out.some(c => c.length >= 3), "hip roof chains into a polyline");
    for (const c of out) assert.ok(c[0][0] <= c[c.length - 1][0]);
  });
  test("chains are listed left→right", () => {
    const out = chainSegments([{ a: [500, 0], b: [600, 0] }, { a: [300, 5], b: [200, 5] }, { a: [0, 9], b: [100, 9] }]);
    assert.deepEqual(out.map(c => c[0][0]), [0, 200, 500]);
  });
});

describe("snapSegment", () => {
  const angOf = l => Math.atan2(l[3] - l[1], l[2] - l[0]) * 180 / Math.PI;
  const angDiff = (a, b) => { const d = Math.abs(a - b) % 180; return Math.min(d, 180 - d); };
  const perp = (p, l) => { const dx = l[2] - l[0], dy = l[3] - l[1]; return Math.abs((p[0] - l[0]) * dy - (p[1] - l[1]) * dx) / Math.hypot(dx, dy); };
  const close = (r, g) => r.snapped && angDiff(r.angle, angOf(g)) <= 2 && perp(r.a, g) <= 3 && perp(r.b, g) <= 3;
  let seed = 11;
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647 - 0.5;
  const stroke = (g, j, t0 = 0.15, t1 = 0.85) => [
    [g[0] + (g[2] - g[0]) * t0 + rnd() * 2 * j, g[1] + (g[3] - g[1]) * t0 + rnd() * 2 * j],
    [g[0] + (g[2] - g[0]) * t1 + rnd() * 2 * j, g[1] + (g[3] - g[1]) * t1 + rnd() * 2 * j]];
  test("noisy strokes near roof edges snap within 3 px / 2°", () => {
    let ok = 0, n = 0;
    const bad = [];
    for (const style of ["front-gable", "side-gable", "hip", "garage"]) for (const sd of [1, 2, 3]) {
      const { img, roof } = makeHouse(style, { seed: sd });
      for (const g of roof) {
        if (Math.hypot(g[2] - g[0], g[3] - g[1]) < 80) continue;
        const [a, b] = stroke(g, 6);
        const r = snapSegment(img, a, b);
        n++; if (close(r, g)) ok++; else bad.push(`${style}/${sd}`);
      }
    }
    assert.ok(ok / n >= 0.85, `${ok}/${n} snapped (misses: ${bad.join(", ")})`);
  });
  test("a roof edge half hidden by foliage still snaps", () => {
    const { img, roof } = makeHouse("side-gable", { seed: 1 });
    const g = roof[0]; // ridge, sky above
    const w = img.width, d = img.data;
    let s2 = 3;
    const r2 = () => (s2 = (s2 * 48271) % 2147483647) / 2147483647;
    // leafy blobs over 45% of the ridge's length, ±30 px around it
    const xa = g[0] + (g[2] - g[0]) * 0.3, xb = g[0] + (g[2] - g[0]) * 0.75;
    for (let k = 0; k < 900; k++) {
      const cx = xa + r2() * (xb - xa), cy = g[1] + (r2() - 0.5) * 60, rr = 3 + r2() * 8, v = r2();
      for (let y = Math.floor(cy - rr); y <= cy + rr; y++) for (let x = Math.floor(cx - rr); x <= cx + rr; x++) {
        if ((x - cx) ** 2 + (y - cy) ** 2 > rr * rr) continue;
        const i = (y * w + x) * 4; d[i] = 30 + v * 40; d[i + 1] = 70 + v * 70; d[i + 2] = 25 + v * 25;
      }
    }
    const [a, b] = stroke(g, 5, 0.1, 0.9);
    const r = snapSegment(img, a, b);
    assert.ok(close(r, g), JSON.stringify({ r, g }));
  });
  test("extends to the edge's real ends and trims overshoot", () => {
    const { img, roof } = makeHouse("hip", { seed: 2 });
    const eave = roof[1];
    const r = snapSegment(img, ...stroke(eave, 3, 0.3, 0.7));
    assert.ok(close(r, eave));
    const L = Math.hypot(eave[2] - eave[0], eave[3] - eave[1]);
    assert.ok(r.length > 0.85 * L && r.length < 1.15 * L, `length ${r.length} vs ${L}`);
    // overshooting both ends by 20% → trimmed back near the corners
    const o = snapSegment(img, ...stroke(eave, 3, -0.2, 1.2));
    assert.ok(o.length < 1.15 * L, `overshoot length ${o.length} vs ${L}`);
  });
  test("no edge → the stroke as drawn", () => {
    const img = blank(400, 300, [140, 150, 160, 255]);
    const r = snapSegment(img, [20, 30], [300, 200]);
    assert.equal(r.snapped, false);
    assert.deepEqual([r.a, r.b], [[20, 30], [300, 200]]);
    // an edge far outside the band is ignored too
    const { img: h2, roof } = makeHouse("side-gable", { seed: 1 });
    const g = roof[0], off = 120;
    const r2 = snapSegment(h2, [g[0] + 40, g[1] - off], [g[2] - 40, g[1] - off], { band: 20 });
    assert.ok(!r2.snapped || Math.abs(r2.a[1] - (g[1] - off)) <= 20);
  });
  test("bad input", () => {
    assert.throws(() => snapSegment(house.img, [1, 2], [NaN, 3]), TypeError);
    assert.throws(() => snapSegment(null, [1, 2], [3, 4]), TypeError);
    const r = snapSegment(house.img, [10, 10], [11, 11]);
    assert.equal(r.snapped, false);
  });
});

describe("png helper", () => {
  test("round trip", () => {
    const img = makeHouse("dormer", { seed: 1, w: 64, h: 48 }).img;
    assert.deepEqual(decodePNG(encodePNG(img)), img);
  });
});

describe("real photos", () => {
  const photos = listPhotos();
  test("fixtures present", () => assert.ok(photos.length >= 5));
  for (const f of photos) {
    test(f, t => {
      const img = loadPhoto(f);
      if (!img) return t.skip("sips not available");
      const wf = wireframe(img), tr = traceRoofline(img);
      assert.equal(wf.width, img.width);
      let lit = 0;
      for (let i = 3; i < wf.data.length; i += 4) if (wf.data[i] > 100) lit++;
      assert.ok(lit > 500 && lit < img.width * img.height * 0.2, `line pixels ${lit}`);
      assert.ok(tr.segments.length > 0);
      assert.ok(encodePNG(wf).length < 400 * 1024, "wireframe PNG small");
    });
  }
});
