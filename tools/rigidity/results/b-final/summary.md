# Codec rigidity: b-final

Codec commit a06b6c0; seed 20261211; 21868 round trips.

Δ is the card-size change of the perturbed record against its control (same added information in the expected form) where the perturbation has one, otherwise against the unperturbed sample. Card bytes are the packed SHC2 card. `n` counts samples where the perturbation applied and both sides encoded.

## Correctness failures (0)

None: every variant encoded, decoded, and matched its input exactly (member order aside).

## Unperturbed samples

| pack | samples | verbatim B | compact B | compact vs verbatim |
|---|---:|---:|---:|---:|
| a0-baseline | 5 | 2,695 | 1,940 | -28.0% |
| ips-full | 6 | 4,763 | 4,371 | -8.2% |
| a0-baseline@ips-full | 6 | 11,842 | 11,650 | -1.6% |
| ips-eu | 1 | 1,457 | 1,327 | -8.9% |
| adi-polst | 5 | 3,321 | 3,184 | -4.1% |
| a0-baseline@adi-polst | 5 | 5,321 | 5,180 | -2.6% |
| bp-smbp | 4 | 2,766 | 2,708 | -2.1% |
| a0-baseline@bp-smbp | 4 | 4,940 | 4,875 | -1.3% |
| cgm-agp | 5 | 6,359 | 6,322 | -0.6% |
| a0-baseline@cgm-agp | 5 | 6,699 | 6,699 | +0.0% |
| cied-implant | 4 | 2,373 | 2,372 | -0.0% |
| a0-baseline@cied-implant | 4 | 5,560 | 5,566 | +0.1% |
| dental-chart | 4 | 2,488 | 1,536 | -38.3% |
| a0-baseline@dental-chart | 4 | 7,838 | 7,696 | -1.8% |
| ecg-strip | 9 | 16,116 | 16,120 | +0.0% |
| a0-baseline@ecg-strip | 9 | 18,981 | 19,019 | +0.2% |
| eye-exam | 6 | 3,256 | 3,253 | -0.1% |
| a0-baseline@eye-exam | 6 | 6,148 | 5,940 | -3.4% |
| genetic-pedigree | 4 | 2,608 | 2,548 | -2.3% |
| a0-baseline@genetic-pedigree | 4 | 3,860 | 3,806 | -1.4% |
| growth-chart | 4 | 1,401 | 1,286 | -8.2% |
| a0-baseline@growth-chart | 4 | 2,396 | 2,298 | -4.1% |
| insurance-card | 5 | 2,730 | 2,729 | -0.0% |
| a0-baseline@insurance-card | 5 | 4,952 | 4,994 | +0.8% |
| oncology-mcode | 5 | 3,061 | 3,064 | +0.1% |
| a0-baseline@oncology-mcode | 5 | 6,447 | 6,510 | +1.0% |
| pgx-cpic | 5 | 1,510 | 1,499 | -0.7% |
| a0-baseline@pgx-cpic | 5 | 12,098 | 12,138 | +0.3% |
| cycle-log | 20 | 20,667 | 20,724 | +0.3% |
| a0-baseline@cycle-log | 20 | 35,317 | 35,664 | +1.0% |

## Biggest costs against the control, prepare verbatim

Same information, unexpected form or position: the whole Δ is rigidity.

| perturbation | pack | Δ bytes | Δ % | n | worst sample |
|---|---|---:|---:|---:|---|
| primitive-extension | cgm-agp | +5,634 | +86.1% | 5 | libre-14d +1,897 (+94.8%) |
| primitive-extension | a0-baseline@cgm-agp | +5,657 | +82.2% | 5 | libre-14d +1,901 (+91.9%) |
| primitive-extension | cycle-log | +11,598 | +51.1% | 20 | power-tracker +1,384 (+76.5%) |
| primitive-extension | a0-baseline@cycle-log | +12,618 | +34.3% | 20 | power-tracker +1,555 (+49.5%) |
| primitive-extension | growth-chart | +293 | +18.2% | 4 | full-childhood-0-to-18y +117 (+24.7%) |
| primitive-extension | pgx-cpic | +273 | +15.6% | 5 | high-risk-hybrid-shl +83 (+14.7%) |
| primitive-extension | a0-baseline@growth-chart | +325 | +12.5% | 4 | full-childhood-0-to-18y +133 (+16.9%) |
| primitive-extension | bp-smbp | +311 | +10.4% | 4 | stage2-90d +152 (+14.2%) |
| primitive-extension | ips-eu | +148 | +9.7% | 1 | mikko-virtanen-eu-ips +148 (+9.7%) |
| primitive-extension | eye-exam | +339 | +9.4% | 6 | poag-glaucoma-3yr +132 (+11.0%) |
| primitive-extension | ips-full | +392 | +7.7% | 6 | mikko-virtanen-eu-ips +150 (+9.8%) |
| primitive-extension | a0-baseline@bp-smbp | +356 | +6.9% | 4 | stage2-90d +171 (+9.8%) |
| primitive-extension | a0-baseline@dental-chart | +540 | +6.7% | 4 | restorative-implants +143 (+6.3%) |
| primitive-extension | a0-baseline@eye-exam | +421 | +6.5% | 6 | poag-glaucoma-3yr +166 (+8.2%) |
| primitive-extension | a0-baseline | +188 | +6.4% | 5 | childhood-immunizations-2020 +95 (+8.6%) |
| primitive-extension | oncology-mcode | +197 | +6.0% | 5 | mcode-jenny-m-hybrid-shl +51 (+5.6%) |
| primitive-extension | dental-chart | +141 | +5.2% | 4 | healthy-adult +55 (+10.0%) |
| primitive-extension | cied-implant | +101 | +3.9% | 4 | crt-d-heart-failure +32 (+3.7%) |
| primitive-extension | a0-baseline@ips-full | +453 | +3.7% | 6 | mikko-virtanen-eu-ips +174 (+4.8%) |
| primitive-extension | adi-polst | +128 | +3.6% | 5 | dnr-comfort-polst +37 (+3.4%) |
| primitive-extension | genetic-pedigree | +102 | +3.5% | 4 | brca1-hboc-3gen +36 (+4.2%) |
| primitive-extension | a0-baseline@pgx-cpic | +389 | +3.1% | 5 | high-risk-hybrid-shl +127 (+2.8%) |
| primitive-extension | a0-baseline@genetic-pedigree | +116 | +2.8% | 4 | brca1-hboc-3gen +41 (+3.2%) |
| primitive-extension | a0-baseline@oncology-mcode | +187 | +2.8% | 5 | nsclc-egfr-targeted +48 (+2.8%) |
| primitive-extension | a0-baseline@adi-polst | +151 | +2.7% | 5 | dnr-comfort-polst +44 (+2.5%) |
| primitive-extension | insurance-card | +76 | +2.6% | 5 | c4dic-hybrid-shl +16 (+1.7%) |
| primitive-extension | a0-baseline@cied-implant | +127 | +2.2% | 4 | crt-d-heart-failure +41 (+2.1%) |
| extra-category-first | ips-eu | +34 | +2.2% | 1 | mikko-virtanen-eu-ips +34 (+2.2%) |
| primitive-extension | a0-baseline@insurance-card | +83 | +1.6% | 5 | c4dic-hybrid-shl +18 (+1.2%) |
| extra-category-first | ips-full | +73 | +1.4% | 6 | mikko-virtanen-eu-ips +34 (+2.1%) |
| coding-local-first | pgx-cpic | +105 | +1.3% | 5 | high-risk-hybrid-shl +44 (+1.4%) |
| coding-local-first | a0-baseline@pgx-cpic | +108 | +0.8% | 5 | high-risk-hybrid-shl +44 (+0.9%) |
| note-escapes | growth-chart | +7 | +0.8% | 2 | preterm-catchup-0-to-3y +5 (+1.1%) |
| coding-local-first | ips-full | +56 | +0.8% | 6 | epatient-dave +50 (+4.6%) |
| primitive-extension | ecg-strip | +122 | +0.7% | 9 | wearable-6lead-limb +24 (+1.8%) |
| primitive-extension | a0-baseline@ecg-strip | +133 | +0.7% | 9 | wearable-6lead-limb +26 (+0.7%) |
| note-escapes | oncology-mcode | +20 | +0.7% | 4 | breast-cancer-survivorship +6 (+0.9%) |
| note-escapes | eye-exam | +17 | +0.6% | 4 | normal-tension-glaucoma +5 (+0.6%) |
| note-escapes | dental-chart | +14 | +0.5% | 4 | restorative-implants +4 (+0.6%) |
| note-escapes | cied-implant | +11 | +0.5% | 3 | crt-d-heart-failure +4 (+0.5%) |

## Biggest costs with no added information, prepare verbatim

The perturbation adds no information (or removes some), so any growth is rigidity.

