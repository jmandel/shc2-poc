# QR fit across the card catalog

Of 92 example and Pack combinations, 71 fit V25-L unchanged and 92 fit with the demonstration policy available. The policy changed 21 records. All sizes include the viewer prefix in the QR calculation and 40 bytes of hash-list framing in the card.

## How many fit?

| Input | Cases | V25 | V30 | V35 | V40 |
|---|---:|---:|---:|---:|---:|
| Base Pack, original | 92 | 38 | 59 | 78 | 85 |
| Selected Pack, original | 92 | 71 | 77 | 91 | 92 |
| With additions, preserved | 87 | 66 | 72 | 86 | 87 |
| After optional thinning | 92 | 92 | 92 | 92 | 92 |

## By family

The EU IPS row reuses an IPS record with a regional Pack. The generic controls carry no specialty claim. The additions column covers a patient extension plus a local coding first where a suitable concept exists. Those variants use open issuance without thinning.

| Pack | Cases | Original QR | With additions | Original fits V25 | Changed | Selected QR | Largest selected (B) |
|---|---:|---|---|---:|---:|---|---:|
| a0-baseline | 5 | V13–V23 | — | 5 | 0 | V13–V23 | 958 |
| ips-full | 6 | V16–V29 | V16–V29 | 5 | 1 | V16–V25 | 1145 |
| ips-eu | 1 | V29 | V29 | 0 | 1 | V25 | 1213 |
| adi-polst | 5 | V11–V24 | V12–V24 | 5 | 0 | V11–V24 | 1082 |
| bp-smbp | 4 | V15–V24 | V16–V24 | 4 | 0 | V15–V24 | 1050 |
| cgm-agp | 5 | V18–V33 | V18–V34 | 2 | 3 | V18–V24 | 1081 |
| cied-implant | 4 | V12–V21 | V13–V22 | 4 | 0 | V12–V21 | 858 |
| dental-chart | 4 | V13–V16 | V14–V16 | 4 | 0 | V13–V16 | 501 |
| ecg-strip | 9 | V27–V35 | V27–V35 | 0 | 9 | V21–V25 | 1182 |
| eye-exam | 6 | V9–V25 | V10–V25 | 6 | 0 | V9–V25 | 1134 |
| genetic-pedigree | 4 | V11–V22 | V11–V22 | 4 | 0 | V11–V22 | 901 |
| growth-chart | 4 | V9–V15 | V10–V16 | 4 | 0 | V9–V15 | 467 |
| insurance-card | 5 | V10–V22 | V10–V23 | 5 | 0 | V10–V22 | 943 |
| oncology-mcode | 5 | V11–V22 | V11–V22 | 5 | 0 | V11–V22 | 906 |
| pgx-cpic | 5 | V11–V17 | V12–V17 | 5 | 0 | V11–V17 | 560 |
| cycle-log | 20 | V8–V36 | V9–V36 | 13 | 7 | V8–V25 | 1219 |

## What changed

With this viewer address, V25-L holds 1219 card bytes. A zero margin means one extra byte, for instance a longer issuer name, would exceed the target. These experimental alternatives illustrate size tradeoffs on synthetic inputs. Only an issuer can decide whether omitting history or reducing signal fidelity is appropriate.

