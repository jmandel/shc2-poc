/*
 * Menstrual-history compact codec, format version 1 -- decoder.
 *
 * Freestanding C for wasm32: no libc, no imports. Exports:
 *   memory, shc_alloc(len) -> ptr, shc_decode(ptr, len) -> ptr to {i32 status, u32 out_ptr, u32 out_len}
 *
 * See FORMAT.md for the bitstream and the FHIR mapping. Every structural
 * rule in FORMAT.md that makes the encoding canonical is enforced here;
 * any violation returns a non-zero status with a short message.
 */

typedef unsigned int u32;
typedef int i32;
typedef unsigned char u8;

#define MAX_DAYS 512
#define MAX_INPUT 4096u            /* ABI v0.1: host never passes more        */
#define MAX_OUT (4u * 1024 * 1024)  /* ABI v0.1 output limit                  */
#define MAX_MEM (8u * 1024 * 1024)  /* hard cap on linear memory growth        */
#define NSYM 8

extern u8 __heap_base;

/* ------------------------------------------------------------------ memory */

static u32 heap_top;

static int ensure_mem(u32 end) {
  if (end > MAX_MEM) return 0;
  u32 have = (u32)__builtin_wasm_memory_size(0) * 65536u;
  if (end > have) {
    u32 pages = (end - have + 65535u) / 65536u;
    if (__builtin_wasm_memory_grow(0, pages) == (unsigned long)-1) return 0;
  }
  return 1;
}

__attribute__((export_name("shc_alloc"))) i32 shc_alloc(i32 len) {
  if (heap_top == 0) heap_top = ((u32)&__heap_base + 15u) & ~15u;
  if (len < 0 || (u32)len > MAX_INPUT) return 0;
  u32 p = (heap_top + 7u) & ~7u;
  if (!ensure_mem(p + (u32)len)) return 0;
  heap_top = p + (u32)len;
  return (i32)p;
}

/* ------------------------------------------------------------- bit reader */

static const u8 *in_buf;
static u32 in_len;
static u32 bitpos;
/* ABI v0.1 status codes */
#define ST_OK 0
#define ST_MALFORMED 1
#define ST_UNSUPPORTED 2
#define ST_LIMIT 3

static const char *err; /* first error wins */
static i32 err_status;

static void fail_code(i32 code, const char *m) {
  if (!err) {
    err = m;
    err_status = code;
  }
}

static void fail(const char *m) { fail_code(ST_MALFORMED, m); }

static u32 rbit(void) {
  if (err) return 0;
  if (bitpos >= in_len * 8u) {
    fail("truncated input");
    return 0;
  }
  u32 b = (in_buf[bitpos >> 3] >> (7u - (bitpos & 7u))) & 1u;
  bitpos++;
  return b;
}

static u32 rbits(int n) {
  u32 v = 0;
  while (n-- > 0) v = (v << 1) | rbit();
  return v;
}

/* Exp-Golomb order 0; at most 16 leading zeros (values 0..131070). */
static u32 rue(void) {
  int z = 0;
  while (!err && rbit() == 0) {
    if (err) return 0;
    if (++z > 16) {
      fail("exp-golomb code too long");
      return 0;
    }
  }
  if (err) return 0;
  return ((1u << z) - 1u) + rbits(z);
}

/* signed Exp-Golomb: 0,1,2,3,4,... -> 0,+1,-1,+2,-2,... */
static i32 rse(void) {
  u32 k = rue();
  return (k & 1u) ? (i32)((k + 1u) / 2u) : -(i32)(k / 2u);
}

/* ---------------------------------------------------------------- state */

static i32 N;
static u8 tracked[MAX_DAYS];
static u8 flow[MAX_DAYS]; /* 0 none, 1 spotting, 2 light, 3 medium, 4 heavy */
static u8 sym[NSYM][MAX_DAYS]; /* 0 absent, 1 mild, 2 moderate, 3 severe */
static u8 tmp[MAX_DAYS];
static i32 pstart[MAX_DAYS / 2 + 1]; /* period run start days (anchors) */
static i32 pcount;

/* Cycle-anchored prediction for the run after one starting at day p:
 * nearest period start S[i] to p (ties: earlier), offset o = p - S[i];
 * prediction S[i+1] + o. Returns 0 if there is no S[i+1]. */
