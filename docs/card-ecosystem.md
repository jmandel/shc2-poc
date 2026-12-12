# Proposing a new card type

A society can publish its clinical definition and issue generic Base-compressed data before anyone installs specialty compression data. Start with the [independent example](../tools/cards/example/README.md). The shared catalog needs no edits for this exercise.

1. **Describe the smallest useful record.** Start with profiles, a model or a generator. Publish the resulting FHIR constraints and examples. Review the open form and its generated strict closure. Include a missing-core counterexample, a conformant minimal record and a richer record with extra codings and extensions.
2. **Test the claim.** Run both forms against valid FHIR. Document which paths close, which extensions readers understand and how to handle unknown modifiers. Keep the claim separate from the Pack used to encode the data.
3. **Measure Base first.** Draft predictions from fixed values, patterns and small reviewed bindings. Add relationships that follow from the use case. Keep private examples and patient-specific values out of shared data. Compare on independent records with all header costs included.
4. **Publish when useful.** Ship the declarative source, immutable compiled objects, digest-pinned release and round-trip evidence. Ask for a shared default when savings justify installation across the intended population. An independent release can serve consenting readers in the meantime.
5. **Provision before scanning.** A reader selects supported types from a trusted release. Issuers can rely on Base and the listed default for each installed type. Additional choices require explicit agreement.
6. **Issue from the Bundle.** Choose strict or open mode. If the core fails, correct the input or explicitly choose generic FHIR. Report actual transport size. Authors may publish named selection steps, and issuers control their use and can add their own. Keep the original and reassess the result.

See the [architecture](proposal/design.md), [clinical tooling](../cards/README.md) and [release decisions](decisions.md).
