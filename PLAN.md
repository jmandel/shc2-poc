# Prepare SHC2 for public technical review

**Goal** — Give FHIR implementers, compression researchers, potential adopters and independent protocol designers a proposal they can understand, try, implement and challenge. Deliver a clean branch and a candid recommendation on whether to merge it. Public deployment is a separate decision.

| Current position | Details |
| --- | --- |
| Branch | `codex/shc2-public-review`, starting at `codex/shc2-next` · `cdd1db7` |
| Phase | Architecture and public workflows. Baselines verified. |
| Next action | F1–F3 and H1 — extend independent decoding and test the public journeys from clean environments. |
| Waiting on | Nothing |
| Last update | 2026-12-12 |

## How to maintain this file

Use stable item IDs in commits, decisions and notes. Update the tracker as work changes. Keep the current position above short enough to resume after a break. Link detailed findings from the relevant row.

- **Planned** — scope recorded. **Active** — work underway. **Waiting** — name the dependency and the next independent task.
- **Review** — artifact available, acceptance check pending. **Done** — check passed, with a linked artifact and evidence. Reopen an item when its evidence becomes stale.
- **Dropped** — record the decision, evidence and effect on the goal. Keep unmet requirements visible in the final assessment.

Use the user question tool for consequential architecture, product and ecosystem choices. Present the alternatives, evidence and recommendation. Record the answer below. Proceed independently on reversible implementation details.

## Starting point and working principles

The [previous plan](docs/proposal/next.md), [capacity review](docs/proposal/results.md), [scorecard](measurements/next/selected/report.md), [four-build comparison](measurements/proposal-bench/report.md) and [open release issues](docs/decisions.md) are prior evidence. Verify which conclusions still hold as the design changes.

- Prioritize useful information per card. Accept reasonable increases in reader or catalog cost when the savings generalize. Measure both.
- Preserve open-world FHIR exactly. Both open and strict specialty claims require the core. Review the generated closed shape alongside the open shape. Keep successful decoding, conformance, authenticity and QR fit independently observable.
- Keep ordering, mapping and thinning visible at the Bundle stage. Authors can offer named steps. Issuers choose and authorize them, inspect effects and revalidate. An oversized card stays valid. Never silently remove content.
- Start with implicit Base, full SHA-256 specialty identities, nine default Packs and an optional European IPS Pack. Readers preload relevant support. Issuers should usually need one predictable choice. Test that expectation on unfamiliar inputs.
- Reconsider every design choice against evidence. Preserve useful capabilities and experimental records. Replace inherited abstractions freely. Compatibility with unpublished formats is optional.
- Keep large caches and temporary files on disk. From the repository root run `mkdir -p .scratch/tmp` and `export TMPDIR="$PWD/.scratch/tmp"` before builds and benchmarks.

## Work tracker

Begin with A1 and a reproducible baseline in C1 and G1. Use the same worked example across the guides, lab and specification. Exercise an independent implementation early enough to change the design. Finish by repeating the journeys from clean environments.

### A. Architecture and vocabulary

| ID | State | Deliverable and acceptance check | Evidence / notes |
| --- | --- | --- | --- |
| A1 | Done | Draw the end-to-end flow and inventory every concept, artifact and handoff. Explain what each party needs to know and what they can ignore. | [Signed journeys](docs/review/journey.md) |
| A2 | Done | Test simpler boundaries among card types, profiles, Packs, catalogs, codecs, authentication and transport. Show which distinctions survive concrete counterexamples. | [Boundaries](docs/card-ecosystem.md) |
| A3 | Active | Review each wire mechanism against measured benefit, complexity and failure behavior. Prototype high-payoff alternatives. Record keep, replace or remove decisions with comparisons. | Look for assumptions that break across independent publishers or releases. |

### B. Ecosystem and publication

| ID | State | Deliverable and acceptance check | Evidence / notes |
| --- | --- | --- | --- |
| B1 | Done | Map author, Pack publisher, issuer, reader, implementer and reviewer workflows. Specify inputs, outputs, responsibility and failure recovery at each handoff. | [Participant handoffs](docs/card-ecosystem.md) |
| B2 | Done | Define the published artifacts for a core shape and its reviewed open and strict forms. Show how independent authoring paths converge. Test missing core data, local codings, extensions and explicit generic issuance. | [Profile checks](tools/cards/example/README.md) |
| B3 | Done | Walk through publication, discovery, versioning, dependencies, governance, offline installation, update, rollback and old-card reading. Test absent, unknown and corrupt content. | [Release lifecycle](docs/card-ecosystem.md) and [transition test](src/pack-catalog.test.ts) |
| B4 | Done | Develop a new card type outside the nine using only public tooling and documentation. Publish a test release, measure it on unseen data, issue a card and read it offline in a clean client. Record every point that required insider help. | [Independent publication](tools/cards/example/README.md) |

### C. Useful capacity and compression research

