# How much clinical information fits?

**Adopt this branch for the pilot. Keep the public format open for review.** Against the earlier pilot `835ef8f`, the integrated changes save 3,363 bytes across the 69 original cards, with no increase on any of them. All 69 fit V40-L as supplied. One more fits V25-L. For a dense recording the practical question is how many measurements the issuer can carry, with their timing and precision intact.

This evaluates the [research plan](next.md) against `835ef8f`. Bytes include the unsigned outer card. Fits include the viewer prefix and 40 additional bytes for the example hash-list envelope. V25-L leaves **1,179 unsigned bytes** and V40-L leaves **2,839**. See the [paired measurements](../../measurements/next/README.md) for other authentication choices. Every comparison in the first table uses identical input on both sides. Keep the populations separate.

| Population | Cases | Before → after, bytes | V25-L fits | V40-L fits |
|---|---:|---:|---:|---:|
| Original examples | 69 | 62,626 → 59,263 | 48 → 49 | 69 → 69 |
| Public development examples | 42 | 116,310 → 96,740 | 20 → 22 | 29 → 32 |
| Mixed content | 10 | 25,484 → 23,216 | 0 → 0 | 6 → 8 |
| Held-out guides | 41 | 661,080 → 479,820 | 4 → 7 | 14 → 17 |
| Held-out waveforms | 18 | 111,372 → 106,374 | 6 → 7 | 12 → 12 |
| Extra codings | 168 | 158,153 → 127,708 | 118 → 130 | 160 → 166 |
| Individual variations | 3,702 | 5,676,005 → 5,390,838 | 2,345 → 2,449 | 3,511 → 3,530 |
| Combined variations | 96 | 96,488 → 89,471 | 69 → 75 | 90 → 90 |
| BP lengths and densities | 30 | 51,645 → 47,743 | 9 → 12 | 27 → 30 |

The original total beats the first goal of 59,500 and misses the 56,400 stretch. The external records beat the 104,700 stretch. Original V25 fits fell two short of the first goal. All 63 ordinary specialty cases still compress best or equally well with the designated Pack among ordinary choices. The optional regional IPS encoding is a second encoding of an existing document. These results support one issuer choice by use case. The [all-Pack research comparison](../../measurements/proposal-bench/report.md) also shows why assigning a chart Pack to a dental referral or an ECG Pack to bare signals can backfire.

The [individual variations](perturbations.md) recover all three previous V40 losses against codec-v2. No variation lost V25 or V40 fit under this framing. Both stretch goals remain open, by one case at V25 and 20 at V40. Two records lost a smaller threshold under the same policy. A dental chart with absent displays crossed V20 and a glucose record with exponent notation crossed V30. The [regression analysis](../../measurements/next/README.md) accounts for those and three other losses with alternative envelopes. All 4,282 applicable historical checks were exact. This audit overlaps the paired suite.

See [example loads by QR version](../../measurements/next/loads.md) and the [full paired scoreboard](../../measurements/next/selected/report.md).

## What to ask the issuer to model

Start with the facts the reader must have offline. Map those to a small FHIR core. In an open record carry additional codings, extensions, references and text exactly. In a strict record check the reviewed closed shape. Neither mode promises a particular QR size. Keep the authoring advice short.

* Generate a stable order before assigning positional addresses when order is incidental. On 20 shuffled cycle logs, the codec alone brings V40 fits from 12 to 14. The issuer-approved [cycle recipe](../../cards/order/README.md) brings that to 20 and costs only 17 bytes in aggregate over producer order. Do not sort arbitrary FHIR arrays or silently rewrite signed input.
* Include required codes and clinically relevant translations. Adding ten local codings to every concept cost a median 296 bytes when appended in the synthetic study. A generic limit of one coding would reject meaningful additions. The [advisory checks](../../src/compact-guidance.ts) flag wide lists without changing the record.
* Decide what a printed summary needs at mapping time. On seven public IPS examples the [text experiment](text-experiments.md) puts six within V40 after omitting simple generated resource narratives. Dropping generated section narratives gained no further fits and can violate IPS requirements. Preserve clinically unique information and profile-required text. Use a separately identified summary with a link when the source document must stay available.

### Fixed content versus an approved alternative

