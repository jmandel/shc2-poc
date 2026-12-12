# Rigidity: b-full vs 77781f1

Correctness failures: 336 -> 292.

Fixed (status | perturbation | pack | mode):

- mismatch | entries-shuffled (test) | insurance-card | compact (3 samples)
- mismatch | patient-last (test) | insurance-card | compact (5 samples)
- mismatch | entries-reversed (test) | insurance-card | compact (2 samples)
- mismatch | bundle-searchset (test) | cycle-log | verbatim (17 samples)
- mismatch | bundle-searchset (test) | cycle-log | compact (17 samples)
- mismatch | coding-userSelected (test) | cycle-log | compact (1 samples)

New failures:

- mismatch | element-ids (test) | cycle-log | verbatim (1 samples)
- mismatch | element-ids (test) | cycle-log | compact (1 samples)

Unperturbed samples, verbatim: 211,539 B -> 211,959 B (+0.2%).
Unperturbed samples, compact: 213,335 B -> 209,075 B (-2.0%).

Rigidity cost (Δ % vs control/sample) per cell, largest changes first:

| perturbation | pack | mode | before | after | change (pp) |
|---|---|---|---:|---:|---:|
| coding-duplicate | dental-chart | compact | +1428.2% | +253.6% | -1174.6 |
| coding-local-last | dental-chart | compact | +1300.3% | +339.6% | -960.7 |
| display-synonym | dental-chart | compact | +1046.3% | +273.8% | -772.5 |
| display-lowercase | dental-chart | compact | +994.1% | +234.4% | -759.6 |
| display-uppercase | dental-chart | compact | +1013.2% | +316.0% | -697.2 |
| element-ids | dental-chart | compact | +1414.3% | +746.3% | -668.1 |
| display-absent | dental-chart | compact | +656.0% | +49.0% | -606.9 |
| element-ids | dental-chart | verbatim | +852.0% | +456.5% | -395.5 |
| coding-userSelected | dental-chart | compact | +435.7% | +42.2% | -393.5 |
| coding-userSelected | dental-chart | verbatim | +380.4% | +42.3% | -338.2 |
| cc-text-from-display | dental-chart | compact | +400.6% | +68.9% | -331.7 |
| display-uppercase | dental-chart | verbatim | +489.2% | +170.3% | -318.9 |
| coding-local-last | dental-chart | verbatim | +431.2% | +182.1% | -249.0 |
| decimal-extra-digit | dental-chart | compact | +363.0% | +129.1% | -233.9 |
| element-ids | pgx-cpic | verbatim | +839.0% | +628.8% | -210.2 |
| coding-duplicate | dental-chart | verbatim | +330.7% | +125.9% | -204.8 |
| reverse-component | dental-chart | compact | +287.2% | +92.4% | -194.8 |
| element-ids | pgx-cpic | compact | +803.2% | +616.0% | -187.2 |
| display-absent | dental-chart | verbatim | +231.3% | +47.7% | -183.7 |
| display-synonym | dental-chart | verbatim | +317.5% | +138.3% | -179.2 |
| coding-userSelected | pgx-cpic | verbatim | +589.6% | +414.0% | -175.7 |
| coding-userSelected | pgx-cpic | compact | +563.3% | +404.4% | -159.0 |
| ids-uuid | cycle-log | verbatim | +2347.5% | +2203.3% | -144.2 |
| coding-reversed | dental-chart | compact | +303.3% | +162.1% | -141.3 |
| reverse-component | dental-chart | verbatim | +160.2% | +25.8% | -134.4 |
| display-lowercase | dental-chart | verbatim | +237.5% | +112.1% | -125.3 |
| cc-text-from-display | dental-chart | verbatim | +147.6% | +26.9% | -120.8 |
| refs-urn-uuid | cycle-log | verbatim | +1761.8% | +1643.2% | -118.6 |
| refs-urn-uuid | dental-chart | verbatim | +323.6% | +214.8% | -108.8 |
| decimal-extra-digit | dental-chart | verbatim | +152.7% | +48.5% | -104.2 |
| coding-local-last | pgx-cpic | verbatim | +518.8% | +439.5% | -79.3 |
| display-uppercase | ips-eu | compact | +119.3% | +196.9% | +77.6 |
| coding-duplicate | pgx-cpic | verbatim | +447.9% | +372.2% | -75.8 |
| meta-source | cycle-log | verbatim | +1135.4% | +1065.3% | -70.1 |
| meta-source | cycle-log | compact | +993.1% | +1063.0% | +69.9 |
| display-uppercase | ips-full | compact | +113.3% | +183.0% | +69.6 |
| display-synonym | pgx-cpic | verbatim | +454.5% | +386.4% | -68.1 |
| coding-local-last | pgx-cpic | compact | +494.0% | +429.4% | -64.6 |
| coding-duplicate | pgx-cpic | compact | +426.0% | +362.9% | -63.1 |
| display-synonym | pgx-cpic | compact | +432.4% | +377.1% | -55.3 |
| display-lowercase | pgx-cpic | verbatim | +416.9% | +363.3% | -53.6 |
| display-absent | pgx-cpic | verbatim | +407.3% | +357.2% | -50.1 |
| element-ids | cgm-agp | compact | +958.1% | +910.7% | -47.3 |
| meta-source | dental-chart | compact | +215.0% | +261.8% | +46.8 |
| meta-lastUpdated | cycle-log | compact | +589.8% | +635.8% | +46.0 |
| element-ids | cgm-agp | verbatim | +949.8% | +905.8% | -44.1 |
| meta-lastUpdated | cycle-log | verbatim | +679.3% | +637.1% | -42.2 |
| display-lowercase | pgx-cpic | compact | +396.2% | +354.2% | -42.1 |
| display-lowercase | ips-eu | compact | +13.1% | +53.9% | +40.8 |
| display-uppercase | pgx-cpic | verbatim | +510.7% | +469.9% | -40.8 |
| element-ids | genetic-pedigree | verbatim | +70.2% | +29.6% | -40.7 |
| coding-system-oid | dental-chart | compact | +170.1% | +210.2% | +40.1 |
| element-ids | genetic-pedigree | compact | +70.2% | +30.1% | -40.1 |
| display-synonym | ips-eu | compact | +8.0% | +46.9% | +38.9 |
| display-absent | pgx-cpic | compact | +387.0% | +348.3% | -38.7 |
| coding-userSelected | genetic-pedigree | verbatim | +48.1% | +10.0% | -38.1 |
| coding-userSelected | genetic-pedigree | compact | +47.9% | +10.0% | -37.8 |
| meta-profile-absent | ips-eu | verbatim | +38.7% | +1.6% | -37.1 |
| display-absent | ips-eu | compact | +2.7% | +39.7% | +37.0 |
| reverse-entry | ips-eu | compact | +1.0% | +37.7% | +36.7 |
| meta-profile-absent | pgx-cpic | verbatim | +48.6% | +12.0% | -36.7 |
| cc-text-absent | ips-full | compact | -11.9% | +24.1% | +36.0 |
| patient-first | ips-eu | verbatim | +36.0% | +0.1% | -36.0 |
| element-ids | ips-eu | compact | +133.4% | +169.0% | +35.6 |
| display-lowercase | ips-full | compact | +10.0% | +45.4% | +35.5 |
| display-synonym | ips-full | compact | +8.9% | +43.9% | +35.0 |
| meta-profile-absent | ips-full | verbatim | +37.3% | +2.6% | -34.7 |
| cc-text-absent | bp-smbp | verbatim | +31.9% | -2.6% | -34.6 |
| patient-first | ips-full | verbatim | +34.5% | +0.0% | -34.5 |
| meta-profile-absent | pgx-cpic | compact | +40.4% | +6.3% | -34.1 |
| reverse-entry | ips-full | compact | +0.8% | +34.1% | +33.2 |
| display-absent | ips-full | compact | +2.6% | +35.7% | +33.1 |
| element-ids | insurance-card | compact | +109.3% | +76.8% | -32.6 |
| element-ids | eye-exam | compact | +143.0% | +110.6% | -32.4 |
| element-ids | growth-chart | compact | +150.3% | +118.7% | -31.6 |
| ids-uuid | eye-exam | verbatim | +168.7% | +200.0% | +31.3 |
| element-ids | insurance-card | verbatim | +108.4% | +77.1% | -31.3 |
| meta-profile-absent | dental-chart | compact | +46.5% | +15.6% | -30.9 |
| element-ids | growth-chart | verbatim | +140.2% | +109.9% | -30.3 |
| refs-absolute | cycle-log | verbatim | +286.6% | +256.6% | -30.0 |
