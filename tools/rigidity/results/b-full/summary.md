# Codec rigidity: b-full

Codec commit 4a8655e; seed 20261211; 21868 round trips.

Δ is the card-size change of the perturbed record against its control (same added information in the expected form) where the perturbation has one, otherwise against the unperturbed sample. Card bytes are the packed SHC2 card. `n` counts samples where the perturbation applied and both sides encoded.

## Correctness failures (292)

| status | perturbation (variant) | mode | count | packs | first error |
|---|---|---|---|---|---|
| number_form | decimal-exponent (test) | verbatim | 124 | a0-baseline, ips-full, a0-baseline@ips-full, ips-eu, bp-smbp, a0-baseline@bp-smbp, ... | lab-bmp-cbc: bundle.entry[2].resource.referenceRange[0].high.value: 1.45e+2 -> 145.0; bundle.entry[2].resource.referenceRange[0].low.value: 1.36e+2 -> 136.0; bundle.entry[2] |
| number_form | decimal-trailing-zero (test) | verbatim | 70 | a0-baseline, ips-full, a0-baseline@ips-full, ips-eu, cied-implant, a0-baseline@cied-implant, ... | lab-bmp-cbc: bundle.entry[3].resource.referenceRange[0].high.value: 5.10 -> 5.1; bundle.entry[3].resource.referenceRange[0].low.value: 3.50 -> 3.5; bundle.entry[3].resource. |
| decode_error | coding-userSelected (test) | verbatim | 19 | cycle-log | power-tracker: Unreachable code should not be executed (evaluating 'fn(ptr, bytes.length)') |
| decode_error | coding-userSelected (test) | compact | 19 | cycle-log | power-tracker: Unreachable code should not be executed (evaluating 'fn(ptr, bytes.length)') |
| decode_error | element-ids (test) | verbatim | 18 | cycle-log | power-tracker: Unreachable code should not be executed (evaluating 'fn(ptr, bytes.length)') |
| decode_error | element-ids (test) | compact | 18 | cycle-log | power-tracker: Unreachable code should not be executed (evaluating 'fn(ptr, bytes.length)') |
| mismatch | refs-contained (test) | verbatim | 11 | ips-full, a0-baseline@ips-full, ips-eu, cied-implant, a0-baseline@cied-implant | hybrid-ips-with-shlink: bundle.entry[6].resource.contained[0].resourceType: "Medication" -> (absent); bundle.entry[7].resource.contained[0].resourceType: "Medication" -> (absent); bund |
| mismatch | refs-contained (test) | compact | 11 | ips-full, a0-baseline@ips-full, ips-eu, cied-implant, a0-baseline@cied-implant | hybrid-ips-with-shlink: bundle.entry[6].resource.contained[0].resourceType: "Medication" -> (absent); bundle.entry[7].resource.contained[0].resourceType: "Medication" -> (absent); bund |
| mismatch | element-ids (test) | verbatim | 1 | cycle-log | bbt-exclusions-and-fever: bundle.entry[0].resource.name[0].family: "Gallagher" -> "von Willebrand disorder"; bundle.entry[0].resource.name[0].given[0]: "Fiona" -> "von Willebrand disorde |
| mismatch | element-ids (test) | compact | 1 | cycle-log | bbt-exclusions-and-fever: bundle.entry[0].resource.name[0].family: "Gallagher" -> "von Willebrand disorder"; bundle.entry[0].resource.name[0].given[0]: "Fiona" -> "von Willebrand disorde |

Inputs and diffs for each failing (pack, perturbation, variant, mode) are in `failures/`.

## Unperturbed samples

| pack | samples | verbatim B | compact B | compact vs verbatim |
|---|---:|---:|---:|---:|
| a0-baseline | 5 | 2,696 | 1,939 | -28.1% |
| ips-full | 6 | 4,877 | 4,493 | -7.9% |
| a0-baseline@ips-full | 6 | 11,881 | 11,691 | -1.6% |
| ips-eu | 1 | 1,501 | 1,372 | -8.6% |
| adi-polst | 5 | 3,339 | 3,203 | -4.1% |
| a0-baseline@adi-polst | 5 | 5,324 | 5,180 | -2.7% |
| bp-smbp | 4 | 2,802 | 2,746 | -2.0% |
| a0-baseline@bp-smbp | 4 | 4,972 | 4,905 | -1.3% |
| cgm-agp | 5 | 6,390 | 6,354 | -0.6% |
| a0-baseline@cgm-agp | 5 | 6,719 | 6,720 | +0.0% |
| cied-implant | 4 | 2,382 | 2,382 | +0.0% |
| a0-baseline@cied-implant | 4 | 5,565 | 5,571 | +0.1% |
| dental-chart | 4 | 2,495 | 1,548 | -38.0% |
| a0-baseline@dental-chart | 4 | 7,850 | 7,705 | -1.8% |
| ecg-strip | 9 | 16,119 | 16,126 | +0.0% |
| a0-baseline@ecg-strip | 9 | 18,979 | 19,016 | +0.2% |
| eye-exam | 6 | 3,371 | 3,369 | -0.1% |
| a0-baseline@eye-exam | 6 | 6,192 | 5,984 | -3.4% |
| genetic-pedigree | 4 | 2,624 | 2,564 | -2.3% |
| a0-baseline@genetic-pedigree | 4 | 3,869 | 3,817 | -1.3% |
| growth-chart | 4 | 1,406 | 1,292 | -8.1% |
| a0-baseline@growth-chart | 4 | 2,396 | 2,301 | -4.0% |
| insurance-card | 5 | 2,798 | 2,801 | +0.1% |
| a0-baseline@insurance-card | 5 | 4,958 | 5,001 | +0.9% |
| oncology-mcode | 5 | 3,077 | 3,082 | +0.2% |
| a0-baseline@oncology-mcode | 5 | 6,445 | 6,512 | +1.0% |
| pgx-cpic | 5 | 1,512 | 1,534 | +1.5% |
| a0-baseline@pgx-cpic | 5 | 12,099 | 12,140 | +0.3% |
| cycle-log | 20 | 21,931 | 21,993 | +0.3% |
| a0-baseline@cycle-log | 20 | 35,390 | 35,734 | +1.0% |

## Biggest costs against the control, prepare verbatim

Same information, unexpected form or position: the whole Δ is rigidity.

| perturbation | pack | Δ bytes | Δ % | n | worst sample |
|---|---|---:|---:|---:|---|
| primitive-extension | cgm-agp | +5,638 | +85.6% | 5 | libre-14d +1,898 (+94.4%) |
| primitive-extension | a0-baseline@cgm-agp | +5,660 | +81.9% | 5 | libre-14d +1,904 (+91.8%) |
| primitive-extension | cycle-log | +11,644 | +48.4% | 20 | power-tracker +1,387 (+76.4%) |
| primitive-extension | a0-baseline@cycle-log | +12,645 | +34.3% | 20 | power-tracker +1,555 (+49.4%) |
| primitive-extension | growth-chart | +292 | +17.9% | 4 | full-childhood-0-to-18y +117 (+24.4%) |
| primitive-extension | pgx-cpic | +275 | +15.6% | 5 | high-risk-hybrid-shl +83 (+14.6%) |
| primitive-extension | a0-baseline@growth-chart | +325 | +12.4% | 4 | full-childhood-0-to-18y +133 (+16.8%) |
| primitive-extension | bp-smbp | +320 | +10.5% | 4 | stage2-90d +155 (+14.3%) |
| primitive-extension | ips-eu | +151 | +9.6% | 1 | mikko-virtanen-eu-ips +151 (+9.6%) |
| primitive-extension | eye-exam | +335 | +8.9% | 6 | poag-glaucoma-3yr +130 (+10.5%) |
| primitive-extension | ips-full | +397 | +7.6% | 6 | mikko-virtanen-eu-ips +151 (+9.5%) |
| primitive-extension | a0-baseline@bp-smbp | +357 | +6.9% | 4 | stage2-90d +173 (+9.8%) |
| primitive-extension | a0-baseline@dental-chart | +540 | +6.7% | 4 | restorative-implants +144 (+6.3%) |
| primitive-extension | a0-baseline | +192 | +6.5% | 5 | childhood-immunizations-2020 +95 (+8.6%) |
| primitive-extension | a0-baseline@eye-exam | +417 | +6.4% | 6 | poag-glaucoma-3yr +166 (+8.2%) |
| primitive-extension | oncology-mcode | +199 | +6.0% | 5 | mcode-jenny-m-hybrid-shl +52 (+5.6%) |
| primitive-extension | dental-chart | +142 | +5.2% | 4 | healthy-adult +56 (+10.0%) |
| primitive-extension | cied-implant | +101 | +3.9% | 4 | crt-d-heart-failure +32 (+3.7%) |
| primitive-extension | a0-baseline@ips-full | +455 | +3.7% | 6 | mikko-virtanen-eu-ips +173 (+4.7%) |
| primitive-extension | adi-polst | +128 | +3.6% | 5 | dnr-comfort-polst +37 (+3.4%) |
| primitive-extension | genetic-pedigree | +103 | +3.6% | 4 | brca1-hboc-3gen +36 (+4.2%) |
| primitive-extension | a0-baseline@pgx-cpic | +388 | +3.1% | 5 | high-risk-hybrid-shl +127 (+2.8%) |
| primitive-extension | a0-baseline@genetic-pedigree | +117 | +2.8% | 4 | brca1-hboc-3gen +42 (+3.3%) |
| primitive-extension | a0-baseline@oncology-mcode | +186 | +2.8% | 5 | nsclc-egfr-targeted +48 (+2.8%) |
| primitive-extension | a0-baseline@adi-polst | +150 | +2.7% | 5 | dnr-comfort-polst +43 (+2.5%) |
| primitive-extension | insurance-card | +76 | +2.5% | 5 | c4dic-hybrid-shl +16 (+1.6%) |
| primitive-extension | a0-baseline@cied-implant | +130 | +2.3% | 4 | crt-d-heart-failure +41 (+2.1%) |
| extra-category-first | ips-eu | +34 | +2.1% | 1 | mikko-virtanen-eu-ips +34 (+2.1%) |
| primitive-extension | a0-baseline@insurance-card | +82 | +1.6% | 5 | family-ppo-full +18 (+1.3%) |
| extra-category-first | ips-full | +74 | +1.4% | 6 | mikko-virtanen-eu-ips +33 (+2.0%) |
| coding-local-first | pgx-cpic | +109 | +1.3% | 5 | high-risk-hybrid-shl +45 (+1.4%) |
| coding-local-first | ips-full | +59 | +0.8% | 6 | epatient-dave +51 (+4.7%) |
| coding-local-first | a0-baseline@pgx-cpic | +106 | +0.8% | 5 | high-risk-hybrid-shl +46 (+0.9%) |
| primitive-extension | ecg-strip | +126 | +0.8% | 9 | wearable-6lead-limb +24 (+1.8%) |
| primitive-extension | a0-baseline@ecg-strip | +135 | +0.7% | 9 | wearable-6lead-limb +29 (+0.8%) |
| note-escapes | growth-chart | +6 | +0.7% | 2 | preterm-catchup-0-to-3y +4 (+0.9%) |
| note-escapes | oncology-mcode | +20 | +0.7% | 4 | nsclc-egfr-targeted +6 (+0.8%) |
| note-escapes | eye-exam | +17 | +0.6% | 4 | normal-tension-glaucoma +5 (+0.6%) |
| coding-local-first | cycle-log | +136 | +0.5% | 20 | copper-iud +30 (+4.0%) |
| note-escapes | genetic-pedigree | +13 | +0.5% | 3 | hcm-cardiomyopathy-family +5 (+0.6%) |

