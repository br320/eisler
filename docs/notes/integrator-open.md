# Open after integration (wave 4a, app)

One list of what the notes, the reviews' "still open" items and the contract requests left for the integrator,
and what became of each when the system was wired together. "Resolved" items are here so nobody looks for them
twice; the open ones say why they were left. Written 2026-11-28 by the app builder.

## Resolved while wiring (details in `docs/notes/app.md`, "Changes made in other packages")

| Item | From | What was done |
|---|---|---|
| The raw KiCad report overwrote the `CheckResult` of `kicad.erc` / `kicad.drc*` in `checks/<stage>/<NN>/` | found by the demo | harness freezes the raw report as `<checkId>.raw.json`; the demo asserts the ERC and DRC results are in `GET …/checks` |
| `VerificationRecord.refusedBecause` | verification contract request 1 | granted in contracts |
| `VerificationRecord.datasheet` optional | verification contract request 2 | **not** made optional; the convention verification already uses (`document: ""` = none) is now the documented contract, and the web library screen shows "No datasheet" for it |
| Mounting holes: parts with an IPN, or not | kicad-sch review m8, parts / verification notes | board features, not parts: `sym_create { inBom: false, footprint, datasheet }`, `library_sync { extraSymbols, extraFootprints }`, placed with `symbol:`; the schematic brief says so; the demo does it. They appear under `StatusReport.otherItems`, not in the BOM or the position file |
| A part-less item has no datasheet for its verifier | verification notes (mechanical footprint needs a drawing) | the dossier lists the stored document the item names in its own `Datasheet` property |
| The schematic brief must explain `PWR_FLAG` | kicad-sch notes | brief text added |
| `pcb_place { placements }`, `{slash}` net names, keyed routes, fill before judging a pour, open-connection count | kicad-pcb notes | placement / routing / pcb-setup brief text added |
| `release_build` before `parts_record_release` and `status_report_write` | verification, kicad-runner notes | already in the release brief; the demo follows it |
| Report feedback path and "re-run from <stage>" must match what the harness routes on | web notes | `stageOf` is the harness's `owningStage`; the demo posts a slide comment on `report/report.json`, checks `routedTo === "report"`, runs `POST …/run { fromStage: "report" }` and sees the comment addressed; the Feedback screen shows "Re-run from report" |
| `resolvePart`, `recordChange`, `libraryService`, `staticDir`, `stageOf`, `health`, `modelGlb`, one KiCad runner | kicad-sch, parts, server, web, kicad-runner notes | wired in `compose` |
| Root `tsconfig.json` reference and scripts | several | `packages/app` referenced; `build:web` existed; `eisler` and `demo` scripts added |
| The delegate was never run through a pi durable conversation | verification review, minor 7 | `library_verify` runs eleven times in the demo as real delegate conversations |
| web was never run against the real harness | web notes | done in a browser on the demo run (`docs/notes/app.md`, "Verified") |
| `source_text` in the stage tool lists | parts review | read tools go to every role in every stage |

## Open: decisions for the owner (unchanged from PLAN §12.2)

- **D6 — model and provider per role, and the stage cost cap**, for the first real run. Mechanics and an example
  are in `packages/app/examples/usb-pd-source/README.md`. No real-model run has been made; no key is on this host.
- **D3 — supplier data.** No search tool, no distributor API key. Part selection can stall on `parts.bom`.
- **D1** intake questions non-blocking · **D5** minimum library status `datasheet-verified` · **D7** reference
  designator letters · **D8** fab facility (the profile is the most conservative across facilities and has no
  stackup) · **D9** keeping a critic's re-run as evidence.

## Open: left as built, with the reason

