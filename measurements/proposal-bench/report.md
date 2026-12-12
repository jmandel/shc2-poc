# Compression comparison

See [methods and reproduction](../../docs/proposal/bench-method.md). The same 69 original unthinned cases round-trip exactly in all four builds. The [perturbation study](../../docs/proposal/perturbations.md) measures variation within those cases.

Measured candidate modules begin `811a8e0c` (encoder) and `d723f32a` (decoder).

## Original examples

The candidate uses 59,263 B, -3,816 B (-6.05%) against codec-v2. Base alone uses 91,204 B. Raw JSON with unsigned framing uses 19,313,650 B. Size totals include unsigned card framing. V25-L counts reserve 40 B for the example issuer. QR changes count smaller / same / larger versions versus v2.

| Build | Bytes | V25-L | QR changes | Encode CPU ms p50 / p90 | Decode CPU ms p50 / p90 | Decoder .br B | Unique Pack B |
|---|---|---|---|---|---|---|---|
| main | 65924 | 47 | 0 / 43 / 26 | 10.04 / 215.35 | 4.72 / 48.34 | 231302 | 8338480 |
| v2 | 63079 | 48 | 0 / 69 / 0 | 139.73 / 1502.56 | 6.13 / 45.22 | 280174 | 8359257 |
| prototype | 63137 | 48 | 1 / 62 / 6 | 25.22 / 391.12 | 6.79 / 60.48 | 275551 | 8358098 |
| candidate | 59263 | 49 | 31 / 38 / 0 | 10.93 / 115.38 | 4.96 / 37.77 | 279713 | 8338448 |

CPU times measure the thread making each warm WASM call, including the wrapper. The shared host was busy during these runs. The timing files retain wall-clock measurements, which include scheduling delays. Reader latency also depends on loading and initialization.

## Decoder linear memory

Each build preloads the whole catalog and then resolves each Pack once on a constant tiny Bundle. These are cumulative WASM linear memory sizes in bytes. They exclude host-side memory.

| Build | Preloaded | After Base | After Base and IPS | After all 11 |
|---|---|---|---|---|
| main | 15007744 | 28639232 | 150405120 | 656867328 |
| v2 | 15007744 | 27590656 | 152305664 | 669581312 |
| prototype | 15007744 | 27590656 | 152240128 | 669515776 |
| candidate | 14483456 | 35913728 | 113901568 | 118489088 |

## Original examples by family

| Pack | n | Raw B | Base B | main | v2 | prototype | candidate | Δ vs v2 | V25-L | QR changes |
|---|---|---|---|---|---|---|---|---|---|---|
| a0-baseline | 5 | 35160 | 2031 | 2696 | 2492 | 2492 | 2031 | -18.5% | 5 | 4 / 1 / 0 |
| ips-full | 6 | 228807 | 9503 | 4818 | 4721 | 4780 | 4360 | -7.6% | 5 | 5 / 1 / 0 |
| ips-eu | 1 | 93332 | 2701 | 1477 | 1443 | 1465 | 1326 | -8.1% | 0 | 1 / 0 / 0 |
| bp-smbp | 4 | 570351 | 4097 | 2942 | 2770 | 2821 | 2662 | -3.9% | 4 | 2 / 2 / 0 |
| cgm-agp | 5 | 7893679 | 6297 | 6411 | 6360 | 6402 | 6104 | -4.0% | 2 | 3 / 2 / 0 |
| dental-chart | 4 | 702435 | 7427 | 2669 | 1561 | 1552 | 1523 | -2.4% | 4 | 0 / 4 / 0 |
| ecg-strip | 9 | 169479 | 17552 | 16226 | 16141 | 16156 | 15046 | -6.8% | 1 | 7 / 2 / 0 |
| eye-exam | 6 | 225613 | 4930 | 3731 | 3223 | 3314 | 2896 | -10.1% | 6 | 2 / 4 / 0 |
| growth-chart | 4 | 137249 | 2083 | 1594 | 1406 | 1461 | 1401 | -0.4% | 4 | 0 / 4 / 0 |
| insurance-card | 5 | 69754 | 4732 | 2768 | 2729 | 2775 | 2628 | -3.7% | 5 | 0 / 5 / 0 |
| cycle-log | 20 | 9187791 | 29851 | 20592 | 20233 | 19919 | 19286 | -4.7% | 13 | 7 / 13 / 0 |