## Biggest costs with no added information, prepare verbatim

The perturbation adds no information (or removes some), so any growth is rigidity.

| perturbation | pack | Δ bytes | Δ % | n | worst sample |
|---|---|---:|---:|---:|---|
| display-uppercase | pgx-cpic | +7,105 | +469.9% | 5 | high-risk-hybrid-shl +2,813 (+543.1%) |
| fraction-zero | a0-baseline@cgm-agp | +28,630 | +426.1% | 5 | libre-14d +9,362 (+460.0%) |
| refs-relative | cgm-agp | +25,528 | +399.5% | 5 | libre-14d +8,673 (+439.8%) |
| refs-absolute | cgm-agp | +25,501 | +399.1% | 5 | libre-14d +8,667 (+439.5%) |
| refs-relative | a0-baseline@cgm-agp | +25,506 | +379.6% | 5 | libre-14d +8,666 (+425.8%) |
| refs-absolute | a0-baseline@cgm-agp | +25,493 | +379.4% | 5 | libre-14d +8,664 (+425.7%) |
| coding-duplicate | pgx-cpic | +5,627 | +372.2% | 5 | high-risk-hybrid-shl +2,325 (+448.8%) |
| display-lowercase | pgx-cpic | +5,493 | +363.3% | 5 | high-risk-hybrid-shl +2,279 (+440.0%) |
| display-absent | pgx-cpic | +5,401 | +357.2% | 5 | high-risk-hybrid-shl +2,253 (+434.9%) |
| cc-text-from-display | pgx-cpic | +5,104 | +337.6% | 5 | high-risk-hybrid-shl +2,164 (+417.8%) |
| coding-system-oid | pgx-cpic | +4,336 | +286.8% | 5 | high-risk-hybrid-shl +1,697 (+327.6%) |
| refs-relative | cycle-log | +56,488 | +257.6% | 20 | power-tracker +7,696 (+443.1%) |
| refs-absolute | cycle-log | +56,268 | +256.6% | 20 | power-tracker +7,667 (+441.4%) |
| fraction-zero | cgm-agp | +12,096 | +189.3% | 5 | t1d-variable-14d +4,681 (+307.6%) |
| display-uppercase | ips-eu | +2,700 | +179.9% | 1 | mikko-virtanen-eu-ips +2,700 (+179.9%) |
| display-uppercase | dental-chart | +4,250 | +170.3% | 4 | stage3-periodontitis +1,333 (+188.0%) |
| display-uppercase | ips-full | +8,224 | +168.6% | 6 | mikko-virtanen-eu-ips +2,694 (+178.9%) |
| refs-relative | a0-baseline@cycle-log | +52,497 | +148.3% | 20 | power-tracker +7,637 (+250.4%) |
| refs-absolute | a0-baseline@cycle-log | +52,312 | +147.8% | 20 | power-tracker +7,607 (+249.4%) |
| tz-mixed | cgm-agp | +9,281 | +145.2% | 5 | libre-14d +3,039 (+154.1%) |
| tz-mixed | a0-baseline@cgm-agp | +9,285 | +138.2% | 5 | libre-14d +3,040 (+149.4%) |
| coding-duplicate | dental-chart | +3,140 | +125.9% | 4 | stage3-periodontitis +1,012 (+142.7%) |
| coding-system-oid | dental-chart | +3,022 | +121.1% | 4 | stage3-periodontitis +1,004 (+141.6%) |
| display-lowercase | dental-chart | +2,798 | +112.1% | 4 | stage3-periodontitis +918 (+129.5%) |
| coding-system-oid | ips-eu | +1,321 | +88.0% | 1 | mikko-virtanen-eu-ips +1,321 (+88.0%) |
| coding-system-oid | ips-full | +4,150 | +85.1% | 6 | mikko-virtanen-eu-ips +1,322 (+87.8%) |
| display-uppercase | oncology-mcode | +2,569 | +83.5% | 5 | mcode-jenny-m-hybrid-shl +654 (+74.9%) |
| refs-relative | ips-eu | +1,105 | +73.6% | 1 | mikko-virtanen-eu-ips +1,105 (+73.6%) |
| coding-reversed | dental-chart | +1,729 | +69.3% | 4 | stage3-periodontitis +645 (+91.0%) |
| display-uppercase | cied-implant | +1,600 | +67.2% | 4 | crt-d-heart-failure +490 (+59.7%) |
| refs-relative | pgx-cpic | +1,010 | +66.8% | 5 | high-risk-hybrid-shl +322 (+62.2%) |
| coding-system-oid | oncology-mcode | +2,035 | +66.1% | 5 | nsclc-egfr-targeted +509 (+67.3%) |
| refs-relative | ips-full | +3,204 | +65.7% | 6 | mikko-virtanen-eu-ips +1,099 (+73.0%) |
| refs-absolute | pgx-cpic | +925 | +61.2% | 5 | high-risk-hybrid-shl +297 (+57.3%) |
| display-uppercase | insurance-card | +1,702 | +60.8% | 5 | c4dic-hybrid-shl +493 (+53.4%) |
| refs-relative | growth-chart | +779 | +55.4% | 4 | full-childhood-0-to-18y +355 (+83.9%) |
| refs-absolute | growth-chart | +762 | +54.2% | 4 | full-childhood-0-to-18y +350 (+82.7%) |
| refs-relative | dental-chart | +1,304 | +52.3% | 4 | restorative-implants +437 (+65.0%) |
| refs-absolute | dental-chart | +1,291 | +51.7% | 4 | restorative-implants +437 (+65.0%) |
| display-uppercase | eye-exam | +1,677 | +49.7% | 6 | poag-glaucoma-3yr +448 (+39.0%) |

## Biggest costs that add information (no control), prepare verbatim

Δ includes the new content itself; read it as the price of that content, high only where it is far above the content's own size.

| perturbation | pack | Δ bytes | Δ % | n | worst sample |
|---|---|---:|---:|---:|---|
| ids-uuid | cgm-agp | +250,489 | +3920.0% | 5 | libre-14d +86,782 (+4400.7%) |
| ids-uuid | a0-baseline@cgm-agp | +250,203 | +3723.8% | 5 | libre-14d +86,724 (+4261.6%) |
| refs-urn-uuid | cgm-agp | +187,488 | +2934.1% | 5 | libre-14d +65,151 (+3303.8%) |
| refs-urn-uuid | a0-baseline@cgm-agp | +187,504 | +2790.7% | 5 | libre-14d +65,156 (+3201.8%) |
| ids-uuid | cycle-log | +483,209 | +2203.3% | 20 | power-tracker +61,165 (+3521.3%) |
| meta-source | cgm-agp | +117,991 | +1846.5% | 5 | libre-14d +40,481 (+2052.8%) |
| meta-source | a0-baseline@cgm-agp | +117,832 | +1753.7% | 5 | libre-14d +40,463 (+1988.4%) |
| refs-urn-uuid | cycle-log | +360,375 | +1643.2% | 20 | power-tracker +47,270 (+2721.4%) |
| ids-uuid | a0-baseline@cycle-log | +479,354 | +1354.5% | 20 | power-tracker +61,305 (+2010.0%) |
| meta-lastUpdated | cgm-agp | +70,557 | +1104.2% | 5 | libre-14d +24,083 (+1221.2%) |
| meta-source | cycle-log | +233,632 | +1065.3% | 20 | power-tracker +29,187 (+1680.3%) |
| meta-lastUpdated | a0-baseline@cgm-agp | +70,537 | +1049.8% | 5 | libre-14d +24,080 (+1183.3%) |
| refs-urn-uuid | a0-baseline@cycle-log | +357,334 | +1009.7% | 20 | power-tracker +47,280 (+1550.2%) |
| element-ids | cgm-agp | +57,878 | +905.8% | 5 | libre-14d +19,850 (+1006.6%) |
| element-ids | a0-baseline@cgm-agp | +57,834 | +860.8% | 5 | libre-14d +19,827 (+974.3%) |
| fraction-ms | a0-baseline@cgm-agp | +51,450 | +765.7% | 5 | libre-14d +16,918 (+831.4%) |
| entries-shuffled | cgm-agp | +43,108 | +674.6% | 5 | t1d-variable-14d +15,211 (+999.4%) |
| meta-source | a0-baseline@cycle-log | +229,286 | +647.9% | 20 | power-tracker +29,094 (+953.9%) |
| entries-shuffled | a0-baseline@cgm-agp | +43,123 | +641.8% | 5 | t1d-variable-14d +15,214 (+958.7%) |
| meta-lastUpdated | cycle-log | +139,719 | +637.1% | 20 | power-tracker +17,396 (+1001.5%) |
| element-ids | pgx-cpic | +9,507 | +628.8% | 5 | high-risk-hybrid-shl +3,911 (+755.0%) |
| ids-numeric | cgm-agp | +34,203 | +535.3% | 5 | libre-14d +11,879 (+602.4%) |
| ids-numeric | a0-baseline@cgm-agp | +34,172 | +508.6% | 5 | libre-14d +11,876 (+583.6%) |
| fraction-ms | cgm-agp | +31,749 | +496.9% | 5 | t1d-variable-14d +10,821 (+711.0%) |
| element-ids | dental-chart | +11,390 | +456.5% | 4 | stage3-periodontitis +3,253 (+458.8%) |

## Pack × perturbation, prepare verbatim (Δ %)

Blank: did not apply to any sample. `!` marks failures in that cell.

