# Review checklist: library

Both critics answer every item; the role prompts give the format. Items marked (design review) need the review
package or the decision log: the blind critic answers them `n.a.`. Judge items from their renders (`sym_inspect`,
`fp_inspect`, `model_inspect` with `footprint`) beside the datasheet drawing (`datasheet_page` with `crop`).
Re-check the high-risk items yourself against the datasheet — fine-pitch and exposed-pad ICs, connectors,
polarised parts, every `unsettled` item — rather than repeating the verifier's work on every passive.

- **LB-1 Coverage.** Every BOM part has its symbol, footprint and 3D model in the snapshot (`kicad/lib/lock.json`);
  so do the board features the concept calls for (mounting holes, fiducials, test pads) and the power symbols
  (ground, `PWR_FLAG`, every rail of the power tree).
- **LB-2 Pinout.** Pin numbers, names and electrical types match the datasheet pin table; pads are numbered as seen
  from the top, not from a bottom view; exposed and mechanical pads are numbered and typed consistently with the
  symbol.
- **LB-3 Land pattern.** Pad sizes, pitch and row spacing from the datasheet's recommended pattern, or a recorded
  calculation from the package dimensions; solder mask open on every pad; exposed-pad paste segmented to 50–80 %
  coverage; through-hole drills fit the leads.
- **LB-4 Pin 1 and polarity.** Marked on silkscreen and fab layer at the right corner and visible with the part
  mounted; the cathode and `+` marks on the pads the datasheet names.
- **LB-5 3D model.** Body and height from the drawing; seated at Z = 0 and over its pads in the model render.
- **LB-6 Readable symbols.** Pins grouped by function (inputs left, outputs right, supplies top, ground bottom where
  the part allows), names readable, large parts split into units by function.
- **LB-7 Reuse and origin.** Existing items are reused where they fit; no item duplicates an existing one; nothing
  is copied from a vendor or stock library.
- **LB-8 Unsettled items.** Each one names what was searched and why no stored document settles it, concerns only
  checklist items marked `mayBeUndeterminable`, and is listed for the first-article check.
- **LB-9 Board features.** Each cites the knowledge-base rule it was built from and meets it (hole size and
  keep-out, fiducial dot and mask opening, test-pad size and mask).
- **LB-10 Fields.** Value, Description, Datasheet and footprint fields are right and consistent with the part
  records.
