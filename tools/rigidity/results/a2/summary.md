# Codec rigidity: a2

Codec commit 306bfd6; seed 20261211; 11285 round trips.

Δ is the card-size change of the perturbed record against its control (same added information in the expected form) where the perturbation has one, otherwise against the unperturbed sample. Card bytes are the packed SHC2 card. `n` counts samples where the perturbation applied and both sides encoded.

## Correctness failures (0)

None: every variant encoded, decoded, and matched its input exactly (member order aside).

## Unperturbed samples

| pack | samples | verbatim B | compact B | compact vs verbatim |
|---|---:|---:|---:|---:|
| a0-baseline | 5 | 2,670 | 1,879 | -29.6% |
| ips-full | 6 | 4,740 | 4,350 | -8.2% |
| ips-eu | 1 | 1,446 | 1,317 | -8.9% |
| adi-polst | 5 | 3,326 | 3,187 | -4.2% |
| bp-smbp | 4 | 2,771 | 2,715 | -2.0% |
| cgm-agp | 5 | 6,360 | 6,324 | -0.6% |
| cied-implant | 4 | 2,373 | 2,373 | +0.0% |
| dental-chart | 4 | 2,498 | 1,541 | -38.3% |
| ecg-strip | 9 | 16,139 | 16,138 | -0.0% |
| eye-exam | 6 | 3,231 | 3,230 | -0.0% |
| genetic-pedigree | 4 | 2,609 | 2,546 | -2.4% |
| growth-chart | 4 | 1,399 | 1,284 | -8.2% |
| insurance-card | 5 | 2,736 | 2,734 | -0.1% |
| oncology-mcode | 5 | 3,064 | 3,069 | +0.2% |
| pgx-cpic | 5 | 1,510 | 1,500 | -0.7% |
| cycle-log | 20 | 20,293 | 20,287 | -0.0% |

## Biggest costs against the control, prepare verbatim

Same information, unexpected form or position: the whole Δ is rigidity.

| perturbation | pack | Δ bytes | Δ % | n | worst sample |
|---|---|---:|---:|---:|---|
| primitive-extension | growth-chart | +47 | +2.9% | 4 | short-stature-endocrine-workup +15 (+3.1%) |
| extra-category-first | ips-eu | +35 | +2.2% | 1 | mikko-virtanen-eu-ips +35 (+2.2%) |
| primitive-extension | ips-eu | +32 | +2.1% | 1 | mikko-virtanen-eu-ips +32 (+2.1%) |
| primitive-extension | a0-baseline | +55 | +1.9% | 5 | childhood-immunizations-2020 +30 (+2.8%) |
| primitive-extension | ips-full | +94 | +1.9% | 6 | mikko-virtanen-eu-ips +34 (+2.2%) |
| primitive-extension | dental-chart | +44 | +1.6% | 4 | caries-recall +14 (+2.1%) |
| primitive-extension | eye-exam | +56 | +1.6% | 6 | poag-glaucoma-3yr +24 (+2.0%) |
| primitive-extension | pgx-cpic | +27 | +1.5% | 5 | oncology-immuno +7 (+2.3%) |
| extra-category-first | ips-full | +73 | +1.4% | 6 | mikko-virtanen-eu-ips +34 (+2.2%) |
| primitive-extension | cycle-log | +268 | +1.2% | 20 | timestamped +24 (+1.0%) |
| primitive-extension | oncology-mcode | +37 | +1.1% | 5 | breast-cancer-survivorship +13 (+1.8%) |
| primitive-extension | insurance-card | +24 | +0.8% | 5 | c4dic-hybrid-shl +5 (+0.5%) |
| primitive-extension | adi-polst | +27 | +0.8% | 5 | dnr-comfort-polst +7 (+0.6%) |
| note-escapes | growth-chart | +6 | +0.7% | 2 | preterm-catchup-0-to-3y +4 (+0.9%) |
| note-escapes | oncology-mcode | +20 | +0.7% | 4 | nsclc-egfr-targeted +7 (+0.9%) |
| note-escapes | eye-exam | +18 | +0.6% | 4 | normal-tension-glaucoma +5 (+0.6%) |
| primitive-extension | cied-implant | +14 | +0.5% | 4 | crt-d-heart-failure +4 (+0.5%) |
| note-escapes | cied-implant | +11 | +0.5% | 3 | icd-abandoned-lead-mri-unsafe +5 (+0.8%) |
| note-escapes | genetic-pedigree | +12 | +0.5% | 3 | hcm-cardiomyopathy-family +5 (+0.6%) |
| note-escapes | dental-chart | +12 | +0.5% | 4 | caries-recall +3 (+0.5%) |
| coding-local-first | ips-full | +25 | +0.3% | 6 | epatient-dave +18 (+1.6%) |
| note-escapes | bp-smbp | +9 | +0.3% | 4 | stage2-90d +3 (+0.3%) |
| note-escapes | ips-full | +4 | +0.3% | 2 | ed-trauma-transfer +4 (+0.7%) |
| note-escapes | adi-polst | +5 | +0.3% | 2 | dnr-comfort-polst +3 (+0.3%) |
| primitive-extension | cgm-agp | +18 | +0.3% | 5 | clinic-3d-compact +4 (+0.7%) |
| primitive-extension | ecg-strip | +23 | +0.1% | 9 | wearable-6lead-limb +4 (+0.3%) |
| extra-identifier-first | ips-eu | +2 | +0.1% | 1 | mikko-virtanen-eu-ips +2 (+0.1%) |
| note-escapes | ecg-strip | +18 | +0.1% | 9 | wearable-6lead-limb +3 (+0.2%) |
| extra-category-first | eye-exam | +3 | +0.1% | 6 | post-cataract-va-recovery +2 (+0.3%) |
| extra-name-first | dental-chart | +2 | +0.1% | 4 | caries-recall +1 (+0.2%) |
| extra-performer-first | growth-chart | +1 | +0.1% | 3 | short-stature-endocrine-workup +1 (+0.2%) |
| modifier-extension | ips-eu | +1 | +0.1% | 1 | mikko-virtanen-eu-ips +1 (+0.1%) |
| coding-local-first | oncology-mcode | +3 | +0.1% | 5 | colorectal-msi-h-immunotherapy +1 (+0.1%) |
| extra-category-first | growth-chart | +1 | +0.1% | 4 | minimal-newborn-6m +1 (+0.6%) |
| extra-performer-first | pgx-cpic | +1 | +0.1% | 5 | all-normal-14 +1 (+0.4%) |
| coding-local-first | adi-polst | +2 | +0.0% | 5 | full-code-advance-directive +1 (+0.1%) |
| extra-category-first | cycle-log | +2 | +0.0% | 4 | vitals-follow-up +1 (+0.1%) |
| extra-identifier-first | eye-exam | +1 | +0.0% | 3 | normal-tension-glaucoma +1 (+0.1%) |
| modifier-extension | cied-implant | +1 | +0.0% | 4 | dual-chamber-pacemaker +1 (+0.1%) |
| extra-note-first | dental-chart | +1 | +0.0% | 4 | healthy-adult +1 (+0.2%) |

## Biggest costs with no added information, prepare verbatim

The perturbation adds no information (or removes some), so any growth is rigidity.

