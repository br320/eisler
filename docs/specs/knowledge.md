# Spec: knowledge

Wave 1 · owns `packages/knowledge/` · package `@eisler/knowledge` · depends on `@eisler/contracts` only.

> **Built (wave 1).** `docs/notes/knowledge.md` is the reference; the code and notes win over this spec. What
> dependants most need to know:
> - **Fab rules are applied in two halves and both are required**: `projectRulePatch(profile)` (floors in
>   `.kicad_pro`) and `renderDesignRules(profile)` (three conditional custom rules). A custom rule *replaces*
>   net-class values for its constraint, so any project `extraRules` must be conditional.
>   `projectRuleOrigins`, `fabRuleFor`, `designRuleName`, `customRuleKeys`, `minDrillForThickness` exist to name
>   the fab rule behind a violation or refusal.
> - `styleRules({ scope: "library-item", enforceable: true })` is what `library.lint` applies; use
>   `ruleAppliesTo(rule, itemClasses)` to skip exempt items. A property kicad-lib cannot compute is reported as
>   "not checked", never as passed.
> - `stageBriefVariables(stage)` lists the variables a brief needs: `slug` always; `stageKey` for all but `gate`
>   and `report`; `item` for `concept`. Extra variables are ignored.
> - Loaded content is deep-frozen; copy before changing.
> - There is no Octopart task any more (K1 below is the house style).
> - Revision-2 follow-ups (`docs/notes/wave1-followups.md`): `checklist(kind, itemClasses?)` so power symbols get
>   a checklist without datasheet items; stage briefs and role prompts updated for the stable review package,
>   `responses.json`, evidence-backed offers, the release tools and the changed tool names.

## Purpose

Eisler's internal design-rules reference: the library house style, IEC conventions,
the fab's manufacturing rules (AdvancedPCB), internal design guidance, the verification checklists, and the role
prompts and stage briefs agents are given. It is content plus a small typed loader. Every rule carries where it came
from and whether that source was actually read, because other packages turn these rules into checks that gate
designs.

## Layout

```
packages/knowledge/
  content/
    style/symbols.json  footprints.json  models.json  naming.json     StyleRule[]
    iec/conventions.md  iec/rules.json
    fab/advancedpcb-standard.json                                      FabProfile
    design/*.md                                                        internal design guidance, one topic per file
    checklists/symbol.json  footprint.json  model3d.json               ChecklistItem[]
    prompts/roles/<role>.md      prompts/stages/<stageId>.md           role prompts, stage briefs
  sources/                       raw source documents + SOURCES.md (url, retrieved date, sha256, how obtained)
  src/  test/
```

## Public API

```ts
import type { AgentRole, StageId, ToolPackage, LibraryItemKind, SourceRef } from "@eisler/contracts";

export type Provenance = "verified" | "second-hand" | "internal" | "unverified";
//  verified     the builder read the primary source and the rule cites its location
//  second-hand  taken from a summary of the source (not the source text itself); must be re-checked before gating
//  internal     Eisler's own rule, written from engineering practice; says so
//  unverified   placeholder structure; not enforced

export interface StyleRule {
  id: string;                    // "sym.pin-grid", "fp.courtyard-width"
  appliesTo: LibraryItemKind | "naming";
  statement: string;             // one sentence a person can check
  /** Machine-checkable form when the rule is numeric or structural; absent for judgement rules. */
  check?: { kind: "equals" | "min" | "max" | "multiple-of" | "one-of" | "pattern"; property: string; value: number | string | (number | string)[]; unit?: "mm" | "mil" };
  source: SourceRef;
  provenance: Provenance;
}
export interface FabRule { id: string; description: string; valueMm?: number; valueText?: string; source: SourceRef; provenance: Provenance }
export interface FabProfile {
  id: string; fab: string; tier: string; retrievedAt: string;
  rules: FabRule[];
  /** Subset mapped onto KiCad board constraints, mm. Undefined entries are not constrained by the profile. */
  kicad: { minTrackWidth?: number; minClearance?: number; minViaDiameter?: number; minViaDrill?: number; minThroughHole?: number;
           minAnnularRing?: number; minHoleToHole?: number; copperToEdge?: number; minSilkLineWidth?: number; minSilkTextHeight?: number;
           solderMaskExpansion?: number; minSolderMaskWeb?: number; minSlotWidth?: number };
  stackups: { id: string; layers: number; thicknessMm: number; copperOz: { outer: number; inner?: number }; note?: string; provenance: Provenance }[];
}
export interface ChecklistItem { id: string; kind: LibraryItemKind; description: string; how: string; needsDatasheet: boolean }
export interface KnowledgeSection { id: string; title: string; path: string; tags: string[]; text: string }

export function styleRules(filter?: { appliesTo?: StyleRule["appliesTo"]; enforceable?: boolean }): StyleRule[]; // enforceable = verified|internal with a check
export function fabProfile(id?: string): FabProfile;                 // default "advancedpcb-standard"
export function renderDesignRules(profile: FabProfile): string;      // text of a .kicad_dru file, `(version 1)` + one rule per constraint
export function projectRulePatch(profile: FabProfile): Record<string, unknown>; // object for kicad-core patchProject(): board.design_settings.rules.*
export function checklist(kind: LibraryItemKind): ChecklistItem[];
export function rolePrompt(role: AgentRole): string;
export function stageBrief(stage: StageId, vars: Record<string, string>): string; // {{slug}}, {{item}}, {{iteration}} …; throws on a missing variable
export function sections(): KnowledgeSection[];
export function search(query: string, limit?: number): { section: KnowledgeSection; excerpt: string }[]; // plain keyword scoring, no embeddings
export const toolPackage: ToolPackage;                                // kb_search(query), kb_read(id), kb_fab_rules(), kb_checklist(kind), kb_style_rules(kind)
```

