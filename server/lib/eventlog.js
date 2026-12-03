// Activity log: a capped ring buffer persisted to log.json (debounced).
import { JsonFile } from "./store.js";

export class EventLog {
  constructor({ file, cap = 500, emit, log, flushMs = 2000 }) {
    this.cap = cap;
    this.emit = emit || (() => {});
    this.log = log;
    this.flushMs = flushMs;
    this.store = new JsonFile(file, { entries: [] }, { log }).load();
    const e = this.store.get().entries;
    this.entries = Array.isArray(e) ? e.slice(-cap) : [];
    this.timer = null;
  }

  add({ kind, controllerId, deviceId, scheduleId, ok = true, msg }) {
    const entry = { at: new Date().toISOString(), kind: String(kind), ok: !!ok, msg: String(msg ?? "").slice(0, 500) };
    if (controllerId) entry.controllerId = controllerId;
    if (deviceId) entry.deviceId = deviceId;
    if (scheduleId) entry.scheduleId = scheduleId;
    this.entries.push(entry);
    if (this.entries.length > this.cap) this.entries.splice(0, this.entries.length - this.cap);
    this.emit("log", entry);
    (ok ? this.log?.info : this.log?.warn)?.(`[${entry.kind}] ${entry.msg}`);
    if (!this.timer) {
      this.timer = setTimeout(() => { this.timer = null; this.flush(); }, this.flushMs);
      this.timer.unref?.();
    }
    return entry;
  }

  // newest first
  list(limit = 100) { return this.entries.slice(-limit).reverse(); }

  flush() {
    clearTimeout(this.timer); this.timer = null;
    const snapshot = this.entries.slice();
    return this.store.update(d => { d.entries = snapshot; }).catch(e => this.log?.error("log write failed:", e.message));
  }
}
