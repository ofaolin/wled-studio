// Browser copy of server/lib/sun.js (same algorithm the scheduler uses), for showing today's times.
// Sunrise / sunset (NOAA solar calculator algorithm, no dependencies).
// https://gml.noaa.gov/grad/solcalc/calcdetails.html

const rad = d => d * Math.PI / 180;
const deg = r => r * 180 / Math.PI;

const julianCent = jd => (jd - 2451545.0) / 36525.0;
const geomMeanLongSun = t => { let l = 280.46646 + t * (36000.76983 + 0.0003032 * t); l %= 360; return l < 0 ? l + 360 : l; };
const geomMeanAnomalySun = t => 357.52911 + t * (35999.05029 - 0.0001537 * t);
const eccentricityEarthOrbit = t => 0.016708634 - t * (0.000042037 + 0.0000001267 * t);
function sunEqOfCenter(t) {
  const m = rad(geomMeanAnomalySun(t));
  return Math.sin(m) * (1.914602 - t * (0.004817 + 0.000014 * t)) + Math.sin(2 * m) * (0.019993 - 0.000101 * t) + Math.sin(3 * m) * 0.000289;
}
const sunTrueLong = t => geomMeanLongSun(t) + sunEqOfCenter(t);
const sunApparentLong = t => sunTrueLong(t) - 0.00569 - 0.00478 * Math.sin(rad(125.04 - 1934.136 * t));
function meanObliquityOfEcliptic(t) {
  const seconds = 21.448 - t * (46.815 + t * (0.00059 - t * 0.001813));
  return 23 + (26 + seconds / 60) / 60;
}
const obliquityCorrection = t => meanObliquityOfEcliptic(t) + 0.00256 * Math.cos(rad(125.04 - 1934.136 * t));
const sunDeclination = t => deg(Math.asin(Math.sin(rad(obliquityCorrection(t))) * Math.sin(rad(sunApparentLong(t)))));
function equationOfTime(t) {
  const eps = obliquityCorrection(t), l0 = rad(geomMeanLongSun(t)), e = eccentricityEarthOrbit(t), m = rad(geomMeanAnomalySun(t));
  let y = Math.tan(rad(eps) / 2); y *= y;
  const et = y * Math.sin(2 * l0) - 2 * e * Math.sin(m) + 4 * e * y * Math.sin(m) * Math.cos(2 * l0)
    - 0.5 * y * y * Math.sin(4 * l0) - 1.25 * e * e * Math.sin(2 * m);
  return deg(et) * 4; // minutes
}
function hourAngle(lat, decl, zenith) {
  const arg = Math.cos(rad(zenith)) / (Math.cos(rad(lat)) * Math.cos(rad(decl))) - Math.tan(rad(lat)) * Math.tan(rad(decl));
  if (arg > 1 || arg < -1) return null;   // polar night / midnight sun
  return deg(Math.acos(arg));
}

// Minutes after 00:00 UTC of the given UTC calendar day (may be <0 or >1440).
function eventMinutesUTC(rise, jd0, lat, lon, zenith) {
  let timeUTC = null;
  let jd = jd0 + 0.5 - lon / 360;          // first guess: local solar noon
  for (let i = 0; i < 3; i++) {
    const t = julianCent(jd);
    const ha = hourAngle(lat, sunDeclination(t), zenith);
    if (ha === null) return null;
    const delta = lon + (rise ? ha : -ha);
    timeUTC = 720 - 4 * delta - equationOfTime(t);
    jd = jd0 + timeUTC / 1440;
  }
  return timeUTC;
}

// Julian day at 00:00 UTC of y-m-d.
const julianDay = (y, m, d) => Date.UTC(y, m - 1, d) / 86400000 + 2440587.5;

// Sunrise and sunset for the calendar day y-m-d at the place (lat, lon east+).
// Returns Dates (absolute instants) or null when the sun doesn't rise/set.
// The day is the place's civil day: pass the local date you're scheduling for.
export function sunTimes(y, m, d, lat, lon, { zenith = 90.833 } = {}) {
  const jd0 = julianDay(y, m, d);
  const base = Date.UTC(y, m - 1, d);
  const at = mins => mins === null ? null : new Date(base + Math.round(mins * 60000));
  return { sunrise: at(eventMinutesUTC(true, jd0, lat, lon, zenith)), sunset: at(eventMinutesUTC(false, jd0, lat, lon, zenith)) };
}

// Convenience: event ("sunrise"|"sunset") for a local Date's calendar day.
export function sunEvent(event, localDay, lat, lon) {
  const t = sunTimes(localDay.getFullYear(), localDay.getMonth() + 1, localDay.getDate(), lat, lon);
  return event === "sunrise" ? t.sunrise : t.sunset;
}
