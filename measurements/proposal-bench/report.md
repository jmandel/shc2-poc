# Compression comparison

See [methods and reproduction](../../docs/proposal/bench-method.md). The same 69 original unthinned cases round-trip exactly in all four builds. The [perturbation study](../../docs/proposal/perturbations.md) measures variation within those cases.

## Original examples

The candidate uses 62,626 B, -453 B (-0.72%) against codec-v2. Base alone uses 102,117 B. Raw JSON with unsigned framing uses 19,313,650 B. Size totals include unsigned card framing. V25-L counts reserve 40 B for the example issuer. QR changes count smaller / same / larger versions versus v2.

| Build | Bytes | V25-L | QR changes | Encode CPU ms p50 / p90 | Decode CPU ms p50 / p90 | Decoder .br B | Unique Pack B |
|---|---|---|---|---|---|---|---|
| main | 65924 | 47 | 0 / 43 / 26 | 10.04 / 215.35 | 4.72 / 48.34 | 231302 | 8338480 |
| v2 | 63079 | 48 | 0 / 69 / 0 | 139.73 / 1502.56 | 6.13 / 45.22 | 280174 | 8359257 |
| prototype | 63137 | 48 | 1 / 62 / 6 | 25.22 / 391.12 | 6.79 / 60.48 | 275551 | 8358098 |
| candidate | 62626 | 48 | 4 / 63 / 2 | 12.46 / 349.63 | 5.88 / 44.65 | 274515 | 8337851 |

CPU times measure the thread making each warm WASM call, including the wrapper. The shared host was busy during these runs. The timing files retain wall-clock measurements, which include scheduling delays. Reader latency also depends on loading and initialization.

## Decoder linear memory

Each build preloads the whole catalog and then resolves each Pack once on a constant tiny Bundle. These are cumulative WASM linear memory sizes in bytes. They exclude host-side memory.

| Build | Preloaded | After Base | After Base and IPS | After all 11 |
|---|---|---|---|---|
| main | 15007744 | 28639232 | 150405120 | 656867328 |
| v2 | 15007744 | 27590656 | 152305664 | 669581312 |
| prototype | 15007744 | 27590656 | 152240128 | 669515776 |
| candidate | 14483456 | 27000832 | 113836032 | 118489088 |

## Original examples by family

| Pack | n | Raw B | Base B | main | v2 | prototype | candidate | Δ vs v2 | V25-L | QR changes |
|---|---|---|---|---|---|---|---|---|---|---|
| a0-baseline | 5 | 35160 | 2493 | 2696 | 2492 | 2492 | 2493 | +0.0% | 5 | 0 / 5 / 0 |
| ips-full | 6 | 228807 | 11888 | 4818 | 4721 | 4780 | 4492 | -4.9% | 5 | 2 / 4 / 0 |
| ips-eu | 1 | 93332 | 3599 | 1477 | 1443 | 1465 | 1381 | -4.3% | 0 | 1 / 0 / 0 |
| bp-smbp | 4 | 570351 | 4939 | 2942 | 2770 | 2821 | 2801 | +1.1% | 4 | 0 / 3 / 1 |
| cgm-agp | 5 | 7893679 | 6701 | 6411 | 6360 | 6402 | 6361 | +0.0% | 2 | 0 / 5 / 0 |
| dental-chart | 4 | 702435 | 7871 | 2669 | 1561 | 1552 | 1553 | -0.5% | 4 | 0 / 4 / 0 |
| ecg-strip | 9 | 169479 | 19008 | 16226 | 16141 | 16156 | 16165 | +0.1% | 0 | 0 / 9 / 0 |
| eye-exam | 6 | 225613 | 5993 | 3731 | 3223 | 3314 | 3323 | +3.1% | 6 | 0 / 5 / 1 |
| growth-chart | 4 | 137249 | 2352 | 1594 | 1406 | 1461 | 1440 | +2.4% | 4 | 0 / 4 / 0 |
| insurance-card | 5 | 69754 | 4956 | 2768 | 2729 | 2775 | 2774 | +1.6% | 5 | 0 / 5 / 0 |
| cycle-log | 20 | 9187791 | 32317 | 20592 | 20233 | 19919 | 19843 | -1.9% | 13 | 1 / 19 / 0 |

Unsigned QR changes versus v2 are 12 / 52 / 5. The following cases increase in either framing. Versions include the full viewer prefix.

| Pack | Example | Unsigned v2 → candidate | +40 B v2 → candidate |
|---|---|---|---|
| bp-smbp | controlled-30d | 18 → 19 | 19 → 19 |
| bp-smbp | minimal-7d | 15 → 15 | 15 → 16 |
| eye-exam | normal-tension-glaucoma | 21 → 21 | 21 → 22 |
| eye-exam | poag-glaucoma-3yr | 24 → 25 | 25 → 25 |
| eye-exam | post-cataract-va-recovery | 16 → 17 | 17 → 17 |
| insurance-card | hdhp-hsa-individual | 15 → 16 | 16 → 16 |
| insurance-card | minimal-pharmacy-card | 8 → 9 | 10 → 10 |

