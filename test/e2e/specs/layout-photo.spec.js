// Layout designer: a photo becomes a wireframe (line drawing), and the
// roofline tracer turns the roof's edges into runs. Uses a synthetic house
// photo drawn in the browser (no fixture file needed).
import fs from "node:fs";
import path from "node:path";
import { test, expect, until } from "../lib/fixtures.js";
import { OUT } from "../lib/stack.js";

test.describe.configure({ mode: "serial" });

const SHOTS = path.join(OUT, "screens");
const E = (page, fn, arg) => page.evaluate(fn, arg);
const ready = page => page.waitForFunction(() => !!window.__layoutEditor?.S.layout);
const saved = page => expect(page.locator("#saveState")).toHaveAttribute("data-state", "saved", { timeout: 20000 });
const shot = async (page, name) => { fs.mkdirSync(SHOTS, { recursive: true }); await page.screenshot({ path: path.join(SHOTS, `layout-photo-${name}.png`) }); };

// The house in the synthetic photo (image px, 1200×800): a gable roof and a
// flat garage roof. The roofline is the top outline of both.
const IMG = { w: 1200, h: 800 };
const ROOF = [[230, 450], [600, 210], [970, 450]];
const GARAGE = [[970, 520], [1130, 520]];

async function housePng(page) {
  const b64 = await page.evaluate(async ({ IMG, ROOF }) => {
    const c = new OffscreenCanvas(IMG.w, IMG.h), x = c.getContext("2d");
    const sky = x.createLinearGradient(0, 0, 0, 560);
    sky.addColorStop(0, "#7fb2e5"); sky.addColorStop(1, "#cfe3f5");
    x.fillStyle = sky; x.fillRect(0, 0, IMG.w, IMG.h);
    x.fillStyle = "#5d8a46"; x.fillRect(0, 690, IMG.w, 110);                   // lawn
    x.fillStyle = "#e7dcc3"; x.fillRect(270, 440, 660, 260);                   // walls
    x.fillStyle = "#d9ccb0"; x.fillRect(970, 520, 160, 180);                   // garage
    x.fillStyle = "#3b2f2f";                                                   // garage roof
    x.fillRect(962, 516, 176, 14);
    x.beginPath(); x.moveTo(...ROOF[0]); x.lineTo(...ROOF[1]); x.lineTo(...ROOF[2]); x.lineTo(970, 470); x.lineTo(230, 470); x.closePath();
    x.fillStyle = "#4a3532"; x.fill();                                         // roof
    x.fillStyle = "#6b4b3a"; x.fillRect(560, 560, 80, 140);                    // door
    x.fillStyle = "#33465c";
    for (const wx of [340, 760]) x.fillRect(wx, 520, 100, 90);                 // windows
    x.fillRect(560, 330, 80, 70);
    x.fillStyle = "#8b8b8b"; x.fillRect(990, 560, 120, 140);                   // garage door
    const blob = await c.convertToBlob({ type: "image/png" });
    const u8 = new Uint8Array(await blob.arrayBuffer());
    let s = ""; for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode(...u8.subarray(i, i + 0x8000));
    return btoa(s);
  }, { IMG, ROOF });
  return Buffer.from(b64, "base64");
}

// distance from p to the polyline
function distTo(p, line) {
  let best = Infinity;
  for (let i = 1; i < line.length; i++) {
    const [ax, ay] = line[i - 1], [bx, by] = line[i], dx = bx - ax, dy = by - ay, l2 = dx * dx + dy * dy;
    const t = l2 ? Math.max(0, Math.min(1, ((p[0] - ax) * dx + (p[1] - ay) * dy) / l2)) : 0;
    best = Math.min(best, Math.hypot(p[0] - ax - t * dx, p[1] - ay - t * dy));
  }
  return best;
}
// image px → screen (client) px, through the background rect and the view
const toClient = (page, p) => E(page, p => {
  const { S, view } = window.__layoutEditor, bg = S.layout.background, r = view.canvas.getBoundingClientRect();
  const [wx, wy] = [bg.x + p[0] * bg.w / 1200, bg.y + p[1] * bg.h / 800];
  const [sx, sy] = view.toScreen(wx, wy);
  return { x: r.left + sx, y: r.top + sy };
}, p);
// a candidate edge's midpoint on screen
const segClient = (page, i) => E(page, i => {
  const { S, view, M } = window.__layoutEditor, T = S.trace, bg = S.layout.background, r = view.canvas.getBoundingClientRect(), s = T.segs[i];
  const m = [(s.a[0] + s.b[0]) / 2, (s.a[1] + s.b[1]) / 2];
  const [sx, sy] = view.toScreen(...M.imageToLayout(bg, T.pw, T.ph, m));
  return { x: r.left + sx, y: r.top + sy };
}, i);
const selCount = page => E(page, () => window.__layoutEditor.S.trace?.segs.filter(s => s.selected).length ?? -1);

