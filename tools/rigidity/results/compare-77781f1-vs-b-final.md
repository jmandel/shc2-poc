# Rigidity: b-final vs 77781f1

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

Unperturbed samples, verbatim: 211,539 B -> 209,970 B (-0.7%).
Unperturbed samples, compact: 213,335 B -> 207,018 B (-3.0%).

Rigidity cost (Δ % vs control/sample) per cell, largest changes first:

| perturbation | pack | mode | before | after | change (pp) |
|---|---|---|---:|---:|---:|
| coding-duplicate | dental-chart | compact | +1428.2% | +255.7% | -1172.5 |
| coding-local-last | dental-chart | compact | +1300.3% | +347.7% | -952.5 |
| display-synonym | dental-chart | compact | +1046.3% | +276.2% | -770.1 |
| display-lowercase | dental-chart | compact | +994.1% | +234.0% | -760.1 |
| element-ids | dental-chart | compact | +1414.3% | +752.0% | -662.3 |
| display-uppercase | dental-chart | compact | +1013.2% | +355.2% | -658.0 |
| display-absent | dental-chart | compact | +656.0% | +49.5% | -606.5 |
| fraction-ms | a0-baseline@cgm-agp | verbatim | +765.7% | +237.5% | -528.2 |
| fraction-ms | a0-baseline@cgm-agp | compact | +765.5% | +237.5% | -528.0 |
| fraction-zero | a0-baseline@cgm-agp | verbatim | +426.1% | +22.6% | -403.5 |
| fraction-zero | a0-baseline@cgm-agp | compact | +425.9% | +22.6% | -403.3 |
| element-ids | dental-chart | verbatim | +852.0% | +457.6% | -394.4 |
| coding-userSelected | dental-chart | compact | +435.7% | +42.5% | -393.2 |
| element-ids | cycle-log | verbatim | +96.6% | +468.1% | +371.6 |
| element-ids | cycle-log | compact | +128.9% | +467.5% | +338.6 |
| coding-userSelected | dental-chart | verbatim | +380.4% | +42.2% | -338.2 |
| cc-text-from-display | dental-chart | compact | +400.6% | +69.8% | -330.8 |
| display-uppercase | dental-chart | verbatim | +489.2% | +204.4% | -284.8 |
| meta-lastUpdated | cgm-agp | compact | +1111.7% | +830.6% | -281.2 |
| meta-lastUpdated | cgm-agp | verbatim | +1101.8% | +825.6% | -276.2 |
| meta-lastUpdated | a0-baseline@cgm-agp | verbatim | +1049.8% | +783.6% | -266.2 |
| meta-lastUpdated | a0-baseline@cgm-agp | compact | +1049.5% | +783.6% | -265.9 |
| coding-local-last | dental-chart | verbatim | +431.2% | +182.5% | -248.6 |
| fraction-ms | cgm-agp | compact | +499.7% | +251.6% | -248.1 |
| fraction-ms | cgm-agp | verbatim | +495.4% | +250.2% | -245.2 |
| decimal-extra-digit | dental-chart | compact | +363.0% | +130.3% | -232.7 |
| element-ids | pgx-cpic | verbatim | +839.0% | +627.4% | -211.6 |
| coding-duplicate | dental-chart | verbatim | +330.7% | +126.1% | -204.6 |
| reverse-component | dental-chart | compact | +287.2% | +93.4% | -193.8 |
| coding-reversed | dental-chart | compact | +303.3% | +118.0% | -185.3 |
| meta-lastUpdated | cycle-log | verbatim | +679.3% | +495.1% | -184.2 |
| display-absent | dental-chart | verbatim | +231.3% | +47.6% | -183.7 |
| display-synonym | dental-chart | verbatim | +317.5% | +138.5% | -179.0 |
| coding-userSelected | pgx-cpic | verbatim | +589.6% | +412.5% | -177.2 |
| element-ids | pgx-cpic | compact | +803.2% | +630.4% | -172.8 |
| fraction-zero | cgm-agp | compact | +190.4% | +24.0% | -166.4 |
| fraction-zero | cgm-agp | verbatim | +188.9% | +23.8% | -165.0 |
| coding-userSelected | pgx-cpic | compact | +563.3% | +414.0% | -149.3 |
| meta-source | cycle-log | compact | +993.1% | +1127.7% | +134.6 |
| reverse-component | dental-chart | verbatim | +160.2% | +25.9% | -134.3 |
| display-lowercase | dental-chart | verbatim | +237.5% | +112.3% | -125.2 |
| cc-text-from-display | dental-chart | verbatim | +147.6% | +26.8% | -120.8 |
| meta-lastUpdated | a0-baseline@cycle-log | verbatim | +405.4% | +287.7% | -117.6 |
| meta-lastUpdated | a0-baseline@cycle-log | compact | +401.8% | +285.0% | -116.8 |
| tz-mixed | cgm-agp | compact | +146.2% | +34.8% | -111.4 |
| tz-mixed | cgm-agp | verbatim | +144.8% | +34.6% | -110.2 |
| refs-urn-uuid | dental-chart | verbatim | +323.6% | +215.3% | -108.3 |
| tz-mixed | a0-baseline@cgm-agp | verbatim | +138.2% | +32.8% | -105.3 |
| tz-mixed | a0-baseline@cgm-agp | compact | +138.2% | +32.9% | -105.3 |
| decimal-extra-digit | dental-chart | verbatim | +152.7% | +48.5% | -104.2 |
| meta-lastUpdated | cycle-log | compact | +589.8% | +493.7% | -96.1 |
| display-uppercase | ips-eu | compact | +119.3% | +207.5% | +88.2 |
| coding-local-last | pgx-cpic | verbatim | +518.8% | +438.1% | -80.6 |
| coding-duplicate | pgx-cpic | verbatim | +447.9% | +370.5% | -77.4 |
| display-uppercase | ips-full | compact | +113.3% | +190.3% | +77.0 |
| display-synonym | pgx-cpic | verbatim | +454.5% | +385.0% | -69.5 |
| coding-userSelected | cycle-log | compact | +82.5% | +23.1% | -59.4 |
| display-lowercase | pgx-cpic | verbatim | +416.9% | +361.7% | -55.2 |
| coding-local-last | pgx-cpic | compact | +494.0% | +439.4% | -54.6 |
| coding-duplicate | pgx-cpic | compact | +426.0% | +371.5% | -54.5 |
| display-absent | pgx-cpic | verbatim | +407.3% | +355.6% | -51.7 |
| meta-source | dental-chart | compact | +215.0% | +264.1% | +49.1 |
| meta-lastUpdated | dental-chart | compact | +181.9% | +133.9% | -48.0 |
| display-synonym | pgx-cpic | compact | +432.4% | +386.1% | -46.2 |
| display-lowercase | ips-eu | compact | +13.1% | +57.5% | +44.4 |
| element-ids | ips-eu | compact | +133.4% | +177.2% | +43.8 |
| element-ids | cgm-agp | compact | +958.1% | +915.3% | -42.8 |
| display-synonym | ips-eu | compact | +8.0% | +50.3% | +42.3 |
| coding-system-oid | dental-chart | compact | +170.1% | +211.6% | +41.5 |
| element-ids | genetic-pedigree | verbatim | +70.2% | +29.9% | -40.4 |
| display-absent | ips-eu | compact | +2.7% | +43.0% | +40.2 |
| display-uppercase | pgx-cpic | verbatim | +510.7% | +470.5% | -40.2 |
| element-ids | genetic-pedigree | compact | +70.2% | +30.3% | -39.9 |
| element-ids | cgm-agp | verbatim | +949.8% | +910.1% | -39.8 |
| meta-profile-absent | pgx-cpic | verbatim | +48.6% | +10.0% | -38.6 |
| display-lowercase | ips-full | compact | +10.0% | +48.0% | +38.0 |
| coding-userSelected | genetic-pedigree | verbatim | +48.1% | +10.1% | -38.0 |
| reverse-entry | ips-eu | compact | +1.0% | +38.9% | +37.9 |
| coding-userSelected | genetic-pedigree | compact | +47.9% | +10.1% | -37.8 |
| display-synonym | ips-full | compact | +8.9% | +46.4% | +37.5 |
