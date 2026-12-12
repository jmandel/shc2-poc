# Prepare and issue a card

Use fictional data only. The browser runs the lab encoder locally. The demo signing keys are public. Anyone can produce those signatures. The [issuer walkthrough](journey.md) shows how a separate reader checks an expected issuer and key.

## Try two decisions

1. Start the [local lab](../../README.md#quick-start) and open [a week of blood pressure readings](http://localhost:4173/compose/?codec=bp-smbp&sample=minimal-7d). Select **Strict**. Inspect the source JSON. The shape check assumes valid FHIR. The unsigned card takes 416 bytes. Choose **Inline Classical** to try ES384. The result takes 549 bytes. The lab signs as `lab.smarthealth.cards`, three bytes longer than `issuer.example.org` in the CLI walkthrough. Changing the QR target updates the fit indicator while retaining the exact signed card. A shorter local URL prefix may also change the smallest QR version.
2. Open [the cycle log](http://localhost:4173/compose/?codec=cycle-log&sample=copper-iud). Its example collection uses positional `resource:N` addresses. Choose that ordering option, then the **90 calendar days** recipe. Inspect the receipt, selected Bundle and conformance. Choose **Compare before and after**. On this example the original and ordered payloads each take 483 bytes. The shorter history takes 254 bytes. The 229 bytes saved come from omitting information. These are SH2 payload sizes before outer framing and authentication. Edit the source and both selections clear. Leaving preparation off keeps the complete Bundle.

The demo only offers these recipes for strict inputs. An issuer can define other preparation rules and policy. Issuing a generic card remains a separate decision after a failed specialty check. Switching to **Link-only card** omits the Bundle and the shape check. Opening a linked record requires its own access and verification decisions.

## What we checked

On 2026-12-12 a scripted issuer exercise ran in a clean archive of `1ec9d9a`. It used the [quickstart](quickstart.md) and [signed scan](journey.md) commands with the supplied records. File creation times put the first unsigned BP card 2 minutes 28 seconds after archive extraction began. The first BP verification report followed four seconds later. The BP card matched strict after offline decode. Adding the optional versioned profile declaration took it from 416 to 437 bytes. A bare Health Link took 156 bytes. Both signed QR scans passed at 546 and 653 bytes. A timed repeat of the CLI steps took 8.0 seconds with dependencies and generated assets already installed. The agent used the existing toolchain and cache. Human setup and learning time remain unknown. No changes to the CLI or input records were needed. Port 4173 was occupied locally and the nested checkout path was too long for a Chromium socket. The browser checks use an ephemeral port and a shorter scratch directory.

After building, run these checks from the checkout root with Bun, Chromium at `/usr/bin/chromium` and the generated Packs and WASM files.

```sh
mkdir -p .scratch/tmp
export TMPDIR="$PWD/.scratch/tmp"
bun test web/stores/compose-store.test.ts web/pages/explore
bun tools/site-qa/access.ts
bun tools/site-qa/check-issuer.ts
```

The [issuer check](../../tools/site-qa/check-issuer.ts) verified actual signed output from the browser. Adding an 8,192-character synthetic high-entropy Observation note increased the signed BP card from 549 to 6,162 bytes. Both matched strict, verified with the demo public key and recovered the input including numeric precision. The larger card exceeded V40-L and remained available as a file. Changing the target left its signed bytes identical. The check also exercised a stalled validation worker, strict refusal, open recovery, rejected corrupt installations, and disconnected IPS reading with and without the optional European Pack.

The [access check](../../tools/site-qa/access.ts) exercised the gallery, capacity and compression views, card anatomy, composition, the reader and the author workshop. It checked for a single main landmark, accessible control and image names, keyboard access, and page overflow. Fixes included unnamed sliders, wrapping at 320 pixels, correct sample names after importing a record, native radio buttons for Health Link mode and a skip link that previously overwrote the scanned card fragment. A visual review at 375 pixels also revealed a clipped source label and an overly wide QR version value. The label now wraps, and the version uses the shorter V14-L form. A missing example, an unsupported codec, a malformed workshop definition and a 130-byte Health Link label all surfaced visible errors. The retry and reset controls recovered the example and workshop.

### Browser coverage and limits

Chromium 157 on Linux, driven through DevTools, simulated 320, 375 and 1,280 CSS pixels. The narrowest layout used a 20 px default font and the others used 16 px. All tested states fit without page-level horizontal scrolling. A sample run with the browser HTTP cache cleared before each route measured elapsed time to each test marker over localhost.

| Journey | Marker | Elapsed |
| --- | --- | ---: |
| Home | Gallery image element | 214 ms |
| Explore | First measured result | 921 ms |
| Compose | First card link | 1,204 ms |
| Anatomy | Page heading | 157 ms |
| Viewer | Setup control | 459 ms |
| Viewer with BP card | Decoded record action | 1,162 ms |
| Author | Definition editor | 269 ms |

The test polls the DOM after a 150 ms delay. Timings include automation overhead and depend on machine load. Browser storage can persist across routes. The checks use the Chromium accessibility tree. Real screen-reader speech, physical touch and camera scanning, other browser engines and network conditions need separate field testing.
