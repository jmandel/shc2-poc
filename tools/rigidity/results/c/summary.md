# Codec rigidity: c

Codec commit e77f801; seed 20261211; 11285 round trips.

Δ is the card-size change of the perturbed record against its control (same added information in the expected form) where the perturbation has one, otherwise against the unperturbed sample. Card bytes are the packed SHC2 card. `n` counts samples where the perturbation applied and both sides encoded.

## Correctness failures (0)

None: every variant encoded, decoded, and matched its input exactly (member order aside).

## Unperturbed samples

| pack | samples | verbatim B | compact B | compact vs verbatim |
|---|---:|---:|---:|---:|
| a0-baseline | 5 | 2,492 | 1,875 | -24.8% |
| ips-full | 6 | 4,721 | 4,329 | -8.3% |
| ips-eu | 1 | 1,443 | 1,313 | -9.0% |
| adi-polst | 5 | 3,322 | 3,185 | -4.1% |
| bp-smbp | 4 | 2,770 | 2,715 | -2.0% |
| cgm-agp | 5 | 6,360 | 6,326 | -0.5% |
| cied-implant | 4 | 2,370 | 2,370 | +0.0% |
| dental-chart | 4 | 1,561 | 1,570 | +0.6% |
| ecg-strip | 9 | 16,141 | 16,133 | -0.0% |
| eye-exam | 6 | 3,223 | 3,221 | -0.1% |
| genetic-pedigree | 4 | 2,610 | 2,549 | -2.3% |
| growth-chart | 4 | 1,406 | 1,297 | -7.8% |
| insurance-card | 5 | 2,729 | 2,728 | -0.0% |
| oncology-mcode | 5 | 3,069 | 3,068 | -0.0% |
| pgx-cpic | 5 | 1,524 | 1,506 | -1.2% |
| cycle-log | 20 | 20,233 | 20,226 | -0.0% |

## Biggest costs against the control, prepare verbatim

Same information, unexpected form or position: the whole Δ is rigidity.

| perturbation | pack | Δ bytes | Δ % | n | worst sample |
|---|---|---:|---:|---:|---|
| primitive-extension | growth-chart | +47 | +2.9% | 4 | short-stature-endocrine-workup +15 (+3.1%) |
| primitive-extension | ips-eu | +35 | +2.3% | 1 | mikko-virtanen-eu-ips +35 (+2.3%) |
| extra-category-first | ips-eu | +34 | +2.2% | 1 | mikko-virtanen-eu-ips +34 (+2.2%) |
| primitive-extension | dental-chart | +38 | +2.2% | 4 | stage3-periodontitis +11 (+2.1%) |
| primitive-extension | a0-baseline | +54 | +2.0% | 5 | childhood-immunizations-2020 +30 (+3.0%) |
| primitive-extension | ips-full | +95 | +1.9% | 6 | mikko-virtanen-eu-ips +33 (+2.2%) |
| primitive-extension | eye-exam | +62 | +1.7% | 6 | poag-glaucoma-3yr +24 (+2.0%) |
| primitive-extension | pgx-cpic | +30 | +1.7% | 5 | high-risk-multi +7 (+2.1%) |
| extra-category-first | ips-full | +72 | +1.4% | 6 | mikko-virtanen-eu-ips +33 (+2.1%) |
| primitive-extension | cycle-log | +264 | +1.2% | 20 | timestamped +23 (+1.0%) |
| primitive-extension | oncology-mcode | +39 | +1.2% | 5 | breast-cancer-survivorship +13 (+1.8%) |
| note-escapes | growth-chart | +8 | +0.9% | 2 | preterm-catchup-0-to-3y +5 (+1.1%) |
| note-escapes | dental-chart | +14 | +0.9% | 4 | restorative-implants +4 (+0.9%) |
| primitive-extension | insurance-card | +25 | +0.8% | 5 | c4dic-hybrid-shl +6 (+0.6%) |
| primitive-extension | adi-polst | +27 | +0.8% | 5 | full-code-advance-directive +7 (+0.8%) |
| note-escapes | eye-exam | +18 | +0.6% | 4 | normal-tension-glaucoma +5 (+0.6%) |
| note-escapes | oncology-mcode | +18 | +0.6% | 4 | nsclc-egfr-targeted +6 (+0.8%) |
| primitive-extension | cied-implant | +15 | +0.6% | 4 | dual-chamber-pacemaker +4 (+0.6%) |
| note-escapes | cied-implant | +11 | +0.5% | 3 | dual-chamber-pacemaker +4 (+0.6%) |
| note-escapes | genetic-pedigree | +12 | +0.5% | 3 | hcm-cardiomyopathy-family +5 (+0.6%) |
| note-escapes | ips-full | +5 | +0.4% | 2 | ed-trauma-transfer +4 (+0.7%) |
| coding-local-first | ips-full | +23 | +0.3% | 6 | epatient-dave +17 (+1.6%) |
| note-escapes | bp-smbp | +9 | +0.3% | 4 | minimal-7d +3 (+0.6%) |
| primitive-extension | cgm-agp | +20 | +0.3% | 5 | libre-14d +5 (+0.2%) |
| extra-identifier-first | ips-eu | +3 | +0.2% | 1 | mikko-virtanen-eu-ips +3 (+0.2%) |
| note-escapes | adi-polst | +3 | +0.2% | 2 | dnr-comfort-polst +2 (+0.2%) |
| note-escapes | ecg-strip | +25 | +0.2% | 9 | bigeminy +4 (+0.2%) |
| primitive-extension | ecg-strip | +22 | +0.1% | 9 | afib +3 (+0.2%) |
| extra-note-first | growth-chart | +1 | +0.1% | 2 | preterm-catchup-0-to-3y +1 (+0.2%) |
| modifier-extension | a0-baseline | +3 | +0.1% | 5 | childhood-immunizations-2020 +1 (+0.1%) |
| extra-identifier-first | insurance-card | +3 | +0.1% | 5 | c4dic-hybrid-shl +1 (+0.1%) |
| extra-identifier-first | adi-polst | +3 | +0.1% | 5 | dnr-comfort-polst +1 (+0.1%) |
| extra-name-first | genetic-pedigree | +2 | +0.1% | 4 | brca1-hboc-3gen +1 (+0.1%) |
| extra-note-first | eye-exam | +2 | +0.1% | 4 | normal-tension-glaucoma +1 (+0.1%) |
| extra-name-first | pgx-cpic | +1 | +0.1% | 5 | cardio-warfarin +1 (+0.4%) |
| extra-note-first | pgx-cpic | +1 | +0.1% | 4 | cardio-warfarin +1 (+0.3%) |
| extra-address-first | ips-full | +2 | +0.1% | 5 | ed-trauma-transfer +1 (+0.2%) |
| extra-telecom-first | eye-exam | +1 | +0.1% | 3 | post-cataract-va-recovery +1 (+0.2%) |
| coding-local-first | ips-eu | +1 | +0.0% | 1 | mikko-virtanen-eu-ips +1 (+0.0%) |
| extra-name-first | cied-implant | +1 | +0.0% | 4 | icd-abandoned-lead-mri-unsafe +1 (+0.2%) |

## Biggest costs with no added information, prepare verbatim

The perturbation adds no information (or removes some), so any growth is rigidity.

