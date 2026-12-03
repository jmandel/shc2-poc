/*
 * fhir-deflate codec -- decoder (codec ABI v0.1).
 *
 * Input:  one format byte 0x01, then a raw DEFLATE stream (RFC 1951) of a
 *         FHIR R4 Bundle serialised as UTF-8 JSON.
 * Output: the inflated JSON, after checking that it is one well-formed JSON
 *         object with "resourceType":"Bundle" and an "entry" array.
 *
 * Built twice from this one file:
 *   - fhir-deflate        the window starts empty (plain raw DEFLATE);
 *   - fhir-deflate-dict   -DDICT_HEADER="dict.h": the window starts pre-filled
 *                         with a built-in dictionary, as zlib's
 *                         inflateSetDictionary does for raw streams.
 * A third, test-only build (-DRAW_TEST) skips the format byte and the JSON
 * check so the inflater can be compared byte-for-byte with zlib.
 *
 * Freestanding C for wasm32: no libc, no imports, no floating point, no
 * memory.grow beyond MAX_MEM. Untrusted input: every read is bounds-checked,
 * every loop consumes input or produces (capped) output, and every failure
 * returns a non-zero status with a short message.
 *
 * The inflater follows the structure of Mark Adler's puff.c (canonical
 * Huffman decoding by code length counts) and zlib's acceptance rules for
 * incomplete and over-subscribed codes. On top of RFC 1951 it rejects, as
 * cheap steps towards a unique encoding: non-zero padding bits (before a
 * stored block's LEN and after the final block) and any bytes after the
 * final block. See README.md.
 */

typedef unsigned int u32;
typedef int i32;
typedef unsigned short u16;
typedef unsigned char u8;

#ifdef RAW_TEST
#define MAX_INPUT (256u * 1024u) /* test build: room for large multi-block streams */
#else
#define MAX_INPUT 4096u
#endif
#define MAX_OUT (4u * 1024u * 1024u)
#define MAX_DEPTH 512
#define PAGE 65536u

enum { ST_OK = 0, ST_MALFORMED = 1, ST_UNSUPPORTED = 2, ST_LIMIT = 3 };

#ifdef DICT_HEADER
#include DICT_HEADER /* defines: static const u8 DICT[]; #define DICT_LEN n */
#else
#define DICT_LEN 0u
#endif

#if DICT_LEN > 32768u
#error "a preset dictionary cannot be longer than the 32 KiB DEFLATE window"
#endif

/* Linear memory is [static data | stack | heap]. The heap holds only the
 * window/output buffer: DICT_LEN bytes of dictionary, then the output.
 * It grows a page at a time and never past MAX_MEM. */
#define MAX_MEM (5u * 1024u * 1024u)

extern u8 __heap_base;

static u8 input[MAX_INPUT];
static u32 result[3];

static u8 *win;     /* window base: dictionary, then output */
static u32 wcap;    /* bytes of win[] that are currently backed by memory */
static u32 wpos;    /* bytes written to win[], dictionary included */

static i32 status;
static const char *msg;

static void fail(i32 st, const char *m) {
  if (status == ST_OK) { status = st; msg = m; }
}

static u32 slen(const char *s) {
  u32 n = 0;
  while (s[n]) n++;
  return n;
}

/* Make win[0 .. need) addressable. */
static int reserve(u32 need) {
  if (need <= wcap) return 1;
  u32 base = (u32)win;
  u32 end = base + need;
  if (end < base || end > MAX_MEM) return 0;
  u32 have = (u32)__builtin_wasm_memory_size(0) * PAGE;
  if (end > have) {
    u32 pages = (end - have + PAGE - 1u) / PAGE;
    if (__builtin_wasm_memory_grow(0, pages) == (unsigned long)-1) return 0;
    have += pages * PAGE;
  }
  wcap = have - base;
  return 1;
}

