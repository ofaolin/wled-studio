// One-at-a-time FIFO queue (one per controller: ESP32s turn away overlapping
// requests and stop answering when their few sockets are used up).
import { HttpError } from "./http-util.js";

export class QueueFullError extends HttpError {
  constructor(n) { super(503, `controller busy: ${n} requests already waiting`); }
}
export class QueueTimeoutError extends HttpError {
  constructor(ms) { super(503, `controller busy: waited ${Math.round(ms / 1000)} s for a turn`); }
}
export class QueueAbortError extends Error {
  constructor() { super("request cancelled while waiting"); this.name = "AbortError"; }
}

export class FifoQueue {
  constructor({ maxQueue = 60, waitMs = 30000 } = {}) {
    this.maxQueue = maxQueue;
    this.waitMs = waitMs;
    this.waiting = [];     // { start, reject, timer, signal, onAbort }
    this.busy = false;
    this.closed = false;
  }

  get length() { return this.waiting.length; }

  // Runs fn() when it's this caller's turn; the turn lasts until fn's promise
  // settles. Options: signal (cancel while waiting), waitMs override.
  run(fn, { signal, waitMs = this.waitMs } = {}) {
    return new Promise((resolve, reject) => {
      if (this.closed) return reject(new HttpError(503, "server shutting down"));
      if (signal?.aborted) return reject(new QueueAbortError());
      const go = () => {
        this.busy = true;
        let p;
        try { p = Promise.resolve(fn()); } catch (e) { p = Promise.reject(e); }
        p.then(resolve, reject).finally(() => { this.busy = false; this.#next(); });
      };
      if (!this.busy && !this.waiting.length) return go();
      if (this.waiting.length >= this.maxQueue) return reject(new QueueFullError(this.waiting.length));
      const w = { start: go, reject, signal };
      const remove = () => { const i = this.waiting.indexOf(w); if (i >= 0) this.waiting.splice(i, 1); cleanup(); };
      const cleanup = () => { clearTimeout(w.timer); signal?.removeEventListener("abort", w.onAbort); };
      w.timer = setTimeout(() => { remove(); reject(new QueueTimeoutError(waitMs)); }, waitMs);
      w.onAbort = () => { remove(); reject(new QueueAbortError()); };
      w.cleanup = cleanup;
      signal?.addEventListener("abort", w.onAbort, { once: true });
      this.waiting.push(w);
    });
  }

  #next() {
    const w = this.waiting.shift();
    if (!w) return;
    w.cleanup();
    w.start();
  }

  // Rejects everyone waiting (shutdown / controller deleted).
  close(reason = "controller removed") {
    this.closed = true;
    for (const w of this.waiting.splice(0)) { w.cleanup(); w.reject(new HttpError(503, reason)); }
  }
}
