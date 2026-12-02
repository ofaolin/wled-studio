// Image-processing core for the layout designer: photo → line-art "wireframe"
// background and automatic roofline tracing. Pure functions, no DOM, no deps —
// runs in browsers, module workers and Node.
//
// `img` is ImageData-like: { width, height, data: Uint8ClampedArray RGBA }.
// All coordinates are in `img` pixels (x right, y down).
//
//   edgeMap(img, { detail })        → { width, height, edges: Uint8Array (1 = edge), mag: Float32Array }
//   wireframe(img, { detail, color, alpha, glow }) → { width, height, data } transparent RGBA line art
//   traceRoofline(img, { box, detail }) → { segments: [{ id, a, b, score, kind, selected, angle, length }], skyline }
//   chainSegments(segments, { joinDist }) → [[[x, y], ...], ...] polylines
//   snapSegment(img, a, b, { band, detail, angTol }) → { a, b, snapped, score, angle, length } (stroke → nearby edge)
//
// Pipeline overview
//   luma → separable Gaussian → Sobel → structure-tensor coherence (texture vs.
//   structure) → Canny (NMS + hysteresis, percentile thresholds scaled by
//   `detail`) → connected components scored by size/straightness/coherence.
//   Straight structure comes from an LSD-style detector (region growing on the
//   level-line orientation, rectangle fit, density check) followed by
//   collinear merging with gap tolerance. The roofline tracer adds a sky
//   probability map and a dynamic-programming skyline seam, then scores
//   segments by how they sit on the silhouette (rakes, ridges) or hang beneath
//   a roof band connected to it (eaves, cross gables, garages).

const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const clamp01 = v => (v < 0 ? 0 : v > 1 ? 1 : v);
const smooth01 = (v, a, b) => { const t = clamp01((v - a) / (b - a)); return t * t * (3 - 2 * t); };
const DEG = Math.PI / 180;

/** Characteristic length: 1 at ~1000 px longest side. Pixel-sized tunables scale with it. */
function scaleOf(w, h) { return clamp(Math.max(w, h) / 1000, 0.25, 3); }

function checkImg(img) {
  const w = img && img.width | 0, h = img && img.height | 0;
  if (!img || w < 0 || h < 0 || !img.data || img.data.length < w * h * 4) throw new TypeError("vision: expected ImageData-like { width, height, data }");
  return [w, h];
}

// ------------------------------------------------------------------ basics

/** RGBA → luma (0..255). Transparent pixels are treated as black. */
export function luma(img) {
  const [w, h] = checkImg(img), d = img.data, n = w * h, L = new Float32Array(n);
  for (let i = 0, j = 0; i < n; i++, j += 4) L[i] = (0.299 * d[j] + 0.587 * d[j + 1] + 0.114 * d[j + 2]) * (d[j + 3] / 255);
  return L;
}

/** Separable Gaussian blur with clamped borders. */
export function gaussBlur(src, w, h, sigma) {
  if (!(sigma > 0.25) || w < 2 || h < 2) return Float32Array.from(src);
  const r = Math.max(1, Math.ceil(sigma * 3)), k = new Float32Array(2 * r + 1);
  let s = 0;
  for (let i = -r; i <= r; i++) s += (k[i + r] = Math.exp(-(i * i) / (2 * sigma * sigma)));
  for (let i = 0; i < k.length; i++) k[i] /= s;
  const tmp = new Float32Array(w * h), out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    const row = y * w;
    for (let x = 0; x < w; x++) {
      let acc = 0;
      if (x >= r && x < w - r) { for (let t = -r, o = row + x - r; t <= r; t++, o++) acc += k[t + r] * src[o]; }
      else for (let t = -r; t <= r; t++) acc += k[t + r] * src[row + clamp(x + t, 0, w - 1)];
      tmp[row + x] = acc;
    }
  }
  for (let y = 0; y < h; y++) {
    const inner = y >= r && y < h - r;
    for (let x = 0; x < w; x++) {
      let acc = 0;
      if (inner) { for (let t = -r, o = (y - r) * w + x; t <= r; t++, o += w) acc += k[t + r] * tmp[o]; }
      else for (let t = -r; t <= r; t++) acc += k[t + r] * tmp[clamp(y + t, 0, h - 1) * w + x];
      out[y * w + x] = acc;
    }
  }
  return out;
}

/** Box mean with radius r (separable running sums, clamped window). */
function boxMean(src, w, h, r) {
  const tmp = new Float32Array(w * h), out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    const row = y * w;
    let acc = 0;
    for (let x = 0; x <= Math.min(r, w - 1); x++) acc += src[row + x];
    for (let x = 0; x < w; x++) {
      const lo = x - r, hi = x + r;
      tmp[row + x] = acc / (Math.min(hi, w - 1) - Math.max(lo, 0) + 1);
      if (hi + 1 < w) acc += src[row + hi + 1];
      if (lo >= 0) acc -= src[row + lo];
    }
  }
  for (let x = 0; x < w; x++) {
    let acc = 0;
    for (let y = 0; y <= Math.min(r, h - 1); y++) acc += tmp[y * w + x];
    for (let y = 0; y < h; y++) {
      const lo = y - r, hi = y + r;
      out[y * w + x] = acc / (Math.min(hi, h - 1) - Math.max(lo, 0) + 1);
      if (hi + 1 < h) acc += tmp[(hi + 1) * w + x];
      if (lo >= 0) acc -= tmp[lo * w + x];
    }
  }
  return out;
}

/** Sobel gradients. Border pixels get 0. */
function sobel(L, w, h) {
  const n = w * h, gx = new Float32Array(n), gy = new Float32Array(n), mag = new Float32Array(n);
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1, i = y * w + 1; x < w - 1; x++, i++) {
      const a = L[i - w - 1], b = L[i - w], c = L[i - w + 1], d = L[i - 1], f = L[i + 1], g = L[i + w - 1], hh = L[i + w], k = L[i + w + 1];
      const X = c + 2 * f + k - a - 2 * d - g, Y = g + 2 * hh + k - a - 2 * b - c;
      gx[i] = X; gy[i] = Y; mag[i] = Math.sqrt(X * X + Y * Y);
    }
  }
  return { gx, gy, mag };
}

/** Value at quantile q (0..1) of the positive entries of `arr` (histogram based). */
function quantile(arr, q, mask = null) {
  let max = 0, cnt = 0;
  for (let i = 0; i < arr.length; i++) if (arr[i] > 0 && (!mask || mask[i])) { cnt++; if (arr[i] > max) max = arr[i]; }
  if (!cnt) return 0;
  const B = 2048, hist = new Uint32Array(B), sc = (B - 1) / max;
  for (let i = 0; i < arr.length; i++) if (arr[i] > 0 && (!mask || mask[i])) hist[(arr[i] * sc) | 0]++;
  const target = q * cnt;
  for (let b = 0, acc = 0; b < B; b++) { acc += hist[b]; if (acc >= target) return (b + 0.5) / sc; }
  return max;
}

/** Structure-tensor coherence (0 = isotropic texture, 1 = single orientation). */
function coherence(gx, gy, w, h, r) {
  const n = w * h, xx = new Float32Array(n), yy = new Float32Array(n), xy = new Float32Array(n);
  for (let i = 0; i < n; i++) { const a = gx[i] / 64, b = gy[i] / 64; xx[i] = a * a; yy[i] = b * b; xy[i] = a * b; }
  const Jxx = boxMean(xx, w, h, r), Jyy = boxMean(yy, w, h, r), Jxy = boxMean(xy, w, h, r), c = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const t = Jxx[i] + Jyy[i], dd = Jxx[i] - Jyy[i];
    c[i] = t > 1e-6 ? Math.sqrt(dd * dd + 4 * Jxy[i] * Jxy[i]) / t : 0;
  }
  return c;
}

// ------------------------------------------------------------------ Canny + components