| perturbation | vs | a0-baseline | ips-full | a0-baseline@ips-full | ips-eu | adi-polst | a0-baseline@adi-polst | bp-smbp | a0-baseline@bp-smbp | cgm-agp | a0-baseline@cgm-agp | cied-implant | a0-baseline@cied-implant | dental-chart | a0-baseline@dental-chart | ecg-strip | a0-baseline@ecg-strip | eye-exam | a0-baseline@eye-exam | genetic-pedigree | a0-baseline@genetic-pedigree | growth-chart | a0-baseline@growth-chart | insurance-card | a0-baseline@insurance-card | oncology-mcode | a0-baseline@oncology-mcode | pgx-cpic | a0-baseline@pgx-cpic | cycle-log | a0-baseline@cycle-log |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| coding-local-first | control | -0.3% | +0.8% | +0.0% | +0.0% | -0.2% | -0.1% | +0.2% | -0.0% | +0.0% | -0.0% | +0.1% | +0.2% | -0.1% | -0.2% | -0.0% | -0.0% | +0.0% | -0.1% | +0.1% | +0.1% | +0.0% | -0.1% | -0.0% | +0.0% | +0.4% | +0.2% | +1.3% | +0.8% | +0.5% | -0.0% |
| coding-local-last | sample (+content) | +12.2% | +49.3% | +18.0% | +46.5% | +21.4% | +12.3% | +25.3% | +10.5% | +2.7% | +2.1% | +49.1% | +14.2% | +182.1% | +22.2% | +2.4% | +1.7% | +31.0% | +14.1% | +31.6% | +17.9% | +27.5% | +12.6% | +34.9% | +18.9% | +49.2% | +14.4% | +439.5% | +10.7% | +19.0% | +8.2% |
| coding-duplicate | sample | +4.8% | +12.7% | +6.1% | +14.4% | +5.9% | +4.8% | +9.0% | +3.8% | +0.7% | +0.4% | +17.2% | +5.9% | +125.9% | +8.8% | +0.6% | +0.4% | +10.1% | +5.5% | +10.4% | +5.6% | +10.8% | +3.4% | +11.1% | +6.8% | +23.6% | +5.4% | +372.2% | +4.9% | +6.1% | +2.8% |
| coding-reversed | sample | +0.0% | +6.5% | +0.0% |  | +0.0% | -0.0% | +3.4% | +0.0% |  |  | -0.6% | -0.2% | +69.3% | -0.1% |  |  | -2.9% | -2.7% |  |  | +4.6% | +2.3% | +0.3% | -0.3% | +0.0% | -0.0% |  |  |  |  |
| display-uppercase | sample | +9.4% | +168.6% | +30.1% | +179.9% | +44.8% | +13.8% | +36.7% | +9.0% | +3.4% | +1.9% | +67.2% | +15.2% | +170.3% | +15.5% | +1.6% | +0.9% | +49.7% | +13.5% | +39.5% | +17.2% | +39.0% | +13.6% | +60.8% | +21.2% | +83.5% | +15.8% | +469.9% | +7.9% | +29.3% | +5.6% |
| display-lowercase | sample | +1.7% | +41.8% | +5.6% | +49.2% | +2.5% | +1.0% | +7.3% | +1.4% | +0.5% | +0.0% | +16.4% | +1.2% | +112.1% | +0.6% | +0.8% | +0.2% | +5.3% | +0.8% | +5.9% | +1.1% | +8.3% | -0.2% | +13.9% | +3.8% | +21.5% | +2.4% | +363.3% | +1.9% | +3.5% | -0.5% |
| display-synonym | sample (+content) | +1.5% | +40.6% | +1.7% | +42.9% | +5.6% | +1.8% | +9.1% | +1.0% | +0.6% | +0.3% | +24.9% | +6.2% | +138.3% | +7.6% | +0.8% | +0.2% | +9.0% | +2.1% | +9.0% | +3.9% | +11.2% | +2.6% | +12.8% | +6.0% | +23.8% | +2.7% | +386.4% | +4.3% | +5.2% | -0.2% |
| display-absent | sample | -15.8% | +32.8% | -17.8% | +36.3% | +0.7% | -14.1% | +2.6% | -11.8% | +0.4% | -1.1% | +13.5% | -21.1% | +47.7% | -16.7% | +0.5% | -1.5% | +0.6% | -14.9% | +0.3% | -9.2% | +7.3% | -8.5% | +2.9% | -7.7% | +3.1% | -23.1% | +357.2% | -4.1% | +2.4% | -10.9% |
| display-added | sample (+content) | +2.6% |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |
| cc-text-from-display | sample | +0.9% | +4.3% | +1.0% | +3.6% | +2.0% | +0.2% | +4.4% | +0.1% | +0.5% | +0.1% | +0.8% | +0.3% | +26.9% | +0.1% | +0.1% | -0.0% | +3.4% | +0.1% | +4.2% | +0.3% | +6.8% | +0.3% | +0.9% | +0.4% | +15.5% | +0.2% | +337.6% | +0.2% | +3.4% | +0.2% |
| cc-text-absent | sample |  | +23.2% | -7.4% |  | -8.9% | -6.0% | -2.6% | -5.1% |  |  | -23.0% | -13.9% | +8.1% | -14.9% | -1.5% | -1.8% | -2.6% | -2.0% | -3.7% | -2.1% | +0.5% | -0.2% | -4.0% | -3.2% | -19.1% | -9.4% | +40.5% | -24.1% | -2.4% | -1.8% |
| coding-version | sample (+content) | +6.8% | +8.5% | +3.9% | +5.9% | +6.3% | +3.4% | +9.4% | +3.6% | +0.6% | +0.4% | +5.7% | +2.1% | +15.6% | +4.5% | +1.4% | +1.1% | +8.6% | +4.1% | +8.2% | +4.2% | +4.8% | +2.3% |  |  | +22.3% | +4.2% | +214.9% | +1.4% | +3.6% | +2.0% |
| coding-userSelected | sample (+content) | +4.3% | +85.2% | +13.5% | +91.5% | +30.0% | +10.0% | +14.0% | +5.1% | +0.5% | +0.7% | +85.0% | +3.6% | +42.3% | +7.3% | +1.2% | +0.6% | +25.8% | +7.2% | +10.0% | +18.4% | +9.1% | +9.4% | +28.4% | +18.3% | +50.6% | +8.2% | +414.0% | +4.5% | +76.8%! | +1.9% |
| coding-system-oid | sample | +3.6% | +85.1% | +4.4% | +88.0% | +36.1% | +1.1% | +28.5% | +1.8% | +3.0% | +1.1% | +13.9% | +0.7% | +121.1% | +5.0% | +2.0% | +0.8% | +38.8% | +0.9% | +25.3% | +2.7% | +31.7% | +3.8% | +1.6% | +1.0% | +66.1% | +1.3% | +286.8% | -1.3% | +20.2% | +1.8% |
| reverse-identifier | sample |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |
| reverse-name | sample |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |
| reverse-telecom | sample |  |  |  |  | +0.1% | +0.0% |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  | +0.0% | +0.0% |  |  |  |  |  |  |
| reverse-address | sample |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |
| reverse-component | sample |  | +0.0% | +0.0% | +0.0% |  |  | +19.1% | +12.5% |  |  | +0.1% | +0.0% | +25.8% | -0.0% |  |  | +0.0% | +0.1% | +0.0% | +0.0% |  |  |  |  |  |  | +0.1% | +0.1% | +0.0% | -0.0% |
| reverse-extension | sample |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  | +0.8% | +0.4% |  |  |  |  | +0.0% | +0.0% |  |  |  |  |
| reverse-category | sample |  |  |  |  | +0.2% | +0.0% |  |  |  |  |  |  |  |  |  |  |  |  | +0.5% | +0.0% |  |  |  |  |  |  | +6.0% | +0.0% |  |  |
| reverse-performer | sample |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  | +1.0% | +0.6% |  |  |  |  |  |  |  |  |
| reverse-note | sample |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  | +0.0% | +0.0% |  |  |  |  | +0.2% | +0.0% | +15.0% | +0.0% |  |  |
| reverse-section | sample | +0.0% | +1.1% | +0.4% | +1.3% | -0.0% | -0.1% |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |
| reverse-entry | sample |  | +31.4% | +0.4% | +34.4% | +0.2% | +0.1% |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |
| extra-identifier-first | control |  | -0.0% | +0.0% | +0.1% | +0.1% | -0.0% |  |  | -0.1% | +0.0% | -0.1% | -0.1% |  |  |  |  | +0.0% | +0.0% |  |  |  |  | +0.0% | -0.1% | +0.0% | +0.0% |  |  |  |  |
| extra-telecom-first | control |  |  |  |  | -0.0% | -0.0% |  |  |  |  | +0.0% | +0.0% |  |  |  |  | +0.0% | +0.0% |  |  |  |  | -0.4% | -0.2% | +0.0% | +0.0% |  |  |  |  |
| extra-name-first | control | -0.0% | -0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | -0.0% | +0.0% | -0.0% | +0.1% | +0.0% | +0.0% | -0.0% | -0.1% | -0.0% | -0.0% | -0.1% | -0.1% | +0.0% | -0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | -0.0% |
| extra-address-first | control |  | -0.0% | +0.0% |  | +0.1% | -0.0% |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |
| extra-category-first | control | +0.0% | +1.4% | -0.0% | +2.1% | +0.0% | +0.0% | +0.0% | +0.1% | -0.0% | -0.1% | +0.0% | +0.1% | +0.0% | +0.0% | +0.0% | +0.0% | -0.1% | -0.0% | +0.0% | +0.0% | -0.1% | -0.0% |  |  | +0.0% | +0.1% | +0.2% | +0.0% | +0.0% | +0.0% |
| extra-performer-first | control | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | -0.0% | +0.0% | -0.0% |  |  | +0.0% | +0.0% | +0.1% | +0.0% |  |  | +0.0% | -0.0% | +0.1% | +0.0% | +0.0% | +0.0% |  |  |  |  | +0.1% | -0.0% |  |  |
| extra-note-first | control |  | +0.0% | +0.0% |  | +0.1% | +0.0% | -0.0% | -0.0% |  |  | -0.1% | -0.0% | +0.0% | +0.0% | +0.0% | -0.0% | +0.1% | -0.1% | -0.1% | -0.1% | +0.0% | +0.0% |  |  | -0.0% | +0.0% | +0.1% | -0.0% |  |  |
| extra-extension-first | control |  | -0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.1% | -0.0% |  |  |  |  |  |  |  |  | -0.1% | +0.0% | -0.9% | -0.6% |  |  | +0.0% | +0.0% | -0.1% | -0.0% |  |  |  |  |
| entries-reversed | sample | +0.1% | +0.6% | -0.0% | -0.1% | +0.3% | -0.1% | +1.6% | +0.5% | +0.1% | +0.6% | +0.4% | +0.4% | +2.7% | +0.3% | +12.2% | +0.0% | +0.1% | +0.9% | +1.9% | +0.3% | +6.8% | +3.3% | +0.4% | +0.4% | +0.5% | +0.3% | +7.1% | +0.6% | +45.2% | +8.4% |
| entries-shuffled | sample (+content) | +1.0% | +7.7% | +2.8% | +11.4% | +0.1% | +0.0% | +24.9% | +20.3% | +674.6% | +641.8% | +0.5% | +0.4% | +9.7% | +3.2% | +2.8% | +0.0% | +3.2% | +3.3% | +3.5% | +1.1% | +31.5% | +17.1% | +0.0% | +0.3% | +1.2% | +0.9% | +20.6% | +2.4% | +149.2% | +70.8% |
| patient-last | sample | -0.0% | -0.0% | -0.0% | -0.4% | -0.1% | -0.2% | +0.6% | +0.3% | +0.1% | +0.3% | +0.0% | +0.0% | +0.4% | +0.2% | +0.0% | -0.0% | -0.1% | +0.4% | +0.6% | +0.2% | +3.8% | +1.3% | +0.4% | +0.3% | -0.1% | +0.1% | +1.7% | +0.1% | +25.1% | +8.2% |
| patient-first | sample | +0.0% | +0.0% | -0.1% | +0.1% | -0.5% | -0.4% |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |
| refs-urn-uuid | sample (+content) | +27.0% | +101.9% | +41.9% | +129.5% | +27.9% | +17.7% | +183.9% | +103.6% | +2934.1% | +2790.7% | +29.0% | +12.3% | +214.8% | +60.2% | +3.3% | +2.8% | +118.7% | +65.0% | +47.6% | +32.1% | +236.3% | +137.6% | +13.0% | +7.4% | +47.7% | +22.8% | +184.0% | +22.8% | +1643.2% | +1009.7% |
| refs-absolute | sample | -4.5% | +31.1% | +12.3% | +37.1% | +12.3% | +7.1% | +34.5% | +19.7% | +399.1% | +379.4% | +11.7% | +4.6% | +51.7% | +13.5% | +2.1% | +1.7% | +28.5% | +15.1% | +18.6% | +11.6% | +54.2% | +30.2% | +9.2% | +4.9% | +18.0% | +7.9% | +61.2% | +5.9% | +256.6% | +147.8% |
| refs-relative | sample | -4.4% | +65.7% | +12.2% | +73.6% | +13.1% | +7.2% | +35.4% | +20.0% | +399.5% | +379.6% | +13.2% | +4.7% | +52.3% | +13.9% | +2.3% | +1.8% | +33.5% | +15.9% | +19.7% | +11.9% | +55.4% | +30.4% | +10.3% | +5.1% | +20.8% | +8.3% | +66.8% | +6.1% | +257.6% | +148.3% |
| refs-display | sample (+content) | +3.2% | +20.8% | +4.0% | +22.0% | +8.1% | +3.9% | +2.7% | +1.2% | +0.8% | +0.6% | +4.3% | +1.2% | +6.2% | +1.0% | +0.5% | +0.4% | +7.4% | +2.8% | +3.2% | +1.4% | +8.5% | +3.7% | +3.5% | +1.6% | +7.1% | +2.2% | +66.9% | +2.8% | +1.6% | +1.0% |
| refs-contained | sample | -2.5% | +5.1%! | +0.0%! | ! |  |  |  |  |  |  | +6.6%! | +2.5%! |  |  | +0.6% | +0.1% |  |  | +1.5% | +0.3% |  |  | +2.4% | +0.4% | +2.2% | +0.4% |  |  |  |  |
| ids-uuid | sample (+content) | +58.5% | +163.6% | +66.4% | +195.5% | +57.0% | +33.0% | +282.4% | +155.8% | +3920.0% | +3723.8% | +57.7% | +23.5% | +272.5% | +98.2% | +6.8% | +5.2% | +200.0% | +101.9% | +85.1% | +54.9% | +360.0% | +211.1% | +28.3% | +14.6% | +88.6% | +40.0% | +306.9% | +35.9% | +2203.3% | +1354.5% |
| ids-numeric | sample (+content) | +1.3% | +19.0% | +8.0% | +23.1% | +11.9% | +4.0% | +36.3% | +18.5% | +535.3% | +508.6% | +9.6% | +2.8% | +28.7% | +10.4% | +1.3% | +0.7% | +33.0% | +11.6% | +10.4% | +5.3% | +46.6% | +24.1% | +5.6% | +1.9% | +14.7% | +4.8% | +43.5% | +1.8% | +308.3% | +188.9% |
| ids-absent | sample | -11.2% | -7.9% | -2.4% | -8.6% | +0.0% | -1.7% | -2.0% | -2.7% | -0.6% | -0.8% | +0.0% | -1.1% | -38.0% | -2.7% | +0.0% | -0.3% | -0.1% | -5.4% | -2.2% | -3.0% | -8.1% | -7.2% | +0.0% | -0.8% | +0.2% | -1.7% | +1.4% | -3.5% | -3.2% | -1.8% |
| meta-lastUpdated | sample (+content) | +22.4% | +49.4% | +20.3% | +60.1% | +17.3% | +10.5% | +84.4% | +46.5% | +1104.2% | +1049.8% | +17.5% | +6.9% | +89.6% | +29.5% | +2.2% | +1.7% | +60.2% | +32.1% | +25.6% | +17.1% | +115.6% | +66.4% | +8.3% | +4.0% | +26.1% | +11.7% | +98.6% | +11.6% | +637.1% | +405.4% |
| meta-versionId | sample (+content) | +4.3% | +7.7% | +3.3% | +8.7% | +4.1% | +1.8% | +10.8% | +5.1% | +74.1% | +70.5% | +4.2% | +1.2% | +12.9% | +3.6% | +0.6% | +0.3% | +11.8% | +5.0% | +4.6% | +2.9% | +21.1% | +10.9% | +2.4% | +0.8% | +5.6% | +1.8% | +24.1% | +2.1% | +52.6% | +30.7% |
| meta-source | sample (+content) | +38.4% | +89.6% | +36.6% | +105.5% | +30.5% | +18.4% | +146.6% | +80.4% | +1846.5% | +1753.7% | +31.3% | +13.1% | +152.9% | +52.5% | +3.8% | +2.9% | +105.0% | +56.7% | +46.7% | +30.7% | +194.0% | +112.6% | +16.0% | +8.6% | +47.6% | +22.2% | +168.1% | +21.1% | +1065.3% | +647.9% |
| meta-profile-versioned | sample (+content) |  | +14.7% | +1.0% | +10.9% | +12.4% | +1.5% | +8.3% | +1.2% | +3.1% | +0.6% | +16.4% | +1.3% | +6.4% | +0.9% | +2.0% | +0.4% | +18.7% | +1.4% | +10.7% | +1.7% | +24.1% | +2.8% | +14.0% | +1.5% | +28.4% | +1.6% | +23.1% | +0.6% |  |  |
| meta-profile-absent | sample |  | +2.6% | -5.2% | +1.6% | +4.6% | -6.1% | +3.2% | -3.6% | +0.4% | -4.0% | +3.7% | -5.5% | +2.8% | -3.3% | +0.5% | -2.7% | +5.2% | -8.2% | +3.0% | -5.4% | +8.8% | -10.6% | +3.5% | -5.9% | +4.2% | -12.4% | +12.0% | -2.5% |  |  |
| meta-profile-us-core | sample (+content) | +6.7% |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  | +8.3% | +3.0% |
| meta-empty | sample | +0.5% |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  | +4.8% | +0.8% |
| date-to-datetime | sample (+content) | +5.6% | +5.1% | +2.2% | +5.7% | +1.8% | +1.0% |  |  |  |  | +1.4% | +0.5% | +2.3% | +1.1% |  |  | +2.4% | +1.3% | +1.8% | +1.3% | +17.3% | +8.5% | +1.7% | +1.4% | +4.6% | +2.2% | +2.4% | +0.6% | +3.1% | +8.6% |
| datetime-to-date | sample | -0.5% | +0.2% | -0.1% | -0.1% | +0.2% | -0.1% | -0.4% | -4.1% | -9.1% | +47.3% |  |  |  |  | -0.1% | -0.1% | -9.5% | -5.2% |  |  |  |  |  |  |  |  |  |  | -34.5% | -23.8% |
| tz-z-to-plus00 | sample | +1.1% | +0.6% | +0.3% | +0.2% | +1.3% | +0.8% |  |  |  |  |  |  |  |  | +0.3% | +0.2% |  |  |  |  |  |  | +1.0% | +0.8% |  |  |  |  |  |  |
| tz-to-utc | sample |  | -0.4% | -0.2% | -0.5% | -1.3% | -0.8% | +0.4% | -0.4% | -0.2% | -0.2% |  |  |  |  |  |  | -2.6% | -1.4% |  |  |  |  |  |  |  |  |  |  | +6.3% | -0.6% |
| tz-to-local-0500 | sample | +1.2% | +0.7% | +0.3% | +0.0% | +1.3% | +0.9% | +0.1% | +0.1% |  |  |  |  |  |  | +0.3% | +0.3% | -2.2% | -1.2% |  |  |  |  | +1.1% | +0.9% |  |  |  |  | +3.9% | -0.8% |
| tz-mixed | sample | +1.7% | +0.9% | +0.3% | +0.0% | +1.5% | +0.8% | +21.6% | +6.3% | +145.2% | +138.2% |  |  |  |  | +0.4% | +0.3% | +0.6% | +0.3% |  |  |  |  | +2.3% | +0.7% |  |  |  |  | +21.3% | +6.3% |
| seconds-added | sample |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |
| fraction-zero | sample | +1.0% | +0.6% | +0.3% | +0.4% | +1.2% | +0.8% | +5.6% | +21.2% | +189.3% | +426.1% |  |  |  |  | +0.3% | +0.2% | +5.2% | +3.3% |  |  |  |  | +0.9% | +0.8% |  |  |  |  | +6.5% | +26.9% |
| fraction-ms | sample (+content) | +3.1% | +1.7% | +0.6% | +0.7% | +3.9% | +2.1% | +63.5% | +54.8% | +496.9% | +765.7% |  |  |  |  | +0.5% | +0.4% | +26.5% | +14.9% |  |  |  |  | +4.0% | +1.6% |  |  |  |  | +69.2% | +69.1% |
| decimal-trailing-zero | sample (+content) | ! | ! | ! | ! |  |  | +11.8% | +6.4% | +42.4% | +40.3% | +1.4%! | +0.4%! | ! | ! | +0.1% | -0.0% | ! | ! | +1.8% | +1.0% | ! | ! | +0.5% | +0.3% | +0.1% | +0.0% |  |  | +16.2%! | +10.7%! |
| decimal-extra-digit | sample (+content) | +1.9% | +1.2% | +0.4% | +1.3% |  |  | +14.7% | +8.3% | +76.2% | +72.5% | +1.1% | +0.4% | +48.5% | +7.2% | +0.2% | +0.0% | +7.1% | +2.4% | +1.9% | +1.2% | +7.3% | +4.4% | +0.9% | +0.5% | +0.1% | +0.0% |  |  | +19.2% | +11.9% |
| decimal-exponent | sample | ! | ! | ! | ! |  |  | ! | ! | ! | ! | ! | ! | ! | ! |  |  | ! | ! | ! | ! | ! | ! | ! | ! | ! | ! |  |  | ! | ! |
| keys-reversed | sample | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% |
| pretty-printed | sample | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% |
| narrative-generated | sample (+content) | +22.3% | +48.2% | +15.2% | +45.6% | +14.3% | +8.6% | +20.5% | +10.9% | +6.7% | +5.7% | +27.7% | +11.1% | +22.5% | +6.8% | +4.3% | +3.6% | +33.4% | +17.0% | +31.3% | +20.5% | +38.8% | +20.8% | +19.3% | +10.2% | +37.7% | +17.7% | +91.9% | +8.2% | +18.7% | +9.9% |
| narrative-additional | sample (+content) | +22.3% | +48.5% | +15.2% | +45.8% | +14.6% | +8.7% | +20.5% | +10.9% | +6.7% | +5.7% | +27.7% | +11.1% | +22.4% | +6.8% | +4.3% | +3.6% | +33.4% | +17.0% | +31.2% | +20.5% | +38.8% | +20.8% | +19.4% | +10.2% | +37.7% | +17.7% | +92.1% | +8.2% | +18.7% | +9.9% |
| ext-unknown | sample (+content) | +6.2% | +5.6% | +2.6% | +4.1% | +6.1% | +3.5% | +6.9% | +3.7% | +2.2% | +2.0% | +6.3% | +2.6% | +6.5% | +2.2% | +1.6% | +1.4% | +9.1% | +4.7% | +8.0% | +5.2% | +11.0% | +6.6% | +6.0% | +3.2% | +6.7% | +3.7% | +11.0% | +1.5% | +8.1% | +3.1% |
| ext-unknown-first | control | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | -0.0% | -0.9% | -0.7% | +0.0% | +0.0% | +0.1% | +0.0% | -0.1% | -0.0% | +0.0% | +0.0% | +0.0% | +0.0% |
| modifier-extension | control | +0.0% | +0.0% | -0.0% | +0.1% | +0.0% | +0.0% | -1.4% | -0.8% | +0.0% | +0.0% | +0.0% | -0.0% | -0.0% | +0.0% | +0.0% | +0.0% | -0.3% | -0.3% | -2.4% | -1.4% | +0.1% | +0.0% | -0.1% | -0.1% | +0.1% | -0.5% | +0.0% | +0.0% | +0.0% | +0.0% |
| primitive-extension | control | +6.5% | +7.6% | +3.7% | +9.6% | +3.6% | +2.7% | +10.5% | +6.9% | +85.6% | +81.9% | +3.9% | +2.3% | +5.2% | +6.7% | +0.8% | +0.7% | +8.9% | +6.4% | +3.6% | +2.8% | +17.9% | +12.4% | +2.5% | +1.6% | +6.0% | +2.8% | +15.6% | +3.1% | +48.4% | +34.3% |
| element-ids | sample (+content) | +14.9% | +136.4% | +33.3% | +153.8% | +52.7% | +18.1% | +338.4% | +182.2% | +905.8% | +860.8% | +119.4% | +14.4% | +456.5% | +161.6% | +2.2% | +1.4% | +110.5% | +51.9% | +29.6% | +33.9% | +109.9% | +72.5% | +77.1% | +34.7% | +75.4% | +20.5% | +628.8% | +37.9% | +121.2%! | +266.6% |
| unicode-names | sample (+content) | +0.4% | +0.3% | +0.1% | +0.2% | +0.6% | +0.4% | +0.3% | +0.2% | +0.2% | +0.2% | +0.5% | +0.1% | +0.4% | +0.1% | +0.1% | +0.1% | +0.3% | +0.2% | +0.3% | +0.2% | +0.6% | +0.5% | +0.6% | +0.3% | +0.5% | +0.2% | +0.9% | +0.1% | +0.2% | +0.1% |
| note-escapes | control |  | +0.4% | +0.0% |  | +0.3% | +0.1% | +0.3% | +0.1% |  |  | +0.5% | +0.2% | +0.5% | +0.2% | +0.1% | +0.1% | +0.6% | +0.3% | +0.5% | +0.3% | +0.7% | +0.5% |  |  | +0.7% | +0.3% | -0.1% | -0.2% |  |  |
| bundle-type-swap | sample | +0.0% | +0.1% | -0.0% | +0.1% | +0.2% | -0.0% | +0.2% | -0.0% | +0.2% | -0.0% | +0.4% | +0.0% | +0.2% | -0.0% | +0.1% | +0.0% | +0.4% | -0.0% | +0.3% | +0.0% | +0.6% | +0.0% | +0.4% | +0.0% | +0.4% | -0.0% | +0.7% | +0.0% | +0.1% | +0.0% |
| bundle-searchset | sample (+content) | +9.0% | +9.7% | +3.9% | +6.5% | +8.8% | +5.4% | +12.8% | +7.1% | +54.2% | +51.4% | +10.5% | +4.3% | +12.3% | +4.5% | +3.2% | +2.6% | +13.2% | +7.0% | +10.1% | +6.5% | +25.2% | +13.0% | +9.6% | +5.2% | +10.5% | +4.8% | +24.4% | +3.1% | +60.2% | +28.0% |
| bundle-identifier-added | sample (+content) | +3.6% |  |  |  |  |  | +2.7% | +1.5% | +1.5% | +1.4% | +3.1% | +1.4% | +3.2% | +1.0% | +1.1% | +0.9% | +3.4% | +1.7% | +3.0% | +2.0% | +5.5% | +3.3% | +3.4% | +2.0% | +3.0% | +1.4% | +6.4% | +0.8% | +1.8% | +1.1% |
| bundle-identifier-removed | sample |  | -2.6% | -1.0% | -1.8% | -2.9% | -1.8% |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |
| bundle-timestamp-added | sample (+content) |  |  |  |  |  |  | +1.7% | +0.9% | +0.9% | +0.9% | +2.6% | +1.0% | +2.5% | +0.8% | +0.9% | +0.7% | +2.6% | +1.3% | +2.5% | +1.7% | +4.3% | +2.6% | +2.8% | +1.6% | +2.6% | +1.1% | +5.2% | +0.6% | +1.5% | +0.9% |
| bundle-timestamp-ms | sample (+content) | +2.0% | +1.6% | +0.5% | +0.3% | +2.2% | +1.0% |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  | +0.5% | +0.2% |
| bundle-signature | sample (+content) | +10.9% | +7.6% | +3.2% | +4.3% | +8.9% | +5.7% | +8.1% | +4.6% | +4.2% | +4.0% | +10.1% | +4.2% | +9.7% | +3.7% | +3.4% | +2.8% | +10.7% | +5.7% | +9.2% | +6.3% | +16.5% | +9.9% | +10.8% | +5.8% | +9.7% | +4.5% | +19.3% | +2.5% | +5.6% | +3.4% |
| bundle-meta-lastUpdated | sample (+content) | +2.0% | +1.4% | +0.6% | +0.5% | +1.8% | +1.2% | +1.6% | +0.8% | +0.9% | +0.8% | +2.1% | +0.7% | +1.8% | +0.5% | +0.6% | +0.5% | +2.3% | +1.0% | +1.9% | +1.1% | +3.3% | +1.8% | +2.1% | +1.0% | +2.0% | +0.8% | +4.0% | +0.4% | +1.1% | +0.6% |

