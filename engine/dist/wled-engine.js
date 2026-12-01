// wled-engine.js — WLED's own effect engine (compiled to WebAssembly) for
// browsers and Node 20+. Each engine is a separate WebAssembly instance, so
// engines are fully isolated (one per controller / preview).
//
//   import { createEngine } from "./engine/wled-engine.js";
//   const eng = await createEngine({ ledCount: 300 });
//   eng.setState({ on: true, bri: 128, seg: [{ fx: 9, sx: 200 }] });
//   const rgb = eng.render(performance.now());   // Uint8Array, ledCount*3
//
// Sources: WLED (EUPL-1.2), see engine/LICENSE and engine/NOTICE.

let modulePromise = null;
const enc = new TextEncoder(), dec = new TextDecoder();
const isNode = typeof process !== "undefined" && !!(process.versions && process.versions.node);

async function compileModule(wasm) {
  if (wasm instanceof WebAssembly.Module) return wasm;
  if (wasm) return WebAssembly.compile(wasm);
  const url = new URL("./wled-engine.wasm", import.meta.url);
  if (isNode && url.protocol === "file:") {
    const { readFile } = await import("node:fs/promises");
    return WebAssembly.compile(await readFile(url));
  }
  const res = await fetch(url);
  if (!res.ok) throw new Error("wled-engine.wasm: HTTP " + res.status);
  if (WebAssembly.compileStreaming && (res.headers.get("content-type") || "").includes("application/wasm")) {
    try { return await WebAssembly.compileStreaming(res.clone()); } catch { /* wrong MIME etc.: fall through */ }
  }
  return WebAssembly.compile(await res.arrayBuffer());
}

/** Compile the wasm once (shared by all engines). `wasm`: optional bytes or Module. */
export function loadEngineModule(wasm) {
  if (wasm) return compileModule(wasm);
  return (modulePromise ||= compileModule().catch(e => { modulePromise = null; throw e; }));
}

const STATE_FOR_PRESET = 1, STATE_INCLUDE_BRI = 2, STATE_SEG_BOUNDS = 4, STATE_SELECTED_ONLY = 8;

class WledEngine {
  constructor(instance, opts) {
    this._x = instance.exports;
    this._mem = this._x.memory;
    this._ledCount = 0;
    this._out = new Uint8Array(0);
    this._lastNow = 0;
    this.preset = -1;      // current preset id as WLED reports it ("ps"), -1 none
    this.playlist = -1;    // current playlist id ("pl"), -1 none
  }

  // ---- strings in/out of the shared JSON buffer ----
  _put(str) {
    const bytes = enc.encode(str);
    const p = this._x.eng_json_buf(bytes.length + 1);
    const m = new Uint8Array(this._mem.buffer, p, bytes.length + 1);
    m.set(bytes); m[bytes.length] = 0;
  }
  _get(len) {
    const p = this._x.eng_json_buf(0);
    return dec.decode(new Uint8Array(this._mem.buffer, p, len));
  }
  _json(len) { return JSON.parse(this._get(len)); }

  _boot(opts) {
    const x = this._x;
    x._initialize();
    if (opts.seed !== undefined) x.eng_seed(opts.seed >>> 0);
    x.eng_init(Math.max(1, opts.ledCount | 0 || 30), opts.now ?? 0);
    this._lastNow = opts.now ?? 0;
    if (opts.matrix) this.setMatrix(opts.matrix);
    this.setOptions(opts);
    this._ledCount = x.eng_frame_len() / 3;
    this.effects = this._json(x.eng_meta(0));
    this.fxdata = this._json(x.eng_meta(1));
    this.palettes = this._json(x.eng_meta(2));
    this.meta = this._json(x.eng_meta(3));
    this.version = this.meta.ver;
  }

  get ledCount() { return this._ledCount; }

  setLedCount(n) {
    this._x.eng_set_leds(Math.max(1, n | 0));
    this._ledCount = this._x.eng_frame_len() / 3;
  }

  /** 2D: {w, h, serpentine, vertical, bottomStart, rightStart} (one panel), or null for 1D */
  setMatrix(m) {
    const o = m ? (m.bottomStart ? 1 : 0) | (m.rightStart ? 2 : 0) | (m.vertical ? 4 : 0) | (m.serpentine ? 8 : 0) : 0;
    this._x.eng_set_matrix(m ? m.w | 0 : 0, m ? m.h | 0 : 0, o);
    this._ledCount = this._x.eng_frame_len() / 3;
  }

