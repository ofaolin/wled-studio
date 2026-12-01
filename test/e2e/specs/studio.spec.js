// Studio: build layers, pick an effect, send, scenes, playlists, custom effects,
// favorites; presets.json and the studio file stay valid after every write.
import { test, expect, until, presetsOk } from "../lib/fixtures.js";

test.describe.configure({ mode: "serial" });
const KEY = "roof";
let fxNames = [];

test.beforeAll(async ({ stack }) => {
  await stack.heal();
  fxNames = await (await fetch(stack.ctl[KEY].url + "/json/eff")).json();
});

async function openStudio(page, stack, key = KEY) {
  page.on("dialog", d => d.accept());
  await page.goto(`/studio.html?c=${stack.ctl[key].id}`);
  await expect(page.locator("#status")).toContainText(`${stack.ctl[key].leds} LEDs`, { timeout: 20000 });
  await page.waitForFunction(() => typeof started !== "undefined" && started === true, null, { timeout: 30000 });
}
const status = page => page.locator("#status");
const lockFree = async (stack, key = KEY) => { const t = stack.emuFile(key, "wled-studio.lock"); return t === null || t === "{}" || !(JSON.parse(t).until > Date.now()); };

test("build layers, pick an effect, send to the lights", async ({ page, stack }) => {
  await openStudio(page, stack);
  // start from a known build: one layer
  await page.evaluate(() => { L = [newLayer()]; focus = 0; renderAll(); changed(); });
  await page.locator("#add").click();
  await expect(page.locator("#layers .row")).toHaveCount(2);
  // second layer: LEDs 100-199, effect Rainbow
  await page.locator('#layers .row[data-i="1"] .edit').click();
  const dlg = page.locator("#laydlg");
  await expect(dlg).toBeVisible();
  await dlg.locator('[data-k="start"]').fill("100");
  await dlg.locator('[data-k="start"]').press("Tab");
  await dlg.locator('[data-k="last"]').fill("199");
  await dlg.locator('[data-k="last"]').press("Tab");
  await page.locator("#laydone").click();
  await page.locator('#editor [data-act="pickfx"]').click();
  await expect(page.locator("#fxdlg")).toBeVisible();
  await page.locator("#fxsearch").fill("rainbow");
  await page.locator("#fxlist .fxi .nm", { hasText: /^Rainbow$/ }).click();
  await page.locator("#fxdone").click();
  await expect(page.locator('#layers .row[data-i="1"] .meta')).toContainText("Rainbow");
  await expect(page.locator("#sendstate")).toContainText("Not sent");
  await page.locator("#send").click();
  await expect(page.locator("#sendstate")).toContainText("The lights are showing your build");
  const st = (await stack.emuState(KEY)).state;
  const segs = st.seg.filter(s => s.stop > s.start);
  expect(segs.length).toBe(2);
  expect(segs[1]).toMatchObject({ start: 100, stop: 200, fx: fxNames.indexOf("Rainbow") });
  expect(st.on).toBe(true);
});

test("save the build as a scene; presets.json stays valid", async ({ page, stack }) => {
  await openStudio(page, stack);
  await page.locator('[data-lib="scenes"]').click();
  await page.locator("#scname").fill("E2E Scene A");
  await page.locator("#scsave").click();
  await expect(status(page)).toHaveText("Saved scene E2E Scene A", { timeout: 30000 });
  const file = await presetsOk(stack, KEY);
  const [id, p] = Object.entries(file).find(([, v]) => v.n === "E2E Scene A") || [];
  expect(id, "scene saved").toBeTruthy();
  expect(p.seg.filter(s => (s.stop ?? 0) > (s.start ?? 0)).length).toBe(2);
  await expect(page.locator("#scenes .row .nm", { hasText: "E2E Scene A" })).toBeVisible();
  await until(() => lockFree(stack), { message: "lock released" });
  // a second scene, then show the first one
  await page.locator("#scname").fill("E2E Scene B");
  await page.locator("#scsave").click();
  await expect(status(page)).toHaveText("Saved scene E2E Scene B", { timeout: 30000 });
  const file2 = await presetsOk(stack, KEY);
  expect(Object.values(file2).filter(v => /^E2E Scene [AB]$/.test(v.n)).length).toBe(2);
  await page.locator("#scenes .row", { hasText: "E2E Scene A" }).locator('[data-act="play"]').click();
  await until(async () => (await stack.emuState(KEY)).state.ps === +id, { message: "scene A playing" });
});

test("playlist: build, play now, save, play saved", async ({ page, stack }) => {
  await openStudio(page, stack);
  await page.locator('[data-lib="playlists"]').click();
  await page.locator("#plname").fill("E2E Playlist");
  await page.locator("#pladd").click();
  await page.locator("#pladd").click();
  await expect(page.locator("#plrows .pl-row")).toHaveCount(2);
  const file = await presetsOk(stack, KEY);
  const a = +Object.entries(file).find(([, v]) => v.n === "E2E Scene A")[0], b = +Object.entries(file).find(([, v]) => v.n === "E2E Scene B")[0];
  await page.locator('#plrows .pl-row[data-i="0"] select').selectOption(String(a));
  await page.locator('#plrows .pl-row[data-i="1"] select').selectOption(String(b));
  await page.locator('#plrows .pl-row[data-i="0"] [data-k="dur"]').fill("2");
  await page.locator("#plplay").click();
  await expect(status(page)).toHaveText("Playing playlist");
  await until(async () => (await stack.emuState(KEY)).playlist?.len === 2, { message: "unsaved playlist running" });
  await page.locator("#plsave").click();
  await expect(status(page)).toHaveText("Saved playlist E2E Playlist", { timeout: 30000 });
  const f2 = await presetsOk(stack, KEY);
  const [pid, pl] = Object.entries(f2).find(([, v]) => v.n === "E2E Playlist");
  expect(pl.playlist.ps).toEqual([a, b]);
  expect(pl.playlist.dur[0]).toBe(20);
  await page.locator("#playlists .row", { hasText: "E2E Playlist" }).locator('[data-act="play"]').click();
  await until(async () => (await stack.emuState(KEY)).playlist?.id === +pid, { message: "saved playlist running" });
  await until(() => lockFree(stack), { message: "lock released" });
});