static int anchored(i32 p, i32 *pred) {
  if (pcount == 0) return 0;
  i32 best = 0;
  for (i32 i = 1; i < pcount; i++) {
    i32 db = p - pstart[best], di = p - pstart[i];
    if (db < 0) db = -db;
    if (di < 0) di = -di;
    if (di < db) best = i;
  }
  if (best + 1 >= pcount) return 0;
  *pred = pstart[best + 1] + (p - pstart[best]);
  return 1;
}

/* Read one run list into tmp[] (1..3 per covered day, 0 elsewhere).
 * use_anchor: lists after the period list predict run starts from the cycle. */
static void read_runs(int payload, int use_anchor) {
  for (i32 i = 0; i < MAX_DAYS; i++) tmp[i] = 0;
  u32 count = rue();
  if (err) return;
  if (count > (u32)(N + 1) / 2u) {
    fail("too many runs");
    return;
  }
  i32 ps = 0, pps = 0, pl = 0, pe = 0;
  for (u32 k = 0; k < count && !err; k++) {
    i32 start, len, pred;
    if (k == 0) {
      start = (i32)rue();
      len = (i32)rue() + 1;
    } else {
      if (use_anchor && anchored(ps, &pred)) start = pred + rse();
      else if (k == 1) start = pe + 2 + (i32)rue();
      else start = 2 * ps - pps + rse();
      len = pl + rse();
    }
    if (err) return;
    if (start < 0 || (k > 0 && start < pe + 2)) {
      fail("run overlaps or touches previous run");
      return;
    }
    if (len < 1) {
      fail("run length < 1");
      return;
    }
    if (start > N || len > N - start) {
      fail("run beyond end of range");
      return;
    }
    for (i32 j = 0; j < len; j++) {
      u8 v = 1;
      if (payload) {
        u8 pred;
        if (k == 0) pred = (j == 0) ? 2 : tmp[start + j - 1];
        else pred = tmp[ps + (j < pl ? j : pl - 1)];
        if (rbit()) {
          u32 b = rbit();
          /* the two values of {1,2,3} other than pred, ascending */
          u8 lo = (pred == 1) ? 2 : 1;
          u8 hi = (pred == 3) ? 2 : 3;
          v = b ? hi : lo;
        } else {
          v = pred;
        }
      }
      tmp[start + j] = v;
    }
    pps = ps;
    ps = start;
    pl = len;
    pe = start + len - 1;
  }
}

/* ---------------------------------------------------------------- output */

static u32 out_start, out_pos;

static void put(const char *s) {
  if (err) return;
  u32 n = 0;
  while (s[n]) n++;
  if (out_pos + n - out_start > MAX_OUT || !ensure_mem(out_pos + n)) {
    fail_code(ST_LIMIT, "output limit exceeded");
    return;
  }
  u8 *o = (u8 *)out_pos;
  for (u32 i = 0; i < n; i++) o[i] = (u8)s[i];
  out_pos += n;
}

static void put_uint(u32 v) {
  char b[12];
  int i = 11;
  b[i] = 0;
  do {
    b[--i] = (char)('0' + v % 10u);
    v /= 10u;
  } while (v);
  put(b + i);
}

/* day index (days since 2000-01-01) -> "YYYY-MM-DD" with quotes */
static void put_date(i32 day) {
  i32 z = day + 10957 + 719468; /* days since 0000-03-01 */
  i32 era = z / 146097;
  u32 doe = (u32)(z - era * 146097);
  u32 yoe = (doe - doe / 1460u + doe / 36524u - doe / 146096u) / 365u;
  i32 y = (i32)yoe + era * 400;
  u32 doy = doe - (365u * yoe + yoe / 4u - yoe / 100u);
  u32 mp = (5u * doy + 2u) / 153u;
  u32 d = doy - (153u * mp + 2u) / 5u + 1u;
  u32 m = mp < 10u ? mp + 3u : mp - 9u;
  if (m <= 2u) y++;
  char b[13];
  b[0] = '"';
  b[1] = (char)('0' + (y / 1000) % 10);
  b[2] = (char)('0' + (y / 100) % 10);
  b[3] = (char)('0' + (y / 10) % 10);
  b[4] = (char)('0' + y % 10);
  b[5] = '-';
  b[6] = (char)('0' + m / 10u);
  b[7] = (char)('0' + m % 10u);
  b[8] = '-';
  b[9] = (char)('0' + d / 10u);
  b[10] = (char)('0' + d % 10u);
  b[11] = '"';
  b[12] = 0;
  put(b);
}