| perturbation | pack | Δ bytes | Δ % | n | worst sample |
|---|---|---:|---:|---:|---|
| display-uppercase | pgx-cpic | +7,104 | +470.5% | 5 | high-risk-hybrid-shl +2,802 (+542.0%) |
| refs-relative | cgm-agp | +25,525 | +401.4% | 5 | libre-14d +8,675 (+441.7%) |
| refs-absolute | cgm-agp | +25,494 | +400.9% | 5 | libre-14d +8,668 (+441.3%) |
| refs-relative | a0-baseline@cgm-agp | +25,502 | +380.7% | 5 | libre-14d +8,664 (+426.4%) |
| refs-absolute | a0-baseline@cgm-agp | +25,493 | +380.5% | 5 | libre-14d +8,664 (+426.4%) |
| coding-duplicate | pgx-cpic | +5,595 | +370.5% | 5 | high-risk-hybrid-shl +2,313 (+447.4%) |
| display-lowercase | pgx-cpic | +5,461 | +361.7% | 5 | high-risk-hybrid-shl +2,267 (+438.5%) |
| display-absent | pgx-cpic | +5,370 | +355.6% | 5 | high-risk-hybrid-shl +2,242 (+433.7%) |
| cc-text-from-display | pgx-cpic | +5,075 | +336.1% | 5 | high-risk-hybrid-shl +2,153 (+416.4%) |
| coding-system-oid | pgx-cpic | +4,305 | +285.1% | 5 | high-risk-hybrid-shl +1,687 (+326.3%) |
| refs-relative | cycle-log | +57,645 | +278.9% | 20 | power-tracker +7,698 (+444.5%) |
| refs-absolute | cycle-log | +57,429 | +277.9% | 20 | power-tracker +7,667 (+442.7%) |
| decimal-exponent | cgm-agp | +14,195 | +223.2% | 5 | t1d-variable-14d +5,738 (+378.5%) |
| decimal-exponent | a0-baseline@cgm-agp | +14,175 | +211.6% | 5 | t1d-variable-14d +5,736 (+362.1%) |
| display-uppercase | dental-chart | +5,085 | +204.4% | 4 | stage3-periodontitis +1,687 (+238.6%) |
| display-uppercase | ips-eu | +2,751 | +188.8% | 1 | mikko-virtanen-eu-ips +2,751 (+188.8%) |
| display-uppercase | ips-full | +8,315 | +174.6% | 6 | mikko-virtanen-eu-ips +2,747 (+187.9%) |
| refs-relative | a0-baseline@cycle-log | +52,515 | +148.7% | 20 | power-tracker +7,633 (+250.4%) |
| refs-absolute | a0-baseline@cycle-log | +52,335 | +148.2% | 20 | power-tracker +7,602 (+249.4%) |
| coding-duplicate | dental-chart | +3,137 | +126.1% | 4 | stage3-periodontitis +1,011 (+143.0%) |
| coding-system-oid | dental-chart | +3,013 | +121.1% | 4 | stage3-periodontitis +1,002 (+141.7%) |
| display-lowercase | dental-chart | +2,794 | +112.3% | 4 | stage3-periodontitis +917 (+129.7%) |
| coding-system-oid | ips-eu | +1,345 | +92.3% | 1 | mikko-virtanen-eu-ips +1,345 (+92.3%) |
| coding-system-oid | ips-full | +4,207 | +88.3% | 6 | mikko-virtanen-eu-ips +1,348 (+92.2%) |
| display-uppercase | oncology-mcode | +2,575 | +84.1% | 5 | mcode-jenny-m-hybrid-shl +661 (+76.5%) |
| refs-relative | ips-eu | +1,104 | +75.8% | 1 | mikko-virtanen-eu-ips +1,104 (+75.8%) |
| display-uppercase | cied-implant | +1,690 | +71.2% | 4 | crt-d-heart-failure +516 (+63.0%) |
| refs-relative | ips-full | +3,222 | +67.6% | 6 | mikko-virtanen-eu-ips +1,106 (+75.6%) |
| display-uppercase | insurance-card | +1,834 | +67.2% | 5 | c4dic-hybrid-shl +527 (+58.4%) |
| refs-relative | pgx-cpic | +1,008 | +66.8% | 5 | high-risk-hybrid-shl +322 (+62.3%) |
| coding-system-oid | oncology-mcode | +2,042 | +66.7% | 5 | nsclc-egfr-targeted +508 (+67.4%) |
| coding-reversed | dental-chart | +1,659 | +66.7% | 4 | caries-recall +440 (+72.8%) |
| refs-absolute | pgx-cpic | +923 | +61.1% | 5 | high-risk-hybrid-shl +299 (+57.8%) |
| refs-relative | growth-chart | +777 | +55.5% | 4 | full-childhood-0-to-18y +353 (+83.6%) |
| display-uppercase | eye-exam | +1,772 | +54.4% | 6 | poag-glaucoma-3yr +478 (+42.9%) |
| refs-absolute | growth-chart | +758 | +54.1% | 4 | full-childhood-0-to-18y +348 (+82.5%) |
| entries-reversed | cycle-log | +10,890 | +52.7% | 20 | power-tracker +1,659 (+95.8%) |
| refs-relative | dental-chart | +1,302 | +52.3% | 4 | restorative-implants +437 (+65.2%) |
| display-lowercase | ips-eu | +762 | +52.3% | 1 | mikko-virtanen-eu-ips +762 (+52.3%) |
| refs-absolute | dental-chart | +1,288 | +51.8% | 4 | restorative-implants +435 (+64.9%) |

## Biggest costs that add information (no control), prepare verbatim

Δ includes the new content itself; read it as the price of that content, high only where it is far above the content's own size.

| perturbation | pack | Δ bytes | Δ % | n | worst sample |
|---|---|---:|---:|---:|---|
| ids-uuid | cgm-agp | +250,486 | +3939.1% | 5 | libre-14d +86,783 (+4418.7%) |
| ids-uuid | a0-baseline@cgm-agp | +250,187 | +3734.7% | 5 | libre-14d +86,722 (+4267.8%) |
| refs-urn-uuid | cgm-agp | +187,487 | +2948.4% | 5 | libre-14d +65,150 (+3317.2%) |
| refs-urn-uuid | a0-baseline@cgm-agp | +187,503 | +2799.0% | 5 | libre-14d +65,154 (+3206.4%) |
| ids-uuid | cycle-log | +483,179 | +2337.9% | 20 | power-tracker +61,161 (+3531.2%) |
| meta-source | cgm-agp | +117,988 | +1855.4% | 5 | libre-14d +40,482 (+2061.2%) |
| meta-source | a0-baseline@cgm-agp | +117,823 | +1758.8% | 5 | libre-14d +40,456 (+1990.9%) |
| refs-urn-uuid | cycle-log | +361,502 | +1749.2% | 20 | power-tracker +47,272 (+2729.3%) |
| ids-uuid | a0-baseline@cycle-log | +479,359 | +1357.3% | 20 | power-tracker +61,301 (+2011.2%) |
| meta-source | cycle-log | +233,564 | +1130.1% | 20 | power-tracker +29,180 (+1684.8%) |
| refs-urn-uuid | a0-baseline@cycle-log | +357,331 | +1011.8% | 20 | power-tracker +47,277 (+1551.1%) |
| element-ids | cgm-agp | +57,871 | +910.1% | 5 | libre-14d +19,845 (+1010.4%) |
| element-ids | a0-baseline@cgm-agp | +57,832 | +863.3% | 5 | libre-14d +19,829 (+975.8%) |
| meta-lastUpdated | cgm-agp | +52,502 | +825.6% | 5 | libre-14d +18,227 (+928.1%) |
| meta-lastUpdated | a0-baseline@cgm-agp | +52,495 | +783.6% | 5 | libre-14d +18,223 (+896.8%) |
| entries-shuffled | cgm-agp | +43,099 | +677.8% | 5 | t1d-variable-14d +15,208 (+1003.2%) |
| meta-source | a0-baseline@cycle-log | +229,275 | +649.2% | 20 | power-tracker +29,095 (+954.6%) |
| entries-shuffled | a0-baseline@cgm-agp | +43,123 | +643.7% | 5 | t1d-variable-14d +15,214 (+960.5%) |
| element-ids | pgx-cpic | +9,474 | +627.4% | 5 | high-risk-hybrid-shl +3,899 (+754.2%) |
| ids-numeric | cgm-agp | +34,198 | +537.8% | 5 | libre-14d +11,877 (+604.7%) |
| ids-numeric | a0-baseline@cgm-agp | +34,169 | +510.1% | 5 | libre-14d +11,873 (+584.3%) |
| meta-lastUpdated | cycle-log | +102,319 | +495.1% | 20 | power-tracker +13,110 (+756.9%) |
| element-ids | cycle-log | +96,746 | +468.1% | 20 | power-tracker +13,975 (+806.9%) |
| element-ids | dental-chart | +11,386 | +457.6% | 4 | stage3-periodontitis +3,253 (+460.1%) |
| coding-local-last | pgx-cpic | +6,616 | +438.1% | 5 | high-risk-hybrid-shl +2,613 (+505.4%) |

## Pack × perturbation, prepare verbatim (Δ %)

Blank: did not apply to any sample. `!` marks failures in that cell.

