// LayoutView — draws a Layout with glowing bulbs, fed by WLED RGB frames.
// Self-contained (only imports model.js); embeddable in any page.
//
//   import { LayoutView } from "/js/layout/view.js";
//   const view = new LayoutView(containerEl, { panZoom: true });
//   view.setLayout(layout);                      // a Layout (docs/ARCHITECTURE.md)
//   view.setMode("live");                        // "live" | "preview" | "off"
//   view.setFrame("c_k3j9", rgbUint8Array, 300); // per controller; frames may be downsampled
//   view.fit();  view.destroy();
//
// Options (constructor or setOptions):
//   panZoom      true   wheel / pinch / drag to pan & zoom
//   dragPan      true   one-pointer drag pans (set false when the page handles pointer tools;
//                       middle button, space+drag and two-finger gestures still pan)
//   showPaths    true   draw each run's path / matrix outline faintly
//   showBackground true draw layout.background: the photo, or its wireframe
//                       (background.style "wireframe" + background.wire)
//   labels       false  LED index labels
//   grid         0      grid size in layout units (0 = none)
//   showCanvas   false  outline the layout's logical canvas
//   controllerColors {} controllerId → "#rrggbb" (bulb color in "off" mode, path tint)
//   designColor  null   (bulbIndex, geometry, layout) → [r,g,b] | null — colors in "off" mode
//   onOverlay    null   (ctx, view) → draw on top; ctx is in CSS pixels (use view.toScreen)
//   onGesture    null   () → called when a pan/pinch starts (editors cancel their drag)
//   onViewChange null   (view) → after pan/zoom
//   bg           "#0c0e13" canvas background (null = transparent)
//   padding      28     fit-to-content padding in CSS px
//   minScale .02, maxScale 40
import { computeGeometry, layoutBounds, runPositions } from "./model.js";

