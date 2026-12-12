# Rigidity audit: where the FHIR Codec depends on input structure FHIR does not fix

Scope: `spec/fhir-codec/SPEC.md`, `crates/shc2-merkle/src/` (engine, dremel, view, numeric, vocab, prepare), and the 90 built Pack pieces in `web/generated/packs/objects/` (decoded to JSON in `/home/jmandel/hobby/.agent-scratch/rigidity/out/`).

Method: I read the code, decoded every piece, and scanned views, tables and priors for positional paths, fixed positions, exact-string keys and limits. Every class-A claim below was then reproduced. I ran the prebuilt `web/generated/wasm/shc2-merkle-encode.wasm` (no rebuild) through `src/merkle-wasm.ts` on the codec example bundles, with and without perturbations. Scripts and raw results are in `/home/jmandel/hobby/.agent-scratch/rigidity/`:

- `rt.ts`: round-trip harness.
- `battery.ts`: 20 perturbations × 62 example bundles. Results are in `battery.json`.
- `t2.ts`, `t4.ts`, `t9.ts`: class-A repros.
- `t3.ts`: decimals.
- `t5.ts`: prepare.
- `t7.ts`, `t8.ts`: malformed-input and view edge cases. All of these passed except the date panic in A6.
- `t10.ts`: how much `prepare()` recovers.

Effect classes: (A) wrong decoded output, decoder failure, or encode failure; (B) compression cliff; (C) negligible. Fix owner: **Pack data**, meaning only the pieces change, or **spec + codec**, meaning the mechanism is redefined. Breaking changes are acceptable, so each fix gives the cleanest design rather than a compatibility shim.

Perturbation names (`P:`) match the keys in `battery.ts` / `battery.json`, so this report can be joined with the measurement harness. Byte figures are card bytes from that battery: base → perturbed.

---

## Class A: wrong output, decoder failure, or encode failure

### A1. Calendar cohort key is derived from deferred text on the decoder, so the bitstream desyncs and the decoder panics
- **Where:**
  - `dremel.rs:397`: the decoder sets `owned_ckey = primary_code_key(objs.first())` after it decodes the `code`/`medication`/`vaccineCode` column.
  - `dremel.rs:124`: the encoder computes the same key up front from the real strings.
  - `dremel.rs:93`: in the subgroup path the decoder's `korder` is empty, so `ckey` is `None`.
  - `engine.rs:1424` (`cprior = cohort_priors.get(ckey)` then type name) and `engine.rs:1473` (`store_key`).
  - `dremel.rs:617`: the daily-set gate.
  - `engine.rs:672`: `code_text`, which in the fast decode path (`defer_text = true`) returns a placeholder `"\x1F\x02n\x1F\x03"` instead of the string.
  - SPEC §3.4 `calendar_grid.cohort_priors` ("from `coding[0]` of `code`… of the cohort's first object").
- **Assumption:** the decoder can rebuild `"{system}|{code}"` from `coding[0]` while it is still in Pass 1. That is only true when `coding[0]` went through the vocab fast path (`try_code_coding`). Otherwise the code string is deferred Pass-2 text, the decoder's key is `system|<placeholder>`, and the encoder's key is the real one.
- **Real-world trigger:** any `coding[0]` that is not a pure `{system, code, display, version}` vocab hit. For example `userSelected` (common in Epic and Cerner exports), a Coding `id`, or an `extension` on the Coding, in a cohort whose code key has a cohort prior. Today that means cycle-log (`prior-cycle-log-prior-v1`, 18 code-keyed priors).
- **Effect: A, confirmed.**
  - The cycle-log `minimal` vector with `userSelected: true` on every Observation coding encodes to 99 B. Decoding it hits a Rust panic ("Unreachable code"). A Coding `id` gives the same result.
  - A foreign system, a local coding first, or an unknown code all round-trip, because the encoder key also misses the map.
  - A second failure mode affects every pack with `cond_on_cohort`: `store_key` differs between the two sides, so later conditioned cohorts desync even when their own codings are clean.
  - Repro: `t2.ts`.