static int put(u8 b) {
  if (wpos - DICT_LEN >= MAX_OUT) {
    fail(ST_LIMIT, "output would exceed 4 MiB");
    return 0;
  }
  if (wpos >= wcap && !reserve(wpos + PAGE)) {
    fail(ST_LIMIT, "out of memory");
    return 0;
  }
  win[wpos++] = b;
  return 1;
}

/* -------------------------------------------------------------- bit input */

static const u8 *in;
static u32 inlen, inpos;
static u32 bitbuf, bitcnt;

/* n <= 16. On exhaustion: records an error and returns 0. */
static u32 bits(u32 n) {
  u32 val = bitbuf;
  while (bitcnt < n) {
    if (inpos >= inlen) {
      fail(ST_MALFORMED, "truncated stream");
      return 0;
    }
    val |= (u32)in[inpos++] << bitcnt;
    bitcnt += 8;
  }
  bitbuf = val >> n;
  bitcnt -= n;
  return val & ((1u << n) - 1u);
}

/* Discard the rest of the current byte; it must be zero padding. */
static void align_zero(void) {
  if (bitbuf & ((1u << bitcnt) - 1u)) fail(ST_MALFORMED, "non-zero padding bits");
  bitbuf = 0;
  bitcnt = 0;
}

/* ---------------------------------------------------------------- huffman */

#define MAXBITS 15
#define MAXLCODES 286
#define MAXDCODES 30
#define FIXLCODES 288

typedef struct {
  u16 count[MAXBITS + 1];
  u16 symbol[FIXLCODES];
} huff;

static huff lencode, distcode;

/* Returns a symbol, or -1 after recording an error. */
static i32 decode(const huff *h) {
  i32 code = 0, first = 0, index = 0;
  for (i32 len = 1; len <= MAXBITS; len++) {
    code |= (i32)bits(1);
    if (status) return -1;
    i32 count = h->count[len];
    if (code - count < first) return h->symbol[index + (code - first)];
    index += count;
    first += count;
    first <<= 1;
    code <<= 1;
  }
  fail(ST_MALFORMED, "invalid code"); /* only reachable for incomplete codes */
  return -1;
}

/* Build a canonical code from lengths. Returns 0 if complete, > 0 if
 * incomplete (number of unused codes), < 0 if over-subscribed. Also reports
 * the largest code length in use. */
static i32 construct(huff *h, const u16 *length, i32 n, i32 *maxlen) {
  u16 offs[MAXBITS + 1];
  for (i32 len = 0; len <= MAXBITS; len++) h->count[len] = 0;
  for (i32 s = 0; s < n; s++) h->count[length[s]]++;
  *maxlen = 0;
  for (i32 len = 1; len <= MAXBITS; len++)
    if (h->count[len]) *maxlen = len;
  if (h->count[0] == n) return 0; /* no codes: complete, but decodes nothing */
  i32 left = 1;
  for (i32 len = 1; len <= MAXBITS; len++) {
    left <<= 1;
    left -= h->count[len];
    if (left < 0) return left;
  }
  offs[1] = 0;
  for (i32 len = 1; len < MAXBITS; len++) offs[len + 1] = offs[len] + h->count[len];
  for (i32 s = 0; s < n; s++)
    if (length[s] != 0) h->symbol[offs[length[s]]++] = (u16)s;
  return left;
}

/* zlib's rule: an incomplete code is acceptable only if it is a single
 * code of length 1 (and never for the code-length code). */
static int usable(i32 left, i32 maxlen) {
  return left == 0 || (left > 0 && maxlen == 1);
}

static const u16 LBASE[29] = {3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31,
                              35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258};
static const u8 LEXT[29] = {0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2,
                            3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0};
static const u16 DBASE[30] = {1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129,
                              193, 257, 385, 513, 769, 1025, 1537, 2049, 3073, 4097,
                              6145, 8193, 12289, 16385, 24577};
static const u8 DEXT[30] = {0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6,
                            6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13};