| perturbation | vs | a0-baseline | ips-full | a0-baseline@ips-full | ips-eu | adi-polst | a0-baseline@adi-polst | bp-smbp | a0-baseline@bp-smbp | cgm-agp | a0-baseline@cgm-agp | cied-implant | a0-baseline@cied-implant | dental-chart | a0-baseline@dental-chart | ecg-strip | a0-baseline@ecg-strip | eye-exam | a0-baseline@eye-exam | genetic-pedigree | a0-baseline@genetic-pedigree | growth-chart | a0-baseline@growth-chart | insurance-card | a0-baseline@insurance-card | oncology-mcode | a0-baseline@oncology-mcode | pgx-cpic | a0-baseline@pgx-cpic | cycle-log | a0-baseline@cycle-log |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| coding-local-first | control | -0.2% | +0.8% | -0.0% | +0.0% | -0.2% | -0.2% | +0.1% | +0.1% | +0.0% | -0.0% | +0.1% | +0.2% | -0.1% | -0.2% | -0.0% | -0.0% | -0.1% | -0.1% | +0.1% | +0.1% | +0.2% | -0.1% | -0.0% | +0.1% | +0.5% | +0.2% | +1.3% | +0.8% | -0.0% | -0.1% |
| coding-local-last | sample (+content) | +12.2% | +51.7% | +18.1% | +49.7% | +21.6% | +12.3% | +25.8% | +10.5% | +2.7% | +2.1% | +49.1% | +14.2% | +182.5% | +22.3% | +2.4% | +1.7% | +33.4% | +14.2% | +31.9% | +18.0% | +26.6% | +12.6% | +37.7% | +18.9% | +49.7% | +14.4% | +438.1% | +10.8% | +20.4% | +8.3% |
| coding-duplicate | sample | +4.8% | +14.2% | +6.1% | +16.6% | +5.9% | +4.8% | +9.1% | +3.9% | +0.6% | +0.4% | +17.1% | +5.9% | +126.1% | +8.9% | +0.6% | +0.4% | +11.6% | +5.6% | +10.6% | +5.6% | +9.7% | +3.3% | +13.3% | +6.8% | +24.0% | +5.4% | +370.5% | +4.9% | +6.7% | +2.8% |
| coding-reversed | sample | +0.2% | +6.7% | +0.0% |  | +0.0% | +0.0% | +0.8% | +0.0% |  |  | -0.7% | -0.2% | +66.7% | +0.0% |  |  | -1.9% | -2.7% |  |  | +3.8% | +2.3% | +0.8% | -0.3% | +0.0% | -0.1% |  |  |  |  |
| display-uppercase | sample | +9.5% | +174.6% | +30.1% | +188.8% | +45.2% | +13.9% | +38.9% | +9.1% | +3.5% | +1.9% | +71.2% | +15.2% | +204.4% | +15.6% | +1.8% | +0.9% | +54.4% | +13.6% | +40.0% | +17.3% | +45.1% | +13.6% | +67.2% | +21.3% | +84.1% | +15.7% | +470.5% | +7.9% | +31.3% | +5.6% |
| display-lowercase | sample | +1.7% | +43.9% | +5.6% | +52.3% | +2.7% | +1.0% | +7.5% | +1.4% | +0.5% | +0.1% | +15.6% | +1.1% | +112.3% | +0.7% | +0.5% | +0.2% | +6.6% | +0.8% | +5.8% | +1.1% | +7.4% | -0.2% | +16.2% | +3.8% | +21.7% | +2.4% | +361.7% | +1.9% | +4.0% | -0.5% |
| display-synonym | sample (+content) | +1.4% | +42.6% | +1.7% | +45.9% | +5.8% | +1.9% | +9.3% | +1.1% | +0.6% | +0.3% | +24.3% | +6.2% | +138.5% | +7.6% | +0.5% | +0.2% | +10.5% | +2.1% | +9.0% | +3.9% | +10.2% | +2.5% | +15.1% | +6.0% | +24.2% | +2.7% | +385.0% | +4.3% | +5.8% | -0.2% |
| display-absent | sample | -15.8% | +34.7% | -17.8% | +39.1% | +0.8% | -14.1% | +2.8% | -11.8% | +0.4% | -1.1% | +13.3% | -21.1% | +47.6% | -16.7% | +0.2% | -1.5% | +1.9% | -14.9% | +0.3% | -9.3% | +6.4% | -8.6% | +4.8% | -7.8% | +3.3% | -23.1% | +355.6% | -4.1% | +2.8% | -11.0% |
| display-added | sample (+content) | +2.6% |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |
| cc-text-from-display | sample | +1.0% | +5.5% | +1.0% | +5.5% | +2.2% | +0.2% | +4.4% | +0.1% | +0.5% | +0.1% | +0.6% | +0.2% | +26.8% | +0.2% | +0.1% | -0.0% | +4.7% | +0.1% | +4.3% | +0.2% | +5.7% | +0.2% | +2.8% | +0.4% | +15.7% | +0.2% | +336.1% | +0.2% | +3.8% | +0.2% |
| cc-text-absent | sample |  | +23.6% | -7.4% |  | -9.0% | -6.0% | -2.6% | -5.0% |  |  | -23.2% | -13.8% | +7.9% | -14.8% | -1.5% | -1.7% | -2.4% | -2.1% | -3.7% | -2.1% | +0.4% | -0.2% | -3.4% | -3.2% | -19.5% | -9.5% | +38.6% | -24.0% | -3.1% | -1.8% |
| coding-version | sample (+content) | +6.9% | +8.9% | +3.9% | +6.2% | +6.4% | +3.3% | +9.5% | +3.7% | +0.6% | +0.4% | +5.6% | +2.1% | +15.4% | +4.5% | +1.4% | +1.1% | +10.0% | +4.1% | +8.2% | +4.2% | +4.9% | +2.2% |  |  | +22.5% | +4.2% | +213.1% | +1.5% | +3.8% | +2.1% |
| coding-userSelected | sample (+content) | +4.3% | +89.3% | +13.6% | +96.4% | +28.8% | +10.0% | +14.4% | +5.2% | +0.5% | +0.8% | +85.2% | +3.6% | +42.2% | +7.4% | +1.2% | +0.5% | +33.1% | +7.1% | +10.1% | +18.4% | +8.1% | +9.3% | +32.6% | +18.4% | +51.3% | +8.2% | +412.5% | +4.5% | +22.9% | +1.9% |
| coding-system-oid | sample | +3.7% | +88.3% | +4.4% | +92.3% | +36.4% | +1.1% | +28.8% | +1.9% | +3.0% | +1.0% | +13.7% | +0.7% | +121.1% | +5.0% | +2.0% | +0.8% | +41.4% | +0.8% | +25.3% | +2.7% | +31.7% | +3.8% | +1.6% | +0.9% | +66.7% | +1.3% | +285.1% | -1.3% | +25.4% | +1.8% |
| reverse-identifier | sample |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |
| reverse-name | sample |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |
| reverse-telecom | sample |  |  |  |  | +0.0% | +0.0% |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  | +0.0% | +0.0% |  |  |  |  |  |  |
| reverse-address | sample |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |
| reverse-component | sample |  | -0.1% | +0.0% | +0.1% |  |  | +18.4% | +12.1% |  |  | -0.1% | -0.0% | +25.9% | -0.0% |  |  | -0.2% | +0.0% | +0.1% | +0.0% |  |  |  |  |  |  | +0.1% | +0.1% | -0.0% | +0.0% |
| reverse-extension | sample |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  | +0.8% | +0.4% |  |  |  |  | +0.0% | -0.0% |  |  |  |  |
| reverse-category | sample |  |  |  |  | +0.0% | +0.1% |  |  |  |  |  |  |  |  |  |  |  |  | +0.5% | -0.0% |  |  |  |  |  |  | +3.9% | +0.0% |  |  |
| reverse-performer | sample |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  | +1.0% | +0.5% |  |  |  |  |  |  |  |  |
| reverse-note | sample |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  | +0.0% | +0.0% |  |  |  |  | -0.2% | +0.0% | +14.9% | +0.0% |  |  |
| reverse-section | sample | +0.0% | +1.1% | +0.4% | +1.2% | -0.1% | -0.1% |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |
| reverse-entry | sample |  | +32.1% | +0.4% | +35.3% | +0.1% | +0.1% |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |
| extra-identifier-first | control |  | -0.0% | +0.0% | +0.1% | -0.0% | -0.0% |  |  | -0.1% | -0.1% | -0.1% | -0.0% |  |  |  |  | +0.0% | +0.0% |  |  |  |  | +0.0% | -0.0% | +0.1% | +0.0% |  |  |  |  |
| extra-telecom-first | control |  |  |  |  | -0.0% | +0.0% |  |  |  |  | +0.0% | -0.0% |  |  |  |  | +0.1% | -0.1% |  |  |  |  | -0.4% | -0.2% | +0.0% | +0.0% |  |  |  |  |
| extra-name-first | control | -0.1% | +0.1% | -0.0% | +0.0% | +0.0% | +0.0% | -0.0% | +0.0% | +0.0% | +0.0% | -0.0% | +0.0% | +0.0% | +0.0% | -0.0% | -0.0% | +0.0% | -0.0% | -0.0% | -0.0% | +0.1% | +0.0% | -0.0% | +0.0% | -0.0% | -0.0% | +0.1% | -0.0% | +0.0% | +0.0% |
| extra-address-first | control |  | +0.0% | +0.0% |  | +0.0% | +0.1% |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |
| extra-category-first | control | +0.0% | +1.4% | +0.0% | +2.2% | -0.1% | +0.0% | +0.0% | +0.1% | -0.0% | -0.1% | +0.0% | -0.0% | +0.0% | +0.0% | +0.0% | -0.0% | +0.0% | -0.0% | +0.0% | +0.0% | +0.0% | +0.0% |  |  | +0.1% | +0.0% | +0.0% | -0.0% | +0.0% | -0.0% |
| extra-performer-first | control | +0.0% | +0.0% | -0.0% | +0.0% | -0.0% | +0.0% | +0.0% | -0.0% |  |  | -0.0% | +0.0% | +0.0% | +0.0% |  |  | -0.1% | +0.0% | +0.1% | -0.1% | +0.0% | +0.0% |  |  |  |  | +0.0% | +0.0% |  |  |
| extra-note-first | control |  | +0.0% | +0.0% |  | -0.1% | -0.0% | -0.0% | +0.0% |  |  | +0.0% | -0.0% | -0.0% | -0.0% | -0.0% | -0.0% | +0.0% | +0.1% | -0.1% | -0.1% | +0.0% | +0.0% |  |  | +0.0% | +0.0% | -0.1% | -0.0% |  |  |
| extra-extension-first | control |  | +0.0% | +0.0% | +0.0% | +0.2% | +0.0% | +0.1% | +0.0% |  |  |  |  |  |  |  |  | +0.0% | +0.0% | -0.9% | -0.7% |  |  | +0.0% | -0.0% | -0.1% | +0.0% |  |  |  |  |
| entries-reversed | sample | +0.0% | +1.0% | -0.1% | +1.3% | +0.1% | -0.2% | +1.7% | +0.5% | +0.2% | +0.6% | +0.1% | +0.4% | +2.8% | +0.4% | +12.2% | +0.0% | +0.4% | +1.0% | +1.8% | +0.2% | +6.9% | +3.3% | +0.5% | +0.4% | +0.4% | +0.3% | +7.4% | +0.6% | +52.7% | +8.3% |
| entries-shuffled | sample (+content) | +1.0% | +8.4% | +2.8% | +13.7% | +0.0% | +0.0% | +25.2% | +20.4% | +677.8% | +643.7% | +0.0% | +0.4% | +9.6% | +3.2% | +2.8% | +0.0% | +4.2% | +3.3% | +3.0% | +1.1% | +31.7% | +17.1% | +0.2% | +0.3% | +0.9% | +0.8% | +20.4% | +2.4% | +163.8% | +70.9% |
| patient-last | sample | +0.0% | -0.1% | -0.0% | -0.3% | -0.1% | -0.2% | +0.7% | +0.3% | +0.1% | +0.3% | -0.1% | -0.0% | +0.4% | +0.2% | +0.0% | +0.0% | -0.2% | +0.5% | +0.3% | +0.2% | +3.7% | +1.3% | +0.3% | +0.3% | -0.1% | +0.1% | +1.7% | +0.1% | +31.5% | +8.2% |
| patient-first | sample | +0.2% | +0.0% | -0.1% | +0.1% | -0.5% | -0.3% |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |
| refs-urn-uuid | sample (+content) | +27.1% | +104.3% | +42.1% | +133.4% | +28.1% | +17.6% | +186.2% | +104.4% | +2948.4% | +2799.0% | +29.0% | +12.3% | +215.3% | +60.3% | +3.3% | +2.8% | +122.9% | +65.4% | +47.9% | +32.1% | +237.1% | +137.5% | +13.3% | +7.4% | +47.9% | +22.8% | +184.2% | +22.8% | +1749.2% | +1011.8% |
| refs-absolute | sample | -4.5% | +32.1% | +12.3% | +37.9% | +12.5% | +7.2% | +34.9% | +19.9% | +400.9% | +380.5% | +11.7% | +4.6% | +51.8% | +13.5% | +2.2% | +1.7% | +29.1% | +15.2% | +18.7% | +11.6% | +54.1% | +30.2% | +9.5% | +4.9% | +18.2% | +7.9% | +61.1% | +5.9% | +277.9% | +148.2% |
| refs-relative | sample | -4.2% | +67.6% | +12.2% | +75.8% | +13.2% | +7.2% | +35.9% | +20.2% | +401.4% | +380.7% | +13.2% | +4.7% | +52.3% | +13.9% | +2.3% | +1.7% | +34.3% | +16.1% | +19.7% | +11.9% | +55.5% | +30.2% | +10.5% | +5.0% | +20.9% | +8.2% | +66.8% | +6.1% | +278.9% | +148.7% |
| refs-display | sample (+content) | +3.3% | +21.4% | +4.0% | +22.9% | +8.3% | +3.9% | +2.7% | +1.3% | +0.8% | +0.6% | +4.2% | +1.2% | +6.1% | +1.1% | +0.6% | +0.4% | +7.7% | +2.8% | +3.1% | +1.4% | +8.6% | +3.7% | +3.5% | +1.6% | +7.4% | +2.2% | +66.9% | +2.7% | +1.5% | +1.1% |
| refs-contained | sample | -2.8% | +9.7% | +0.9% | +10.0% |  |  |  |  |  |  | +7.1% | +2.7% |  |  | +0.6% | +0.2% |  |  | +1.5% | +0.3% |  |  | +2.6% | +0.5% | +2.2% | +0.3% |  |  |  |  |
| ids-uuid | sample (+content) | +58.6% | +167.4% | +66.5% | +201.2% | +57.0% | +33.1% | +285.9% | +156.8% | +3939.1% | +3734.7% | +57.8% | +23.5% | +273.1% | +98.4% | +6.8% | +5.2% | +205.3% | +102.6% | +85.6% | +55.0% | +361.3% | +211.0% | +29.2% | +14.6% | +89.0% | +40.0% | +305.2% | +35.9% | +2337.9% | +1357.3% |
| ids-numeric | sample (+content) | +1.3% | +19.3% | +8.0% | +23.7% | +10.0% | +3.9% | +36.7% | +18.6% | +537.8% | +510.1% | +9.6% | +2.9% | +28.6% | +10.5% | +1.3% | +0.7% | +34.0% | +11.7% | +10.5% | +5.4% | +46.7% | +24.0% | +5.7% | +1.9% | +14.8% | +4.7% | +41.5% | +1.9% | +326.9% | +189.3% |
| ids-absent | sample | -11.3% | -8.2% | -2.4% | -8.9% | -0.1% | -1.7% | -2.1% | -2.7% | -0.6% | -0.9% | -0.0% | -1.1% | -38.2% | -2.7% | +0.0% | -0.3% | -0.1% | -5.4% | -2.3% | -3.0% | -8.2% | -7.2% | -0.0% | -0.8% | +0.1% | -1.8% | -0.7% | -3.5% | -3.2% | -2.1% |
| meta-lastUpdated | sample (+content) | +16.3% | +36.0% | +14.4% | +44.6% | +12.3% | +7.3% | +57.9% | +31.4% | +825.6% | +783.6% | +12.1% | +4.7% | +65.4% | +19.3% | +1.5% | +1.1% | +46.1% | +23.6% | +17.2% | +11.3% | +79.7% | +44.9% | +5.8% | +2.5% | +18.7% | +8.1% | +65.7% | +7.7% | +495.1% | +287.7% |
| meta-versionId | sample (+content) | +4.5% | +7.8% | +3.3% | +9.1% | +4.1% | +1.8% | +10.9% | +5.1% | +74.5% | +70.7% | +4.1% | +1.2% | +12.9% | +3.7% | +0.6% | +0.3% | +12.2% | +5.0% | +4.7% | +2.8% | +20.2% | +10.9% | +2.4% | +0.8% | +5.6% | +1.8% | +22.1% | +2.1% | +55.5% | +30.8% |
| meta-source | sample (+content) | +38.4% | +91.9% | +36.7% | +108.5% | +30.5% | +18.4% | +148.4% | +80.9% | +1855.4% | +1758.8% | +31.4% | +13.2% | +153.2% | +52.7% | +3.8% | +2.9% | +107.6% | +57.1% | +47.0% | +30.8% | +193.5% | +112.6% | +16.4% | +8.6% | +47.7% | +22.2% | +166.2% | +21.1% | +1130.1% | +649.2% |
| meta-profile-versioned | sample (+content) |  | +15.0% | +1.0% | +11.3% | +11.1% | +1.6% | +8.4% | +1.3% | +3.2% | +0.7% | +16.4% | +1.4% | +6.3% | +1.0% | +2.1% | +0.4% | +19.1% | +1.4% | +10.8% | +1.6% | +23.1% | +2.7% | +14.4% | +1.6% | +28.5% | +1.6% | +21.1% | +0.7% |  |  |
| meta-profile-absent | sample |  | +2.4% | -5.3% | +1.8% | +3.7% | -6.1% | +3.3% | -3.5% | +0.5% | -4.1% | +3.8% | -5.6% | +2.4% | -3.3% | +0.6% | -2.7% | +5.4% | -8.2% | +3.1% | -5.4% | +7.8% | -10.6% | +3.6% | -5.9% | +4.1% | -12.5% | +10.0% | -2.4% |  |  |
| meta-profile-us-core | sample (+content) | +6.6% |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  | +8.5% | +3.1% |
| meta-empty | sample | +0.5% |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  | +4.8% | +0.8% |
| date-to-datetime | sample (+content) | +3.8% | +3.4% | +1.4% | +4.3% | +1.0% | +0.6% |  |  |  |  | +0.5% | +0.2% | +1.0% | +0.5% |  |  | +1.6% | +0.9% | +0.9% | +0.6% | +15.3% | +7.3% | +0.9% | +0.8% | +2.8% | +1.3% | +1.1% | +0.3% | +2.8% | +8.3% |
| datetime-to-date | sample | -0.4% | +0.1% | -0.1% | -0.1% | +0.1% | -0.1% | -0.0% | -3.8% | -8.8% | +47.8% |  |  |  |  | -0.1% | -0.1% | -8.8% | -4.6% |  |  |  |  |  |  |  |  |  |  | -35.6% | -23.6% |
| tz-z-to-plus00 | sample | +0.2% | +0.1% | +0.1% | +0.1% | +0.1% | +0.1% |  |  |  |  |  |  |  |  | +0.1% | +0.1% |  |  |  |  |  |  | +0.1% | +0.1% |  |  |  |  |  |  |
| tz-to-utc | sample |  | -0.2% | -0.0% | -0.2% | -0.4% | -0.3% | +1.0% | -0.1% | -0.1% | -0.0% |  |  |  |  |  |  | -1.8% | -0.9% |  |  |  |  |  |  |  |  |  |  | +9.7% | -0.4% |
| tz-to-local-0500 | sample | +0.3% | +0.1% | +0.1% | -0.1% | +0.1% | +0.1% | +0.1% | +0.0% |  |  |  |  |  |  | +0.1% | +0.1% | -2.0% | -1.0% |  |  |  |  | +0.2% | +0.2% |  |  |  |  | +10.3% | -0.9% |
| tz-mixed | sample | +0.4% | +0.4% | +0.1% | -0.1% | +0.5% | +0.2% | +17.1% | +2.8% | +34.6% | +32.8% |  |  |  |  | +0.1% | +0.1% | -0.1% | +0.0% |  |  |  |  | +1.4% | +0.3% |  |  |  |  | +22.1% | +3.3% |
| seconds-added | sample |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |
| fraction-zero | sample | +0.2% | +0.1% | +0.1% | +0.1% | +0.4% | +0.3% | +2.5% | +10.8% | +23.8% | +22.6% |  |  |  |  | +0.0% | +0.0% | +4.7% | +2.5% |  |  |  |  | +0.1% | +0.2% |  |  |  |  | +4.2% | +16.1% |
| fraction-ms | sample (+content) | +1.2% | +0.9% | +0.2% | +0.3% | +1.7% | +0.8% | +34.6% | +26.4% | +250.2% | +237.5% |  |  |  |  | +0.2% | +0.1% | +12.4% | +6.6% |  |  |  |  | +2.3% | +0.6% |  |  |  |  | +47.8% | +39.6% |
| decimal-trailing-zero | sample (+content) | +1.9% | +1.1% | +0.4% | +1.3% |  |  | +12.0% | +6.4% | +42.6% | +40.4% | +1.1% | +0.4% | +29.5% | +1.2% | +0.1% | -0.0% | +2.9% | +1.3% | +1.8% | +1.1% | +8.9% | +5.3% | +0.5% | +0.3% | +0.1% | +0.0% |  |  | +18.8% | +11.0% |
| decimal-extra-digit | sample (+content) | +1.9% | +1.1% | +0.4% | +1.4% |  |  | +14.9% | +8.4% | +76.6% | +72.7% | +1.1% | +0.5% | +48.5% | +7.3% | +0.2% | +0.0% | +5.1% | +2.4% | +2.0% | +1.2% | +7.3% | +4.4% | +0.9% | +0.5% | +0.1% | +0.0% |  |  | +20.4% | +11.9% |
| decimal-exponent | sample | +17.3% | +10.2% | +4.1% | +9.7% |  |  | +34.6% | +20.0% | +223.2% | +211.6% | +9.7% | +4.2% | +36.6% | +4.1% |  |  | +16.2% | +8.4% | +11.7% | +7.1% | +46.8% | +28.2% | +4.8% | +2.4% | +2.0% | +0.9% |  |  | +43.7% | +26.0% |
| keys-reversed | sample | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% |
| pretty-printed | sample | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% |
| narrative-generated | sample (+content) | +22.4% | +49.3% | +15.2% | +46.9% | +14.4% | +8.6% | +20.8% | +11.0% | +6.7% | +5.7% | +27.8% | +11.2% | +22.5% | +6.9% | +4.3% | +3.6% | +35.7% | +17.2% | +31.5% | +20.5% | +39.0% | +20.8% | +20.0% | +10.2% | +38.2% | +17.6% | +91.9% | +8.2% | +19.5% | +9.9% |
| narrative-additional | sample (+content) | +22.4% | +49.6% | +15.3% | +47.1% | +14.7% | +8.8% | +20.8% | +11.0% | +6.7% | +5.7% | +27.7% | +11.1% | +22.5% | +6.9% | +4.3% | +3.6% | +35.8% | +17.1% | +31.5% | +20.4% | +39.0% | +20.8% | +19.9% | +10.2% | +38.2% | +17.6% | +91.9% | +8.2% | +19.5% | +9.9% |
| ext-unknown | sample (+content) | +6.2% | +5.7% | +2.6% | +4.3% | +6.1% | +3.5% | +7.0% | +3.8% | +2.2% | +2.0% | +6.2% | +2.6% | +6.5% | +2.3% | +1.6% | +1.4% | +9.3% | +4.7% | +8.1% | +5.2% | +11.0% | +6.5% | +6.1% | +3.2% | +6.7% | +3.7% | +10.9% | +1.6% | +8.3% | +3.1% |
| ext-unknown-first | control | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | -0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | -0.0% | -0.0% | -0.9% | -0.6% | +0.0% | +0.0% | +0.1% | -0.0% | -0.0% | -0.1% | +0.0% | +0.0% | +0.0% | +0.0% |
| modifier-extension | control | +0.0% | -0.1% | +0.0% | -0.1% | +0.0% | +0.0% | -1.5% | -0.8% | -0.0% | -0.0% | +0.0% | +0.0% | +0.0% | -0.0% | +0.0% | -0.0% | -0.3% | -0.2% | -2.3% | -1.4% | +0.1% | -0.0% | -0.1% | -0.0% | +0.0% | -0.6% | +0.1% | +0.0% | +0.0% | +0.0% |
| primitive-extension | control | +6.4% | +7.7% | +3.7% | +9.7% | +3.6% | +2.7% | +10.4% | +6.9% | +86.1% | +82.2% | +3.9% | +2.2% | +5.2% | +6.7% | +0.7% | +0.7% | +9.4% | +6.5% | +3.5% | +2.8% | +18.2% | +12.5% | +2.6% | +1.6% | +6.0% | +2.8% | +15.6% | +3.1% | +51.1% | +34.3% |
| element-ids | sample (+content) | +14.9% | +141.5% | +33.3% | +160.5% | +51.3% | +18.2% | +342.7% | +183.2% | +910.1% | +863.3% | +119.6% | +14.4% | +457.6% | +161.8% | +2.2% | +1.4% | +119.4% | +52.2% | +29.9% | +34.1% | +109.2% | +72.3% | +82.3% | +34.7% | +75.9% | +20.5% | +627.4% | +38.0% | +468.1% | +267.0% |
| unicode-names | sample (+content) | +0.4% | +0.3% | +0.1% | +0.2% | +0.6% | +0.4% | +0.3% | +0.2% | +0.2% | +0.2% | +0.4% | +0.2% | +0.4% | +0.1% | +0.1% | +0.1% | +0.4% | +0.2% | +0.3% | +0.2% | +0.7% | +0.4% | +0.6% | +0.4% | +0.4% | +0.1% | +0.9% | +0.1% | +0.2% | +0.1% |
| note-escapes | control |  | +0.4% | +0.1% |  | +0.3% | +0.1% | +0.2% | +0.2% |  |  | +0.5% | +0.2% | +0.5% | +0.2% | +0.1% | +0.1% | +0.6% | +0.3% | +0.5% | +0.3% | +0.8% | +0.4% |  |  | +0.7% | +0.2% | -0.1% | -0.2% |  |  |
| bundle-type-swap | sample | +0.0% | +0.2% | +0.0% | +0.0% | +0.2% | +0.0% | +0.3% | +0.0% | +0.1% | +0.0% | +0.3% | +0.0% | +0.2% | +0.0% | +0.1% | -0.0% | +0.4% | +0.0% | +0.4% | +0.1% | +0.5% | +0.0% | +0.3% | +0.0% | +0.3% | -0.0% | +0.7% | +0.0% | +0.1% | +0.0% |
| bundle-searchset | sample (+content) | +9.1% | +9.9% | +3.9% | +6.6% | +8.9% | +5.4% | +13.1% | +7.2% | +54.4% | +51.5% | +10.4% | +4.3% | +12.2% | +4.6% | +3.2% | +2.6% | +13.7% | +7.0% | +10.2% | +6.6% | +25.2% | +12.9% | +9.9% | +5.2% | +10.6% | +4.8% | +24.4% | +3.1% | +69.4% | +28.1% |
| bundle-identifier-added | sample (+content) | +3.7% |  |  |  |  |  | +2.8% | +1.6% | +1.5% | +1.4% | +3.1% | +1.4% | +3.2% | +1.0% | +1.1% | +0.9% | +3.5% | +1.8% | +3.1% | +1.9% | +5.4% | +3.2% | +3.5% | +2.0% | +3.0% | +1.3% | +6.4% | +0.8% | +1.9% | +1.1% |
| bundle-identifier-removed | sample |  | -2.7% | -1.0% | -1.9% | -2.9% | -1.8% |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |
| bundle-timestamp-added | sample (+content) |  |  |  |  |  |  | +1.0% | +0.6% | +0.6% | +0.5% | +1.3% | +0.6% | +1.4% | +0.4% | +0.5% | +0.4% | +1.7% | +0.8% | +1.4% | +0.9% | +2.3% | +1.4% | +1.6% | +0.9% | +1.3% | +0.6% | +2.7% | +0.4% | +0.8% | +0.5% |
| bundle-timestamp-ms | sample (+content) | +0.6% | +0.9% | +0.2% | +0.1% | +1.1% | +0.4% |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  | +0.1% | +0.1% |
| bundle-signature | sample (+content) | +10.3% | +7.4% | +3.0% | +4.4% | +8.2% | +5.4% | +8.0% | +4.5% | +4.1% | +3.9% | +9.3% | +3.9% | +8.9% | +3.5% | +3.1% | +2.6% | +10.7% | +5.6% | +8.6% | +5.8% | +15.4% | +9.3% | +10.4% | +5.5% | +9.0% | +4.1% | +17.9% | +2.4% | +5.6% | +3.2% |
| bundle-meta-lastUpdated | sample (+content) | +1.5% | +1.1% | +0.5% | +0.4% | +1.3% | +0.9% | +1.4% | +0.7% | +0.7% | +0.6% | +1.6% | +0.6% | +1.3% | +0.4% | +0.5% | +0.4% | +1.9% | +0.9% | +1.6% | +0.9% | +2.6% | +1.4% | +1.6% | +0.7% | +1.5% | +0.6% | +3.0% | +0.4% | +0.9% | +0.5% |

