# Concept C — "What needs you" + search

Organise the app around the owner's review work instead of around the harness's records: a project opens on a
**review queue**, every item in it links to the exact place it is about, **Ctrl-K** jumps to anything by name or
id, conversations read like a **document**, and the **gate states each decision once**. One scroll area per page.

Screenshots are against a private copy of the real `usb-pd-source` run (stopped, faux config, port 8093), headless
Chromium 158 through `dev/check-app.mjs --steps dev/flows-concept-c.mjs`, desktop 1440 × 900 (`*-light.png`) and
phone 390 × 844 (`*-phone-light.png`).

| Screen | Desktop | Phone |
|---|---|---|
| Review queue (project home) | `home-light.png` | `home-phone-light.png` |
| Command palette, query "thermal" / "D-0193" | `palette-light.png` | `palette-phone-light.png` |
| Gate, 27 items as 19 cards, with contents | `gate-light.png` | `gate-phone-light.png` |
| One gate card: G-STACKUP with 2 assumptions and 2 risks folded in | `gate-card-light.png` | `gate-card-phone-light.png` |
| Checks and reviews: stage index + one stage, one round | `reviews-light.png` | `reviews-phone-light.png` |
| A deep link to one finding (`?stage=…&round=2#f-design-review-F1`) | `finding-light.png` | |
| Conversation reader | `reader-light.png` | `reader-phone-light.png` |
| Reader, `?show=checks&round=3` | `reader-checks-light.png` | |
| Analysis as a document (no nested scroll) | `analysis-light.png` | `analysis-phone-light.png` |

## What it fixes from the owner's list (run-observations.md, 2026-12-01)

| Complaint | Change |
|---|---|
| Opening an analysis shows two scrollable containers | `/analyses` is the list; `/analyses/:id` is the analysis alone, full height (`ArtifactPane flow`), with "All analyses", a picker and Previous / Next. No box inside the page scrolls. |
| Nested scroll areas everywhere | Indexes (gate contents, stage index, queue side column, reader round bar) are `position: sticky` inside the page's one scroll area, not scroll boxes. Every screenshot route was checked by a probe that fails when any element under `.content` scrolls by itself (only the palette dialog's result list does — it is a dialog over the page). |
| The gate repeats information (27 items) | `gateCards()` folds each assumption and risk into the decision / question / BOM / budget item it shares decision-log entries (`decisionIds`) or evidence with. On this run: **27 items → 19 cards**; the thermal margin (G-STACKUP, G-A-ENV, G-RISK-THERMAL, G-RISK-EMC, G-COST-BOARD) is one card. The folded items are one line each, open on demand, and say what they share ("rests on the same D-0193"). The summary shows its first sentence; the rest is behind "The whole summary". A card's Change applies one note to all its items, so the owner no longer types "rework thermal" three times (as in round 1's decision). |
| Conversations are one long page | Reader: one section per round (the stage brief, then each "not accepted yet — round N"); a sticky bar with round chips (dot = errors) and filters **Everything / Answers / Tool calls / Check results / Errors** with counts; each tool call is one line (`read_file concept/bom.json · 9,185 chars`, ✗ when it failed) that opens to its arguments and result. The whole conversation is loaded (500-entry pages) so rounds and filters cover all of it. `?round=N`, `?show=…`, `#e-<entry>` are linkable; sibling conversations of the stage are chips. |
| Checks and reviews: one page of every stage | A stage index (status, failing checks, open blocking findings, stalled, rounds) beside **one stage and one round**; round chips; `?stage=&round=` in the address; with no stage it opens the first stage that needs attention. Every failing check (`#c-<checkId>`) and finding (`#f-<critic>-<id>`) has an anchor. Phone: the index is a picker. |
| Hard to get to what needs review | Project home "What needs you": **Decide** (gate cards, escalations), **Blocking the run now** (failing checks and open blocking findings per stage, with whether the generator answered), **Not making progress** (stall class, the harness's stall action, link to the generator's latest round), **Only a person can check these** (unsettled library items), **Analyses that fail or could not run**, **Since you last looked** (stage starts/ends, critic verdicts, decision-log entries, analysis runs, feedback resolutions — per browser, "Mark all as seen"). Ctrl-K / "/" palette over screens, stages, rounds, conversations, gate items (folded ones point at their card), D-ids, latest checks, blocking findings, analyses, artifacts and library parts. |

