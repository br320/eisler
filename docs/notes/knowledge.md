# knowledge — notes

**Library style = Eisler's documented house style (REQUIREMENTS §3), authoritative, not provisional.** The Octopart
guide is not used and nothing in the package waits for it.

**The fab rules are two halves that must both be written**: `projectRulePatch()` (the floors, in `.kicad_pro`) and
`renderDesignRules()` (three conditional custom rules). See "Fab rules in KiCad" — getting this wrong loosens DRC.

Package `@eisler/knowledge` (`packages/knowledge/`), depends on `@eisler/contracts` only, no third-party
dependencies. Build `npx tsc -b packages/knowledge`; test `npx vitest run packages/knowledge` (15 tests, ~20 s with
KiCad, ~3 s without).

**The current prompt contract is "Prompts and checklists for harness v2 (revision 4)" below.** The revision 2 and 3
sections further down are history; where they differ (paths, owner waivers), revision 4 holds.

## What exists

```
content/style/{symbols,footprints,models,naming}.json   StyleRule[]: the house style (+ properties.json: check vocabulary,
                                                         rule scopes, item classes)
content/iec/rules.json, conventions.md                   IEC-tradition rules (internal) and their prose
content/fab/jlcpcb-standard.json                         FabProfile (default): 100 rules, 15 KiCad constraints, 15 stackups
content/fab/advancedpcb-standard.json                    FabProfile (alternative): 54 rules, 15 KiCad constraints, no stackups
content/design/*.md                                      12 guidance notes (summary + sources at the top of each; fab-cost: JLCPCB cost)
content/checklists/{symbol,footprint,model3d}.json       ChecklistItem[] (10 / 10 / 6 items; symbol: 8 ordinary + 2 power-symbol only)
content/prompts/roles/*.md, prompts/stages/*.md          5 role prompts, 11 stage briefs (+ shared includes _*.md)
content/prompts/critics/<stage>.md                       10 review checklists (every stage but gate), also sections review.<stage>
sources/sources.json                                     registry: every cited document, status, how obtained
sources/SOURCES.md                                       generated from the registry
sources/{jlcpcb,advancedpcb}/*.html + text/*.txt         raw fab pages as fetched (HTML git-ignored) + extracted text
src/  types, content (load+validate), fab, prompts, sections (search), tools, sources (import), extract, cli
```

## Public API (one example each)

```ts
import * as kb from "@eisler/knowledge";

kb.styleRules({ scope: "library-item", enforceable: true });    // what library.lint applies (add appliesTo to narrow)
kb.styleRules({ appliesTo: "symbol" });                         // every symbol rule of every scope, incl. review-judged ones
kb.isEnforceable(rule);                                         // verified|internal AND has a check
kb.ruleScope(rule);                                             // "library-item" | "placed-symbol" | "part-number" | "schematic"
kb.ruleAppliesTo(rule, ["power-symbol"]);                       // false → skip the rule for this item, do not fail it
kb.fabProfile();                                                // "jlcpcb-standard" (DEFAULT_FAB_PROFILE); fabProfile("advancedpcb-standard") the alternative
kb.fabProfile().kicad.minTrackWidth;                            // 0.1 (mm)
kb.fabRuleFor(profile, "minClearance")?.id;                     // "trace.outer-1oz.min-space" — to name the rule in a refusal
kb.projectRulePatch(profile);                                   // the floors: { board: { design_settings: { rules: { min_track_width: … } } } }
kb.projectRuleOrigins(profile);                                 // { min_track_width: "trace.outer-1oz.min-width", … } to name a floor's fab rule
kb.renderDesignRules(profile);                                  // .kicad_dru text: only what the project cannot express
kb.customRuleKeys(profile);                                     // ["minThroughHole", "minPadAnnularRing", "minSilkLineWidth"]
kb.designRuleName(profile, "minThroughHole");                   // "fab:jlcpcb-standard:hole.component-min"
kb.minDrillForThickness(profile, 1.6);                          // undefined for JLCPCB (no aspect ratio published); 0.16 for AdvancedPCB (10:1)
kb.checklist("symbol");                                         // ChecklistItem[] for an ordinary symbol; ids like "symbol.pin-map"
kb.checklist("symbol", ["power-symbol"]);                       // the list for that item class: 3 items, none needs a datasheet
kb.rolePrompt("blind-critic");                                  // system prompt text
kb.stageBriefVariables("concept");                              // ["item", "slug", "stageKey"]
kb.stageBrief("schematic", { slug: "led-board", stageKey: "schematic" });  // throws listing any missing {{var}}
kb.sections(); kb.section("design.decoupling");                 // KnowledgeSection[]
kb.search("annular ring", 3);                                   // [{ section, excerpt }], default fab profile first (alternatives score half)
kb.toolPackage;                                                 // kb_search, kb_read, kb_fab_rules, kb_checklist, kb_style_rules
kb.readSourceRegistry(); kb.checkQuote(rule.source, registry);  // provenance audit: is the quote in the saved page?
kb.importSources();                                             // what `npm run sources:import -w @eisler/knowledge` runs
```

Tools (all `effect: "read"`, no `roles` restriction, ignore `ToolContext`): `kb_search {query, limit?}`,
`kb_read {id, offset?}` (24 000-character parts), `kb_fab_rules {profile?}`, `kb_checklist {kind, itemClass?}`
(`itemClass`: one of `power-symbol | non-bom-symbol | mechanical-footprint`),
`kb_style_rules {kind: symbol|footprint|model3d|naming}`. Unknown ids and out-of-schema arguments (missing
`query`, `limit` outside 1–20, negative or too-large `offset`, unknown `itemClass`) return `isError` saying what is valid.

Loaded content is deep-frozen: `fabProfile()`, `styleRules()` and `checklist()` hand out shared objects that throw
on assignment. Copy before changing (`{ ...profile, kicad: { ...profile.kicad } }`).

Section ids: `design.{connectors-mounting,creepage-clearance,current-capacity,decoupling,naming,pcb-workflow,
routability,schematic-layout,silkscreen-assembly,switching-converters,thermal-vias,usb-c-pd}`, `iec.conventions`,
`fab.advancedpcb-standard`, `style.{symbol,footprint,model3d,naming}`, `checklist.{symbol,footprint,model3d}`,
`review.<stage>` (the critic checklists: every stage but `gate`). Role prompts and briefs are not sections.

Stage brief variables: every brief needs `slug`; all but `gate` and `report` need `stageKey`; `concept` needs
`item` (the feature). Extra variables are ignored. A brief may also use `{{stageDir}}`, which `stageBrief` derives
from `stageKey` (`concept:power` → `concept_power`, the rule of contracts `iterationDir` and harness
`stageDirName`); `stageBriefVariables` reports `stageKey` for it, so callers still supply only `slug`, `stageKey`,
`item`. The briefs and role prompts name tools and checks as PLAN §3.2 / §7 name them; a test fails when a prompt
names a backticked `snake_case` tool that is not in the PLAN §7 list (copied into `test/knowledge.test.ts` as
`PLAN_TOOLS`, which includes `source_text` since wave 2 and `request_review`, `request_upstream_change`,
`submit_arbitration` since revision 4; `sch_*` / `pcb_*` pass by prefix). A tool is "named" only when it stands
alone in backticks (`` `fp_create` ``, not `` `fp_create { spec }` ``). If the harness or app renames a tool, edit
the markdown and that list — no code changes.