- **Fix (spec + codec):** the decoder must never derive model state from text it has not decoded yet. Cleanest design: when a calendar column is coded, code the cohort-prior choice explicitly as a symbol (an index into the sorted `cohort_priors` keys, or "type default", or "none"), and use the same index for `store_key` / `cond_on_cohort`. The encoder picks the key by finding any coding whose `system|code` is a `cohort_priors` key, not `coding[0]`. This also removes the dependence on coding position (see B1).

### A2. Date columns coded before the code column use different cohort priors on the encoder and decoder
- **Where:**
  - `dremel.rs:190-200`: when the cohort prior under the type name has `daily_set_mode`, date-like elements are moved first.
  - `dremel.rs:124`: the encoder already holds `sk = primary_code_key(objs[0])`.
  - The decoder's `owned_ckey` is still `None` for every column decoded before `medication`/`code` (A1 mechanism).
  - The schema also places date elements before `code` in ActivityDefinition, ChargeItemDefinition, OrganizationAffiliation and PractitionerRole.
- **Assumption:** the code column is always decoded before any column that consults the cohort key.
- **Real-world trigger:** in cycle-log, the `MedicationStatement` type prior has `daily_set_mode: true`. A dense MedicationStatement series (one per day) whose `medicationCodeableConcept.coding[0]` key equals any code-keyed cohort prior desyncs. Examples: an app that logs the pill as a MedicationStatement coded `cycle-log|contraceptive-pill-taken`, or any of the LOINC/SNOMED keys.
- **Effect: A, confirmed** (`t4.ts`, 40 daily MedicationStatements):
  - RxNorm code (control): OK.
  - `cycle-log|symptom` → decoder panic.
  - `cycle-log|menstrual-flow` → "CBOR error".
  - `loinc|2106-3` → panic.
  - Sparse dates did not trigger it, because the day-delta path ignores the prior.
- **Fix (spec + codec):** same as A1. With the prior choice coded explicitly, the order of elements no longer matters.

### A3. Resource-rule defaults are evaluated on different snapshots on each side, and their bits are numbered by what resolved, so outputs are silently corrupted
- **Where:**
  - `view.rs:632` vs `view.rs:689`: the encoder resolves defaults against `orig_entries`, the unstripped resources; the decoder resolves them against `snap`, the stripped document.
  - `view.rs:649,703`: `bit_idx = pm.len()`. The predicted map holds only the defaults that *resolved*, so each key's bit position and the base of the slice bits depend on resolution.
  - `view.rs:~950` (`$copyFromRole`): parses the role's `resource:N` and reads `entries[N]` by **array position**.
  - `view.rs:881` (`resolve_roles`): falls back to the fixed `defaultRef` whenever the first entry of that type has no `fullUrl`.
  - SPEC §3.6.2 and §3.6.8.
- **Assumptions:**
  - `resource:N` equals the array position.
  - The entry named by a role, or by `defaultRef`, really is that role's resource.
  - No default reads a member that some rule strips.
- **Real-world triggers:**
  - (a) The recommended pipeline: `prepare()` compact, which **drops all fullUrls**, applied to an insurance bundle whose Patient is not entry 0. The roles then use `defaultRef` (`patient → resource:0`, `coverage → resource:2`), which now point at the wrong entries, including the InsurancePlan itself.
  - (b) Any bundle whose `resource:N` fullUrls are not in array order (merged or re-sorted bundles).
- **Effect: A, confirmed, silent** (no error is raised).
  - `insurance-card/hdhp-hsa-individual`, Patient moved last and then prepared, decodes with Organization/Coverage `meta.lastUpdated` missing, InsurancePlan `period` missing, three `generalCost.cost.currency` missing, and `benefit.cost.value.system` changed from `urn:iso:std:iso:4217` to `http://unitsofmeasure.org`. That last change is bit misalignment: a value from another slice lands on this key.
  - Every insurance-card example fails this way.
  - All five pgx-cpic examples lose `effectiveDateTime` on every Observation when the fullUrls are non-positional (`P:entries.reverse-tail`, `P:entries.patient-last`).
  - Repros: `t9.ts`, `battery.json`.