| perturbation | pack | Δ bytes | Δ % | n | worst sample |
|---|---|---:|---:|---:|---|
| cc-text-from-display | pgx-cpic | +5,073 | +332.9% | 5 | high-risk-hybrid-shl +2,155 (+414.4%) |
| decimal-exponent | cgm-agp | +14,193 | +223.2% | 5 | t1d-variable-14d +5,739 (+378.6%) |
| refs-relative | cycle-log | +42,542 | +210.3% | 20 | power-tracker +5,365 (+309.6%) |
| refs-absolute | cycle-log | +42,535 | +210.2% | 20 | power-tracker +5,364 (+309.5%) |
| display-uppercase | ips-eu | +1,327 | +92.0% | 1 | mikko-virtanen-eu-ips +1,327 (+92.0%) |
| refs-absolute | dental-chart | +1,424 | +91.2% | 4 | restorative-implants +499 (+118.5%) |
| refs-relative | dental-chart | +1,423 | +91.2% | 4 | restorative-implants +498 (+118.3%) |
| decimal-exponent | dental-chart | +1,218 | +78.0% | 4 | stage3-periodontitis +679 (+147.3%) |
| display-uppercase | ips-full | +3,653 | +77.4% | 6 | mikko-virtanen-eu-ips +1,324 (+91.5%) |
| display-uppercase | pgx-cpic | +850 | +55.8% | 5 | high-risk-hybrid-shl +285 (+54.8%) |
| display-absent | pgx-cpic | +836 | +54.9% | 5 | high-risk-hybrid-shl +276 (+53.1%) |
| display-lowercase | ips-eu | +763 | +52.9% | 1 | mikko-virtanen-eu-ips +763 (+52.9%) |
| refs-relative | pgx-cpic | +747 | +49.0% | 5 | high-risk-hybrid-shl +215 (+41.3%) |
| display-lowercase | pgx-cpic | +720 | +47.2% | 5 | high-risk-hybrid-shl +220 (+42.3%) |
| decimal-exponent | growth-chart | +654 | +46.5% | 4 | full-childhood-0-to-18y +298 (+69.8%) |
| refs-relative | ips-eu | +656 | +45.5% | 1 | mikko-virtanen-eu-ips +656 (+45.5%) |
| refs-absolute | pgx-cpic | +687 | +45.1% | 5 | high-risk-hybrid-shl +202 (+38.8%) |
| decimal-exponent | cycle-log | +8,954 | +44.7% | 18 | wellness-diary +1,731 (+83.1%) |
| display-lowercase | ips-full | +2,093 | +44.3% | 6 | mikko-virtanen-eu-ips +762 (+52.7%) |
| cc-text-from-display | dental-chart | +672 | +43.0% | 4 | stage3-periodontitis +277 (+60.1%) |
| refs-relative | ips-full | +1,953 | +41.4% | 6 | mikko-virtanen-eu-ips +661 (+45.7%) |
| display-absent | dental-chart | +634 | +40.6% | 4 | stage3-periodontitis +287 (+62.3%) |
| coding-duplicate | pgx-cpic | +614 | +40.3% | 5 | high-risk-hybrid-shl +186 (+35.8%) |
| coding-duplicate | dental-chart | +617 | +39.5% | 4 | stage3-periodontitis +271 (+58.8%) |
| display-absent | ips-eu | +570 | +39.5% | 1 | mikko-virtanen-eu-ips +570 (+39.5%) |
| display-uppercase | insurance-card | +1,075 | +39.4% | 5 | c4dic-hybrid-shl +302 (+33.4%) |
| reverse-entry | ips-eu | +516 | +35.8% | 1 | mikko-virtanen-eu-ips +516 (+35.8%) |
| coding-system-oid | pgx-cpic | +538 | +35.3% | 5 | high-risk-hybrid-shl +181 (+34.8%) |
| display-absent | ips-full | +1,656 | +35.1% | 6 | mikko-virtanen-eu-ips +569 (+39.3%) |
| display-uppercase | dental-chart | +546 | +35.0% | 4 | stage3-periodontitis +241 (+52.3%) |
| tz-mixed | cgm-agp | +2,199 | +34.6% | 5 | libre-14d +761 (+38.7%) |
| decimal-exponent | bp-smbp | +957 | +34.5% | 4 | stage2-90d +431 (+42.7%) |
| display-lowercase | dental-chart | +527 | +33.8% | 4 | stage3-periodontitis +237 (+51.4%) |
| reverse-entry | ips-full | +1,531 | +32.4% | 6 | mikko-virtanen-eu-ips +518 (+35.8%) |
| display-uppercase | cied-implant | +677 | +28.6% | 4 | crt-d-heart-failure +200 (+24.4%) |
| cc-text-absent | pgx-cpic | +422 | +27.7% | 5 | high-risk-hybrid-shl +128 (+24.6%) |
| refs-relative | eye-exam | +889 | +27.6% | 6 | poag-glaucoma-3yr +307 (+28.1%) |
| refs-absolute | eye-exam | +841 | +26.1% | 6 | poag-glaucoma-3yr +307 (+28.1%) |
| fraction-zero | cgm-agp | +1,515 | +23.8% | 5 | libre-14d +518 (+26.4%) |
| cc-text-absent | ips-full | +170 | +23.6% | 1 | epatient-dave +170 (+23.6%) |

## Biggest costs that add information (no control), prepare verbatim

Δ includes the new content itself; read it as the price of that content, high only where it is far above the content's own size.

| perturbation | pack | Δ bytes | Δ % | n | worst sample |
|---|---|---:|---:|---:|---|
| ids-uuid | cgm-agp | +250,433 | +3937.6% | 5 | libre-14d +86,767 (+4415.6%) |
| refs-urn-uuid | cgm-agp | +176,678 | +2778.0% | 5 | libre-14d +61,394 (+3124.4%) |
| ids-uuid | cycle-log | +482,722 | +2385.8% | 20 | power-tracker +61,170 (+3529.7%) |
| meta-source | cgm-agp | +117,992 | +1855.2% | 5 | libre-14d +40,487 (+2060.4%) |
| refs-urn-uuid | cycle-log | +334,338 | +1652.4% | 20 | power-tracker +43,379 (+2503.1%) |
| meta-source | cycle-log | +233,099 | +1152.1% | 20 | power-tracker +29,238 (+1687.1%) |
| meta-lastUpdated | cgm-agp | +52,231 | +821.2% | 5 | libre-14d +18,116 (+921.9%) |
| element-ids | dental-chart | +12,515 | +801.7% | 4 | stage3-periodontitis +3,758 (+815.2%) |
| element-ids | cgm-agp | +47,784 | +751.3% | 5 | libre-14d +16,314 (+830.2%) |
| ids-numeric | cgm-agp | +34,195 | +537.7% | 5 | libre-14d +11,879 (+604.5%) |
| meta-lastUpdated | cycle-log | +102,055 | +504.4% | 20 | power-tracker +13,146 (+758.6%) |
| ids-uuid | dental-chart | +7,719 | +494.5% | 4 | caries-recall +1,990 (+537.8%) |
| coding-local-last | pgx-cpic | +6,611 | +433.8% | 5 | high-risk-hybrid-shl +2,613 (+502.5%) |
| element-ids | cycle-log | +85,048 | +420.3% | 20 | power-tracker +11,952 (+689.7%) |
| refs-urn-uuid | dental-chart | +6,016 | +385.4% | 4 | stage3-periodontitis +1,728 (+374.8%) |
| display-synonym | pgx-cpic | +5,810 | +381.2% | 5 | high-risk-hybrid-shl +2,385 (+458.7%) |
| ids-uuid | growth-chart | +5,066 | +360.3% | 4 | full-childhood-0-to-18y +2,415 (+565.6%) |
| ids-numeric | cycle-log | +67,008 | +331.2% | 20 | power-tracker +8,619 (+497.3%) |
| element-ids | bp-smbp | +9,054 | +326.9% | 4 | stage2-90d +5,400 (+534.7%) |
| element-ids | pgx-cpic | +4,790 | +314.3% | 5 | high-risk-hybrid-shl +1,867 (+359.0%) |
| ids-uuid | pgx-cpic | +4,593 | +301.4% | 5 | high-risk-hybrid-shl +1,607 (+309.0%) |
| ids-uuid | bp-smbp | +7,909 | +285.5% | 4 | stage2-90d +4,494 (+445.0%) |
| coding-local-last | dental-chart | +4,412 | +282.6% | 4 | stage3-periodontitis +1,618 (+351.0%) |
| display-synonym | dental-chart | +4,342 | +278.2% | 4 | stage3-periodontitis +1,323 (+287.0%) |
| meta-source | dental-chart | +4,043 | +259.0% | 4 | restorative-implants +1,061 (+252.0%) |

## Pack × perturbation, prepare verbatim (Δ %)

Blank: did not apply to any sample. `!` marks failures in that cell.

