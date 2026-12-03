// Controllers: add (probe), edit, reorder, delete — from the dashboard and settings.
import { test, expect, waitDashboard, card, until } from "../lib/fixtures.js";
import { startEmulator } from "../../../emu/wled-emu.js";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

test.describe.configure({ mode: "serial" });

let extra = null;   // a 4th virtual controller, started in-process for this file
test.beforeAll(async () => {
  for (let tries = 0; !extra && tries < 20; tries++) {
    try { extra = await startEmulator({ port: 14000 + Math.floor(Math.random() * 999), name: "Garage", leds: 42, dataDir: fs.mkdtempSync(path.join(os.tmpdir(), "e2e-garage-")) }); } catch {}
  }
});
test.afterAll(async ({ stack }) => {
  // leave the shared stack as it was, even when a test above failed half way
  for (const c of (await stack.api("GET", "/api/controllers")).controllers)
    if (extra && c.host === `127.0.0.1:${extra.port}`) await stack.api("DELETE", `/api/controllers/${c.id}`);
  await extra?.close();
});

test("add a controller: probe shows what answered, then it appears on the dashboard", async ({ page, stack }) => {
  // adding lives in Settings (the dashboard header has no Add button)
  await page.goto("/settings.html#controllers");
  await page.locator("#controllers").getByRole("button", { name: "Add controller" }).click();
  const dlg = page.getByRole("dialog", { name: "Add a controller" });
  await expect(dlg).toBeVisible();
  // discovery finds nothing in the test environment and says so
  await expect(dlg.locator("[data-found]")).toContainText(/None found|already added/);
  // a wrong address first: a clear error, no hang
  await dlg.getByLabel("Address").fill("127.0.0.1:1");
  await dlg.getByRole("button", { name: "Check" }).click();
  await expect(dlg.locator("[data-probe-result] .callout-bad")).toBeVisible({ timeout: 15000 });
  // the real one
  await dlg.getByLabel("Address").fill(`http://127.0.0.1:${extra.port}/`);
  await dlg.getByRole("button", { name: "Check" }).click();
  await expect(dlg.locator("[data-probe-result] .callout-good")).toContainText("Garage");
  await expect(dlg.locator("[data-probe-result] .callout-good")).toContainText("42 LEDs");
  await expect(dlg.getByLabel("Name")).toHaveValue("Garage");
  await dlg.getByRole("button", { name: "Add controller" }).click();
  await expect(dlg).toBeHidden();
  const list = (await stack.api("GET", "/api/controllers")).controllers;
  const added = list.find(c => c.host === `127.0.0.1:${extra.port}`);
  expect(added, "saved with a normalized host").toBeTruthy();
  expect(added.outlet).toBeNull();
  await page.goto("/");
  await waitDashboard(page);
  await expect(card(page, added.id).locator(".ctl-state b")).toHaveText(/^(On|Off)$/, { timeout: 20000 });
  await expect(card(page, added.id)).toContainText("42 LEDs");
});

test("edit a controller: rename, color, outlet from the entity picker", async ({ page, stack }) => {
  const added = (await stack.api("GET", "/api/controllers")).controllers.find(c => c.name === "Garage");
  await page.goto("/settings.html");
  const row = page.locator(`.ctl-row[data-id="${added.id}"]`);
  await expect(row).toContainText("Online", { timeout: 20000 });
  await row.getByRole("button", { name: "Edit Garage" }).click();
  const dlg = page.getByRole("dialog", { name: "Edit controller" });
  await dlg.getByLabel("Name").fill("Garage door");
  await dlg.getByRole("radio", { name: "#ef5b6b" }).click();
  await dlg.getByRole("switch", { name: "Use a smart outlet" }).check();
  const sel = dlg.getByLabel("Home Assistant entity");
  await expect(sel.locator("option", { hasText: "switch.spare_outlet" })).toHaveCount(1, { timeout: 15000 });
  await sel.selectOption("switch.spare_outlet");
  await dlg.getByRole("button", { name: "Save changes" }).click();
  await expect(dlg).toBeHidden();
  await expect(row).toContainText("Garage door");
  await expect(row).toContainText("switch.spare_outlet");
  const c = (await stack.api("GET", `/api/controllers/${added.id}`));
  expect(c).toMatchObject({ name: "Garage door", color: "#ef5b6b", outlet: { entity_id: "switch.spare_outlet" } });
  // and back to no outlet
  await row.getByRole("button", { name: "Edit Garage door" }).click();
  await dlg.getByRole("switch", { name: "Use a smart outlet" }).uncheck();
  await dlg.getByRole("button", { name: "Save changes" }).click();
  await expect(dlg).toBeHidden();
  await until(async () => (await stack.api("GET", `/api/controllers/${added.id}`)).outlet === null, { message: "outlet removed" });
});

test("reorder with the arrow buttons; the dashboard follows live", async ({ page, newPage, stack }) => {
  const dash = await newPage();
  await dash.goto("/");
  await waitDashboard(dash);
  await page.goto("/settings.html");
  const before = (await stack.api("GET", "/api/controllers")).controllers.map(c => c.id);
  const last = before[before.length - 1];
  const name = (await stack.api("GET", `/api/controllers/${last}`)).name;
  await page.getByRole("button", { name: `Move ${name} up` }).click();
  await until(async () => { const ids = (await stack.api("GET", "/api/controllers")).controllers.map(c => c.id); return ids.indexOf(last) === before.length - 2; }, { message: "moved up on the server" });
  await expect(page.locator(".ctl-row").nth(before.length - 2)).toHaveAttribute("data-id", last);
  await expect(dash.locator("#cards .ctl-card").nth(before.length - 2)).toHaveAttribute("data-id", last);
  await page.getByRole("button", { name: `Move ${name} down` }).click();
  await until(async () => (await stack.api("GET", "/api/controllers")).controllers.map(c => c.id).join() === before.join(), { message: "order restored" });
  await expect(dash.locator("#cards .ctl-card").nth(before.length - 1)).toHaveAttribute("data-id", last);
});

test("delete a controller; it leaves the dashboard and schedules", async ({ page, newPage, stack, guard }) => {
  // the open dashboard may be fetching the card's scenes at the moment it's deleted: that one 404 is expected
  guard.allow(/status of 404/);
  const g = (await stack.api("GET", "/api/controllers")).controllers.find(c => c.name === "Garage door");
  const sched = await stack.api("POST", "/api/schedules", { name: "Garage test", controllers: [g.id, stack.ctl.roof.id], trigger: { type: "time", time: "03:00" }, action: { type: "brightness", bri: 10 } });
  const dash = await newPage();
  await dash.goto("/");
  await expect(card(dash, g.id)).toBeVisible();
  await page.goto("/settings.html");
  await page.getByRole("button", { name: "Remove Garage door" }).click();
  await page.getByRole("dialog", { name: "Remove Garage door?" }).getByRole("button", { name: "Remove" }).click();
  await expect(page.locator(`.ctl-row[data-id="${g.id}"]`)).toHaveCount(0);
  await expect(card(dash, g.id)).toHaveCount(0);
  const s = await stack.api("GET", `/api/schedules/${sched.id}`);
  expect(s.controllers).toEqual([stack.ctl.roof.id]);
  await stack.api("DELETE", `/api/schedules/${sched.id}`);
});
