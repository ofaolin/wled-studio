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

// ---------- pattern builder: Where / Result / Quick fill ----------
const where = page => page.locator("#pover"), result = page => page.locator("#pmode");
async function openBuilder(page) {
  await page.locator("#openpat").click();
  await expect(page.locator("#patdlg")).toBeVisible();
}

test("pattern builder: Where starts on a partial selected layer; Result follows Where unless you pick it", async ({ page, stack }) => {
  await openStudio(page, stack);
  await page.evaluate(() => { L = [newLayer(), newLayer({ start: 100, stop: 200 })]; focus = 1; checked.clear(); renderAll(); changed(); });
  await openBuilder(page);
  await expect(where(page)).toHaveValue("focus");
  await expect(where(page).locator('option[value="focus"]')).toHaveText(/LEDs 100–199/);
  await expect(result(page)).toHaveValue("add");
  await where(page).selectOption("all");
  await expect(result(page)).toHaveValue("replace");
  await where(page).selectOption("focus");
  await expect(result(page)).toHaveValue("add");
  // an explicit choice sticks while the builder is open
  await result(page).selectOption("replace");
  await where(page).selectOption("all");
  await where(page).selectOption("focus");
  await expect(result(page)).toHaveValue("replace");
  await page.locator("#closepat").click();
  // reopened on a whole-strip layer: the whole strip, Replace (the explicit choice was for that session)
  await page.evaluate(() => { focus = 0; renderAll(); });
  await openBuilder(page);
  await expect(where(page)).toHaveValue("all");
  await expect(result(page)).toHaveValue("replace");
  await page.locator("#closepat").click();
  // the selected layer's LEDs only, on top of the build
  await page.evaluate(() => { focus = 1; renderAll(); });
  await openBuilder(page);
  await page.evaluate(() => { colors = ["#ff0000", "#00ff00"]; cells = [0, 1, -1]; renderCells(); });
  await page.locator("#puse").click();
  await expect(page.locator("#patdlg")).toBeHidden();
  const layers = await page.evaluate(() => L.map(s => ({ start: s.start, stop: s.stop, grp: s.grp, spc: s.spc })));
  expect(layers.length).toBe(4);
  expect(layers.slice(2)).toEqual([{ start: 100, stop: 200, grp: 1, spc: 2 }, { start: 101, stop: 200, grp: 1, spc: 2 }]);
});

test("pattern builder: no Fill button, Quick fill redraws the boxes as you type", async ({ page, stack }) => {
  await openStudio(page, stack);
  await openBuilder(page);
  await expect(page.locator("#qfill")).toHaveCount(0);
  const n = await page.evaluate(() => { colors = ["#ff0000", "#00ff00", "#0000ff"]; renderPaints(); return colors.length; });
  await page.locator("#qw").fill("3");
  await expect(page.locator("#cells .cell")).toHaveCount(n * 3);
  await page.locator("#qg").fill("2");
  await expect(page.locator("#cells .cell")).toHaveCount(n * 5);
  await expect(page.locator("#cells .cell.offc")).toHaveCount(n * 2);
  await page.locator('[data-step="qw"][data-d="1"]').click();
  await expect(page.locator("#cells .cell")).toHaveCount(n * 6);
  // hand edits aren't overwritten when the field loses focus afterwards
  await page.locator("#qw").focus();
  await page.evaluate(() => { paint = -1; renderPaints(); });           // the eraser
  await page.locator('#cells .cell[data-c="0"]').click();
  await page.locator("#qw").blur();
  await expect(page.locator('#cells .cell[data-c="0"]')).toHaveClass(/offc/);
  await expect(page.locator("#cells .cell")).toHaveCount(n * 6);
  await page.locator("#closepat").click();
});