## Tasks

### K1 — Library house style (owner requirement, REQUIREMENTS §3) — **done in wave 1**

The library style is Eisler's own documented house style, built on generic conventions (IEC 60617 symbol shapes,
IPC-7351 land-pattern practice and zero orientation). It is authoritative, not provisional: every rule in
`content/style/*.json` and `content/iec/rules.json` binds, rules with a `check` are enforced by `library.lint`, and
the rest are judged by the verifier and critics. Provenance is `internal` (the standards are paywalled and were not
read; no clause is cited). The rules cover line widths per layer, text sizes, pin-1 marking, zero orientation,
origins, assembly-layer content, courtyard, silkscreen and naming; the table and the choices made are in
`docs/notes/knowledge.md` "Library house style". Accepted choices: symbol origin at the body centre; SMD footprint
origin at the body centre, through-hole at pad 1; descriptive KiCad-style footprint names; silkscreen 0.15 mm;
IEC 60617 shapes with the common R/C/U/J/Q reference prefixes.

Rule scopes (`library-item`, `placed-symbol`, `part-number`, `schematic`) and exemptions (`power-symbol`,
`non-bom-symbol`, `mechanical-footprint`) are part of each rule; the check vocabulary kicad-lib must compute is
`content/style/properties.json`.

### K2 — AdvancedPCB rules (owner-mandated fab)

**Done in wave 1, and the table below is superseded.** The builder read the Tolerances, Manufacturing
Capabilities, Stackups and Finishes pages directly (saved with hashes under `sources/advancedpcb/`); every number in
`content/fab/advancedpcb-standard.json` is `verified` against the saved text except one derived value. The
capabilities page turned out to be six per-facility tables; the profile takes the **most conservative Standard
value across all facilities and the Tolerances page** (accepted). The resulting KiCad constraints and the
corrections to the table below are in `docs/notes/knowledge.md` "AdvancedPCB profile". Standard stackups could not
be read (images): `stackups` is empty and the open questions are in the profile. The original planning table is
kept only as history:

