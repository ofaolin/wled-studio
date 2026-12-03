// The browser's color-set catalog (www/js/colorsets/): data sanity + helpers.
// Plain scripts that only touch globalThis, so Node can load them as-is.
import test from "node:test";
import assert from "node:assert/strict";
import { COLORSET_ID_RE } from "../lib/app.js";
import { HOLIDAYS, TEAMS, LEAGUES, ledColor, ledColors, teamSets, usDefaultHolidays, resolve, holidaysInOrder, studioGroups, matchTeam } from "../../www/js/colorsets/index.js";

const HEX = /^#[0-9a-fA-F]{6}$/;

test("holidays: ids, dates, sets", () => {
  assert.ok(HOLIDAYS.length >= 60, `only ${HOLIDAYS.length} holidays`);
  const ids = new Set();
  for (const h of HOLIDAYS) {
    assert.match(h.id, COLORSET_ID_RE, h.id);
    assert.ok(!ids.has(h.id), "duplicate " + h.id); ids.add(h.id);
    assert.ok(h.name && h.when && h.region, h.id);
    assert.ok(Array.isArray(h.tags) && h.tags.length, h.id);
    if (h.date !== null) assert.match(h.date, /^(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/, h.id);
    const sets = Object.entries(h.sets);
    assert.ok(sets.length >= 1, h.id);
    for (const [n, cs] of sets) {
      assert.ok(n.length && cs.length >= 1, `${h.id}/${n}`);
      for (const c of cs) {
        assert.match(c, HEX, `${h.id}/${n}`);
        assert.notEqual(c.toLowerCase(), "#000000", `${h.id}/${n}: black can't light`);
      }
    }
  }
  for (const id of ["pride", "juneteenth"]) assert.ok(!ids.has(id), id + " is left to custom sets");
  for (const id of ["mlk-day", "presidents-day", "lunar-new-year", "mothers-day", "fathers-day", "memorial-day", "labor-day",
    "rosh-hashanah", "diwali", "dia-de-los-muertos", "veterans-day", "hanukkah", "kwanzaa", "boxing-day", "canada-day", "cinco-de-mayo", "holi",
    "eid-al-fitr", "eid-al-adha", "oktoberfest", "bastille-day", "australia-day", "guy-fawkes", "mid-autumn", "nowruz", "vesak", "groundhog-day",
    "earth-day", "church-year", "advent", "lent", "pentecost", "christmas", "easter"]) assert.ok(ids.has(id), "missing " + id);
});

test("the sets that used to be built in keep their colors", () => {
  const xmas = HOLIDAYS.find(h => h.id === "christmas");
  assert.deepEqual(xmas.sets["Red, green & white"], ["#ff0000", "#00ff20", "#ffffff"]);
  assert.deepEqual(HOLIDAYS.find(h => h.id === "halloween").sets["Candy corn"], ["#ffd000", "#ff6000", "#ffffff"]);
  assert.deepEqual(HOLIDAYS.find(h => h.id === "church-year").sets["All seasons"], ["#6000c0", "#ffffff", "#c00020", "#00a020", "#ff60a0"]);
  assert.equal(Object.keys(xmas.sets).length, 11);
});

test("US defaults", () => {
  assert.deepEqual(usDefaultHolidays().sort(), ["christmas", "easter", "halloween", "independence-day", "memorial-day", "new-years", "st-patricks", "thanksgiving", "valentines"]);
  assert.deepEqual(resolve(null), { holidays: usDefaultHolidays(), teams: [] });
  assert.deepEqual(resolve({ holidays: [], teams: ["nfl-den"] }), { holidays: [], teams: ["nfl-den"] });
});

test("teams: every league complete, ids unique, colors valid", () => {
  const ids = new Set();
  for (const t of TEAMS) {
    assert.match(t.id, COLORSET_ID_RE, t.id);
    assert.ok(!ids.has(t.id), "duplicate " + t.id); ids.add(t.id);
    assert.ok(LEAGUES.some(l => l.id === t.league), t.id);
    assert.ok(t.full && t.name && t.city, t.id);
    assert.ok(t.colors.length >= 1, t.id);
    for (const c of t.colors) assert.match(c, HEX, t.id);
    assert.ok(ledColors(t).length >= 1, t.id);
  }
  const n = l => TEAMS.filter(t => t.league === l).length;
  assert.equal(n("nfl"), 32); assert.equal(n("nba"), 30); assert.equal(n("mlb"), 30); assert.equal(n("nhl"), 32);
  assert.equal(n("mls"), 30); assert.equal(n("wnba"), 15); assert.equal(n("nwsl"), 16); assert.equal(n("epl"), 20);
  assert.ok(n("ncaa") >= 80);
  const conf = c => TEAMS.filter(t => t.league === "ncaa" && t.conf === c).length;
  assert.equal(conf("SEC"), 16); assert.equal(conf("Big Ten"), 18); assert.equal(conf("Big 12"), 16); assert.equal(conf("ACC"), 18);
  // full names are unique inside a league (they name the studio's sets)
  for (const l of LEAGUES) { const names = TEAMS.filter(t => t.league === l.id).map(t => t.full); assert.equal(new Set(names).size, names.length, l.id); }
});

test("the Utah teams are ordinary catalog entries with their tuned sets", () => {
  const utes = TEAMS.find(t => t.id === "ncaa-utah"), mammoth = TEAMS.find(t => t.id === "nhl-uta");
  assert.deepEqual(utes.sets["Crimson & white"], ["#e00010", "#ffffff"]);
  assert.deepEqual(mammoth.sets["Mountain blue & white"], ["#4aa8ff", "#ffffff"]);
  const groups = studioGroups(null, new Date(2026, 11, 2));
  assert.ok(!groups.some(([g, sets]) => /Utah|Utes|Mammoth/.test(g) || Object.keys(sets).some(n => /Utah|Utes|Mammoth/.test(n))), "no Utah sets by default");
  assert.ok(!groups.some(([g]) => g === "Teams"));
});

test("ledColor: black is a gap, dark colors get brighter, hues are kept", () => {
  assert.equal(ledColor("#000000"), null);
  assert.equal(ledColor("#101820"), null);
  assert.equal(ledColor("#FFFFFF"), "#ffffff");
  const rgb = h => [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16));
  const [r, g, b] = rgb(ledColor("#002244"));                     // navy
  assert.ok(b > 200 && b > r + 100 && b > g, "navy → bright blue: " + ledColor("#002244"));
  const red = rgb(ledColor("#CC0000"));                            // Utah crimson ≈ the hand-tuned #e00010
  assert.ok(red[0] > 0xd8 && red[1] < 0x20 && red[2] < 0x30);
  const green = rgb(ledColor("#203731"));                          // Packers green stays green
  assert.ok(green[1] > green[0] && green[1] > 150);
  assert.ok(rgb(ledColor("#A5ACAF"))[0] < 0xf0, "silver is a dimmer white");
  // the Steelers: gold, black dropped
  assert.equal(ledColors(TEAMS.find(t => t.id === "nfl-pit")).length, 1);
  assert.deepEqual(Object.keys(teamSets(TEAMS.find(t => t.id === "nfl-gb"))), ["Team colors", "With white"]);
  assert.deepEqual(Object.keys(teamSets(TEAMS.find(t => t.id === "nfl-den"))), ["Team colors"], "already has white");
});

