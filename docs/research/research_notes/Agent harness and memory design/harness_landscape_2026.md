# Agent harness landscape and harness-level evidence, 2026 (second pass, current to 2026-12-06)

Conventions. **[primary]** = the vendor's or author's own page, changelog, docs, model card or paper.
**[secondary]** = third-party write-up. "Local package copy" means the package's own README/CHANGELOG/docs read from
the npm install on this machine in this session (pi-coding-agent 1.8.0 under
`~/.local/node-v26.13.1-linux-x64/lib/node_modules/@earendil-works/pi-coding-agent/`; pi-durable 1.7.0 under
`node_modules/@earendil-works/pi-durable/` of the eisler repo). Claims seen only in search-result snippets (no page
fetched) are not used as findings; they are listed under Gaps as "unverified". This pass does not repeat material in
the sibling notes: `general_harness_design.md` (Anthropic 2024–25 posts, Manus, Cognition, Codex agent-loop post, Amp's
May 2026 rebuild, Cursor dynamic context discovery, OpenHands StuckDetector, LangChain, Bulut 2611.41619, Vats & Golev
2607.22585, Temporal/OpenAI Agents SDK), `qwen_code_and_qwen_models.md` (Qwen Code internals, its 2026-11-25 loop-guard
removal, the Qwen3.6-27B pi 42.7% community run, arXiv 2608.26218), `model_roster_verified.md` (Inkling 2 Mini and Muse
Glimmer cards) and `small_model_harness_techniques.md`.

## Q1. What changed in 2026 in the main harnesses (Claude Code, Codex CLI, Gemini CLI, Aider, Cline/Roo Code, OpenCode, Goose, Factory Droid, Devin, Amp, Cursor)?

### Takeaway
Through 2026 the commercial harnesses converged further: background/parallel subagents, skills replacing custom
commands and playbooks, plan modes that hard-block edits, classifier- or reviewer-based auto-approval replacing
per-action prompts, long-running "goal"/"loop"/"bot" modes, and compaction that is hook-steerable and guarded against
thrashing. The field also thinned: Roo Code was archived (May 15, 2026), Aider shipped one release in 2026, Gemini CLI
was replaced by Antigravity CLI for unpaid and Google One users (June 18, 2026), and Cursor's changelog now reads
"Cursor is now Grok Build".

### Cited Findings
**Claude Code** (changelog has no dates; newest version 2.1.337)
- 2.1.334: "Changed auto-compact's per-model auto setting to near 400K on most current 1M models". 2.1.335: "Improved
  the "Autocompact is thrashing" error to name instruction files such as CLAUDE.md". 2.1.336: "Added a line that says
  when automatic compaction gives up" **[primary]** — [Claude Code CHANGELOG](https://raw.githubusercontent.com/anthropics/claude-code/main/CHANGELOG.md)