## Prompts and checklists for harness v2 (revision 4, 2026-11-30)

Written for the owner's requirements of 2026-11-30: library before schematic, the owner only at the gate, no round
limits (stalls answered with new information), human-readable files and visually checked drawings, designs that are
good in general rather than tuned to the first project. Signatures unchanged; two small code changes (below).

**Stage order** intake → concept (per feature) → concept-integration → gate → **library** → schematic → pcb-setup →
placement → routing → release → report. New brief `stages/library.md`; the library-creation text of the old
schematic brief (tool argument shapes, `K`/`A` and `+`/`-` pin names, board features, power symbols, `PWR_FLAG`
creation) moved there.

**Stage files** (`_review-package.md`, included in every brief but gate and report): `reviews/{{stageDir}}/`
`progress.md`, `package.md`, `responses.json`. The report brief names `reviews/report/…` literally. The package now
also lists the requirement rows the stage closes, with evidence.

**Generator role** (stated once there, not in the briefs): files are for people (purpose first, units and sources,
no dumps); look at every drawing it makes (`view_image` when a tool returns only a path); the progress note
(`## Now`, `## Tried and abandoned`, `## Next`, `## For the critics`; read it first after a compaction); rounds have no
limit; "change method" → change approach and say which; arbitration rulings bind; upstream items in a brief are that
attempt's requirements; `request_review({ focus })` and `request_upstream_change({ stage, items, evidence })`;
the `datasheet_*` `document` rule and `datasheet_page` `crop` / `dpi` / `image: false` (moved here from the concept
and schematic briefs). The old "only the owner can accept a library item" text is gone: an item is verified or
`unsettled`.

**Per-brief requirements** (each brief also names its checklist `review.<stage>` under "Read first" — success
criteria known before the review — and its `request_upstream_change` targets):

| Brief | What is new |
|---|---|
| intake | requirements table `\| id \| requirement \| limit \| verification method \| closing stage \|` (methods analysis / inspection / test / demonstration; closing stage a stage id or `first-article`); environment and abuse at every interface; `circuit: false` features |
| concept | active parts only (or a logged exception), errata of every IC, ceramic capacitors at DC bias, worst input transients, models valid where used, area = courtyards + escape rings + channels (`design.routability` rule 9) |
| concept-integration | BOM names every package the circuits need (so the library can be built first); area budget per rule 9; requirement rows carried and concept rows closed |
| gate | the only place the owner takes part; approve → library |
| library | reuse first; build from datasheets; look at every render before verifying; `library_verify` several per turn; `unsettled` does not block, is not re-verified unless something changed, a `fail` is never accepted; `library_sync` with `extraSymbols` / `extraFootprints` for board features and power symbols; a part without a usable drawing is replaced (logged, `bom_build`) |
| schematic | uses the library stage's items (create only for a part the BOM lacks); extras named in every `library_sync` until placed; one sheet per circuit block, none for `circuit: false`, root = block diagram; mandatory visual loop (`sch_render` + look + `sch_layout_check` render, repeat; every sheet re-checked against SL-1…SL-7 before finishing); `request_review` once the circuit is complete and ERC clean; upstream: library |
| pcb-setup | net classes with the calculated widths enforced by a conditional `track_width` minimum rule (KiCad fact below); `pcb/plan.md` fan-out/escape per IC and the via strategy; upstream: schematic |
| placement | `pcb_escape_check` after each group; `pcb.escape` and `kicad.silkscreen` must pass; 3D view against the envelope; optional `request_review` after the power stage; upstream: schematic, pcb-setup |
| routing | `pcb_route { routes: [...] }` batches; `request_review` once power and critical nets are routed; widths/vias against the plan, stitching, thermal vias, fill; upstream: placement, schematic |
| release | DFM/DFA/DFT = the items of `review.release` answered in the package; first-article list (unsettled items, `first-article` rows); FreeDFM upload recommended as the owner's step before ordering; upstream: routing |
| report | requirements verification matrix with evidence links; unsettled items; upstream changes and stall actions (`metrics/progress.jsonl`, decision log); metrics |

**Critic checklists** `prompts/critics/<stage>.md` (ids `IN-`, `CO-`, `CI-`, `LB-`, `SC-` + the `SL-` items of
`design.schematic-layout`, `PS-`, `PL-`, `RT-`, `RL-`, `RP-`), from `docs/reviews/first-run-process-review.md` §5.2
and R4/R6/R10–R12. Both critics answer every item; "(design review)" items need the package and the blind critic
answers them `n.a.`. The answer format is stated once per critic role prompt: one summary line per item
`<id>: pass | fail | n.a. | cannot determine — <evidence>`, every `fail` also a finding with the id in `relatesTo`.
The blind critic must render and look at every sheet / board region it judges. Critics mark a restated finding with
`restates: { iteration, findingId }`; the design-review prompt has an "Arbitration" section (brief starting with
"Arbitration" → `submit_arbitration({ rulings })`, `uphold` needs a checkable `requirement`, no `submit_review`).
The library verifier got a two-line pointer to `mayBeUndeterminable` items (undeterminable, never passed).

