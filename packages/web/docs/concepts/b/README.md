# Concept B: overview and drill-down

A calm, page-based layout. The project opens on an **overview** that fits one desktop screen: one row per
stage or concept feature, and every number in it is a link. A row opens a **stage page** with link tabs
(Summary, Checks, Reviews, Conversation, Artifacts, Analyses) and breadcrumbs back. An **analysis** is a
full page of its own. The **gate** is a short decision page: a summary, one card per decision with its
assumptions and risks folded in, and a drawer for the rest.

One rule holds on every new page: **the content area is the only scroll area.** Long lists start folded,
tables become rows that wrap, code wraps instead of scrolling sideways. Long things go to their own page. The
one exception is the gate's details drawer, an overlay that locks the page behind it while open.

All screenshots use the real `usb-pd-source` run: 8 stages, 23 rounds, 121 check results, 40 reviews with 180
findings, 51 analyses and a 27-item gate package. The data is a private copy served on port 8092. Light theme:
`desktop/` is 1440×900 and `phone/` is 390×844 at scale 3; both show the first screen only. `full-*` holds
full-page captures.

| Screen | Desktop | Phone |
|---|---|---|
| Overview | `desktop/1-overview-light.png` | `phone/1-overview-light.png` |
| Stage, summary tab | `desktop/2-stage-summary-light.png` | `phone/2-stage-summary-light.png` |
| Stage, checks of round 2 | `desktop/3-stage-checks-light.png` | `phone/3-stage-checks-light.png` |
| Stage, reviews of round 4 | `desktop/4-stage-reviews-light.png` | `phone/4-stage-reviews-light.png` |
| Stage, conversation (and one entry open, tool calls only) | `desktop/5-stage-conversation-light.png`, `desktop/convo-open-light.png` | `phone/5-…`, `phone/convo-open-light.png` |
| Analysis reader | `desktop/6-analysis-light.png`, `full-desktop/6-analysis-light.png` | `phone/6-analysis-light.png` |
| Gate | `desktop/7-gate-light.png`, `full-desktop/7-gate-light.png` | `phone/7-gate-light.png`, `full-phone/7-gate-light.png` |
| Gate, details drawer / budgets and BOM drawer | `desktop/gate-details-light.png`, `desktop/gate-bom-light.png` | `phone/gate-details-light.png`, `phone/gate-bom-light.png` |

## What it fixes from the owner's list (run-observations, 2026-12-01)

