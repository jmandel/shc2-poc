# Frozen measurements

These are lossless unsigned card bytes on unmodified inputs. Each suite stands alone. The QR columns include the 40 B issuer reserve, viewer prefix and level L. Other envelope choices and every threshold transition appear in thresholds.csv.

Viewer prefix `https://lab.smarthealth.cards/#shc2:/` and issuer `issuer.example.org/x`.

| Envelope | Added B | V20 budget B | V25 budget B | V30 budget B | V35 budget B | V40 budget B |
| --- | --- | --- | --- | --- | --- | --- |
| unsigned | 0 | 809 | 1219 | 1673 | 2237 | 2879 |
| listed | 40 | 769 | 1179 | 1633 | 2197 | 2839 |
| ed25519Hint | 79 | 730 | 1140 | 1594 | 2158 | 2800 |
| es256Issuer | 100 | 709 | 1119 | 1573 | 2137 | 2779 |
| es384Issuer | 132 | 677 | 1087 | 1541 | 2105 | 2747 |
| es256Bound | 132 | 677 | 1087 | 1541 | 2105 | 2747 |
| mlDsa65Hint | 3325 | none | none | none | none | none |

## Mutation V40 transitions against codec-v2

The historical loss and gain controls use the 40 B reserve. The last column reports current fit.

| Case | codec-v2 B | 835ef8f B | Measured B | Fits |
| --- | --- | --- | --- | --- |
| cycle-log/med-doses/entries-shuffled | 2697 | 2923 | 2923 | False |
| cycle-log/perimenopause/entries-shuffled | 2676 | 2900 | 2900 | False |
| eye-exam/poag-glaucoma-3yr/refs-urn-uuid | 2839 | 2867 | 2867 | False |
| growth-chart/full-childhood-0-to-18y/ids-uuid | 2842 | 1987 | 1987 | True |

## Suites

Mean change gives each Pack family equal weight and excludes the additional regional IPS encoding. Fit counts refer to the measured build. Totals include the regional case where present.

| Suite | n | Baseline B | Measured B | Change | Mean change | V20 | V25 | V30 | V35 | V40 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| samples | 69 | 62626 | 62626 | +0.00% | +0.00% | 37 | 48 | 54 | 69 | 69 |
| samples except EU | 68 | 61245 | 61245 | +0.00% | — | 37 | 48 | 53 | 68 | 68 |
| independent | 42 | 116310 | 116310 | +0.00% | +0.00% | 16 | 20 | 22 | 24 | 29 |
| mixed | 10 | 25484 | 25484 | +0.00% | +0.00% | 0 | 0 | 2 | 3 | 6 |
| mutations | 3702 | 5676005 | 5676005 | +0.00% | +0.00% | 1711 | 2345 | 2718 | 3438 | 3511 |
| mutations except ids-uuid | 3633 | 5050613 | 5050613 | +0.00% | — | 1698 | 2324 | 2688 | 3395 | 3468 |
| mutations except EU | 3639 | 5571904 | 5571904 | +0.00% | — | 1711 | 2345 | 2672 | 3380 | 3451 |
| combinations | 96 | 96488 | 96488 | +0.00% | +0.00% | 57 | 69 | 78 | 78 | 90 |
| boundary | 30 | 51645 | 51645 | +0.00% | +0.00% | 3 | 9 | 15 | 21 | 27 |
| withheld | 41 | 661080 | 661080 | +0.00% | +0.00% | 2 | 4 | 8 | 10 | 14 |
| traces | 18 | 111372 | 111372 | +0.00% | +0.00% | 5 | 6 | 9 | 12 | 12 |

## QR transitions with the issuer reserve

