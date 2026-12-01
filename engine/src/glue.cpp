// WLED engine glue: the C API exported to JavaScript, plus stand-ins for the
// parts of WLED that live outside the effect engine (filesystem, network,
// presets, usermods). One WebAssembly instance == one virtual controller, so
// WLED's globals (strip, bri, ...) are per instance.
#include <emscripten.h>
#define WLED_DEFINE_GLOBAL_VARS
#include "wled.h"

extern "C" {
uint32_t wled_engine_now_ms = 0;
}

// ------------------------------------------------------------------ PRNG ---
// ESP32 reads a hardware RNG; here a seedable xorshift keeps runs reproducible.
static uint32_t rngState = 0x9E3779B9u;
extern "C" uint32_t wled_engine_rand32() {
  uint32_t x = rngState;
  x ^= x << 13; x ^= x >> 17; x ^= x << 5;
  return rngState = x;
}

// ------------------------------------------------- definitions from files not built
std::vector<std::unique_ptr<Bus>> BusManager::busses;
int16_t Bus::_cct = -1;
std::vector<CRGBPalette16> customPalettes;
std::vector<UsermodPalette> usermodPalettes;

static const char *const monthNames[] = {"", "January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"};
static const char *const dayNames[] = {"", "Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"};
static const char *const monthShort[] = {"", "Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"};
static const char *const dayShort[] = {"", "Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"};
const char *monthStr(uint8_t m)      { return monthNames[m < 13 ? m : 0]; }
const char *dayStr(uint8_t d)        { return dayNames[d < 8 ? d : 0]; }
const char *monthShortStr(uint8_t m) { return monthShort[m < 13 ? m : 0]; }
const char *dayShortStr(uint8_t d)   { return dayShort[d < 8 ? d : 0]; }

// memory (util.cpp): plain heap, a "generous ESP32" as far as the effects can tell
extern "C" {
void *d_malloc(size_t size) { return malloc(size); }
void *d_calloc(size_t count, size_t size) { return calloc(count, size); }
void *d_realloc_malloc(void *ptr, size_t size) { void *p = realloc(ptr, size); if (!p) free(ptr); return p; }
void d_free(void *ptr) { free(ptr); }
}
size_t getFreeHeapSize() { return 160 * 1024; }
size_t getContiguousFreeHeap() { return 100 * 1024; }
void *allocate_buffer(size_t size, uint32_t type) {
  void *b = malloc(size);
  if (b && (type & BFRALLOC_CLEAR)) memset(b, 0, size);
  return b;
}

// file.cpp: no filesystem
bool readObjectFromFileUsingId(const char*, uint16_t, JsonDocument*, const JsonDocument*) { return false; }
bool readObjectFromFile(const char*, const char*, JsonDocument*, const JsonDocument*) { return false; }
void enumerateLedmaps() { ledMaps = 1; }
byte renderImageToSegment(Segment &) { return 3; }   // IMAGE_ERROR_FILE_MISSING-ish: no .gif files
void endImagePlayback(Segment *) {}
bool requestJSONBufferLock(uint8_t) { return true; }
void releaseJSONBufferLock() {}

// requests the engine can't serve itself are recorded for the host (emulator)
static int  reqPreset = 0;        // "ps" resolved to a preset to load
static int  reqPlaylistUnload = 0;
void unloadPlaylist() { if (currentPlaylist >= 0) reqPlaylistUnload = 1; currentPlaylist = -1; }
int16_t loadPlaylist(JsonObject, byte) { return -1; }
bool applyPreset(byte index, byte) { unloadPlaylist(); reqPreset = index; return true; }   // presets.cpp: applying a preset unloads the playlist
void savePreset(byte, const char*, JsonObject) {}
void deletePreset(byte) {}
bool handleSet(void*, const String&, bool) { return false; }
void notify(byte, bool) {}
void realtimeLock(uint32_t, byte) {}
void exitRealtime() {}
void sendSysInfoUDP() {}
void setTimeFromAPI(uint32_t t) { localTime = t; }
void updateInterfaces(uint8_t) {}