let layoutId = null;
test.beforeAll(async ({ stack }) => {
  await stack.heal();
  for (const l of (await stack.api("GET", "/api/layouts")).layouts) await stack.api("DELETE", `/api/layouts/${l.id}`);
  layoutId = (await stack.api("POST", "/api/layouts", { name: "Photo house", canvas: { w: 1600, h: 900 }, runs: [], sections: [] })).id;
});
test.afterAll(async ({ stack }) => { if (layoutId) await stack.api("DELETE", `/api/layouts/${layoutId}`).catch(() => {}); });

test("import a photo: it becomes a wireframe; switch to the photo and back; detail regenerates", async ({ page, stack }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`/layout.html?id=${layoutId}`);
  await ready(page);
  await page.locator("#tab-layout").click();
  // the trace tool needs a photo
  await expect(page.locator('#tools [data-tool="trace"]')).toHaveAttribute("aria-disabled", "true");
  await page.locator("#photoInput").setInputFiles({ name: "house.png", mimeType: "image/png", buffer: await housePng(page) });
  await page.waitForFunction(() => window.__layoutEditor.S.layout.background?.wire, null, { timeout: 30000 });
  await expect(page.locator('#tools [data-tool="trace"]')).toHaveAttribute("aria-disabled", "false");
  await saved(page);
  let L = await stack.api("GET", `/api/layouts/${layoutId}`);
  expect(L.background).toMatchObject({ style: "wireframe", detail: 0.5, lineColor: "accent" });
  expect(L.background.src).toMatch(/^data:image\/jpeg;base64,/);
  expect(L.background.wire).toMatch(/^data:image\/png;base64,/);
  expect(L.background.wire.length).toBeLessThan(4e6);
  await expect(page.locator("#layoutPane [data-style=wireframe]")).toHaveAttribute("aria-checked", "true");
  await page.waitForTimeout(300);
  await shot(page, "desktop-wireframe");

  // photo ↔ wireframe: no new line drawing needed to switch back
  const wire0 = L.background.wire;
  await page.locator("#layoutPane [data-style=photo]").click();
  await page.waitForFunction(() => window.__layoutEditor.S.layout.background.style === "photo");
  await saved(page);
  expect((await stack.api("GET", `/api/layouts/${layoutId}`)).background).toMatchObject({ style: "photo" });
  await expect(page.locator("#layoutPane input[aria-label='Wireframe detail']")).toHaveCount(0);
  await page.waitForTimeout(200);
  await shot(page, "desktop-photo");
  await page.locator("#layoutPane [data-style=wireframe]").click();
  await page.waitForFunction(() => window.__layoutEditor.S.layout.background.style === "wireframe");
  expect(await E(page, () => window.__layoutEditor.S.layout.background.wire)).toBe(wire0);

  // detail → a new line drawing (debounced, in the background)
  const det = page.locator("#layoutPane input[aria-label='Wireframe detail']");
  await det.fill("85");
  await expect(page.locator("#wireStatus")).toContainText("Generating");
  await page.waitForFunction(w => { const b = window.__layoutEditor.S.layout.background; return b.detail === 0.85 && b.wire !== w; }, wire0, { timeout: 30000 });
  await expect(page.locator("#wireStatus")).toHaveText("");
  await saved(page);
  L = await stack.api("GET", `/api/layouts/${layoutId}`);
  expect(L.background.detail).toBe(0.85);
  expect(L.background.wire).not.toBe(wire0);
  // line color too
  await page.locator("#layoutPane [data-color=warm]").click();
  await page.waitForFunction(() => window.__layoutEditor.S.layout.background.lineColor === "warm", null, { timeout: 30000 });
  await page.locator("#layoutPane [data-color=accent]").click();
  await page.waitForFunction(() => window.__layoutEditor.S.layout.background.lineColor === "accent", null, { timeout: 30000 });
  await saved(page);
});

