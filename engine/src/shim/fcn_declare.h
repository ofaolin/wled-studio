// Shim for WLED's fcn_declare.h: the declarations the effect engine needs,
// copied from upstream (same signatures), without the network/filesystem parts.
#pragma once
#ifndef WLED_FCN_DECLARE_H
#define WLED_FCN_DECLARE_H

#include "colors.h"
#include "src/dependencies/json/ArduinoJson-v6.h"

//cfg.cpp
template<typename DestType>
bool getJsonValue(const JsonVariant& element, DestType& destination) {
  if (element.isNull()) return false;
  destination = element.as<DestType>();
  return true;
}
template<typename DestType, typename DefaultType>
bool getJsonValue(const JsonVariant& element, DestType& destination, const DefaultType defaultValue) {
  if (!getJsonValue(element, destination)) { destination = defaultValue; return false; }
  return true;
}

//file.cpp (engine has no filesystem: always "not found")
bool readObjectFromFileUsingId(const char* file, uint16_t id, JsonDocument* dest, const JsonDocument* filter = nullptr);
bool readObjectFromFile(const char* file, const char* key, JsonDocument* dest, const JsonDocument* filter = nullptr);

class Segment;

//image_loader.cpp (GIF playback needs files: the engine has none, so the Image effect draws nothing, like a controller without the .gif)
#ifdef WLED_ENABLE_GIF
byte renderImageToSegment(Segment &seg);
void endImagePlayback(Segment* seg);
#endif

//json.cpp
bool deserializeState(JsonObject root, byte callMode = CALL_MODE_DIRECT_CHANGE, byte presetId = 0);
void serializeState(JsonObject root, bool forPreset = false, bool includeBri = true, bool segmentBounds = true, bool selectedSegmentsOnly = false);

//led.cpp
void setValuesFromSegment(uint8_t s);
#define setValuesFromMainSeg()          setValuesFromSegment(strip.getMainSegmentId())
#define setValuesFromFirstSelectedSeg() setValuesFromSegment(strip.getFirstSelectedSegId())
void toggleOnOff();
void applyBri();
void applyFinalBri();
void stateUpdated(byte callMode);
void updateInterfaces(uint8_t callMode);
void handleTransitions();
byte scaledBri(byte in);

//ntp.cpp
void setTimeFromAPI(uint32_t timein);

//playlist.cpp / presets.cpp (handled outside the engine; stubs record requests)
void unloadPlaylist();
int16_t loadPlaylist(JsonObject playlistObject, byte presetId = 0);
bool applyPreset(byte index, byte callMode = CALL_MODE_DIRECT_CHANGE);
void savePreset(byte index, const char* pname = nullptr, JsonObject saveobj = JsonObject());
void deletePreset(byte index);

//set.cpp
bool handleSet(void *request, const String& req, bool apply=true);

//udp.cpp
void notify(byte callMode, bool followUp=false);
void realtimeLock(uint32_t timeoutMs, byte md = REALTIME_MODE_GENERIC);
void exitRealtime();
void sendSysInfoUDP();

//um_manager.cpp
typedef enum UM_Data_Types {
  UMT_BYTE = 0, UMT_UINT16, UMT_INT16, UMT_UINT32, UMT_INT32, UMT_FLOAT, UMT_DOUBLE,
  UMT_BYTE_ARR, UMT_UINT16_ARR, UMT_INT16_ARR, UMT_UINT32_ARR, UMT_INT32_ARR, UMT_FLOAT_ARR, UMT_DOUBLE_ARR
} um_types_t;
typedef struct UM_Exchange_Data {
  size_t       u_size;
  um_types_t  *u_type;
  void       **u_data;
  UM_Exchange_Data() { u_size = 0; u_type = nullptr; u_data = nullptr; }
  ~UM_Exchange_Data() { if (u_type) delete[] u_type; if (u_data) delete[] u_data; }
} um_data_t;
const unsigned int um_data_size = sizeof(um_data_t);

namespace UsermodManager {
  bool getUMData(um_data_t **um_data, uint8_t mod_id = USERMOD_ID_RESERVED);
  void readFromJsonState(JsonObject& obj);
  void addToJsonState(JsonObject& obj);
  void onStateChange(uint8_t);
};

