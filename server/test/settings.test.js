// Settings: color-set selection (colorSets), onboarding flags (onboarded, setupStep).
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { startApp, api, tmpDir } from "./helpers.js";
import { validateColorSets } from "../lib/app.js";

test("fresh install: colorSets null, onboarded false, no setup step", async () => {
  const s = await startApp();
  try {
    const g = (await api(s.base, "/api/settings")).json();
    assert.equal(g.colorSets, null);
    assert.equal(g.onboarded, false);
    assert.equal(g.setupStep, null);
    assert.equal(g.location, null);
    assert.equal(g.ha, null);
  } finally { await s.close(); }
});

test("colorSets: saved, deduped, partial updates keep the other list, null resets", async () => {
  const s = await startApp();
  try {
    let r = await api(s.base, "/api/settings", "PUT", { colorSets: { holidays: ["christmas", "halloween", "christmas"], teams: ["nfl-den"] } });
    assert.equal(r.status, 200);
    assert.deepEqual(r.json().colorSets, { holidays: ["christmas", "halloween"], teams: ["nfl-den"] });
    // only teams: holidays stay
    r = await api(s.base, "/api/settings", "PUT", { colorSets: { teams: ["nhl-uta", "ncaa-utah"] } });
    assert.deepEqual(r.json().colorSets, { holidays: ["christmas", "halloween"], teams: ["nhl-uta", "ncaa-utah"] });
    // empty lists are a real choice (no holidays at all), different from null
    r = await api(s.base, "/api/settings", "PUT", { colorSets: { holidays: [] } });
    assert.deepEqual(r.json().colorSets, { holidays: [], teams: ["nhl-uta", "ncaa-utah"] });
    // other settings don't touch it
    r = await api(s.base, "/api/settings", "PUT", { location: { lat: 40.76, lon: -111.89 } });
    assert.deepEqual(r.json().colorSets, { holidays: [], teams: ["nhl-uta", "ncaa-utah"] });
    r = await api(s.base, "/api/settings", "PUT", { colorSets: null });
    assert.equal(r.json().colorSets, null);
  } finally { await s.close(); }
});

test("colorSets: validation", async () => {
  const s = await startApp();
  try {
    const put = b => api(s.base, "/api/settings", "PUT", b);
    for (const bad of [
      { colorSets: [] }, { colorSets: "christmas" }, { colorSets: 1 },
      { colorSets: { holidays: "christmas" } },
      { colorSets: { holidays: [1] } },
      { colorSets: { holidays: [""] } },
      { colorSets: { holidays: ["Christmas"] } },          // ids are lower-case slugs
      { colorSets: { teams: ["a".repeat(49)] } },
      { colorSets: { teams: ["<script>"] } },
      { colorSets: { teams: Array.from({ length: 401 }, (_, i) => "t" + i) } },
    ]) {
      const r = await put(bad);
      assert.equal(r.status, 400, JSON.stringify(bad).slice(0, 80));
      assert.match(r.json().error, /colorSets/);
    }
    assert.equal((await put({ colorSets: { teams: Array.from({ length: 400 }, (_, i) => "t" + i) } })).status, 200);
    // nothing bad was stored
    const g = (await api(s.base, "/api/settings")).json();
    assert.equal(g.colorSets.teams.length, 400);
    assert.deepEqual(g.colorSets.holidays, []);
  } finally { await s.close(); }
});

test("onboarded and setupStep: set, validated, persisted across restarts", async () => {
  const dataDir = tmpDir();
  let s = await startApp({ dataDir });
  try {
    const put = b => api(s.base, "/api/settings", "PUT", b);
    assert.equal((await put({ onboarded: "yes" })).status, 400);
    assert.equal((await put({ onboarded: 1 })).status, 400);
    assert.equal((await put({ setupStep: "Holidays!" })).status, 400);
    assert.equal((await put({ setupStep: 3 })).status, 400);
    assert.equal((await put({ setupStep: "x".repeat(30) })).status, 400);
    let r = await put({ setupStep: "holidays", colorSets: { holidays: ["easter"], teams: [] } });
    assert.equal(r.status, 200);
    assert.equal(r.json().setupStep, "holidays");
    assert.equal(r.json().onboarded, false);
  } finally { await s.close(); }
  s = await startApp({ dataDir });
  try {
    let g = (await api(s.base, "/api/settings")).json();
    assert.equal(g.setupStep, "holidays", "progress survives a restart");
    assert.deepEqual(g.colorSets, { holidays: ["easter"], teams: [] });
    const r = await api(s.base, "/api/settings", "PUT", { onboarded: true, setupStep: null });
    assert.equal(r.json().onboarded, true);
    assert.equal(r.json().setupStep, null);
    const disk = JSON.parse(fs.readFileSync(path.join(dataDir, "settings.json"), "utf8"));
    assert.equal(disk.onboarded, true);
    g = (await api(s.base, "/api/settings")).json();
    assert.equal(g.onboarded, true);
  } finally { await s.close(); }
});

test("upgrade: an old settings.json without the new fields reads as not onboarded, US defaults", async () => {
  const dataDir = tmpDir();
  fs.writeFileSync(path.join(dataDir, "settings.json"), JSON.stringify({ location: { lat: 1, lon: 2 }, ha: null }));
  fs.writeFileSync(path.join(dataDir, "controllers.json"), JSON.stringify({ controllers: [{ id: "c_old1", name: "Old", host: "127.0.0.1:9", color: "#6aa8ff", outlet: null, order: 0 }] }));
  const s = await startApp({ dataDir });
  try {
    const g = (await api(s.base, "/api/settings")).json();
    assert.deepEqual(g.location, { lat: 1, lon: 2 });
    assert.equal(g.onboarded, false);
    assert.equal(g.colorSets, null);
    assert.equal((await api(s.base, "/api/controllers")).json().controllers.length, 1);
  } finally { await s.close(); }
});

test("validateColorSets unit", () => {
  assert.equal(validateColorSets(null), null);
  assert.deepEqual(validateColorSets({}), {});
  assert.deepEqual(validateColorSets({ holidays: ["a", "a", "b-c", "d_e", "f.g"] }), { holidays: ["a", "b-c", "d_e", "f.g"] });
  assert.throws(() => validateColorSets({ teams: [null] }), /colorSets\.teams/);
});