| perturbation | vs | a0-baseline | ips-full | ips-eu | adi-polst | bp-smbp | cgm-agp | cied-implant | dental-chart | ecg-strip | eye-exam | genetic-pedigree | growth-chart | insurance-card | oncology-mcode | pgx-cpic | cycle-log |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| coding-local-first | control | -0.2% | +0.3% | +0.0% | +0.0% | -0.0% | -0.0% | +0.0% | -0.0% | -0.0% | -0.0% | -0.1% | +0.0% | +0.0% | -0.0% | +0.0% | -0.0% |
| coding-local-last | sample (+content) | +12.9% | +52.2% | +50.3% | +21.5% | +25.4% | +2.7% | +49.3% | +282.6% | +2.4% | +33.8% | +31.9% | +25.3% | +37.7% | +49.5% | +433.8% | +18.2% |
| coding-duplicate | sample | +5.1% | +14.3% | +16.8% | +6.0% | +7.1% | +0.7% | +10.3% | +39.5% | +0.5% | +11.9% | +7.4% | +8.5% | +13.4% | +16.7% | +40.3% | +4.2% |
| coding-reversed | sample | -0.2% | +6.7% |  | +0.0% | +1.0% |  | -0.7% | +16.3% |  | -1.1% |  | +3.9% | +0.8% | +0.0% |  |  |
| display-uppercase | sample | +8.3% | +77.4% | +92.0% | +9.8% | +12.0% | +0.4% | +28.6% | +35.0% | +0.7% | +13.8% | +13.5% | +14.4% | +39.4% | +23.6% | +55.8% | +8.3% |
| display-lowercase | sample | +1.8% | +44.3% | +52.9% | +2.6% | +5.3% | +0.5% | +10.3% | +33.8% | +0.5% | +6.7% | +3.2% | +6.2% | +16.2% | +15.9% | +47.2% | +1.4% |
| display-synonym | sample (+content) | +1.5% | +43.0% | +46.4% | +5.7% | +8.9% | +0.7% | +24.3% | +278.2% | +0.5% | +10.7% | +9.0% | +9.0% | +15.0% | +24.0% | +381.2% | +3.2% |
| display-absent | sample | -16.9% | +35.1% | +39.5% | +0.7% | +2.5% | +0.4% | +10.8% | +40.6% | +0.3% | +1.8% | +0.3% | +5.0% | +4.7% | +3.1% | +54.9% | +0.2% |
| display-added | sample (+content) | +2.9% |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |
| cc-text-from-display | sample | +1.0% | +5.6% | +5.5% | +2.0% | +4.1% | +0.5% | +0.6% | +43.0% | +0.1% | +4.8% | +4.2% | +4.5% | +2.8% | +15.6% | +332.9% | +1.2% |
| cc-text-absent | sample |  | +23.6% |  | -9.1% | -2.6% |  | -23.2% | +3.8% | -1.5% | -2.4% | -3.7% | +0.4% | -3.4% | -19.5% | +27.7% | -3.2% |
| coding-version | sample (+content) | +7.3% | +8.7% | +5.8% | +6.4% | +10.2% | +0.6% | +7.3% | +11.3% | +1.4% | +10.0% | +9.2% | +5.3% |  | +22.1% | +203.7% | +4.0% |
| coding-userSelected | sample (+content) | +1.1% | +6.0% | +6.7% | +2.8% | +4.4% | +0.6% | +5.0% | +36.5% | +0.4% | +7.3% | +3.4% | +6.5% | +7.3% | +12.1% | +41.9% | +2.1% |
| coding-system-oid | sample | +1.4% | +4.5% | +3.2% | +2.3% | +4.2% | +0.3% | +3.2% | +11.5% | +0.3% | +3.4% | +3.8% | +3.8% | +0.2% | +8.3% | +35.3% | +3.6% |
| reverse-identifier | sample |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |
| reverse-name | sample |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |
| reverse-telecom | sample |  |  |  | +0.0% |  |  |  |  |  |  |  |  | +0.0% |  |  |  |
| reverse-address | sample |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |
| reverse-component | sample |  | +0.0% | +0.0% |  | +18.4% |  | +0.0% | +8.8% |  | +0.0% | +0.1% |  |  |  | +0.0% | -0.0% |
| reverse-extension | sample |  |  |  |  |  |  |  |  |  |  | +0.8% |  |  | +0.0% |  |  |
| reverse-category | sample |  |  |  | +0.0% |  |  |  |  |  |  | +0.4% |  |  |  | +2.4% |  |
| reverse-performer | sample |  |  |  |  |  |  |  |  |  |  |  | +0.9% |  |  |  |  |
| reverse-note | sample |  |  |  |  |  |  |  |  |  |  | +0.0% |  |  | +0.0% | +3.0% |  |
| reverse-section | sample | +0.2% | +1.1% | +1.5% | -0.1% |  |  |  |  |  |  |  |  |  |  |  |  |
| reverse-entry | sample |  | +32.4% | +35.8% | +0.2% |  |  |  |  |  |  |  |  |  |  |  |  |
| extra-identifier-first | control |  | +0.0% | +0.2% | +0.1% |  | -0.0% | -0.0% |  |  | +0.0% |  |  | +0.1% | -0.0% |  |  |
| extra-telecom-first | control |  |  |  | +0.0% |  |  | +0.0% |  |  | +0.1% |  |  | -0.5% | +0.0% |  |  |
| extra-name-first | control | -0.0% | +0.0% | -0.1% | -0.0% | +0.0% | -0.0% | +0.0% | -0.1% | +0.0% | +0.0% | +0.1% | -0.1% | +0.0% | +0.0% | +0.1% | +0.0% |
| extra-address-first | control |  | +0.1% |  | +0.0% |  |  |  |  |  |  |  |  |  |  |  |  |
| extra-category-first | control | -0.2% | +1.4% | +2.2% | +0.0% | +0.0% | +0.0% | +0.0% | -0.1% | +0.0% | +0.0% | +0.0% | +0.0% |  | -0.0% | +0.0% | +0.0% |
| extra-performer-first | control | -0.1% | +0.0% | -0.1% | +0.0% | +0.0% |  | -0.0% | +0.0% |  | +0.0% | +0.0% | +0.0% |  |  | -0.1% |  |
| extra-note-first | control |  | +0.0% |  | +0.0% | -0.0% |  | +0.0% | -0.1% | +0.0% | +0.1% | -0.0% | +0.1% |  | +0.0% | +0.1% |  |
| extra-extension-first | control |  | +0.0% | +0.0% | +0.0% | +0.0% |  |  |  |  | -0.0% | -1.0% |  | +0.0% | -0.1% |  |  |
| entries-reversed | sample | +0.9% | +1.2% | +1.7% | -0.0% | -0.1% | +0.3% | +0.3% | +5.7% | +12.1% | +1.6% | +1.3% | +4.9% | +0.7% | +0.4% | +5.2% | +9.2% |
| entries-shuffled | sample (+content) | +1.2% | +8.8% | +14.8% | -0.1% | +8.3% | +228.4% | +0.2% | +14.9% | -0.0% | +3.9% | +2.8% | +31.7% | +0.2% | +0.9% | +18.3% | +125.7% |
| patient-last | sample | +0.2% | -0.0% | -0.3% | -0.3% | +0.1% | +0.1% | -0.0% | +0.2% | -0.0% | +0.3% | -0.1% | +0.8% | +0.4% | -0.1% | +0.1% | +2.6% |
| patient-first | sample | +0.0% | -0.0% | +0.1% | -0.5% |  |  |  |  |  |  |  |  |  |  |  |  |
| refs-urn-uuid | sample (+content) | +35.3% | +99.6% | +127.6% | +27.2% | +174.8% | +2778.0% | +27.9% | +385.4% | +3.1% | +117.6% | +45.1% | +220.6% | +13.4% | +45.6% | +170.2% | +1652.4% |
| refs-absolute | sample | -6.3% | +5.7% | +7.4% | +7.6% | +9.9% | +5.6% | +11.3% | +91.2% | +1.6% | +26.1% | +8.0% | +17.1% | +9.6% | +17.1% | +45.1% | +210.2% |
| refs-relative | sample | -6.5% | +41.4% | +45.5% | +7.6% | +10.4% | +5.6% | +11.6% | +91.2% | +1.6% | +27.6% | +8.0% | +18.2% | +9.9% | +19.0% | +49.0% | +210.3% |
| refs-display | sample (+content) | +3.6% | +21.7% | +23.2% | +8.1% | +2.7% | +0.9% | +4.2% | +14.8% | +0.5% | +7.8% | +3.0% | +8.8% | +3.4% | +7.2% | +66.5% | +1.5% |
| refs-contained | sample | -2.4% | +9.6% | +9.6% |  |  |  | +7.1% |  | +0.6% |  | +1.4% |  | +2.5% | +2.2% |  |  |
| ids-uuid | sample (+content) | +63.9% | +168.9% | +203.2% | +57.0% | +285.5% | +3937.6% | +57.9% | +494.5% | +6.7% | +207.6% | +85.4% | +360.3% | +29.2% | +88.5% | +301.4% | +2385.8% |
| ids-numeric | sample (+content) | -2.0% | +19.5% | +24.0% | +10.0% | +36.6% | +537.7% | +9.7% | +104.6% | +1.3% | +34.5% | +10.5% | +46.8% | +5.7% | +14.6% | +40.4% | +331.2% |
| ids-absent | sample | -11.2% | -8.3% | -9.0% | -0.1% | -2.0% | -0.5% | +0.0% | +0.6% | -0.0% | -0.1% | -2.3% | -7.8% | -0.0% | +0.0% | -1.2% | -3.2% |
| meta-lastUpdated | sample (+content) | +17.8% | +36.8% | +45.8% | +12.5% | +57.4% | +821.2% | +12.2% | +130.9% | +1.5% | +47.5% | +17.5% | +79.2% | +5.7% | +18.5% | +61.3% | +504.4% |
| meta-versionId | sample (+content) | +4.8% | +7.9% | +9.1% | +4.1% | +9.6% | +74.5% | +4.2% | +30.2% | +0.5% | +12.4% | +4.6% | +17.2% | +2.3% | +5.2% | +14.2% | +54.0% |
| meta-source | sample (+content) | +41.2% | +92.7% | +109.6% | +30.4% | +145.8% | +1855.2% | +31.5% | +259.0% | +3.7% | +108.7% | +46.9% | +188.8% | +16.5% | +47.2% | +157.0% | +1152.1% |
| meta-profile-versioned | sample (+content) |  | +15.2% | +11.4% | +11.1% | +8.2% | +3.2% | +16.5% | +15.4% | +2.0% | +19.5% | +10.8% | +21.6% | +14.4% | +28.2% | +19.0% |  |
| meta-profile-absent | sample |  | +1.2% | +0.9% | +1.4% | +1.0% | +0.5% | +1.7% | +1.9% | +0.3% | +3.1% | +1.1% | +2.7% | +0.9% | +1.7% | +3.5% |  |
| meta-profile-us-core | sample (+content) | +7.4% |  |  |  |  |  |  |  |  |  |  |  |  |  |  | +6.0% |
| meta-empty | sample | +0.6% |  |  |  |  |  |  |  |  |  |  |  |  |  |  | +2.2% |
| date-to-datetime | sample (+content) | +4.0% | +3.9% | +5.6% | +1.0% |  |  | +0.5% | +1.2% |  | +1.7% | +0.8% | +13.4% | +0.9% | +2.9% | +1.0% | +2.9% |
| datetime-to-date | sample | -0.4% | +0.2% | -0.2% | +0.2% | +0.1% | -8.8% |  |  | -0.1% | -8.8% |  |  |  |  |  | -36.1% |
| tz-z-to-plus00 | sample | +0.2% | +0.1% | +0.1% | +0.1% |  |  |  |  | +0.0% |  |  |  | +0.2% |  |  |  |
| tz-to-utc | sample |  | -0.1% | -0.2% | -0.4% | +1.1% | -0.1% |  |  |  | -1.8% |  |  |  |  |  | +4.6% |
| tz-to-local-0500 | sample | +0.2% | +0.1% | +0.0% | +0.2% | +0.2% |  |  |  | +0.0% | -2.0% |  |  | +0.1% |  |  | +4.4% |
| tz-mixed | sample | +0.5% | +0.4% | +0.0% | +0.6% | +17.2% | +34.6% |  |  | +0.1% | +0.0% |  |  | +1.5% |  |  | +19.4% |
| seconds-added | sample |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |
| fraction-zero | sample | +0.2% | +0.1% | +0.1% | +0.4% | +2.1% | +23.8% |  |  | +0.0% | +4.8% |  |  | +0.1% |  |  | +4.4% |
| fraction-ms | sample (+content) | +1.3% | +1.0% | +0.3% | +1.7% | +34.5% | +250.1% |  |  | +0.2% | +12.8% |  |  | +2.3% |  |  | +45.0% |
| decimal-trailing-zero | sample (+content) | +2.0% | +1.1% | +1.4% |  | +12.1% | +42.5% | +1.1% | +74.4% | +0.1% | +3.1% | +1.7% | +8.9% | +0.5% | +0.1% |  | +19.3% |
| decimal-extra-digit | sample (+content) | +2.2% | +1.2% | +1.5% |  | +14.9% | +76.6% | +1.1% | +136.1% | +0.2% | +5.3% | +2.0% | +7.3% | +0.8% | +0.1% |  | +20.8% |
| decimal-exponent | sample | +17.7% | +10.3% | +9.8% |  | +34.5% | +223.2% | +9.7% | +78.0% |  | +16.4% | +11.6% | +46.5% | +4.7% | +1.9% |  | +44.7% |
| keys-reversed | sample | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% |
| pretty-printed | sample | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% |
| narrative-generated | sample (+content) | +24.6% | +49.8% | +47.3% | +14.4% | +20.7% | +6.7% | +27.8% | +36.1% | +4.3% | +36.2% | +31.4% | +38.9% | +19.9% | +38.1% | +90.8% | +17.2% |
| narrative-additional | sample (+content) | +24.5% | +50.0% | +47.5% | +14.7% | +20.8% | +6.7% | +27.8% | +36.0% | +4.2% | +36.2% | +31.4% | +39.0% | +19.9% | +38.0% | +90.8% | +17.3% |
| ext-unknown | sample (+content) | +6.4% | +5.7% | +4.4% | +6.0% | +6.9% | +2.2% | +6.3% | +9.5% | +1.5% | +9.5% | +8.1% | +11.1% | +6.1% | +6.8% | +10.9% | +5.8% |
| ext-unknown-first | control | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | -1.0% | +0.0% | +0.0% | -0.1% | +0.0% | +0.0% |
| modifier-extension | control | +0.1% | +0.0% | -0.1% | -0.0% | -1.4% | +0.0% | +0.0% | +0.0% | +0.0% | -0.3% | -2.4% | -0.2% | -0.1% | -0.1% | +0.0% | -0.0% |
| primitive-extension | control | +2.0% | +1.9% | +2.3% | +0.8% | -0.6% | +0.3% | +0.6% | +2.2% | +0.1% | +1.7% | -1.1% | +2.9% | +0.8% | +1.2% | +1.7% | +1.2% |
| element-ids | sample (+content) | +11.9% | +48.8% | +63.5% | +16.8% | +326.9% | +751.3% | +33.3% | +801.7% | +1.5% | +82.4% | +24.2% | +97.7% | +37.4% | +39.2% | +314.3% | +420.3% |
| unicode-names | sample (+content) | +0.4% | +0.3% | +0.2% | +0.6% | +0.3% | +0.2% | +0.5% | +0.5% | +0.1% | +0.3% | +0.3% | +0.8% | +0.6% | +0.4% | +1.0% | +0.2% |
| note-escapes | control |  | +0.4% |  | +0.2% | +0.3% |  | +0.5% | +0.9% | +0.2% | +0.6% | +0.5% | +0.9% |  | +0.6% | -0.1% |  |
| bundle-type-swap | sample | -0.0% | +0.2% | +0.0% | +0.2% | +0.4% | +0.1% | +0.3% | +0.6% | +0.1% | +0.4% | +0.3% | +0.6% | +0.4% | +0.3% | +0.7% | +0.2% |
| bundle-searchset | sample (+content) | +5.1% | +4.6% | +2.5% | +5.1% | +5.1% | +2.6% | +6.0% | +9.3% | +1.9% | +6.8% | +5.4% | +10.3% | +6.2% | +5.7% | +11.7% | +3.7% |
| bundle-identifier-added | sample (+content) | +3.7% |  |  |  | +2.7% | +1.4% | +3.0% | +4.8% | +1.0% | +3.4% | +2.9% | +5.3% | +3.3% | +2.9% | +6.0% | +2.0% |
| bundle-identifier-removed | sample |  | -2.8% | -1.9% | -2.9% |  |  |  |  |  |  |  |  |  |  |  |  |
| bundle-timestamp-added | sample (+content) |  |  |  |  | +1.1% | +0.5% | +1.4% | +2.5% | +0.4% | +1.7% | +1.3% | +2.3% | +1.6% | +1.3% | +2.8% | +0.9% |
| bundle-timestamp-ms | sample (+content) | +0.7% | +0.9% | +0.2% | +1.1% |  |  |  |  |  |  |  |  |  |  |  | +0.2% |
| bundle-signature | sample (+content) | +11.1% | +7.5% | +4.5% | +8.2% | +8.1% | +4.1% | +9.4% | +14.4% | +3.1% | +10.8% | +8.6% | +15.7% | +10.4% | +9.1% | +17.8% | +5.8% |
| bundle-meta-lastUpdated | sample (+content) | +1.5% | +1.1% | +0.5% | +1.4% | +1.4% | +0.8% | +1.7% | +2.4% | +0.5% | +2.1% | +1.6% | +2.8% | +1.7% | +1.6% | +3.1% | +0.9% |

