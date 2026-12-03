// Home Assistant devices (lights, Govee segments, plugs, toggles, fans) end to
// end: dashboard cards → the mock Home Assistant's state and service calls, live
// updates from HA, the add / edit dialog, All on / off, schedules with device
// targets and the light action, Settings → Devices, the setup wizard step.
// Screenshots at 1440×900 and 390×844: out/screens/devices-*.png
import fs from "node:fs";
import path from "node:path";
import { test, expect, useStack, until, sleep } from "../lib/fixtures.js";
import { OUT } from "../lib/stack.js";

test.describe.configure({ mode: "serial" });
const S = useStack("devices");
const SHOTS = path.join(OUT, "screens");
fs.mkdirSync(SHOTS, { recursive: true });

const ent = id => S.stack.haEntity(id);
const attr = async (id, k) => (await ent(id)).attributes?.[k];
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const devCard = (page, id) => page.locator(`.dev-card[data-id="${id}"]`);
const BLUE = [0, 60, 255], PURPLE = [150, 0, 255];

async function shots(page, name, { el } = {}) {
  const vp = page.viewportSize();
  for (const [w, h] of [[1440, 900], [390, 844]]) {
    await page.setViewportSize({ width: w, height: h });
    await page.waitForTimeout(200);
    if (el) { await el.scrollIntoViewIfNeeded(); await page.screenshot({ path: path.join(SHOTS, `devices-${name}-${w}.png`) }); }
    else await page.screenshot({ path: path.join(SHOTS, `devices-${name}-${w}.png`), fullPage: true });
  }
  await page.setViewportSize(vp);
}
async function dashboard(page) {
  await page.goto("/");
  await expect(page.locator("#dev-cards .dev-card")).toHaveCount(4);
  for (const id of ["d_prch", "d_segs", "d_lamp", "d_plug"]) await expect(devCard(page, id).locator(".dev-state b")).toHaveText(/^(On|Off)/);
}

test("dashboard: a card per device, in the saved order, with the right controls", async ({ page }) => {
  await dashboard(page);
  expect(await page.locator("#dev-cards .dev-card .dev-name").allTextContents()).toEqual(["Porch strip", "Govee strip", "Hue lamp", "Patio plug"]);
  const strip = devCard(page, "d_prch");
  await expect(strip.locator(".dev-state b")).toHaveText("On · 78%");
  await expect(strip.getByRole("slider", { name: /^Brightness/ })).toBeVisible();
  await expect(strip.getByRole("slider", { name: /^White temperature/ })).toBeVisible();
  await expect(strip.getByRole("button", { name: "Blue" })).toBeVisible();
  await expect(strip.getByRole("combobox", { name: /Effect or scene/ })).toBeVisible();
  // white-only lamp: brightness + white, no colors or scenes
  const lamp = devCard(page, "d_lamp");
  await expect(lamp.locator(".dev-state b")).toHaveText("Off");
  await expect(lamp.getByRole("slider", { name: /^White temperature/ })).toBeVisible();
  await expect(lamp.locator(".dev-colors")).toBeHidden();
  await expect(lamp.locator(".dev-fx")).toBeHidden();
  // segments: one chip per part, shortened names
  await expect(devCard(page, "d_segs").locator(".part-chip")).toHaveText(["All", "Segment 1", "Segment 2", "Segment 3"]);
  // a plug: just the switch
  const plug = devCard(page, "d_plug");
  await expect(plug.getByRole("switch", { name: "Power Patio plug" })).not.toBeChecked();
  await expect(plug.locator(".dev-body")).toBeHidden();
  await shots(page, "dashboard");
  await shots(page, "dashboard-cards", { el: page.locator("#dev-sec") });
});

