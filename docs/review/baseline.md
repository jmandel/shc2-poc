# Review baselines

Upstream main was `944c887ae42bec10e7d84f082913b8e0c2ef6df7` at review start. The prior proposal was `cdd1db7`. To replay, use the [benchmark prerequisites and archive procedure](../proposal/bench-method.md#reproduction) to build main and the previous proposal into separate trees. Supply those roots to the comparison command. The previous proposal needs its own build because this branch changed decoder validation.

```sh
bash tools/review/baseline.sh /path/to/main /path/to/previous-proposal
python3 tools/review/inventory.py 944c887 cdd1db7
```

Using Bun 1.4.4, the review reran both sets of modules on the same inputs. All six result files matched the archived JSON byte for byte, including input hashes, pinned modules, object sizes, fit and reported differences. Timings vary and are saved separately. See [methods and pins](../proposal/bench-method.md) and the [per-build results](../../measurements/proposal-bench/report.md).

| Population | Cases | Main bytes | Previous proposal bytes | Exact on main | Exact on proposal |
|---|---:|---:|---:|---:|---:|
| Original | 69 | 65,924 | 59,263 | 69 | 69 |
| Mixed | 10 | 25,882 | 23,216 | 10 | 10 |
| External | 42 | 119,554 | 96,740 | 38 | 42 |

Four [upstream external cases](../../measurements/proposal-bench/main-independent.json) have mismatches. The upstream aggregate includes those failures and cannot serve as a lossless comparison of all 42. Original V25-L fits with the viewer prefix and 40-byte reserve rose from 47 to 49.

## Current replay

All 121 rows match the previous proposal after enforcing exact range stream termination. Module pins and sizes changed. See the [current four-build comparison](../../measurements/proposal-bench/report.md). The decoder grew by 11 bytes before Brotli. Run the comparison above to check both baselines and the current candidate, including all fit decisions and decoded differences.

## Repository inventory

Each triplet counts files, physical lines and bytes in regular files from Git archives. Lines include blanks, comments and embedded tests. Files with NUL bytes contribute zero lines. The last three rows count root package entries. [Counting rules](../../tools/review/inventory.py) exclude untracked outputs, installed packages and build caches. The generated category groups FSH output and measurements. Other tracked files include docs, fixtures, pinned assets and configuration. Directory totals describe maintenance surface, with no adjustment for complexity.

| Group | 944c887 | cdd1db7 |
|---|---:|---:|
| Card code and FSH | 129 / 83,544 / 3,199,477 | 96 / 56,188 / 2,200,577 |
| Generated profiles and measurements | 328 / 67,002 / 1,801,664 | 309 / 86,257 / 3,312,338 |
| Library | 21 / 11,843 / 426,588 | 26 / 11,167 / 407,043 |
| Other source | 13 / 1,549 / 70,824 | 17 / 2,126 / 93,008 |
| Other tracked files | 539 / 417,343 / 31,217,927 | 461 / 330,148 / 29,112,321 |
| Rust engine and tools | 17 / 21,342 / 970,255 | 22 / 14,681 / 669,858 |
| Tests | 82 / 32,595 / 1,411,502 | 81 / 28,330 / 1,244,437 |
| Tools | 23 / 11,352 / 487,491 | 82 / 18,034 / 765,327 |
| Verification | 6 / 904 / 30,136 | 6 / 904 / 30,136 |
| Website | 165 / 76,314 / 2,900,738 | 160 / 66,546 / 2,520,546 |
| dependencies | 4 | 5 |
| devDependencies | 4 | 4 |
| scripts | 14 | 23 |

The main areas to investigate are card-specific code and FSH, website duplication and the expanded tool collection. Both trees have a web UI, library, compiler and Rust runtime. The proposal adds a distinct authoring workflow under `tools/cards` and `cards`. The [walkthrough](journey.md) identifies six handoffs. For the final review, compare how many decisions an issuer and a reader must make at each handoff as well as the source counts.
