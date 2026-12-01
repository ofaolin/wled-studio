import { test } from "node:test";
import assert from "node:assert/strict";
import { sunTimes } from "../lib/sun.js";

// Reference values: timeanddate.com daily tables (local time, minute precision).
const CASES = [
  { city: "New York", tz: "America/New_York", lat: 40.7128, lon: -74.006, date: [2024, 6, 20], rise: "05:24", set: "20:30" },
  { city: "New York", tz: "America/New_York", lat: 40.7128, lon: -74.006, date: [2024, 12, 21], rise: "07:16", set: "16:32" },
  { city: "New York (DST start)", tz: "America/New_York", lat: 40.7128, lon: -74.006, date: [2024, 3, 10], rise: "07:14", set: "18:57" },
  { city: "London", tz: "Europe/London", lat: 51.5074, lon: -0.1278, date: [2024, 12, 21], rise: "08:03", set: "15:53" },
  { city: "London", tz: "Europe/London", lat: 51.5074, lon: -0.1278, date: [2024, 6, 21], rise: "04:43", set: "21:21" },
  { city: "Sydney", tz: "Australia/Sydney", lat: -33.8688, lon: 151.2093, date: [2024, 12, 21], rise: "05:40", set: "20:05" },
  { city: "Sydney", tz: "Australia/Sydney", lat: -33.8688, lon: 151.2093, date: [2024, 6, 21], rise: "07:00", set: "16:53" },
  { city: "Denver (DST end)", tz: "America/Denver", lat: 39.7392, lon: -104.9903, date: [2024, 11, 3], rise: "06:31", set: "16:54" },
];

function localMinutes(d, tz) {
  const parts = new Intl.DateTimeFormat("en-GB", { timeZone: tz, hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" }).formatToParts(d);
  const g = t => +parts.find(p => p.type === t).value;
  return g("hour") * 60 + g("minute") + g("second") / 60;
}
const mins = s => { const [h, m] = s.split(":").map(Number); return h * 60 + m; };

for (const c of CASES) {
  test(`${c.city} ${c.date.join("-")}: sunrise ${c.rise}, sunset ${c.set} (±2 min)`, () => {
    const t = sunTimes(...c.date, c.lat, c.lon);
    const dayOf = d => new Intl.DateTimeFormat("en-CA", { timeZone: c.tz }).format(d);
    const want = c.date.map((n, i) => i ? String(n).padStart(2, "0") : n).join("-");
    assert.equal(dayOf(t.sunrise), want, "sunrise on the right local day");
    assert.equal(dayOf(t.sunset), want, "sunset on the right local day");
    // reference values are truncated to the minute: compare to the middle of it
    assert.ok(Math.abs(localMinutes(t.sunrise, c.tz) - (mins(c.rise) + 0.5)) <= 2, `sunrise ${t.sunrise.toISOString()}`);
    assert.ok(Math.abs(localMinutes(t.sunset, c.tz) - (mins(c.set) + 0.5)) <= 2, `sunset ${t.sunset.toISOString()}`);
  });
}

test("polar night and midnight sun give null", () => {
  const winter = sunTimes(2024, 12, 21, 69.65, 18.96);   // Tromsø
  assert.equal(winter.sunrise, null);
  assert.equal(winter.sunset, null);
  const summer = sunTimes(2024, 6, 21, 69.65, 18.96);
  assert.equal(summer.sunrise, null);
});