**Knowledge**: new `design.routability` (gap capacity, between-pad escape, pin rows, arrays, vias and via-in-pad,
channels, planes, orientation, the area budget, how to read `pcb.escape`, the fan-out plan's contents);
`design.pcb-workflow` (rules and plan step: net classes as DRC rules, fan-out plan; routability and silkscreen settled
at placement; upstream change instead of escalation); `design.silkscreen-assembly` (clean at placement, kept clean by
routing); `design.connectors-mounting` rule 10 (ceramic capacitors away from flex points; appended, so rules 1–9 keep
their numbers for verifier citations). Fab profile: `via.fill-min-drill` 0.2489 mm and `via.fill-max-drill`
0.4572 mm (fill and plate-over, most conservative Standard values across the six facilities; verified quotes; the
pages give no price for the process).

**Code**: `stageBrief` derives `stageDir` (above); `sections()` also loads `prompts/critics/*.md` as `review.<stage>`
(each file starts with a `# Review checklist: …` line; `criticStageNotes` returns the same text).

**Tests** (added): every reviewed stage has a checklist of ≥ 8 unique ids that is also section `review.<stage>`;
every generator brief names its three stage files at the harness's directory, `harness.progress-note` and its own
`review.<stage>`; no brief mentions owner acceptance, escalation or an iteration limit; critic prompts carry
`restates`, the design-review prompt `submit_arbitration`; the generator prompt carries both new tools and the
datasheet `document` rule; the library brief carries pin naming, `unsettled` and `extraSymbols`; the intake brief the
requirements-table header and `circuit: false`.

## Checklists by item class (revision 2)

`checklist(kind, itemClasses?)` returns the list for an item of those classes; `checklist(kind)` is the list for an
ordinary item and is exactly what it was before (same 8 symbol ids, same order). Two optional fields on
`ChecklistItem` drive it:

- `exempt?: ItemClass[]` — the item is left out when any given class is listed. Every `needsDatasheet: true`
  symbol item is `exempt: ["power-symbol"]`.
- `onlyFor?: ItemClass[]` — the item is listed only when one of these classes is given. **This field is an
  addition to the follow-up, which asked for `exempt` only.** Reason: the two power-symbol items make no sense for
  an ordinary symbol, and the follow-up also requires `checklist("symbol")` to stay unchanged; with `exempt` alone
  they would have joined every ordinary symbol's checklist (and every `VerificationRecord` would need them).

`checklist("symbol", ["power-symbol"])` = `symbol.style` (passes lint, fields right), `symbol.power-symbol-pin`
(one power pin, `power_in` — `power_out` for `PWR_FLAG` —, net name = pin name = Value) and
`symbol.power-symbol-reference` (`#PWR` / `#FLG`, power flag set); none needs a datasheet. Classes no item names
(`non-bom-symbol`, `mechanical-footprint`) return the ordinary list. An unknown class throws naming the known
ones. The section `checklist.symbol` (what `kb_read` and `kb_search` see) shows the ordinary list followed by
"For a power-symbol"; `kb_checklist { kind: "symbol", itemClass: "power-symbol" }` returns just that list.

## Prompts for the revised flow (revision 2)

Text only; `rolePrompt` / `stageBrief` / `stageBriefVariables` signatures and variables are unchanged.

- **Review package**: one stable file `reviews/<stageKey>/package.md` citing decision ids (`D-…`); no brief or
  prompt mentions writing into an iteration directory any more (a test rejects `<iteration>` in a brief).
- **Responses**: the generator answers each blocking finding in `reviews/<stageKey>/responses.json`
  (`FindingResponse[]`, example in the generator prompt; entries accumulate). The `report` brief has no `stageKey`
  variable, so it names `reviews/report/responses.json` literally — that relies on `stageKey("report")` being
  `"report"` (contracts `run.ts`).
- **Critics** (blind, design-review, report): a "From the second iteration" section — shown their own earlier
  blocking findings with the generator's response; confirm fixed, accept the deviation, or restate with reasons;
  no settled point again. `report-critic` is stated to be the blind (and only) critic of `report`, finishing with
  `submit_review`.
- `intake`: `SpecAssumption[]`, `IntakeQuestion[]` (≤ 3, `default`, `impact`), `FeatureEntry[]` with their fields.
- `concept`: `components.json` is `ConceptComponent[]`; price, stock and datasheets never from memory
  (`source_fetch` → `parts_add_offer` with evidence id and quote; `datasheet_add` with a URL; an unfetchable page
  is reported). The same rule is one bullet in the generator role prompt.
- `concept-integration`: `budgets.json` is `Budgets`; gate items may name a `feature`; check `harness.budgets`.
- `schematic`: power symbols via `sym_create` (`power: true`) → `library_verify` → `library_sync` (`extraSymbols`).
- `pcb-setup`: `pcb_set_rules` applies the fab rules in two halves; extra custom rules must be conditional.
- `placement`: `kicad.parity` removed from the check list (`kicad.drc-placement` includes parity).
- `release`: `release_build` → `parts_record_release` → `status_report_write`, re-run the last two after a rebuild.
- `report`: images go to `report/assets/` through the `out` parameter of the `render_*` tools.
- Every brief with a design-review critic now also lists the check `harness.review-package`; the generator prompt
  mentions `run_checks` before answering.

## Prompts after the wave-2 follow-ups (revision 3)

Text only again; signatures, variables and brief ids are unchanged. A test asserts each point below.

- `concept`, `schematic`: `datasheet_read` / `datasheet_page` take `document` — the library document path
  `parts_get` shows — not an IPN or MPN. `source_text` (re-read a stored page by evidence id) is named beside
  `source_fetch` in `concept`, `concept-integration`, `schematic` and the generator role prompt.
- `concept`: an offer's `quote` must contain the unit price exactly as on the page (and the stock when a stock is
  given) and the page must name the MPN; a reel-price-only page cannot back a per-piece offer. Unknown stock is
  allowed but must become a gate item of kind `risk`. `concept-integration` (which writes `gate/package.json`)
  repeats the gate-item rule, because that is where the item is actually written.
- `schematic` (the only brief that describes `sym_create`): diode-family pins `K` / `A`, polarised capacitors
  `+` / `-`, discrete graphics take exactly their nominal pin count (`box` or one pin per function otherwise);
  argument shapes `sym_create` = the spec object, `fp_create { spec, options }`, `model_create { footprint }` or
  `{ name, solids }`.
- `intake`: every assumption is logged with `log_decision` using the assumption id as `key` (how
  `harness.spec-shape` matches them). `write_file` is named as the tool for `spec/**`, `concept/**`,
  `gate/package.json`, `pcb/*.md`, the review package and `responses.json` — in the intake brief and, once for
  all stages, in the generator role prompt.
- `report`: picture names (`report/assets/sch.png` — KiCad writes `sch-1.png`, `sch-2.png` … —, `placement.png`,
  `board-top.png` or any `board*.png`, `board-3d.png`) and a "Working order" section: render pictures →
  `report_skeleton` → `report_upsert_slide` → `report_render` → fix what it reports;
  `report_skeleton { discardUnreadable: true }` recovers a damaged `report.json`.
- `report-critic`: `report.valid` verifies only generated slides and `value` blocks with a `source`; numbers in
  narrative text, tables and unsourced values are the critic's to check against the cited file.
- `release`: unchanged.

## Provenance model (how honesty is enforced)