## Biggest costs against the control, prepare compact

Same information, unexpected form or position: the whole Δ is rigidity.

| perturbation | pack | Δ bytes | Δ % | n | worst sample |
|---|---|---:|---:|---:|---|
| primitive-extension | cgm-agp | +5,618 | +85.7% | 5 | libre-14d +1,893 (+94.5%) |
| primitive-extension | a0-baseline@cgm-agp | +5,650 | +81.7% | 5 | libre-14d +1,900 (+91.6%) |
| primitive-extension | cycle-log | +11,845 | +49.1% | 20 | power-tracker +1,462 (+79.9%) |
| primitive-extension | a0-baseline@cycle-log | +12,782 | +34.4% | 20 | power-tracker +1,577 (+49.7%) |
| primitive-extension | growth-chart | +256 | +16.9% | 4 | full-childhood-0-to-18y +106 (+23.5%) |
| primitive-extension | pgx-cpic | +263 | +14.7% | 5 | high-risk-hybrid-shl +81 (+14.0%) |
| primitive-extension | a0-baseline@growth-chart | +323 | +12.8% | 4 | full-childhood-0-to-18y +132 (+17.2%) |
| primitive-extension | bp-smbp | +312 | +10.4% | 4 | stage2-90d +153 (+14.3%) |
| primitive-extension | eye-exam | +333 | +8.9% | 6 | poag-glaucoma-3yr +130 (+10.5%) |
| primitive-extension | ips-eu | +120 | +8.2% | 1 | mikko-virtanen-eu-ips +120 (+8.2%) |
| primitive-extension | a0-baseline | +155 | +6.9% | 5 | childhood-immunizations-2020 +75 (+8.9%) |
| primitive-extension | a0-baseline@bp-smbp | +354 | +6.9% | 4 | stage2-90d +172 (+9.9%) |
| primitive-extension | a0-baseline@dental-chart | +542 | +6.8% | 4 | restorative-implants +144 (+6.4%) |
| primitive-extension | ips-full | +325 | +6.7% | 6 | mikko-virtanen-eu-ips +120 (+8.2%) |
| primitive-extension | a0-baseline@eye-exam | +423 | +6.7% | 6 | poag-glaucoma-3yr +167 (+8.7%) |
| primitive-extension | oncology-mcode | +196 | +5.9% | 5 | mcode-jenny-m-hybrid-shl +51 (+5.5%) |
| primitive-extension | cied-implant | +101 | +3.9% | 4 | crt-d-heart-failure +33 (+3.8%) |
| primitive-extension | a0-baseline@ips-full | +448 | +3.7% | 6 | mikko-virtanen-eu-ips +171 (+4.8%) |
| primitive-extension | adi-polst | +128 | +3.7% | 5 | dnr-comfort-polst +37 (+3.5%) |
| primitive-extension | genetic-pedigree | +100 | +3.5% | 4 | brca1-hboc-3gen +35 (+4.2%) |
| primitive-extension | dental-chart | +59 | +3.3% | 4 | caries-recall +15 (+3.5%) |
| primitive-extension | a0-baseline@pgx-cpic | +391 | +3.1% | 5 | high-risk-hybrid-shl +131 (+2.8%) |
| primitive-extension | a0-baseline@genetic-pedigree | +125 | +3.1% | 4 | brca1-hboc-3gen +43 (+3.4%) |
| primitive-extension | a0-baseline@adi-polst | +148 | +2.7% | 5 | dnr-comfort-polst +43 (+2.6%) |
| primitive-extension | a0-baseline@oncology-mcode | +185 | +2.7% | 5 | nsclc-egfr-targeted +49 (+2.9%) |
| primitive-extension | insurance-card | +76 | +2.5% | 5 | family-ppo-full +16 (+1.9%) |
| extra-category-first | ips-eu | +34 | +2.3% | 1 | mikko-virtanen-eu-ips +34 (+2.3%) |
| primitive-extension | a0-baseline@cied-implant | +129 | +2.2% | 4 | crt-d-heart-failure +41 (+2.1%) |
| primitive-extension | a0-baseline@insurance-card | +83 | +1.6% | 5 | family-ppo-full +18 (+1.3%) |
| extra-category-first | ips-full | +74 | +1.5% | 6 | mikko-virtanen-eu-ips +34 (+2.3%) |
| coding-local-first | pgx-cpic | +105 | +1.3% | 5 | high-risk-hybrid-shl +42 (+1.3%) |
| coding-local-first | ips-full | +59 | +0.9% | 6 | epatient-dave +50 (+4.7%) |
| coding-local-first | a0-baseline@pgx-cpic | +109 | +0.8% | 5 | high-risk-hybrid-shl +47 (+0.9%) |
| note-escapes | dental-chart | +13 | +0.8% | 4 | restorative-implants +4 (+1.0%) |
| note-escapes | growth-chart | +6 | +0.7% | 2 | preterm-catchup-0-to-3y +5 (+1.2%) |
| primitive-extension | ecg-strip | +119 | +0.7% | 9 | wearable-6lead-limb +23 (+1.7%) |
| primitive-extension | a0-baseline@ecg-strip | +133 | +0.7% | 9 | wearable-6lead-limb +27 (+0.8%) |
| note-escapes | eye-exam | +19 | +0.6% | 4 | normal-tension-glaucoma +6 (+0.7%) |
| note-escapes | oncology-mcode | +19 | +0.6% | 4 | breast-cancer-survivorship +5 (+0.7%) |
| note-escapes | a0-baseline@growth-chart | +8 | +0.6% | 2 | preterm-catchup-0-to-3y +4 (+0.6%) |

