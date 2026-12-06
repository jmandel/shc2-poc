#ifndef SHIM_STDLIB_H
#define SHIM_STDLIB_H

#include <stddef.h>

void *shc_zstd_malloc(size_t size);
void *shc_zstd_calloc(size_t nmemb, size_t size);
void shc_zstd_free(void *ptr);

#define malloc(s)    shc_zstd_malloc(s)
#define calloc(n, s) shc_zstd_calloc((n), (s))
#define free(p)      shc_zstd_free(p)

#endif