test("trace roofline: box the roof, toggle an edge, add as runs; one undo removes them", async ({ page, stack }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`/layout.html?id=${layoutId}`);
  await ready(page);
  await page.waitForFunction(() => !!window.__layoutEditor.S.layout.background?.wire);
  await page.locator("#tab-layout").click();
  await page.locator("#layoutPane .lp-trace-btn").click();
  await expect(page.locator("#traceBar")).toBeVisible();
  await expect(page.locator("#traceBar")).toContainText("Drag a box around the roof");
  // drag a box around the roof
  const a = await toClient(page, [150, 140]), b = await toClient(page, [1180, 640]);
  await page.mouse.move(a.x, a.y); await page.mouse.down();
  await page.mouse.move((a.x + b.x) / 2, (a.y + b.y) / 2, { steps: 4 }); await page.mouse.move(b.x, b.y, { steps: 4 });
  await page.mouse.up();
  await page.waitForFunction(() => window.__layoutEditor.S.trace?.phase === "pick", null, { timeout: 30000 });
  const n0 = await selCount(page);
  expect(n0).toBeGreaterThan(0);
  await expect(page.locator("#traceCount")).toContainText(`${n0} of`);
  await page.waitForTimeout(150);
  await shot(page, "desktop-trace-candidates");

  // toggle one edge off and on again (click on it)
  const i = await E(page, () => { const segs = window.__layoutEditor.S.trace.segs, len = s => Math.hypot(s.b[0] - s.a[0], s.b[1] - s.a[1]); let b = -1; segs.forEach((s, k) => { if (s.selected && (b < 0 || len(s) > len(segs[b]))) b = k; }); return b; });
  const m = await segClient(page, i);
  await page.mouse.click(m.x, m.y);
  expect(await selCount(page)).toBe(n0 - 1);
  await expect(page.locator("#traceCount")).toContainText(`${n0 - 1} of`);
  await page.mouse.click(m.x, m.y);
  expect(await selCount(page)).toBe(n0);

  // options: the roof controller, 10 units apart
  await page.locator("#traceBar [data-trace=ctrl]").selectOption(stack.ctl.roof.id);
  await page.locator("#traceBar [data-trace=amount]").fill("10");
  await expect(page.locator("#traceBar [data-trace=start]")).toHaveValue("0");
  await page.locator("#traceBar [data-trace=add]").click();
  await expect(page.locator("#traceBar")).toBeHidden();
  const runs = await E(page, () => window.__layoutEditor.S.layout.runs);
  expect(runs.length).toBeGreaterThan(0);
  // contiguous LED indices, left to right, on the chosen controller
  let next = 0;
  for (const r of runs) {
    expect(r.name).toMatch(/^Roofline \d+$/);
    expect(r.controllerId).toBe(stack.ctl.roof.id);
    expect(r.start).toBe(next);
    expect(r.count).toBeGreaterThan(1);
    next += r.count;
  }
  for (let k = 1; k < runs.length; k++) expect(Math.min(...runs[k].points.map(p => p[0]))).toBeGreaterThanOrEqual(Math.min(...runs[k - 1].points.map(p => p[0])) - 1);
  // the paths follow the roof drawn in the photo (layout = image px × 4/3)
  const bg = await E(page, () => window.__layoutEditor.S.layout.background);
  const toImg = p => [(p[0] - bg.x) * IMG.w / bg.w, (p[1] - bg.y) * IMG.h / bg.h];
  const pts = runs.flatMap(r => r.points.map(toImg));
  const d = pts.map(p => Math.min(distTo(p, ROOF), distTo(p, GARAGE))).sort((x, y) => x - y);
  expect(d[Math.floor(d.length / 2)], "median distance of run points to the roofline (image px)").toBeLessThan(25);
  const len = runs.reduce((s, r) => s + r.points.slice(1).reduce((a, p, k) => a + Math.hypot(p[0] - r.points[k][0], p[1] - r.points[k][1]), 0), 0);
  expect(len * IMG.w / bg.w, "traced length covers most of the gable").toBeGreaterThan(500);
  expect(await E(page, () => window.__layoutEditor.S.runId)).toBe(runs[0].id);
  await expect(page.locator(".toast", { hasText: /Added \d+ roofline run/ })).toBeVisible();
  await saved(page);
  expect((await stack.api("GET", `/api/layouts/${layoutId}`)).runs.length).toBe(runs.length);
  await page.waitForTimeout(150);
  await shot(page, "desktop-after-add");

  // one undo removes all of them
  await page.locator("#undoBtn").click();
  expect(await E(page, () => window.__layoutEditor.S.layout.runs.length)).toBe(0);
  await saved(page);
  expect((await stack.api("GET", `/api/layouts/${layoutId}`)).runs.length).toBe(0);
  // redo for the next test
  await page.locator("#redoBtn").click();
  await saved(page);
});