## Biggest costs with no added information, prepare compact

The perturbation adds no information (or removes some), so any growth is rigidity.

| perturbation | pack | Δ bytes | Δ % | n | worst sample |
|---|---|---:|---:|---:|---|
| display-uppercase | pgx-cpic | +7,044 | +459.2% | 5 | high-risk-hybrid-shl +2,793 (+529.0%) |
| fraction-zero | a0-baseline@cgm-agp | +28,623 | +425.9% | 5 | libre-14d +9,361 (+459.8%) |
| coding-duplicate | pgx-cpic | +5,567 | +362.9% | 5 | high-risk-hybrid-shl +2,304 (+436.4%) |
| display-lowercase | pgx-cpic | +5,433 | +354.2% | 5 | high-risk-hybrid-shl +2,258 (+427.7%) |
| display-absent | pgx-cpic | +5,343 | +348.3% | 5 | high-risk-hybrid-shl +2,234 (+423.1%) |
| cc-text-from-display | pgx-cpic | +5,046 | +328.9% | 5 | high-risk-hybrid-shl +2,145 (+406.3%) |
| display-uppercase | dental-chart | +4,892 | +316.0% | 4 | stage3-periodontitis +1,540 (+334.1%) |
| coding-system-oid | pgx-cpic | +4,278 | +278.9% | 5 | high-risk-hybrid-shl +1,678 (+317.8%) |
| coding-duplicate | dental-chart | +3,926 | +253.6% | 4 | stage3-periodontitis +1,217 (+264.0%) |
| display-lowercase | dental-chart | +3,629 | +234.4% | 4 | stage3-periodontitis +1,126 (+244.3%) |
| coding-system-oid | dental-chart | +3,254 | +210.2% | 4 | stage3-periodontitis +1,076 (+233.4%) |
| display-uppercase | ips-eu | +2,701 | +196.9% | 1 | mikko-virtanen-eu-ips +2,701 (+196.9%) |
| fraction-zero | cgm-agp | +12,091 | +190.3% | 5 | t1d-variable-14d +4,680 (+309.1%) |
| display-uppercase | ips-full | +8,220 | +183.0% | 6 | mikko-virtanen-eu-ips +2,693 (+195.4%) |
| coding-reversed | dental-chart | +2,509 | +162.1% | 4 | stage3-periodontitis +850 (+184.4%) |
| tz-mixed | cgm-agp | +9,285 | +146.1% | 5 | libre-14d +3,040 (+154.7%) |
| tz-mixed | a0-baseline@cgm-agp | +9,286 | +138.2% | 5 | libre-14d +3,040 (+149.3%) |
| coding-system-oid | ips-eu | +1,332 | +97.1% | 1 | mikko-virtanen-eu-ips +1,332 (+97.1%) |
| coding-system-oid | ips-full | +4,191 | +93.3% | 6 | mikko-virtanen-eu-ips +1,332 (+96.7%) |
| reverse-component | dental-chart | +1,430 | +92.4% | 4 | stage3-periodontitis +573 (+124.3%) |
| display-uppercase | oncology-mcode | +2,570 | +83.4% | 5 | mcode-jenny-m-hybrid-shl +654 (+74.8%) |
| cc-text-from-display | dental-chart | +1,066 | +68.9% | 4 | stage3-periodontitis +432 (+93.7%) |
| display-uppercase | cied-implant | +1,600 | +67.2% | 4 | crt-d-heart-failure +490 (+59.7%) |
| coding-system-oid | oncology-mcode | +2,034 | +66.0% | 5 | nsclc-egfr-targeted +509 (+67.2%) |
| display-uppercase | insurance-card | +1,699 | +60.7% | 5 | family-ppo-full +492 (+63.2%) |
| display-lowercase | ips-eu | +739 | +53.9% | 1 | mikko-virtanen-eu-ips +739 (+53.9%) |
| display-uppercase | eye-exam | +1,678 | +49.8% | 6 | poag-glaucoma-3yr +448 (+39.0%) |
| display-absent | dental-chart | +759 | +49.0% | 4 | stage3-periodontitis +278 (+60.3%) |
| datetime-to-date | a0-baseline@cgm-agp | +3,177 | +47.3% | 5 | libre-14d +1,950 (+95.8%) |
| display-uppercase | adi-polst | +1,490 | +46.5% | 5 | dnr-comfort-polst +535 (+54.2%) |
| display-lowercase | ips-full | +2,042 | +45.4% | 6 | mikko-virtanen-eu-ips +734 (+53.3%) |
| entries-reversed | cycle-log | +9,882 | +44.9% | 20 | power-tracker +1,753 (+100.1%) |
| display-uppercase | growth-chart | +544 | +42.1% | 4 | full-childhood-0-to-18y +169 (+42.8%) |
| display-uppercase | genetic-pedigree | +1,031 | +40.2% | 4 | brca1-hboc-3gen +367 (+47.4%) |
| display-absent | ips-eu | +545 | +39.7% | 1 | mikko-virtanen-eu-ips +545 (+39.7%) |
| coding-system-oid | eye-exam | +1,311 | +38.9% | 6 | poag-glaucoma-3yr +324 (+28.2%) |
| reverse-entry | ips-eu | +517 | +37.7% | 1 | mikko-virtanen-eu-ips +517 (+37.7%) |
| coding-system-oid | adi-polst | +1,204 | +37.6% | 5 | dnr-comfort-polst +432 (+43.8%) |
| display-uppercase | bp-smbp | +1,031 | +37.5% | 4 | stage2-90d +273 (+27.2%) |
| display-absent | ips-full | +1,602 | +35.7% | 6 | mikko-virtanen-eu-ips +543 (+39.4%) |

