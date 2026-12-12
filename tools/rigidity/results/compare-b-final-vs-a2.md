# Rigidity: a2 vs b-final

Correctness failures: 0 -> 0.

Unperturbed samples, verbatim: 209,970 B -> 77,165 B (-63.2%).
Unperturbed samples, compact: 207,018 B -> 74,474 B (-64.0%).

Rigidity cost (Δ % vs control/sample) per cell, largest changes first:

| perturbation | pack | mode | before | after | change (pp) |
|---|---|---|---:|---:|---:|
| entries-shuffled | cgm-agp | verbatim | +677.8% | +228.4% | -449.4 |
| entries-shuffled | cgm-agp | compact | +412.7% | +229.7% | -183.1 |
| refs-urn-uuid | cgm-agp | verbatim | +2948.4% | +2777.7% | -170.7 |
| element-ids | cgm-agp | compact | +915.3% | +755.5% | -159.9 |
| element-ids | cgm-agp | verbatim | +910.1% | +751.3% | -158.7 |
| element-ids | ips-eu | compact | +177.2% | +69.8% | -107.4 |
| display-uppercase | ips-eu | compact | +207.5% | +100.8% | -106.6 |
| display-uppercase | ips-full | compact | +190.3% | +84.0% | -106.4 |
| element-ids | ips-full | compact | +155.4% | +53.2% | -102.2 |
| refs-urn-uuid | cycle-log | verbatim | +1749.2% | +1647.5% | -101.7 |
| coding-userSelected | ips-eu | compact | +106.4% | +6.0% | -100.4 |
| coding-system-oid | ips-eu | compact | +102.2% | +3.4% | -98.8 |
| display-uppercase | ips-full | verbatim | +174.6% | +77.1% | -97.5 |
| element-ids | ips-eu | verbatim | +160.5% | +63.5% | -97.0 |
| display-uppercase | ips-eu | verbatim | +188.8% | +91.9% | -96.9 |
| coding-system-oid | pgx-cpic | compact | +285.5% | +191.9% | -93.5 |
| element-ids | ips-full | verbatim | +141.5% | +48.6% | -92.9 |
| coding-system-oid | pgx-cpic | verbatim | +285.1% | +192.3% | -92.8 |
| coding-userSelected | ips-full | compact | +98.4% | +5.7% | -92.6 |
| coding-system-oid | ips-full | compact | +97.4% | +4.8% | -92.6 |
| display-uppercase | dental-chart | compact | +355.2% | +263.0% | -92.2 |
| coding-userSelected | ips-eu | verbatim | +96.4% | +5.6% | -90.8 |
| coding-system-oid | ips-eu | verbatim | +92.3% | +3.2% | -89.1 |
| element-ids | cied-implant | compact | +119.7% | +30.8% | -88.9 |
| element-ids | cied-implant | verbatim | +119.6% | +30.8% | -88.7 |
| primitive-extension | cgm-agp | compact | +86.3% | +0.2% | -86.0 |
| primitive-extension | cgm-agp | verbatim | +86.1% | +0.3% | -85.8 |
| coding-system-oid | ips-full | verbatim | +88.3% | +4.4% | -83.9 |
| coding-userSelected | ips-full | verbatim | +89.3% | +5.4% | -83.9 |
| coding-userSelected | cied-implant | compact | +85.3% | +6.2% | -79.0 |
| coding-userSelected | cied-implant | verbatim | +85.2% | +6.3% | -78.8 |
| display-uppercase | pgx-cpic | compact | +472.1% | +399.5% | -72.6 |
| display-uppercase | pgx-cpic | verbatim | +470.5% | +398.6% | -71.9 |
| display-uppercase | dental-chart | verbatim | +204.4% | +134.5% | -69.8 |
| refs-relative | cycle-log | verbatim | +278.9% | +209.6% | -69.3 |
| refs-absolute | cycle-log | verbatim | +277.9% | +209.6% | -68.2 |
| refs-relative | cgm-agp | verbatim | +401.4% | +334.1% | -67.3 |
| refs-absolute | cgm-agp | verbatim | +400.9% | +333.8% | -67.1 |
| bundle-searchset | cycle-log | compact | +69.7% | +3.6% | -66.0 |
| bundle-searchset | cycle-log | verbatim | +69.4% | +3.7% | -65.8 |
| coding-userSelected | pgx-cpic | compact | +414.0% | +352.9% | -61.1 |
| coding-userSelected | pgx-cpic | verbatim | +412.5% | +352.4% | -60.1 |
| coding-system-oid | oncology-mcode | compact | +66.7% | +13.6% | -53.1 |
| coding-system-oid | oncology-mcode | verbatim | +66.7% | +13.7% | -53.0 |
| bundle-searchset | cgm-agp | compact | +54.8% | +2.6% | -52.2 |
| bundle-searchset | cgm-agp | verbatim | +54.4% | +2.5% | -51.9 |
| primitive-extension | cycle-log | compact | +51.6% | +1.2% | -50.4 |
| display-uppercase | oncology-mcode | compact | +84.1% | +34.2% | -50.0 |
| primitive-extension | cycle-log | verbatim | +51.1% | +1.2% | -49.9 |
| display-uppercase | oncology-mcode | verbatim | +84.1% | +34.3% | -49.8 |
| element-ids | cycle-log | verbatim | +468.1% | +419.0% | -49.2 |
| element-ids | cycle-log | compact | +467.5% | +419.1% | -48.4 |
| element-ids | insurance-card | compact | +82.4% | +37.2% | -45.2 |
| element-ids | insurance-card | verbatim | +82.3% | +37.2% | -45.1 |
| coding-system-oid | dental-chart | compact | +211.6% | +166.5% | -45.1 |
| entries-reversed | cycle-log | verbatim | +52.7% | +9.1% | -43.6 |
| entries-reversed | cycle-log | compact | +52.5% | +9.1% | -43.3 |
| ids-uuid | cycle-log | verbatim | +2337.9% | +2378.7% | +40.8 |
| entries-shuffled | cycle-log | verbatim | +163.8% | +125.3% | -38.5 |
| coding-system-oid | eye-exam | compact | +41.5% | +3.3% | -38.2 |
| coding-system-oid | eye-exam | verbatim | +41.4% | +3.3% | -38.1 |
| entries-shuffled | cycle-log | compact | +163.3% | +125.4% | -37.9 |
| display-uppercase | cied-implant | compact | +71.2% | +33.5% | -37.7 |
| display-uppercase | cied-implant | verbatim | +71.2% | +33.6% | -37.6 |
| element-ids | eye-exam | compact | +119.6% | +82.2% | -37.4 |
| element-ids | eye-exam | verbatim | +119.4% | +82.2% | -37.2 |
| display-uppercase | adi-polst | compact | +47.0% | +10.2% | -36.9 |
| element-ids | oncology-mcode | compact | +75.9% | +39.3% | -36.6 |
| element-ids | oncology-mcode | verbatim | +75.9% | +39.5% | -36.5 |
| display-uppercase | eye-exam | compact | +54.5% | +18.1% | -36.5 |
| display-uppercase | eye-exam | verbatim | +54.4% | +18.0% | -36.4 |
| element-ids | adi-polst | compact | +53.3% | +17.5% | -35.8 |
| coding-system-oid | adi-polst | compact | +38.0% | +2.5% | -35.5 |
| display-uppercase | adi-polst | verbatim | +45.2% | +9.9% | -35.3 |
| coding-userSelected | oncology-mcode | compact | +51.2% | +16.6% | -34.6 |
| coding-userSelected | oncology-mcode | verbatim | +51.3% | +16.6% | -34.6 |
| element-ids | adi-polst | verbatim | +51.3% | +16.8% | -34.5 |
| coding-system-oid | adi-polst | verbatim | +36.4% | +2.3% | -34.1 |
| element-ids | pgx-cpic | compact | +630.4% | +598.6% | -31.8 |
| element-ids | pgx-cpic | verbatim | +627.4% | +596.7% | -30.7 |
