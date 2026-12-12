# Candidate versus the frozen baseline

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
| cycle-log/med-doses/entries-shuffled | 2697 | 2923 | 2647 | True |
| cycle-log/perimenopause/entries-shuffled | 2676 | 2900 | 2553 | True |
| eye-exam/poag-glaucoma-3yr/refs-urn-uuid | 2839 | 2867 | 2635 | True |
| growth-chart/full-childhood-0-to-18y/ids-uuid | 2842 | 1987 | 1975 | True |

## Extra local codings

Single appends to one concept. First and last add to every concept. Deltas compare each case to its original on this build.

| Scope | Added per concept | Cases | Total B | Added B p50 / p90 | V20 | V25 | V30 | V35 | V40 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| single | 1 | 14 | 7862 | 23 / 25 | 10 | 12 | 14 | 14 | 14 |
| single | 2 | 14 | 7970 | 31 / 32 | 10 | 12 | 14 | 14 | 14 |
| single | 5 | 14 | 8278 | 53 / 56 | 10 | 12 | 14 | 14 | 14 |
| single | 10 | 14 | 8757 | 86.5 / 91 | 10 | 12 | 14 | 14 | 14 |
| first | 1 | 14 | 9221 | 71.5 / 347 | 10 | 12 | 13 | 14 | 14 |
| first | 2 | 14 | 9939 | 99.5 / 464 | 10 | 12 | 13 | 14 | 14 |
| first | 5 | 14 | 12352 | 170.5 / 1174 | 8 | 9 | 13 | 13 | 14 |
| first | 10 | 14 | 15922 | 296.5 / 1770 | 7 | 8 | 11 | 13 | 13 |
| last | 1 | 14 | 9213 | 71.5 / 347 | 10 | 12 | 13 | 14 | 14 |
| last | 2 | 14 | 9937 | 99.5 / 469 | 10 | 12 | 13 | 14 | 14 |
| last | 5 | 14 | 12342 | 170.5 / 1173 | 8 | 9 | 13 | 13 | 14 |
| last | 10 | 14 | 15915 | 296 / 1769 | 7 | 8 | 11 | 13 | 13 |

## Suites

Mean change gives each Pack family equal weight and excludes the additional regional IPS encoding. Fit counts refer to the measured build. Totals include the regional case where present.

| Suite | n | Baseline B | Measured B | Change | Mean change | V20 | V25 | V30 | V35 | V40 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| samples | 69 | 62626 | 59263 | -5.37% | -6.30% | 41 | 49 | 56 | 69 | 69 |
| samples except EU | 68 | 61245 | 57937 | -5.40% | — | 41 | 49 | 55 | 68 | 68 |
| independent | 42 | 116310 | 96740 | -16.83% | -16.45% | 18 | 22 | 23 | 27 | 32 |
| mixed | 10 | 25484 | 23216 | -8.90% | -8.09% | 0 | 0 | 2 | 4 | 8 |
| mutations | 3702 | 5676005 | 5390838 | -5.02% | -7.31% | 1870 | 2449 | 2792 | 3467 | 3530 |
| mutations except ids-uuid | 3633 | 5050613 | 4768675 | -5.58% | — | 1857 | 2427 | 2761 | 3424 | 3486 |
| mutations except EU | 3639 | 5571904 | 5291844 | -5.03% | — | 1870 | 2449 | 2745 | 3408 | 3469 |
| combinations | 96 | 96488 | 89471 | -7.27% | -7.27% | 60 | 75 | 78 | 81 | 90 |
| boundary | 30 | 51645 | 47743 | -7.56% | -7.56% | 6 | 12 | 18 | 24 | 30 |
| coding | 168 | 158153 | 127708 | -19.25% | -12.55% | 110 | 130 | 156 | 164 | 166 |
| coding except EU | 156 | 130509 | 101477 | -22.25% | — | 110 | 130 | 152 | 156 | 156 |
| withheld | 41 | 661080 | 479820 | -27.42% | -21.20% | 2 | 7 | 8 | 12 | 17 |
| traces | 18 | 111372 | 106374 | -4.49% | -4.49% | 5 | 7 | 9 | 12 | 12 |

## QR transitions with the issuer reserve