const DEFAULTS = {
  panZoom: true, dragPan: true, showPaths: true, showBackground: true, labels: false, grid: 0, showCanvas: false,
  controllerColors: {}, designColor: null, onOverlay: null, onGesture: null, onViewChange: null,
  bg: "#0c0e13", padding: 28, minScale: 0.02, maxScale: 40,
};
const SPRITE = 32;                 // glow sprite size (px)
const GLOW_RES = 0.5;              // glow layer resolution (× CSS px)
const hexRgb = h => { const m = /^#?([0-9a-f]{6})$/i.exec(h || ""); if (!m) return null; const v = parseInt(m[1], 16); return [v >> 16, (v >> 8) & 255, v & 255]; };

export class LayoutView {
  /** @param {HTMLElement|HTMLCanvasElement} target container (a canvas is created) or a canvas */
  constructor(target, options = {}) {
    this.opts = { ...DEFAULTS, ...options };
    if (target instanceof HTMLCanvasElement) { this.canvas = target; this.el = target.parentElement || target; }
    else {
      this.el = target;
      this.canvas = document.createElement("canvas");
      this.canvas.className = "layout-view-canvas";
      this.canvas.style.cssText = "display:block;width:100%;height:100%;touch-action:none;outline:none";
      target.appendChild(this.canvas);
    }
    this.canvas.setAttribute("role", this.canvas.getAttribute("role") || "img");
    this.ctx = this.canvas.getContext("2d", { alpha: this.opts.bg == null });
    this.layout = null; this.geom = null;
    this.mode = "off";
    this.frames = new Map();       // controllerId → { rgb, ledCount, at }
    this.tx = 0; this.ty = 0; this.scale = 1;
    this.w = 0; this.h = 0; this.dpr = 1;
    this.stats = { drawMs: 0, avgMs: 0, frames: 0 };
    this._dirty = true; this._staticDirty = true; this._raf = 0; this._visible = true; this._fitted = false;
    this._static = document.createElement("canvas");
    this._sprites = new Map();
    this._colorStr = new Map();
    this._imgs = new Map();        // image data URL → { img, ready } (photo and wireframe)
    this._bgShown = null;          // last background image drawn (kept while the next one decodes)
    this._pointers = new Map(); this._pan = null; this._space = false;
    this._bind();
    this._resize();
  }

  // ---------------- public API ----------------
  setLayout(layout) {
    const first = !this.layout;
    this.layout = layout;
    this.geom = layout ? computeGeometry(layout) : null;
    this._runLabelStep = null;
    const bg = layout?.background;
    if (!bg) this._bgShown = null;
    else { this._image(bg.src); if (bg.wire) this._image(bg.wire); }
    this._pruneImages(bg);
    this.canvas.setAttribute("aria-label", layout ? `${layout.name}: ${this.geom.n} lights` : "Layout");
    if (first || !this._fitted) this.fit();
    this._invalidateStatic();
  }
  /** Feed one controller's RGB bytes. `ledCount` = the controller's LED count (frames may be shorter: downsampled). */
  setFrame(controllerId, rgb, ledCount = 0) {
    this.frames.set(controllerId, { rgb, ledCount: ledCount || rgb.length / 3, at: performance.now() });
    if (this.mode !== "off") this.invalidate();
  }
  clearFrames(controllerId) { if (controllerId) this.frames.delete(controllerId); else this.frames.clear(); this.invalidate(); }
  setMode(mode) {
    if (mode === this.mode) return;
    this.mode = mode === "live" || mode === "preview" ? mode : "off";
    if (this.mode !== "off") this._prewarm();
    this.invalidate();
  }
  setOptions(o) { Object.assign(this.opts, o); this._invalidateStatic(); }
  /** Scale + translate so the whole drawing (or the canvas, when empty) fits. */
  fit() {
    if (!this.w || !this.h) { this._fitted = false; return; }
    const L = this.layout;
    const b = L ? layoutBounds(L, this.geom) : { x: 0, y: 0, w: 1600, h: 900 };
    if (L && b.empty) Object.assign(b, { x: 0, y: 0, w: L.canvas.w, h: L.canvas.h });
    const p = Math.min(this.opts.padding, this.w / 6, this.h / 6);
    const s = Math.min((this.w - 2 * p) / b.w, (this.h - 2 * p) / b.h);
    this.scale = Math.max(this.opts.minScale, Math.min(this.opts.maxScale, Number.isFinite(s) && s > 0 ? s : 1));
    this.tx = (this.w - b.w * this.scale) / 2 - b.x * this.scale;
    this.ty = (this.h - b.h * this.scale) / 2 - b.y * this.scale;
    this._fitted = true;
    this._viewChanged();
  }
  /** Zoom by factor `f` around CSS-pixel point (cx, cy) of the canvas (default: center). */
  zoomBy(f, cx = this.w / 2, cy = this.h / 2) {
    const s = Math.max(this.opts.minScale, Math.min(this.opts.maxScale, this.scale * f));
    const k = s / this.scale;
    this.tx = cx - (cx - this.tx) * k; this.ty = cy - (cy - this.ty) * k; this.scale = s;
    this._viewChanged();
  }
  panBy(dx, dy) { this.tx += dx; this.ty += dy; this._viewChanged(); }
  getView() { return { tx: this.tx, ty: this.ty, scale: this.scale }; }
  setView(v) { if (!v) return; this.tx = +v.tx || 0; this.ty = +v.ty || 0; this.scale = +v.scale || 1; this._fitted = true; this._viewChanged(); }
  /** Client (event) coordinates → layout coordinates. */
  toWorld(clientX, clientY) { const r = this.canvas.getBoundingClientRect(); return [(clientX - r.left - this.tx) / this.scale, (clientY - r.top - this.ty) / this.scale]; }
  /** Layout coordinates → CSS pixels inside the canvas. */
  toScreen(x, y) { return [x * this.scale + this.tx, y * this.scale + this.ty]; }
  /** Ask for a redraw (e.g. the overlay changed). */
  invalidate() { this._dirty = true; this._schedule(); }
  /** Start panning with this pointer (for pages that decide themselves when a drag pans). */
  startPan(e) { this._pan = { id: e.pointerId, x: e.clientX, y: e.clientY }; try { this.canvas.setPointerCapture(e.pointerId); } catch {} this.opts.onGesture?.(); this.canvas.style.cursor = "grabbing"; }
  get panning() { return !!this._pan || this._pointers.size > 1; }
  destroy() {
    cancelAnimationFrame(this._raf);
    for (const [t, ev, fn, o] of this._listeners) t.removeEventListener(ev, fn, o);
    this._ro?.disconnect(); this._io?.disconnect();
    if (this.canvas.parentElement === this.el && this.el !== this.canvas) this.canvas.remove();
    this.frames.clear(); this._sprites.clear(); this._imgs.clear(); this._bgShown = null;
  }

  // ---------------- internals ----------------
  /** Decoded image for a data URL (starts loading it the first time). */
  _image(src) {
    if (!src) return null;
    let e = this._imgs.get(src);
    if (!e) {
      e = { img: new Image(), ready: false };
      e.img.decoding = "async";
      e.img.onload = () => { e.ready = true; if (this._imgs.get(src) === e) this._invalidateStatic(); };
      e.img.onerror = () => { e.failed = true; };
      e.img.src = src;
      this._imgs.set(src, e);
    }
    return e;
  }
  /** Drop images the layout no longer uses (keeps a few: undo / switching back is instant). */
  _pruneImages(bg) {
    if (this._imgs.size <= 6) return;
    const keep = new Set([bg?.src, bg?.wire].filter(Boolean));
    for (const k of this._imgs.keys()) { if (this._imgs.size <= 4) break; if (!keep.has(k)) this._imgs.delete(k); }
  }
  /** The background image to draw now: the wireframe or the photo; while it decodes, the previous one. */
  _bgImage(bg) {
    const want = bg.style === "wireframe" && bg.wire ? bg.wire : bg.src;
    const e = this._image(want);
    if (e?.ready) return (this._bgShown = { img: e.img, photo: bg.src });
    if (e?.failed && want !== bg.src) { const p = this._image(bg.src); if (p?.ready) return { img: p.img, photo: bg.src }; }
    // same photo (style / detail / color changing): keep the previous picture until the new one is ready
    return this._bgShown?.photo === bg.src ? this._bgShown : null;
  }
  _viewChanged() { this._invalidateStatic(); this.opts.onViewChange?.(this); }
  _invalidateStatic() { this._staticDirty = true; this.invalidate(); }
  _schedule() {
    if (this._raf || !this._visible) return;
    this._raf = requestAnimationFrame(() => { this._raf = 0; if (this._dirty) this.draw(); });
  }
  _on(t, ev, fn, o) { t.addEventListener(ev, fn, o); this._listeners.push([t, ev, fn, o]); }
  _bind() {
    this._listeners = [];
    if (typeof ResizeObserver !== "undefined") { this._ro = new ResizeObserver(() => this._resize()); this._ro.observe(this.el); }
    else this._on(window, "resize", () => this._resize());
    if (typeof IntersectionObserver !== "undefined") {
      this._io = new IntersectionObserver(es => { const v = es.some(e => e.isIntersecting); this._setVisible(v && !document.hidden); });
      this._io.observe(this.canvas);
    }
    this._on(document, "visibilitychange", () => this._setVisible(!document.hidden));
    const c = this.canvas;
    this._on(c, "wheel", e => this._wheel(e), { passive: false });
    this._on(c, "pointerdown", e => this._down(e));
    this._on(c, "pointermove", e => this._move(e));
    this._on(c, "pointerup", e => this._up(e));
    this._on(c, "pointercancel", e => this._up(e));
    this._on(c, "dblclick", e => { if (this.opts.panZoom && this.opts.dragPan) { e.preventDefault(); this.fit(); } });
    this._on(window, "keydown", e => {
      if (e.code === "Space" && this.opts.panZoom && !isTyping(e.target) && !this._space && this._hover) { this._space = true; c.style.cursor = "grab"; e.preventDefault(); }
    });
    this._on(window, "keyup", e => { if (e.code === "Space" && this._space) { this._space = false; c.style.cursor = ""; } });
    this._on(c, "pointerenter", () => (this._hover = true));
    this._on(c, "pointerleave", () => (this._hover = false));
  }
  _setVisible(v) { this._visible = v; if (v) { this._dirty = true; this._schedule(); } }
  _resize() {
    const r = this.el.getBoundingClientRect();
    const w = Math.max(1, Math.round(r.width)), h = Math.max(1, Math.round(r.height)), dpr = Math.min(3, window.devicePixelRatio || 1);
    if (w === this.w && h === this.h && dpr === this.dpr) return;
    const ow = this.w, oh = this.h;
    this.w = w; this.h = h; this.dpr = dpr;
    this.canvas.width = Math.round(w * dpr); this.canvas.height = Math.round(h * dpr);
    if (!this._fitted) this.fit();
    else if (ow && oh) { this.tx += (w - ow) / 2; this.ty += (h - oh) / 2; }
    this._invalidateStatic();
    if (this._dirty && this._visible) { cancelAnimationFrame(this._raf); this._raf = 0; this.draw(); }   // no blank flash on resize
  }
  _wheel(e) {
    if (!this.opts.panZoom) return;
    e.preventDefault();
    const r = this.canvas.getBoundingClientRect(), cx = e.clientX - r.left, cy = e.clientY - r.top;
    const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 400 : 1;
    const dx = e.deltaX * unit, dy = e.deltaY * unit;
    const mouseWheel = e.deltaMode !== 0 || (e.deltaX === 0 && Math.abs(e.deltaY) >= 50 && Number.isInteger(e.deltaY));
    if (e.ctrlKey || e.metaKey || mouseWheel) this.zoomBy(Math.exp(-dy * (e.ctrlKey ? 0.01 : 0.0015)), cx, cy);
    else this.panBy(-dx, -dy);
  }
  _down(e) {
    if (!this.opts.panZoom) return;
    this._pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (this._pointers.size === 2) {
      // second finger: pinch. Cancel whatever the first finger started.
      this._pan = null;
      const [a, b] = [...this._pointers.values()];
      this._pinch = { d: Math.hypot(a.x - b.x, a.y - b.y) || 1, mx: (a.x + b.x) / 2, my: (a.y + b.y) / 2 };
      for (const id of this._pointers.keys()) try { this.canvas.setPointerCapture(id); } catch {}
      this.opts.onGesture?.();
      e.stopImmediatePropagation(); return;
    }
    if (this._pointers.size > 2) { e.stopImmediatePropagation(); return; }
    if (e.button === 1 || (e.button === 0 && this._space) || (this.opts.dragPan && e.button === 0)) {
      e.preventDefault(); this.startPan(e); e.stopImmediatePropagation();
    }
  }
  _move(e) {
    const p = this._pointers.get(e.pointerId);
    if (p) { p.x = e.clientX; p.y = e.clientY; }
    if (this._pinch && this._pointers.size >= 2) {
      const [a, b] = [...this._pointers.values()];
      const d = Math.hypot(a.x - b.x, a.y - b.y) || 1, mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2;
      const r = this.canvas.getBoundingClientRect();
      this.tx += mx - this._pinch.mx; this.ty += my - this._pinch.my;
      this.zoomBy(d / this._pinch.d, mx - r.left, my - r.top);
      this._pinch = { d, mx, my };
      e.stopImmediatePropagation(); return;
    }
    if (this._pan && e.pointerId === this._pan.id) {
      this.panBy(e.clientX - this._pan.x, e.clientY - this._pan.y);
      this._pan.x = e.clientX; this._pan.y = e.clientY;
      e.stopImmediatePropagation();
    }
  }
  _up(e) {
    const had = this._pointers.delete(e.pointerId);
    if (this._pinch) {
      if (this._pointers.size < 2) this._pinch = null;
      if (had) e.stopImmediatePropagation();
      this._pointers.clear();   // the remaining finger doesn't start a drag
      return;
    }
    if (this._pan && e.pointerId === this._pan.id) { this._pan = null; this.canvas.style.cursor = this._space ? "grab" : ""; e.stopImmediatePropagation(); }
  }

  _cssColor(r, g, b) {
    const k = (r << 16) | (g << 8) | b;
    let s = this._colorStr.get(k);
    if (!s) { s = `rgb(${r},${g},${b})`; if (this._colorStr.size > 20000) this._colorStr.clear(); this._colorStr.set(k, s); }
    return s;
  }
  /** Build the glow sprites in idle time so the first animated frames don't stall. */
  _prewarm() {
    if (this._warm) return;
    this._warm = true;
    let k = 0;
    const idle = window.requestIdleCallback || (fn => setTimeout(() => fn({ timeRemaining: () => 8 }), 16));
    const step = dl => { const t = performance.now(); while (k < 512 && (dl.timeRemaining() > 2 || performance.now() - t < 4)) this._sprite(k++); if (k < 512 && this._sprites) idle(step); };
    idle(step);
  }
  /** Glow sprite for a hue (full-brightness color, quantized to 3 bits/channel). */
  _sprite(key) {
    let s = this._sprites.get(key);
    if (s) return s;
    const r = ((key >> 6) & 7) * 255 / 7, g = ((key >> 3) & 7) * 255 / 7, b = (key & 7) * 255 / 7;
    s = document.createElement("canvas"); s.width = s.height = SPRITE;
    const x = s.getContext("2d"), h = SPRITE / 2;
    const gr = x.createRadialGradient(h, h, 0, h, h, h);
    const c = a => `rgba(${r | 0},${g | 0},${b | 0},${a})`;
    gr.addColorStop(0, c(0.95)); gr.addColorStop(0.16, c(0.62)); gr.addColorStop(0.42, c(0.2)); gr.addColorStop(0.7, c(0.05)); gr.addColorStop(1, c(0));
    x.fillStyle = gr; x.fillRect(0, 0, SPRITE, SPRITE);
    this._sprites.set(key, s);
    return s;
  }

  _drawStatic() {
    const S = this._static, dpr = this.dpr;
    if (S.width !== this.canvas.width || S.height !== this.canvas.height) { S.width = this.canvas.width; S.height = this.canvas.height; }
    const ctx = S.getContext("2d");
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, S.width, S.height);
    if (this.opts.bg) { ctx.fillStyle = this.opts.bg; ctx.fillRect(0, 0, S.width, S.height); }
    const L = this.layout;
    if (!L) return;
    const s = this.scale;
    ctx.setTransform(dpr * s, 0, 0, dpr * s, dpr * this.tx, dpr * this.ty);
    if (this.opts.showCanvas) {
      ctx.fillStyle = "#10131a"; ctx.fillRect(0, 0, L.canvas.w, L.canvas.h);
    }
    const bg = L.background;
    const shown = bg && this.opts.showBackground ? this._bgImage(bg) : null;
    if (shown) {
      ctx.globalAlpha = bg.opacity; ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = "high";
      ctx.drawImage(shown.img, bg.x, bg.y, bg.w, bg.h); ctx.globalAlpha = 1;
    }
    if (this.opts.grid > 0) this._drawGrid(ctx);
    if (this.opts.showCanvas) { ctx.strokeStyle = "#2a303c"; ctx.lineWidth = 1 / s; ctx.strokeRect(0, 0, L.canvas.w, L.canvas.h); }
    if (this.opts.showPaths) {
      ctx.lineCap = "round"; ctx.lineJoin = "round";
      for (const r of L.runs) {
        const col = this.opts.controllerColors[r.controllerId] || "#8a93a6";
        ctx.strokeStyle = col; ctx.globalAlpha = 0.28;
        ctx.lineWidth = Math.max(1 / s, Math.min(r.bulbSize * 0.22, 3 / s));
        if (r.shape === "matrix" && r.matrix) {
          const m = r.matrix; ctx.strokeRect(m.x, m.y, m.w, m.h);
        } else if (!r.bulbs && r.points.length > 1) {
          ctx.beginPath(); ctx.moveTo(r.points[0][0], r.points[0][1]);
          for (let i = 1; i < r.points.length; i++) ctx.lineTo(r.points[i][0], r.points[i][1]);
          if (r.closed) ctx.closePath();
          ctx.stroke();
        }
      }
      ctx.globalAlpha = 1;
    }
  }
  _drawGrid(ctx) {
    const g = this.opts.grid, s = this.scale;
    let step = g; while (step * s < 8) step *= 2;
    const x0 = Math.floor(-this.tx / s / step) * step, y0 = Math.floor(-this.ty / s / step) * step;
    const x1 = (this.w - this.tx) / s, y1 = (this.h - this.ty) / s;
    ctx.fillStyle = "#ffffff"; ctx.globalAlpha = 0.09;
    const d = 1.2 / s;
    // dotted grid (pixel-ish), major dots every 5 steps
    for (let x = x0; x <= x1; x += step) for (let y = y0; y <= y1; y += step) {
      const major = Math.round(x / step) % 5 === 0 && Math.round(y / step) % 5 === 0;
      const r = major ? d * 1.6 : d;
      ctx.fillRect(x - r / 2, y - r / 2, r, r);
    }
    ctx.globalAlpha = 1;
  }

  /** Render now (normally called from rAF). */
  draw() {
    const t0 = performance.now();
    this._dirty = false;
    const ctx = this.ctx, dpr = this.dpr;
    if (this._staticDirty) { this._drawStatic(); this._staticDirty = false; }
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalCompositeOperation = "copy";
    ctx.drawImage(this._static, 0, 0);
    ctx.globalCompositeOperation = "source-over";
    const g = this.geom;
    if (g && g.n) this._drawBulbs(ctx, g, dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    if (this.opts.labels && g) this._drawLabels(ctx, g);
    if (this.opts.onOverlay) { try { this.opts.onOverlay(ctx, this); } catch (err) { console.warn("overlay", err); } }
    const ms = performance.now() - t0;
    this.stats.drawMs = ms; this.stats.frames++;
    this.stats.avgMs = this.stats.avgMs ? this.stats.avgMs * 0.9 + ms * 0.1 : ms;
  }

  _drawBulbs(ctx, g, dpr) {
    const s = this.scale, tx = this.tx, ty = this.ty, W = this.w, H = this.h;
    const lit = this.mode !== "off";
    const L = this.layout;
    // per controller-index frame lookup
    const fr = g.controllers.map(cid => (lit ? this.frames.get(cid) || null : null));
    const design = !lit ? g.controllers.map(cid => hexRgb(this.opts.controllerColors[cid]) || [200, 204, 214]) : null;
    const dfn = !lit ? this.opts.designColor : null;
    const buckets = new Map();
    const glow = lit ? [] : null;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    for (let i = 0; i < g.n; i++) {
      const sx = g.x[i] * s + tx, sy = g.y[i] * s + ty;
      const rad = Math.max(1.2, g.size[i] * s * 0.5);
      const reach = lit ? rad * 3.2 : rad;
      if (sx < -reach || sy < -reach || sx > W + reach || sy > H + reach) continue;
      let r, gg, b, on = true;
      if (lit) {
        const f = fr[g.ctrl[i]];
        if (f) {
          const rgb = f.rgb, m = (rgb.length / 3) | 0, n = f.ledCount, led = g.led[i];
          const j = m >= n ? (led < m ? led * 3 : -1) : Math.min(m - 1, ((led * m) / n) | 0) * 3;
          if (j >= 0) { r = rgb[j]; gg = rgb[j + 1]; b = rgb[j + 2]; } else on = false;
        } else on = false;
        if (on && r < 6 && gg < 6 && b < 6) on = false;
      } else {
        const c = (dfn && dfn(i, g, L)) || design[g.ctrl[i]];
        r = c[0]; gg = c[1]; b = c[2];
      }
      if (!on) { r = 34; gg = 39; b = 50; }
      else if (lit) {
        const mx = Math.max(r, gg, b);
        glow.push(sx, sy, rad, r, gg, b, mx);
        // hot core: brighten toward white like a real lit bulb
        const k = 0.42 * (mx / 255), sc = 255 / mx;
        r = Math.min(255, (r * sc * (1 - k) + 255 * k) * (0.55 + 0.45 * mx / 255)) | 0;
        gg = Math.min(255, (gg * sc * (1 - k) + 255 * k) * (0.55 + 0.45 * mx / 255)) | 0;
        b = Math.min(255, (b * sc * (1 - k) + 255 * k) * (0.55 + 0.45 * mx / 255)) | 0;
      }
      const key = ((r >> 3) << 10) | ((gg >> 3) << 5) | (b >> 3);
      let arr = buckets.get(key);
      if (!arr) buckets.set(key, (arr = []));
      arr.push(sx, sy, rad);
    }
    // glow first (additive), then crisp cores on top
    if (glow && glow.length) {
      // glow is soft, so it's drawn into a half-resolution layer (¼ of the
      // pixels at 1×, 1/16 on a 2× screen) and composited once
      const G = this._glowCv || (this._glowCv = document.createElement("canvas"));
      const gs = GLOW_RES, gw = Math.ceil(W * gs), gh = Math.ceil(H * gs);
      if (G.width !== gw || G.height !== gh) { G.width = gw; G.height = gh; }
      const gx = G.getContext("2d");
      gx.setTransform(1, 0, 0, 1, 0, 0);
      gx.clearRect(0, 0, gw, gh);
      gx.globalCompositeOperation = "lighter";
      let lastA = -1;
      for (let k = 0; k < glow.length; k += 7) {
        const mx = glow[k + 6], sc = 7 / mx;
        const key = (Math.round(glow[k + 3] * sc) << 6) | (Math.round(glow[k + 4] * sc) << 3) | Math.round(glow[k + 5] * sc);
        const sz = Math.max(10, glow[k + 2] * 7) * gs;
        const a = Math.round(Math.min(1, 0.25 + 0.75 * (mx / 255)) * 16) / 16;
        if (a !== lastA) { gx.globalAlpha = a; lastA = a; }
        gx.drawImage(this._sprite(key), glow[k] * gs - sz / 2, glow[k + 1] * gs - sz / 2, sz, sz);
      }
      ctx.globalCompositeOperation = "lighter";
      ctx.imageSmoothingEnabled = true;
      ctx.drawImage(G, 0, 0, gw / gs, gh / gs);
      ctx.globalCompositeOperation = "source-over";
    }
    for (const [key, arr] of buckets) {
      const q = v => (v << 3) | (v >> 2);
      ctx.fillStyle = this._cssColor(q(key >> 10), q((key >> 5) & 31), q(key & 31));
      ctx.beginPath();
      for (let k = 0; k < arr.length; k += 3) {
        const x = arr[k], y = arr[k + 1], rad = arr[k + 2];
        if (rad < 2.2) ctx.rect(x - rad, y - rad, rad * 2, rad * 2);
        else { ctx.moveTo(x + rad, y); ctx.arc(x, y, rad, 0, 6.2832); }
      }
      ctx.fill();
    }
  }

  _drawLabels(ctx, g) {
    const L = this.layout, s = this.scale;
    ctx.font = "600 10px ui-monospace, Menlo, monospace"; ctx.textAlign = "center"; ctx.textBaseline = "bottom";
    for (const r of L.runs) {
      if (!r.count) continue;
      const p = runPositions(r);
      // spacing between neighbouring LEDs on screen decides how many labels fit
      let sp = Infinity;
      for (let k = 1; k < Math.min(r.count, 50); k++) {
        const d = Math.hypot(p[k * 2] - p[k * 2 - 2], p[k * 2 + 1] - p[k * 2 - 1]);
        if (d > 0) sp = Math.min(sp, d);
      }
      sp = (Number.isFinite(sp) ? sp : 20) * s;
      const step = [1, 2, 5, 10, 20, 25, 50, 100, 250, 500, 1000].find(v => v * sp >= 26) || 1000;
      for (let k = 0; k < r.count; k++) {
        const led = r.start + k;
        if (led % step !== 0 && k !== 0 && k !== r.count - 1) continue;
        const x = p[k * 2], y = p[k * 2 + 1];
        if (!Number.isFinite(x)) continue;
        const [sx, sy] = this.toScreen(x, y);
        if (sx < -20 || sy < -20 || sx > this.w + 20 || sy > this.h + 20) continue;
        const off = Math.max(4, r.bulbSize * s * 0.5) + 3;
        const t = String(led), w = t.length * 6.2 + 6;
        ctx.fillStyle = "#0b0e14d9"; ctx.fillRect(sx - w / 2, sy - off - 13, w, 13);
        ctx.fillStyle = k === 0 ? "#8bbcff" : "#b4bac6"; ctx.fillText(t, sx, sy - off - 1);
      }
    }
  }
}

function isTyping(t) {
  return t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName));
}
