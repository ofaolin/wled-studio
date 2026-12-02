// Module worker running the vision core off the main thread (see vision-client.js).
// Request:  { id, op, img: { width, height, data } | null, imgKey, opts }
//           img is omitted (null) when the worker already holds the image under imgKey.
// Response: { id, ok: true, result } | { id, ok: false, error }
// Large result buffers are transferred back, not copied.
import * as V from "./vision.js";

const OPS = { wireframe: V.wireframe, traceRoofline: V.traceRoofline, edgeMap: V.edgeMap, snapSegment: (img, o) => V.snapSegment(img, o.a, o.b, o) };
let cachedKey = null, cachedImg = null;

self.onmessage = e => {
  const { id, op, img, imgKey, opts } = e.data || {};
  try {
    const fn = OPS[op];
    if (!fn) throw new Error(`vision: unknown op "${op}"`);
    let src = img;
    if (src) { cachedKey = imgKey; cachedImg = src; }
    else if (imgKey != null && imgKey === cachedKey) src = cachedImg;
    else throw new Error("vision: image missing");
    const result = fn(src, opts || {});
    const transfer = [];
    if (result && result.data && result.data.buffer) transfer.push(result.data.buffer);
    if (result && result.edges && result.edges.buffer) transfer.push(result.edges.buffer);
    if (result && result.mag && result.mag.buffer) transfer.push(result.mag.buffer);
    self.postMessage({ id, ok: true, result }, transfer);
  } catch (err) {
    self.postMessage({ id, ok: false, error: String(err && err.message || err) });
  }
};
