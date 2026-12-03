// Home Assistant devices: CRUD, status mapping, commands, live updates over the
// mock's WebSocket, reconnect, polling fallback, HA down/slow, schedules.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { createHaMock } from "../../emu/ha-mock.js";
import { entityStatus, entitySupports } from "../lib/ha.js";
import { planEntity, validateCommand } from "../lib/devices.js";
import { startApp, fakeWled, api, request, delay, deadPort } from "./helpers.js";

const TOKEN = "devices-secret-token-0042";
const SEGS = ["light.govee_strip_seg_1", "light.govee_strip_seg_2", "light.govee_strip_seg_3"];
let ha, haBase, studio, sse, wled;

// Node 20 has no global WebSocket: the server only polls there
const HAS_WS = typeof globalThis.WebSocket === "function";
const NO_WS = !HAS_WS && "no global WebSocket in this Node version";
const liveOpts = { haLivePollMs: 300, haLiveOptions: { backoffMs: [100, 200, 300], pingMs: 400, pongTimeoutMs: 300 } };

async function until(fn, { timeout = 3000, step = 20, message = "condition" } = {}) {
  const t0 = Date.now();
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() - t0 > timeout) throw new Error(`timed out waiting for ${message}`);
    await delay(step);
  }
}

// Collects SSE events from /api/events.
function sseClient(base) {
  const events = [];
  let raw = "";
  const waiters = new Set();
  const req = http.get(base + "/api/events", { agent: false }, res => {
    let buf = "";
    res.on("data", d => {
      buf += d; raw += d;
      let i;
      while ((i = buf.indexOf("\n\n")) >= 0) {
        const block = buf.slice(0, i); buf = buf.slice(i + 2);
        const ev = /^event: (.*)$/m.exec(block)?.[1], data = /^data: (.*)$/m.exec(block)?.[1];
        if (ev) { const e = { ev, data: JSON.parse(data), at: Date.now() }; events.push(e); for (const w of waiters) w(); }
      }
    });
  });
  req.on("error", () => {});
  return {
    events, get raw() { return raw; },
    close() { req.destroy(); },
    // resolves with the first event (after index `from`) matching `pred`
    wait(pred, timeout = 3000, from = 0) {
      return new Promise((resolve, reject) => {
        const check = () => { const e = events.slice(from).find(pred); if (e) { waiters.delete(check); clearTimeout(t); resolve(e); } };
        const t = setTimeout(() => { waiters.delete(check); reject(new Error("no matching SSE event within " + timeout + " ms")); }, timeout);
        waiters.add(check);
        check();
      });
    },
  };
}

before(async () => {
  ha = createHaMock({ token: TOKEN, demo: true, links: { "switch.tree_outlet": "http://127.0.0.1:1" } });
  haBase = `http://127.0.0.1:${await ha.listen(0, "127.0.0.1")}`;
  wled = await fakeWled().listen();
  studio = await startApp(liveOpts);
  await api(studio.base, "/api/settings", "PUT", { ha: { url: haBase, token: TOKEN } });
  await until(() => studio.app.live.mode === (HAS_WS ? "live" : "polling"), { message: "live HA connection" });
  sse = sseClient(studio.base);
  await sse.wait(e => e.ev === "hello");
});
after(async () => { sse?.close(); await studio.close(); await ha.close(); await wled.close(); });

const post = (p, b) => api(studio.base, p, "POST", b);
const newDevice = async (name, entities, extra = {}) => { const r = await post("/api/devices", { name, entities, ...extra }); assert.equal(r.status, 201, r.text()); return r.json(); };
const callsSince = n => ha.calls.slice(n);