// usermods: none, except optionally silent "audio reactive" data
static uint8_t audioMode = 0;     // 0 = silence (AR usermod without a mic), 1 = WLED's simulated sound
namespace UsermodManager {
bool getUMData(um_data_t **data, uint8_t mod_id) {
  if (audioMode == 1 || mod_id != USERMOD_ID_AUDIOREACTIVE) return false;   // -> simulateSound()
  static float volumeSmth, FFT_MajorPeak, my_magnitude;
  static uint16_t volumeRaw;
  static uint8_t samplePeak, maxVol, binNum, fftResult[16];
  static um_data_t *um = nullptr;
  if (!um) {
    um = new um_data_t;
    um->u_size = 8;
    um->u_type = new um_types_t[8]{UMT_FLOAT, UMT_UINT16, UMT_BYTE_ARR, UMT_BYTE, UMT_FLOAT, UMT_FLOAT, UMT_BYTE, UMT_BYTE};
    um->u_data = new void*[8]{&volumeSmth, &volumeRaw, fftResult, &samplePeak, &FFT_MajorPeak, &my_magnitude, &maxVol, &binNum};
  }
  volumeSmth = 0; volumeRaw = 0; samplePeak = 0; FFT_MajorPeak = 1.0f; my_magnitude = 0; memset(fftResult, 0, 16);
  if (data) *data = um;
  return true;
}
void readFromJsonState(JsonObject&) {}
void addToJsonState(JsonObject&) {}
void onStateChange(uint8_t) {}
}

// ------------------------------------------------------------- engine state
static uint8_t *frame = nullptr;     // RGB output, physical order, after brightness
static size_t frameLen = 0;
static uint8_t *live = nullptr;      // WLED live-view 'L' message
static size_t liveLen = 0;
static char *jsonBuf = nullptr;      // shared in/out buffer for JSON strings
static size_t jsonCap = 0;
static uint16_t ledCount = 30;
static uint32_t nextFrame = 0;       // internal clock of the next service() call
static bool clockStarted = false;
static uint32_t lastWall = 0;

static char *ensureJson(size_t n) {
  if (n + 1 > jsonCap) {
    free(jsonBuf);
    jsonCap = n + 1024;
    jsonBuf = (char *)malloc(jsonCap);
  }
  return jsonBuf;
}

static void writeJson(const JsonDocument &doc) {
  size_t n = measureJson(doc);
  ensureJson(n);
  serializeJson(doc, jsonBuf, jsonCap);
}

static void allocFrame() {
  size_t need = (size_t)ledCount * 3;
  if (need != frameLen) { free(frame); frame = (uint8_t *)calloc(need ? need : 3, 1); frameLen = need; }
  size_t liveNeed = 4 + (size_t)strip.getLengthTotal() * 3 + 8;
  free(live); live = (uint8_t *)calloc(liveNeed, 1); liveLen = 0;
}

// (re)build the strip the way WLED does at boot: buses -> finalizeInit -> segments
static void setupStrip(bool resetSegs) {
  busConfigs.clear();
  busConfigs.emplace_back(TYPE_WS2812_RGB, 0, ledCount);
  strip.finalizeInit();
  strip.makeAutoSegments(resetSegs);
  allocFrame();
}

void serializePalettes(JsonObject root, int page);   // json.cpp (extracted)

