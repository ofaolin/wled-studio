// node --test engine/test
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { createEngine, loadEngineModule } from "../../www/engine/wled-engine.js";

const VERSION = Object.fromEntries(fs.readFileSync(new URL("../src/wled-version.env", import.meta.url), "utf8")
  .split("\n").filter(l => /^\w+=/.test(l)).map(l => l.split("=")));
const VENDOR = new URL(`../.vendor/WLED-${VERSION.WLED_TAG}/wled00/`, import.meta.url);
const hasVendor = fs.existsSync(VENDOR);

const RED = [255, 0, 0], BLUE = [0, 0, 255], GREEN = [0, 255, 0];
const px = (f, i) => [f[i * 3], f[i * 3 + 1], f[i * 3 + 2]];
async function eng(n = 60, state = {}) {
  const e = await createEngine({ ledCount: n, seed: 1 });
  e.setState({ on: true, bri: 255, transition: 0, ...state });
  return e;
}
function run(e, ms, t0 = 0, step = 23) { let f; for (let t = t0; t <= t0 + ms; t += step) f = e.render(t); return f; }
// WLED color_fade(c, amount, video=true) for one channel set (colors.cpp)
function fadeVideo([r, g, b], a) {
  if (a === 255) return [r, g, b];
  if (!(r | g | b) || !a) return [0, 0, 0];
  const maxc = (Math.max(r, g, b) >> 2) + 1;
  return [r, g, b].map(v => (((v * a + 127) >> 8) & 255) | (v > maxc ? 1 : 0));
}

test("metadata comes from the pinned WLED release", async () => {
  const e = await createEngine({ ledCount: 10 });
  assert.equal(e.version, VERSION.WLED_VERSION_STRING);
  assert.equal(e.meta.vid, +VERSION.WLED_VID);
  assert.equal(e.meta.commit, VERSION.WLED_COMMIT);
  assert.equal(e.effects.length, 220);              // MODE_COUNT in FX.h
  assert.equal(e.fxdata.length, e.effects.length);
  assert.equal(e.palettes.length, 72);              // FIXED_PALETTE_COUNT
  assert.equal(e.meta.fxcount, 220);
  assert.equal(e.meta.palcount, 72);
  assert.equal(e.effects.filter(n => n === "RSVD").length, 4);
  for (const [i, n] of [[0, "Solid"], [1, "Blink"], [2, "Breathe"], [9, "Rainbow"], [28, "Chase"], [53, "Image"], [66, "Fire 2012"], [101, "Pacifica"], [183, "Black Hole"], [219, "Slow Transition"]])
    assert.equal(e.effects[i], n);
  assert.equal(e.palettes[0], "Default");
  assert.equal(e.palettes[71], "Traffic Light");
  assert.match(e.fxdata[1], /^!,Duty cycle;!,!;!/);
  const palx = e.palx(0);
  assert.equal(palx.m, 9);
  assert.deepEqual(palx.p[2], ["c1"]);
  assert.equal(palx.p[0].length, 16);
});

