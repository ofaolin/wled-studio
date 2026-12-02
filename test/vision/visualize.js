#!/usr/bin/env node
// Render vision results for eyeballing:
//   node test/vision/visualize.js <outDir> [--detail 0.5] [--synth] [--photos] [name-filter]
// Writes per input: <name>.wire.png (wireframe over a dark backdrop),
// <name>.roof.png (photo dimmed; skyline yellow, candidate segments dim red,
// selected segments accent blue, ground truth green for synthetic images).
import fs from "node:fs";
import path from "node:path";
import { wireframe, traceRoofline } from "../../www/js/layout/vision.js";
import { encodePNG } from "./png.js";
import { listPhotos, loadPhoto } from "./photos.js";
import { makeHouse, STYLES } from "./synth.js";

const args = process.argv.slice(2);
const out = args[0] || "vision-out";
const detail = args.includes("--detail") ? +args[args.indexOf("--detail") + 1] : 0.5;
const filter = args.slice(1).find((a, i, all) => !a.startsWith("--") && all[i - 1] !== "--detail");
const doSynth = args.includes("--synth") || !args.includes("--photos");
const doPhotos = args.includes("--photos") || !args.includes("--synth");
fs.mkdirSync(out, { recursive: true });

function line(img, x0, y0, x1, y1, c, width = 2) {
  const { width: w, height: h, data } = img, L = Math.hypot(x1 - x0, y1 - y0) || 1, r = width / 2;
  for (let t = 0; t <= L; t += 0.5) {
    const x = x0 + (x1 - x0) * t / L, y = y0 + (y1 - y0) * t / L;
    for (let oy = -r; oy <= r; oy++) for (let ox = -r; ox <= r; ox++) {
      const X = Math.round(x + ox), Y = Math.round(y + oy);
      if (X < 0 || Y < 0 || X >= w || Y >= h) continue;
      const i = (Y * w + X) * 4; data[i] = c[0]; data[i + 1] = c[1]; data[i + 2] = c[2]; data[i + 3] = 255;
    }
  }
}

function render(name, img, gt) {
  const t0 = performance.now();
  const wf = wireframe(img, { detail });
  const t1 = performance.now();
  const tr = traceRoofline(img, { detail });
  const t2 = performance.now();
  const { width: w, height: h } = img, n = w * h;
  // wireframe over a dark app-like backdrop, faint photo hint
  const a = { width: w, height: h, data: new Uint8ClampedArray(n * 4) };
  for (let i = 0; i < n; i++) {
    const j = i * 4, al = wf.data[j + 3] / 255;
    for (let c = 0; c < 3; c++) a.data[j + c] = (16 + [0, 2, 8][c]) * (1 - al) + wf.data[j + c] * al;
    a.data[j + 3] = 255;
  }
  const wfPng = encodePNG(wf);
  fs.writeFileSync(path.join(out, `${name}.wire.png`), encodePNG(a));
  const b = { width: w, height: h, data: new Uint8ClampedArray(n * 4) };
  for (let i = 0; i < n; i++) { const j = i * 4, Y = 0.3 * img.data[j] + 0.59 * img.data[j + 1] + 0.11 * img.data[j + 2]; b.data[j] = b.data[j + 1] = b.data[j + 2] = Y * 0.55; b.data[j + 3] = 255; }
  for (const g of gt || []) line(b, g[0], g[1], g[2], g[3], [60, 220, 90], 5);
  for (let i = 1; i < tr.skyline.length; i++) line(b, ...tr.skyline[i - 1], ...tr.skyline[i], [230, 200, 40], 1);
  for (const s of tr.segments) if (!s.selected) line(b, ...s.a, ...s.b, s.kind === "roof" ? [220, 120, 200] : [170, 70, 60], 1);
  for (const s of tr.segments) if (s.selected) line(b, ...s.a, ...s.b, [106, 168, 255], 3);
  fs.writeFileSync(path.join(out, `${name}.roof.png`), encodePNG(b));
  const sel = tr.segments.filter(s => s.selected).length;
  console.log(`${name.padEnd(28)} ${w}x${h} wire ${(t1 - t0).toFixed(0)}ms (${(wfPng.length / 1024).toFixed(0)} KB png)  roof ${(t2 - t1).toFixed(0)}ms  segs ${tr.segments.length} sel ${sel}`);
}

if (doSynth) for (const st of STYLES) for (const seed of [1, 2]) {
  const name = `synth-${st}-${seed}`;
  if (filter && !name.includes(filter)) continue;
  const { img, roof } = makeHouse(st, { seed });
  render(name, img, roof);
}
if (doPhotos) for (const f of listPhotos()) {
  const name = "photo-" + f.replace(/\.\w+$/, "");
  if (filter && !name.includes(filter)) continue;
  const img = loadPhoto(f);
  if (img) render(name, img);
}