| Rule | Value as reported | Page |
|---|---|---|
| Minimum trace width / spacing | 0.004" processable (1 oz outer, 0.5 oz inner); premium below 0.007"; 2 oz 0.005"; 3 oz 0.009"; 4 oz 0.010" | T |
| Trace width / gap tolerance | greater of ±20 % or ±0.002" | T |
| Copper to board edge | 0.010" outer, 0.015" inner (0.020" preferred); scored edges 0.015" / 0.020" | T |
| Annular ring | via 0.005" minimum; component hole 0.007" minimum | T |
| Pad over finished hole | via ≥ +0.010"; component hole ≥ +0.014" | T |
| Hole tolerance | ±0.005" standard (±0.003" on request); holes over 0.250" are routed | T |
| Minimum finished hole | 0.004" (suspiciously small for a standard service — confirm) | T |
| Slot width | 0.031" minimum | T |
| Outline routing tolerance | ±0.010" standard, ±0.005" on request | T |
| Solder mask swell | minimum 0.005" over pad (0.0025" per side); fab adjusts files | T |
| Solder mask web | 0.004" over laminate | C |
| Silkscreen | line 0.005" minimum (T); standard line 5 mil, height 25–30 mil (C) | T, C |
| Board thickness | tolerance ±10 % (min ±0.005"); minimum 0.020" for 2- and 4-layer default | T |
| Copper weights | 1.5 oz and 2.5 oz finished not offered | T |
| Plated-hole aspect ratio | 10:1 | C |
| Drill to copper / hole-to-hole edge | 0.010" / 0.012" | C |
| Controlled impedance | ±10 % (±5 Ω below 50 Ω) | T |

Not found on either page and therefore **open**: standard stackups (dielectric thicknesses, prepreg types), available
finishes, standard drill sizes, panel limits for the prototype services. Put them in the notes as questions for the
fab; `stackups` ships empty (`provenance: "unverified"`) rather than guessed, and `pcb.stackup` then checks only
internal consistency. Choose the conservative value where a tier is ambiguous and say which.

### K3 — IEC conventions and internal guidance

- `iec/`: the conventions Eisler applies — IEC 60617 graphical symbols (rectangular resistor, etc.), IEC 60062
  value and tolerance codes (used by the part-number scheme, PLAN §5.2), IEC 61082 document rules that matter for
  schematics (signal flow left to right, power up / ground down), reference designator letters. The standards are
  paywalled; write from established practice and mark `provenance: "internal"` — never cite a clause you did not read.
- `design/`: short, checkable guidance the generator and critics share: decoupling, power-loop layout for switching
  converters, current capacity of traces and vias (state the formula and its origin), creepage/clearance basics,
  thermal vias, USB-C/PD specifics, connector and mounting-hole placement, silkscreen and assembly conventions,
  naming (nets, sheets, files). Each file starts with a one-paragraph summary and lists its sources.
- `naming.json`: library naming rules (symbol, footprint, model names; property names `IPN`, `MPN`,
  `Manufacturer`); footprint names follow the style guide once digested.

### K4 — Checklists

`checklists/*.json`: the items a verifier must complete for each kind (PLAN §5.4 lists the minimum). Each item says
*how* to check it and whether it needs the datasheet. Ids are stable; `VerificationRecord.checks[].id` refers to them.

### K5 — Prompts

- `prompts/roles/<role>.md` for each `AgentRole` (generator, blind-critic, design-review-critic, library-verifier,
  report-critic): who you are, what you may and may not do, how to finish (critics: call `submit_review`; verifier:
  call `verification_submit`), the finding severities and what blocks, "do not ask the owner questions".
- `prompts/stages/<stageId>.md` for each stage in PLAN §3.2: the goal, the required artifacts and checks *as a
  contract* (what must exist, not how), working order guidance from REQUIREMENTS §2 (PCB: outline and stackup, then
  connectors and mounting, …, power nets first), which knowledge sections to read, and what the review package must
  contain. Keep each under ~80 lines; point to `kb_read` ids instead of pasting rules.
- The stage briefs must not mention the first project (USB-PD); they are generic.

## Behaviour that matters

- Content is loaded from files at first use and cached; the loader validates each JSON file against its type and
  fails loudly naming the file.
- `styleRules({ enforceable: true })` returns only rules that are `verified` or `internal` **and** have a `check`.
  `library.lint` (kicad-lib) and `pcb.fab-rules` (kicad-pcb) must use only enforceable rules, so nothing unread
  ever blocks a design; unenforced rules are still shown to agents as guidance, labelled with their provenance.
- `renderDesignRules` emits KiCad custom-rule syntax. Verified sample of that syntax
  (`$KICAD_APP/demos/jetson-agx-thor-baseboard/jetson-agx-thor-baseboard.kicad_dru`):

  ```
  (version 1)
  (rule "name"
  	(layer outer)
  	(condition "A.NetClass == 'Power'")
  	(constraint track_width (min 0.19mm)))
  ```

  Emit only constraints present in `profile.kicad`; each rule name includes the fab rule id so a DRC violation
  traces back to the profile.

## Contracts used

`AgentRole`, `StageId`, `LibraryItemKind`, `SourceRef`, `ToolPackage`, `EislerTool`.

## Acceptance

1. Every content file loads and validates; every rule has a `source` and a `provenance`; a test fails if any rule
   is `verified` without a `source.locator`.
2. `fabProfile().kicad` values equal the inch values in `rules` converted to mm (test recomputes).
3. `renderDesignRules(fabProfile())` saved as `<name>.kicad_dru` beside a copy of the `pic_programmer` demo is
   accepted by `bin/kicad-cli pcb drc` (no rule-syntax error in the output) and produces at least one violation
   when a constraint is set absurdly tight in a test copy of the profile.
4. `rolePrompt` and `stageBrief` return text for every role and every stage id in contracts; `stageBrief` throws on
   an unknown variable.
5. `kb_search("annular ring")` returns the fab rule; `sources/SOURCES.md` lists every source with how it was obtained.

## Out of scope

Running lint or DRC (kicad-lib, kicad-pcb, kicad-runner); deciding which stage reads which section beyond the
briefs; storing datasheets (parts); embeddings or vector search.