test("effect names / fxdata / palettes are identical to the upstream sources", { skip: !hasVendor && "no engine/.vendor checkout" }, async () => {
  const e = await createEngine({ ledCount: 10 });
  const fx = fs.readFileSync(new URL("FX.cpp", VENDOR), "utf8");
  const data = {};
  for (const m of fx.matchAll(/static const char (_data_\w+)\[\] PROGMEM = "((?:[^"\\]|\\.)*)";/g)) data[m[1]] = JSON.parse('"' + m[2] + '"');
  const reg = [...fx.matchAll(/^\s*addEffect\((FX_MODE_\w+),\s*&\w+,\s*(_data_\w+)\);/gm)];
  const ids = Object.fromEntries([...fs.readFileSync(new URL("FX.h", VENDOR), "utf8").matchAll(/#define (FX_MODE_\w+)\s+(\d+)/g)].map(m => [m[1], +m[2]]));
  let checked = 0;
  for (const [, id, d] of reg) {
    const s = data[d], i = ids[id];
    if (s === undefined || i === undefined || e.effects[i] === "RSVD") continue;   // PS replacements disabled by WLED_PS_DONT_REPLACE_FX
    const at = s.indexOf("@");
    assert.equal(e.effects[i], at < 0 ? s : s.slice(0, at), id);
    assert.equal(e.fxdata[i], at < 0 ? "" : s.slice(at + 1), id);
    checked++;
  }
  assert.ok(checked > 200, "checked " + checked);
  const pal = /JSON_palette_names\[\] PROGMEM = R"=====\(([\s\S]*?)\)====="/.exec(fs.readFileSync(new URL("FX_fcn.cpp", VENDOR), "utf8"))[1];
  assert.deepEqual(e.palettes, JSON.parse(pal));
});

test("boot state is a fresh WLED: one orange segment, bri 128", async () => {
  const e = await createEngine({ ledCount: 20 });
  const s = e.getState();
  assert.equal(s.on, true); assert.equal(s.bri, 128); assert.equal(s.transition, 7);
  assert.equal(s.seg.length, 1);
  assert.deepEqual(s.seg[0].col[0], [255, 160, 0]);
  assert.equal(s.seg[0].stop, 20);
  assert.deepEqual(px(e.render(100), 5), fadeVideo([255, 160, 0], 128));
});

test("Solid = exact segment color; global brightness and segment opacity scale it", async () => {
  const e = await eng(30, { seg: [{ id: 0, fx: 0, col: [[12, 200, 99]] }] });
  let f = run(e, 100);
  for (let i = 0; i < 30; i++) assert.deepEqual(px(f, i), [12, 200, 99]);
  e.setState({ bri: 100 });
  f = run(e, 100, 1000);
  assert.deepEqual(px(f, 0), fadeVideo([12, 200, 99], 100));
  e.setState({ bri: 255, seg: [{ id: 0, bri: 64 }] });
  f = run(e, 100, 2000);
  const p = px(f, 0);
  assert.ok(p[1] > 60 && p[1] < 140, "opacity 64 dims (WLED inverse-gamma corrects opacity): " + p);
  e.setState({ on: false });
  assert.deepEqual([...run(e, 100, 3000)].filter(v => v).length, 0);
});

test("grp / spc / of layout matches WLED", async () => {
  const covers = (s, p) => { if (p < s.start || p >= s.stop) return false; const len = s.stop - s.start, per = s.grp + s.spc; return ((((p - s.start - s.of) % len) + len) % len) % per < s.grp; };
  for (const g of [{ grp: 1, spc: 0, of: 0 }, { grp: 2, spc: 1, of: 0 }, { grp: 3, spc: 2, of: 4 }, { grp: 1, spc: 3, of: 1 }]) {
    const s = { start: 5, stop: 45, ...g };
    const e = await eng(50, { seg: [{ id: 0, fx: 0, col: [RED], ...s }] });
    const f = run(e, 100);
    for (let p = 0; p < 50; p++) assert.deepEqual(px(f, p), covers(s, p) ? RED : [0, 0, 0], JSON.stringify(g) + " @" + p);
  }
});

test("rev and mi flip / mirror the effect (Percent)", async () => {
  const frame = async o => run(await eng(40, { seg: [{ id: 0, fx: 98, ix: 50, col: [RED, BLUE], ...o }] }), 3000);
  const fwd = await frame({}), rev = await frame({ rev: true }), mi = await frame({ mi: true });
  assert.deepEqual(px(fwd, 0), RED); assert.deepEqual(px(fwd, 39), BLUE);
  assert.deepEqual(px(rev, 0), BLUE); assert.deepEqual(px(rev, 39), RED);
  for (let i = 0; i < 40; i++) assert.deepEqual(px(rev, i), px(fwd, 39 - i));
  assert.deepEqual(px(mi, 0), RED); assert.deepEqual(px(mi, 39), RED); assert.deepEqual(px(mi, 19), BLUE);
  for (let i = 0; i < 20; i++) assert.deepEqual(px(mi, i), px(mi, 39 - i));
});

test("Blink alternates color 1 and 2; Breathe pulses", async () => {
  const e = await eng(10, { seg: [{ id: 0, fx: 1, sx: 128, ix: 128, col: [RED, BLUE] }] });
  const seen = new Set();
  for (let t = 0; t < 3000; t += 23) seen.add(px(e.render(t), 0).join());
  assert.ok(seen.has(RED.join()) && seen.has(BLUE.join()), [...seen].join(" "));
  const b = await eng(10, { seg: [{ id: 0, fx: 2, col: [RED, [0, 0, 0]] }] });
  const lv = [];
  for (let t = 0; t < 6000; t += 23) lv.push(b.render(t)[0]);
  assert.ok(Math.max(...lv) > 200 && Math.min(...lv) < 60, `${Math.min(...lv)}..${Math.max(...lv)}`);
});

test("Rainbow shows many hues and moves; Fire 2012 is fire colored; Chase moves", async () => {
  const r = await eng(60, { seg: [{ id: 0, fx: 9 }] });
  const f1 = [...run(r, 500)], f2 = [...run(r, 500, 1000)];
  const hues = new Set(); for (let i = 0; i < 60; i++) hues.add(px(f1, i).map(v => v >> 6).join());
  assert.ok(hues.size >= 6, "hues " + hues.size);
  assert.notDeepEqual(f1, f2);
  const fire = await eng(60, { seg: [{ id: 0, fx: 66 }] });
  const ff = run(fire, 3000);
  let lit = 0;
  for (let i = 0; i < 60; i++) { const [R, G, B] = px(ff, i); if (R | G | B) { lit++; assert.ok(R >= G && G >= B, `fire px ${i}: ${R},${G},${B}`); } }
  assert.ok(lit > 3);
  const c = await eng(60, { seg: [{ id: 0, fx: 28, col: [RED, BLUE, GREEN] }] });
  const c1 = [...run(c, 500)], c2 = [...run(c, 500, 700)];
  assert.notDeepEqual(c1, c2);
  assert.ok(c1.length === 180);
});

test("WLED state semantics: seg by id, selected segments, ~ increments, hex colors, on:t", async () => {
  const e = await eng(100, { seg: [{ id: 0, start: 0, stop: 50, sx: 100 }, { id: 1, start: 50, stop: 100, sel: false }] });
  e.setState({ seg: [{ id: 0, sx: "~10" }] });
  assert.equal(e.getState().seg[0].sx, 110);
  e.setState({ seg: [{ id: 0, sx: "~-20" }] });
  assert.equal(e.getState().seg[0].sx, 90);
  e.setState({ seg: { fx: 9 } });                           // object without id: selected segments only
  let s = e.getState();
  assert.equal(s.seg[0].fx, 9); assert.equal(s.seg[1].fx, 0);
  e.setState({ seg: [{ id: 1, col: ["00FF00", "FF000080"] }] });
  s = e.getState();
  assert.deepEqual(s.seg[1].col[0], [0, 255, 0]);
  assert.deepEqual(s.seg[1].col[1], [255, 0, 0]);           // 8 hex digits: RRGGBBWW (colorFromHexString)
  e.setState({ on: "t" }); assert.equal(e.getState().on, false);
  e.setState({ on: "t" }); assert.equal(e.getState().on, true);
  e.setState({ seg: [{ id: 1, stop: 0 }] });
  assert.equal(e.getState().seg.length, 1);
  e.setState({ seg: [{ id: 5, start: 10, stop: 20 }] });     // appended at the end of the list
  s = e.getState();
  assert.equal(s.seg.length, 2); assert.equal(s.seg[1].start, 10);
  assert.equal(e.setState("{not json").ok, false);
  e.setState({ ps: 3 });
  assert.equal(e.setState({ ps: 3 }).preset, 3);
});

test("global brightness transitions like WLED (transition in 100 ms units)", async () => {
  const e = await eng(10, { seg: [{ id: 0, fx: 0, col: [[200, 200, 200]] }] });
  run(e, 200);
  e.setState({ bri: 0, transition: 10 });                   // 1 s fade
  const mid = e.render(700)[0];
  const end = run(e, 1500, 723)[0];
  assert.ok(mid > 20 && mid < 200, "mid " + mid);
  assert.equal(end, 0);
});

test("determinism: same seed + same calls = same frames", async () => {
  const frames = async () => {
    const e = await createEngine({ ledCount: 80, seed: 42 });
    e.setState({ transition: 0, seg: [{ id: 0, fx: 42 }] });     // Fireworks (random)
    const out = []; for (let t = 0; t < 3000; t += 23) out.push(Buffer.from(e.render(t)).toString("hex"));
    return out;
  };
  assert.deepEqual(await frames(), await frames());
});

test("engines are isolated", async () => {
  const a = await eng(20, { seg: [{ id: 0, fx: 0, col: [RED] }] });
  const b = await eng(30, { seg: [{ id: 0, fx: 0, col: [BLUE] }] });
  a.setState({ bri: 10 });
  assert.deepEqual(px(run(b, 100), 0), BLUE);
  assert.equal(b.ledCount, 30); assert.equal(a.ledCount, 20);
  assert.equal(b.getState().bri, 255);
});

test("setLedCount and 2D matrix + live view frames", async () => {
  const e = await eng(30);
  e.setLedCount(2000);
  assert.equal(e.ledCount, 2000);
  assert.equal(e.getState().seg[0].stop, 2000);
  e.render(100);
  let lv = e.liveFrame();
  assert.equal(lv[0], 76); assert.equal(lv[1], 1);
  assert.equal(lv.length, 2 + 1000 * 3);                    // >1024 LEDs: every 2nd LED (ws.cpp)
  e.setMatrix({ w: 16, h: 16, serpentine: true });
  assert.equal(e.ledCount, 2000);
  assert.equal(e.info().matrix, true);
  e.setState({ transition: 0, seg: [{ id: 0, fx: 183 }] }); // Black Hole (2D)
  const f1 = [...run(e, 1000)];
  assert.ok(f1.slice(0, 256 * 3).some(v => v > 0));
  lv = e.liveFrame();
  assert.deepEqual([...lv.slice(0, 4)], [76, 2, 16, 16]);
  assert.equal(lv.length, 4 + 256 * 3);
});

test("audio effects render (silence by default, simulated on request)", async () => {
  const e = await eng(50, { seg: [{ id: 0, fx: 139 }] });   // GEQ (2D audio) -> 1D falls back; use 1D Gravimeter
  e.setState({ seg: [{ id: 0, fx: 132 }] });
  run(e, 1000);
  e.setOptions({ audio: "simulate" });
  const f = run(e, 2000, 2000);
  assert.ok([...f].some(v => v > 0));
});

test("no memory growth over 100k renders with effect changes", async () => {
  const e = await eng(300);
  const fxs = [0, 9, 66, 101, 42, 80, 189, 205, 74, 63];
  let t = 0;
  const cycle = n => { for (let i = 0; i < n; i++) { if (i % 500 === 0) e.setState({ seg: [{ id: 0, fx: fxs[(i / 500) % fxs.length] }, { id: 1, start: 100, stop: 200, fx: fxs[(i / 500 + 3) % fxs.length] }] }); e.render(t += 23); } };
  cycle(10000);
  const before = e._mem.buffer.byteLength;
  cycle(100000);
  assert.equal(e._mem.buffer.byteLength, before);
});

test("performance: 1000 LEDs, 10 segments, 60 fps renders well under 2 ms", async () => {
  const e = await eng(1000);
  const fx = [9, 66, 101, 38, 63, 80, 74, 107, 0, 67];
  e.setState({ seg: fx.map((f, i) => ({ id: i, start: i * 100, stop: i * 100 + 100, fx: f, pal: i })) });
  let t = 0; for (let i = 0; i < 300; i++) e.render(t += 1000 / 60);
  const N = 3000, t0 = performance.now();
  for (let i = 0; i < N; i++) e.render(t += 1000 / 60);
  const ms = (performance.now() - t0) / N;
  console.log(`  render 1000 LEDs / 10 segs @60 fps: ${(ms * 1000).toFixed(1)} µs per call`);
  assert.ok(ms < 2, ms + " ms");
});

test("module loads from bytes too", async () => {
  const bytes = fs.readFileSync(new URL("../../www/engine/wled-engine.wasm", import.meta.url));
  const mod = await loadEngineModule(bytes);
  const e = await createEngine({ wasm: mod, ledCount: 5 });
  assert.equal(e.ledCount, 5);
});