test("pattern builder: runs and sections from a layout; a section's ranges get the pattern", async ({ page, stack }) => {
  const cid = stack.ctl[KEY].id;
  const lay = await stack.api("POST", "/api/layouts", {
    name: "E2E Where",
    runs: [
      { id: "r1", name: "Roof left", controllerId: cid, start: 0, count: 150, points: [[0, 0], [500, 0]] },
      { id: "r2", name: "Roof right", controllerId: cid, start: 150, count: 150, points: [[500, 0], [1000, 0]] },
      { id: "r3", name: "Other controller", controllerId: stack.ctl.mtrx.id, start: 0, count: 256, points: [[0, 100], [500, 100]] },
    ],
    sections: [{ id: "s1", name: "Windows", color: "#ffcc00", controllerId: cid, ranges: [[200, 230], [10, 30]] }],
  });
  try {
    await openStudio(page, stack);
    await page.evaluate(() => { L = [newLayer({ col: [[0, 0, 255]] })]; focus = 0; checked.clear(); renderAll(); changed(); });
    await openBuilder(page);
    const runs = where(page).locator('optgroup[label="Runs · E2E Where"] option');
    await expect(runs).toHaveText(["Roof left · LEDs 0–149", "Roof right · LEDs 150–299"]);
    await expect(where(page).locator('optgroup[label="Sections · E2E Where"] option')).toHaveText(["Windows · LEDs 200–229, 10–29"]);
    await expect(where(page)).toHaveValue("all");
    await page.evaluate(() => { colors = ["#ff0000", "#00ff00"]; cells = [0, 1, -1]; renderCells(); });
    await where(page).selectOption(`s:${lay.id}:s1`);
    await expect(result(page)).toHaveValue("add");
    await expect(page.locator("#unitinfo")).toContainText("makes 4 layers");
    // the preview strip shows the whole strip: the pattern lit inside the section, the build dimmed outside it
    const px = await page.evaluate(() => {
      const cv = $("#tile"), ctx = cv.getContext("2d"), k = cv.width / COUNT, y = Math.round(4 * devicePixelRatio);
      const at = p => [...ctx.getImageData(Math.floor((p + .5) * k), y, 1, 1).data].slice(0, 3);
      return { in0: at(10), in1: at(11), off: at(12), out: at(100) };
    });
    expect(px.in0).toEqual([255, 0, 0]);
    expect(px.in1).toEqual([0, 255, 0]);
    expect(px.off).toEqual([0, 0, 255]);                     // the pattern's gap shows the build below
    expect(px.out[2]).toBeGreaterThan(0); expect(px.out[2]).toBeLessThan(255);   // outside: the build, dimmed
    await result(page).selectOption("replace");
    await page.locator("#puse").click();
    await expect(page.locator("#patdlg")).toBeHidden();
    await page.locator("#send").click();
    await expect(page.locator("#sendstate")).toContainText("The lights are showing your build");
    const segs = (await stack.emuState(KEY)).state.seg.filter(s => s.stop > s.start).map(s => ({ start: s.start, stop: s.stop, grp: s.grp, spc: s.spc }));
    expect(segs).toEqual([
      { start: 10, stop: 30, grp: 1, spc: 2 }, { start: 11, stop: 30, grp: 1, spc: 2 },
      { start: 200, stop: 230, grp: 1, spc: 2 }, { start: 201, stop: 230, grp: 1, spc: 2 },
    ]);
    // a run: one range; too many layers for the controller is refused with a warning
    await openBuilder(page);
    await where(page).selectOption(`r:${lay.id}:r2`);
    await expect(result(page)).toHaveValue("add");
    const max = await page.evaluate(() => MAXSEG);
    await page.evaluate(n => { colors = Array.from({ length: n }, (_, i) => "#" + (0x100000 + i * 4099).toString(16).slice(-6)); cells = colors.map((_, i) => i); renderCells(); }, max - 1);
    await expect(page.locator("#pmsg")).toContainText(`This controller allows ${max} layers`);
    await page.locator("#puse").click();
    await expect(status(page)).toContainText(`this controller allows ${max}`);
    await expect(page.locator("#patdlg")).toBeVisible();
    await page.locator("#closepat").click();
  } finally {
    await page.goto("about:blank");      // the studio's shape view would reload the deleted layout (404)
    await stack.api("DELETE", `/api/layouts/${lay.id}`);
  }
});