## Biggest costs against the control, prepare compact

Same information, unexpected form or position: the whole Δ is rigidity.

| perturbation | pack | Δ bytes | Δ % | n | worst sample |
|---|---|---:|---:|---:|---|
| extra-category-first | ips-eu | +35 | +2.4% | 1 | mikko-virtanen-eu-ips +35 (+2.4%) |
| primitive-extension | growth-chart | +35 | +2.3% | 4 | full-childhood-0-to-18y +11 (+2.4%) |
| primitive-extension | dental-chart | +39 | +2.2% | 4 | stage3-periodontitis +11 (+2.1%) |
| primitive-extension | a0-baseline | +37 | +1.7% | 5 | childhood-immunizations-2020 +19 (+2.3%) |
| primitive-extension | eye-exam | +60 | +1.7% | 6 | poag-glaucoma-3yr +24 (+2.0%) |
| primitive-extension | ips-eu | +22 | +1.6% | 1 | mikko-virtanen-eu-ips +22 (+1.6%) |
| extra-category-first | ips-full | +72 | +1.5% | 6 | mikko-virtanen-eu-ips +33 (+2.3%) |
| primitive-extension | pgx-cpic | +24 | +1.4% | 5 | cardio-warfarin +5 (+1.7%) |
| primitive-extension | cycle-log | +265 | +1.2% | 20 | timestamped +23 (+1.0%) |
| primitive-extension | ips-full | +53 | +1.1% | 6 | mikko-virtanen-eu-ips +21 (+1.5%) |
| primitive-extension | oncology-mcode | +36 | +1.1% | 5 | breast-cancer-survivorship +13 (+1.8%) |
| note-escapes | dental-chart | +14 | +0.9% | 4 | caries-recall +4 (+1.0%) |
| note-escapes | growth-chart | +7 | +0.8% | 2 | preterm-catchup-0-to-3y +5 (+1.2%) |
| primitive-extension | insurance-card | +23 | +0.8% | 5 | c4dic-hybrid-shl +5 (+0.5%) |
| primitive-extension | adi-polst | +26 | +0.8% | 5 | dnr-comfort-polst +6 (+0.6%) |
| primitive-extension | cied-implant | +17 | +0.7% | 4 | leadless-micra +5 (+1.5%) |
| note-escapes | eye-exam | +17 | +0.6% | 4 | normal-tension-glaucoma +5 (+0.6%) |
| note-escapes | oncology-mcode | +17 | +0.6% | 4 | nsclc-egfr-targeted +5 (+0.6%) |
| note-escapes | cied-implant | +12 | +0.6% | 3 | icd-abandoned-lead-mri-unsafe +5 (+0.8%) |
| note-escapes | genetic-pedigree | +13 | +0.5% | 3 | hcm-cardiomyopathy-family +6 (+0.8%) |
| note-escapes | ips-full | +5 | +0.4% | 2 | ed-trauma-transfer +4 (+0.7%) |
| note-escapes | bp-smbp | +11 | +0.4% | 4 | controlled-30d +3 (+0.4%) |
| extra-category-first | a0-baseline | +1 | +0.3% | 1 | lab-bmp-cbc +1 (+0.3%) |
| coding-local-first | ips-full | +23 | +0.3% | 6 | epatient-dave +17 (+1.6%) |
| primitive-extension | cgm-agp | +16 | +0.2% | 5 | libre-7d-exact +4 (+0.2%) |
| note-escapes | adi-polst | +4 | +0.2% | 2 | dnr-comfort-polst +3 (+0.3%) |
| primitive-extension | ecg-strip | +29 | +0.2% | 9 | wearable-6lead-limb +5 (+0.4%) |
| note-escapes | ecg-strip | +27 | +0.2% | 9 | afib +3 (+0.2%) |
| extra-name-first | growth-chart | +2 | +0.2% | 4 | full-childhood-0-to-18y +1 (+0.2%) |
| extra-identifier-first | ips-eu | +2 | +0.1% | 1 | mikko-virtanen-eu-ips +2 (+0.1%) |
| extra-identifier-first | adi-polst | +3 | +0.1% | 5 | dnr-comfort-polst +2 (+0.2%) |
| extra-performer-first | growth-chart | +1 | +0.1% | 3 | full-childhood-0-to-18y +1 (+0.2%) |
| extra-performer-first | ips-eu | +1 | +0.1% | 1 | mikko-virtanen-eu-ips +1 (+0.1%) |
| modifier-extension | growth-chart | +1 | +0.1% | 4 | full-childhood-0-to-18y +1 (+0.2%) |
| extra-note-first | oncology-mcode | +2 | +0.1% | 4 | breast-cancer-survivorship +1 (+0.1%) |
| extra-address-first | adi-polst | +2 | +0.1% | 4 | dnr-comfort-polst +1 (+0.1%) |
| coding-local-first | growth-chart | +1 | +0.1% | 4 | minimal-newborn-6m +1 (+0.6%) |
| ext-unknown-first | eye-exam | +2 | +0.1% | 6 | poag-glaucoma-3yr +1 (+0.1%) |
| coding-local-first | insurance-card | +2 | +0.1% | 5 | c4dic-hybrid-shl +2 (+0.2%) |
| extra-name-first | a0-baseline | +1 | +0.1% | 5 | lab-bmp-cbc +1 (+0.4%) |