- `Provenance` = `verified | second-hand | internal | unverified`. Counts today: fab rules — JLCPCB 98 verified +
  2 internal (derived), its 15 stackups verified; AdvancedPCB 51 verified + 1 internal; style/IEC rules 65, all
  `internal` (Eisler's own, each with a `basis`), none second-hand or unverified. 48 have a check; 43 of those are
  `library-item` rules for lint.
- A stackup may carry `source` (and `layerStack`, its plies); a `verified` stackup's quote is checked like a
  rule's (`allCitations()` lists it as `fab:<profile>:stackup:<id>`).
- The loader rejects a `verified` rule without `source.locator` **and** `source.quote`; a test (`checkQuote`) then
  requires every verified quote to occur (whitespace/quote-mark-insensitive) in the extracted text of the saved
  source. So "verified" cannot be typed in by hand without the page being on disk and containing the words.
- A fab rule that is not `verified`/`internal` cannot set a KiCad constraint (loader error).
- Every `source.document` must resolve in `sources/sources.json` (by id, URL or file); statuses there:
  `obtained | blocked | not-read | internal`.
- Additions to the spec's types (all optional): `StyleRule.scope`, `StyleRule.exempt`, `StyleRule.basis`; `FabRule.valueIn`,
  `valueRatio`, `kicad`, `basis`, `derivedFrom`; `FabProfile.selectionPolicy`, `openQuestions`;
  `kicad.minPadAnnularRing`, `kicad.minHoleClearance`. `styleRules()` also returns `iec/rules.json`.

## JLCPCB profile (the default since 2026-11-30) — what was read and how values were chosen

The owner, 2026-11-30: "I don't want it to be AdvancedPCB anymore. Use JLCPCB as the baseline for design rules and
cost." `DEFAULT_FAB_PROFILE` is `jlcpcb-standard`; `advancedpcb-standard` stays, selectable with `fab` in the app
config, and its search hits score half so agents see the profile in use first. The profile file was generated
once by a throw-away script (`packages/knowledge/.tmp/scripts/make_profile.py`, scratch, not kept) and is now
hand-maintained.

Read directly (raw HTML by `curl`, default client, no headers, no login, 2026-11-30, all HTTP 200, saved in
`sources/jlcpcb/`): Rigid PCB capabilities, Impedance (stackups), PCBA capabilities, PCBA price, Extra Charges,
Via Covering, SMD component spacing, PCBA FAQ, the home page (advertised board price), JLCDFM, BOM and CPL format
articles, and one JLCPCB and one LCSC part page (C25804) as evidence of what part pages show.

Facts discovered:

- **The capabilities, impedance and help pages are server-rendered**: every value is in the HTML. JLCPCB prints
  mm (sometimes mil in brackets), so JLCPCB rules carry `valueMm` only; the loader accepts `valueMm` without
  `valueIn` (it compares the two only when both exist).
- The impedance page holds the 4-layer and 6-layer **1.6 mm** stackups (JLC04161H-* and JLC06161H-*, ply by ply)
  in the HTML; other thicknesses (4-layer 0.8/1.0/1.2/2.0, 6-layer 1.2/2.0) are listed but their constructions
  render only after a browser selection. The profile records those as offered stackups without plies.
- JLCPCB publishes **no plated-hole aspect ratio**, so the profile has no `hole.aspect-ratio` and
  `minDrillForThickness` returns undefined (no thickness check on vias).
- **Two pages disagree on which vias cost more**: the capabilities page surcharges 0.1–0.15 mm drills and
  0.2–0.25 mm drills with a pad under 0.45 mm; the Extra Charges page says any hole under 0.3 mm costs more than
  "standard holes". The profile uses 0.3 mm (`via.min-drill`); the via pad floor 0.4 mm and ring 0.05 mm are
  derived (`internal`) from the page's "via diameter 0.1 mm larger than the hole" (0.15 mm preferred).
- The page prints ENIG as "ENlG" (lower-case L); `finish.options` quotes it as printed.
- Mask: JLCPCB's LDI accepts 1:1 openings, so `mask.swell` is 0 (KiCad `pad_to_mask_clearance` 0).
- Price facts: the PCBA price page (updated Oct 22, 2026) gives Economic setup $8.18, stencil $1.53, $0.0016 per
  SMT joint, $0.0164 per manual joint, $3.58 hand-soldering per order, **$3.07 per extended part** (Economic;
  Standard $1.53 per part); the PCBA FAQ still says "$3 per extended component" (older). The board price is only in
  the online quote (cart.jlcpcb.com, JavaScript); the home page gives "From $2.00 / 5 pcs" and the Extra Charges
  page the surcharges. All are `cost.*` rules.
- **LCSC and JLCPCB part pages carry price and stock only in embedded script data** (`productPriceList`,
  `stockNumber`), not in visible text; the JLCPCB part page does show the MPN, the C-number and Basic/Extended in
  its text. So an LCSC offer cannot be recorded with today's parts tooling (contract request
  `docs/contract-requests/jlcpcb-fab.md`, item 3).
- JLCDFM (`https://jlcdfm.com/`) is JLCPCB's free online DFM tool (gerber zip upload; traces, mask, drilling,
  silkscreen, assembly); the release brief's owner step uses it instead of AdvancedPCB's FreeDFM.

**KiCad mapping** (mm): track 0.10 and clearance 0.10 (1–2 layer 1 oz; multilayer 0.09 not used), copper to
routed edge 0.20, via drill 0.30, via pad 0.40 (derived), via ring 0.05 (derived), component hole 0.50 (the
"recommended PTH ≥ 0.5 mm"), component ring 0.18 (2-layer 1 oz absolute minimum), hole to track 0.20 (via value),
hole to hole 0.20 (via value), plated slot 0.50, mask expansion 0, mask web 0.10 (green; black/white 0.13), silk
line 0.15, silk text 1.0. KiCad has one floor each for clearance, hole clearance and hole-to-hole, so these JLCPCB
limits are **not** enforced by DRC and are left to footprints and critics (RL-1 names them): SMD pad to pad 0.15
(`smd.pad-to-pad`), component hole to track 0.28 (`hole.pth-to-track`), pad hole to hole 0.45
(`hole.pad-to-hole`), inner plane to component hole 0.3 (`plane.inner-clearance`), NPTH 0.5 / NPTH slot 1.0, silk
to pad 0.15. The `.kicad_dru` (three conditional rules, as before) loads in `kicad-cli` 10 (knowledge and
kicad-pcb tests).

**Not sourced / open** (also `openQuestions` in the profile): board price per configuration; aspect ratio;
the non-1.6 mm multilayer constructions; via-fill price on 1–4 layers; general hole-to-edge; LCSC prices.
Nothing in the profile is marked `provisional`: every value is either quoted from a saved page or derived and
marked `internal`; what could not be read is absent and listed as an open question.

**Cost guidance** lives in `content/design/fab-cost.md` (section `design.fab-cost`): parts with JLCPCB/LCSC
numbers and class from a fetched JLCPCB part page, basic before extended, boards as the advertised floor or an
allowance (a gate assumption), assembly from the `cost.*` rules, and `Budgets.notes` with the breakdown. The concept,
concept-integration, release and report briefs and critics (CO-4, CI-4, PS-7, RL-1, RL-11, RP-8) point at it.

`importSources()` no longer fails when a raw HTML file is absent (they are git-ignored, so a fresh checkout has
only the text): it keeps the extracted text and hash and reports the id in `rawMissing`.

## AdvancedPCB profile (alternative since 2026-11-30) — what was read and how values were chosen

Read directly (raw HTML by `curl`, 2026-11-27, saved with SHA-256 in `sources/`): Tolerances, Manufacturing
Capabilities, Stackups, Finishes. Every number in the profile is `verified` against those files except
`via.min-diameter`, which is derived (drill + pad-over-hole) and marked `internal`.

Facts discovered that the spec's table (from a summarising fetch) did not have:

- **The capabilities page is six tables, one per facility** (Santa Clara, Orange County, Chandler, Anaheim, Maple
  Grove, Aurora), each with Standard / Advanced / Development columns. The spec's "C" numbers were Santa Clara's.
  Flattened HTML loses the facility, so `extract.ts` rewrites each row as
  `Facility | Attribute | Standard | Advanced | Development` (that is the form the quotes use).
- The two pages disagree: Tolerances says 0.004" trace/space "can be processed" at 1 oz finished; the Standard
  column says 0.004–0.0055" width and 0.005–0.006" space at 1 oz base depending on facility.
- **Selection policy (a decision, recorded in the profile and per rule in `basis`):** the most conservative value
  of the Tolerances page and all six facilities' Standard columns, because the building facility is unknown.
  Result (mm): track 0.1397, clearance 0.1524, via drill 0.1524, via pad 0.4064, via annular 0.127, component-hole
  annular 0.1778, component hole 0.4572, hole-to-hole 0.381, hole-to-copper 0.254, copper-to-edge 0.381 (the
  inner-layer value, applied to all layers), silk line 0.127, silk text height 0.508, mask expansion 0.0635 per
  side, mask web 0.1016, slot 0.7874.
- Spec table corrections: silkscreen "5 mil / 25–30 mil" is the *standard* size, the *minimum* row is 3.5–5 mil /
  15–20 mil (profile uses 0.005" and 0.020"); "minimum finished hole 0.004"" is real page text but smaller than
  every facility's Standard via drill (0.0043–0.006"), so 0.006" governs; plated aspect ratio 10:1 is confirmed at
  every facility; 1 oz inner minimum on the Tolerances page is 0.003" (not in the spec table).
