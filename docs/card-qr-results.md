# QR fit across the card catalog

Of 69 example and Pack combinations, 49 fit V25-L unchanged and 69 fit with the demonstration policy available. The policy changed 20 records. All sizes include the viewer prefix in the QR calculation and 40 bytes of hash-list framing for issuer.example.org/x.

## How many fit?

| Input | Cases | V25 | V30 | V35 | V40 |
|---|---:|---:|---:|---:|---:|
| Base Pack, original | 69 | 33 | 48 | 60 | 66 |
| Selected Pack, original | 69 | 49 | 56 | 69 | 69 |
| With additions, preserved | 64 | 44 | 50 | 64 | 64 |
| After optional thinning | 69 | 69 | 69 | 69 | 69 |

## By family

The EU IPS row reuses an IPS record with a regional Pack. The generic controls carry no specialty claim. The additions column covers a patient extension plus a local coding first where a suitable concept exists. Those variants use open issuance without thinning.

| Pack | Cases | Original QR | With additions | Original fits V25 | Changed | Selected QR | Largest selected (B) |
|---|---:|---|---|---:|---:|---|---:|
| Base | 5 | V12–V20 | — | 5 | 0 | V12–V20 | 751 |
| ips-full | 6 | V15–V27 | V16–V27 | 5 | 1 | V15–V24 | 1102 |
| ips-eu | 1 | V27 | V27 | 0 | 1 | V24 | 1096 |
| bp-smbp | 4 | V15–V23 | V15–V23 | 4 | 0 | V15–V23 | 1000 |
| cgm-agp | 5 | V17–V33 | V18–V33 | 2 | 3 | V17–V24 | 1047 |
| dental-chart | 4 | V13–V16 | V13–V16 | 4 | 0 | V13–V16 | 490 |
| ecg-strip | 9 | V24–V34 | V24–V34 | 1 | 8 | V21–V25 | 1175 |
| eye-exam | 6 | V9–V22 | V10–V23 | 6 | 0 | V9–V22 | 924 |
| growth-chart | 4 | V9–V15 | V10–V15 | 4 | 0 | V9–V15 | 432 |
| insurance-card | 5 | V10–V22 | V10–V22 | 5 | 0 | V10–V22 | 901 |
| cycle-log | 20 | V8–V35 | V8–V35 | 13 | 7 | V8–V25 | 1185 |

## What changed

With this viewer address, V25-L holds 1219 card bytes. A zero margin means one extra byte, for instance a longer issuer name, would exceed the target. These experimental alternatives illustrate size tradeoffs on synthetic inputs. Only an issuer can decide whether omitting history or reducing signal fidelity is appropriate.