| Suite | V | Before | After | Gained | Lost | Before excess B | After excess B |
| --- | --- | --- | --- | --- | --- | --- | --- |
| samples | 20 | 37 | 37 | 0 | 0 | 22093 | 22093 |
| samples | 25 | 48 | 48 | 0 | 0 | 12098 | 12098 |
| samples | 30 | 54 | 54 | 0 | 0 | 4098 | 4098 |
| samples | 35 | 69 | 69 | 0 | 0 | 0 | 0 |
| samples | 40 | 69 | 69 | 0 | 0 | 0 | 0 |
| samples except EU | 20 | 37 | 37 | 0 | 0 | 21481 | 21481 |
| samples except EU | 25 | 48 | 48 | 0 | 0 | 11896 | 11896 |
| samples except EU | 30 | 53 | 53 | 0 | 0 | 4098 | 4098 |
| samples except EU | 35 | 68 | 68 | 0 | 0 | 0 | 0 |
| samples except EU | 40 | 68 | 68 | 0 | 0 | 0 | 0 |
| independent | 20 | 16 | 16 | 0 | 0 | 89520 | 89520 |
| independent | 25 | 20 | 20 | 0 | 0 | 79736 | 79736 |
| independent | 30 | 22 | 22 | 0 | 0 | 70579 | 70579 |
| independent | 35 | 24 | 24 | 0 | 0 | 60020 | 60020 |
| independent | 40 | 29 | 29 | 0 | 0 | 49778 | 49778 |
| mixed | 20 | 0 | 0 | 0 | 0 | 17794 | 17794 |
| mixed | 25 | 0 | 0 | 0 | 0 | 13694 | 13694 |
| mixed | 30 | 2 | 2 | 0 | 0 | 9338 | 9338 |
| mixed | 35 | 3 | 3 | 0 | 0 | 4992 | 4992 |
| mixed | 40 | 6 | 6 | 0 | 0 | 1468 | 1468 |
| mutations | 20 | 1711 | 1711 | 0 | 0 | 3354568 | 3354568 |
| mutations | 25 | 2345 | 2345 | 0 | 0 | 2696578 | 2696578 |
| mutations | 30 | 2718 | 2718 | 0 | 0 | 2171711 | 2171711 |
| mutations | 35 | 3438 | 3438 | 0 | 0 | 1808181 | 1808181 |
| mutations | 40 | 3511 | 3511 | 0 | 0 | 1669530 | 1669530 |
| mutations except ids-uuid | 20 | 1698 | 1698 | 0 | 0 | 2778027 | 2778027 |
| mutations except ids-uuid | 25 | 2324 | 2324 | 0 | 0 | 2141524 | 2141524 |
| mutations except ids-uuid | 30 | 2688 | 2688 | 0 | 0 | 1636269 | 1636269 |
| mutations except ids-uuid | 35 | 3395 | 3395 | 0 | 0 | 1290774 | 1290774 |
| mutations except ids-uuid | 40 | 3468 | 3468 | 0 | 0 | 1168815 | 1168815 |
| mutations except EU | 20 | 1711 | 1711 | 0 | 0 | 3298914 | 3298914 |
| mutations except EU | 25 | 2345 | 2345 | 0 | 0 | 2666754 | 2666754 |
| mutations except EU | 30 | 2672 | 2672 | 0 | 0 | 2160985 | 2160985 |
| mutations except EU | 35 | 3380 | 3380 | 0 | 0 | 1804694 | 1804694 |
| mutations except EU | 40 | 3451 | 3451 | 0 | 0 | 1668614 | 1668614 |
| combinations | 20 | 57 | 57 | 0 | 0 | 45133 | 45133 |
| combinations | 25 | 69 | 69 | 0 | 0 | 31904 | 31904 |
| combinations | 30 | 78 | 78 | 0 | 0 | 22655 | 22655 |
| combinations | 35 | 78 | 78 | 0 | 0 | 12503 | 12503 |
| combinations | 40 | 90 | 90 | 0 | 0 | 4993 | 4993 |
| boundary | 20 | 3 | 3 | 0 | 0 | 28613 | 28613 |
| boundary | 25 | 9 | 9 | 0 | 0 | 18808 | 18808 |
| boundary | 30 | 15 | 15 | 0 | 0 | 10703 | 10703 |
| boundary | 35 | 21 | 21 | 0 | 0 | 3940 | 3940 |
| boundary | 40 | 27 | 27 | 0 | 0 | 64 | 64 |
| withheld | 20 | 2 | 2 | 0 | 0 | 629886 | 629886 |
| withheld | 25 | 4 | 4 | 0 | 0 | 613995 | 613995 |
| withheld | 30 | 8 | 8 | 0 | 0 | 598263 | 598263 |
| withheld | 35 | 10 | 10 | 0 | 0 | 579779 | 579779 |
| withheld | 40 | 14 | 14 | 0 | 0 | 560705 | 560705 |
| traces | 20 | 5 | 5 | 0 | 0 | 98353 | 98353 |
| traces | 25 | 6 | 6 | 0 | 0 | 93428 | 93428 |
| traces | 30 | 9 | 9 | 0 | 0 | 88866 | 88866 |
| traces | 35 | 12 | 12 | 0 | 0 | 85177 | 85177 |
| traces | 40 | 12 | 12 | 0 | 0 | 81325 | 81325 |

