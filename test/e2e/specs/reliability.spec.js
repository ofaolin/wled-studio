// Hostile conditions on a private stack: a flaky controller, a controller that
// dies and comes back, an outlet switched off behind the studio's back, Home
// Assistant down, the server restarting under open pages.
import { test, expect, useStack, waitDashboard, card, until, sleep } from "../lib/fixtures.js";
import { HA_TOKEN } from "../lib/stack.js";

test.describe.configure({ mode: "serial" });
const S = useStack("reliability");
test.beforeEach(async ({ guard }) => { guard.allowNetwork(); await S.stack.heal(); });

const haService = (stack, svc, entity) => fetch(`${stack.ha.url}/api/services/switch/${svc}`, {
  method: "POST", headers: { authorization: "Bearer " + HA_TOKEN, "content-type": "application/json" }, body: JSON.stringify({ entity_id: entity }),
});
// watch a page's own requests to one controller (HTTP through /c/<id>/ and websocket opens)
function countRequests(page, id) {
  const c = { http: 0, ws: 0, list: [] };
  page.on("request", r => { if (r.url().includes(`/c/${id}/`)) { c.http++; c.list.push(r.url().replace(/^https?:\/\/[^/]+/, "")); } });
  page.on("websocket", ws => { if (ws.url().includes(`/c/${id}/ws`)) c.ws++; });
  return c;
}
async function studio(page, stack, key) {
  page.on("dialog", d => d.accept());
  await page.goto(`/studio.html?c=${stack.ctl[key].id}`);
  await expect(page.locator("#status")).toContainText(`${stack.ctl[key].leds} LEDs`, { timeout: 30000 });
  await page.waitForFunction(() => typeof started !== "undefined" && started === true, null, { timeout: 45000 });
}

test("flaky controller: never shown offline while it answers, studio stays usable", async ({ page, newPage, stack }) => {
  test.setTimeout(180000);
  const p = stack.ctl.prch;
  // the server's view: the flaky porch must not flap to offline (it answers, slowly or busy)
  const flips = [];
  const es = await newPage();
  await es.goto("/");
  await waitDashboard(es);
  const el = card(es, p.id);
  await expect(el.locator(".ctl-state b")).toHaveText(/^(On|Off)$/, { timeout: 30000 });
  await es.exposeFunction("__flip", s => flips.push(s));
  await es.evaluate(id => import("/js/sse.js").then(m => m.subscribe("status", s => { if (s.id === id && !s.online) window.__flip(s.error || "offline"); })), p.id);
  // the studio on it: 12 sends in a row, each must finish (retries hidden from the user)
  await studio(page, stack, "prch");
  const times = [];
  for (let i = 0; i < 12; i++) {
    const col = [i * 20, 255 - i * 20, 90];
    await page.evaluate(c => { L = [newLayer({ col: [c] })]; focus = 0; renderAll(); changed(); }, col);
    const t0 = Date.now();
    await page.locator("#send").click();
    await expect(page.locator("#sendstate")).toContainText("The lights are showing your build", { timeout: 20000 });
    times.push(Date.now() - t0);
    const seg = (await stack.emuState("prch")).state.seg[0];
    expect(seg.col[0].slice(0, 3)).toEqual(col);
  }
  // keep watching the status for a while (polls every 5-10 s; ~15 % of them get a 503)
  await sleep(25000);
  const st = await stack.emuState("prch");
  console.log(`flaky porch: sends ${times.join("/")} ms; emulator ${st.stats.requests} requests, ${st.stats.errors503} 503s, ${st.stats.refused} refused; offline flips: ${flips.length}`);
  expect(flips, "the porch was shown offline although it was answering").toEqual([]);
  await expect(el.locator(".ctl-state b")).toHaveText("On");
  expect(Math.max(...times)).toBeLessThan(15000);
});