- **Fix (spec + codec):**
  1. Define one snapshot that both sides can see. The decoder can only see the stripped document, so predictions must be computed from it: the encoder strips, then recomputes predictions on the stripped document and keeps only the bits that reproduce. Equivalently, the spec forbids a default from reading any member a rule may strip, and a Pack validator enforces it.
  2. Number the bits over the **declared** key list (sorted `defaults` keys plus `meta`/`id` plus slice sub-keys), whether or not they resolve.
  3. Resolve `$copyFromRole` to the role's entry directly (first entry of that `resourceType`), never by parsing `resource:N` into an index.
  4. Remove `defaultRef`. A role with no fullUrl resolves to `resource:{position of first entry of that type}`.
  5. Also make the encoder decode-verify every card (see A7).

### A4. Decimal lexical form and large integers are not preserved
- **Where:** `Cargo.toml` has `serde_json` without `arbitrary_precision`. `engine.rs:2085` (`parse_num` and `fmt_num`) works on f64. The JS host also calls `JSON.parse` before encoding.
- **Assumption:** FHIR decimals are IEEE doubles. FHIR says trailing zeros carry precision ("5.50" ≠ "5.5"), and integers can exceed 2^53.
- **Effect: A, confirmed** (`t3.ts`): `5.50 → 5.5`, `1e2 → 100.0`, `12345678901234567890123 → 1.2345678901234568e+22`. This happens at the parse boundary, so neither encode nor decode raises an error.
- Related, C: `eye-exam` table `logmar_snellen_comp` has 100+ keys such as `"0.10"`, `"1.00"`, `"2.00"`, which can never match because `val_str(0.10) == "0.1"`.
- **Fix (spec + codec):** carry numbers as their source text end to end (serde `arbitrary_precision` / raw number tokens, and no `JSON.parse` on the host before encoding). Define `val_str` and `canon_eq` on that lexical form. Code decimals natively as (mantissa, scale), which `parse_num` already almost does, and drop the six-place limit.

### A5. `prepare()` compact leaves unmapped references while stripping ids, which produces dangling references
- **Where:** `prepare.rs:136-200`. The reference map holds only exact fullUrls, `Type/id`, and URL tails. Versioned references (`Patient/p1/_history/3`) and absolute references in other forms are left alone. `strip_ids` then removes ids unconditionally, because `protected_refs` is only built in `Preserve` mode.
- **Effect: A, confirmed** (`t5.ts`, meaning-changing, issuer side): `subject.reference = "Patient/p1/_history/3"` survives while `Patient.id` is stripped.
- **Fix (spec + codec, prepare):** map versioned references by their `Type/id` prefix, and never strip an id that any remaining reference still names.

### A6. Encoder panics on a non-ASCII byte inside a date-like string
- **Where:** `numeric.rs:436-447`. `parse_iso_date` slices `s[8..10]`, `s[14..16]` and `s[pos+1..pos+3]` without checking char boundaries.
- **Trigger:** `"2026-01-0é"` or `"2026-01-01T10:0éZ"`. These are invalid FHIR, but free-text-ish date fields do occur.
- **Effect: A (encode failure), confirmed** (`t7.ts`). The failure is loud, not silent.
- **Fix (codec):** compare bytes, or bail out on non-ASCII input. One line.

### A7. No round-trip check anywhere on the issuer path
`encode_card` (`engine.rs:296`) and the TS host (`src/merkle-wasm.ts`) never decode-verify. A1 to A3 therefore ship silently.

**Fix (spec + codec):** require conformant issuers to decode the card and compare with `canon_eq` before emitting. On a mismatch, re-encode with profile 0 and without the prior. Decoding costs milliseconds.

