## Stage files

Keep these current in your stage directory; the generator role says how:

- `reviews/{{stageDir}}/progress.md` — your progress note, updated before every finish (`harness.progress-note`).
- `reviews/{{stageDir}}/package.md` — the review package. The design-review critic works from it; the blind critic
  never sees it. It holds the artifacts you produced; each significant decision with the alternatives and the
  reason, citing its decision-log id (`D-…` from `log_decision`; `harness.review-package` fails a package that
  cites none); each calculation or simulation with its analysis id and result; the requirement rows of
  `spec/spec.md` this stage closes, each with its evidence; assumptions, risks and what you are least sure of.
- `reviews/{{stageDir}}/responses.json` — your answer to every blocking finding (`FindingResponse[]`).