Unsigned QR changes versus v2 are 35 / 33 / 1. The following cases increase in either framing. Versions include the full viewer prefix.

| Pack | Example | Unsigned v2 → candidate | +40 B v2 → candidate |
|---|---|---|---|
| insurance-card | minimal-pharmacy-card | 8 → 9 | 10 → 10 |

## Pack choice

### Samples

Each designated Pack competes against all 11 choices in this experiment. A tie counts as a win. Excess bytes sum the difference from the smallest encoding.

Across specialty choices the designated Pack wins or ties on 58 of 64 cases. Testing every option would save 13 B in total.

With the optional regional IPS Pack and its dedicated case excluded, the designated Pack wins or ties on 63 of 63 specialty cases. Excess size totals 0 B.

The same regional document uses 1,328 B with IPS and 1,326 B with IPS-EU. The optional Pack saves 2 B on that example.

| Designated Pack | n | Wins | Excess B | Max excess B | Other winners |
|---|---|---|---|---|---|
| a0-baseline | 5 | 4 | 49 | 49 | ips-full |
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

Across specialty choices the designated Pack wins or ties on 3 of 12 cases. Testing every option would save 654 B in total.

With the optional regional IPS Pack and its dedicated case excluded, the designated Pack wins or ties on 10 of 12 specialty cases. Excess size totals 555 B.

| Designated Pack | n | Wins | Excess B | Max excess B | Other winners |
|---|---|---|---|---|---|
| a0-baseline | 30 | 27 | 117 | 65 | bp-smbp, cgm-agp, cycle-log, eye-exam, ips-eu, ips-full |
| ips-full | 7 | 0 | 99 | 27 | ips-eu |
| bp-smbp | 1 | 1 | 0 | 0 |  |
| cgm-agp | 1 | 1 | 0 | 0 |  |
| dental-chart | 2 | 0 | 555 | 302 | ips-eu, ips-full |
| insurance-card | 1 | 1 | 0 | 0 |  |

The independent CardX protocol uses 2,346 B with BP and 2,385 B with IPS. The two dental documents carry referral and consult narratives. Their results favor patient-summary knowledge over the dental chart Pack. A topic alone does not determine which structure is present.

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
| candidate | 42 / 42 | 96740 | 22 |

Across the 42 external inputs, the candidate differs from v2 by -18,950 B (-16.38%). The two IPS packages account for -4,936 B.

| Package | Pack | Comparable / total | main | v2 | prototype | candidate |
|---|---|---|---|---|---|---|
| hl7.fhir.r4.examples#4.0.1 | a0-baseline | 28 / 30 | 53003 | 51380 | 51380 | 42487 |
| hl7.fhir.uv.ips#2.0.1 | ips-full | 5 / 5 | 26745 | 26354 | 26406 | 23256 |
| ch.fhir.ig.ch-ips#2.0.0 | ips-full | 1 / 2 | 3673 | 3596 | 3617 | 3006 |
| hl7.fhir.us.dental-data-exchange#1.0.0 | dental-chart | 2 / 2 | 15194 | 14631 | 14686 | 12132 |
| hl7.fhir.uv.cgm#1.0.0 | cgm-agp | 1 / 1 | 910 | 840 | 828 | 752 |
| hl7.fhir.uv.cardx-htn-mng#1.0.0 | bp-smbp | 1 / 1 | 3288 | 3183 | 3204 | 2346 |
| hl7.fhir.us.insurance-card#1.1.0 | insurance-card | 0 / 1 | — | — | — | — |
| All comparable |  | 38 | 102813 | 99984 | 100121 | 83979 |