## Biggest costs with no added information, prepare compact

The perturbation adds no information (or removes some), so any growth is rigidity.

| perturbation | pack | Δ bytes | Δ % | n | worst sample |
|---|---|---:|---:|---:|---|
| cc-text-from-display | pgx-cpic | +5,052 | +335.5% | 5 | high-risk-hybrid-shl +2,147 (+415.3%) |
| display-uppercase | ips-eu | +1,328 | +101.1% | 1 | mikko-virtanen-eu-ips +1,328 (+101.1%) |
| display-uppercase | ips-full | +3,655 | +84.4% | 6 | mikko-virtanen-eu-ips +1,324 (+100.6%) |
| display-lowercase | ips-eu | +763 | +58.1% | 1 | mikko-virtanen-eu-ips +763 (+58.1%) |
| display-uppercase | pgx-cpic | +833 | +55.3% | 5 | high-risk-hybrid-shl +280 (+54.2%) |
| display-absent | pgx-cpic | +817 | +54.2% | 5 | high-risk-hybrid-shl +270 (+52.2%) |
| display-lowercase | ips-full | +2,098 | +48.5% | 6 | mikko-virtanen-eu-ips +764 (+58.1%) |
| display-lowercase | pgx-cpic | +704 | +46.7% | 5 | high-risk-hybrid-shl +215 (+41.6%) |
| display-absent | dental-chart | +716 | +45.6% | 4 | stage3-periodontitis +337 (+72.3%) |
| coding-duplicate | dental-chart | +688 | +43.8% | 4 | stage3-periodontitis +313 (+67.2%) |
| display-absent | ips-eu | +569 | +43.3% | 1 | mikko-virtanen-eu-ips +569 (+43.3%) |
| cc-text-from-display | dental-chart | +670 | +42.7% | 4 | stage3-periodontitis +281 (+60.3%) |
| coding-duplicate | pgx-cpic | +600 | +39.8% | 5 | high-risk-hybrid-shl +181 (+35.0%) |
| display-uppercase | insurance-card | +1,076 | +39.4% | 5 | c4dic-hybrid-shl +302 (+33.5%) |
| reverse-entry | ips-eu | +517 | +39.4% | 1 | mikko-virtanen-eu-ips +517 (+39.4%) |
| display-uppercase | dental-chart | +610 | +38.9% | 4 | stage3-periodontitis +279 (+59.9%) |
| display-absent | ips-full | +1,655 | +38.2% | 6 | mikko-virtanen-eu-ips +570 (+43.3%) |
| display-lowercase | dental-chart | +593 | +37.8% | 4 | stage3-periodontitis +277 (+59.4%) |
| reverse-entry | ips-full | +1,531 | +35.4% | 6 | mikko-virtanen-eu-ips +517 (+39.3%) |
| tz-mixed | cgm-agp | +2,199 | +34.8% | 5 | libre-14d +760 (+38.8%) |
| coding-system-oid | pgx-cpic | +521 | +34.6% | 5 | high-risk-hybrid-shl +175 (+33.8%) |
| display-uppercase | cied-implant | +676 | +28.5% | 4 | crt-d-heart-failure +200 (+24.4%) |
| cc-text-absent | ips-full | +170 | +24.4% | 1 | epatient-dave +170 (+24.4%) |
| fraction-zero | cgm-agp | +1,515 | +23.9% | 5 | libre-14d +518 (+26.4%) |
| display-uppercase | oncology-mcode | +720 | +23.5% | 5 | mcode-jenny-m-hybrid-shl +288 (+33.3%) |
| tz-mixed | cycle-log | +1,851 | +19.4% | 8 | timestamped +840 (+37.9%) |
| reverse-component | bp-smbp | +508 | +18.7% | 4 | stage2-90d +501 (+50.3%) |
| coding-duplicate | ips-eu | +240 | +18.3% | 1 | mikko-virtanen-eu-ips +240 (+18.3%) |
| coding-reversed | dental-chart | +284 | +18.1% | 4 | stage3-periodontitis +92 (+19.7%) |
| tz-mixed | bp-smbp | +469 | +17.3% | 4 | stage2-90d +257 (+25.8%) |
| coding-duplicate | oncology-mcode | +509 | +16.6% | 5 | mcode-jenny-m-hybrid-shl +132 (+15.3%) |
| display-lowercase | insurance-card | +441 | +16.2% | 5 | c4dic-hybrid-shl +130 (+14.4%) |
| display-lowercase | oncology-mcode | +483 | +15.7% | 5 | mcode-jenny-m-hybrid-shl +158 (+18.3%) |
| cc-text-from-display | oncology-mcode | +479 | +15.6% | 5 | nsclc-egfr-targeted +132 (+17.4%) |
| coding-duplicate | ips-full | +667 | +15.4% | 6 | mikko-virtanen-eu-ips +242 (+18.4%) |
| display-uppercase | growth-chart | +195 | +15.0% | 4 | short-stature-endocrine-workup +68 (+17.6%) |
| display-uppercase | eye-exam | +443 | +13.8% | 6 | poag-glaucoma-3yr +111 (+10.2%) |
| display-uppercase | genetic-pedigree | +346 | +13.6% | 4 | brca1-hboc-3gen +110 (+14.3%) |
| coding-duplicate | insurance-card | +365 | +13.4% | 5 | c4dic-hybrid-shl +108 (+12.0%) |
| entries-reversed | ecg-strip | +1,966 | +12.2% | 9 | wearable-6lead-limb +1,961 (+149.5%) |

