# Follow a blood pressure card through an offline scan

A reader has agreed to support home blood pressure reports. Before seeing a patient, the reader installs a decoder, Base and blood pressure compression data from a pinned catalog. At the visit a single QR carries the readings, their context and a signature. The reader can unpack these without contacting the issuer.

Run this exercise after the [local build](../../README.md#quick-start), with `zbarimg` installed. It uses fictional records and creates a fresh demonstration key. Keep the directory local. The viewer address in the QR is for measuring a realistic symbol. The script never visits it.

```sh
mkdir -p .scratch/tmp
export TMPDIR="$PWD/.scratch/tmp"
out=$(mktemp -d)/journey
bun tools/review/journey.ts "$out"
ls "$out"
cat "$out/bp-smbp.report.json"
```

## Who does what?

1. **The society defines what the reader can expect.** Inspect the [BP shape](../../cards/bp-smbp.json). Its core requirements apply to both modes. Its closure describes a smaller set of allowed choices. The author reviews both [generated profiles](../../tools/cards/publication.ts). This presumes valid underlying FHIR. Passing the card checks alone cannot establish that.
2. **The publisher prepares shared knowledge.** The [catalog](../../src/pack-catalog.ts) points at the pinned decoder, Base and named Packs. A Pack predicts common values and provides reusable tables. Publishing new clinical requirements and improving a prediction are separate changes. An issuer can use the recommendation without knowing how to train or compile anything.
3. **The reader installs BP support.** Inspect `bp-smbp/selection.json`, `release.json`, `decoder.wasm` and `objects/` under the output. The reader checks the release against its expected digest and verifies the decoder and object contents. Seventeen shared objects occupy 7,569,282 bytes plus 884,478 bytes for the decoder. Another installed type can reuse identical objects.
4. **The issuer prepares the record.** Start with [seven days of readings](../../codecs/bp-smbp/examples/minimal-7d.json). The [selection check](../../tools/cards/selection.ts) accepts all 21 entries in strict mode. No sorting or thinning is requested. The issuer sends the original envelope to the [encoder](../../src/merkle-local.ts). Compare `bp-smbp.json` with `bp-smbp.decoded.json` using a number-token-aware comparison, as the script does.
5. **The issuer signs and prints.** Inspect `bp-smbp.bin` for unsigned bytes, `bp-smbp.signed` for the signed envelope, and `bp-smbp.svg` for the QR. The [signature](../../src/auth.ts) uses ES384 and a reference to an issuer key. The [transport](../../src/transport.ts) turns groups of seven bytes into 17 digits and encodes them in QR numeric mode. A raster of the actual matrix goes through ZBar. Its output is in `bp-smbp.txt`.
6. **The reader checks the scan.** A fresh process with fetch disabled parses the scanned text, checks the card checksum, verifies the signature against the expected issuer and key, then decodes with installed objects. It reassesses the clinical shape locally. The test also checks a damaged checksum and a mismatched issuer. A checksum detects accidental corruption. The signature binds the bytes to a key. Trusting the issuer requires a separate decision.

The [script](../../tools/review/journey.ts) provisions `issuer.json` directly for this exercise. Production readers need an independent trust path for issuer keys and catalog pins. Keys and signatures vary across runs. No private key is written. The reader can ignore encoding heuristics and the publisher's research corpus. The issuer can ignore the reader's object storage layout.

## Where the bytes go

| Measured at the start of review | BP | IPS |
|---|---:|---:|
| Bundle entries | 21 | 28 |
| Compression header including Pack digest | 36 | 36 |
| Structure and values, attributed bytes | 205 | 319 |
| Literal text, attributed bytes | 172 | 165 |
| Compressed payload | 413 | 520 |
| Unsigned card | 416 | 523 |
| Signed card | 546 | 653 |
| Viewer QR version at level L | 17 | 18 |

The encoder attributes costs within one range-coded stream. These counts cannot be used as offsets to extract separate text and value blocks. Signing adds 130 bytes here. The [capacity study](../proposal/results.md) uses a different authentication budget.

## What changes with an open patient summary?

The second input starts from the [transfer document](../../codecs/ips-full/examples/ed-trauma-transfer.json). The exercise adds a local Patient extension with decimal token `1.2500`. The strict shape excludes that extension. The open check still requires the patient, Composition, sections and organization. Exact recovery includes the extension, the decimal spelling, narratives and original array order. The BP-only reader rejects this otherwise verifiable card because it lacks the IPS Pack. Installing IPS support in advance solves that problem.

The Pack digest tells the decoder which data to load. It cannot tell a clinician that a document meets a particular profile. The script knows which shape to check because we chose the two exercises in advance. The [viewer](../recognition.md) finds candidates from content and checks supported declarations against the selected Bundle. Neither the selected mode nor a separate attestation to a profile version is added to the signed bytes by this example.
