// Static files from www/: MIME types, ETag/304, gzip, no traversal.
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import zlib from "node:zlib";
import { isGzipAccepted, isCompressible } from "./http-util.js";

export const MIME = {
  ".html": "text/html; charset=utf-8", ".htm": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8", ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8", ".json": "application/json; charset=utf-8",
  ".map": "application/json; charset=utf-8",
  ".webmanifest": "application/manifest+json; charset=utf-8",
  ".wasm": "application/wasm",
  ".svg": "image/svg+xml", ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg",
  ".gif": "image/gif", ".webp": "image/webp", ".avif": "image/avif", ".ico": "image/x-icon",
  ".woff2": "font/woff2", ".woff": "font/woff", ".ttf": "font/ttf", ".otf": "font/otf",
  ".txt": "text/plain; charset=utf-8", ".md": "text/plain; charset=utf-8", ".xml": "application/xml; charset=utf-8",
};
const NO_CACHE = new Set([".html", ".htm", ".js", ".mjs", ".css", ".json", ".map", ".webmanifest", ".wasm"]);
const GZIP_CACHE_MAX = 32 * 1024 * 1024;

export function createStatic(root) {
  root = path.resolve(root);
  const gz = new Map();   // path → { key, buf }
  let gzBytes = 0;

  async function gzipped(file, st) {
    const key = st.size + ":" + st.mtimeMs;
    const hit = gz.get(file);
    if (hit && hit.key === key) { gz.delete(file); gz.set(file, hit); return hit.buf; }
    const buf = zlib.gzipSync(await fsp.readFile(file), { level: 9 });
    if (hit) { gzBytes -= hit.buf.length; gz.delete(file); }
    gz.set(file, { key, buf }); gzBytes += buf.length;
    for (const [k, v] of gz) { if (gzBytes <= GZIP_CACHE_MAX) break; gz.delete(k); gzBytes -= v.buf.length; }
    return buf;
  }

  // Returns true when it handled the request.
  return async function serve(req, res, pathname) {
    if (req.method !== "GET" && req.method !== "HEAD") return false;
    let rel;
    try { rel = decodeURIComponent(pathname); } catch { return notFound(res); }
    if (rel.includes("\0") || rel.includes("\\")) return notFound(res);
    if (rel.endsWith("/")) rel += "index.html";
    const file = path.resolve(root, "." + path.posix.normalize("/" + rel));
    if (file !== root && !file.startsWith(root + path.sep)) return notFound(res);
    if (path.relative(root, file).split(path.sep).some(p => p.startsWith("."))) return notFound(res);
    let st;
    try { st = await fsp.stat(file); } catch { return false; }
    if (st.isDirectory()) {
      res.writeHead(301, { Location: pathname.replace(/\/?$/, "/") });
      res.end();
      return true;
    }
    if (!st.isFile()) return false;
    const ext = path.extname(file).toLowerCase();
    const type = MIME[ext] || "application/octet-stream";
    const etag = `W/"${st.size.toString(16)}-${Math.floor(st.mtimeMs).toString(16)}"`;
    const headers = {
      "Content-Type": type,
      "ETag": etag,
      "Last-Modified": st.mtime.toUTCString(),
      "Cache-Control": NO_CACHE.has(ext) ? "no-cache" : "public, max-age=3600",
      "X-Content-Type-Options": "nosniff",
    };
    const compress = isCompressible(type) || ext === ".wasm";
    if (compress) headers["Vary"] = "Accept-Encoding";
    const inm = req.headers["if-none-match"];
    if (inm && inm.split(/\s*,\s*/).some(t => t === etag || t === "*")) {
      res.writeHead(304, headers);
      res.end();
      return true;
    }
    if (compress && st.size > 256 && isGzipAccepted(req)) {
      const buf = await gzipped(file, st);
      headers["Content-Encoding"] = "gzip";
      headers["Content-Length"] = buf.length;
      res.writeHead(200, headers);
      res.end(req.method === "HEAD" ? undefined : buf);
      return true;
    }
    headers["Content-Length"] = st.size;
    res.writeHead(200, headers);
    if (req.method === "HEAD") { res.end(); return true; }
    const s = fs.createReadStream(file);
    s.on("error", () => res.destroy());
    s.pipe(res);
    return true;
  };
}

function notFound(res) {
  res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
  res.end("not found");
  return true;
}
