# Stage brief: concept for feature `{{item}}` — project `{{slug}}`

## Goal

Propose how the feature `{{item}}` will be built and prove the proposal can meet its requirements — before any
schematic exists: architecture, core components with real part numbers, the calculations and simulations that
show what is needed, cost and availability, and the feature's area and thermal budget.

## Contract: what must exist

- `concept/{{item}}/proposal.md` — the chosen approach, the alternatives rejected and why, the requirements it
  satisfies (by id), risks and open points.
- `concept/{{item}}/block-diagram.mmd` — a Mermaid block diagram of the feature and its interfaces to other features.
- `concept/{{item}}/components.json` — `ConceptComponent[]`, the core components: `role` (what it does in the
  feature), `quantity`, `ipn` (the part record, existing or created here), `reason` (why this part: key ratings
  versus the requirement with margin), and `analyses` (ids that justify the choice). Price, stock and the
  datasheet are not typed here: they live on the part record as evidence-backed offers and documents.
- Every analysis the proposal relies on, defined and run (`analysis/<id>/`), each with sourced inputs and
  assertions that encode the requirement it supports.

Checks that must pass: `harness.artifacts`, `sim.analyses`, `parts.selection`, `harness.review-package`,
`harness.feedback-resolved`.

## Working order

1. From the feature's requirements, state what the feature must do in numbers (worst-case corners included).
2. Choose the architecture; compare at least one real alternative.
3. Size the core components by calculation or simulation, then select parts — `parts_search` first, preferring
   parts already used. A new part (`parts_create`) needs its datasheet and a reason.
4. Price, stock and datasheets are **never from memory**. `source_fetch` the distributor or manufacturer page
   (`source_text` re-reads a stored page by its evidence id), then `parts_add_offer` with the evidence id and a
   `quote` copied from that page; `datasheet_add` with the datasheet's URL. A page that cannot be fetched is
   reported (in the proposal and the package), not worked around: no remembered price, no guessed stock, no
   offer without evidence.
   - The `quote` must contain the unit price exactly as the page prints it (and the stock, when you give a
     stock), and the page must name the MPN. A page that shows only a reel price cannot back a per-piece offer.
   - A line whose stock is unknown is allowed, but it **must be listed as a gate item** (kind `risk`) so the
     owner decides: name it as a risk in the proposal and the package.
5. Check each selected part's ratings against the worst case with margin, from the stored datasheet (cite
   pages). `datasheet_read` and `datasheet_page` take `document` — the library document path that `parts_get`
   shows for the part — not an IPN or MPN.
6. Estimate the feature's board area and dissipation; run a thermal estimate for anything dissipating significantly.
7. Record decisions as you make them.

## Read first

`kb_read` → the design sections for the feature's technology (find them with `kb_search`; for power conversion:
`design.switching-converters`, `design.current-capacity`, `design.thermal-vias`, `design.decoupling`).

{{reviewPackage}}
