# Dominance: b-final vs 77781f1 (cards at QR Version ≤ 35 in 77781f1)

**FAIL**: 56 of 10409 cards need a bigger QR code (or fail) in b-final.

| Pack | Sample | Perturbation | Mode | Bytes | QR version | Why |
|---|---|---|---|---|---|---|
| a0-baseline | immunization-4doses | meta-source | verbatim | 414 → 416 | 14 → 15 | bigger |
| a0-baseline | ips-with-urls | narrative-additional | compact | 540 → 543 | 16 → 17 | bigger |
| cycle-log | smart-cup-hmb | (none) | verbatim | 536 → 548 | 16 → 17 | bigger |
| cycle-log | vitals-follow-up | (none) | verbatim | 870 → 891 | 21 → 22 | bigger |
| cycle-log | perimenopause | bundle-meta-lastUpdated | verbatim | 1037 → 1046 | 23 → 24 | bigger |
| cycle-log | offline-displays | bundle-meta-lastUpdated | verbatim | 805 → 812 | 20 → 21 | bigger |
| cycle-log | own-vocabulary | bundle-signature | verbatim | 1884 → 1900 | 32 → 33 | bigger |
| cycle-log | med-doses | bundle-signature | verbatim | 1767 → 1817 | 31 → 32 | bigger |
| cycle-log | smart-cup-hmb | bundle-type-swap | verbatim | 538 → 549 | 16 → 17 | bigger |
| cycle-log | vitals-follow-up | bundle-type-swap | verbatim | 873 → 893 | 21 → 22 | bigger |
| cycle-log | power-tracker | coding-system-oid | verbatim | 2001 → 2011 | 33 → 34 | bigger |
| cycle-log | pcos | coding-system-oid | verbatim | 669 → 679 | 18 → 19 | bigger |
| cycle-log | vitals-follow-up | coding-system-oid | verbatim | 1280 → 1344 | 26 → 27 | bigger |
| cycle-log | offline-displays | coding-system-oid | verbatim | 1282 → 1322 | 26 → 27 | bigger |
| cycle-log | own-vocabulary | coding-version | verbatim | 1880 → 1900 | 32 → 33 | bigger |
| cycle-log | med-doses | coding-version | verbatim | 1753 → 1807 | 31 → 32 | bigger |
| cycle-log | own-vocabulary | date-to-datetime | verbatim | 1878 → 1892 | 32 → 33 | bigger |
| cycle-log | med-doses | date-to-datetime | verbatim | 1738 → 1792 | 31 → 32 | bigger |
| cycle-log | med-doses | datetime-to-date | verbatim | 1181 → 1240 | 25 → 26 | bigger |
| cycle-log | own-vocabulary | decimal-extra-digit | verbatim | 2109 → 2129 | 34 → 35 | bigger |
| cycle-log | smart-cup-hmb | decimal-extra-digit | verbatim | 590 → 601 | 17 → 18 | bigger |
| cycle-log | vitals-follow-up | decimal-extra-digit | verbatim | 1205 → 1227 | 25 → 26 | bigger |
| cycle-log | smart-cup-hmb | entries-reversed | verbatim | 935 → 976 | 22 → 23 | bigger |
| cycle-log | vitals-follow-up | entries-reversed | verbatim | 1360 → 1426 | 27 → 28 | bigger |
| cycle-log | med-doses | entries-reversed | verbatim | 1888 → 1943 | 32 → 33 | bigger |
| cycle-log | offline-displays | entries-reversed | verbatim | 1310 → 1345 | 26 → 27 | bigger |
| cycle-log | perimenopause | extra-name-first | verbatim | 1031 → 1044 | 23 → 24 | bigger |
| cycle-log | perimenopause | extra-name-first | verbatim | 1031 → 1044 | 23 → 24 | bigger |
| cycle-log | smart-cup-hmb | extra-name-first | verbatim | 541 → 554 | 16 → 17 | bigger |
| cycle-log | smart-cup-hmb | extra-name-first | verbatim | 541 → 554 | 16 → 17 | bigger |
| cycle-log | vitals-follow-up | extra-name-first | verbatim | 876 → 896 | 21 → 22 | bigger |
| cycle-log | vitals-follow-up | extra-name-first | verbatim | 876 → 896 | 21 → 22 | bigger |
| cycle-log | smart-cup-hmb | keys-reversed | verbatim | 536 → 548 | 16 → 17 | bigger |
| cycle-log | vitals-follow-up | keys-reversed | verbatim | 870 → 891 | 21 → 22 | bigger |
| cycle-log | smart-cup-hmb | patient-last | verbatim | 775 → 810 | 20 → 21 | bigger |
| cycle-log | offline-displays | patient-last | verbatim | 1110 → 1141 | 24 → 25 | bigger |
| cycle-log | smart-cup-hmb | pretty-printed | verbatim | 536 → 548 | 16 → 17 | bigger |
| cycle-log | vitals-follow-up | pretty-printed | verbatim | 870 → 891 | 21 → 22 | bigger |
| cycle-log | perimenopause | refs-display | verbatim | 1035 → 1047 | 23 → 24 | bigger |
| cycle-log | combined-pill | refs-display | verbatim | 413 → 415 | 14 → 15 | bigger |
| cycle-log | offline-displays | refs-display | verbatim | 808 → 818 | 20 → 21 | bigger |
| cycle-log | vitals-follow-up | reverse-component | verbatim | 870 → 891 | 21 → 22 | bigger |
| cycle-log | perimenopause | unicode-names | verbatim | 1027 → 1041 | 23 → 24 | bigger |
| cycle-log | smart-cup-hmb | unicode-names | verbatim | 538 → 550 | 16 → 17 | bigger |
| cycle-log | vitals-follow-up | unicode-names | verbatim | 873 → 894 | 21 → 22 | bigger |
| dental-chart | caries-recall | coding-reversed | verbatim | 971 → 1044 | 23 → 24 | bigger |
| dental-chart | restorative-implants | coding-reversed | verbatim | 1016 → 1101 | 23 → 24 | bigger |
| dental-chart | stage3-periodontitis | coding-reversed | verbatim | 1043 → 1125 | 24 → 25 | bigger |
| insurance-card | minimal-pharmacy-card | cc-text-absent | compact | 150 → 152 | 8 → 9 | bigger |
| insurance-card | minimal-pharmacy-card | coding-reversed | compact | 150 → 153 | 8 → 9 | bigger |
| insurance-card | minimal-pharmacy-card | extra-identifier-first | compact | 187 → 190 | 9 → 10 | bigger |
| insurance-card | minimal-pharmacy-card | extra-name-first | compact | 151 → 155 | 8 → 9 | bigger |
| insurance-card | hdhp-hsa-individual | meta-profile-versioned | compact | 539 → 545 | 16 → 17 | bigger |
| insurance-card | minimal-pharmacy-card | meta-versionId | compact | 151 → 157 | 8 → 9 | bigger |
| ips-full | ed-trauma-transfer | ids-numeric | verbatim | 671 → 672 | 18 → 19 | bigger |
| pgx-cpic | high-risk-multi | coding-version | verbatim | 1024 → 1046 | 23 → 24 | bigger |