## Mixed collections

Each row measures a whole synthetic multi-patient collection with one Pack. Different rows for the same collection are alternatives.

| Sources | Pack | main | v2 | prototype | candidate |
|---|---|---|---|---|---|
| bp-smbp+ecg-strip | a0-baseline | 3016 | 3006 | 3006 | 2662 |
| bp-smbp+ecg-strip | bp-smbp | 2578 | 2502 | 2510 | 2330 |
| bp-smbp+ecg-strip | ecg-strip | 2813 | 2791 | 2785 | 2525 |
| eye-exam+insurance-card | a0-baseline | 2037 | 2028 | 2028 | 1854 |
| eye-exam+insurance-card | eye-exam | 1711 | 1630 | 1626 | 1563 |
| eye-exam+insurance-card | insurance-card | 1497 | 1456 | 1449 | 1371 |
| growth-chart+dental-chart+bp-smbp | a0-baseline | 3613 | 3607 | 3607 | 3209 |
| growth-chart+dental-chart+bp-smbp | growth-chart | 3186 | 3116 | 3161 | 2897 |
| growth-chart+dental-chart+bp-smbp | dental-chart | 2437 | 2216 | 2235 | 2018 |
| growth-chart+dental-chart+bp-smbp | bp-smbp | 2994 | 2915 | 2976 | 2787 |

## Removing Pack knowledge

Each experiment removes one group from a complete build. Positive deltas measure bytes saved by retaining that group. Effects overlap. A blank indicates an unrun experiment.

| Removed knowledge | Prototype Δ B | Candidate Δ B |
|---|---|---|
| All vocabularies | +14,254 | +13,303 |
| All tables | +6,513 | +8,094 |
| All views | +8,736 | +8,415 |
| Literal predictions | +1,600 | +1,584 |
| Computed predictions | +849 | +1,328 |
| Structural steps | +6,285 | +5,494 |
| Computed predictions and structural steps | +7,157 | +6,857 |
| Numeric and calendar priors | +6,308 | +5,660 |
| Text model and Pack phrases | +2,843 | +2,478 |
| Shared text model | +1,745 | +1,399 |
| Pack phrases | +656 | +651 |
| Presence and enum priors | +226 | +219 |
| Local vocabulary and hot ordinals | +4,218 | +4,077 |
| Local vocabulary weights | +300 | +570 |
| Second-tier ordinals | +29 |  |
| Both preference tiers | +414 |  |
| Markov prior | -1 |  |

## Candidate byte accounting

Headers include the 3 B outer unsigned framing. Prediction and escape costs are idealized model estimates already included in the arithmetic stream.

| Pack | Header B | Arithmetic B | Text B | Raw CBOR B | Hits | Misses | Prediction bits | Escape bits |
|---|---|---|---|---|---|---|---|---|
| a0-baseline | 40 | 769 | 1113 | 109 | 0 | 0 | 0 | 0 |
| ips-full | 234 | 2680 | 1446 | 0 | 1213 | 61 | 369 | 159 |
| ips-eu | 39 | 922 | 365 | 0 | 498 | 22 | 118 | 58 |
| bp-smbp | 156 | 1460 | 1046 | 0 | 2201 | 1787 | 228 | 89 |
| cgm-agp | 195 | 5581 | 328 | 0 | 57825 | 11555 | 98 | 26 |
| dental-chart | 156 | 977 | 390 | 0 | 48 | 0 | 15 | 0 |
| ecg-strip | 351 | 13813 | 882 | 0 | 135 | 0 | 48 | 0 |
| eye-exam | 234 | 1521 | 1141 | 0 | 1408 | 22 | 561 | 51 |
| growth-chart | 156 | 832 | 413 | 0 | 823 | 187 | 372 | 57 |
| insurance-card | 195 | 1118 | 1315 | 0 | 151 | 24 | 76 | 25 |
| cycle-log | 780 | 17408 | 1098 | 0 | 51944 | 130 | 872 | 639 |