## Biggest costs against the control, prepare compact

Same information, unexpected form or position: the whole Δ is rigidity.

| perturbation | pack | Δ bytes | Δ % | n | worst sample |
|---|---|---:|---:|---:|---|
| primitive-extension | cgm-agp | +5,618 | +86.3% | 5 | libre-14d +1,894 (+94.9%) |
| primitive-extension | a0-baseline@cgm-agp | +5,643 | +82.0% | 5 | libre-14d +1,899 (+91.8%) |
| primitive-extension | cycle-log | +11,753 | +51.6% | 20 | power-tracker +1,460 (+80.0%) |
| primitive-extension | a0-baseline@cycle-log | +12,772 | +34.5% | 20 | power-tracker +1,575 (+49.7%) |
| primitive-extension | growth-chart | +254 | +16.9% | 4 | full-childhood-0-to-18y +106 (+23.8%) |
| primitive-extension | pgx-cpic | +262 | +15.1% | 5 | high-risk-hybrid-shl +80 (+14.2%) |
| primitive-extension | a0-baseline@growth-chart | +321 | +12.8% | 4 | full-childhood-0-to-18y +131 (+17.2%) |
| primitive-extension | bp-smbp | +303 | +10.3% | 4 | stage2-90d +149 (+14.1%) |
| primitive-extension | eye-exam | +333 | +9.2% | 6 | poag-glaucoma-3yr +132 (+11.0%) |
| primitive-extension | ips-eu | +118 | +8.4% | 1 | mikko-virtanen-eu-ips +118 (+8.4%) |
| primitive-extension | a0-baseline | +155 | +7.0% | 5 | childhood-immunizations-2020 +73 (+8.7%) |
| primitive-extension | a0-baseline@bp-smbp | +353 | +6.9% | 4 | stage2-90d +170 (+9.8%) |
| primitive-extension | a0-baseline@dental-chart | +539 | +6.8% | 4 | restorative-implants +142 (+6.3%) |
| primitive-extension | ips-full | +319 | +6.7% | 6 | mikko-virtanen-eu-ips +118 (+8.4%) |
| primitive-extension | a0-baseline@eye-exam | +423 | +6.7% | 6 | poag-glaucoma-3yr +168 (+8.8%) |
| primitive-extension | oncology-mcode | +197 | +6.0% | 5 | mcode-jenny-m-hybrid-shl +50 (+5.5%) |
| primitive-extension | cied-implant | +99 | +3.9% | 4 | crt-d-heart-failure +31 (+3.6%) |
| primitive-extension | a0-baseline@ips-full | +455 | +3.8% | 6 | mikko-virtanen-eu-ips +172 (+4.8%) |
| primitive-extension | adi-polst | +127 | +3.7% | 5 | dnr-comfort-polst +36 (+3.5%) |
| primitive-extension | genetic-pedigree | +97 | +3.4% | 4 | brca1-hboc-3gen +35 (+4.2%) |
| primitive-extension | dental-chart | +58 | +3.3% | 4 | caries-recall +15 (+3.6%) |
| primitive-extension | a0-baseline@pgx-cpic | +387 | +3.1% | 5 | high-risk-hybrid-shl +127 (+2.8%) |
| primitive-extension | a0-baseline@genetic-pedigree | +124 | +3.0% | 4 | brca1-hboc-3gen +41 (+3.3%) |
| primitive-extension | a0-baseline@oncology-mcode | +188 | +2.8% | 5 | nsclc-egfr-targeted +48 (+2.8%) |
| primitive-extension | a0-baseline@adi-polst | +146 | +2.7% | 5 | dnr-comfort-polst +43 (+2.6%) |
| primitive-extension | insurance-card | +78 | +2.6% | 5 | c4dic-hybrid-shl +16 (+1.7%) |
| extra-category-first | ips-eu | +34 | +2.3% | 1 | mikko-virtanen-eu-ips +34 (+2.3%) |
| primitive-extension | a0-baseline@cied-implant | +129 | +2.2% | 4 | crt-d-heart-failure +40 (+2.1%) |
| primitive-extension | a0-baseline@insurance-card | +85 | +1.6% | 5 | family-ppo-full +18 (+1.3%) |
| extra-category-first | ips-full | +75 | +1.6% | 6 | mikko-virtanen-eu-ips +35 (+2.4%) |
| coding-local-first | pgx-cpic | +107 | +1.3% | 5 | high-risk-hybrid-shl +44 (+1.4%) |
| coding-local-first | ips-full | +57 | +0.8% | 6 | epatient-dave +50 (+4.7%) |
| note-escapes | dental-chart | +13 | +0.8% | 4 | caries-recall +4 (+1.0%) |
| coding-local-first | a0-baseline@pgx-cpic | +107 | +0.8% | 5 | high-risk-hybrid-shl +47 (+0.9%) |
| primitive-extension | ecg-strip | +123 | +0.7% | 9 | wearable-6lead-limb +24 (+1.8%) |
| note-escapes | growth-chart | +6 | +0.7% | 2 | preterm-catchup-0-to-3y +4 (+1.0%) |
| primitive-extension | a0-baseline@ecg-strip | +133 | +0.7% | 9 | wearable-6lead-limb +29 (+0.8%) |
| note-escapes | oncology-mcode | +19 | +0.6% | 4 | nsclc-egfr-targeted +6 (+0.8%) |
| note-escapes | eye-exam | +17 | +0.6% | 4 | normal-tension-glaucoma +5 (+0.6%) |
| note-escapes | cied-implant | +12 | +0.6% | 3 | icd-abandoned-lead-mri-unsafe +5 (+0.8%) |