test("trace: drag along roof edges → they snap to the photo; right-click deletes; add as runs", async ({ page, stack }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`/layout.html?id=${layoutId}`);
  await ready(page);
  await page.waitForFunction(() => !!window.__layoutEditor.S.layout.background?.wire);
  await E(page, () => { const { S, commit } = window.__layoutEditor; commit({ ...S.layout, runs: [] }); });
  await page.locator("#canvasWrap canvas").focus();
  await page.keyboard.press("t");
  await expect(page.locator("#traceBar")).toBeVisible();
  // skip auto-detection: draw the edges by hand
  await page.locator("#traceBar [data-trace=manual]").click();
  await page.waitForFunction(() => window.__layoutEditor.S.trace?.phase === "pick");
  await expect(page.locator("#traceHint")).toContainText("drag along a roof edge to add one");
  const segs = () => E(page, () => window.__layoutEditor.S.trace.segs.map(s => ({ a: s.a, b: s.b, selected: s.selected, snapped: s.snapped, user: s.user })));
  const drag = async (p, q) => {
    const a = await toClient(page, p), b = await toClient(page, q);
    await page.mouse.move(a.x, a.y); await page.mouse.down();
    for (let k = 1; k <= 8; k++) await page.mouse.move(a.x + (b.x - a.x) * k / 8, a.y + (b.y - a.y) * k / 8);
    await page.mouse.up();
  };
  // rough strokes: ~10 image px off the rakes, a few degrees skewed, short of the ends
  const n = async k => page.waitForFunction(k => window.__layoutEditor.S.trace.segs.length === k && !window.__layoutEditor.S.trace.snaps.length, k, { timeout: 15000 });
  await drag([290, 400], [560, 228]);
  await n(1);
  await drag([650, 236], [915, 403]);
  await n(2);
  const rake = [[ROOF[0], ROOF[1]], [ROOF[1], ROOF[2]]];
  for (const [k, s] of (await segs()).entries()) {
    expect(s).toMatchObject({ selected: true, snapped: true, user: true });
    expect(distTo(s.a, rake[k]), `edge ${k} start on the rake`).toBeLessThan(4);
    expect(distTo(s.b, rake[k]), `edge ${k} end on the rake`).toBeLessThan(4);
  }
  await page.waitForTimeout(150);
  await shot(page, "desktop-trace-snapped");
  // a stroke across empty sky stays as drawn; right-click deletes it
  await drag([100, 80], [300, 60]);
  await n(3);
  expect((await segs())[2].snapped).toBe(false);
  const m = await segClient(page, 2);
  await page.mouse.click(m.x, m.y, { button: "right" });
  await n(2);
  // add: the two rakes join at the apex into one run along the gable
  await page.locator("#traceBar [data-trace=ctrl]").selectOption(stack.ctl.roof.id);
  await page.locator("#traceBar [data-trace=add]").click();
  await expect(page.locator("#traceBar")).toBeHidden();
  const runs = await E(page, () => window.__layoutEditor.S.layout.runs);
  expect(runs.length).toBe(1);
  const bg = await E(page, () => window.__layoutEditor.S.layout.background);
  const pts = runs[0].points.map(p => [(p[0] - bg.x) * IMG.w / bg.w, (p[1] - bg.y) * IMG.h / bg.h]);
  expect(pts.length).toBe(3);
  for (const p of pts) expect(distTo(p, ROOF)).toBeLessThan(5);
  expect(Math.hypot(pts[1][0] - ROOF[1][0], pts[1][1] - ROOF[1][1]), "corner snapped to the apex").toBeLessThan(8);
  await saved(page);
});