## Pack families

| Suite | Family | n | Baseline B | Measured B | Change | Before p50 / p90 B | After p50 / p90 B |
| --- | --- | --- | --- | --- | --- | --- | --- |
| samples | a0-baseline | 5 | 2493 | 2493 | +0.00% | 458 / 918 | 458 / 918 |
| samples | bp-smbp | 4 | 2801 | 2801 | +0.00% | 671 / 1020 | 671 / 1020 |
| samples | cgm-agp | 5 | 6361 | 6361 | +0.00% | 1516 / 1965 | 1516 / 1965 |
| samples | cycle-log | 20 | 19843 | 19843 | +0.00% | 801 / 1984 | 801 / 1984 |
| samples | dental-chart | 4 | 1553 | 1553 | +0.00% | 394 / 458 | 394 / 458 |
| samples | ecg-strip | 9 | 16165 | 16165 | +0.00% | 1849 / 2117 | 1849 / 2117 |
| samples | eye-exam | 6 | 3323 | 3323 | +0.00% | 443 / 1122 | 443 / 1122 |
| samples | growth-chart | 4 | 1440 | 1440 | +0.00% | 429 / 435 | 429 / 435 |
| samples | insurance-card | 5 | 2774 | 2774 | +0.00% | 479 / 911 | 479 / 911 |
| samples | ips-eu | 1 | 1381 | 1381 | +0.00% | 1381 / 1381 | 1381 / 1381 |
| samples | ips-full | 6 | 4492 | 4492 | +0.00% | 682.5 / 1383 | 682.5 / 1383 |
| independent | a0-baseline | 30 | 57527 | 57527 | +0.00% | 735 / 3466 | 735 / 3466 |
| independent | bp-smbp | 1 | 3198 | 3198 | +0.00% | 3198 / 3198 | 3198 / 3198 |
| independent | cgm-agp | 1 | 827 | 827 | +0.00% | 827 / 827 | 827 / 827 |
| independent | dental-chart | 2 | 14710 | 14710 | +0.00% | 7355 / 8585 | 7355 / 8585 |
| independent | insurance-card | 1 | 2687 | 2687 | +0.00% | 2687 / 2687 | 2687 / 2687 |
| independent | ips-full | 7 | 37361 | 37361 | +0.00% | 5036 / 10675 | 5036 / 10675 |
| mixed | a0-baseline | 3 | 8678 | 8678 | +0.00% | 3007 / 3640 | 3007 / 3640 |
| mixed | bp-smbp | 2 | 5489 | 5489 | +0.00% | 2744.5 / 2983 | 2744.5 / 2983 |
| mixed | dental-chart | 1 | 2253 | 2253 | +0.00% | 2253 / 2253 | 2253 / 2253 |
| mixed | ecg-strip | 1 | 2788 | 2788 | +0.00% | 2788 / 2788 | 2788 / 2788 |
| mixed | eye-exam | 1 | 1630 | 1630 | +0.00% | 1630 / 1630 | 1630 / 1630 |
| mixed | growth-chart | 1 | 3194 | 3194 | +0.00% | 3194 / 3194 | 3194 / 3194 |
| mixed | insurance-card | 1 | 1452 | 1452 | +0.00% | 1452 / 1452 | 1452 / 1452 |
| mutations | a0-baseline | 253 | 132673 | 132673 | +0.00% | 464 / 936 | 464 / 936 |
| mutations | bp-smbp | 238 | 203593 | 203593 | +0.00% | 709 / 1163 | 709 / 1163 |
| mutations | cgm-agp | 265 | 1018483 | 1018483 | +0.00% | 1657 / 7256 | 1657 / 7256 |
| mutations | cycle-log | 958 | 2339274 | 2339274 | +0.00% | 1041.5 / 4386 | 1041.5 / 4386 |
| mutations | dental-chart | 216 | 145652 | 145652 | +0.00% | 468 / 1405 | 468 / 1405 |
| mutations | ecg-strip | 499 | 907855 | 907855 | +0.00% | 1860 / 2117 | 1860 / 2117 |
| mutations | eye-exam | 345 | 227361 | 227361 | +0.00% | 550 / 1177 | 550 / 1177 |
| mutations | growth-chart | 208 | 94566 | 94566 | +0.00% | 451 / 599 | 451 / 599 |
| mutations | insurance-card | 279 | 168856 | 168856 | +0.00% | 537 / 944 | 537 / 944 |
| mutations | ips-eu | 63 | 104101 | 104101 | +0.00% | 1436 / 2120 | 1436 / 2120 |
| mutations | ips-full | 378 | 333591 | 333591 | +0.00% | 751 / 1431 | 751 / 1431 |
| combinations | bp-smbp | 96 | 96488 | 96488 | +0.00% | 561 / 2566 | 561 / 2566 |
| boundary | bp-smbp | 30 | 51645 | 51645 | +0.00% | 1625.5 / 2829 | 1625.5 / 2829 |
| withheld | a0-baseline | 35 | 627773 | 627773 | +0.00% | 3853 / 59056 | 3853 / 59056 |
| withheld | ips-full | 6 | 33307 | 33307 | +0.00% | 5594.5 / 8830 | 5594.5 / 8830 |
| traces | ecg-strip | 18 | 111372 | 111372 | +0.00% | 1598.5 / 26268 | 1598.5 / 26268 |

