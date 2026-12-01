// Schedules: create (time / sun / season), run now, a schedule one minute
// ahead really fires on the server, upcoming list, log, pause, delete.
import { test, expect, until } from "../lib/fixtures.js";

test.describe.configure({ mode: "serial" });
test.beforeAll(async ({ stack }) => {
  await stack.heal();
  for (const s of (await stack.api("GET", "/api/schedules")).schedules) await stack.api("DELETE", `/api/schedules/${s.id}`);
});

const hhmm = d => String(d.getHours()).padStart(2, "0") + ":" + String(d.getMinutes()).padStart(2, "0");
async function newSchedule(page) {
  await page.getByRole("button", { name: "New schedule" }).first().click();
  const d = page.getByRole("dialog", { name: "New schedule" });
  await expect(d).toBeVisible();
  return d;
}
async function pickOnly(d, names, all) {
  for (const n of all) {
    const chip = d.locator(".ctl-pick [data-ctl]", { hasText: n });
    const on = (await chip.getAttribute("aria-pressed")) === "true";
    if (on !== names.includes(n)) await chip.click();
  }
}

test("time schedule with season, weekdays, brightness action", async ({ page, stack }) => {
  await page.goto("/schedules.html");
  await expect(page.locator("#list")).toHaveAttribute("aria-busy", "false");
  const d = await newSchedule(page);
  await d.getByLabel("Name").fill("Holiday evenings");
  await pickOnly(d, ["Roofline", "Matrix"], ["Roofline", "Matrix", "Porch"]);
  await d.locator('[data-trig] [data-v="time"]').click();
  await d.getByLabel("Time").fill("18:45");
  await d.getByRole("button", { name: "Weekdays" }).click();
  await d.getByRole("switch", { name: "Only part of the year" }).check();
  await d.locator("[data-from-m]").selectOption("11");
  await d.locator("[data-from-d]").fill("15");
  await d.locator("[data-to-m]").selectOption("1");
  await d.locator("[data-to-d]").fill("10");
  await d.locator('[data-act] [data-v="brightness"]').click();
  await expect(d.locator("[data-preview]")).toContainText("Roofline, Matrix");
  await d.getByRole("button", { name: "Create schedule" }).click();
  await expect(d).toBeHidden();
  const s = (await stack.api("GET", "/api/schedules")).schedules.find(x => x.name === "Holiday evenings");
  expect(s).toMatchObject({ enabled: true, controllers: [stack.ctl.roof.id, stack.ctl.mtrx.id], trigger: { type: "time", time: "18:45", days: [1, 2, 3, 4, 5] },
    season: { from: "11-15", to: "01-10" }, action: { type: "brightness" } });
  await expect(page.locator(`.sched-item[data-id="${s.id}"]`)).toContainText("Holiday evenings");
});

test("sunset schedule with an offset; needs the location", async ({ page, stack }) => {
  await page.goto("/schedules.html");
  const d = await newSchedule(page);
  await d.getByLabel("Name").fill("Dusk on");
  await d.locator('[data-trig] [data-v="sunset"]').click();
  await d.getByLabel("Offset in minutes").fill("15");
  await d.getByLabel("Before or after").selectOption("-1");
  await d.locator('[data-act] [data-v="on"]').click();
  await d.getByRole("button", { name: "Create schedule" }).click();
  await expect(d).toBeHidden();
  const s = (await stack.api("GET", "/api/schedules")).schedules.find(x => x.name === "Dusk on");
  expect(s.trigger).toMatchObject({ type: "sun", event: "sunset", offsetMin: -15 });
  expect(s.action).toEqual({ type: "power", on: true });
  // upcoming: 7 days of sunsets in the week strip and the API
  const { next } = await stack.api("GET", "/api/schedules/upcoming?days=7");
  expect(next.filter(n => n.scheduleId === s.id).length).toBeGreaterThanOrEqual(6);
  await expect(page.locator("#week .week-ev[aria-label^='Dusk on']").first()).toBeVisible();
  await expect(page.locator(`.sched-item[data-id="${s.id}"]`)).toContainText("Next");
});

test("run now: the action reaches the controllers and is logged", async ({ page, stack }) => {
  await page.goto("/schedules.html");
  const s = (await stack.api("GET", "/api/schedules")).schedules.find(x => x.name === "Holiday evenings");
  const item = page.locator(`.sched-item[data-id="${s.id}"]`);
  await item.getByRole("button", { name: "Run now" }).click();
  await expect(page.locator(".toast", { hasText: "Ran “Holiday evenings”" })).toBeVisible({ timeout: 40000 });
  for (const k of ["roof", "mtrx"]) expect((await stack.emuState(k)).state.bri).toBe(s.action.bri);
  await expect(page.locator("#log")).toContainText('Ran "Holiday evenings"');
  await expect(item).toContainText("Last ran");
});