test("CRUD, validation, reorder, devices SSE", async () => {
  const bad = [
    {}, { name: "x" }, { name: "", entities: ["light.hue_lamp"] }, { name: "x", entities: [] },
    { name: "x", entities: ["sensor.temp"] }, { name: "x", entities: ["light.Bad-Id"] }, { name: "x", entities: "light.hue_lamp" },
    { name: "x", entities: Array.from({ length: 17 }, (_, i) => `light.l${i}`) },
    { name: "x", entities: ["light.hue_lamp"], color: "red" },
    { name: "x", entities: ["light.does_not_exist"] },          // HA is reachable and doesn't know it
  ];
  for (const b of bad) {
    const r = await post("/api/devices", b);
    assert.equal(r.status, 400, JSON.stringify(b));
    assert.ok(r.json().error, "has a message");
  }
  assert.match((await post("/api/devices", { name: "x", entities: ["light.does_not_exist"] })).json().error, /Home Assistant has no entity light\.does_not_exist/);
  const n0 = sse.events.length;
  const a = await newDevice("Porch strip", ["light.govee_porch_strip", "light.govee_porch_strip"], { color: "#AABBCC" });
  assert.match(a.id, /^d_[a-z0-9]{4}$/);
  assert.deepEqual(a.entities, ["light.govee_porch_strip"], "deduped");
  assert.equal(a.color, "#aabbcc");
  await sse.wait(e => e.ev === "devices" && e.data.devices.some(d => d.id === a.id), 2000, n0);
  const b = await newDevice("Patio plug", ["switch.patio_plug"]);
  assert.match(b.color, /^#[0-9a-f]{6}$/);
  assert.deepEqual((await api(studio.base, "/api/devices")).json().devices.map(d => d.id).slice(-2), [a.id, b.id]);
  // patch
  const p = (await api(studio.base, `/api/devices/${a.id}`, "PATCH", { name: "  Porch  " })).json();
  assert.equal(p.name, "Porch");
  assert.deepEqual(p.entities, ["light.govee_porch_strip"]);
  assert.equal((await api(studio.base, `/api/devices/${a.id}`, "PATCH", { entities: [] })).status, 400);
  assert.equal((await api(studio.base, "/api/devices/d_nope", "PATCH", { name: "x" })).status, 404);
  assert.equal((await api(studio.base, "/api/devices/d_nope/command", "POST", { on: true })).status, 404);
  // reorder
  const ro = (await post("/api/devices/reorder", { ids: [b.id, a.id] })).json().devices;
  assert.deepEqual(ro.slice(0, 2).map(d => d.id), [b.id, a.id]);
  assert.equal((await post("/api/devices/reorder", { ids: "x" })).status, 400);
  assert.equal((await api(studio.base, `/api/devices/${a.id}`)).json().name, "Porch");
  // delete
  assert.equal((await api(studio.base, `/api/devices/${a.id}`, "DELETE")).status, 200);
  assert.equal((await api(studio.base, `/api/devices/${b.id}`, "DELETE")).status, 200);
  assert.equal((await api(studio.base, `/api/devices/${a.id}`)).status, 404);
  // persisted
  assert.ok(!studio.app.stores.devices.get().devices.some(d => d.id === a.id));
});

test("status mapping: Govee rgb+ct+scenes, segments, Hue ct-only, plug, input_boolean, fan", async () => {
  const strip = await newDevice("Govee", ["light.govee_porch_strip"]);
  const segs = await newDevice("Segments", SEGS);
  const hue = await newDevice("Hue", ["light.hue_lamp"]);
  const mixed = await newDevice("Mixed", ["switch.patio_plug", "input_boolean.holiday_mode", "fan.porch_fan"]);
  const all = (await api(studio.base, "/api/devices/status")).json();
  const s = all[strip.id];
  assert.equal(s.kind, "light");
  assert.equal(s.available, true);
  assert.equal(s.on, true);
  assert.ok(Date.parse(s.updatedAt));
  assert.deepEqual(s.entities[0].supports, { brightness: true, rgb: true, kelvin: true, effect: true });
  assert.deepEqual(s.entities[0].effect_list, ["Sunrise", "Aurora", "Christmas", "Rainbow"]);
  assert.equal(s.entities[0].brightness, 200);
  assert.deepEqual(s.entities[0].rgb, [255, 120, 40]);
  assert.equal(s.entities[0].min_kelvin, 2000);
  assert.equal(s.entities[0].max_kelvin, 9000);
  assert.equal(s.entities[0].name, "Govee Porch Strip");
  assert.equal(all[segs.id].entities.length, 3);
  assert.deepEqual(all[segs.id].entities.map(e => e.rgb), [[255, 0, 0], [0, 255, 0], [0, 0, 255]]);
  assert.deepEqual(all[segs.id].entities[0].supports, { brightness: true, rgb: true, kelvin: false, effect: false });
  const h = all[hue.id];
  assert.equal(h.on, false);
  assert.deepEqual(h.entities[0].supports, { brightness: true, rgb: false, kelvin: true, effect: false });
  assert.equal(h.entities[0].brightness, null);
  assert.equal(h.entities[0].min_kelvin, 2200);
  const m = all[mixed.id];
  assert.equal(m.kind, "switch");
  assert.equal(m.on, true, "on = any entity on (holiday_mode)");
  assert.deepEqual(m.entities.map(e => [e.entity_id, e.on]), [["switch.patio_plug", false], ["input_boolean.holiday_mode", true], ["fan.porch_fan", false]]);
  for (const e of m.entities) assert.deepEqual(e.supports, { brightness: false, rgb: false, kelvin: false, effect: false });
  assert.deepEqual((await api(studio.base, `/api/devices/${hue.id}/status`)).json().entities[0].entity_id, "light.hue_lamp");
  for (const d of [strip, segs, hue, mixed]) await api(studio.base, `/api/devices/${d.id}`, "DELETE");
});

test("entityStatus / entitySupports units: color modes, legacy attributes, unavailable, unknown", () => {
  const sup = modes => entitySupports("light.x", { supported_color_modes: modes });
  assert.deepEqual(sup(["onoff"]), { brightness: false, rgb: false, kelvin: false, effect: false });
  assert.deepEqual(sup(["brightness"]), { brightness: true, rgb: false, kelvin: false, effect: false });
  for (const m of ["rgb", "rgbw", "rgbww", "hs", "xy"]) assert.equal(sup([m]).rgb, true, m);
  assert.deepEqual(sup(["color_temp", "xy"]), { brightness: true, rgb: true, kelvin: true, effect: false });
  assert.equal(sup(["white", "color_temp"]).brightness, true);
  assert.equal(entitySupports("light.x", { supported_color_modes: ["rgb"], effect_list: [] }).effect, false);
  assert.equal(entitySupports("switch.x", { supported_color_modes: ["rgb"] }).rgb, false);
  // legacy (no color modes): supported_features bits, mireds
  const legacy = entityStatus("light.old", { state: "on", attributes: { supported_features: 1 | 2 | 16, brightness: 10, color_temp: 250, min_mireds: 153, max_mireds: 500 } });
  assert.deepEqual(legacy.supports, { brightness: true, rgb: true, kelvin: true, effect: false });
  assert.equal(legacy.kelvin, 4000);
  assert.equal(legacy.min_kelvin, 2000);
  assert.equal(legacy.max_kelvin, 6536);
  const un = entityStatus("light.x", { state: "unavailable", attributes: { friendly_name: "X" } });
  assert.equal(un.available, false); assert.equal(un.on, null); assert.equal(un.name, "X");
  const unk = entityStatus("switch.x", { state: "unknown", attributes: {} });
  assert.equal(unk.available, true); assert.equal(unk.on, null);
  const missing = entityStatus("switch.gone", null);
  assert.equal(missing.available, false); assert.equal(missing.state, "unavailable"); assert.equal(missing.name, "switch.gone");
  const off = entityStatus("light.x", { state: "off", attributes: { supported_color_modes: ["rgb"], brightness: 50, rgb_color: [1, 2, 3] } });
  assert.equal(off.brightness, null); assert.equal(off.rgb, null);
});

test("command planning: only supported attributes, brightness 0 = off, switches on/off", () => {
  const st = (id, attrs, state = "on") => entityStatus(id, { state, attributes: attrs });
  const govee = st("light.g", { supported_color_modes: ["color_temp", "rgb"], effect_list: ["Aurora"], min_color_temp_kelvin: 2000, max_color_temp_kelvin: 9000 });
  const hue = st("light.h", { supported_color_modes: ["color_temp"], min_color_temp_kelvin: 2200, max_color_temp_kelvin: 6500 });
  const onoff = st("light.o", { supported_color_modes: ["onoff"] });
  const seg = st("light.s", { supported_color_modes: ["rgb"] });
  const cmd = b => validateCommand(b);
  assert.deepEqual(planEntity("light.g", cmd({ rgb: [1, 2, 3], kelvin: 3000, effect: "Aurora", brightness: 9, transition: 1 }), govee),
    { domain: "light", service: "turn_on", data: { entity_id: "light.g", transition: 1, brightness: 9, rgb_color: [1, 2, 3], effect: "Aurora" } });
  assert.deepEqual(planEntity("light.g", cmd({ kelvin: 12000 }), govee).data, { entity_id: "light.g", color_temp_kelvin: 9000 });
  assert.deepEqual(planEntity("light.g", cmd({ effect: "Nope" }), govee).data, { entity_id: "light.g" }, "unknown effect ignored");
  assert.deepEqual(planEntity("light.h", cmd({ rgb: [1, 2, 3], kelvin: 1000, effect: "Aurora", brightness: 5 }), hue).data, { entity_id: "light.h", brightness: 5, color_temp_kelvin: 2200 });
  assert.deepEqual(planEntity("light.o", cmd({ rgb: [1, 2, 3], brightness: 5 }), onoff).data, { entity_id: "light.o" });
  const warm = planEntity("light.s", cmd({ kelvin: 2700 }), seg).data;
  assert.ok(Array.isArray(warm.rgb_color) && warm.rgb_color[0] === 255 && warm.rgb_color[2] < warm.rgb_color[1], "rgb-only: kelvin as a warm white rgb");
  assert.deepEqual(planEntity("light.g", cmd({ brightness: 0, transition: 2 }), govee), { domain: "light", service: "turn_off", data: { entity_id: "light.g", transition: 2 } });
  assert.deepEqual(planEntity("light.g", cmd({ on: false, rgb: [1, 1, 1] }), govee).service, "turn_off");
  const sw = st("switch.p", {});
  assert.deepEqual(planEntity("switch.p", cmd({ brightness: 128 }), sw), { domain: "switch", service: "turn_on", data: { entity_id: "switch.p" } });
  assert.deepEqual(planEntity("fan.f", cmd({ on: false }), st("fan.f", {})), { domain: "fan", service: "turn_off", data: { entity_id: "fan.f" } });
  assert.deepEqual(planEntity("input_boolean.b", cmd({ on: true, transition: 3 }), st("input_boolean.b", {})).data, { entity_id: "input_boolean.b" });
  for (const b of [{}, { on: "yes" }, { brightness: 256 }, { rgb: [1, 2] }, { rgb: [1, 2, 300] }, { kelvin: 500 }, { effect: "" }, { transition: -1, on: true }, { entity_id: "sensor.x", on: true }, null, []])
    assert.throws(() => validateCommand(b), e => e.status === 400, JSON.stringify(b));
});

test("commands reach Home Assistant with only supported attributes; result is the updated status", async () => {
  const strip = await newDevice("Govee", ["light.govee_porch_strip"]);
  const segs = await newDevice("Segments", SEGS);
  const hue = await newDevice("Hue", ["light.hue_lamp"]);
  const plug = await newDevice("Plug", ["switch.patio_plug", "fan.porch_fan"]);
  let n = ha.calls.length;
  let r = await post(`/api/devices/${strip.id}/command`, { rgb: [10, 20, 30], brightness: 77, effect: "Aurora", transition: 0.5 });
  assert.equal(r.status, 200, r.text());
  assert.deepEqual(callsSince(n).map(c => [c.service, c.entity_id, c.data]), [["light.turn_on", "light.govee_porch_strip", { transition: 0.5, brightness: 77, rgb_color: [10, 20, 30], effect: "Aurora" }]]);
  let s = r.json();
  assert.equal(s.on, true);
  assert.equal(s.entities[0].brightness, 77);
  assert.deepEqual(s.entities[0].rgb, [10, 20, 30]);
  assert.equal(s.entities[0].effect, "Aurora");

  n = ha.calls.length;
  r = await post(`/api/devices/${hue.id}/command`, { rgb: [255, 0, 0], kelvin: 2700, effect: "Aurora", brightness: 120 });
  assert.equal(r.status, 200, r.text());
  assert.deepEqual(callsSince(n).map(c => [c.service, c.data]), [["light.turn_on", { brightness: 120, color_temp_kelvin: 2700 }]]);
  assert.equal(r.json().entities[0].kelvin, 2700);
  assert.equal(r.json().on, true);

  // a segmented strip: one call for every segment; then a single segment
  n = ha.calls.length;
  r = await post(`/api/devices/${segs.id}/command`, { rgb: [0, 0, 0], brightness: 0 });
  assert.deepEqual(callsSince(n).map(c => `${c.service} ${c.entity_id}`), SEGS.map(e => `light.turn_off ${e}`));
  assert.equal(r.json().on, false);
  n = ha.calls.length;
  r = await post(`/api/devices/${segs.id}/command`, { entity_id: SEGS[1], rgb: [9, 9, 9] });
  assert.deepEqual(callsSince(n).map(c => [c.service, c.entity_id, c.data]), [["light.turn_on", SEGS[1], { rgb_color: [9, 9, 9] }]]);
  assert.deepEqual(r.json().entities.map(e => e.on), [false, true, false]);
  assert.equal(r.json().on, true);
  assert.equal((await post(`/api/devices/${segs.id}/command`, { entity_id: "light.hue_lamp", on: true })).status, 400);

  // switches + fans: turn_on/turn_off, light options ignored
  n = ha.calls.length;
  r = await post(`/api/devices/${plug.id}/command`, { on: true, rgb: [1, 2, 3], brightness: 50 });
  assert.deepEqual(callsSince(n).map(c => [c.service, c.entity_id, c.data]).sort(), [["fan.turn_on", "fan.porch_fan", {}], ["switch.turn_on", "switch.patio_plug", {}]]);
  assert.equal(r.json().on, true);
  n = ha.calls.length;
  r = await post(`/api/devices/${plug.id}/command`, { on: false });
  assert.deepEqual(callsSince(n).map(c => c.service).sort(), ["fan.turn_off", "switch.turn_off"]);
  assert.equal(r.json().on, false);
  assert.ok((await api(studio.base, "/api/log?limit=20")).json().entries.some(e => e.kind === "device" && e.deviceId === plug.id && /Plug turned off/.test(e.msg)));

  // HA error → 502 with a clear message
  await fetch(haBase + "/__mock/fail", { method: "POST", body: JSON.stringify({ status: 500, count: 1 }) });
  r = await post(`/api/devices/${plug.id}/command`, { on: true });
  assert.equal(r.status, 502);
  assert.match(r.json().error, /^Plug: .*Home Assistant answered HTTP 500/);
  for (const d of [strip, segs, hue, plug]) await api(studio.base, `/api/devices/${d.id}`, "DELETE");
});

test("live: a change in Home Assistant arrives as an SSE device event in < 1 s", { skip: NO_WS }, async () => {
  const d = await newDevice("Hue", ["light.hue_lamp"]);
  await delay(50);
  for (const [state, attrs] of [["on", { brightness: 33, color_mode: "color_temp", color_temp_kelvin: 3100 }], ["off", { brightness: null }]]) {
    const from = sse.events.length;
    const t0 = Date.now();
    await fetch(haBase + "/__mock/state", { method: "POST", body: JSON.stringify({ entity_id: "light.hue_lamp", state, attributes: attrs }) });
    const e = await sse.wait(x => x.ev === "device" && x.data.id === d.id && x.data.entities[0].state === state, 1000, from);
    assert.ok(e.at - t0 < 1000, `took ${e.at - t0} ms`);
    if (state === "on") { assert.equal(e.data.entities[0].brightness, 33); assert.equal(e.data.entities[0].kelvin, 3100); }
  }
  await api(studio.base, `/api/devices/${d.id}`, "DELETE");
});

test("live: controller outlets follow Home Assistant without waiting for the 30 s poll", { skip: NO_WS }, async () => {
  const c = (await post("/api/controllers", { name: "Tree", host: wled.host, outlet: { entity_id: "switch.tree_outlet" } })).json();
  const from = sse.events.length;
  await fetch(haBase + "/__mock/state", { method: "POST", body: JSON.stringify({ entity_id: "switch.tree_outlet", state: "off" }) });
  const e = await sse.wait(x => x.ev === "status" && x.data.id === c.id && x.data.outlet?.state === "off", 1000, from);
  assert.equal(e.data.power, "off");
  await fetch(haBase + "/__mock/state", { method: "POST", body: JSON.stringify({ entity_id: "switch.tree_outlet", state: "on" }) });
  await sse.wait(x => x.ev === "status" && x.data.id === c.id && x.data.outlet?.state === "on", 1000, from);
  await api(studio.base, `/api/controllers/${c.id}`, "DELETE");
});

test("live: reconnects after Home Assistant drops the socket", { skip: NO_WS }, async () => {
  const d = await newDevice("Plug", ["switch.patio_plug"]);
  ha.dropSockets();
  await until(() => studio.app.live.mode !== "live", { message: "noticed the drop" });
  assert.equal(studio.app.live.reachable, true, "still reachable (REST) meanwhile");
  await until(() => studio.app.live.mode === "live" && ha.clients.size === 1, { message: "reconnected" });
  const from = sse.events.length;
  await fetch(haBase + "/__mock/state", { method: "POST", body: JSON.stringify({ entity_id: "switch.patio_plug", state: "on" }) });
  await sse.wait(x => x.ev === "device" && x.data.id === d.id && x.data.on === true, 1000, from);
  // a socket that stops answering pings is replaced too
  ha.ws.pong = false;
  await until(() => studio.app.live.mode !== "live", { timeout: 3000, message: "ping timeout noticed" });
  ha.ws.pong = true;
  await until(() => studio.app.live.mode === "live", { message: "reconnected after ping timeout" });
  await api(studio.base, `/api/devices/${d.id}`, "DELETE");
});

test("polling fallback while the WebSocket is unavailable", { skip: NO_WS }, async () => {
  const d = await newDevice("Plug", ["switch.patio_plug"]);
  ha.ws.enabled = false;
  ha.dropSockets();
  await until(() => studio.app.live.mode === "polling", { message: "polling mode" });
  assert.equal((await api(studio.base, "/api/ha/status")).json().mode, "polling");
  const from = sse.events.length;
  await fetch(haBase + "/__mock/state", { method: "POST", body: JSON.stringify({ entity_id: "switch.patio_plug", state: "off" }) });
  await sse.wait(x => x.ev === "device" && x.data.id === d.id && x.data.on === false, 2000, from);
  // commands work too
  const r = await post(`/api/devices/${d.id}/command`, { on: true });
  assert.equal(r.status, 200);
  assert.equal(r.json().on, true);
  ha.ws.enabled = true;
  await until(() => studio.app.live.mode === "live", { timeout: 3000, message: "back to live" });
  await api(studio.base, `/api/devices/${d.id}`, "DELETE");
});

test("no WebSocket implementation (Node 20): polling only", async () => {
  const s = await startApp({ haLivePollMs: 200, haLiveOptions: { WebSocketImpl: null } });
  try {
    await api(s.base, "/api/settings", "PUT", { ha: { url: haBase, token: TOKEN } });
    const d = (await api(s.base, "/api/devices", "POST", { name: "Fan", entities: ["fan.porch_fan"] })).json();
    await until(() => s.app.live.mode === "polling", { message: "polling" });
    const want = ha.states.get("fan.porch_fan").state === "on" ? "off" : "on";
    await fetch(haBase + "/__mock/state", { method: "POST", body: JSON.stringify({ entity_id: "fan.porch_fan", state: want }) });
    await until(async () => (await api(s.base, "/api/devices/status")).json()[d.id].entities[0].state === want, { message: "polled state" });
  } finally { await s.close(); }
});

test("Home Assistant down or slow: devices unavailable, other endpoints stay fast, nothing crashes", async () => {
  const port = await deadPort();
  const s = await startApp({ ...liveOpts });
  try {
    await api(s.base, "/api/settings", "PUT", { ha: { url: `http://127.0.0.1:${port}`, token: TOKEN } });
    const d = (await api(s.base, "/api/devices", "POST", { name: "Lamp", entities: ["light.hue_lamp"] })).json();   // not checked: HA unreachable
    await until(() => s.app.live.mode === "down", { message: "down" });
    const st = (await api(s.base, "/api/devices/status")).json()[d.id];
    assert.equal(st.available, false);
    assert.equal(st.on, null);
    assert.equal(st.entities[0].available, false);
    assert.match(st.error, /cannot reach Home Assistant/);
    const r = await api(s.base, `/api/devices/${d.id}/command`, "POST", { on: true });
    assert.equal(r.status, 502);
    assert.match(r.json().error, /^Lamp: .*cannot reach Home Assistant/);
    assert.equal((await api(s.base, "/api/health")).status, 200);
  } finally { await s.close(); }

  // slow HA: requests that don't need HA don't wait for it
  const d = await newDevice("Lamp", ["light.hue_lamp"]);
  await fetch(haBase + "/__mock/delay", { method: "POST", body: JSON.stringify({ ms: 3000 }) });
  try {
    const cmd = post(`/api/devices/${d.id}/command`, { on: true });
    await delay(50);
    for (const p of ["/api/devices/status", "/api/health", "/api/status", "/api/devices", `/api/devices/${d.id}/status`]) {
      const t0 = Date.now();
      assert.equal((await api(studio.base, p)).status, 200, p);
      assert.ok(Date.now() - t0 < 300, `${p} took ${Date.now() - t0} ms`);
    }
    assert.equal((await cmd).status, 200);
  } finally { await fetch(haBase + "/__mock/delay", { method: "POST", body: JSON.stringify({ ms: 0 }) }); }
  // command timeout: clear error
  const s2 = await startApp({ haTimeoutMs: 300, haLive: false });
  try {
    await api(s2.base, "/api/settings", "PUT", { ha: { url: haBase, token: TOKEN } });
    const d2 = (await api(s2.base, "/api/devices", "POST", { name: "Lamp", entities: ["light.hue_lamp"] })).json();
    await fetch(haBase + "/__mock/delay", { method: "POST", body: JSON.stringify({ ms: 1000 }) });
    const r = await api(s2.base, `/api/devices/${d2.id}/command`, "POST", { on: true });
    assert.equal(r.status, 502);
    assert.match(r.json().error, /did not answer within 0\.3 s/);
  } finally { await fetch(haBase + "/__mock/delay", { method: "POST", body: JSON.stringify({ ms: 0 }) }); await s2.close(); }
  await api(studio.base, `/api/devices/${d.id}`, "DELETE");
});

test("no Home Assistant configured: 409 on commands, devices say why", async () => {
  const s = await startApp({ ...liveOpts });
  try {
    const d = (await api(s.base, "/api/devices", "POST", { name: "Lamp", entities: ["light.hue_lamp"] })).json();
    const st = (await api(s.base, "/api/devices/status")).json()[d.id];
    assert.equal(st.available, false);
    assert.equal(st.error, "Home Assistant isn't set up");
    assert.equal((await api(s.base, `/api/devices/${d.id}/command`, "POST", { on: true })).status, 409);
    assert.deepEqual((await api(s.base, "/api/ha/status")).json().mode, "off");
  } finally { await s.close(); }
});

test("GET /api/ha/entities: domains, supports, effect lists, device groups (Govee segments)", { skip: NO_WS }, async () => {
  const { entities } = (await api(studio.base, "/api/ha/entities?domain=light,switch,input_boolean,fan")).json();
  const by = Object.fromEntries(entities.map(e => [e.entity_id, e]));
  assert.ok(by["fan.porch_fan"] && by["input_boolean.holiday_mode"] && by["switch.patio_plug"]);
  assert.equal(by["light.govee_porch_strip"].domain, "light");
  assert.deepEqual(by["light.govee_porch_strip"].effect_list, ["Sunrise", "Aurora", "Christmas", "Rainbow"]);
  assert.equal(by["light.govee_porch_strip"].supports.effect, true);
  assert.equal(by["switch.patio_plug"].device_class, "outlet");
  const groups = new Set(SEGS.map(e => by[e].group));
  assert.equal(groups.size, 1);
  assert.ok([...groups][0]);
  assert.equal(by[SEGS[0]].group_name, "Govee H6199 Strip");
  assert.notEqual(by["light.govee_porch_strip"].group, by[SEGS[0]].group);
  // default domains unchanged
  const def = (await api(studio.base, "/api/ha/entities")).json().entities;
  assert.ok(!def.some(e => e.domain === "fan"));
  assert.equal((await api(studio.base, "/api/ha/entities?domain=li-ght")).status, 400);
});

test("schedules with devices: power, brightness, light, mixed targets, validation, deleted device", async () => {
  const strip = await newDevice("Govee", ["light.govee_porch_strip"]);
  const plug = await newDevice("Plug", ["switch.patio_plug"]);
  const ctl = (await post("/api/controllers", { name: "Roof", host: wled.host })).json();
  const mk = async body => { const r = await post("/api/schedules", { name: "S", trigger: { type: "time", time: "18:00" }, ...body }); assert.equal(r.status, 201, r.text()); return r.json(); };
  const run = async s => (await post(`/api/schedules/${s.id}/run`)).json();

  // validation
  const badBodies = [
    { action: { type: "power", on: true } },                                             // no targets
    { devices: ["d_nope"], action: { type: "power", on: true } },
    { devices: [plug.id], action: { type: "light", rgb: [1, 2, 3] } },                   // light needs a light device
    { devices: [plug.id], action: { type: "brightness", bri: 10 } },
    { devices: [strip.id], action: { type: "preset", ps: 1 } },                          // preset needs a controller
    { devices: [strip.id], action: { type: "light" } },
    { devices: [strip.id], action: { type: "light", rgb: [1, 2, 3], kelvin: 3000 } },
    { devices: [strip.id], action: { type: "light", kelvin: 50 } },
    { devices: [strip.id], action: { type: "light", bri: 0 } },
    { devices: "x", action: { type: "power", on: true } },
  ];
  for (const b of badBodies) assert.equal((await post("/api/schedules", { name: "S", trigger: { type: "time", time: "18:00" }, ...b })).status, 400, JSON.stringify(b));

  // power on two devices + a controller
  let n = ha.calls.length;
  const p = await mk({ controllers: [ctl.id], devices: [strip.id, plug.id], action: { type: "power", on: false } });
  assert.deepEqual(p.devices, [strip.id, plug.id]);
  let r = await run(p);
  assert.equal(r.ok, true, r.detail);
  assert.deepEqual(callsSince(n).map(c => `${c.service} ${c.entity_id}`).sort(), ["light.turn_off light.govee_porch_strip", "switch.turn_off switch.patio_plug"]);
  assert.equal(wled.st.state.on, false);
  assert.match(r.detail, /Roof: ok; Govee: ok; Plug: ok/);

  // brightness: controller + light; the plug is skipped
  n = ha.calls.length;
  r = await run(await mk({ controllers: [ctl.id], devices: [strip.id, plug.id], action: { type: "brightness", bri: 99 } }));
  assert.equal(r.ok, true, r.detail);
  assert.deepEqual(callsSince(n).map(c => [c.service, c.entity_id, c.data]), [["light.turn_on", "light.govee_porch_strip", { brightness: 99 }]]);
  assert.equal(wled.st.state.bri, 99);
  assert.match(r.detail, /Plug: skipped/);

  // light action: color + scene; controllers skipped
  n = ha.calls.length;
  const ls = await mk({ controllers: [ctl.id], devices: [strip.id], action: { type: "light", rgb: [255, 0, 0], effect: "Christmas", bri: 150 } });
  assert.deepEqual(ls.action, { type: "light", rgb: [255, 0, 0], effect: "Christmas", bri: 150 });
  r = await run(ls);
  assert.equal(r.ok, true, r.detail);
  assert.deepEqual(callsSince(n).map(c => c.data), [{ brightness: 150, rgb_color: [255, 0, 0], effect: "Christmas" }]);
  assert.match(r.detail, /Roof: skipped; Govee: ok/);
  const st = (await api(studio.base, "/api/devices/status")).json()[strip.id];
  assert.equal(st.entities[0].effect, "Christmas");

  // device-only schedule appears in upcoming; PATCH keeps devices
  const only = await mk({ devices: [plug.id], action: { type: "power", on: true } });
  assert.deepEqual(only.controllers, []);
  assert.ok((await api(studio.base, "/api/schedules/upcoming?days=2")).json().next.some(x => x.scheduleId === only.id));
  const patched = (await api(studio.base, `/api/schedules/${only.id}`, "PATCH", { enabled: false })).json();
  assert.deepEqual(patched.devices, [plug.id]);

  // a failing device: the run reports it, the log has the device
  await fetch(haBase + "/__mock/fail", { method: "POST", body: JSON.stringify({ status: 500, count: 1 }) });
  r = await run(only);
  assert.equal(r.ok, false);
  assert.match(r.detail, /Plug: .*HTTP 500/);
  assert.ok((await api(studio.base, "/api/log?limit=10")).json().entries.some(e => e.kind === "device" && e.deviceId === plug.id && !e.ok));

  // deleting a device removes it from schedules
  await api(studio.base, `/api/devices/${plug.id}`, "DELETE");
  const all = (await api(studio.base, "/api/schedules")).json().schedules;
  assert.ok(all.every(s => !s.devices.includes(plug.id)));
  assert.deepEqual(all.find(s => s.id === p.id).devices, [strip.id]);
  r = await run(all.find(s => s.id === only.id));
  assert.equal(r.ok, false);
  assert.match(r.detail, /nothing to do/);

  // an old schedule without `devices` still runs
  await studio.app.stores.schedules.update(d => { d.schedules.push({ id: "s_old1", name: "Old", enabled: true, controllers: [ctl.id], trigger: { type: "time", time: "06:00", days: [0, 1, 2, 3, 4, 5, 6] }, season: null, action: { type: "brightness", bri: 42 }, lastRun: null }); });
  r = await post("/api/schedules/s_old1/run");
  assert.equal(r.json().ok, true, r.json().detail);
  assert.equal(wled.st.state.bri, 42);
  for (const s of (await api(studio.base, "/api/schedules")).json().schedules) await api(studio.base, `/api/schedules/${s.id}`, "DELETE");
  await api(studio.base, `/api/devices/${strip.id}`, "DELETE");
  await api(studio.base, `/api/controllers/${ctl.id}`, "DELETE");
});

test("the HA token is never sent to the browser", async () => {
  const d = await newDevice("Govee", ["light.govee_porch_strip"]);
  await post(`/api/devices/${d.id}/command`, { on: true });
  for (const p of ["/api/devices", "/api/devices/status", `/api/devices/${d.id}`, `/api/devices/${d.id}/status`, "/api/ha/entities?domain=light,switch,input_boolean,fan",
    "/api/ha/status", "/api/settings", "/api/log?limit=500", "/api/schedules"]) {
    const r = await request(studio.base, p);
    assert.equal(r.status, 200, p);
    assert.ok(!r.text().includes(TOKEN), p);
  }
  assert.ok(!(await post(`/api/devices/${d.id}/command`, { on: false })).text().includes(TOKEN));
  assert.ok(!sse.raw.includes(TOKEN), "SSE stream");
  await api(studio.base, `/api/devices/${d.id}`, "DELETE");
});

test("changing Home Assistant settings reconnects to the new instance", { skip: NO_WS }, async () => {
  const ha2 = createHaMock({ token: "other", entities: ["switch.only_here"] });
  const base2 = `http://127.0.0.1:${await ha2.listen(0, "127.0.0.1")}`;
  try {
    await api(studio.base, "/api/settings", "PUT", { ha: { url: base2, token: "other" } });
    await until(() => studio.app.live.mode === "live" && studio.app.live.states.has("switch.only_here"), { message: "connected to the second HA" });
    assert.equal(ha.clients.size, 0, "left the first one");
    assert.equal(studio.app.live.states.has("light.hue_lamp"), false);
    // wrong token: down, with the reason
    await api(studio.base, "/api/settings", "PUT", { ha: { url: base2, token: "wrong" } });
    await until(() => studio.app.live.mode === "down" && studio.app.live.status().error, { message: "down with a wrong token" });
    assert.match(studio.app.live.status().error, /rejected the access token/);
  } finally {
    await api(studio.base, "/api/settings", "PUT", { ha: { url: haBase, token: TOKEN } });
    await ha2.close();
  }
  await until(() => studio.app.live.mode === "live", { message: "back" });
});
