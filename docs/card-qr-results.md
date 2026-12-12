# QR fit across the card catalog

Of 69 example and Pack combinations, 48 fit V25-L unchanged and 69 fit with the demonstration policy available. The policy changed 21 records. All sizes include the viewer prefix in the QR calculation and 40 bytes of hash-list framing in the card.

## How many fit?

| Input | Cases | V25 | V30 | V35 | V40 |
|---|---:|---:|---:|---:|---:|
| Base Pack, original | 69 | 30 | 42 | 57 | 63 |
| Selected Pack, original | 69 | 48 | 54 | 69 | 69 |
| With additions, preserved | 64 | 43 | 49 | 64 | 64 |
| After optional thinning | 69 | 69 | 69 | 69 | 69 |

## By family

The EU IPS row reuses an IPS record with a regional Pack. The generic controls carry no specialty claim. The additions column covers a patient extension plus a local coding first where a suitable concept exists. Those variants use open issuance without thinning.

| Pack | Cases | Original QR | With additions | Original fits V25 | Changed | Selected QR | Largest selected (B) |
|---|---:|---|---|---:|---:|---|---:|
| a0-baseline | 5 | V13–V23 | — | 5 | 0 | V13–V23 | 958 |
| ips-full | 6 | V16–V28 | V16–V28 | 5 | 1 | V16–V25 | 1167 |
| ips-eu | 1 | V28 | V28 | 0 | 1 | V25 | 1160 |
| bp-smbp | 4 | V16–V24 | V16–V24 | 4 | 0 | V16–V24 | 1060 |
| cgm-agp | 5 | V18–V33 | V18–V34 | 2 | 3 | V18–V24 | 1080 |
| dental-chart | 4 | V13–V16 | V13–V16 | 4 | 0 | V13–V16 | 498 |
| ecg-strip | 9 | V27–V35 | V27–V35 | 0 | 9 | V21–V25 | 1183 |
| eye-exam | 6 | V9–V25 | V10–V25 | 6 | 0 | V9–V25 | 1162 |
| growth-chart | 4 | V9–V15 | V10–V16 | 4 | 0 | V9–V15 | 475 |
| insurance-card | 5 | V10–V22 | V10–V23 | 5 | 0 | V10–V22 | 951 |
| cycle-log | 20 | V8–V35 | V9–V35 | 13 | 7 | V8–V25 | 1182 |

## What changed

With this viewer address, V25-L holds 1219 card bytes. A zero margin means one extra byte, for instance a longer issuer name, would exceed the target. These experimental alternatives illustrate size tradeoffs on synthetic inputs. Only an issuer can decide whether omitting history or reducing signal fidelity is appropriate.

