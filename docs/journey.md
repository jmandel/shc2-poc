# Follow a signed card through an offline scan

Can a clinic read and verify a printed report without contacting the issuer? This exercise makes a QR, scans its actual pixels and checks the result in a fresh process with network requests disabled. It uses two synthetic records and a freshly generated ES384 test key.

## Make and scan two cards

Complete the [local setup](../README.md#quick-start) and install `zbarimg`. From the repository root, run the following commands.

```sh
mkdir -p .scratch/tmp
export TMPDIR="$PWD/.scratch/tmp"
out=$(mktemp -d)/journey
bun tools/journey.ts "$out"
cat "$out/bp-smbp.report.json"
cat "$out/ips-full.report.json"
```

The [walkthrough script](../tools/journey.ts) creates a new output directory. It never opens the web address in the QR. It provisions the reader with the test public key in `issuer.json` and keeps the private key in memory. In a real installation the reader needs an independent reason to trust that key for the expected issuer.

## Trace the blood pressure report

| Stage | Inspect in the output directory | What to check |
| --- | --- | --- |
| Install | `bp-smbp/` | The reader has the pinned decoder, Base and BP Pack before the scan. |
| Select | `bp-smbp.json` | The [source report](../codecs/bp-smbp/examples/minimal-7d.json) satisfies the strict BP requirements. No entries are omitted. |
| Compress | `bp-smbp.bin` | This is the unsigned card. The report identifies the Pack by digest. |
| Sign | `bp-smbp.signed` | The issuer signs the compressed body. Subtract `unsigned` from `signed` in the report to measure the cost of authentication. |
| Print and scan | `bp-smbp.svg` and `bp-smbp.txt` | Compare the QR version in the report with the scanned viewer URL and numeric payload. |
| Verify and decode | `bp-smbp.decoded.json` | The reader checks the card, verifies the issuer signature, decodes the record and reassesses its clinical requirements. |

The report’s `sections` estimates how much space goes to structure, values and literal text. Those costs share one compressed stream. A change to one field can affect the cost of later fields.

## Inspect an open patient summary

The second card starts with a [transfer summary](../codecs/ips-full/examples/ed-trauma-transfer.json). The issuer adds a Patient extension with decimal value `1.2500`. Compare `ips-full.json` with `ips-full.decoded.json`. The extension, decimal spelling and array order survive. The extra extension falls outside the strict definition while the required patient and document information still satisfy the open rules.

## Check the failure cases

The script changes a check byte and verifies that the reader rejects the damaged card. It also tries a different issuer identity and rejects that signature claim. Finally, a reader with only BP support cannot decode the IPS card even though the signature verifies. It needs the IPS Pack installed in advance.

These checks answer separate questions about corruption, issuer identity and compression support. For clinical requirements this exercise selects the definitions explicitly. The [browser reader](recognition.md) can also find candidates from the record itself.