static void codes(void) {
  for (;;) {
    i32 sym = decode(&lencode);
    if (status) return;
    if (sym < 256) {
      if (!put((u8)sym)) return;
    } else if (sym == 256) {
      return;
    } else {
      sym -= 257;
      if (sym >= 29) {
        fail(ST_MALFORMED, "invalid literal/length code");
        return;
      }
      u32 len = LBASE[sym] + bits(LEXT[sym]);
      i32 dsym = decode(&distcode);
      if (status) return;
      if (dsym >= 30) {
        fail(ST_MALFORMED, "invalid distance code");
        return;
      }
      u32 dist = DBASE[dsym] + bits(DEXT[dsym]);
      if (status) return;
      if (dist > wpos || dist > 32768u) {
        fail(ST_MALFORMED, "invalid distance too far back");
        return;
      }
      while (len--)
        if (!put(win[wpos - dist])) return;
    }
  }
}

static void stored(void) {
  align_zero();
  if (status) return;
  if (inpos + 4u > inlen) {
    fail(ST_MALFORMED, "truncated stream");
    return;
  }
  u32 len = (u32)in[inpos] | ((u32)in[inpos + 1] << 8);
  u32 nlen = (u32)in[inpos + 2] | ((u32)in[inpos + 3] << 8);
  inpos += 4;
  if (len != (~nlen & 0xffffu)) {
    fail(ST_MALFORMED, "invalid stored block lengths");
    return;
  }
  if (len > inlen - inpos) {
    fail(ST_MALFORMED, "truncated stream");
    return;
  }
  while (len--)
    if (!put(in[inpos++])) return;
}

static void fixed(void) {
  u16 lengths[FIXLCODES];
  i32 s, maxlen;
  for (s = 0; s < 144; s++) lengths[s] = 8;
  for (; s < 256; s++) lengths[s] = 9;
  for (; s < 280; s++) lengths[s] = 7;
  for (; s < FIXLCODES; s++) lengths[s] = 8;
  construct(&lencode, lengths, FIXLCODES, &maxlen);
  /* 32 symbols so that codes 30 and 31 decode (and are then rejected) */
  for (s = 0; s < 32; s++) lengths[s] = 5;
  construct(&distcode, lengths, 32, &maxlen);
  codes();
}

static const u8 ORDER[19] = {16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15};

static void dynamic(void) {
  u16 lengths[MAXLCODES + MAXDCODES];
  i32 maxlen;
  i32 nlen = (i32)bits(5) + 257;
  i32 ndist = (i32)bits(5) + 1;
  i32 ncode = (i32)bits(4) + 4;
  if (status) return;
  if (nlen > MAXLCODES || ndist > MAXDCODES) {
    fail(ST_MALFORMED, "too many length or distance symbols");
    return;
  }
  i32 i;
  for (i = 0; i < ncode; i++) lengths[ORDER[i]] = (u16)bits(3);
  for (; i < 19; i++) lengths[ORDER[i]] = 0;
  if (status) return;
  i32 err = construct(&lencode, lengths, 19, &maxlen);
  if (err != 0 || maxlen == 0) { /* code-length code must be complete */
    fail(ST_MALFORMED, "invalid code lengths set");
    return;
  }
  i = 0;
  while (i < nlen + ndist) {
    i32 sym = decode(&lencode);
    if (status) return;
    if (sym < 16) {
      lengths[i++] = (u16)sym;
    } else {
      u16 len = 0;
      i32 rep;
      if (sym == 16) {
        if (i == 0) {
          fail(ST_MALFORMED, "invalid bit length repeat");
          return;
        }
        len = lengths[i - 1];
        rep = 3 + (i32)bits(2);
      } else if (sym == 17) {
        rep = 3 + (i32)bits(3);
      } else {
        rep = 11 + (i32)bits(7);
      }
      if (status) return;
      if (i + rep > nlen + ndist) {
        fail(ST_MALFORMED, "invalid bit length repeat");
        return;
      }
      while (rep--) lengths[i++] = len;
    }
  }
  if (lengths[256] == 0) {
    fail(ST_MALFORMED, "invalid code -- missing end-of-block");
    return;
  }
  err = construct(&lencode, lengths, nlen, &maxlen);
  if (!usable(err, maxlen)) {
    fail(ST_MALFORMED, "invalid literal/lengths set");
    return;
  }
  err = construct(&distcode, lengths + nlen, ndist, &maxlen);
  if (!usable(err, maxlen)) {
    fail(ST_MALFORMED, "invalid distances set");
    return;
  }
  codes();
}

