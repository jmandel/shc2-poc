# What should one card carry?

This review measures the build before [paired local IDs](../../cards/README.md#give-entries-local-addresses). See the [current card sizes](../card-qr-results.md) for the updated examples.

A useful capacity claim names the facts, the carrier and the authentication budget. These are engineering targets for the lab. A clinical team would need to assess what history to share. They use the [viewer URL, numeric QR transport and level L](../../measurements/next/selected/report.md), with 40 B for a sample hash-list envelope. An unsigned card gains 40 B. The example ES384 issuer envelope costs 132 B, leaving 92 B less space than the table. Real issuer names, key references and viewer URLs vary.

Aim for V20 (769 B before the envelope) for a snapshot or a compact chart and V25 (1,179 B) for longer histories. Both targets are for comparison. Readability depends on the printed card and camera. Use larger symbols for the overflow experiment up to V40 (2,839 B). Always size the final bytes.

| Type and payload to keep | Why test this load | Target | Main B | Prior and review B | Space left B |
|---|---|---:|---:|---:|---:|
| BP · 185 Observations over 90 dates, device and goal | Follow a multi-month pattern with context | 25 | 1,053 | 976 | +203 |
| IPS · 39 entries, 10 sections in the compact polypharmacy example | Carry related facts from different sections together | 20 | 718 | 640 | +129 |
| Insurance · member, related person, payer, coverage and plan | Preserve the relationships needed at check-in | 20 | 769 | 722 | +47 |
| Dental · 70 Observations from one periodontal exam | Preserve the distribution across sites | 20 | 740 | 451 | +318 |
| Cycle · 640 Observations and 570 medication statements over 362 dates | Compare symptoms and doses over a year | 25 | 1,706 | 1,294 | −115 |
| ECG · 15,000 samples, six correlated leads | Carry multiple synchronized channels | 25 | 1,350 | 1,048 | +131 |
| CGM · 4,019 readings, 14-day example | Preserve the sensor trace at its original cadence | 25 | 1,976 | 1,895 | −716 |
| Growth · 95 Observations over 30 dates from birth to 18 | Keep the longitudinal trajectory | 20 | 487 | 420 | +349 |
| Eye care · 103 Observations over 11 dates, three-year example | Compare measurements across visits | 25 | 1,297 | 888 | +291 |

All nine pass the lab's local strict checks. All nine fit V35 and seven meet their targets. Only six meet the same targets with the 132 B ES384 fixture. The family insurance card would miss V20 by 45 B. These are specific examples. The [public CardX protocol](../../measurements/proposal-bench/report.md) uses **2,346 B** with only 28 readings and richer supporting resources. Start with the designated Pack and test the FHIR your system will actually produce.

## Where do the bytes go?

Try the [interactive editor](https://lab.smarthealth.cards/explore/) and change one field at a time. The 90-day BP case costs [976 B](../../measurements/next/selected/samples.csv) from 347,764 B of JSON.

```text
      issuer selects BP once               reader already has the BP Pack
                   │                                       │
                   ▼                                       ▼
3 B outer card + 36 B SH2 header + 653 B structured data + 284 B text
                 └─ 32 B identify the shared predictions by SHA-256
```

The structured data includes model choices and surprises such as differences between consecutive measurements. Text covers the remaining strings. The encoder reports these sizes within one range-coded stream. The counts cannot locate separate data blocks. A field estimate in the lab allocates bits to model decisions. To measure a change, re-encode the whole input. The new field can change later predictions too.

| Same example lineage | BP | Eye | Growth | Cycle |
|---|---:|---:|---:|---:|
| Producer | 976 | 888 | 420 | 1,294 |
| Seeded shuffle | 1,119 | 1,061 | 692 | 2,649 |
| Local coding first on each concept | 1,165 | 1,175 | 523 | 1,477 |
| Unfamiliar extension on each resource | 1,019 | 946 | 457 | 1,367 |
| Coding and extension | 1,212 | 1,235 | 561 | 1,532 |
| Both and shuffle | 1,352 | 1,400 | 831 | 2,867 |
| Random resource IDs | 3,989 | 2,723 | 1,975 | 20,824 |
| Random URN addresses with corresponding references | 3,872 | 2,635 | 1,965 | 19,866 |
| Both sets of UUIDs | 6,882 | 4,468 | 3,517 | 39,376 |

These variants test compression in isolation. The [seeded perturbations](../../tools/rigidity/perturbations.ts) can also change positional addressing. They carry no approval for clinical publication. Each final input must decode exactly, including array order, local codings, extensions and decimal spelling. For BP the coding costs 189 B and the extension 43 B separately, yet 236 B together. The combination misses V25 by 33 B with the reserve and fits unsigned by 7 B.

- **Construct deliberately.** Choose a stable entry order before assigning new local addresses. Only use short local identifiers where they have the intended scope. Even an ideal representation of 188 independent uniformly random version-4 UUIDs needs an average of 2,867 B for the 122 random bits apiece. The seeded fixtures simulate these identifiers. Replacing existing identities or references can break links.
- **Constrain the common case.** Specify the coding system and units the recipient needs. Give a reason for each extra coding or display. One unfamiliar coding is often cheap, [ten on every concept](../../measurements/next/loads.md) can dominate the payload. Keep legitimate extras in open mode. Never infer clinical equivalence from similar display text.
- **Separate ordering from thinning.** Starting with the shuffled medication log, the [authorized order operation](../../cards/order/README.md) preserves all entries, checks references and returns to 1,294 B from 2,649 B. Here its input digest after ordering equals the producer digest. Selecting just the last 180 calendar days on the original costs 888 B and keeps 625 of 1,213 entries, including 325 of 640 Observations. This is a different decision with a different clinical record.
- **Preview and recheck.** Review each issuer-selected change before signing. An oversize card can still be strict. Keep the complete source, offer another carrier or a Health Link where appropriate, and distinguish a retrieved record from inline facts.

## Patient summaries need an explicit mapping

The six [catalog summaries](../card-qr-results.md) already fit V15–V27. The lab's compact 640 B example is a poor estimate for an exchange document. V40 here measures the upper limit of a single symbol. We measured [seven international and Swiss examples and six Austrian examples](../../measurements/review/capacity.csv) with two independent changes. These are **size probes only**. No transformed document is emitted.

| Document or set | Verbatim B | Local addresses only | Less narrative only | Both |
|---|---:|---:|---:|---:|
| International minimal, 8 entries | 2,621 | 2,485 | 846 | 702 |
| International with immunization, 21 entries | 5,085 | 4,682 | 2,222 | 1,313 |
| International all sections, 42 entries | 8,829 | 8,605 | 4,396 | 4,158 |
| Austrian example 4, 38 entries | 6,808 | 6,084 | 3,034 | 2,298 |
| V25 fits across 13 documents | 0 | 0 | 4 | 5 |
| V33 fits across 13 documents | 1 | 1 | 7 | 10 |
| V40 fits across 13 documents | 3 | 3 | 10 | 12 |

The historical local probe replaced entry URLs with `resource:N`, removed top-level entry resource IDs and rewrote matching literal references. The current probe sets each ID to the string N. The narrative probe omits simple `generated` or `empty` XHTML narratives on resources and sections with entries, subsections or an empty reason. It leaves additional narratives, CodeableConcept text and prose-only sections in place. For the immunization example we count 27 omitted narratives and 42 rewritten references. All seven top-level sections and all 21 entries remain. The combined saving exceeds the sum of individual savings by 506 B.

These probes can invalidate IPS section requirements, profile claims, signatures and hyperlinks embedded in prose. Literal reference checks cannot verify every extension or XHTML link. To design a small summary, define the necessary structured facts, qualifiers and safe display in a **separate reviewed shape**. Generate that summary from source data, validate it and offer the unmodified document separately when needed. The [opt-in draft process](../../spec/compact-ips.md) now uses more conservative rules than these probes. Avoid blanket narrative stripping. A section can carry unique information in prose. Even the combined probe leaves the all-sections example 1,319 B above V40.

## What is the next useful compression experiment?

**Sensor values.** Replacing all 4,019 glucose values by one value in a lab probe drops 1,895 B to 147 B. Keeping the actual values and adding a seeded 0–59 seconds of jitter to each timestamp raises the cost to 5,238 B. With jitter but flat values it costs 3,490 B. This isolates a 1,748 B value effect and a 3,343 B timing effect in this fixture. A prediction that saves even the entire 147 B wrapper and flat trace would still miss V25. Investigate models for real signal residuals and missing slots. Preserve actual times. When a producer knows the samples truly follow a grid, avoid inventing per-sample upload timestamps as measurement times.

An explicitly selected [15-minute recipe](../../codecs/cgm-agp/README.md) keeps 1,341 readings for 1,003 B on the same 14-day source. The first and last samples remain. The other 2,678 omitted values cannot be recovered. Clinical usefulness of any interval requires separate review.

**ECG.** In the [evaluation recordings](../../measurements/next/README.md), five seconds of one channel at 500 Hz costs 1,147–1,776 B. Three seconds of two channels costs 1,184–1,674 B. Flattening every sample to zero yields 88 B and 106–107 B respectively. Prioritize waveform modeling over squeezing the wrapper. Only one of six originals fits V25 with the ECG Pack. The same six inputs use 27–30 fewer bytes each with Base and two fit. The wrappers only carry signal, gain, label and period. They lack the rich content of the wearable card where Base costs 2,934 B. Use Base for a generic waveform-only export and reserve ECG support for the reviewed clinical shape. Test this policy on additional devices before generalizing.

**Medication timing.** A fresh probe checks whether splitting out the minute of day would bridge the 115 B gap. Replacing every medication clock with midnight while retaining dates, offsets and all other fields costs 902 B. Grant a hypothetical encoder the exact histogram of clock readings per medication code for free. Summing `n × log₂(total / n)` over the observed counts within each group gives another 407.18 B of ideal coding cost, or about 1,309 B in total. Reject this simple split. An encoder could try learning a repeating schedule across days and then code exceptions. The histogram estimate is specific to the proposed independent minute model. It places no lower bound on approaches that use the sequence.

**UUIDs.** We prototyped two alternatives to the current [identity and text coding](../../spec/fhir-codec/SPEC.md). Can a single table reuse the same UUID wherever it appears, including within XHTML? Replace lowercase UUID substrings in string values with `~uN;` in first-encounter order. Charge two count bytes and 16 bytes per distinct UUID. The second version only substitutes repeated UUIDs. The decoder restores and compares the original values. An input containing the marker would need to bypass this mode. The prototype assumes a free mode selector and uses no new Pack.

| Inputs | Current B | Table B | Repeats only B | Change in V40 fits, table / repeats |
|---|---:|---:|---:|---:|
| 7 full development IPS documents | 31,716 | 27,602 | 27,608 | 0 / 0 |
| 41 unmodified examples from evaluation guides | 479,820 | 461,963 | 461,881 | +1 / +1 |
| 12 stress variants with UUIDs | 112,092 | 121,431 | 112,409 | −2 / 0 |
| 13 compact summary probes | 20,343 | 19,669 | 19,535 | 0 / 0 |

The Danish homecare example 2 crosses V40 from 3,221 to 2,768 B with repeats only. Belgian example 10 crosses V30 from 1,665 to 1,342 B. However, the compact second Swiss summary loses V30 at 1,631 → 1,641 B. A full table loses V40 on both eye care ID and URN variants. In the compact set, one oversized document accounts for the entire net gain and stays oversized. Both schemes require another traversal, substitution limits and precise escaping. **Keep the current wire.** Revisit reuse across strings on a fresh corpus with repeated identities near the boundary. No proposed table is part of the public codec.

## Decisions for protocol review

These are review recommendations. See the [normative codec](../../spec/fhir-codec/SPEC.md), [earlier controlled removals](../../measurements/proposal-bench/report.md) and [interaction experiments](../../measurements/next/packs/README.md). The removal costs below use the prior build's 69 examples. They overlap, so summing them overstates savings.

| Mechanism | Decision and evidence | Complexity and failure behavior |
|---|---|---|
| Card and transport | Keep one-byte registered IDs, 2 B check and numeric QR segmentation. Seven bytes use 17 digits, about 57 QR data bits. Keep compact base64url for text sharing. | Reject impossible tails, padded integers and check failures. The check cannot establish authorship. Keep custom executable codecs outside ordinary reader support. |
| Authentication | Keep optional. Budget for the selected form before issuance. [Worked offline signature](journey.md) adds 130 B. [Policy and privacy](../security.md) govern online checks. | A signed hash list shifts signature size and availability costs to the reader. Separate unavailable evidence, failed verification and issuer trust. |
| Content envelope | Keep Bundle, bare Health Link and hybrid. The [three-day CGM hybrid](../../measurements/next/selected/samples.csv) adds 85 B. | Link resolution is a separate disclosure and can fail. A reader cannot assess the clinical shape of a link alone. |
| SH2 header and immutable Pack objects | Keep 5 B for implicit Base or 36 B for a full digest reference. One stable 31 B difference bounds the potential gain from compressing the reference. | Resolve pinned objects offline. Missing or corrupt knowledge must stop decoding. A local catalog index could mean something else after an update. |
| Schema, vocabulary and tables | Keep. Removing vocabulary cost 13,303 B and tables 8,094 B. Keep local priorities. Their weights alone saved 570 B. | Share objects across Packs. Scope ordinals to the resolved manifest. Preserve unfamiliar codes literally. |
| Views and structural patches | Keep scoped relationships, predictions and residual columns. Removing views cost 8,415 B. Reject the [wider transpose](../proposal/results.md) that grew coding variants by 46 B. | Define reconstruction order and bounds. Prediction misses must carry the supplied value, never invent a clinical default. |
| Numeric and calendar models | Keep. Removing these priors cost 5,660 B. Retain [shared axes](../proposal/sequences.md) only when exact. | Specify arithmetic and update order. Preserve significant decimals, missing samples and offsets. |
| Entry identities and permutations | Keep exact order recovery and optional upstream recipes. Reject the global UUID table for now. | Stable ordering can save over 1,300 B here. Preserve meaningful order and refuse unsafe rewrites. |
| Range coding, adaptive text and raw values | Keep one stream. Text model and phrase removal cost 2,478 B. Reject [separate textual compression](../proposal/text-experiments.md). | Bound expansion and model growth, reject invalid termination and preserve unknown FHIR through typed or raw residuals. The exact decoder state remains a significant implementation burden. |

## Evidence against both baselines

The [paired rows](../../measurements/review/capacity.csv) include the input SHA-256, retained counts, original and alternative costs and the first mismatch path. Varying the input is a separate row, never a saving attributed to a codec change. Use the [baseline replay](baseline.md) for the full original and external populations. This review intentionally oversamples difficult variants. Summing across all rows would count multiple versions of the same source.

The 41 unmodified records from six guides were held out during Pack development. They have since appeared in research and should be treated as known examples for future work. All 41 recover exactly on all three builds. They use 667,749 B on upstream main and 479,820 B on both the previous proposal and this branch. Many gains are on documents far outside QR range.

| QR version | Main fits | Prior fits | Review fits | Gains / losses vs main | Gains / losses vs prior | Remaining excess B across overflows |
|---|---:|---:|---:|---:|---:|---:|
| 20 | 2 | 2 | 2 | 0 / 0 | 0 / 0 | 448,765 |
| 25 | 4 | 7 | 7 | 3 / 0 | 0 / 0 | 433,493 |
| 30 | 7 | 8 | 8 | 1 / 0 | 0 / 0 | 418,210 |
| 35 | 9 | 12 | 12 | 3 / 0 | 0 / 0 | 400,620 |
| 40 | 13 | 17 | 17 | 4 / 0 | 0 / 0 | 383,550 |

Across all 147 tests, main has four mismatches on the same Swiss document and its three variations. It loses a contained resource type. Exclude these four from exact comparisons. Prior and review recover every input exactly, and sizes agree throughout. Use the [older regression log](../../measurements/next/selected/losses.csv) when comparing with the earlier experimental build `835ef8f`. It includes a three-day CGM decimal variant that lost V30. No ranking of the current Packs is universal. Across 13 full summaries the regional IPS Pack improves on IPS 12 times. Base beats IPS twice, by 3 and 6 B. The ordinary recommendation remains one preinstalled shared Pack per type, with regional support opt-in.

### Reader cost and replay

The review uses encoder `811a8e0c`, decoder `d723f32a`, a 279,713 B Brotli-compressed decoder and 8,338,448 B of unique Pack objects across the catalog. The previous proposal used a 278,569 B compressed decoder with the same Pack objects. This branch checks exact termination of the range stream. The [three-build replay](../../tools/review/capacity.ts) exercises the prior and upstream decoders separately. On this run, decoder linear memory at the end was 558,235,648 B on main, 146,538,496 B on the previous proposal and 150,536,192 B for review. Only the review decoder also ran the alternative Pack and dictionary trials. These figures include retained WASM allocations and exclude JavaScript memory and device overhead. Use the [fixed work comparison](../../measurements/proposal-bench/report.md) for the cost of the same install sequence. None of these measurements establishes a mobile hardware limit.

Build the [three pinned asset roots](baseline.md) and install the [extra evaluation packages](../../measurements/next/README.md) in the local FHIR package cache. Use a Git checkout containing `cdd1db7`. Run from the review root with Bun 1.4.4 and Python 3.10 or newer. The Python step downloads missing checksum-pinned public signal files to the working directory. The comparison itself runs locally.

```sh
mkdir -p .scratch/tmp
export TMPDIR="$PWD/.scratch/tmp"
python3 tools/proposal-bench/next/fetch.py
bun tools/review/capacity.ts /path/to/main /path/to/previous-proposal > .scratch/capacity.csv
cmp measurements/review/capacity.csv .scratch/capacity.csv
```

The runner checks module and Pack metadata before measuring. It treats object order and whitespace as incidental and compares every array position and number token. For transformed records the input digest identifies the exact new envelope. `days` counts distinct written dates on effective instants and period starts. `sections` counts top-level Composition sections. `omitted` and `refs` count narrative removals and literal reference rewrites in the summary probes. Blank alternative dictionary cells mean no matching values, so use the original cost. For a given byte budget, count gains where the old size is above the budget and the new size is within it. Reverse that condition for losses. Sum only positive overages to obtain the total remaining excess.