- Stackups: the page's standard constructions are images. Only thickness options, the prepreg thickness guide and
  the 1 oz = 0.00135" example were readable. `stackups` is `[]`; seven open questions are in the profile
  (`openQuestions`, shown by `kb_fab_rules`).
- Per-number source and date: each rule has `source.document` (URL) + `locator` + `quote`; the retrieval date is the
  source's `retrievedAt` in `sources.json` and `FabProfile.retrievedAt`.

## Library house style

The style is the 65 rules in `content/style/*.json` and `content/iec/rules.json`, rendered for agents by
`kb_style_rules` / sections `style.*`. Every rule binds. A rule with a `check` is machine-enforced; one without is
judged by the verifier and critics. What it fixes (ids in brackets):

| Topic | Rule |
|---|---|
| Line widths per layer | F.SilkS 0.15 mm min [fp.silk-line-width], F.Fab 0.10 mm [fp.fab-line-width], F.CrtYd 0.05 mm [fp.courtyard-line-width], symbol graphics 0.254 mm [sym.body-stroke] |
| Text sizes | symbol 1.27 mm [sym.text-size]; silkscreen 1.0 mm high / 0.15 mm stroke [fp.silk-text-height, -thickness]; F.Fab 0.5–1.0 mm, stroke 15 % [fp.fab-text-min, -max, -thickness] |
| Pin-1 marking | silk: 0.5 mm filled dot outside the body beside pad 1 [fp.pin1-silk]; F.Fab: 1.0 mm (max 25 % of short side) chamfer [fp.pin1-fab]. Lint check: the layer's graphics differ from their own 180° rotation |
| Zero orientation | pad 1 left (two-terminal), top-left (multi-pin), top (mid-side pin 1), origin (through-hole) [fp.zero-orientation]; cathode / positive = pad 1 [fp.zero-orientation-polarity]; connectors [fp.zero-orientation-connectors] |
| Origin | SMD body centre [fp.smd-origin]; through-hole pad 1 [fp.tht-origin]; symbol body centre within 1.27 mm [sym.origin] |
| Assembly layer | body outline [fp.fab-outline], `${REFERENCE}` text centred in it [fp.fab-reference], Value on F.Fab [fp.value-layer], polarity [fp.pin1-fab] |
| Courtyard | 0.05 mm line, 0.01 mm grid, 0.25 mm clearance, one closed outline [fp.courtyard-*] |
| Pads | positions and sizes on a **0.001 mm** grid [fp.pad-grid, checked: `multiple-of 0.001 mm` on `footprint.pad.geometry`]; copper sub-pads of one terminal share its number, paste-only windows (`F.Paste` / `B.Paste` without copper) are unnumbered [fp.pad-numbers, review] |
| Silkscreen | outline 0.11 mm outside the body, 0.2 mm from pads [fp.silk-outline, fp.silk-pad-clearance]; Reference on F.SilkS [fp.reference-layer] |
| Naming | symbol, footprint (`<PackageFamily>_<descriptor>`, KiCad-style), model = footprint name [name.*] |
| IEC shapes | rectangle resistor 2.54 mm × 5.08 mm (2:1), corners on the 1.27 mm grid [iec.resistor; the check is still only `rectangle`], straight-plate capacitor, half-circle inductor, rectangular IC [iec.*, checked]; diode, transistor, ground [review] |

**Scope and exemptions (added after review finding M2).** `StyleRule.scope` says what a rule is about:
`library-item` (default), `placed-symbol` (IPN / MPN / Manufacturer / Datasheet on schematic instances),
`part-number` (`iec.value-code`), `schematic` (`iec.signal-flow`). `StyleRule.exempt` lists item classes the rule
skips: `power-symbol`, `non-bom-symbol`, `mechanical-footprint` (recognition rules in `properties.json`
`$classes`). A power symbol (`+5V`, `#PWR`, zero-length pin) passes: the name pattern allows a leading `+`/`-`,
`#PWR`/`#FLG` are valid prefixes, and pin length, body stroke, body grid, origin and hidden-power-pin rules exempt it.

Wave-2 rulings (revision 3), all content edits with no API change:
- **Pad grid is 0.001 mm, not 0.01 mm** (`fp.pad-grid`). kicad-lib rounds pad positions and sizes to the value it
  reads from this rule; at 0.01 mm a 1.27 mm pitch came out as 1.27 / 1.28 and a 4.95 mm span as 4.96. The
  courtyard grid stays 0.01 mm (`fp.courtyard-grid`), as do the 0.01 mm origin / direction tolerances in
  `properties.json`.
- **Paste-only windows are unnumbered** (`fp.pad-numbers`), as KiCad 10 writes them; only copper sub-pads share
  the terminal's number. The rule has no machine check, so no property changed; `footprint.pad.geometry` is still
  described as every pad's x, y, width and height (paste windows included — they must be on the grid too).
- **A power symbol is recognised by a `(power)` list, with or without an argument** (`properties.json`
  `$classes`): KiCad 10 writes `(power global)`.
- **`iec.resistor` is 2.54 mm × 5.08 mm (2:1)**, what the 1.27 mm body grid allows and kicad-lib builds; "about
  3:1" is gone from the rule and from `iec/conventions.md`. The check stays `symbol.shape.resistor equals
  rectangle` — the size is review-judged.

Decisions taken where generic practice offers a choice (owner may overrule; each is one JSON edit):
- Symbol origin = body centre (KiCad practice), not the upper-left pin.
- Footprint names are KiCad-style descriptive names, not IPC-7351 generated names (the IPC naming tables were not read).
- Through-hole origin = pad 1 (KiCad practice); SMD origin = body centre (IPC practice, pick-and-place point).
- Silkscreen is 0.15 mm, not KiCad's stock 0.12 mm, because 0.12 mm is below the fab's 0.127 mm minimum.
- Pin length 2.54 mm default; stock KiCad `R`/`C` use 1.27 mm pins, which this style does not.
- Reference designators: IEEE-315-style letters, not IEC 81346 (still listed for owner confirmation).

Not machine-checkable and therefore review-judged: which pad is cathode / positive, pin-1 marking of polarised
two-pad parts (lint cannot know a part is polarised), connector mating direction, silkscreen outline offset, diode /
transistor / ground symbol shapes, pin side grouping.

## Fab rules in KiCad (changed after review finding B1)

**A custom rule is not a floor.** In KiCad 10.0.5 a matching `.kicad_dru` rule *replaces* net-class and
board-setup values for its constraint type. Measured on the `pic_programmer` demo with net classes at 0.5 mm
clearance and project minimums track 0.6 / edge 3 / hole clearance 1 mm: no rule file → 37 clearance, 199
track_width, 3 edge, 105 hole_clearance violations; with unconditional fab-minimum rules for those constraints → 0,
0, 0, 4. Board-setup minimums *are* floors: with `min_clearance` 9 mm and net classes at 0.2 mm, DRC reports
"board minimum clearance 9 mm".

So the fab profile is applied in two parts, and both are required:

1. `projectRulePatch(profile)` → `.kicad_pro` `board.design_settings.rules`: track, clearance, via diameter,
   through-hole (smaller of via drill / pad hole), annular (smaller of via / pad), hole-to-hole, hole clearance,
   copper-to-edge, text thickness, text height. Net classes and later rules can only tighten these.
   KiCad reports a floor violation as "board setup constraints …" with no rule name; `projectRuleOrigins(profile)`
   maps each project key to the fab rule id.
2. `renderDesignRules(profile)` → `.kicad_dru`: only what the project cannot say, each conditional:
   plated-pad hole size (`hole.component-min`, 0.4572 mm > the 0.1524 mm project floor), plated-pad annular ring
   (`annular.component-hole`), and silkscreen graphic line width (`silk.min-line`, an `assertion` on
   `A.Line_Width` — the project's text thickness covers text only). The other constraints appear as `#` comments
   naming the project key. A via-drill or via-annular rule is emitted only if a profile makes it larger than the
   pad value.