| perturbation | pack | Δ bytes | Δ % | n | worst sample |
|---|---|---:|---:|---:|---|
| display-uppercase | pgx-cpic | +6,019 | +398.6% | 5 | high-risk-hybrid-shl +2,468 (+476.4%) |
| coding-duplicate | pgx-cpic | +5,605 | +371.2% | 5 | high-risk-hybrid-shl +2,315 (+446.9%) |
| display-lowercase | pgx-cpic | +5,470 | +362.3% | 5 | high-risk-hybrid-shl +2,269 (+438.0%) |
| display-absent | pgx-cpic | +5,378 | +356.2% | 5 | high-risk-hybrid-shl +2,243 (+433.0%) |
| cc-text-from-display | pgx-cpic | +5,083 | +336.6% | 5 | high-risk-hybrid-shl +2,156 (+416.2%) |
| refs-relative | cgm-agp | +21,247 | +334.1% | 5 | libre-14d +7,195 (+366.2%) |
| refs-absolute | cgm-agp | +21,232 | +333.8% | 5 | libre-14d +7,193 (+366.1%) |
| decimal-exponent | cgm-agp | +14,194 | +223.2% | 5 | t1d-variable-14d +5,739 (+378.6%) |
| refs-absolute | cycle-log | +42,543 | +209.6% | 20 | power-tracker +5,365 (+309.0%) |
| refs-relative | cycle-log | +42,543 | +209.6% | 20 | power-tracker +5,365 (+309.0%) |
| coding-system-oid | pgx-cpic | +2,903 | +192.3% | 5 | high-risk-hybrid-shl +1,226 (+236.7%) |
| display-uppercase | dental-chart | +3,361 | +134.5% | 4 | stage3-periodontitis +1,063 (+149.5%) |
| coding-duplicate | dental-chart | +3,138 | +125.6% | 4 | stage3-periodontitis +1,011 (+142.2%) |
| display-lowercase | dental-chart | +2,793 | +111.8% | 4 | stage3-periodontitis +915 (+128.7%) |
| coding-system-oid | dental-chart | +2,336 | +93.5% | 4 | stage3-periodontitis +817 (+114.9%) |
| display-uppercase | ips-eu | +1,329 | +91.9% | 1 | mikko-virtanen-eu-ips +1,329 (+91.9%) |
| display-uppercase | ips-full | +3,655 | +77.1% | 6 | mikko-virtanen-eu-ips +1,325 (+91.4%) |
| refs-relative | ips-eu | +994 | +68.7% | 1 | mikko-virtanen-eu-ips +994 (+68.7%) |
| coding-reversed | dental-chart | +1,673 | +67.0% | 4 | caries-recall +446 (+73.8%) |
| refs-relative | ips-full | +2,968 | +62.6% | 6 | mikko-virtanen-eu-ips +997 (+68.8%) |
| refs-relative | pgx-cpic | +875 | +57.9% | 5 | high-risk-hybrid-shl +271 (+52.3%) |
| refs-absolute | pgx-cpic | +853 | +56.5% | 5 | high-risk-hybrid-shl +266 (+51.4%) |
| display-lowercase | ips-eu | +765 | +52.9% | 1 | mikko-virtanen-eu-ips +765 (+52.9%) |
| refs-absolute | dental-chart | +1,233 | +49.4% | 4 | restorative-implants +435 (+64.4%) |
| refs-relative | dental-chart | +1,233 | +49.4% | 4 | restorative-implants +435 (+64.4%) |
| display-absent | dental-chart | +1,195 | +47.8% | 4 | stage3-periodontitis +622 (+87.5%) |
| decimal-exponent | growth-chart | +658 | +47.0% | 4 | full-childhood-0-to-18y +299 (+71.0%) |
| refs-relative | growth-chart | +651 | +46.5% | 4 | full-childhood-0-to-18y +290 (+68.9%) |
| refs-absolute | growth-chart | +639 | +45.7% | 4 | full-childhood-0-to-18y +287 (+68.2%) |
| decimal-exponent | cycle-log | +8,942 | +44.5% | 18 | wellness-diary +1,729 (+82.9%) |
| display-lowercase | ips-full | +2,095 | +44.2% | 6 | mikko-virtanen-eu-ips +763 (+52.6%) |
| display-uppercase | insurance-card | +1,082 | +39.5% | 5 | c4dic-hybrid-shl +303 (+33.5%) |
| display-absent | ips-eu | +570 | +39.4% | 1 | mikko-virtanen-eu-ips +570 (+39.4%) |
| cc-text-absent | pgx-cpic | +583 | +38.6% | 5 | high-risk-hybrid-shl +199 (+38.4%) |
| decimal-exponent | dental-chart | +909 | +36.4% | 4 | stage3-periodontitis +489 (+68.8%) |
| reverse-entry | ips-eu | +515 | +35.6% | 1 | mikko-virtanen-eu-ips +515 (+35.6%) |
| display-absent | ips-full | +1,654 | +34.9% | 6 | mikko-virtanen-eu-ips +569 (+39.2%) |
| tz-mixed | cgm-agp | +2,199 | +34.6% | 5 | libre-14d +760 (+38.7%) |
| decimal-exponent | bp-smbp | +956 | +34.5% | 4 | stage2-90d +430 (+42.5%) |
| display-uppercase | oncology-mcode | +1,052 | +34.3% | 5 | mcode-jenny-m-hybrid-shl +351 (+40.6%) |

## Biggest costs that add information (no control), prepare verbatim

Δ includes the new content itself; read it as the price of that content, high only where it is far above the content's own size.

| perturbation | pack | Δ bytes | Δ % | n | worst sample |
|---|---|---:|---:|---:|---|
| ids-uuid | cgm-agp | +250,478 | +3938.3% | 5 | libre-14d +86,778 (+4416.2%) |
| refs-urn-uuid | cgm-agp | +176,662 | +2777.7% | 5 | libre-14d +61,392 (+3124.3%) |
| ids-uuid | cycle-log | +482,717 | +2378.7% | 20 | power-tracker +61,174 (+3523.8%) |
| meta-source | cgm-agp | +117,980 | +1855.0% | 5 | libre-14d +40,481 (+2060.1%) |
| refs-urn-uuid | cycle-log | +334,326 | +1647.5% | 20 | power-tracker +43,379 (+2498.8%) |
| meta-source | cycle-log | +233,090 | +1148.6% | 20 | power-tracker +29,236 (+1684.1%) |
| meta-lastUpdated | cgm-agp | +52,233 | +821.3% | 5 | libre-14d +18,120 (+922.1%) |
| element-ids | cgm-agp | +47,784 | +751.3% | 5 | libre-14d +16,317 (+830.4%) |
| element-ids | pgx-cpic | +9,010 | +596.7% | 5 | high-risk-hybrid-shl +3,702 (+714.7%) |
| ids-numeric | cgm-agp | +34,196 | +537.7% | 5 | libre-14d +11,879 (+604.5%) |
| meta-lastUpdated | cycle-log | +102,038 | +502.8% | 20 | power-tracker +13,148 (+757.4%) |
| element-ids | dental-chart | +11,390 | +456.0% | 4 | stage3-periodontitis +3,252 (+457.4%) |
| coding-local-last | pgx-cpic | +6,621 | +438.5% | 5 | high-risk-hybrid-shl +2,614 (+504.6%) |
| element-ids | cycle-log | +85,021 | +419.0% | 20 | power-tracker +11,949 (+688.3%) |
| display-synonym | pgx-cpic | +5,821 | +385.5% | 5 | high-risk-hybrid-shl +2,387 (+460.8%) |
| ids-uuid | growth-chart | +5,064 | +362.0% | 4 | full-childhood-0-to-18y +2,415 (+573.6%) |
| coding-userSelected | pgx-cpic | +5,321 | +352.4% | 5 | high-risk-hybrid-shl +2,206 (+425.9%) |
| ids-numeric | cycle-log | +67,007 | +330.2% | 20 | power-tracker +8,621 (+496.6%) |
| element-ids | bp-smbp | +9,065 | +327.1% | 4 | stage2-90d +5,401 (+534.2%) |
| ids-uuid | pgx-cpic | +4,607 | +305.1% | 5 | high-risk-hybrid-shl +1,610 (+310.8%) |
| ids-uuid | bp-smbp | +7,912 | +285.5% | 4 | stage2-90d +4,494 (+444.5%) |
| ids-uuid | dental-chart | +6,804 | +272.4% | 4 | caries-recall +1,762 (+291.7%) |
| fraction-ms | cgm-agp | +15,909 | +250.1% | 5 | libre-14d +5,524 (+281.1%) |
| entries-shuffled | cgm-agp | +14,526 | +228.4% | 5 | libre-14d +5,310 (+270.2%) |
| refs-urn-uuid | growth-chart | +3,102 | +221.7% | 4 | full-childhood-0-to-18y +1,542 (+366.3%) |

## Pack × perturbation, prepare verbatim (Δ %)

Blank: did not apply to any sample. `!` marks failures in that cell.