| Suite | V | Before | After | Gained | Lost | Before excess B | After excess B |
| --- | --- | --- | --- | --- | --- | --- | --- |
| samples | 20 | 37 | 41 | 4 | 0 | 22093 | 19565 |
| samples | 25 | 48 | 49 | 1 | 0 | 12098 | 10427 |
| samples | 30 | 54 | 56 | 2 | 0 | 4098 | 2930 |
| samples | 35 | 69 | 69 | 0 | 0 | 0 | 0 |
| samples | 40 | 69 | 69 | 0 | 0 | 0 | 0 |
| samples except EU | 20 | 37 | 41 | 4 | 0 | 21481 | 19008 |
| samples except EU | 25 | 48 | 49 | 1 | 0 | 11896 | 10280 |
| samples except EU | 30 | 53 | 55 | 2 | 0 | 4098 | 2930 |
| samples except EU | 35 | 68 | 68 | 0 | 0 | 0 | 0 |
| samples except EU | 40 | 68 | 68 | 0 | 0 | 0 | 0 |
| independent | 20 | 16 | 18 | 2 | 0 | 89520 | 70927 |
| independent | 25 | 20 | 22 | 2 | 0 | 79736 | 61936 |
| independent | 30 | 22 | 23 | 1 | 0 | 70579 | 52939 |
| independent | 35 | 24 | 27 | 3 | 0 | 60020 | 43344 |
| independent | 40 | 29 | 32 | 3 | 0 | 49778 | 36056 |
| mixed | 20 | 0 | 0 | 0 | 0 | 17794 | 15526 |
| mixed | 25 | 0 | 0 | 0 | 0 | 13694 | 11426 |
| mixed | 30 | 2 | 2 | 0 | 0 | 9338 | 7218 |
| mixed | 35 | 3 | 4 | 1 | 0 | 4992 | 3228 |
| mixed | 40 | 6 | 8 | 2 | 0 | 1468 | 428 |
| mutations | 20 | 1711 | 1870 | 160 | 1 | 3354568 | 3113492 |
| mutations | 25 | 2345 | 2449 | 104 | 0 | 2696578 | 2509612 |
| mutations | 30 | 2718 | 2792 | 75 | 1 | 2171711 | 2019093 |
| mutations | 35 | 3438 | 3467 | 29 | 0 | 1808181 | 1731297 |
| mutations | 40 | 3511 | 3530 | 19 | 0 | 1669530 | 1603712 |
| mutations except ids-uuid | 20 | 1698 | 1857 | 160 | 1 | 2778027 | 2539835 |
| mutations except ids-uuid | 25 | 2324 | 2427 | 103 | 0 | 2141524 | 1957279 |
| mutations except ids-uuid | 30 | 2688 | 2761 | 74 | 1 | 1636269 | 1485714 |
| mutations except ids-uuid | 35 | 3395 | 3424 | 29 | 0 | 1290774 | 1215061 |
| mutations except ids-uuid | 40 | 3468 | 3486 | 18 | 0 | 1168815 | 1104053 |
| mutations except EU | 20 | 1711 | 1870 | 160 | 1 | 3298914 | 3062945 |
| mutations except EU | 25 | 2345 | 2449 | 104 | 0 | 2666754 | 2484895 |
| mutations except EU | 30 | 2672 | 2745 | 74 | 1 | 2160985 | 2010768 |
| mutations except EU | 35 | 3380 | 3408 | 28 | 0 | 1804694 | 1728452 |
| mutations except EU | 40 | 3451 | 3469 | 18 | 0 | 1668614 | 1603030 |
| combinations | 20 | 57 | 60 | 3 | 0 | 45133 | 40311 |
| combinations | 25 | 69 | 75 | 6 | 0 | 31904 | 28214 |
| combinations | 30 | 78 | 78 | 0 | 0 | 22655 | 19518 |
| combinations | 35 | 78 | 81 | 3 | 0 | 12503 | 9783 |
| combinations | 40 | 90 | 90 | 0 | 0 | 4993 | 3742 |
| boundary | 20 | 3 | 6 | 3 | 0 | 28613 | 25156 |
| boundary | 25 | 9 | 12 | 3 | 0 | 18808 | 15990 |
| boundary | 30 | 15 | 18 | 3 | 0 | 10703 | 8615 |
| boundary | 35 | 21 | 24 | 3 | 0 | 3940 | 2759 |
| boundary | 40 | 27 | 30 | 3 | 0 | 64 | 0 |
| coding | 20 | 104 | 110 | 6 | 0 | 68982 | 40618 |
| coding | 25 | 118 | 130 | 12 | 0 | 45338 | 19331 |
| coding | 30 | 152 | 156 | 4 | 0 | 30697 | 8782 |
| coding | 35 | 160 | 164 | 4 | 0 | 24516 | 4495 |
| coding | 40 | 160 | 166 | 6 | 0 | 19380 | 2184 |
| coding except EU | 20 | 104 | 110 | 6 | 0 | 50566 | 23615 |
| coding except EU | 25 | 118 | 130 | 12 | 0 | 31842 | 7248 |
| coding except EU | 30 | 148 | 152 | 4 | 0 | 21853 | 1117 |
| coding except EU | 35 | 152 | 156 | 4 | 0 | 19203 | 0 |
| coding except EU | 40 | 152 | 156 | 4 | 0 | 16635 | 0 |
| withheld | 20 | 2 | 2 | 0 | 0 | 629886 | 448765 |
| withheld | 25 | 4 | 7 | 3 | 0 | 613995 | 433493 |
| withheld | 30 | 8 | 8 | 0 | 0 | 598263 | 418210 |
| withheld | 35 | 10 | 12 | 2 | 0 | 579779 | 400620 |
| withheld | 40 | 14 | 17 | 3 | 0 | 560705 | 383550 |
| traces | 20 | 5 | 5 | 0 | 0 | 98353 | 93453 |
| traces | 25 | 6 | 7 | 1 | 0 | 93428 | 88563 |
| traces | 30 | 9 | 9 | 0 | 0 | 88866 | 84180 |
| traces | 35 | 12 | 12 | 0 | 0 | 85177 | 80574 |
| traces | 40 | 12 | 12 | 0 | 0 | 81325 | 76722 |