## Built vs sketched

Built and working against the real data: everything in the table above. Routes changed: `/projects/:slug` is now
the review queue, the run timeline moved to `/projects/:slug/run` (rail: "What needs you", "Gate", "Run timeline", …).
`routes.reviews(slug, stage?, round?)`, `routes.decisions(slug, id?)` (`?id=` shows that entry and any that
supersede it), `routes.gate(slug, card?)`, `routes.transcript(slug, id, { round, entry })`.

New code: `src/attention.ts` (stage summaries, open findings, stalls, last-seen), `src/gateCards.ts`,
`src/palette.tsx`, `src/transcriptModel.ts`, `src/screens/Home.tsx`; `router.tsx` gained hash support,
`useScrollToHash`, `useSearchParam` and `scrollToElement` (scrolls only `.content`; `scrollIntoView` also scrolled
the frame when the target was near the page end). Viewers: `ReviewView` takes `findingIdPrefix` (element ids on
findings). No server or contract change.

Sketched / not done:
- The other screens (Run timeline, Artifacts, Metrics, Feedback, Library) were not restyled; the Run screen's activity
  feed still has its own scroll box (a virtual list), and the Artifacts screen keeps fixed-height viewers for boards
  and schematics (a canvas needs a height). Text-like artifacts could use `flow` like analyses.
- "Since you last looked" is per browser (localStorage), not per owner; a server-side "seen" mark would need an API.
- The palette indexes the *latest* check results and blocking findings only, and loads its index when opened
  (still "loading the index" about 3 s after opening on this run; screens, stages, rounds and conversations are searchable at once, the rest once everything has loaded).
- Gate grouping is by feature, as before; grouping by *what the owner decides* (requirement changes, cost, thermal …)
  needs the harness to say so. The folding is a client heuristic; the real fix is the harness writing one item per
  decision (run-observations "Possible change").
- The reader parses `[tool call name {json}]` lines out of assistant text and pairs results by order and tool name;
  `TranscriptItem` has no call id. A dark-theme pass was not looked at.

## Trade-offs

- Folding by shared `decisionIds` (2 points) and shared evidence (1 point), ties to the earlier item, never folding a
  decision into a decision: predictable and explainable ("rests on the same D-0109"), but it can put a risk under a
  less obvious decision on a tie (G-RISK-STOCK lands under the budget card, not the BOM). The posted decision stays
  per item, so the harness sees exactly what it did before.
- Loading whole conversations makes filters and counts exact but costs one request per 500 entries (load time on long
  conversations was not measured). Steps use `content-visibility: auto`.
- Making the queue the project's front door moves the Run screen one click away; the live "Working now" list and the
  rail keep it close.

## Reproduce

```sh
W=$PWD/packages/web/.tmp/workspace   # a copy of ~/eisler-data/{library,projects/usb-pd-source}
echo '{"models":"faux","server":{"bind":["127.0.0.1"],"port":8093}}' > $W/eisler.config.json
EISLER_WORKSPACE=$W node packages/app/dist/main.js serve &
curl -XPOST http://127.0.0.1:8093/api/projects/usb-pd-source/stop      # at once: see the warning below
cd packages/web && node dev/check-app.mjs --url http://127.0.0.1:8093 --device desktop --out docs/concepts/c \
  --steps dev/flows-concept-c.mjs home=/projects/usb-pd-source@6000 …
```

**Warning:** `"models": "faux"` does not keep a copied run off real models. When the owner is signed in to a
subscription (`~/.config/eisler`), the app uses it as the default for every role ("subscription-default") and resumes
the copied run with it. Here the run was stopped about a second after start; no new transcript entry was
committed (latest entries predate the server start), but an in-flight request may have been sent.
