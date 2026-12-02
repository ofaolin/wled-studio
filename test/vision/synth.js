// Synthetic front-on house photos with known roofline ground truth.
// Pure JS drawing into RGBA buffers: sky gradient, clouds, wires, textured
// roofs, sided walls, windows, doors, garage doors, noisy trees and grass.
//
//   makeHouse(style, { seed, w, h }) → { img: {width,height,data}, roof: [[x1,y1,x2,y2], ...], openings: [[x1,y,x2,y], ...] (window/door tops) }
//   STYLES = ["front-gable", "side-gable", "hip", "cross-gable", "garage", "dormer"]

export const STYLES = ["front-gable", "side-gable", "hip", "cross-gable", "garage", "dormer"];

function rng(seed) {
  let a = seed >>> 0;
  return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

// value noise (smooth) for textures
function noise2(seed) {
  const R = rng(seed), P = new Float32Array(256 * 256).map(() => R());
  const g = (x, y) => P[(y & 255) * 256 + (x & 255)];
  return (x, y) => {
    const xi = Math.floor(x), yi = Math.floor(y), fx = x - xi, fy = y - yi, sx = fx * fx * (3 - 2 * fx), sy = fy * fy * (3 - 2 * fy);
    const a = g(xi, yi), b = g(xi + 1, yi), c = g(xi, yi + 1), d = g(xi + 1, yi + 1);
    return a + (b - a) * sx + (c - a) * sy + (a - b - c + d) * sx * sy;
  };
}

class Canvas {
  constructor(w, h) { this.w = w; this.h = h; this.d = new Float32Array(w * h * 3); }
  blend(x, y, c, a) {
    if (x < 0 || y < 0 || x >= this.w || y >= this.h || a <= 0) return;
    const i = (y * this.w + x) * 3, d = this.d;
    d[i] += (c[0] - d[i]) * a; d[i + 1] += (c[1] - d[i + 1]) * a; d[i + 2] += (c[2] - d[i + 2]) * a;
  }
  /** Anti-aliased convex polygon (counter-/clockwise) with a colour function. */
  poly(pts, col) {
    const n = pts.length;
    let area = 0;
    for (let i = 0; i < n; i++) { const [ax, ay] = pts[i], [bx, by] = pts[(i + 1) % n]; area += ax * by - bx * ay; }
    const sgn = area > 0 ? 1 : -1;
    const E = pts.map((p, i) => { const q = pts[(i + 1) % n], dx = q[0] - p[0], dy = q[1] - p[1], L = Math.hypot(dx, dy); return [p[0], p[1], (sgn * -dy) / L, (sgn * dx) / L]; });
    const xs = pts.map(p => p[0]), ys = pts.map(p => p[1]);
    const x0 = Math.max(0, Math.floor(Math.min(...xs)) - 1), x1 = Math.min(this.w - 1, Math.ceil(Math.max(...xs)) + 1);
    const y0 = Math.max(0, Math.floor(Math.min(...ys)) - 1), y1 = Math.min(this.h - 1, Math.ceil(Math.max(...ys)) + 1);
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
      let m = 1e9;
      for (const [px, py, nx, ny] of E) { const s = (x + 0.5 - px) * nx + (y + 0.5 - py) * ny; if (s < m) m = s; }
      const a = Math.min(1, m + 0.5);
      if (a > 0) this.blend(x, y, typeof col === "function" ? col(x, y) : col, a);
    }
  }
  rect(x, y, w, h, col) { this.poly([[x, y], [x + w, y], [x + w, y + h], [x, y + h]], col); }
  disc(cx, cy, r, col, soft = 0.8) {
    const e = r + soft + 1;
    for (let y = Math.floor(cy - e); y <= cy + e; y++) for (let x = Math.floor(cx - e); x <= cx + e; x++) {
      const dd = Math.hypot(x + 0.5 - cx, y + 0.5 - cy), a = Math.min(1, (r - dd) / soft + 0.5);
      if (a > 0) this.blend(x, y, typeof col === "function" ? col(x, y) : col, a);
    }
  }
  line(x0, y0, x1, y1, col, width = 1.2) {
    const L = Math.hypot(x1 - x0, y1 - y0), nx = -(y1 - y0) / L * width / 2, ny = (x1 - x0) / L * width / 2;
    this.poly([[x0 + nx, y0 + ny], [x1 + nx, y1 + ny], [x1 - nx, y1 - ny], [x0 - nx, y0 - ny]], col);
  }
  toImage(R, grain = 3) {
    const n = this.w * this.h, data = new Uint8ClampedArray(n * 4);
    for (let i = 0; i < n; i++) {
      const g = (R() - 0.5) * 2 * grain;
      data[i * 4] = this.d[i * 3] + g; data[i * 4 + 1] = this.d[i * 3 + 1] + g; data[i * 4 + 2] = this.d[i * 3 + 2] + g; data[i * 4 + 3] = 255;
    }
    return { width: this.w, height: this.h, data };
  }
}