## Pack families

| Suite | Family | n | Baseline B | Measured B | Change | Before p50 / p90 B | After p50 / p90 B |
| --- | --- | --- | --- | --- | --- | --- | --- |
| samples | a0-baseline | 5 | 2493 | 2031 | -18.53% | 458 / 918 | 341 / 711 |
| samples | bp-smbp | 4 | 2801 | 2662 | -4.96% | 671 / 1020 | 635 / 976 |
| samples | cgm-agp | 5 | 6361 | 6104 | -4.04% | 1516 / 1965 | 1398 / 1895 |
| samples | cycle-log | 20 | 19843 | 19286 | -2.81% | 801 / 1984 | 791 / 1959 |
| samples | dental-chart | 4 | 1553 | 1523 | -1.93% | 394 / 458 | 386 / 451 |
| samples | ecg-strip | 9 | 16165 | 15046 | -6.92% | 1849 / 2117 | 1713 / 1971 |
| samples | eye-exam | 6 | 3323 | 2896 | -12.85% | 443 / 1122 | 428.5 / 888 |
| samples | growth-chart | 4 | 1440 | 1401 | -2.71% | 429 / 435 | 414.5 / 425 |
| samples | insurance-card | 5 | 2774 | 2628 | -5.26% | 479 / 911 | 456 / 861 |
| samples | ips-eu | 1 | 1381 | 1326 | -3.98% | 1381 / 1381 | 1326 / 1326 |
| samples | ips-full | 6 | 4492 | 4360 | -2.94% | 682.5 / 1383 | 668.5 / 1328 |
| independent | a0-baseline | 30 | 57527 | 47452 | -17.51% | 735 / 3466 | 621 / 2224 |
| independent | bp-smbp | 1 | 3198 | 2346 | -26.64% | 3198 / 3198 | 2346 / 2346 |
| independent | cgm-agp | 1 | 827 | 752 | -9.07% | 827 / 827 | 752 / 752 |
| independent | dental-chart | 2 | 14710 | 12132 | -17.53% | 7355 / 8585 | 6066 / 6986 |
| independent | insurance-card | 1 | 2687 | 2342 | -12.84% | 2687 / 2687 | 2342 / 2342 |
| independent | ips-full | 7 | 37361 | 31716 | -15.11% | 5036 / 10675 | 4401 / 8829 |
| mixed | a0-baseline | 3 | 8678 | 7725 | -10.98% | 3007 / 3640 | 2662 / 3209 |
| mixed | bp-smbp | 2 | 5489 | 5117 | -6.78% | 2744.5 / 2983 | 2558.5 / 2787 |
| mixed | dental-chart | 1 | 2253 | 2018 | -10.43% | 2253 / 2253 | 2018 / 2018 |
| mixed | ecg-strip | 1 | 2788 | 2525 | -9.43% | 2788 / 2788 | 2525 / 2525 |
| mixed | eye-exam | 1 | 1630 | 1563 | -4.11% | 1630 / 1630 | 1563 / 1563 |
| mixed | growth-chart | 1 | 3194 | 2897 | -9.30% | 3194 / 3194 | 2897 / 2897 |
| mixed | insurance-card | 1 | 1452 | 1371 | -5.58% | 1452 / 1452 | 1371 / 1371 |
| mutations | a0-baseline | 253 | 132673 | 109212 | -17.68% | 464 / 936 | 359 / 728 |
| mutations | bp-smbp | 238 | 203593 | 192844 | -5.28% | 709 / 1163 | 670 / 1079 |
| mutations | cgm-agp | 265 | 1018483 | 987197 | -3.07% | 1657 / 7256 | 1613 / 6904 |
| mutations | cycle-log | 958 | 2339274 | 2259895 | -3.39% | 1041.5 / 4386 | 950 / 4245 |
| mutations | dental-chart | 216 | 145652 | 128050 | -12.08% | 468 / 1405 | 459.5 / 1152 |
| mutations | ecg-strip | 499 | 907855 | 842574 | -7.19% | 1860 / 2117 | 1730 / 1976 |
| mutations | eye-exam | 345 | 227361 | 200581 | -11.78% | 550 / 1177 | 532 / 958 |
| mutations | growth-chart | 208 | 94566 | 91516 | -3.23% | 451 / 599 | 438 / 562 |
| mutations | insurance-card | 279 | 168856 | 159856 | -5.33% | 537 / 944 | 512 / 893 |
| mutations | ips-eu | 63 | 104101 | 98994 | -4.91% | 1436 / 2120 | 1379 / 2023 |
| mutations | ips-full | 378 | 333591 | 320119 | -4.04% | 751 / 1431 | 730 / 1381 |
| combinations | bp-smbp | 96 | 96488 | 89471 | -7.27% | 561 / 2566 | 501 / 2422 |
| boundary | bp-smbp | 30 | 51645 | 47743 | -7.56% | 1625.5 / 2829 | 1499 / 2644 |
| coding | a0-baseline | 12 | 4649 | 3815 | -17.94% | 366 / 474 | 298 / 402 |
| coding | bp-smbp | 24 | 22926 | 21847 | -4.71% | 1024 / 1370 | 974.5 / 1303 |
| coding | cgm-agp | 12 | 7516 | 7387 | -1.72% | 613.5 / 686 | 602.5 / 674 |
| coding | cycle-log | 24 | 19700 | 19321 | -1.92% | 755.5 / 1596 | 744.5 / 1558 |
| coding | dental-chart | 12 | 33809 | 11309 | -66.55% | 1096.5 / 8989 | 705.5 / 2069 |
| coding | ecg-strip | 12 | 17087 | 13781 | -19.35% | 1403.5 / 1562 | 1130 / 1276 |
| coding | eye-exam | 12 | 2963 | 2870 | -3.14% | 220.5 / 412 | 216 / 393 |
| coding | growth-chart | 24 | 9730 | 9522 | -2.14% | 406 / 631 | 397.5 / 613 |
| coding | insurance-card | 12 | 3203 | 3082 | -3.78% | 242.5 / 424 | 235.5 / 401 |
| coding | ips-eu | 12 | 27644 | 26231 | -5.11% | 1951.5 / 4174 | 1861.5 / 3931 |
| coding | ips-full | 12 | 8926 | 8543 | -4.29% | 643.5 / 1294 | 621 / 1217 |
| withheld | a0-baseline | 35 | 627773 | 451274 | -28.12% | 3853 / 59056 | 3184 / 45258 |
| withheld | ips-full | 6 | 33307 | 28546 | -14.29% | 5594.5 / 8830 | 4897 / 7187 |
| traces | ecg-strip | 18 | 111372 | 106374 | -4.49% | 1598.5 / 26268 | 1571 / 25027 |