| perturbation | vs | a0-baseline | ips-full | ips-eu | adi-polst | bp-smbp | cgm-agp | cied-implant | dental-chart | ecg-strip | eye-exam | genetic-pedigree | growth-chart | insurance-card | oncology-mcode | pgx-cpic | cycle-log |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| coding-local-first | control | -0.2% | +0.3% | +0.0% | +0.0% | -0.0% | +0.0% | +0.0% | +0.0% | -0.0% | -0.1% | +0.0% | -0.1% | -0.0% | +0.1% | -0.0% | -0.0% |
| coding-local-last | sample (+content) | +12.2% | +52.0% | +50.3% | +21.4% | +25.8% | +2.7% | +49.2% | +181.7% | +2.4% | +33.8% | +31.9% | +26.8% | +37.6% | +49.6% | +438.5% | +18.1% |
| coding-duplicate | sample | +4.9% | +14.3% | +16.9% | +5.9% | +9.3% | +0.7% | +17.2% | +125.6% | +0.6% | +11.9% | +10.6% | +10.0% | +13.3% | +24.1% | +371.2% | +4.2% |
| coding-reversed | sample | +0.0% | +6.7% |  | +0.0% | +1.0% |  | -0.6% | +67.0% |  | -1.1% |  | +3.9% | +0.7% | +0.0% |  |  |
| display-uppercase | sample | +7.7% | +77.1% | +91.9% | +9.9% | +16.2% | +0.4% | +33.6% | +134.5% | +0.9% | +18.0% | +18.3% | +20.1% | +39.5% | +34.3% | +398.6% | +8.3% |
| display-lowercase | sample | +1.8% | +44.2% | +52.9% | +2.6% | +7.7% | +0.5% | +15.8% | +111.8% | +0.5% | +6.7% | +5.8% | +7.6% | +16.1% | +21.7% | +362.3% | +1.3% |
| display-synonym | sample (+content) | +1.5% | +42.8% | +46.3% | +5.7% | +9.5% | +0.6% | +24.4% | +138.0% | +0.5% | +10.6% | +9.1% | +10.4% | +15.0% | +24.2% | +385.5% | +3.2% |
| display-absent | sample | -15.9% | +34.9% | +39.4% | +0.7% | +2.9% | +0.4% | +13.4% | +47.8% | +0.2% | +2.0% | +0.3% | +6.6% | +4.8% | +3.3% | +356.2% | +0.2% |
| display-added | sample (+content) | +2.7% |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |
| cc-text-from-display | sample | +1.0% | +5.6% | +5.5% | +2.1% | +4.4% | +0.5% | +0.6% | +26.7% | +0.1% | +4.8% | +4.3% | +6.0% | +2.8% | +15.7% | +336.6% | +1.2% |
| cc-text-absent | sample |  | +23.6% |  | -9.1% | -2.5% |  | -23.2% | +8.3% | -1.5% | -2.4% | -3.7% | +0.6% | -3.5% | -19.5% | +38.6% | -3.1% |
| coding-version | sample (+content) | +6.9% | +8.9% | +6.2% | +6.3% | +9.6% | +0.6% | +5.8% | +15.9% | +1.4% | +10.1% | +8.2% | +5.0% |  | +22.6% | +214.2% | +3.9% |
| coding-userSelected | sample (+content) | +1.0% | +5.4% | +5.6% | +2.9% | +6.2% | +0.5% | +6.3% | +42.5% | +0.3% | +7.3% | +5.5% | +7.8% | +7.5% | +16.6% | +352.4% | +2.0% |
| coding-system-oid | sample | +1.3% | +4.4% | +3.2% | +2.3% | +4.5% | +0.3% | +3.8% | +93.5% | +0.3% | +3.3% | +3.8% | +3.9% | +0.2% | +13.7% | +192.3% | +3.6% |
| reverse-identifier | sample |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |
| reverse-name | sample |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |
| reverse-telecom | sample |  |  |  | +0.0% |  |  |  |  |  |  |  |  | -0.0% |  |  |  |
| reverse-address | sample |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |
| reverse-component | sample |  | +0.0% | +0.0% |  | +18.4% |  | -0.0% | +25.5% |  | +0.0% | +0.0% |  |  |  | +0.0% | +0.0% |
| reverse-extension | sample |  |  |  |  |  |  |  |  |  |  | +0.7% |  |  | +0.0% |  |  |
| reverse-category | sample |  |  |  | +0.0% |  |  |  |  |  |  | +0.4% |  |  |  | +3.9% |  |
| reverse-performer | sample |  |  |  |  |  |  |  |  |  |  |  | +0.9% |  |  |  |  |
| reverse-note | sample |  |  |  |  |  |  |  |  |  |  | +0.0% |  |  | +0.0% | +14.9% |  |
| reverse-section | sample | +0.0% | +1.1% | +1.3% | +0.0% |  |  |  |  |  |  |  |  |  |  |  |  |
| reverse-entry | sample |  | +32.2% | +35.6% | +0.1% |  |  |  |  |  |  |  |  |  |  |  |  |
| extra-identifier-first | control |  | -0.0% | +0.1% | +0.0% |  | -0.1% | -0.0% |  |  | +0.0% |  |  | +0.0% | +0.0% |  |  |
| extra-telecom-first | control |  |  |  | -0.1% |  |  | -0.0% |  |  | -0.1% |  |  | -0.4% | +0.0% |  |  |
| extra-name-first | control | +0.0% | -0.1% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.1% | +0.0% | +0.0% | +0.0% | -0.1% | +0.0% | -0.0% | +0.0% | -0.0% |
| extra-address-first | control |  | -0.1% |  | +0.0% |  |  |  |  |  |  |  |  |  |  |  |  |
| extra-category-first | control | +0.0% | +1.4% | +2.2% | -0.1% | -0.1% | +0.0% | +0.0% | -0.0% | +0.0% | +0.1% | +0.0% | +0.1% |  | +0.0% | +0.0% | +0.0% |
| extra-performer-first | control | +0.0% | +0.0% | -0.1% | +0.0% | -0.0% |  | -0.0% | +0.0% |  | +0.0% | +0.0% | +0.1% |  |  | +0.1% |  |
| extra-note-first | control |  | +0.0% |  | +0.0% | -0.0% |  | -0.0% | +0.0% | +0.0% | +0.0% | -0.0% | +0.0% |  | +0.0% | +0.0% |  |
| extra-extension-first | control |  | -0.0% | +0.0% | +0.0% | +0.0% |  |  |  |  | -0.1% | -0.9% |  | +0.0% | -0.1% |  |  |
| entries-reversed | sample | +0.5% | +1.1% | +1.6% | +0.1% | +0.4% | +0.3% | +0.3% | +2.7% | +12.1% | +1.6% | +1.8% | +5.1% | +0.5% | +0.5% | +7.4% | +9.1% |
| entries-shuffled | sample (+content) | +1.2% | +8.7% | +14.7% | -0.0% | +8.9% | +228.4% | +0.1% | +9.7% | -0.0% | +3.9% | +3.0% | +31.5% | +0.0% | +0.9% | +20.6% | +125.3% |
| patient-last | sample | +0.0% | -0.0% | -0.3% | -0.2% | +0.7% | +0.1% | -0.0% | +0.3% | -0.0% | +0.3% | +0.3% | +0.9% | +0.3% | +0.0% | +1.5% | +2.6% |
| patient-first | sample | +0.0% | +0.0% | +0.1% | -0.5% |  |  |  |  |  |  |  |  |  |  |  |  |
| refs-urn-uuid | sample (+content) | +26.1% | +99.2% | +127.3% | +27.1% | +175.0% | +2777.7% | +27.9% | +203.9% | +3.1% | +117.2% | +45.5% | +221.7% | +13.3% | +45.6% | +173.8% | +1647.5% |
| refs-absolute | sample | -4.4% | +27.0% | +30.8% | +12.0% | +30.1% | +333.8% | +11.5% | +49.4% | +2.1% | +26.7% | +17.8% | +45.7% | +9.9% | +17.2% | +56.5% | +209.6% |
| refs-relative | sample | -4.5% | +62.6% | +68.7% | +12.6% | +30.6% | +334.1% | +12.6% | +49.4% | +2.2% | +29.6% | +18.4% | +46.5% | +10.8% | +19.2% | +57.9% | +209.6% |
| refs-display | sample (+content) | +3.3% | +21.6% | +23.0% | +8.2% | +2.6% | +0.9% | +4.3% | +6.1% | +0.5% | +7.8% | +3.0% | +8.7% | +3.5% | +7.4% | +66.9% | +1.5% |
| refs-contained | sample | -2.8% | +9.6% | +9.6% |  |  |  | +7.2% |  | +0.6% |  | +1.5% |  | +2.6% | +2.3% |  |  |
| ids-uuid | sample (+content) | +59.1% | +168.3% | +202.8% | +56.8% | +285.5% | +3938.3% | +57.9% | +272.4% | +6.7% | +207.0% | +85.5% | +362.0% | +29.1% | +88.9% | +305.1% | +2378.7% |
| ids-numeric | sample (+content) | +1.3% | +19.5% | +24.0% | +10.0% | +36.6% | +537.7% | +9.6% | +28.8% | +1.3% | +34.3% | +10.5% | +46.8% | +5.6% | +14.7% | +41.5% | +330.2% |
| ids-absent | sample | -11.4% | -8.2% | -9.0% | -0.1% | -2.0% | -0.6% | +0.0% | -38.3% | -0.0% | -0.0% | -2.4% | -8.2% | -0.1% | +0.2% | -0.7% | -3.2% |
| meta-lastUpdated | sample (+content) | +16.7% | +36.6% | +45.7% | +12.4% | +58.5% | +821.3% | +12.1% | +65.9% | +1.5% | +47.3% | +17.5% | +81.9% | +5.7% | +19.0% | +67.0% | +502.8% |
| meta-versionId | sample (+content) | +4.5% | +7.8% | +9.0% | +4.0% | +10.9% | +74.5% | +4.2% | +12.8% | +0.6% | +12.3% | +4.7% | +20.3% | +2.2% | +5.6% | +22.1% | +53.8% |
| meta-source | sample (+content) | +38.8% | +92.3% | +109.5% | +30.4% | +148.1% | +1855.0% | +31.5% | +152.6% | +3.7% | +108.4% | +46.9% | +194.0% | +16.4% | +47.6% | +166.3% | +1148.6% |
| meta-profile-versioned | sample (+content) |  | +15.1% | +11.3% | +11.0% | +8.4% | +3.2% | +16.4% | +6.4% | +2.0% | +19.3% | +10.8% | +23.1% | +14.3% | +28.5% | +21.1% |  |
| meta-profile-absent | sample |  | +2.4% | +1.9% | +3.5% | +3.4% | +0.5% | +3.8% | +2.3% | +0.5% | +5.5% | +3.1% | +7.9% | +3.6% | +4.2% | +9.9% |  |
| meta-profile-us-core | sample (+content) | +6.7% |  |  |  |  |  |  |  |  |  |  |  |  |  |  | +6.0% |
| meta-empty | sample | +0.6% |  |  |  |  |  |  |  |  |  |  |  |  |  |  | +2.2% |
| date-to-datetime | sample (+content) | +3.8% | +4.0% | +5.6% | +1.0% |  |  | +0.5% | +1.1% |  | +1.8% | +0.9% | +13.5% | +0.8% | +3.0% | +1.0% | +2.9% |
| datetime-to-date | sample | -0.5% | +0.2% | -0.2% | +0.2% | +0.1% | -8.8% |  |  | -0.1% | -8.8% |  |  |  |  |  | -36.0% |
| tz-z-to-plus00 | sample | +0.2% | +0.1% | +0.1% | +0.1% |  |  |  |  | +0.0% |  |  |  | +0.2% |  |  |  |
| tz-to-utc | sample |  | -0.1% | -0.1% | -0.4% | +1.1% | -0.1% |  |  |  | -1.8% |  |  |  |  |  | +4.6% |
| tz-to-local-0500 | sample | +0.2% | +0.1% | -0.1% | +0.2% | +0.1% |  |  |  | +0.0% | -1.9% |  |  | +0.2% |  |  | +4.4% |
| tz-mixed | sample | +0.5% | +0.4% | +0.0% | +0.5% | +17.3% | +34.6% |  |  | +0.0% | +0.0% |  |  | +1.4% |  |  | +19.3% |
| seconds-added | sample |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |
| fraction-zero | sample | +0.3% | +0.1% | +0.1% | +0.4% | +2.1% | +23.8% |  |  | +0.0% | +4.7% |  |  | +0.1% |  |  | +4.4% |
| fraction-ms | sample (+content) | +1.2% | +0.9% | +0.3% | +1.7% | +34.5% | +250.1% |  |  | +0.2% | +12.7% |  |  | +2.3% |  |  | +44.9% |
| decimal-trailing-zero | sample (+content) | +2.0% | +1.1% | +1.4% |  | +12.0% | +42.5% | +1.1% | +29.1% | +0.1% | +3.0% | +1.7% | +9.0% | +0.4% | +0.0% |  | +19.2% |
| decimal-extra-digit | sample (+content) | +2.0% | +1.2% | +1.5% |  | +15.0% | +76.6% | +1.1% | +48.1% | +0.1% | +5.3% | +2.0% | +7.4% | +0.8% | +0.1% |  | +20.8% |
| decimal-exponent | sample | +17.5% | +10.3% | +9.8% |  | +34.5% | +223.2% | +9.7% | +36.4% |  | +16.5% | +11.6% | +47.0% | +4.7% | +2.1% |  | +44.5% |
| keys-reversed | sample | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% |
| pretty-printed | sample | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% |
| narrative-generated | sample (+content) | +22.6% | +49.6% | +47.2% | +14.4% | +20.7% | +6.8% | +27.8% | +22.5% | +4.2% | +36.1% | +31.4% | +39.1% | +19.7% | +38.2% | +92.1% | +17.2% |
| narrative-additional | sample (+content) | +22.5% | +49.9% | +47.4% | +14.6% | +20.8% | +6.8% | +27.8% | +22.4% | +4.2% | +36.1% | +31.4% | +39.1% | +19.7% | +38.1% | +92.0% | +17.2% |
| ext-unknown | sample (+content) | +6.2% | +5.7% | +4.2% | +6.0% | +6.9% | +2.2% | +6.3% | +6.5% | +1.6% | +9.5% | +8.1% | +11.2% | +6.0% | +6.8% | +10.9% | +5.7% |
| ext-unknown-first | control | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | -0.0% | -1.0% | +0.0% | +0.0% | -0.1% | +0.0% | +0.0% |
| modifier-extension | control | +0.0% | -0.0% | +0.1% | +0.0% | -1.4% | -0.0% | +0.0% | -0.0% | -0.0% | -0.4% | -2.4% | -0.1% | -0.1% | +0.0% | -0.1% | -0.0% |
| primitive-extension | control | +1.9% | +1.9% | +2.1% | +0.8% | -0.6% | +0.3% | +0.5% | +1.6% | +0.1% | +1.6% | -1.1% | +2.9% | +0.8% | +1.1% | +1.5% | +1.2% |
| element-ids | sample (+content) | +11.4% | +48.6% | +63.5% | +16.8% | +327.1% | +751.3% | +30.8% | +456.0% | +1.4% | +82.2% | +25.0% | +99.6% | +37.2% | +39.5% | +596.7% | +419.0% |
| unicode-names | sample (+content) | +0.4% | +0.3% | +0.2% | +0.5% | +0.3% | +0.2% | +0.4% | +0.4% | +0.1% | +0.4% | +0.3% | +0.8% | +0.5% | +0.5% | +0.9% | +0.2% |
| note-escapes | control |  | +0.3% |  | +0.3% | +0.3% |  | +0.5% | +0.5% | +0.1% | +0.6% | +0.5% | +0.7% |  | +0.7% | -0.1% |  |
| bundle-type-swap | sample | +0.0% | +0.2% | +0.1% | +0.2% | +0.3% | +0.2% | +0.3% | +0.2% | +0.1% | +0.4% | +0.3% | +0.6% | +0.3% | +0.3% | +0.7% | +0.2% |
| bundle-searchset | sample (+content) | +4.1% | +4.5% | +2.4% | +4.9% | +5.2% | +2.5% | +6.0% | +5.6% | +1.9% | +6.8% | +5.4% | +10.4% | +6.1% | +5.7% | +11.7% | +3.7% |
| bundle-identifier-added | sample (+content) | +3.6% |  |  |  | +2.7% | +1.5% | +2.9% | +3.0% | +1.0% | +3.4% | +2.9% | +5.3% | +3.3% | +3.0% | +6.0% | +1.9% |
| bundle-identifier-removed | sample |  | -2.8% | -1.9% | -3.0% |  |  |  |  |  |  |  |  |  |  |  |  |
| bundle-timestamp-added | sample (+content) |  |  |  |  | +1.1% | +0.6% | +1.3% | +1.4% | +0.5% | +1.7% | +1.3% | +2.4% | +1.5% | +1.4% | +2.8% | +0.8% |
| bundle-timestamp-ms | sample (+content) | +0.6% | +0.9% | +0.2% | +1.0% |  |  |  |  |  |  |  |  |  |  |  | +0.2% |
| bundle-signature | sample (+content) | +10.3% | +7.4% | +4.4% | +8.1% | +8.1% | +4.1% | +9.3% | +9.0% | +3.1% | +10.8% | +8.5% | +15.6% | +10.3% | +9.0% | +17.9% | +5.7% |
| bundle-meta-lastUpdated | sample (+content) | +1.5% | +1.1% | +0.5% | +1.3% | +1.4% | +0.8% | +1.6% | +1.4% | +0.5% | +2.0% | +1.6% | +2.7% | +1.5% | +1.5% | +3.0% | +0.9% |

