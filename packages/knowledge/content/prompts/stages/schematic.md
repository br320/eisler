# Stage brief: schematic — project `{{slug}}`

## Goal

Capture the complete circuit of the approved concept in KiCad: every component that will be on the board, fully
connected, with library symbols made from datasheets, ERC clean, and matching the BOM.

## Contract: what must exist

- `kicad/{{slug}}.kicad_pro` and `kicad/{{slug}}.kicad_sch` plus one sheet per functional circuit block, each drawn so a reader can follow it (`design.schematic-layout`).
- Every component carries `IPN`, `MPN`, `Manufacturer`, `Datasheet` and an assigned footprint.
- `kicad/lib/` snapshot of the library items used, with `lock.json`, in sync with the library.
- Every symbol used is at or above the minimum release status (independently verified against its datasheet).
- Analyses attached to this stage are run and current (for example operating-point or stability simulations).

Checks that must pass: `kicad.sch-loads`, `kicad.erc`, `sch.layout`, `parts.bom-match`, `parts.library-sync`, `library.lint`,
`verification.status` (symbols), `sim.analyses`, `harness.review-package`, `harness.feedback-resolved`.

## Working order

1. One sheet per circuit block (none for a feature without circuitry). The root is the block diagram: sheet
   symbols in flow order joined by wired sheet pins (made by hierarchical labels). Before a block, look at a good
   reference of the same circuit (`kb_schematic_references`) and plan where its groups go.
2. For each part: reuse the library symbol if one exists; otherwise create it from the datasheet pin table
   (`sym_create`) and request independent verification (`library_verify`). Do the same for footprints now if
   you can — placement will need them.
   - Read the datasheet with `datasheet_read` / `datasheet_page`; both take `document` — the library document
     path that `parts_get` shows — not an IPN or MPN. `source_fetch` stores a web page as evidence and
     `source_text` re-reads a stored page by its evidence id.
   - `sym_create` takes the spec object itself; `fp_create` takes `{ spec, options }`; `model_create` takes
     `{ footprint }` or `{ name, solids }`.
   - Diode-family symbols need pins named `K` and `A`; polarised capacitors `+` and `-`. A discrete graphic
     takes exactly its nominal pin count: for a multi-pad package use `box` or one pin per function.
3. Power symbols (`GND`, `+5V`, `PWR_FLAG`) are library items without a part: `sym_create` with `power: true`,
   `library_verify` (their checklist needs no datasheet), then `library_sync` with `extraSymbols` naming them.
   - `PWR_FLAG` is `sym_create` with `power: true`, `reference: "#FLG"` and one pin of electrical type power_out. Place
     one (`sch_add_power` with `net: "PWR_FLAG"`) on ground and on every supply rail that no power-output pin
     drives — a rail that enters through a connector, for example. Without it ERC reports "power pin not
     driven" and cannot come out clean.
   - Mounting holes, fiducials and other board features are not parts: no part record, no IPN, no BOM line.
     Create the symbol with `sym_create` and `inBom: false`, with `footprint` naming its footprint and
     `datasheet` naming the stored drawing (`datasheet_add` stores it; give the footprint's `options.datasheet`
     the same document so the verifier finds it), have symbol and footprint verified with `library_verify`,
     name them in `library_sync` (`extraSymbols`, `extraFootprints`), and place them with `sch_add_symbol`
     using `symbol` instead of `ipn`. Name the knowledge-base rule it follows in its description.
4. Wire the power tree first, then each block's core circuit from its datasheet application circuit, then
   interfaces between blocks, then protection, test points and mounting hardware.
   - Main IC and power path first; then each support part against its pin with `sch_add_symbol` `attach`, wired; labels only for distant or off-sheet nets.
   - After each block run `sch_layout_check` (`render: true`), fix what it marks (`sch_move_field`, `sch_move_symbol` with `dragWires`), and look at regions at 150–200 dpi yourself.
5. Name every net that matters; connect or explicitly mark every pin; give every supply pin its decoupling.
6. Run ERC as you go, not only at the end. Fix causes; do not suppress.

## Library items verifying again will not fix

A board feature (no part, no datasheet) cites the knowledge-base rule it was built from. When a datasheet cannot
settle a checklist item (no pin 1 assigned), fix the real errors, then stop calling `library_verify` for it and
write in the review package what the owner must decide: only the owner can accept it for this design.

## Read first

`kb_read` → `design.schematic-layout`, `iec.conventions`, `design.naming`, `design.decoupling`; `kb_style_rules` for `symbol` and `naming`.

{{reviewPackage}}

Also list in the package: every pin left unconnected on purpose and why, and every departure from a datasheet
application circuit.