test("light card: power, brightness, color, white, scene drive Home Assistant", async ({ page }) => {
  await dashboard(page);
  const card = devCard(page, "d_prch"), E = "light.govee_porch_strip";
  const sw = card.getByRole("switch", { name: "Power Porch strip" });
  await sw.uncheck();
  await until(async () => (await ent(E)).state === "off", { message: "strip off in HA" });
  await expect(card.locator(".dev-state b")).toHaveText("Off");
  await sw.check();
  await until(async () => (await ent(E)).state === "on", { message: "strip on in HA" });

  await card.getByRole("slider", { name: /^Brightness/ }).fill("128");
  await until(async () => (await attr(E, "brightness")) === 128, { message: "brightness 128" });
  await expect(card.locator(".dev-state b")).toHaveText("On · 50%");

  await card.getByRole("button", { name: "Blue" }).click();
  await until(async () => same(await attr(E, "rgb_color"), BLUE), { message: "blue" });
  await expect(card.getByRole("button", { name: "Blue" })).toHaveAttribute("aria-pressed", "true");

  await card.getByRole("slider", { name: /^White temperature/ }).fill("3000");
  await until(async () => (await attr(E, "color_temp_kelvin")) === 3000, { message: "3000 K" });

  await card.getByRole("combobox", { name: /Effect or scene/ }).selectOption("Aurora");
  await until(async () => (await attr(E, "effect")) === "Aurora", { message: "Aurora scene" });
  await expect(card.locator(".dev-state b")).toContainText("Aurora");
  const call = (await S.stack.haCalls()).filter(c => c.service === "light.turn_on").at(-1);
  expect(call.data?.effect ?? call.effect).toBe("Aurora");
});