//util.cpp
#define HW_RND_REGISTER wled_engine_rand32()
#define inoise8 perlin8   // fastled legacy alias
#define inoise16 perlin16 // fastled legacy alias
#define hex2int(a) (((a)>='0' && (a)<='9') ? (a)-'0' : ((a)>='A' && (a)<='F') ? (a)-'A'+10 : ((a)>='a' && (a)<='f') ? (a)-'a'+10 : 0)
void parseNumber(const char* str, byte &val, byte minv=0, byte maxv=255);
bool getVal(JsonVariant elem, byte &val, byte vmin=0, byte vmax=255);
[[gnu::pure]] bool getBoolVal(const JsonVariant &elem, bool dflt);
uint32_t utf8_decode(const char *s, uint8_t *len);
size_t utf8_strlen(const char *s);
bool requestJSONBufferLock(uint8_t moduleID=JSON_LOCK_UNKNOWN);
void releaseJSONBufferLock();
uint8_t extractModeName(uint8_t mode, const char *src, char *dest, uint8_t maxLen);
uint8_t extractModeSlider(uint8_t mode, uint8_t slider, char *dest, uint8_t maxLen, uint8_t *var = nullptr);
int16_t extractModeDefaults(uint8_t mode, const char *segVar);
uint16_t beat88(uint16_t beats_per_minute_88, uint32_t timebase = 0);
uint16_t beat16(uint16_t beats_per_minute, uint32_t timebase = 0);
uint8_t beat8(uint16_t beats_per_minute, uint32_t timebase = 0);
uint16_t beatsin88_t(uint16_t beats_per_minute_88, uint16_t lowest = 0, uint16_t highest = 65535, uint32_t timebase = 0, uint16_t phase_offset = 0);
uint16_t beatsin16_t(uint16_t beats_per_minute, uint16_t lowest = 0, uint16_t highest = 65535, uint32_t timebase = 0, uint16_t phase_offset = 0);
uint8_t beatsin8_t(uint16_t beats_per_minute, uint8_t lowest = 0, uint8_t highest = 255, uint32_t timebase = 0, uint8_t phase_offset = 0);

um_data_t* simulateSound(uint8_t simulationId);
void enumerateLedmaps();
[[gnu::hot]] uint8_t get_random_wheel_index(uint8_t pos);
[[gnu::hot, gnu::pure]] float mapf(float x, float in_min, float in_max, float out_min, float out_max);
uint32_t hashInt(uint32_t s);
int32_t perlin1D_raw(uint32_t x, bool is16bit = false);
int32_t perlin2D_raw(uint32_t x, uint32_t y, bool is16bit = false);
int32_t perlin3D_raw(uint32_t x, uint32_t y, uint32_t z, bool is16bit = false);
uint16_t perlin16(uint32_t x);
uint16_t perlin16(uint32_t x, uint32_t y);
uint16_t perlin16(uint32_t x, uint32_t y, uint32_t z);
uint8_t perlin8(uint16_t x);
uint8_t perlin8(uint16_t x, uint16_t y);
uint8_t perlin8(uint16_t x, uint16_t y, uint16_t z);

// hardware RNG -> seedable PRNG (see glue.cpp)
extern "C" uint32_t wled_engine_rand32();
#define random hw_random // replace arduino random()
inline uint32_t hw_random() { return HW_RND_REGISTER; };
uint32_t hw_random(uint32_t upperlimit);
int32_t hw_random(int32_t lowerlimit, int32_t upperlimit);
inline uint16_t hw_random16() { return HW_RND_REGISTER; };
inline uint16_t hw_random16(uint32_t upperlimit) { return (hw_random16() * upperlimit) >> 16; };
inline int16_t hw_random16(int32_t lowerlimit, int32_t upperlimit) { int32_t range = upperlimit - lowerlimit; return lowerlimit + hw_random16(range); };
inline uint8_t hw_random8() { return HW_RND_REGISTER; };
inline uint8_t hw_random8(uint32_t upperlimit) { return (hw_random8() * upperlimit) >> 8; };
inline uint8_t hw_random8(uint32_t lowerlimit, uint32_t upperlimit) { uint32_t range = upperlimit - lowerlimit; return lowerlimit + hw_random8(range); };

// memory allocation wrappers (util.cpp) -> plain heap
extern "C" {
  void *d_malloc(size_t);
  void *d_calloc(size_t, size_t);
  void *d_realloc_malloc(void *ptr, size_t size);
  void d_free(void *ptr);
  #define p_malloc d_malloc
  #define p_calloc d_calloc
  #define p_realloc_malloc d_realloc_malloc
  #define p_free d_free
}
size_t getFreeHeapSize();
size_t getContiguousFreeHeap();
#define BFRALLOC_NOBYTEACCESS    (1 << 0)
#define BFRALLOC_PREFER_DRAM     (1 << 1)
#define BFRALLOC_ENFORCE_DRAM    (1 << 2)
#define BFRALLOC_PREFER_PSRAM    (1 << 3)
#define BFRALLOC_ENFORCE_PSRAM   (1 << 4)
#define BFRALLOC_CLEAR           (1 << 5)
void *allocate_buffer(size_t size, uint32_t type);

//wled_math.cpp
#define sin_t sin_approx
#define cos_t cos_approx
#define tan_t tan_approx
int16_t sin16_t(uint16_t theta);
int16_t cos16_t(uint16_t theta);
uint8_t sin8_t(uint8_t theta);
uint8_t cos8_t(uint8_t theta);
float sin_approx(float theta);
float cos_approx(float theta);
float tan_approx(float x);
float atan2_t(float y, float x);
float acos_t(float x);
float asin_t(float x);
template <typename T> T atan_t(T x);
float floor_t(float x);
float fmod_t(float num, float denom);
uint32_t sqrt32_bw(uint32_t x);

#endif
