# Rigidity: a2 vs 77781f1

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

Unperturbed samples, verbatim: 211,539 B -> 77,165 B (-63.5%).
Unperturbed samples, compact: 213,335 B -> 74,474 B (-65.1%).

Rigidity cost (Δ % vs control/sample) per cell, largest changes first:

| perturbation | pack | mode | before | after | change (pp) |
|---|---|---|---:|---:|---:|
| coding-duplicate | dental-chart | compact | +1428.2% | +250.4% | -1177.9 |
| coding-local-last | dental-chart | compact | +1300.3% | +342.0% | -958.3 |
| display-synonym | dental-chart | compact | +1046.3% | +270.2% | -776.0 |
| display-lowercase | dental-chart | compact | +994.1% | +228.9% | -765.1 |
| display-uppercase | dental-chart | compact | +1013.2% | +263.0% | -750.2 |
| element-ids | dental-chart | compact | +1414.3% | +749.5% | -664.8 |
| display-absent | dental-chart | compact | +656.0% | +49.4% | -606.5 |
| entries-shuffled | cgm-agp | verbatim | +672.7% | +228.4% | -444.3 |
| element-ids | dental-chart | verbatim | +852.0% | +456.0% | -396.0 |
| coding-userSelected | dental-chart | compact | +435.7% | +42.3% | -393.4 |
| display-uppercase | dental-chart | verbatim | +489.2% | +134.5% | -354.7 |
| coding-userSelected | dental-chart | verbatim | +380.4% | +42.5% | -337.9 |
| cc-text-from-display | dental-chart | compact | +400.6% | +67.8% | -332.8 |
| element-ids | cycle-log | verbatim | +96.6% | +419.0% | +322.4 |
| element-ids | cycle-log | compact | +128.9% | +419.1% | +290.2 |
| meta-lastUpdated | cgm-agp | compact | +1111.7% | +825.9% | -285.8 |
| meta-lastUpdated | cgm-agp | verbatim | +1101.8% | +821.3% | -280.6 |
| coding-local-last | dental-chart | verbatim | +431.2% | +181.7% | -249.5 |
| fraction-ms | cgm-agp | compact | +499.7% | +251.5% | -248.2 |
| fraction-ms | cgm-agp | verbatim | +495.4% | +250.1% | -245.2 |
| element-ids | pgx-cpic | verbatim | +839.0% | +596.7% | -242.3 |
| decimal-extra-digit | dental-chart | compact | +363.0% | +125.7% | -237.3 |
| coding-userSelected | pgx-cpic | verbatim | +589.6% | +352.4% | -237.3 |
| coding-userSelected | pgx-cpic | compact | +563.3% | +352.9% | -210.5 |
| coding-duplicate | dental-chart | verbatim | +330.7% | +125.6% | -205.1 |
| element-ids | pgx-cpic | compact | +803.2% | +598.6% | -204.6 |
| element-ids | cgm-agp | compact | +958.1% | +755.5% | -202.6 |
| element-ids | cgm-agp | verbatim | +949.8% | +751.3% | -198.5 |
| reverse-component | dental-chart | compact | +287.2% | +89.0% | -198.1 |
| coding-reversed | dental-chart | compact | +303.3% | +118.8% | -184.6 |
| display-absent | dental-chart | verbatim | +231.3% | +47.8% | -183.5 |
| entries-shuffled | cgm-agp | compact | +412.0% | +229.7% | -182.3 |
| display-synonym | dental-chart | verbatim | +317.5% | +138.0% | -179.5 |
| meta-lastUpdated | cycle-log | verbatim | +679.3% | +502.8% | -176.5 |
| fraction-zero | cgm-agp | compact | +190.4% | +24.0% | -166.4 |
| fraction-zero | cgm-agp | verbatim | +188.9% | +23.8% | -165.1 |
| meta-source | cycle-log | compact | +993.1% | +1149.0% | +155.9 |
| refs-urn-uuid | cgm-agp | verbatim | +2924.6% | +2777.7% | -146.8 |
| reverse-component | dental-chart | verbatim | +160.2% | +25.5% | -134.7 |
| display-lowercase | dental-chart | verbatim | +237.5% | +111.8% | -125.7 |
| cc-text-from-display | dental-chart | verbatim | +147.6% | +26.7% | -120.9 |
| refs-urn-uuid | dental-chart | verbatim | +323.6% | +203.9% | -119.7 |
| refs-urn-uuid | cycle-log | verbatim | +1761.8% | +1647.5% | -114.3 |
| display-uppercase | pgx-cpic | verbatim | +510.7% | +398.6% | -112.1 |
| element-ids | cied-implant | compact | +142.3% | +30.8% | -111.6 |
| tz-mixed | cgm-agp | compact | +146.2% | +34.9% | -111.3 |
| tz-mixed | cgm-agp | verbatim | +144.8% | +34.6% | -110.2 |
| element-ids | cied-implant | verbatim | +141.0% | +30.8% | -110.2 |
| element-ids | ips-full | verbatim | +153.3% | +48.6% | -104.7 |
| decimal-extra-digit | dental-chart | verbatim | +152.7% | +48.1% | -104.6 |
| element-ids | ips-eu | verbatim | +164.3% | +63.5% | -100.8 |
| coding-userSelected | cied-implant | compact | +107.0% | +6.2% | -100.8 |
| coding-userSelected | cied-implant | verbatim | +106.1% | +6.3% | -99.8 |
| coding-userSelected | ips-eu | verbatim | +103.9% | +5.6% | -98.3 |
| display-uppercase | ips-full | verbatim | +173.2% | +77.1% | -96.1 |
| coding-userSelected | ips-full | verbatim | +100.6% | +5.4% | -95.2 |
| display-uppercase | ips-eu | verbatim | +186.6% | +91.9% | -94.7 |
| coding-system-oid | pgx-cpic | verbatim | +282.7% | +192.3% | -90.4 |
| coding-system-oid | ips-eu | verbatim | +91.0% | +3.2% | -87.8 |
| display-uppercase | pgx-cpic | compact | +487.0% | +399.5% | -87.5 |
| meta-lastUpdated | cycle-log | compact | +589.8% | +503.0% | -86.8 |
| primitive-extension | cgm-agp | compact | +85.9% | +0.2% | -85.7 |
| primitive-extension | cgm-agp | verbatim | +85.5% | +0.3% | -85.2 |
| coding-system-oid | ips-full | verbatim | +87.3% | +4.4% | -82.9 |
| coding-userSelected | cycle-log | compact | +82.5% | +2.0% | -80.4 |
| coding-local-last | pgx-cpic | verbatim | +518.8% | +438.5% | -80.3 |
| coding-userSelected | ips-eu | compact | +84.7% | +6.0% | -78.7 |
| refs-relative | cycle-log | verbatim | +287.5% | +209.6% | -77.8 |
| coding-system-oid | pgx-cpic | compact | +269.2% | +191.9% | -77.3 |
| refs-absolute | cycle-log | verbatim | +286.6% | +209.6% | -76.9 |
| coding-userSelected | ips-full | compact | +82.5% | +5.7% | -76.8 |
| coding-duplicate | pgx-cpic | verbatim | +447.9% | +371.2% | -76.7 |
| element-ids | ips-full | compact | +125.5% | +53.2% | -72.2 |
| element-ids | insurance-card | compact | +109.3% | +37.2% | -72.1 |
| element-ids | insurance-card | verbatim | +108.4% | +37.2% | -71.2 |
| coding-system-oid | ips-eu | compact | +73.1% | +3.4% | -69.7 |
| display-synonym | pgx-cpic | verbatim | +454.5% | +385.5% | -69.0 |
| bundle-searchset | cycle-log | verbatim | +71.7% | +3.7% | -68.1 |
| bundle-searchset | cycle-log | compact | +71.3% | +3.6% | -67.6 |
| coding-system-oid | ips-full | compact | +70.0% | +4.8% | -65.2 |
