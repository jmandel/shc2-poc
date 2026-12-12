# A card type is the issuer’s choice

A blood pressure issuer selects **blood pressure**, checks the Bundle and encodes it once. A reader that installed blood pressure support from the same release can recover it offline. Neither party needs to search for the smallest encoding.

The division of responsibilities matters when the data changes. Suppose a new hospital adds an extension to every Observation and puts its local code first. The open shape can still recognize the panel by its standard coding. The encoder preserves both codes in their original order, plus the extension. The reader needs no update to recover those values. It may need additional clinical knowledge to interpret the extension safely.

| Question | Answered by | What changes it |
|---|---|---|
| Can the issuer call this a blood pressure card? | [One clinical definition](../../cards/bp-smbp.json) | The author revises the requirements or their strict closure |
| What common values can we predict? | [One default Pack](../../packs/bp-smbp.json) | New knowledge that reduces size on representative records |
| How does a reader recover every value? | [One FHIR codec](../../spec/fhir-codec/SPEC.md) | A change to the decoding algorithm |
| What works offline? | [The installed release](../../src/pack-catalog.ts) | Reader provisioning before scanning |

The card carries the codec reference and the compression information needed to decode. Its Pack is **not evidence of clinical conformance**. An issuer can check a clinical definition and use Base. A generic encoder could use the BP Pack on a completely different record. A reader requiring a particular clinical claim must validate it separately. No new clinical claim is inferred from a header or silently inserted into the Bundle.

## Author and publish

1. Write the few facts that make a card useful. Express them as Boolean R4 FHIRPath constraints over a valid Bundle. Choose a canonical URL and version. The author can edit the [shape](../../cards/README.md) directly or generate equivalent artifacts with other tooling.
2. Propose a strict closure from synthetic examples. Review fields, choices, coding systems, extension URLs and additional rules. Publish an open StructureDefinition containing the requirements and a strict StructureDefinition derived from it. Strictness here is relative to those rules. The generator does not infer arbitrary nested cardinalities, validate terminology or replace a FHIR validator.
3. Measure Base first. Use fixed values and patterns from public StructureDefinitions and terms from small complete ValueSet expansions to draft predictions. Review every suggestion. Add relationships that follow from the data model. Keep patient identifiers, example names, free text and test frequencies out of public artifacts.
4. Test required facts individually, reorder codings, add extensions and unrelated content, and run a held-out corpus. Report the full card size, reader installation cost, fit after framing and comparison with Base. Prefer matching the intended content narrowly. A dental chart is different from a referral letter that happens to mention teeth.
5. Publish the two profiles, representative records, tests, measurements and any named FHIR transformations. Publish a Pack only when it earns the additional dependency. The [standalone example](../../tools/cards/example/README.md) shows the complete exercise, including an example where Base wins.

Clinical definitions and compression data can evolve independently. Reissuing a profile need not invalidate any decoder. A Pack change produces a new digest even when the profile stays the same. Within the pilot, the registry continues to use codec id 2 while the wire format settles. Existing experimental cards have no compatibility guarantee.

## Issue

Start with the original Bundle. The issuer explicitly selects strict or open mode. Both require the core. An unsupported addition can fail strict mode. A missing core fact fails both. The issuer can separately choose generic FHIR. There is no automatic downgrade.

The lossless encoder preserves JSON number spellings, member values, unknown fields, extensions, array order and references. Whitespace, member order and equivalent string escapes are immaterial. Preserve input JSON text at the API boundary. Converting it through a JavaScript number can lose decimal precision before the codec sees it.

QR fit depends on the final transport, including authentication and the viewer prefix. Exceeding a QR target does not invalidate the record. An issuer may choose a larger symbol, a link, or explicit [thinning](../../src/card-issuer.ts). A named step works on a copy of the Bundle, returns a receipt and leaves the input available for comparison. Check the resulting shape and references again. The lab’s object-based recipes require strict inputs and refuse operations that would inadvertently normalize numbers. Institutions control their own approval and batch policies. A release does not grant permission to discard observations.

## Compress

The Pack compiler turns reviewed JSON and pinned public inputs into a flat manifest of immutable objects. A single manifest references a schema, ordered vocabulary segments, coding priors, tables, views and a text model. Sharing happens at the object level. A regional source can extend a previous source at build time. There is no runtime chain of parent catalogs.

