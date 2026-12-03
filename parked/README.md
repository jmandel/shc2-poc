# Parked: verification for dense QR codes

The experiment is unsigned-only. These files are an earlier sketch of two ways a dense QR could be
verified, kept for when that question is taken up. They are not used by `demo.ts` and their imports
no longer resolve.

- `signed-container.ts` — a signed card as a second serialization of an ordinary Health Card JWS: the
  header is rebuilt in a fixed spelling with `zip` naming the codec by hash, and the raw signature is
  appended. Overhead was 122 bytes with ES256. The intended use is the small-signature post-quantum
  algorithm, once one is standardized; binding a new format to ES256 was judged not worth it.
- `anchor.ts` — no signature in the QR. The issuer publishes ML-DSA-signed lists of SHA-256 hashes of
  the cards it has issued, in buckets by hash prefix; the verifier looks the scanned card's hash up.
  Overhead was a 16-byte salt. Post-quantum today, at the cost of stateful issuance and a network
  fetch or synced copy. Close prior art: W3C Verifiable Credential Forgery Defense (August 2026 draft).

- `fhir-deflate/`, `fhir-deflate-dict/` — general-purpose codecs (C, WebAssembly): raw DEFLATE of any Bundle, and the same with a 2.7 KB built-in dictionary of FHIR boilerplate. Both work and are tested, with measurements in their READMEs. Parked because the registry is limited to constrained codecs; their relative paths to `src/` no longer resolve from here.

The two verification sketches ran end to end on 2026-12-03 before being parked (scan, verify, decode; altered and unlisted
cards rejected).