function analyzeEdges(img, detail) {
  const [w, h] = checkImg(img), n = w * h, d = clamp01(+detail || 0);
  const res = { width: w, height: h, edges: new Uint8Array(n), mag: new Float32Array(n), tone: new Float32Array(n), k: scaleOf(w, h) };
  if (w < 3 || h < 3) return res;
  const k = res.k;
  const L = gaussBlur(luma(img), w, h, (1.0 + 1.5 * (1 - d)) * k);
  const { gx, gy, mag } = sobel(L, w, h);
  res.mag = mag; res.gx = gx; res.gy = gy;
  const coh = coherence(gx, gy, w, h, Math.max(2, Math.round(4 * k)));
  // texture energy: mean gradient around a pixel relative to the pixel's own gradient
  const energy = boxMean(mag, w, h, Math.max(3, Math.round(7 * k)));
  // weighted magnitude used for thresholds: isotropic busy texture is damped
  const wm = new Float32Array(n);
  // non-maximum suppression on the raw magnitude
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1, i = y * w + 1; x < w - 1; x++, i++) {
      const m = mag[i];
      if (m < 1) continue;
      const ax = Math.abs(gx[i]), ay = Math.abs(gy[i]);
      let n1, n2;
      if (ay <= ax * 0.4142) { n1 = mag[i - 1]; n2 = mag[i + 1]; }
      else if (ay >= ax * 2.4142) { n1 = mag[i - w]; n2 = mag[i + w]; }
      else if (gx[i] * gy[i] > 0) { n1 = mag[i - w - 1]; n2 = mag[i + w + 1]; }
      else { n1 = mag[i - w + 1]; n2 = mag[i + w - 1]; }
      if (m >= n1 && m > n2) {
        const c = coh[i], busy = energy[i] / m; // busy ≈ 0.1 for an isolated edge, ≥0.4 inside texture
        wm[i] = m * (0.3 + 0.7 * smooth01(c, 0.25, 0.7)) * (1 - 0.6 * smooth01(busy, 0.22, 0.5));
      }
    }
  }
  const hi = Math.max(8, quantile(wm, 0.93 - 0.2 * d)), lo = Math.max(4, hi * (0.35 + 0.1 * (1 - d)));
  const E = res.edges, stack = new Int32Array(n);
  for (let i = 0; i < n; i++) {
    if (wm[i] < hi || E[i]) continue;
    let sp = 0; stack[sp++] = i; E[i] = 1;
    while (sp) {
      const p = stack[--sp], x = p % w;
      for (let dy = -w; dy <= w; dy += w) for (let dx = -1; dx <= 1; dx++) {
        const q = p + dy + dx;
        if (q < 0 || q >= n || x + dx < 0 || x + dx >= w || E[q] || wm[q] < lo) continue;
        E[q] = 1; stack[sp++] = q;
      }
    }
  }
  // connected components: drop specks and texture, classify tone (1 strong / weak secondary)
  const lab = new Int32Array(n), pts = new Int32Array(n), cStr = [0], cCnt = [0], minLen = Math.max(4, Math.round((8 + 34 * (1 - d)) * k));
  let comp = 0;
  for (let s = 0; s < n; s++) {
    if (!E[s] || lab[s]) continue;
    comp++;
    let cnt = 0, sp = 0; stack[sp++] = s; lab[s] = comp;
    let minx = 1e9, maxx = -1, miny = 1e9, maxy = -1, sc = 0, sm = 0;
    while (sp) {
      const p = stack[--sp], x = p % w, y = (p - x) / w;
      pts[cnt++] = p; sc += coh[p]; sm += mag[p];
      if (x < minx) minx = x; if (x > maxx) maxx = x; if (y < miny) miny = y; if (y > maxy) maxy = y;
      for (let dy = -w; dy <= w; dy += w) for (let dx = -1; dx <= 1; dx++) {
        const q = p + dy + dx;
        if (q < 0 || q >= n || x + dx < 0 || x + dx >= w || !E[q] || lab[q]) continue;
        lab[q] = comp; stack[sp++] = q;
      }
    }
    const ext = Math.hypot(maxx - minx + 1, maxy - miny + 1), straight = ext / cnt, mc = sc / cnt;
    cStr.push(straight); cCnt.push(cnt);
    let tone;
    if (cnt < minLen) tone = 0;
    else {
      // structure: long, straight-ish and coherent; texture: short, wiggly, isotropic
      const sLen = smooth01(cnt, minLen, minLen * 5), sStr = smooth01(straight, 0.3, 0.75), sCoh = smooth01(mc, 0.35, 0.75);
      const q = 0.45 * sLen + 0.3 * sStr + 0.25 * sCoh;
      tone = q < 0.28 ? 0 : q < 0.55 ? 0.45 : 1;
      if (tone && cnt < minLen * 2 && mc < 0.4) tone = 0;
    }
    for (let t = 0; t < cnt; t++) { const p = pts[t]; if (tone) res.tone[p] = tone; else { E[p] = 0; lab[p] = 0; } }
  }
  res.lab = lab; res.ncomp = comp; res.cStr = cStr; res.cCnt = cCnt; res.minLen = minLen;
  return res;
}

/** Canny edge map with texture suppression. `detail` 0..1 (more = more/finer edges). */
export function edgeMap(img, { detail = 0.5 } = {}) {
  const r = analyzeEdges(img, detail);
  return { width: r.width, height: r.height, edges: r.edges, mag: r.mag };
}

// ------------------------------------------------------------------ line segments (LSD-style)

/**
 * Straight segments from gradient orientation region growing.
 * Returns [{ x1, y1, x2, y2, len, ux, uy, str, w }] (u = unit direction, str = mean gradient).
 */
function detectSegments(gx, gy, mag, w, h, { rho, minLen, tau = 22.5, maxWidthK = 1, halfW = 3.5 }) {
  const n = w * h, used = new Uint8Array(n), ux = new Float32Array(n), uy = new Float32Array(n);
  let max = 0, cnt = 0;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x, m = mag[i];
    if (m <= rho || x === 0 || y === 0 || x === w - 1 || y === h - 1) { used[i] = 1; continue; }
    ux[i] = -gy[i] / m; uy[i] = gx[i] / m; cnt++; if (m > max) max = m;
  }
  if (!cnt) return [];
  // pixels in descending gradient order (bucket sort)
  const B = 1024, sc = (B - 1) / (max - rho + 1e-6), start = new Int32Array(B + 1), order = new Int32Array(cnt);
  for (let i = 0; i < n; i++) if (!used[i]) start[B - 1 - (((mag[i] - rho) * sc) | 0) + 1]++;
  for (let b = 0; b < B; b++) start[b + 1] += start[b];
  for (let i = 0; i < n; i++) if (!used[i]) order[start[B - 1 - (((mag[i] - rho) * sc) | 0)]++] = i;
  const cosTau = Math.cos(tau * DEG), reg = new Int32Array(n), out = [];
  const minPts = Math.max(5, Math.round(minLen * 0.8));
  for (let o = 0; o < cnt; o++) {
    const s = order[o];
    if (used[s]) continue;
    let rn = 0; reg[rn++] = s; used[s] = 1;
    let sx = ux[s], sy = uy[s], dx = sx, dy = sy, px = s % w, py = (s / w) | 0, mx = px, my = py;
    for (let p = 0; p < rn; p++) {
      const i = reg[p];
      for (let oy = -w; oy <= w; oy += w) for (let ox = -1; ox <= 1; ox++) {
        const q = i + oy + ox;
        if (used[q] || ux[q] * dx + uy[q] * dy < cosTau) continue;
        // stay within a thin band around the running line fit (keeps regions from leaking into
        // parallel texture such as shingle courses or siding)
        const qx = q % w, qy = (q / w) | 0, cx = mx / rn, cy = my / rn;
        if (rn > 3 && Math.abs((qx - cx) * dy - (qy - cy) * dx) > halfW) continue;
        used[q] = 1; reg[rn++] = q; sx += ux[q]; sy += uy[q]; mx += qx; my += qy;
        const l = Math.hypot(sx, sy); dx = sx / l; dy = sy / l;
      }
    }
    if (rn < minPts) continue;
    // rectangle fit: weighted centroid + principal axis
    let W = 0, cx = 0, cy = 0;
    for (let p = 0; p < rn; p++) { const i = reg[p], m = mag[i]; W += m; cx += m * (i % w); cy += m * ((i / w) | 0); }
    cx /= W; cy /= W;
    let ixx = 0, iyy = 0, ixy = 0;
    for (let p = 0; p < rn; p++) { const i = reg[p], m = mag[i], X = (i % w) - cx, Y = ((i / w) | 0) - cy; ixx += m * X * X; iyy += m * Y * Y; ixy += m * X * Y; }
    const th = 0.5 * Math.atan2(2 * ixy, ixx - iyy);
    let ax = Math.cos(th), ay = Math.sin(th);
    if (ax * dx + ay * dy < 0) { ax = -ax; ay = -ay; }
    let lmin = 1e9, lmax = -1e9, wmin = 1e9, wmax = -1e9;
    for (let p = 0; p < rn; p++) {
      const i = reg[p], X = (i % w) - cx, Y = ((i / w) | 0) - cy, l = X * ax + Y * ay, v = -X * ay + Y * ax;
      if (l < lmin) lmin = l; if (l > lmax) lmax = l; if (v < wmin) wmin = v; if (v > wmax) wmax = v;
    }
    const len = lmax - lmin + 1, wid = wmax - wmin + 1;
    if (len < minLen || wid > (2 * halfW + 3) * maxWidthK || rn / (len * wid) < 0.4) continue;
    out.push({ x1: cx + ax * lmin, y1: cy + ay * lmin, x2: cx + ax * lmax, y2: cy + ay * lmax, len: lmax - lmin, ux: ax, uy: ay, str: W / rn, w: wid, cnt: rn });
  }
  return out;
}