| ID | State | Deliverable and acceptance check | Evidence / notes |
| --- | --- | --- | --- |
| C1 | Done | Pin upstream main and the prior proposal, inputs, toolchains, QR levels, prefixes and authentication budgets. Reproduce baseline results and document any differences. | [Reproduced baselines](docs/review/baseline.md) |
| C2 | Active | Define clinically meaningful loads and target capacities for BP, IPS, insurance, dental, cycle tracking, ECG, CGM, growth and eye care. Explain why each load matters before optimizing it. | [Earlier load study](measurements/next/loads.md) |
| C3 | Active | Attribute gaps to information content, representation and codec overhead. Vary order, identifiers, references, codings, extensions, narrative and combinations. Show compact IPS mapping alongside verbatim full documents. | Measure retained facts, readings, days and channels. |
| C4 | Active | Experiment on high-payoff gaps. Compare identical input, issuer-approved ordering and issuer-selected thinning separately. Measure Pack choice, interactions, regressions and reader costs on held-out sources. | Preserve failing examples and rejected results. Remove losing code. |
| C5 | Active | Publish reproducible comparisons against main and the prior branch, including exact recovery, fit crossings in both directions, remaining headroom and concise FHIR guidance. | Explain where the evidence is too narrow to generalize. |

### D. Public documentation

| ID | State | Deliverable and acceptance check | Evidence / notes |
| --- | --- | --- | --- |
| D1 | Review | Rewrite the repository entry point, overview and conceptual explainer. A newcomer can explain the purpose, offline assumptions and boundaries in ten minutes. | Use one vocabulary across docs, UI and code. |
| D2 | Done | Follow one understandable Bundle through preparation, encoding, signing, QR transport, reading and verification. Publish reproducible intermediate artifacts. | [Signed walkthrough](docs/review/journey.md) |
| D3 | Review | Write issuer, reader and card author guides. Run every command in clean environments. Include failures and recovery, with a route to B4. | Record prerequisites and time to first success. |
| D4 | Planned | Explain compression visually with concrete byte costs. Link to live examples, research methods, rejected alternatives, limitations, design rationale and open questions. | Check links and claims against the measured release. |

### E. Interactive lab

| ID | State | Deliverable and acceptance check | Evidence / notes |
| --- | --- | --- | --- |
| E1 | Done | Explore examples through clinical summaries, source FHIR, actual QR images and capacity. Make the first useful action obvious to a new visitor. | [Gallery and editor](tools/site-qa/explore.ts) |
| E2 | Active | Compose and issue. Edit FHIR, select a use case, inspect conformance, preview preparation changes, reassess fit and sign. | Verify no implicit edits on overflow. |
| E3 | Done | Explain structure, shared knowledge, repetition, terminology, numeric series and residuals. Compare adding a coding and using Base. Distinguish estimated field costs from measured changes after re-encoding. | [Browser exercise](docs/review/explore.md) |
| E4 | Done | Explore capacity with meaningful controls for clinical loads, QR budgets and signing choices. Reproduce a measured fit boundary and show what remains in the card. | [Browser exercise](docs/review/explore.md) |
| E5 | Active | Scan and verify online and offline. Demonstrate missing Packs, unsupported content and authentication failures. Show what the reader can establish in each case. | Check against an independently generated card. |
| E6 | Done | Guide a developer from constrained shape to measured card definition. Reproduce the independent author exercise through the lab. | [Workshop QA](tools/site-qa/author.ts) |
| E7 | Active | Review navigation, visual consistency, keyboard and screen-reader access, narrow screens, performance and errors across all six journeys. Save evidence of browser and device coverage. | Clearly identify simulated tests. |

### F. Specification and interoperability

| ID | State | Deliverable and acceptance check | Evidence / notes |
| --- | --- | --- | --- |
| F1 | Planned | Separate normative rules, recommended practices and experiments. Specify encoding, decoding, arithmetic, update order, limits and errors. Trace requirements to tests. | [Current specification](spec/overview.md) |
| F2 | Active | Publish annotated wire examples, machine-readable vectors, intermediate states and malformed cases. Check that examples match released bytes. | [Existing vectors](spec/vectors/) |
| F3 | Active | Build an independent implementation from the written specification. Exercise complete published cards and malformed inputs without the reference engine. Track coverage, resolve ambiguities and record any gaps explicitly. | Prior Python checks cover only a subset. |

### G. Repository and contributor experience

| ID | State | Deliverable and acceptance check | Evidence / notes |
| --- | --- | --- | --- |
| G1 | Done | Inventory public libraries, reference code, author tools, research, generated assets and web apps. Establish comparable counts for source, generated material, dependencies and concepts against both baselines. | [Reproduced baselines](docs/review/baseline.md) |
| G2 | Planned | Remove obsolete code, duplication, abandoned experiments and needless infrastructure. Rebuild components where cleaner. Preserve reproducible research separately from the public entry paths. | Record deletions and rerun capability checks. |
| G3 | Planned | Simplify naming, layout, commands and contributor onboarding. Rebuild generated artifacts from documented inputs, verify pins and repeat the inventory. | Check a fresh checkout. |