test("sliders don't flood Home Assistant while dragging; the last value wins", async ({ page }) => {
  await dashboard(page);
  const E = "light.govee_porch_strip", before = (await S.stack.haCalls()).length;
  await devCard(page, "d_prch").getByRole("slider", { name: /^Brightness/ }).evaluate(async el => {
    for (let v = 40; v <= 240; v += 5) { el.value = v; el.dispatchEvent(new Event("input", { bubbles: true })); await new Promise(r => setTimeout(r, 16)); }
    el.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await until(async () => (await attr(E, "brightness")) === 240, { message: "final brightness 240" });
  await sleep(800);
  const sent = (await S.stack.haCalls()).slice(before).filter(c => [].concat(c.entity_id).includes(E));
  expect(sent.length, "HA calls for 41 slider steps").toBeLessThanOrEqual(6);
});

test("live: changes made in Home Assistant show up on the cards", async ({ page }) => {
  await dashboard(page);
  const lamp = devCard(page, "d_lamp"), plug = devCard(page, "d_plug");
  await S.stack.haState("light.hue_lamp", "on", { brightness: 255, color_mode: "color_temp", color_temp_kelvin: 4000 });
  await expect(lamp.locator(".dev-state b")).toHaveText("On · 100%");
  await expect(lamp.getByRole("switch", { name: "Power Hue lamp" })).toBeChecked();
  await S.stack.haState("switch.patio_plug", "on");
  await expect(plug.getByRole("switch", { name: "Power Patio plug" })).toBeChecked();
  await expect(plug.locator(".dev-state b")).toHaveText("On");
  await S.stack.haState("switch.patio_plug", "unavailable");
  await expect(plug).toContainText("Unavailable in Home Assistant");
  await expect(plug.getByRole("switch")).toBeDisabled();
  await S.stack.haState("switch.patio_plug", "off");
  await expect(plug.getByRole("switch")).toBeEnabled();
  await expect(plug.locator(".dev-state b")).toHaveText("Off");
});

test("Govee segments: change one part, then all of them", async ({ page }) => {
  await dashboard(page);
  const card = devCard(page, "d_segs"), seg = n => `light.govee_strip_seg_${n}`;
  const rgb1 = await attr(seg(1), "rgb_color");
  await card.getByRole("button", { name: "Segment 2" }).click();
  await expect(card.getByRole("button", { name: "Segment 2" })).toHaveAttribute("aria-pressed", "true");
  await card.getByRole("button", { name: "Blue" }).click();
  await until(async () => same(await attr(seg(2), "rgb_color"), BLUE), { message: "segment 2 blue" });
  expect(await attr(seg(1), "rgb_color")).toEqual(rgb1);
  const last = (await S.stack.haCalls()).at(-1);
  expect([].concat(last.entity_id)).toEqual([seg(2)]);
  // a part's own switch
  await card.getByRole("switch", { name: "Power Segment 2" }).uncheck();
  await until(async () => (await ent(seg(2))).state === "off", { message: "segment 2 off" });
  expect((await ent(seg(1))).state).toBe("on");
  await expect(card.locator(".dev-state b")).toContainText("2 of 3 on");
  await card.getByRole("button", { name: "All" }).click();
  await card.getByRole("button", { name: "Purple" }).click();
  await until(async () => { for (const n of [1, 2, 3]) if (!same(await attr(seg(n), "rgb_color"), PURPLE)) return false; return true; }, { message: "every segment purple" });
  // a color set spreads over the parts
  const set = card.locator("[data-spread]").first();
  if (await set.count()) {
    const cols = (await set.getAttribute("data-spread")).split(",");
    await set.click();
    const hex = a => "#" + a.map(v => v.toString(16).padStart(2, "0")).join("");
    await until(async () => hex(await attr(seg(1), "rgb_color")) === cols[0] && hex(await attr(seg(2), "rgb_color")) === cols[1 % cols.length], { message: "set spread over the segments" });
  }
  await shots(page, "segments", { el: card });
});

test("add a light, a group of segments and a switch with the dialog", async ({ page }) => {
  await dashboard(page);
  await page.locator("#dev-sec").getByRole("button", { name: "Add device" }).click();
  const d = page.getByRole("dialog", { name: "Add a device" });
  await expect(d.locator(".ent-row").first()).toBeVisible();
  // nothing chosen yet
  await d.getByRole("button", { name: "Add device" }).click();
  await expect(d.locator("[data-err]")).toHaveText(/Choose at least one/);
  // search + domain filters
  await d.getByLabel("Search Home Assistant entities").fill("porch light");
  await expect(d.locator(".ent-row")).toHaveCount(1);
  await d.getByLabel("Search Home Assistant entities").fill("");
  await d.getByRole("button", { name: "Fans" }).click();
  await expect(d.locator(".ent-row")).toHaveCount(1);
  await expect(d.locator(".ent-row")).toContainText("Porch Fan");
  await d.getByRole("button", { name: "All", exact: true }).click();
  // the Govee segments are offered as one device
  await expect(d.locator(".ent-group")).toContainText("Govee H6199 Strip");
  await shots(page, "add-dialog");
  await d.locator(".ent-row", { hasText: "light.porch_light" }).locator("input").check();
  await expect(d.getByLabel("Name")).toHaveValue("Porch Light");
  await d.getByLabel("Name").fill("Front door light");
  await d.getByRole("button", { name: "Add device" }).click();
  await expect(d).toBeHidden();
  await expect(page.locator("#dev-cards .dev-card", { hasText: "Front door light" })).toBeVisible();
  let devs = (await S.stack.api("GET", "/api/devices")).devices;
  const front = devs.find(x => x.name === "Front door light");
  expect(front.entities).toEqual(["light.porch_light"]);
  // a toggle from the card
  const fc = devCard(page, front.id);
  const on0 = (await ent("light.porch_light")).state === "on";
  await fc.getByRole("switch").click();
  await until(async () => ((await ent("light.porch_light")).state === "on") !== on0, { message: "porch light toggled" });

  // group of segments
  await page.locator("#dev-sec").getByRole("button", { name: "Add device" }).click();
  await d.getByRole("button", { name: /Add all 3 as one device/ }).click();
  await expect(d.getByLabel("Name")).toHaveValue("Govee H6199 Strip");
  await expect(d.locator("[data-count]")).toContainText("3 selected");
  await d.getByLabel("Name").fill("Strip copy");
  await d.getByRole("button", { name: "Add device" }).click();
  await expect(d).toBeHidden();
  devs = (await S.stack.api("GET", "/api/devices")).devices;
  expect(devs.find(x => x.name === "Strip copy").entities).toEqual(["light.govee_strip_seg_1", "light.govee_strip_seg_2", "light.govee_strip_seg_3"]);
  await expect(devCard(page, devs.find(x => x.name === "Strip copy").id).locator(".part-chip")).toHaveCount(4);

  // a fan, from Settings
  await page.goto("/settings.html#devices");
  await page.locator("#devices").getByRole("button", { name: "Add device" }).click();
  await d.getByRole("button", { name: "Fans" }).click();
  await d.locator(".ent-row", { hasText: "fan.porch_fan" }).locator("input").check();
  await d.getByRole("button", { name: "Add device" }).click();
  await expect(d).toBeHidden();
  await expect(page.locator("#dev-list")).toContainText("Porch Fan");
  devs = (await S.stack.api("GET", "/api/devices")).devices;
  const fan = devs.find(x => x.entities[0] === "fan.porch_fan");
  await page.goto("/");
  await devCard(page, fan.id).getByRole("switch", { name: "Power Porch Fan" }).check();
  await until(async () => (await ent("fan.porch_fan")).state === "on", { message: "fan on" });
  // edit: rename through the card's edit button
  await devCard(page, fan.id).hover();
  await devCard(page, fan.id).getByRole("button", { name: "Edit Porch Fan" }).click();
  const ed = page.getByRole("dialog", { name: "Edit device" });
  await ed.getByLabel("Name").fill("Ceiling fan");
  await ed.getByRole("button", { name: "Save changes" }).click();
  await expect(devCard(page, fan.id).locator(".dev-name")).toHaveText("Ceiling fan");
  // clean up the extras
  for (const x of (await S.stack.api("GET", "/api/devices")).devices) if (!["d_prch", "d_segs", "d_lamp", "d_plug"].includes(x.id)) await S.stack.api("DELETE", `/api/devices/${x.id}`);
});

test("All off / All on include the devices", async ({ page }) => {
  await dashboard(page);
  await page.getByRole("button", { name: "All off" }).click();
  await expect(page.locator(".toast", { hasText: "Everything off" })).toBeVisible({ timeout: 40000 });
  for (const e of ["light.govee_porch_strip", "light.govee_strip_seg_1", "light.govee_strip_seg_3", "switch.patio_plug", "light.hue_lamp"])
    await until(async () => (await ent(e)).state === "off", { message: e + " off" });
  for (const id of ["d_prch", "d_segs", "d_plug"]) await expect(devCard(page, id).locator(".dev-state b")).toHaveText("Off");
  await page.getByRole("button", { name: "All on" }).click();
  await expect(page.locator(".toast", { hasText: "Everything on" })).toBeVisible({ timeout: 60000 });
  for (const e of ["light.govee_porch_strip", "switch.patio_plug", "light.hue_lamp"]) await until(async () => (await ent(e)).state === "on", { message: e + " on" });
});

test("schedules: device targets and the light action, run now", async ({ page }) => {
  await S.stack.haState("light.govee_porch_strip", "on", { color_mode: "rgb", rgb_color: [255, 0, 0], brightness: 255 });
  await page.goto("/schedules.html");
  await expect(page.locator("#list")).toHaveAttribute("aria-busy", "false");
  await page.getByRole("button", { name: "New schedule" }).first().click();
  const d = page.getByRole("dialog", { name: "New schedule" });
  await d.getByLabel("Name").fill("Porch glow");
  // targets grouped: controllers, then devices
  await expect(d.locator(".pick-group-l")).toHaveText(["WLED controllers", "Home Assistant devices"]);
  for (const b of await d.locator(".ctl-pick [data-ctl][aria-pressed=true]").all()) await b.click();
  // nothing chosen
  await d.getByRole("button", { name: "Create schedule" }).click();
  await expect(d.locator("[data-err]")).toHaveText("Choose at least one controller or device.");
  await d.locator("[data-dev=d_prch]").click();
  await d.locator("[data-dev=d_segs]").click();
  // presets are WLED only
  await d.locator('[data-act] [data-v="preset"]').click();
  await expect(d.locator("[data-act-hint]")).toContainText("WLED only");
  await d.getByRole("button", { name: "Create schedule" }).click();
  await expect(d.locator("[data-err]")).toContainText("Presets play on WLED controllers");
  // the light action: color + dim
  await d.locator('[data-act] [data-v="light"]').click();
  await d.locator("[data-lmode] [data-m=color]").click();
  await d.locator(".light-colors").getByRole("button", { name: "Blue" }).click();
  await d.getByLabel("Dim to").check();
  await d.getByLabel("Dim level").fill("128");
  await expect(d.locator("[data-preview]")).toContainText("Porch strip, Govee strip");
  await expect(d.locator("[data-preview]")).toContainText("color blue at 50%");
  // mixed targets: a controller is skipped by the light action, and that's said
  await d.locator(".ctl-pick [data-ctl]").first().click();
  await expect(d.locator("[data-act-hint]")).toContainText("Home Assistant lights only");
  await d.locator(".ctl-pick [data-ctl]").first().click();
  await shots(page, "schedule-editor", { el: d.locator("[data-light-f]") });
  await d.getByRole("button", { name: "Create schedule" }).click();
  await expect(d).toBeHidden();
  const s = (await S.stack.api("GET", "/api/schedules")).schedules.find(x => x.name === "Porch glow");
  expect(s.devices).toEqual(["d_prch", "d_segs"]);
  expect(s.controllers).toEqual([]);
  expect(s.action).toEqual({ type: "light", rgb: BLUE, bri: 128 });
  const item = page.locator(`.sched-item[data-id="${s.id}"]`);
  await expect(item).toContainText("Porch strip + Govee strip");
  await expect(item).toContainText("Color blue at 50%");
  await item.getByRole("button", { name: "Run now" }).click();
  await expect(page.locator(".toast", { hasText: "Ran “Porch glow”" })).toBeVisible({ timeout: 30000 });
  await until(async () => same(await attr("light.govee_porch_strip", "rgb_color"), BLUE) && (await attr("light.govee_porch_strip", "brightness")) === 128, { message: "strip blue at 128" });
  await until(async () => same(await attr("light.govee_strip_seg_3", "rgb_color"), BLUE), { message: "segment 3 blue" });
  await expect(page.locator("#log")).toContainText("Porch glow");

  // scene from the chosen lights' effect lists, editing the schedule
  await item.getByRole("button", { name: "Edit Porch glow" }).click();
  const e = page.getByRole("dialog", { name: "Edit schedule" });
  await expect(e.locator('[data-act] [data-v="light"]')).toHaveAttribute("aria-pressed", "true");
  await e.locator("[data-lmode] [data-m=effect]").click();
  await e.getByLabel("Scene or effect").selectOption("Christmas");
  await e.getByRole("button", { name: "Save" }).click();
  await expect(e).toBeHidden();
  await until(async () => (await S.stack.api("GET", "/api/schedules")).schedules.find(x => x.id === s.id).action.effect === "Christmas", { message: "scene saved" });
  await page.locator(`.sched-item[data-id="${s.id}"]`).getByRole("button", { name: "Run now" }).click();
  await until(async () => (await attr("light.govee_porch_strip", "effect")) === "Christmas", { message: "Christmas scene" });

  // power for a mix of controllers and devices
  await page.getByRole("button", { name: "New schedule" }).first().click();
  await d.getByLabel("Name").fill("Plug at dusk");
  await d.locator("[data-dev=d_plug]").click();
  await d.locator('[data-act] [data-v="on"]').click();
  await expect(d.locator("[data-act-hint]")).toContainText("Home Assistant: turns it on");
  await d.getByRole("button", { name: "Create schedule" }).click();
  await expect(d).toBeHidden();
  const p = (await S.stack.api("GET", "/api/schedules")).schedules.find(x => x.name === "Plug at dusk");
  expect(p.devices).toContain("d_plug");
  await S.stack.haState("switch.patio_plug", "off");
  await page.locator(`.sched-item[data-id="${p.id}"]`).getByRole("button", { name: "Run now" }).click();
  await until(async () => (await ent("switch.patio_plug")).state === "on", { message: "plug on by schedule" });
  // the dashboard's "Coming up" marks device targets
  await page.goto("/");
  await expect(page.locator("#upcoming")).toContainText(/Porch glow|Plug at dusk/);
});

test("settings: list, reorder, delete takes the device out of schedules", async ({ page }) => {
  const sch = await S.stack.api("POST", "/api/schedules", { name: "Lamp at night", enabled: true, controllers: ["c_roof"], devices: ["d_lamp", "d_plug"],
    trigger: { type: "time", time: "21:00", days: [0, 1, 2, 3, 4, 5, 6] }, action: { type: "power", on: true } });
  await page.goto("/settings.html#devices");
  const list = page.locator("#dev-list");
  await expect(list.locator(".dev-row")).toHaveCount(4);
  await expect(list.locator(".dev-row", { hasText: "Govee strip" })).toContainText("3 entities");
  await expect(list.locator(".dev-row", { hasText: "Hue lamp" })).toContainText("schedule");
  await shots(page, "settings", { el: page.locator("#devices") });
  // reorder with the arrow buttons
  await list.getByRole("button", { name: "Move Patio plug up" }).click();
  await until(async () => same((await S.stack.api("GET", "/api/devices")).devices.sort((a, b) => a.order - b.order).map(x => x.id), ["d_prch", "d_segs", "d_plug", "d_lamp"]), { message: "reordered" });
  await page.goto("/");
  await expect(page.locator("#dev-cards .dev-card .dev-name")).toHaveText(["Porch strip", "Govee strip", "Patio plug", "Hue lamp"]);
  await page.goto("/settings.html#devices");
  // delete: the confirm says which schedules lose it
  await list.getByRole("button", { name: "Remove Hue lamp" }).click();
  const c = page.getByRole("dialog", { name: "Remove Hue lamp?" });
  await expect(c).toContainText("“Lamp at night”");
  await c.getByRole("button", { name: "Remove" }).click();
  await expect(list.locator(".dev-row")).toHaveCount(3);
  await until(async () => same((await S.stack.api("GET", "/api/schedules")).schedules.find(x => x.id === sch.id).devices, ["d_plug"]), { message: "lamp out of the schedule" });
  expect((await S.stack.api("GET", "/api/devices")).devices.map(x => x.id)).not.toContain("d_lamp");
});

test("setup wizard: the optional “Other lights & devices” step", async ({ page }) => {
  await page.goto("/setup.html?step=devices");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Other lights & devices");
  await expect(page.locator(".setup-step")).toHaveCount(8);
  await expect(page.locator(".setup-step[data-state=current]")).toContainText("Other devices");
  await until(async () => (await S.stack.api("GET", "/api/settings")).setupStep === "devices", { message: "step saved" });
  const ha = page.locator("[data-ha-list]");
  await expect(ha).toContainText("Porch Fan");
  // controller outlets aren't offered
  await expect(ha).not.toContainText("switch.roofline_outlet");
  await shots(page, "wizard");
  await ha.getByRole("button", { name: "Add Porch Fan" }).click();
  const d = page.getByRole("dialog", { name: "Add a device" });
  await expect(d.getByLabel("Name")).toHaveValue("Porch Fan");
  await expect(d.locator(".ent-row", { hasText: "fan.porch_fan" }).locator("input")).toBeChecked();
  await d.getByRole("button", { name: "Add device" }).click();
  await expect(d).toBeHidden();
  await expect(page.locator("[data-dev-mine]")).toContainText("Porch Fan");
  await expect(ha).not.toContainText("Porch Fan");
  await page.locator("[data-next]").click();
  await expect(page).toHaveURL(/step=location/);
  // the summary counts devices
  await page.goto("/setup.html?step=done");
  await expect(page.locator("[data-summary] .setup-sum", { hasText: "Devices" }).locator("b")).toHaveText("4");
  await until(async () => (await S.stack.api("GET", "/api/settings")).onboarded === true, { message: "onboarded" });
});
