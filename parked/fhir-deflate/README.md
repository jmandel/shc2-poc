# fhir-deflate

A generic codec (ABI v0.1): any FHIR R4 Bundle, carried as raw DEFLATE.

```
payload = 0x01 || DEFLATE(minified Bundle JSON)      ; RFC 1951 raw stream, no zlib/gzip wrapper
```

The module inflates the stream and returns the JSON. It is `codec.c` (freestanding C, no libc,
no imports), built with `./build.sh` (`clang --target=wasm32 -mcpu=mvp`: WebAssembly 1.0 only,
no extra features). `fhir-deflate-dict` is the same source compiled with a preset dictionary.

## Decoder rules

- Format byte `0x01`; any other first byte is UNSUPPORTED (2). Empty input is MALFORMED (1).
- Stored, fixed-Huffman and dynamic-Huffman blocks, as zlib accepts them: an over-subscribed code
  is rejected; an incomplete code is rejected unless it is a single code of length 1 (literal/length
  and distance codes only); an all-zero distance code is accepted until a distance is used;
  HLIT > 286, HDIST > 30, literal/length symbols 286–287 and distance symbols 30–31 are rejected;
  distances before the start of the window are rejected.
- Extra rules beyond RFC 1951 (zlib accepts these streams, this codec does not): the padding bits
  that end the final block's last byte, and those skipped before a stored block's LEN, must be zero;
  no bytes may follow the final block. A stored block's NLEN must be the complement of LEN (RFC rule).
- The output must be at most 4 MiB (LIMIT, 3, checked as bytes are produced, so a bomb stops at
  4 MiB) and must be one JSON value per RFC 8259 — valid UTF-8 in strings (no overlongs, surrogates
  or code points above U+10FFFF), no trailing content — that is an object whose `resourceType` is
  `"Bundle"` and whose `entry` is an array. Escaped key spellings count, and the last duplicate key
  wins, as with `JSON.parse`. Nesting deeper than 512 is LIMIT. Anything else is MALFORMED.
  Whitespace and key order are not constrained.
- Input over 4,096 bytes or outside linear memory is MALFORMED; `shc_alloc` returns 0 above 4,096.
  `shc_alloc` always returns the same static input buffer (the host makes one call per instance).
- Memory: output grows a page at a time; the declared maximum is 80 pages (5 MiB); the largest
  observed is 65 pages (4,259,840 bytes, at the 4 MiB cap).

## Canonical encoding: not provided

Decoding is a function: the same bytes always give the same status and output (no floating point,
no host input, all state reset per call). Encoding is not unique and this codec cannot make it so:
one Bundle has many valid DEFLATE streams (block boundaries, match choices, Huffman tables, stored
versus compressed blocks), and the codec accepts any JSON text of a Bundle (whitespace, key order,
number spellings and string escapes are free). The extra rules above only remove malleability
that changes nothing — appended bytes, flipped padding bits — not the encoder's choices.

What a registry entry should say: `canonical: false` — "decoding is deterministic; many payloads
decode to the same Bundle, and many Bundle texts denote the same Bundle". Anything that signs,
hashes, deduplicates or compares must bind to the carried payload bytes or to the decoded Bundle,
never to "the" encoding, and a verifier must not re-encode and compare. A canonical variant would
have to pin an exact encoder (e.g. `deflate.ts` with fixed parameters, applied to canonical JSON
such as RFC 8785) and have decoders re-encode their output and compare; that is not done here.

## Files

- `codec.c` — the decoder (inflate + JSON/Bundle check + ABI). `-DRAW_TEST` builds `inflate-raw.wasm`,
  a test-only variant with no format byte, no JSON check and 256 KiB input, used for differential
  tests against zlib.
- `deflate.ts` — a raw DEFLATE encoder that takes a preset dictionary (zlib level-9 style: hash
  chains, lazy matching, best of stored/fixed/dynamic per block). Within ±0.4% of zlib -9 on the
  corpus.
- `corpus.ts` — the SMART Health Cards example Bundles and the train/holdout split.
- `wasm.ts` — minimal host; `wasm-scan.ts` — static module checks (see its header for coverage);
  `testlib.ts` — shared test helpers (bit writer, fuzzer, bomb, python zlib oracle).
- `codec.test.ts` — `bun test`.
