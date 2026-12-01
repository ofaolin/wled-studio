// Human-readable schedule triggers and actions (shared by Dashboard and Schedules).
import { fmt, DAYS } from "./ui.js";

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

export function daysText(days = []) {
  const d = [...new Set(days)].sort();
  if (d.length === 7) return "Every day";
  if (!d.length) return "No days";
  if (d.join() === "1,2,3,4,5") return "Weekdays";
  if (d.join() === "0,6") return "Weekends";
  return d.map(i => DAYS[i]).join(", ");
}
export function triggerText(t) {
  if (!t) return "";
  if (t.type === "sun") {
    const ev = t.event === "sunrise" ? "sunrise" : "sunset";
    const off = +t.offsetMin || 0;
    return off ? `${fmt.offset(off)} ${ev}` : `At ${ev}`;
  }
  return fmt.hhmm(t.time);
}
export function seasonText(s) {
  if (!s) return "";
  const f = ([m, d]) => `${MONTHS[(+m || 1) - 1]} ${+d}`;
  return `${f(s.from.split("-"))} – ${f(s.to.split("-"))}`;
}
/** presetName(controllerId, ps) → string|undefined */
export function actionText(a, presetName) {
  if (!a) return "";
  if (a.type === "power") return a.on ? "Turn on" : "Turn off";
  if (a.type === "brightness") return `Brightness ${fmt.pct(a.bri ?? 128)}`;
  if (a.type === "preset") { const n = presetName?.(a.ps); return n ? `Play “${n}”` : `Play preset ${a.ps}`; }
  if (a.type === "state") return "Set a state";
  return a.type;
}
export function actionIcon(a) {
  return !a ? "dot" : a.type === "power" ? "power" : a.type === "brightness" ? "sun" : a.type === "preset" ? "play" : "sparkle";
}
export function triggerIcon(t) { return t?.type === "sun" ? (t.event === "sunrise" ? "sunrise" : "sunset") : "clock"; }