## Biggest costs with no added information, prepare compact

The perturbation adds no information (or removes some), so any growth is rigidity.

| perturbation | pack | Δ bytes | Δ % | n | worst sample |
|---|---|---:|---:|---:|---|
| display-uppercase | pgx-cpic | +7,077 | +472.1% | 5 | high-risk-hybrid-shl +2,793 (+542.3%) |
| coding-duplicate | pgx-cpic | +5,569 | +371.5% | 5 | high-risk-hybrid-shl +2,305 (+447.6%) |
| display-lowercase | pgx-cpic | +5,436 | +362.6% | 5 | high-risk-hybrid-shl +2,260 (+438.8%) |
| display-absent | pgx-cpic | +5,345 | +356.6% | 5 | high-risk-hybrid-shl +2,234 (+433.8%) |
| display-uppercase | dental-chart | +5,456 | +355.2% | 4 | stage3-periodontitis +1,898 (+414.4%) |
| cc-text-from-display | pgx-cpic | +5,048 | +336.8% | 5 | high-risk-hybrid-shl +2,145 (+416.5%) |
| coding-system-oid | pgx-cpic | +4,279 | +285.5% | 5 | high-risk-hybrid-shl +1,679 (+326.0%) |
| coding-duplicate | dental-chart | +3,928 | +255.7% | 4 | stage3-periodontitis +1,217 (+265.7%) |
| display-lowercase | dental-chart | +3,594 | +234.0% | 4 | stage3-periodontitis +1,126 (+245.9%) |
| coding-system-oid | dental-chart | +3,250 | +211.6% | 4 | stage3-periodontitis +1,074 (+234.5%) |
| display-uppercase | ips-eu | +2,753 | +207.5% | 1 | mikko-virtanen-eu-ips +2,753 (+207.5%) |
| display-uppercase | ips-full | +8,320 | +190.3% | 6 | mikko-virtanen-eu-ips +2,752 (+207.1%) |
| coding-reversed | dental-chart | +1,813 | +118.0% | 4 | restorative-implants +476 (+118.7%) |
| coding-system-oid | ips-eu | +1,356 | +102.2% | 1 | mikko-virtanen-eu-ips +1,356 (+102.2%) |
| coding-system-oid | ips-full | +4,258 | +97.4% | 6 | mikko-virtanen-eu-ips +1,363 (+102.6%) |
| reverse-component | dental-chart | +1,435 | +93.4% | 4 | stage3-periodontitis +573 (+125.1%) |
| display-uppercase | oncology-mcode | +2,578 | +84.1% | 5 | mcode-jenny-m-hybrid-shl +660 (+76.3%) |
| display-uppercase | cied-implant | +1,690 | +71.2% | 4 | crt-d-heart-failure +515 (+62.9%) |
| cc-text-from-display | dental-chart | +1,072 | +69.8% | 4 | stage3-periodontitis +433 (+94.5%) |
| display-uppercase | insurance-card | +1,835 | +67.2% | 5 | c4dic-hybrid-shl +528 (+58.5%) |
| coding-system-oid | oncology-mcode | +2,043 | +66.7% | 5 | nsclc-egfr-targeted +510 (+67.5%) |
| display-lowercase | ips-eu | +763 | +57.5% | 1 | mikko-virtanen-eu-ips +763 (+57.5%) |
| display-uppercase | eye-exam | +1,774 | +54.5% | 6 | poag-glaucoma-3yr +480 (+43.1%) |
| entries-reversed | cycle-log | +10,871 | +52.5% | 20 | power-tracker +1,646 (+94.3%) |
| display-absent | dental-chart | +760 | +49.5% | 4 | stage3-periodontitis +279 (+60.9%) |
| display-uppercase | growth-chart | +630 | +49.0% | 4 | full-childhood-0-to-18y +195 (+49.6%) |
| display-lowercase | ips-full | +2,097 | +48.0% | 6 | mikko-virtanen-eu-ips +763 (+57.4%) |
| datetime-to-date | a0-baseline@cgm-agp | +3,199 | +47.8% | 5 | libre-14d +1,954 (+96.2%) |
| display-uppercase | adi-polst | +1,498 | +47.0% | 5 | dnr-comfort-polst +538 (+54.6%) |
| display-absent | ips-eu | +570 | +43.0% | 1 | mikko-virtanen-eu-ips +570 (+43.0%) |
| coding-system-oid | eye-exam | +1,351 | +41.5% | 6 | poag-glaucoma-3yr +332 (+29.8%) |
| display-uppercase | genetic-pedigree | +1,035 | +40.6% | 4 | brca1-hboc-3gen +366 (+47.5%) |
| display-uppercase | bp-smbp | +1,077 | +39.8% | 4 | stage2-90d +281 (+28.3%) |
| reverse-entry | ips-eu | +516 | +38.9% | 1 | mikko-virtanen-eu-ips +516 (+38.9%) |
| coding-system-oid | adi-polst | +1,210 | +38.0% | 5 | dnr-comfort-polst +432 (+43.9%) |
| display-absent | ips-full | +1,653 | +37.8% | 6 | mikko-virtanen-eu-ips +569 (+42.8%) |
| reverse-entry | ips-full | +1,528 | +35.0% | 6 | mikko-virtanen-eu-ips +516 (+38.8%) |
| tz-mixed | cgm-agp | +2,201 | +34.8% | 5 | libre-14d +759 (+38.7%) |
| coding-system-oid | growth-chart | +444 | +34.5% | 4 | full-childhood-0-to-18y +125 (+31.8%) |
| tz-mixed | a0-baseline@cgm-agp | +2,202 | +32.9% | 5 | libre-14d +759 (+37.4%) |

