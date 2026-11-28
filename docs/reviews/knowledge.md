# Review: knowledge (wave 1)

Independent critic review, 2026-11-27. Verdict: **fail until B1 is fixed** (one narrow blocker), then pass with
fixes. The package builds clean, its 9 tests pass, the spec's API is all present, the AdvancedPCB profile is
honestly sourced and its numbers check out against the saved pages, and the notes are good. Two things will hurt
dependants: the rendered `.kicad_dru` silently *loosens* DRC (B1), and the enforceable style-rule set rejects
library items the other specs require (M2). The library-style content also still implements the Octopart plan
that REQUIREMENTS §3 has since replaced (M1).

## What I ran

- `npx tsc -b packages/knowledge` (clean); `npx vitest run packages/knowledge` (9/9, 2.7 s, KiCad test included).
- Scratch under `packages/knowledge/.tmp/critic/` (git-ignored):
  - `nc-nodru/`, `nc-dru/`: copies of the KiCad 10 `pic_programmer` demo with stricter project limits, DRC by
    `bin/kicad-cli pcb drc --format json --severity-all`, without and with `renderDesignRules(fabProfile())`.
  - `api.mjs`: every public function and all five tools on good and bad input, cache mutation.
  - `imp.mjs`: `importSources({ root })` twice on a copy of `sources/`, then with extra dropped files.
  - One-off scripts dumping all 68 style rules and all 52 fab rules; enforceable checks evaluated against the
    stock KiCad 10 `power:+5V` symbol.
- Fab values recomputed by grepping `sources/advancedpcb/text/*.txt` for each mapped row across the six facilities.
- Arithmetic in `design/current-capacity.md`, `thermal-vias.md` and the spacing table in `creepage-clearance.md`
  recomputed by hand.
- `git status --porcelain` before and after: identical. No feature file was edited.

## Findings

### Blocker

**B1. The rendered fab rule file overrides stricter net-class clearances and stricter board-setup minimums, so
DRC passes boards it should fail.** `packages/knowledge/src/fab.ts:15-28` (unconditional `track_width`,
`clearance`, `hole_clearance`, `edge_clearance`, `hole_to_hole`, `via_diameter` rules), `fab.ts:54-69`.
In KiCad 10 a custom rule that matches takes priority over net-class and board-setup constraints; it is not a
floor. Observed on the demo with every net class set to 0.5 mm clearance and the project minimums set to
track 0.6 mm, copper-edge 3 mm, hole clearance 1 mm:

