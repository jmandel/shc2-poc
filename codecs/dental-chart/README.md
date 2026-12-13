# Dental and periodontal chart

## Issuer checks

The [card shape](../../cards/dental-chart.json) expects an R4 `collection` Bundle with one named Patient, a resource in each entry and distinct full URLs where supplied. Include at least one Observation with a subject and a coding from `https://lab.smarthealth.cards/CodeSystem/dental-chart` in its code.

The core permits partial charts. A local code can accompany the required coding in open mode. A local code alone does not satisfy this particular requirement.

[Open and strict profiles](https://lab.smarthealth.cards/profiles/#dental-chart) share this core. Strict mode adds the closure rules in the shape. Open mode keeps extra information. A missing core fact blocks issuance in either mode. You can encode the Bundle separately as generic FHIR.

## Compression

[Compose](https://lab.smarthealth.cards/compose/?codec=dental-chart) selects [`dental-chart`](../../packs/dental-chart.json) for this card type. The Pack uses indexed tables for recurring tooth and observation structures. The reference charts illustrate how a repeated pattern differs from a finding that varies by site.

[Inspect the Pack](https://lab.smarthealth.cards/packs/inspector/#dental-chart) to see its predictions. When a prediction misses, the codec carries the actual value. Both modes use the same Pack.

## FHIR mapping in the examples

In the examples, each entry with `fullUrl` of `resource:N` carries the same decimal number as its string `resource.id`. Readers use clinical fields to interpret the resource.

The [reference profiles](profiles/) document the sample conventions below. The issuer checks above determine which of these details are required.

Entries appear in this order in the samples, with references written as `resource:N`:

| Entry | Profile | Content |
|---|---|---|
| Patient | `shc2-dental-chart-patient` | optional name and birthDate |
| Practitioner | `shc2-dental-chart-practitioner` | optional; examining clinician as `name.text`, referenced by every Observation `performer` |
| Observation `dental-chart#perio-summary` | `shc2-dental-chart-perio-summary` | 9 components: `teeth-present`, `teeth-missing`, `teeth-implants` (`{teeth}`), `sites-probed`, `sites-ge-4mm`, `sites-ge-6mm` (`{sites}`), `bop-percent` (`%`), `max-probing-depth` (`mm`), `active-caries-teeth` (`{teeth}`); optional note |
| Observation `dental-chart#tooth-status` | `shc2-dental-chart-tooth-status` | per charted tooth: `present`, `missing`, `implant`, `unerupted` or `root-tip` |
| Observation SNOMED `286546002` | `shc2-dental-chart-perio` | per tooth with perio data: `probing-<site>` and `margin-<site>` in `mm`, `bop-<site>` boolean, for sites MB, B, DB, ML, L, DL; `mobility` and `furcation` as integers |
| Observation SNOMED `80967001` | `shc2-dental-chart-caries` | per tooth with active caries: one `surface-<S>` coding per surface (M, O, D, B, L, I, F, R) |
| Observation `dental-chart#restoration-<kind>` | `shc2-dental-chart-restoration` | amalgam, composite, crown, veneer, pontic, root-canal or sealant; surfaces, or `full-tooth` when none are given |

Per-tooth entries come in ascending tooth order. Every Observation has `status: final`, category `exam`, `subject` = Patient and one `effectiveDateTime` shared by the whole chart. Each per-tooth `bodySite` carries three codings — SNOMED CT tooth structure, FDI (`11`–`48`) and ADA Universal (`1`–`32`) — and `text` such as `Tooth #3 (FDI 16)`.

The perio-summary in the samples carries `meta.tag` `https://lab.smarthealth.cards/CodeSystem/codec-provenance#codec-derived`. Compose computes those values and adds the tag (see below); the codec itself carries the summary as ordinary data and does not recompute it.