test("controller dies mid-session and comes back: pages recover without a reload", async ({ page, newPage, stack }) => {
  test.setTimeout(120000);
  const m = stack.ctl.mtrx;
  const dash = await newPage();
  await dash.goto("/");
  await waitDashboard(dash);
  await expect(card(dash, m.id).locator(".ctl-state b")).toHaveText("On", { timeout: 20000 });
  await studio(page, stack, "mtrx");
  await expect(page.locator("#livedot")).toHaveClass(/ok/, { timeout: 15000 });
  await stack.killEmu("mtrx");
  const t0 = Date.now();
  await expect(card(dash, m.id).locator(".ctl-state b")).toHaveText("Offline", { timeout: 20000 });
  const detect = Date.now() - t0;
  await expect(page.locator("#livenote")).toHaveText(/reconnecting/, { timeout: 10000 });
  // a send while it's dead: a clear error, quickly, and the page keeps working
  await page.evaluate(() => { L = [newLayer({ col: [[255, 0, 0]] })]; focus = 0; renderAll(); changed(); });
  const s0 = Date.now();
  await page.locator("#send").click();
  await expect(page.locator("#status")).toContainText("Couldn't send", { timeout: 30000 });
  const failMs = Date.now() - s0;
  await stack.startEmu("mtrx");
  const t1 = Date.now();
  await expect(card(dash, m.id).locator(".ctl-state b")).toHaveText("On", { timeout: 20000 });
  const back = Date.now() - t1;
  await expect(page.locator("#livedot")).toHaveClass(/ok/, { timeout: 20000 });
  await page.locator("#send").click();
  await expect(page.locator("#sendstate")).toContainText("The lights are showing your build", { timeout: 20000 });
  expect((await stack.emuState("mtrx")).state.seg[0].col[0].slice(0, 3)).toEqual([255, 0, 0]);
  console.log(`controller death: detected offline after ${detect} ms, failed send took ${failMs} ms, back online after ${back} ms`);
  expect(failMs).toBeLessThan(25000);
});

test("outlet switched off elsewhere: powered-off UI, no request storm", async ({ page, newPage, stack }) => {
  test.setTimeout(120000);
  const r = stack.ctl.roof;
  const dash = await newPage();
  const dCount = countRequests(dash, r.id);
  await dash.goto("/");
  await waitDashboard(dash);
  await expect(card(dash, r.id).locator(".ctl-state b")).toHaveText("On", { timeout: 20000 });
  const sCount = countRequests(page, r.id);
  await studio(page, stack, "roof");
  const lay = await newPage();
  const lCount = countRequests(lay, r.id);
  await stack.api("POST", "/api/layouts", { name: "storm", runs: [{ controllerId: r.id, start: 0, count: 300, points: [[0, 0], [1000, 0]] }] });
  await lay.goto("/layout.html");
  await lay.waitForFunction(() => !!window.__layoutEditor?.S.layout);
  await lay.locator('#modeSeg [data-mode="live"]').click();
  await sleep(2000);
  // unplugged by someone else (Home Assistant app, a wall switch)
  await haService(stack, "turn_off", r.outlet);
  await expect(card(dash, r.id).locator(".ctl-state b")).toHaveText("Powered off", { timeout: 15000 });
  await expect(card(dash, r.id).locator(".ctl-chips")).toContainText("Outlet off");
  const base = { d: dCount.http + dCount.ws, s: sCount.http + sCount.ws, l: lCount.http + lCount.ws };
  await stack.resetEmuStats("roof");
  const WINDOW = 30000;
  await sleep(WINDOW);
  const d = dCount.http + dCount.ws - base.d, s = sCount.http + sCount.ws - base.s, l = lCount.http + lCount.ws - base.l;
  const emu = (await stack.emuState("roof")).stats;
  console.log(`outlet off for ${WINDOW / 1000} s: browser → /c/${r.id}: dashboard ${d}, studio ${s} (${sCount.list.slice(-5).join(" ")}), layout ${l}; emulator saw ${emu.whileOff} attempts while unplugged`);
  // a request every few seconds per page is fine; a storm is not
  expect(d + s + l).toBeLessThan(40);
  expect(emu.whileOff).toBeLessThan(10);       // the server answers "powered off" itself
  // the studio's live strip shows it lost the lights (its status line doesn't say "powered off": reported)
  await expect(page.locator("#livenote")).toHaveText(/reconnecting/, { timeout: 10000 });
  // switching it back on from the dashboard works and the pages recover
  await card(dash, r.id).getByRole("switch", { name: `Power ${r.name}` }).click();
  await expect(card(dash, r.id).locator(".ctl-state b")).toHaveText("On", { timeout: 30000 });
  await expect(page.locator("#livedot")).toHaveClass(/ok/, { timeout: 30000 });
  for (const l of (await stack.api("GET", "/api/layouts")).layouts) await stack.api("DELETE", `/api/layouts/${l.id}`);
});