### Latent class-A mechanisms that current pieces do not trigger
I checked all 130 resource rules by script and by hand. These mechanisms are confirmed by reading the code; any new Pack could trip them.
- **L1. Decoder matches rule selectors against the stripped resource** (`view.rs:684-697`). A rule whose selector reads a key the rule strips would be missed on decode. Examples: a `profile` selector together with `defaultMetaProfile`, or a `code` selector with a `code` default. Removing members can also make an earlier `$exists:false` rule match. No current rule does either (pgx `$exists:false` rules do not strip `derivedFrom` or `valueCodeableConcept`). **Fix:** spec rule plus Pack validator, or code the matched rule index on the card.
- **L2. Companion `$roles` resolve on different fullUrl numbering.** The encoder resolves at strip step 2 with the original fullUrls (`view.rs:~505`). The decoder resolves at step 5 with the stripped-and-renumbered fullUrls. They differ whenever the role target sits after a stripped entry. The current cycle-log companion uses `$copySource`, not `$roles`.
- **L3. Indexed-table index.** The decoder numbers tables by presence and the encoder by list position. This is a known issue; every current profile has at most one table.
- **L4. `bit_mask` row `bit` ≥ 32.** The encoder skips it (`view.rs:~1258`). The decoder computes `1u32 << b`, which wraps in the release wasm and selects wrong rows (`view.rs:~1371`). Pack data only.
- **L5. Empty vocab system before a non-empty one hides its codes.** Known; no piece has one.

---

## Class B: compression cliffs

Base sizes and deltas come from `battery.json` unless marked as estimates. "Position penalty" means `P:coding.local-first` minus `P:coding.local-last`. Both add the same local coding, so the difference is purely the cost of the coding's position.

### B1. Rules and built-ins that read `coding[0]` (coding position)
| Mechanism | Where | Pieces / paths |
|---|---|---|
| `when` selectors | SPEC §3.7.2; `view.rs:322` | ips-view: `code.coding.0.code` (R17, R19, R20, R21), `category.0.coding.0.code` (R14–R18); cied: `type.coding.0.code`; dental R2: `code.coding.0.code` |
| `$tableLookup.keyPath` | §3.6.8 | cycle-log `code.coding.0.code`; genetic-pedigree `relationship.coding.0.code` (×3); pgx `valueCodeableConcept.coding.0.code` (×2) |
| companion `keyPath` | §3.6.5 | cycle-log `valueCodeableConcept.coding.0.code` |
| indexed-table enum column path | §3.6.4 | dental `valueCodeableConcept.coding.0.code`, `code.coding.0.code` |
| entrySort rank (decoder modes 2–4, encoder sort) | `engine.rs:1379`, `view.rs:852` | cycle-log `cohort_rank`, `code_tie_rank` |
| cohort subgrouping / sub-cohort keys | `dremel.rs:1651` `primary_code_key` | all packs |
| calendar cohort prior key | `engine.rs:1424` | cycle-log |
| `CodeableConcept.text` folding | `engine.rs:1755` (compares only with `coding[0].display`) | all packs |
| sectionTemplates match, display restore | `view.rs:1061,1101,1121` | ips, eu-nordic, adi-polst |
| section entry labels | `view.rs:1008` (`coding.0.display`, then `coding.0.code`) | ips, eu-nordic, adi-polst |

- **Variant:** a local or proprietary coding listed first (Epic, Cerner and VA exports routinely do this), or more than one category (US Core labs often carry two).
- **Measured position penalty:**
  - ips-full: +39% to +49% on all six examples (for example 1250 → 1781 B).
  - dental-chart: +21% to +27%.
  - oncology-mcode: +16% to +18%.
  - cied-implant: +17% to +20%.
  - eye-exam: +5% to +18%.
  - pgx-cpic: +13% to +38%.
  - insurance-card: +12% to +15%.
  - adi-polst, bp-smbp, growth-chart, genetic-pedigree: +7% to +13%.
  - ecg-strip, cgm: about +1%.
  - `P:coding.local-first`, `P:coding.local-last`, `P:coding.reverse` (most concepts have one coding; the dental maximum is +54%).
