# Issue a card and read it offline

Follow the [setup](../../README.md#quick-start) once. Use the checkout root and example data only. The issuer and reader share a pinned catalog in this exercise. The commands create new files and refuse to overwrite them.

## Reader setup, before seeing a card

```sh
mkdir -p .scratch/tmp
export TMPDIR="$PWD/.scratch/tmp"
work=$(mktemp -d)
bun run card:offline install "$work/reader" bp-smbp
```

The reader installed a decoder, Base and the BP Pack. A reader application would get the expected release digest from its own distributor. Here it comes from the checkout. Adding European IPS is an explicit choice. It includes ordinary IPS. A Base-only reader can omit the names.

## Issuer setup

```sh
shape=cards/bp-smbp.json
record=codecs/bp-smbp/examples/minimal-7d.json
bun run card check "$shape" strict "$record"
bun run card encode "$shape" strict "$record" "$work/bp.bin"
```

Expect a strict match, 416 bytes and V15-L for an unsigned viewer QR. The issuer checks the selected shape and chooses the published Pack. Open mode permits local additions while still requiring the core. Generic encoding carries no specialty claim. A null QR size means the card exceeds one symbol with the chosen framing. Inspect the [preparation options](../../cards/README.md) before changing content.

## Read the bytes

```sh
bun run card:offline decode "$work/reader" "$work/bp.bin" > "$work/read.json"
bun run card check "$shape" open "$work/read.json"
```

The CLI reader accepts unsigned examples only. Replaying a Bundle through the clinical checks establishes whether those particular constraints match. For a real signature and raster scan, run the [signed walkthrough](journey.md). It checks the issuer, the card and both positive and negative reader behavior.

## Try declaring a profile explicitly

```sh
bun run card declare "$shape" strict "$record" "$work/declared.json"
bun run card encode "$shape" strict "$work/declared.json" "$work/declared.bin"
```

This optional operation appends a versioned profile canonical to `Bundle.meta.profile`, keeps prior declarations and checks again. Apply it before signing or binding a link. Look at the change in card size. A receiver can check the same clinical requirements without the declaration.

## Try a Health Link without a Bundle

```sh
bun run card encode fhir-generic open codecs/fhir-generic/examples/shlink-only.json "$work/link.bin"
bun run card:offline decode "$work/reader" "$work/link.bin" > "$work/link.json"
```

The example takes 156 bytes. Open the file locally. The only root member is `shlink`. The reader has recovered the access details and has no patient record to assess yet. Treat links containing keys as sensitive. Content retrieval and checking a linked response are separate from the offline scan.

## Repeat in the browser

Start the [local lab](http://localhost:4173/) with `bun run serve 4173`. Open Viewer in one tab, select BP under **Offline reader** and preload. Copy a BP card link from the gallery in a second tab. Disconnect the reader tab and paste the link. Use **Clinical** and **FHIR** to switch between the summary and source resources. Expand **Profile** in the header to see why the reader recognized blood pressure, which requirements passed and how any declarations were handled. The same measurement codes can identify a candidate without a declaration. Open **Protocol** for the byte breakdown. Select **Run all profile checks** to compare that Bundle with every installed definition. A link-only card has no inline result. The installation lasts until the tab is reloaded. Reconnect before testing remote links or online authentication.

The [publication guide](../card-ecosystem.md) describes updates, retention, trust and the responsibilities of each participant.
