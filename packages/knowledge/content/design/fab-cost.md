# Cost at JLCPCB: parts, board and assembly

Summary: Eisler designs for JLCPCB, for its design rules and for cost (owner, 2026-11-30). A board's cost is three
parts, each stated separately in `concept/budgets.json`: the parts (from JLCPCB's parts library, LCSC part
numbers, basic parts preferred), the bare boards, and the assembly. Every price comes from a fetched page or from
a `cost.*` rule of the fab profile (`kb_fab_rules`), which quotes JLCPCB's saved price pages; a number that no page
gives is an allowance, says so, and is a gate item.

Sources: `fab.jlcpcb-standard`, rules `cost.*` and `assembly.*` (JLCPCB's PCBA price page, Extra Charges page,
PCBA FAQ and capabilities pages, retrieved 2026-11-30). What JLCPCB and LCSC part pages show was read from the
saved pages `jlcpcb-part-c25804` and `lcsc-c25804` (`sources/SOURCES.md`). The order of the rules is Eisler
practice.

## Rules

1. **Parts from JLCPCB's library.** Every part JLCPCB is to place needs its JLCPCB part number (the LCSC number,
   `C` followed by digits). `source_fetch` the part page `https://jlcpcb.com/partdetail/<C-number>`: its text names
   the MPN, the JLCPCB part number, the class (`Basic` or `Extended`; preferred extended parts are named so) and
   the assembly types (Economic, Standard). Write the C-number and the class in the component's `reason` and in
   the proposal, with the evidence id.
2. **Basic before extended.** A basic part costs nothing extra to load; every distinct extended part on an
   Economic PCBA order costs $3.07 per order (`cost.extended-part-fee`), preferred extended parts nothing
   (`cost.preferred-extended`). Standard PCBA charges $1.53 for every distinct part, basic or extended. Choose an
   extended part only when no basic part meets the requirement with margin, and say which basic parts were
   rejected and why. Resistors, capacitors and common diodes and transistors nearly always have a basic part.
3. **Price and stock need visible text.** An offer is valid only with a quote copied from the stored page's text
   (`parts_add_offer`). JLCPCB and LCSC part pages carry price and stock only in embedded page data, not in their
   visible text, so a stored LCSC or JLCPCB page cannot back an offer today. Record the offer from a page that
   shows the price for the same MPN in its text, and name the LCSC number beside it. A line whose LCSC price or
   stock could not be read is a gate item of kind `risk`, like any line of unknown stock.
4. **Boards.** JLCPCB's advertised floor is $2.00 for 5 FR-4 boards (`cost.pcb-from`), for a single board up to
   102 × 102 mm (`cost.pcb-special-size`) with the common options: 1.6 mm, 1 oz, green mask, HASL. The exact price
   for a size, layer count and quantity comes only from the online quote, which cannot be fetched. So state the
   board cost as the floor (for a small 2-layer board) or as an allowance (anything else), say which, and make it
   a gate item of kind `assumption` that the owner confirms in the quote. Things that cost more: vias under
   0.3 mm (`via.min-drill`, `via.small-drill-surcharge`), filled vias on 1–4 layers (`via.fill-price`), boards
   under 3 cm a side (`cost.small-board`), ENIG over 30 % of the area (`finish.enig-area`), multilayer tracks of
   3–3.5 mil (`trace.premium-threshold`), uncommon options (thickness, colour, finish).
5. **Assembly service.** Use Economic PCBA when the board qualifies (`assembly.economic-limits`,
   `assembly.economic-min-package`, `assembly.min-ic-pitch`, `assembly.board-size`, `assembly.order-volume`:
   2, 4 or 6 layers, 0.8–1.6 mm, parts on one side, 0402 and larger, IC pitch 0.4 mm or more, 2–50 boards).
   Otherwise Standard PCBA, which also needs edge rails and fiducials and costs at least $14.93 more
   (`cost.handling-fee`). A design choice that forces Standard PCBA (an 0201, a second placed side, 0.35 mm pitch)
   is a logged decision with its cost.
6. **Assembly cost.** Per order, from the `cost.*` rules: setup (`cost.pcba-setup`) + stencil
   (`cost.pcba-stencil`) + SMT joints × boards × $0.0016 (`cost.smt-joint`) + through-hole joints × boards ×
   $0.0164 (`cost.manual-joint`) with $3.58 hand-soldering labour when there are any (`cost.hand-soldering`) +
   the feeder fees of rule 2 + X-ray for every BGA, QFN, LGA or other hidden-joint part (`cost.xray`) + on
   Standard PCBA the fixtures (`cost.pcba-fixture`). Count joints from the footprints' pads. The pre-reflow
   soldering line (`cost.pre-reflow-joint`) does not say which parts it applies to: leave it out and say so.
7. **The budget.** `cost.otherUnit` is (boards + assembly) ÷ build quantity; `cost.estimatedUnit` is the BOM
   total plus `otherUnit` (`harness.budgets` checks the sum). `notes` gives the breakdown line by line — each
   board and assembly item with its amount and the rule id or evidence id it came from, the assembly service
   chosen, the number of distinct extended parts, and which amounts are floors or allowances. The gate item of
   kind `budget` states the same three parts.
8. **Files JLCPCB assembles from.** JLCPCB's assembly BOM needs Comment, Designator and Footprint columns
   (`jlcpcb-bom-format`); its placement file needs Designator, Mid X, Mid Y (mm), Layer and Rotation
   (`jlcpcb-cpl-format`). The release BOM and position file carry these; the JLCPCB part number of each line is in
   the part record's offer or the proposal (rule 1).