- **Fix (spec + codec), one design for all of them:** add a coding-selection path step, for example `code.coding[@system=http://loinc.org].code`, or `code.$code(<system list>)` meaning "the code of the first coding whose system is in the list". Redefine every built-in that today reads `coding[0]` as "the first coding whose `system|code` is known to the consulting table, prior or vocab; else the first coding". That covers entrySort rank, cohort key, subgroup key, CC-text folding, section match and labels. Then the Packs change their paths to the new step (Pack data). The calendar key is handled by the explicit coding in A1.

### B2. The Coding fast path and table rules require an exact Coding / CodeableConcept shape
- **Where:**
  - `engine.rs:1609-1614`: `try_code_coding` rejects any Coding with a member outside `{system, code, display, version}`. Such a Coding falls back to generic shredding, where the code becomes PPM text.
  - `engine.rs:236` (`TableIndex::find`, whole-object `canon_eq`) and SPEC §3.5: a table row hits only on exact object equality.
  - Indexed-table templates and companions need an exact `structural_diff` match too, otherwise they carry patches.
- **Variants:** `userSelected`, Coding `id`, Coding `extension` (for example data-absent-reason or translations), an extra coding, a missing display, a different display.
- **Measured:**
  - `P:coding.userSelected` (adds `userSelected:false`, about 1 bit of information): median **+64%**, maximum +709% (pgx high-risk-multi 289 → 2337 B).
  - `P:coding.drop-display`: median +5%, pgx up to +514%, because table rules and templates miss.
  - `P:coding.display-upper` (upper case plus a trailing space, which defeats the case transforms): median +55%.
- **Fix (spec + codec):**
  - Fast-path the vocab members, then code any remaining Coding members as a residual object.
  - Table rules match by coding membership (system+code), with a residual patch for the rest, instead of whole-object equality.
  - Treat a display that matches the vocabulary ignoring case and whitespace as a transform, not a literal.

### B3. Code-system URI matched as an exact string
- **Where:** `engine.rs:1614` (`system_idx.get(sys)`), `vocab.rs`, SPEC §3.3.
- **Variants:** `urn:oid:2.16.840.1.113883.6.1` for LOINC, `http://snomed.info/sct/` with a trailing slash, `https`, old RxNorm or CPT URIs.
- **Measured:** `P:coding.system-variant` median +32%, maximum +297%.
- **Fix:** Pack data plus a small spec addition: per-system `aliases` in the vocab, and the alias index coded with the Coding so the variant string round-trips.

### B4. Reference and fullUrl forms; `prepare()` is assumed and is inconsistent with the codec
- **Where:**
  - `engine.rs:1144-1196`: `url_mode` 0–3. Random `urn:uuid` fullUrls cost 16 uniform bytes each.
  - `engine.rs:1217`: Canonical Order Elision requires `url_mode ≤ 1`.
  - `$relRef`, `$relRefIfType`, `$allEntriesOfType` and `$copyFromRole` only produce or read `resource:N`.
  - Indexed-table rows predict `fullUrl: resource:{ei}` (`view.rs:1148`).
  - The renumber flag (`view.rs:~605`) only works when every original fullUrl is `resource:i`.
  - Reference folding (`dremel.rs:1524`) matches only strings already in `bundle_refs`, which is built from fullUrls.
- **Measured:**
  - `P:fullUrl.urn-uuid`: median +54%; cgm 574 → 14 642 B (+2451%); bp stage2 1021 → 4100 B.
  - `P:fullUrl.rest-absolute` (absolute fullUrl with relative `Type/id` references): median +22%, cgm +354%.
  - Running `prepare()` compact recovers the base size exactly in both cases (`t10.ts`).