The encoder and decoder traverse the same typed columns, coding presence separately from values. Use the ordinary FHIR representation when no specialized mechanism applies.

- **Vocabulary and text.** Resolve system and code together. Common terms and display transformations avoid repeating strings. Unknown codes and unusual displays have literal paths. The static text model comes from public material. The [text model](text-experiments.md) learns escape probabilities and reuses long matching substrings within a card. Adaptation resets before the next record.
- **Member predictions.** A present member can equal a known value, a role reference, a value elsewhere in the resource, a table lookup, or a value bound after entry order is known. Only an exact match gets a hit. An escape uses ordinary coding including any extra fields. Separate adaptive hit and choice symbols keep misses cheap. See [model order and costs](predictions.md).
- **Structure.** An indexed table can represent a fixed grid. Companion records can describe repeated relationships between resources. A section template can represent recurring document structure. The encoder checks reconstruction before omitting anything. Deviations are retained as patches or ordinary FHIR. When many slots have distinct edits, [residual columns](../../crates/shc2-merkle/src/columns.rs) share paths and encode varying leaves together. These operations change representation only.
- **Numbers and time.** Repeated quantities and calendar positions admit small differences from a predictor. Precision and lexical form must survive, including trailing zeroes. An exact shared clock and adaptive integer residuals help related channels. See the [measured recording limits](sequences.md).

There is one range-coded stream. The first pass handles structure and typed values. The second handles deferred text and raw values. These are stages of one encoding. The issuer performs no trials across Packs or alternative complete streams. The Explain view attributes bytes to stream sections and reports prediction outcomes. Ideal symbol costs overlap with stream bytes and must not be added to them.

## Install and scan

A reader pins a release through its own application distribution channel. The catalog binds a decoder digest, Base digest and named Pack digests. Install the union of dependencies for the chosen types and verify each object once by SHA-256. The CLI keeps a directory on disk. The browser lab’s offline installation lasts for the current tab.

Base is implicit in the pinned codec. The specialty header carries a full 32-byte manifest digest. The difference in headers is 31 bytes because Base carries a one-byte zero marker. There are no local aliases to negotiate. An offline reader encountering an uninstalled digest reports it as unavailable. Guessing another Pack could change the meaning of the data.

The [nine card types](../../cards) each have a default. Standard IPS alone never assumes EU support. Opting into European IPS installs both. The regional version is an explicit interoperability experiment. Its single sample saves two bytes, weak evidence for a separate default. Independently distributed catalogs are possible with a separately trusted release pin.

After transport and integrity checks, apply the reader’s authentication policy. Decode against the installed dependencies. Treat trust, shape validation and rendering as separate steps. Offline decoding cannot guarantee current revocation status or availability of a linked record.

## Evidence

The [implementation review](results.md) compares information retained at fixed QR budgets. The [order recipe](../../cards/order/README.md) is optional. Authorize it separately from all thinning.

The [comparison](../../measurements/proposal-bench/report.md) separates original examples, external data, mixed inputs, all-Pack ranking and removal experiments. The [QR report](../card-qr-results.md) measures explicit issuer selections. The [offline audit](../../measurements/pack-catalog.json) accounts for deduplication. See the [decision record](../decisions.md) for remaining release questions.

## What got simpler

Compared with codec-v2 at `08f6fa6`, the Rust library under `crates/shc2-merkle/src` excluding binaries went from about 23,600 to about 14,450 lines. The Pack compiler and asset modules went from about 10,200 to 1,100 lines. These figures reflect a smaller example catalog as well as the move to around 255 KB of declarative sources. The project retains the tested range coder, FHIR traversal and transport infrastructure. The new compiler and catalog replace the per-domain Rust builders.

Implementers handle two manifest forms instead of four. There is no alias table, truncated digest, second vocabulary preference tier or Markov prior. The [removal experiments](bench-method.md) explain those choices. The wire specification remains around 137 KB, about the same length as v2. Explicit field ordering, escape behavior and limits take space even after reducing the number of decisions. An independent decoder is the most useful remaining test of simplicity.


Compared directly with `835ef8f`, Rust library sources grew from 13,753 to 14,449 lines including inline tests. TypeScript and TSX in `src`, `web` and `codecs` combined fell from 120,358 to 120,109 lines, excluding filenames containing `.test.` and binaries. The new code includes measurement and conformance tools outside those directories. The [published evidence](../../measurements/next/README.md) is deliberately separate from the reader.
