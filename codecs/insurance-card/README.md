# Health insurance and benefits

## Issuer checks

The [card shape](../../cards/insurance-card.json) expects an R4 `collection` Bundle with one named Patient, a resource in each entry and distinct full URLs where supplied. Include an Organization and exactly one Coverage with both a beneficiary and a payor.

The example plans add contacts, cost sharing and pharmacy identifiers. The core does not require a complete benefits schedule.

[Open and strict profiles](https://lab.smarthealth.cards/profiles/#insurance-card) share this core. Strict mode adds the closure rules in the shape. Open mode keeps extra information. A missing core fact blocks issuance in either mode. You can encode the Bundle separately as generic FHIR.

## Compression

[Compose](https://lab.smarthealth.cards/compose/?codec=insurance-card) selects [`insurance-card`](../../packs/insurance-card.json) for this card type. The Pack predicts recurring Coverage links, currencies and InsurancePlan fields. Identifiers, service contacts and plan-specific terms remain in the selected Bundle.

[Inspect the Pack](https://lab.smarthealth.cards/packs/inspector/#insurance-card) to see its predictions. When a prediction misses, the codec carries the actual value. Both modes use the same Pack.

## FHIR mapping in the examples

The [reference profiles](profiles/) document the sample conventions below. The issuer checks above determine which of these details are required.

The sample cards in [`examples/`](examples/) are closed `collection` Bundles that use `fullUrl` `resource:N`:

| Entries | Resource | Notes |
|---|---|---|
| `resource:0` | Patient | member ID (`v2-0203#MB`), name, birth date, optional PCP reference |
| `resource:1` | Organization | payer: `organization-type#pay`, optional `payerid`, contacts |
| `resource:2` | Coverage | member ID, plan type, subscriber, period, classes, cost to beneficiary |
| next, optional | RelatedPerson | subscriber, when it isn't the patient |
| next, optional | Practitioner | primary care provider |
| next, optional | InsurancePlan | the same cost rows as a benefit summary |

- **Coverage plan type**: coded twice, as v3 ActCode and the lab plan-type code (for example `PPO` + `ppo`, `HIP` + `hdhp`, `MCPOL` + `medicare-advantage`).
- **Coverage classes**: `group` and `plan`, plus `rxbin`, `rxpcn`, `rxgroup` and `rxid` when present.
- **Card note**: carried in `C4DIC-AdditionalCardInformation-extension`.
- **Cost rows**: pair a CARIN or HL7 copay type with a lab benefit type (for example `gpvisit` + `pcp`). The amount is a plain USD `valueMoney`, or a `C4DIC-BeneficiaryCostString-extension` string such as "20% after deductible".
- **Organization contacts**: member services `PATINF`, provider, pharmacy, behavioral health, nurse line (`virtual`) and claims address (`PAYOR`).
- **InsurancePlan**: puts deductibles and out-of-pocket maximums in `generalCost`, and the other rows in `specificCost`, grouped `medical` / `pharmacy` / `other`.

These extensions illustrate the reference fixtures. Open issuance can carry additional extensions.