## Biggest costs against the control, prepare compact

Same information, unexpected form or position: the whole Δ is rigidity.

| perturbation | pack | Δ bytes | Δ % | n | worst sample |
|---|---|---:|---:|---:|---|
| primitive-extension | growth-chart | +38 | +2.5% | 4 | full-childhood-0-to-18y +12 (+2.7%) |
| extra-category-first | ips-eu | +33 | +2.3% | 1 | mikko-virtanen-eu-ips +33 (+2.3%) |
| primitive-extension | dental-chart | +39 | +2.2% | 4 | caries-recall +11 (+2.6%) |
| primitive-extension | eye-exam | +61 | +1.7% | 6 | poag-glaucoma-3yr +24 (+2.0%) |
| primitive-extension | a0-baseline | +36 | +1.7% | 5 | childhood-immunizations-2020 +19 (+2.3%) |
| primitive-extension | ips-eu | +23 | +1.6% | 1 | mikko-virtanen-eu-ips +23 (+1.6%) |
| extra-category-first | ips-full | +72 | +1.5% | 6 | mikko-virtanen-eu-ips +33 (+2.3%) |
| primitive-extension | pgx-cpic | +23 | +1.3% | 5 | cardio-warfarin +5 (+1.7%) |
| primitive-extension | cycle-log | +269 | +1.2% | 20 | timestamped +24 (+1.0%) |
| primitive-extension | ips-full | +53 | +1.1% | 6 | mikko-virtanen-eu-ips +21 (+1.5%) |
| primitive-extension | oncology-mcode | +37 | +1.1% | 5 | breast-cancer-survivorship +12 (+1.7%) |
| primitive-extension | insurance-card | +24 | +0.8% | 5 | medicare-advantage-hmo +6 (+1.2%) |
| note-escapes | dental-chart | +13 | +0.8% | 4 | restorative-implants +4 (+1.0%) |
| note-escapes | growth-chart | +6 | +0.7% | 2 | preterm-catchup-0-to-3y +4 (+1.0%) |
| primitive-extension | cied-implant | +18 | +0.7% | 4 | crt-d-heart-failure +5 (+0.6%) |
| primitive-extension | adi-polst | +21 | +0.6% | 5 | full-code-advance-directive +6 (+0.7%) |
| note-escapes | oncology-mcode | +17 | +0.6% | 4 | nsclc-egfr-targeted +6 (+0.8%) |
| note-escapes | eye-exam | +16 | +0.6% | 4 | normal-tension-glaucoma +5 (+0.6%) |
| note-escapes | genetic-pedigree | +12 | +0.5% | 3 | hcm-cardiomyopathy-family +5 (+0.7%) |
| note-escapes | cied-implant | +10 | +0.5% | 3 | icd-abandoned-lead-mri-unsafe +4 (+0.6%) |
| note-escapes | ips-full | +5 | +0.4% | 2 | ed-trauma-transfer +4 (+0.7%) |
| coding-local-first | ips-full | +25 | +0.4% | 6 | epatient-dave +17 (+1.6%) |
| extra-category-first | a0-baseline | +1 | +0.3% | 1 | lab-bmp-cbc +1 (+0.3%) |
| note-escapes | bp-smbp | +9 | +0.3% | 4 | minimal-7d +3 (+0.7%) |
| note-escapes | adi-polst | +5 | +0.3% | 2 | dnr-comfort-polst +3 (+0.3%) |
| primitive-extension | cgm-agp | +14 | +0.2% | 5 | clinic-3d-compact +4 (+0.7%) |
| extra-extension-first | adi-polst | +1 | +0.2% | 1 | pacio-adi-pmo-hybrid-shl +1 (+0.2%) |
| primitive-extension | ecg-strip | +29 | +0.2% | 9 | vtach +5 (+0.3%) |
| note-escapes | ecg-strip | +24 | +0.1% | 9 | wearable-6lead-limb +4 (+0.3%) |
| extra-identifier-first | ips-eu | +1 | +0.1% | 1 | mikko-virtanen-eu-ips +1 (+0.1%) |
| extra-performer-first | ips-eu | +1 | +0.1% | 1 | mikko-virtanen-eu-ips +1 (+0.1%) |
| extra-note-first | eye-exam | +2 | +0.1% | 4 | normal-tension-glaucoma +1 (+0.1%) |
| extra-category-first | growth-chart | +1 | +0.1% | 4 | short-stature-endocrine-workup +1 (+0.2%) |
| extra-name-first | pgx-cpic | +1 | +0.1% | 5 | cardio-warfarin +1 (+0.4%) |
| extra-note-first | pgx-cpic | +1 | +0.1% | 4 | high-risk-multi +1 (+0.3%) |
| extra-identifier-first | oncology-mcode | +2 | +0.1% | 5 | breast-cancer-survivorship +1 (+0.1%) |
| extra-name-first | eye-exam | +2 | +0.1% | 6 | normal-tension-glaucoma +1 (+0.1%) |
| extra-note-first | adi-polst | +1 | +0.1% | 2 | dnr-comfort-polst +1 (+0.1%) |
| coding-local-first | bp-smbp | +2 | +0.1% | 4 | pregnancy-preeclampsia-watch +1 (+0.1%) |
| extra-name-first | a0-baseline | +1 | +0.1% | 5 | lab-bmp-cbc +1 (+0.4%) |