/** Merge collinear, nearly touching segments. Mutates nothing; returns a new list. */
function mergeSegments(segs, { distTol = 2.5, angTol = 2.5, gapAbs = 10, gapRel = 0.2 } = {}) {
  const S = segs.map(s => ({ ...s })).sort((a, b) => b.len - a.len), sinTol = Math.sin(angTol * DEG);
  const dead = new Uint8Array(S.length);
  for (let pass = 0, changed = true; changed && pass < 6; pass++) {
    changed = false;
    for (let i = 0; i < S.length; i++) {
      if (dead[i]) continue;
      for (let j = 0; j < S.length; j++) {
        if (i === j || dead[j]) continue;
        const A = S[i], Bs = S[j];
        if (Math.abs(A.ux * Bs.uy - A.uy * Bs.ux) > sinTol) continue;
        // perpendicular distances both ways
        const pd = (s, x, y) => Math.abs(-(x - s.x1) * s.uy + (y - s.y1) * s.ux);
        if (pd(A, Bs.x1, Bs.y1) > distTol || pd(A, Bs.x2, Bs.y2) > distTol || pd(Bs, A.x1, A.y1) > distTol || pd(Bs, A.x2, A.y2) > distTol) continue;
        const t1 = (Bs.x1 - A.x1) * A.ux + (Bs.y1 - A.y1) * A.uy, t2 = (Bs.x2 - A.x1) * A.ux + (Bs.y2 - A.y1) * A.uy;
        const gap = Math.max(0, Math.min(t1, t2) - A.len, -Math.max(t1, t2));
        if (gap > Math.max(gapAbs, gapRel * Math.max(A.len, Bs.len))) continue;
        // merged line: length-weighted direction through the weighted centre of mass
        const sg = A.ux * Bs.ux + A.uy * Bs.uy < 0 ? -1 : 1;
        let mx = A.ux * A.len + sg * Bs.ux * Bs.len, my = A.uy * A.len + sg * Bs.uy * Bs.len;
        const ml = Math.hypot(mx, my); mx /= ml; my /= ml;
        const L = A.len + Bs.len;
        const cx = ((A.x1 + A.x2) * A.len + (Bs.x1 + Bs.x2) * Bs.len) / (2 * L), cy = ((A.y1 + A.y2) * A.len + (Bs.y1 + Bs.y2) * Bs.len) / (2 * L);
        let lo = 1e9, hi = -1e9;
        for (const [x, y] of [[A.x1, A.y1], [A.x2, A.y2], [Bs.x1, Bs.y1], [Bs.x2, Bs.y2]]) { const t = (x - cx) * mx + (y - cy) * my; if (t < lo) lo = t; if (t > hi) hi = t; }
        A.x1 = cx + mx * lo; A.y1 = cy + my * lo; A.x2 = cx + mx * hi; A.y2 = cy + my * hi;
        A.ux = mx; A.uy = my;
        A.str = (A.str * A.len + Bs.str * Bs.len) / L; A.cnt += Bs.cnt; A.w = Math.max(A.w, Bs.w);
        A.cover = (A.cover ?? A.len) + (Bs.cover ?? Bs.len);
        A.len = hi - lo;
        dead[j] = 1; changed = true;
      }
    }
  }
  return S.filter((_, i) => !dead[i]).map(s => ({ ...s, cover: Math.min(1, (s.cover ?? s.len) / Math.max(1, s.len)) }));
}

// ------------------------------------------------------------------ wireframe

/** Xiaolin-Wu style anti-aliased line into an alpha buffer (max blend). */
function aaLine(A, w, h, x0, y0, x1, y1, v) {
  const steep = Math.abs(y1 - y0) > Math.abs(x1 - x0);
  if (steep) { [x0, y0] = [y0, x0]; [x1, y1] = [y1, x1]; }
  if (x0 > x1) { [x0, x1] = [x1, x0]; [y0, y1] = [y1, y0]; }
  const dx = x1 - x0, g = dx === 0 ? 0 : (y1 - y0) / dx;
  const plot = (x, y, c) => {
    const X = steep ? y : x, Y = steep ? x : y;
    if (X < 0 || Y < 0 || X >= w || Y >= h) return;
    const i = Y * w + X, a = v * c;
    if (a > A[i]) A[i] = a;
  };
  const xs = Math.round(x0), xe = Math.round(x1);
  for (let x = xs; x <= xe; x++) {
    const y = y0 + g * (x - x0), yi = Math.floor(y), f = y - yi;
    // slightly wider than 1 px core for a ~1.3 px stroke
    plot(x, yi, Math.min(1, 1.25 - f * 0.9));
    plot(x, yi + 1, Math.min(1, 0.35 + f * 0.9));
  }
}

/**
 * Photo → line art: transparent background, lines in `color` (RGB 0..255).
 * Straight structure is redrawn as anti-aliased segments, remaining long
 * contours keep their Canny trace; weak contours get a fainter tone.
 */
export function wireframe(img, { detail = 0.5, color = [106, 168, 255], alpha = 0.9, glow = true } = {}) {
  const [w, h] = checkImg(img), n = w * h, out = new Uint8ClampedArray(n * 4);
  if (w < 3 || h < 3) return { width: w, height: h, data: out };
  const d = clamp01(+detail || 0), r = analyzeEdges(img, d), k = r.k;
  const A = new Float32Array(n);
  // straight segments (on the same blurred gradient) drawn crisp
  const rho = Math.max(10, quantile(r.mag, 0.8 - 0.15 * d));
  let segs = detectSegments(r.gx, r.gy, r.mag, w, h, { rho, minLen: Math.round((10 + 14 * (1 - d)) * k), halfW: 2.5 * k + 1.5 });
  segs = mergeSegments(segs, { distTol: 1.8 * k + 0.5, gapAbs: 4 * k, gapRel: 0.08 }).filter(s => s.len >= (16 + 40 * (1 - d)) * k);
  // keep only segments that coincide with surviving (non-texture) edges
  const E = r.edges, cover = new Uint8Array(n), rad = Math.max(1, Math.round(1.5 * k));
  const kept = [];
  for (const s of segs) {
    let on = 0, tot = 0;
    for (let t = 0; t <= s.len; t += 1) {
      const x = Math.round(s.x1 + s.ux * t), y = Math.round(s.y1 + s.uy * t);
      tot++;
      let hit = 0;
      for (let oy = -rad; oy <= rad && !hit; oy++) for (let ox = -rad; ox <= rad; ox++) {
        const X = x + ox, Y = y + oy;
        if (X >= 0 && Y >= 0 && X < w && Y < h && E[Y * w + X]) { hit = 1; break; }
      }
      on += hit;
    }
    if (on / tot >= 0.6) kept.push(s);
  }
  for (const s of kept) {
    aaLine(A, w, h, s.x1, s.y1, s.x2, s.y2, 1);
    for (let t = -2; t <= s.len + 2; t += 0.5) {
      const x = Math.round(s.x1 + s.ux * t), y = Math.round(s.y1 + s.uy * t);
      for (let oy = -rad; oy <= rad; oy++) for (let ox = -rad; ox <= rad; ox++) {
        const X = x + ox, Y = y + oy;
        if (X >= 0 && Y >= 0 && X < w && Y < h) cover[Y * w + X] = 1;
      }
    }
  }
  // per component: share of pixels explained by straight segments (foliage ≈ 0, structure high)
  const cTot = new Uint32Array(r.ncomp + 1), cCov = new Uint32Array(r.ncomp + 1);
  for (let i = 0; i < n; i++) if (E[i]) { cTot[r.lab[i]]++; if (cover[i]) cCov[r.lab[i]]++; }
  const faint = 0.18 + 0.2 * d;
  // remaining contours: soft 1.3 px dots
  for (let y = 1; y < h - 1; y++) for (let x = 1, i = y * w + 1; x < w - 1; x++, i++) {
    if (!E[i] || cover[i]) continue;
    const c = r.lab[i], share = cTot[c] ? cCov[c] / cTot[c] : 0;
    // structure: largely explained by straight segments; long smooth contours keep a mid tone;
    // short wiggly texture (foliage, bare branches) only shows at high detail, faintly
    let t;
    if (share >= 0.3) t = 0.85;
    else if (r.cCnt[c] >= 6 * r.minLen && r.cStr[c] >= 0.45) t = 0.55;
    else if (share >= 0.12 && r.tone[i] >= 1) t = 0.4;
    else if (d >= 0.7) t = faint;
    else continue;
    if (t > A[i]) A[i] = t;
    const s = t * 0.3;
    if (s > A[i - 1]) A[i - 1] = s; if (s > A[i + 1]) A[i + 1] = s; if (s > A[i - w]) A[i - w] = s; if (s > A[i + w]) A[i + w] = s;
  }
  const G = glow ? gaussBlur(A, w, h, 2.2 * k + 0.6) : null;
  const al = clamp01(+alpha), [cr, cg, cb] = (Array.isArray(color) && color.length >= 3 ? color : [106, 168, 255]).map(v => clamp(+v || 0, 0, 255));
  for (let i = 0, j = 0; i < n; i++, j += 4) {
    const a = A[i], gl = G ? Math.min(1, G[i] * 1.6) * 0.35 : 0;
    const t = Math.max(a, gl);
    if (t < 0.02) continue;
    // line core slightly lifted toward white so it reads as a lit wire over the glow
    const lift = a * 0.18;
    out[j] = cr + (255 - cr) * lift; out[j + 1] = cg + (255 - cg) * lift; out[j + 2] = cb + (255 - cb) * lift;
    out[j + 3] = Math.round(al * t * 255 / 6) * 6; // quantised alpha keeps PNGs small
  }
  return { width: w, height: h, data: out };
}

// ------------------------------------------------------------------ roofline

/** Box-average downscale of an RGBA image by integer factor f. */
function downscale(img, x0, y0, cw, ch, f) {
  const W = Math.max(1, Math.floor(cw / f)), H = Math.max(1, Math.floor(ch / f)), src = img.data, sw = img.width;
  const out = new Uint8ClampedArray(W * H * 4), inv = 1 / (f * f);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    let r = 0, g = 0, b = 0, a = 0;
    for (let yy = 0; yy < f; yy++) for (let xx = 0, o = ((y0 + y * f + yy) * sw + x0 + x * f) * 4; xx < f; xx++, o += 4) { r += src[o]; g += src[o + 1]; b += src[o + 2]; a += src[o + 3]; }
    const j = (y * W + x) * 4;
    out[j] = r * inv; out[j + 1] = g * inv; out[j + 2] = b * inv; out[j + 3] = a * inv;
  }
  return { width: W, height: H, data: out };
}

/**
 * Sky probability per pixel (0..1): smooth (low local gradient), bright-ish,
 * close to the colour of the smooth pixels at the top of the frame or blue.
 */