## Default choice

The exhaustive research comparison includes Base and the regional Pack unless indicated. The rank file records every size, including the full digest where applicable.

| Suite | Pack | n | Best or tied | Total excess B | Max excess B |
| --- | --- | --- | --- | --- | --- |
| samples | ordinary specialties, EU excluded | 63 | 63 | 0 | 0 |
| samples | a0-baseline | 5 | 4 | 49 | 49 |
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
| independent | ordinary specialties, EU excluded | 12 | 10 | 555 | 302 |
| independent | a0-baseline | 30 | 27 | 117 | 65 |
| independent | bp-smbp | 1 | 1 | 0 | 0 |
| independent | cgm-agp | 1 | 1 | 0 | 0 |
| independent | dental-chart | 2 | 0 | 555 | 302 |
| independent | insurance-card | 1 | 1 | 0 | 0 |
| independent | ips-full | 7 | 0 | 99 | 27 |
| withheld | ordinary specialties, EU excluded | 6 | 4 | 9 | 6 |
| withheld | a0-baseline | 35 | 34 | 50 | 50 |
| withheld | ips-full | 6 | 0 | 26 | 6 |
| traces | ordinary specialties, EU excluded | 18 | 0 | 532 | 34 |
| traces | ecg-strip | 18 | 0 | 532 | 34 |

## Review thresholds

Sizes are bytes, enc and dec are warm thread CPU p90 milliseconds on originals. Peak decoder memory covers WASM linear memory after sequentially decoding all originals with the full catalog loaded.

| Measure | Baseline | Measured | Ratio |
| --- | --- | --- | --- |
| decoderBr | 274515 | 278569 | 1.01× |
| storeBytes | 8337851 | 8338448 | 1.00× |
| enc | 276.333 | 180.65 | 0.65× |
| dec | 38.745 | 55.499 | 1.43× |
| peakDecoderBytes | 150863872 | 155189248 | 1.03× |

## Required tradeoff review

5 rows lost a fit at one or more envelope/threshold combinations. Review losses.csv before adoption.
