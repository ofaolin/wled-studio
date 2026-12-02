// HTTP access to WLED controllers.
//
// Every request to a controller — from browsers through /c/:id/*, and the
// server's own status polls, power and schedule calls — goes through that
// controller's ControllerLink: one request at a time (FIFO), no keep-alive,
// dial timeout, response-header timeout, body idle timeout.
import http from "node:http";
import zlib from "node:zlib";
import { pipeline } from "node:stream/promises";
import { FifoQueue } from "./queue.js";
import { HttpError, isGzipAccepted, isCompressible, sendJson } from "./http-util.js";

export const DEFAULTS = {
  maxQueue: 60,
  queueWaitMs: 30000,
  dialTimeoutMs: 5000,
  headerTimeoutMs: 15000,
  slowHeaderTimeoutMs: 60000,     // /upload and /presets.json
  idleTimeoutMs: 20000,           // no bytes from the controller for this long while streaming a body
  totalTimeoutMs: 180000,         // hard cap for one proxied exchange
  breakerMs: 3000,                // after "unreachable", fail queued requests fast for this long
  busyRetries: 2,                 // browser GET/HEAD answered 503 (busy): try again this many times
  busyRetryMs: 250,               // … after 250 ms, 500 ms
  maxInternalBody: 8 * 1024 * 1024,
};

const SLOW_PATHS = /^\/(upload|presets\.json)(\?|$)/;

const HOP = new Set(["connection", "keep-alive", "proxy-connection", "proxy-authenticate", "proxy-authorization",
  "te", "trailer", "transfer-encoding", "upgrade", "host"]);

// "192.168.1.50", "wled.local:8080", "[fe80::1]:80" → { hostname, port }
export function parseHost(host) {
  const s = String(host || "").trim();
  let m = /^\[([0-9a-fA-F:.]+)\](?::(\d{1,5}))?$/.exec(s);
  if (m) return { hostname: m[1], port: m[2] ? +m[2] : 80 };
  m = /^([A-Za-z0-9.-]+)(?::(\d{1,5}))?$/.exec(s);
  if (m) return { hostname: m[1], port: m[2] ? +m[2] : 80 };
  return null;
}

class UpstreamError extends HttpError {
  constructor(status, message, { unreachable = false, code } = {}) {
    super(status, message);
    this.unreachable = unreachable;
    this.code = code;
  }
}

const UNREACHABLE = new Set(["ECONNREFUSED", "EHOSTUNREACH", "ENETUNREACH", "ENOTFOUND", "EAI_AGAIN", "EHOSTDOWN", "EADDRNOTAVAIL", "DIAL_TIMEOUT"]);

function mapError(e) {
  if (e instanceof UpstreamError) return e;
  const code = e?.code || "";
  if (UNREACHABLE.has(code)) return new UpstreamError(502, `controller unreachable (${code === "DIAL_TIMEOUT" ? "no answer" : code})`, { unreachable: true, code });
  if (code === "HEADER_TIMEOUT") return new UpstreamError(504, "controller did not answer in time", { code });
  if (code === "IDLE_TIMEOUT" || code === "TOTAL_TIMEOUT") return new UpstreamError(504, "controller stopped sending", { code });
  if (code === "ABORT_ERR" || e?.name === "AbortError") return new UpstreamError(499, "request cancelled", { code: "ABORT" });
  return new UpstreamError(502, `controller connection failed (${code || e?.message || "error"})`, { code });
}

const codedError = (code, msg) => Object.assign(new Error(msg), { code });

export class ControllerLink {
  constructor(controller, opts = {}) {
    this.opts = { ...DEFAULTS, ...opts };
    this.queue = new FifoQueue({ maxQueue: this.opts.maxQueue, waitMs: this.opts.queueWaitMs });
    this.downUntil = 0;
    this.downReason = "";
    this.lastActivity = 0;      // last browser request (proxy or websocket)
    this.wsSockets = new Set(); // open websocket pipes (client sockets)
    this.inflight = 0;
    this.setController(controller);
  }

  setController(c) {
    this.controller = c;
    this.target = parseHost(c.host);
  }

  get id() { return this.controller.id; }

  close() {
    this.queue.close();
    for (const s of this.wsSockets) s.destroy();
  }