Limits: the two pad rules replace the project minimum *for plated pads*, so raising
`min_through_hole_diameter` above 0.4572 mm in a project would not bind pads; and any `extraRules` appended by a
project must be conditional (net class, layer, area) — an unconditional `clearance`/`track_width` rule there
silences net classes the same way. The rule file says so in its header comment.

## KiCad 10 facts discovered (10.0.5, `bin/kicad-cli pcb drc`)

- **A `.kicad_dru` with a syntax error is ignored silently**: exit 0, no message on stdout/stderr, no rule applied
  (tested with an unknown constraint name). "DRC ran" is not evidence the rules loaded; check that a rule name
  appears in a violation or validate another way.
- **DRC reports at most 199 violations per violation type** (track_width, drill_out_of_range, hole_to_hole … all
  stopped at exactly 199 on the demo). Counts from `kicad.drc` are therefore capped, and violations of one rule can
  crowd out another rule of the same type.
- **Custom rules override, board-setup minimums floor** (section above).
- Constraint names that work in custom rules: `track_width`, `clearance`, `via_diameter`, `hole_size`,
  `annular_width`, `hole_to_hole`, `hole_clearance`, `edge_clearance`, `text_thickness`, `text_height`,
  `assertion`. Conditions `A.Type == 'Via'`, `A.Type == 'Pad' && A.isPlated()` (excludes NPTH pads),
  `A.Type == 'Graphic' && A.existsOnLayer('?.SilkS')` work; `#` comment lines are accepted. Violation text is
  `… (rule '<name>' min … ; actual …)`; an assertion gives `Assertion failure (rule '<name>')`, type
  `assertion_failure`.
- `(constraint assertion "A.Line_Width >= 0.127mm")` checks graphic stroke width (lines, rectangles, arcs,
  circles, footprint graphics included). A `(layer "?.SilkS")` clause does **not** restrict an assertion rule (it
  also flagged F.Fab and Edge.Cuts graphics); put the layer in the condition with `existsOnLayer`. The stock demo's
  0.12 mm silkscreen lines fail the fab's 0.127 mm.
- `text_thickness` / `text_height` (custom or project) apply to text only, never to graphic lines.
- **A net class's track width is not a DRC minimum** (2026-11-30, `pic_programmer` demo, `bin/kicad-cli pcb drc`):
  with the `POWER` class (GND, VCC) set to 2.0 mm and its tracks at 0.8 mm, DRC reported 0 `track_width`
  violations, the same as with 0.8 mm. The class width is only the default for new tracks. A conditional custom
  rule `(rule "pw-min" (condition "A.NetClass == 'POWER'") (constraint track_width (min 2mm)))` reported 40
  ("rule 'pw-min' min width 2.0000 mm; actual 0.8000 mm"). Adding `&& !A.intersectsCourtyard('*')` reported 14:
  the `'*'` wildcard matches any footprint's courtyard, so neck-downs into pads are exempt; the condition is
  evaluated per segment, so a segment that touches a courtyard is exempt over its whole length.
  `!A.intersectsFrontCourtyard('*') && !A.intersectsBackCourtyard('*')` gave the same 14. The pcb-setup brief
  tells the generator to write exactly this rule per power class.
- `.kicad_pro` `board.design_settings.rules` keys (from the demo saved by 10.0): `min_track_width`,
  `min_clearance`, `min_via_diameter`, `min_through_hole_diameter` (one value for vias and pads — there is no
  `min_via_drill`), `min_via_annular_width`, `min_hole_to_hole`, `min_hole_clearance`,
  `min_copper_edge_clearance`, `min_text_height`, `min_text_thickness`, plus `min_microvia_*`, `min_connection`,
  `min_silk_clearance`, `min_resolved_spokes`, `min_groove_width`, `solder_mask_to_copper_clearance`, `max_error`.
- Not expressible as project minimums or custom rules (emitted as `#` comments in the rule file): solder mask
  expansion and minimum mask web (board-setup values in the `.kicad_pcb` `setup`), minimum slot width, and the
  thickness-dependent aspect-ratio drill limit (`minDrillForThickness`).

## Source import path (for any document the owner supplies later)

`npm run build -w @eisler/knowledge && npm run sources:import -w @eisler/knowledge` adopts raw files dropped into
`sources/<collection>/` (`.html`, `.pdf` with `pdftotext`, `.txt`, `.md`), extracts text to
`sources/<collection>/text/`, records hashes in `sources.json`, regenerates `SOURCES.md`, and for entries marked
`digest: true` writes a `digest-worklist.md`. Idempotent. A rule may then be `verified` with
`source: { document, locator, quote }`; the test suite refuses a quote that is not in the saved text. Nothing uses
this for the library style any more (the Octopart drop folder and its registry entries were removed; one
`octopart-style-guide` entry remains in `sources.json`, status `not-read`, recording why it is not used).

## Decisions and why

- **The house style is `internal` provenance and enforced.** `internal` is the honest label: the rules are
  Eisler's, built on conventions whose standards (IPC-7351, IEC 60617) were not read; each `basis` says so and no
  clause is cited. Authority comes from REQUIREMENTS §3, not from a quoted source.
- **Check vocabulary** (`check.property`) is documented in `content/style/properties.json`, with the scopes
  (`$scopes`) and item classes (`$classes`). kicad-lib computes the properties; a property it cannot compute must
  be reported as not checked, never passed; a property "defined for" another kind of item is skipped. Values of
  `one-of` are the allowed set; `pattern` is a JS regex and a missing value fails; `multiple-of` in mm should use a
  1e-6 tolerance. A test checks every rule's property is in the vocabulary.
- **IEC**: standards are paywalled and unread → all `internal`, no clauses cited. Reference designators follow the
  common IEEE-315-style letters (R, C, U, J, Q …), **not** IEC 81346 codes — flagged for the owner.
- **Design notes** are internal practice; formulas state their origin and that IPC-2221 / USB-IF documents were
  not read. The creepage table is "recalled from common reproductions" and says so.
- Fab JSON stores inches as printed plus mm; the loader recomputes and refuses a mismatch, and refuses a `kicad`
  value that differs from its mapped rule.
- Search is term counting (cap 5 per term, +5 for title/id/tag hit, +10 per exact-phrase hit up to 3); tokens are
  Unicode letters and digits.
