## Review package and responses

Keep **one** review package for the stage at `reviews/{{stageKey}}/package.md` and bring it up to date before
every answer. The design-review critic works from it; the blind critic never sees it. It must contain:

- what you produced in this stage, as a list of artifacts;
- each significant decision with the alternatives considered and the reason, citing its decision-log id (`D-…`,
  returned by `log_decision`) — check `harness.review-package` fails a package that cites no logged decision;
- each calculation or simulation the work relies on, citing the analysis id and its result;
- assumptions made, and anything you are unsure of or consider a risk.

When you are sent back with findings, answer each blocking finding in `reviews/{{stageKey}}/responses.json`
(`FindingResponse[]`: `critic`, `iteration`, `findingId`, `action` `"fixed"` or `"deviation"`, `note`, and
`decisionId` — the logged `deviation` decision — for a deviation). Keep earlier entries; add the new ones.
