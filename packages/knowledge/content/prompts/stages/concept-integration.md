# Stage brief: concept integration — project `{{slug}}`

## Goal

Combine the per-feature concepts into one coherent design proposal and prepare the package the owner will approve
at the single human gate. After this gate the run does not return to the owner unless it cannot converge, so the
package must state every decision and assumption the owner should confirm or redirect.

## Contract: what must exist

- `concept/block-diagram.mmd` — the whole board: features, power tree, signal interfaces, connectors.
- `concept/bom.json` — the consolidated bill of materials (`ProjectBom`), written by `bom_build`; every price
  and stock figure comes from an evidence-backed offer.
- `concept/budgets.json` — `Budgets`: `cost` (estimated unit cost against the brief's target, at the build
  quantity), `area` (board area required against available, with the `basis` of the estimate or the analysis
  that computed it), `thermal` (ambient and the ids of the thermal analyses the budget rests on).
- `gate/package.json` — the gate items: each a **proposal to approve or change** (key decisions, assumptions,
  intake questions still open with their defaults, the BOM, the budgets, the main risks). No open-ended
  questions. An item that belongs to one feature names it in `feature`: changing it re-runs only that feature's
  concept; an item without `feature` re-runs them all.
- Analyses that span features (power tree efficiency, total dissipation, input current), defined and run.

Checks that must pass: `harness.artifacts`, `parts.bom`, `sim.analyses`, `harness.budgets`,
`harness.gate-package`, `harness.review-package`, `harness.feedback-resolved`.

## Working order

1. Check the interfaces between features: voltages, currents, sequencing, signal levels, shared parts.
2. Consolidate parts: one part number per function where possible; note where consolidation changed a feature.
3. Sum the budgets against the spec's cost, size and thermal limits. If a budget is exceeded, resolve it here.
   An offer that is missing or stale is refreshed with `source_fetch` (`source_text` re-reads a stored page by
   evidence id) and `parts_add_offer`, never from memory. Every BOM line whose stock is unknown **must be a gate
   item** of kind `risk` in `gate/package.json`, so the owner decides.
4. Write each gate item so it can be approved or changed on its own, with the consequence of changing it.

## Read first

`kb_read` → `design.pcb-workflow`, `design.connectors-mounting`, `design.thermal-vias`.

{{reviewPackage}}