## Biggest costs that add information (no control), prepare compact

Δ includes the new content itself; read it as the price of that content, high only where it is far above the content's own size.

| perturbation | pack | Δ bytes | Δ % | n | worst sample |
|---|---|---:|---:|---:|---|
| meta-source | cgm-agp | +117,989 | +1856.9% | 5 | libre-14d +40,482 (+2060.2%) |
| meta-source | a0-baseline@cgm-agp | +117,823 | +1753.3% | 5 | libre-14d +40,455 (+1987.0%) |
| meta-lastUpdated | cgm-agp | +70,563 | +1110.5% | 5 | libre-14d +24,087 (+1225.8%) |
| meta-source | cycle-log | +233,785 | +1063.0% | 20 | power-tracker +29,223 (+1668.9%) |
| meta-lastUpdated | a0-baseline@cgm-agp | +70,528 | +1049.5% | 5 | libre-14d +24,078 (+1182.6%) |
| element-ids | cgm-agp | +57,869 | +910.7% | 5 | libre-14d +19,843 (+1009.8%) |
| element-ids | a0-baseline@cgm-agp | +57,821 | +860.4% | 5 | libre-14d +19,825 (+973.7%) |
| fraction-ms | a0-baseline@cgm-agp | +51,441 | +765.5% | 5 | libre-14d +16,914 (+830.7%) |
| element-ids | dental-chart | +11,552 | +746.3% | 4 | stage3-periodontitis +3,306 (+717.1%) |
| meta-source | a0-baseline@cycle-log | +229,523 | +642.3% | 20 | power-tracker +29,119 (+945.1%) |
| meta-lastUpdated | cycle-log | +139,842 | +635.8% | 20 | power-tracker +17,423 (+995.0%) |
| element-ids | pgx-cpic | +9,449 | +616.0% | 5 | high-risk-hybrid-shl +3,892 (+737.1%) |
| fraction-ms | cgm-agp | +31,746 | +499.6% | 5 | t1d-variable-14d +10,821 (+714.7%) |
| coding-local-last | pgx-cpic | +6,587 | +429.4% | 5 | high-risk-hybrid-shl +2,605 (+493.4%) |
| entries-shuffled | cgm-agp | +26,091 | +410.6% | 5 | t1d-variable-14d +9,409 (+621.5%) |
| coding-userSelected | pgx-cpic | +6,203 | +404.4% | 5 | high-risk-hybrid-shl +2,601 (+492.6%) |
| meta-lastUpdated | a0-baseline@cycle-log | +143,574 | +401.8% | 20 | power-tracker +18,193 (+590.5%) |
| entries-shuffled | a0-baseline@cgm-agp | +26,091 | +388.3% | 5 | t1d-variable-14d +9,409 (+592.9%) |
| display-synonym | pgx-cpic | +5,784 | +377.1% | 5 | high-risk-hybrid-shl +2,376 (+450.0%) |
| element-ids | bp-smbp | +9,477 | +345.1% | 4 | stage2-90d +5,326 (+530.0%) |
| coding-local-last | dental-chart | +5,257 | +339.6% | 4 | stage3-periodontitis +1,581 (+343.0%) |
| display-synonym | dental-chart | +4,238 | +273.8% | 4 | stage3-periodontitis +1,285 (+278.7%) |
| element-ids | a0-baseline@cycle-log | +94,593 | +264.7% | 20 | power-tracker +13,981 (+453.8%) |
| meta-source | dental-chart | +4,052 | +261.8% | 4 | restorative-implants +1,064 (+263.4%) |
| meta-source | growth-chart | +2,728 | +211.1% | 4 | full-childhood-0-to-18y +1,263 (+319.7%) |

## Pack × perturbation, prepare compact (Δ %)

Blank: did not apply to any sample. `!` marks failures in that cell.

