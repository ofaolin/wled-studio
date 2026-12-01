// Many tabs at once: 5 pages for each of the 3 controllers. The server's
// per-controller queue keeps one request in flight at each controller, the
// server stays responsive, nothing leaks after the tabs close; WLED's single
// live view is handed between tabs.
import { test, expect, useStack, until, sleep, record } from "../lib/fixtures.js";

test.describe.configure({ mode: "serial" });
const S = useStack("load");
test.beforeEach(async ({ guard }) => { guard.allowNetwork(); await S.stack.heal(); });

async function healthMs(stack) { const t0 = performance.now(); await stack.api("GET", "/api/health"); return performance.now() - t0; }

test("15 tabs: one request in flight per controller, server healthy, no socket leaks", async ({ browser, stack }) => {
  test.setTimeout(240000);
  const layout = await stack.api("POST", "/api/layouts", { name: "All", runs: Object.values(stack.ctl).map((c, i) => ({ controllerId: c.id, start: 0, count: c.leds, points: [[0, i * 100], [1000, i * 100]] })) });
  const dbg0 = await stack.debug();
  for (const k of Object.keys(stack.ctl)) await stack.resetEmuStats(k);
  // one browser ("device") per controller, 5 tabs each: a browser has only 6
  // HTTP/1.1 connections per host and every tab holds one for its event stream
  // (see the 7-tab test below)
  const errors = [], ctxs = [], pages = [];
  for (const c of Object.values(stack.ctl)) {
    const ctx = await browser.newContext({ baseURL: stack.url, viewport: { width: 1280, height: 900 } });
    ctxs.push(ctx);
    ctx.on("page", p => p.on("pageerror", e => errors.push(e.message)));
    for (const url of [`/studio.html?c=${c.id}`, `/studio.html?c=${c.id}`, "/", `/layout.html?id=${layout.id}`, "/schedules.html"]) {
      const p = await ctx.newPage();
      p.on("dialog", d => d.accept());
      await p.goto(url);
      pages.push(p);
    }
  }
  for (const p of pages.filter(p => p.url().includes("layout.html"))) {
    await p.waitForFunction(() => !!window.__layoutEditor?.S.layout);
    await p.locator('#modeSeg [data-mode="live"]').click();
  }
  // let everything load and settle, while hammering the server a bit
  const lat = [];
  const t0 = Date.now();
  while (Date.now() - t0 < 30000) { lat.push(await healthMs(stack)); await sleep(500); }
  // scripted traffic from several tabs at once: sends on every controller
  await Promise.all(pages.filter(p => p.url().includes("studio.html")).map(p => p.evaluate(() => {
    if (typeof L === "undefined" || !COUNT) return;
    L = [newLayer({ col: [[Math.random() * 255 | 0, 80, 200]] })]; focus = 0; renderAll(); return send();
  }).catch(() => {})));
  for (let i = 0; i < 10; i++) { lat.push(await healthMs(stack)); await sleep(300); }
  const dbg = await stack.debug();
  const status = await stack.api("GET", "/api/status");
  const emu = {};
  for (const [k, c] of Object.entries(stack.ctl)) emu[k] = (await stack.emuState(k));
  lat.sort((a, b) => a - b);
  const p95 = lat[Math.floor(lat.length * 0.95)];
  console.log("15 tabs:", JSON.stringify({
    online: Object.fromEntries(Object.entries(status).map(([id, x]) => [id, x.online ? "online" : x.error])), healthP95ms: Math.round(p95), healthMax: Math.round(lat[lat.length - 1]), serverConnections: dbg.connections, sse: dbg.sse, rssMB: Math.round(dbg.rss / 1e6),
    links: dbg.links,
    emu: Object.fromEntries(Object.entries(emu).map(([k, e]) => [k, { maxInflight: e.stats.maxInflight, requests: e.stats.requests, ws: e.wsClients, wsUpgrades: e.stats.wsUpgrades, refused: e.stats.refused, liveClient: e.liveClient, conns: e.stats.maxConnections }])),
  }));
  record("perf.json", { "15 tabs: /api/health p95": { value: p95, unit: "ms", target: "< 250", ok: p95 < 250 } });
  for (const [k, e] of Object.entries(emu)) {
    expect(e.stats.maxInflight, `${k}: HTTP requests in flight at once`).toBe(1);
    expect(e.wsClients, `${k}: websockets held on the controller`).toBeLessThanOrEqual(3);
  }
  for (const [id, x] of Object.entries(status)) expect(x.online, `${id} online with 15 tabs open`).toBe(true);
  expect(p95).toBeLessThan(250);
  expect(errors).toEqual([]);
  // close every tab: the server lets go of everything
  for (const ctx of ctxs) await ctx.close();
  await until(async () => {
    const d = await stack.debug();
    return d.sse <= dbg0.sse && Object.values(d.links).every(l => l.ws === 0 && l.queued === 0) && d.connections <= dbg0.connections + 2;
  }, { timeout: 20000, message: "server sockets back to baseline" });
  await until(async () => { for (const k of Object.keys(stack.ctl)) if ((await stack.emuState(k)).wsClients !== 0) return false; return true; }, { timeout: 20000, message: "controllers' websockets closed" });
  const h = await stack.api("GET", "/api/health");
  expect(h.ok).toBe(true);
  await stack.api("DELETE", `/api/layouts/${layout.id}`);
});

test("7 tabs in one browser all load", async ({ newPage }) => {
  test.setTimeout(60000);
  const first = await newPage();
  const ctx = first.context();
  const pages = [first];
  for (let i = 1; i < 7; i++) pages.push(await ctx.newPage());
  for (const p of pages) {
    await p.goto("/schedules.html", { timeout: 8000 });
    await expect(p.locator("#list")).toHaveAttribute("aria-busy", "false", { timeout: 8000 });
  }
});

test("live view handoff between two studio tabs", async ({ newPage, stack }) => {
  test.setTimeout(120000);
  const open = async () => {
    const p = await newPage();
    p.on("dialog", d => d.accept());
    await p.goto(`/studio.html?c=${stack.ctl.roof.id}`);
    await expect(p.locator("#status")).toContainText("300 LEDs", { timeout: 20000 });
    return p;
  };
  const frames = p => p.evaluate(() => new Promise(r => { let n = 0; const off = studioBuild.onLive(() => n++); setTimeout(() => { off(); r(n); }, 1500); }));
  const a = await open();
  await expect(a.locator("#livedot")).toHaveClass(/ok/, { timeout: 15000 });
  expect(await frames(a)).toBeGreaterThan(5);
  const b = await open();
  await expect(b.locator("#livedot")).toHaveClass(/ok/, { timeout: 15000 });
  expect(await frames(b)).toBeGreaterThan(5);
  // A noticed and offers to take it back
  await expect(a.locator("#livetake")).toBeVisible({ timeout: 20000 });
  expect(await frames(a)).toBe(0);
  // B closes: A takes the live view back by itself
  await b.close();
  await until(async () => (await frames(a)) > 5, { timeout: 30000, message: "A gets frames again" });
  // and "Watch here" works on demand
  const c = await open();
  await expect(a.locator("#livetake")).toBeVisible({ timeout: 20000 });
  await a.locator("#livetake").click();
  await until(async () => (await frames(a)) > 5, { timeout: 10000, message: "A after Watch here" });
  await c.close();
});
