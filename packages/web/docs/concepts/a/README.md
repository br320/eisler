# Concept A: the review workspace

Branch `ui-concept-a`. The UI overhaul the owner asked for on 2026-12-01 (`docs/notes/run-observations.md`, last two sections),
built in `packages/web` against the real `usb-pd-source` run (harness v2: intake, five concept features, concept integration and a
gate round that the owner sent back).

## The idea

Reviewing a run means moving between many small things: one round of one feature, one critic's review, one check, one analysis,
the turn in a conversation where the agent changed its mind. The old app spread these over long pages (all checks and reviews of
every stage on one page, all of a conversation on another), so the owner reached a later item by collapsing or scrolling past
everything before it.

The review workspace (`/projects/<slug>/review/…`) makes every one of those things an **address in a tree** and shows exactly one
at a time:

| Pane | What it holds | Scrolls |
|---|---|---|
| **Navigator** (left) | The run as a tree: stage → round → critic reviews and checks; per stage also its conversations, analyses and artifacts; the gate. Only the branch you are in is open. A status icon on every row, a figure on every stage ("5 rounds"). | itself |
| **Item** (middle) | The selected item, with breadcrumbs at the top. Branches (run, stage, round) show their children as summary rows; leaves show the thing itself. | the only scroll for the item: nothing inside it scrolls vertically |
| **Related** (right) | What this item relates to: a review's findings index with the generator's answer to each, the same critic in other rounds and its conversation; a check's result in every round; an analysis' decisions and the gate cards that cite it; a stage's gate cards and logged decisions; a conversation's outline. | itself |

Addresses (all deep-linkable; `j`/`k` walk them):

```
/projects/usb-pd-source/review                                         overview: one row per stage, "Needs a look"
/projects/usb-pd-source/review/stage/concept%3Amechanics-thermal       a stage: rounds, conversations, analyses, artifacts
…/stage/concept%3Amechanics-thermal/round/1                            a round: both critics' verdicts, the checks
…/round/1/review/design-review?finding=F3                              a critic review, scrolled to finding F3
…/round/5/check/sim.analyses                                           a check result
/projects/usb-pd-source/review/conversation/3549?entry=10036           a conversation at an entry
/projects/usb-pd-source/review/analysis/mt-thermal                     an analysis
/projects/usb-pd-source/review/artifact/concept/power-input/proposal.md
/projects/usb-pd-source/review/gate?card=G-STACKUP                     the gate, at one decision
```

Keys: `j`/`k` next/previous row of the tree (it opens the item), `]`/`[` next/previous stage, `u` up one level, `g` the gate,
`o` the overview, `?` the list. The old addresses (`/gate`, `/reviews`, `/analyses/<id>`, `/agents/<n>`) redirect into the
workspace, so links in the report and on the Run screen keep working.

**Phone (below 1024 px):** the navigator is hidden and the tree becomes a drill-down: every branch lists its children as tappable
rows, the breadcrumb's back arrow goes up, and the related panel follows the item in the same scroll. From 1024 to 1359 px the
navigator stays and the related panel moves under the item (one scroll for both).

## The gate as a decision list

The gate is no longer a list of 27 items by kind. `src/gate/consolidate.ts` turns the package into **one card per thing the
owner decides**: every decision, question, BOM and budget item is a card; each assumption and risk is folded into the card it is
most clearly about, scored by naming that item's id (3), each shared decision-log entry (2) and each shared evidence file (1;
an analysis run file counts as its analysis), and folded only at a score of 2 or more. Cards are grouped by what the owner
decides (questions answered by default, changes to the requirements, design choices, parts/cost/build, then anything left on
its own), not by kind.

On the real round-1 package: **27 items → 19 cards**, 8 folded. The STACKUP card now carries the thermal-environment
assumption (`G-A-ENV`) and the thermal-margin risk (`G-RISK-THERMAL`) — exactly the three items the owner had to send back
separately with the same note. The run's 1000-character summary moves to the related pane, folded ("it restates the cards").

