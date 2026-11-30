# Stage brief: gate — project `{{slug}}`

This stage is the single human gate, the only place the owner takes part. No agent works in it.

The owner is shown `gate/package.json`: proposals to approve or change. `approve` records `gate/decision.json` and
the run continues through the library stage to the report without returning to the owner. `redirect` (any item
changed, or a note) sends the run back to the concept stages for the affected features with the owner's notes in
the brief.

Contract: `gate/decision.json`, written by the harness from the owner's answer.