## Biggest costs that add information (no control), prepare compact

Δ includes the new content itself; read it as the price of that content, high only where it is far above the content's own size.

| perturbation | pack | Δ bytes | Δ % | n | worst sample |
|---|---|---:|---:|---:|---|
| meta-source | cgm-agp | +117,979 | +1866.2% | 5 | libre-14d +40,477 (+2066.2%) |
| meta-source | a0-baseline@cgm-agp | +117,808 | +1758.6% | 5 | libre-14d +40,453 (+1990.8%) |
| meta-source | cycle-log | +233,696 | +1127.7% | 20 | power-tracker +29,224 (+1673.8%) |
| element-ids | cgm-agp | +57,868 | +915.3% | 5 | libre-14d +19,844 (+1013.0%) |
| element-ids | a0-baseline@cgm-agp | +57,819 | +863.1% | 5 | libre-14d +19,824 (+975.6%) |
| meta-lastUpdated | cgm-agp | +52,508 | +830.6% | 5 | libre-14d +18,225 (+930.3%) |
| meta-lastUpdated | a0-baseline@cgm-agp | +52,494 | +783.6% | 5 | libre-14d +18,223 (+896.8%) |
| element-ids | dental-chart | +11,551 | +752.0% | 4 | stage3-periodontitis +3,307 (+722.1%) |
| meta-source | a0-baseline@cycle-log | +229,499 | +643.5% | 20 | power-tracker +29,116 (+945.9%) |
| element-ids | pgx-cpic | +9,450 | +630.4% | 5 | high-risk-hybrid-shl +3,893 (+755.9%) |
| meta-lastUpdated | cycle-log | +102,324 | +493.7% | 20 | power-tracker +13,108 (+750.7%) |
| element-ids | cycle-log | +96,877 | +467.5% | 20 | power-tracker +14,017 (+802.8%) |
| coding-local-last | pgx-cpic | +6,587 | +439.4% | 5 | high-risk-hybrid-shl +2,605 (+505.8%) |
| coding-userSelected | pgx-cpic | +6,206 | +414.0% | 5 | high-risk-hybrid-shl +2,602 (+505.2%) |
| entries-shuffled | cgm-agp | +26,094 | +412.7% | 5 | t1d-variable-14d +9,408 (+623.9%) |
| entries-shuffled | a0-baseline@cgm-agp | +26,086 | +389.4% | 5 | t1d-variable-14d +9,408 (+594.3%) |
| display-synonym | pgx-cpic | +5,788 | +386.1% | 5 | high-risk-hybrid-shl +2,378 (+461.7%) |
| element-ids | bp-smbp | +9,471 | +349.7% | 4 | stage2-90d +5,322 (+535.4%) |
| coding-local-last | dental-chart | +5,341 | +347.7% | 4 | stage3-periodontitis +1,583 (+345.6%) |
| meta-lastUpdated | a0-baseline@cycle-log | +101,625 | +285.0% | 20 | power-tracker +13,116 (+426.1%) |
| display-synonym | dental-chart | +4,242 | +276.2% | 4 | stage3-periodontitis +1,285 (+280.6%) |
| element-ids | a0-baseline@cycle-log | +94,556 | +265.1% | 20 | power-tracker +13,972 (+453.9%) |
| meta-source | dental-chart | +4,056 | +264.1% | 4 | restorative-implants +1,066 (+265.8%) |
| fraction-ms | cgm-agp | +15,907 | +251.6% | 5 | libre-14d +5,522 (+281.9%) |
| fraction-ms | a0-baseline@cgm-agp | +15,909 | +237.5% | 5 | libre-14d +5,525 (+271.9%) |

## Pack × perturbation, prepare compact (Δ %)

Blank: did not apply to any sample. `!` marks failures in that cell.