## Pack choice

### Samples

Each designated Pack competes against all 11 choices in this experiment. A tie counts as a win. Excess bytes sum the difference from the smallest encoding.

Across specialty choices the designated Pack wins or ties on 58 of 64 cases. Testing every option would save 13 B in total.

With the optional regional IPS Pack and its dedicated case excluded, the designated Pack wins or ties on 63 of 63 specialty cases. Excess size totals 0 B.

The same regional document uses 1,383 B with IPS and 1,381 B with IPS-EU. The optional Pack saves 2 B on that example.

| Designated Pack | n | Wins | Excess B | Max excess B | Other winners |
|---|---|---|---|---|---|
| a0-baseline | 5 | 1 | 335 | 141 | ips-eu, ips-full |
| ips-full | 6 | 0 | 13 | 3 | ips-eu |
| ips-eu | 1 | 1 | 0 | 0 |  |
| bp-smbp | 4 | 4 | 0 | 0 |  |
| cgm-agp | 5 | 5 | 0 | 0 |  |
| dental-chart | 4 | 4 | 0 | 0 |  |
| ecg-strip | 9 | 9 | 0 | 0 |  |
| eye-exam | 6 | 6 | 0 | 0 |  |
| growth-chart | 4 | 4 | 0 | 0 |  |
| insurance-card | 5 | 5 | 0 | 0 |  |
| cycle-log | 20 | 20 | 0 | 0 |  |


### Independent

Each designated Pack competes against all 11 choices in this experiment. A tie counts as a win. Excess bytes sum the difference from the smallest encoding.

Across specialty choices the designated Pack wins or ties on 3 of 12 cases. Testing every option would save 774 B in total.

With the optional regional IPS Pack and its dedicated case excluded, the designated Pack wins or ties on 10 of 12 specialty cases. Excess size totals 680 B.

| Designated Pack | n | Wins | Excess B | Max excess B | Other winners |
|---|---|---|---|---|---|
| a0-baseline | 30 | 12 | 1006 | 512 | ips-eu, ips-full |
| ips-full | 7 | 0 | 90 | 24 | ips-eu |
| bp-smbp | 1 | 1 | 0 | 0 |  |
| cgm-agp | 1 | 1 | 0 | 0 |  |
| dental-chart | 2 | 0 | 684 | 372 | ips-eu |
| insurance-card | 1 | 1 | 0 | 0 |  |

The independent CardX protocol uses 3,198 B with BP and 3,201 B with IPS. The two dental documents carry referral and consult narratives. Their results favor patient-summary knowledge over the dental chart Pack. A topic alone does not determine which structure is present.

## Independent Bundles

Five packages contribute every Bundle file up to 128 KiB. Two collections wrap individually published resources. Main lost fields or number spelling on four inputs. The package table uses only inputs that round-trip exactly in all four builds.

- main on hl7.fhir.r4.examples#4.0.1/Bundle-bundle-response-simplesummary.json disagreed at `bundle.entry[1].resource.entry[0].resource.resourceType` (4 differences).
- main on hl7.fhir.r4.examples#4.0.1/Bundle-ghp.json disagreed at `bundle.entry[19].resource.referenceRange[0].high.value` (1 differences).
- main on ch.fhir.ig.ch-ips#2.0.0/Bundle-UC1-SwissIpsDocument2.json disagreed at `bundle.entry[5].resource.contained[0].resourceType` (4 differences).
- main on hl7.fhir.us.insurance-card#1.1.0/collection disagreed at `bundle.entry[3].resource.costToBeneficiary[0].valueMoney.value` (8 differences).

| Build | Exact / all | Bytes for exact cases | V25-L for exact cases |
|---|---|---|---|
| main | 38 / 42 | 102813 | 20 |
| v2 | 42 / 42 | 115690 | 20 |
| prototype | 42 / 42 | 115846 | 20 |
| candidate | 42 / 42 | 116310 | 20 |

Across the 42 external inputs, the candidate differs from v2 by +620 B (+0.54%). The two IPS packages account for +709 B.

