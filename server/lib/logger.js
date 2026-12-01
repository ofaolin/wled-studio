// Console logger. Level from LOG_LEVEL (debug|info|warn|error|silent).
const LEVELS = { debug: 10, info: 20, warn: 30, error: 40, silent: 100 };

export function createLogger(level = process.env.LOG_LEVEL || "info") {
  const min = LEVELS[level] ?? LEVELS.info;
  const out = (lvl, args) => {
    if (LEVELS[lvl] < min) return;
    const line = [new Date().toISOString(), lvl.toUpperCase().padEnd(5), ...args.map(fmt)].join(" ");
    (LEVELS[lvl] >= LEVELS.warn ? process.stderr : process.stdout).write(line + "\n");
  };
  return {
    debug: (...a) => out("debug", a),
    info: (...a) => out("info", a),
    warn: (...a) => out("warn", a),
    error: (...a) => out("error", a),
  };
}

function fmt(v) {
  if (v instanceof Error) return v.stack || v.message;
  if (typeof v === "object" && v !== null) { try { return JSON.stringify(v); } catch { return String(v); } }
  return String(v);
}
