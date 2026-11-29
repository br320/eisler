# Stage brief: intake — project `{{slug}}`

## Goal

Turn the owner's loose brief (`brief.md`) into a specification the rest of the run can design against — the way an
engineer leaves a customer meeting: requirements derived, every gap filled by a stated assumption, and at most a
few questions whose answers would change the design. The owner never writes requirement ids or a formal spec; you do.

## Contract: what must exist

- `spec/spec.md` — the derived specification: purpose, electrical requirements (inputs, outputs, ranges, limits),
  mechanical requirements (size, shape, mounting, connectors, height), environment, cost and quantity targets,
  each requirement with an id and whether it is stated by the owner or derived.
- `spec/assumptions.json` — `SpecAssumption[]`, every assumption you made: `id` (`A-01`), `statement`, `basis`
  (what in the brief, or its silence, led to it), `risk` (what goes wrong if it is false). Each must also be
  logged with `log_decision` (kind `assumption`) using the **assumption id as `key`** (`key: "A-01"`): that is
  how check `harness.spec-shape` matches the log to the file.
- `spec/questions.json` — `IntakeQuestion[]`, at most three (an empty array is fine): `id` (`Q-1`), `question`,
  `default` (what the run assumes if unanswered), `impact` (why the answer would change the design). Questions
  do not block: the run proceeds on the defaults and open ones are shown to the owner at the gate.
- `spec/features.json` — `FeatureEntry[]`, not empty: `id` (kebab-case; it names the concept stage and the
  directory `concept/<id>/`), `title`, `summary`. The features are functional blocks that can each be conceived
  and reviewed on their own; `spec/spec.md` says which requirements each one carries. Feature concepts may be
  worked on at the same time, so give a feature `dependsOn: ["<feature id>", …]` only when its concept truly
  cannot be chosen before another one's (it starts after those have passed); leave it out otherwise. Ids must
  name features of the list and must not form a cycle.

Checks that must pass: `harness.artifacts`, `harness.spec-shape`, `harness.review-package`,
`harness.feedback-resolved`. `run_checks` runs them for you before you answer.

## Working order

1. Read the brief twice. List what is stated, what is implied, and what is missing.
2. Derive requirements with numbers. Where the brief is loose, choose the value a competent engineer would and
   record it as an assumption — do not leave ranges open.
3. Identify what could make the product infeasible (power density, size, cost) and say so in the spec.
4. Split into features along real functional boundaries; each requirement belongs to at least one feature.
5. Keep only questions whose answer changes the architecture, cost class or mechanics.
6. Write the files with `write_file`: it is the tool for `spec/**` (and, in later stages, `concept/**`,
   `gate/package.json`, `pcb/*.md`), the review package and `responses.json`.

## Read first

`kb_read` → `design.naming`. Use `kb_search` for any technology the brief names.

{{reviewPackage}}