- **But `prepare()` drops fullUrls**, and the codec's reference folding and roles key on them. The IPS hybrid example goes from **834 B raw to 1000 B prepared (+20%)**: section references can no longer fold against `bundle_refs`.
- **Fix (spec + codec):**
  - Make positional `resource:i` the codec's implicit identity: an entry with no fullUrl *is* `resource:{i}` for references, roles and folding.
  - `prepare()` keeps that convention instead of deleting fullUrls.
  - Treat a missing fullUrl and `url_mode 1` as the same case.

### B5. Fixed entry positions and adjacency
- **Where and assumptions:**
  - `defaultRef`: ips `patient → resource:1`, `author → resource:2`, `composition → resource:0`; others `patient → resource:0`, device `resource:1`, insurance coverage `resource:2`. These apply whenever the first entry of the type has no fullUrl, which is always the case after `prepare()`.
  - `bundleDefaults.timestampCopyFrom.entryIndex: 0` (ips, eu-nordic, adi-polst).
  - sectionTemplates read only `entry[0]` and only if it is a Composition (`view.rs:1046,1098`).
  - `$relRefIfType {delta:1}`: the Medication or Device must immediately follow its MedicationStatement / MedicationRequest / DeviceUseStatement (ips R6, R7, R11).
  - Companion modes 0 and 1 need adjacent pairs; otherwise explicit pairs are coded.
  - entrySort sends an explicit permutation only for ≤32 entries (`view.rs:495`).
- **Variants:** Patient not at the expected position, Composition not first, Medications grouped at the end.
- **Measured:**
  - `P:entries.patient-last` (non-positional fullUrls): median +1%, dental +50%. Part of that is the lost renumbering.
  - Positional Patient-last plus prepare (`t9.ts`, `t10.ts`): small B everywhere, and A3 in insurance-card.
  - Composition not first (`t8.ts`): ips 577 → 793 B (+37%).
- **Fix (spec + codec):**
  - Roles resolve by type, never by a fixed position.
  - `timestampCopyFrom` takes a role (`"role": "composition", "path": "date"`).
  - sectionTemplates use the `composition` role.
  - Replace `$relRefIfType` with "the entry this resource references, if it is of type X", or "the nearest following entry of type X".

### B6. Entry and element order inside series coders
- **Where:**
  - `engine.rs:1434`: calendar grid requires non-decreasing dates within the column.
  - Timestamp series need monotone order to collapse strides.
  - `engine.rs:1217`: order elision needs one of six exact orders.
  - `series_predictors` reference siblings by *coding order* (SPEC §3.4, `ecg-strip-prior-v1` `einthoven_iii` = sibling 1 − sibling 0).
  - `cond_on_cohort` only sees cohorts coded earlier.
- **Measured:**
  - `P:entries.duplicate-obs` (one Observation duplicated at the end, which puts it out of date order): cgm 574 → 2374 B (+314%), median +12%.
  - `P:entries.reverse-tail`: median +2%, but ecg wearable 1319 → 3283 B (+149%), because the lead predictors hit the wrong siblings.
- **Fix (spec + codec):**
  - Sort each date column, code the permutation (cheap when the input is nearly sorted), and code the series on the sorted values.
  - Key series predictors and `cond_on_cohort` by component code or cohort code, not by coding order.
- **Suggested extra perturbation:** `P:entries.swap-adjacent-obs` (one swap), to separate a single swap from duplication.

### B7. Profile selection keyed on `meta.profile`
- **Where:** SPEC §3.6.1, `view.rs:456`.
  - Every closed profile requires the lab bundle profile URL in `Bundle.meta.profile`. Real exports never carry it, so they fall to the open-world profile.
  - The ips open-world profile also needs a Composition coded LOINC 60591-5.
  - A plain collection bundle under the ips manifest gets no profile at all.
  - Prediction shapes such as `defaultMetaProfile` and `metaProfile` predict `meta` as exactly `{"profile":[url]}`.
- **Measured:**
  - `P:bundle.drop-meta`: median +8%, maximum +79% (pgx all-normal 208 → 372 B).
  - `P:resource.meta-lastUpdated` (adds `lastUpdated`, so whole-`meta` predictions miss): median +9%, maximum +39%.