## Biggest costs that add information (no control), prepare compact

Δ includes the new content itself; read it as the price of that content, high only where it is far above the content's own size.

| perturbation | pack | Δ bytes | Δ % | n | worst sample |
|---|---|---:|---:|---:|---|
| meta-source | cgm-agp | +117,981 | +1865.0% | 5 | libre-14d +40,481 (+2066.4%) |
| meta-source | cycle-log | +233,104 | +1152.5% | 20 | power-tracker +29,238 (+1687.1%) |
| meta-lastUpdated | cgm-agp | +52,234 | +825.7% | 5 | libre-14d +18,119 (+924.9%) |
| element-ids | dental-chart | +12,265 | +781.2% | 4 | stage3-periodontitis +3,690 (+791.8%) |
| element-ids | cgm-agp | +47,776 | +755.2% | 5 | libre-14d +16,314 (+832.8%) |
| meta-lastUpdated | cycle-log | +102,055 | +504.6% | 20 | power-tracker +13,147 (+758.6%) |
| coding-local-last | pgx-cpic | +6,592 | +437.7% | 5 | high-risk-hybrid-shl +2,606 (+504.1%) |
| element-ids | cycle-log | +85,047 | +420.5% | 20 | power-tracker +11,951 (+689.6%) |
| display-synonym | pgx-cpic | +5,789 | +384.4% | 5 | high-risk-hybrid-shl +2,378 (+460.0%) |
| element-ids | bp-smbp | +9,055 | +333.5% | 4 | stage2-90d +5,400 (+542.2%) |
| coding-local-last | dental-chart | +5,229 | +333.1% | 4 | stage3-periodontitis +1,557 (+334.1%) |
| element-ids | pgx-cpic | +4,765 | +316.4% | 5 | high-risk-hybrid-shl +1,860 (+359.8%) |
| meta-source | dental-chart | +4,157 | +264.8% | 4 | restorative-implants +1,089 (+263.0%) |
| display-synonym | dental-chart | +4,127 | +262.9% | 4 | stage3-periodontitis +1,256 (+269.5%) |
| fraction-ms | cgm-agp | +15,909 | +251.5% | 5 | libre-14d +5,524 (+282.0%) |
| entries-shuffled | cgm-agp | +14,524 | +229.6% | 5 | libre-14d +5,309 (+271.0%) |
| coding-version | pgx-cpic | +3,088 | +205.0% | 5 | high-risk-hybrid-shl +1,291 (+249.7%) |
| meta-source | growth-chart | +2,656 | +204.8% | 4 | full-childhood-0-to-18y +1,232 (+307.2%) |
| meta-source | pgx-cpic | +2,389 | +158.6% | 5 | high-risk-hybrid-shl +828 (+160.2%) |
| meta-source | bp-smbp | +4,038 | +148.7% | 4 | stage2-90d +2,238 (+224.7%) |
| meta-lastUpdated | dental-chart | +2,165 | +137.9% | 4 | restorative-implants +563 (+136.0%) |
| entries-shuffled | cycle-log | +25,433 | +125.7% | 20 | power-tracker +3,616 (+208.7%) |
| meta-source | ips-eu | +1,603 | +122.1% | 1 | mikko-virtanen-eu-ips +1,603 (+122.1%) |
| decimal-extra-digit | dental-chart | +1,891 | +120.4% | 4 | stage3-periodontitis +735 (+157.7%) |
| meta-source | eye-exam | +3,506 | +108.8% | 6 | poag-glaucoma-3yr +1,506 (+137.8%) |

## Pack × perturbation, prepare compact (Δ %)

Blank: did not apply to any sample. `!` marks failures in that cell.

