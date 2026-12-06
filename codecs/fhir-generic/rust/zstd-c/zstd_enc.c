/*
 * Freestanding libzstd 1.5.7 dictionary compression entry points linked statically
 * into fhir-generic.wasm. Compiled with -fvisibility=hidden so zero C symbols leak
 * into the WASM export table.
 *
 * All heap allocations route through the Rust global allocator callbacks passed by
 * fhir_generic_wasm, keeping linear memory strictly unified and bounded by MAX_PAGES.
 */

#include <stddef.h>
#include <stdint.h>

#define ZSTD_STATIC_LINKING_ONLY
#include "zstd.h"

typedef void *(*shc_alloc_fn)(void *opaque, size_t size);
typedef void (*shc_free_fn)(void *opaque, void *ptr);

static shc_alloc_fn g_alloc = NULL;
static shc_free_fn g_free = NULL;

void *shc_zstd_malloc(size_t size) {
    if (!g_alloc) return NULL;
    return g_alloc(NULL, size);
}

void *shc_zstd_calloc(size_t nmemb, size_t size) {
    if (!g_alloc) return NULL;
    if (nmemb == 0 || size == 0) return g_alloc(NULL, 16);
    if (nmemb > ((size_t)-1) / size) return NULL;
    size_t total = nmemb * size;
    void *p = g_alloc(NULL, total);
    if (p) __builtin_memset(p, 0, total);
    return p;
}

void shc_zstd_free(void *ptr) {
    if (g_free && ptr) g_free(NULL, ptr);
}

size_t shc_zstd_compress_bound(size_t src_len) {
    return ZSTD_compressBound(src_len);
}

int32_t shc_zstd_compress_dict(
    const void *src_ptr,
    size_t src_len,
    const void *dict_ptr,
    size_t dict_len,
    int32_t level,
    void *dst_ptr,
    size_t dst_cap,
    shc_alloc_fn alloc_fn,
    shc_free_fn free_fn
) {
    if (!dst_ptr || dst_cap == 0 || !alloc_fn || !free_fn) return -1;

    g_alloc = alloc_fn;
    g_free = free_fn;

    ZSTD_customMem cmem;
    cmem.customAlloc = alloc_fn;
    cmem.customFree = free_fn;
    cmem.opaque = NULL;

    ZSTD_CCtx *cctx = ZSTD_createCCtx_advanced(cmem);
    if (!cctx) {
        g_alloc = NULL;
        g_free = NULL;
        return -2;
    }

    int32_t err = 0;
    if (ZSTD_isError(ZSTD_CCtx_setParameter(cctx, ZSTD_c_compressionLevel, level))) {
        err = -3;
    } else if (ZSTD_isError(ZSTD_CCtx_setParameter(cctx, ZSTD_c_contentSizeFlag, 0))) {
        err = -4;
    } else if (ZSTD_isError(ZSTD_CCtx_setParameter(cctx, ZSTD_c_checksumFlag, 0))) {
        err = -5;
    } else if (ZSTD_isError(ZSTD_CCtx_setParameter(cctx, ZSTD_c_dictIDFlag, 0))) {
        err = -6;
    } else if (src_len > 131072u && ZSTD_isError(ZSTD_CCtx_setParameter(cctx, ZSTD_c_windowLog, 18))) {
        /* Cap window at 256 KiB for large inputs so encoder stays comfortably inside 32 MiB MAX_PAGES */
        err = -7;
    } else if (dict_ptr && dict_len > 0 && ZSTD_isError(ZSTD_CCtx_loadDictionary_byReference(cctx, dict_ptr, dict_len))) {
        err = -8;
    }

    int32_t result = err;
    if (err == 0) {
        size_t out_len = ZSTD_compress2(cctx, dst_ptr, dst_cap, src_ptr, src_len);
        if (ZSTD_isError(out_len)) {
            result = -9;
        } else if (out_len > (size_t)INT32_MAX) {
            result = -3;
        } else {
            result = (int32_t)out_len;
        }
    }

    ZSTD_freeCCtx(cctx);
    g_alloc = NULL;
    g_free = NULL;
    return result;
}