  /** fps: WLED target fps (default 42); audio: "silence" | "simulate"; gamma: color gamma (2.2) */
  setOptions({ fps, audio, gamma } = {}) {
    this._x.eng_set_options(fps ?? -1, audio === undefined ? -1 : audio === "simulate" ? 1 : 0, gamma ?? 0);
  }

  seed(n) { this._x.eng_seed(n >>> 0); }
  /** wall-clock time for clock/text effects (unix seconds, local time zone already applied) */
  setClock(unixSeconds) { this._x.eng_set_clock(unixSeconds); }

  /**
   * Apply a WLED /json/state object (full or partial) with WLED's own
   * deserializeState(): seg merge by id / selected segments, "~" increments,
   * "r" random, hex colors, on:"t", transition/tt, etc. Presets ("ps"),
   * playlists, psave/pdel are the host's job (see emu/wled-emu.js); a
   * resolved "ps" is returned as `preset`.
   * opts.presetId: the preset being applied (WLED applies presets this way).
   */
  setState(state, opts = {}) {
    const s = typeof state === "string" ? state : JSON.stringify(state ?? {});
    this._put(s);
    const r = this._x.eng_set_state(opts.presetId | 0, this.preset, this.playlist);
    if (r < 0) return { ok: false, changed: false, stopPlaylist: false, preset: 0 };
    const res = { ok: true, changed: !!(r & 1), stopPlaylist: !!(r & 2), preset: (r >> 8) & 0xff };
    const cur = (r >> 16) & 0xff;
    this.preset = cur > 0 ? cur : -1;
    if (res.stopPlaylist) this.playlist = -1;
    return res;
  }

  /** WLED's serializeState(): what GET /json/state returns (or a preset body with forPreset) */
  getState({ forPreset = false, includeBri = true, segmentBounds = true, selectedOnly = false } = {}) {
    const f = (forPreset ? STATE_FOR_PRESET : 0) | (includeBri ? STATE_INCLUDE_BRI : 0) |
      (segmentBounds ? STATE_SEG_BOUNDS : 0) | (selectedOnly ? STATE_SELECTED_ONLY : 0);
    return this._json(this._x.eng_get_state(f, this.preset, this.playlist));
  }

  /**
   * Advance the engine to `nowMs` (WLED runs its effects at its own frame
   * rate, so this may run several frames) and return the LED colors:
   * Uint8Array(ledCount*3) RGB in physical order, after segment opacity and
   * global brightness, before gamma. The array is reused by the next call.
   */
  render(nowMs) {
    this._lastNow = nowMs;
    this._x.eng_render(nowMs);
    const len = this._x.eng_frame_len();
    if (this._out.length !== len) this._out = new Uint8Array(len);
    this._out.set(new Uint8Array(this._mem.buffer, this._x.eng_frame_ptr(), len));
    return this._out;
  }

  /** WLED's websocket live-view message for the last rendered frame ('L', 1|2, [w, h], RGB...) */
  liveFrame() {
    const p = this._x.eng_live_frame(), len = this._x.eng_live_len();
    return new Uint8Array(this._mem.buffer, p, len).slice();
  }

  /** colors of palette `id` as the main segment would use them, n samples */
  paletteColors(id, n = 16) { return this._json(this._x.eng_palette_colors(id | 0, n | 0)); }
  /** /json/palx?page=n */
  palx(page = 0) { return this._json(this._x.eng_palx(page | 0)); }
  /** runtime info: count, fps, lc, seglc, matrix, ... */
  info() { return this._json(this._x.eng_info()); }

  destroy() { this._x = null; this._mem = null; this._out = new Uint8Array(0); }
}

/**
 * Create an engine. opts: ledCount, matrix {w,h,...}, fps, audio, gamma,
 * seed (PRNG seed: same seed + same calls = same frames), now (boot time, ms),
 * wasm (optional bytes/Module instead of fetching wled-engine.wasm).
 */
export async function createEngine(opts = {}) {
  const mod = await loadEngineModule(opts.wasm);
  let eng = null;
  const imports = {
    env: { emscripten_notify_memory_growth() {} },
    wasi_snapshot_preview1: {
      environ_sizes_get(pCount, pSize) {
        const v = new DataView(eng._mem.buffer); v.setUint32(pCount, 0, true); v.setUint32(pSize, 0, true); return 0;
      },
      environ_get() { return 0; },
      proc_exit(code) { throw new Error("wled-engine exited " + code); },
      fd_write() { return 0; }, fd_close() { return 0; }, fd_seek() { return 0; },
      clock_time_get() { return 0; },
    },
  };
  const inst = await WebAssembly.instantiate(mod, imports);
  eng = new WledEngine(inst, opts);
  eng._boot(opts);
  return eng;
}

export { WledEngine };
