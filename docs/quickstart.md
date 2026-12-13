# Issue a card and read it offline

Put a week of home blood pressure readings on a card, then read it with a local installation. Use the [repository setup](../README.md#quick-start) first. Run these commands in one shell from the checkout root. They use synthetic records and a private work directory.

## Install the reader before seeing a card

```sh
mkdir -p .scratch/tmp
export TMPDIR="$PWD/.scratch/tmp"
work=$(mktemp -d)
bun run card:offline install "$work/reader" bp-smbp
```

This installs the decoder, Base and the shared blood pressure Pack from the checkout’s pinned catalog. Base supports generic FHIR. Each additional Pack gives the decoder reusable information for one group of records. The reader needs the exact Pack named on a card to open it offline.

## Choose the record and issue it

```sh
shape=cards/bp-smbp.json
record=codecs/bp-smbp/examples/minimal-7d.json
bun run card check "$shape" strict "$record"
bun run card encode "$shape" strict "$record" "$work/bp.bin"
```

Look for a strict match, then read the card size and smallest viewer QR version from the encoder. This example keeps every entry and uses the recommended Pack. Its unsigned card carries a corruption check. Anyone could have created it.

**Strict** requires the reviewed compact form. **Open** keeps the same required facts and allows extra FHIR content. Neither can issue a BP card if a required fact is missing. These checks assume valid FHIR R4. The QR can still be too large for one symbol in either mode. See [preparation choices](compose.md) before changing the record.

## Read and check the result

```sh
bun run card:offline decode "$work/reader" "$work/bp.bin" > "$work/read.json"
bun run card check "$shape" open "$work/read.json"
```

Inspect `read.json`. The reader recovered the Bundle and can run the [BP definition](../cards/bp-smbp.json) locally. A strict match also satisfies the open rules. This command reads unsigned cards. For a scan with an issuer signature and a trusted test key, follow the [signed walkthrough](journey.md).

## Try a profile declaration

```sh
bun run card declare "$shape" strict "$record" "$work/declared.json"
bun run card encode "$shape" strict "$work/declared.json" "$work/declared.bin"
wc -c "$work/bp.bin" "$work/declared.bin"
```

Declaring a profile adds its versioned address to `Bundle.meta.profile` and checks the result. Compare the two sizes. The declaration is optional. It gives the reader a reason to check the profile, and the reader still evaluates the content.

## Carry a link instead

```sh
bun run card encode fhir-generic open codecs/fhir-generic/examples/shlink-only.json "$work/link.bin"
bun run card:offline decode "$work/reader" "$work/link.bin" > "$work/link.json"
```

Open `link.json` locally. Its only root member is `shlink`. The reader has the access details and no inline record to assess. A link can contain a key. Keep it private and ask before fetching the linked content. Check the response separately.

## Try the same reader in a browser

In the [viewer](https://lab.smarthealth.cards/view/), select blood pressure under **Offline reader** and preload it. Copy a BP card link from the [gallery](https://lab.smarthealth.cards/) in another tab. Disconnect the reader tab, paste the link and compare **Clinical** with **FHIR**. Expand **Profile** to inspect the local checks. Open **Protocol** to see the encoded bytes or run every installed profile check. This browser installation lasts until you reload the tab.