- `mask.swell` is the one fab value that is not the most conservative across facilities (0.0025 in per side from
  the Tolerances page vs Maple Grove's 0.004 in); the profile's `selectionPolicy` now names the exception and why.

## Not done / limits

- AdvancedPCB stackups (images). JLCPCB: board price, aspect ratio, non-1.6 mm multilayer plies, via-fill price on
  1–4 layers and LCSC prices are not in the saved pages (profile `openQuestions`).
- The style checks are defined here but computed by kicad-lib; until it implements a property, that rule is
  "not checked". Nothing in this package measures a symbol or footprint.
- The content JSON was generated once by throw-away scripts and is now hand-maintained; there is no generator.
- `kb_read` of prompts is not offered; briefs point at section ids (a test checks every id a brief names exists).
- `minSolderMaskWeb`, `solderMaskExpansion`, `minSlotWidth` are in `profile.kicad` but only kicad-pcb can apply or
  check them (board setup / geometry).
- Two tests need KiCad (`bin/kicad-cli` + the `pic_programmer` demo; `KICAD_APP` overrides the path) and are
  skipped with a console message when absent. One is the guard for B1: a 0.5 mm net-class clearance must still
  produce violations with the fab project minimums and rule file in place. Scratch goes to `packages/knowledge/.tmp/`.
- Raw third-party HTML (AdvancedPCB ≈ 600 kB, JLCPCB ≈ 2.4 MB) is kept locally and git-ignored; the extracted text
  in `sources/*/text/` is committed and is what `verified` quotes are checked against.
- Revision 4 planning figures are Eisler judgement, not measurements: the 60 % courtyard-fill risk threshold and the
  1–2 mm escape ring (`design.routability` rule 9), the 3 mm capacitor distance (`design.connectors-mounting`
  rule 10). Refine them with data from real boards.
- Checklist answers are free text in the review summary (one line per item) plus findings: `Review` has no
  structured field for them, so nothing counts answers. A `checklist: { id, answer, evidence }[]` on `Review` would
  let the harness check that every item was answered (an idea, not requested).
- The briefs describe `pcb_escape_check`, `pcb_route { routes }` and the `datasheet_page` options by purpose; their
  exact arguments are in the tool descriptions, which were being written at the same time.
- Critic checklists are not templated (no `{{slug}}`): they write `kicad/<slug>.kicad_dru` and similar.

## Issues for other owners

- **kicad-runner / kicad-pcb**: the two DRC facts above (silent rule-file failure; 199-per-type cap) affect
  `kicad.drc`, `kicad.drc-placement` and `pcb.fab-rules`. Suggest `pcb.fab-rules` confirm rule loading (e.g. run DRC
  on a probe or compare rule names) and that reports say "≥ 199" when a type hits the cap.
- **kicad-pcb** (`pcb.setRules`, `pcb.fab-rules`):
  - Write **both** `projectRulePatch(fab)` into `.kicad_pro` and `renderDesignRules(fab)` at the top of the
    `.kicad_dru`. The rule file alone no longer carries track / clearance / via / edge / hole floors.
  - `pcb.fab-rules` should compare the project minimums with `projectRulePatch(profile)` (the project has no
    separate via-drill / pad-annular keys) and name a failing floor's fab rule with `projectRuleOrigins`.
  - Refuse or flag unconditional `clearance`, `track_width`, `hole_clearance`, `edge_clearance`, `hole_to_hole`,
    `via_diameter` rules in `extraRules`: they silence net classes and project minimums (finding B1).
  - Aspect ratio: the smallest via drill is `max(profile.kicad.minViaDrill, minDrillForThickness(profile,
    boardThicknessMm))` — 0.16 mm on a 1.6 mm board, above the 0.1524 mm in the project minimum. Apply it in
    `pcb.fab-rules` (and when choosing via sizes); neither the project patch nor the rule file knows the thickness.
  - Silkscreen graphic width is now in the rule file (assertion, type `assertion_failure`); silkscreen text
    thickness and height are project minimums. Mask expansion and web must be written into the board `setup` from
    `profile.kicad`; slot width needs a geometry check.
- **kicad-lib**: lint must use `styleRules({ scope: "library-item", enforceable: true })` and skip a rule when
  `ruleAppliesTo(rule, classesOfItem)` is false (classes and the property vocabulary are in
  `content/style/properties.json`). Authoring defaults: pad grid 0.001 mm (read it from `fp.pad-grid`), pin grid 2.54 mm, pin length 2.54 / 5.08 / 7.62 mm by
  pin-number length, text 1.27 mm, symbol graphics 0.254 mm, courtyard 0.05 mm line / 0.25 mm clearance / 0.01 mm
  grid, silkscreen 0.15 mm (not the stock 0.12 mm your spec lists — that fails the fab minimum), silk text 1.0 /
  0.15 mm, F.Fab line 0.10 mm with `${REFERENCE}` text 0.5–1.0 mm, pin-1 dot on silk and chamfer on F.Fab, SMD
  origin body centre, through-hole origin pad 1, pad 1 left / top-left. Your spec's "where a rule is not
  enforceable (the Octopart guide is not yet digested)" fallback no longer applies.
- **kicad-sch / parts**: the `placed-symbol` rules (`name.property.*`, properties `placed-symbol.property.<Name>`)
  and the `part-number` rule `iec.value-code` are yours to check if you want them enforced; lint does not see them.
- **harness / app**: pass `slug`, `stageKey` (and `item` for concept) to `stageBrief`. Role prompts tell critics to
  call `submit_review` and the verifier `verification_submit`. The critic prompts promise that from iteration 2 the
  brief shows the critic's own earlier blocking findings with the generator's responses — the gate must supply that.
- **verification**: call `checklist(kind, itemClasses)` with the item's classes (`["power-symbol"]` for
  `flags.power`); do not filter on `needsDatasheet` yourself. The verifier prompt says "complete every checklist
  item", so the dossier should carry the class-specific list (or the verifier calls `kb_checklist` with `itemClass`).
- **contracts** (integrator): the doc comment of `FindingResponse` in `review.ts` still gives the path as
  `reviews/<stageKey>/<iteration>/responses.json`; the generator writes `reviews/<stageKey>/responses.json` and
  the gate copies it (PLAN §3.3).

## For the integrator

**Harness v2 (revision 4) needs these from the harness and app** (the briefs already say them):

- `write_file` must accept `reviews/<stage dir>/progress.md` (today only `package.md` and `responses.json`).
- The design-review critic's brief should list `reviews/<stage dir>/progress.md` (its prompt says "when your brief
  lists it"); the blind critic must not get it. When a round was asked for with `request_review`, put its `focus` in
  both critic briefs (the critic prompts treat it as scope).
- The arbiter runs under `design-review-critic`; its brief must start with "Arbitration" and list each issue as
  `critic`, `iteration`, `findingId` of the finding's first round, with every response.
