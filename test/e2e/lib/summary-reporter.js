// Prints the performance table and soak numbers (out/perf.json, out/soak.json)
// after the run, and writes them as markdown to out/summary.md.
import fs from "node:fs";
import path from "node:path";
import { OUT } from "./stack.js";

const read = f => { try { return JSON.parse(fs.readFileSync(path.join(OUT, f), "utf8")); } catch { return null; } };
const fmt = v => v == null ? "—" : typeof v === "number" ? (Math.abs(v) >= 100 ? Math.round(v) : Math.round(v * 10) / 10) : String(v);

export default class SummaryReporter {
  onEnd() {
    const perf = read("perf.json"), soak = read("soak.json");
    const lines = [];
    if (perf) {
      lines.push("## Performance", "", "| metric | value | target | result | notes |", "|---|---|---|---|---|");
      for (const [k, m] of Object.entries(perf)) lines.push(`| ${k} | ${fmt(m.value)} ${m.unit || ""} | ${m.target ?? "report"} | ${m.ok === undefined ? "info" : m.ok ? "ok" : "MISS"} | ${m.note || ""} |`);
      lines.push("");
    }
    if (soak) {
      lines.push("## Soak", "", "```", JSON.stringify(soak.summary || soak, null, 1), "```", "");
    }
    if (!lines.length) return;
    const md = lines.join("\n");
    fs.mkdirSync(OUT, { recursive: true });
    fs.writeFileSync(path.join(OUT, "summary.md"), md);
    console.log("\n" + md);
  }
}
