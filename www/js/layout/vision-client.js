// Browser front-end for the vision core (vision.js): image loading plus
// off-main-thread processing in a module worker (vision-worker.js), with a
// main-thread fallback when workers are unavailable.
//
//   loadImageData(src, maxSize = 1200) → { img: ImageData, scale, width, height }
//       src: data URL / blob URL / URL / Blob / ImageBitmap / <img>. The image is
//       downscaled so its longest side ≤ maxSize. `scale` = original px per
//       processing px (≥ 1); width/height = original size.
//   runVision(op, img, opts) → result of vision[op](img, opts)
//       op: "wireframe" | "traceRoofline" | "edgeMap". Coordinates in the result
//       (traceRoofline segments/skyline) are in `img` (processing) pixels:
//       multiply by `scale` for original-image px, or map straight to layout
//       coords with bg.x + px * bg.w / img.width.
//       Each call gets a fresh token; a newer call for the same op supersedes an
//       older pending one, which rejects with an Error whose name is "AbortError"
//       (check `e.name === "AbortError"` and ignore). The superseded worker is
//       terminated so stale work stops immediately.
//       The input pixels are sent to each op's worker once per image (cached by
//       object identity), so repeated calls with the same `img` (e.g. a detail
//       slider) don't resend them; pass opts.transfer = true to transfer the
//       buffer instead of copying (detaches `img.data`). Result buffers are
//       transferred back, never copied.
//   wireframeDataUrl(src, { detail, color, alpha, glow, maxSize = 1600 }) → "data:image/png;base64,…"
//   chainSegments (re-exported from vision.js)
import * as V from "./vision.js";

export { chainSegments } from "./vision.js";

const OPS = ["wireframe", "traceRoofline", "edgeMap"];
const WORKER_URL = new URL("./vision-worker.js", import.meta.url);
let workersBroken = typeof Worker === "undefined";
const slots = new Map(); // op → { worker, imgKey, pending: { id, resolve, reject } | null }
const imgKeys = new WeakMap();
let nextKey = 1, nextId = 1;
const latest = new Map(); // op → newest token

function abortError() {
  const e = new Error("vision: superseded by a newer call");
  e.name = "AbortError";
  return e;
}

function keyOf(img) {
  let k = imgKeys.get(img);
  if (!k) { k = nextKey++; imgKeys.set(img, k); }
  return k;
}

function slotFor(op) {
  let s = slots.get(op);
  if (s && s.worker) return s;
  const worker = new Worker(WORKER_URL, { type: "module" });
  s = { worker, imgKey: null, pending: null };
  worker.onmessage = e => {
    const { id, ok, result, error } = e.data || {};
    const p = s.pending;
    if (!p || p.id !== id) return; // stale
    s.pending = null;
    if (ok) p.resolve(result); else p.reject(new Error(error));
  };
  worker.onerror = e => {
    // module workers unsupported, script failed to load, or a crash: fall back for this and future calls
    e.preventDefault?.();
    const p = s.pending;
    s.pending = null;
    killSlot(op);
    if (!s.everReplied) workersBroken = true;
    if (p) p.fallback();
  };
  slots.set(op, s);
  return s;
}

function killSlot(op) {
  const s = slots.get(op);
  if (!s) return;
  try { s.worker.terminate(); } catch { /* ignore */ }
  slots.delete(op);
}

async function runLocal(op, img, opts, token) {
  await new Promise(r => setTimeout(r, 0)); // let a newer call supersede before blocking
  if (latest.get(op) !== token) throw abortError();
  const r = V[op](img, opts);
  if (latest.get(op) !== token) throw abortError();
  return r;
}