| perturbation | vs | a0-baseline | ips-full | ips-eu | adi-polst | bp-smbp | cgm-agp | cied-implant | dental-chart | ecg-strip | eye-exam | genetic-pedigree | growth-chart | insurance-card | oncology-mcode | pgx-cpic | cycle-log |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| coding-local-first | control | -0.3% | +0.3% | +0.0% | -0.1% | +0.0% | +0.0% | +0.0% | -0.0% | +0.0% | +0.0% | -0.0% | +0.1% | +0.1% | -0.0% | +0.0% | -0.0% |
| coding-local-last | sample (+content) | +17.0% | +57.1% | +55.3% | +22.5% | +26.2% | +2.7% | +49.3% | +333.1% | +2.4% | +33.8% | +32.3% | +27.0% | +37.8% | +49.5% | +437.7% | +18.2% |
| coding-duplicate | sample | +6.4% | +15.4% | +18.3% | +6.2% | +7.5% | +0.7% | +10.3% | +43.8% | +0.5% | +12.0% | +7.3% | +9.0% | +13.4% | +16.6% | +39.8% | +4.2% |
| coding-reversed | sample | +0.0% | +7.5% |  | +0.0% | +1.0% |  | -0.7% | +18.1% |  | -1.1% |  | +2.9% | +0.8% | +0.0% |  |  |
| display-uppercase | sample | +10.8% | +84.4% | +101.1% | +10.0% | +11.8% | +0.4% | +28.5% | +38.9% | +0.8% | +13.8% | +13.6% | +15.0% | +39.4% | +23.5% | +55.3% | +8.3% |
| display-lowercase | sample | +2.9% | +48.5% | +58.1% | +2.7% | +5.6% | +0.5% | +10.2% | +37.8% | +0.5% | +6.7% | +3.1% | +6.5% | +16.2% | +15.7% | +46.7% | +1.4% |
| display-synonym | sample (+content) | +2.0% | +46.8% | +50.9% | +6.0% | +9.5% | +0.6% | +24.3% | +262.9% | +0.5% | +10.7% | +9.0% | +9.4% | +15.0% | +24.1% | +384.4% | +3.2% |
| display-absent | sample | -22.7% | +38.2% | +43.3% | +0.8% | +2.8% | +0.4% | +10.7% | +45.6% | +0.3% | +1.8% | +1.2% | +5.2% | +4.7% | +4.8% | +54.2% | +0.2% |
| display-added | sample (+content) | +3.6% |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |
| cc-text-from-display | sample | +1.4% | +6.1% | +6.1% | +2.2% | +4.3% | +0.5% | +0.6% | +42.7% | +0.1% | +4.8% | +4.2% | +4.8% | +2.8% | +15.6% | +335.5% | +1.2% |
| cc-text-absent | sample |  | +24.4% |  | -9.5% | -4.9% |  | -23.2% | +2.5% | -1.5% | -2.4% | -3.8% | +0.4% | -3.4% | -19.5% | +7.8% | -3.1% |
| coding-version | sample (+content) | +9.7% | +9.4% | +5.9% | +6.6% | +10.5% | +0.6% | +7.3% | +10.6% | +1.5% | +10.1% | +9.3% | +5.4% |  | +22.2% | +205.0% | +3.9% |
| coding-userSelected | sample (+content) | +1.4% | +6.3% | +7.1% | +3.0% | +4.6% | +0.5% | +4.9% | +37.6% | +0.5% | +7.4% | +3.2% | +6.7% | +7.2% | +12.0% | +41.5% | +2.1% |
| coding-system-oid | sample | +2.2% | +4.9% | +3.5% | +2.4% | +4.4% | +0.3% | +3.0% | +11.1% | +0.4% | +3.3% | +3.7% | +3.9% | +0.2% | +8.3% | +34.6% | +3.7% |
| reverse-identifier | sample |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |
| reverse-name | sample |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |
| reverse-telecom | sample |  |  |  | -0.0% |  |  |  |  |  |  |  |  | +0.0% |  |  |  |
| reverse-address | sample |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |
| reverse-component | sample |  | +0.0% | +0.1% |  | +18.7% |  | -0.1% | +8.7% |  | +0.0% | +0.0% |  |  |  | -0.2% | +0.0% |
| reverse-extension | sample |  |  |  |  |  |  |  |  |  |  | +0.7% |  |  | +0.1% |  |  |
| reverse-category | sample |  |  |  | +0.0% |  |  |  |  |  |  | +0.4% |  |  |  | +2.4% |  |
| reverse-performer | sample |  |  |  |  |  |  |  |  |  |  |  | +1.0% |  |  |  |  |
| reverse-note | sample |  |  |  |  |  |  |  |  |  |  | +0.0% |  |  | +0.2% | +2.4% |  |
| reverse-section | sample | +0.2% | +1.3% | +1.4% | -0.0% |  |  |  |  |  |  |  |  |  |  |  |  |
| reverse-entry | sample |  | +35.4% | +39.4% | +0.1% |  |  |  |  |  |  |  |  |  |  |  |  |
| extra-identifier-first | control |  | +0.0% | +0.1% | +0.1% |  | -0.1% | -0.2% |  |  | -0.1% |  |  | +0.0% | +0.0% |  |  |
| extra-telecom-first | control |  |  |  | +0.0% |  |  | -0.0% |  |  | +0.1% |  |  | -0.5% | -0.0% |  |  |
| extra-name-first | control | +0.1% | -0.0% | +0.0% | +0.0% | +0.0% | -0.0% | +0.0% | -0.1% | +0.0% | +0.0% | +0.0% | +0.2% | -0.1% | +0.0% | -0.1% | -0.0% |
| extra-address-first | control |  | +0.0% |  | +0.1% |  |  |  |  |  |  |  |  |  |  |  |  |
| extra-category-first | control | +0.3% | +1.5% | +2.4% | +0.0% | +0.0% | +0.0% | +0.0% | -0.1% | -0.0% | +0.0% | +0.0% | -0.1% |  | -0.1% | -0.1% | +0.0% |
| extra-performer-first | control | +0.0% | +0.0% | +0.1% | +0.0% | +0.0% |  | +0.0% | +0.0% |  | -0.0% | -0.0% | +0.1% |  |  | -0.1% |  |
| extra-note-first | control |  | +0.0% |  | +0.0% | -0.0% |  | +0.0% | +0.0% | +0.0% | +0.0% | -0.1% | +0.0% |  | +0.1% | +0.0% |  |
| extra-extension-first | control |  | +0.0% | +0.0% | +0.0% | +0.0% |  |  |  |  | +0.0% | -1.0% |  | -0.0% | -0.1% |  |  |
| entries-reversed | sample | +1.0% | +1.0% | +1.8% | -0.1% | -0.6% | +0.1% | +0.3% | +5.9% | +12.2% | +1.6% | +1.2% | +3.8% | +0.7% | +0.5% | +4.8% | +9.2% |
| entries-shuffled | sample (+content) | +1.6% | +7.6% | +13.1% | -0.1% | +8.3% | +229.6% | +0.2% | +14.8% | +0.0% | +4.1% | +1.5% | +25.4% | +0.2% | +1.0% | +15.8% | +125.7% |
| patient-last | sample | +0.3% | -0.0% | -0.3% | -0.3% | +0.1% | +0.1% | -0.1% | +0.2% | +0.0% | +0.3% | -0.1% | +0.9% | +0.4% | -0.1% | -0.2% | +2.6% |
| patient-first | sample | +0.2% | +0.1% | +0.1% | -0.5% |  |  |  |  |  |  |  |  |  |  |  |  |
| refs-urn-uuid | sample (+content) | -2.1% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% |
| refs-absolute | sample | -2.1% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% |
| refs-relative | sample | -2.1% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% |
| refs-display | sample (+content) | +4.7% | +23.2% | +24.8% | +8.5% | +2.8% | +0.8% | +4.1% | +14.9% | +0.6% | +7.9% | +2.8% | +8.6% | +3.4% | +7.3% | +66.2% | +1.5% |
| refs-contained | sample | +1.9% | +12.2% | +12.2% |  |  |  | +7.0% |  | +0.6% |  | +1.3% |  | +2.7% | +2.3% |  |  |
| ids-uuid | sample (+content) | +1.3% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% |
| ids-numeric | sample (+content) | -0.3% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% |
| ids-absent | sample | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% |
| meta-lastUpdated | sample (+content) | +24.8% | +41.4% | +51.5% | +13.2% | +58.6% | +825.7% | +12.2% | +137.9% | +1.5% | +47.5% | +18.0% | +86.6% | +5.8% | +18.7% | +62.2% | +504.6% |
| meta-versionId | sample (+content) | +7.6% | +10.8% | +11.7% | +4.5% | +9.9% | +74.9% | +4.3% | +32.5% | +0.6% | +12.4% | +4.9% | +19.0% | +2.4% | +5.2% | +14.3% | +54.0% |
| meta-source | sample (+content) | +56.4% | +102.7% | +122.1% | +32.0% | +148.7% | +1865.0% | +31.5% | +264.8% | +3.7% | +108.8% | +48.2% | +204.8% | +16.5% | +47.2% | +158.6% | +1152.5% |
| meta-profile-versioned | sample (+content) |  | +17.9% | +13.6% | +11.4% | +8.4% | +3.1% | +16.4% | +14.5% | +1.9% | +19.6% | +11.2% | +23.9% | +14.6% | +28.3% | +19.2% |  |
| meta-profile-absent | sample |  | +0.3% | +0.2% | -0.3% | +0.3% | -0.0% | +0.1% | -1.0% | -0.0% | +0.4% | +0.5% | +0.6% | +0.3% | +0.4% | +0.7% |  |
| meta-profile-us-core | sample (+content) | +11.1% |  |  |  |  |  |  |  |  |  |  |  |  |  |  | +6.0% |
| meta-empty | sample | +0.0% |  |  |  |  |  |  |  |  |  |  |  |  |  |  | +0.0% |
| date-to-datetime | sample (+content) | +5.1% | +4.4% | +6.2% | +1.0% |  |  | +0.5% | +1.2% |  | +1.7% | +0.8% | +14.3% | +0.8% | +3.0% | +0.9% | +2.9% |
| datetime-to-date | sample | -0.6% | +0.2% | -0.2% | +0.2% | -0.6% | -8.9% |  |  | -0.1% | -8.8% |  |  |  |  |  | -36.1% |
| tz-z-to-plus00 | sample | +0.3% | +0.1% | +0.1% | +0.1% |  |  |  |  | +0.1% |  |  |  | +0.1% |  |  |  |
| tz-to-utc | sample |  | -0.2% | -0.2% | -0.4% | +0.8% | -0.1% |  |  |  | -1.8% |  |  |  |  |  | +4.6% |
| tz-to-local-0500 | sample | +0.3% | +0.1% | -0.1% | +0.1% | +0.2% |  |  |  | +0.1% | -1.9% |  |  | +0.2% |  |  | +4.4% |
| tz-mixed | sample | +0.6% | +0.5% | +0.0% | +0.6% | +17.3% | +34.8% |  |  | +0.1% | +0.0% |  |  | +1.4% |  |  | +19.4% |
| seconds-added | sample |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |
| fraction-zero | sample | +0.4% | +0.2% | +0.1% | +0.3% | +2.2% | +23.9% |  |  | +0.0% | +4.9% |  |  | +0.2% |  |  | +4.4% |
| fraction-ms | sample (+content) | +1.7% | +1.1% | +0.2% | +1.9% | +34.6% | +251.5% |  |  | +0.2% | +12.8% |  |  | +2.3% |  |  | +45.0% |
| decimal-trailing-zero | sample (+content) |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |
| decimal-extra-digit | sample (+content) | +3.4% | +1.3% | +1.6% |  | +15.2% | +76.9% | +1.1% | +120.4% | +0.2% | +5.3% | +2.0% | +8.0% | +0.9% | +0.1% |  | +20.9% |
| decimal-exponent | sample |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |
| keys-reversed | sample |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |
| pretty-printed | sample |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |
| narrative-generated | sample (+content) | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% |
| narrative-additional | sample (+content) | +33.9% | +55.8% | +53.2% | +15.7% | +21.3% | +6.8% | +27.8% | +35.0% | +4.3% | +36.3% | +32.3% | +42.6% | +20.0% | +38.1% | +91.7% | +17.3% |
| ext-unknown | sample (+content) | +10.5% | +7.3% | +5.5% | +6.5% | +7.1% | +2.2% | +6.2% | +9.2% | +1.6% | +9.4% | +8.5% | +12.3% | +6.1% | +6.9% | +11.1% | +5.8% |
| ext-unknown-first | control | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.1% | -0.9% | +0.0% | +0.0% | -0.2% | +0.0% | +0.0% |
| modifier-extension | control | +0.0% | +0.0% | +0.0% | +0.0% | -1.5% | +0.0% | +0.0% | -0.1% | -0.0% | -0.3% | -2.5% | +0.1% | -0.2% | -0.0% | +0.0% | -0.0% |
| primitive-extension | control | +1.7% | +1.1% | +1.6% | +0.8% | -0.6% | +0.2% | +0.7% | +2.2% | +0.2% | +1.7% | -1.3% | +2.3% | +0.8% | +1.1% | +1.4% | +1.2% |
| element-ids | sample (+content) | +15.7% | +53.5% | +69.9% | +17.5% | +333.5% | +755.2% | +33.2% | +781.2% | +1.6% | +82.6% | +24.6% | +104.6% | +37.5% | +39.3% | +316.4% | +420.5% |
| unicode-names | sample (+content) | +0.5% | +0.3% | +0.2% | +0.6% | +0.3% | +0.2% | +0.4% | +0.6% | +0.1% | +0.4% | +0.3% | +0.8% | +0.6% | +0.4% | +0.8% | +0.2% |
| note-escapes | control |  | +0.4% |  | +0.2% | +0.4% |  | +0.6% | +0.9% | +0.2% | +0.6% | +0.5% | +0.8% |  | +0.6% | -0.1% |  |
| bundle-type-swap | sample | +0.0% | +0.3% | +0.1% | +0.3% | +0.3% | +0.2% | +0.3% | +0.6% | +0.2% | +0.4% | +0.3% | +0.5% | +0.4% | +0.3% | +0.6% | +0.2% |
| bundle-searchset | sample (+content) | +7.1% | +5.1% | +2.7% | +5.2% | +5.3% | +2.6% | +6.0% | +9.4% | +2.0% | +6.8% | +5.4% | +11.1% | +6.3% | +5.8% | +11.7% | +3.7% |
| bundle-identifier-added | sample (+content) | +5.0% |  |  |  | +2.7% | +1.4% | +3.0% | +4.8% | +1.1% | +3.4% | +2.9% | +5.8% | +3.4% | +2.9% | +5.9% | +2.0% |
| bundle-identifier-removed | sample |  | -3.0% | -2.1% | -3.0% |  |  |  |  |  |  |  |  |  |  |  |  |
| bundle-timestamp-added | sample (+content) |  |  |  |  | +1.1% | +0.6% | +1.3% | +2.5% | +0.5% | +1.8% | +1.3% | +2.5% | +1.6% | +1.4% | +2.6% | +0.9% |
| bundle-timestamp-ms | sample (+content) | +1.0% | +1.0% | +0.2% | +1.2% |  |  |  |  |  |  |  |  |  |  |  | +0.1% |
| bundle-signature | sample (+content) | +14.7% | +8.2% | +5.0% | +8.5% | +8.3% | +4.1% | +9.5% | +14.3% | +3.1% | +10.8% | +8.8% | +16.9% | +10.4% | +9.1% | +17.9% | +5.8% |
| bundle-meta-lastUpdated | sample (+content) | +2.2% | +1.3% | +0.6% | +1.5% | +1.4% | +0.8% | +1.6% | +2.6% | +0.5% | +2.1% | +1.6% | +2.9% | +1.7% | +1.6% | +3.0% | +0.9% |

## Robust: no cost anywhere

Perturbations that applied somewhere, never failed, and stayed within ±0.5% (and ±8 B per sample on average) in every pack and mode.

- coding-local-first
- reverse-telecom
- extra-identifier-first
- extra-telecom-first
- extra-name-first
- extra-address-first
- extra-performer-first
- extra-note-first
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
