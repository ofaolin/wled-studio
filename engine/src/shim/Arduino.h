// Arduino core shim for compiling WLED's effect code to WebAssembly.
// Time comes from the engine (render(nowMs)), randomness from a seedable PRNG.
#pragma once
#ifndef WLED_ENGINE_ARDUINO_H
#define WLED_ENGINE_ARDUINO_H

#include <stdint.h>
#include <stddef.h>
#include <stdlib.h>
#include <stdio.h>
#include <string.h>
#include <math.h>
#include <stdarg.h>
#include <algorithm>
#include <cmath>
#include <vector>
#include <memory>
#include <utility>
#include "pgmspace.h"

typedef uint8_t byte;
typedef bool boolean;
typedef unsigned int word;
typedef unsigned int uint;   // newlib (ESP32 toolchain) has it
#ifndef M_TWOPI
#define M_TWOPI (M_PI * 2.0)
#endif

using std::min;
using std::max;
using std::abs;
using std::isinf;
using std::isnan;

#define PI          3.1415926535897932384626433832795
#define HALF_PI     1.5707963267948966192313216916398
#define TWO_PI      6.283185307179586476925286766559
#define DEG_TO_RAD  0.017453292519943295769236907684886
#define RAD_TO_DEG  57.295779513082320876798154814105
#define radians(deg) ((deg)*DEG_TO_RAD)
#define degrees(rad) ((rad)*RAD_TO_DEG)
#define sq(x) ((x)*(x))
#define constrain(amt,low,high) ((amt)<(low)?(low):((amt)>(high)?(high):(amt)))
#define _min(a,b) ((a)<(b)?(a):(b))
#define _max(a,b) ((a)>(b)?(a):(b))
#define lowByte(w) ((uint8_t) ((w) & 0xff))
#define highByte(w) ((uint8_t) ((w) >> 8))
#define bitRead(value, bit) (((value) >> (bit)) & 0x01)
#define bitSet(value, bit) ((value) |= (1UL << (bit)))
#define bitClear(value, bit) ((value) &= ~(1UL << (bit)))
#define bit(b) (1UL << (b))
#define bitWrite(value, bit, bitvalue) ((bitvalue) ? bitSet(value, bit) : bitClear(value, bit))
#define IRAM_ATTR
#define RTC_NOINIT_ATTR
#define HIGH 1
#define LOW 0

inline long map(long x, long in_min, long in_max, long out_min, long out_max) {
  const long dividend = out_max - out_min, divisor = in_max - in_min, delta = x - in_min;
  if (divisor == 0) return -1;   // same as arduino-esp32
  return (delta * dividend + (divisor / 2)) / divisor + out_min;
}

// ---- time: driven by the engine ----
extern "C" uint32_t wled_engine_now_ms;
inline unsigned long millis() { return wled_engine_now_ms; }
inline unsigned long micros() { return wled_engine_now_ms * 1000UL; }
inline void delay(unsigned long) {}
inline void yield() {}

// ---- randomness: deterministic, seedable per engine ----
extern "C" uint32_t wled_engine_rand32();
inline long random(long howbig) { return howbig <= 0 ? 0 : (long)(wled_engine_rand32() % (uint32_t)howbig); }
inline long random(long howsmall, long howbig) { return howsmall >= howbig ? howsmall : howsmall + random(howbig - howsmall); }
inline void randomSeed(unsigned long) {}

// ---- minimal String (only what the compiled WLED files use) ----
class String {
  char *buf; size_t len;
  void set(const char *s, size_t n) { char *b = (char*)malloc(n + 1); if (!b) return; if (n) memcpy(b, s, n); b[n] = 0; free(buf); buf = b; len = n; }
 public:
  String(const char *s = "") : buf(nullptr), len(0) { set(s ? s : "", s ? strlen(s) : 0); }
  String(const String &o) : buf(nullptr), len(0) { set(o.c_str(), o.len); }
  String(String &&o) noexcept : buf(o.buf), len(o.len) { o.buf = nullptr; o.len = 0; }
  explicit String(char c) : buf(nullptr), len(0) { char t[2] = {c, 0}; set(t, 1); }
  explicit String(int v) : buf(nullptr), len(0) { char t[16]; snprintf(t, sizeof t, "%d", v); set(t, strlen(t)); }
  explicit String(unsigned v) : buf(nullptr), len(0) { char t[16]; snprintf(t, sizeof t, "%u", v); set(t, strlen(t)); }
  explicit String(long v) : buf(nullptr), len(0) { char t[24]; snprintf(t, sizeof t, "%ld", v); set(t, strlen(t)); }
  explicit String(unsigned long v) : buf(nullptr), len(0) { char t[24]; snprintf(t, sizeof t, "%lu", v); set(t, strlen(t)); }
  ~String() { free(buf); }
  String &operator=(const String &o) { if (this != &o) set(o.c_str(), o.len); return *this; }
  String &operator=(const char *s) { set(s ? s : "", s ? strlen(s) : 0); return *this; }
  const char *c_str() const { return buf ? buf : ""; }
  size_t length() const { return len; }
  String &operator+=(const String &o) { concat(o.c_str(), o.len); return *this; }
  String &operator+=(const char *s) { concat(s, strlen(s)); return *this; }
  String &operator+=(char c) { concat(&c, 1); return *this; }
  String &operator+=(int v) { return *this += String(v); }
  bool concat(const char *s, size_t n) { char *b = (char*)malloc(len + n + 1); if (!b) return false; if (len) memcpy(b, buf, len); memcpy(b + len, s, n); b[len + n] = 0; free(buf); buf = b; len += n; return true; }
  bool concat(const char *s) { return concat(s, strlen(s)); }
  bool operator==(const String &o) const { return strcmp(c_str(), o.c_str()) == 0; }
  bool operator==(const char *s) const { return strcmp(c_str(), s ? s : "") == 0; }
  bool operator!=(const String &o) const { return !(*this == o); }
  char operator[](size_t i) const { return i < len ? buf[i] : 0; }
  int indexOf(char c, unsigned from = 0) const { if (from >= len) return -1; const char *p = strchr(c_str() + from, c); return p ? int(p - c_str()) : -1; }
  int indexOf(const char *s, unsigned from = 0) const { if (from > len) return -1; const char *p = strstr(c_str() + from, s); return p ? int(p - c_str()) : -1; }
  long toInt() const { return atol(c_str()); }
  float toFloat() const { return (float)atof(c_str()); }
  String substring(unsigned a, unsigned b = 0xFFFFFFFF) const { if (b > len) b = len; if (a > b) a = b; String r; r.set(c_str() + a, b - a); return r; }
  bool isEmpty() const { return len == 0; }
  bool endsWith(const char *s) const { size_t n = strlen(s); return n <= len && strcmp(c_str() + len - n, s) == 0; }
  bool startsWith(const char *s) const { return strncmp(c_str(), s, strlen(s)) == 0; }
  char charAt(size_t i) const { return (*this)[i]; }
};
class StringSumHelper : public String { public: using String::String; };
inline String operator+(const String &a, const String &b) { String r(a); r += b; return r; }
inline String operator+(const String &a, const char *b) { String r(a); r += b; return r; }
inline String operator+(const char *a, const String &b) { String r(a); r += b; return r; }

// Print: only used as a type name in declarations
class Print {
 public:
  virtual ~Print() {}
  virtual size_t write(uint8_t) { return 1; }
  size_t print(const char *) { return 0; }
  size_t print(const String &) { return 0; }
  size_t print(int) { return 0; }
  size_t println(const char * = "") { return 0; }
  size_t printf(const char *, ...) { return 0; }
};

#endif