export async function runVision(op, img, opts = {}) {
  if (!OPS.includes(op)) throw new Error(`vision: unknown op "${op}"`);
  if (!img || !img.data) throw new TypeError("vision: expected ImageData-like { width, height, data }");
  const token = nextId++;
  latest.set(op, token);
  // supersede: reject the pending call for this op and stop its worker
  const old = slots.get(op);
  if (old && old.pending) { const p = old.pending; old.pending = null; killSlot(op); p.reject(abortError()); }
  const { transfer = false, ...o } = opts || {};
  if (workersBroken) return runLocal(op, img, o, token);
  let s;
  try { s = slotFor(op); } catch { workersBroken = true; return runLocal(op, img, o, token); }
  return new Promise((resolve, reject) => {
    s.pending = {
      id: token,
      resolve: r => { s.everReplied = true; latest.get(op) === token ? resolve(r) : reject(abortError()); },
      reject: e => { s.everReplied = true; reject(e); },
      fallback: () => runLocal(op, img, o, token).then(resolve, reject),
    };
    const key = keyOf(img);
    const msg = { id: token, op, opts: o, imgKey: key, img: null };
    const xfer = [];
    if (s.imgKey !== key) {
      if (transfer) { msg.img = { width: img.width, height: img.height, data: img.data }; xfer.push(img.data.buffer); }
      else msg.img = { width: img.width, height: img.height, data: new Uint8ClampedArray(img.data) };
      if (!transfer) xfer.push(msg.img.data.buffer); // the copy is ours: move it, don't clone it again
      s.imgKey = key;
    }
    try { s.worker.postMessage(msg, xfer); }
    catch (e) { s.pending = null; killSlot(op); workersBroken = true; runLocal(op, img, o, token).then(resolve, reject); }
  });
}

async function decodeSource(src) {
  if (typeof ImageBitmap !== "undefined" && src instanceof ImageBitmap) return src;
  if (typeof Blob !== "undefined" && src instanceof Blob && typeof createImageBitmap === "function") return createImageBitmap(src);
  if (typeof HTMLImageElement !== "undefined" && src instanceof HTMLImageElement) { if (!src.complete) await src.decode(); return src; }
  if (typeof src !== "string") throw new TypeError("vision: unsupported image source");
  const im = new Image();
  im.decoding = "async";
  if (!/^(data|blob):/.test(src)) im.crossOrigin = "anonymous";
  im.src = src;
  try { await im.decode(); }
  catch { await new Promise((res, rej) => { if (im.complete && im.naturalWidth) res(); else { im.onload = res; im.onerror = () => rej(new Error("vision: could not load image")); } }); }
  return im;
}

function canvas2d(w, h) {
  if (typeof OffscreenCanvas !== "undefined") { const c = new OffscreenCanvas(w, h); return [c, c.getContext("2d", { willReadFrequently: true })]; }
  const c = document.createElement("canvas"); c.width = w; c.height = h;
  return [c, c.getContext("2d", { willReadFrequently: true })];
}

export async function loadImageData(src, maxSize = 1200) {
  const im = await decodeSource(src);
  const W = im.naturalWidth || im.width, H = im.naturalHeight || im.height;
  if (!W || !H) throw new Error("vision: empty image");
  const k = Math.min(1, maxSize / Math.max(W, H));
  const w = Math.max(1, Math.round(W * k)), h = Math.max(1, Math.round(H * k));
  const [, ctx] = canvas2d(w, h);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(im, 0, 0, w, h);
  return { img: ctx.getImageData(0, 0, w, h), scale: W / w, width: W, height: H };
}

export async function wireframeDataUrl(src, { detail = 0.5, color = [106, 168, 255], alpha = 0.9, glow = true, maxSize = 1600 } = {}) {
  const { img } = await loadImageData(src, maxSize);
  const r = await runVision("wireframe", img, { detail, color, alpha, glow, transfer: true });
  const [c, ctx] = canvas2d(r.width, r.height);
  ctx.putImageData(new ImageData(r.data, r.width, r.height), 0, 0);
  if (c.toDataURL) return c.toDataURL("image/png");
  const blob = await c.convertToBlob({ type: "image/png" });
  return new Promise((res, rej) => { const fr = new FileReader(); fr.onload = () => res(fr.result); fr.onerror = () => rej(fr.error); fr.readAsDataURL(blob); });
}