| | clearance | track_width | copper_edge_clearance | hole_clearance |
|---|---|---|---|---|
| no `.kicad_dru` | 37 (`netclass 'POWER' clearance 0.5000 mm; actual 0.2950 mm`) | 199 (cap) | 3 | 105 |
| with `renderDesignRules(fabProfile())` | **0** | **0** | **0** | 4 (only below the fab's 0.254 mm) |

So once `pcb.setRules` writes the fab block (kicad-pcb spec: `.kicad_dru` = `renderDesignRules(fab)` +
`extraRules`), every net-class clearance the same call writes is dead, and so is any project minimum above the
fab's. That contradicts the package's own guidance (`content/design/creepage-clearance.md:15`: "Define a net class
for every voltage domain above 30 V and give it a clearance"; `prompts/stages/pcb-setup.md`: "net classes for
power and any special nets") and makes `kicad.drc` report clean on spacing the design itself declared too small.
The existing test cannot see it: it only checks that rules fire when made tighter.
Fix direction: do not emit as unconditional custom rules the constraints that `projectRulePatch` already writes
as board-setup minimums (those act as floors and leave net classes working); keep custom rules only for what the
project file cannot express (via drill vs. component hole, via vs. pad annular ring), and say in the notes that
clearances above the fab minimum must come from net classes or later rules. Guard it with one DRC run: net-class
clearance above the fab value still produces violations with the fab file present.

### Major

**M1. Library style implements the superseded Octopart plan, not REQUIREMENTS §3.** REQUIREMENTS (edited 22:54,
after the spec at 22:36) says the owner replaced the Octopart guide with a documented house style on generic
conventions, "authoritative (not provisional), documented, and enforced by the library lint", covering line widths
per layer, pin-1 markings, component orientations, assembly-layer details, courtyard, silkscreen, text sizes,
naming. The spec `docs/specs/knowledge.md` K1 is stale, and the package follows it. Observed:
- 40 rules carry `provisional: true`; every `kb_style_rules` / `style.*` answer starts with "The owner-mandated
  Octopart CAD Model Style Guide could not be read ... NOT yet digested" and labels rules "provisional until the
  style guide is digested" (`src/sections.ts:37,43-44`); a test asserts that text (`test/knowledge.test.ts:137`).
- 18 `octo.*` placeholder rules are shown to agents; `sym.origin` is literally "UNDECIDED, not enforced";
  `name.footprint` says the naming family "changes to IPC-7351B when octo.fp.naming-ipc7351b is verified".
- `sources/SOURCES.md` and the notes call the Octopart guide "owner-mandated" and ask for decision D2.
- Topics the owner named that are not written down as checkable rules: component zero-orientation (only "pin 1
  top-left" inside `fp.smd-origin`; nothing for two-terminal parts, polarised parts, connectors or through-hole
  origin); pin-1 marking (`fp.pin1-mark` has no check and no geometry); assembly-layer reference text and polarity
  (prose inside `fp.text` / `fp.pin1-mark`, no size, no check); F.Fab text size (absent); IEC symbol shapes (only
  the resistor has a check).
- `fp.text` contradicts itself: statement "1.0 mm high, 0.15 mm thick", check `footprint.silk.text-height min 0.8`
  (`content/style/footprints.json:139-143`).
Needs the integrator to reissue K1; then: drop `provisional`/`octo.*`/the header, decide the open items (symbol
origin, footprint naming family), and give the named topics rules with checks.

**M2. The enforceable rule set rejects items the other specs require, and a rule cannot say what it applies to.**
kicad-lib's spec applies "every enforceable style rule" in `library.lint`; kicad-sch's spec creates power symbols
(`eisler:GND`, `eisler:+5V`, reference `#PWR`) "in the library like any other symbol". Evaluating the enforceable
checks against the stock KiCad 10 `power:+5V` symbol (name `+5V`, Reference `#PWR`, pin length 0, no IPN/MPN):
`name.symbol` (pattern needs a leading alphanumeric) FAIL, `iec.reference-prefix` (no `#PWR`/`#FLG`) FAIL,
`sym.pin-length` (one-of 2.54/5.08/7.62) FAIL, `name.property.ipn|mpn|manufacturer|datasheet` FAIL.
The four `name.property.*` rules also fail every generic library symbol (`R`, `C`): their statements say "every
*placed* symbol" (PLAN §5.2 stamps IPN/MPN on schematic instances), but the check property is
`symbol.property.<Name>` with "a missing property fails", and nothing in `StyleRule` distinguishes library item
from placed instance or exempts power symbols. Likewise `iec.value-code` (an IPN rule, property `ipn.value-code`)
and `iec.signal-flow` (a schematic rule) are returned by `styleRules({ appliesTo: "symbol" })`, and `fp.attribute`
(one-of `smd`/`through_hole`) fails the mounting holes and fiducials its own statement mentions.
`content/style/naming.json`, `content/iec/rules.json`, `content/style/symbols.json`. Fix direction: add a scope to
the rule (library symbol / placed symbol / part number / schematic; and an exemption for power symbols), or move
the placed-symbol and IPN rules out of what `library.lint` receives; state it in `properties.json` and the notes.

**M3. `minSilkLineWidth` is enforced on text only.** `src/fab.ts:26` maps it to `text_thickness` on `?.SilkS`. In
the builder's own tight run (`.tmp/test/dru-tight/drc.json`, limit 9 mm) every `silk.min-line` violation is a
"Reference field"; none of the demo's silkscreen graphic lines is flagged. Silkscreen lines thinner than the fab's
0.127 mm therefore pass DRC, and the notes list this constraint as working. Either say so in the notes and in
"Issues for other owners" (kicad-pcb must check graphic widths itself) or drop the claim.

### Minor

- **m1. Cached content is handed out mutable.** `fabProfile()` and `styleRules()` return the cached objects
  (`src/content.ts:167-171,188-196`). `fabProfile().kicad.minTrackWidth = 0.01` changed what the next
  `fabProfile()` returned; setting a rule's `provenance` likewise. In the long-lived server one careless caller
  changes fab minimums for every project. Freeze on load or return copies.
- **m2. `kb_search` without `query` throws** `Cannot read properties of undefined (reading 'toLowerCase')`
  instead of returning `isError` (`src/tools.ts:26`, `src/sections.ts:124`); `kb_read` with a negative offset
  returns the tail of the text with `offset: -5, end: 0`; `kb_search` with `limit: 0` returns one result. Only
  matters if the harness does not validate arguments against the schema.
- **m3. `mask.swell` departs from the stated selection policy** ("most conservative of both pages and all six
  facilities"): the profile uses 0.0025" per side while Maple Grove's Standard column prints 0.004" (others
  0.002-0.003"). The `basis` explains the choice; the policy sentence should name the exception.
- **m4. Search tokenizer drops non-ASCII letters**: `search("résumé")` returns three design sections (it matches
  `r`, `sum`). Harmless noise.
- **m5. The plated-hole aspect ratio is not in `profile.kicad`** (it depends on thickness): for a 1.6 mm board
  the real via-drill minimum is 0.16 mm, above `minViaDrill` 0.1524. `minDrillForThickness` exists and is in the
  notes' API list, but "Issues for other owners" does not tell kicad-pcb to apply it in `pcb.fab-rules`.

## Checked and found sound

- Fab profile: every mapped value equals the largest Standard-column value across the six facilities / the
  Tolerances page as the `basis` claims (track 0.0055", space 0.006", via drill 0.006", component hole 0.018",
  hole-to-hole 0.015", drill-to-copper 0.010", mask web 0.004", silk 0.005" / 0.020", edge 0.015"); inch to mm
  conversions exact; `via.min-diameter` correctly marked `internal`/derived; `stackups` empty with open questions.
- `renderDesignRules` output is deterministic, loads in KiCad 10.0.5 and each rule fires (builder's test); rule
  names trace to fab rule ids. `projectRulePatch` keys match a 10.0-saved `.kicad_pro`.
- Loader errors name the file and the rule; unknown role / stage / kind / profile errors list the valid values;
  `stageBrief` throws listing missing variables; briefs are generic and under 80 lines.
- `importSources` on a copy of `sources/`: two runs leave the tree byte-identical; dropped files are adopted and
  a second run adopts nothing.
- Design notes: trace-current, via resistance (1.4 mOhm) and via thermal resistance (about 200 K/W) figures
  recompute correctly; the spacing table matches the commonly reproduced IPC-2221 values and is labelled unread.
- Notes file: complete and usable (API with examples, KiCad facts, decisions, limits). It needs updating for
  B1, M1 and M3 only.

## For the integrator

1. Reissue spec K1 to match REQUIREMENTS §3 (house style, authoritative); PLAN §8/§9 R6/§11/§12 D2 still describe
   the Octopart digest.
2. Decide the rule-scope question in M2 before kicad-lib implements `library.lint`.
3. kicad-pcb's spec line "`.kicad_dru` begins with the rendered fab rules unchanged" stays valid after B1 is
   fixed, but `pcb.fab-rules` should then rely on the project minimums for the floors.

## Resolution

Fixer pass, 2026-11-27. Build `npx tsc -b packages/knowledge` clean; `npx vitest run packages/knowledge` 12/12
(two tests run `bin/kicad-cli pcb drc`, KiCad 10.0.5). Scratch for the reproductions is in
`packages/knowledge/.tmp/fix/` (git-ignored). Details are in `docs/notes/knowledge.md`.

| Finding | Status | What was done |
|---|---|---|
| B1 rule file loosens DRC | **fixed** | Reproduced on the critic's strict project: no rule file 37 clearance / 199 track_width / 3 edge / 105 hole_clearance; old rule file 0 / 0 / 0 / 4. `renderDesignRules` (`src/fab.ts`) now emits only conditional rules the project file cannot express (plated-pad hole size, plated-pad annular ring, silkscreen graphic width); every floor is a project minimum from `projectRulePatch` and appears in the rule file as a comment. Same project with the new file: 37 / 199 / 3 / 105, identical to no rule file. Guard test: 0.5 mm net-class clearance still yields net-class clearance violations with the fab minimums and rule file present; a second test sets every constraint to 9 mm and requires all ten project floors and all three custom rules to fire. Added `projectRuleOrigins()` so a "board setup constraints" violation can be traced to its fab rule id. |
| M1 Octopart plan instead of house style | **fixed** in the package; spec text **still open** for the integrator | Followed REQUIREMENTS §3 over the stale spec K1. Removed `provisional`, all 18 `octo.*` rules, the "NOT yet digested" header, the Octopart drop folder and five of six registry entries (one remains, `not-read`, recording why it is unused). Decided the open items (symbol origin = body centre, checked; footprint naming = KiCad-style descriptive). Added checkable rules for the named topics: zero orientation (`fp.zero-orientation`, plus polarity and connector rules), through-hole origin, pin-1 marking with geometry and a check on silk and on F.Fab, assembly-layer reference text, F.Fab text size and stroke, Value / Reference layers, IEC shape checks for capacitor, inductor and IC. `fp.text` split; silk text is 1.0 mm / 0.15 mm in both statement and check. 65 rules, all `internal`, 48 with checks. Not machine-checkable and left to review: cathode / positive pad assignment, marking of polarised two-pad parts, connector mating direction, diode / transistor / ground shapes. The integrator still has to reissue K1 and the PLAN / kicad-lib spec passages that mention the digest. |
| M2 rules reject required library items; no scope | **fixed** | `StyleRule.scope` (`library-item` default, `placed-symbol`, `part-number`, `schematic`) and `StyleRule.exempt` (`power-symbol`, `non-bom-symbol`, `mechanical-footprint`), validated by the loader, with `styleRules({ scope })`, `ruleScope`, `ruleAppliesTo`. IPN / MPN / Manufacturer / Datasheet are `placed-symbol` rules on properties `placed-symbol.property.*`; `iec.value-code` is a `part-number` naming rule; `iec.signal-flow` is `schematic`. `name.symbol` accepts `+5V` / `-12V`; `#PWR` / `#FLG` are valid prefixes; pin length, body stroke, body grid, origin and hidden-power-pin rules exempt power symbols; `fp.attribute` and the origin / pin-1 rules exempt mechanical footprints. Documented in `properties.json` (`$scopes`, `$classes`) and the notes; a test evaluates the lint set against the stock `power:+5V` values. kicad-lib must call `styleRules({ scope: "library-item", enforceable: true })` and honour `exempt` (noted under "Issues for other owners"). |
| M3 silk line width only on text | **fixed** | Reproduced. KiCad 10 can check it: `(constraint assertion "A.Line_Width == 0mm \|\| A.Line_Width >= 0.127mm")` with condition `A.Type == 'Graphic' && A.existsOnLayer('?.SilkS')`. Verified it flags the demo's 0.12 mm silkscreen lines, flags nothing at a 0.11 mm limit (so F.Fab / Edge.Cuts are not caught), and passes a fill-only zero-width silkscreen polygon. Text thickness stays a project minimum. Discovered and noted: a `(layer …)` clause does not restrict an assertion rule. |
| m1 mutable cached content | **fixed** | Loaded content is deep-frozen; `checklist()` returns a fresh array. Test asserts assignment throws. |
| m2 out-of-schema tool arguments | **fixed** | `kb_search` without a query or with `limit` outside 1–20, and `kb_read` with a negative or too-large `offset`, return `isError`. `search(query, 0)` returns no results. |
| m3 `mask.swell` vs selection policy | **fixed** | `selectionPolicy` names the exception and the reason. Value unchanged. |
| m5 aspect-ratio drill limit not flagged | **fixed** (documentation) | "Issues for other owners" tells kicad-pcb to apply `max(minViaDrill, minDrillForThickness(profile, thickness))` in `pcb.fab-rules`. Not put into the project patch because it depends on board thickness. |
| m4 tokenizer drops non-ASCII letters | **fixed** | Tokens are Unicode letters and digits; `search("résumé")` returns nothing. |

Still open, for the integrator: reissue spec K1 and the PLAN passages on the Octopart digest; confirm the style
decisions listed in the notes; update `docs/specs/kicad-lib.md` (stock silkscreen 0.12 mm is below the fab minimum;
lint must filter by scope) and `docs/specs/kicad-pcb.md` (`extraRules` must not contain unconditional override
rules; aspect-ratio limit). One limit of the B1 fix: the two plated-pad rules replace the project minimum for pads,
so a project that raises `min_through_hole_diameter` above 0.4572 mm does not bind pads through that key.