| Pack and sample | Original | Selected | Margin (B) | Bundle changes |
|---|---:|---:|---:|---|
| ips-full / mikko-virtanen-eu-ips | V28 (1423 B) | V25 (1167 B) | 52 | Dropped 38 laboratory result(s) older than the latest calendar day (4 recent/non-lab retained) |
| ips-eu / mikko-virtanen-eu-ips | V28 (1421 B) | V25 (1160 B) | 59 | Dropped 38 laboratory result(s) older than the latest calendar day (4 recent/non-lab retained) |
| cgm-agp / libre-14d | V33 (2005 B) | V24 (1054 B) | 165 | Dropped 2678 readings so kept readings are at least 15 minutes apart (1341 kept) |
| cgm-agp / libre-7d-exact | V31 (1699 B) | V24 (1080 B) | 139 | Dropped 1422 readings so kept readings are at least 15 minutes apart (594 kept) |
| cgm-agp / t1d-variable-14d | V29 (1556 B) | V23 (1032 B) | 187 | Dropped 2524 readings so kept readings are at least 15 minutes apart (1268 kept) |
| ecg-strip / afib | V32 (1828 B) | V25 (1178 B) | 41 | Anti-aliased 2x downsample (2x total) across 1 lead(s) from 360 Hz to 180 Hz (3600 -> 1800 samples/lead) |
| ecg-strip / av-block | V32 (1827 B) | V24 (1105 B) | 114 | Anti-aliased 2x downsample (2x total) across 1 lead(s) from 360 Hz to 180 Hz (3600 -> 1800 samples/lead) |
| ecg-strip / bigeminy | V34 (2025 B) | V24 (1064 B) | 155 | Rescaled 3600 samples across 1 lead(s) from 5 µV/unit to 10 µV/unit<br>Anti-aliased 2x downsample (2x total) across 1 lead(s) from 360 Hz to 180 Hz (3600 -> 1800 samples/lead) |
| ecg-strip / lbbb | V34 (2070 B) | V25 (1139 B) | 80 | Rescaled 3600 samples across 1 lead(s) from 5 µV/unit to 10 µV/unit<br>Anti-aliased 2x downsample (2x total) across 1 lead(s) from 360 Hz to 180 Hz (3600 -> 1800 samples/lead) |
| ecg-strip / nsr | V32 (1889 B) | V25 (1140 B) | 79 | Anti-aliased 2x downsample (2x total) across 1 lead(s) from 360 Hz to 180 Hz (3600 -> 1800 samples/lead) |
| ecg-strip / paced | V35 (2157 B) | V25 (1183 B) | 36 | Rescaled 3600 samples across 1 lead(s) from 5 µV/unit to 10 µV/unit<br>Anti-aliased 2x downsample (2x total) across 1 lead(s) from 360 Hz to 180 Hz (3600 -> 1800 samples/lead) |
| ecg-strip / stemi | V27 (1393 B) | V21 (838 B) | 381 | Anti-aliased 2x downsample (2x total) across 1 lead(s) from 250 Hz to 125 Hz (2500 -> 1250 samples/lead) |
| ecg-strip / vtach | V33 (1978 B) | V24 (1072 B) | 147 | Rescaled 3600 samples across 1 lead(s) from 5 µV/unit to 10 µV/unit<br>Anti-aliased 2x downsample (2x total) across 1 lead(s) from 360 Hz to 180 Hz (3600 -> 1800 samples/lead) |
| ecg-strip / wearable-6lead-limb | V27 (1358 B) | V23 (961 B) | 258 | Anti-aliased 2x downsample (2x total) across 2 lead(s) from 250 Hz to 125 Hz (2500 -> 1250 samples/lead) |
| cycle-log / power-tracker | V31 (1733 B) | V25 (1182 B) | 37 | Omitted 2123 dated observations or medication statements before 2026-09-02 |
| cycle-log / own-vocabulary | V32 (1850 B) | V23 (1003 B) | 216 | Omitted 1860 dated observations or medication statements before 2026-12-03 |
| cycle-log / wellness-diary | V34 (2117 B) | V21 (872 B) | 347 | Omitted 1791 dated observations or medication statements before 2026-10-12 |
| cycle-log / timestamped | V35 (2183 B) | V23 (997 B) | 222 | Omitted 970 dated observations or medication statements before 2026-10-14 |
| cycle-log / bp-twice-daily | V34 (2024 B) | V21 (838 B) | 381 | Omitted 1001 dated observations or medication statements before 2026-11-04 |
| cycle-log / med-doses | V27 (1353 B) | V20 (772 B) | 447 | Omitted 901 dated observations or medication statements before 2026-10-03 |
| cycle-log / text-tags | V32 (1808 B) | V24 (1062 B) | 157 | Omitted 1662 dated observations or medication statements before 2026-11-03 |

## Reproduction

Run `bun run cards:bench` with the generated WASM and Packs. The [per-case data](../measurements/card-shapes.json) include the alternatives and the unsigned and framed sizes. The script checks shape constraints for specialty inputs and rejects a missing patient in both modes. It uses a full 32-byte Pack hash for specialty cards, preserves embedded links, and uses the Base Pack for the generic comparison. It constructs a level L viewer QR matrix for each fitting measurement, parses the transport text and frame, and compares the decoded JSON with the selected input, including number spelling and array order.

The test issuer is issuer.example.org/x with a fixed 16-byte test salt. This measures framing overhead only. There is no live authentication or camera scan in this experiment. The results describe the listed samples. They give no size guarantee for arbitrary conformant inputs.
