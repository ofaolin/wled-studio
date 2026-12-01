// WLED Studio — server events (/api/events) over ONE shared EventSource.
//
//   import { subscribe, onConnection, connectionState } from "./sse.js";
//   const off = subscribe("status", status => …);   // returns an unsubscribe function
//   onConnection(state => …)  // "connecting" | "open" | "closed"; called now and on change
//
// Events (docs/ARCHITECTURE.md): status, controllers, schedules, layouts, log, hello, ping.
// Data is JSON-parsed before it reaches listeners. Reconnects with backoff;
// the connection is dropped while the tab is hidden for a while and reopened
// when it's visible again (each reopen fires "hello" again, so pages refetch).

const URL_ = "/api/events";
const listeners = new Map();        // event name → Set<fn>
const connListeners = new Set();
let es = null, state = "closed", retry = 0, retryTimer = 0, hideTimer = 0;

function setState(s) { if (s === state) return; state = s; for (const fn of connListeners) safe(fn, s); }
function safe(fn, arg) { try { fn(arg); } catch (e) { console.warn("sse listener failed", e); } }

function attach(name) {
  if (!es || name === "message") return;
  if (es._attached.has(name)) return;
  es._attached.add(name);
  es.addEventListener(name, ev => {
    let data = ev.data;
    try { data = JSON.parse(ev.data); } catch {}
    for (const fn of listeners.get(name) || []) safe(fn, data);
  });
}

function open() {
  if (es || typeof EventSource === "undefined") return;
  clearTimeout(retryTimer);
  setState("connecting");
  const src = new EventSource(URL_);
  src._attached = new Set();
  es = src;
  for (const name of listeners.keys()) attach(name);
  src.onopen = () => { if (es !== src) return; retry = 0; setState("open"); };
  src.onerror = () => {
    if (es !== src) return;
    // the browser retries on its own while CONNECTING; if it gave up, start over with backoff
    if (src.readyState === EventSource.CLOSED) { es = null; schedule(); }
    else setState("connecting");
  };
}
function schedule() {
  setState("closed");
  clearTimeout(retryTimer);
  const ms = Math.min(30000, 1000 * 2 ** Math.min(retry++, 5)) * (0.75 + Math.random() * 0.5);
  retryTimer = setTimeout(() => { if (!document.hidden) open(); }, ms);
}
function close() { clearTimeout(retryTimer); if (es) { es.close(); es = null; } setState("closed"); }

if (typeof document !== "undefined") {
  document.addEventListener("visibilitychange", () => {
    clearTimeout(hideTimer);
    if (document.hidden) hideTimer = setTimeout(close, 60000);   // a minute in the background: let go
    else if (!es) { retry = 0; open(); }
  });
  addEventListener("pagehide", close);
  addEventListener("pageshow", e => { if (e.persisted && !es) open(); });
}

export function subscribe(name, fn) {
  if (!listeners.has(name)) listeners.set(name, new Set());
  listeners.get(name).add(fn);
  if (es) attach(name); else open();
  return () => listeners.get(name)?.delete(fn);
}
export function onConnection(fn) { connListeners.add(fn); if (!es && !document.hidden) open(); safe(fn, state); return () => connListeners.delete(fn); }
export function connectionState() { return state; }
/** force a reconnect now (e.g. a "Retry" button) */
export function reconnect() { close(); retry = 0; open(); }
