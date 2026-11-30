# Stage brief: library — project `{{slug}}`

## Goal

Make every library item the approved design needs before the schematic is drawn: symbol, footprint and 3D model of
every BOM part, plus the board features and power symbols the schematic will place — each built from its source
document in the house style, looked at, independently verified, and snapshotted into the project.

## Contract: what must exist

- For every part in `concept/bom.json`: its symbol, footprint and 3D model, each `datasheet-verified` or better,
  or `unsettled` by its verifier (below).
- The board features the concept calls for — mounting holes, fiducials, test pads — as symbol and footprint (and a
  model where the item has a body), and the power symbols: ground, `PWR_FLAG` and one per rail of the power tree
  (`concept/block-diagram.mmd`).
- `kicad/lib/` — the project snapshot of all of these, with `lock.json`, written by `library_sync`.

Checks that must pass: `harness.artifacts`, `library.lint`, `verification.status`, `library.coverage`,
`harness.feedback-resolved`, `harness.progress-note`. One blind critic reviews the library as a whole (consistency
with the house style, renders, unsettled claims); each item already had its own independent verifier.

## Building an item

- Reuse first: `lib_list` and `parts_get` show what exists. An existing item that fits the part is used as it is;
  create only what is missing, and never copy a vendor or stock library part.
- From the datasheet: pin table → `sym_create` (it takes the spec object itself); package drawing and recommended
  land pattern → `fp_create` (it takes `{ spec, options }`); body dimensions → `model_create` (`{ footprint }` or
  `{ name, solids }`). Read pin tables and drawings with `datasheet_page` (`crop` and `dpi` to zoom), text with
  `datasheet_read`.
- Diode-family symbols need pins named `K` and `A`; polarised capacitors `+` and `-`. A discrete graphic takes
  exactly its nominal pin count: for a multi-pad package use `box` or one pin per function.
- Look before you verify: open each item's render (`sym_inspect`, `fp_inspect`, `model_inspect` with `footprint`)
  beside the datasheet drawing — pin 1 and polarity, pad numbering seen from the top, the model seated over its
  pads — and clear its lint first.
- Board features have no datasheet. Name the knowledge-base rule the item follows in its description
  (`design.connectors-mounting` rule 2 for a mounting hole, 8 for a fiducial, 9 for a test pad); create the symbol
  with `inBom: false`, `footprint` naming its footprint and `datasheet` naming a stored drawing where one exists
  (`datasheet_add`; give the footprint's `options.datasheet` the same document).
- Power symbols: `sym_create` with `power: true`; `PWR_FLAG` also `reference: "#FLG"` and one pin of type power_out.
  Their checklist needs no datasheet.
- A part whose documents cannot support an item (no package drawing): store the manufacturer's document that does,
  or replace the part with an equivalent that has one — a logged decision, the BOM rebuilt with `bom_build`.

## Verification and snapshot

- Every item is verified by an independent agent: `library_verify { kind, name }`. The items are independent, so
  issue several `library_verify` calls in one turn. Fix what a verification finds, then verify again.
- `unsettled` means every checklist item passed except facts no stored document can settle (the datasheet assigns
  no pin 1). It does not block: the design may use the item, and it is listed for an in-person check on the first
  article. Verify it again only after you changed the item or stored a document that settles the fact. A `fail` is
  never accepted: fix the item.
- `library_sync` with `extraSymbols` and `extraFootprints` naming every item without a part (board features, power
  symbols). Run it again after any item changes.

## Read first

`kb_read` → `review.library` (the checklist the critics answer), `design.naming`, `design.connectors-mounting`,
`iec.conventions`; `kb_style_rules` for `symbol`, `footprint`, `model3d` and `naming`; `kb_checklist` for each kind.

{{reviewPackage}}

Also list in the package: each item with what it was built from (document and page, or the rule) or that it was
reused, and its status; every unsettled item with what was searched.