test("custom effect: save, play, delete", async ({ page, stack }) => {
  await openStudio(page, stack);
  await page.locator("#openeff").click();
  await expect(page.locator("#effdlg")).toBeVisible();
  await page.locator("#effname").fill("E2E Effect");
  await page.locator("#e-block").fill("6");
  await page.locator("#e-block").press("Tab");
  await page.locator("#effsave").click();
  await expect(status(page)).toContainText("Saved E2E Effect", { timeout: 45000 });
  await page.locator("#effclose").click();
  const file = await presetsOk(stack, KEY);
  const [plId, pl] = Object.entries(file).find(([, v]) => v.n === "E2E Effect");
  expect(pl.playlist.ps.length).toBeGreaterThan(1);
  for (const id of pl.playlist.ps) expect(file[id]?.n, `frame ${id}`).toMatch(/^E2E Effect · \d+$/);
  // the studio file lists it (written through /upload, under the lock)
  await until(() => { const t = stack.emuFile(KEY, "wled-studio.json"); return t && JSON.parse(t).effects?.some(e => e.pl === +plId); }, { message: "effect in wled-studio.json" });
  await page.locator('[data-lib="effects"]').click();
  const row = page.locator(`#efflist .row[data-pl="${plId}"]`);
  await row.locator('[data-act="play"]').click();
  await until(async () => (await stack.emuState(KEY)).playlist?.id === +plId, { message: "effect playing" });
  await expect(row.locator(".playing")).toBeVisible();
  await row.locator('[data-act="prev"]').click();
  await expect(page.locator("#prevnote")).toHaveText("Previewing E2E Effect");
  await page.locator("#prevstop").click();
  await row.locator('[data-act="del"]').click();
  await expect(status(page)).toHaveText("Deleted E2E Effect", { timeout: 45000 });
  const f2 = await presetsOk(stack, KEY);
  expect(f2[plId]).toBeUndefined();
  for (const id of pl.playlist.ps) expect(f2[id]).toBeUndefined();
  expect(Object.values(f2).filter(v => v.n === "E2E Scene A").length).toBe(1);   // nothing else lost
  await until(() => { const t = stack.emuFile(KEY, "wled-studio.json"); return t && !JSON.parse(t).effects.some(e => e.pl === +plId); }, { message: "effect gone from wled-studio.json" });
  // the backup the studio keeps before rewriting presets is valid JSON
  JSON.parse(stack.emuFile(KEY, "wled-studio-presets-backup.json"));
});

test("favorite effects are written to the studio file", async ({ page, stack }) => {
  await openStudio(page, stack);
  await page.locator('#editor [data-act="pickfx"]').click();
  await page.locator("#fxsearch").fill("rainbow");
  const it = page.locator("#fxlist .fxi", { has: page.locator(".nm", { hasText: /^Rainbow$/ }) });
  await it.locator("[data-star]").click();
  await page.locator("#fxdone").click();
  const rb = fxNames.indexOf("Rainbow");
  await until(() => { const t = stack.emuFile(KEY, "wled-studio.json"); return t && JSON.parse(t).favFx.includes(rb); }, { message: "favorite saved" });
  await until(() => lockFree(stack), { message: "lock released" });
});

test("delete scenes; reload shows the same library", async ({ page, stack }) => {
  await openStudio(page, stack);
  await page.locator('[data-lib="scenes"]').click();
  await page.locator("#scenes .row", { hasText: "E2E Scene B" }).locator('[data-act="del"]').click();
  await expect(status(page)).toHaveText("Deleted E2E Scene B", { timeout: 30000 });
  const f = await presetsOk(stack, KEY);
  expect(Object.values(f).some(v => v.n === "E2E Scene B")).toBe(false);
  expect(Object.values(f).some(v => v.n === "E2E Scene A")).toBe(true);
  await page.reload();
  await expect(page.locator("#status")).toContainText("300 LEDs", { timeout: 20000 });
  await page.locator('[data-lib="scenes"]').click();
  await expect(page.locator("#scenes .row .nm", { hasText: "E2E Scene A" })).toBeVisible();
  await expect(page.locator("#scenes .row .nm", { hasText: "E2E Scene B" })).toHaveCount(0);
});

test("controller switcher and the matrix controller", async ({ page, stack }) => {
  await openStudio(page, stack, "mtrx");
  await expect(page.locator("#ctlname")).toHaveText("Matrix");
  await page.getByRole("button", { name: /Switch controller/ }).click();
  await page.getByRole("menuitem", { name: "Roofline" }).click();
  await expect(page).toHaveURL(/c=c_roof/);
  await expect(page.locator("#status")).toContainText("300 LEDs", { timeout: 20000 });
});