| Item | Owner package | Why it was left |
|---|---|---|
| `itemFrame` returns `undefined` for every symbol and footprint, so their views offer whole-artifact comments only | kicad-lib / server | Needs either a marker render in the server or a frame derived from the exported SVG; both change a signature (kicad-lib notes, "Ideas"). Not needed for a run; schematic and board anchors are exact |
| A delegate (`library_verify`) cannot be withheld per stage | harness | The harness offers delegates to the generator in every stage without asking `toolPolicy`. Harmless (verifying late is allowed); changing it is a harness design change |
| A generator whose model keeps failing escalates (`agent-failure`) instead of failing the run | harness | Kept: it is what lets `"models": "faux"` without scripts, or a wrong API key, end in an escalation the owner can retry |
| A steer admitted just as the generator answers can cancel the gate's `continue` | harness | Not reproduced in any demo run (the demo's feedback is a steer); the window is small and the next answer is reviewed again |
| Feedback posted while the run waits at the gate is shown at the gate but is not part of the gate decision | harness / web | By design for now: the owner repeats in the decision's note what should steer a redirect |
| The mechanical-footprint checklist is the full footprint checklist (thermal pad, pin-1 mark …) | knowledge | The verifier passes inapplicable items as "does not apply" citing the drawing, as the brief tells it to; exemptions per class are a content decision |
| A failing verification sets `isError` on `library_verify` / `verification_submit` (counts as a tool error in metrics) | verification | Kept: the model must react to it |
| Footprint pairings do not block promotion (symbol and model pairings do) | verification | As specified; `verification.status` raises `pin-pad-mismatch` for the design either way |
| `verification.status()` can commit to the library from a read tool or a check | verification | It is how an edited item returns to `draft`; no lock against a concurrent commit (the harness runs write tools one at a time) |
| `sim.define` rejects a `dependsOn` path that does not exist yet | sim | An analysis defined in concept cannot depend on the schematic file; the demo's analyses depend on nothing. Relax to a warning if real runs need it |
| The copper-area correlation of `builtin-thermal` cites no stored source (TI AN-2020 not on file) | sim / knowledge | Needs the PDF in `packages/knowledge/sources/` |
| The default stackup (0.035 mm copper, 0.2 mm prepreg) is a placeholder; `pcb.stackup` reports `fab-stackups-unknown` as info | kicad-pcb / knowledge | Until AdvancedPCB's standard constructions are confirmed (D8) |
| `outline: "board"` of a zone is the outline's bounding box | kicad-pcb | KiCad clips the fill to the edge; exact for the demo's rectangle |
| DRC exclusions were never observed in a real report | kicad-runner | No design has needed one yet |
| The price rule cannot tell a price from another number in a quote in general; a datasheet is stored twice (evidence and `datasheets/`) | parts | Recorded limits; neither affects a run |
| `lookupOffers` (API supplier providers) is untested | parts | No provider with `lookup` exists (D3) |
| `kicad-lib.symbolModel` finds no pins on an embedded `eisler:NAME` entry unless the nickname is stripped | kicad-lib (raised by kicad-sch) | kicad-sch works around it; a note or option in kicad-lib would save the next reader |
| `packages/web/dev/serve-fixture.ts` imports `@eisler/server` and `@eisler/kicad-runner` without listing them as devDependencies | web | Dev script only; workspace links resolve them |
| `ReviewView` has no slot for the generator's response under each finding | viewers / web | Responses are listed under each review instead (web notes) |
| Web: the "comment on the current stage" button's target for the release stage, a project that stays 404, and clicking through the artifact tree were not exercised in the browser | web | The browser run opened artifacts by their links and approved the gate; these paths need a person at the UI |
| Spec texts that lag the code: `docs/specs/server.md` public API block (`itemFrame`, `stageOf`, `host` list, `urls`), `docs/specs/kicad-sch.md` item order, `docs/specs/kicad-pcb.md` (library refresh on sync, conditional-rule floors), `docs/specs/app.md` (mounting hole as a `MEC` part; `Composition` members; `compose` options) | integrator | The notes are the reference for built packages (PLAN §2.4); the specs were not edited in this wave |
| Raw AdvancedPCB HTML is kept in the repository as the evidence behind `verified` fab rules | knowledge | Acceptable for a private repository; the owner may overrule |
| `ChecklistItem.onlyFor` (added beside the requested `exempt`) | knowledge | In use by the power-symbol checklist; working in the demo |

## Not verified in this wave

- Any request to a real model provider.
- Any fetch of a real distributor page or datasheet (the demo's fixture server is local).
- KiCad 10 on a Raspberry Pi (deploy, risk R4).
- A gate redirect, an `accept-as-is`, a budget stop and a stop → start through the composed app: the harness's
  own tests cover them with faux agents; the demo exercises approve, an ERC send-back, a critic send-back, a
  SIGKILL restart, an escalation retry (by hand, `--retry-escalation`) and a revision run.
