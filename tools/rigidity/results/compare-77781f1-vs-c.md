# Rigidity: c vs 77781f1

Correctness failures: 336 -> 0.

Fixed (status | perturbation | pack | mode):

- number_form | decimal-trailing-zero (test) | a0-baseline | verbatim (1 samples)
- number_form | decimal-exponent (test) | a0-baseline | verbatim (1 samples)
- number_form | decimal-trailing-zero (test) | ips-full | verbatim (5 samples)
- number_form | decimal-exponent (test) | ips-full | verbatim (5 samples)
- mismatch | refs-contained (test) | ips-full | verbatim (4 samples)
- mismatch | refs-contained (test) | ips-full | compact (4 samples)
- number_form | decimal-trailing-zero (test) | a0-baseline@ips-full | verbatim (5 samples)
- number_form | decimal-exponent (test) | a0-baseline@ips-full | verbatim (5 samples)
- mismatch | refs-contained (test) | a0-baseline@ips-full | verbatim (4 samples)
- mismatch | refs-contained (test) | a0-baseline@ips-full | compact (4 samples)
- mismatch | refs-contained (test) | ips-eu | verbatim (1 samples)
- mismatch | refs-contained (test) | ips-eu | compact (1 samples)
- number_form | decimal-trailing-zero (test) | ips-eu | verbatim (1 samples)
- number_form | decimal-exponent (test) | ips-eu | verbatim (1 samples)
- number_form | decimal-exponent (test) | bp-smbp | verbatim (4 samples)
- number_form | decimal-exponent (test) | a0-baseline@bp-smbp | verbatim (4 samples)
- number_form | decimal-exponent (test) | cgm-agp | verbatim (5 samples)
- number_form | decimal-exponent (test) | a0-baseline@cgm-agp | verbatim (5 samples)
- mismatch | refs-contained (test) | cied-implant | verbatim (1 samples)
- mismatch | refs-contained (test) | cied-implant | compact (1 samples)
- number_form | decimal-trailing-zero (test) | cied-implant | verbatim (3 samples)
- number_form | decimal-exponent (test) | cied-implant | verbatim (4 samples)
- mismatch | refs-contained (test) | a0-baseline@cied-implant | verbatim (1 samples)
- mismatch | refs-contained (test) | a0-baseline@cied-implant | compact (1 samples)
- number_form | decimal-trailing-zero (test) | a0-baseline@cied-implant | verbatim (3 samples)
- number_form | decimal-exponent (test) | a0-baseline@cied-implant | verbatim (4 samples)
- number_form | decimal-trailing-zero (test) | dental-chart | verbatim (4 samples)
- number_form | decimal-exponent (test) | dental-chart | verbatim (4 samples)
- number_form | decimal-trailing-zero (test) | a0-baseline@dental-chart | verbatim (4 samples)
- number_form | decimal-exponent (test) | a0-baseline@dental-chart | verbatim (4 samples)
- number_form | decimal-trailing-zero (test) | eye-exam | verbatim (6 samples)
- number_form | decimal-exponent (test) | eye-exam | verbatim (6 samples)
- number_form | decimal-trailing-zero (test) | a0-baseline@eye-exam | verbatim (6 samples)
- number_form | decimal-exponent (test) | a0-baseline@eye-exam | verbatim (6 samples)
- number_form | decimal-exponent (test) | genetic-pedigree | verbatim (4 samples)
- number_form | decimal-exponent (test) | a0-baseline@genetic-pedigree | verbatim (4 samples)
- number_form | decimal-trailing-zero (test) | growth-chart | verbatim (4 samples)
- number_form | decimal-exponent (test) | growth-chart | verbatim (4 samples)
- number_form | decimal-trailing-zero (test) | a0-baseline@growth-chart | verbatim (4 samples)
- number_form | decimal-exponent (test) | a0-baseline@growth-chart | verbatim (4 samples)
- mismatch | entries-shuffled (test) | insurance-card | compact (3 samples)
- mismatch | patient-last (test) | insurance-card | compact (5 samples)
- number_form | decimal-exponent (test) | insurance-card | verbatim (4 samples)
- mismatch | entries-reversed (test) | insurance-card | compact (2 samples)
- number_form | decimal-exponent (test) | a0-baseline@insurance-card | verbatim (4 samples)
- number_form | decimal-exponent (test) | oncology-mcode | verbatim (3 samples)
- number_form | decimal-exponent (test) | a0-baseline@oncology-mcode | verbatim (3 samples)
- decode_error | coding-userSelected (test) | cycle-log | verbatim (19 samples)
- decode_error | coding-userSelected (test) | cycle-log | compact (18 samples)
- number_form | decimal-trailing-zero (test) | cycle-log | verbatim (12 samples)
- number_form | decimal-exponent (test) | cycle-log | verbatim (18 samples)
- decode_error | element-ids (test) | cycle-log | verbatim (19 samples)
- decode_error | element-ids (test) | cycle-log | compact (19 samples)
- mismatch | bundle-searchset (test) | cycle-log | verbatim (17 samples)
- mismatch | bundle-searchset (test) | cycle-log | compact (17 samples)
- mismatch | coding-userSelected (test) | cycle-log | compact (1 samples)
- number_form | decimal-trailing-zero (test) | a0-baseline@cycle-log | verbatim (12 samples)
- number_form | decimal-exponent (test) | a0-baseline@cycle-log | verbatim (18 samples)

