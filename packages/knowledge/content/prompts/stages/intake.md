# Stage brief: intake — project `{{slug}}`

## Goal

Turn the owner's loose brief (`brief.md`) into a specification the rest of the run can design and verify against —
the way an engineer leaves a customer meeting: requirements derived with numbers, every gap filled by a stated
assumption, and at most a few questions whose answers would change the design. The owner never writes requirement
ids or a formal spec; you do. After the gate the owner is not asked again, so leave nothing open.

## Contract: what must exist

- `spec/spec.md` — purpose and scope, then the requirements table with exactly these columns:
  `| id | requirement | limit | verification method | closing stage |`
  - `id`: `R-<area>-<nn>` (`R-IN-01`, `R-MEC-02`). `requirement`: one "shall" statement, ending `(owner)` when the
    brief states it and `(derived)` otherwise, with the assumption id when an assumption set the value.
  - `limit`: a number with its unit and condition (`≤ 40 K rise at 3 A and 45 °C ambient`), never an open range.
  - `verification method`: `analysis`, `inspection`, `test` or `demonstration`.
  - `closing stage`: the stage whose evidence closes the row (`concept`, `schematic`, `routing`, `release` …), or
    `first-article` for a test that needs the built board; those rows become the bring-up plan.
  - Cover the electrical interfaces (every input and output with its range and transients), mechanics (outline,
    mounting, connectors, height per side), environment (ambient range, cooling, altitude where it matters), abuse
    at every external interface (reverse connection, short circuit, hot-plug, ESD), cost and quantity, and the
    feasibility risks (power density, thermal, size, cost) with a first-order number each.
- `spec/assumptions.json` — `SpecAssumption[]`: `id` (`A-01`), `statement`, `basis` (what in the brief, or its
  silence, led to it), `risk` (what goes wrong if it is false). Each must also be logged with `log_decision` (kind
  `assumption`) using the **assumption id as `key`** (`key: "A-01"`): that is how check `harness.spec-shape`
  matches the log to the file.
- `spec/questions.json` — `IntakeQuestion[]`, at most three (an empty array is fine): `id` (`Q-1`), `question`,
  `default` (what the run assumes if unanswered), `impact` (why the answer would change the design). Questions do
  not block: the run proceeds on the defaults and open ones are shown to the owner at the gate.
- `spec/features.json` — `FeatureEntry[]`, not empty: `id` (kebab-case; it names the concept stage and the
  directory `concept/<id>/`), `title`, `summary`. Features are functional blocks that can each be conceived and
  reviewed on their own; every requirement row belongs to at least one. Mark a feature with no circuitry of its own
  (outline and mounting, enclosure fit, cooling) `circuit: false`: it gets a concept but no schematic sheet. Give
  `dependsOn: ["<feature id>", …]` only when its concept truly cannot be chosen before another one's (it starts
  after those have passed); ids must name features of the list and must not form a cycle.

Checks that must pass: `harness.artifacts`, `harness.spec-shape`, `harness.review-package`,
`harness.feedback-resolved`, `harness.progress-note`. `run_checks` runs them for you before you answer.

## Working order

1. Read the brief twice. List what is stated, what is implied, and what is missing.
2. Derive each requirement with a number. Where the brief is loose, choose the value a competent engineer would and
   record it as an assumption.
3. Check the table against itself: no limit may contradict another (a rating below the spec's own transient).
4. Split into features along real functional boundaries.
5. Keep only questions whose answer changes the architecture, the cost class or the mechanics.
6. Write the files with `write_file`; it writes `spec/**` and your stage files.

## Read first

`kb_read` → `review.intake` (the checklist the critics answer), `design.naming`. Use `kb_search` for any
technology the brief names.

{{reviewPackage}}