### H. Review and merge recommendation

| ID | State | Deliverable and acceptance check | Evidence / notes |
| --- | --- | --- | --- |
| H1 | Active | Run the outsider exercises below from clean environments. Record observed time, assistance, failures, fixes and retests. | Distinguish self-tests from independent feedback. |
| H2 | Planned | Audit the candidate commit. Verify builds, tests, examples, docs, site, offline flows, interoperability, measurements and outstanding release issues. | Attach commands, versions, results and known gaps. |
| H3 | Planned | Deliver the clean committed branch and final assessment below. Review every tracker row against current evidence. | Give separate recommendations for merging and public use. |

## Outsider exercises

| Audience | Task | Evidence to collect |
| --- | --- | --- |
| Newcomer | Explain the proposal after ten minutes. | What they understood and where they got lost |
| Issuer | Produce and verify a first card within an hour. | Time, commands, edits and help needed |
| Specialty society | Define and publish a new type independently. | Reusable artifacts and unanswered questions |
| Reader implementer | Select what to install and read a card disconnected. | Installation inventory, network trace and failure behavior |
| Compression expert | Reproduce a result and challenge one design choice. | Paired inputs, measurements and counterexample |
| Independent developer | Implement from the specification alone. | Vector results, coverage and ambiguities |
| Skeptical reviewer | Identify limitations, risks and provisional decisions. | Claims they could and could not substantiate |

## Decision log

Record consequential decisions here as they arise. Link detailed rationale, alternatives, user input, evidence and the condition for reconsideration. Carry forward prior decisions from the [pilot record](docs/decisions.md) only after review.

| Date | Items | Question and outcome | Evidence / revisit when |
| --- | --- | --- | --- |
| 2026-12-12 | D1, E1 | Lead with a short diagram, three talking points and a manually controlled QR carousel. Place editing on its own page. | User decision. Include Bundle, Health Link and hybrid examples. |
| 2026-12-12 | A2, B2 | Check trusted shapes locally. Top-level profile declarations are optional hints. Never infer conformance from a Pack or try a Bundle check on a bare link. | User decision. [Reader tests](src/clinical.test.ts) |
| 2026-12-12 | B4, E6 | Use repeated vaccinations and mixed terminology for the author exercise. | User decision. [Worked example](tools/cards/example/README.md) |
| 2026-12-12 | B4 | Use a separate authoring exercise to test extensibility while keeping the nine-type launch catalog stable. | Revisit if the exercise exposes a missing catalog capability. |
| 2026-12-12 | A3, E5, F1 | Preserve unsigned operation. Use transitional ES384 for compact offline signatures and ML-DSA-65 for shared lists and files. Trial local evidence first with a prompt before new disclosures. | [Privacy model](docs/security.md) and [browser test](tools/site-qa/evidence.ts). List layout policy remains provisional. |

## Work notes

Append dated entries with item IDs, findings, changed artifacts, checks and the next action. Move long experiment reports into the research record and link them here.

- **2026-12-12 · Planning** — Created this tracker from the public-review goal. Preserved the previous research plan and its results. All work items began as planned.
- **2026-12-12 · A1, C1, G1** — Replayed two signed QR images with ZBar and an offline reader. Reproduced all six archived result files and counted both repository trees. Four upstream external records differ on decode. The prior proposal recovers all 42.

- **2026-12-12 · E1, E3, E4** — Replaced the static homepage showcase with a live browser comparison. Checked 20 examples, the keyboard coding control and a V25 crossing at 566→567 readings. Clinical summaries beyond BP need another pass.

- **2026-12-12 · B2, B4** — Published vaccination test artifacts without registration. Base won on every eligible example. An external validator exposed an accidental exclusion of optional Bundle metadata. Fixed draft generation and confirmed all eight outcomes.
- **2026-12-12 · E1, E5** — Moved the editor to /explore/ following user feedback. Checked eleven carousel examples including link-only and hybrid cards. Tested nine local definitions with the browser offline and cache cleared.

- **2026-12-12 · A2, B1, B3, D2, E6** — Added the workshop and compared its exported artifacts with CLI profiles. Verified failed update, rollback and optional declaration. The user approved fresh agent walkthroughs.

- **2026-12-12 · E5, F2, F3** — Verified an externally generated ES384 card in Chromium. Exercised a hash-listed Health Link with preloaded, declined and approved evidence. The independent decoder exposed acceptance of surplus arithmetic bytes. Testing a strict finish check.

## Completion review

The branch should let unfamiliar readers understand, explore, implement and critically evaluate SHC2. A passing test suite covers only part of that standard. Link the final assessment here and answer all seven questions with evidence.

1. What changed relative to upstream main and to `cdd1db7`?
2. Which decisions have strong supporting evidence?
3. Which decisions remain provisional, and what would settle them?
4. What was simplified or removed, and what did that cost?
5. Where could further compression carry meaningfully more information?
6. What still prevents public adoption?
7. Is this branch ready to propose for merging, and why?