function skyProbability(img, mag, w, h, k) {
  const n = w * h, d = img.data, p = new Float32Array(n);
  const T = boxMean(mag, w, h, Math.max(1, Math.round(3 * k)));
  // smooth pixels near the top define the sky colour model
  const top = Math.max(2, Math.round(h * 0.18));
  let cnt = 0, mr = 0, mg = 0, mb = 0;
  const tSmooth = 12;
  for (let y = 0; y < top; y++) for (let x = 0; x < w; x++) { const i = y * w + x; if (T[i] < tSmooth) { const j = i * 4; mr += d[j]; mg += d[j + 1]; mb += d[j + 2]; cnt++; } }
  const model = cnt > top * w * 0.04;
  let sd = 20;
  if (model) {
    mr /= cnt; mg /= cnt; mb /= cnt;
    let v = 0;
    for (let y = 0; y < top; y++) for (let x = 0; x < w; x++) { const i = y * w + x; if (T[i] < tSmooth) { const j = i * 4; v += (d[j] - mr) ** 2 + (d[j + 1] - mg) ** 2 + (d[j + 2] - mb) ** 2; } }
    sd = clamp(Math.sqrt(v / cnt / 3), 6, 40);
  }
  const cs = 2.5 * sd + 14;
  for (let i = 0, j = 0; i < n; i++, j += 4) {
    const r = d[j], g = d[j + 1], b = d[j + 2], Y = 0.299 * r + 0.587 * g + 0.114 * b;
    const sm = 1 - smooth01(T[i], 14, 40);
    const blue = smooth01(b - (r + g) / 2, 6, 30) * smooth01(Y, 70, 130);
    const sat = Math.max(r, g, b) - Math.min(r, g, b);
    const cloud = 0.9 * smooth01(Y, 165, 215) * (1 - smooth01(sat, 25, 60));
    let col = Math.max(blue * 0.9, cloud);
    if (model) {
      const dist = Math.sqrt((r - mr) ** 2 + (g - mg) ** 2 + (b - mb) ** 2) / cs;
      col = Math.max(col, Math.exp(-0.5 * dist * dist));
    }
    p[i] = smooth01(sm * col, 0.15, 0.75) * (1 - 0.7 * smooth01(i / n, 0.55, 0.92)); // sky rarely fills the lower frame
  }
  return { p, T };
}

/**
 * Skyline seam: for each column the row where sky (above) meets the
 * silhouette (below). Minimises non-sky above + sky just below − edge
 * strength, with an L1 smoothness penalty between columns (DP).
 */
function skylineSeam(p, gy, mag, w, h, k) {
  const lam = 0.5, beta = 3, decay = Math.exp(-1 / Math.max(8, 0.15 * h));
  const eRef = Math.max(20, quantile(mag, 0.9));
  const H = h + 1; // boundary row y ∈ [0, h]
  const arg = new Int32Array(w * H), prev = new Float64Array(H), cur = new Float64Array(H), f = new Float64Array(H), a = new Int32Array(H);
  const A = new Float64Array(H), Bd = new Float64Array(H + 1);
  for (let x = 0; x < w; x++) {
    // A(y): non-sky above the boundary; Bd(y): sky below it, weighted by an exponential decay with depth
    for (let y = 0; y < h; y++) { const v = p[y * w + x]; A[y + 1] = A[y] + (v < 0.5 ? 2 * (0.5 - v) : 0); }
    Bd[h] = 0;
    for (let y = h - 1; y >= 0; y--) { const v = p[y * w + x]; Bd[y] = (v > 0.5 ? 2 * (v - 0.5) : 0) + decay * Bd[y + 1]; }
    for (let y = 0; y <= h; y++) {
      const e = y > 0 && y < h ? Math.min(1, Math.abs(gy[y * w + x]) / eRef + Math.abs(gy[(y - 1) * w + x]) / eRef * 0.5) : 0;
      cur[y] = A[y] + Bd[y] - beta * e;
    }
    if (x === 0) { prev.set(cur); continue; }
    // L1 distance transform of prev with argmin tracking
    for (let y = 0; y <= h; y++) { f[y] = prev[y]; a[y] = y; }
    for (let y = 1; y <= h; y++) if (f[y - 1] + lam < f[y]) { f[y] = f[y - 1] + lam; a[y] = a[y - 1]; }
    for (let y = h - 1; y >= 0; y--) if (f[y + 1] + lam < f[y]) { f[y] = f[y + 1] + lam; a[y] = a[y + 1]; }
    for (let y = 0; y <= h; y++) { prev[y] = cur[y] + f[y]; arg[x * H + y] = a[y]; }
  }
  let best = 0;
  for (let y = 1; y <= h; y++) if (prev[y] < prev[best]) best = y;
  const raw = new Int32Array(w);
  for (let x = w - 1; x >= 0; x--) { raw[x] = best; if (x > 0) best = arg[x * H + best]; }
  // remove narrow spikes (a few columns shooting up into a cloud or down a wall) with a running
  // median; steps wider than the window (house sides) survive
  const r = Math.max(2, Math.round(0.012 * w)), sky = new Int32Array(w), win = [];
  for (let x = 0; x < w; x++) {
    win.length = 0;
    for (let t = Math.max(0, x - r); t <= Math.min(w - 1, x + r); t++) win.push(raw[t]);
    win.sort((p, q) => p - q);
    sky[x] = win[win.length >> 1];
  }
  return sky;
}

/** Chamfer (3-4) distance to the skyline curve (vertical jumps included), in px. */
function skylineDistance(sky, w, h) {
  const n = w * h, INF = 1e9, D = new Float32Array(n).fill(INF);
  for (let x = 0; x < w; x++) {
    const y = Math.min(h - 1, sky[x]);
    const y2 = x > 0 ? Math.min(h - 1, sky[x - 1]) : y;
    for (let t = Math.min(y, y2); t <= Math.max(y, y2); t++) D[t * w + x] = 0;
  }
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x; let v = D[i];
    if (x > 0) v = Math.min(v, D[i - 1] + 3);
    if (y > 0) { v = Math.min(v, D[i - w] + 3); if (x > 0) v = Math.min(v, D[i - w - 1] + 4); if (x < w - 1) v = Math.min(v, D[i - w + 1] + 4); }
    D[i] = v;
  }
  for (let y = h - 1; y >= 0; y--) for (let x = w - 1; x >= 0; x--) {
    const i = y * w + x; let v = D[i];
    if (x < w - 1) v = Math.min(v, D[i + 1] + 3);
    if (y < h - 1) { v = Math.min(v, D[i + w] + 3); if (x < w - 1) v = Math.min(v, D[i + w + 1] + 4); if (x > 0) v = Math.min(v, D[i + w - 1] + 4); }
    D[i] = v;
  }
  for (let i = 0; i < n; i++) D[i] /= 3;
  return D;
}

function simplify(pts, tol) {
  if (pts.length < 3) return pts.slice();
  const keep = new Uint8Array(pts.length); keep[0] = keep[pts.length - 1] = 1;
  const st = [[0, pts.length - 1]];
  while (st.length) {
    const [a, b] = st.pop(), [ax, ay] = pts[a], [bx, by] = pts[b], L = Math.hypot(bx - ax, by - ay) || 1;
    let md = -1, mi = -1;
    for (let i = a + 1; i < b; i++) { const dd = Math.abs((bx - ax) * (ay - pts[i][1]) - (ax - pts[i][0]) * (by - ay)) / L; if (dd > md) { md = dd; mi = i; } }
    if (md > tol) { keep[mi] = 1; st.push([a, mi], [mi, b]); }
  }
  return pts.filter((_, i) => keep[i]);
}

function pointSegDist(px, py, s) {
  const dx = s.x2 - s.x1, dy = s.y2 - s.y1, L2 = dx * dx + dy * dy || 1;
  const t = clamp(((px - s.x1) * dx + (py - s.y1) * dy) / L2, 0, 1);
  return Math.hypot(px - s.x1 - t * dx, py - s.y1 - t * dy);
}

/**
 * Find candidate roofline segments. `box` {x,y,w,h} (img px) limits the search.
 * Returns segments in img px (sorted: selected first, then by score) and the
 * skyline polyline of the searched region.
 */