test("trace: T shortcut, whole photo, Esc cancels; typing in the bar doesn't trigger shortcuts", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`/layout.html?id=${layoutId}`);
  await ready(page);
  const runs0 = await E(page, () => window.__layoutEditor.S.layout.runs.length);
  await page.locator("#canvasWrap canvas").focus();
  await page.keyboard.press("t");
  await expect(page.locator("#traceBar")).toBeVisible();
  await page.locator("#traceBar [data-trace=whole]").click();
  await page.waitForFunction(() => ["pick", "empty"].includes(window.__layoutEditor.S.trace?.phase), null, { timeout: 30000 });
  if (await E(page, () => window.__layoutEditor.S.trace.phase === "pick")) {
    // letters that are tool shortcuts typed into the bar's fields stay there
    const amount = page.locator("#traceBar [data-trace=amount]");
    await amount.click(); await amount.press("ControlOrMeta+a"); await amount.pressSequentially("14");
    await amount.press("Backspace"); await amount.pressSequentially("2");
    expect(await E(page, () => ({ tool: window.__layoutEditor.S.tool, sp: window.__layoutEditor.S.prefs.traceSpacing }))).toEqual({ tool: "trace", sp: 12 });
    // keyboard: arrows walk the edges, Space toggles one
    await page.locator("#canvasWrap canvas").focus();
    const n0 = await selCount(page);
    await page.keyboard.press("ArrowRight");
    const was = await E(page, () => { const T = window.__layoutEditor.S.trace; return T.segs[T.hover].selected; });
    await page.keyboard.press(" ");
    expect(await selCount(page)).toBe(was ? n0 - 1 : n0 + 1);
  }
  await page.keyboard.press("Escape");
  await expect(page.locator("#traceBar")).toBeHidden();
  expect(await E(page, () => ({ tool: window.__layoutEditor.S.tool, runs: window.__layoutEditor.S.layout.runs.length }))).toEqual({ tool: "select", runs: runs0 });
  // the help lists the shortcut
  await page.keyboard.press("?");
  await expect(page.locator("#helpBody")).toContainText("Trace roofline");
});

test("phone: wireframe, trace with taps, add", async ({ newPage }) => {
  const page = await newPage({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 });
  await page.goto(`/layout.html?id=${layoutId}`);
  await ready(page);
  await page.waitForFunction(() => !!window.__layoutEditor.S.layout.background?.wire);
  await page.waitForTimeout(300);
  await shot(page, "phone-wireframe");
  // remove the runs from the earlier test so the trace starts clean
  await E(page, () => { const { S, commit } = window.__layoutEditor; commit({ ...S.layout, runs: [] }); });
  await page.locator('#tools [data-tool="trace"]').tap();
  await expect(page.locator("#traceBar")).toBeVisible();
  await page.waitForTimeout(150);
  await shot(page, "phone-trace-box");
  await page.locator("#traceBar [data-trace=whole]").tap();
  await page.waitForFunction(() => window.__layoutEditor.S.trace?.phase === "pick", null, { timeout: 30000 });
  const n0 = await selCount(page);
  // the longest selected edge (short ones may sit next to other candidates)
  const i = await E(page, () => { const segs = window.__layoutEditor.S.trace.segs, len = s => Math.hypot(s.b[0] - s.a[0], s.b[1] - s.a[1]); let b = -1; segs.forEach((s, k) => { if (s.selected && (b < 0 || len(s) > len(segs[b]))) b = k; }); return b; });
  const m = await segClient(page, i);
  // a tap a little off the line still hits it
  await page.touchscreen.tap(m.x, m.y + 7);
  expect(await selCount(page)).toBe(n0 - 1);
  await page.touchscreen.tap(m.x, m.y);
  expect(await selCount(page)).toBe(n0);
  await page.waitForTimeout(150);
  await shot(page, "phone-trace-candidates");
  await page.locator("#traceBar [data-trace=add]").tap();
  await expect(page.locator("#traceBar")).toBeHidden();
  expect(await E(page, () => window.__layoutEditor.S.layout.runs.length)).toBeGreaterThan(0);
  await page.waitForTimeout(300);
  await shot(page, "phone-after-add");
  await saved(page);
});

test("dashboard layout view draws the wireframe", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  await expect(page.locator("#layoutView canvas")).toBeVisible({ timeout: 15000 });
  await page.locator("#layoutView").scrollIntoViewIfNeeded();
  await page.waitForTimeout(800);
  // the wireframe's pixels: accent-blue lines somewhere on the layout view canvas
  const blue = await E(page, () => {
    const c = document.querySelector("#layoutView canvas"), x = c.getContext("2d"), d = x.getImageData(0, 0, c.width, c.height).data;
    let n = 0; for (let i = 0; i < d.length; i += 4) if (d[i + 2] > 70 && d[i + 2] > d[i] + 30 && d[i + 3] > 0) n++;   // opaque blueprint canvas: lines blend with the background (the grid stays below these)
    return n;
  });
  expect(blue).toBeGreaterThan(200);
  await page.locator("#layoutView").screenshot({ path: path.join(SHOTS, "layout-photo-dashboard-layout-view.png") });
});
