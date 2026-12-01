# Review checklist: report

The report critic answers every item; its role prompt gives the format. Open the project file each slide cites and
compare; look at every rendered picture the report shows.

- **RP-1 Story.** Brief, specification, concept, calculations, schematic, board, verification, parts,
  manufacturing and limitations come in that order, each slide understandable without the project open.
- **RP-2 Requirements matrix.** Every row of the requirements table in `spec/spec.md` appears with its method,
  closing stage, result and a link to its evidence; the rows still open form the bring-up test plan.
- **RP-3 Numbers.** Every number matches its cited source (analysis run, check result, decision, BOM, status
  report), in narrative text and tables as well as in sourced values.
- **RP-4 Traceability.** Every result shows where it came from — script and inputs, datasheet page, check result
  or decision id — and the reference resolves.
- **RP-5 Library status.** The release status of every symbol, footprint and model used; every `unsettled` item
  listed for the first-article check with what to inspect.
- **RP-6 Run history.** Every upstream change (which stage reopened which, and what changed) and every stall
  action the harness took (critics diagnosing, change of method, effort, arbitration), with its effect; metrics
  per stage (rounds, check failures, findings, cost).
- **RP-7 Honesty.** Deviations, arbitration rulings, assumptions and anything unverified are shown as such.
- **RP-8 Manufacturing.** The release package, the fab rules it was designed to, the DFM review and the owner's
  JLCDFM and quote step before ordering.
- **RP-9 Pictures.** Renders of the schematic and the board are readable at the size shown; charts carry axes with
  units.