- **Fix:**
  - Pack data: give every manifest a structural open-world profile (`always`, or `anyEntryCode` on a resource type).
  - Spec + codec: predict `meta.profile` member-wise (as insurance already does with `sliceDefaults: {"meta": …}`) rather than predicting the whole `meta`.

### B8. Positional slices on repeating elements other than coding
- **Paths:**
  - insurance-card: `identifier.0`, `class.0`–`class.3`, `plan.0`, `$copyFromRole class.1.value`.
  - pgx: `component.0.valueCodeableConcept.text`, `component.2.valueString` (as `$tableLookup` keys).
  - Labels: `category.0`, `deviceName.0.name`.
  - Dental template uses `sites.N`.
- **Variant:** Coverage.class order (group / plan / rxbin…), identifier order, component order.
- **Size:** estimate tens of bytes per resource. Measure with `P:coverage.class-reorder`, `P:identifier.reverse`, `P:component.reverse`.
- **Fix (spec + codec):** the same selection step as B1, keyed on `type.coding.code`, `system` or component `code` (for example `class[@type=plan].value`). The Packs then switch to it.

### B9. Date, time and number forms
- **Where:**
  - `numeric.rs:433`: `parse_iso_date` needs at least a full date. Year-only and year-month values (common for `birthDate` and `onset`) become literal text.
  - `engine.rs:1436`: timestamp series need all values to have a time, uniform seconds, and **no fractional seconds**.
  - A timezone other than `Z` is coded as text.
  - Decimals with more than six places go to raw CBOR (`dremel.rs:1453`).
- **Measured:**
  - `P:date.add-millis` (`.000`): cgm +171%, otherwise about 0.
  - `P:date.tz-plus0000`: at most +4% (C).
  - Partial dates are not in the battery; measure with `P:date.partial` (birthDate → `YYYY`, `onset` → `YYYY-MM`).
- **Fix (spec + codec):** code precision as a symbol (year / month / day / minute / second / fractional digits) and the timezone through the existing timezone cache, and let timestamp series carry a fractional-digit count.

### B10. Unknown extensions, entry extras, unknown members
- **Where:**
  - Entry members other than `fullUrl`/`resource` go to raw and disable order elision (`engine.rs:1199-1217`).
  - Unknown elements go to raw CBOR, which also forces the decoder's slow path.
  - Extension-by-URL shredding stops above 64 distinct URLs.
- **Measured:**
  - `P:entry.search-mode`: median +6%, cgm +48%.
  - `P:resource.unknown-ext`: median +6%, maximum +18%.
- **Fix:** code `entry.search` and `entry.request` through the schema (Bundle.entry types exist), and keep order elision with extras present. The 64-URL limit is C.

### B11. Duplicates and count assumptions
- A dense indexed layer drops the whole layer when one key repeats (`view.rs:1183`). For example, two tooth-status observations for the same tooth.
- The calendar daily set is limited to K ≤ 32; the key-mask cache to ≤128 elements; resource-rule masks to 32 bits; rules apply to ≤64 entries without meta/id defaults.
- I measured the 64-entry cut at no visible cliff (ips open-world, 60 → 70 entries: 1108 → 1215 B, smooth), because `subject` and `status` are already cheap. That limit is C.
- **Fix:** make the dense layer fall back to sparse per key instead of dropping the layer. The rest is C.

### B12. defaultIdPattern and dead prior keys (known, plus more)
- `defaultIdPattern: "{{entry_idx}}"` renders a number, so it never matches. It appears 78 times across pieces. `$entryIndexStr` gives the intended string.
- Dead prior keys found by schema check (`out/` scan):
  - `bool:Observation.valueBoolean` (presence and markov, cycle-log).
  - `any:Observation.effectiveDateTime`, `any:Observation.valueCodeableConcept`, `any:Procedure.performedDateTime`, `any:MedicationStatement.effectiveDateTime`, `any:MedicationStatement.medicationCodeableConcept`: JSON names instead of the schema stem.
  - `any:Resource.id`, `any:Resource.meta` (cied).
  - `any:` keys on singletons (Bundle, Composition) in oncology, dental, eye, ips (about 20), cied, adi-polst (17), growth, insurance, genetic.