  noteUnreachable(err) {
    this.downUntil = Date.now() + this.opts.breakerMs;
    this.downReason = err.message;
  }
  noteReachable() { this.downUntil = 0; this.downReason = ""; }

  // Opens one HTTP exchange with the controller. Resolves with { upReq, upRes }
  // once response headers arrive. The caller owns the response stream.
  // Must only be called while holding this link's queue turn.
  open({ method = "GET", path = "/", headers = {}, body = null, headerTimeoutMs, signal }) {
    if (!this.target) return Promise.reject(new UpstreamError(502, "controller has an invalid host"));
    if (Date.now() < this.downUntil) return Promise.reject(new UpstreamError(502, this.downReason || "controller unreachable", { unreachable: true }));
    const o = this.opts;
    const htMs = headerTimeoutMs ?? (SLOW_PATHS.test(path) ? o.slowHeaderTimeoutMs : o.headerTimeoutMs);
    return new Promise((resolve, reject) => {
      let settled = false;
      const hdrs = { ...headers, host: this.controller.host, connection: "close" };
      const upReq = http.request({
        hostname: this.target.hostname, port: this.target.port, method, path, headers: hdrs,
        agent: false, signal,
      });
      const fail = e => {
        if (settled) return;
        settled = true;
        clearTimeout(dialT); clearTimeout(headT);
        upReq.destroy();
        const err = mapError(e);
        if (err.unreachable) this.noteUnreachable(err);
        reject(err);
      };
      let dialT = null;
      const headT = setTimeout(() => fail(codedError("HEADER_TIMEOUT", "header timeout")), htMs);
      upReq.on("socket", s => {
        if (!s.connecting) return;
        dialT = setTimeout(() => fail(codedError("DIAL_TIMEOUT", "dial timeout")), o.dialTimeoutMs);
        s.once("connect", () => clearTimeout(dialT));
      });
      upReq.on("error", fail);
      upReq.on("response", upRes => {
        if (settled) { upRes.destroy(); return; }
        settled = true;
        clearTimeout(dialT); clearTimeout(headT);
        this.noteReachable();
        resolve({ upReq, upRes });
      });
      if (body && typeof body.pipe === "function") {
        // pipe(), not pipeline(): if the controller fails, the browser's
        // socket must stay usable so it can get a JSON error back.
        body.on("error", fail);
        body.pipe(upReq);
      } else {
        upReq.end(body ?? undefined);
      }
    });
  }

  // Server-internal request: queued, buffered, JSON helpers.
  // → { status, headers, body: Buffer, json() }
  request({ method = "GET", path, json, timeoutMs, waitMs, signal } = {}) {
    return this.queue.run(async () => {
      this.inflight++;
      try {
        const headers = { accept: "application/json" };
        let body = null;
        if (json !== undefined) { body = Buffer.from(JSON.stringify(json)); headers["content-type"] = "application/json"; headers["content-length"] = body.length; }
        const { upRes } = await this.open({ method, path, headers, body, headerTimeoutMs: timeoutMs, signal });
        const buf = await readAll(upRes, this.opts.maxInternalBody, this.opts.idleTimeoutMs);
        return {
          status: upRes.statusCode, headers: upRes.headers, body: buf,
          json() { try { return JSON.parse(buf.toString("utf8")); } catch { throw new UpstreamError(502, "controller sent invalid JSON"); } },
        };
      } catch (e) { throw mapError(e); }
      finally { this.inflight--; }
    }, { signal, waitMs });
  }

  // GET/POST returning parsed JSON, throwing on HTTP errors.
  // A 503 from WLED means "busy, not done": the request is repeated (busyRetries
  // times) so a power switch or a schedule doesn't fail on one busy moment.
  async json(path, body, opts = {}) {
    let r;
    for (let attempt = 0; ; attempt++) {
      r = await this.request({ method: body === undefined ? "GET" : "POST", path, json: body, ...opts });
      if (r.status !== 503 || attempt >= this.opts.busyRetries) break;
      await new Promise(res => setTimeout(res, this.opts.busyRetryMs * (attempt + 1)));
    }
    if (r.status < 200 || r.status >= 300) throw new UpstreamError(502, `controller answered HTTP ${r.status} for ${path}`, { code: "HTTP_" + r.status });
    return r.json();
  }
}

