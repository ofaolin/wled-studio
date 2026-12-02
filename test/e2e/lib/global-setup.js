// Starts the shared stack once for the whole run; workers attach to it via E2E_STACK.
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { Stack, OUT } from "./stack.js";

export default async function globalSetup() {
  fs.rmSync(path.join(OUT, "perf.json"), { force: true });
  fs.rmSync(path.join(OUT, "soak.json"), { force: true });
  // macOS idle sleep freezes every timer for ~90 s at a time (pmset "Maintenance
  // Sleep"), which looks like hung requests: keep the machine awake while tests run
  if (process.platform === "darwin") {
    try { spawn("caffeinate", ["-i", "-w", String(process.pid)], { stdio: "ignore", detached: false }).on("error", () => {}); } catch {}
  }
  const s = await Stack.start({ name: "shared" });
  process.env.E2E_STACK = JSON.stringify(s.describe());
  globalThis.__e2eStack = s;
  console.log(`e2e: shared stack on ${s.url} (controllers ${Object.values(s.ctl).map(c => c.port).join(", ")}, HA ${s.ha.port}); logs in ${s.logDir}`);
}
