# Review checklist: release (DFM, DFA, DFT)

Both critics answer every item; the role prompts give the format. Items marked (design review) need the review
package or the decision log: the blind critic answers them `n.a.`. Open the outputs themselves — every gerber
layer, the drill file, the position file, the drawings, the STEP model — and compare them with the board. The
generator answers the same items in its package.

- **RL-1 Fab rules.** Every feature within the fab profile's Standard tier (`kb_fab_rules`); via drills meet the
  aspect ratio of the board thickness; anything beyond the tier is a logged decision and on the fab notes.
- **RL-2 Fab notes.** The fabrication drawing states outline dimensions and tolerance, thickness, layer count and
  stackup, copper weights, finish, mask and silkscreen colours, the drill table, impedance where controlled, via
  fill where used, and the fab profile designed to with its retrieval date (`design.silkscreen-assembly` rule 10).
- **RL-3 Finish.** A surface finish is chosen and suits the finest pitch and the exposed pads.
- **RL-4 Fiducials.** Three on each assembled side, or the logged reason for none
  (`design.connectors-mounting` rule 8).
- **RL-5 Paste.** Exposed-pad paste segmented to 50–80 % coverage; no paste on test pads, fiducials or mounting
  pads.
- **RL-6 Vias in pads.** No open via in an SMD pad: filled and plated over (drill between `via.fill-min-drill` and
  `via.fill-max-drill`, stated on the fab notes) or moved beside the pad; tented vias no larger than
  `via.max-tented`.
- **RL-7 Probe access.** A test point on every rail and on the signals bring-up needs, at least 1.0 mm, spaced for
  probes and reachable with the board mounted (`design.connectors-mounting` rule 9).
- **RL-8 Assembly.** Polarity and pin-1 marks visible; DNP parts marked; BOM, position file and board agree;
  rotations follow the zero orientation; parts on the back only where needed.
- **RL-9 Outputs.** DRC re-run and zones refilled before export; every gerber layer, the drill file and the STEP
  model inspected against the board.
- **RL-10 Library status.** The status report covers every item used; anything below the required status is
  stated; every `unsettled` item is on the first-article list with what to inspect.
- **RL-11 Owner step.** The package recommends uploading the gerbers to AdvancedPCB's FreeDFM before ordering.
- **RL-12 Requirements.** Every requirement row is closed with evidence or listed for the first article.