The [paired recipe study](../../measurements/next/retained.csv) measures 64 specialty originals and 109 applicable alternatives. Each row is one exact Bundle on both engines. Different plans can produce the same record. Reproduce with `bun tools/cards/retained.ts PATH_TO_BASELINE_BUILD`. Both installations need the WASMs and Pack store. The original source generator is checked against the example number tokens by `bun run cards:bench`. Count observations, top-level sections, sampled channels and sample tokens directly. The days column counts distinct written dates from effectiveDateTime and effectivePeriod.start across all resources, including retained support records. A requested calendar window can contain gaps.

| At V25-L, using the same menu of alternatives | Before | After |
|---|---|---|
| Six-lead strip | Half rate, 7,500 values | Original, 15,000 values |
| Power tracker | 90-day choice, 626 observations | 180-day choice, 1,284 observations |
| Twice-daily BP log | 90-day choice, 236 observations | 180-day choice, 481 observations |
| Text tags | 90-day choice, 521 observations | 180-day choice, 1,042 observations |
| Seven-day CGM | 594 readings after interval selection | Still 594 at V25, all 2,016 now fit V30 |
| European patient summary, standard Pack | Latest lab day, 10 observations | Still 10 at V25, all 48 fit V27 |

The 180-day power tracker previously cost **1,887 B**, larger than the 1,693 B full record. Its retained positional identities and ordering matter. It now costs **1,007 B**. Never assume dropping half the events halves the bytes. The application should show the actual receipt and measured result. Only the issuer can choose a policy. These demonstrations establish capacity and make no clinical claim about the alternatives.

## What still costs bytes

The Explain ledger assigns each range event to one path and operation. Its ideal bits plus the explicit correction equal the actual range stream. Add the header and three outer bytes once. A category's entire cost is an optimistic savings ceiling if a decoder could infer it for free. The following estimates use the integrated original ledger and round to whole bytes.

| Example | Card | Gap to V25 | Evidence for the next decision |
|---|---:|---:|---|
| 14-day CGM, 4,019 readings | 1,895 | 716 | Quantity residuals alone account for 1,749 B. Even free metadata would leave about 570 B to save. |
| Variable CGM | 1,398 | 219 | Quantities cost 1,232 B. All timestamps together cost 33 B. |
| ST elevation strip | 1,323 | 144 | Samples cost 1,140 B. The two largest literal note fields total 66 B. |
| Medication log | 1,294 | 115 | Dose timestamps cost 598 B. Further experiments should measure recurring schedules with exceptions across new issuers. |
| European summary, standard Pack | 1,328 | 149 | Vocabulary costs 235 B and dosage text 140 B. Omitting all dosage text would still miss the target and could lose essential instructions. |

These measurements describe one representation. Other representations can still improve on them. The [signal study](sequences.md) tests residual entropy, record length and timing separately. The three large sequence families total 40,436 B versus 42,369 B. The 4.6% improvement misses the 8–15% goal. The six-lead example benefits from related channels. The held-out waveforms show why duration and channel count alone cannot guarantee fit.

## Which mechanisms earned their place?

* **Keep adaptive text and bounded substring reuse.** The [isolated text experiments](text-experiments.md) also explain the decision to stop work on special XHTML syntax and stand-alone stream compression. No patient-derived state persists across cards.
* **Keep exact shared axes, adaptive integer prediction and simpler order recovery.** The [sequence ablations](sequences.md) include ordering in isolation, gaps, jitter, noise and unrelated signals. Eliminate redundant ordering data where reconstruction is exact. Transmit exceptions for everything else.
* **Keep residual columns locally.** In the first paired trial, transposing distinct same-shape patches cut 216 dental variations from 141,531 to 127,469 B. Two element-ID cases fell from 3,556 and 3,812 B to 1,551 and 2,699 B in the bounded implementation with the time-axis change. Dense nested deviations can be expensive even for a small record. Use compact repeats for duplicate patches and preserve ordinary Bundle identity coding for UUID-heavy layers.
* **Stop the broader structural rewrite.** Applying the column scheme to fixed-width Coding arrays added 46 B across 168 coding variations. Only four got smaller. An additional table sharing up to 4,096 UUIDs between literal and URI paths saved nothing on originals or mixed records and added three bytes on external records. Existing deferred identities, scoped literal references, typed columns and companion relationships remain useful. No new card-specific opcodes.
* **Keep a small set of reviewed shared predictions.** The [Pack experiments](../../measurements/next/packs/README.md) measure marginal cost and interactions with the text changes. The BP additions combine component patterns and standard units. No issuer search is required.

The [release gates](../decisions.md) cover independent readers, external profile errors, physical scanning, device memory and trust. The integration checks use digital QR images. A successful raster scan says little about glare, camera focus or print quality on a real card.