static const char SCT[] = "http://snomed.info/sct";
static const char LOINC[] = "http://loinc.org";
static const char FLOW_CS[] = "https://example.org/fhir/CodeSystem/menstrual-flow";
static const char TRACK_CS[] = "https://example.org/fhir/CodeSystem/menstrual-tracking";

static const char *const FLOW_CODE[5] = {0, "spotting", "light", "medium", "heavy"};
static const char *const SYM_CODE[NSYM] = {
    "431416001", /* Menstrual cramp */
    "25064002",  /* Headache */
    "116289008", /* Abdominal bloating */
    "53430007",  /* Pain of breast */
    "84229001",  /* Fatigue */
    "18963009",  /* Mood swings */
    "279039007", /* Low back pain */
    "11381005",  /* Acne */
};
static const char *const SEV_CODE[4] = {0, "255604002", "6736007", "24484000"};

static u32 entry_no;

static void obs_begin(const char *system, const char *code) {
  put(",{\"fullUrl\":\"resource:");
  put_uint(++entry_no);
  put("\",\"resource\":{\"resourceType\":\"Observation\",\"status\":\"final\",\"code\":{\"coding\":[{\"system\":\"");
  put(system);
  put("\",\"code\":\"");
  put(code);
  put("\"}]},\"subject\":{\"reference\":\"resource:0\"},");
}

static void put_cc(const char *system, const char *code) {
  put("\"valueCodeableConcept\":{\"coding\":[{\"system\":\"");
  put(system);
  put("\",\"code\":\"");
  put(code);
  put("\"}]}");
}

static void put_period(i32 s, i32 e) {
  put("\"effectivePeriod\":{\"start\":");
  put_date(s);
  put(",\"end\":");
  put_date(e);
  put("}");
}

static i32 start_day;

static void emit(void) {
  entry_no = 0;
  put("{\"resourceType\":\"Bundle\",\"type\":\"collection\",\"entry\":[{\"fullUrl\":\"resource:0\",\"resource\":{\"resourceType\":\"Patient\"}}");

  /* 1. the covered range: Menstrual history - reported */
  obs_begin(LOINC, "49033-4");
  put_period(start_day, start_day + N - 1);
  put("}}");

  /* 2. untracked intervals inside the range */
  for (i32 d = 0; d < N;) {
    if (tracked[d]) { d++; continue; }
    i32 e = d;
    while (e + 1 < N && !tracked[e + 1]) e++;
    obs_begin(TRACK_CS, "untracked-interval");
    put_period(start_day + d, start_day + e);
    put("}}");
    d = e + 1;
  }

  /* 3. periods with known start and end: duration of menstrual flow */
  i32 last_s = -1;
  for (i32 d = 0; d < N;) {
    if (flow[d] < 2) { d++; continue; }
    i32 e = d;
    while (e + 1 < N && flow[e + 1] >= 2) e++;
    if (d > 0 && tracked[d - 1] && e + 1 < N && tracked[e + 1]) {
      obs_begin(SCT, "161720007");
      put_period(start_day + d, start_day + e);
      put(",\"valueQuantity\":{\"value\":");
      put_uint((u32)(e - d + 1));
      put(",\"system\":\"http://unitsofmeasure.org\",\"code\":\"d\"}}}");
    }
    last_s = d;
    d = e + 1;
  }

  /* 4. last menstrual period, if its start is known and tracking is unbroken since */
  if (last_s > 0 && tracked[last_s - 1]) {
    int unbroken = 1;
    for (i32 d = last_s; d < N; d++)
      if (!tracked[d]) unbroken = 0;
    if (unbroken) {
      obs_begin(LOINC, "8665-2");
      put("\"effectiveDateTime\":");
      put_date(start_day + N - 1);
      put(",\"valueDateTime\":");
      put_date(start_day + last_s);
      put("}}");
    }
  }

  /* 5. daily observations */
  for (i32 d = 0; d < N; d++) {
    if (flow[d]) {
      obs_begin(SCT, "364308001");
      put("\"effectiveDateTime\":");
      put_date(start_day + d);
      put(",");
      put_cc(FLOW_CS, FLOW_CODE[flow[d]]);
      put("}}");
    }
    for (int s = 0; s < NSYM; s++) {
      if (!sym[s][d]) continue;
      obs_begin(SCT, SYM_CODE[s]);
      put("\"effectiveDateTime\":");
      put_date(start_day + d);
      put(",");
      put_cc(SCT, SEV_CODE[sym[s][d]]);
      put("}}");
    }
  }
  put("]}");
}

