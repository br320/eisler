# Review checklist: intake

Both critics answer every item; the role prompts give the format. Items marked (design review) need the review
package or the decision log: the blind critic answers them `n.a.`. Read `brief.md` before the spec.

- **IN-1 Brief covered.** Every statement and implication of `brief.md` is a requirement row or an assumption;
  nothing the owner asked for is dropped or weakened.
- **IN-2 Quantified.** Every row has a limit with its unit and condition; no open range, and no adjective
  ("small", "efficient", "robust") standing in for a number.
- **IN-3 Verifiable.** Every row has a verification method (analysis, inspection, test, demonstration) and a
  closing stage that can produce that evidence; rows that need the built board close at `first-article`.
- **IN-4 Consistent.** No two rows contradict each other, and derived ratings cover the spec's own extremes (a
  part rating below the spec's own transient fails).
- **IN-5 Environment and abuse.** Ambient range and cooling are stated; every external interface has its voltage
  range with transients, reverse connection, short circuit, hot-plug and ESD — each a requirement or an assumption.
- **IN-6 Assumptions.** Each gap filled is an assumption with basis and risk, at a value a competent engineer would
  choose; one whose failure would change the architecture is a question or a gate risk. (design review: each is
  logged with its id as key.)
- **IN-7 Feasibility.** Power density, thermal, size and cost risks are named, each with a first-order number.
- **IN-8 Features.** Split along functional boundaries; every row carried by a feature; `circuit: false` exactly
  for the features without circuitry; `dependsOn` only where one concept cannot be chosen before another.
- **IN-9 Questions.** At most three; each would change the architecture, cost class or mechanics, and has a
  default and its impact.