| Pack and sample | Original | Selected | Margin (B) | Bundle changes |
|---|---:|---:|---:|---|
| ips-full / mikko-virtanen-eu-ips | V27 (1363 B) | V24 (1102 B) | 117 | Dropped 38 laboratory result(s) older than the latest calendar day (4 recent/non-lab retained) |
| ips-eu / mikko-virtanen-eu-ips | V27 (1361 B) | V24 (1096 B) | 123 | Dropped 38 laboratory result(s) older than the latest calendar day (4 recent/non-lab retained) |
| cgm-agp / libre-14d | V33 (1927 B) | V23 (1034 B) | 185 | Dropped 2678 readings so kept readings are at least 15 minutes apart (1341 kept) |
| cgm-agp / libre-7d-exact | V30 (1647 B) | V24 (1047 B) | 172 | Dropped 1422 readings so kept readings are at least 15 minutes apart (594 kept) |
| cgm-agp / t1d-variable-14d | V28 (1430 B) | V23 (1020 B) | 199 | Dropped 2524 readings so kept readings are at least 15 minutes apart (1268 kept) |
| ecg-strip / afib | V31 (1684 B) | V24 (1073 B) | 146 | Anti-aliased 2x downsample (2x total) across 1 lead(s) from 360 Hz to 180 Hz (3600 -> 1800 samples/lead) |
| ecg-strip / av-block | V31 (1726 B) | V23 (1038 B) | 181 | Anti-aliased 2x downsample (2x total) across 1 lead(s) from 360 Hz to 180 Hz (3600 -> 1800 samples/lead) |
| ecg-strip / bigeminy | V32 (1886 B) | V25 (1175 B) | 44 | Anti-aliased 2x downsample (2x total) across 1 lead(s) from 360 Hz to 180 Hz (3600 -> 1800 samples/lead) |
| ecg-strip / lbbb | V33 (1986 B) | V24 (1088 B) | 131 | Rescaled 3600 samples across 1 lead(s) from 5 µV/unit to 10 µV/unit<br>Anti-aliased 2x downsample (2x total) across 1 lead(s) from 360 Hz to 180 Hz (3600 -> 1800 samples/lead) |
| ecg-strip / nsr | V31 (1754 B) | V24 (1081 B) | 138 | Anti-aliased 2x downsample (2x total) across 1 lead(s) from 360 Hz to 180 Hz (3600 -> 1800 samples/lead) |
| ecg-strip / paced | V34 (2010 B) | V24 (1118 B) | 101 | Rescaled 3600 samples across 1 lead(s) from 5 µV/unit to 10 µV/unit<br>Anti-aliased 2x downsample (2x total) across 1 lead(s) from 360 Hz to 180 Hz (3600 -> 1800 samples/lead) |
| ecg-strip / stemi | V27 (1362 B) | V21 (821 B) | 398 | Anti-aliased 2x downsample (2x total) across 1 lead(s) from 250 Hz to 125 Hz (2500 -> 1250 samples/lead) |
| ecg-strip / vtach | V33 (1908 B) | V23 (1017 B) | 202 | Rescaled 3600 samples across 1 lead(s) from 5 µV/unit to 10 µV/unit<br>Anti-aliased 2x downsample (2x total) across 1 lead(s) from 360 Hz to 180 Hz (3600 -> 1800 samples/lead) |
| cycle-log / power-tracker | V30 (1605 B) | V24 (1047 B) | 172 | Omitted 1378 dated observations or medication statements before 2026-06-04 |
| cycle-log / own-vocabulary | V32 (1824 B) | V22 (935 B) | 284 | Omitted 1677 dated observations or medication statements before 2026-11-03 |
| cycle-log / wellness-diary | V33 (2004 B) | V21 (836 B) | 383 | Omitted 1791 dated observations or medication statements before 2026-10-12 |
| cycle-log / timestamped | V35 (2169 B) | V21 (852 B) | 367 | Omitted 970 dated observations or medication statements before 2026-10-14 |
| cycle-log / bp-twice-daily | V33 (1999 B) | V25 (1185 B) | 34 | Omitted 673 dated observations or medication statements before 2026-08-06 |
| cycle-log / med-doses | V27 (1334 B) | V22 (928 B) | 291 | Omitted 588 dated observations or medication statements before 2026-07-05 |
| cycle-log / text-tags | V32 (1793 B) | V25 (1125 B) | 94 | Omitted 1138 dated observations or medication statements before 2026-08-05 |

## Reproduction

Run `bun run cards:bench` with the generated WASM and Packs. The [per-case data](../measurements/card-shapes.json) include the alternatives and the unsigned and framed sizes. The script checks shape constraints for specialty inputs and rejects a missing patient in both modes. It uses a full 32-byte Pack hash for specialty cards, preserves embedded links, and uses the Base Pack for the generic comparison. It constructs a level L viewer QR matrix for each fitting measurement, parses the transport text and frame, and compares the decoded JSON with the selected input, including number spelling and array order.

The test issuer is issuer.example.org/x with a fixed 16-byte test salt. This measures framing overhead only. There is no live authentication or camera scan in this experiment. The results describe the listed samples. They give no size guarantee for arbitrary conformant inputs.