## Biggest costs with no added information, prepare compact

The perturbation adds no information (or removes some), so any growth is rigidity.

| perturbation | pack | Δ bytes | Δ % | n | worst sample |
|---|---|---:|---:|---:|---|
| display-uppercase | pgx-cpic | +5,993 | +399.5% | 5 | high-risk-hybrid-shl +2,462 (+478.1%) |
| coding-duplicate | pgx-cpic | +5,576 | +371.7% | 5 | high-risk-hybrid-shl +2,308 (+448.2%) |
| display-lowercase | pgx-cpic | +5,443 | +362.9% | 5 | high-risk-hybrid-shl +2,262 (+439.2%) |
| display-absent | pgx-cpic | +5,350 | +356.7% | 5 | high-risk-hybrid-shl +2,237 (+434.4%) |
| cc-text-from-display | pgx-cpic | +5,055 | +337.0% | 5 | high-risk-hybrid-shl +2,147 (+416.9%) |
| display-uppercase | dental-chart | +4,053 | +263.0% | 4 | stage3-periodontitis +1,252 (+272.2%) |
| coding-duplicate | dental-chart | +3,858 | +250.4% | 4 | stage3-periodontitis +1,200 (+260.9%) |
| display-lowercase | dental-chart | +3,528 | +228.9% | 4 | stage3-periodontitis +1,110 (+241.3%) |
| coding-system-oid | pgx-cpic | +2,879 | +191.9% | 5 | high-risk-hybrid-shl +1,220 (+236.9%) |
| coding-system-oid | dental-chart | +2,566 | +166.5% | 4 | stage3-periodontitis +888 (+193.0%) |
| coding-reversed | dental-chart | +1,830 | +118.8% | 4 | restorative-implants +481 (+119.7%) |
| display-uppercase | ips-eu | +1,328 | +100.8% | 1 | mikko-virtanen-eu-ips +1,328 (+100.8%) |
| reverse-component | dental-chart | +1,372 | +89.0% | 4 | stage3-periodontitis +556 (+120.9%) |
| display-uppercase | ips-full | +3,652 | +84.0% | 6 | mikko-virtanen-eu-ips +1,324 (+100.4%) |
| cc-text-from-display | dental-chart | +1,045 | +67.8% | 4 | stage3-periodontitis +433 (+94.1%) |
| display-lowercase | ips-eu | +762 | +57.9% | 1 | mikko-virtanen-eu-ips +762 (+57.9%) |
| display-absent | dental-chart | +762 | +49.4% | 4 | stage3-periodontitis +278 (+60.4%) |
| display-lowercase | ips-full | +2,096 | +48.2% | 6 | mikko-virtanen-eu-ips +763 (+57.8%) |
| display-absent | ips-eu | +569 | +43.2% | 1 | mikko-virtanen-eu-ips +569 (+43.2%) |
| display-uppercase | insurance-card | +1,081 | +39.5% | 5 | c4dic-hybrid-shl +303 (+33.6%) |
| reverse-entry | ips-eu | +516 | +39.2% | 1 | mikko-virtanen-eu-ips +516 (+39.2%) |
| display-absent | ips-full | +1,653 | +38.0% | 6 | mikko-virtanen-eu-ips +569 (+43.1%) |
| reverse-entry | ips-full | +1,529 | +35.1% | 6 | mikko-virtanen-eu-ips +516 (+39.1%) |
| tz-mixed | cgm-agp | +2,205 | +34.9% | 5 | libre-14d +762 (+38.9%) |
| display-uppercase | oncology-mcode | +1,049 | +34.2% | 5 | mcode-jenny-m-hybrid-shl +350 (+40.5%) |
| display-uppercase | cied-implant | +796 | +33.5% | 4 | crt-d-heart-failure +236 (+28.8%) |
| cc-text-absent | ips-full | +170 | +24.4% | 1 | epatient-dave +170 (+24.4%) |
| fraction-zero | cgm-agp | +1,515 | +24.0% | 5 | libre-14d +517 (+26.4%) |
| coding-duplicate | oncology-mcode | +734 | +23.9% | 5 | nsclc-egfr-targeted +190 (+25.1%) |
| display-uppercase | growth-chart | +278 | +21.7% | 4 | short-stature-endocrine-workup +92 (+24.0%) |
| display-lowercase | oncology-mcode | +664 | +21.6% | 5 | mcode-jenny-m-hybrid-shl +199 (+23.0%) |
| tz-mixed | cycle-log | +1,851 | +19.3% | 8 | timestamped +838 (+37.7%) |
| reverse-component | bp-smbp | +507 | +18.7% | 4 | stage2-90d +499 (+50.1%) |
| display-uppercase | genetic-pedigree | +471 | +18.5% | 4 | brca1-hboc-3gen +150 (+19.5%) |
| cc-text-absent | pgx-cpic | +276 | +18.4% | 5 | high-risk-hybrid-shl +103 (+20.0%) |
| coding-duplicate | ips-eu | +240 | +18.2% | 1 | mikko-virtanen-eu-ips +240 (+18.2%) |
| display-uppercase | eye-exam | +584 | +18.1% | 6 | poag-glaucoma-3yr +169 (+15.4%) |
| tz-mixed | bp-smbp | +473 | +17.4% | 4 | stage2-90d +258 (+25.9%) |
| coding-duplicate | cied-implant | +408 | +17.2% | 4 | crt-d-heart-failure +151 (+18.4%) |
| display-uppercase | bp-smbp | +450 | +16.6% | 4 | controlled-30d +121 (+18.5%) |

