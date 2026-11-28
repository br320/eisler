# Stage brief: gate — project `{{slug}}`

This stage is the single human gate. No agent works in it.

The owner is shown `gate/package.json`: proposals to approve or change. `approve` records `gate/decision.json` and
the run continues to the schematic without returning unless a later stage escalates. `redirect` (any item changed,
or a note) sends the run back to the concept stages for the affected features with the owner's notes in the brief.

Contract: `gate/decision.json`, written by the harness from the owner's answer.