export function makeHouse(style, { seed = 1, w = 960, h = 720 } = {}) {
  const R = rng(seed * 7919 + STYLES.indexOf(style) * 101), N = noise2(seed * 31 + 7), N2 = noise2(seed * 17 + 3);
  const C = new Canvas(w, h), S = w / 960, roof = [], openings = [];
  const jit = (v, a) => v + (R() - 0.5) * 2 * a;
  const groundY = Math.round(h * jit(0.82, 0.03));
  const overcast = R() < 0.3;
  // sky
  const top = overcast ? [175, 180, 188] : [70, 125, 205], hor = overcast ? [215, 218, 222] : [175, 205, 238];
  for (let y = 0; y < groundY; y++) {
    const t = y / groundY, c = top.map((v, i) => v + (hor[i] - v) * t);
    for (let x = 0; x < w; x++) { const i = (y * w + x) * 3; C.d[i] = c[0]; C.d[i + 1] = c[1]; C.d[i + 2] = c[2]; }
  }
  // clouds: clusters of soft blobs
  for (let c = 0, nc = 2 + Math.floor(R() * 4); c < nc; c++) {
    const cx = R() * w, cy = R() * h * 0.35, sc = (40 + R() * 70) * S;
    for (let b = 0; b < 9; b++) {
      const bx = cx + (R() - 0.5) * sc * 2.4, by = cy + (R() - 0.5) * sc * 0.6, r = sc * (0.35 + R() * 0.4);
      C.disc(bx, by, r, (x, y) => { const v = 238 + N(x / 9, y / 9) * 14; return [v, v, v + 2]; }, r * 0.7);
    }
  }
  // distant tree line behind the house (dark, soft)
  const far = R() < 0.5;
  if (far) for (let x = 0; x < w; x += 6 * S) C.disc(x, groundY - 20 * S - N2(x / 40, 0) * 50 * S, 28 * S, (x2, y2) => { const v = N(x2 / 3, y2 / 3); return [40 + v * 30, 70 + v * 40, 40 + v * 20]; }, 2);

  // palette
  const wallC = [[228, 222, 208], [190, 205, 214], [206, 186, 160], [232, 232, 228], [170, 120, 96]][Math.floor(R() * 5)];
  const roofC = [[62, 62, 66], [92, 72, 60], [70, 78, 88], [110, 96, 84]][Math.floor(R() * 4)];
  const trimC = [244, 244, 240];
  const wallFn = base => (x, y) => { const s = (Math.floor(y / (7 * S)) % 2 ? -6 : 4) + N(x / 20, y / 20) * 8; return base.map(v => v + s); };
  const roofFn = (x, y) => { const v = (N(x / 1.6, y / 1.6) - 0.5) * 34 + (Math.floor(y / (6 * S)) % 2 ? -5 : 5); return roofC.map(c => c + v); };

  const windowAt = (x, y, ww, wh) => {
    openings.push([x - 4 * S, y - 4 * S, x + ww + 4 * S, y - 4 * S]);
    C.rect(x - 4 * S, y - 4 * S, ww + 8 * S, wh + 8 * S, trimC);
    C.rect(x, y, ww, wh, (xx, yy) => { const v = 40 + N2(xx / 25, yy / 25) * 50; return [v * 0.8, v * 0.9, v * 1.1]; });
    C.rect(x + ww / 2 - 1.5 * S, y, 3 * S, wh, trimC);
    C.rect(x, y + wh / 2 - 1.5 * S, ww, 3 * S, trimC);
  };
  const door = (x, y, dw, dh) => { openings.push([x - 4 * S, y - 4 * S, x + dw + 4 * S, y - 4 * S]); C.rect(x - 4 * S, y - 4 * S, dw + 8 * S, dh + 4 * S, trimC); C.rect(x, y, dw, dh, [120, 50, 40]); };
  const garageDoor = (x, y, gw, gh) => {
    openings.push([x - 4 * S, y - 4 * S, x + gw + 4 * S, y - 4 * S]);
    C.rect(x - 4 * S, y - 4 * S, gw + 8 * S, gh + 4 * S, trimC);
    C.rect(x, y, gw, gh, (xx, yy) => { const r = Math.floor((yy - y) / (gh / 4)); return [225 - r * 3, 225 - r * 3, 222 - r * 3]; });
    for (let r = 1; r < 4; r++) C.rect(x, y + (gh * r) / 4 - 1, gw, 2, [180, 180, 178]);
  };
  // gable roof band (front-gable rakes): outer outline + thickness, returns GT rakes
  const gableBand = (xl, xr, yb, peakX, peakY, thick, over, lift = 0) => {
    // `lift` brightens the band (sunlit fascia) so an inner gable stays visible against the main roof
    const L = [xl - over, yb + over * ((yb - peakY) / (peakX - xl))], Rr = [xr + over, yb + over * ((yb - peakY) / (xr - peakX))], P = [peakX, peakY];
    // gable wall triangle
    C.poly([[xl, yb], [peakX, peakY + thick * 1.2], [xr, yb]], wallFn(wallC));
    // band polygons along each rake
    const band = (A, B) => {
      const dx = B[0] - A[0], dy = B[1] - A[1], l = Math.hypot(dx, dy), nx = -dy / l, ny = dx / l, s = ny > 0 ? 1 : -1;
      C.poly([A, B, [B[0] + nx * thick * s, B[1] + ny * thick * s], [A[0] + nx * thick * s, A[1] + ny * thick * s]], lift ? (x, y) => roofFn(x, y).map(v => v + lift) : roofFn);
      // trim line under the band
      C.line(A[0] + nx * thick * s, A[1] + ny * thick * s, B[0] + nx * thick * s, B[1] + ny * thick * s, trimC, 3 * S);
    };
    band(L, P); band(P, Rr);
    roof.push([L[0], L[1], P[0], P[1]], [P[0], P[1], Rr[0], Rr[1]]);
  };
  // side-gable/hip roof: trapezoid with eave at yb and ridge at yt; returns GT
  const trapRoof = (xl, xr, yb, rl, rr, yt, { hipEnds = false, fascia = true } = {}) => {
    C.poly([[xl, yb], [rl, yt], [rr, yt], [xr, yb]], roofFn);
    if (fascia) C.rect(xl, yb - 1, xr - xl, 6 * S, trimC); // fascia board under the eave
    roof.push([rl, yt, rr, yt], [xl, yb, xr, yb]);
    if (hipEnds) roof.push([xl, yb, rl, yt], [rr, yt, xr, yb]);
  };

  const cx = w * jit(0.5, 0.06);
  const hw = w * jit(0.26, 0.03); // half width of main block
  const wallTop = groundY - h * jit(0.3, 0.03);
  const wallFill = (xl, xr, yt) => C.rect(xl, yt, xr - xl, groundY - yt, wallFn(wallC));
  if (style === "front-gable") {
    const xl = cx - hw * 0.75, xr = cx + hw * 0.75;
    wallFill(xl, xr, wallTop);
    gableBand(xl, xr, wallTop, cx, wallTop - (xr - xl) * jit(0.42, 0.06), 12 * S, 14 * S);
    windowAt(xl + 30 * S, wallTop + 40 * S, 70 * S, 80 * S); windowAt(xr - 100 * S, wallTop + 40 * S, 70 * S, 80 * S);
    door(cx - 25 * S, groundY - 120 * S, 50 * S, 120 * S);
    windowAt(cx - 25 * S, wallTop - 90 * S, 50 * S, 45 * S);
  } else if (style === "side-gable" || style === "dormer") {
    const xl = cx - hw, xr = cx + hw, rh = h * jit(0.17, 0.02);
    wallFill(xl, xr, wallTop);
    trapRoof(xl - 14 * S, xr + 14 * S, wallTop, xl - 4 * S, xr + 4 * S, wallTop - rh);
    if (style === "dormer") {
      const dx = cx + jit(0, hw * 0.3), dw = 60 * S, dyb = wallTop - rh * 0.2, peak = wallTop - rh * 0.78;
      C.rect(dx - dw, peak + 22 * S, dw * 2, dyb - peak - 22 * S, wallFn(wallC));
      windowAt(dx - 26 * S, peak + 34 * S, 52 * S, dyb - peak - 44 * S);
      gableBand(dx - dw, dx + dw, peak + 30 * S, dx, peak, 9 * S, 10 * S, 45);
    }
    for (let i = 0; i < 4; i++) windowAt(xl + (i + 0.5) * (2 * hw / 4) - 30 * S, wallTop + 40 * S, 60 * S, 70 * S);
    door(cx - 22 * S, groundY - 110 * S, 44 * S, 110 * S);
  } else if (style === "hip") {
    const xl = cx - hw, xr = cx + hw, rh = h * jit(0.15, 0.02), inset = hw * jit(0.55, 0.08);
    wallFill(xl, xr, wallTop);
    trapRoof(xl - 16 * S, xr + 16 * S, wallTop, cx - hw + inset, cx + hw - inset, wallTop - rh, { hipEnds: true });
    for (let i = 0; i < 3; i++) windowAt(xl + (i + 0.5) * (2 * hw / 3) - 35 * S, wallTop + 45 * S, 70 * S, 70 * S);
  } else if (style === "cross-gable") {
    const xl = cx - hw, xr = cx + hw, rh = h * jit(0.17, 0.02);
    wallFill(xl, xr, wallTop);
    // main roof (eave GT only where it isn't covered by the front gable)
    const eL = xl - 14 * S, eR = xr + 14 * S, ridge = wallTop - rh;
    C.poly([[eL, wallTop], [xl - 4 * S, ridge], [xr + 4 * S, ridge], [eR, wallTop]], roofFn);
    C.rect(eL, wallTop - 1, eR - eL, 6 * S, trimC);
    roof.push([xl - 4 * S, ridge, xr + 4 * S, ridge]);
    const gxl = cx + hw * 0.15, gxr = xr - 20 * S, gyb = wallTop + 30 * S, gcx = (gxl + gxr) / 2, peak = ridge + rh * 0.25;
    roof.push([eL, wallTop, gxl - 14 * S - 14 * S * ((gyb - wallTop) / (gyb - peak)) * 0, wallTop]);
    C.rect(gxl, gyb - 5, gxr - gxl, groundY - gyb + 5, wallFn(wallC));
    gableBand(gxl, gxr, gyb, gcx, peak, 11 * S, 14 * S, 45);
    windowAt(gcx - 40 * S, gyb + 40 * S, 80 * S, 90 * S);
    windowAt(xl + 40 * S, wallTop + 40 * S, 70 * S, 80 * S);
    door(cx - 80 * S, groundY - 110 * S, 44 * S, 110 * S);
    // fix GT eave end: it stops where the front gable band crosses the eave line
    const g = roof[roof.length - 3]; // rakes were pushed after the eave
    const rakeL = roof[roof.length - 2];
    const t = (wallTop - rakeL[1]) / (rakeL[3] - rakeL[1]);
    g[2] = rakeL[0] + t * (rakeL[2] - rakeL[0]);
  } else if (style === "garage") {
    const xl = cx - hw * 0.95, xm = cx + hw * 0.15;
    const gTop = groundY - h * jit(0.17, 0.015), gr = xm + hw * 0.95;
    // garage (side-gable, lower) on the right
    C.rect(xm, gTop, gr - xm, groundY - gTop, wallFn(wallC));
    trapRoof(xm, gr + 14 * S, gTop, xm, gr + 4 * S, gTop - h * 0.075);
    garageDoor(xm + (gr - xm) * 0.15, groundY - h * 0.15, (gr - xm) * 0.7, h * 0.15);
    // house (front-gable)
    wallFill(xl, xm, wallTop);
    gableBand(xl, xm, wallTop, (xl + xm) / 2, wallTop - (xm - xl) * jit(0.4, 0.05), 12 * S, 14 * S);
    windowAt(xl + 30 * S, wallTop + 40 * S, 70 * S, 80 * S);
    door(xm - 80 * S, groundY - 110 * S, 44 * S, 110 * S);
    // garage roof GT is clipped by the house block on the left
    const ridge = roof[0], eave = roof[1];
    ridge[0] = xm + 14 * S; eave[0] = xm + 14 * S;
  } else throw new Error("unknown style " + style);

  // wires across the sky (sagging) on some images
  if (R() < 0.5) {
    const y0 = h * jit(0.12, 0.05), y1 = h * jit(0.18, 0.05), sag = 25 * S;
    let px = 0, py = y0;
    for (let x = 16; x <= w; x += 16) { const t = x / w, y = y0 + (y1 - y0) * t + sag * 4 * t * (1 - t); C.line(px, py, x, y, [35, 35, 40], 1.6 * S); px = x; py = y; }
  }
  // grass
  for (let y = groundY; y < h; y++) for (let x = 0; x < w; x++) {
    const v = N(x / 1.3, y / 1.3) * 0.6 + N2(x / 9, y / 4) * 0.4, i = (y * w + x) * 3;
    C.d[i] = 50 + v * 50; C.d[i + 1] = 95 + v * 70; C.d[i + 2] = 35 + v * 30;
  }
  // trees: leafy blob clusters at the sides, sometimes overlapping a wall corner
  for (let t = 0, nt = 1 + Math.floor(R() * 2); t < nt; t++) {
    const side = t === 0 ? (R() < 0.5 ? -1 : 1) : -1 * (R() < 0.5 ? -1 : 1);
    const tx = cx + side * (hw + jit(80, 60) * S), ty = groundY - jit(170, 40) * S, tr = jit(95, 20) * S;
    C.rect(tx - 8 * S, ty, 16 * S, groundY - ty, [80, 60, 45]);
    for (let b = 0; b < 260; b++) {
      const a = R() * Math.PI * 2, rr = Math.sqrt(R()) * tr, bx = tx + Math.cos(a) * rr, by = ty + Math.sin(a) * rr * 0.9;
      const g = 0.5 + R() * 0.6;
      C.disc(bx, by, (5 + R() * 9) * S, (x, y) => { const v = N(x / 1.5, y / 1.5); return [30 * g + v * 30, 80 * g + v * 50, 30 * g + v * 20]; }, 1);
    }
  }
  // camera softness: tiny 3-tap blur
  const d = C.d, o = Float32Array.from(d);
  for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) for (let c = 0; c < 3; c++) {
    const i = (y * w + x) * 3 + c;
    d[i] = o[i] * 0.5 + (o[i - 3] + o[i + 3] + o[i - w * 3] + o[i + w * 3]) * 0.125;
  }
  return { img: C.toImage(R, 4), roof: roof.map(l => l.map(v => Math.round(v * 10) / 10)), openings: openings.map(l => l.map(v => Math.round(v * 10) / 10)) };
}