## Biggest costs that add information (no control), prepare compact

Δ includes the new content itself; read it as the price of that content, high only where it is far above the content's own size.

| perturbation | pack | Δ bytes | Δ % | n | worst sample |
|---|---|---:|---:|---:|---|
| meta-source | cgm-agp | +117,982 | +1865.6% | 5 | libre-14d +40,476 (+2067.2%) |
| meta-source | cycle-log | +233,092 | +1149.0% | 20 | power-tracker +29,236 (+1684.1%) |
| meta-lastUpdated | cgm-agp | +52,232 | +825.9% | 5 | libre-14d +18,121 (+925.5%) |
| element-ids | cgm-agp | +47,777 | +755.5% | 5 | libre-14d +16,317 (+833.4%) |
| element-ids | dental-chart | +11,550 | +749.5% | 4 | stage3-periodontitis +3,306 (+718.7%) |
| element-ids | pgx-cpic | +8,979 | +598.6% | 5 | high-risk-hybrid-shl +3,694 (+717.3%) |
| meta-lastUpdated | cycle-log | +102,042 | +503.0% | 20 | power-tracker +13,149 (+757.4%) |
| coding-local-last | pgx-cpic | +6,593 | +439.5% | 5 | high-risk-hybrid-shl +2,606 (+506.0%) |
| element-ids | cycle-log | +85,024 | +419.1% | 20 | power-tracker +11,953 (+688.5%) |
| display-synonym | pgx-cpic | +5,791 | +386.1% | 5 | high-risk-hybrid-shl +2,378 (+461.7%) |
| coding-userSelected | pgx-cpic | +5,293 | +352.9% | 5 | high-risk-hybrid-shl +2,199 (+427.0%) |
| coding-local-last | dental-chart | +5,270 | +342.0% | 4 | stage3-periodontitis +1,566 (+340.4%) |
| element-ids | bp-smbp | +9,060 | +333.7% | 4 | stage2-90d +5,399 (+541.5%) |
| display-synonym | dental-chart | +4,164 | +270.2% | 4 | stage3-periodontitis +1,264 (+274.8%) |
| meta-source | dental-chart | +4,068 | +264.0% | 4 | restorative-implants +1,069 (+265.9%) |
| fraction-ms | cgm-agp | +15,908 | +251.5% | 5 | libre-14d +5,524 (+282.1%) |
| entries-shuffled | cgm-agp | +14,526 | +229.7% | 5 | libre-14d +5,311 (+271.2%) |
| coding-version | pgx-cpic | +3,209 | +213.9% | 5 | high-risk-hybrid-shl +1,345 (+261.2%) |
| meta-source | growth-chart | +2,717 | +211.6% | 4 | full-childhood-0-to-18y +1,255 (+320.2%) |
| meta-source | pgx-cpic | +2,477 | +165.1% | 5 | high-risk-hybrid-shl +853 (+165.6%) |
| meta-source | bp-smbp | +4,105 | +151.2% | 4 | stage2-90d +2,260 (+226.7%) |
| meta-lastUpdated | dental-chart | +2,069 | +134.3% | 4 | restorative-implants +540 (+134.3%) |
| decimal-extra-digit | dental-chart | +1,937 | +125.7% | 4 | stage3-periodontitis +745 (+162.0%) |
| entries-shuffled | cycle-log | +25,434 | +125.4% | 20 | power-tracker +3,616 (+208.3%) |
| meta-source | ips-eu | +1,603 | +121.7% | 1 | mikko-virtanen-eu-ips +1,603 (+121.7%) |

## Pack × perturbation, prepare compact (Δ %)

Blank: did not apply to any sample. `!` marks failures in that cell.

