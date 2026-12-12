# Which records benefit from text prediction?

The first isolated change on the next branch is the [text coder](../../crates/shc2-merkle/src/text_ppm.rs). These measurements use the original Pack store and the text-only revision `63e5ec9`. Subsequent combined builds have separate measurements. Rebuild this revision and run the [paired harness](../../measurements/next/README.md) on samples, independent and mixed. Native and WASM encode and decode agree on the following unsigned totals.

| Cases | Previous bytes | New bytes | Smaller | Same | Larger |
|---|---:|---:|---:|---:|---:|
| 69 originals | 62,626 | 61,846 | 64 | 3 | 2 |
| 42 external | 116,310 | 98,146 | 42 | 0 | 0 |
| 10 mixed | 25,484 | 24,509 | 10 | 0 | 0 |

Both increases are one byte, on the minimal growth chart and the text-tags log. The seven external IPS cases go from 37,361 to 31,871 B. Despite this reduction, only two of those seven full documents fit V40-L with 40 bytes reserved. The complete-card result matters more than the isolated text ratio.

## What was worth keeping

A per-card ring predicts the continuation of an earlier substring after twenty identical symbols. Both sides already know the position, so the stream carries only a context-dependent success bit. On failure the PPM model excludes that symbol. The other important change is learning how often each kind of context escapes, sharing observations among contexts with similar strength. No markup or specialty interpretation is required. The ring and escape counters are cleared between cards.

Exploratory native replay used only the literal slots extracted during pass one, in slot order, with the same public and pass-one warmup. Each replay began with a fresh range encoder. Numbers below omit the final four bytes per stream, raw CBOR and the cost of the preceding structure. They are useful for selecting experiments. They do not predict exact framed sizes.

| Isolated text experiment | Originals B | External B | Mixed B |
|---|---:|---:|---:|
| Previous PPM | 10,387 | 103,474 | 10,760 |
| Six-symbol match, previous escape rule | 10,361 | 93,386 | 10,838 |
| Adaptive escapes alone | 9,781 | 91,822 | 9,899 |
| Both, 20-symbol match, 65,536 slots | 9,781 | 86,584 | 9,955 |
| Also skip training on long copied runs | 9,782 | 86,044 | 9,951 |
| Also condition escape on digit, letter or other | 9,686 | 85,346 | 9,808 |

As a screen for replacement, a single Brotli-11 stream per record over NUL-joined literal bytes cost about 13.3 KB on originals and 86.7 KB on external inputs even before budgeting a complete reversible slot format. Its cost on small cards ruled it out. A separate markup grammar would add format and parsing work and would mainly affect long narratives. We stopped that line of work in favor of the general predictor. Seeding substring history with pass-one display strings hurt the compact cases in the eight-symbol trial (9,854 versus 9,814 B). The existing PPM warmup still uses those strings. Increasing context storage from 131,072 to 262,144 slots saved only six external bytes in that trial.

## How much information should a printed summary carry?

Run `bun tools/cards/ips-study.ts [asset-root]` with the public example packages in the [method](bench-method.md). The study never releases a changed record. It measures simple generated narratives only. Additional narratives, narrative objects containing other fields, and sections with no entry, empty reason or subsection are retained. The output includes omission counts and QR versions. This is a diagnostic comparison with a hypothetical smaller mapping.

| Public document | Complete | Omit generated resource text | Also omit generated section text where structured content remains |
|---|---:|---:|---:|
| IPS 01 | 4,429 | 1,718 | 1,452 |
| IPS with immunization | 5,116 | 2,578 | 2,224 |
| All sections | 8,854 | 4,457 | 4,418 |
| Minimal | 2,632 | 999 | 846 |
| No information | 2,344 | 862 | 670 |
| Swiss 1 | 3,021 | 1,027 | 937 |
| Swiss 2 | 5,475 | 2,074 | 1,967 |

With 40 B reserved the cutoffs are 1,179 B at V25-L and 2,839 B at V40-L. The middle column would move three records into V25 and six into V40. The last step gains no further fits at either size. The all-sections document remains well over budget.

A compact mapping should start with the facts needed on the printed card and preserve the complete document separately. The pinned `hl7.fhir.uv.ips#2.0.1` Composition differential sets `Composition.section.text` minimum to one. The rightmost experiment violates that constraint. No column establishes full clinical conformance or permission to omit content. Check the selected profile and reference targets again before any real issuance. Never strip existing clinical text as a codec operation.