export function traceRoofline(img, { box = null, detail = 0.5 } = {}) {
  const [iw, ih] = checkImg(img), d = clamp01(+detail || 0);
  let x0 = 0, y0 = 0, x1 = iw, y1 = ih;
  if (box && [box.x, box.y, box.w, box.h].every(Number.isFinite)) {
    const bx = box.w < 0 ? box.x + box.w : box.x, by = box.h < 0 ? box.y + box.h : box.y;
    x0 = clamp(Math.floor(bx), 0, iw); y0 = clamp(Math.floor(by), 0, ih);
    x1 = clamp(Math.ceil(bx + Math.abs(box.w)), 0, iw); y1 = clamp(Math.ceil(by + Math.abs(box.h)), 0, ih);
  }
  const cw = x1 - x0, ch = y1 - y0;
  const boxed = x0 > 0 || y0 > 0 || x1 < iw || y1 < ih;
  if (cw < 16 || ch < 16) return { segments: [], skyline: [] };
  // work on a crop of at most ~1100 px (integer box downscale)
  const f = Math.max(1, Math.floor(Math.max(cw, ch) / 800));
  const im = downscale(img, x0, y0, cw, ch, f), w = im.width, h = im.height, k = scaleOf(w, h);
  const toImg = (x, y) => [x0 + (x + 0.5) * f - 0.5, y0 + (y + 0.5) * f - 0.5];

  const L = gaussBlur(luma(im), w, h, 1.1 * k);
  const { gx, gy, mag } = sobel(L, w, h);
  const { p, T } = skyProbability(im, mag, w, h, k);
  const sky = skylineSeam(p, gy, mag, w, h, k);
  const dist = skylineDistance(sky, w, h);
  const skyline = simplify(Array.from(sky, (y, x) => [x, y]), 1.2 * k).map(([x, y]) => toImg(x, y).map(v => Math.round(v * 10) / 10));

  // segments
  const rho = Math.max(12, quantile(mag, 0.75 - 0.15 * d));
  let segs = detectSegments(gx, gy, mag, w, h, { rho, minLen: Math.round(8 * k), halfW: 2.5 * k + 1.5 });
  segs = mergeSegments(segs, { distTol: 2.2 * k + 0.5, angTol: 2, gapAbs: 10 * k, gapRel: 0.25 });
  segs = mergeSegments(segs, { distTol: 3 * k + 0.5, angTol: 2.5, gapAbs: 24 * k, gapRel: 0.3 }); // bridge occlusions
  const minSeg = Math.max(10, (0.025 + 0.035 * (1 - d)) * Math.max(w, h));
  const bTol = 4 * k + 1;
  segs = segs.filter(s => {
    if (s.len < minSeg) return false;
    // reject anything hugging the crop/image border
    const nearX = v => v < bTol || v > w - 1 - bTol, nearY = v => v < bTol || v > h - 1 - bTol;
    if ((nearX(s.x1) && nearX(s.x2) && Math.abs(s.x1 - s.x2) < bTol * 2) || (nearY(s.y1) && nearY(s.y2) && Math.abs(s.y1 - s.y2) < bTol * 2)) return false;
    return true;
  });
  const hasSky = sky.some(v => v > 3 * k + 2);
  const probe = 7 * k + 2, sideTol = 3.5 * k + 1.5;
  const at = (M, x, y) => { const X = Math.round(x), Y = Math.round(y); return X < 0 || Y < 0 || X >= w || Y >= h ? -1 : M[Y * w + X]; };
  for (const s of segs) {
    // orient left → right; ang: 0 = horizontal, < 0 rising to the right, > 0 falling (y down)
    if (s.x2 < s.x1 || (s.x2 === s.x1 && s.y2 < s.y1)) { [s.x1, s.y1, s.x2, s.y2] = [s.x2, s.y2, s.x1, s.y1]; s.ux = -s.ux; s.uy = -s.uy; }
    s.ang = Math.atan2(s.uy, s.ux) / DEG;
    s.tilt = Math.abs(s.ang);
    let nx = -s.uy, ny = s.ux; if (ny > 0) { nx = -nx; ny = -ny; } // normal pointing up
    let on = 0, tot = 0, pa = 0, pb = 0, ta = 0, tb = 0, cnt = 0, below = 0, solid = 0, sdist = 0, sdn = 0;
    for (let t = 0; t <= s.len; t += 2) {
      const x = s.x1 + s.ux * t, y = s.y1 + s.uy * t, X = Math.round(x), Y = Math.round(y);
      tot++;
      if (X >= 0 && Y >= 0 && X < w && Y < h) { if (dist[Y * w + X] <= sideTol) on++; sdist += dist[Y * w + X]; sdn++; }
      const A = at(p, x + nx * probe, y + ny * probe), B = at(p, x - nx * probe, y - ny * probe);
      const TA = at(T, x + nx * probe * 1.6, y + ny * probe * 1.6), TB = at(T, x - nx * probe * 1.6, y - ny * probe * 1.6);
      if (A >= 0 && B >= 0) { pa += A; pb += B; ta += TA; tb += TB; cnt++; }
      if (X >= 0 && X < w && sky[X] < y - 6 * k) {
        below++;
        let ns = 0, nn = 0;
        for (let yy = sky[X] + 1; yy < y - 1; yy += Math.max(1, (y - sky[X]) / 12)) { ns += 1 - p[Math.round(yy) * w + X]; nn++; }
        solid += nn ? ns / nn : 0;
      }
    }
    s.onSky = on / tot;
    s.skyA = cnt ? pa / cnt : 0; s.skyB = cnt ? pb / cnt : 0;
    s.texA = cnt ? ta / cnt : 0; s.texB = cnt ? tb / cnt : 0;
    s.below = below / tot;
    s.bandSolid = below ? solid / below : 0;
    s.lenF = smooth01(s.len, minSeg, Math.max(minSeg * 2.5, 0.2 * w));
    // both sides busy texture (branches, foliage) → not a roof edge; sky on both sides → wire
    s.treeish = smooth01(Math.min(s.texA, s.texB), 32, 60);
    // thin dark line with sky on both sides (probed a bit further out) → wire / cable
    let wa = 0, wb = 0, wn = 0;
    for (let t = 0; t <= s.len; t += 4) {
      const x = s.x1 + s.ux * t, y = s.y1 + s.uy * t, A = at(p, x + nx * probe * 1.8, y + ny * probe * 1.8), B = at(p, x - nx * probe * 1.8, y - ny * probe * 1.8);
      if (A >= 0 && B >= 0) { wa += A; wb += B; wn++; }
    }
    // step edge (roof outline) vs. thin line with matching sides (wire, cable, antenna)
    let step = 0, thin = 0, sn = 0;
    const dd = 4 * k + 2;
    for (let t = 0; t <= s.len; t += 3) {
      const x = s.x1 + s.ux * t, y = s.y1 + s.uy * t, A = at(L, x + nx * dd, y + ny * dd), B = at(L, x - nx * dd, y - ny * dd), C0 = at(L, x, y);
      if (A < 0 || B < 0 || C0 < 0) continue;
      step += Math.abs(A - B); thin += Math.min(A, B) - C0; sn++;
    }
    s.step = sn ? step / sn : 0; s.thin = sn ? thin / sn : 0;
    const wireLike = s.thin > 8 && s.step < 0.6 * s.thin + 6;
    s.wire = (s.skyA > 0.45 && s.skyB > 0.42) || (wn && Math.min(wa, wb) / wn > 0.55 && s.skyB > 0.25) || (wireLike && Math.max(s.skyA, wn ? wa / wn : 0) > 0.35) ? 1 : 0;
    // low in the frame (ground lines, foundations, fences) and foliage below the line
    const ym = (s.y1 + s.y2) / 2 / h;
    s.lowPen = boxed ? 0 : smooth01(ym, 0.7, 0.86) * 0.9; // a user box frames the roof: no position prior
    s.skyDist = sdn ? sdist / sdn : 1e9;
    // "sky" above a line far below the silhouette is a pale wall, not sky
    s.sil = hasSky ? Math.max(s.onSky * smooth01(s.skyA - s.skyB, 0.1, 0.5),
      0.85 * smooth01(s.skyA, 0.3, 0.75) * (1 - smooth01(s.skyB, 0.15, 0.45)) * (1 - smooth01(s.skyDist, 0.05 * h, 0.12 * h))) : 0;
    s.apex = 0; s.hip = 0; s.eave = 0;
  }
  const joinTol = 10 * k + 3;
  const rake = s => s.tilt >= 10 && s.tilt <= 65, horiz = s => s.tilt <= 5;
  const up = s => (s.ang < 0 ? [s.x2, s.y2] : [s.x1, s.y1]), low = s => (s.ang < 0 ? [s.x1, s.y1] : [s.x2, s.y2]);
  const dst = (P, Q) => Math.hypot(P[0] - Q[0], P[1] - Q[1]);
  const rising = segs.filter(s => rake(s) && s.ang < 0), falling = segs.filter(s => rake(s) && s.ang > 0), flat = segs.filter(horiz);
  // gable apexes: rising rake meets falling rake at the top  (/\)
  for (const a of rising) for (const b of falling) {
    const pa = up(a), pb = up(b);
    if (pa[0] > b.x2 || pb[0] < a.x1) continue;
    let ok = dst(pa, pb) <= joinTol;
    if (!ok) {
      const X = lineIntersect([a.x1, a.y1], [a.x2, a.y2], [b.x1, b.y1], [b.x2, b.y2]);
      ok = X && dst(X, pa) <= joinTol * 1.5 && dst(X, pb) <= joinTol * 1.5;
    }
    if (!ok) continue;
    const sym = 1 - 0.4 * smooth01(Math.abs(a.tilt - b.tilt), 8, 25);
    const v = sym * (0.55 + 0.45 * Math.sqrt(a.lenF * b.lenF)) * (1 - 0.7 * Math.max(a.treeish, b.treeish));
    if (v > a.apex) a.apex = v; if (v > b.apex) b.apex = v;
  }
  // hip tops: rising rake → horizontal ridge → falling rake  (/‾\)
  for (const r of flat) {
    let bl = 0, br = 0;
    for (const a of rising) if (dst(up(a), [r.x1, r.y1]) <= joinTol) bl = Math.max(bl, a.lenF);
    for (const b of falling) if (dst(up(b), [r.x2, r.y2]) <= joinTol) br = Math.max(br, b.lenF);
    if (!bl || !br) continue;
    const v = Math.sqrt(bl * br) * (0.5 + 0.5 * r.lenF);
    r.hip = Math.max(r.hip, v);
    for (const a of rising) if (dst(up(a), [r.x1, r.y1]) <= joinTol) a.hip = Math.max(a.hip, v);
    for (const b of falling) if (dst(up(b), [r.x2, r.y2]) <= joinTol) b.hip = Math.max(b.hip, v);
  }
  const base = s => {
    if (s.wire) return 0;
    // structure (apex/hip) or silhouette; silhouette also breaks ties between a band's outer and inner edge
    const t = Math.min(1, Math.max(s.sil * (0.3 + 0.7 * s.lenF), s.apex * 0.85, s.hip * 0.85) + 0.12 * s.sil * s.lenF);
    return t * (1 - 0.75 * s.treeish);
  };
  for (const s of segs) s.score = s.tilt <= 65 ? base(s) : 0;
  // eaves: horizontals whose ends (or interior) carry the lower ends of roof rakes,
  // with a solid (non-sky) roof band above them. Propagate twice so cross gables/garages join in.
  for (let it = 0; it < 2; it++) {
    for (const e of flat) {
      if (e.wire) continue;
      let sup = 0, ends = 0;
      for (const r of segs) {
        if (r === e || !rake(r) || r.score < 0.4) continue;
        const q = low(r), dd = pointSegDist(q[0], q[1], e);
        if (dd > joinTol) continue;
        sup = Math.max(sup, r.score);
        if (dst(q, [e.x1, e.y1]) <= joinTol * 1.5 || dst(q, [e.x2, e.y2]) <= joinTol * 1.5) ends++;
      }
      // the line directly above an eave must be roof, not sky
      const band = e.below > 0.5 ? smooth01(e.bandSolid, 0.4, 0.75) : 0.5;
      const v = sup * (0.55 + 0.25 * e.lenF + 0.2 * Math.min(1, ends)) * band * (1 - 0.75 * e.treeish) * (e.skyA > 0.5 ? 0.3 : 1);
      if (v > e.score) e.score = v;
    }
    // inner rakes landing on a roof eave/ridge (cross gables, dormers, porch roofs)
    for (const r of segs) {
      if (!rake(r) || r.wire || r.score >= 0.5) continue;
      let sup = 0;
      for (const o of segs) {
        if (o === r || o.score < 0.5) continue;
        for (const q of [[r.x1, r.y1], [r.x2, r.y2]]) if (pointSegDist(q[0], q[1], o) <= joinTol) sup = Math.max(sup, o.score);
      }
      const v = sup * 0.75 * (0.5 + 0.5 * r.lenF) * (1 - 0.75 * r.treeish) * Math.max(0.6, r.apex + 0.3);
      if (v > r.score) r.score = v;
    }
  }
  // eave beneath a silhouette ridge: the first long horizontal below it spanning most of it,
  // with solid (non-sky) roof between the two
  for (const r of flat) {
    if (r.score < 0.5 || r.sil < 0.4) continue;
    let best = null, bestY = 1e9;
    for (const e of flat) {
      if (e === r || e.wire) continue;
      const gap = (e.y1 + e.y2) / 2 - (r.y1 + r.y2) / 2;
      if (gap < 0.03 * h || gap > 0.4 * h) continue;
      const ov = Math.min(r.x2, e.x2) - Math.max(r.x1, e.x1);
      if (ov < 0.6 * Math.min(r.len, e.len) || e.len < 0.6 * r.len || e.skyA > 0.4) continue;
      if (gap < bestY) { bestY = gap; best = e; }
    }
    if (!best) continue;
    // the band between ridge and eave must be non-sky
    let ns = 0, nn = 0;
    for (let x = Math.max(r.x1, best.x1); x <= Math.min(r.x2, best.x2); x += 4) {
      const ya = r.y1 + (x - r.x1) * (r.uy / (r.ux || 1)), yb = best.y1 + (x - best.x1) * (best.uy / (best.ux || 1));
      for (let y = ya + 3; y < yb - 2; y += Math.max(1, (yb - ya) / 8)) { const v = at(p, x, y); if (v >= 0) { ns += 1 - v; nn++; } }
    }
    const solid = nn ? ns / nn : 0;
    const v = r.score * 0.9 * smooth01(solid, 0.5, 0.85) * (0.6 + 0.4 * best.lenF) * (1 - 0.75 * best.treeish);
    if (v > best.score) best.score = v;
  }
  // roof planes without sky evidence (trees behind the roof): a pair of long horizontals
  // (ridge above, eave below) enclosing a band that is darker than both what lies above
  // the ridge and the wall below the eave.
  const meanL = (s, off, span) => {
    let a = 0, c = 0;
    for (let t = 0; t <= s.len; t += 4) for (let o = off; Math.abs(o) <= Math.abs(off) + span; o += Math.sign(off) * 2) {
      const v = at(L, s.x1 + s.ux * t, s.y1 + s.uy * t - o); if (v >= 0) { a += v; c++; }
    }
    return c ? a / c : -1;
  };
  for (const r of flat) {
    if (r.wire || r.lenF < 0.3) continue;
    for (const e of flat) {
      if (e === r || e.wire || e.lenF < 0.3) continue;
      const gap = (e.y1 + e.y2) / 2 - (r.y1 + r.y2) / 2;
      if (gap < 0.04 * h || gap > 0.35 * h) continue;
      const ov = Math.min(r.x2, e.x2) - Math.max(r.x1, e.x1);
      if (ov < 0.7 * Math.min(r.len, e.len) || Math.min(r.len, e.len) < 0.55 * Math.max(r.len, e.len) || Math.min(r.len, e.len) < 0.15 * w) continue;
      const strip = Math.max(4, gap * 0.35);
      const above = meanL(r, 4 * k + 2, strip), band = meanL(e, 4 * k + 2, gap - 8 * k - 4), wall = meanL(e, -(4 * k + 2), strip);
      if (above < 0 || band < 0 || wall < 0) continue;
      // windows/doors (dark glass between frame lines) have the same wall above and below
      if (Math.abs(above - wall) < 12 && r.skyA < 0.4) continue;
      let dark = Math.min(smooth01(wall - band, 12, 45), smooth01(above - band, 5, 35));
      if (dark <= 0) continue;
      // a roof plane is uniform along its length; a row of windows alternates glass and wall
      const cols = [];
      for (let x = Math.max(r.x1, e.x1) + 2; x < Math.min(r.x2, e.x2) - 2; x += 6) {
        const ya = r.y1 + (x - r.x1) * (r.uy / (r.ux || 1)) + 4 * k + 2, yb = e.y1 + (x - e.x1) * (e.uy / (e.ux || 1)) - 4 * k - 2;
        let a = 0, c = 0;
        for (let y = ya; y < yb; y += 2) { const v = at(L, x, y); if (v >= 0) { a += v; c++; } }
        if (c) cols.push(a / c);
      }
      if (cols.length < 4) continue;
      const cm = cols.reduce((x, y) => x + y, 0) / cols.length, csd = Math.sqrt(cols.reduce((x, y) => x + (y - cm) ** 2, 0) / cols.length);
      dark *= 1 - smooth01(csd, 10, 22);
      const v = 0.68 * dark * (0.6 + 0.4 * Math.min(r.lenF, e.lenF)) * (1 - 0.75 * Math.max(r.treeish, e.treeish));
      if (v > r.score) r.score = v;
      if (v > e.score) e.score = v;
    }
  }
  // eaves of roofs whose rakes we didn't catch: long horizontals with a solid roof band
  // under a skyline that drops to the line's ends (the house corners).
  for (const s of flat) {
    if (s.score >= 0.5 || s.wire || s.below < 0.8 || !hasSky) continue;
    const aX = Math.round(s.x1), bX = Math.round(s.x2), m = Math.round(8 * k);
    const near = X => X >= 0 && X < w && sky[X] > Math.min(s.y1, s.y2) - 14 * k;
    const ends = (near(aX - m) ? 1 : 0) + (near(bX + m) ? 1 : 0);
    const v = 0.6 * smooth01(s.bandSolid, 0.55, 0.85) * s.lenF * (ends === 2 ? 1 : ends ? 0.75 : 0.4) * (1 - 0.75 * s.treeish);
    if (v > s.score) s.score = v;
  }
  for (const s of segs) {
    s.score *= 1 - s.lowPen;
    // reaching the top of the frame: background structure (poles, bridge legs, branches), not a roof
    if (!boxed && Math.min(s.y1, s.y2) < 0.04 * h) s.score *= 0.3;
  }
  // duplicate suppression: parallel near-coincident lines (fascia/gutter/trim doubles) keep the best,
  // preferring the upper (outer) one on ties
  const ranked = segs.filter(s => s.score > 0).sort((a, b) => (b.score - a.score) || (Math.min(a.y1, a.y2) - Math.min(b.y1, b.y2)));
  const sel = [];
  for (const s of ranked) {
    s.selected = s.score >= 0.5;
    if (!s.selected) continue;
    for (const o of sel) {
      if (Math.abs(s.ux * o.uy - s.uy * o.ux) > Math.sin(6 * DEG)) continue;
      const dd = pointSegDist((s.x1 + s.x2) / 2, (s.y1 + s.y2) / 2, o);
      const t1 = (s.x1 - o.x1) * o.ux + (s.y1 - o.y1) * o.uy, t2 = (s.x2 - o.x1) * o.ux + (s.y2 - o.y1) * o.uy;
      const ov = Math.min(Math.max(t1, t2), o.len) - Math.max(Math.min(t1, t2), 0);
      if (dd < 16 * k + 2 && ov > 0.5 * s.len) {
        // near-tie: prefer the upper (outer) edge of a roof band
        const upper = (s.y1 + s.y2) / 2 < (o.y1 + o.y2) / 2 - 2;
        if (upper && s.score >= o.score - 0.15 && s.len >= 0.7 * o.len) {
          o.selected = false; o.score = Math.min(o.score, 0.49); sel.splice(sel.indexOf(o), 1);
        } else { s.selected = false; s.score = Math.min(s.score, 0.49); }
        break;
      }
    }
    if (s.selected) sel.push(s);
  }
  // window, door and garage-door tops: a selected horizontal lying under a wider selected
  // horizontal (the eave) without rakes landing on its ends stays a candidate only
  const rakeEnd = (e, q) => segs.some(r => r !== e && rake(r) && r.selected && Math.min(dst(low(r), q), dst(up(r), q)) <= joinTol * 1.5);
  for (const s of sel.filter(horiz).sort((a, b) => (b.y1 + b.y2) - (a.y1 + a.y2))) {
    const ym = (s.y1 + s.y2) / 2;
    const cover = sel.some(o => o !== s && o.selected && horiz(o) && (o.y1 + o.y2) / 2 < ym - 6 * k - 2 &&
      Math.min(o.x2, s.x2) - Math.max(o.x1, s.x1) >= 0.8 * s.len && (s.len < 0.85 * o.len || (s.x1 > o.x1 + 0.03 * o.len && s.x2 < o.x2 - 0.03 * o.len) ||
        (s.len <= 1.1 * o.len && ym - (o.y1 + o.y2) / 2 < 0.1 * h)));
    if (cover && !(rakeEnd(s, [s.x1, s.y1]) && rakeEnd(s, [s.x2, s.y2]))) { s.selected = false; s.score = Math.min(s.score, 0.45); }
  }
  const all = segs.slice().sort((a, b) => (b.selected - a.selected) || (b.score - a.score) || (b.len - a.len)).slice(0, 120);
  const segments = all.map((s, i) => {
    const a = toImg(s.x1, s.y1), b = toImg(s.x2, s.y2);
    return {
      id: "s" + i,
      a: a.map(v => Math.round(v * 10) / 10), b: b.map(v => Math.round(v * 10) / 10),
      score: Math.round(clamp01(s.score) * 1000) / 1000,
      kind: s.score >= 0.35 ? "roof" : "edge",
      selected: !!s.selected,
      angle: Math.round(s.ang * 10) / 10,
      length: Math.round(s.len * f * 10) / 10,
    };
  });
  return { segments, skyline };
}