- Same changelog: background subagents that "wait on a Monitor watch", "worktree-isolated agents", "in-process
  teammate" permission prompts, a new `Interrupt` hook event (2.1.335), managed `PostToolUse` hooks that can rewrite
  tool calls (2.1.334), MCP tools listed as "deferred" under tool search (2.1.335), an LSP tool (2.1.334), and
  "Changed auto mode to review more Bash and PowerShell commands" (2.1.336) **[primary]** — [Claude Code CHANGELOG](https://raw.githubusercontent.com/anthropics/claude-code/main/CHANGELOG.md)
- Permission modes are `default` (alias `manual`), `acceptEdits`, `plan`, `auto` ("Everything, with background safety
  checks"), `dontAsk` (anything that would prompt is denied) and `bypassPermissions`. Interactive terminal and VS Code
  sessions start in "`auto` with Claude Code v2.1.283 or later"; `claude -p` and Agent SDK runs with no mode set
  start in Manual (v2.1.302+) **[primary]** — [Claude Code docs, permission modes](https://code.claude.com/docs/en/permission-modes)
- Plan mode: "Claude reads files, runs shell commands to explore, and writes a plan, but does not edit your source."
  With auto mode available and `useAutoModeDuringPlan` on (default), "the classifier reviews shell commands other
  than critical-path removals instead of prompting you" **[primary]** — [permission modes](https://code.claude.com/docs/en/permission-modes)
- Auto-mode fallback: "if the classifier blocks an action 3 times in a row or 20 times total, auto mode pauses and
  Claude Code resumes prompting"; thresholds "are not configurable"; server-side review "can stop the turn after ten
  responses in a row with no verdict" **[primary]** — [permission modes](https://code.claude.com/docs/en/permission-modes)
- Anthropic's auto-mode post (Mar 25, 2026): users "accept 93% of them anyway" (manual prompts); two layers, a
  server-side prompt-injection probe on tool outputs and a "transcript classifier (running on Sonnet 4.6)"; the
  classifier is "reasoning-blind by design" (Claude's own messages and tool outputs are stripped); a fast filter told
  to "err on the side of blocking", then chain-of-thought review of flagged actions; "more than twenty block rules".
  Measured: false-positive rate on 10,000 real actions 8.5% (stage 1) → 0.4% (full pipeline); false-negative rate on
  52 real overeager actions 6.6% → 17% ("the honest number"); synthetic exfiltration (n=1,000) 1.8% → 5.7%. Denials
  return to the agent as tool results ("deny-and-continue") **[primary]** — [Anthropic, Claude Code auto mode](https://www.anthropic.com/engineering/claude-code-auto-mode)
- Conflict on headless behaviour: the March post says that in `claude -p` "the process terminates instead"; the
  current docs say that in `-p` runs without `--permission-prompt-tool` "the action doesn't run and Claude keeps
  working"; changelog 2.1.337 says `-p`/SDK runs end with `is_error: true` and exit 1 "when auto mode could not check
  an action" — [post](https://www.anthropic.com/engineering/claude-code-auto-mode); [docs](https://code.claude.com/docs/en/permission-modes); [CHANGELOG](https://raw.githubusercontent.com/anthropics/claude-code/main/CHANGELOG.md)

**OpenAI Codex CLI** (newest 0.174.0, 2026-12-04)
- 0.174.0 entries: "Allow per-subagent service tiers in `spawn_agent`" (#63376); opt-in async user messaging for
  spawned subagents (#63069); "Preserve structured output format during remote compaction" (#63320); Guardian v3
  "prewarms its root reviewer for automatic approvals" (#63514) and assesses recorded tool calls (#64157); `codex exec`
  honours saved approvals; MCP session-start hooks; `SessionEnd` hooks skipped for child threads; signature-verified
  plugin archives; tool search indexing deferred until first search; code mode opt-in deferred image generation;
  "Preserve the saved Daybreak choice across live goal continuations"; "Allow model catalogs to set initial
  collaboration guidance" **[primary]** — [Codex changelog](https://learn.chatgpt.com/docs/changelog)
- Goals: `/goal` lets Codex "keep working across turns toward a verifiable stopping condition", for "multiple hours
  without needing your input"; `/goal pause|resume|clear`; enable with `features.goals`. Guidance: one objective and
  one stopping condition, name the commands/artifacts that prove progress, "work in checkpoints and keep a short
  progress log", report what was verified and whether blocked; avoid goals for "a loose list of unrelated work"
  **[primary]** — [Codex, Follow goals](https://learn.chatgpt.com/docs/use-cases/follow-goals/)

**Gemini CLI**
- "Gemini CLI was replaced by Antigravity CLI on June 18th, 2026" for "Unpaid tier and Google One users"; "Gemini CLI
  has not been optimized for Gemini 4 Neon. To use Gemini 4 Neon, please use Antigravity." **[primary]** — [Gemini CLI release notes](https://geminicli.com/docs/changelogs/)
- Releases continue (v0.72.0 "Latest" on 02 Dec; v0.73.0 nightlies to 06 Dec) **[primary]** — [GitHub releases](https://github.com/google-gemini/gemini-cli/releases)
- 2026 features with versions/dates: plan mode introduced v0.29.0 (2026-02-17), "Plan Mode is now enabled by default"
  v0.34.0 (2026-03-17), autonomous plan execution in non-interactive mode v0.63.0 (2026-10-06); subagents with "JIT
  context injection and resilient tool rejection with contextual feedback" v0.36.0 (2026-04-01), built-in research
  subagents v0.33.0, `SubagentStop` hook v0.68.0 (2026-11-10); experimental Agent Skills v0.23.0 (2026-01-07),
  `skill-creator` v0.26.0, a `/memory` inbox for skills extracted during sessions v0.39.0; "prompt-driven, four-tier
  memory management system" v0.40.0 (2026-04-28), Auto Memory inbox with a "canonical-patch contract" v0.42.0;
  context compression service v0.38.0, decoupled `ContextManager` v0.39.0, adaptive token calculator v0.43.0,
  "append-only delta patching and bounded history windowing" v0.64.0 (2026-10-13); auto modes merged "into a single,
  unified mode" v0.44.0 (2026-05-27); Gemini models "steered to prefer the `edit` tool for surgical modifications"
  v0.43.0; `SandboxManager` for process-spawning tools v0.35.0; "mitigated infinite ReAct/prompt injection loops"
  v0.53.0 (2026-07-28) **[primary]** — [Gemini CLI release notes](https://geminicli.com/docs/changelogs/)

**Aider**
- Releases: 0.86.2 Feb 12, 2026; 0.86.1 Aug 13, 2025; 0.86.0 Aug 9, 2025 **[primary]** — [PyPI aider-chat](https://pypi.org/project/aider-chat/#history)
- The history shows no agent mode or tool calling; recent items are repo-map language tags, "Enforced diff edit format
  for GPT-5 models" (0.85.5) and "Optimized chat history summarization performance" (0.85.0) **[primary]** — [Aider HISTORY](https://aider.chat/HISTORY.html)

**Cline and Roo Code**
- Cline (newest 4.1.28, undated): 4.0.0 migrated the VS Code extension "to the shared Cline SDK" and made command
  auto-approval "disabled by default"; 4.1.4 "Remove model-initiated plan-to-act switching" and "Hard-block
  file-editing shell commands in plan mode instead of relying on prompting alone"; 4.1.8 removed the YOLO toggle ("the
  auto-approve menu the single source of truth for unattended runs"); 4.1.20 subagents spawned in one step run their
  tool calls concurrently; 4.1.19 "Long tasks now compact when they actually need to"; 4.1.20 "Compaction no longer
  silently falls back to truncation"; 4.1.21 local-model replies that hit the output limit "compact the conversation
  and retry once instead of ending the task"; 4.1.26 "Auto-compaction no longer runs for models with an unknown
  context limit" and "Model requests retry at most 3 times instead of 5"; 4.1.24 discovers skills in `.claude/skills`;
  4.1.25 hosted cloud sessions **[primary]** — [Cline CHANGELOG](https://raw.githubusercontent.com/cline/cline/main/CHANGELOG.md)
- Roo Code: "This repository was archived by the owner on May 15, 2026. It is now read-only." **[primary]** — [Roo Code repo](https://github.com/RooCodeInc/Roo-Code/blob/main/CHANGELOG.md)

**OpenCode** (Anomaly; repo `anomalyco/opencode`)
- v2.3.0 (Nov 13, 2026): "Subagents now return immediately, continue in the background, and report back whenever they
  become idle." v2.3.1 (Nov 18): compaction "summary is now written in the background"; shell commands that hit their
  timeout keep running in the background. v2.4.0 (Nov 23): built-in browser, Automations. v2.4.4 (Dec 3): plugins can
  answer model HTTP requests via `session.http.request`. v2.4.5 (Dec 4): MCP tools survive server drops
  **[primary]** — [OpenCode changelog](https://opencode.ai/changelog)
- Permissions (V2): base policy allows all actions but asks before reading `*.env`; "When no rule matches, OpenCode
  uses `ask`"; the `plan` agent denies edits except under `~/.opencode/plan`; "`doom_loop` and `lsp` are not current V2
  Core permission actions" **[primary]** — [OpenCode permissions](https://opencode.ai/docs/permissions)

**Goose** (org name now "aaif-goose"; dates shown without year, footer © 2026)
- v1.59.0 (10 Nov): "Minimal deferred MCP tools", "Resume completed delegates with a follow-up (subagent)", stop,
  approval and tool hook operations in the goose-agent kit. v1.60.0 (17 Nov): "SkillOperation and drop the Skills
  extension", "Remove chat mode", "Reusable turn limits in GDK", "Report auto-compaction pending at the capped
  threshold", "Bound empty response retries". v1.60.1: "Compaction: drop the `<analysis>` scratchpad that Claude
  models refuse". v1.61.0 (25 Nov): "Make tool approval optional for execution", "Report an error when edit is a
  no-op", "Recover from thinking-only provider turns instead of ending silently" **[primary]** — [goose releases](https://github.com/block/goose/releases)

**Factory Droid** (newest CLI/Desktop v1.28.0, Dec 4, 2026)
- v1.27.0 (Dec 3): "A PreCompact hook's output now guides what Droid keeps when it compacts a conversation"; "A loop
  can now repeat each time Droid stops on its own, up to a set limit". v1.10.0: "A session that reaches a model's
  context limit now compacts instead of failing". v1.11.0: hook context "now survives compaction". v1.7.0: "Compacting
  a long session now keeps the spec you approved". v0.242.0: "An approved spec can now continue in a new chat that
  starts with the spec's context". v1.3.0: tasks "inherit the run's permission skipping instead of stalling for
  approval". v0.238.0: Droid "can now wait on a running Script for about an hour" **[primary]** — [Factory changelog](https://docs.factory.com/changelog)

**Devin** (release notes Oct 14 – Dec 4, 2026)
- Nov 19: Devin Bots, "always-on Devins with their own identity, memory and permissions", which run "Devin sessions in
  parallel, each on its own cloud machine" and keep each "going until the pull request is ready to merge". Oct 23:
  "Playbooks are becoming Skills". Oct 19: nightly "memory dreaming" can be turned off. Nov 11: Devin can set itself
  reminders to wake up later. Nov 13: Ask mode gained a Plan option **[primary]** — [Devin release notes](https://docs.devin.ai/release-notes/overview)

**Amp** (2026 news; cross-ref `general_harness_design.md` for the May 6 rebuild: compaction back at 90%, prompts removed)
- Jan 8: "Load MCP tools into your context window only when you use them." Jan 12: TODO list removed. Jan 13: Fork
  removed. Jan 29: "Custom commands are gone. Use skills instead." Jul 17: "Agents can spawn other agents, message them,
  and exchange files across Amp threads." Jul 21: agents set their own schedules and wake themselves. Jul 9: "The Dial"
  modes; Nov 12: Dial removed for a model selector. Sep 25 "Less Noise": step-by-step watching gives agents "too short a
  leash". Dec 2: Threads HTTP API **[primary]** — [Amp news](https://ampcode.com/news)

**Cursor / Grok Build**
- The changelog banner reads "Cursor is now Grok Build". Oct 20, 2026: "The Agent SDK is generally available today";
  in it "`skills/` holds procedures the model loads on demand" and each file in `tools/` defines one typed action;
  agents wake on GitHub, Slack, webhook and cron events **[primary]** — [Cursor changelog](https://cursor.com/changelog)
- The Harness Leaderboard benchmarks "Grok Build 1.0.77" as a harness **[secondary]** — [dev.to v0.1.9 write-up](https://dev.to/supachai/same-model-11-harnesses-what-the-harness-leaderboard-v019-tells-engineers-3lpb)

**Cross-harness compaction parameters seen this session** (see Q2–Q4 for sources): Claude Code near 400K on 1M
models; pi `reserveTokens` 16,384 and `keepRecentTokens` 20k; Hermes preflight >50% and gateway >85% with last 20
messages protected; Terminus-2 when fewer than 8,000 tokens remain; OpenClaw memory flush 4,000 tokens before
compaction; Amp 90% and Qwen Code 85% (sibling notes).

### Inferences
- Shared 2026 direction: fewer interruptions (auto-approval by classifier or reviewer, deny-and-continue), longer
  autonomy (goals, loops, bots, self-scheduling), and context isolation by background subagents. Plan modes moved from
  prompt-only to enforced (Cline hard-blocks edits; Claude Code and OpenCode block edits until plan approval).
- Compaction is now treated as a failure-prone subsystem with guards: thrash detection and "gives up" reporting (Claude
  Code), no silent truncation fallback (Cline), no compaction when the window is unknown (Cline), hook-steered retention
  (Factory PreCompact), and keeping the approved spec through compaction (Factory). Eisler's 2026-12-01 thrash (15
  compactions in 421 calls at a 250k target) is the failure these guards target; Claude Code's choice of ~400K on 1M
  models sits close to Eisler's current 600k target.
- Skills (on-demand procedure files) became the common extension unit (Amp, Devin, Gemini CLI, Goose, Cline, Cursor
  SDK, Hermes). A domain harness can ship KiCad procedures as skills rather than as system-prompt text.

### Gaps
- Claude Code's changelog has no dates, so which entries fall in 2026 cannot be fixed from it; only 2.1.334–2.1.337
  were read (the file is ~1.5M characters).
- Codex's changelog was read only for December 2026; memories, plan/collaboration modes and the Guardian design were
  not documented on fetched pages. Unverified (search snippets only): `/goal` arrived in 0.128.0; goals are stored one
  per thread in SQLite with statuses active/paused/budget-limited/complete; a turn with no tool calls suppresses the
  next auto-continuation.
- Unverified (snippets only): SpaceX bought Anysphere (Cursor) in August 2026; Roo Code's shutdown was announced
  April 21, 2026 to focus on Roomote; Gemini CLI v0.33.0 cut loop-detection false positives.
- No primary description of Antigravity CLI's internals, Kimi Code, DeepSeek Harness or Grok Build's harness design
  was fetched.

## Q2. pi (pi-coding-agent) in v0.8x–1.x, and evidence on why minimal harnesses help smaller models

### Takeaway
pi kept its minimal default (four tools: read, bash, edit, write; no subagents, no plan mode) but added append-only
context edits, i.e. masking (v0.87.0, 2026-09-21), and opt-in codemode, tool search and MCP as built-in extensions
(v0.99.0, 2026-09-29); its 1.8.0 docs describe a structured compaction summary. v0.83.0 (2026-07-29), the version Thinking Machines used, was a routine release on the
older core. No published study isolates *why* minimal harnesses help small models; the evidence is indirect: on the
open-model Harness Leaderboard pi and mini-swe-agent sit within about 3 points of the best harness at lower cost,
harness swaps add little beyond run-to-run noise, and a pi-specific RL adapter for a 26B model buys efficiency under a
time budget rather than new capability.

### Cited Findings
**pi design and timeline (local package copy, pi-coding-agent 1.8.0)**
- README: "Pi is a minimal, extensible agent harness"; "Pi ships with powerful defaults but skips features like
  sub-agents and plan mode. Ask Pi to build what you want, or install a package that does it your way." It points to
  OpenClaw "for a real-world integration" **[primary, local package copy]** — [npm @earendil-works/pi-coding-agent](https://www.npmjs.com/package/@earendil-works/pi-coding-agent)
- Default tools: `defaultTools` = `read`, `bash`, `edit`, `write`; built-ins also include `powershell`, `grep`,
  `find`, `ls`; `codemode` and `tool_search` can be enabled (`pi -t +codemode`) **[primary, local package copy, docs/settings.md]** — [npm](https://www.npmjs.com/package/@earendil-works/pi-coding-agent)
- v0.83.0 (2026-07-29) contents: credential export for external clients, headless OpenRouter login, Claude Opus 5 on
  GitHub Copilot, TypeBox 1.3.7, a fix for llama.cpp streams reporting zero token usage, a fix to send Qwen thinking
  controls. No change to the tool set or loop **[primary, local package copy, CHANGELOG]** — [npm](https://www.npmjs.com/package/@earendil-works/pi-coding-agent)
- v0.87.0 (2026-09-21): "Added append-only model-context edits. For example, `sessionManager.appendContextEdit(entryId,
  null)` omits one message from future provider context without changing raw history, usage, or UI history";
  retain-none compaction; actionable `turn_end` and `agent_before_settle` boundaries; `shouldStopAfterTurn` replaced by
  `finishTurn` **[primary, local package copy, CHANGELOG]** — [npm](https://www.npmjs.com/package/@earendil-works/pi-coding-agent)
- v0.99.0 (2026-09-29): "Added codemode, tool search, and MCP support as built-in extensions." Tool exposure modes
  `direct`, `model-only`, `codemode`, `deferred`, `hidden`; experimental virtual models that "pick a physical model and
  thinking level for each request"; "a classifier model for every llama.cpp chat model, answered from next-token label
  probabilities" **[primary, local package copy, CHANGELOG]** — [npm](https://www.npmjs.com/package/@earendil-works/pi-coding-agent)
- v1.0.0 (2026-10-01): "Leaner codemode — About 40% fewer prompt tokens, and errors that tell the model how to
  recover." Latest is 1.8.0 (2026-12-03), adding the stateless MCP revision 2026-07-28 and `pi.appendUsage()` for
  subagent usage recorded by extensions **[primary, local package copy, CHANGELOG]** — [npm](https://www.npmjs.com/package/@earendil-works/pi-coding-agent)
- Compaction: triggers when `contextTokens > contextWindow - reserveTokens` (default 16,384); keeps the most recent
  `keepRecentTokens` (default 20k); one compact-and-retry on provider overflow or an early `length` stop; iterative
  summaries pass the previous summary; summary sections Goal, Constraints & Preferences, Progress (Done / In Progress /
  Blocked), Key Decisions, Next Steps, Critical Context, plus `<read-files>` and `<modified-files>`; thinking blocks
  omitted; tool results truncated to 2,000 characters in the summarisation input; raw entries stay in the session
  tree **[primary, local package copy, docs/compaction.md]** — [npm](https://www.npmjs.com/package/@earendil-works/pi-coding-agent)
- Codemode: the model writes JavaScript run in a QuickJS sandbox with "no Node APIs, file system, network, or timers";
  "Only the script's output reaches the model"; output capped at 10,000 tokens by default with the full text spilled
  to a temp file; inline tool declarations share a 3,000-token budget, the rest found by BM25 `searchTools()`;
  `store()`/`load()` keep small JSON values per session branch **[primary, local package copy, docs/codemode.md]** — [npm](https://www.npmjs.com/package/@earendil-works/pi-coding-agent)
- Sessions are JSONL trees; steering messages enter after the current assistant turn, follow-ups after pending work
  **[primary, local package copy, docs/how-pi-works.md]** — [npm](https://www.npmjs.com/package/@earendil-works/pi-coding-agent)
- Armin Ronacher (early 2026, before MCP was added): pi "has the shortest system prompt of any agent that I'm aware
  of and it only has four tools"; no MCP by design; "You ask the agent to extend itself"; OpenClaw is built on pi
  **[secondary]** — [Ronacher, Pi](https://lucumr.pocoo.org/2026/1/31/pi.md)

**Evidence on minimal harnesses and small/open models**
- Thinking Machines' Inkling 2 Mini card (Nov 20, 2026; 26.4B total, 5.4B active with looping): "Terminal Bench v2.1,
  pi v0.83.0: 71.6%"; other agentic rows use mini-swe-agent v2.4.6. The card does not say why pi was chosen. Stated
  limits: "less reliable than larger models at following detailed instructions and project conventions"; "sometimes
  became stuck in long reasoning loops", recommending "setting limits on output tokens and agent turns"; may take
  destructive actions without confirmation **[primary]** — [TML Inkling 2 Mini model card](https://www.thinkingmachines.ai/model-card/inkling-2-mini/)
- Hugging Face's launch post shows Inkling 2 Mini demos built "in the Pi coding harness" (24 rounds of screenshot
  checks; a sketch-to-app attempt that passed 13 Playwright checks) **[primary]** — [HF blog, Welcome Inkling 2 Mini](https://raw.githubusercontent.com/huggingface/blog/main/inkling2mini.md)
- Harness-matched adapter: `harness-hub/Inkling-2-Mini-pi-adapted` is a LoRA (r=32, alpha=64, attention projections)
  trained with AsyncGRPO in TRL on 531 coding and 900 cybersecurity Harbor tasks, "to work as the model behind the pi
  coding agent" at effort `high`; reward = verifier pass plus a tool-efficiency bonus and a length penalty. Evaluated in
  pi 1.7.0, 131k context, 32k output per turn, 100 steps. Terminal-Bench 2.1, 1 h: avg@3 44.2% → 56.9% (+12.7 ± 6.4),
  pass@3 56.2% → 70.8%; 4 h: avg@3 58.1% → 61.0% (+3.0 ± 4.7, not significant); 256k/4 h: 57.3% → 56.2%. Per solved
  task: tool calls 26 → 21, output tokens 15.8k → 9.8k, time 17 → 10 min; SWE-bench Pro hard: tool calls 72 → 48. The
  card: it "does not make the model more capable when time is unlimited"; "Only the 1 h Terminal-Bench 2.1 gains are
  significant"; a collection holds Inkling-2-Mini adapters for Hermes and Codex too **[primary]** — [HF model card](https://huggingface.co/harness-hub/Inkling-2-Mini-pi-adapted)
- Harness Leaderboard v0.1.9 (open models only): Pi 49.4% macro and mini-swe-agent 49.9% vs leader OpenCode 52.5%;
  Pi has the lowest cost per solve ($1.02); swapping the harness raises the task flip rate from 24.1% (same harness
  re-run) to 27.1%, versus 33.8% for swapping the model (details in Q4) **[secondary]** — [dev.to v0.1.9 write-up](https://dev.to/supachai/same-model-11-harnesses-what-the-harness-leaderboard-v019-tells-engineers-3lpb)
- Restricting Claude Code or Codex CLI to a single `execute_code` MCP tool was cheaper than the cheapest tool-rich arm
  in 3 of 4 cells, with "pass rates statistically tied within each cell"; the exception (SWE-bench/Claude, +14.4% cost,
  not significant) came from "failure-cost on doomed-run trajectories". Models are not named **[primary]** — [arXiv 2607.10569](https://arxiv.org/abs/2607.10569)
- A self-evolving harness study (49-line seed; same frozen model as solver and proposer): GLM-5.3 and GPT-5.6 Sol gain
  "about 5 points" in-distribution, reaching parity with Claude Code and Codex; GLM-5.3-Flash gains "less than 2
  points"; GPT-5.6 Luna's evolved harness "scores below the seed" **[primary]** — [arXiv 2609.38372](https://arxiv.org/abs/2609.38372)
- Cross-reference: a community run of Qwen3.6-27B (Q4) on Terminal-Bench 2.0 scored pi 42.7%, Codex CLI 34.8%,
  OpenHands 24.7% — see `qwen_code_and_qwen_models.md` Q4. Model cards show Gemma 4 31B at 0.3% on DeepSWE in
  mini-swe-agent — see `model_roster_verified.md`.

### Inferences
- "Minimal" in practice now means a small *default* surface with optional, deferred capability (codemode, tool
  search, MCP behind `deferred` exposure). pi itself moved there in Sept 2026. Eisler's KiCad tool set can follow the
  same split: a few always-declared tools, the rest deferred and found by search.
- For 27–35B local models the measurable value of harness fit is efficiency under a budget (fewer calls, fewer tokens,
  less wall time), not a higher ceiling. If Eisler runs local models under wall-clock budgets, fit matters; with
  unlimited time it matters less.
- Weaker models gain less from, or are harmed by, optimising their own harness (Flash/Luna results). Harness tuning
  for local models should be done by a stronger model or by people, then frozen.
- Minimal is not automatically better: OpenCode and Kimi Code beat pi on open models, and mini-swe-agent collapses for
  some models. The safe claim is that a small, well-specified tool surface is competitive and cheaper; test per model.

### Gaps
- No ablation of pi's components (system prompt length, tool count, edit format) on small models was found.
- Thinking Machines does not say why it used pi v0.83.0; the adapter card does not give the pi version used in
  training (evaluation used pi 1.7.0).
- No pi-specific Harness Leaderboard numbers for a 27–35B dense model (the board's models are Flash-tier MoEs, Flint,
  Ripple-65B-Preview and Inkling 2 Mini).
- Mario Zechner's 2026 posts were not retrieved; the pi changelog states what changed, not why.

## Q3. OpenClaw and Hermes Agent: what they are, who makes them, how they work

### Takeaway
Both are open-source, self-hosted "personal agent" harnesses that live in chat apps (WhatsApp, Telegram, Slack and
others) as well as the terminal, with persistent memory, skills, cron and a gateway process. OpenClaw (stewarded by
the OpenClaw Foundation; built by Peter Steinberger and the community) began as an integration of pi and now owns its
runtime. Hermes Agent (Nous Research, MIT) is a Python agent with a 500-iteration budget, compression at 50%
(preflight) and 85% (gateway) of the window, self-written skills, and tooling to generate RL training trajectories. On
the open-model Harness Leaderboard, Hermes is mid-pack (49.3%) and OpenClaw last (42.7%) but cheapest per trial; the
write-up also found an 8,192-token reply-cap bug in OpenClaw.

### Cited Findings
**OpenClaw**
- "an independent 501(c)(3)" foundation employs the core team and signs releases; OpenClaw "was built for **Molty**, a
  space lobster AI assistant, by Peter Steinberger and the community"; OpenAI is listed as a donor; about 395.7k stars;
  the Gateway is "the local control plane for sessions, tools, events, and channel connections"; channels include
  WhatsApp, Telegram, Slack, Discord, Google Chat, Signal, iMessage, Teams "and 20+ more"; "Models and agent harnesses
  (Claude, Codex, local models) are plugins you can swap"; "Tools run on the host for the main session unless you
  configure sandboxing"; "Treat inbound messages as untrusted input"; it thanks Mario Zechner "for pi" **[primary]** — [OpenClaw README](https://github.com/OpenClaw/OpenClaw)
- Current runtime: OpenClaw "owns the built-in agent runtime" and "No external agent framework packages remain"; "The
  legacy alias `pi` normalizes to `openclaw`"; `@earendil-works/pi-tui` remains for the terminal UI; `packages/agent-core`
  provides the loop, compaction helpers and session storage contracts; a harness registry lets plugins register
  runtimes such as `codex`, and "A provider or model prefix alone never selects a harness"; compute workers run
  code-mode execution and compaction planning **[primary]** — [OpenClaw agent runtime architecture](https://docs.openclaw.ai/agent-runtime-architecture); [OpenClaw pi page](https://docs.openclaw.ai/pi)
- Pre-compaction memory flush: when usage comes within `softThresholdTokens` (default 4,000) of the compaction point,
  OpenClaw sends a silent write-memory directive answered with the token `NO_REPLY`; it runs after the reply is
  delivered, "once per compaction cycle", on "a private, detached view" so it never enters the transcript; the default
  20,000-token reserve is capped at a quarter of the window (example: a 32,768-token window flushes at 20,576 tokens and
  compacts at 24,576); skipped for CLI backends and heartbeat turns **[primary]** — [OpenClaw housekeeping](https://docs.openclaw.ai/reference/session-management-compaction/housekeeping)
- Troubleshooting: "Every prompt seems to overflow on a small local model? Confirm the provider reports the correct
  model context window." **[primary]** — [OpenClaw session management](https://docs.openclaw.ai/reference/session-management-compaction)
- On the Harness Leaderboard v0.1.9, OpenClaw 2026.11.1 scored 42.7% macro (last of 11) at the lowest cost per trial
  ($0.36); the write-up found it "Caps replies at 8,192 tokens when the longest reply isn't set" **[secondary]** — [dev.to v0.1.9](https://dev.to/supachai/same-model-11-harnesses-what-the-harness-leaderboard-v019-tells-engineers-3lpb)

**Hermes Agent**
- "The self-improving AI agent built by Nous Research"; MIT; about 268.8k stars; agent-curated memory with periodic
  nudges; creates skills after complex tasks and improves them in use; FTS5 session search with LLM summarisation;
  Honcho user modelling; agentskills.io-compatible skills; subagents; cron; a gateway for Telegram, Discord, Slack,
  WhatsApp, Signal and CLI; six terminal backends (local, Docker, SSH, Modal, Daytona, Vercel Sandbox); 40+ tools plus
  MCP; "batch trajectory generation and trajectory compression" for training tool-calling models; imports SOUL.md,
  memories, skills and allowlists from OpenClaw, and also migrates from Claude Code, Codex CLI and Cursor **[primary]** — [Hermes Agent repo](https://github.com/NousResearch/hermes-agent)
- Loop: `AIAgent` with three API modes (`chat_completions`, `codex_responses`, `anthropic_messages`); multiple tool calls
  run concurrently in a `ThreadPoolExecutor` and results are reinserted in call order; interactive tools force sequential
  execution; `IterationBudget` "Default: 500 iterations" (`agent.max_turns`), and "At 100%, the agent stops and returns
  a summary of work done"; subagent `delegation.max_iterations` defaults to unlimited. Compression: preflight above 50%
  of the window, gateway auto-compression above 85%, last 20 messages protected (`compression.protect_last_n`),
  tool call/result pairs never split, and a child session lineage ID per compression. A Codex Responses turn "stalling
  on reasoning-only output for three consecutive continuations" fails over to a fallback provider. No loop detector is
  described **[primary]** — [Hermes agent loop](https://hermes-agent.nousresearch.com/docs/developer-guide/agent-loop)
- The docs index lists micro-compaction ("triggers, tail sizing, the cached-prefix trade-off"), checkpoints and
  rollback via "shadow git repos and automatic snapshots", and local models via llama.cpp, MLX and Ollama
  **[primary]** — [Hermes docs index](https://hermes-agent.nousresearch.com/docs/llms.txt)
- Harness Leaderboard v0.1.9: Hermes Agent v0.22.1 scored 49.3% macro, statistically behind OpenCode by 3.2 points
  **[secondary]** — [dev.to v0.1.9](https://dev.to/supachai/same-model-11-harnesses-what-the-harness-leaderboard-v019-tells-engineers-3lpb)
- Cross-reference: Meta's Muse Glimmer 30B card claims it "works across OpenClaw, Hermes Agent, and other agentic
  orchestration patterns", and Qwen cards report "Claw" benchmarks (QwenClawBench, Claw-Eval) — see
  `model_roster_verified.md` and `qwen_code_and_qwen_models.md`. Claw-Eval is also the continual-training set in
  [arXiv 2609.38372](https://arxiv.org/abs/2609.38372) **[primary]**.

### Inferences
- "Claw-style" personal agents (chat-app channels, memory files, cron, skills) became a model-training and evaluation
  target in 2026; model vendors now name these harnesses in cards. They are not coding-first, which may explain their
  middling coding scores.
- OpenClaw's pre-compaction memory flush is a documented, tested form of "write your notes before context is lost",
  the same rule Eisler adopted on 2026-12-01 (generators keep `reviews/<stage>/notes.md` and write early). Its numbers
  (flush 4,000 tokens before compaction, once per cycle, outside the transcript) are a ready default.
- Harness defaults can sink small models: OpenClaw's reply cap and its own troubleshooting advice about unknown context
  windows both point to setting the context window and the max output explicitly for local models.

### Gaps
- No OpenClaw release history was fetched, so when OpenClaw stopped embedding pi is not dated. The earlier pi-embedded
  design (`runEmbeddedPiAgent`, `createAgentSession`) was seen only in search snippets (unverified).
- Hermes Agent's first release date and version history were not shown on fetched pages.
- Whether Hermes added doom-loop detection (a feature request, issue #512, appeared in search results) is unverified.

## Q4. Terminus-2 / Harbor, mini-swe-agent v2.x, and the Harness Leaderboard ("Flint DeepSWE")

### Takeaway
Terminus-2 is Harbor's single-tool (tmux) reference agent with three-step summarisation; mini-swe-agent v2.x is a
bash-only scaffold whose 2026 releases added hard stops (wall-clock limit, consecutive-format-error cap, cost limit
that counts unparseable calls). The Harness Leaderboard (Joel Niklaus, Hugging Face org `harness-hub`) holds open
models fixed and swaps up to 20 harnesses on Terminal-Bench 2.1 and DeepSWE v1.1 via Harbor. "Flint" is a model, so
"Flint DeepSWE trials" are that model's DeepSWE runs. At v0.1.9 the spread across 11 harnesses was 42.7–52.5%, and a
harness swap added only 3 points of task flips beyond re-run noise. On Terminal-Bench 2.1 itself, frontier models do
better in their vendor's harness than in Terminus 2 (GPT-5.4: 77.3% vs 54.8%).

### Cited Findings
**Terminus-2 and Harbor**
- "single-tool approach - an interactive tmux session" (keystrokes, scrolling, menus, extra shells); response parser
  `json` (default) or `xml`; runs in a separate Python process from the container and "will never ask for user input";
  proactive summarisation when free tokens fall below `proactive_summarization_threshold` (default 8,000): a summary
  subagent, a question subagent that sees only the summary, and an answer subagent with the full history; on
  `ContextLengthExceededError` it unwinds recent message pairs, then summarises, with two fallbacks; `max_turns` default
  1,000,000; `temperature` 0.7; ATIF trajectories, split per summarisation with `linear_history`; "currently
  recommended only for sandboxed environments" **[primary]** — [Harbor docs, Terminus-2](https://github.com/harbor-framework/harbor/blob/26106c6d9c66848a1440faf5724d336affac52aa/docs/content/docs/agents/terminus-2.mdx)
- Terminal-Bench 2.1 "fix[es] issues in 28 of the 89 tasks in Terminal-Bench 2.0": nine tasks broken by external
  dependency drift, "Eight tasks had insufficient resource budgets for at least one valid approach", plus
  misspecification; "After these changes, no task is unsolved"; Z.AI's TB 2.0 Verified work fed 11 of the 28 fixes
  **[primary]** — [tbench.ai, Terminal-Bench 2.1](https://tbench.ai/news/terminal-bench-2-1)
- Same model, different harness, TB 2.0 → TB 2.1: Opus 4.6 in Claude Code 58.0% → 70.1%; Opus 4.6 in Terminus 2 62.9%
  → 63.8%; GPT-5.4 in Codex CLI 76.0% → 77.3%; GPT-5.4 in Terminus 2 55.1% → 54.8%; GPT-5.3-Codex in Codex CLI 73.3% →
  79.1% **[primary]** — [tbench.ai, Terminal-Bench 2.1](https://tbench.ai/news/terminal-bench-2-1)
- The Terminal-Bench paper (17 Jan 2026, 85 authors) says "frontier models and agents score less than 65%" on 89
  tasks; its contents list a failure taxonomy with "Step Repetition", "Context Loss" and "Premature Termination" and an
  appendix on Terminus 2 (sections not read) **[primary]** — [arXiv 2601.11868](https://arxiv.org/abs/2601.11868); [HTML](https://arxiv.org/html/2601.11868)

**mini-swe-agent v2.x** (release page shows day/month only)
- v2.4.6 (23 Jul, "Latest"): "count billed calls that fail to parse against cost_limit"; v2.4.0 (10 Jun): "Cap
  consecutive format errors"; v2.4.1: "kill local process group on timeout"; v2.3.0 (21 May): "add wall-clock time
  limit to properly kill agents"; v2.2.8 (24 Mar): "The dependency litellm in versions 1.82.7 and 1.82.8 was
  compromised" **[primary]** — [mini-swe-agent releases](https://github.com/SWE-agent/mini-swe-agent/releases)
- Model cards use "mini-swe-agent v2.4.6" as the fixed harness for DeepSWE v1.1, Terminal Bench v4.0 and SWE-bench Pro
  rows **[primary]** — [TML Inkling 2 Mini card](https://www.thinkingmachines.ai/model-card/inkling-2-mini/)

**Harness Leaderboard (methodology from the Space README)**
- By Joel Niklaus (citation also lists Younes Belkada), Space owner `harness-hub`: "Same model and weights. Same
  reasoning effort, three attempts with confidence intervals, every trajectory public." Models: GLM-5.3-Flash and
  DeepSeek-V4.1-Flash (low and high effort), Flint and Ripple-65B-Preview (default), Inkling 2 Mini (max). Harnesses
  listed (20): Claude Code, Codex, Pi, OpenCode, Hermes Agent, mini-swe-agent, Kimi Code, Qwen Code, OpenClaw, DeepSeek
  Harness, Grok Build, fx, oh-my-pi, Antigravity CLI, Mistral Vibe, ZCode, Reasonix, Copilot CLI, Cline, OpenHands SDK
  **[primary]** — [Harness Leaderboard README](https://huggingface.co/spaces/harness-hub/harness-leaderboard/raw/main/README.md)
- Method: Terminal-Bench 2.1 and DeepSWE v1.1 run through Harbor (HF Sandbox per trial, HF Jobs); a metering proxy in
  each sandbox enforces reasoning effort and measures tokens; "nothing caps steps, tokens or cost per task" (fixed time
  limit per task); harnesses that would fall back to their own limits get the model's context window and longest
  reply; infra failures retried then excluded; any access to the answer (hidden tests, reference solution, online fix)
  is a fail, checked with atif-scan and by hand; DeepSWE offline since 2026-10-23; ties by paired bootstrap 95% CI;
  reliability shown as tasks solved on all three and on at least one attempt. "Harness Lens" is "a dictionary of
  coding-agent harnesses" (system prompts, tools, edit formats, compaction, permissions) with sourced claims
  **[primary]** — [README](https://huggingface.co/spaces/harness-hub/harness-leaderboard/raw/main/README.md)
- v0.1.9 (read 20 Nov 2026): four models (GLM-5.3-Flash and DeepSeek-V4.1-Flash with 1,048,576-token context; Flint
  and Ripple-65B-Preview with 262,144); 11 pinned harnesses (Claude Code 2.1.300, Codex 0.162.1, Pi 1.2.0, OpenCode
  2.2.6, Hermes Agent v0.22.1, mini-swe-agent 2.4.6, Kimi Code 2.2.0, Qwen Code 0.25.2, OpenClaw 2026.11.1, DeepSeek
  Harness 0.2.2-rc.1, Grok Build 1.0.77); 39,204 attempts. "Flint is a model, not a benchmark." **[secondary]** — [dev.to v0.1.9](https://dev.to/supachai/same-model-11-harnesses-what-the-harness-leaderboard-v019-tells-engineers-3lpb)
- v0.1.9 results, all models and efforts (macro = mean of the two benchmarks) **[secondary]** — [dev.to v0.1.9](https://dev.to/supachai/same-model-11-harnesses-what-the-harness-leaderboard-v019-tells-engineers-3lpb)

  | Harness | Macro (95% CI) | TB 2.1 | DeepSWE | $/trial | $/solve |
  |---|---|---|---|---|---|
  | OpenCode | 52.5% (49.8–55.3) | 60.9% | 44.1% | 0.52 | 1.11 |
  | Kimi Code | 51.7% (49.0–54.4) | 59.8% | 43.6% | 0.63 | 1.37 |
  | Grok Build | 50.3% (47.7–53.0) | 57.1% | 43.5% | 0.66 | 1.57 |
  | DeepSeek Harness | 49.9% (47.2–52.7) | 56.9% | 43.0% | 0.57 | 1.31 |
  | mini-swe-agent | 49.9% (47.2–52.6) | 58.8% | 41.0% | 0.59 | 1.41 |
  | Pi | 49.4% (46.7–52.1) | 57.4% | 41.4% | 0.48 | 1.02 |
  | Hermes Agent | 49.3% (46.5–52.1) | 56.2% | 42.4% | 0.61 | 1.35 |
  | Claude Code | 48.8% (46.2–51.5) | 55.2% | 42.4% | 0.63 | 1.51 |
  | Codex | 47.5% (44.8–50.2) | 58.4% | 36.6% | 0.52 | 1.23 |
  | Qwen Code | 43.9% (41.3–46.5) | 52.7% | 35.1% | 0.52 | 1.33 |
  | OpenClaw | 42.7% (40.0–45.4) | 49.4% | 36.0% | 0.36 | 1.13 |

- Only Kimi Code ties OpenCode; Pareto frontier OpenClaw (cheapest), Pi (lowest $/solve) and OpenCode (most accurate);
  on Ripple-65B-Preview the best–worst gap is 22 points (Kimi Code 56.4% vs OpenClaw 34.4%). Task flip rates: same
  harness re-run 24.1%, swap harness 27.1%, swap effort 27.1%, swap model 33.8%; "Swapping the harness adds 3.0 points of
  flips beyond re-run noise" (+4.0 TB 2.1, +2.0 DeepSWE) **[secondary]** — [dev.to v0.1.9](https://dev.to/supachai/same-model-11-harnesses-what-the-harness-leaderboard-v019-tells-engineers-3lpb)
- Harness bugs found: Codex "Assumes a 272,000-token window for unknown models" and "truncates command output at
  10,000 bytes"; Claude Code "Lowers its reply limit to fit remaining context only on Anthropic's servers"; DeepSeek
  Harness: when the longest reply equals the context window, "automatic compaction never fires"; Grok Build sends images
  to text-only models; OpenClaw's 8,192-token reply cap. Advice: set context window and max output tokens explicitly for
  non-vendor models **[secondary]** — [dev.to v0.1.9](https://dev.to/supachai/same-model-11-harnesses-what-the-harness-leaderboard-v019-tells-engineers-3lpb)
- Cross-check: Qwen Code's design doc cites "the Harness Leaderboard (Qwen Code 0.25.2, which still stopped)", the same
  pinned version as v0.1.9, where Qwen Code ranks second-last (43.9%) — see `qwen_code_and_qwen_models.md` Q1.

### Inferences
- For frontier models, the vendor harness is the strong default: GPT-5.4 loses 22.5 points moving from Codex CLI to
  Terminus 2 on TB 2.1, and Opus 4.6 loses 6.3 moving from Claude Code to Terminus 2. Eisler running GPT or Claude
  models through pi-ai should copy each vendor's tool conventions (edit format, shell semantics) rather than assume one
  generic tool set fits both.
- TB 2.0's Claude Code number (58%) was depressed by broken tasks (+12.1 after fixes, versus +0.9 for Terminus 2), so
  benchmark defects can masquerade as harness effects. Eisler's reference-board suite needs the same "is the task
  solvable at all under this budget" audit.
- For open models the harness matters less than the model, and run-to-run noise is large (24% of task outcomes flip
  on a re-run). Single runs cannot rank Eisler harness variants; three attempts per board is the practical minimum.
- Qwen Code's low rank plus its own finding that 31 of 50 sampled failed Flint DeepSWE trials ended on its loop guard
  suggests the loop guard cost it several points; this is consistent with, not proof of, the guard being harmful.

### Gaps
- The live leaderboard (a JavaScript app) could not be read, so current per-model numbers, the 20-harness results and
  the Inkling 2 Mini rows are missing; Harness Lens content was not fetched.
- Unverified (snippets only): v0.1.0 launched Nov 5, 2026 with nine harnesses and three models; Flint is made by
  "Recursive"; vals.ai shows Claude Opus 5.5 in Terminus 2 at 87.64% on TB 2.1 (Oct 1, 2026); TB 2.1 was released
  May 6, 2026; long heredoc answers through `tmux send-keys` fail with "command too long" (Harbor issue).
- The Terminal-Bench paper's harness-comparison tables and Terminus 2 appendix were not reached (page truncated).
- mini-swe-agent's v1→v2 changes (tool calling vs text actions) were not on the releases page.

## Q5. 2025–2026 studies running the same model under several harnesses (ablations, scaffold comparisons)

### Takeaway
Beyond the studies in `general_harness_design.md` §7, 2026 added: Terminal-Bench 2.1's published model–harness
pairs; the Harness Leaderboard (Q4); a harness-matched adapter study (Q2); and automated harness optimisation, where
an agent rewrites the harness from traces. Automated optimisation reports +5 to +10 points for strong models, but small
or weak models gain little or regress when they optimise their own harness.

### Cited Findings
- Terminal-Bench 2.1 pairs (Q4): GPT-5.4 77.3% in Codex CLI vs 54.8% in Terminus 2; Opus 4.6 70.1% in Claude Code vs
  63.8% in Terminus 2 **[primary]** — [tbench.ai](https://tbench.ai/news/terminal-bench-2-1)
- Meta-Harness (Lee, Nair, Zhang, Lee, Khattab, Finn; Mar 30, 2026): an agentic proposer "accesses the source code,
  scores, and execution traces of all prior candidates through a filesystem"; +7.7 points over a state-of-the-art
  context-management system with "4x fewer context tokens" on online text classification; +4.7 points on 200 IMO-level
  problems averaged over five held-out models; on TerminalBench-2 discovered harnesses "surpass the best
  hand-engineered baselines" **[primary]** — [arXiv 2603.28052](https://arxiv.org/abs/2603.28052)
- AutoSaddler (Aug 24, 2026): harness improvement as offline learning from failure traces, patching "the harness as
  code" with validation-based selection; gains of 9.0, 9.6 and 10.0 points "respectively" on GAIA2, SWE-Bench Pro and
  Terminal-Bench 2.0; ablations favour "deep debugging rather than shallow reflection", "targeted modifications rather
  than unconstrained editing" and "generalization-aware selection rather than trajectory-specific repair"
  **[primary]** — [arXiv 2608.23041](https://arxiv.org/abs/2608.23041)
- HARBOR (Apr 22, 2026): harness tuning as "constrained noisy Bayesian optimization" over a flag-gated production
  coding-agent harness (context compaction, tool caching, semantic memory, trajectory reuse, speculative tool
  prediction); the abstract gives no numbers **[primary]** — [arXiv 2604.20938](https://arxiv.org/abs/2604.20938)
- Self-evolving harnesses (Sep 29, 2026; rev. Nov 20): ~+5 points for GLM-5.3 and GPT-5.6 Sol (parity with Claude
  Code and Codex), under 2 points for GLM-5.3-Flash, below the seed for GPT-5.6 Luna **[primary]** — [arXiv 2609.38372](https://arxiv.org/abs/2609.38372)
- `execute_code`-only restriction (Jul 12, 2026): cost lower in 3 of 4 (regime, agent) cells, pass rates tied
  **[primary]** — [arXiv 2607.10569](https://arxiv.org/abs/2607.10569)
- Harness-matched RL adapter for Inkling 2 Mini in pi: +12.7 avg@3 at 1 h on TB 2.1, not significant at 4 h; −22% tool
  calls and −38% output tokens per solved task **[primary]** — [HF model card](https://huggingface.co/harness-hub/Inkling-2-Mini-pi-adapted)
- Harness Leaderboard v0.1.9: 11 harnesses × 4 open models, 42.7–52.5% macro, harness swap adds 3.0 points of flips
  over re-run noise **[secondary]** — [dev.to v0.1.9](https://dev.to/supachai/same-model-11-harnesses-what-the-harness-leaderboard-v019-tells-engineers-3lpb)
- OPENDEV (Mar 2026), a Rust terminal agent, reports design elements (model routing, a planner/executor split, "lazy
  tool discovery", "adaptive context compaction that progressively reduces older observations", "event-driven system
  reminders" against instruction fade-out) but no measured results in the abstract **[primary]** — [arXiv 2603.05344](https://arxiv.org/abs/2603.05344)
- Already covered (cross-reference only): LangChain deepagents +13.7; Bulut 2611.41619 (model 81–91% of variance);
  Vats & Golev 2607.22585 (~40× token spread); 2608.26218 (context shortening nearly doubles small-window results) —
  `general_harness_design.md` §7 and `qwen_code_and_qwen_models.md` Q4.

### Inferences
- Effect sizes, roughly ordered: vendor harness vs generic harness at the frontier (6–22 points on TB 2.1) > automated
  harness optimisation for strong models (5–10 points) > harness choice among mature harnesses for open models (about
  3 points beyond noise, up to 22 on one model) > harness-matched adapters (efficiency; significant only under a tight
  time budget).
- The optimisation papers agree on method: keep full traces, diagnose deeply, make small targeted harness edits, and
  select on held-out tasks. That is the procedure for tuning Eisler's harness against its reference boards; a strong
  model should do the proposing.

### Gaps
- Unverified (snippet only): Meta-Harness reached 76.4% on TB 2 with Opus 4.6 (vs Terminus-KIRA 74.7%) and 37.6% with
  Haiku 4.5 (vs 33.7%). CodeClash (2511.00839) and CodeScout (2603.05744) scaffold-swap results were not fetched.
- AutoSaddler's models, absolute scores and durability measurements are in the full paper, not the abstract.
- No same-model multi-harness study outside software and terminal tasks (e.g. CAD/EDA) was found.

## Q6. Durable execution for agents in 2026 (Temporal, Inngest, Restate, Cloudflare, LangGraph, DBOS, pi-durable)

### Takeaway
All of these systems use the same pattern: journal every model call and every side-effecting tool call as a step,
replay completed steps on recovery, park on durable waits for humans or webhooks (no process held), and require
deterministic orchestration code plus idempotency keys for external effects. They differ in granularity and hosting.
pi-durable differs in being a complete agent harness with durability built in (transcript, tools, compaction, hooks),
rather than a workflow engine that wraps someone else's agent loop; Cloudflare now ships it as its "Pi harness" on
Durable Objects.

### Cited Findings
**pi-durable 1.7.0** (README marked "Experimental. The API changes without notice between releases.")
- "Conversations, model turns, tool calls, and your own state are committed to storage before anything is shown. If
  the process dies mid-turn, reopening the storage picks the work up where it stopped"; a Task is "a durable state
  machine that saves a checkpoint at every step"; storage is SQLite or JSONL; `harness.resume()` continues unfinished
  runs; a retried `submit` with the same `requestId` returns the existing submission **[primary, local package copy]** — [npm @earendil-works/pi-durable](https://www.npmjs.com/package/@earendil-works/pi-durable)
- Crash loops: a model request the host died during "is a failed attempt under `settings.retry`"; once a task has been
  cut off `settings.restartLimit` times (default 5) it ends (tool error `restart_limit`, run failure, or `faulted`),
  always reported through `onReport`; `settings.afterFailedRun` = `continue` or `withdraw` for queued inputs
  **[primary, local package copy]** — [npm](https://www.npmjs.com/package/@earendil-works/pi-durable)
- Parking tools: a tool returns `{ kind: "sleep", signals?, until?, checkpoint? }` or `{ kind: "wait", ... }` and
  "holds no process"; on wake `execute()` reruns with the same arguments plus `api.wake` and `api.checkpoint`;
  `replay: "safe"` tools are rerun after a crash, so the idempotency key is memoised with `api.memo` before the external
  call; "A restart while the call is parked runs no tool code"; `cancel` cleans up external work **[primary, local package copy]** — [npm](https://www.npmjs.com/package/@earendil-works/pi-durable)
- Human gates: a `beforeTool` hook can return `{ sleep: { signals?, until? } }`; "Every wake runs the call's checks
  again from the top"; deadlines are memoised per question. Review hooks: `onYield` tasks "decide whether an answer
  stands" (first `{ continue }` sends the agent back in the same run); `afterTools` tasks can `terminate` or steer;
  `afterRun` tasks run durable work such as tests after a run; these tasks may also park on a person's answer
  **[primary, local package copy]** — [npm](https://www.npmjs.com/package/@earendil-works/pi-durable)
- Tool control: `callers` (model, tools or both), `modelTools` to narrow what the model is offered, `deferred` tools
  loaded by `tool_search`, `abandonOnRestart` for in-memory-awaited tasks; `reset(note)` and tool `control.handoff`
  start a new context while keeping storage; `maxTurns` limits tool rounds per run (unset means no limit)
  **[primary, local package copy]** — [npm](https://www.npmjs.com/package/@earendil-works/pi-durable)

**Cloudflare Agents ("Pi harness")**
- `PiHarness` runs inside a Durable Object as a Lifecycle capability; Pi packages pinned at `~1.6.1`; Agents SDK 0.34.0+
  supports Pi 1.6; "If the object is evicted mid-run, the job's alarm restarts it, Pi reopens its storage, and the run
  continues"; heartbeat alarm every 30 s while Pi has work; tables prefixed `pi_` in the object's SQLite; replay-safe
  tools rerun after a restart, others give the model an interrupted result; "Think of a tool park as an `await` that
  survives hibernation"; "`PiHarness` has no built-in approval step for tool calls" (use a parking `beforeTool` hook and
  `harness.signal()`); subagents via an owned child session plus `SubmissionSettled`. Limits: restartLimit 5; "one model
  request that streams for more than 15 minutes can be cut off"; background completions noticed up to 30 s late; "Pi
  Durable cannot delete a conversation yet"; Pi 1.6 conversations cannot be read by Pi 1.5, so roll forward, not back.
  Page modified 2026-11-26 **[primary]** — [Cloudflare, Pi harness](https://developers.cloudflare.com/agents/harnesses/pi/)
- The Agents overview lists Pi, OpenCode and Think harnesses, each agent being a Durable Object with "a durable
  identity, local SQL storage, real-time connections, scheduled work, and recoverable execution" **[primary]** — [Cloudflare Agents](https://developers.cloudflare.com/agents/)

**Temporal** (docs updated 2026-10-29)
- "a Workflow resumes automatically after a crash, a network timeout, or a multi-day wait for a human to approve a
  step"; Approval pattern via Signals; Entity Workflows with "Signals and Updates driving every state transition";
  long-running Activities "report progress via heartbeats"; Local Activities for "short, idempotent Activities";
  integrations include OpenAI Agents SDK, LangGraph, Pydantic AI, Vercel AI SDK, Google ADK and the Claude Agent SDK
  ("driving Claude Code agents from durable Workflows"), plus Deep Agents, Mastra, Microsoft Agent Framework, Spring
  AI and Strands; Task Queue Priority and Fairness for shared workers **[primary]** — [Temporal AI docs](https://docs.temporal.io/ai)

**Restate**
- LLM calls and tool executions wrapped in `ctx.run()`; "Every LLM response is persisted. On recovery, the result is
  replayed from the journal."; "Side effects are executed exactly once"; steps retried until success (examples set
  `maxRetryAttempts: 3`); the LangChain middleware "does not auto-journal tool calls" **[primary]** — [Restate durable agents](https://docs.restate.dev/ai/patterns/durable-agents.md)

**Inngest**
- Each model and tool call is a `step.run()`; "When a run resumes, Inngest re-enters your function and returns each
  completed step's saved result"; keep randomness, time and API calls inside steps; `step.waitForEvent()` suspends the
  run so "it holds no worker and no connection", handling "approved, rejected, and no response" (24 h timeouts in
  examples); "Each step can return up to 4 MiB, and a run's state is capped at 32 MiB"; cap agent loops yourself
  **[primary]** — [Inngest durable agents](https://www.inngest.com/docs/learn/durable-agents)

**LangGraph**
- `Durability = Literal['sync', 'async', 'exit']`: sync "persisted synchronously before the next step starts"; async
  "persisted asynchronously while the next step executes"; exit "persisted only when the graph exits" **[primary]** — [LangGraph reference, Durability](https://reference.langchain.com/python/langgraph/types/Durability)
- Checkpointers "persist a thread's graph state as checkpoints" keyed by `thread_id`; with `InMemorySaver` "When the
  process restarts, all checkpoints are lost"; subgraphs keep their own checkpoint namespace **[primary]** — [LangGraph docs (the durable-execution URL served the persistence overview)](https://docs.langchain.com/oss/python/langgraph/durable-execution)

**DBOS** (via the Pydantic AI integration docs)
- "DBOS workflows make your program durable by checkpointing its state in a database" (Postgres for production); run
  `agent.run()` inside `@DBOS.workflow`; model requests and MCP traffic become steps automatically, but plain function
  tools run as workflow code, so side-effecting tools need `@DBOS.step`; "Workflows must be deterministic"; idempotency
  key advised from `DBOS.workflow_id`, run step and tool-call ID; tools run in parallel by default; keep payloads
  "under ~2 MB"; "DBOS only recovers a workflow on the application version it started on"; `DBOSAgent` "will be
  removed in v3" **[primary for the integration]** — [Pydantic AI, DBOS durable execution](https://pydantic.dev/docs/ai/capabilities/durable_execution/dbos/)

### Inferences
- Eisler's needs map onto pi-durable primitives directly: generator/critic review as `onYield` tasks; deterministic
  KiCad checks as `afterTools`/`afterRun` tasks that run before critics; owner gates as parking `beforeTool` hooks or
  parked tasks; idempotent KiCad file tools as `replay: "safe"` with `api.memo` keys; crash-loop protection via
  `restartLimit`. None of the fetched Temporal, Restate, Inngest or DBOS docs shows a capability pi-durable lacks for
  these needs (parked waits, replay-safe tools, review hooks), while adopting one would add a second state store beside
  pi-durable's transcript.
- Upgrade discipline: Cloudflare pins pi to `~1.6.1` and documents that 1.6 conversations are unreadable by 1.5; DBOS
  recovers only on the starting application version. Eisler should pin pi-durable exactly, roll forward only, and let
  in-flight runs drain before upgrading.
- The shared rule across systems: every side effect lives in a journaled step with an idempotency key, and
  orchestration code stays deterministic. For KiCad this means file writes keyed by a digest of their inputs, and no
  wall-clock or random choices outside steps.

### Gaps
- pi-durable's "Design Documents" section and its compaction details beyond the overview were not read.
- Unverified (snippets only): LangGraph's default durability is `async` (JS typings); a July 2026 Temporal post argues
  LangGraph checkpoints are "not durable execution" because a run lives in one process; Restate's UI can pause, cancel
  or kill stuck agents; DBOS launched an MCP server in March 2026; Inngest's `step.ai`.
- No primary, independent benchmark comparing these frameworks on agent workloads exists (same gap as the first pass).

## Q7. Stall and loop handling in 2026: who removed loop detectors, and what replaced them

### Takeaway
The 2026 trend is away from hard repetition kill-switches toward budgets, graded responses and recovery. Qwen Code
removed its loop detection on 2026-11-25 after finding it ended runs that would have recovered; OpenCode V2 no longer
lists `doom_loop` as a permission action; the Harness Leaderboard caps only wall-clock time. What replaced them:
wall-clock and cost limits, explicit turn and iteration budgets that end with a summary, caps on consecutive *format*
errors and empty or thinking-only turns, deny-and-continue with escalation after repeated denials, graded
observe/steer/escalate/block/stop ladders keyed per tool, and crash-loop restart limits in the durable layer.
Gemini CLI kept loop mitigation (v0.53.0 "mitigated infinite ReAct/prompt injection loops").

### Cited Findings
**Removals and absences**
- Qwen Code deleted `LoopDetectionService` and its stagnation guards on 2026-11-25, keeping only a user-set
  `model.maxToolCallsPerTurn` and a breaker for provider-replayed tool-call ids; rationale: "31 of 50 sampled failed
  Flint DeepSWE trials ended on the loop guard", and a guard-free harness saw the model "repeat an invalid edit call 102
  times and then recover for 116 more calls" — cross-reference `qwen_code_and_qwen_models.md` Q1 (source:
  [Qwen Code design doc](https://github.com/QwenLM/qwen-code/blob/main/docs/design/2026-11-25-remove-loop-detection.md), fetched in the first pass).
- OpenCode V2: "`doom_loop` and `lsp` are not current V2 Core permission actions" **[primary]** — [OpenCode permissions](https://opencode.ai/docs/permissions)
- Harness Leaderboard: "nothing caps steps, tokens or cost per task"; each task has a fixed time limit **[primary]** — [README](https://huggingface.co/spaces/harness-hub/harness-leaderboard/raw/main/README.md)
- Hermes Agent's loop documents no loop detector; it relies on `IterationBudget` (default 500), stopping at 100% "and
  returns a summary of work done" **[primary]** — [Hermes agent loop](https://hermes-agent.nousresearch.com/docs/developer-guide/agent-loop)
- pi documents no loop detector; termination is via `finishTurn` (v0.87.0) and, in pi-durable, an optional `maxTurns`
  **[primary, local package copies]** — [pi npm](https://www.npmjs.com/package/@earendil-works/pi-coding-agent); [pi-durable npm](https://www.npmjs.com/package/@earendil-works/pi-durable)

**What replaced them, or what was kept**
- Graded ladder: OpenRouter's Agent SDK doom-loop detection is "off by default"; recommended ladder "observe@2,
  block@3, stop@6"; optional `steer` (message the agent that it is repeating itself) and `escalate` (next turn on a
  stronger model and/or a forced `openrouter:advisor` consult); streaks count consecutive turns, identical calls in one
  turn count once, other tools do not break a streak but changed inputs do; per-tool `loopKey` defines "the same" or
  exempts a tool; `task` calls exempt; repeated-text detection; `stop` ends the run with `SessionEnd.reason:
  'doom_loop'` so it can be resumed **[primary]** — [OpenRouter, doom-loop detection](https://openrouter.ai/docs/agent-sdk/call-model/doom-loop-detection)
- Deny-and-continue with escalation: Claude Code auto mode returns denials as tool results and falls back to prompting
  after 3 consecutive or 20 total blocks **[primary]** — [Anthropic auto mode](https://www.anthropic.com/engineering/claude-code-auto-mode); [permission modes](https://code.claude.com/docs/en/permission-modes)
- Compaction-thrash guards: Claude Code's "Autocompact is thrashing" error and a line "when automatic compaction gives
  up" **[primary]** — [Claude Code CHANGELOG](https://raw.githubusercontent.com/anthropics/claude-code/main/CHANGELOG.md)
- Format, empty and thinking-only turns: mini-swe-agent "Cap consecutive format errors" (v2.4.0), "wall-clock time
  limit" (v2.3.0), unparseable billed calls count toward `cost_limit` (v2.4.6) **[primary]** — [mini-swe-agent releases](https://github.com/SWE-agent/mini-swe-agent/releases);
  goose "Bound empty response retries", "Reusable turn limits", "Recover from thinking-only provider turns instead of
  ending silently", "Report an error when edit is a no-op" **[primary]** — [goose releases](https://github.com/block/goose/releases);
  Hermes fails over after "reasoning-only output for three consecutive continuations" **[primary]** — [Hermes agent loop](https://hermes-agent.nousresearch.com/docs/developer-guide/agent-loop);
  Cline compacts and retries once when a local model hits its output limit, and caps model-request retries at 3
  **[primary]** — [Cline CHANGELOG](https://raw.githubusercontent.com/cline/cline/main/CHANGELOG.md)
- Kept and tuned: Gemini CLI v0.53.0 (2026-07-28) "mitigated infinite ReAct/prompt injection loops" **[primary]** — [Gemini CLI release notes](https://geminicli.com/docs/changelogs/)
- Keep-going mechanisms (the opposite failure, stopping early): Codex `/goal` continues "toward a verifiable stopping
  condition" **[primary]** — [Codex goals](https://learn.chatgpt.com/docs/use-cases/follow-goals/); Factory loops
  "repeat each time Droid stops on its own, up to a set limit" **[primary]** — [Factory changelog](https://docs.factory.com/changelog);
  pi-durable `onYield` hooks send the agent back with `{ continue }` **[primary, local package copy]** — [npm](https://www.npmjs.com/package/@earendil-works/pi-durable)
- Crash loops in the durable layer: pi-durable `restartLimit` default 5 **[primary, local package copy]** — [npm](https://www.npmjs.com/package/@earendil-works/pi-durable); [Cloudflare Pi harness](https://developers.cloudflare.com/agents/harnesses/pi/)
- Model-side guidance: Inkling 2 Mini "sometimes became stuck in long reasoning loops"; set "limits on output tokens
  and agent turns" **[primary]** — [TML card](https://www.thinkingmachines.ai/model-card/inkling-2-mini/)
- Static analysis of 6,549 agent repositories found 68 confirmed "infinite agentic loop" failures in 47 projects
  (91.9% precision); harms: "cost exhaustion, model denial of service, context growth, and repeated external side
  effects"; loops arise "when the feedback path is not effectively bounded" **[primary]** — [arXiv 2607.01641](https://arxiv.org/abs/2607.01641)

### Inferences
- Kill-on-repetition is now considered harmful for capable models, and the Qwen evidence is specifically about
  open models repeating invalid calls and then recovering. Eisler should not hard-stop on identical calls. Its v2 stall
  ladder (critics → change method → effort, then arbitration) already matches the observe → steer → escalate shape that
  OpenRouter ships and Claude Code uses for denials.
- Detect stalls by lack of progress, not by call identity: for Eisler, an unchanged set of failing deterministic checks
  (DRC/ERC counts, unresolved critic findings) across K rounds is the progress signal. Exempt legitimately repetitive
  tools (re-running DRC after each edit) the way OpenRouter exempts tools via `loopKey: false`.
- For local 27–35B models the common stalls are format errors, empty or thinking-only turns, output-limit hits and
  reasoning loops. Bounded retries with the error text, a consecutive-format-error cap, output-token limits and a
  compact-and-retry-once rule handle these better than repetition detectors.
- Keep hard bounds only where cost or safety demand them: wall-clock and dollar budgets per stage, an iteration budget
  that ends with a written summary (Hermes), and pi-durable's crash-loop `restartLimit`.

### Gaps
- No second harness besides Qwen Code was found that published a measured reason for removing a loop detector; the
  OpenCode V2 page states that `doom_loop` is no longer a permission action but not why. Unverified (snippets only):
  OpenCode's earlier `doom_loop` fired on 3 identical consecutive calls; a fork escalated at 30/60/90 calls after one
  session made 10,943 `apply_patch` calls; the community `pi-anti-doom-loop` package exempted exploratory codemode
  scripts after false positives; the OPENDEV paper flags 3 repeats within 20 calls.
- No study measured, for one model, task success with and without a progress-based stall detector.