/* ---------------------------------------------------------------- decode */

static u32 result[3];

static i32 finish_error(void) {
  u32 n = 0;
  while (err[n]) n++;
  result[0] = (u32)err_status;
  result[1] = (u32)err;
  result[2] = n;
  return (i32)result;
}

__attribute__((export_name("shc_decode"))) i32 shc_decode(i32 ptr, i32 len) {
  err = 0;
  err_status = 0;
  if (heap_top == 0) heap_top = ((u32)&__heap_base + 15u) & ~15u;
  if (len < 0 || ptr < 0 ||
      (u32)ptr + (u32)len > (u32)__builtin_wasm_memory_size(0) * 65536u) {
    fail("bad input buffer");
    return finish_error();
  }
  if ((u32)len > MAX_INPUT) {
    fail_code(ST_LIMIT, "input longer than 4096 bytes");
    return finish_error();
  }
  in_buf = (const u8 *)ptr;
  in_len = (u32)len;
  if (in_len < 1) {
    fail("empty input");
    return finish_error();
  }
  if (in_buf[0] != 1) {
    fail_code(ST_UNSUPPORTED, "unsupported format version");
    return finish_error();
  }
  bitpos = 8;

  start_day = (i32)rbits(16);
  N = (i32)rbits(9) + 1;
  if (err) return finish_error();

  for (i32 d = 0; d < MAX_DAYS; d++) {
    tracked[d] = d < N;
    flow[d] = 0;
    for (int s = 0; s < NSYM; s++) sym[s][d] = 0;
  }

  /* list 0: untracked spans */
  pcount = 0;
  read_runs(0, 0);
  for (i32 d = 0; d < N && !err; d++)
    if (tmp[d]) tracked[d] = 0;

  /* list 1: periods (light/medium/heavy) */
  read_runs(1, 0);
  for (i32 d = 0; d < N && !err; d++) {
    if (!tmp[d]) continue;
    if (!tracked[d]) fail("bleeding on untracked day");
    flow[d] = (u8)(tmp[d] + 1);
    if (d == 0 || !tmp[d - 1]) pstart[pcount++] = d;
  }

  /* list 2: spotting */
  read_runs(0, 1);
  for (i32 d = 0; d < N && !err; d++) {
    if (!tmp[d]) continue;
    if (!tracked[d]) fail("spotting on untracked day");
    if (flow[d]) fail("spotting on a period day");
    flow[d] = 1;
  }

  /* lists 3..10: symptoms */
  for (int s = 0; s < NSYM && !err; s++) {
    read_runs(1, 1);
    for (i32 d = 0; d < N && !err; d++) {
      if (!tmp[d]) continue;
      if (!tracked[d]) fail("symptom on untracked day");
      sym[s][d] = tmp[d];
    }
  }
  if (err) return finish_error();

  /* canonical termination: zero padding to the byte boundary, nothing after */
  if ((bitpos + 7u) / 8u != in_len) {
    fail("trailing bytes");
    return finish_error();
  }
  while (bitpos < in_len * 8u) {
    if (rbit()) {
      fail("non-zero padding");
      return finish_error();
    }
  }

  out_start = (heap_top + 7u) & ~7u;
  out_pos = out_start;
  emit();
  if (err) return finish_error();
  heap_top = out_pos;
  result[0] = 0;
  result[1] = out_start;
  result[2] = out_pos - out_start;
  return (i32)result;
}
