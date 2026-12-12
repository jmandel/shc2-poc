# Rigidity: c vs a2

Correctness failures: 0 -> 0.

Unperturbed samples, verbatim: 77,165 B -> 75,974 B (-1.5%).
Unperturbed samples, compact: 74,474 B -> 74,411 B (-0.1%).

Rigidity cost (Δ % vs control/sample) per cell, largest changes first:

| perturbation | pack | mode | before | after | change (pp) |
|---|---|---|---:|---:|---:|
| element-ids | dental-chart | verbatim | +456.0% | +801.7% | +345.8 |
| display-uppercase | pgx-cpic | compact | +399.5% | +55.3% | -344.2 |
| display-uppercase | pgx-cpic | verbatim | +398.6% | +55.8% | -342.8 |
| coding-duplicate | pgx-cpic | compact | +371.7% | +39.8% | -331.9 |
| coding-duplicate | pgx-cpic | verbatim | +371.2% | +40.3% | -330.9 |
| refs-relative | cgm-agp | verbatim | +334.1% | +5.6% | -328.5 |
| refs-absolute | cgm-agp | verbatim | +333.8% | +5.6% | -328.3 |
| display-lowercase | pgx-cpic | compact | +362.9% | +46.7% | -316.1 |
| display-lowercase | pgx-cpic | verbatim | +362.3% | +47.2% | -315.0 |
| coding-userSelected | pgx-cpic | compact | +352.9% | +41.5% | -311.4 |
| coding-userSelected | pgx-cpic | verbatim | +352.4% | +41.9% | -310.5 |
| display-absent | pgx-cpic | compact | +356.7% | +54.2% | -302.4 |
| display-absent | pgx-cpic | verbatim | +356.2% | +54.9% | -301.3 |
| element-ids | pgx-cpic | verbatim | +596.7% | +314.3% | -282.4 |
| element-ids | pgx-cpic | compact | +598.6% | +316.4% | -282.2 |
| display-uppercase | dental-chart | compact | +263.0% | +38.9% | -224.2 |
| ids-uuid | dental-chart | verbatim | +272.4% | +494.5% | +222.1 |
| coding-duplicate | dental-chart | compact | +250.4% | +43.8% | -206.5 |
| display-lowercase | dental-chart | compact | +228.9% | +37.8% | -191.2 |
| refs-urn-uuid | dental-chart | verbatim | +203.9% | +385.4% | +181.5 |
| coding-system-oid | pgx-cpic | compact | +191.9% | +34.6% | -157.3 |
| coding-system-oid | pgx-cpic | verbatim | +192.3% | +35.3% | -156.9 |
| coding-system-oid | dental-chart | compact | +166.5% | +11.1% | -155.4 |
| display-synonym | dental-chart | verbatim | +138.0% | +278.2% | +140.2 |
| meta-source | dental-chart | verbatim | +152.6% | +259.0% | +106.4 |
| coding-local-last | dental-chart | verbatim | +181.7% | +282.6% | +100.9 |
| coding-reversed | dental-chart | compact | +118.8% | +18.1% | -100.7 |
| display-uppercase | dental-chart | verbatim | +134.5% | +35.0% | -99.6 |
| decimal-extra-digit | dental-chart | verbatim | +48.1% | +136.1% | +87.9 |
| coding-duplicate | dental-chart | verbatim | +125.6% | +39.5% | -86.1 |
| coding-system-oid | dental-chart | verbatim | +93.5% | +11.5% | -82.0 |
| reverse-component | dental-chart | compact | +89.0% | +8.7% | -80.4 |
| display-lowercase | dental-chart | verbatim | +111.8% | +33.8% | -78.0 |
| ids-numeric | dental-chart | verbatim | +28.8% | +104.6% | +75.8 |
| meta-lastUpdated | dental-chart | verbatim | +65.9% | +130.9% | +64.9 |
| coding-reversed | dental-chart | verbatim | +67.0% | +16.3% | -50.6 |
| decimal-trailing-zero | dental-chart | verbatim | +29.1% | +74.4% | +45.2 |
| refs-absolute | dental-chart | verbatim | +49.4% | +91.2% | +41.9 |
| refs-relative | dental-chart | verbatim | +49.4% | +91.2% | +41.8 |
| decimal-exponent | dental-chart | verbatim | +36.4% | +78.0% | +41.6 |
| ids-absent | dental-chart | verbatim | -38.3% | +0.6% | +38.9 |
| element-ids | dental-chart | compact | +749.5% | +781.2% | +31.7 |
| refs-absolute | growth-chart | verbatim | +45.7% | +17.1% | -28.6 |
| refs-relative | growth-chart | verbatim | +46.5% | +18.2% | -28.3 |
| cc-text-from-display | dental-chart | compact | +67.8% | +42.7% | -25.1 |
| refs-absolute | ips-eu | verbatim | +30.8% | +7.4% | -23.4 |
| refs-relative | ips-eu | verbatim | +68.7% | +45.5% | -23.3 |
| refs-absolute | ips-full | verbatim | +27.0% | +5.7% | -21.4 |
| refs-relative | ips-full | verbatim | +62.6% | +41.4% | -21.2 |
| refs-absolute | bp-smbp | verbatim | +30.1% | +9.9% | -20.3 |
| refs-relative | bp-smbp | verbatim | +30.6% | +10.4% | -20.2 |
| meta-versionId | dental-chart | verbatim | +12.8% | +30.2% | +17.4 |
| reverse-component | dental-chart | verbatim | +25.5% | +8.8% | -16.7 |
| cc-text-from-display | dental-chart | verbatim | +26.7% | +43.0% | +16.3 |
| meta-profile-absent | dental-chart | compact | +14.9% | -1.0% | -15.8 |
| narrative-generated | dental-chart | verbatim | +22.5% | +36.1% | +13.6 |
| narrative-additional | dental-chart | verbatim | +22.4% | +36.0% | +13.6 |
| reverse-note | pgx-cpic | compact | +14.7% | +2.4% | -12.3 |
| reverse-note | pgx-cpic | verbatim | +14.9% | +3.0% | -11.8 |
| refs-absolute | pgx-cpic | verbatim | +56.5% | +45.1% | -11.4 |
| cc-text-absent | pgx-cpic | verbatim | +38.6% | +27.7% | -10.9 |
| display-uppercase | oncology-mcode | verbatim | +34.3% | +23.6% | -10.8 |
| display-uppercase | oncology-mcode | compact | +34.2% | +23.5% | -10.7 |
| cc-text-absent | pgx-cpic | compact | +18.4% | +7.8% | -10.6 |
| coding-version | pgx-cpic | verbatim | +214.2% | +203.7% | -10.5 |
| refs-relative | genetic-pedigree | verbatim | +18.4% | +8.0% | -10.4 |
| coding-version | dental-chart | compact | +20.8% | +10.6% | -10.1 |
| refs-absolute | genetic-pedigree | verbatim | +17.8% | +8.0% | -9.8 |
| meta-source | pgx-cpic | verbatim | +166.3% | +157.0% | -9.3 |
| refs-urn-uuid | a0-baseline | verbatim | +26.1% | +35.3% | +9.1 |
| meta-profile-versioned | dental-chart | verbatim | +6.4% | +15.4% | +9.1 |
| refs-relative | pgx-cpic | verbatim | +57.9% | +49.0% | -8.9 |
| coding-local-last | dental-chart | compact | +342.0% | +333.1% | -8.9 |
| coding-version | pgx-cpic | compact | +213.9% | +205.0% | -8.9 |
| refs-display | dental-chart | verbatim | +6.1% | +14.8% | +8.7 |
| meta-versionId | pgx-cpic | verbatim | +22.1% | +14.2% | -7.8 |
| coding-duplicate | oncology-mcode | verbatim | +24.1% | +16.7% | -7.4 |
| display-synonym | dental-chart | compact | +270.2% | +262.9% | -7.3 |
| coding-duplicate | oncology-mcode | compact | +23.9% | +16.6% | -7.3 |
| display-absent | dental-chart | verbatim | +47.8% | +40.6% | -7.2 |