function readAll(stream, limit, idleMs) {
  return new Promise((resolve, reject) => {
    const chunks = []; let n = 0;
    const done = (e, v) => { stream.socket?.setTimeout(0); e ? (stream.destroy(), reject(e)) : resolve(v); };
    stream.socket?.setTimeout(idleMs, () => done(codedError("IDLE_TIMEOUT", "idle")));
    stream.on("data", c => { n += c.length; if (n > limit) return done(new UpstreamError(502, "controller response too large")); chunks.push(c); });
    stream.on("end", () => done(null, Buffer.concat(chunks)));
    stream.on("error", e => done(e));
    stream.on("aborted", () => done(codedError("ECONNRESET", "aborted")));
  });
}

// Proxies a browser request to the controller. `subPath` starts with "/".
export async function proxyHttp(req, res, link, subPath, { log } = {}) {
  link.lastActivity = Date.now();
  const ac = new AbortController();
  const onClose = () => { if (!res.writableFinished) ac.abort(); };
  res.on("close", onClose);
  const headers = {};
  for (const [k, v] of Object.entries(req.headers)) if (!HOP.has(k) && !k.startsWith("x-forwarded")) headers[k] = v;
  const hasBody = req.headers["content-length"] ? +req.headers["content-length"] > 0 : !!req.headers["transfer-encoding"];
  if (!hasBody) delete headers["content-length"];
  const totalMs = link.opts.totalTimeoutMs;
  try {
    await link.queue.run(async () => {
      if (ac.signal.aborted) return;
      link.inflight++;
      const totalT = setTimeout(() => ac.abort(codedError("TOTAL_TIMEOUT", "total timeout")), totalMs);
      try {
        let upRes;
        // A busy ESP32 answers 503 now and then: retry reads (no body, safe to
        // repeat) a couple of times while holding the turn, so pages see the answer.
        for (let attempt = 0; ; attempt++) {
          ({ upRes } = await link.open({ method: req.method, path: subPath, headers, body: hasBody ? req : null, signal: ac.signal }));
          const retry = upRes.statusCode === 503 && !hasBody && (req.method === "GET" || req.method === "HEAD") && attempt < link.opts.busyRetries;
          if (!retry) break;
          upRes.resume();
          await new Promise(r => setTimeout(r, link.opts.busyRetryMs * (attempt + 1)));
          if (ac.signal.aborted) return;
        }
        const out = {};
        for (const [k, v] of Object.entries(upRes.headers)) if (!HOP.has(k)) out[k] = v;
        const status = upRes.statusCode;
        const ct = upRes.headers["content-type"];
        const len = upRes.headers["content-length"];
        const gzip = req.method !== "HEAD" && status !== 204 && status !== 304 && !upRes.headers["content-encoding"]
          && isGzipAccepted(req) && isCompressible(ct) && (len === undefined || +len >= 512);
        if (gzip) {
          delete out["content-length"];
          out["content-encoding"] = "gzip";
          out["vary"] = out["vary"] ? out["vary"] + ", Accept-Encoding" : "Accept-Encoding";
        }
        res.writeHead(status, out);
        upRes.socket?.setTimeout(link.opts.idleTimeoutMs, () => upRes.destroy(codedError("IDLE_TIMEOUT", "idle")));
        if (gzip) await pipeline(upRes, zlib.createGzip({ level: 6 }), res);
        else await pipeline(upRes, res);
      } finally {
        clearTimeout(totalT);
        link.inflight--;
      }
    }, { signal: ac.signal });
  } catch (e) {
    if (ac.signal.aborted && res.destroyed) return;   // the browser went away
    const err = e instanceof HttpError ? e : mapError(e);
    if (!res.headersSent) {
      sendJson(res, err.status === 499 ? 504 : err.status, { error: err.message }, { connection: "close" });
    } else {
      log?.debug(`proxy ${link.id} ${subPath}: ${err.message} after headers`);
      res.destroy();
    }
  } finally {
    res.off("close", onClose);
    // An unread request body (rejected while queued): don't keep the socket.
    if (hasBody && !req.complete) res.on("finish", () => req.destroy());
  }
}