| Complaint | What the concept does |
|---|---|
| An analysis shows two scroll containers | The analysis reader is a plain page. At a glance: assertions passed, results, runs, last run. Then jump links, then assertions (failing ones first; passing ones folded after 6), results (folded after 12 of 148), charts at full width, inputs with sources, the script and log (fetched when opened, wrapped) and the run history. Nothing scrolls inside it. |
| Nested scroll areas in general | No new page sets `overflow: auto`. Tables are replaced by wrapping rows (`.kv`, `.list-rows`, `.rt`). Tabs, round chips and filter chips wrap instead of scrolling sideways. |
| Checks and reviews are one long page of every stage | Each stage has its own Checks and Reviews tabs, with one round at a time chosen by round chips (rounds with a failure are drawn red). Failing checks start open and passing ones are one folded line each. Findings are one line each (severity, id, title, the generator's answer), blocking ones first. A round is an address (`…/stages/concept%3Amechanics-thermal/reviews?round=4`), so the owner can link to it or come back to it. |
| Conversations are one long page | The Conversation tab lists the stage's conversations: generator, plus each critic labelled with its round. A filter shows everything, answers, tool calls, harness messages or errors, with counts. Harness messages that start a round give jump links. Each entry is one line that opens in place. |
| Hard to get to what to review | The overview is the project home. Each row shows status, a progress sparkline (failing checks plus blocking findings per round), rounds, failing checks, blocking findings, analyses (with how many to look at), and cost. Each number opens the matching tab. The totals link to the first stage that has the problem. |
| The gate repeats itself (27 items) | One card per decision, question, BOM or budget item: 15 cards here. An assumption or risk is folded into the card it shares the most decision-log entries (`decisionIds`) with. That folds 8 items here; 4 share no entry and are listed once at the end. The summary shows its first sentence; the rest is folded. A numbered index of the decisions (with "N to change" marks) jumps to each card. Basis, consequence of change, alternatives and evidence move to a per-card details drawer. Budgets and the BOM move to a second drawer. Each item still has its own Approve / Change, so what is sent is unchanged. |

## Built and sketched

Built in `packages/web` against the existing API. There are no server or contract changes.

- `src/screens/Overview.tsx`: the project home at `/projects/:slug`. The former Run screen is now
  **Live activity** at `/projects/:slug/live`, unchanged. The overview links to it from the run's status line and from an
  escalation card.
- `src/screens/Stage.tsx`: `/projects/:slug/stages/:key[/:tab][?round=N|?c=<conversation>&kind=…]`.
- `src/screens/ConversationReader.tsx`: the condensed conversation, used by the Conversation tab.
- `src/screens/AnalysisReader.tsx`: `/projects/:slug/analyses/:id[?run=<runId>]`. `/analyses` is now a list grouped by stage.
- `src/screens/Gate.tsx`: rewritten body. `buildDecision`, `choicesOf`, the notes rule and the 409 handling are unchanged.
  A sticky decision bar holds the two buttons; the note and name are folded into it.
- `src/gatefold.ts` (how items fold into cards), `src/rounds.ts` (per-stage figures from checks, reviews,
  metrics and analyses), `src/concept.tsx` (breadcrumbs, link tabs, round picker, stat links, folds, the
  shared record loader), `src/analysisList.tsx`, `src/concept.css`.
- `dev/check-app.mjs` gained `--full` (full-page capture). `dev/flows-concept-b.mjs` holds the steps behind
  the drawer and open-entry screenshots.
- Tests: the run tests now open `/live`. New tests cover the overview's row links leading to a stage tab, and
  gate folding.

Sketched only, or left as it was:

- The rail still lists the old Checks and reviews, Decision log, Artifacts and Capability screens. In this
  concept they would become per-stage tabs or links from the overview. They were not removed.
- The analysis run comparison of the old viewer is not on the reader. History rows switch the shown run
  (`?run=`), but nothing compares two runs.
- "Review despite failing checks" and the stage's comment button are still only on Live activity. They
  belong on the stage page.
- The gate's decision bar only appears while the run waits at the gate. The real run's round was already
  decided, so the screenshots show the decided state. The interactive state is covered by the existing
  gate tests on mock data.
- The topbar and the menu bar of the app shell are unchanged. On a phone they take about 230 px of the
  first screen.

## Trade-offs and limits

- **The overview fits one desktop screen, but not a phone.** At 390×844, 5 of 8 rows show. To save space, a
  phone row leaves out its zero figures (no failing checks, no blocking findings).
- **Folding by `decisionIds` is a heuristic** on an agent field outside the contract. With no shared entry an
  item stays loose, and nothing is ever hidden. It removes repetition from the layout, not from the package.
  The real fix (one item per decision, about 10–12 items) still belongs in the harness brief and in
  `harness.gate-package`.
- **Critic rounds in the conversation list are inferred** from the order of conversations. Critics start
  once per review round, so the order matches unless a stage was retried or reopened. The run state has no
  round per conversation; a contract field would make this exact.
- **The stage page's "now" figures come from the run state's latest round.** A stage reopened after the
  gate shows round 4 "pending" with 0 checks until its next round runs. Earlier rounds stay on the round chips.
- **The records loader fetches every round's checks once** (`/checks?iteration=all`, about 120 results here)
  and caches them per project and event-stream version, so moving between tabs refetches nothing. A much
  longer run would want a per-stage endpoint.
- **The drawer is the one place with its own scroll.** It is an overlay with the page locked behind it.
  Inline expansion would have made the gate long again.
