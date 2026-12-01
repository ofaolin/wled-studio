#!/usr/bin/env node
// Starts the real studio server (server/lib/app.js, exactly what server/index.js
// runs) with a few timings shortened for tests, plus a small debug endpoint the
// tests read (memory, sockets, queues). Test-only.
//
//   PORT, DATA_DIR            as for server/index.js
//   E2E_DEBUG_PORT            debug HTTP port (GET /  → JSON)
//   E2E_TICK_MS               scheduler tick (default 1000)
//   E2E_HA_POLL_MS            Home Assistant outlet poll (default 3000)
//   E2E_POLL_MS / E2E_ACTIVE_POLL_MS   controller polls (default: production 10000 / 5000)
import http from "node:http";
import { createApp } from "../../../server/lib/app.js";
import { createLogger } from "../../../server/lib/logger.js";

const env = process.env;
const num = (k, d) => (env[k] !== undefined && env[k] !== "" ? Number(env[k]) : d);
const log = createLogger();
process.on("unhandledRejection", e => log.error("unhandled rejection:", e));
process.on("uncaughtException", e => log.error("uncaught exception (kept running):", e));

const app = createApp({
  log,
  tickMs: num("E2E_TICK_MS", 1000),
  haPollMs: num("E2E_HA_POLL_MS", 3000),
  pollMs: num("E2E_POLL_MS", 10000),
  activePollMs: num("E2E_ACTIVE_POLL_MS", 5000),
  discover: async () => [],          // no mDNS on the test machine's network
});
const port = await app.listen(Number(env.PORT) || 0);
log.info(`e2e studio server on http://127.0.0.1:${port}/ (data ${app.options.dataDir})`);

const debugPort = Number(env.E2E_DEBUG_PORT) || 0;
const dbg = http.createServer((req, res) => {
  if (req.url === "/gc" && global.gc) global.gc();
  app.server.getConnections((err, connections) => {
    const m = process.memoryUsage();
    const links = {};
    for (const [id, l] of app.controllers.links) links[id] = { queued: l.queue.length, busy: l.queue.busy, inflight: l.inflight, ws: l.wsSockets.size };
    const body = JSON.stringify({
      pid: process.pid, uptime: process.uptime(),
      rss: m.rss, heapUsed: m.heapUsed, heapTotal: m.heapTotal, external: m.external,
      connections: err ? null : connections, sse: app.sse.size,
      handles: process._getActiveHandles?.().length ?? null,
      links,
    });
    res.writeHead(200, { "content-type": "application/json" });
    res.end(body);
  });
});
dbg.listen(debugPort, "127.0.0.1");

let stopping = false;
for (const sig of ["SIGTERM", "SIGINT"]) {
  process.on(sig, async () => {
    if (stopping) process.exit(1);
    stopping = true;
    setTimeout(() => process.exit(1), 8000).unref();
    dbg.close();
    try { await app.close(1500); } catch (e) { log.error("shutdown:", e); }
    process.exit(0);
  });
}