| perturbation | vs | a0-baseline | ips-full | a0-baseline@ips-full | ips-eu | adi-polst | a0-baseline@adi-polst | bp-smbp | a0-baseline@bp-smbp | cgm-agp | a0-baseline@cgm-agp | cied-implant | a0-baseline@cied-implant | dental-chart | a0-baseline@dental-chart | ecg-strip | a0-baseline@ecg-strip | eye-exam | a0-baseline@eye-exam | genetic-pedigree | a0-baseline@genetic-pedigree | growth-chart | a0-baseline@growth-chart | insurance-card | a0-baseline@insurance-card | oncology-mcode | a0-baseline@oncology-mcode | pgx-cpic | a0-baseline@pgx-cpic | cycle-log | a0-baseline@cycle-log |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| coding-local-first | control | -0.3% | +0.8% | -0.1% | +0.0% | -0.2% | -0.1% | +0.1% | +0.0% | +0.0% | +0.0% | +0.1% | +0.2% | -0.1% | -0.1% | -0.1% | -0.0% | -0.0% | -0.1% | +0.2% | +0.1% | -0.1% | -0.2% | +0.1% | +0.0% | +0.4% | +0.2% | +1.3% | +0.8% | -0.0% | -0.0% |
| coding-local-last | sample (+content) | +16.4% | +56.6% | +18.4% | +54.6% | +22.5% | +12.5% | +26.5% | +10.7% | +2.7% | +2.0% | +49.2% | +14.3% | +347.7% | +22.8% | +2.4% | +1.7% | +33.4% | +15.1% | +32.3% | +18.2% | +28.8% | +13.1% | +37.7% | +18.7% | +49.6% | +14.3% | +439.4% | +10.8% | +20.5% | +8.2% |
| coding-duplicate | sample | +6.1% | +15.2% | +6.1% | +17.9% | +6.2% | +4.8% | +9.6% | +3.8% | +0.6% | +0.4% | +17.1% | +5.9% | +255.7% | +9.0% | +0.6% | +0.4% | +11.8% | +5.8% | +10.6% | +5.7% | +10.6% | +3.5% | +13.4% | +6.7% | +23.9% | +5.4% | +371.5% | +5.0% | +6.7% | +2.7% |
| coding-reversed | sample | +0.0% | +7.3% | +0.0% |  | +0.0% | -0.0% | +0.8% | +0.0% |  |  | -0.6% | -0.2% | +118.0% | +0.1% |  |  | -1.8% | -2.4% |  |  | +3.1% | +2.0% | +0.8% | -0.4% | +0.0% | +0.0% |  |  |  |  |
| display-uppercase | sample | +12.7% | +190.3% | +30.6% | +207.5% | +47.0% | +14.2% | +39.8% | +9.2% | +3.5% | +1.8% | +71.2% | +15.2% | +355.2% | +15.9% | +1.8% | +0.9% | +54.5% | +14.1% | +40.6% | +17.6% | +49.0% | +14.0% | +67.2% | +20.9% | +84.1% | +15.6% | +472.1% | +7.8% | +31.4% | +5.6% |
| display-lowercase | sample | +2.8% | +48.0% | +5.7% | +57.5% | +2.7% | +1.0% | +7.9% | +1.5% | +0.5% | +0.1% | +15.6% | +1.1% | +234.0% | +0.7% | +0.5% | +0.2% | +6.7% | +0.8% | +5.7% | +1.3% | +7.8% | +0.2% | +16.3% | +3.8% | +21.7% | +2.4% | +362.6% | +2.5% | +4.0% | -0.5% |
| display-synonym | sample (+content) | +1.9% | +46.4% | +1.7% | +50.3% | +6.1% | +1.9% | +9.6% | +1.1% | +0.6% | +0.3% | +24.4% | +6.2% | +276.2% | +7.8% | +0.5% | +0.2% | +10.5% | +2.2% | +9.0% | +3.9% | +11.0% | +2.7% | +15.0% | +5.9% | +24.1% | +2.7% | +386.1% | +4.3% | +5.8% | -0.2% |
| display-absent | sample | -22.1% | +37.8% | -18.1% | +43.0% | +0.8% | -14.6% | +3.0% | -11.9% | +0.4% | -1.1% | +13.4% | -21.1% | +49.5% | -17.0% | +0.2% | -1.5% | +2.0% | -15.5% | +0.1% | -9.3% | +6.8% | -9.0% | +4.8% | -7.7% | +3.3% | -23.0% | +356.6% | -4.1% | +2.8% | -11.0% |
| display-added | sample (+content) | +3.5% |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |
| cc-text-from-display | sample | +1.2% | +6.0% | +1.0% | +6.0% | +2.2% | +0.2% | +4.6% | +0.1% | +0.5% | +0.1% | +0.5% | +0.2% | +69.8% | +0.2% | +0.1% | -0.0% | +4.7% | +0.1% | +4.2% | +0.3% | +6.1% | +0.2% | +2.8% | +0.4% | +15.7% | +0.2% | +336.8% | +0.2% | +3.9% | +0.2% |
| cc-text-absent | sample |  | +24.5% | -7.6% |  | -9.4% | -6.2% | -4.7% | -5.1% |  |  | -23.2% | -13.9% | +8.3% | -15.1% | -1.5% | -1.7% | -2.3% | -2.2% | -3.8% | -2.0% | +0.6% | -0.2% | -3.5% | -3.3% | -19.5% | -9.4% | +18.3% | -24.1% | -3.1% | -1.8% |
| coding-version | sample (+content) | +9.3% | +9.7% | +3.9% | +6.3% | +6.6% | +3.3% | +9.7% | +3.7% | +0.7% | +0.4% | +5.6% | +2.1% | +20.6% | +4.6% | +1.4% | +1.1% | +10.1% | +4.5% | +8.4% | +4.3% | +5.1% | +2.4% |  |  | +22.5% | +4.3% | +213.1% | +1.5% | +3.9% | +2.0% |
| coding-userSelected | sample (+content) | +6.1% | +98.4% | +13.8% | +106.4% | +30.0% | +10.2% | +14.8% | +5.2% | +0.5% | +0.7% | +85.3% | +3.6% | +42.5% | +7.5% | +1.2% | +0.6% | +33.3% | +7.6% | +10.1% | +18.8% | +8.9% | +9.6% | +32.6% | +18.2% | +51.2% | +8.3% | +414.0% | +4.4% | +23.1% | +1.9% |
| coding-system-oid | sample | +5.0% | +97.4% | +4.5% | +102.2% | +38.0% | +1.2% | +29.5% | +1.9% | +3.0% | +1.0% | +13.8% | +0.7% | +211.6% | +5.2% | +2.0% | +0.8% | +41.5% | +1.0% | +25.7% | +2.8% | +34.5% | +4.0% | +1.7% | +0.9% | +66.7% | +1.2% | +285.5% | -1.4% | +25.8% | +1.8% |
| reverse-identifier | sample |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |
| reverse-name | sample |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |
| reverse-telecom | sample |  |  |  |  | +0.0% | -0.0% |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  | +0.1% | +0.0% |  |  |  |  |  |  |
| reverse-address | sample |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |
| reverse-component | sample |  | +0.0% | -0.0% | +0.0% |  |  | +18.7% | +12.2% |  |  | +0.0% | -0.0% | +93.4% | -0.0% |  |  | +0.0% | +0.1% | +0.1% | +0.1% |  |  |  |  |  |  | +0.1% | +0.1% | +0.0% | -0.0% |
| reverse-extension | sample |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  | +0.7% | +0.5% |  |  |  |  | -0.1% | +0.0% |  |  |  |  |
| reverse-category | sample |  |  |  |  | +0.0% | +0.0% |  |  |  |  |  |  |  |  |  |  |  |  | +0.4% | +0.0% |  |  |  |  |  |  | +2.5% | +0.0% |  |  |
| reverse-performer | sample |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  | +1.0% | +0.0% |  |  |  |  |  |  |  |  |
| reverse-note | sample |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  | +0.0% | +0.1% |  |  |  |  | +0.0% | +0.1% | +14.8% | +0.0% |  |  |
| reverse-section | sample | +0.2% | +1.3% | +0.4% | +1.4% | -0.1% | -0.1% |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |
| reverse-entry | sample |  | +35.0% | +0.4% | +38.9% | +0.1% | +0.0% |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |
| extra-identifier-first | control |  | +0.0% | +0.0% | +0.1% | +0.0% | -0.0% |  |  | -0.0% | +0.0% | -0.0% | -0.1% |  |  |  |  | -0.0% | -0.1% |  |  |  |  | +0.0% | +0.0% | +0.0% | +0.0% |  |  |  |  |
| extra-telecom-first | control |  |  |  |  | -0.0% | -0.0% |  |  |  |  | -0.0% | +0.0% |  |  |  |  | +0.0% | +0.0% |  |  |  |  | -0.4% | -0.3% | +0.0% | +0.0% |  |  |  |  |
| extra-name-first | control | +0.0% | +0.0% | -0.0% | +0.0% | +0.0% | -0.0% | +0.0% | -0.0% | -0.0% | +0.0% | +0.0% | -0.0% | -0.1% | -0.0% | -0.0% | -0.0% | +0.0% | +0.1% | +0.0% | +0.0% | -0.1% | -0.0% | -0.0% | +0.0% | +0.0% | +0.0% | +0.1% | -0.0% | +0.0% | -0.0% |
| extra-address-first | control |  | +0.0% | -0.0% |  | +0.0% | +0.0% |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |
| extra-category-first | control | +0.0% | +1.6% | +0.0% | +2.3% | -0.0% | +0.0% | +0.0% | +0.2% | +0.0% | -0.1% | +0.0% | +0.0% | +0.0% | +0.0% | -0.0% | +0.0% | +0.0% | -0.1% | +0.0% | +0.1% | -0.1% | -0.0% |  |  | -0.0% | +0.0% | -0.1% | +0.0% | +0.0% | +0.0% |
| extra-performer-first | control | +0.0% | +0.0% | +0.0% | +0.0% | +0.1% | +0.0% | -0.0% | +0.0% |  |  | -0.0% | +0.0% | +0.0% | +0.0% |  |  | +0.1% | +0.0% | +0.0% | +0.0% | +0.0% | +0.1% |  |  |  |  | +0.0% | -0.0% |  |  |
| extra-note-first | control |  | +0.0% | -0.0% |  | +0.0% | +0.0% | -0.0% | -0.0% |  |  | -0.1% | -0.0% | +0.0% | +0.0% | +0.0% | -0.0% | +0.0% | +0.1% | -0.1% | -0.0% | +0.0% | +0.0% |  |  | +0.1% | -0.0% | +0.1% | -0.0% |  |  |
| extra-extension-first | control |  | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% |  |  |  |  |  |  |  |  | +0.0% | -0.0% | -0.9% | -0.7% |  |  | +0.0% | -0.0% | -0.1% | -0.0% |  |  |  |  |
| entries-reversed | sample | +0.3% | +0.8% | -0.2% | +1.3% | +0.1% | -0.3% | +1.6% | -0.0% | +0.1% | +0.0% | +0.2% | +0.5% | +5.7% | -0.3% | +12.2% | +0.0% | +0.4% | -0.3% | +1.3% | +0.0% | +5.5% | +1.0% | +0.5% | +0.2% | +0.5% | -0.4% | +6.5% | +0.0% | +52.5% | +7.8% |
| entries-shuffled | sample (+content) | +0.8% | +7.2% | +2.0% | +11.9% | +0.0% | -0.2% | +15.9% | +14.7% | +412.7% | +389.4% | +0.1% | +0.3% | +15.0% | +0.1% | +2.8% | +0.0% | +4.1% | +1.8% | +1.5% | +0.1% | +25.0% | +11.5% | +0.1% | +0.2% | +1.0% | +0.1% | +17.5% | +0.5% | +163.3% | +69.6% |
| patient-last | sample | +0.6% | -0.1% | -0.1% | -0.3% | -0.1% | -0.3% | +0.8% | +0.1% | +0.1% | +0.1% | -0.0% | +0.0% | +0.1% | +0.0% | +0.0% | +0.0% | -0.2% | +0.0% | +0.2% | -0.1% | +4.3% | +1.0% | +0.3% | +0.3% | +0.0% | -0.3% | +1.1% | +0.0% | +31.4% | +7.9% |
| patient-first | sample | +0.0% | +0.0% | +0.1% | +0.1% | -0.4% | -0.1% |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |
| refs-urn-uuid | sample (+content) | -1.6% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% |
| refs-absolute | sample | -1.6% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% |
| refs-relative | sample | -1.6% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% |
| refs-display | sample (+content) | +4.3% | +23.0% | +4.1% | +24.5% | +8.6% | +4.0% | +2.8% | +1.3% | +0.9% | +0.6% | +4.2% | +1.2% | +15.4% | +1.1% | +0.5% | +0.4% | +7.7% | +3.2% | +2.9% | +1.4% | +8.8% | +3.5% | +3.5% | +1.5% | +7.3% | +1.9% | +66.7% | +2.0% | +1.6% | +1.0% |
| refs-contained | sample | +1.9% | +12.2% | +1.2% | +12.7% |  |  |  |  |  |  | +7.1% | +2.9% |  |  | +0.6% | +0.1% |  |  | +1.2% | +0.3% |  |  | +2.7% | +0.1% | +2.2% | +0.3% |  |  |  |  |
| ids-uuid | sample (+content) | +1.6% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% |
| ids-numeric | sample (+content) | +0.1% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% |
| ids-absent | sample | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% |
| meta-lastUpdated | sample (+content) | +23.5% | +40.5% | +14.6% | +50.2% | +13.1% | +7.5% | +59.2% | +31.8% | +830.6% | +783.6% | +12.1% | +4.7% | +133.9% | +19.7% | +1.5% | +1.1% | +46.2% | +24.5% | +17.7% | +11.5% | +87.6% | +46.9% | +5.8% | +2.4% | +18.5% | +8.1% | +64.2% | +7.7% | +493.7% | +285.0% |
| meta-versionId | sample (+content) | +7.3% | +10.7% | +3.5% | +11.6% | +4.5% | +2.0% | +11.3% | +5.1% | +75.0% | +70.8% | +4.2% | +1.2% | +30.7% | +3.8% | +0.6% | +0.3% | +12.3% | +5.9% | +5.0% | +3.0% | +22.3% | +11.4% | +2.5% | +0.8% | +5.5% | +1.8% | +20.3% | +2.0% | +55.5% | +30.4% |
| meta-source | sample (+content) | +54.3% | +101.6% | +37.1% | +120.8% | +32.0% | +18.9% | +151.6% | +82.0% | +1866.2% | +1758.6% | +31.4% | +13.1% | +264.1% | +53.7% | +3.7% | +2.9% | +107.7% | +59.4% | +48.2% | +31.3% | +211.0% | +117.7% | +16.5% | +8.5% | +47.6% | +21.9% | +165.3% | +21.1% | +1127.7% | +643.5% |
| meta-profile-versioned | sample (+content) |  | +17.7% | +1.0% | +13.5% | +11.7% | +1.5% | +8.8% | +1.2% | +3.1% | +0.7% | +16.4% | +1.4% | +15.3% | +1.0% | +1.9% | +0.4% | +19.3% | +1.4% | +11.2% | +1.7% | +25.7% | +2.6% | +14.4% | +1.4% | +28.4% | +1.6% | +19.7% | +0.6% |  |  |
| meta-profile-absent | sample |  | +1.7% | -6.2% | +1.1% | +0.1% | -7.3% | +1.7% | -4.5% | -0.0% | -4.4% | +0.7% | -6.1% | +14.3% | -3.9% | -0.1% | -2.9% | +2.3% | -10.0% | +2.1% | -6.1% | +6.0% | -14.1% | +2.2% | -6.3% | +2.5% | -12.9% | +6.7% | -2.8% |  |  |
| meta-profile-us-core | sample (+content) | +10.8% |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  | +8.5% | +3.1% |
| meta-empty | sample | +0.0% |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  | +0.0% | +0.0% |
| date-to-datetime | sample (+content) | +4.9% | +3.8% | +1.4% | +4.7% | +1.0% | +0.5% |  |  |  |  | +0.5% | +0.2% | +1.3% | +0.6% |  |  | +1.7% | +1.0% | +0.9% | +0.6% | +17.0% | +7.6% | +0.8% | +0.8% | +2.8% | +1.3% | +1.1% | +0.3% | +2.8% | +8.2% |
| datetime-to-date | sample | -0.7% | +0.2% | -0.1% | -0.2% | +0.2% | -0.2% | -0.6% | -3.9% | -8.9% | +47.8% |  |  |  |  | -0.1% | -0.1% | -8.7% | -4.8% |  |  |  |  |  |  |  |  |  |  | -35.5% | -23.4% |
| tz-z-to-plus00 | sample | +0.3% | +0.2% | +0.1% | +0.0% | +0.2% | +0.1% |  |  |  |  |  |  |  |  | +0.1% | +0.1% |  |  |  |  |  |  | +0.2% | +0.1% |  |  |  |  |  |  |
| tz-to-utc | sample |  | -0.1% | -0.1% | -0.2% | -0.4% | -0.3% | +1.0% | -0.1% | -0.1% | -0.1% |  |  |  |  |  |  | -1.7% | -0.9% |  |  |  |  |  |  |  |  |  |  | +9.8% | -0.4% |
| tz-to-local-0500 | sample | +0.3% | +0.1% | +0.1% | -0.2% | +0.2% | +0.1% | +0.1% | +0.0% |  |  |  |  |  |  | +0.1% | +0.1% | -1.9% | -1.1% |  |  |  |  | +0.2% | +0.1% |  |  |  |  | +10.6% | -0.9% |
| tz-mixed | sample | +0.5% | +0.5% | +0.1% | +0.0% | +0.6% | +0.2% | +17.3% | +2.8% | +34.8% | +32.9% |  |  |  |  | +0.1% | +0.1% | +0.0% | +0.0% |  |  |  |  | +1.5% | +0.3% |  |  |  |  | +22.2% | +3.3% |
| seconds-added | sample |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |
| fraction-zero | sample | +0.3% | +0.2% | +0.1% | +0.1% | +0.4% | +0.3% | +2.6% | +10.9% | +24.0% | +22.6% |  |  |  |  | +0.0% | +0.0% | +4.8% | +2.6% |  |  |  |  | +0.1% | +0.2% |  |  |  |  | +4.2% | +15.9% |
| fraction-ms | sample (+content) | +1.6% | +1.0% | +0.2% | +0.2% | +1.8% | +0.8% | +34.9% | +26.7% | +251.6% | +237.5% |  |  |  |  | +0.2% | +0.1% | +12.7% | +6.8% |  |  |  |  | +2.3% | +0.6% |  |  |  |  | +47.7% | +39.3% |
| decimal-trailing-zero | sample (+content) |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |
| decimal-extra-digit | sample (+content) | +3.0% | +1.3% | +0.4% | +1.5% |  |  | +15.3% | +8.4% | +77.0% | +72.7% | +1.1% | +0.4% | +130.3% | +7.4% | +0.2% | +0.0% | +5.2% | +2.5% | +2.0% | +1.3% | +8.2% | +4.6% | +0.9% | +0.5% | +0.1% | +0.0% |  |  | +20.3% | +11.8% |
| decimal-exponent | sample |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |
| keys-reversed | sample |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |
| pretty-printed | sample |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |
| narrative-generated | sample (+content) | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% |
| narrative-additional | sample (+content) | +32.8% | +55.2% | +15.5% | +52.7% | +15.7% | +9.3% | +21.3% | +11.1% | +6.9% | +5.7% | +27.8% | +11.1% | +36.3% | +7.0% | +4.3% | +3.6% | +35.9% | +17.9% | +32.3% | +20.8% | +42.9% | +21.8% | +19.9% | +10.1% | +38.1% | +17.5% | +92.7% | +8.1% | +19.5% | +9.8% |
| ext-unknown | sample (+content) | +10.2% | +7.2% | +2.6% | +5.4% | +6.5% | +3.6% | +7.2% | +3.8% | +2.2% | +2.0% | +6.3% | +2.6% | +9.4% | +2.3% | +1.6% | +1.4% | +9.4% | +5.0% | +8.5% | +5.0% | +12.4% | +6.8% | +6.1% | +3.1% | +6.7% | +3.7% | +11.3% | +1.5% | +8.3% | +3.0% |
| ext-unknown-first | control | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | -0.9% | -0.7% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | -0.0% | +0.0% | +0.0% | +0.0% | +0.0% |
| modifier-extension | control | +0.0% | +0.0% | +0.0% | +0.0% | -0.1% | -0.0% | -1.4% | -0.8% | +0.0% | -0.0% | +0.0% | +0.0% | -0.1% | +0.0% | -0.0% | +0.0% | -0.4% | -0.2% | -2.5% | -1.2% | -0.1% | -0.1% | +0.0% | -0.0% | +0.1% | -0.6% | +0.0% | +0.0% | +0.0% | +0.0% |
| primitive-extension | control | +7.0% | +6.7% | +3.8% | +8.4% | +3.7% | +2.7% | +10.3% | +6.9% | +86.3% | +82.0% | +3.9% | +2.2% | +3.3% | +6.8% | +0.7% | +0.7% | +9.2% | +6.7% | +3.4% | +3.0% | +16.9% | +12.8% | +2.6% | +1.6% | +6.0% | +2.8% | +15.1% | +3.1% | +51.6% | +34.5% |
| element-ids | sample (+content) | +20.1% | +155.4% | +34.0% | +177.2% | +53.3% | +18.7% | +349.7% | +185.7% | +915.3% | +863.1% | +119.7% | +14.3% | +752.0% | +164.9% | +2.2% | +1.5% | +119.6% | +54.9% | +30.3% | +34.5% | +118.1% | +75.2% | +82.4% | +34.5% | +75.9% | +20.4% | +630.4% | +37.7% | +467.5% | +265.1% |
| unicode-names | sample (+content) | +0.4% | +0.3% | +0.1% | +0.2% | +0.6% | +0.3% | +0.4% | +0.2% | +0.2% | +0.1% | +0.4% | +0.2% | +0.7% | +0.1% | +0.1% | +0.1% | +0.4% | +0.3% | +0.3% | +0.2% | +0.8% | +0.4% | +0.6% | +0.3% | +0.5% | +0.2% | +1.1% | +0.1% | +0.2% | +0.1% |
| note-escapes | control |  | +0.5% | +0.1% |  | +0.3% | +0.1% | +0.3% | +0.1% |  |  | +0.6% | +0.2% | +0.8% | +0.2% | +0.1% | +0.1% | +0.6% | +0.3% | +0.5% | +0.3% | +0.7% | +0.5% |  |  | +0.6% | +0.3% | -0.1% | -0.2% |  |  |
| bundle-type-swap | sample | +0.0% | +0.2% | -0.0% | +0.0% | +0.3% | +0.0% | +0.4% | +0.0% | +0.2% | +0.0% | +0.3% | -0.0% | +0.5% | +0.0% | +0.1% | +0.0% | +0.4% | +0.0% | +0.4% | +0.0% | +0.5% | +0.0% | +0.4% | -0.0% | +0.3% | -0.0% | +0.9% | +0.0% | +0.2% | +0.0% |
| bundle-searchset | sample (+content) | +13.9% | +10.8% | +4.0% | +7.2% | +9.2% | +5.5% | +13.4% | +7.3% | +54.8% | +51.5% | +10.5% | +4.3% | +16.9% | +4.7% | +3.2% | +2.6% | +13.7% | +7.3% | +10.4% | +6.6% | +27.5% | +13.5% | +10.0% | +5.1% | +10.7% | +4.9% | +24.9% | +3.1% | +69.7% | +27.8% |
| bundle-identifier-added | sample (+content) | +4.8% |  |  |  |  |  | +2.9% | +1.5% | +1.5% | +1.4% | +3.0% | +1.4% | +5.0% | +1.0% | +1.1% | +0.9% | +3.6% | +1.8% | +3.1% | +2.0% | +5.9% | +3.4% | +3.5% | +1.9% | +3.0% | +1.3% | +6.5% | +0.7% | +1.9% | +1.1% |
| bundle-identifier-removed | sample |  | -2.9% | -1.0% | -2.1% | -3.0% | -1.9% |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |
| bundle-timestamp-added | sample (+content) |  |  |  |  |  |  | +1.2% | +0.6% | +0.6% | +0.5% | +1.3% | +0.6% | +2.5% | +0.5% | +0.5% | +0.4% | +1.7% | +0.9% | +1.3% | +0.9% | +2.6% | +1.5% | +1.6% | +0.8% | +1.4% | +0.6% | +2.9% | +0.4% | +0.8% | +0.5% |
| bundle-timestamp-ms | sample (+content) | +0.8% | +1.0% | +0.2% | +0.1% | +1.1% | +0.4% |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  | +0.1% | +0.1% |
| bundle-signature | sample (+content) | +14.2% | +8.0% | +3.0% | +5.0% | +8.4% | +5.6% | +8.2% | +4.6% | +4.1% | +3.9% | +9.4% | +3.9% | +14.5% | +3.6% | +3.1% | +2.6% | +10.7% | +5.7% | +8.8% | +5.9% | +16.9% | +9.7% | +10.4% | +5.4% | +9.0% | +4.1% | +18.1% | +2.4% | +5.6% | +3.2% |
| bundle-meta-lastUpdated | sample (+content) | +1.9% | +1.2% | +0.4% | +0.5% | +1.4% | +0.8% | +1.5% | +0.7% | +0.8% | +0.7% | +1.6% | +0.6% | +2.5% | +0.4% | +0.5% | +0.3% | +2.0% | +1.0% | +1.6% | +0.9% | +2.9% | +1.4% | +1.6% | +0.6% | +1.6% | +0.6% | +3.3% | +0.4% | +0.8% | +0.5% |

## Robust: no cost anywhere

Perturbations that applied somewhere, never failed, and stayed within ±0.5% (and ±8 B per sample on average) in every pack and mode.

- reverse-telecom
- extra-identifier-first
- extra-telecom-first
- extra-name-first
- extra-address-first
- extra-performer-first
- extra-note-first
- patient-first
- tz-z-to-plus00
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