- Growth-chart `nestedDefaults` hold strings, so they are ignored.
- **Fix:**
  - Pack data: use `$entryIndexStr` and correct the keys.
  - Spec + codec: make a template that is a single placeholder render as a string when the target element is a string. Have the Pack builder reject keys that never match.

---

## Class C: negligible or not about compression
- The decoder emits object members in sorted order; source member order is not kept. FHIR JSON does not care, but signatures over the original bytes will not verify after a round trip. Document this.
- `P:ids.strip` is about −3.5% (ids cost little), and `P:date.tz-plus0000` is at most +4%.
- `prepare()` maps a relative `Type/id` to the first entry with that type and id, whatever the base URL. This is ambiguous only when one bundle mixes servers.
- Hot-list misses cost about log2(segment size) bits per code. That is inherent, not a rigidity problem.

---

## What to fix first (ranked)
1. **A1 and A2:** code the calendar cohort-prior choice explicitly; never derive it from `coding[0]` or from deferred text. Today the decoder panics on cycle-log data whenever a coding carries `userSelected`.
2. **A3:** resource-rule semantics: one snapshot for both sides, bits over declared keys, roles by type with no `defaultRef`, `$copyFromRole` by role entry. Today insurance cards produced through `prepare()` silently lose and misplace data.
3. **A7:** mandatory decode-verify with a profile-0 fallback, as a safety net for everything above and below.
4. **A4:** keep the decimal and integer lexical form end to end.
5. **B1 and B8:** one coding/slice selection step (`coding[@system=…]`, `class[@type=…]`), and all built-ins redefined as "the first coding known to the consulting table". This is worth +7% to +49% depending on the codec.
6. **B2:** a Coding fast path with residual members, and table rules matched by coding membership (`userSelected` alone costs a median +64%).
7. **B4 and B5:** a positional implicit identity (no fullUrl means `resource:i`), `prepare()` keeping it, and roles, timestamp and sections bound to roles rather than positions.
8. **B6:** sort and permute date columns; key series predictors by component code.
9. **A5 and A6:** prepare reference integrity; the date parser char-boundary fix.
10. **B3, B7, B9, B10, B12:** system aliases, open-world profiles and member-wise `meta`, precision-coded dates, schema-coded entry extras, Pack hygiene.

## Perturbation index (for joining with the measurement harness)
- **In the battery:**
  - `coding.userSelected`, `coding.local-first`, `coding.local-last`, `coding.reverse`, `coding.display-upper`, `coding.drop-display`, `coding.system-variant`
  - `entries.reverse-tail`, `entries.patient-last`, `entries.duplicate-obs`
  - `fullUrl.urn-uuid`, `fullUrl.rest-absolute`, `entry.search-mode`
  - `bundle.drop-meta`, `resource.meta-lastUpdated`, `resource.unknown-ext`
  - `date.tz-plus0000`, `date.add-millis`, `ids.strip`
- **Proposed, not yet run:**
  - `coding.id`, `coding.display-synonym`, `date.partial`, `decimal.trailing-zero`
  - `entries.swap-adjacent-obs`, `entries.positional-patient-last+prepare`
  - `coverage.class-reorder`, `identifier.reverse`, `component.reverse`, `category.add-second`
  - `medication.grouped-at-end`, `composition-not-first`, `prepare.compact` (vs raw)
- **Class-A repros (cycle-log vectors and examples):**
  - `cycle-log/minimal + coding.userSelected` (decoder panic).
  - `cycle-log/minimal + 40 daily MedicationStatement coded cycle-log|symptom` (decoder panic).
  - `insurance-card/* + positional patient-last + prepare` (silent corruption).
