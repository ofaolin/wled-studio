#!/usr/bin/env node
// Browser smoke test for vision-client.js (module worker, supersede, fallback, data URL).
// Uses the Playwright install under test/e2e:  node test/vision/browser-check.mjs
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url)), root = path.resolve(here, "../..");
const require = createRequire(path.join(root, "test/e2e/package.json"));
const { chromium } = require("playwright");
const MIME = { ".js": "text/javascript", ".html": "text/html", ".jpg": "image/jpeg" };
const server = http.createServer((req, res) => {
  const u = decodeURIComponent(new URL(req.url, "http://x").pathname);
  const file = u === "/" ? null : u.startsWith("/photos/") ? path.join(here, u) : path.join(root, "www", u);
  if (!file) { res.writeHead(200, { "content-type": "text/html" }); return res.end("<!doctype html><title>vision</title>"); }
  fs.readFile(file, (err, buf) => {
    if (err) { res.writeHead(404); return res.end(); }
    res.writeHead(200, { "content-type": MIME[path.extname(file)] || "application/octet-stream" }); res.end(buf);
  });
});
await new Promise(r => server.listen(0, "127.0.0.1", r));
const base = `http://127.0.0.1:${server.address().port}`;
const browser = await chromium.launch();
let failed = false;
try {
  const page = await browser.newPage();
  page.on("pageerror", e => { console.error("pageerror", e); failed = true; });
  await page.goto(base + "/");
  const out = await page.evaluate(async () => {
    const C = await import("/js/layout/vision-client.js");
    const r = {};
    const blob = await (await fetch("/photos/victorian.jpg")).blob();
    const url = URL.createObjectURL(blob);
    let t = performance.now();
    const { img, scale, width, height } = await C.loadImageData(url, 800);
    r.load = { w: img.width, h: img.height, scale, width, height, ms: Math.round(performance.now() - t) };
    // main thread stays responsive while the worker computes
    let ticks = 0; const iv = setInterval(() => ticks++, 10);
    t = performance.now();
    const tr = await C.runVision("traceRoofline", img, { detail: 0.5 });
    r.trace = { ms: Math.round(performance.now() - t), segs: tr.segments.length, sel: tr.segments.filter(s => s.selected).length, ticks };
    clearInterval(iv);
    r.imgIntact = img.data.length === img.width * img.height * 4;
    // supersede: first call rejects with AbortError, second resolves
    const p1 = C.runVision("wireframe", img, { detail: 0.2 }), p2 = C.runVision("wireframe", img, { detail: 0.8 });
    const [a, b] = await Promise.allSettled([p1, p2]);
    r.supersede = { first: a.status === "rejected" ? a.reason.name : "resolved", second: b.status, w: b.value && b.value.width };
    const em = await C.runVision("edgeMap", img, {});
    r.edgeMap = em.edges.constructor.name + ":" + em.edges.length;
    t = performance.now();
    const du = await C.wireframeDataUrl(url, { detail: 0.5, maxSize: 1600 });
    r.dataUrl = { prefix: du.slice(0, 22), kb: Math.round(du.length * 0.75 / 1024), ms: Math.round(performance.now() - t) };
    r.chain = C.chainSegments(tr.segments.filter(s => s.selected), { joinDist: 12 }).length;
    // snaps are queued, never superseded: two quick strokes both answer
    const sg = tr.segments[0], off = [0, 6];
    const [s1, s2] = await Promise.all([
      C.snapSegment(img, [sg.a[0] + off[0], sg.a[1] + off[1]], [sg.b[0], sg.b[1] + off[1]], { band: 20 }),
      C.runVision("snapSegment", img, { a: [10, 10], b: [60, 12], band: 10 })]);
    r.snap = { first: s1.snapped, firstLen: Math.round(s1.length), second: typeof s2.snapped };
    return r;
  });
  console.log(JSON.stringify(out, null, 1));
  const ok = out.load.w === 800 && out.load.scale > 1 && out.trace.segs > 0 && out.imgIntact && out.supersede.first === "AbortError" &&
    out.supersede.second === "fulfilled" && out.snap.first === true && out.snap.second === "boolean" && out.dataUrl.prefix === "data:image/png;base64," && out.dataUrl.kb < 400;
  if (!ok) failed = true;
  console.log(ok ? "browser check OK" : "browser check FAILED");
} finally {
  await browser.close();
  server.close();
}
process.exit(failed ? 1 : 0);