// ------------------------------------------------------------------ snap assist

/**
 * Snap a rough user stroke a→b (img px) to the best straight edge near it:
 * searches lines within `band` px of the stroke and `angTol` degrees of its
 * direction, scoring perpendicular gradient (minus along-line gradient, so
 * texture doesn't count) with polarity coherence, so even weak or partly
 * occluded edges win. The snapped line is then extended to the edge's real
 * ends (gaps up to a few px are bridged) or trimmed where the stroke
 * overshoots it. Without convincing evidence the stroke comes back as is.
 * → { a: [x,y], b: [x,y], snapped: bool, score: 0..1, angle, length }   (a stays at the stroke's start)
 */
export function snapSegment(img, a, b, { band = 24, detail = 0.5, angTol = 10, extend = true } = {}) {
  const [iw, ih] = checkImg(img);
  if (!Array.isArray(a) || !Array.isArray(b) || ![a[0], a[1], b[0], b[1]].every(Number.isFinite)) throw new TypeError("vision: snapSegment needs two points");
  const r1 = v => Math.round(v * 10) / 10;
  const L0 = Math.hypot(b[0] - a[0], b[1] - a[1]);
  const stroke = { a: [r1(a[0]), r1(a[1])], b: [r1(b[0]), r1(b[1])], snapped: false, score: 0, angle: r1(Math.atan2(b[1] - a[1], b[0] - a[0]) / DEG), length: r1(L0) };
  if (L0 < 4 || iw < 3 || ih < 3) return stroke;
  const d = clamp01(+detail || 0), bandPx = Math.max(2, +band || 24), ext = extend ? Math.min(Math.max(30, 0.6 * L0), 800) : 0;
  const m = bandPx + ext + 6;
  const x0 = clamp(Math.floor(Math.min(a[0], b[0]) - m), 0, iw), y0 = clamp(Math.floor(Math.min(a[1], b[1]) - m), 0, ih);
  const x1 = clamp(Math.ceil(Math.max(a[0], b[0]) + m), 0, iw), y1 = clamp(Math.ceil(Math.max(a[1], b[1]) + m), 0, ih);
  if (x1 - x0 < 3 || y1 - y0 < 3) return stroke;
  const f = Math.max(1, Math.floor(Math.max(x1 - x0, y1 - y0) / 1000));
  const im = downscale(img, x0, y0, x1 - x0, y1 - y0, f), w = im.width, h = im.height;
  if (w < 3 || h < 3) return stroke;
  const sig = Math.max(0.8, (0.9 + 0.6 * (1 - d)) * scaleOf(iw, ih) / f);
  const { gx, gy, mag } = sobel(gaussBlur(luma(im), w, h, sig), w, h);
  const q90 = quantile(mag, 0.9), cap = Math.max(30, 1.5 * q90), thrHit = Math.max(10, 0.22 * q90);
  // crop coordinates
  const toC = p => [(p[0] - x0 + 0.5) / f - 0.5, (p[1] - y0 + 0.5) / f - 0.5], toI = p => [x0 + (p[0] + 0.5) * f - 0.5, y0 + (p[1] + 0.5) * f - 0.5];
  const A = toC(a), Bc = toC(b), L = L0 / f, M = [(A[0] + Bc[0]) / 2, (A[1] + Bc[1]) / 2];
  const th0 = Math.atan2(Bc[1] - A[1], Bc[0] - A[0]), bandC = bandPx / f;
  const bil = (G, x, y) => {
    if (x < 0 || y < 0 || x > w - 1.001 || y > h - 1.001) return NaN;
    const xi = x | 0, yi = y | 0, fx = x - xi, fy = y - yi, i = yi * w + xi;
    return (G[i] * (1 - fx) + G[i + 1] * fx) * (1 - fy) + (G[i + w] * (1 - fx) + G[i + w + 1] * fx) * fy;
  };
  // perpendicular response of the line (θ, ρ) at parameter t
  const resp = (ux, uy, rho, t) => {
    const x = M[0] + ux * t - uy * rho, y = M[1] + uy * t + ux * rho;
    const X = bil(gx, x, y), Y = bil(gy, x, y);
    if (X !== X) return null;
    const gp = -X * uy + Y * ux, ga = Math.abs(X * ux + Y * uy);
    return [gp, Math.min(cap, Math.max(0, Math.abs(gp) - ga))];
  };
  const score = (th, rho, step) => {
    const ux = Math.cos(th), uy = Math.sin(th);
    let s = 0, sg = 0, n = 0;
    for (let t = -L / 2; t <= L / 2; t += step) {
      const r = resp(ux, uy, rho, t);
      if (!r) continue;
      s += r[1]; sg += Math.sign(r[0]) * r[1]; n++;
    }
    if (!n) return -1;
    const v = (0.5 * s + 0.5 * Math.abs(sg)) / n;
    return v * (1 - 0.15 * (rho / bandC) ** 2) * (1 - 0.1 * ((th - th0) / (angTol * DEG)) ** 2);
  };
  let best = -1, bt = th0, br = 0;
  const sStep = Math.max(1, L / 150), rhos = [], prof = [], profT = [];
  for (let rho = -bandC; rho <= bandC + 1e-9; rho += 0.75) rhos.push(rho);
  for (let ri = 0; ri < rhos.length; ri++) {
    let pv = -1, pt = th0;
    for (let dth = -angTol; dth <= angTol + 1e-9; dth += 0.5) { const v = score(th0 + dth * DEG, rhos[ri], sStep); if (v > pv) { pv = v; pt = th0 + dth * DEG; } }
    prof.push(pv); profT.push(pt);
    if (pv > best) { best = pv; bt = pt; br = rhos[ri]; }
  }
  // several parallel edges (a fascia's top and bottom, trim): take the one nearest the stroke
  // among the strong local maxima
  let near = Infinity;
  for (let ri = 0; ri < rhos.length; ri++) {
    const v = prof[ri];
    if (v < 0.6 * best || (ri > 0 && prof[ri - 1] > v) || (ri < rhos.length - 1 && prof[ri + 1] > v)) continue;
    if (Math.abs(rhos[ri]) < near) { near = Math.abs(rhos[ri]); br = rhos[ri]; bt = profT[ri]; }
  }
  best = score(bt, br, sStep);
  // refine
  for (const [da, dr, n] of [[0.1, 0.2, 5], [0.03, 0.06, 4]]) {
    const ct = bt, cr = br;
    for (let i = -n; i <= n; i++) for (let j = -n; j <= n; j++) {
      const th = ct + i * da * DEG, rho = cr + j * dr;
      if (Math.abs(rho) > bandC + 1 || Math.abs(rho - cr) > 1.5 || Math.abs(th - th0) > (angTol + 0.5) * DEG) continue;
      const v = score(th, rho, Math.max(0.5, sStep / 2));
      if (v > best) { best = v; bt = th; br = rho; }
    }
  }
  if (best <= 0) return stroke;
  // sub-pixel refit: along the line, locate the perpendicular-response peak within ±3 px
  // (parabolic interpolation) and fit a line through those points, dropping outliers
  for (let pass = 0; pass < 2; pass++) {
    const cx0 = Math.cos(bt), cy0 = Math.sin(bt), pts = [];
    let pl = 0;
    for (let t = -L / 2; t <= L / 2; t += 1) { const r = resp(cx0, cy0, br, t); if (r) pl += Math.sign(r[0]) * r[1]; }
    for (let t = -L / 2; t <= L / 2; t += 1) {
      let bv = -1, bo = 0;
      const vals = [];
      for (let o = -3; o <= 3; o += 0.5) {
        const r = resp(cx0, cy0, br + o, t);
        // peak location from the raw perpendicular gradient (texture beside an edge would bias r[1])
        const v = r ? Math.max(0, r[0] * Math.sign(pl || 1)) : 0;
        vals.push(v);
        if (v > bv) { bv = v; bo = o; }
      }
      if (bv < thrHit) continue;
      const k0 = Math.round((bo + 3) / 0.5);
      if (k0 > 0 && k0 < vals.length - 1) { const l = vals[k0 - 1], c = vals[k0], rr = vals[k0 + 1], den = l - 2 * c + rr; if (den < 0) bo += 0.5 * 0.5 * (l - rr) / den; }
      pts.push([t, br + bo, bv]);
    }
    if (pts.length < 6) break;
    // weighted LSQ of offset vs t: rho(t) = c0 + c1 t, iterate with outlier rejection
    let c0 = br, c1 = 0;
    for (let it = 0; it < 3; it++) {
      let sw = 0, st = 0, so = 0, stt = 0, sto = 0;
      for (const [t, o, wv] of pts) {
        if (it && Math.abs(o - (c0 + c1 * t)) > 1.5) continue;
        sw += wv; st += wv * t; so += wv * o; stt += wv * t * t; sto += wv * t * o;
      }
      const den = sw * stt - st * st;
      if (!sw || Math.abs(den) < 1e-9) break;
      c1 = (sw * sto - st * so) / den; c0 = (so - c1 * st) / sw;
    }
    // new line: offset c0 at t=0, rotated by atan(c1) (rho grows along the normal (-uy, ux))
    const dth = Math.atan(c1);
    if (Math.abs(bt + dth - th0) > (angTol + 1) * DEG || Math.abs(c0) > bandC + 3) break;
    br = c0 * Math.cos(dth); bt += dth;
  }
  // evidence along the stroke span, then ends: extend through small gaps, trim overshoot
  const ux = Math.cos(bt), uy = Math.sin(bt), gap = Math.max(4, 6 * scaleOf(iw, ih) / f, 0.04 * L);
  // polarity of the edge: the dominant sign inside the stroke
  let pol = 0;
  for (let t = -L / 2; t <= L / 2; t += 1) { const r = resp(ux, uy, br, t); if (r) pol += Math.sign(r[0]) * r[1]; }
  const hit = t => { const r = resp(ux, uy, br, t); return !!r && r[1] >= thrHit && Math.sign(r[0]) === Math.sign(pol || 1); };
  let hits = 0, tot = 0;
  for (let t = -L / 2; t <= L / 2; t += 1) { tot++; if (hit(t)) hits++; }
  const frac = hits / Math.max(1, tot);
  if (frac < 0.3 || best < thrHit * 0.6) return stroke;
  // ends: hit density in a sliding window decides — extend outward while the edge is solidly
  // there (intermittent hits from foliage don't count), trim an overshooting stroke back to it
  const W = Math.max(6, Math.round(2 * gap)), tMax = L / 2 + ext / f;
  const hitArr = new Map();
  const H = t => { const k = Math.round(t); if (!hitArr.has(k)) hitArr.set(k, hit(k)); return hitArr.get(k); };
  const dens = t => { let c = 0, n = 0; for (let u = t - W / 2; u <= t + W / 2; u++) { if (Math.abs(u) > tMax) continue; n++; if (H(u)) c++; } return n ? c / n : 0; };
  const endAt = dir => {
    const e0 = L / 2;
    if (dens(dir * e0) >= 0.5) {
      let last = e0;
      for (let t = e0; t <= tMax; t += 1) { if (dens(dir * t) < 0.5) break; if (H(dir * t)) last = t; }
      return dir * last;
    }
    for (let t = e0; t >= 0; t -= 1) if (dens(dir * t) >= 0.5) {
      // walk forward to the last hit inside that dense stretch
      let last = t;
      for (let u = t; u <= e0; u += 1) { if (H(dir * u)) last = u; if (dens(dir * u) < 0.5) break; }
      return e0 - last > gap ? dir * last : dir * e0;
    }
    return dir * e0;
  };
  const tA = endAt(-1), tB = endAt(1);
  const P = t => toI([M[0] + ux * t - uy * br, M[1] + uy * t + ux * br]);
  const pa = P(tA), pb = P(tB);
  return { a: [r1(pa[0]), r1(pa[1])], b: [r1(pb[0]), r1(pb[1])], snapped: true, score: Math.round(clamp01(frac) * 1000) / 1000,
    angle: r1(Math.atan2(pb[1] - pa[1], pb[0] - pa[0]) / DEG), length: r1(Math.hypot(pb[0] - pa[0], pb[1] - pa[1])) };
}

