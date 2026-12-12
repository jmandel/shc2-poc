# Prepare SHC2 for public technical review

**Goal** — Give FHIR implementers, compression researchers, potential adopters and independent protocol designers a proposal they can understand, try, implement and challenge. Deliver a clean branch and a candid recommendation on whether to merge it. Public deployment is a separate decision.

| Current position | Details |
| --- | --- |
| Branch | `codex/shc2-public-review`, starting at `codex/shc2-next` · `cdd1db7` |
| Phase | Review complete. Recommend a proposal merge. Defer the production release. |
| Next action | Review the [recommendation](docs/review/assessment.md) and choose whether to merge. |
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
| A3 | Done | Review each wire mechanism against measured benefit, complexity and failure behavior. Prototype high-payoff alternatives. Record keep, replace or remove decisions with comparisons. | [Mechanism review](docs/review/capacity.md#decisions-for-protocol-review) |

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
| C2 | Done | Define clinically meaningful loads and target capacities for BP, IPS, insurance, dental, cycle tracking, ECG, CGM, growth and eye care. Explain why each load matters before optimizing it. | [Nine targets](docs/review/capacity.md) |
| C3 | Done | Attribute gaps to information content, representation and codec overhead. Vary order, identifiers, references, codings, extensions, narrative and combinations. Show compact IPS mapping alongside verbatim full documents. | [Mapping, timing and order](docs/review/capacity.md#patient-summaries-need-an-explicit-mapping) |
| C4 | Done | Experiment on high-payoff gaps. Compare identical input, issuer-approved ordering and issuer-selected thinning separately. Measure Pack choice, interactions, regressions and reader costs on held-out sources. | [Paired interventions](measurements/review/capacity.csv) and [tradeoffs](docs/review/capacity.md) |
| C5 | Done | Publish reproducible comparisons against main and the prior branch, including exact recovery, fit crossings in both directions, remaining headroom and concise FHIR guidance. | [Comparison](docs/review/capacity.md#evidence-against-both-baselines) and [baseline reproduction](docs/review/baseline.md) |

### D. Public documentation

| ID | State | Deliverable and acceptance check | Evidence / notes |
| --- | --- | --- | --- |
| D1 | Done | Rewrite the repository entry point, overview and conceptual explainer. A newcomer can explain the purpose, offline assumptions and boundaries in ten minutes. | [Start here](README.md) and [cold read](docs/review/trials.md) |
| D2 | Done | Follow one understandable Bundle through preparation, encoding, signing, QR transport, reading and verification. Publish reproducible intermediate artifacts. | [Signed walkthrough](docs/review/journey.md) |
| D3 | Done | Write issuer, reader and card author guides. Run every command in clean environments. Include failures and recovery, with a route to B4. | [CLI](docs/review/quickstart.md), [author](tools/cards/example/README.md) and [trials](docs/review/trials.md) |
| D4 | Done | Explain compression visually with concrete byte costs. Link to live examples, research methods, rejected alternatives, limitations, design rationale and open questions. | [Byte diagram](docs/review/capacity.md#where-do-the-bytes-go) and [interactive walkthrough](docs/review/explore.md) |

### E. Interactive lab

| ID | State | Deliverable and acceptance check | Evidence / notes |
| --- | --- | --- | --- |
| E1 | Done | Explore examples through clinical summaries, source FHIR, actual QR images and capacity. Make the first useful action obvious to a new visitor. | [Gallery and editor](tools/site-qa/explore.ts) |
| E2 | Done | Compose and issue. Edit FHIR, select a use case, inspect conformance, preview preparation changes, reassess fit and sign. | [Issuer browser test](tools/site-qa/check-issuer.ts) |
| E3 | Done | Explain structure, shared knowledge, repetition, terminology, numeric series and residuals. Compare adding a coding and using Base. Distinguish estimated field costs from measured changes after re-encoding. | [Browser exercise](docs/review/explore.md) |
| E4 | Done | Explore capacity with meaningful controls for clinical loads, QR budgets and signing choices. Reproduce a measured fit boundary and show what remains in the card. | [Browser exercise](docs/review/explore.md) |
| E5 | Done | Scan and verify online and offline. Demonstrate missing Packs, unsupported content and authentication failures. Show what the reader can establish in each case. | [Independent signed scan and network consent](tools/site-qa/evidence.ts), [missing support](tools/site-qa/check-issuer.ts) and [failures](web/test/viewer/card.test.ts) |
| E6 | Done | Guide a developer from constrained shape to measured card definition. Reproduce the independent author exercise through the lab. | [Workshop QA](tools/site-qa/author.ts) |
| E7 | Done | Review navigation, visual consistency, keyboard and screen-reader access, narrow screens, performance and errors across all six journeys. Save evidence of browser and device coverage. | [Browser measurements](docs/review/compose.md) and [accessibility tree checks](tools/site-qa/access.ts) |

### F. Specification and interoperability

| ID | State | Deliverable and acceptance check | Evidence / notes |
| --- | --- | --- | --- |
| F1 | Done | Separate normative rules, recommended practices and experiments. Specify encoding, decoding, arithmetic, update order, limits and errors. Trace requirements to tests. | [Conformance map](spec/conformance.md) |
| F2 | Done | Publish annotated wire examples, machine-readable vectors, intermediate states and malformed cases. Check that examples match released bytes. | [Annotated vectors](spec/vectors/README.md) |
| F3 | Done | Build an independent implementation from the written specification. Exercise complete published cards and malformed inputs without the reference engine. Track coverage, resolve ambiguities and record any gaps explicitly. | [Independent Python reader](spec/fhir-codec/test_reader.py) and [limits](spec/vectors/README.md). Specialty decoding remains a launch gap. |

### G. Repository and contributor experience

| ID | State | Deliverable and acceptance check | Evidence / notes |
| --- | --- | --- | --- |
| G1 | Done | Inventory public libraries, reference code, author tools, research, generated assets and web apps. Establish comparable counts for source, generated material, dependencies and concepts against both baselines. | [Reproduced baselines](docs/review/baseline.md) |
| G2 | Done | Remove obsolete code, duplication, abandoned experiments and needless infrastructure. Rebuild components where cleaner. Preserve reproducible research separately from the public entry paths. | [Removed paths and retests](docs/review/assessment.md#simplification-and-its-cost) |
| G3 | Done | Simplify naming, layout, commands and contributor onboarding. Rebuild generated artifacts from documented inputs, verify pins and repeat the inventory. | [Build](CONTRIBUTING.md), [counts](docs/review/baseline.md) and [verification](docs/review/assessment.md#verification-record) |

### H. Review and merge recommendation

| ID | State | Deliverable and acceptance check | Evidence / notes |
| --- | --- | --- | --- |
| H1 | Done | Run the outsider exercises below from clean environments. Record observed time, assistance, failures, fixes and retests. | [Simulated exercises](docs/review/trials.md). No human study. |
| H2 | Done | Audit the candidate commit. Verify builds, tests, examples, docs, site, offline flows, interoperability, measurements and outstanding release issues. | [Verification](docs/review/assessment.md#verification-record) |
| H3 | Done | Deliver the clean committed branch and final assessment below. Review every tracker row against current evidence. | [Review and recommendation](docs/review/assessment.md) |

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

- **2026-12-12 · C2–C5, A3, D4** — Kept the current representation after testing clock models and two UUID dictionaries. Seven target loads meet the selected sizes. Larger summaries need a separately reviewed clinical mapping.
- **2026-12-12 · D1–D3, E2, E5, E7, H1** — Recorded the seven simulated trials. Added independent publication to the shared CLI, split dose failures, fixed skip-link navigation and repeated issuer, reader and workshop commands. Human and physical trials remain open.
- **2026-12-12 · F1–F3, G2–G3** — Replaced stale vectors and old route scripts. Both implementations check exact range termination. Rebuilt the signature modules without old paths and checked pins for installed and ordinary reader use. The candidate release begins `61208534`.
- **2026-12-12 · H2–H3** — The clean implementation snapshot passed 900 Bun tests. Rechecked the static guides, browser scenarios, verified objects, shape reports and signed scans. See the [technical assessment](docs/review/assessment.md).

## Completion review

The [technical assessment](docs/review/assessment.md) answers these questions for the tested branch. Acceptance here means the technical review is ready. Deployment remains a separate decision.

1. What changed relative to upstream main and to `cdd1db7`?
2. Which decisions have strong supporting evidence?
3. Which decisions remain provisional, and what would settle them?
4. What was simplified or removed, and what did that cost?
5. Where could further compression carry meaningfully more information?
6. What still prevents public adoption?
7. Is this branch ready to propose for merging, and why?
