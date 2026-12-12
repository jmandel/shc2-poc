# Generic FHIR with Base

Use generic FHIR to share a Bundle without a specialty claim. This is also the starting point for a new card type whose author has published a shape but has no shared compression Pack yet. A new type can still apply its own issuer checks before encoding with Base.

The shared [FHIR Codec](../../spec/fhir-codec/SPEC.md) uses registry ID `2`. Its Base form carries no manifest hash. Readers preload Base and the decoder for the catalog release. [Inspect Base](https://lab.smarthealth.cards/packs/inspector/#a0-baseline) to see the shared data.

[Compose](https://lab.smarthealth.cards/compose/) preserves the supplied Bundle, including resource IDs, reference strings, narratives, extensions and decimal precision. To change content, make an explicit issuer decision before encoding. Exceeding a QR target does not trigger automatic edits.

The [examples](examples/) include two immunization records, a lab panel, an R5 medication summary, an IPS with external URLs and a link-only card. The last example has no inline Bundle. The reader needs a connection to retrieve the linked record.
