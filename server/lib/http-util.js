// Small HTTP helpers shared by the API, proxy and static server.

export class HttpError extends Error {
  constructor(status, message, extra) {
    super(message);
    this.status = status;
    this.extra = extra;
  }
}

export const isGzipAccepted = req => /\bgzip\b/i.test(String(req.headers["accept-encoding"] || ""));

export function sendJson(res, status, body, headers = {}) {
  if (res.headersSent || res.destroyed) { try { res.end(); } catch {} return; }
  const data = Buffer.from(JSON.stringify(body));
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": data.length,
    "Cache-Control": "no-store",
    ...headers,
  });
  res.end(data);
}

export function sendError(res, err, log) {
  if (err instanceof HttpError) return sendJson(res, err.status, { error: err.message, ...(err.extra || {}) });
  log?.error("request failed:", err);
  return sendJson(res, 500, { error: "internal error: " + (err?.message || String(err)) });
}

// An oversized body is read and thrown away before answering 413, so the
// client can finish sending and sees the 413 instead of a connection reset.
// Bodies over DRAIN_MAX aren't worth reading: the connection is closed.
const DRAIN_MAX = 64 * 1024 * 1024;
function tooLarge(req, limit, already = 0) {
  const err = new HttpError(413, `request body too large (max ${fmtBytes(limit)})`);
  return new Promise(resolve => {
    let n = already;
    const done = () => { req.off("data", onData); resolve(err); };
    const onData = c => { n += c.length; if (n > DRAIN_MAX) { req.closeAfterResponse = true; req.pause(); done(); } };
    if (req.complete) return resolve(err);
    req.on("data", onData);
    req.once("end", done);
    req.once("close", done);
    req.resume();
  });
}

// Reads a request body up to `limit` bytes. Rejects with 413 when it's larger
// (without buffering the rest), 400 on aborted uploads.
export function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    const declared = Number(req.headers["content-length"]);
    if (Number.isFinite(declared) && declared > limit) {
      if (declared > DRAIN_MAX) { req.closeAfterResponse = true; return reject(new HttpError(413, `request body too large (max ${fmtBytes(limit)})`)); }
      return tooLarge(req, limit).then(reject);
    }
    const chunks = [];
    let size = 0, done = false;
    const finish = (err, val) => {
      if (done) return;
      done = true;
      req.off("data", onData); req.off("end", onEnd); req.off("error", onErr); req.off("aborted", onAbort);
      err ? reject(err) : resolve(val);
    };
    const onData = c => {
      size += c.length;
      if (size > limit) {
        chunks.length = 0;
        req.off("data", onData); req.off("end", onEnd);
        return tooLarge(req, limit, size).then(e => finish(e));
      }
      chunks.push(c);
    };
    const onEnd = () => finish(null, Buffer.concat(chunks, size));
    const onErr = e => finish(new HttpError(400, "request body error: " + e.message));
    const onAbort = () => finish(new HttpError(400, "request aborted"));
    req.on("data", onData); req.on("end", onEnd); req.on("error", onErr); req.on("aborted", onAbort);
  });
}

export async function readJson(req, limit = 256 * 1024) {
  const buf = await readBody(req, limit);
  if (!buf.length) return {};
  try { return JSON.parse(buf.toString("utf8")); }
  catch { throw new HttpError(400, "body is not valid JSON"); }
}

export function fmtBytes(n) {
  return n >= 1048576 ? (n / 1048576).toFixed(0) + " MB" : n >= 1024 ? (n / 1024).toFixed(0) + " KB" : n + " B";
}

// Content types that are worth gzipping.
export const isCompressible = ct => /^(text\/|application\/(json|javascript|xml|manifest\+json|x-javascript)|image\/svg\+xml)/i.test(String(ct || ""));

export const sleep = (ms, signal) => new Promise((resolve) => {
  const t = setTimeout(done, ms);
  function done() { clearTimeout(t); signal?.removeEventListener("abort", done); resolve(); }
  signal?.addEventListener("abort", done, { once: true });
});