static void inflate(void) {
  u32 last;
  do {
    last = bits(1);
    u32 type = bits(2);
    if (status) return;
    if (type == 0) stored();
    else if (type == 1) fixed();
    else if (type == 2) dynamic();
    else fail(ST_MALFORMED, "invalid block type");
    if (status) return;
  } while (!last);
  align_zero();
  if (!status && inpos != inlen) fail(ST_MALFORMED, "bytes after the final block");
}

/* ------------------------------------------------------------- JSON check */

#ifndef RAW_TEST

static const u8 *js;
static u32 jlen, jp;

static void ws(void) {
  while (jp < jlen && (js[jp] == ' ' || js[jp] == '\t' || js[jp] == '\n' || js[jp] == '\r')) jp++;
}

static int hexval(u8 c) {
  if (c >= '0' && c <= '9') return c - '0';
  if (c >= 'a' && c <= 'f') return c - 'a' + 10;
  if (c >= 'A' && c <= 'F') return c - 'A' + 10;
  return -1;
}

/* Scan a string starting at the opening quote. On success jp is past the
 * closing quote and *s,*n give the raw contents (escapes not decoded). */
static int jstring(u32 *s, u32 *n) {
  jp++; /* opening quote */
  *s = jp;
  for (;;) {
    if (jp >= jlen) return 0;
    u8 c = js[jp];
    if (c == '"') break;
    if (c < 0x20) return 0;
    if (c == '\\') {
      if (++jp >= jlen) return 0;
      c = js[jp];
      if (c == 'u') {
        if (jp + 4 >= jlen) return 0;
        for (u32 k = 1; k <= 4; k++)
          if (hexval(js[jp + k]) < 0) return 0;
        jp += 5;
      } else if (c == '"' || c == '\\' || c == '/' || c == 'b' || c == 'f' || c == 'n' || c == 'r' || c == 't') {
        jp++;
      } else {
        return 0;
      }
    } else if (c < 0x80) {
      jp++;
    } else { /* UTF-8: reject overlong forms, surrogates, > U+10FFFF */
      u32 need, cp;
      if (c >= 0xc2 && c <= 0xdf) need = 1, cp = c & 0x1fu;
      else if (c >= 0xe0 && c <= 0xef) need = 2, cp = c & 0x0fu;
      else if (c >= 0xf0 && c <= 0xf4) need = 3, cp = c & 0x07u;
      else return 0;
      if (jp + need >= jlen) return 0;
      for (u32 k = 1; k <= need; k++) {
        u8 d = js[jp + k];
        if ((d & 0xc0u) != 0x80u) return 0;
        cp = (cp << 6) | (d & 0x3fu);
      }
      if (need == 2 && (cp < 0x800u || (cp >= 0xd800u && cp <= 0xdfffu))) return 0;
      if (need == 3 && (cp < 0x10000u || cp > 0x10ffffu)) return 0;
      jp += need + 1;
    }
  }
  *n = jp - *s;
  jp++; /* closing quote */
  return 1;
}

/* Does the raw JSON string contents equal the ASCII text t once escapes are
 * decoded? (So "resourceType" counts as "resourceType", as it does for
 * JSON.parse.) Only called on contents that jstring() accepted. */