| Package | Pack | Comparable / total | main | v2 | prototype | candidate |
|---|---|---|---|---|---|---|
| hl7.fhir.r4.examples#4.0.1 | a0-baseline | 28 / 30 | 53003 | 51380 | 51380 | 51209 |
| hl7.fhir.uv.ips#2.0.1 | ips-full | 5 / 5 | 26745 | 26354 | 26406 | 27109 |
| ch.fhir.ig.ch-ips#2.0.0 | ips-full | 1 / 2 | 3673 | 3596 | 3617 | 3603 |
| hl7.fhir.us.dental-data-exchange#1.0.0 | dental-chart | 2 / 2 | 15194 | 14631 | 14686 | 14710 |
| hl7.fhir.uv.cgm#1.0.0 | cgm-agp | 1 / 1 | 910 | 840 | 828 | 827 |
| hl7.fhir.uv.cardx-htn-mng#1.0.0 | bp-smbp | 1 / 1 | 3288 | 3183 | 3204 | 3198 |
| hl7.fhir.us.insurance-card#1.1.0 | insurance-card | 0 / 1 | — | — | — | — |
| All comparable |  | 38 | 102813 | 99984 | 100121 | 100656 |

## Mixed collections

Each row measures a whole synthetic multi-patient collection with one Pack. Different rows for the same collection are alternatives.

| Sources | Pack | main | v2 | prototype | candidate |
|---|---|---|---|---|---|
| bp-smbp+ecg-strip | a0-baseline | 3016 | 3006 | 3006 | 3007 |
| bp-smbp+ecg-strip | bp-smbp | 2578 | 2502 | 2510 | 2506 |
| bp-smbp+ecg-strip | ecg-strip | 2813 | 2791 | 2785 | 2788 |
| eye-exam+insurance-card | a0-baseline | 2037 | 2028 | 2028 | 2031 |
| eye-exam+insurance-card | eye-exam | 1711 | 1630 | 1626 | 1630 |
| eye-exam+insurance-card | insurance-card | 1497 | 1456 | 1449 | 1452 |
| growth-chart+dental-chart+bp-smbp | a0-baseline | 3613 | 3607 | 3607 | 3640 |
| growth-chart+dental-chart+bp-smbp | growth-chart | 3186 | 3116 | 3161 | 3194 |
| growth-chart+dental-chart+bp-smbp | dental-chart | 2437 | 2216 | 2235 | 2253 |
| growth-chart+dental-chart+bp-smbp | bp-smbp | 2994 | 2915 | 2976 | 2983 |

## Removing Pack knowledge

Each experiment removes one group from a complete build. Positive deltas measure bytes saved by retaining that group. Effects overlap. A blank indicates an unrun experiment.

| Removed knowledge | Prototype Δ B | Candidate Δ B |
|---|---|---|
| All vocabularies | +14,254 | +14,295 |
| All tables | +6,513 | +7,031 |
| All views | +8,736 | +9,475 |
| Literal predictions | +1,600 | +1,676 |
| Computed predictions | +849 | +1,372 |
| Structural steps | +6,285 | +6,409 |
| Computed predictions and structural steps | +7,157 | +7,811 |
| Numeric and calendar priors | +6,308 | +6,359 |
| Text model and Pack phrases | +2,843 | +2,835 |
| Shared text model | +1,745 | +1,738 |
| Pack phrases | +656 | +671 |
| Presence and enum priors | +226 | +217 |
| Local vocabulary and hot ordinals | +4,218 | +4,365 |
| Local vocabulary weights | +300 | +573 |
| Second-tier ordinals | +29 |  |
| Both preference tiers | +414 |  |
| Markov prior | -1 |  |

## Candidate byte accounting

Headers include the 3 B outer unsigned framing. Prediction and escape costs are idealized model estimates already included in the arithmetic stream.

| Pack | Header B | Arithmetic B | Text B | Raw CBOR B | Hits | Misses | Prediction bits | Escape bits |
|---|---|---|---|---|---|---|---|---|
| a0-baseline | 40 | 745 | 1584 | 124 | 0 | 0 | 0 | 0 |
| ips-full | 234 | 2697 | 1561 | 0 | 1213 | 61 | 369 | 159 |
| ips-eu | 39 | 937 | 405 | 0 | 498 | 22 | 118 | 58 |
| bp-smbp | 156 | 1515 | 1130 | 0 | 2161 | 318 | 173 | 42 |
| cgm-agp | 195 | 5828 | 338 | 0 | 57825 | 11555 | 98 | 26 |
| dental-chart | 156 | 976 | 421 | 0 | 48 | 0 | 15 | 0 |
| ecg-strip | 351 | 14852 | 962 | 0 | 135 | 0 | 48 | 0 |
| eye-exam | 234 | 1826 | 1263 | 0 | 1408 | 22 | 561 | 51 |
| growth-chart | 156 | 846 | 438 | 0 | 823 | 187 | 372 | 57 |
| insurance-card | 195 | 1120 | 1459 | 0 | 151 | 24 | 76 | 25 |
| cycle-log | 780 | 17923 | 1140 | 0 | 51944 | 130 | 872 | 639 |