| perturbation | vs | a0-baseline | ips-full | a0-baseline@ips-full | ips-eu | adi-polst | a0-baseline@adi-polst | bp-smbp | a0-baseline@bp-smbp | cgm-agp | a0-baseline@cgm-agp | cied-implant | a0-baseline@cied-implant | dental-chart | a0-baseline@dental-chart | ecg-strip | a0-baseline@ecg-strip | eye-exam | a0-baseline@eye-exam | genetic-pedigree | a0-baseline@genetic-pedigree | growth-chart | a0-baseline@growth-chart | insurance-card | a0-baseline@insurance-card | oncology-mcode | a0-baseline@oncology-mcode | pgx-cpic | a0-baseline@pgx-cpic | cycle-log | a0-baseline@cycle-log |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| coding-local-first | control | -0.4% | +0.9% | -0.1% | +0.0% | -0.1% | -0.1% | +0.2% | +0.0% | +0.0% | -0.0% | +0.1% | +0.2% | -0.1% | -0.2% | -0.0% | +0.0% | -0.1% | -0.1% | +0.1% | +0.0% | +0.1% | -0.3% | +0.0% | +0.1% | +0.4% | +0.2% | +1.3% | +0.8% | +0.5% | -0.0% |
| coding-local-last | sample (+content) | +16.4% | +53.5% | +18.3% | +50.8% | +22.2% | +12.5% | +26.0% | +10.6% | +2.7% | +2.0% | +49.2% | +14.2% | +339.6% | +22.7% | +2.4% | +1.7% | +31.2% | +14.9% | +32.1% | +18.1% | +29.7% | +13.0% | +34.8% | +18.7% | +49.1% | +14.3% | +429.4% | +10.7% | +19.3% | +8.2% |
| coding-duplicate | sample | +6.2% | +13.6% | +6.1% | +15.5% | +6.0% | +4.8% | +9.4% | +3.8% | +0.6% | +0.3% | +17.2% | +5.9% | +253.6% | +9.0% | +0.5% | +0.4% | +10.2% | +5.8% | +10.5% | +5.7% | +11.6% | +3.4% | +11.0% | +6.7% | +23.6% | +5.4% | +362.9% | +4.9% | +6.2% | +2.7% |
| coding-reversed | sample | +0.0% | +7.1% | -0.0% |  | +0.0% | -0.0% | +3.4% | +0.0% |  |  | -0.6% | -0.2% | +162.1% | +0.1% |  |  | -2.9% | -2.4% |  |  | +3.9% | +1.9% | +0.2% | -0.4% | +0.0% | -0.0% |  |  |  |  |
| display-uppercase | sample | +12.9% | +183.0% | +30.5% | +196.9% | +46.5% | +14.2% | +37.5% | +9.2% | +3.5% | +1.8% | +67.2% | +15.2% | +316.0% | +15.9% | +1.5% | +0.9% | +49.8% | +14.0% | +40.2% | +17.4% | +42.1% | +13.9% | +60.7% | +20.9% | +83.4% | +15.6% | +459.2% | +7.8% | +29.5% | +5.6% |
| display-lowercase | sample | +2.8% | +45.4% | +5.6% | +53.9% | +2.6% | +1.1% | +7.6% | +1.5% | +0.5% | +0.0% | +16.3% | +1.1% | +234.4% | +0.7% | +0.7% | +0.2% | +5.2% | +0.9% | +5.7% | +1.2% | +9.0% | +0.2% | +13.8% | +3.8% | +21.3% | +2.3% | +354.2% | +2.5% | +3.7% | -0.5% |
| display-synonym | sample (+content) | +2.0% | +43.9% | +1.7% | +46.9% | +5.9% | +1.9% | +9.4% | +1.1% | +0.6% | +0.2% | +24.9% | +6.2% | +273.8% | +7.8% | +0.8% | +0.3% | +9.0% | +2.2% | +9.0% | +3.9% | +11.9% | +2.6% | +12.6% | +5.8% | +23.8% | +2.7% | +377.1% | +4.3% | +5.4% | -0.2% |
| display-absent | sample | -22.1% | +35.7% | -18.1% | +39.7% | +0.6% | -14.6% | +2.8% | -11.8% | +0.4% | -1.0% | +13.5% | -21.1% | +49.0% | -17.0% | +0.5% | -1.5% | +0.7% | -15.4% | +0.1% | -9.3% | +8.0% | -9.1% | +2.7% | -7.7% | +3.0% | -23.0% | +348.3% | -4.1% | +2.6% | -11.0% |
| display-added | sample (+content) | +3.4% |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |
| cc-text-from-display | sample | +1.3% | +4.6% | +1.0% | +4.1% | +2.0% | +0.2% | +4.5% | +0.1% | +0.4% | +0.1% | +0.7% | +0.3% | +68.9% | +0.2% | +0.1% | -0.0% | +3.4% | +0.2% | +4.1% | +0.3% | +7.3% | +0.2% | +0.7% | +0.3% | +15.4% | +0.2% | +328.9% | +0.2% | +3.6% | +0.2% |
| cc-text-absent | sample |  | +24.1% | -7.4% |  | -9.3% | -6.2% | -4.2% | -5.1% |  |  | -23.1% | -13.9% | +8.1% | -15.1% | -1.5% | -1.8% | -2.6% | -2.2% | -3.8% | -2.1% | +0.5% | -0.4% | -4.1% | -3.2% | -19.1% | -9.4% | +17.8% | -24.1% | -2.4% | -1.9% |
| coding-version | sample (+content) | +9.3% | +9.2% | +3.9% | +6.0% | +6.4% | +3.4% | +9.6% | +3.6% | +0.6% | +0.4% | +5.7% | +2.1% | +20.5% | +4.6% | +1.4% | +1.2% | +8.6% | +4.4% | +8.4% | +4.3% | +5.0% | +2.3% |  |  | +22.2% | +4.2% | +208.1% | +1.5% | +3.7% | +2.0% |
| coding-userSelected | sample (+content) | +6.1% | +93.3% | +13.7% | +100.7% | +31.1% | +10.3% | +14.5% | +5.2% | +0.5% | +0.7% | +85.0% | +3.6% | +42.2% | +7.5% | +1.2% | +0.6% | +25.9% | +7.6% | +10.0% | +18.7% | +9.9% | +9.4% | +28.3% | +18.2% | +50.5% | +8.2% | +404.4% | +4.3% | +84.4%! | +1.9% |
| coding-system-oid | sample | +5.1% | +93.3% | +4.5% | +97.1% | +37.6% | +1.3% | +29.1% | +1.9% | +3.1% | +1.0% | +13.8% | +0.7% | +210.2% | +5.2% | +2.0% | +0.9% | +38.9% | +1.0% | +25.6% | +2.8% | +34.3% | +4.0% | +1.4% | +0.9% | +66.0% | +1.2% | +278.9% | -1.4% | +20.5% | +1.8% |
| reverse-identifier | sample |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |
| reverse-name | sample |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |
| reverse-telecom | sample |  |  |  |  | +0.0% | +0.0% |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  | -0.1% | -0.0% |  |  |  |  |  |  |
| reverse-address | sample |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |
| reverse-component | sample |  | -0.1% | +0.0% | +0.0% |  |  | +19.3% | +12.7% |  |  | +0.0% | -0.0% | +92.4% | -0.0% |  |  | +0.0% | +0.0% | +0.0% | +0.0% |  |  |  |  |  |  | +0.0% | +0.1% | +0.0% | +0.0% |
| reverse-extension | sample |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  | +0.7% | +0.5% |  |  |  |  | -0.0% | -0.0% |  |  |  |  |
| reverse-category | sample |  |  |  |  | +0.0% | +0.1% |  |  |  |  |  |  |  |  |  |  |  |  | +0.5% | +0.0% |  |  |  |  |  |  | +2.4% | -0.0% |  |  |
| reverse-performer | sample |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  | +1.0% | -0.0% |  |  |  |  |  |  |  |  |
| reverse-note | sample |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  | +0.0% | +0.0% |  |  |  |  | +0.0% | -0.1% | +14.4% | -0.0% |  |  |
| reverse-section | sample | +0.2% | +1.2% | +0.4% | +1.5% | -0.1% | -0.0% |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |
| reverse-entry | sample |  | +34.1% | +0.4% | +37.7% | +0.1% | +0.1% |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |
| extra-identifier-first | control |  | -0.0% | +0.0% | +0.1% | +0.1% | -0.0% |  |  | -0.1% | +0.0% | -0.1% | -0.0% |  |  |  |  | +0.0% | +0.0% |  |  |  |  | +0.1% | +0.0% | +0.0% | +0.1% |  |  |  |  |
| extra-telecom-first | control |  |  |  |  | -0.0% | -0.1% |  |  |  |  | +0.0% | +0.0% |  |  |  |  | +0.0% | +0.1% |  |  |  |  | -0.4% | -0.3% | -0.0% | +0.0% |  |  |  |  |
| extra-name-first | control | -0.1% | +0.0% | +0.0% | +0.0% | +0.1% | -0.0% | +0.0% | +0.0% | -0.0% | +0.0% | +0.0% | -0.1% | +0.0% | -0.0% | +0.0% | -0.0% | -0.1% | +0.0% | -0.1% | +0.0% | +0.0% | -0.1% | -0.0% | +0.0% | +0.0% | +0.0% | -0.1% | +0.0% | -0.0% | +0.0% |
| extra-address-first | control |  | +0.0% | +0.0% |  | -0.0% | -0.0% |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |
| extra-category-first | control | +0.0% | +1.5% | +0.0% | +2.3% | +0.1% | -0.0% | +0.0% | +0.1% | +0.0% | -0.0% | +0.0% | +0.0% | +0.1% | +0.0% | -0.0% | +0.0% | -0.1% | -0.0% | +0.0% | +0.0% | +0.0% | -0.0% |  |  | +0.0% | +0.0% | +0.1% | +0.0% | +0.0% | -0.0% |
| extra-performer-first | control | +0.0% | +0.0% | -0.0% | +0.0% | +0.0% | +0.0% | +0.0% | -0.0% |  |  | -0.0% | -0.0% | -0.1% | +0.0% |  |  | -0.1% | -0.0% | +0.0% | +0.0% | +0.1% | +0.0% |  |  |  |  | +0.0% | +0.0% |  |  |
| extra-note-first | control |  | +0.0% | +0.0% |  | +0.0% | +0.0% | -0.0% | +0.0% |  |  | -0.0% | +0.0% | +0.1% | +0.0% | +0.0% | -0.0% | +0.0% | +0.0% | -0.0% | -0.1% | +0.0% | +0.0% |  |  | +0.0% | -0.0% | -0.1% | -0.0% |  |  |
| extra-extension-first | control |  | -0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% |  |  |  |  |  |  |  |  | -0.1% | -0.0% | -0.9% | -0.6% |  |  | +0.0% | +0.0% | -0.1% | -0.0% |  |  |  |  |
| entries-reversed | sample | +0.4% | +0.2% | -0.2% | -0.2% | +0.2% | -0.2% | +1.5% | +0.0% | +0.0% | +0.1% | +0.4% | +0.5% | +5.3% | -0.3% | +12.1% | +0.0% | +0.2% | -0.4% | +1.6% | +0.1% | +5.3% | +1.0% | +0.2% | +0.2% | +0.4% | -0.4% | +6.1% | -0.0% | +44.9% | +7.9% |
| entries-shuffled | sample (+content) | +0.7% | +6.3% | +2.1% | +9.3% | +0.2% | -0.1% | +15.5% | +14.6% | +410.6% | +388.3% | +0.5% | +0.3% | +14.7% | +0.2% | +2.8% | +0.1% | +3.3% | +1.8% | +2.0% | +0.2% | +24.7% | +11.4% | -0.1% | +0.2% | +1.0% | +0.2% | +15.4% | +0.5% | +148.8% | +69.5% |
| patient-last | sample | +0.6% | -0.1% | -0.1% | -0.4% | -0.1% | -0.2% | +0.7% | +0.1% | +0.1% | +0.1% | +0.0% | +0.0% | +0.0% | +0.0% | -0.0% | +0.0% | -0.0% | +0.0% | +0.5% | +0.0% | +4.3% | +1.0% | +0.2% | +0.2% | -0.0% | -0.3% | +0.9% | +0.0% | +25.1% | +7.9% |
| patient-first | sample | +0.2% | +0.0% | +0.1% | +0.1% | -0.5% | -0.1% |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |
| refs-urn-uuid | sample (+content) | -1.6% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% |
| refs-absolute | sample | -1.6% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% |
| refs-relative | sample | -1.6% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% |
| refs-display | sample (+content) | +4.3% | +22.3% | +4.1% | +23.5% | +8.4% | +4.0% | +2.7% | +1.3% | +0.8% | +0.6% | +4.3% | +1.3% | +15.2% | +1.1% | +0.5% | +0.4% | +7.5% | +3.2% | +3.0% | +1.4% | +8.7% | +3.3% | +3.2% | +1.5% | +6.9% | +1.9% | +65.3% | +1.9% | +1.7% | +1.0% |
| refs-contained | sample | +2.3% | +6.1%! | +0.0%! | ! |  |  |  |  |  |  | +6.4%! | +2.4%! |  |  | +0.6% | +0.1% |  |  | +1.4% | +0.3% |  |  | +2.3% | +0.1% | +2.1% | +0.3% |  |  |  |  |
| ids-uuid | sample (+content) | +1.6% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% |
| ids-numeric | sample (+content) | +0.1% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% |
| ids-absent | sample | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% |
| meta-lastUpdated | sample (+content) | +32.1% | +55.1% | +20.7% | +67.0% | +18.3% | +10.8% | +86.1% | +47.2% | +1110.5% | +1049.5% | +17.4% | +6.9% | +164.0% | +30.2% | +2.1% | +1.7% | +60.3% | +33.7% | +26.3% | +17.3% | +125.9% | +69.2% | +8.1% | +3.9% | +26.0% | +11.6% | +93.0% | +11.6% | +635.8% | +401.8% |
| meta-versionId | sample (+content) | +7.3% | +10.4% | +3.5% | +11.2% | +4.4% | +2.0% | +11.1% | +5.1% | +74.6% | +70.6% | +4.2% | +1.3% | +30.4% | +3.8% | +0.6% | +0.3% | +11.9% | +5.9% | +5.0% | +3.0% | +23.4% | +11.3% | +2.2% | +0.8% | +5.5% | +1.7% | +19.6% | +2.0% | +52.7% | +30.3% |
| meta-source | sample (+content) | +54.3% | +98.7% | +37.0% | +116.9% | +32.0% | +19.0% | +149.7% | +81.5% | +1856.9% | +1753.3% | +31.2% | +13.2% | +261.8% | +53.6% | +3.7% | +2.9% | +105.1% | +58.9% | +47.9% | +31.2% | +211.1% | +117.4% | +15.9% | +8.5% | +47.3% | +21.8% | +161.5% | +21.1% | +1063.0% | +642.3% |
| meta-profile-versioned | sample (+content) |  | +17.2% | +1.0% | +13.0% | +14.6% | +1.6% | +8.7% | +1.2% | +3.1% | +0.7% | +16.3% | +1.4% | +15.6% | +1.0% | +1.9% | +0.4% | +18.8% | +1.5% | +11.2% | +1.7% | +26.7% | +2.5% | +13.8% | +1.4% | +28.2% | +1.5% | +19.3% | +0.6% |  |  |
| meta-profile-absent | sample |  | +1.8% | -6.2% | +0.9% | +2.7% | -7.2% | +1.3% | -4.4% | -0.0% | -4.4% | +1.1% | -6.2% | +15.6% | -3.9% | -0.1% | -2.9% | +2.6% | -10.0% | +2.1% | -6.2% | +7.2% | -14.2% | +2.3% | -6.3% | +2.4% | -13.0% | +6.3% | -2.8% |  |  |
| meta-profile-us-core | sample (+content) | +10.9% |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  | +8.5% | +3.1% |
| meta-empty | sample | +0.0% |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  | +0.0% | +0.0% |
| date-to-datetime | sample (+content) | +7.3% | +5.3% | +2.1% | +6.0% | +1.9% | +1.1% |  |  |  |  | +1.3% | +0.5% | +2.8% | +1.2% |  |  | +2.5% | +1.5% | +1.8% | +1.2% | +18.7% | +8.9% | +1.6% | +1.3% | +4.7% | +2.2% | +2.3% | +0.6% | +3.1% | +8.5% |
| datetime-to-date | sample | -0.6% | +0.2% | -0.1% | -0.1% | +0.1% | -0.2% | -1.0% | -4.1% | -9.1% | +47.3% |  |  |  |  | -0.1% | -0.1% | -9.5% | -5.4% |  |  |  |  |  |  |  |  |  |  | -34.4% | -23.5% |
| tz-z-to-plus00 | sample | +1.5% | +0.7% | +0.3% | +0.3% | +1.2% | +0.9% |  |  |  |  |  |  |  |  | +0.3% | +0.2% |  |  |  |  |  |  | +0.9% | +0.8% |  |  |  |  |  |  |
| tz-to-utc | sample |  | -0.7% | -0.2% | -0.4% | -1.1% | -0.6% | +0.5% | -0.4% | -0.2% | -0.2% |  |  |  |  |  |  | -2.6% | -1.5% |  |  |  |  |  |  |  |  |  |  | +6.4% | -0.6% |
| tz-to-local-0500 | sample | +1.8% | +0.7% | +0.3% | +0.0% | +1.3% | +0.9% | +0.2% | +0.1% |  |  |  |  |  |  | +0.3% | +0.3% | -2.2% | -1.3% |  |  |  |  | +1.0% | +0.8% |  |  |  |  | +4.2% | -0.8% |
| tz-mixed | sample | +2.3% | +1.0% | +0.2% | -0.1% | +1.5% | +0.8% | +22.1% | +6.4% | +146.1% | +138.2% |  |  |  |  | +0.4% | +0.3% | +0.7% | +0.3% |  |  |  |  | +2.1% | +0.7% |  |  |  |  | +21.4% | +6.2% |
| seconds-added | sample |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |
| fraction-zero | sample | +1.4% | +0.6% | +0.2% | +0.4% | +1.3% | +0.9% | +5.7% | +21.4% | +190.3% | +425.9% |  |  |  |  | +0.2% | +0.2% | +5.3% | +3.7% |  |  |  |  | +0.7% | +0.7% |  |  |  |  | +6.5% | +26.8% |
| fraction-ms | sample (+content) | +4.3% | +1.9% | +0.5% | +0.9% | +3.9% | +2.3% | +64.1% | +55.6% | +499.6% | +765.5% |  |  |  |  | +0.5% | +0.4% | +26.6% | +15.6% |  |  |  |  | +3.9% | +1.6% |  |  |  |  | +69.2% | +68.6% |
| decimal-trailing-zero | sample (+content) |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |
| decimal-extra-digit | sample (+content) | +3.3% | +1.2% | +0.4% | +1.5% |  |  | +15.0% | +8.4% | +76.6% | +72.4% | +1.1% | +0.5% | +129.1% | +7.4% | +0.2% | +0.0% | +7.1% | +2.5% | +2.0% | +1.2% | +8.0% | +4.4% | +0.8% | +0.5% | +0.0% | +0.0% |  |  | +19.2% | +11.8% |
| decimal-exponent | sample |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |
| keys-reversed | sample |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |
| pretty-printed | sample |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |
| narrative-generated | sample (+content) | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% |
| narrative-additional | sample (+content) | +32.7% | +53.8% | +15.5% | +51.1% | +15.6% | +9.3% | +21.0% | +11.0% | +6.8% | +5.7% | +27.7% | +11.1% | +36.1% | +7.0% | +4.2% | +3.6% | +33.4% | +17.8% | +32.2% | +20.9% | +42.7% | +21.7% | +19.2% | +10.1% | +37.7% | +17.5% | +90.6% | +8.1% | +18.8% | +9.8% |
| ext-unknown | sample (+content) | +10.3% | +7.1% | +2.6% | +5.4% | +6.5% | +3.6% | +7.1% | +3.8% | +2.2% | +2.0% | +6.3% | +2.6% | +9.2% | +2.3% | +1.6% | +1.4% | +9.1% | +5.0% | +8.4% | +5.0% | +12.3% | +6.6% | +5.8% | +3.1% | +6.7% | +3.7% | +10.8% | +1.5% | +8.2% | +3.0% |
| ext-unknown-first | control | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | -0.9% | -0.6% | +0.0% | +0.0% | +0.1% | +0.0% | -0.1% | -0.0% | +0.0% | +0.0% | +0.0% | +0.0% |
| modifier-extension | control | +0.0% | +0.0% | +0.0% | +0.1% | -0.0% | +0.0% | -1.4% | -0.8% | +0.0% | +0.0% | +0.0% | +0.0% | +0.1% | -0.0% | -0.0% | +0.0% | -0.3% | -0.3% | -2.4% | -1.2% | +0.1% | +0.0% | -0.0% | -0.1% | +0.0% | -0.6% | +0.2% | -0.0% | +0.0% | -0.0% |
| primitive-extension | control | +6.9% | +6.7% | +3.7% | +8.2% | +3.7% | +2.7% | +10.4% | +6.9% | +85.7% | +81.7% | +3.9% | +2.2% | +3.3% | +6.8% | +0.7% | +0.7% | +8.9% | +6.7% | +3.5% | +3.1% | +16.9% | +12.8% | +2.5% | +1.6% | +5.9% | +2.7% | +14.7% | +3.1% | +49.1% | +34.4% |
| element-ids | sample (+content) | +20.2% | +148.9% | +33.9% | +169.0% | +54.7% | +18.8% | +345.1% | +184.8% | +910.7% | +860.4% | +119.3% | +14.4% | +746.3% | +164.7% | +2.2% | +1.4% | +110.6% | +54.6% | +30.1% | +34.4% | +118.7% | +75.0% | +76.8% | +34.5% | +75.2% | +20.3% | +616.0% | +37.7% | +131.3%! | +264.7% |
| unicode-names | sample (+content) | +0.5% | +0.3% | +0.1% | +0.3% | +0.6% | +0.4% | +0.3% | +0.2% | +0.2% | +0.2% | +0.5% | +0.2% | +0.6% | +0.1% | +0.1% | +0.1% | +0.4% | +0.3% | +0.4% | +0.2% | +0.8% | +0.4% | +0.4% | +0.3% | +0.5% | +0.2% | +0.9% | +0.1% | +0.2% | +0.1% |
| note-escapes | control |  | +0.5% | +0.1% |  | +0.4% | +0.1% | +0.3% | +0.2% |  |  | +0.6% | +0.2% | +0.8% | +0.2% | +0.1% | +0.1% | +0.6% | +0.3% | +0.5% | +0.3% | +0.7% | +0.6% |  |  | +0.6% | +0.3% | -0.1% | -0.2% |  |  |
| bundle-type-swap | sample | +0.0% | +0.2% | +0.0% | +0.1% | +0.2% | +0.0% | +0.4% | +0.0% | +0.2% | -0.0% | +0.3% | +0.0% | +0.5% | +0.0% | +0.1% | +0.0% | +0.4% | +0.1% | +0.4% | -0.0% | +0.6% | +0.0% | +0.2% | -0.0% | +0.3% | -0.0% | +0.6% | -0.0% | +0.2% | -0.0% |
| bundle-searchset | sample (+content) | +13.9% | +10.5% | +4.0% | +7.1% | +9.2% | +5.6% | +13.2% | +7.3% | +54.5% | +51.3% | +10.4% | +4.3% | +16.8% | +4.6% | +3.2% | +2.6% | +13.3% | +7.3% | +10.4% | +6.6% | +27.3% | +13.4% | +9.5% | +5.0% | +10.5% | +4.8% | +24.2% | +3.1% | +60.7% | +27.7% |
| bundle-identifier-added | sample (+content) | +5.0% |  |  |  |  |  | +2.9% | +1.5% | +1.5% | +1.4% | +3.1% | +1.4% | +5.0% | +1.0% | +1.0% | +0.9% | +3.4% | +1.9% | +3.2% | +2.0% | +5.9% | +3.3% | +3.2% | +1.9% | +3.0% | +1.2% | +6.2% | +0.7% | +1.8% | +1.1% |
| bundle-identifier-removed | sample |  | -2.9% | -1.0% | -1.9% | -3.0% | -1.9% |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |
| bundle-timestamp-added | sample (+content) |  |  |  |  |  |  | +1.8% | +1.0% | +0.9% | +0.8% | +2.6% | +1.0% | +4.7% | +0.9% | +0.9% | +0.7% | +2.7% | +1.4% | +2.5% | +1.6% | +4.6% | +2.7% | +2.7% | +1.5% | +2.5% | +1.1% | +5.1% | +0.6% | +1.5% | +0.8% |
| bundle-timestamp-ms | sample (+content) | +2.7% | +1.8% | +0.5% | +0.4% | +2.3% | +1.0% |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  | +0.4% | +0.2% |
| bundle-signature | sample (+content) | +15.2% | +8.2% | +3.2% | +4.7% | +9.2% | +5.9% | +8.4% | +4.7% | +4.3% | +4.0% | +10.0% | +4.2% | +15.6% | +3.9% | +3.3% | +2.8% | +10.7% | +5.9% | +9.4% | +6.3% | +18.0% | +10.3% | +10.7% | +5.7% | +9.7% | +4.4% | +19.0% | +2.6% | +5.6% | +3.3% |
| bundle-meta-lastUpdated | sample (+content) | +2.7% | +1.6% | +0.6% | +0.7% | +1.8% | +1.2% | +1.7% | +0.9% | +0.9% | +0.8% | +2.1% | +0.7% | +3.2% | +0.6% | +0.6% | +0.5% | +2.2% | +1.1% | +2.0% | +1.1% | +3.6% | +1.9% | +2.0% | +0.9% | +1.9% | +0.7% | +3.9% | +0.4% | +1.1% | +0.6% |

## Robust: no cost anywhere

Perturbations that applied somewhere, never failed, and stayed within ±0.5% (and ±8 B per sample on average) in every pack and mode.

- reverse-telecom
- extra-identifier-first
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