The decision API is unchanged: Approve/Change is per card, and changing a card sends `change` with the same note for every item
id it stands for (the harness re-runs each changed item's feature, as before). A stored decision is read back onto the cards
(a card shows "change" if any of its items was changed).

## What it fixes from the owner's list

| Complaint | In this concept |
|---|---|
| Opening an analysis shows two scrollable containers | The analysis viewer is unfolded to its full height inside the item pane (`.ws-flow`): one vertical scroll. Only a very wide table scrolls sideways in its own box. Pan-and-zoom viewers (schematic, board, 3D) get a fixed box instead. |
| Nested scroll areas everywhere | Rule of the workspace: three panes side by side, each with one scroll, nothing scrolling inside the item. `reveal()` replaces `scrollIntoView`, which also scrolled clipped ancestors and shifted the whole app. |
| Checks and reviews are one long page; reaching a later concept feature means collapsing everything above | Each stage, round, check and review is its own item, reached in one click from the tree, by keyboard, or by link. The overview has one summary row per stage (status, rounds, latest round's failing checks and blocking findings, analyses passing). |
| Conversations are one long page | Filter chips (harness messages, answers, tool calls, errors) and per-tool filters; tool calls folded to one line each; the related pane lists every harness message (round starts, compaction summaries, nudges) and every error as jump links; `?entry=` deep links. |
| The gate repeats information | One card per decision, related assumptions and risks folded in, summary moved aside (see above). |
| Hard to get to the information to review | "Needs a look" on the overview; the generator's answer printed under each blocking finding; every related item one click away. |

## Built vs sketched

Built and running against the real data:
- `src/review/model.ts` — the tree, addresses, round/response grouping, verdicts (pure; replaces the helpers of the old
  Reviews/Analyses screens).
- `src/screens/Review.tsx`, `src/review/{Navigator,views,layout,Conversation}.tsx` — the workspace, keyboard, breadcrumbs, every
  item kind listed above.
- `src/gate/{consolidate.ts,GateWorkspace.tsx,parts.tsx}` — the decision-card gate (the old `screens/Gate.tsx` is gone).
- `packages/viewers`: `ReviewView` takes an optional `renderFindingExtra` (where the generator's answer goes) and gives each
  finding an `id` for deep links. No other viewer change.
- Rail: "Checks and reviews" and "Analyses" are replaced by "Review"; the rail shrinks to icons on workspace pages.
- `dev/check-app.mjs --intercept dev/inprocess-app.ts`: screenshots of the real app on a workspace copy with no TCP port (the
  app answers in-process through DevTools request interception).

Sketched, not built:
- Artifacts still have their own screen (with markers and comments); the workspace shows an artifact and links there.
- The Decision log, Metrics, Feedback and Report screens are unchanged.
- Live updates while a conversation is open work as before, but were not exercised here (the screenshot mode stubs the event
  stream).
- Conversation outline covers the loaded pages only (200 entries a page; "Load the whole conversation" fetches the rest).
- Not built: a findings-across-the-run view ("every open blocking finding"), search, j/k inside a review's findings.

## Trade-offs

- **Three panes need width.** At 1440 px the item pane is ~750 px wide. The app rail collapses to icons on workspace pages to
  pay for it; between 1024 and 1359 px the related pane moves under the item.
- **Folding is a heuristic.** It reads ids, decision ids and evidence the agents wrote. A wrong fold is visible (each folded item
  says why it was folded) and harmless to the decision, but a gate whose items cite nothing will not fold at all. The real fix is
  upstream (the harness should state each fact once); this view helps until then and keeps working after.
- **A card's Change applies to all its items.** That is what the owner did by hand in round 1, but it can re-run a feature only a
  folded risk belonged to.
- **Critic conversations are matched to rounds** through the review's `reviewer.conversationId`; a round with no review (checks
  failed) has no critic conversation listed.
- **One more level of clicking for a quick scan of everything.** The overview and round pages are the scan; the old
  everything-on-one-page view is gone.

## Screenshots

Real data: a copy of `~/eisler-data` (`usb-pd-source`, stopped at once), Chromium 1440×900 (desktop) and 390×844 at 3× (phone).

| Desktop | |
|---|---|
| `desktop-overview.png` | overview: stage rows and "Needs a look" |
| `desktop-stage.png` | a concept feature: rounds, conversations, analyses |
| `desktop-round.png` | round 1 of mechanics-thermal: both critics, the checks |
| `desktop-review-focus.png` (+ `-dark`) | design-review critic, scrolled to F3 with the generator's answer under it |
| `desktop-check.png` | a check with its result in every round |
| `desktop-conversation.png`, `desktop-conversation-tools.png` | generator conversation with outline; tool calls filtered out |
| `desktop-analysis.png` | the thermal analysis in one scroll, with the decisions and gate card that rest on it |
| `desktop-gate.png`, `desktop-gate-folded.png` | 19 decision cards; the STACKUP card with its folded assumption and risks |

Phone: `phone-overview.png`, `phone-stage.png`, `phone-round.png`, `phone-review-focus.png`, `phone-conversation.png`,
`phone-analysis.png`, `phone-gate.png`, `phone-gate-folded.png`.

To reproduce (from `packages/web`, after `npm run build:web`):

```sh
EISLER_WORKSPACE=$PWD/.tmp/workspace node dev/check-app.mjs --url http://eisler.test --intercept dev/inprocess-app.ts \
  --steps dev/flows-concept-a.mjs --device desktop --wait 6000 --out .tmp/shots overview=/projects/usb-pd-source/review …
```