## Default choice

The exhaustive research comparison includes Base and the regional Pack unless indicated. The rank file records every size, including the full digest where applicable.

| Suite | Pack | n | Best or tied | Total excess B | Max excess B |
| --- | --- | --- | --- | --- | --- |
| samples | ordinary specialties, EU excluded | 63 | 63 | 0 | 0 |
| samples | a0-baseline | 5 | 1 | 335 | 141 |
| samples | bp-smbp | 4 | 4 | 0 | 0 |
| samples | cgm-agp | 5 | 5 | 0 | 0 |
| samples | cycle-log | 20 | 20 | 0 | 0 |
| samples | dental-chart | 4 | 4 | 0 | 0 |
| samples | ecg-strip | 9 | 9 | 0 | 0 |
| samples | eye-exam | 6 | 6 | 0 | 0 |
| samples | growth-chart | 4 | 4 | 0 | 0 |
| samples | insurance-card | 5 | 5 | 0 | 0 |
| samples | ips-eu | 1 | 1 | 0 | 0 |
| samples | ips-full | 6 | 0 | 13 | 3 |
| independent | ordinary specialties, EU excluded | 12 | 10 | 680 | 370 |
| independent | a0-baseline | 30 | 12 | 1006 | 512 |
| independent | bp-smbp | 1 | 1 | 0 | 0 |
| independent | cgm-agp | 1 | 1 | 0 | 0 |
| independent | dental-chart | 2 | 0 | 684 | 372 |
| independent | insurance-card | 1 | 1 | 0 | 0 |
| independent | ips-full | 7 | 0 | 90 | 24 |
| withheld | ordinary specialties, EU excluded | 6 | 6 | 0 | 0 |
| withheld | a0-baseline | 35 | 20 | 17806 | 6786 |
| withheld | ips-full | 6 | 1 | 27 | 11 |
| traces | ordinary specialties, EU excluded | 18 | 0 | 515 | 39 |
| traces | ecg-strip | 18 | 0 | 515 | 39 |

## Review thresholds

Sizes are bytes, enc and dec are warm thread CPU p90 milliseconds on originals. Peak decoder memory covers WASM linear memory after sequentially decoding all originals with the full catalog loaded.

| Measure | Baseline | Measured | Ratio |
| --- | --- | --- | --- |
| decoderBr | 274515 | 274515 | 1.00× |
| storeBytes | 8337851 | 8337851 | 1.00× |
| enc | 276.333 | 276.333 | 1.00× |
| dec | 38.745 | 38.745 | 1.00× |
| peakDecoderBytes | 150863872 | 150863872 | 1.00× |
