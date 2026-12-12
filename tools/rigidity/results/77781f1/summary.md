# Codec rigidity: 77781f1

Codec commit 77781f1; seed 20261211; 21868 round trips.

Δ is the card-size change of the perturbed record against its control (same added information in the expected form) where the perturbation has one, otherwise against the unperturbed sample. Card bytes are the packed SHC2 card. `n` counts samples where the perturbation applied and both sides encoded.

## Correctness failures (336)

| status | perturbation (variant) | mode | count | packs | first error |
|---|---|---|---|---|---|
| number_form | decimal-exponent (test) | verbatim | 124 | a0-baseline, ips-full, a0-baseline@ips-full, ips-eu, bp-smbp, a0-baseline@bp-smbp, ... | lab-bmp-cbc: bundle.entry[2].resource.referenceRange[0].high.value: 1.45e+2 -> 145.0; bundle.entry[2].resource.referenceRange[0].low.value: 1.36e+2 -> 136.0; bundle.entry[2] |
| number_form | decimal-trailing-zero (test) | verbatim | 70 | a0-baseline, ips-full, a0-baseline@ips-full, ips-eu, cied-implant, a0-baseline@cied-implant, ... | lab-bmp-cbc: bundle.entry[3].resource.referenceRange[0].high.value: 5.10 -> 5.1; bundle.entry[3].resource.referenceRange[0].low.value: 3.50 -> 3.5; bundle.entry[3].resource. |
| decode_error | coding-userSelected (test) | verbatim | 19 | cycle-log | power-tracker: Unreachable code should not be executed (evaluating 'fn(ptr, bytes.length)') |
| decode_error | element-ids (test) | verbatim | 19 | cycle-log | power-tracker: Unreachable code should not be executed (evaluating 'fn(ptr, bytes.length)') |
| decode_error | element-ids (test) | compact | 19 | cycle-log | power-tracker: Unreachable code should not be executed (evaluating 'fn(ptr, bytes.length)') |
| decode_error | coding-userSelected (test) | compact | 18 | cycle-log | power-tracker: Unreachable code should not be executed (evaluating 'fn(ptr, bytes.length)') |
| mismatch | bundle-searchset (test) | verbatim | 17 | cycle-log | power-tracker: bundle.entry[3].search: {mode} -> (absent); bundle.entry[9].search: {mode} -> (absent); bundle.entry[24].search: {mode} -> (absent) |
| mismatch | bundle-searchset (test) | compact | 17 | cycle-log | power-tracker: bundle.entry[3].search: {mode} -> (absent); bundle.entry[9].search: {mode} -> (absent); bundle.entry[24].search: {mode} -> (absent) |
| mismatch | refs-contained (test) | verbatim | 11 | ips-full, a0-baseline@ips-full, ips-eu, cied-implant, a0-baseline@cied-implant | hybrid-ips-with-shlink: bundle.entry[6].resource.contained[0].resourceType: "Medication" -> (absent); bundle.entry[7].resource.contained[0].resourceType: "Medication" -> (absent); bund |
| mismatch | refs-contained (test) | compact | 11 | ips-full, a0-baseline@ips-full, ips-eu, cied-implant, a0-baseline@cied-implant | hybrid-ips-with-shlink: bundle.entry[6].resource.contained[0].resourceType: "Medication" -> (absent); bundle.entry[7].resource.contained[0].resourceType: "Medication" -> (absent); bund |
| mismatch | patient-last (test) | compact | 5 | insurance-card | c4dic-hybrid-shl: bundle.entry[0].resource.meta.lastUpdated: "2026-01-01T00:00:00Z" -> (absent); bundle.entry[1].resource.meta.lastUpdated: "2026-01-01T00:00:00Z" -> (absent) |
| mismatch | entries-shuffled (test) | compact | 3 | insurance-card | c4dic-hybrid-shl: bundle.entry[0].resource.meta.lastUpdated: "2026-01-01T00:00:00Z" -> (absent); bundle.entry[2].resource.period: {end,start} -> (absent); bundle.entry[2].resourc |
| mismatch | entries-reversed (test) | compact | 2 | insurance-card | hdhp-hsa-individual: bundle.entry[0].resource.plan[0].generalCost[0].cost.currency: "USD" -> (absent); bundle.entry[0].resource.plan[0].generalCost[1].cost.currency: "USD" -> (absen |
| mismatch | coding-userSelected (test) | compact | 1 | cycle-log | minimal: bundle.entry[1].resource.code.coding[0].code: "menstrual-bleeding" -> "von Willebrand disorder"; bundle.entry[1].resource.code.coding[0].display: "Menstrual ble |

Inputs and diffs for each failing (pack, perturbation, variant, mode) are in `failures/`.

## Unperturbed samples

| pack | samples | verbatim B | compact B | compact vs verbatim |
|---|---:|---:|---:|---:|
| a0-baseline | 5 | 2,696 | 1,935 | -28.2% |
| ips-full | 6 | 4,818 | 6,031 | +25.2% |
| a0-baseline@ips-full | 6 | 11,881 | 11,691 | -1.6% |
| ips-eu | 1 | 1,477 | 1,872 | +26.7% |
| adi-polst | 5 | 3,461 | 3,255 | -6.0% |
| a0-baseline@adi-polst | 5 | 5,324 | 5,180 | -2.7% |
| bp-smbp | 4 | 2,821 | 2,770 | -1.8% |
| a0-baseline@bp-smbp | 4 | 4,972 | 4,905 | -1.3% |
| cgm-agp | 5 | 6,411 | 6,353 | -0.9% |
| a0-baseline@cgm-agp | 5 | 6,719 | 6,720 | +0.0% |
| cied-implant | 4 | 2,470 | 2,450 | -0.8% |
| a0-baseline@cied-implant | 4 | 5,565 | 5,571 | +0.1% |
| dental-chart | 4 | 2,567 | 1,887 | -26.5% |
| a0-baseline@dental-chart | 4 | 7,850 | 7,705 | -1.8% |
| ecg-strip | 9 | 16,198 | 16,129 | -0.4% |
| a0-baseline@ecg-strip | 9 | 18,979 | 19,016 | +0.2% |
| eye-exam | 6 | 3,731 | 3,450 | -7.5% |
| a0-baseline@eye-exam | 6 | 6,192 | 5,984 | -3.4% |
| genetic-pedigree | 4 | 2,633 | 2,620 | -0.5% |
| a0-baseline@genetic-pedigree | 4 | 3,869 | 3,817 | -1.3% |
| growth-chart | 4 | 1,488 | 1,386 | -6.9% |
| a0-baseline@growth-chart | 4 | 2,396 | 2,301 | -4.0% |
| insurance-card | 5 | 2,768 | 2,746 | -0.8% |
| a0-baseline@insurance-card | 5 | 4,958 | 5,001 | +0.9% |
| oncology-mcode | 5 | 3,233 | 3,255 | +0.7% |
| a0-baseline@oncology-mcode | 5 | 6,445 | 6,512 | +1.0% |
| pgx-cpic | 5 | 1,536 | 1,595 | +3.8% |
| a0-baseline@pgx-cpic | 5 | 12,099 | 12,140 | +0.3% |
| cycle-log | 20 | 20,592 | 23,324 | +13.3% |
| a0-baseline@cycle-log | 20 | 35,390 | 35,734 | +1.0% |

## Biggest costs against the control, prepare verbatim

Same information, unexpected form or position: the whole Δ is rigidity.

| perturbation | pack | Δ bytes | Δ % | n | worst sample |
|---|---|---:|---:|---:|---|
| primitive-extension | cgm-agp | +5,649 | +85.5% | 5 | libre-14d +1,901 (+94.4%) |
| primitive-extension | a0-baseline@cgm-agp | +5,660 | +81.9% | 5 | libre-14d +1,904 (+91.8%) |
| primitive-extension | cycle-log | +11,612 | +50.8% | 20 | power-tracker +1,387 (+76.4%) |
| primitive-extension | a0-baseline@cycle-log | +12,645 | +34.3% | 20 | power-tracker +1,555 (+49.4%) |
| coding-local-first | ips-eu | +606 | +27.4% | 1 | mikko-virtanen-eu-ips +606 (+27.4%) |
| coding-local-first | ips-full | +1,866 | +25.5% | 6 | mikko-virtanen-eu-ips +603 (+27.2%) |
| primitive-extension | growth-chart | +302 | +17.6% | 4 | full-childhood-0-to-18y +122 (+24.4%) |
| primitive-extension | pgx-cpic | +281 | +15.7% | 5 | high-risk-hybrid-shl +85 (+14.9%) |
| coding-local-first | cycle-log | +3,769 | +15.1% | 20 | wellness-diary +950 (+42.9%) |
| primitive-extension | a0-baseline@growth-chart | +325 | +12.4% | 4 | full-childhood-0-to-18y +133 (+16.8%) |
| primitive-extension | bp-smbp | +325 | +10.6% | 4 | stage2-90d +156 (+14.4%) |
| primitive-extension | dental-chart | +302 | +10.3% | 4 | restorative-implants +87 (+11.2%) |
| primitive-extension | ips-eu | +150 | +9.7% | 1 | mikko-virtanen-eu-ips +150 (+9.7%) |
| primitive-extension | eye-exam | +377 | +9.2% | 6 | poag-glaucoma-3yr +147 (+10.7%) |
| primitive-extension | ips-full | +395 | +7.6% | 6 | mikko-virtanen-eu-ips +150 (+9.6%) |
| primitive-extension | a0-baseline@bp-smbp | +357 | +6.9% | 4 | stage2-90d +173 (+9.8%) |
| primitive-extension | a0-baseline@dental-chart | +540 | +6.7% | 4 | restorative-implants +144 (+6.3%) |
| primitive-extension | a0-baseline | +192 | +6.5% | 5 | childhood-immunizations-2020 +95 (+8.6%) |
| extra-category-first | ips-eu | +103 | +6.4% | 1 | mikko-virtanen-eu-ips +103 (+6.4%) |
| primitive-extension | a0-baseline@eye-exam | +417 | +6.4% | 6 | poag-glaucoma-3yr +166 (+8.2%) |
| extra-category-first | ips-full | +324 | +6.2% | 6 | mikko-virtanen-eu-ips +102 (+6.3%) |
| primitive-extension | oncology-mcode | +212 | +6.1% | 5 | mcode-jenny-m-hybrid-shl +52 (+5.5%) |
| primitive-extension | cied-implant | +112 | +4.2% | 4 | crt-d-heart-failure +37 (+4.1%) |
| primitive-extension | adi-polst | +145 | +3.9% | 5 | dnr-comfort-polst +41 (+3.6%) |
| primitive-extension | a0-baseline@ips-full | +455 | +3.7% | 6 | mikko-virtanen-eu-ips +173 (+4.7%) |
| coding-local-first | pgx-cpic | +339 | +3.6% | 5 | high-risk-hybrid-shl +112 (+3.0%) |
| primitive-extension | genetic-pedigree | +103 | +3.5% | 4 | brca1-hboc-3gen +37 (+4.3%) |
| primitive-extension | a0-baseline@pgx-cpic | +388 | +3.1% | 5 | high-risk-hybrid-shl +127 (+2.8%) |
| primitive-extension | a0-baseline@genetic-pedigree | +117 | +2.8% | 4 | brca1-hboc-3gen +42 (+3.3%) |
| primitive-extension | a0-baseline@oncology-mcode | +186 | +2.8% | 5 | nsclc-egfr-targeted +48 (+2.8%) |
| primitive-extension | a0-baseline@adi-polst | +150 | +2.7% | 5 | dnr-comfort-polst +43 (+2.5%) |
| primitive-extension | insurance-card | +79 | +2.6% | 5 | c4dic-hybrid-shl +16 (+1.7%) |
| primitive-extension | a0-baseline@cied-implant | +130 | +2.3% | 4 | crt-d-heart-failure +41 (+2.1%) |
| primitive-extension | a0-baseline@insurance-card | +82 | +1.6% | 5 | family-ppo-full +18 (+1.3%) |
| extra-identifier-first | insurance-card | +43 | +1.4% | 5 | family-ppo-full +10 (+1.2%) |
| coding-local-first | dental-chart | +178 | +1.3% | 4 | restorative-implants +52 (+1.4%) |
| coding-local-first | a0-baseline@pgx-cpic | +106 | +0.8% | 5 | high-risk-hybrid-shl +46 (+0.9%) |
| primitive-extension | ecg-strip | +131 | +0.8% | 9 | wearable-6lead-limb +24 (+1.8%) |
| coding-local-first | adi-polst | +32 | +0.8% | 5 | full-code-advance-directive +9 (+0.8%) |
| note-escapes | growth-chart | +7 | +0.7% | 2 | preterm-catchup-0-to-3y +5 (+1.1%) |

## Biggest costs with no added information, prepare verbatim

The perturbation adds no information (or removes some), so any growth is rigidity.

| perturbation | pack | Δ bytes | Δ % | n | worst sample |
|---|---|---:|---:|---:|---|
| display-uppercase | pgx-cpic | +7,844 | +510.7% | 5 | high-risk-hybrid-shl +3,147 (+604.0%) |
| display-uppercase | dental-chart | +12,558 | +489.2% | 4 | stage3-periodontitis +3,664 (+512.4%) |
| coding-duplicate | pgx-cpic | +6,880 | +447.9% | 5 | high-risk-hybrid-shl +2,904 (+557.4%) |
| fraction-zero | a0-baseline@cgm-agp | +28,630 | +426.1% | 5 | libre-14d +9,362 (+460.0%) |
| display-lowercase | pgx-cpic | +6,403 | +416.9% | 5 | high-risk-hybrid-shl +2,701 (+518.4%) |
| display-absent | pgx-cpic | +6,256 | +407.3% | 5 | high-risk-hybrid-shl +2,663 (+511.1%) |
| refs-relative | cgm-agp | +25,528 | +398.2% | 5 | libre-14d +8,673 (+438.9%) |
| refs-absolute | cgm-agp | +25,495 | +397.7% | 5 | libre-14d +8,668 (+438.7%) |
| refs-relative | a0-baseline@cgm-agp | +25,506 | +379.6% | 5 | libre-14d +8,666 (+425.8%) |
| refs-absolute | a0-baseline@cgm-agp | +25,493 | +379.4% | 5 | libre-14d +8,664 (+425.7%) |
| cc-text-from-display | pgx-cpic | +5,346 | +348.0% | 5 | high-risk-hybrid-shl +2,307 (+442.8%) |
| coding-duplicate | dental-chart | +8,489 | +330.7% | 4 | stage3-periodontitis +2,634 (+368.4%) |
| refs-relative | cycle-log | +59,199 | +287.5% | 20 | power-tracker +8,041 (+466.7%) |
| refs-absolute | cycle-log | +59,013 | +286.6% | 20 | power-tracker +8,011 (+464.9%) |
| coding-system-oid | pgx-cpic | +4,342 | +282.7% | 5 | high-risk-hybrid-shl +1,697 (+325.7%) |
| display-lowercase | dental-chart | +6,096 | +237.5% | 4 | stage3-periodontitis +1,893 (+264.8%) |
| display-absent | dental-chart | +5,938 | +231.3% | 4 | stage3-periodontitis +1,850 (+258.7%) |
| fraction-zero | cgm-agp | +12,108 | +188.9% | 5 | t1d-variable-14d +4,686 (+307.1%) |
| display-uppercase | ips-eu | +2,756 | +186.6% | 1 | mikko-virtanen-eu-ips +2,756 (+186.6%) |
| display-uppercase | ips-full | +8,344 | +173.2% | 6 | mikko-virtanen-eu-ips +2,751 (+185.8%) |
| reverse-component | dental-chart | +4,113 | +160.2% | 4 | stage3-periodontitis +1,394 (+195.0%) |
| refs-relative | a0-baseline@cycle-log | +52,497 | +148.3% | 20 | power-tracker +7,637 (+250.4%) |
| refs-absolute | a0-baseline@cycle-log | +52,312 | +147.8% | 20 | power-tracker +7,607 (+249.4%) |
| cc-text-from-display | dental-chart | +3,789 | +147.6% | 4 | stage3-periodontitis +1,283 (+179.4%) |
| tz-mixed | cgm-agp | +9,284 | +144.8% | 5 | libre-14d +3,041 (+153.9%) |
| tz-mixed | a0-baseline@cgm-agp | +9,285 | +138.2% | 5 | libre-14d +3,040 (+149.4%) |
| coding-system-oid | dental-chart | +3,140 | +122.3% | 4 | stage3-periodontitis +1,043 (+145.9%) |
| coding-system-oid | ips-eu | +1,344 | +91.0% | 1 | mikko-virtanen-eu-ips +1,344 (+91.0%) |
| coding-system-oid | ips-full | +4,207 | +87.3% | 6 | mikko-virtanen-eu-ips +1,347 (+91.0%) |
| display-uppercase | oncology-mcode | +2,580 | +79.8% | 5 | mcode-jenny-m-hybrid-shl +664 (+73.5%) |
| refs-relative | ips-eu | +1,103 | +74.7% | 1 | mikko-virtanen-eu-ips +1,103 (+74.7%) |
| display-uppercase | cied-implant | +1,694 | +68.6% | 4 | crt-d-heart-failure +518 (+61.2%) |
| display-uppercase | insurance-card | +1,873 | +67.7% | 5 | c4dic-hybrid-shl +537 (+58.7%) |
| refs-relative | ips-full | +3,222 | +66.9% | 6 | mikko-virtanen-eu-ips +1,108 (+74.8%) |
| refs-relative | pgx-cpic | +1,013 | +66.0% | 5 | high-risk-hybrid-shl +324 (+62.2%) |
| refs-absolute | pgx-cpic | +985 | +64.1% | 5 | high-risk-hybrid-shl +318 (+61.0%) |
| coding-system-oid | oncology-mcode | +2,025 | +62.6% | 5 | nsclc-egfr-targeted +503 (+63.0%) |
| refs-relative | dental-chart | +1,592 | +62.0% | 4 | restorative-implants +436 (+64.3%) |
| refs-absolute | dental-chart | +1,590 | +61.9% | 4 | restorative-implants +436 (+64.3%) |
| refs-relative | growth-chart | +788 | +53.0% | 4 | full-childhood-0-to-18y +357 (+80.4%) |

## Biggest costs that add information (no control), prepare verbatim

Δ includes the new content itself; read it as the price of that content, high only where it is far above the content's own size.

| perturbation | pack | Δ bytes | Δ % | n | worst sample |
|---|---|---:|---:|---:|---|
| ids-uuid | cgm-agp | +250,467 | +3906.8% | 5 | libre-14d +86,774 (+4391.4%) |
| ids-uuid | a0-baseline@cgm-agp | +250,203 | +3723.8% | 5 | libre-14d +86,724 (+4261.6%) |
| refs-urn-uuid | cgm-agp | +187,493 | +2924.6% | 5 | libre-14d +65,151 (+3297.1%) |
| refs-urn-uuid | a0-baseline@cgm-agp | +187,504 | +2790.7% | 5 | libre-14d +65,156 (+3201.8%) |
| ids-uuid | cycle-log | +483,394 | +2347.5% | 20 | power-tracker +61,172 (+3550.3%) |
| meta-source | cgm-agp | +118,293 | +1845.2% | 5 | libre-14d +40,550 (+2052.1%) |
| refs-urn-uuid | cycle-log | +362,793 | +1761.8% | 20 | power-tracker +47,530 (+2758.6%) |
| meta-source | a0-baseline@cgm-agp | +117,832 | +1753.7% | 5 | libre-14d +40,463 (+1988.4%) |
| ids-uuid | a0-baseline@cycle-log | +479,354 | +1354.5% | 20 | power-tracker +61,305 (+2010.0%) |
| meta-source | cycle-log | +233,810 | +1135.4% | 20 | power-tracker +29,194 (+1694.4%) |
| meta-lastUpdated | cgm-agp | +70,638 | +1101.8% | 5 | libre-14d +24,102 (+1219.7%) |
| meta-lastUpdated | a0-baseline@cgm-agp | +70,537 | +1049.8% | 5 | libre-14d +24,080 (+1183.3%) |
| refs-urn-uuid | a0-baseline@cycle-log | +357,334 | +1009.7% | 20 | power-tracker +47,280 (+1550.2%) |
| element-ids | cgm-agp | +60,894 | +949.8% | 5 | libre-14d +20,885 (+1056.9%) |
| element-ids | a0-baseline@cgm-agp | +57,834 | +860.8% | 5 | libre-14d +19,827 (+974.3%) |
| element-ids | dental-chart | +21,871 | +852.0% | 4 | stage3-periodontitis +6,524 (+912.4%) |
| element-ids | pgx-cpic | +12,887 | +839.0% | 5 | high-risk-hybrid-shl +5,068 (+972.7%) |
| fraction-ms | a0-baseline@cgm-agp | +51,450 | +765.7% | 5 | libre-14d +16,918 (+831.4%) |
| meta-lastUpdated | cycle-log | +139,888 | +679.3% | 20 | power-tracker +17,409 (+1010.4%) |
| entries-shuffled | cgm-agp | +43,129 | +672.7% | 5 | t1d-variable-14d +15,215 (+997.1%) |
| meta-source | a0-baseline@cycle-log | +229,286 | +647.9% | 20 | power-tracker +29,094 (+953.9%) |
| entries-shuffled | a0-baseline@cgm-agp | +43,123 | +641.8% | 5 | t1d-variable-14d +15,214 (+958.7%) |
| coding-userSelected | pgx-cpic | +9,057 | +589.6% | 5 | high-risk-hybrid-shl +3,591 (+689.3%) |
| ids-numeric | cgm-agp | +34,175 | +533.1% | 5 | libre-14d +11,874 (+600.9%) |
| coding-local-last | pgx-cpic | +7,968 | +518.8% | 5 | high-risk-hybrid-shl +3,239 (+621.7%) |

## Pack × perturbation, prepare verbatim (Δ %)

Blank: did not apply to any sample. `!` marks failures in that cell.

| perturbation | vs | a0-baseline | ips-full | a0-baseline@ips-full | ips-eu | adi-polst | a0-baseline@adi-polst | bp-smbp | a0-baseline@bp-smbp | cgm-agp | a0-baseline@cgm-agp | cied-implant | a0-baseline@cied-implant | dental-chart | a0-baseline@dental-chart | ecg-strip | a0-baseline@ecg-strip | eye-exam | a0-baseline@eye-exam | genetic-pedigree | a0-baseline@genetic-pedigree | growth-chart | a0-baseline@growth-chart | insurance-card | a0-baseline@insurance-card | oncology-mcode | a0-baseline@oncology-mcode | pgx-cpic | a0-baseline@pgx-cpic | cycle-log | a0-baseline@cycle-log |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| coding-local-first | control | -0.3% | +25.5% | +0.0% | +27.4% | +0.8% | -0.1% | +0.1% | -0.0% | +0.0% | -0.0% | +0.7% | +0.2% | +1.3% | -0.2% | -0.0% | -0.0% | -0.0% | -0.1% | +0.1% | +0.1% | +0.2% | -0.1% | +0.0% | +0.0% | +0.3% | +0.2% | +3.6% | +0.8% | +15.1% | -0.0% |
| coding-local-last | sample (+content) | +12.2% | +52.1% | +18.0% | +49.7% | +21.1% | +12.3% | +26.8% | +10.5% | +2.7% | +2.1% | +47.2% | +14.2% | +431.2% | +22.2% | +2.3% | +1.7% | +29.5% | +14.1% | +32.5% | +17.9% | +24.3% | +12.6% | +38.7% | +18.9% | +47.5% | +14.4% | +518.8% | +10.7% | +21.6% | +8.2% |
| coding-duplicate | sample | +4.8% | +15.0% | +6.1% | +16.8% | +6.2% | +4.8% | +10.5% | +3.8% | +0.7% | +0.4% | +16.6% | +5.9% | +330.7% | +8.8% | +0.6% | +0.4% | +10.9% | +5.5% | +11.4% | +5.6% | +8.5% | +3.4% | +14.7% | +6.8% | +23.2% | +5.4% | +447.9% | +4.9% | +7.8% | +2.8% |
| coding-reversed | sample | +0.0% | +6.5% | +0.0% |  | +0.0% | -0.0% | +0.7% | +0.0% |  |  | -0.5% | -0.2% | +50.4% | -0.1% |  |  | -2.0% | -2.7% |  |  | +4.0% | +2.3% | +0.8% | -0.3% | +0.0% | -0.0% |  |  |  |  |
| display-uppercase | sample | +9.4% | +173.2% | +30.1% | +186.6% | +43.5% | +13.8% | +38.9% | +9.0% | +3.5% | +1.9% | +68.6% | +15.2% | +489.2% | +15.5% | +1.7% | +0.9% | +48.0% | +13.5% | +40.8% | +17.2% | +42.1% | +13.6% | +67.7% | +21.2% | +79.8% | +15.8% | +510.7% | +7.9% | +32.5% | +5.6% |
| display-lowercase | sample | +1.7% | +44.1% | +5.6% | +52.0% | +2.8% | +1.0% | +8.4% | +1.4% | +0.5% | +0.0% | +15.1% | +1.2% | +237.5% | +0.6% | +0.5% | +0.2% | +6.1% | +0.8% | +6.4% | +1.1% | +6.0% | -0.2% | +17.6% | +3.8% | +20.6% | +2.4% | +416.9% | +1.9% | +5.0% | -0.5% |
| display-synonym | sample (+content) | +1.5% | +42.8% | +1.7% | +45.6% | +5.8% | +1.8% | +10.4% | +1.0% | +0.7% | +0.3% | +23.5% | +6.2% | +317.5% | +7.6% | +0.5% | +0.2% | +9.7% | +2.1% | +10.0% | +3.9% | +8.8% | +2.6% | +16.5% | +6.0% | +23.1% | +2.7% | +454.5% | +4.3% | +6.9% | -0.2% |
| display-absent | sample | -15.8% | +35.0% | -17.8% | +38.9% | +0.9% | -14.1% | +3.5% | -11.8% | +0.5% | -1.1% | +13.0% | -21.1% | +231.3% | -16.7% | +0.2% | -1.5% | +2.0% | -14.9% | +1.4% | -9.2% | +5.0% | -8.5% | +6.5% | -7.7% | +3.2% | -23.1% | +407.3% | -4.1% | +3.9% | -10.9% |
| display-added | sample (+content) | +2.6% |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |
| cc-text-from-display | sample | +0.9% | +5.6% | +1.0% | +5.3% | +2.0% | +0.2% | +4.8% | +0.1% | +0.5% | +0.1% | +0.6% | +0.3% | +147.6% | +0.1% | +0.1% | -0.0% | +4.4% | +0.1% | +5.4% | +0.3% | +4.4% | +0.3% | +4.3% | +0.4% | +14.7% | +0.2% | +348.0% | +0.2% | +4.9% | +0.2% |
| cc-text-absent | sample |  | +23.6% | -7.4% |  | -8.5% | -6.0% | +31.9% | -5.1% |  |  | -22.3% | -13.9% | +23.5% | -14.9% | -1.5% | -1.8% | -2.2% | -2.0% | -3.7% | -2.1% | +0.6% | -0.2% | -3.4% | -3.2% | -18.7% | -9.4% | +41.7% | -24.1% | -3.4% | -1.8% |
| coding-version | sample (+content) | +6.8% | +8.7% | +3.9% | +5.8% | +6.1% | +3.4% | +11.0% | +3.6% | +0.7% | +0.4% | +7.0% | +2.1% | +36.3% | +4.5% | +1.4% | +1.1% | +9.2% | +4.1% | +9.4% | +4.2% | +4.8% | +2.3% |  |  | +21.0% | +4.2% | +204.6% | +1.4% | +3.9% | +2.0% |
| coding-userSelected | sample (+content) | +4.3% | +100.6% | +13.5% | +103.9% | +37.3% | +10.0% | +41.7% | +5.1% | +2.6% | +0.7% | +106.1% | +3.6% | +380.4% | +7.3% | +2.1% | +0.6% | +47.4% | +7.2% | +48.1% | +18.4% | +34.7% | +9.4% | +54.6% | +18.3% | +74.0% | +8.2% | +589.6% | +4.5% | +59.5%! | +1.9% |
| coding-system-oid | sample | +3.6% | +87.3% | +4.4% | +91.0% | +34.6% | +1.1% | +28.7% | +1.8% | +3.0% | +1.1% | +13.0% | +0.7% | +122.3% | +5.0% | +1.9% | +0.8% | +35.7% | +0.9% | +25.9% | +2.7% | +29.0% | +3.8% | +1.7% | +1.0% | +62.6% | +1.3% | +282.7% | -1.3% | +25.2% | +1.8% |
| reverse-identifier | sample |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |
| reverse-name | sample |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |
| reverse-telecom | sample |  |  |  |  | +0.1% | +0.0% |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  | +0.0% | +0.0% |  |  |  |  |  |  |
| reverse-address | sample |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |
| reverse-component | sample |  | +0.0% | +0.0% | +0.0% |  |  | +19.2% | +12.5% |  |  | +0.0% | +0.0% | +160.2% | -0.0% |  |  | -0.1% | +0.1% | +0.0% | +0.0% |  |  |  |  |  |  | +16.4% | +0.1% | +0.0% | -0.0% |
| reverse-extension | sample |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  | +0.7% | +0.4% |  |  |  |  | +0.0% | +0.0% |  |  |  |  |
| reverse-category | sample |  |  |  |  | +0.0% | +0.0% |  |  |  |  |  |  |  |  |  |  |  |  | +0.4% | +0.0% |  |  |  |  |  |  | +2.9% | +0.0% |  |  |
| reverse-performer | sample |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  | +0.9% | +0.6% |  |  |  |  |  |  |  |  |
| reverse-note | sample |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  | +0.0% | +0.0% |  |  |  |  | +0.0% | +0.0% | +14.6% | +0.0% |  |  |
| reverse-section | sample | +0.0% | +1.1% | +0.4% | +1.4% | -0.1% | -0.1% |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |
| reverse-entry | sample |  | +31.8% | +0.4% | +34.9% | +0.2% | +0.1% |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |
| extra-identifier-first | control |  | -0.0% | +0.0% | +0.1% | +0.0% | -0.0% |  |  | -0.1% | +0.0% | -0.2% | -0.1% |  |  |  |  | -0.1% | +0.0% |  |  |  |  | +1.4% | -0.1% | +0.1% | +0.0% |  |  |  |  |
| extra-telecom-first | control |  |  |  |  | -0.1% | -0.0% |  |  |  |  | +0.0% | +0.0% |  |  |  |  | -0.0% | +0.0% |  |  |  |  | -0.4% | -0.2% | -0.0% | +0.0% |  |  |  |  |
| extra-name-first | control | -0.0% | +0.0% | +0.0% | -0.1% | -0.0% | +0.0% | +0.0% | +0.0% | +0.0% | -0.0% | +0.0% | -0.0% | +0.0% | +0.0% | +0.0% | -0.0% | -0.1% | -0.0% | +0.0% | -0.1% | +0.1% | +0.0% | +0.0% | +0.0% | +0.1% | +0.0% | +0.0% | +0.0% | -0.0% | -0.0% |
| extra-address-first | control |  | -0.0% | +0.0% |  | +0.0% | -0.0% |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |
| extra-category-first | control | +0.0% | +6.2% | -0.0% | +6.4% | -0.0% | +0.0% | +0.0% | +0.1% | +0.0% | -0.1% | +0.0% | +0.1% | -0.1% | +0.0% | +0.0% | +0.0% | -0.0% | -0.0% | +0.0% | +0.0% | +0.0% | -0.0% |  |  | +0.0% | +0.1% | +0.0% | +0.0% | +0.0% | +0.0% |
| extra-performer-first | control | +0.0% | -0.0% | +0.0% | +0.1% | +0.0% | -0.0% | +0.0% | -0.0% |  |  | -0.0% | +0.0% | -0.1% | +0.0% |  |  | -0.0% | -0.0% | +0.0% | +0.0% | +0.0% | +0.0% |  |  |  |  | +0.0% | -0.0% |  |  |
| extra-note-first | control |  | +0.0% | +0.0% |  | +0.0% | +0.0% | +0.0% | -0.0% |  |  | -0.1% | -0.0% | -0.1% | +0.0% | -0.0% | -0.0% | +0.0% | -0.1% | -0.0% | -0.1% | +0.0% | +0.0% |  |  | -0.1% | +0.0% | +0.1% | -0.0% |  |  |
| extra-extension-first | control |  | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | -0.0% |  |  |  |  |  |  |  |  | +0.0% | +0.0% | -1.0% | -0.6% |  |  | -0.0% | +0.0% | -0.1% | -0.0% |  |  |  |  |
| entries-reversed | sample | +0.1% | +1.2% | -0.0% | +1.4% | -0.1% | -0.1% | +1.8% | +0.5% | +0.5% | +0.6% | +0.1% | +0.4% | +5.4% | +0.3% | +12.1% | +0.0% | +0.4% | +0.9% | +2.2% | +0.3% | +6.9% | +3.3% | +0.8% | +0.4% | +0.3% | +0.3% | +7.5% | +0.6% | +52.5% | +8.4% |
| entries-shuffled | sample (+content) | +1.0% | +8.4% | +2.8% | +13.1% | +0.3% | +0.0% | +24.9% | +20.3% | +672.7% | +641.8% | +0.3% | +0.4% | +10.6% | +3.2% | +2.8% | +0.0% | +4.0% | +3.3% | +3.5% | +1.1% | +30.5% | +17.1% | +0.4% | +0.3% | +1.3% | +0.9% | +20.6% | +2.4% | +170.3% | +70.8% |
| patient-last | sample | -0.0% | -0.0% | -0.0% | -0.4% | -0.2% | -0.2% | +0.7% | +0.3% | +0.3% | +0.3% | -0.0% | +0.0% | +1.4% | +0.2% | +0.0% | -0.0% | -0.1% | +0.4% | +0.9% | +0.2% | +3.9% | +1.3% | +0.5% | +0.3% | -0.1% | +0.1% | +1.9% | +0.1% | +31.2% | +8.2% |
| patient-first | sample | +0.0% | +34.5% | -0.1% | +36.0% | +0.7% | -0.4% |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |
| refs-urn-uuid | sample (+content) | +27.0% | +104.0% | +41.9% | +132.6% | +27.1% | +17.7% | +182.6% | +103.6% | +2924.6% | +2790.7% | +27.9% | +12.3% | +323.6% | +60.2% | +3.3% | +2.8% | +107.3% | +65.0% | +47.5% | +32.1% | +223.6% | +137.6% | +14.8% | +7.4% | +45.4% | +22.8% | +182.6% | +22.8% | +1761.8% | +1009.7% |
| refs-absolute | sample | -4.5% | +32.9% | +12.3% | +38.4% | +11.3% | +7.1% | +34.1% | +19.7% | +397.7% | +379.4% | +10.6% | +4.6% | +61.9% | +13.5% | +2.0% | +1.7% | +24.2% | +15.1% | +18.4% | +11.6% | +51.9% | +30.2% | +10.6% | +4.9% | +16.3% | +7.9% | +64.1% | +5.9% | +286.6% | +147.8% |
| refs-relative | sample | -4.4% | +66.9% | +12.2% | +74.7% | +12.1% | +7.2% | +35.0% | +20.0% | +398.2% | +379.6% | +11.8% | +4.7% | +62.0% | +13.9% | +2.1% | +1.8% | +28.8% | +15.9% | +19.6% | +11.9% | +53.0% | +30.4% | +11.3% | +5.1% | +18.9% | +8.3% | +66.0% | +6.1% | +287.5% | +148.3% |
| refs-display | sample (+content) | +3.2% | +21.3% | +4.0% | +22.6% | +10.5% | +3.9% | +2.6% | +1.2% | +0.9% | +0.6% | +3.9% | +1.2% | +9.1% | +1.0% | +0.5% | +0.4% | +7.1% | +2.8% | +3.3% | +1.4% | +8.2% | +3.7% | +3.5% | +1.6% | +9.2% | +2.2% | +66.0% | +2.8% | +1.2% | +1.0% |
| refs-contained | sample | -2.5% | +4.8%! | +0.0%! | ! |  |  |  |  |  |  | +4.8%! | +2.5%! |  |  | +0.4% | +0.1% |  |  | +1.3% | +0.3% |  |  | +1.9% | +0.4% | +1.4% | +0.4% |  |  |  |  |
| ids-uuid | sample (+content) | +58.5% | +165.6% | +66.4% | +198.6% | +51.0% | +33.0% | +279.8% | +155.8% | +3906.8% | +3723.8% | +52.3% | +23.5% | +263.0% | +98.2% | +6.2% | +5.2% | +168.7% | +101.9% | +84.4% | +54.9% | +342.2% | +211.1% | +26.7% | +14.6% | +79.4% | +40.0% | +299.9% | +35.9% | +2347.5% | +1354.5% |
| ids-numeric | sample (+content) | +1.3% | +19.2% | +8.0% | +23.4% | +6.1% | +4.0% | +35.3% | +18.5% | +533.1% | +508.6% | +5.9% | +2.8% | +25.9% | +10.4% | +0.8% | +0.7% | +19.2% | +11.6% | +9.9% | +5.3% | +42.2% | +24.1% | +3.6% | +1.9% | +9.4% | +4.8% | +40.8% | +1.8% | +329.1% | +188.9% |
| ids-absent | sample | -11.2% | -8.0% | -2.4% | -8.7% | -3.6% | -1.7% | -2.7% | -2.7% | -0.9% | -0.8% | -3.4% | -1.1% | -38.9% | -2.7% | -0.5% | -0.3% | -10.6% | -5.4% | -2.7% | -3.0% | -9.7% | -7.2% | -1.8% | -0.8% | -4.5% | -1.7% | -0.5% | -3.5% | -3.3% | -1.8% |
| meta-lastUpdated | sample (+content) | +22.4% | +61.2% | +20.3% | +69.8% | +18.9% | +10.5% | +85.0% | +46.5% | +1101.8% | +1049.8% | +19.9% | +6.9% | +89.6% | +29.5% | +2.4% | +1.7% | +57.6% | +32.1% | +28.0% | +17.1% | +113.8% | +66.4% | +8.7% | +4.0% | +30.7% | +11.7% | +96.1% | +11.6% | +679.3% | +405.4% |
| meta-versionId | sample (+content) | +4.3% | +19.5% | +3.3% | +18.3% | +5.8% | +1.8% | +12.9% | +5.1% | +75.0% | +70.5% | +6.8% | +1.2% | +14.9% | +3.6% | +0.8% | +0.3% | +12.8% | +5.0% | +7.5% | +2.9% | +24.4% | +10.9% | +2.4% | +0.8% | +10.7% | +1.8% | +22.7% | +2.1% | +56.8% | +30.7% |
| meta-source | sample (+content) | +38.4% | +102.3% | +36.6% | +116.4% | +32.2% | +18.4% | +148.7% | +80.4% | +1845.2% | +1753.7% | +33.8% | +13.1% | +149.9% | +52.5% | +4.1% | +2.9% | +101.2% | +56.7% | +50.2% | +30.7% | +196.6% | +112.6% | +16.6% | +8.6% | +53.1% | +22.2% | +168.2% | +21.1% | +1135.4% | +647.9% |
| meta-profile-versioned | sample (+content) |  | +15.2% | +1.0% | +11.2% | +10.1% | +1.5% | +7.8% | +1.2% | +3.0% | +0.6% | +15.1% | +1.3% | +10.6% | +0.9% | +1.9% | +0.4% | +15.6% | +1.4% | +10.9% | +1.7% | +20.4% | +2.8% | +13.7% | +1.5% | +26.7% | +1.6% | +18.7% | +0.6% |  |  |
| meta-profile-absent | sample |  | +37.3% | -5.2% | +38.7% | +0.4% | -6.1% | +4.1% | -3.6% | +0.0% | -4.0% | +1.3% | -5.5% | +15.9% | -3.3% | +0.1% | -2.7% | +6.6% | -8.2% | +4.0% | -5.4% | +6.3% | -10.6% | +4.0% | -5.9% | +11.2% | -12.4% | +48.6% | -2.5% |  |  |
| meta-profile-us-core | sample (+content) | +6.7% |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  | +9.6% | +3.0% |
| meta-empty | sample | +0.5% |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  | +5.9% | +0.8% |
| date-to-datetime | sample (+content) | +5.6% | +5.1% | +2.2% | +5.8% | +1.6% | +1.0% |  |  |  |  | +1.3% | +0.5% | +1.7% | +1.1% |  |  | +2.2% | +1.3% | +1.7% | +1.3% | +16.3% | +8.5% | +1.7% | +1.4% | +4.3% | +2.2% | +2.2% | +0.6% | +3.3% | +8.6% |
| datetime-to-date | sample | -0.5% | +0.2% | -0.1% | -0.1% | +0.2% | -0.1% | -0.5% | -4.1% | -9.0% | +47.3% |  |  |  |  | -0.1% | -0.1% | -8.5% | -5.2% |  |  |  |  |  |  |  |  |  |  | -36.3% | -23.8% |
| tz-z-to-plus00 | sample | +1.1% | +0.6% | +0.3% | +0.3% | +1.1% | +0.8% |  |  |  |  |  |  |  |  | +0.3% | +0.2% |  |  |  |  |  |  | +1.0% | +0.8% |  |  |  |  |  |  |
| tz-to-utc | sample |  | -0.5% | -0.2% | -0.5% | -1.1% | -0.8% | +0.4% | -0.4% | -0.2% | -0.2% |  |  |  |  |  |  | -2.3% | -1.4% |  |  |  |  |  |  |  |  |  |  | +8.8% | -0.6% |
| tz-to-local-0500 | sample | +1.2% | +0.7% | +0.3% | +0.0% | +1.2% | +0.9% | +0.2% | +0.1% |  |  |  |  |  |  | +0.3% | +0.3% | -2.0% | -1.2% |  |  |  |  | +1.1% | +0.9% |  |  |  |  | +9.0% | -0.8% |
| tz-mixed | sample | +1.7% | +0.9% | +0.3% | -0.1% | +1.4% | +0.8% | +21.5% | +6.3% | +144.8% | +138.2% |  |  |  |  | +0.4% | +0.3% | +0.6% | +0.3% |  |  |  |  | +2.1% | +0.7% |  |  |  |  | +24.8% | +6.3% |
| seconds-added | sample |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |
| fraction-zero | sample | +1.0% | +0.6% | +0.3% | +0.5% | +1.2% | +0.8% | +5.6% | +21.2% | +188.9% | +426.1% |  |  |  |  | +0.2% | +0.2% | +5.0% | +3.3% |  |  |  |  | +0.8% | +0.8% |  |  |  |  | +6.9% | +26.9% |
| fraction-ms | sample (+content) | +3.1% | +1.7% | +0.6% | +0.7% | +3.6% | +2.1% | +62.9% | +54.8% | +495.4% | +765.7% |  |  |  |  | +0.5% | +0.4% | +23.6% | +14.9% |  |  |  |  | +3.7% | +1.6% |  |  |  |  | +73.8% | +69.1% |
| decimal-trailing-zero | sample (+content) | ! | ! | ! | ! |  |  | +11.7% | +6.4% | +42.2% | +40.3% | +1.0%! | +0.4%! | ! | ! | +0.3% | -0.0% | ! | ! | +1.6% | +1.0% | ! | ! | +0.5% | +0.3% | +0.1% | +0.0% |  |  | +18.0%! | +10.7%! |
| decimal-extra-digit | sample (+content) | +1.9% | +1.1% | +0.4% | +1.4% |  |  | +14.6% | +8.3% | +75.9% | +72.5% | +1.1% | +0.4% | +152.7% | +7.2% | +0.3% | +0.0% | +4.4% | +2.4% | +1.8% | +1.2% | +7.1% | +4.4% | +1.0% | +0.5% | +0.1% | +0.0% |  |  | +20.5% | +11.9% |
| decimal-exponent | sample | ! | ! | ! | ! |  |  | ! | ! | ! | ! | ! | ! | ! | ! |  |  | ! | ! | ! | ! | ! | ! | ! | ! | ! | ! |  |  | ! | ! |
| keys-reversed | sample | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% |
| pretty-printed | sample | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% |
| narrative-generated | sample (+content) | +22.3% | +48.7% | +15.2% | +46.2% | +13.3% | +8.6% | +20.1% | +10.9% | +6.6% | +5.7% | +26.0% | +11.1% | +25.0% | +6.8% | +4.1% | +3.6% | +32.0% | +17.0% | +31.1% | +20.5% | +41.0% | +20.8% | +19.1% | +10.2% | +38.6% | +17.7% | +90.1% | +8.2% | +20.7% | +9.9% |
| narrative-additional | sample (+content) | +22.3% | +49.0% | +15.2% | +46.4% | +13.5% | +8.7% | +20.1% | +10.9% | +6.6% | +5.7% | +26.0% | +11.1% | +25.1% | +6.8% | +4.1% | +3.6% | +32.0% | +17.0% | +31.1% | +20.5% | +41.1% | +20.8% | +19.1% | +10.2% | +38.5% | +17.7% | +90.1% | +8.2% | +20.7% | +9.9% |
| ext-unknown | sample (+content) | +6.2% | +5.7% | +2.6% | +4.2% | +5.3% | +3.5% | +6.7% | +3.7% | +2.1% | +2.0% | +5.5% | +2.6% | +11.5% | +2.2% | +1.5% | +1.4% | +7.5% | +4.7% | +7.9% | +5.2% | +10.4% | +6.6% | +5.6% | +3.2% | +6.0% | +3.7% | +10.4% | +1.5% | +9.4% | +3.1% |
| ext-unknown-first | control | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | -0.1% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | -0.0% | -0.0% | -0.8% | -0.7% | +0.0% | +0.0% | +0.1% | +0.0% | -0.0% | -0.0% | +0.0% | +0.0% | +0.0% | +0.0% |
| modifier-extension | control | +0.0% | +0.0% | -0.0% | +0.0% | -0.1% | +0.0% | -1.5% | -0.8% | -0.0% | +0.0% | -0.0% | -0.0% | +0.0% | +0.0% | +0.0% | +0.0% | -0.3% | -0.3% | -2.4% | -1.4% | +0.1% | +0.0% | +0.0% | -0.1% | -0.0% | -0.5% | +0.1% | +0.0% | +0.0% | +0.0% |
| primitive-extension | control | +6.5% | +7.6% | +3.7% | +9.7% | +3.9% | +2.7% | +10.6% | +6.9% | +85.5% | +81.9% | +4.2% | +2.3% | +10.3% | +6.7% | +0.8% | +0.7% | +9.2% | +6.4% | +3.5% | +2.8% | +17.6% | +12.4% | +2.6% | +1.6% | +6.1% | +2.8% | +15.7% | +3.1% | +50.8% | +34.3% |
| element-ids | sample (+content) | +14.9% | +153.3% | +33.3% | +164.3% | +58.9% | +18.1% | +360.7% | +182.2% | +949.8% | +860.8% | +141.0% | +14.4% | +852.0% | +161.6% | +3.1% | +1.4% | +127.3% | +51.9% | +70.2% | +33.9% | +140.2% | +72.5% | +108.4% | +34.7% | +98.9% | +20.5% | +839.0% | +37.9% | +96.6%! | +266.6% |
| unicode-names | sample (+content) | +0.4% | +0.3% | +0.1% | +0.2% | +0.6% | +0.4% | +0.2% | +0.2% | +0.2% | +0.2% | +0.4% | +0.1% | +0.4% | +0.1% | +0.1% | +0.1% | +0.4% | +0.2% | +0.3% | +0.2% | +0.7% | +0.5% | +0.6% | +0.3% | +0.3% | +0.2% | +0.8% | +0.1% | +0.2% | +0.1% |
| note-escapes | control |  | +0.4% | +0.0% |  | +0.3% | +0.1% | +0.3% | +0.1% |  |  | +0.5% | +0.2% | +0.5% | +0.2% | +0.1% | +0.1% | +0.5% | +0.3% | +0.5% | +0.3% | +0.7% | +0.5% |  |  | +0.6% | +0.3% | -0.1% | -0.2% |  |  |
| bundle-type-swap | sample | +0.0% | +0.2% | -0.0% | +0.0% | +0.3% | -0.0% | +0.2% | -0.0% | +0.2% | -0.0% | +0.2% | +0.0% | +0.3% | -0.0% | +0.1% | +0.0% | +0.3% | -0.0% | +0.3% | +0.0% | +0.6% | +0.0% | +0.4% | +0.0% | +0.3% | -0.0% | +0.7% | +0.0% | +0.2% | +0.0% |
| bundle-searchset | sample (+content) | +9.0% | +9.8% | +3.9% | +6.6% | +8.4% | +5.4% | +12.7% | +7.1% | +54.0% | +51.4% | +10.0% | +4.3% | +27.0% | +4.5% | +3.2% | +2.6% | +11.9% | +7.0% | +10.0% | +6.5% | +23.8% | +13.0% | +9.8% | +5.2% | +10.0% | +4.8% | +24.0% | +3.1% | +71.7%! | +28.0% |
| bundle-identifier-added | sample (+content) | +3.6% |  |  |  |  |  | +2.7% | +1.5% | +1.5% | +1.4% | +2.9% | +1.4% | +3.0% | +1.0% | +1.0% | +0.9% | +2.9% | +1.7% | +3.0% | +2.0% | +5.5% | +3.3% | +3.5% | +2.0% | +2.8% | +1.4% | +6.3% | +0.8% | +1.9% | +1.1% |
| bundle-identifier-removed | sample |  | -2.7% | -1.0% | -1.8% | -2.8% | -1.8% |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |
| bundle-timestamp-added | sample (+content) |  |  |  |  |  |  | +1.6% | +0.9% | +0.9% | +0.9% | +2.5% | +1.0% | +2.5% | +0.8% | +0.8% | +0.7% | +2.3% | +1.3% | +2.4% | +1.7% | +4.1% | +2.6% | +2.9% | +1.6% | +2.3% | +1.1% | +5.1% | +0.6% | +1.6% | +0.9% |
| bundle-timestamp-ms | sample (+content) | +2.0% | +1.6% | +0.5% | +0.3% | +2.1% | +1.0% |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  | +0.4% | +0.2% |
| bundle-signature | sample (+content) | +10.9% | +7.8% | +3.2% | +4.7% | +8.2% | +5.7% | +8.0% | +4.6% | +4.3% | +4.0% | +9.7% | +4.2% | +9.4% | +3.7% | +3.3% | +2.8% | +9.6% | +5.7% | +9.1% | +6.3% | +15.9% | +9.9% | +11.1% | +5.8% | +9.2% | +4.5% | +18.8% | +2.5% | +6.0% | +3.4% |
| bundle-meta-lastUpdated | sample (+content) | +2.0% | +1.4% | +0.6% | +0.6% | +1.7% | +1.2% | +1.6% | +0.8% | +0.9% | +0.8% | +1.9% | +0.7% | +1.8% | +0.5% | +0.6% | +0.5% | +2.0% | +1.0% | +1.9% | +1.1% | +3.4% | +1.8% | +2.1% | +1.0% | +1.8% | +0.8% | +3.8% | +0.4% | +1.1% | +0.6% |

## Biggest costs against the control, prepare compact

Same information, unexpected form or position: the whole Δ is rigidity.

| perturbation | pack | Δ bytes | Δ % | n | worst sample |
|---|---|---:|---:|---:|---|
| primitive-extension | cgm-agp | +5,628 | +85.9% | 5 | libre-14d +1,898 (+94.8%) |
| primitive-extension | a0-baseline@cgm-agp | +5,650 | +81.7% | 5 | libre-14d +1,900 (+91.6%) |
| primitive-extension | cycle-log | +12,089 | +52.3% | 20 | power-tracker +1,462 (+79.9%) |
| primitive-extension | a0-baseline@cycle-log | +12,782 | +34.4% | 20 | power-tracker +1,577 (+49.7%) |
| primitive-extension | growth-chart | +287 | +17.7% | 4 | full-childhood-0-to-18y +119 (+25.0%) |
| coding-local-first | cycle-log | +3,776 | +14.9% | 20 | wellness-diary +950 (+42.6%) |
| primitive-extension | pgx-cpic | +276 | +14.9% | 5 | high-risk-hybrid-shl +86 (+14.3%) |
| primitive-extension | a0-baseline@growth-chart | +323 | +12.8% | 4 | full-childhood-0-to-18y +132 (+17.2%) |
| primitive-extension | bp-smbp | +316 | +10.5% | 4 | stage2-90d +155 (+14.4%) |
| primitive-extension | eye-exam | +346 | +9.0% | 6 | poag-glaucoma-3yr +136 (+10.8%) |
| primitive-extension | a0-baseline@bp-smbp | +354 | +6.9% | 4 | stage2-90d +172 (+9.9%) |
| primitive-extension | a0-baseline | +153 | +6.9% | 5 | childhood-immunizations-2020 +75 (+8.9%) |
| primitive-extension | a0-baseline@dental-chart | +542 | +6.8% | 4 | restorative-implants +144 (+6.4%) |
| primitive-extension | a0-baseline@eye-exam | +423 | +6.7% | 6 | poag-glaucoma-3yr +167 (+8.7%) |
| primitive-extension | ips-eu | +122 | +6.2% | 1 | mikko-virtanen-eu-ips +122 (+6.2%) |
| primitive-extension | oncology-mcode | +199 | +5.7% | 5 | mcode-jenny-m-hybrid-shl +51 (+5.4%) |
| primitive-extension | ips-full | +328 | +5.1% | 6 | mikko-virtanen-eu-ips +122 (+6.2%) |
| coding-local-first | ips-full | +340 | +4.0% | 6 | mikko-virtanen-eu-ips +82 (+3.1%) |
| extra-category-first | ips-full | +256 | +4.0% | 6 | mikko-virtanen-eu-ips +70 (+3.5%) |
| primitive-extension | cied-implant | +102 | +3.8% | 4 | crt-d-heart-failure +33 (+3.7%) |
| primitive-extension | a0-baseline@ips-full | +448 | +3.7% | 6 | mikko-virtanen-eu-ips +171 (+4.8%) |
| primitive-extension | adi-polst | +127 | +3.6% | 5 | dnr-comfort-polst +36 (+3.4%) |
| extra-category-first | ips-eu | +69 | +3.5% | 1 | mikko-virtanen-eu-ips +69 (+3.5%) |
| primitive-extension | genetic-pedigree | +99 | +3.4% | 4 | brca1-hboc-3gen +36 (+4.2%) |
| primitive-extension | a0-baseline@pgx-cpic | +391 | +3.1% | 5 | high-risk-hybrid-shl +131 (+2.8%) |
| primitive-extension | dental-chart | +71 | +3.1% | 4 | caries-recall +18 (+3.3%) |
| coding-local-first | ips-eu | +81 | +3.1% | 1 | mikko-virtanen-eu-ips +81 (+3.1%) |
| primitive-extension | a0-baseline@genetic-pedigree | +125 | +3.1% | 4 | brca1-hboc-3gen +43 (+3.4%) |
| primitive-extension | a0-baseline@adi-polst | +148 | +2.7% | 5 | dnr-comfort-polst +43 (+2.6%) |
| primitive-extension | a0-baseline@oncology-mcode | +185 | +2.7% | 5 | nsclc-egfr-targeted +49 (+2.9%) |
| primitive-extension | insurance-card | +72 | +2.4% | 5 | hdhp-hsa-individual +15 (+2.9%) |
| extra-identifier-first | insurance-card | +68 | +2.3% | 5 | hdhp-hsa-individual +18 (+3.4%) |
| primitive-extension | a0-baseline@cied-implant | +129 | +2.2% | 4 | crt-d-heart-failure +41 (+2.1%) |
| primitive-extension | a0-baseline@insurance-card | +83 | +1.6% | 5 | family-ppo-full +18 (+1.3%) |
| modifier-extension | dental-chart | +20 | +0.9% | 4 | caries-recall +5 (+0.9%) |
| coding-local-first | pgx-cpic | +85 | +0.9% | 5 | high-risk-hybrid-shl +28 (+0.7%) |
| coding-local-first | a0-baseline@pgx-cpic | +109 | +0.8% | 5 | high-risk-hybrid-shl +47 (+0.9%) |
| note-escapes | growth-chart | +7 | +0.8% | 2 | preterm-catchup-0-to-3y +5 (+1.1%) |
| primitive-extension | ecg-strip | +125 | +0.8% | 9 | wearable-6lead-limb +24 (+1.8%) |
| coding-local-first | adi-polst | +30 | +0.8% | 5 | full-code-advance-directive +8 (+0.8%) |

## Biggest costs with no added information, prepare compact

The perturbation adds no information (or removes some), so any growth is rigidity.

| perturbation | pack | Δ bytes | Δ % | n | worst sample |
|---|---|---:|---:|---:|---|
| coding-duplicate | dental-chart | +26,951 | +1428.2% | 4 | stage3-periodontitis +7,915 (+1463.0%) |
| display-uppercase | dental-chart | +19,120 | +1013.2% | 4 | stage3-periodontitis +5,533 (+1022.7%) |
| display-lowercase | dental-chart | +18,758 | +994.1% | 4 | stage3-periodontitis +5,460 (+1009.2%) |
| display-absent | dental-chart | +12,378 | +656.0% | 4 | stage3-periodontitis +3,627 (+670.4%) |
| display-uppercase | pgx-cpic | +7,768 | +487.0% | 5 | high-risk-hybrid-shl +3,122 (+568.7%) |
| coding-duplicate | pgx-cpic | +6,795 | +426.0% | 5 | high-risk-hybrid-shl +2,877 (+524.0%) |
| fraction-zero | a0-baseline@cgm-agp | +28,623 | +425.9% | 5 | libre-14d +9,361 (+459.8%) |
| cc-text-from-display | dental-chart | +7,559 | +400.6% | 4 | stage3-periodontitis +3,325 (+614.6%) |
| display-lowercase | pgx-cpic | +6,320 | +396.2% | 5 | high-risk-hybrid-shl +2,674 (+487.1%) |
| display-absent | pgx-cpic | +6,172 | +387.0% | 5 | high-risk-hybrid-shl +2,635 (+480.0%) |
| cc-text-from-display | pgx-cpic | +5,275 | +330.7% | 5 | high-risk-hybrid-shl +2,282 (+415.7%) |
| coding-reversed | dental-chart | +5,724 | +303.3% | 4 | restorative-implants +1,479 (+291.7%) |
| reverse-component | dental-chart | +5,419 | +287.2% | 4 | stage3-periodontitis +2,388 (+441.4%) |
| coding-system-oid | pgx-cpic | +4,294 | +269.2% | 5 | high-risk-hybrid-shl +1,684 (+306.7%) |
| fraction-zero | cgm-agp | +12,094 | +190.4% | 5 | t1d-variable-14d +4,681 (+309.2%) |
| coding-system-oid | dental-chart | +3,210 | +170.1% | 4 | stage3-periodontitis +1,064 (+196.7%) |
| tz-mixed | cgm-agp | +9,286 | +146.2% | 5 | libre-14d +3,041 (+154.8%) |
| tz-mixed | a0-baseline@cgm-agp | +9,286 | +138.2% | 5 | libre-14d +3,040 (+149.3%) |
| display-uppercase | ips-eu | +2,233 | +119.3% | 1 | mikko-virtanen-eu-ips +2,233 (+119.3%) |
| display-uppercase | ips-full | +6,835 | +113.3% | 6 | mikko-virtanen-eu-ips +2,230 (+118.9%) |
| display-uppercase | oncology-mcode | +2,574 | +79.1% | 5 | mcode-jenny-m-hybrid-shl +665 (+73.9%) |
| coding-system-oid | ips-eu | +1,369 | +73.1% | 1 | mikko-virtanen-eu-ips +1,369 (+73.1%) |
| coding-system-oid | ips-full | +4,223 | +70.0% | 6 | mikko-virtanen-eu-ips +1,373 (+73.2%) |
| display-uppercase | cied-implant | +1,693 | +69.1% | 4 | crt-d-heart-failure +517 (+61.0%) |
| display-uppercase | insurance-card | +1,868 | +68.0% | 5 | c4dic-hybrid-shl +534 (+58.5%) |
| coding-system-oid | oncology-mcode | +2,027 | +62.3% | 5 | nsclc-egfr-targeted +505 (+63.1%) |
| display-uppercase | eye-exam | +1,798 | +52.1% | 6 | poag-glaucoma-3yr +485 (+41.3%) |
| entries-reversed | cycle-log | +11,054 | +47.4% | 20 | power-tracker +1,735 (+78.2%) |
| datetime-to-date | a0-baseline@cgm-agp | +3,177 | +47.3% | 5 | libre-14d +1,950 (+95.8%) |
| meta-profile-absent | dental-chart | +877 | +46.5% | 4 | stage3-periodontitis +437 (+80.8%) |
| display-uppercase | adi-polst | +1,500 | +46.1% | 5 | dnr-comfort-polst +540 (+54.1%) |
| display-uppercase | growth-chart | +625 | +45.1% | 4 | full-childhood-0-to-18y +190 (+45.7%) |
| display-uppercase | genetic-pedigree | +1,065 | +40.6% | 4 | brca1-hboc-3gen +376 (+47.7%) |
| meta-profile-absent | pgx-cpic | +645 | +40.4% | 5 | high-risk-hybrid-shl +222 (+40.4%) |
| display-uppercase | bp-smbp | +1,100 | +39.7% | 4 | stage2-90d +288 (+28.5%) |
| coding-system-oid | eye-exam | +1,367 | +39.6% | 6 | poag-glaucoma-3yr +337 (+28.7%) |
| coding-system-oid | adi-polst | +1,216 | +37.4% | 5 | dnr-comfort-polst +435 (+43.5%) |
| coding-system-oid | growth-chart | +435 | +31.4% | 4 | full-childhood-0-to-18y +123 (+29.6%) |
| display-uppercase | a0-baseline@ips-full | +3,565 | +30.5% | 6 | mikko-virtanen-eu-ips +1,137 (+32.4%) |
| coding-system-oid | bp-smbp | +814 | +29.4% | 4 | controlled-30d +214 (+31.9%) |

## Biggest costs that add information (no control), prepare compact

Δ includes the new content itself; read it as the price of that content, high only where it is far above the content's own size.

| perturbation | pack | Δ bytes | Δ % | n | worst sample |
|---|---|---:|---:|---:|---|
| meta-source | cgm-agp | +118,275 | +1861.7% | 5 | libre-14d +40,545 (+2064.4%) |
| meta-source | a0-baseline@cgm-agp | +117,823 | +1753.3% | 5 | libre-14d +40,455 (+1987.0%) |
| element-ids | dental-chart | +26,688 | +1414.3% | 4 | stage3-periodontitis +7,702 (+1423.7%) |
| coding-local-last | dental-chart | +24,536 | +1300.3% | 4 | stage3-periodontitis +7,144 (+1320.5%) |
| meta-lastUpdated | cgm-agp | +70,629 | +1111.7% | 5 | libre-14d +24,102 (+1227.2%) |
| meta-lastUpdated | a0-baseline@cgm-agp | +70,528 | +1049.5% | 5 | libre-14d +24,078 (+1182.6%) |
| display-synonym | dental-chart | +19,743 | +1046.3% | 4 | stage3-periodontitis +5,726 (+1058.4%) |
| meta-source | cycle-log | +231,623 | +993.1% | 20 | power-tracker +28,760 (+1296.1%) |
| element-ids | cgm-agp | +60,868 | +958.1% | 5 | libre-14d +20,882 (+1063.2%) |
| element-ids | a0-baseline@cgm-agp | +57,821 | +860.4% | 5 | libre-14d +19,825 (+973.7%) |
| element-ids | pgx-cpic | +12,811 | +803.2% | 5 | high-risk-hybrid-shl +5,044 (+918.8%) |
| fraction-ms | a0-baseline@cgm-agp | +51,441 | +765.5% | 5 | libre-14d +16,914 (+830.7%) |
| meta-source | a0-baseline@cycle-log | +229,523 | +642.3% | 20 | power-tracker +29,119 (+945.1%) |
| meta-lastUpdated | cycle-log | +137,572 | +589.8% | 20 | power-tracker +16,956 (+764.1%) |
| coding-userSelected | pgx-cpic | +8,985 | +563.3% | 5 | high-risk-hybrid-shl +3,572 (+650.6%) |
| fraction-ms | cgm-agp | +31,748 | +499.7% | 5 | t1d-variable-14d +10,821 (+714.7%) |
| coding-local-last | pgx-cpic | +7,880 | +494.0% | 5 | high-risk-hybrid-shl +3,211 (+584.9%) |
| coding-userSelected | dental-chart | +8,221 | +435.7% | 4 | stage3-periodontitis +3,263 (+603.1%) |
| display-synonym | pgx-cpic | +6,896 | +432.4% | 5 | high-risk-hybrid-shl +2,893 (+527.0%) |
| entries-shuffled | cgm-agp | +26,177 | +412.0% | 5 | t1d-variable-14d +9,427 (+622.7%) |
| meta-lastUpdated | a0-baseline@cycle-log | +143,574 | +401.8% | 20 | power-tracker +18,193 (+590.5%) |
| entries-shuffled | a0-baseline@cgm-agp | +26,091 | +388.3% | 5 | t1d-variable-14d +9,409 (+592.9%) |
| element-ids | bp-smbp | +10,162 | +366.9% | 4 | stage2-90d +5,653 (+559.1%) |
| decimal-extra-digit | dental-chart | +6,850 | +363.0% | 4 | stage3-periodontitis +3,170 (+586.0%) |
| element-ids | a0-baseline@cycle-log | +94,593 | +264.7% | 20 | power-tracker +13,981 (+453.8%) |

## Pack × perturbation, prepare compact (Δ %)

Blank: did not apply to any sample. `!` marks failures in that cell.

| perturbation | vs | a0-baseline | ips-full | a0-baseline@ips-full | ips-eu | adi-polst | a0-baseline@adi-polst | bp-smbp | a0-baseline@bp-smbp | cgm-agp | a0-baseline@cgm-agp | cied-implant | a0-baseline@cied-implant | dental-chart | a0-baseline@dental-chart | ecg-strip | a0-baseline@ecg-strip | eye-exam | a0-baseline@eye-exam | genetic-pedigree | a0-baseline@genetic-pedigree | growth-chart | a0-baseline@growth-chart | insurance-card | a0-baseline@insurance-card | oncology-mcode | a0-baseline@oncology-mcode | pgx-cpic | a0-baseline@pgx-cpic | cycle-log | a0-baseline@cycle-log |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| coding-local-first | control | -0.4% | +4.0% | -0.1% | +3.1% | +0.8% | -0.1% | +0.1% | +0.0% | -0.0% | -0.0% | +0.7% | +0.2% | -1.3% | -0.2% | -0.0% | +0.0% | -0.1% | -0.1% | -0.1% | +0.0% | +0.1% | -0.3% | +0.0% | +0.1% | +0.4% | +0.2% | +0.9% | +0.8% | +14.9% | -0.0% |
| coding-local-last | sample (+content) | +16.5% | +41.7% | +18.3% | +39.2% | +22.4% | +12.5% | +27.6% | +10.6% | +2.8% | +2.0% | +47.6% | +14.2% | +1300.3% | +22.7% | +2.4% | +1.7% | +32.2% | +14.9% | +32.3% | +18.1% | +26.3% | +13.0% | +38.9% | +18.7% | +46.5% | +14.3% | +494.0% | +10.7% | +8.6% | +8.2% |
| coding-duplicate | sample | +6.2% | +7.4% | +6.1% | +8.2% | +6.5% | +4.8% | +10.9% | +3.8% | +0.7% | +0.3% | +16.8% | +5.9% | +1428.2% | +9.0% | +0.6% | +0.4% | +11.7% | +5.8% | +11.1% | +5.7% | +8.8% | +3.4% | +14.7% | +6.7% | +22.8% | +5.4% | +426.0% | +4.9% | -3.8% | +2.7% |
| coding-reversed | sample | +0.0% | +0.0% | -0.0% |  | +0.1% | -0.0% | +0.8% | +0.0% |  |  | -0.6% | -0.2% | +303.3% | +0.1% |  |  | -1.9% | -2.4% |  |  | +3.2% | +1.9% | +0.8% | -0.4% | +0.0% | -0.0% |  |  |  |  |
| display-uppercase | sample | +12.9% | +113.3% | +30.5% | +119.3% | +46.1% | +14.2% | +39.7% | +9.2% | +3.5% | +1.8% | +69.1% | +15.2% | +1013.2% | +15.9% | +1.7% | +0.9% | +52.1% | +14.0% | +40.6% | +17.4% | +45.1% | +13.9% | +68.0% | +20.9% | +79.1% | +15.6% | +487.0% | +7.8% | +18.2% | +5.6% |
| display-lowercase | sample | +2.9% | +10.0% | +5.6% | +13.1% | +2.9% | +1.1% | +8.7% | +1.5% | +0.5% | +0.0% | +15.3% | +1.1% | +994.1% | +0.7% | +0.5% | +0.2% | +6.6% | +0.9% | +6.1% | +1.2% | +6.3% | +0.2% | +17.8% | +3.8% | +20.3% | +2.3% | +396.2% | +2.5% | -6.3% | -0.5% |
| display-synonym | sample (+content) | +2.0% | +8.9% | +1.7% | +8.0% | +6.2% | +1.9% | +10.7% | +1.1% | +0.6% | +0.2% | +23.7% | +6.2% | +1046.3% | +7.8% | +0.5% | +0.3% | +10.4% | +2.2% | +9.7% | +3.9% | +9.2% | +2.6% | +16.6% | +5.8% | +22.8% | +2.7% | +432.4% | +4.3% | -4.6% | -0.2% |
| display-absent | sample | -22.1% | +2.6% | -18.1% | +2.7% | +0.9% | -14.6% | +3.9% | -11.8% | +0.4% | -1.0% | +13.1% | -21.1% | +656.0% | -17.0% | +0.2% | -1.5% | +2.0% | -15.4% | +1.0% | -9.3% | +5.4% | -9.1% | +6.4% | -7.7% | +3.0% | -23.0% | +387.0% | -4.1% | -7.3% | -11.0% |
| display-added | sample (+content) | +3.4% |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |
| cc-text-from-display | sample | +1.3% | +4.5% | +1.0% | +4.1% | +2.2% | +0.2% | +4.9% | +0.1% | +0.5% | +0.1% | +0.6% | +0.3% | +400.6% | +0.2% | +0.1% | -0.0% | +4.6% | +0.2% | +5.1% | +0.3% | +4.5% | +0.2% | +4.3% | +0.3% | +14.4% | +0.2% | +330.7% | +0.2% | -6.4% | +0.2% |
| cc-text-absent | sample |  | -11.9% | -7.4% |  | -9.2% | -6.2% | +10.8% | -5.1% |  |  | -22.6% | -13.9% | +10.1% | -15.1% | -1.5% | -1.8% | -2.3% | -2.2% | -3.7% | -2.1% | +0.5% | -0.4% | -3.4% | -3.2% | -18.5% | -9.4% | +19.1% | -24.1% | -2.8% | -1.9% |
| coding-version | sample (+content) | +9.3% | +7.0% | +3.9% | +4.2% | +6.5% | +3.4% | +11.3% | +3.6% | +0.7% | +0.4% | +7.1% | +2.1% | +29.5% | +4.6% | +1.5% | +1.2% | +10.1% | +4.4% | +9.5% | +4.3% | +5.2% | +2.3% |  |  | +20.7% | +4.2% | +194.5% | +1.5% | +3.5% | +2.0% |
| coding-userSelected | sample (+content) | +6.1% | +82.5% | +13.7% | +84.7% | +39.9% | +10.3% | +42.4% | +5.2% | +2.6% | +0.7% | +107.0% | +3.6% | +435.7% | +7.5% | +2.2% | +0.6% | +51.8% | +7.6% | +47.9% | +18.7% | +37.1% | +9.4% | +55.1% | +18.2% | +73.8% | +8.2% | +563.3% | +4.3% | +82.5%! | +1.9% |
| coding-system-oid | sample | +5.1% | +70.0% | +4.5% | +73.1% | +37.4% | +1.3% | +29.4% | +1.9% | +3.1% | +1.0% | +13.1% | +0.7% | +170.1% | +5.2% | +2.0% | +0.9% | +39.6% | +1.0% | +25.7% | +2.8% | +31.4% | +4.0% | +1.6% | +0.9% | +62.3% | +1.2% | +269.2% | -1.4% | +22.4% | +1.8% |
| reverse-identifier | sample |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |
| reverse-name | sample |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |
| reverse-telecom | sample |  |  |  |  | +0.1% | +0.0% |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  | -0.0% | -0.0% |  |  |  |  |  |  |
| reverse-address | sample |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |
| reverse-component | sample |  | +0.0% | +0.0% | +0.0% |  |  | +19.5% | +12.7% |  |  | +0.0% | -0.0% | +287.2% | -0.0% |  |  | +0.0% | +0.0% | +0.1% | +0.0% |  |  |  |  |  |  | +14.6% | +0.1% | -0.0% | +0.0% |
| reverse-extension | sample |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  | +0.6% | +0.5% |  |  |  |  | +0.0% | -0.0% |  |  |  |  |
| reverse-category | sample |  |  |  |  | +0.0% | +0.1% |  |  |  |  |  |  |  |  |  |  |  |  | +0.6% | +0.0% |  |  |  |  |  |  | +3.0% | -0.0% |  |  |
| reverse-performer | sample |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  | +0.0% | -0.0% |  |  |  |  |  |  |  |  |
| reverse-note | sample |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  | +0.0% | +0.0% |  |  |  |  | +0.1% | -0.1% | +13.5% | -0.0% |  |  |
| reverse-section | sample | +0.2% | +0.9% | +0.4% | +1.0% | +0.0% | -0.0% |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |
| reverse-entry | sample |  | +0.8% | +0.4% | +1.0% | +0.2% | +0.1% |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |
| extra-identifier-first | control |  | +0.0% | +0.0% | +0.1% | +0.1% | -0.0% |  |  | -0.1% | +0.0% | -0.0% | -0.0% |  |  |  |  | +0.0% | +0.0% |  |  |  |  | +2.3% | +0.0% | -0.0% | +0.1% |  |  |  |  |
| extra-telecom-first | control |  |  |  |  | +0.0% | -0.1% |  |  |  |  | +0.0% | +0.0% |  |  |  |  | -0.0% | +0.1% |  |  |  |  | -0.3% | -0.3% | +0.0% | +0.0% |  |  |  |  |
| extra-name-first | control | -0.1% | -0.0% | +0.0% | +0.0% | +0.0% | -0.0% | +0.0% | +0.0% | -0.0% | +0.0% | +0.0% | -0.1% | +0.1% | -0.0% | -0.0% | -0.0% | +0.0% | +0.0% | +0.0% | +0.0% | -0.1% | -0.1% | -0.1% | +0.0% | +0.0% | +0.0% | -0.2% | +0.0% | +0.0% | +0.0% |
| extra-address-first | control |  | -0.1% | +0.0% |  | +0.0% | -0.0% |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |
| extra-category-first | control | +0.0% | +4.0% | +0.0% | +3.5% | +0.0% | -0.0% | +0.0% | +0.1% | +0.0% | -0.0% | +0.0% | +0.0% | -0.0% | +0.0% | -0.0% | +0.0% | +0.1% | -0.0% | -0.0% | +0.0% | +0.1% | -0.0% |  |  | +0.1% | +0.0% | +0.1% | +0.0% | +0.0% | -0.0% |
| extra-performer-first | control | +0.0% | +0.0% | -0.0% | +0.0% | +0.1% | +0.0% | +0.0% | -0.0% |  |  | +0.0% | -0.0% | +0.0% | +0.0% |  |  | -0.0% | -0.0% | +0.0% | +0.0% | +0.1% | +0.0% |  |  |  |  | +0.0% | +0.0% |  |  |
| extra-note-first | control |  | +0.0% | +0.0% |  | +0.0% | +0.0% | -0.0% | +0.0% |  |  | -0.1% | +0.0% | +0.0% | +0.0% | -0.0% | -0.0% | +0.0% | +0.0% | -0.1% | -0.1% | +0.1% | +0.0% |  |  | -0.0% | -0.0% | -0.1% | -0.0% |  |  |
| extra-extension-first | control |  | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | -0.0% | +0.0% |  |  |  |  |  |  |  |  | +0.0% | -0.0% | -1.0% | -0.6% |  |  | +0.0% | +0.0% | -0.1% | -0.0% |  |  |  |  |
| entries-reversed | sample | +0.5% | +2.6% | -0.2% | +2.7% | +0.7% | -0.2% | +3.0% | +0.0% | +1.1% | +0.1% | +1.3% | +0.5% | +7.5% | -0.3% | +12.6% | +0.0% | +1.7% | -0.4% | +1.9% | +0.1% | +7.0% | +1.0% | +3.0%! | +0.2% | +0.3% | -0.4% | +25.8% | -0.0% | +47.4% | +7.9% |
| entries-shuffled | sample (+content) | +0.7% | +7.4% | +2.1% | +10.2% | +0.7% | -0.1% | +17.1% | +14.6% | +412.0% | +388.3% | +0.6% | +0.3% | +14.4% | +0.2% | +3.3% | +0.1% | +5.5% | +1.8% | +2.3% | +0.2% | +25.6% | +11.4% | +3.4%! | +0.2% | +1.2% | +0.2% | +28.8% | +0.5% | +142.4% | +69.5% |
| patient-last | sample | +0.6% | +1.6% | -0.1% | +0.9% | +0.6% | -0.2% | +2.3% | +0.1% | +1.3% | +0.1% | +1.6% | +0.0% | +3.1% | +0.0% | +0.7% | +0.0% | +2.3% | +0.0% | +0.9% | +0.0% | +7.2% | +1.0% | ! | +0.2% | +1.1% | -0.3% | +4.5% | +0.0% | +26.7% | +7.9% |
| patient-first | sample | +0.5% | +2.6% | +0.1% | +1.6% | +2.3% | -0.1% |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |
| refs-urn-uuid | sample (+content) | -1.4% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% |
| refs-absolute | sample | -1.4% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% |
| refs-relative | sample | -1.4% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% |
| refs-display | sample (+content) | +4.4% | +14.7% | +4.1% | +15.8% | +11.8% | +4.0% | +4.2% | +1.3% | +1.7% | +0.6% | +4.3% | +1.3% | +12.8% | +1.1% | +1.1% | +0.4% | +7.2% | +3.2% | +2.8% | +1.4% | +10.0% | +3.3% | +5.4% | +1.5% | +8.4% | +1.9% | +79.9% | +1.9% | +1.3% | +1.0% |
| refs-contained | sample | +2.3% | +2.4%! | +0.0%! | ! |  |  |  |  |  |  | +5.4%! | +2.4%! |  |  | +0.6% | +0.1% |  |  | +0.9% | +0.3% |  |  | +1.5% | +0.1% | +1.4% | +0.3% |  |  |  |  |
| ids-uuid | sample (+content) | +1.8% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% |
| ids-numeric | sample (+content) | +0.3% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% |
| ids-absent | sample | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% |
| meta-lastUpdated | sample (+content) | +32.2% | +50.1% | +20.7% | +55.8% | +21.3% | +10.8% | +87.0% | +47.2% | +1111.7% | +1049.5% | +20.8% | +6.9% | +181.9% | +30.2% | +2.5% | +1.7% | +64.1% | +33.7% | +28.1% | +17.3% | +123.4% | +69.2% | +9.0% | +3.9% | +31.0% | +11.6% | +94.4% | +11.6% | +589.8% | +401.8% |
| meta-versionId | sample (+content) | +7.3% | +17.1% | +3.5% | +15.7% | +7.3% | +2.0% | +13.6% | +5.1% | +75.8% | +70.6% | +8.0% | +1.3% | +25.3% | +3.8% | +0.9% | +0.3% | +16.6% | +5.9% | +7.4% | +3.0% | +27.6% | +11.3% | +2.9% | +0.8% | +11.5% | +1.7% | +23.6% | +2.0% | +39.6% | +30.3% |
| meta-source | sample (+content) | +54.5% | +82.9% | +37.0% | +92.8% | +35.1% | +19.0% | +151.7% | +81.5% | +1861.7% | +1753.3% | +34.8% | +13.2% | +215.0% | +53.6% | +4.2% | +2.9% | +111.1% | +58.9% | +50.3% | +31.2% | +212.5% | +117.4% | +17.0% | +8.5% | +53.2% | +21.8% | +162.7% | +21.1% | +993.1% | +642.3% |
| meta-profile-versioned | sample (+content) |  | +13.1% | +1.0% | +9.7% | +11.7% | +1.6% | +8.6% | +1.2% | +3.3% | +0.7% | +16.0% | +1.4% | +17.4% | +1.0% | +2.0% | +0.4% | +18.3% | +1.5% | +10.8% | +1.7% | +23.2% | +2.5% | +14.0% | +1.4% | +27.2% | +1.5% | +19.2% | +0.6% |  |  |
| meta-profile-absent | sample |  | +3.9% | -6.2% | +2.7% | +0.5% | -7.2% | +4.1% | -4.4% | +0.6% | -4.4% | +0.5% | -6.2% | +46.5% | -3.9% | -0.0% | -2.9% | +5.1% | -10.0% | +2.3% | -6.2% | +4.5% | -14.2% | +5.1% | -6.3% | +10.0% | -13.0% | +40.4% | -2.8% |  |  |
| meta-profile-us-core | sample (+content) | +11.0% |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  | -2.2% | +3.1% |
| meta-empty | sample | +0.0% |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  | +0.0% | +0.0% |
| date-to-datetime | sample (+content) | +7.3% | +4.0% | +2.1% | +4.4% | +1.7% | +1.1% |  |  |  |  | +1.3% | +0.5% | +2.2% | +1.2% |  |  | +2.4% | +1.5% | +1.7% | +1.2% | +17.5% | +8.9% | +1.7% | +1.3% | +4.4% | +2.2% | +3.6% | +0.6% | +2.9% | +8.5% |
| datetime-to-date | sample | -0.7% | +0.1% | -0.1% | -0.1% | +0.2% | -0.2% | -0.9% | -4.1% | -9.1% | +47.3% |  |  |  |  | -0.1% | -0.1% | -9.3% | -5.4% |  |  |  |  |  |  |  |  |  |  | -33.0% | -23.5% |
| tz-z-to-plus00 | sample | +1.6% | +0.5% | +0.3% | +0.1% | +1.3% | +0.9% |  |  |  |  |  |  |  |  | +0.3% | +0.2% |  |  |  |  |  |  | +0.9% | +0.8% |  |  |  |  |  |  |
| tz-to-utc | sample |  | -0.5% | -0.2% | -0.5% | -1.1% | -0.6% | +0.5% | -0.4% | -0.2% | -0.2% |  |  |  |  |  |  | -2.6% | -1.5% |  |  |  |  |  |  |  |  |  |  | +7.8% | -0.6% |
| tz-to-local-0500 | sample | +1.8% | +0.5% | +0.3% | +0.0% | +1.4% | +0.9% | +0.2% | +0.1% |  |  |  |  |  |  | +0.4% | +0.3% | -2.2% | -1.3% |  |  |  |  | +1.1% | +0.8% |  |  |  |  | +8.3% | -0.8% |
| tz-mixed | sample | +2.3% | +0.7% | +0.2% | -0.1% | +1.5% | +0.8% | +21.8% | +6.4% | +146.2% | +138.2% |  |  |  |  | +0.5% | +0.3% | +0.6% | +0.3% |  |  |  |  | +2.0% | +0.7% |  |  |  |  | +20.9% | +6.2% |
| seconds-added | sample |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |
| fraction-zero | sample | +1.4% | +0.4% | +0.2% | +0.4% | +1.3% | +0.9% | +5.6% | +21.4% | +190.4% | +425.9% |  |  |  |  | +0.3% | +0.2% | +5.2% | +3.7% |  |  |  |  | +0.9% | +0.7% |  |  |  |  | +6.2% | +26.8% |
| fraction-ms | sample (+content) | +4.3% | +1.4% | +0.5% | +0.6% | +3.9% | +2.3% | +63.4% | +55.6% | +499.7% | +765.5% |  |  |  |  | +0.5% | +0.4% | +26.3% | +15.6% |  |  |  |  | +3.7% | +1.6% |  |  |  |  | +63.8% | +68.6% |
| decimal-trailing-zero | sample (+content) |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |
| decimal-extra-digit | sample (+content) | +3.3% | +0.9% | +0.4% | +1.1% |  |  | +15.0% | +8.4% | +76.7% | +72.4% | +1.1% | +0.5% | +363.0% | +7.4% | +0.3% | +0.0% | +4.9% | +2.5% | +1.8% | +1.2% | +7.5% | +4.4% | +0.9% | +0.5% | +0.1% | +0.0% |  |  | +18.1% | +11.8% |
| decimal-exponent | sample |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |
| keys-reversed | sample |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |
| pretty-printed | sample |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |
| narrative-generated | sample (+content) | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% |
| narrative-additional | sample (+content) | +32.9% | +31.1% | +15.5% | +29.5% | +15.5% | +9.3% | +20.8% | +11.0% | +6.8% | +5.7% | +26.9% | +11.1% | +38.0% | +7.0% | +4.3% | +3.6% | +36.0% | +17.8% | +31.5% | +20.9% | +45.2% | +21.7% | +19.6% | +10.1% | +38.9% | +17.5% | +87.3% | +8.1% | +7.7% | +9.8% |
| ext-unknown | sample (+content) | +10.3% | +5.3% | +2.6% | +3.9% | +6.4% | +3.6% | +7.1% | +3.8% | +2.2% | +2.0% | +6.1% | +2.6% | +17.1% | +2.3% | +1.6% | +1.4% | +9.3% | +5.0% | +8.2% | +5.0% | +12.1% | +6.6% | +5.9% | +3.1% | +6.6% | +3.7% | +10.9% | +1.5% | -2.3% | +3.0% |
| ext-unknown-first | control | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | -0.9% | -0.6% | +0.0% | +0.0% | +0.0% | +0.0% | -0.1% | -0.0% | +0.0% | +0.0% | +0.0% | +0.0% |
| modifier-extension | control | +0.1% | +0.0% | +0.0% | +0.1% | -0.0% | +0.0% | -1.4% | -0.8% | +0.0% | +0.0% | -0.0% | +0.0% | +0.9% | -0.0% | +0.0% | +0.0% | -0.3% | -0.3% | -2.4% | -1.2% | +0.0% | +0.0% | -0.1% | -0.1% | +0.0% | -0.6% | +0.0% | -0.0% | +0.0% | -0.0% |
| primitive-extension | control | +6.9% | +5.1% | +3.7% | +6.2% | +3.6% | +2.7% | +10.5% | +6.9% | +85.9% | +81.7% | +3.8% | +2.2% | +3.1% | +6.8% | +0.8% | +0.7% | +9.0% | +6.7% | +3.4% | +3.1% | +17.7% | +12.8% | +2.4% | +1.6% | +5.7% | +2.7% | +14.9% | +3.1% | +52.3% | +34.4% |
| element-ids | sample (+content) | +20.3% | +125.5% | +33.9% | +133.4% | +62.9% | +18.8% | +366.9% | +184.8% | +958.1% | +860.4% | +142.3% | +14.4% | +1414.3% | +164.7% | +3.3% | +1.4% | +143.0% | +54.6% | +70.2% | +34.4% | +150.3% | +75.0% | +109.3% | +34.5% | +98.3% | +20.3% | +803.2% | +37.7% | +128.9%! | +264.7% |
| unicode-names | sample (+content) | +0.5% | +0.2% | +0.1% | +0.1% | +0.6% | +0.4% | +0.3% | +0.2% | +0.2% | +0.2% | +0.4% | +0.2% | +0.5% | +0.1% | +0.1% | +0.1% | +0.3% | +0.3% | +0.3% | +0.2% | +0.8% | +0.4% | +0.5% | +0.3% | +0.4% | +0.2% | +0.9% | +0.1% | +0.2% | +0.1% |
| note-escapes | control |  | +0.3% | +0.1% |  | +0.3% | +0.1% | +0.3% | +0.2% |  |  | +0.5% | +0.2% | +0.6% | +0.2% | +0.1% | +0.1% | +0.5% | +0.3% | +0.4% | +0.3% | +0.8% | +0.6% |  |  | +0.6% | +0.3% | -0.1% | -0.2% |  |  |
| bundle-type-swap | sample | +0.0% | +0.2% | +0.0% | +0.0% | +0.3% | +0.0% | +0.4% | +0.0% | +0.2% | -0.0% | +0.3% | +0.0% | +0.3% | +0.0% | +0.1% | +0.0% | +0.4% | +0.1% | +0.3% | -0.0% | +0.8% | +0.0% | +0.4% | -0.0% | +0.3% | -0.0% | +0.6% | -0.0% | +0.2% | -0.0% |
| bundle-searchset | sample (+content) | +13.6% | +7.8% | +4.0% | +5.1% | +9.0% | +5.6% | +13.1% | +7.3% | +54.5% | +51.3% | +10.1% | +4.3% | +12.2% | +4.6% | +3.2% | +2.6% | +12.8% | +7.3% | +10.1% | +6.6% | +25.3% | +13.4% | +9.8% | +5.0% | +10.0% | +4.8% | +23.1% | +3.1% | +71.3%! | +27.7% |
| bundle-identifier-added | sample (+content) | +5.0% |  |  |  |  |  | +2.8% | +1.5% | +1.5% | +1.4% | +2.9% | +1.4% | +4.1% | +1.0% | +1.0% | +0.9% | +3.2% | +1.9% | +3.0% | +2.0% | +5.8% | +3.3% | +3.2% | +1.9% | +2.6% | +1.2% | +5.6% | +0.7% | +1.7% | +1.1% |
| bundle-identifier-removed | sample |  | -2.2% | -1.0% | -1.4% | -2.9% | -1.9% |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |
| bundle-timestamp-added | sample (+content) |  |  |  |  |  |  | +1.8% | +1.0% | +1.0% | +0.8% | +2.5% | +1.0% | +3.8% | +0.9% | +0.9% | +0.7% | +2.5% | +1.4% | +2.3% | +1.6% | +4.4% | +2.7% | +2.8% | +1.5% | +2.4% | +1.1% | +4.9% | +0.6% | +1.4% | +0.8% |
| bundle-timestamp-ms | sample (+content) | +2.7% | +1.3% | +0.5% | +0.2% | +2.2% | +1.0% |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  | +0.4% | +0.2% |
| bundle-signature | sample (+content) | +15.2% | +6.2% | +3.2% | +3.6% | +8.7% | +5.9% | +8.4% | +4.7% | +4.3% | +4.0% | +9.8% | +4.2% | +12.7% | +3.9% | +3.4% | +2.8% | +10.4% | +5.9% | +9.2% | +6.3% | +17.0% | +10.3% | +11.1% | +5.7% | +9.2% | +4.4% | +18.1% | +2.6% | +5.3% | +3.3% |
| bundle-meta-lastUpdated | sample (+content) | +2.7% | +1.1% | +0.6% | +0.4% | +1.8% | +1.2% | +1.8% | +0.9% | +1.0% | +0.8% | +2.0% | +0.7% | +2.6% | +0.6% | +0.7% | +0.5% | +2.1% | +1.1% | +2.0% | +1.1% | +3.5% | +1.9% | +2.1% | +0.9% | +1.8% | +0.7% | +3.8% | +0.4% | +1.0% | +0.6% |

## Robust: no cost anywhere

Perturbations that applied somewhere, never failed, and stayed within ±0.5% (and ±8 B per sample on average) in every pack and mode.

- reverse-telecom
- extra-telecom-first
- extra-name-first
- extra-address-first
- extra-performer-first
- extra-note-first
- keys-reversed
- pretty-printed

## Perturbations

| name | group | vs | models |
|---|---|---|---|
| coding-local-first | coding | control | EHR puts its local code before the standard code in every CodeableConcept (Epic/Cerner exports) |
| coding-local-last | coding | sample (+content) | Local code appended after the standard code (content cost of a local code) |
| coding-duplicate | coding | sample | The same Coding repeated twice (seen in CCDA-converted and merged records); redundant, so no new information |
| coding-reversed | coding | sample | Multi-coding concepts listed in the opposite order |
| display-uppercase | coding | sample | Coding.display in upper case instead of the vocabulary's preferred-term casing (legacy systems) |
| display-lowercase | coding | sample | Coding.display in lower case |
| display-synonym | coding | sample (+content) | Coding.display is a synonym/FSN-style term rather than the preferred term ("X (finding)") |
| display-absent | coding | sample | Coding.display omitted (common in lab interfaces); removes content |
| display-added | coding | sample (+content) | Coding.display filled with the code where the sample had none (systems that always send display) |
| cc-text-from-display | coding | sample | CodeableConcept.text set equal to the first coding's display (Epic and Cerner usually send text); derivable, so no new information |
| cc-text-absent | coding | sample | CodeableConcept.text dropped; removes content |
| coding-version | coding | sample (+content) | Coding.version on SNOMED/LOINC/RxNorm/ICD codings (terminology-server-backed exports) |
| coding-userSelected | coding | sample (+content) | Coding.userSelected=true on the first coding (clinician-picked term) |
| coding-system-oid | coding | sample | Standard code systems written as urn:oid (CCDA-to-FHIR converters) |
| reverse-identifier | array-order | sample | Every identifier array with 2+ elements in the opposite order |
| reverse-name | array-order | sample | Every name array with 2+ elements in the opposite order |
| reverse-telecom | array-order | sample | Every telecom array with 2+ elements in the opposite order |
| reverse-address | array-order | sample | Every address array with 2+ elements in the opposite order |
| reverse-component | array-order | sample | Every component array with 2+ elements in the opposite order |
| reverse-extension | array-order | sample | Every extension array with 2+ elements in the opposite order |
| reverse-category | array-order | sample | Every category array with 2+ elements in the opposite order |
| reverse-performer | array-order | sample | Every performer array with 2+ elements in the opposite order |
| reverse-note | array-order | sample | Every note array with 2+ elements in the opposite order |
| reverse-section | array-order | sample | Every section array with 2+ elements in the opposite order |
| reverse-entry | array-order | sample | Composition.section.entry references listed in the opposite order |
| extra-identifier-first | array-order | control | A second identifier element (as real exports carry) placed first rather than last |
| extra-telecom-first | array-order | control | A second telecom element (as real exports carry) placed first rather than last |
| extra-name-first | array-order | control | A second name element (as real exports carry) placed first rather than last |
| extra-address-first | array-order | control | A second address element (as real exports carry) placed first rather than last |
| extra-category-first | array-order | control | A second category element (as real exports carry) placed first rather than last |
| extra-performer-first | array-order | control | A second performer element (as real exports carry) placed first rather than last |
| extra-note-first | array-order | control | A second note element (as real exports carry) placed first rather than last |
| extra-extension-first | array-order | control | A second extension element (as real exports carry) placed first rather than last |
| entries-reversed | entry-order | sample | Bundle entries in the opposite order (Composition kept first in documents) |
| entries-shuffled | entry-order | sample (+content) | Bundle entries in a seeded random order (server search results; Composition kept first in documents); a lossless codec must carry the order: log2(n!) bits |
| patient-last | entry-order | sample | Patient entry moved to the end of the Bundle |
| patient-first | entry-order | sample | Patient entry moved to the very front, ahead of a document's Composition (common non-conformant export) |
| refs-urn-uuid | references | sample (+content) | urn:uuid fullUrls with matching references (IPS / document Bundles); verbatim must carry ~122 random bits per UUID, compact rewrites them |
| refs-absolute | references | sample | Absolute https://ehr.example/fhir/Type/id fullUrls and references (FHIR server exports) |
| refs-relative | references | sample | Absolute fullUrls with relative Type/id references (the most common server form) |
| refs-display | references | sample (+content) | Reference.display added on every resolvable reference (Epic adds display to almost every reference) |
| refs-contained | references | sample | Practitioner/Organization/Medication/etc. referenced once are contained in the referrer instead of separate entries |
| ids-uuid | ids-meta | sample (+content) | Every resource id is a UUID (server-assigned ids) |
| ids-numeric | ids-meta | sample (+content) | Every resource id is a large integer (Cerner-style ids) |
| ids-absent | ids-meta | sample | No resource ids (only where nothing references by Type/id); removes content |
| meta-lastUpdated | ids-meta | sample (+content) | meta.lastUpdated instant (with milliseconds) on every resource (all server exports) |
| meta-versionId | ids-meta | sample (+content) | meta.versionId on every resource |
| meta-source | ids-meta | sample (+content) | meta.source ("#<16 hex>", Epic/HAPI request id) on every resource |
| meta-profile-versioned | ids-meta | sample (+content) | meta.profile canonicals carry a |version suffix |
| meta-profile-absent | ids-meta | sample | No meta.profile anywhere (most EHR exports do not claim profiles); removes content |
| meta-profile-us-core | ids-meta | sample (+content) | US Core profile claimed on resources that had no meta.profile |
| meta-empty | ids-meta | sample | An empty meta {} on every resource without one (serializer artefact) |
| date-to-datetime | dates | sample (+content) | Date-only dateTime values sent as local midnight with offset (T00:00:00-05:00) |
| datetime-to-date | dates | sample | Full dateTimes truncated to the date (removes content) |
| tz-z-to-plus00 | dates | sample | UTC written +00:00 instead of Z |
| tz-to-utc | dates | sample | Every dateTime re-expressed in UTC (Z), same instant |
| tz-to-local-0500 | dates | sample | Every dateTime re-expressed at -05:00, same instant (local-time exports) |
| tz-mixed | dates | sample | dateTimes alternate between Z and -05:00 for the same instants (merged sources) |
| seconds-added | dates | sample | dateTimes without seconds get :00 (strict FHIR serializers) |
| fraction-zero | dates | sample | dateTimes with seconds get .000 milliseconds (Java/.NET serializers) |
| fraction-ms | dates | sample (+content) | dateTimes with seconds carry real milliseconds (device/instant data) |
| decimal-trailing-zero | numbers | sample (+content), verbatim only | Quantity.value spelled with significant trailing zeros (5.40, 120.0) - FHIR keeps decimal precision |
| decimal-extra-digit | numbers | sample (+content) | Quantity.value with one more significant digit (instrument precision) |
| decimal-exponent | numbers | sample, verbatim only | Quantity.value in exponent notation (1.2e2) - valid JSON some serializers emit |
| keys-reversed | numbers | sample, verbatim only | JSON object members in reverse order (key order is not significant in FHIR JSON) |
| pretty-printed | numbers | sample, verbatim only | Input JSON pretty-printed with whitespace |
| narrative-generated | narrative | sample (+content) | Resource.text status=generated on every resource (server-generated narrative) |
| narrative-additional | narrative | sample (+content) | Resource.text status=additional on every resource (author narrative) |
| ext-unknown | extensions | sample (+content) | A vendor extension the Pack does not know, appended to every resource |
| ext-unknown-first | extensions | control | The same vendor extension placed before the resource's existing extensions |
| modifier-extension | extensions | control | The vendor extension sent as modifierExtension instead of extension |
| primitive-extension | extensions | control | Extension on a primitive (_birthDate birthTime; _status data-absent-reason style) as US Core allows |
| element-ids | extensions | sample (+content) | Element ids on identifiers, codings and names (CCDA converters keep source ids) |
| unicode-names | text | sample (+content) | Patient/Practitioner names with diacritics (Müller, José) |
| note-escapes | text | control | Free text containing newlines, quotes, tabs and markup characters (pasted clinical notes) |
| bundle-type-swap | bundle | sample | Bundle.type collection<->document swapped (the same content sent as the other type) |
| bundle-searchset | bundle | sample (+content) | Patient $everything / search result: type searchset, total, self link, entry.search.mode=match |
| bundle-identifier-added | bundle | sample (+content) | Bundle.identifier (urn:uuid) where the sample had none |
| bundle-identifier-removed | bundle | sample | No Bundle.identifier; removes content |
| bundle-timestamp-added | bundle | sample (+content) | Bundle.timestamp instant with milliseconds where the sample had none |
| bundle-timestamp-ms | bundle | sample (+content) | Bundle.timestamp with milliseconds and a local offset instead of the sample's form |
| bundle-signature | bundle | sample (+content) | Bundle.signature present (document signing, ~200 B of base64) |
| bundle-meta-lastUpdated | bundle | sample (+content) | Bundle.meta.lastUpdated (server-stamped export) |