| Pack and sample | Original | Selected | Margin (B) | Bundle changes |
|---|---:|---:|---:|---|
| ips-full / mikko-virtanen-eu-ips | V29 (1487 B) | V25 (1145 B) | 74 | Kept 9 latest vaccine dose(s), dropped 11 earlier repeat dose(s)<br>Dropped 38 laboratory result(s) older than the latest calendar day (4 recent/non-lab retained) |
| ips-eu / mikko-virtanen-eu-ips | V29 (1483 B) | V25 (1213 B) | 6 | Dropped 38 laboratory result(s) older than the latest calendar day (4 recent/non-lab retained) |
| cgm-agp / libre-14d | V33 (2005 B) | V24 (1056 B) | 163 | Dropped 2678 readings so kept readings are at least 15 minutes apart (1341 kept) |
| cgm-agp / libre-7d-exact | V31 (1698 B) | V24 (1081 B) | 138 | Dropped 1422 readings so kept readings are at least 15 minutes apart (594 kept) |
| cgm-agp / t1d-variable-14d | V29 (1556 B) | V23 (1033 B) | 186 | Dropped 2524 readings so kept readings are at least 15 minutes apart (1268 kept) |
| ecg-strip / afib | V32 (1825 B) | V25 (1174 B) | 45 | Anti-aliased 2x downsample (2x total) across 1 lead(s) from 360 Hz to 180 Hz (3600 -> 1800 samples/lead) |
| ecg-strip / av-block | V32 (1825 B) | V24 (1103 B) | 116 | Anti-aliased 2x downsample (2x total) across 1 lead(s) from 360 Hz to 180 Hz (3600 -> 1800 samples/lead) |
| ecg-strip / bigeminy | V34 (2024 B) | V24 (1061 B) | 158 | Rescaled 3600 samples across 1 lead(s) from 5 µV/unit to 10 µV/unit<br>Anti-aliased 2x downsample (2x total) across 1 lead(s) from 360 Hz to 180 Hz (3600 -> 1800 samples/lead) |
| ecg-strip / lbbb | V34 (2067 B) | V25 (1135 B) | 84 | Rescaled 3600 samples across 1 lead(s) from 5 µV/unit to 10 µV/unit<br>Anti-aliased 2x downsample (2x total) across 1 lead(s) from 360 Hz to 180 Hz (3600 -> 1800 samples/lead) |
| ecg-strip / nsr | V32 (1886 B) | V25 (1136 B) | 83 | Anti-aliased 2x downsample (2x total) across 1 lead(s) from 360 Hz to 180 Hz (3600 -> 1800 samples/lead) |
| ecg-strip / paced | V35 (2156 B) | V25 (1182 B) | 37 | Rescaled 3600 samples across 1 lead(s) from 5 µV/unit to 10 µV/unit<br>Anti-aliased 2x downsample (2x total) across 1 lead(s) from 360 Hz to 180 Hz (3600 -> 1800 samples/lead) |
| ecg-strip / stemi | V27 (1391 B) | V21 (836 B) | 383 | Anti-aliased 2x downsample (2x total) across 1 lead(s) from 250 Hz to 125 Hz (2500 -> 1250 samples/lead) |
| ecg-strip / vtach | V33 (1974 B) | V24 (1068 B) | 151 | Rescaled 3600 samples across 1 lead(s) from 5 µV/unit to 10 µV/unit<br>Anti-aliased 2x downsample (2x total) across 1 lead(s) from 360 Hz to 180 Hz (3600 -> 1800 samples/lead) |
| ecg-strip / wearable-6lead-limb | V27 (1353 B) | V23 (956 B) | 263 | Anti-aliased 2x downsample (2x total) across 2 lead(s) from 250 Hz to 125 Hz (2500 -> 1250 samples/lead) |
| cycle-log / power-tracker | V31 (1773 B) | V24 (1119 B) | 100 | Omitted 1378 dated observations or medication statements before 2026-06-04 |
| cycle-log / own-vocabulary | V32 (1880 B) | V23 (954 B) | 265 | Omitted 1677 dated observations or medication statements before 2026-11-03 |
| cycle-log / wellness-diary | V34 (2122 B) | V21 (878 B) | 341 | Omitted 1791 dated observations or medication statements before 2026-10-12 |
| cycle-log / timestamped | V36 (2256 B) | V22 (919 B) | 300 | Omitted 970 dated observations or medication statements before 2026-10-14 |
| cycle-log / bp-twice-daily | V34 (2057 B) | V25 (1219 B) | 0 | Omitted 673 dated observations or medication statements before 2026-08-06 |
| cycle-log / med-doses | V27 (1379 B) | V22 (952 B) | 267 | Omitted 588 dated observations or medication statements before 2026-07-05 |
| cycle-log / text-tags | V32 (1821 B) | V25 (1144 B) | 75 | Omitted 1138 dated observations or medication statements before 2026-08-05 |

## Reproduction

Run `bun run cards:bench` with the generated WASM and Packs. The [per-case data](../measurements/card-shapes.json) include the alternatives and the unsigned and framed sizes. The script checks shape constraints for specialty inputs and rejects a missing patient in both modes. It uses a full 32-byte Pack hash for specialty cards, preserves embedded links, and uses the Base Pack for the generic comparison. It constructs a level L viewer QR matrix for each fitting measurement, parses the transport text and frame, and compares the decoded JSON with the selected input, including number spelling and array order.

The test issuer is issuer.example.org/x with a fixed 16-byte test salt. This measures framing overhead only. There is no live authentication or camera scan in this experiment. The results describe the listed samples. They give no size guarantee for arbitrary conformant inputs.