static int jstr_eq(u32 s, u32 n, const char *t) {
  u32 e = s + n, k = 0;
  while (s < e) {
    u32 c = js[s];
    if (c == '\\') {
      u8 x = js[s + 1];
      if (x == 'u') {
        c = 0;
        for (u32 q = 2; q <= 5; q++) c = (c << 4) | (u32)hexval(js[s + q]);
        s += 6;
      } else {
        c = x == 'b' ? 8u : x == 'f' ? 12u : x == 'n' ? 10u : x == 'r' ? 13u : x == 't' ? 9u : x;
        s += 2;
      }
    } else {
      s++;
    }
    if (t[k] == 0 || (u32)(u8)t[k] != c) return 0;
    k++;
  }
  return t[k] == 0;
}

static int jnumber(void) {
  if (jp < jlen && js[jp] == '-') jp++;
  if (jp >= jlen) return 0;
  if (js[jp] == '0') jp++;
  else if (js[jp] >= '1' && js[jp] <= '9')
    while (jp < jlen && js[jp] >= '0' && js[jp] <= '9') jp++;
  else return 0;
  if (jp < jlen && js[jp] == '.') {
    jp++;
    if (jp >= jlen || js[jp] < '0' || js[jp] > '9') return 0;
    while (jp < jlen && js[jp] >= '0' && js[jp] <= '9') jp++;
  }
  if (jp < jlen && (js[jp] == 'e' || js[jp] == 'E')) {
    jp++;
    if (jp < jlen && (js[jp] == '+' || js[jp] == '-')) jp++;
    if (jp >= jlen || js[jp] < '0' || js[jp] > '9') return 0;
    while (jp < jlen && js[jp] >= '0' && js[jp] <= '9') jp++;
  }
  return 1;
}

static int jword(const char *w) {
  u32 n = slen(w);
  if (jlen - jp < n) return 0;
  for (u32 k = 0; k < n; k++)
    if (js[jp + k] != (u8)w[k]) return 0;
  jp += n;
  return 1;
}

/* Iterative validator. stack[d] is '{' or '['. At depth 1 (the top-level
 * object) it tracks the last value of "resourceType" and "entry", matching
 * JSON.parse's last-duplicate-wins rule. */
static u8 stack[MAX_DEPTH];

static void check_bundle(const u8 *p, u32 n) {
  js = p;
  jlen = n;
  jp = 0;
  i32 depth = 0;
  int is_bundle = 0, has_entry = 0;
  int key_rt = 0, key_entry = 0; /* the top-level key just read */
  ws();
  if (jp >= jlen || js[jp] != '{') {
    fail(ST_MALFORMED, "output is not a JSON object");
    return;
  }
  /* states: expecting a value (after ':' or ',' in array or at start),
   * or expecting a key / closing brace. */
  for (;;) {
    /* --- parse a value at jp --- */
    ws();
    if (jp >= jlen) goto bad;
    u8 c = js[jp];
    int top = depth == 1 && stack[0] == '{';
    if (c == '{' || c == '[') {
      if (top && key_rt) is_bundle = 0;
      if (top && key_entry) has_entry = c == '[';
      if (depth >= MAX_DEPTH) {
        fail(ST_LIMIT, "JSON nested too deeply");
        return;
      }
      stack[depth++] = c;
      jp++;
      ws();
      if (jp < jlen && js[jp] == (c == '{' ? '}' : ']')) {
        jp++;
        depth--;
        goto after_value;
      }
      if (c == '[') continue; /* first element */
      goto key;
    } else if (c == '"') {
      u32 s, n;
      if (!jstring(&s, &n)) goto bad;
      if (top && key_rt) is_bundle = jstr_eq(s, n, "Bundle");
      if (top && key_entry) has_entry = 0;
    } else if (c == '-' || (c >= '0' && c <= '9')) {
      if (!jnumber()) goto bad;
      if (top && key_rt) is_bundle = 0;
      if (top && key_entry) has_entry = 0;
    } else if (jword("true") || jword("false") || jword("null")) {
      if (top && key_rt) is_bundle = 0;
      if (top && key_entry) has_entry = 0;
    } else {
      goto bad;
    }
  after_value:
    /* --- after a value: ',' or a closer, possibly several --- */
    for (;;) {
      if (depth == 0) {
        ws();
        if (jp != jlen) goto bad;
        if (!is_bundle) fail(ST_MALFORMED, "JSON is not a FHIR Bundle (resourceType)");
        else if (!has_entry) fail(ST_MALFORMED, "Bundle has no entry array");
        return;
      }
      ws();
      if (jp >= jlen) goto bad;
      u8 open = stack[depth - 1];
      if (js[jp] == ',') {
        jp++;
        if (open == '[') break; /* next element */
        goto key;
      }
      if (js[jp] == (open == '{' ? '}' : ']')) {
        jp++;
        depth--;
        continue;
      }
      goto bad;
    }
    continue;
  key:
    ws();
    if (jp >= jlen || js[jp] != '"') goto bad;
    {
      u32 s, n;
      if (!jstring(&s, &n)) goto bad;
      int top_key = depth == 1;
      key_rt = top_key && jstr_eq(s, n, "resourceType");
      key_entry = top_key && jstr_eq(s, n, "entry");
    }
    ws();
    if (jp >= jlen || js[jp] != ':') goto bad;
    jp++;
  }
bad:
  fail(ST_MALFORMED, "output is not well-formed JSON");
}