Unperturbed samples, verbatim: 211,539 B -> 75,974 B (-64.1%).
Unperturbed samples, compact: 213,335 B -> 74,411 B (-65.1%).

Rigidity cost (Δ % vs control/sample) per cell, largest changes first:

| perturbation | pack | mode | before | after | change (pp) |
|---|---|---|---:|---:|---:|
| coding-duplicate | dental-chart | compact | +1428.2% | +43.8% | -1384.4 |
| display-uppercase | dental-chart | compact | +1013.2% | +38.9% | -974.4 |
| coding-local-last | dental-chart | compact | +1300.3% | +333.1% | -967.2 |
| display-lowercase | dental-chart | compact | +994.1% | +37.8% | -956.3 |
| display-synonym | dental-chart | compact | +1046.3% | +262.9% | -783.4 |
| element-ids | dental-chart | compact | +1414.3% | +781.2% | -633.1 |
| display-absent | dental-chart | compact | +656.0% | +45.6% | -610.4 |
| coding-userSelected | pgx-cpic | verbatim | +589.6% | +41.9% | -547.8 |
| element-ids | pgx-cpic | verbatim | +839.0% | +314.3% | -524.7 |
| coding-userSelected | pgx-cpic | compact | +563.3% | +41.5% | -521.8 |
| element-ids | pgx-cpic | compact | +803.2% | +316.4% | -486.8 |
| display-uppercase | pgx-cpic | verbatim | +510.7% | +55.8% | -454.9 |
| display-uppercase | dental-chart | verbatim | +489.2% | +35.0% | -454.2 |
| entries-shuffled | cgm-agp | verbatim | +672.7% | +228.4% | -444.3 |
| display-uppercase | pgx-cpic | compact | +487.0% | +55.3% | -431.7 |
| coding-duplicate | pgx-cpic | verbatim | +447.9% | +40.3% | -407.6 |
| coding-userSelected | dental-chart | compact | +435.7% | +37.6% | -398.1 |
| refs-relative | cgm-agp | verbatim | +398.2% | +5.6% | -392.6 |
| refs-absolute | cgm-agp | verbatim | +397.7% | +5.6% | -392.1 |
| coding-duplicate | pgx-cpic | compact | +426.0% | +39.8% | -386.2 |
| display-lowercase | pgx-cpic | verbatim | +416.9% | +47.2% | -369.6 |
| cc-text-from-display | dental-chart | compact | +400.6% | +42.7% | -357.9 |
| display-absent | pgx-cpic | verbatim | +407.3% | +54.9% | -352.4 |
| display-lowercase | pgx-cpic | compact | +396.2% | +46.7% | -349.5 |
| coding-userSelected | dental-chart | verbatim | +380.4% | +36.5% | -343.9 |
| display-absent | pgx-cpic | compact | +387.0% | +54.2% | -332.7 |
| element-ids | cycle-log | verbatim | +96.6% | +420.3% | +323.8 |
| element-ids | cycle-log | compact | +128.9% | +420.5% | +291.6 |
| coding-duplicate | dental-chart | verbatim | +330.7% | +39.5% | -291.2 |
| meta-lastUpdated | cgm-agp | compact | +1111.7% | +825.7% | -286.0 |
| coding-reversed | dental-chart | compact | +303.3% | +18.1% | -285.2 |
| meta-lastUpdated | cgm-agp | verbatim | +1101.8% | +821.2% | -280.6 |
| reverse-component | dental-chart | compact | +287.2% | +8.7% | -278.5 |
| fraction-ms | cgm-agp | compact | +499.7% | +251.5% | -248.2 |
| coding-system-oid | pgx-cpic | verbatim | +282.7% | +35.3% | -247.4 |
| fraction-ms | cgm-agp | verbatim | +495.4% | +250.1% | -245.2 |
| decimal-extra-digit | dental-chart | compact | +363.0% | +120.4% | -242.6 |
| coding-system-oid | pgx-cpic | compact | +269.2% | +34.6% | -234.6 |
| ids-uuid | dental-chart | verbatim | +263.0% | +494.5% | +231.5 |
| display-lowercase | dental-chart | verbatim | +237.5% | +33.8% | -203.7 |
| element-ids | cgm-agp | compact | +958.1% | +755.2% | -202.9 |
| element-ids | cgm-agp | verbatim | +949.8% | +751.3% | -198.5 |
| display-absent | dental-chart | verbatim | +231.3% | +40.6% | -190.7 |
| entries-shuffled | cgm-agp | compact | +412.0% | +229.6% | -182.4 |
| meta-lastUpdated | cycle-log | verbatim | +679.3% | +504.4% | -174.9 |
| fraction-zero | cgm-agp | compact | +190.4% | +23.9% | -166.4 |
| fraction-zero | cgm-agp | verbatim | +188.9% | +23.8% | -165.0 |
| meta-source | cycle-log | compact | +993.1% | +1152.5% | +159.4 |
| coding-system-oid | dental-chart | compact | +170.1% | +11.1% | -159.0 |
| reverse-component | dental-chart | verbatim | +160.2% | +8.8% | -151.4 |
| coding-local-last | dental-chart | verbatim | +431.2% | +282.6% | -148.5 |
| refs-urn-uuid | cgm-agp | verbatim | +2924.6% | +2778.0% | -146.6 |
| tz-mixed | cgm-agp | compact | +146.2% | +34.8% | -111.4 |
| coding-system-oid | dental-chart | verbatim | +122.3% | +11.5% | -110.8 |
| tz-mixed | cgm-agp | verbatim | +144.8% | +34.6% | -110.2 |
| refs-urn-uuid | cycle-log | verbatim | +1761.8% | +1652.4% | -109.4 |
| meta-source | dental-chart | verbatim | +149.9% | +259.0% | +109.1 |
| element-ids | cied-implant | compact | +142.3% | +33.2% | -109.1 |
| element-ids | cied-implant | verbatim | +141.0% | +33.3% | -107.7 |
| cc-text-from-display | dental-chart | verbatim | +147.6% | +43.0% | -104.6 |
| element-ids | ips-full | verbatim | +153.3% | +48.8% | -104.5 |
| coding-userSelected | cied-implant | compact | +107.0% | +4.9% | -102.1 |
| coding-userSelected | cied-implant | verbatim | +106.1% | +5.0% | -101.1 |
| element-ids | ips-eu | verbatim | +164.3% | +63.5% | -100.8 |
| coding-userSelected | ips-eu | verbatim | +103.9% | +6.7% | -97.2 |
| display-uppercase | ips-full | verbatim | +173.2% | +77.4% | -95.8 |
| coding-userSelected | ips-full | verbatim | +100.6% | +6.0% | -94.7 |
| display-uppercase | ips-eu | verbatim | +186.6% | +92.0% | -94.6 |
| coding-system-oid | ips-eu | verbatim | +91.0% | +3.2% | -87.8 |
| primitive-extension | cgm-agp | compact | +85.9% | +0.2% | -85.6 |
| meta-lastUpdated | cycle-log | compact | +589.8% | +504.6% | -85.3 |
| primitive-extension | cgm-agp | verbatim | +85.5% | +0.3% | -85.2 |
| coding-local-last | pgx-cpic | verbatim | +518.8% | +433.8% | -85.0 |
| coding-system-oid | ips-full | verbatim | +87.3% | +4.5% | -82.8 |
| coding-userSelected | cycle-log | compact | +82.5% | +2.1% | -80.4 |
| ids-numeric | dental-chart | verbatim | +25.9% | +104.6% | +78.7 |
| coding-userSelected | ips-eu | compact | +84.7% | +7.1% | -77.6 |
| refs-relative | cycle-log | verbatim | +287.5% | +210.3% | -77.2 |
| refs-absolute | cycle-log | verbatim | +286.6% | +210.2% | -76.4 |
| coding-userSelected | ips-full | compact | +82.5% | +6.3% | -76.2 |