test("Home Assistant unreachable: outlets show unavailable, power gives a clear error, recovers", async ({ page, stack }) => {
  test.setTimeout(120000);
  const r = stack.ctl.roof;
  await page.goto("/");
  await waitDashboard(page);
  await expect(card(page, r.id).locator(".ctl-chips")).toContainText("Outlet on", { timeout: 20000 });
  await stack.killHa();
  await expect(card(page, r.id).locator(".ctl-chips")).toContainText("Outlet unavailable", { timeout: 20000 });
  // the controller itself still answers: it stays usable
  await expect(card(page, r.id).locator(".ctl-state b")).toHaveText("On");
  const sw = card(page, r.id).getByRole("switch", { name: `Power ${r.name}` });
  const t0 = Date.now();
  await sw.click();      // off: WLED off works, the outlet can't be switched → error toast
  await expect(page.locator(".toast[data-kind='error']", { hasText: r.name })).toBeVisible({ timeout: 30000 });
  const ms = Date.now() - t0;
  console.log(`power off with HA down: error after ${ms} ms: ${await page.locator(".toast[data-kind='error']").first().textContent()}`);
  expect(ms).toBeLessThan(25000);
  await stack.startHa();
  await expect(card(page, r.id).locator(".ctl-chips")).toContainText(/Outlet (on|off)/, { timeout: 20000 });
  await stack.heal();
  await sw.click({ trial: true });
  await expect(sw).toBeEnabled({ timeout: 20000 });
});

test("server restart under open pages: SSE and websockets reconnect, no reload", async ({ page, newPage, stack }) => {
  test.setTimeout(120000);
  const dash = await newPage();
  await dash.goto("/");
  await waitDashboard(dash);
  await expect(dash.locator(".conn .conn-text")).toHaveText("Live");
  await studio(page, stack, "mtrx");
  await expect(page.locator("#livedot")).toHaveClass(/ok/, { timeout: 15000 });
  const sched = await newPage();
  await sched.goto("/schedules.html");
  await expect(sched.locator("#list")).toHaveAttribute("aria-busy", "false");
  await stack.stopServer();
  // (EventSource keeps retrying on its own, so the indicator stays "Connecting…" rather than "Offline": reported)
  await expect(dash.locator(".conn .conn-text")).toHaveText(/Offline|Connecting/, { timeout: 15000 });
  await expect(page.locator("#livenote")).toHaveText(/reconnecting/, { timeout: 15000 });
  await sleep(3000);
  await stack.startServer();
  const t0 = Date.now();
  await expect(dash.locator(".conn .conn-text")).toHaveText("Live", { timeout: 40000 });
  const sseBack = Date.now() - t0;
  await expect(page.locator("#livedot")).toHaveClass(/ok/, { timeout: 30000 });
  const wsBack = Date.now() - t0;
  // changes made after the restart show up live on every open page
  await stack.api("PATCH", `/api/controllers/${stack.ctl.prch.id}`, { name: "Porch (renamed)" });
  await expect(card(dash, stack.ctl.prch.id).locator(".ctl-name")).toHaveText("Porch (renamed)", { timeout: 10000 });
  await stack.api("POST", "/api/schedules", { name: "after restart", controllers: [stack.ctl.prch.id], trigger: { type: "time", time: "04:04" }, action: { type: "brightness", bri: 5 } });
  await expect(sched.locator("#list")).toContainText("after restart", { timeout: 10000 });
  await stack.api("PATCH", `/api/controllers/${stack.ctl.prch.id}`, { name: "Porch" });
  // the studio still sends
  await page.evaluate(() => { L = [newLayer({ col: [[1, 2, 3]] })]; focus = 0; renderAll(); changed(); });
  await page.locator("#send").click();
  await expect(page.locator("#sendstate")).toContainText("The lights are showing your build", { timeout: 20000 });
  console.log(`server restart: SSE back after ${sseBack} ms, studio live view after ${wsBack} ms`);
});

test("server killed hard (SIGKILL) keeps its data", async ({ stack }) => {
  const before = await stack.api("GET", "/api/controllers");
  await stack.api("POST", "/api/schedules", { name: "survives kill", controllers: [stack.ctl.prch.id], trigger: { type: "time", time: "05:05" }, action: { type: "brightness", bri: 5 } });
  await stack.stopServer("SIGKILL");
  await stack.startServer();
  expect(await stack.api("GET", "/api/controllers")).toEqual(before);
  expect((await stack.api("GET", "/api/schedules")).schedules.some(s => s.name === "survives kill")).toBe(true);
  const h = await stack.api("GET", "/api/health");
  expect(h.ok).toBe(true);
  expect(h.warnings).toBeUndefined();
});
