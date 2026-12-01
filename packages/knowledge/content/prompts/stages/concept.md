# Stage brief: concept for feature `{{item}}` — project `{{slug}}`

## Goal

Propose how the feature `{{item}}` will be built and prove the proposal meets its requirements before any
schematic exists: architecture, core components with real part numbers, the calculations and simulations that show
what is needed, cost and availability, and the feature's area and thermal budget. A feature marked `circuit: false`
in `spec/features.json` gets no schematic sheet: its concept is its analyses, its decisions and the hardware it adds.

## Contract: what must exist

- `concept/{{item}}/proposal.md` — the chosen approach, the alternatives rejected and why, each requirement row it
  meets (by id) with the margin, risks and open points.
- `concept/{{item}}/block-diagram.mmd` — a Mermaid block diagram of the feature and its interfaces to other features.
- `concept/{{item}}/components.json` — `ConceptComponent[]`, the core components: `role` (what it does in the
  feature), `quantity`, `ipn` (the part record, existing or created here), `reason` (key ratings against the
  requirement, with margin), and `analyses` (ids that justify the choice). Price, stock and the datasheet are not
  typed here: they live on the part record as evidence-backed offers and documents.
- Every analysis the proposal relies on, defined and run (`analysis/<id>/`), each with sourced inputs and
  assertions that encode the requirement it supports.

Checks that must pass: `harness.artifacts`, `sim.analyses`, `parts.selection`, `harness.review-package`,
`harness.feedback-resolved`, `harness.progress-note`.

## What the proposal must establish

1. The feature's requirements in numbers at every worst-case corner: input range with transients, load range,
   ambient, tolerances and ageing.
2. The architecture, compared with at least one real alternative in numbers.
3. Parts: `parts_search` first, preferring parts already used; a new part (`parts_create`) needs its datasheet and
   a reason. Active parts only — not "not recommended for new designs", last-time-buy or obsolete, as a page
   fetched in this run shows; an exception is a logged decision with its reason. Read the errata of every IC (or
   record the page that shows there are none) and handle each erratum that applies.
4. Ratings with margin at the worst case, from the stored datasheet with pages cited: voltage including
   transients, current, power, temperature. Ceramic capacitors count at their DC-bias and temperature value from
   the manufacturer's curve (`design.decoupling` rules 4–5), never at nominal.
5. Every external input's worst transient — hot-plug ringing of ceramic inputs, cable inductance, reverse
   connection, inductive spikes, ESD at the pins — shown by analysis or simulation, with the protection that
   bounds it.
6. Analyses valid where they are used: a simulation where a hand model breaks down (saturation, switching
   transients, loop stability across load).
7. Price, stock and datasheets are **never from memory**. `source_fetch` the distributor or manufacturer page, then
   `parts_add_offer` with the evidence id and a `quote` copied from that page; `datasheet_add` with the datasheet's
   URL. A page that cannot be fetched is reported (in the proposal and the package), not worked around: no
   remembered price, no guessed stock, no offer without evidence.
   - The `quote` must contain the unit price exactly as the page prints it (and the stock, when you give a
     stock), and the page must name the MPN. A page that shows only a reel price cannot back a per-piece offer.
   - A line whose stock is unknown is allowed, but it **must be listed as a gate item** (kind `risk`) so the
     owner decides: name it as a risk in the proposal and the package.
   - The board is built and assembled at JLCPCB (`design.fab-cost`): give every part its JLCPCB / LCSC part
     number and class from a fetched JLCPCB part page, prefer basic parts (each distinct extended part adds a
     feeder fee), and say why any extended part was needed.
8. Area and dissipation: the feature's area as courtyards plus escape rings plus routing channels
   (`design.routability` rule 9) — courtyard fill alone does not predict routability; a thermal estimate for
   every part that dissipates significantly.

Record decisions as you make them.

## Read first

`kb_read` → `review.concept` (the checklist the critics answer), `design.routability`, `design.fab-cost`, and the
design sections for the feature's technology (find them with `kb_search`; for power conversion:
`design.switching-converters`, `design.current-capacity`, `design.thermal-vias`, `design.decoupling`).

{{reviewPackage}}
