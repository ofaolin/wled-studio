// Shim for WLED's bus_manager.h: one virtual RGB output ("bus") covering the
// whole strip. No hardware: the engine reads the finished frame from the
// strip's own pixel buffer (see glue.cpp), so the bus only answers questions.
#pragma once
#ifndef BusManager_h
#define BusManager_h

#include <vector>
#include <memory>
#include "const.h"

class Bus {
 public:
  Bus(uint16_t start, uint16_t len) : _start(start), _len(len), _bri(255) {}
  virtual ~Bus() {}
  inline bool     isOk() const              { return true; }
  inline bool     isPlaceholder() const     { return false; }
  inline bool     isVirtual() const         { return false; }
  inline bool     isPWM() const             { return false; }
  inline bool     isOffRefreshRequired() const { return false; }
  inline bool     hasRGB() const            { return true; }
  inline bool     hasWhite() const          { return false; }
  inline bool     hasCCT() const            { return false; }
  inline uint8_t  getAutoWhiteMode() const  { return RGBW_MODE_MANUAL_ONLY; }
  inline uint16_t getStart() const          { return _start; }
  inline uint16_t getLength() const         { return _len; }
  inline size_t   getBusSize() const        { return 0; }
  inline bool     containsPixel(uint16_t pix) const { return pix >= _start && pix < _start + _len; }
  inline void     begin() {}
  inline void     setBrightness(uint8_t b)  { _bri = b; }
  inline uint8_t  getBrightness() const     { return _bri; }
  inline void     setStatusPixel(uint32_t) {}

  static inline bool isDigital(uint8_t)  { return true; }
  static inline bool is2Pin(uint8_t)     { return false; }
  static inline bool is16bit(uint8_t)    { return false; }
  static inline bool hasRGB(uint8_t)     { return true; }
  static inline bool hasWhite(uint8_t)   { return false; }
  static inline bool hasCCT(uint8_t)     { return false; }
  static inline int16_t getCCT()         { return _cct; }
  static inline void setCCT(int16_t cct) { _cct = cct; }
  static inline uint8_t getGlobalAWMode() { return AW_GLOBAL_DISABLED; }

 protected:
  uint16_t _start, _len;
  uint8_t  _bri;
  static int16_t _cct;
};

struct BusConfig {
  uint8_t  type;
  uint16_t count;
  uint16_t start;
  uint8_t  pins[OUTPUT_MAX_PINS] = {255, 255, 255, 255, 255};
  uint8_t  driverType = 0;
  uint8_t  iType = 0;
  BusConfig(uint8_t busType, uint16_t pstart, uint16_t len) : type(busType), count(len), start(pstart) {}
  inline size_t memUsage() const { return 0; }
};

namespace BusManager {
  extern std::vector<std::unique_ptr<Bus>> busses;
  inline uint16_t currentMilliamps()         { return 0; }
  inline uint16_t ablMilliampsMax()          { return 0; }
  inline void     initializeABL() {}
  inline uint8_t  getI(uint8_t, const uint8_t*, uint8_t) { return 1; }
  inline void     removeAll()                { busses.clear(); }
  inline int      add(const BusConfig &bc, bool) { busses.emplace_back(new Bus(bc.start, bc.count)); return busses.size() - 1; }
  inline void     setPixelColor(unsigned, uint32_t) {}   // frame is read from the strip buffer instead
  inline void     show() {}
  inline bool     canAllShow()               { return true; }
  inline void     setBrightness(uint8_t b)   { for (auto &bus : busses) bus->setBrightness(b); }
  inline void     setSegmentCCT(int16_t cct, bool = false) { Bus::setCCT(cct); }
  inline Bus*     getBus(size_t n)           { return n < busses.size() ? busses[n].get() : nullptr; }
  inline size_t   getNumBusses()             { return busses.size(); }
  inline uint8_t  getBrightness()            { return busses.empty() ? 255 : busses[0]->getBrightness(); }
  inline uint16_t getTotalLength(bool = false) { unsigned len = 0; for (const auto &bus : busses) len += bus->getLength(); return len; }
};
#endif
