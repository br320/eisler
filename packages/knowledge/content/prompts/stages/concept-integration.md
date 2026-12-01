# Stage brief: concept integration — project `{{slug}}`

## Goal

Combine the per-feature concepts into one coherent design and prepare the package the owner approves at the single
human gate. After the gate the owner is not asked again — design problems are settled inside the run — so the
package must put before the owner every decision and assumption they should confirm or redirect.

## Contract: what must exist

- `concept/block-diagram.mmd` — the whole board: features, power tree, signal interfaces, connectors.
- `concept/bom.json` — the consolidated bill of materials (`ProjectBom`), written by `bom_build`; every price
  and stock figure comes from an evidence-backed offer. It names every package the circuits need (at least one part
  of each passive type and size), so the library stage can build each footprint before the schematic.
- `concept/budgets.json` — `Budgets`: `cost` (estimated unit cost against the brief's target, at the build
  quantity, built and assembled at JLCPCB: the BOM total plus `otherUnit` for boards and assembly, with the
  breakdown in `notes` as `design.fab-cost` rules 4–7 say), `area` (board area required against available, with the `basis`: courtyards plus escape rings plus
  routing channels, `design.routability` rule 9), `thermal` (ambient and the ids of the thermal analyses the
  budget rests on).
- `gate/package.json` — the gate items: each a **proposal to approve or change** (key decisions, assumptions,
  intake questions still open with their defaults, the BOM, the budgets, the main risks). No open-ended
  questions. An item that belongs to one feature names it in `feature`: changing it re-runs only that feature's
  concept; an item without `feature` re-runs them all.
- Analyses that span features (power tree efficiency, total dissipation, worst-case input current), defined and run.
- Every requirement row of `spec/spec.md` is carried by a feature; the rows a concept stage closes are closed, each
  with its evidence in the package.

Checks that must pass: `harness.artifacts`, `parts.bom`, `sim.analyses`, `harness.budgets`,
`harness.gate-package`, `harness.review-package`, `harness.feedback-resolved`, `harness.progress-note`.

## Working order

1. Check the interfaces between features: voltages, currents, sequencing, signal levels, shared parts.
2. Consolidate parts: one part number per function where possible; note where consolidation changed a feature.
   Each distinct extended JLCPCB part adds a feeder fee, so consolidation onto basic parts lowers the assembly
   cost (`design.fab-cost` rule 2); choose the assembly service (Economic or Standard PCBA, rule 5).
3. Sum the budgets against the spec's cost, size and thermal limits. If a budget is exceeded, resolve it here.
   An offer that is missing or stale is refreshed with `source_fetch` (`source_text` re-reads a stored page by
   evidence id) and `parts_add_offer`, never from memory. Every BOM line whose stock is unknown **must be a gate
   item** of kind `risk` in `gate/package.json`, so the owner decides.
4. Write each gate item so it can be approved or changed on its own, with the consequence of changing it.

## Read first

`kb_read` → `review.concept-integration` (the checklist the critics answer), `design.pcb-workflow`,
`design.routability`, `design.connectors-mounting`, `design.thermal-vias`, `design.fab-cost`.

{{reviewPackage}}