#endif /* RAW_TEST */

/* -------------------------------------------------------------------- ABI */

__attribute__((export_name("shc_alloc"))) i32 shc_alloc(i32 len) {
  if (len < 0 || (u32)len > MAX_INPUT) return 0;
  return (i32)(u32)input;
}

static u32 finish(void) {
  if (status == ST_OK) {
    result[1] = (u32)(win + DICT_LEN);
    result[2] = wpos - DICT_LEN;
  } else {
    result[1] = (u32)msg;
    result[2] = slen(msg);
  }
  result[0] = (u32)status;
  return (u32)result;
}

__attribute__((export_name("shc_decode"))) i32 shc_decode(i32 ptr, i32 len) {
  status = ST_OK;
  msg = 0;
  win = (u8 *)((((u32)&__heap_base) + 15u) & ~15u);
  wcap = 0;
  wpos = 0;
  bitbuf = bitcnt = 0;

  u32 have = (u32)__builtin_wasm_memory_size(0) * PAGE;
  if (len < 0 || (u32)len > MAX_INPUT || (u32)ptr > have || (u32)len > have - (u32)ptr) {
    fail(ST_MALFORMED, "input out of range");
    return (i32)finish();
  }
  /* Work on a private copy (the host may have written anywhere). */
  const u8 *src = (const u8 *)(u32)ptr;
  if (src != input) {
    if (src > input) /* overlap-safe in both directions */
      for (u32 k = 0; k < (u32)len; k++) input[k] = src[k];
    else
      for (u32 k = (u32)len; k-- > 0;) input[k] = src[k];
  }
#ifdef RAW_TEST
  in = input;
  inlen = (u32)len;
#else
  if (len == 0) {
    fail(ST_MALFORMED, "empty input");
    return (i32)finish();
  }
  if (input[0] != 0x01) {
    fail(ST_UNSUPPORTED, "unknown format version (expected 0x01)");
    return (i32)finish();
  }
  in = input + 1;
  inlen = (u32)len - 1u;
#endif
  inpos = 0;
  if (!reserve(DICT_LEN + PAGE)) {
    fail(ST_LIMIT, "out of memory");
    return (i32)finish();
  }
#if DICT_LEN > 0
  for (u32 k = 0; k < DICT_LEN; k++) win[k] = DICT[k];
  wpos = DICT_LEN;
#endif
  inflate();
#ifndef RAW_TEST
  if (status == ST_OK) check_bundle(win + DICT_LEN, wpos - DICT_LEN);
#endif
  return (i32)finish();
}
