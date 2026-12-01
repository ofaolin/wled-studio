// PROGMEM shim: WebAssembly has one flat address space, so flash reads are plain reads.
#pragma once
#include <stdint.h>
#include <string.h>
#include <stdio.h>

#define PROGMEM
#define PGM_P const char *
#define PGM_VOID_P const void *
#define PSTR(s) (s)
#define F(s) (s)
#define FPSTR(s) (s)
class __FlashStringHelper;

#define pgm_read_byte(addr)   (*(const uint8_t *)(addr))
#define pgm_read_word(addr)   (*(const uint16_t *)(addr))
#define pgm_read_dword(addr)  (*(const uint32_t *)(addr))
#define pgm_read_float(addr)  (*(const float *)(addr))
#define pgm_read_ptr(addr)    (*(const void * const *)(addr))
#define pgm_read_byte_near(a) pgm_read_byte(a)
#define pgm_read_word_near(a) pgm_read_word(a)
#define pgm_read_dword_near(a) pgm_read_dword(a)

#define memcpy_P   memcpy
#define memcmp_P   memcmp
#define strcpy_P   strcpy
#define strncpy_P  strncpy
#define strcat_P   strcat
#define strncat_P  strncat
#define strcmp_P   strcmp
#define strncmp_P  strncmp
#define strcasecmp_P strcasecmp
#define strlen_P   strlen
#define strnlen_P  strnlen
#define strstr_P   strstr
#define strchr_P   strchr
#define sprintf_P  sprintf
#define snprintf_P snprintf
#define vsnprintf_P vsnprintf