- The check lists the briefs state, per stage — the stage table should match (the gate also prints its own list):
  intake `harness.artifacts`, `harness.spec-shape`; concept `harness.artifacts`, `sim.analyses`, `parts.selection`;
  concept-integration `harness.artifacts`, `parts.bom`, `sim.analyses`, `harness.budgets`, `harness.gate-package`;
  library `harness.artifacts`, `library.lint`, `verification.status`, `library.coverage`; schematic
  `kicad.sch-loads`, `kicad.erc`, `sch.layout`, `parts.bom-match`, `parts.library-sync`, `library.lint`,
  `verification.status`, `sim.analyses`; pcb-setup `kicad.pcb-loads`, `pcb.outline`, `pcb.stackup`,
  `pcb.fab-rules`, `sim.analyses`; placement `kicad.erc`, `kicad.drc-placement`, `pcb.fab-rules`, `pcb.escape`,
  `kicad.silkscreen`, `verification.status`, `sim.analyses`; routing `kicad.erc`, `kicad.drc`, `pcb.fab-rules`,
  **`kicad.silkscreen`** (a request: routing adds vias under silkscreen), `sim.analyses`; release `kicad.drc`,
  `release.complete`, `verification.status`, `parts.usage-recorded`; report `report.valid`. Every stage with a
  design-review critic adds `harness.review-package`; every stage adds `harness.feedback-resolved` and
  `harness.progress-note`.
- `parts.selection` fails a `circuit: false` feature whose `components.json` is empty (it must be non-empty). The
  concept brief tells such a feature to list the hardware it adds; a feature that adds no purchased part cannot pass.
- PLAN §3.2 / §7 still show round limits and lack `library`, `request_review`, `request_upstream_change`,
  `submit_arbitration`, `pcb_escape_check`; the test's `PLAN_TOOLS` already has the three harness tools.

1. **`ChecklistItem.onlyFor`** was added beside the requested `exempt` (see "Checklists by item class"): confirm,
   or say that power-only items should instead appear in every symbol's checklist.
2. **Fab facility**: name the AdvancedPCB facility/service that will build boards, or accept the
   conservative-across-facilities profile (0.14 mm track / 0.15 mm space / 0.41 mm via pad on 0.15 mm drill).
3. **Reference designators**: confirm common (IEEE-315-style) prefixes rather than IEC 81346 letter codes.
4. Root `tsconfig.json` needs `{ "path": "packages/knowledge" }` in `references` (PLAN §12 action 2).
5. Keeping raw fab HTML in the repository (third-party page copies) — acceptable for a private repo?
6. `docs/specs/kicad-pcb.md` says the `.kicad_dru` "begins with the rendered fab rules unchanged" (still true) and
   that `setRules` writes `projectRulePatch` too (now essential, not optional). Its `pcb.fab-rules` row should add
   the aspect-ratio drill limit and the ban on unconditional override rules in `extraRules`.
7. API additions since the spec: `StyleRule.scope` / `exempt`, `styleRules({ scope })`, `ruleScope`,
   `ruleAppliesTo`, `projectRuleOrigins`, `customRuleKeys`; `StyleRule.provisional` removed. Revision 2:
   `checklist(kind, itemClasses?)`, `ChecklistItem.exempt` / `onlyFor`, `kb_checklist { itemClass? }`.

## Wave-4 integration (brief text changed by the app builder, 2026-11-28)

Text only; signatures, variables and ids unchanged; the 14 tests pass.

- `schematic`: how to make `PWR_FLAG` (`power: true`, reference `#FLG`, one power_out pin) and where to place it
  (ground and every rail no power-output pin drives); mounting holes and other board features are **not parts** —
  `sym_create` with `inBom: false`, `footprint` and `datasheet`, `library_verify` for symbol and footprint,
  `library_sync` with `extraSymbols` and `extraFootprints`, placed with `sch_add_symbol { symbol }`.
- `pcb-setup`: `pcb_sync_from_schematic` first, then `pcb_place` (list under `placements`) puts the holes and locks them.
- `placement`: `pcb_place { placements }`, kept rotation / side, locked footprints; board net names are KiCad's
  escaped form (`{slash}`).
- `routing`: `{slash}` names, a `key` on every `pcb_route` (same key redraws), `pcb_fill_zones` before judging a
  pour, the open-connection count as the measure.
- A backticked word that looks like a tool name must be a tool (`PLAN_TOOLS` test): write ERC codes and pin types
  without backticks.

## Feature dependencies (added 2026-11-28)

The intake brief describes the optional `dependsOn` of `spec/features.json` (use only when one feature's concept
cannot be chosen before another's; no unknown ids, no cycles).

## Board features (added 2026-11-29, fix/library-gate)

- Item class `board-feature` (types.ts, `properties.json` `$classes`): assigned by verification (no part uses the
  item, at most one pad/pin number). Checklists exempt it from `footprint.pad-numbering`, `footprint.thermal-pad`,
  `footprint.pin1-marking`, `symbol.power-pins`, `symbol.unit-split`, `symbol.alternate-variants`.
- `sectionRule(id, n)`: the text of rule n of a section's `## Rules` list, or undefined — what a verifier's
  `kb:<section>` / "rule n" citation is checked against. `sectionRule("design.connectors-mounting", 2)`.
- `design.connectors-mounting` rule 9 now states what a test point is (bare round pad ≥ 1.0 mm, mask open, no
  paste, pad 1) so a test pad has a rule to be verified against (internal practice, like the rest of the note).
- Prompts: placement and schematic briefs gained a section on library items verifying again will not fix (board
  feature → KB rule; datasheet silent → stop `library_verify`, write the owner's decision in the review package);
  generator and library-verifier role prompts say the same. A brief already sent to a running conversation is not
  changed; the `verification.status` remedy text carries the same guidance every iteration. **Superseded by
  revision 4:** board features are built in the library stage, and a fact no document settles is recorded
  `unsettled` by the verifier instead of going to the owner.

## Critics told that checks fail (added 2026-11-29)
`blind-critic.md`, `design-review-critic.md` and `report-critic.md` each have one bullet: when the brief lists failing
checks (owner's "review even when checks fail" override), treat them as known, find causes, propose concrete fixes.
The blind critic's "checks already passed" line now holds only when no failing checks are listed. (Revision 4: the
bullet no longer says the owner sent the work; failing checks reach critics through `request_review` or a stall
diagnosis as well.)

## Schematic drafting standard and reference schematics (added 2026-11-29)

- `content/design/schematic-layout.md` (`kb:design.schematic-layout`): 13 numbered rules for drawing schematics
  people can follow, the tools that support them, and the critics' review checklist SL-1 … SL-7. Rules name the
  `sch.layout` finding codes that measure them (check in `kicad-sch`).
- `content/prompts/critics/<stage>.md`: optional stage-specific text appended to both critics' briefs
  (`criticStageNotes(stage)`, used by `harness/src/briefs.ts`). Since revision 4 every stage but `gate` has one,
  a review checklist, also readable as section `review.<stage>`.
- `content/references/schematics.json`: 47 real schematics (25 positive, 22 negative) with pages, crops, licences
  and concrete lessons; how they were chosen is in `content/references/README.md`. Only the catalog is committed.
- Tools: `kb_schematic_references` (filter by category / polarity / circuit words; text with lessons, cheap) and
  `kb_schematic_reference` (`{ id, page? }`: fetches once into `<library>/.cache/schematic-references/<id>/`, which
  the library git-ignores, and returns the PDF page or crop as PNG, the image, or a web page's text). Stack Exchange
  answer pages refuse scripted clients (403); those are read through `api.stackexchange.com`. GIF/SVG are converted
  with ImageMagick `convert`. The one `kicad_sch` entry (MNT Reform) is lessons only. Needs `pdftoppm`/`pdfinfo`.
- Limits: URLs can move (TI revises guides; several sources are unversioned); a failed fetch is an error result
  naming the URL. Raspberry Pi documents are CC-BY-ND: never commit renders of them (nothing here commits renders).