// ------------------------------------------------------------------ chaining

function lineIntersect(p1, p2, p3, p4) {
  const d1x = p2[0] - p1[0], d1y = p2[1] - p1[1], d2x = p4[0] - p3[0], d2y = p4[1] - p3[1];
  const den = d1x * d2y - d1y * d2x;
  if (Math.abs(den) < 1e-9 * (Math.hypot(d1x, d1y) * Math.hypot(d2x, d2y) + 1e-12)) return null;
  const t = ((p3[0] - p1[0]) * d2y - (p3[1] - p1[1]) * d2x) / den;
  return [p1[0] + t * d1x, p1[1] + t * d1y];
}

/**
 * Chain segments into polylines. Endpoints of different segments within
 * `joinDist` are joined (closest pairs first, each endpoint at most once);
 * the shared corner snaps to the intersection of the two lines when that is
 * within max(joinDist, 25% of the shorter segment) of both endpoints,
 * otherwise to their midpoint. Each chain is oriented left→right and the chains are sorted by their leftmost x; closed
 * loops repeat their first point at the end.
 */
export function chainSegments(segments, { joinDist = 12 } = {}) {
  const segs = (segments || []).filter(s => s && s.a && s.b && [s.a[0], s.a[1], s.b[0], s.b[1]].every(Number.isFinite))
    .map(s => ({ a: [+s.a[0], +s.a[1]], b: [+s.b[0], +s.b[1]] }))
    .filter(s => s.a[0] !== s.b[0] || s.a[1] !== s.b[1]);
  const n = segs.length;
  if (!n) return [];
  const P = i => (i & 1 ? segs[i >> 1].b : segs[i >> 1].a); // endpoint index e = seg*2 + (0:a, 1:b)
  const pairs = [];
  for (let e = 0; e < 2 * n; e++) for (let f = e + 1; f < 2 * n; f++) {
    if (e >> 1 === f >> 1) continue;
    const dd = Math.hypot(P(e)[0] - P(f)[0], P(e)[1] - P(f)[1]);
    if (dd <= joinDist) pairs.push([dd, e, f]);
  }
  pairs.sort((x, y) => x[0] - y[0]);
  const mate = new Int32Array(2 * n).fill(-1);
  for (const [, e, f] of pairs) if (mate[e] < 0 && mate[f] < 0) { mate[e] = f; mate[f] = e; }
  const corner = (e, f) => {
    const se = segs[e >> 1], sf = segs[f >> 1], pe = P(e), pf = P(f);
    const mid = [(pe[0] + pf[0]) / 2, (pe[1] + pf[1]) / 2];
    const X = lineIntersect(se.a, se.b, sf.a, sf.b);
    if (!X) return mid;
    const le = Math.hypot(se.b[0] - se.a[0], se.b[1] - se.a[1]), lf = Math.hypot(sf.b[0] - sf.a[0], sf.b[1] - sf.a[1]);
    const lim = Math.max(joinDist, 0.25 * Math.min(le, lf));
    if (Math.hypot(X[0] - pe[0], X[1] - pe[1]) > lim || Math.hypot(X[0] - pf[0], X[1] - pf[1]) > lim) return mid;
    return X;
  };
  const seen = new Uint8Array(n), chains = [];
  const walk = startE => {
    // startE: an endpoint that begins the chain; walk through its segment to the other end, then across joins
    const pts = [];
    let e = startE, closed = false;
    const firstSeg = e >> 1;
    pts.push(mate[e] >= 0 ? null : P(e).slice());
    for (;;) {
      seen[e >> 1] = 1;
      const o = e ^ 1, m = mate[o];
      if (m < 0) { pts.push(P(o).slice()); break; }
      pts.push(corner(o, m));
      if (m >> 1 === firstSeg) { closed = true; break; }
      if (seen[m >> 1]) { break; }
      e = m;
    }
    if (pts[0] === null) pts[0] = closed ? pts[pts.length - 1].slice() : P(startE).slice();
    return pts;
  };
  // open chains start at free endpoints
  for (let e = 0; e < 2 * n; e++) if (!seen[e >> 1] && mate[e] < 0) chains.push(walk(e));
  // remaining are loops
  for (let s = 0; s < n; s++) if (!seen[s]) chains.push(walk(2 * s));
  return chains.map(c => {
    const out = [];
    for (const p of c) { const q = out[out.length - 1]; if (!q || Math.hypot(q[0] - p[0], q[1] - p[1]) > 1e-6) out.push([p[0], p[1]]); }
    if (out.length > 1 && out[0][0] > out[out.length - 1][0]) out.reverse();
    return out;
  }).filter(c => c.length >= 2)
    .sort((p, q) => Math.min(...p.map(v => v[0])) - Math.min(...q.map(v => v[0])) || p[0][1] - q[0][1]);
}

/** Internal building blocks, exported for tests and tuning tools. */
export const _internals = { gaussBlur, boxMean, sobel, quantile, coherence, analyzeEdges, detectSegments, mergeSegments, skyProbability, skylineSeam, downscale, scaleOf };