extern "C" {

// boot: like WLED::beginStrip() on a fresh install (turnOnAtBoot, no boot preset)
EMSCRIPTEN_KEEPALIVE void eng_init(int leds, double nowMs) {
  ledCount = leds < 1 ? 1 : leds > MAX_LEDS ? MAX_LEDS : leds;
  wled_engine_now_ms = (uint32_t)nowMs;
  nextFrame = wled_engine_now_ms; clockStarted = true;
  NeoGammaWLEDMethod::calcGammaTable(gammaCorrectVal);
  strip.setTransition(0);
  setupStrip(true);
  strip.setBrightness(0);
  bri = briS;
  for (size_t s = 0; s < strip.getSegmentsNum(); s++) strip.getSegment(s).colors[0] = DEFAULT_COLOR;
  applyFinalBri();
  strip.setTransition(transitionDelayDefault);
}

EMSCRIPTEN_KEEPALIVE void eng_set_leds(int leds) {
  int n = leds < 1 ? 1 : leds > MAX_LEDS ? MAX_LEDS : leds;
  if (n == ledCount && !strip.isMatrix) return;
  ledCount = n;
  setupStrip(false);
}

// 2D: one panel of w x h (WLED's 2D setup page). w or h <= 1 turns the matrix off.
EMSCRIPTEN_KEEPALIVE void eng_set_matrix(int w, int h, int opts) {
  strip.panel.clear();
  if (w > 1 && h > 1 && w <= 255 && h <= 255 && w * h <= MAX_LEDS) {
    WS2812FX::Panel p;
    p.width = w; p.height = h; p.options = opts & 0x0F;   // bottomStart, rightStart, vertical, serpentine
    strip.panel.push_back(p);
    strip.isMatrix = true;
    if (ledCount < w * h) ledCount = w * h;
  } else strip.isMatrix = false;
  setupStrip(true);
  for (size_t s = 0; s < strip.getSegmentsNum(); s++) if (!strip.getSegment(s).colors[0]) strip.getSegment(s).colors[0] = DEFAULT_COLOR;
}

EMSCRIPTEN_KEEPALIVE void eng_seed(uint32_t seed) { rngState = seed ? seed : 0x9E3779B9u; }

// options: target fps (WLED default 42), audio mode, gamma value, transition default
EMSCRIPTEN_KEEPALIVE void eng_set_options(int fps, int audio, double gamma) {
  if (fps >= 0) strip.setTargetFps(fps);
  if (audio >= 0) audioMode = audio;
  if (gamma > 0) { gammaCorrectVal = gamma; gammaCorrectCol = gamma > 1.0; NeoGammaWLEDMethod::calcGammaTable(gamma); }
}

EMSCRIPTEN_KEEPALIVE void eng_set_clock(double unixSeconds) { localTime = (time_t)unixSeconds; }

// JSON in/out buffer (JS writes the request here, reads replies from here)
EMSCRIPTEN_KEEPALIVE char *eng_json_buf(int size) { return ensureJson(size > 0 ? size : 0); }
EMSCRIPTEN_KEEPALIVE int eng_json_buf_size() { return jsonBuf ? (int)strlen(jsonBuf) : 0; }

// apply a WLED /json/state request (in the JSON buffer) with WLED's own
// deserializeState(). Returns flags: 1 = state changed, 2 = playlist should
// stop, plus the preset requested by "ps" << 8 (0 = none).
EMSCRIPTEN_KEEPALIVE int eng_set_state(int presetId, int curPreset, int curPlaylist) {
  if (!jsonBuf) return -1;
  size_t n = strlen(jsonBuf);
  DynamicJsonDocument doc(n * 2 + 4096);
  if (deserializeJson(doc, (const char *)jsonBuf, n) || !doc.is<JsonObject>()) return -1;
  currentPreset = curPreset < 0 ? 0 : curPreset;
  currentPlaylist = curPlaylist;
  reqPreset = 0; reqPlaylistUnload = 0;
  wled_engine_now_ms = clockStarted ? wled_engine_now_ms : 0;
  bool before = interfaceUpdateCallMode;
  interfaceUpdateCallMode = CALL_MODE_INIT;
  deserializeState(doc.as<JsonObject>(), CALL_MODE_DIRECT_CHANGE, presetId);
  int changed = interfaceUpdateCallMode != CALL_MODE_INIT ? 1 : 0;
  interfaceUpdateCallMode = before;
  return changed | (reqPlaylistUnload ? 2 : 0) | (reqPreset << 8) | ((int)currentPreset << 16);
}

// WLED's serializeState() into the JSON buffer. flags: 1 forPreset, 2 includeBri, 4 segmentBounds, 8 selectedOnly
EMSCRIPTEN_KEEPALIVE int eng_get_state(int flags, int curPreset, int curPlaylist) {
  DynamicJsonDocument doc(65536);
  currentPreset = curPreset < 0 ? 0 : curPreset;
  currentPlaylist = curPlaylist;
  serializeState(doc.to<JsonObject>(), flags & 1, flags & 2, flags & 4, flags & 8);
  writeJson(doc);
  return (int)strlen(jsonBuf);
}

// run WLED's main loop pieces (handleTransitions + strip.service) at the
// controller's own frame rate up to nowMs, then produce the output frame.
EMSCRIPTEN_KEEPALIVE int eng_render(double nowMs) {
  uint32_t now = (uint32_t)(int64_t)nowMs;
  uint32_t ft = strip.getFrameTime();
  if (!ft) ft = MIN_FRAME_DELAY + 1;
  if (!clockStarted || (int32_t)(now - nextFrame) > 10000 || (int32_t)(now - lastWall) < 0) {
    // first frame, a long pause or time going backwards: continue from here
    if (!clockStarted || (int32_t)(now - lastWall) < 0) nextFrame = now;
    else nextFrame = now - ft;
    clockStarted = true;
  }
  lastWall = now;
  int steps = 0;
  while ((int32_t)(now - nextFrame) >= 0 && steps < 30) {
    wled_engine_now_ms = nextFrame;
    handleTransitions();
    strip.trigger();
    strip.service();
    nextFrame += ft;
    steps++;
  }
  if (steps == 30) nextFrame = now + ft;   // too far behind: skip ahead (a busy ESP drops frames too)

  // output: what the bus gets, minus gamma (show() + BusDigital::setPixelColor)
  const uint8_t b = BusManager::getBrightness();
  memset(frame, 0, frameLen);
  const unsigned total = strip.getLengthTotal();
  for (unsigned i = 0; i < total; i++) {
    unsigned p = strip.getMappedPixelIndex(i);
    if (p >= ledCount) continue;
    uint32_t c = strip.getPixelColorNoMap(i);
    if (b < 255) c = color_fade(c, b, true);
    frame[p * 3] = R(c); frame[p * 3 + 1] = G(c); frame[p * 3 + 2] = B(c);
  }
  return steps;
}

EMSCRIPTEN_KEEPALIVE uint8_t *eng_frame_ptr() { return frame; }
EMSCRIPTEN_KEEPALIVE int eng_frame_len() { return (int)frameLen; }

// WLED's live-view websocket message ('L', version, [w, h,] RGB...) - ws.cpp sendLiveLedsWs()
EMSCRIPTEN_KEEPALIVE uint8_t *eng_live_frame() {
  size_t used = strip.getLengthTotal();
  const size_t MAX_LIVE_LEDS_WS = 1024U;
  size_t n = ((used - 1) / MAX_LIVE_LEDS_WS) + 1;
  size_t pos = 2;
  if (strip.isMatrix) {
    used = Segment::maxWidth * Segment::maxHeight;
    n = 1;
    if (used > MAX_LIVE_LEDS_WS) n = 2;
    if (used > MAX_LIVE_LEDS_WS * 4) n = 4;
    pos = 4;
  }
  size_t bufSize = pos + (used / n) * 3;
  uint8_t *buffer = live;
  buffer[0] = 'L';
  buffer[1] = 1;
  if (strip.isMatrix) {
    buffer[1] = 2;
    buffer[2] = Segment::maxWidth / n;
    buffer[3] = Segment::maxHeight / n;
  }
  for (size_t i = 0; pos < bufSize - 2; i += n) {
    if (strip.isMatrix && n > 1 && (i / Segment::maxWidth) % n) i += Segment::maxWidth * (n - 1);
    uint32_t c = strip.getPixelColor(i);
    uint8_t r = R(c), g = G(c), bb = B(c), w = W(c);
    buffer[pos++] = bri ? qadd8(w, r) : 0;
    buffer[pos++] = bri ? qadd8(w, g) : 0;
    buffer[pos++] = bri ? qadd8(w, bb) : 0;
  }
  liveLen = bufSize;
  return live;
}
EMSCRIPTEN_KEEPALIVE int eng_live_len() { return (int)liveLen; }

// metadata: 0 = /json/eff, 1 = /json/fxdata, 2 = /json/pal, 3 = version info
EMSCRIPTEN_KEEPALIVE int eng_meta(int kind) {
  if (kind == 0) {
    DynamicJsonDocument doc(16384);
    JsonArray arr = doc.to<JsonArray>();
    char lineBuffer[256];
    for (size_t i = 0; i < strip.getModeCount(); i++) {
      strncpy_P(lineBuffer, strip.getModeData(i), sizeof(lineBuffer) - 1);
      lineBuffer[sizeof(lineBuffer) - 1] = '\0';
      if (lineBuffer[0] != 0) {
        char *dataPtr = strchr(lineBuffer, '@');
        if (dataPtr) *dataPtr = 0;
        arr.add(lineBuffer);   // copied (non-const char*)
      }
    }
    writeJson(doc);
  } else if (kind == 1) {
    // same content as json.cpp respondModeData(): the part after '@' of each mode's data
    DynamicJsonDocument doc(65536);
    JsonArray arr = doc.to<JsonArray>();
    char lineBuffer[256];
    for (size_t i = 0; i < strip.getModeCount(); i++) {
      strncpy_P(lineBuffer, strip.getModeData(i), sizeof(lineBuffer) - 1);
      lineBuffer[sizeof(lineBuffer) - 1] = '\0';
      if (lineBuffer[0] != 0) {
        char *dataPtr = strchr(lineBuffer, '@');
        arr.add((char *)(dataPtr ? dataPtr + 1 : ""));
      }
    }
    writeJson(doc);
  } else if (kind == 2) {
    size_t n = strlen(JSON_palette_names);
    ensureJson(n);
    memcpy(jsonBuf, JSON_palette_names, n + 1);
  } else {
    DynamicJsonDocument doc(1024);
    doc["ver"] = WLED_VERSION_STRING;
    doc["vid"] = VERSION;
    doc["tag"] = WLED_ENGINE_TAG;
    doc["commit"] = WLED_ENGINE_COMMIT;
    doc["cn"] = WLED_CODENAME;
    doc["fxcount"] = strip.getModeCount();
    doc["palcount"] = getPaletteCount();
    doc["maxseg"] = WS2812FX::getMaxSegments();
    writeJson(doc);
  }
  return (int)strlen(jsonBuf);
}

// /json/palx?page=n
EMSCRIPTEN_KEEPALIVE int eng_palx(int page) {
  DynamicJsonDocument doc(16384);
  serializePalettes(doc.to<JsonObject>(), page);
  writeJson(doc);
  return (int)strlen(jsonBuf);
}

// the colors of palette `id` as segment 0 would draw them (16 entries or n samples)
EMSCRIPTEN_KEEPALIVE int eng_palette_colors(int id, int n) {
  if (n < 1) n = 16;
  if (n > 256) n = 256;
  Segment &seg = strip.getMainSegment();
  uint8_t pal0 = seg.palette;
  seg.palette = id;
  seg.beginDraw();   // loads the palette (honors segment colors for palettes 2-5)
  seg.palette = pal0;
  ensureJson(n * 16 + 8);
  char *p = jsonBuf; *p++ = '[';
  for (int i = 0; i < n; i++) {
    uint32_t c = ColorFromPalette(Segment::getCurrentPalette(), n == 1 ? 0 : (i * 255) / (n - 1), 255, LINEARBLEND);
    p += sprintf(p, "%s[%u,%u,%u]", i ? "," : "", (unsigned)R(c), (unsigned)G(c), (unsigned)B(c));
  }
  *p++ = ']'; *p = 0;
  return (int)strlen(jsonBuf);
}

// small runtime info for /json/info
EMSCRIPTEN_KEEPALIVE int eng_info() {
  DynamicJsonDocument doc(4096);
  doc["count"] = strip.getLengthTotal();
  doc["fps"] = strip.getFps();
  doc["matrix"] = strip.isMatrix;
  doc["w"] = Segment::maxWidth;
  doc["h"] = Segment::maxHeight;
  unsigned totalLC = 0;
  JsonArray lcarr = doc.createNestedArray("seglc");
  for (size_t s = 0; s < strip.getSegmentsNum(); s++) {
    if (!strip.getSegment(s).isActive()) continue;
    unsigned lc = strip.getSegment(s).getLightCapabilities();
    totalLC |= lc;
    lcarr.add(lc);
  }
  doc["lc"] = totalLC;
  doc["bri"] = bri;
  doc["on"] = bri > 0;
  doc["mainseg"] = strip.getMainSegmentId();
  doc["segdata"] = Segment::getUsedSegmentData();
  doc["frametime"] = strip.getFrameTime();
  writeJson(doc);
  return (int)strlen(jsonBuf);
}

}  // extern "C"
