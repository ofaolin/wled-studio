// www/engine/wledsim-wasm.js: v1 WledSim surface backed by the engine
import { test } from "node:test";
import assert from "node:assert/strict";
import { createWledSim } from "../../www/engine/wledsim-wasm.js";
import { createEngine } from "../../www/engine/wled-engine.js";

const layer = o => ({ start: 0, stop: 10, grp: 1, spc: 0, of: 0, on: true, bri: 255, col: [[255, 0, 0], [0, 0, 0], [0, 0, 0]], fx: 0, sx: 128, ix: 128, c1: 128, c2: 128, c3: 16, pal: 0, rev: false, mi: false, o1: false, o2: false, o3: false, ...o });
const fakeV1 = () => {
  const calls = [];
  return { calls, setEffects: n => calls.push(["fx", n.length]), setPalettes: () => calls.push(["pal"]), setColorMode: () => calls.push(["cm"]),
    supported: () => false, paletteCss: () => "css", render: (L, n) => { calls.push(["render", L.filter(l => l.on).length]); return Array.from({ length: n }, () => [1, 2, 3]); } };
};

test("renders WLED segments, null where no layer covers, matches by effect name", async () => {
  const v1 = fakeV1();
  const sim = createWledSim({ fallback: v1 });
  await sim.ready;
  // controller runs another version: same names, different ids
  sim.setEffects(["Solid", "Something Else", "Rainbow"]);
  assert.equal(sim.supported(2), true);
  assert.equal(sim.supported(1), false);
  const out = sim.render([layer({ start: 0, stop: 4 }), layer({ start: 4, stop: 8, fx: 2 }), layer({ start: 8, stop: 10, grp: 1, spc: 1, fx: 0, col: [[0, 0, 255]] })], 12, 1);
  assert.deepEqual(out.slice(0, 4), [[255, 0, 0], [255, 0, 0], [255, 0, 0], [255, 0, 0]]);
  assert.ok(out[4] && out[4].join() !== "255,0,0");          // rainbow
  assert.deepEqual(out[8], [0, 0, 255]);
  assert.equal(out[9], null);                                // spacing gap
  assert.equal(out[10], null); assert.equal(out[11], null);
  assert.ok(!v1.calls.some(c => c[0] === "render"));         // nothing needed the fallback
});

test("unknown effects fall back to effects.js for their LEDs only", async () => {
  const v1 = fakeV1();
  const sim = createWledSim({ fallback: v1 });
  await sim.ready;
  sim.setEffects(["Solid", "Brand New Effect"]);
  const out = sim.render([layer({ start: 0, stop: 5 }), layer({ start: 5, stop: 10, fx: 1 })], 10, 0.5);
  assert.deepEqual(out[0], [255, 0, 0]);
  assert.deepEqual(out[7], [1, 2, 3]);
  assert.ok(v1.calls.some(c => c[0] === "render" && c[1] === 1));
  sim.setPalettes({}); sim.setColorMode(() => "yours");
  assert.equal(sim.paletteCss(layer({ pal: 6 })), "css");
});

test("works without a fallback and with an existing engine", async () => {
  const eng = await createEngine({ ledCount: 5 });
  const sim = createWledSim({ engine: eng });
  await sim.ready;
  sim.setEffects(eng.effects);
  assert.match(sim.paletteCss(layer({ pal: 11 })), /^linear-gradient/);
  const out = sim.render([layer({ stop: 3, bri: 255, on: false }), layer({ start: 2, stop: 5, col: [[0, 255, 0]] })], 6, 2);
  assert.deepEqual(out, [null, null, [0, 255, 0], [0, 255, 0], [0, 255, 0], null]);
});