| perturbation | vs | a0-baseline | ips-full | ips-eu | adi-polst | bp-smbp | cgm-agp | cied-implant | dental-chart | ecg-strip | eye-exam | genetic-pedigree | growth-chart | insurance-card | oncology-mcode | pgx-cpic | cycle-log |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| coding-local-first | control | -0.3% | +0.4% | +0.0% | +0.1% | +0.1% | -0.0% | -0.0% | +0.0% | -0.0% | -0.1% | -0.1% | -0.1% | +0.0% | +0.0% | -0.0% | -0.0% |
| coding-local-last | sample (+content) | +16.9% | +56.9% | +55.1% | +22.4% | +26.5% | +2.7% | +49.3% | +342.0% | +2.4% | +33.8% | +32.5% | +29.0% | +37.6% | +49.5% | +439.5% | +18.1% |
| coding-duplicate | sample | +6.3% | +15.3% | +18.2% | +6.2% | +9.7% | +0.7% | +17.2% | +250.4% | +0.6% | +11.9% | +10.8% | +10.7% | +13.4% | +23.9% | +371.7% | +4.1% |
| coding-reversed | sample | +0.0% | +7.4% |  | +0.0% | +1.0% |  | -0.5% | +118.8% |  | -1.2% |  | +3.2% | +0.8% | -0.1% |  |  |
| display-uppercase | sample | +10.8% | +84.0% | +100.8% | +10.2% | +16.6% | +0.4% | +33.5% | +263.0% | +0.9% | +18.1% | +18.5% | +21.7% | +39.5% | +34.2% | +399.5% | +8.2% |
| display-lowercase | sample | +2.9% | +48.2% | +57.9% | +2.8% | +7.8% | +0.5% | +15.8% | +228.9% | +0.5% | +6.7% | +5.8% | +8.1% | +16.2% | +21.6% | +362.9% | +1.3% |
| display-synonym | sample (+content) | +1.9% | +46.6% | +50.7% | +6.1% | +9.7% | +0.6% | +24.4% | +270.2% | +0.5% | +10.7% | +9.2% | +11.2% | +15.0% | +24.0% | +386.1% | +3.2% |
| display-absent | sample | -22.7% | +38.0% | +43.2% | +0.8% | +3.0% | +0.4% | +13.4% | +49.4% | +0.2% | +2.0% | +0.2% | +7.0% | +4.9% | +3.2% | +356.7% | +0.2% |
| display-added | sample (+content) | +3.5% |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |
| cc-text-from-display | sample | +1.3% | +6.1% | +6.1% | +2.2% | +4.5% | +0.5% | +0.5% | +67.8% | +0.1% | +4.8% | +4.3% | +6.5% | +2.9% | +15.6% | +337.0% | +1.2% |
| cc-text-absent | sample |  | +24.4% |  | -9.4% | -4.8% |  | -23.3% | +8.4% | -1.5% | -2.3% | -3.7% | +0.6% | -3.4% | -19.5% | +18.4% | -3.1% |
| coding-version | sample (+content) | +9.6% | +9.7% | +6.3% | +6.6% | +9.8% | +0.7% | +5.7% | +20.8% | +1.4% | +10.1% | +8.5% | +5.1% |  | +22.5% | +213.9% | +3.9% |
| coding-userSelected | sample (+content) | +1.4% | +5.7% | +6.0% | +3.0% | +6.3% | +0.5% | +6.2% | +42.3% | +0.3% | +7.3% | +5.5% | +8.3% | +7.6% | +16.6% | +352.9% | +2.0% |
| coding-system-oid | sample | +2.2% | +4.8% | +3.4% | +2.5% | +4.7% | +0.3% | +3.7% | +166.5% | +0.4% | +3.3% | +3.8% | +4.3% | +0.3% | +13.6% | +191.9% | +3.6% |
| reverse-identifier | sample |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |
| reverse-name | sample |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |
| reverse-telecom | sample |  |  |  | +0.0% |  |  |  |  |  |  |  |  | +0.0% |  |  |  |
| reverse-address | sample |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |
| reverse-component | sample |  | +0.0% | +0.0% |  | +18.7% |  | -0.0% | +89.0% |  | +0.2% | +0.1% |  |  |  | +0.0% | +0.0% |
| reverse-extension | sample |  |  |  |  |  |  |  |  |  |  | +0.7% |  |  | -0.0% |  |  |
| reverse-category | sample |  |  |  | +0.0% |  |  |  |  |  |  | +0.5% |  |  |  | +2.5% |  |
| reverse-performer | sample |  |  |  |  |  |  |  |  |  |  |  | +1.2% |  |  |  |  |
| reverse-note | sample |  |  |  |  |  |  |  |  |  |  | +0.1% |  |  | +0.0% | +14.7% |  |
| reverse-section | sample | +0.0% | +1.2% | +1.4% | -0.0% |  |  |  |  |  |  |  |  |  |  |  |  |
| reverse-entry | sample |  | +35.1% | +39.2% | +0.2% |  |  |  |  |  |  |  |  |  |  |  |  |
| extra-identifier-first | control |  | +0.0% | +0.1% | -0.1% |  | -0.1% | -0.1% |  |  | +0.0% |  |  | +0.0% | +0.1% |  |  |
| extra-telecom-first | control |  |  |  | +0.0% |  |  | +0.0% |  |  | +0.1% |  |  | -0.5% | -0.0% |  |  |
| extra-name-first | control | +0.1% | -0.0% | -0.1% | +0.0% | -0.1% | +0.0% | +0.0% | -0.1% | -0.0% | +0.1% | -0.1% | +0.0% | -0.0% | -0.0% | +0.1% | -0.0% |
| extra-address-first | control |  | +0.0% |  | +0.0% |  |  |  |  |  |  |  |  |  |  |  |  |
| extra-category-first | control | +0.3% | +1.5% | +2.3% | +0.0% | +0.0% | -0.0% | +0.0% | -0.1% | +0.0% | +0.0% | +0.0% | +0.1% |  | +0.0% | -0.1% | -0.0% |
| extra-performer-first | control | +0.0% | +0.0% | +0.1% | +0.0% | +0.0% |  | -0.1% | -0.1% |  | -0.1% | +0.0% | +0.0% |  |  | +0.0% |  |
| extra-note-first | control |  | +0.0% |  | +0.1% | +0.0% |  | +0.0% | +0.0% | +0.0% | +0.1% | -0.1% | +0.0% |  | +0.0% | +0.1% |  |
| extra-extension-first | control |  | -0.0% | +0.0% | +0.2% | +0.0% |  |  |  |  | +0.0% | -1.0% |  | -0.1% | -0.1% |  |  |
| entries-reversed | sample | +1.0% | +0.9% | +1.5% | +0.1% | +0.1% | +0.1% | +0.2% | +5.6% | +12.1% | +1.6% | +1.4% | +3.8% | +0.5% | +0.4% | +6.5% | +9.1% |
| entries-shuffled | sample (+content) | +1.5% | +7.5% | +12.9% | +0.1% | +8.7% | +229.7% | +0.3% | +15.0% | +0.0% | +3.9% | +1.6% | +25.2% | +0.1% | +0.9% | +17.5% | +125.4% |
| patient-last | sample | +0.2% | -0.1% | -0.5% | -0.1% | +0.7% | +0.1% | -0.0% | +0.2% | +0.0% | +0.3% | +0.2% | +1.2% | +0.3% | -0.1% | +0.9% | +2.6% |
| patient-first | sample | -0.2% | +0.0% | +0.1% | -0.4% |  |  |  |  |  |  |  |  |  |  |  |  |
| refs-urn-uuid | sample (+content) | -2.3% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% |
| refs-absolute | sample | -2.3% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% |
| refs-relative | sample | -2.3% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% |
| refs-display | sample (+content) | +4.6% | +23.1% | +24.6% | +8.6% | +2.7% | +0.8% | +4.2% | +15.4% | +0.5% | +7.8% | +3.0% | +9.0% | +3.5% | +7.2% | +66.6% | +1.5% |
| refs-contained | sample | +1.9% | +12.0% | +12.1% |  |  |  | +7.1% |  | +0.6% |  | +1.3% |  | +2.6% | +2.2% |  |  |
| ids-uuid | sample (+content) | +1.1% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% |
| ids-numeric | sample (+content) | -0.5% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% |
| ids-absent | sample | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% |
| meta-lastUpdated | sample (+content) | +24.7% | +41.1% | +51.3% | +13.3% | +59.7% | +825.9% | +12.1% | +134.3% | +1.5% | +47.3% | +18.2% | +90.1% | +5.7% | +18.9% | +65.5% | +503.0% |
| meta-versionId | sample (+content) | +7.5% | +10.8% | +11.6% | +4.5% | +11.3% | +74.9% | +4.1% | +31.0% | +0.6% | +12.3% | +5.1% | +22.5% | +2.3% | +5.5% | +20.1% | +53.8% |
| meta-source | sample (+content) | +56.3% | +102.1% | +121.7% | +32.0% | +151.2% | +1865.6% | +31.4% | +264.0% | +3.7% | +108.4% | +48.2% | +211.6% | +16.4% | +47.4% | +165.1% | +1149.0% |
| meta-profile-versioned | sample (+content) |  | +17.7% | +13.5% | +11.6% | +8.7% | +3.1% | +16.4% | +15.4% | +1.9% | +19.3% | +11.3% | +26.0% | +14.4% | +28.3% | +19.7% |  |
| meta-profile-absent | sample |  | +0.8% | +1.1% | +0.1% | +1.1% | -0.0% | +0.4% | +14.9% | -0.1% | +0.8% | +0.9% | +3.5% | +0.8% | +0.8% | +3.7% |  |
| meta-profile-us-core | sample (+content) | +11.1% |  |  |  |  |  |  |  |  |  |  |  |  |  |  | +6.0% |
| meta-empty | sample | +0.0% |  |  |  |  |  |  |  |  |  |  |  |  |  |  | +0.0% |
| date-to-datetime | sample (+content) | +5.1% | +4.4% | +6.2% | +1.1% |  |  | +0.6% | +1.2% |  | +1.7% | +0.9% | +14.9% | +0.8% | +2.9% | +1.2% | +2.9% |
| datetime-to-date | sample | -0.7% | +0.2% | -0.2% | +0.2% | -0.5% | -8.8% |  |  | -0.1% | -8.8% |  |  |  |  |  | -36.0% |
| tz-z-to-plus00 | sample | +0.2% | +0.2% | +0.0% | +0.2% |  |  |  |  | +0.1% |  |  |  | +0.2% |  |  |  |
| tz-to-utc | sample |  | -0.2% | -0.2% | -0.4% | +0.9% | -0.0% |  |  |  | -1.8% |  |  |  |  |  | +4.6% |
| tz-to-local-0500 | sample | +0.2% | +0.1% | -0.2% | +0.2% | +0.2% |  |  |  | +0.1% | -1.9% |  |  | +0.2% |  |  | +4.4% |
| tz-mixed | sample | +0.6% | +0.5% | +0.0% | +0.6% | +17.4% | +34.9% |  |  | +0.1% | +0.0% |  |  | +1.5% |  |  | +19.3% |
| seconds-added | sample |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |
| fraction-zero | sample | +0.3% | +0.1% | +0.1% | +0.4% | +2.2% | +24.0% |  |  | +0.0% | +4.8% |  |  | +0.2% |  |  | +4.4% |
| fraction-ms | sample (+content) | +1.7% | +1.0% | +0.2% | +1.8% | +34.6% | +251.5% |  |  | +0.2% | +12.7% |  |  | +2.3% |  |  | +44.9% |
| decimal-trailing-zero | sample (+content) |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |
| decimal-extra-digit | sample (+content) | +3.4% | +1.3% | +1.6% |  | +15.2% | +77.0% | +1.1% | +125.7% | +0.2% | +5.3% | +2.0% | +8.3% | +0.9% | +0.0% |  | +20.8% |
| decimal-exponent | sample |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |
| keys-reversed | sample |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |
| pretty-printed | sample |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |
| narrative-generated | sample (+content) | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% |
| narrative-additional | sample (+content) | +33.8% | +55.4% | +53.0% | +15.8% | +21.3% | +6.9% | +27.8% | +36.3% | +4.2% | +36.1% | +32.4% | +43.2% | +19.8% | +38.0% | +92.6% | +17.2% |
| ext-unknown | sample (+content) | +10.4% | +7.3% | +5.4% | +6.5% | +7.1% | +2.3% | +6.3% | +9.5% | +1.6% | +9.4% | +8.5% | +12.5% | +6.1% | +6.7% | +11.2% | +5.7% |
| ext-unknown-first | control | +0.0% | +0.0% | +0.0% | +0.0% | -0.0% | +0.0% | +0.0% | +0.0% | +0.0% | +0.0% | -0.9% | +0.0% | +0.0% | -0.1% | +0.0% | +0.0% |
| modifier-extension | control | +0.0% | +0.0% | +0.0% | +0.0% | -1.4% | -0.0% | +0.0% | +0.0% | +0.0% | -0.3% | -2.5% | -0.1% | -0.1% | +0.0% | +0.0% | -0.0% |
| primitive-extension | control | +1.7% | +1.1% | +1.6% | +0.6% | -0.7% | +0.2% | +0.7% | +2.2% | +0.2% | +1.7% | -1.3% | +2.5% | +0.8% | +1.1% | +1.3% | +1.2% |
| element-ids | sample (+content) | +15.6% | +53.2% | +69.8% | +17.5% | +333.7% | +755.5% | +30.8% | +749.5% | +1.4% | +82.2% | +25.3% | +107.2% | +37.2% | +39.3% | +598.6% | +419.1% |
| unicode-names | sample (+content) | +0.5% | +0.3% | +0.2% | +0.6% | +0.3% | +0.2% | +0.4% | +0.6% | +0.1% | +0.3% | +0.4% | +0.9% | +0.6% | +0.5% | +0.9% | +0.2% |
| note-escapes | control |  | +0.4% |  | +0.3% | +0.3% |  | +0.5% | +0.8% | +0.1% | +0.6% | +0.5% | +0.7% |  | +0.6% | -0.1% |  |
| bundle-type-swap | sample | -0.1% | +0.2% | -0.1% | +0.3% | +0.3% | +0.2% | +0.3% | +0.6% | +0.1% | +0.4% | +0.4% | +0.8% | +0.3% | +0.2% | +0.8% | +0.2% |
| bundle-searchset | sample (+content) | +7.0% | +4.9% | +2.7% | +5.2% | +5.2% | +2.6% | +6.0% | +9.3% | +1.9% | +6.8% | +5.5% | +11.3% | +6.2% | +5.7% | +11.9% | +3.6% |
| bundle-identifier-added | sample (+content) | +4.9% |  |  |  | +2.8% | +1.4% | +2.9% | +4.9% | +1.0% | +3.3% | +3.0% | +5.8% | +3.4% | +2.9% | +6.1% | +1.9% |
| bundle-identifier-removed | sample |  | -3.0% | -2.1% | -3.0% |  |  |  |  |  |  |  |  |  |  |  |  |
| bundle-timestamp-added | sample (+content) |  |  |  |  | +1.1% | +0.6% | +1.3% | +2.5% | +0.5% | +1.7% | +1.4% | +2.7% | +1.6% | +1.3% | +2.8% | +0.8% |
| bundle-timestamp-ms | sample (+content) | +0.9% | +0.9% | +0.1% | +1.2% |  |  |  |  |  |  |  |  |  |  |  | +0.2% |
| bundle-signature | sample (+content) | +14.6% | +8.0% | +4.9% | +8.5% | +8.2% | +4.2% | +9.4% | +14.5% | +3.1% | +10.8% | +8.9% | +17.0% | +10.3% | +9.0% | +17.9% | +5.7% |
| bundle-meta-lastUpdated | sample (+content) | +2.1% | +1.1% | +0.5% | +1.3% | +1.5% | +0.8% | +1.6% | +2.5% | +0.5% | +2.0% | +1.7% | +3.0% | +1.6% | +1.5% | +3.2% | +0.9% |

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