test("holidaysInOrder: upcoming first, wrapping; plain calendar order without a date", () => {
  const ids = ["new-years", "christmas", "halloween", "easter", "church-year", "advent"];
  assert.deepEqual(holidaysInOrder(ids).map(h => h.id), ["church-year", "new-years", "easter", "halloween", "advent", "christmas"]);
  assert.deepEqual(holidaysInOrder(ids, new Date(2026, 11, 2)).map(h => h.id), ["church-year", "advent", "christmas", "new-years", "easter", "halloween"]);
  assert.deepEqual(holidaysInOrder(ids, new Date(2026, 9, 15)).map(h => h.id), ["church-year", "halloween", "advent", "christmas", "new-years", "easter"]);
});

test("studioGroups: holidays then one Teams group", () => {
  const g = studioGroups({ holidays: ["christmas", "halloween"], teams: ["nfl-den", "ncaa-utah"] }, new Date(2026, 11, 2));
  assert.deepEqual(g.map(x => x[0]), ["Christmas", "Halloween", "Teams"]);
  const teamSetNames = Object.keys(g[2][1]);
  assert.deepEqual(teamSetNames, ["Denver Broncos", "Utah Utes · Crimson & white", "Utah Utes · Crimson", "Utah Utes · Game day"]);
  assert.deepEqual(studioGroups({ holidays: [], teams: ["nope"] }), []);
});

test("matchTeam: team, city, league, conference, accents", () => {
  const find = q => TEAMS.filter(t => matchTeam(t, q)).map(t => t.id);
  assert.ok(find("broncos").includes("nfl-den"));
  assert.ok(find("salt lake").includes("ncaa-utah"));
  assert.ok(find("salt lake").includes("mls-rsl"));
  assert.ok(find("big 12 utah").includes("ncaa-utah"));
  assert.ok(find("montreal").includes("nhl-mtl"));
  assert.ok(find("nhl utah").includes("nhl-uta"));
  assert.equal(find("").length, TEAMS.length);
});