test("a schedule one minute ahead fires by itself", async ({ page, stack }) => {
  test.setTimeout(150000);
  await page.goto("/schedules.html");
  let at = new Date(Date.now() + 60000);
  if (at.getSeconds() > 50) at = new Date(at.getTime() + 15000);   // keep clear of the minute boundary while typing
  const d = await newSchedule(page);
  await d.getByLabel("Name").fill("One minute ahead");
  await pickOnly(d, ["Matrix"], ["Roofline", "Matrix", "Porch"]);
  await d.locator('[data-trig] [data-v="time"]').click();
  await d.getByLabel("Time").fill(hhmm(at));
  await d.locator('[data-act] [data-v="brightness"]').click();
  await d.getByLabel("Brightness").fill("77");
  await d.getByRole("button", { name: "Create schedule" }).click();
  await expect(d).toBeHidden();
  const s = (await stack.api("GET", "/api/schedules")).schedules.find(x => x.name === "One minute ahead");
  expect(s.action.bri).toBe(77);
  const { next } = await stack.api("GET", "/api/schedules/upcoming?days=1");
  expect(next.find(n => n.scheduleId === s.id)?.at.slice(0, 16)).toBe(new Date(at.getFullYear(), at.getMonth(), at.getDate(), at.getHours(), at.getMinutes()).toISOString().slice(0, 16));
  // the page updates by itself (SSE) when it ran
  const item = page.locator(`.sched-item[data-id="${s.id}"]`);
  await expect(item).toContainText("Last ran", { timeout: 130000 });
  expect((await stack.emuState("mtrx")).state.bri).toBe(77);
  const { entries } = await stack.api("GET", "/api/log?limit=20");
  expect(entries.some(e => e.scheduleId === s.id && e.ok && /^Schedule "One minute ahead"/.test(e.msg))).toBe(true);
  // no double run
  const runs = (await stack.api("GET", "/api/log?limit=100")).entries.filter(e => e.scheduleId === s.id).length;
  expect(runs).toBe(1);
});

test("pause, edit, delete", async ({ page, stack }) => {
  await page.goto("/schedules.html");
  const s = (await stack.api("GET", "/api/schedules")).schedules.find(x => x.name === "Dusk on");
  const item = page.locator(`.sched-item[data-id="${s.id}"]`);
  await item.getByRole("switch").uncheck();
  await until(async () => (await stack.api("GET", `/api/schedules/${s.id}`)).enabled === false, { message: "paused" });
  await expect(item).toContainText("Paused");
  await item.getByRole("button", { name: "Edit Dusk on" }).click();
  const d = page.getByRole("dialog", { name: "Edit schedule" });
  await d.getByLabel("Name").fill("Dusk on (edited)");
  await d.getByRole("button", { name: "Save" }).click();
  await expect(d).toBeHidden();
  await expect(page.locator(`.sched-item[data-id="${s.id}"]`)).toContainText("Dusk on (edited)");
  const e = await stack.api("GET", `/api/schedules/${s.id}`);
  expect(e).toMatchObject({ name: "Dusk on (edited)", enabled: false, trigger: s.trigger });
  await page.locator(`.sched-item[data-id="${s.id}"]`).getByRole("button", { name: "Edit Dusk on (edited)" }).click();
  await d.getByRole("button", { name: "Delete" }).click();
  await page.getByRole("dialog", { name: "Delete schedule?" }).getByRole("button", { name: "Delete" }).click();
  await expect(page.locator(`.sched-item[data-id="${s.id}"]`)).toHaveCount(0);
  await expect(stack.api("GET", `/api/schedules/${s.id}`)).rejects.toThrow(/404/);
});

test("dashboard shows what's coming up", async ({ page, stack }) => {
  await page.goto("/");
  await expect(page.locator("#upcoming")).toContainText("Holiday evenings", { timeout: 15000 }).catch(async () => {
    // outside the holiday season / on a weekend the time schedule has nothing this week: check the API agrees
    const { next } = await stack.api("GET", "/api/schedules/upcoming?days=7");
    const s = (await stack.api("GET", "/api/schedules")).schedules.find(x => x.name === "Holiday evenings");
    expect(next.some(n => n.scheduleId === s.id)).toBe(false);
  });
  await expect(page.locator("#activity")).toContainText(/Ran "Holiday evenings"|Schedule "One minute ahead"/);
});
