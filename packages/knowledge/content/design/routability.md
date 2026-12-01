# Routability: fan-out, escape and routing channels

Summary: a placement is routable when every pad can leave its part (escape), every group of parts has a channel
towards where its nets go, and each channel holds the tracks that must pass through it. None of this follows from
courtyard fill: parts can fit and still leave pins with no way out. Plan the fan-out of every IC in `pcb/plan.md`
at pcb-setup, check escape after every placement group (`pcb_escape_check`; check `pcb.escape`), and count channel
capacity wherever tracks must squeeze between parts. The numbers below use the fab profile's Standard values
(`kb_fab_rules`); recompute them when the profile or the board thickness changes.

Sources: Eisler internal practice (general PCB layout practice; no layout standard was read). Fab values from
`fab.jlcpcb-standard` (JLCPCB, the fab Eisler designs for): track and space 0.10 mm (`trace.outer-1oz.min-width`,
`-min-space`), no surcharge at or above them (`trace.premium-threshold`), ±20 % etched width
(`trace.width-tolerance`), SMD pad to pad 0.15 mm (`smd.pad-to-pad`), normal-price via drill 0.3 mm and pad
0.4 mm (`via.min-drill`, `via.min-diameter`), pad 0.1 mm over the hole, 0.15 mm preferred (`pad.over-hole.via`),
smaller vias at extra cost down to 0.15 / 0.25 mm (`via.small-drill-surcharge`), tenting up to 0.4 mm
(`via.max-tented`), fill and plate-over for 0.15–0.5 mm holes (`via.fill-min-drill`, `via.fill-max-drill`), free on
6+ layers and priced on 1–4 (`via.fill-price`). The planning width 0.15 mm is an Eisler figure, not a fab limit.
Rule 9 exists because the first real run chose its outline at about 70 % courtyard fill; the placement passed
review and could not be routed.

## Rules

1. **Capacity of a gap.** A gap of width g between two copper objects passes n = floor((g − s) / (w + s)) tracks of
   width w at spacing s. At the fab minimum the track pitch w + s is 0.20 mm. Plan with 0.15 / 0.15 mm (pitch
   0.30 mm), which leaves margin for the ±20 % etch tolerance, and keep the minimum for escapes; a power track counts
   its own width.
2. **Between pads.** A track passes between two adjacent pads only when their gap is at least w + 2s: 0.30 mm at
   the minimum, 0.45 mm at the planning width. Pitches of 0.65 mm and below with ordinary pads leave no such gap, so
   every pad of such a row escapes outward from its own end, or by a via.
3. **Pin rows (QFN, QFP, SOIC, connectors).** Tracks leave a row perpendicular to it at the pin pitch, then turn.
   Keep an escape zone beside every row free of other parts' pads: about 1 mm plus one track pitch for each track
   that must turn along the row. Vias for an inner-layer escape sit just outside the row, staggered in two rows when
   the pitch is below via pad plus space (0.50 mm with the smallest normal-price via). Decoupling capacitors sit at
   the supply pins, never across a row of signal pins.
4. **Exposed pads and arrays.** An exposed pad escapes only by vias (`design.thermal-vias`). An array package (BGA,
   LGA) escapes its inner rows by a via between four lands (dog-bone) only when pitch / √2 − (via pad + land) / 2 is
   at least s — about 0.65 mm pitch with the smallest normal-price via — and by via-in-pad below that.
5. **Vias.** The smallest normal-price via is a 0.3 mm drill with a 0.4 mm pad (0.45 mm preferred); JLCPCB states
   no aspect-ratio limit. Smaller drills (0.15–0.25 mm) cost more: a logged decision, and the via size option is
   chosen in the order. A via in an SMD pad wicks solder, so either fill it and plate over it (0.15–0.5 mm holes;
   free and the default on 6+ layer boards, a priced option on 1–4 layers — log the decision and state it on the fab
   notes), or put the via beside the pad with a solder mask web between. Vias up to 0.4 mm can be tented.
6. **Channels between groups.** For each gap between groups, count the nets that must cross it — the airwires
   through it (`pcb_airwires`, `pcb_render` with `airwires: true`) — and compare with the gap's capacity (rule 1)
   times the layers that may carry signals there. More crossings than capacity is a placement fault, not a routing
   task.
7. **Planes take layers.** A layer kept solid as the return under a hot loop or fast nets carries no signals there,
   so count only the layers the plan allows in each region. A row of vias whose antipads come closer than one track
   pitch cuts a slot in a plane: space them or stagger them.
8. **Orientation.** Turn and place parts so their pins face the parts they connect to and the ratsnest crosses
   itself least; connector pin order follows the circuit it feeds. A pin or gate swap that untangles the ratsnest is
   a schematic change: request it upstream, never re-map pins in a PCB stage.
9. **Area budget.** Required area = courtyards + an escape ring around each fine-pitch part (rule 3; about 1–2 mm
   on every side with pins) + the routing channels (rule 6), against the usable area: the outline minus the edge
   clearance and the keep-outs of holes and connectors. Treat a courtyard fill above about 60 % of the usable area of
   either side as a routability risk that needs this estimate and a trial escape check before the outline is fixed.
   The 1–2 mm and 60 % are Eisler planning figures, to be refined with data from real boards.
10. **Reading `pcb.escape`.** A finding names a pad that has no way out: no track at the minimum width and
    clearance leaves it on any of its layers, and no via fits within reach. Clear it cheapest first: move or turn
    the part that blocks it; turn the IC so the blocked row faces free space; move a decoupling capacitor that sits
    across the row; a via-in-pad or a smaller via for that pad (rule 5); a pin swap (rule 8); another layer
    (pcb-setup). Never clear it by shrinking clearances below the fab profile.

## The fan-out plan (`pcb/plan.md`, one entry per IC)

- The escape direction and layer of each pin row; which nets go to inner layers and where their vias sit.
- The via type and size (rule 5), and the via sites of each decoupling group (ground via at the capacitor's pad).
- The channels the part's groups need (rule 6) and the regions kept free for them.

## What a reviewer checks

- Concept and integration: the area budget follows rule 9, not courtyard fill alone.
- pcb-setup: a fan-out entry for every IC, consistent with rules 1–5 and the fab rules.
- Placement: `pcb.escape` passes; the densest gaps have capacity for their crossings (rule 6); no locked or large
  pad shadows another part's pins.
