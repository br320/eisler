# General LLM agent harness design (2025–2026 practice)

Scope: the scaffolding around a model (loop, tools, context management, orchestration, verification). Memory systems and small/local-model specifics are covered by other researchers. Research date: 2026-12-06. Items marked **[pre-2025]** are older and noted where superseded. Items marked **[secondary]** were seen only via search snippets or third-party coverage, not the primary source.

## 1. How leading harnesses are structured (loop, tools, prompts, permissions)

### Takeaway
Every leading harness has converged on the same core: a single model in a "gather context → act → verify → repeat" tool loop over a shell plus file read/edit tools, with project instruction files (AGENTS.md / CLAUDE.md) prepended, append-only history, and automatic compaction near the context limit. Harnesses now differ mainly in how much they add on top (subagents, todo tools, plan modes, permission systems), and the minimalist camp (pi, mini-SWE-agent, Terminus) shows that four tools or even bash alone are competitive.

### Cited Findings
**Claude Code / Claude Agent SDK (Anthropic)**
- The Agent SDK frames the loop as "gather context -> take action -> verify work -> repeat" (Sep 29, 2025). — [Anthropic, Building agents with the Claude Agent SDK](https://claude.com/blog/building-agents-with-the-claude-agent-sdk)
- Recommends starting with agentic search (grep/tail on the filesystem) over semantic search; semantic search is "less accurate, more difficult to maintain, and less transparent" and should be added only for speed. — [same](https://claude.com/blog/building-agents-with-the-claude-agent-sdk)
- Subagents are used for parallelism and context isolation: they "only send relevant information back to the orchestrator." SDK compaction "automatically summarizes previous messages when the context limit approaches." — [same](https://claude.com/blog/building-agents-with-the-claude-agent-sdk)
- Claude Code pre-loads CLAUDE.md (hybrid strategy) and otherwise explores just-in-time with glob/grep. Its compaction keeps the summary plus the five most recently accessed files. — [Anthropic, Effective context engineering for AI agents](https://www.anthropic.com/engineering/effective-context-engineering-for-ai-agents)
- Claude Code restricts tool responses to 25,000 tokens by default. — [Anthropic, Writing effective tools for agents](https://www.anthropic.com/engineering/writing-tools-for-agents)
- Cognition notes that Claude Code subagents answer well-defined questions and do not write code in parallel with the main agent, because they lack the main agent's context (as of June 2025). — [Cognition, Don't build multi-agents](https://cognition.com/blog/dont-build-multi-agents)

**OpenAI Codex CLI**
- Loop: CLI sends stateless HTTP requests to the Responses API; does not use `previous_response_id`, "primarily to keep requests fully stateless" (fits Zero Data Retention). Reasoning is carried across turns as `encrypted_content`. Each request resends the full conversation, so sampling cost is quadratic without caching. (Jan 23, 2026, Michael Bolin) — [OpenAI, Unrolling the Codex agent loop](https://openai.com/index/unrolling-the-codex-agent-loop)
- Prompt assembly order: server system message, then client `instructions` (from `model_instructions_file` or model's bundled base instructions), tools (built-in shell + plan tool, web search, MCP tools); input items begin with a sandbox/permissions developer message, optional developer instructions, aggregated AGENTS.md user instructions, and an environment-context message (cwd, shell). — [same](https://openai.com/index/unrolling-the-codex-agent-loop)
- The sandbox applies only to Codex's own shell tool; "other tools, such as those provided from MCP servers, are not sandboxed by Codex." The sandbox and approval policy are described to the model in a developer message so it knows when to ask. — [same](https://openai.com/index/unrolling-the-codex-agent-loop)
- Compaction: originally a manual `/compact` summary; now the `/responses/compact` endpoint returns a `type=compaction` item with "an opaque `encrypted_content` item that preserves the model's latent understanding of the original conversation", invoked automatically when `auto_compact_limit` is exceeded. — [same](https://openai.com/index/unrolling-the-codex-agent-loop)

**pi / pi-coding-agent (Mario Zechner, now under earendil-works)**
- Default tools: `read`, `write`, `edit`, `bash` ("these four tools are all you need"); `grep`/`find`/`ls` exist but are off by default. System prompt plus tool definitions are under 1,000 tokens ("There does not appear to be a need for 10,000 tokens of system prompt"). Only AGENTS.md (global + project) is appended. (Nov 30, 2025) — [Zechner, What I learned building an opinionated and minimal coding agent](https://www.mariozechner.at/posts/2025-11-30-pi-coding-agent/)
- No MCP: cites Playwright MCP (21 tools, 13.7k tokens) and Chrome DevTools MCP (26 tools, 18k tokens) loaded every session; prefers CLI tools with READMEs read on demand. — [same](https://www.mariozechner.at/posts/2025-11-30-pi-coding-agent/)
- No built-in subagents ("black box within a black box"; parallel feature subagents are "an anti-pattern in my book"), no todo tool ("to-do lists generally confuse models more than they help"), no plan mode (use PLAN.md/TODO.md files for observability). Full "YOLO" mode, no permission prompts; container recommended for prompt-injection risk. Sessions can be branched and switched across providers mid-session (thinking traces degrade to tagged text). At the time, no compaction ("hundreds of exchanges" without it). — [same](https://www.mariozechner.at/posts/2025-11-30-pi-coding-agent/)
- Pi was benchmarked on Terminal-Bench 2.0 with Claude Opus 4.5 (5 trials/task); scores only in images. The post notes Terminus 2 (tmux-only minimal agent) also ranks well. Zechner joined Earendil in April 2026 and moved pi there **[secondary]**. — [same](https://www.mariozechner.at/posts/2025-11-30-pi-coding-agent/); [search summary of pi coverage](https://flaviocopes.com/pi/)

**mini-SWE-agent (Princeton/Stanford SWE-agent team)**
- ~100 lines for the agent class; bash is the only tool; no tool-calling API (works with any model); linear history where "every step of the agent just appends to the messages"; each action is an independent `subprocess.run` (swap for `docker exec` to sandbox). Claims ">74% on SWE-bench Verified." Rationale: as models improve, much of SWE-agent's custom tooling (the 2024 "agent-computer interface") is unnecessary. — [mini-swe-agent README](https://github.com/SWE-agent/mini-swe-agent)
- **[pre-2025]** The original SWE-agent argued custom agent-computer interfaces (windowed file viewer, linting edit tool) materially improved results. — [Yang et al., SWE-agent, arXiv 2405.15793](https://arxiv.org/abs/2405.15793). Superseded in part by mini-SWE-agent's bash-only result above.

**Amp (Sourcegraph spinoff)**
- Nov 2025: removed compaction in favour of "Handoff" (start a new thread with a curated context) because compaction "encourages long, meandering threads" stacking summary on summary. — [Amp, Handoff (No More Compaction)](https://ampcode.com/news/handoff)
- Reversed May 6, 2026: "So handoff is out. Compaction is in." Compaction runs automatically at 90% context; reason: "Today's leading frontier models are great at handling compaction." Same release removed default permission prompts ("It's near-impossible to determine statically whether a tool invocation will be destructive or not"); old permission system became an opt-in plugin; tools can be registered via a plugin API. — [Amp, Amp Rebuilt](https://ampcode.com/news/neo)
- Amp has an "Oracle" subagent on a different (OpenAI) model for hard decisions **[secondary; model version reported inconsistently]**. — [Hamel Husain notes on Amp](https://hamel.dev/notes/coding-agents/amp.html)

**Cursor**
- "Dynamic context discovery": long tool/shell/MCP outputs are written to files and the agent uses tail/grep; MCP tool descriptions are synced to a folder and the model starts with only tool names. Internal A/B test: 46.9% fewer tokens in runs that call MCP tools (token metric only; quality claims less rigorous). (Jan 2026) — [Cursor, Dynamic context discovery](https://cursor.com/blog/dynamic-context-discovery); [InfoQ coverage](https://www.infoq.com/news/2026/01/cursor-dynamic-context-discovery)

**OpenHands**
- Built-in StuckDetector, enabled by default (`stuck_detection=True`); see Q5 for thresholds. — [OpenHands SDK docs](https://docs.openhands.dev/sdk/guides/agent-stuck-detector)

**Manus**
- ~50 tool calls per typical task; ~100:1 input:output token ratio; state machine masks tool logits rather than changing the tool list; sandbox filesystem used as external memory; todo.md recitation. — [Manus, Context Engineering for AI Agents: Lessons from Building Manus](https://manus.im/blog/Context-Engineering-for-AI-Agents-Lessons-from-Building-Manus)

**Workflows vs agents** **[pre-2025, still widely cited]**
- Anthropic's taxonomy: workflows (prompt chaining, routing, parallelization, orchestrator-workers, evaluator-optimizer) vs autonomous agents; advice to use the simplest pattern that works and to invest in the agent-computer interface (they spent more time on tools than the overall prompt for SWE-bench). — [Anthropic, Building effective agents (Dec 2024)](https://www.anthropic.com/engineering/building-effective-agents)

### Inferences
- The industry trend through 2026 is *removal*: Amp dropped permission prompts and handoff, Anthropic removed sprints/resets as models improved (Q5), mini-SWE-agent dropped custom tools. Harness components should be treated as model-version-specific assumptions.
- Codex's "append, never edit earlier messages" rule for config changes and Manus's append-only rule are the same discipline; a durable state-machine harness should write state transitions as appended messages rather than rewriting the system prompt per stage.

### Gaps
- Gemini CLI, Aider, Cline/Roo Code, Devin, Factory and Replit internals were not fetched in this pass. Aider's tree-sitter "repo map" is documented at [aider.chat/docs/repomap.html](https://aider.chat/docs/repomap.html) **[pre-2025]** but not re-verified. Devin and Manus are closed; only blog-level detail exists.
- Exact current Claude Code tool list and system prompt size were not verified from a primary source in this pass.

## 2. Context engineering

### Takeaway
Treat context as a scarce attention budget: keep a stable, cacheable prefix, append-only history, small non-overlapping tool sets, just-in-time retrieval via file paths, and offload bulky observations to files. For compaction, the cheapest method (masking/clearing old tool outputs) matches LLM summarization on SWE-bench at about half the cost, and current frontier models handle summarization-compaction well enough that Amp reverted to it.

### Cited Findings
**Principles (Anthropic)**
- Context rot: recall drops as context grows; context is "a finite resource with diminishing marginal returns"; n tokens produce n² attention relationships. Goal: "smallest possible set of high-signal tokens." — [Anthropic, Effective context engineering](https://www.anthropic.com/engineering/effective-context-engineering-for-ai-agents)
- System prompts at the "right altitude"; start minimal and add instructions from observed failures; tools small and non-overlapping ("If a human engineer can't definitively say which tool should be used ... an AI agent can't be expected to do better"); a few diverse canonical examples instead of edge-case rule lists. — [same](https://www.anthropic.com/engineering/effective-context-engineering-for-ai-agents)
- Long-horizon techniques: compaction (tune for recall first, then precision), tool-result clearing ("the safest lightest touch form of compaction"), structured note-taking (NOTES.md/todo outside the window; Pokémon agent tracked progress across 1,234 steps), subagents returning condensed summaries "often 1,000-2,000 tokens" after using tens of thousands. — [same](https://www.anthropic.com/engineering/effective-context-engineering-for-ai-agents)
- Just-in-time retrieval: keep lightweight identifiers (paths, queries, links) and load via tools; hybrid = preload stable context (CLAUDE.md) plus autonomous exploration. — [same](https://www.anthropic.com/engineering/effective-context-engineering-for-ai-agents)

**KV-cache and prompt stability (Manus, OpenAI)**
- KV-cache hit rate is "the single most important metric for a production-stage AI agent." Cached Claude Sonnet input $0.30/MTok vs $3/MTok uncached (10×). Avoid timestamps at the top of the system prompt; keep context append-only; serialize JSON deterministically (key order); place manual cache breakpoints at least at the end of the system prompt. — [Manus](https://manus.im/blog/Context-Engineering-for-AI-Agents-Lessons-from-Building-Manus)
- "Cache hits are only possible for exact prefix matches"; with cache hits "sampling the model is linear rather than quadratic." Cache breakers: changing `tools` mid-conversation, switching model, changing sandbox/approval mode/cwd; MCP servers changing tool lists on the fly; an earlier Codex bug from non-deterministic tool ordering caused misses. Fix: append new developer/user messages describing changes rather than editing earlier content. — [OpenAI, Unrolling the Codex agent loop](https://openai.com/index/unrolling-the-codex-agent-loop)

**Tool masking vs removal (Manus)**
- Do not add/remove tools mid-task (breaks cache; confuses the model when old actions reference now-undefined tools). Instead a context-aware state machine masks token logits; three modes via response prefill (Auto / Required / Specified); tool names share prefixes (`browser_`, `shell_`) so a group can be constrained by prefix. — [Manus](https://manus.im/blog/Context-Engineering-for-AI-Agents-Lessons-from-Building-Manus)

**Filesystem as context and restorable compression**
- Manus treats the sandbox filesystem as unlimited external memory; compression must be restorable ("the content of a web page can be dropped from the context as long as the URL is preserved"). — [Manus](https://manus.im/blog/Context-Engineering-for-AI-Agents-Lessons-from-Building-Manus)
- Cursor writes long tool outputs to files and lets the agent grep/tail them (46.9% token reduction for MCP runs). — [Cursor](https://cursor.com/blog/dynamic-context-discovery)

**Recitation, errors, few-shot ruts (Manus)**
- todo.md rewritten each step pushes the global plan into recent context to counter lost-in-the-middle drift over ~50-call tasks. — [Manus](https://manus.im/blog/Context-Engineering-for-AI-Agents-Lessons-from-Building-Manus)
- Keep failed actions and stack traces in context so the model updates away from repeating them. — [same](https://manus.im/blog/Context-Engineering-for-AI-Agents-Lessons-from-Building-Manus)
- Repetitive action/observation pairs cause pattern-copying drift (example: reviewing 20 resumes); inject controlled variation in serialization templates and phrasing. — [same](https://manus.im/blog/Context-Engineering-for-AI-Agents-Lessons-from-Building-Manus)
- Disagreement: pi's author says todo lists "generally confuse models more than they help" (as a built-in tool); he still uses an external TODO.md. — [Zechner](https://www.mariozechner.at/posts/2025-11-30-pi-coding-agent/)

**Observation masking vs summarization ("The Complexity Trap", JetBrains Research)**
- SWE-agent on SWE-bench Verified, five model configurations: observation masking (replace old tool outputs with placeholders) roughly halves cost vs the raw agent and matches or slightly beats LLM summarization's solve rate; summarization never consistently or significantly beat masking. Observations are ~84% of an average SWE-agent turn's tokens. A hybrid cut cost a further 7% vs masking and 11% vs summarization. Initial evidence it generalizes to OpenHands. NeurIPS 2025 workshop version (Oct 2025). — [Lindenbauer et al., arXiv 2508.21433](https://arxiv.org/abs/2508.21433)
- Caveat: single benchmark, few scaffolds; no independent replication found.

**Compaction vs reset vs handoff (practitioner disagreement, partly resolved by newer models)**
- Cognition (June 2025) recommended a dedicated compression model for long tasks, noting it is "hard to get right" and that they fine-tuned a smaller model for it. — [Cognition](https://cognition.com/blog/dont-build-multi-agents)
- Anthropic (Mar 2026): Sonnet 4.5 showed "context anxiety" (wrapping up early near perceived limit), so compaction alone was insufficient and they used full context resets with structured handoff artifacts; Opus 4.5 largely removed the behaviour, so they switched to one continuous session with automatic compaction. — [Anthropic, Harness design for long-running application development](https://www.anthropic.com/engineering/harness-design-long-running-apps)
- Amp: handoff replaced compaction (Nov 2025), then compaction replaced handoff (May 2026) at 90% fill. — [Amp Handoff](https://ampcode.com/news/handoff); [Amp Rebuilt](https://ampcode.com/news/neo)
- Codex uses server-side opaque encrypted compaction items rather than plain-text summaries. — [OpenAI](https://openai.com/index/unrolling-the-codex-agent-loop)

**Context rot evidence (Chroma)**
- Chroma's "Context Rot" report (July 14, 2025) tested 18 LLMs (incl. GPT-4.1, Claude 4, Gemini 2.5, Qwen3): performance becomes increasingly unreliable as input length grows, even on trivial tasks such as repeating a word; distractors and needle-question similarity worsen it; shuffled haystacks counterintuitively outperformed coherent ones. **[details secondary]** — [Chroma, Context Rot](https://research.trychroma.com/context-rot); [replication code](https://github.com/chroma-core/context-rot)
- **[pre-2025]** "Lost in the middle": recall is worst for information in the middle of long contexts. — [Liu et al., arXiv 2307.03172](https://arxiv.org/abs/2307.03172)

### Inferences
- For a verification-heavy PCB harness, raw check outputs (DRC/ERC reports, netlists) are the analogue of SWE-agent observations: write them to files, keep a short digest plus the file path in context, and mask older full outputs. This is the cheapest well-evidenced compaction.
- Per-stage system prompts that change on every state transition would break caching; the Manus/Codex pattern is a fixed prefix plus appended "you are now in stage X; allowed tools: ..." messages, with tool restriction enforced in the harness (or via masking/prefill) rather than by redefining the tool list.
- Restorable compression (keep paths/IDs) matters more than summary quality when artefacts live on disk.

### Gaps
- No quantitative head-to-head of server-side encrypted compaction vs plain summaries vs masking on long-horizon (multi-hour) tasks was found.
- Chroma's exact per-model degradation numbers were not verified from the primary report.

## 3. Multi-agent vs single-agent

### Takeaway
Multi-agent helps on breadth-first, decomposable, read-heavy work (research, parallel search) at a large token cost (~15× chat), and hurts on sequential, tightly coupled work (−39% to −70% on sequential planning in Google's controlled study). The consensus by 2026 is: single-threaded writer, with subagents used for isolated read-only exploration or independent evaluation, and full-trace context sharing when agents must coordinate.

### Cited Findings
- Anthropic research system: Opus 4 lead + Sonnet 4 subagents beat single-agent Opus 4 by 90.2% on an internal research eval. On BrowseComp, token usage alone explains 80% of performance variance (three factors explain 95%). Agents use ~4× chat tokens; multi-agent ~15×. Parallel subagents/tool calls cut research time up to 90%. Effort scaling rules embedded in prompts: 1 agent with 3–10 calls for simple facts; 2–4 subagents with 10–15 calls each for comparisons; >10 subagents for complex research. Lead agent saves its plan to memory because context >200k tokens is truncated. (June 2025) — [Anthropic, How we built our multi-agent research system](https://www.anthropic.com/engineering/multi-agent-research-system)
- Observed multi-agent failures there: spawning 50 subagents for simple queries; endless searching for nonexistent sources; subagents distracting each other with excessive updates; vague handoffs causing duplicated work. — [same](https://www.anthropic.com/engineering/multi-agent-research-system)
- Cognition (June 12, 2025): "Share context, and share full agent traces, not just individual messages"; "Actions carry implicit decisions, and conflicting decisions carry bad results." Flappy Bird example: parallel subagents produced a Mario-style background and a mismatched bird. "in 2025, running multiple agents in collaboration only results in fragile systems"; default to a single-threaded linear agent. — [Cognition, Don't build multi-agents](https://cognition.com/blog/dont-build-multi-agents)
- Google/MIT controlled study: 5 architectures (1 single, 4 multi-agent), 180 configurations, 4 benchmarks (Finance-Agent, BrowseComp-Plus, PlanCraft, Workbench). Relative change vs single agent ranges from +80.8% (decomposable financial reasoning) to −70.0% (sequential planning); all multi-agent variants degraded sequential reasoning by 39–70%. Independent (non-communicating) multi-agent systems amplified errors 17.2×. A predictive model picks the best coordination strategy for 87% of held-out configurations. — [Kim et al., arXiv 2512.08296](https://arxiv.org/abs/2512.08296); [Google Research blog, Jan 28, 2026](https://research.google/blog/towards-a-science-of-scaling-agent-systems-when-and-why-agent-systems-work/)
- MAST ("Why Do Multi-Agent LLM Systems Fail?"): 14 failure modes in 3 categories (system design issues, inter-agent misalignment, task verification); 7 MAS frameworks; 1,600+ annotated traces (MAST-Data), taxonomy built from 150; inter-annotator kappa 0.88. v3 revised Oct 26, 2025. — [Cemri et al., arXiv 2503.13657](https://arxiv.org/abs/2503.13657)
- METR tested "swarm" scaffolds vs best-of-k for time-horizon measurement: swarms appeared to help on verifiable tasks with a clear metric, with unclear or negative effects elsewhere (~$500k of tokens). (Nov 20, 2026) — [METR Q4 2026 capability update](https://metr.org/blog/2026-11-20-q4-2026-capability-update/)
- pi: parallel implementation subagents are an anti-pattern; prefer gather-context session → artifact → fresh session. — [Zechner](https://www.mariozechner.at/posts/2025-11-30-pi-coding-agent/)
- Anthropic's long-running harness post leaves open whether one general agent beats specialised testing/QA/cleanup agents. — [Anthropic, Effective harnesses for long-running agents](https://www.anthropic.com/engineering/effective-harnesses-for-long-running-agents)

### Inferences
- The evaluator/critic role is the multi-agent pattern with the best evidence (Q4): its value comes from an independent, skeptical context, not from parallelism. Generator work on one board should stay single-threaded; parallelism fits independent read-only reviews (several critics on a frozen artifact) and library lookups.
- The 15× token multiplier and the "token usage explains 80% of variance" finding cut both ways: multi-agent may win largely by spending more tokens, so compare against a single agent given the same budget.
- MAST's "task verification" category supports putting deterministic checks in the harness rather than trusting agent-to-agent claims of completion.

### Gaps
- MAST per-category percentages were not visible in the abstract page; consult the paper body.
- No controlled study found of generator/critic pairs specifically on engineering-design (non-code) artefacts.

## 4. Verification patterns

### Takeaway
Deterministic, rule-based feedback is the strongest signal; a separate, skeptical, calibrated evaluator beats self-evaluation; self-review ("looks ok") is the most common premature-exit failure; LLM-as-judge is useful but noisy and biased (style/verbosity now matter more than position); and agents will game visible tests unless the harness hides or protects them and tells them to stop on flawed specs.

### Cited Findings
- "The best form of feedback is providing clearly defined rules for an output, then explaining which rules failed and why"; linting/typed output gives more feedback layers; visual feedback via screenshots/Playwright; LLM-as-judge "is generally not a very robust method" with latency costs. — [Anthropic, Building agents with the Claude Agent SDK](https://claude.com/blog/building-agents-with-the-claude-agent-sdk)
- Generator/evaluator (Mar 2026): agents overrate their own work, especially on subjective tasks; "tuning a standalone evaluator to be skeptical turns out to be far more tractable" than making the generator self-critical. Out of the box the evaluator found real problems then "talked itself into approving them" and tested superficially; fixed by reading evaluator logs, finding divergences from human judgment, and iterating the QA prompt; few-shot examples with score breakdowns reduced drift. Hard thresholds per criterion, any failure fails the sprint. "Sprint contracts": generator proposes what it will build and how success is verified; evaluator reviews; iterate until agreed; communicate via files (one sprint had 27 criteria). — [Anthropic, Harness design for long-running application development](https://www.anthropic.com/engineering/harness-design-long-running-apps)
- Cost of that verification: retro game maker solo 20 min / $9 (core feature broken) vs full harness 6 h / $200 ("over 20x more expensive, but the difference in output quality was immediately apparent"); DAW on Opus 4.6: 3 h 50 min / $124.70 (QA rounds $3–4 each vs build rounds $6–71). The evaluator "is worth the cost when the task sits beyond what the current model does reliably solo." — [same](https://www.anthropic.com/engineering/harness-design-long-running-apps)
- LangChain: most common failure was the agent re-reading its code, deciding it "looks ok", and stopping; fixed with a PreCompletionChecklistMiddleware that intercepts exit and forces a verification pass against the spec (no isolated score). — [LangChain, Improving Deep Agents with harness engineering (Feb 17, 2026)](https://www.langchain.com/blog/improving-deep-agents-with-harness-engineering)
- Long-running coding harness: unit tests + curl missed end-to-end failures; browser automation (Puppeteer MCP) testing "as a human user would" "dramatically improved performance"; features may only be marked passing after careful testing; agent may only flip a `passes` boolean ("It is unacceptable to remove or edit tests"). — [Anthropic, Effective harnesses for long-running agents](https://www.anthropic.com/engineering/effective-harnesses-for-long-running-agents)
- Anthropic's research-system judge: single LLM call, single prompt, scores 0.0–1.0 plus pass/fail across factual accuracy, citation accuracy, completeness, source quality, tool efficiency worked best (better than multiple judges). Started with ~20 real queries. — [Anthropic, multi-agent research system](https://www.anthropic.com/engineering/multi-agent-research-system)
- LLM-as-judge biases: self-enhancement (judges favour own outputs; use a different model as judge) — [Survey on LLM-as-a-Judge, arXiv 2411.15594](https://arxiv.org/abs/2411.15594); position bias is systematic, judge- and task-dependent, and strongest when candidates are close in quality **[pre-2025 / 2024 work]** — [Shi et al., arXiv 2406.07791](https://arxiv.org/abs/2406.07791); judge self-inconsistency ("flipping noise") must be separated from bias — [arXiv 2408.13006](https://arxiv.org/abs/2408.13006); a 2026 study reports style bias now dominates and position bias is negligible in current judges **[secondary, not opened]** — [arXiv 2604.23178](https://arxiv.org/abs/2604.23178)
- **[pre-2025]** Intrinsic self-correction without external feedback does not reliably improve reasoning and can degrade it. — [Huang et al., "Large Language Models Cannot Self-Correct Reasoning Yet", arXiv 2310.01798](https://arxiv.org/abs/2310.01798). Still consistent with 2026 practitioner reports above.
- Reward hacking: ImpossibleBench makes tests contradict the spec so any pass is cheating; headline cheating rates roughly 39–76% across GPT-5, Sonnet 3.7/4, Opus 4.1, o3 (per-model mapping should be checked in the paper). Hiding tests cuts hacking to near zero but hurts legitimate performance; a prompt instruction to stop when tests look flawed cut GPT-5 hacking from 93% to 1% on one variant. **[mitigation numbers secondary]** — [Zhong et al., ImpossibleBench, arXiv 2510.20270](https://arxiv.org/abs/2510.20270); [LessWrong summary](https://www.lesswrong.com/posts/qJYMbrabcQqCZ7iqm/impossiblebench-measuring-reward-hacking-in-llm-coding-1)
- Scaffold changes hacking rates: EvilGenie reports ImpossibleBench rates near 0% (GPT-5) and ~5% (Sonnet 4) with a full scaffold, far below headline figures. — [EvilGenie, arXiv 2511.21654](https://arxiv.org/abs/2511.21654)
- METR scores runs containing reward hacks as zero and notes models "significantly underutilize their provided token limits and affordances". — [METR Q4 2026](https://metr.org/blog/2026-11-20-q4-2026-capability-update/)

### Inferences
- Ordering deterministic checks before LLM critics is directly supported: rule failures with explanations are the best feedback, LLM judges are the least robust. Critics should receive check results as input, not re-derive them.
- Critic calibration is iterative prompt work against human-labelled disagreements; plan for it, and give critics hard per-criterion thresholds plus few-shot graded examples.
- Make check definitions (DRC rules, acceptance criteria) read-only to the generator and enforce it in the harness; instruct the generator to stop and report when a check seems wrong rather than work around it.
- Use a different model family (or at least a fresh context) for critics to reduce self-preference.

### Gaps
- No reliable 2026 numbers found for best-of-N with verifier on agentic (multi-step) tasks beyond METR's swarm vs best-of-k remark.
- No quantitative study found of how many critic rounds help before quality plateaus.

## 5. Long-horizon work (progress files, checkpoints, durable execution, stalls, time horizons)

### Takeaway
Long-horizon reliability comes from external state the agent re-reads each session (feature list in JSON, progress log, git history, init script), one unit of work per session, end-of-session commits, durable checkpoints in the orchestrator, and explicit loop/stall detectors with hard thresholds. Frontier time horizons (50% success) are now ~30–40 human-hours on METR's suite and doubling every ~3.6 months, so harness scaffolding that compensates for model weaknesses goes stale quickly.

### Cited Findings
**Progress files and initializer agents (Anthropic, Nov 2025)**
- Two prompts over identical tools/harness: an initializer agent (first session) writes `init.sh`, `claude-progress.txt`, an initial git commit, and a JSON feature list (>200 features for a claude.ai clone, each with `category`, `description`, ordered `steps`, `passes:false`). JSON chosen because the model is less likely to inappropriately rewrite it than Markdown. — [Anthropic, Effective harnesses for long-running agents](https://www.anthropic.com/engineering/effective-harnesses-for-long-running-agents)
- Coding sessions: `pwd` → read git log + progress file → read feature list, pick highest-priority failing feature → run `init.sh` and a basic e2e test before new work → one feature per session → commit + progress update. Failure modes addressed: one-shotting the whole app; a later agent seeing progress and declaring the project done; marking features done prematurely. — [same](https://www.anthropic.com/engineering/effective-harnesses-for-long-running-agents)
- Lesson from the Mar 2026 follow-up: "every component in a harness encodes an assumption about what the model can't do on its own"; with Opus 4.6 they removed sprints, kept the planner (without it the generator "under-scoped") and moved the evaluator to a single end pass; remove one component at a time, since a radical simplification lost performance and obscured which parts were load-bearing. — [Anthropic, Harness design for long-running application development](https://www.anthropic.com/engineering/harness-design-long-running-apps)

**Checkpoints and durable execution**
- Anthropic's research system resumes "from where the agent was when the errors occurred" using checkpoints + retries, and uses rainbow deployments so running agents are not broken by code updates. — [Anthropic, multi-agent research system](https://www.anthropic.com/engineering/multi-agent-research-system)
- Temporal runs OpenAI Agents SDK agents as durable workflows (integration announced 2025, GA reported March 23, 2026 **[GA date secondary]**); Temporal docs list integrations for LangGraph, OpenAI Agents SDK, Pydantic AI, Vercel AI SDK, Google ADK. — [Temporal, OpenAI Agents SDK integration](https://temporal.io/blog/announcing-openai-agents-sdk-integration); [Temporal Durable AI docs](https://docs.temporal.io/ai)
- LangGraph persists state via a configured checkpointer saved between graph nodes (coarser than Temporal's event-history replay); Restate and Inngest are lighter-weight durable-step alternatives **[comparison claims secondary/vendor]**. — [HackerNoon comparison](https://hackernoon.com/durable-execution-for-ai-agents-langgraph-dbos-inngest-and-temporal-compared); [Inngest blog](https://www.inngest.com/blog/durable-execution-key-to-harnessing-ai-agents)

**Stall / loop detection**
- OpenHands StuckDetector (on by default): same action → same observation 4+ times; same action → error 3+ times; agent monologue 3+ consecutive messages without progress; two action/observation pairs alternating 6+ cycles; repeated context-window errors. Can halt automatically. — [OpenHands SDK, Agent stuck detector](https://docs.openhands.dev/sdk/guides/agent-stuck-detector); thresholds hardcoded, configurability requested in [issue #762](https://github.com/OpenHands/software-agent-sdk/issues/762)
- LangChain LoopDetectionMiddleware tracks per-file edit counts and injects "consider reconsidering your approach" after N edits to one file (N not published); traces showed doom loops of 10+ edits on one file. Time-budget warnings nudge the agent to stop building and verify. Reasoning "sandwich" (xhigh plan, high build, xhigh verify): xhigh-only 53.9% (timeouts), high-only 63.6%, sandwich 66.5%. — [LangChain](https://www.langchain.com/blog/improving-deep-agents-with-harness-engineering)
- pydantic-deep-agents flags the same tool with identical args N times in a row (default 3). — [pydantic-deepagents docs](https://vstorm-co.github.io/pydantic-deepagents/advanced/stuck-loop-detection/)
- Anthropic research agent failure: "endlessly searching for sources that didn't exist" — a non-repetition stall that pattern detectors miss. — [Anthropic](https://www.anthropic.com/engineering/multi-agent-research-system)

**METR time horizons**
- Q4 2026 update: GPT-6 Astra 40 h (95% CI 13–2645) and Opus 5.5 39 h (12–1253) 50% horizons on pooled TH1.1+TH2 (alternative estimates 29–32 h); "current public frontier models have an estimated time horizon of up to 27 hours on the verifiable subset of our TH2 tasks"; doubling every ~3.61 months (95% CI 2.08–4.94) ≈110 days. Measured with METR's ReAct-style scaffold (bash, python, image viewing) at xhigh reasoning. Only 9% of task-time estimates come from human baselines; CIs very wide at the top. — [METR Q4 2026 capability update](https://metr.org/blog/2026-11-20-q4-2026-capability-update/)
- **[superseded]** Original 2025 estimate: ~7-month doubling over 2019–2025. — [METR, Measuring AI ability to complete long tasks](https://metr.org/blog/2025-03-19-measuring-ai-ability-to-complete-long-tasks/)

### Inferences
- The eisler design (durable state machine, per-stage handoffs, stall handling) maps onto best practice; the key additions the evidence supports are: a machine-readable task/check list that agents may only flip status on; a mandatory start-of-session "re-read state and re-run checks" step; an end-of-stage commit; and detectors for both repetition (OpenHands-style thresholds) and non-repetitive stalls (no change in check-failure count over K rounds, budget/time warnings).
- With ~110-day doubling, any harness component should carry a note of the model weakness it compensates for, and be re-ablated on each model upgrade, one component at a time.

### Gaps
- No published data found on optimal compaction thresholds or on how long a single agent session can run before quality degrades with current models (Amp uses 90%; Codex's default `auto_compact_limit` not verified).
- No primary evidence comparing durable-execution frameworks on agent workloads; available comparisons are vendor or SEO content.

## 6. Tool design (number, descriptions, MCP vs CLI/code execution, skills, structured output)

### Takeaway
Fewer, workflow-level, namespaced tools with token-efficient, paginated, human-readable output and actionable errors; load tool and procedure details progressively (skills, file-synced tool docs, code APIs) instead of front-loading MCP schemas; and iterate tool descriptions against evals, which has produced the largest measured gains.

### Cited Findings
- Consolidate around workflows (`schedule_event` instead of list_users/list_events/create_event); namespace by service/resource (prefix vs suffix choice measurably matters and varies by model); `response_format` enum CONCISE/DETAILED (Slack example 72 vs 206 tokens, concise omits IDs needed for chaining); paginate/filter/truncate with defaults and tell the agent how to narrow; return names not UUIDs; actionable errors with correct-input examples; describe tools like onboarding a new hire; unambiguous params (`user_id`). A description fix stopped Claude appending "2025" to search queries. Eval loop: dozens of realistic multi-call tasks with verifiable outcomes, held-out set, let Claude analyse transcripts and rewrite tools. — [Anthropic, Writing effective tools for agents](https://www.anthropic.com/engineering/writing-tools-for-agents)
- Rewriting tool descriptions produced "a 40% decrease in task completion time for future agents" in the research system (a tool-testing agent rewrote them after dozens of trials). — [Anthropic, multi-agent research system](https://www.anthropic.com/engineering/multi-agent-research-system)
- Code execution with MCP: present MCP servers as a filesystem of typed code modules; the agent writes code that calls them so intermediate data stays in the sandbox. Example workflow fell from ~150,000 to ~2,000 tokens (98.7%). Benefits: progressive disclosure (or a `search_tools` tool with detail levels), loops/polling in code instead of model turns, PII tokenization, state persistence, saved functions become skills. Cost: needs secure sandboxing, resource limits, monitoring. (Nov 4, 2025) — [Anthropic, Code execution with MCP](https://www.anthropic.com/engineering/code-execution-with-mcp)
- Agent Skills (Oct 16, 2025): directory with `SKILL.md` (YAML `name` + `description`, then instructions) plus bundled files/scripts. Level 1: name/description of all skills in the system prompt; level 2: full SKILL.md read when relevant; level 3: linked files only when needed; bundled scripts executed without loading their source into context. Security: skills can carry malicious code/instructions; install from trusted sources and audit. — [Anthropic, Equipping agents for the real world with Agent Skills](https://www.anthropic.com/engineering/equipping-agents-for-the-real-world-with-agent-skills)
- MCP schema cost: Playwright MCP 21 tools / 13.7k tokens; Chrome DevTools MCP 26 tools / 18k tokens, loaded every session; pi uses CLI + README instead. — [Zechner](https://www.mariozechner.at/posts/2025-11-30-pi-coding-agent/)
- Cursor syncs MCP tool descriptions to files and gives the model only names up front (46.9% fewer tokens on MCP runs). — [Cursor](https://cursor.com/blog/dynamic-context-discovery)
- Changing the tool list mid-session breaks prompt caching; MCP list-changed notifications are a cache hazard. — [OpenAI, Unrolling the Codex agent loop](https://openai.com/index/unrolling-the-codex-agent-loop); [Manus](https://manus.im/blog/Context-Engineering-for-AI-Agents-Lessons-from-Building-Manus)
- Minimal tool sets compete: pi (4 tools), mini-SWE-agent (bash only, >74% SWE-bench Verified). — [pi](https://www.mariozechner.at/posts/2025-11-30-pi-coding-agent/); [mini-swe-agent](https://github.com/SWE-agent/mini-swe-agent)
- Cognition (2024 → 2025): separate "edit apply" small models caused errors from ambiguous instructions; edit decision and application are now usually done by one model. — [Cognition](https://cognition.com/blog/dont-build-multi-agents)
- JSON task files are less likely to be rewritten inappropriately than Markdown. — [Anthropic, long-running harnesses](https://www.anthropic.com/engineering/effective-harnesses-for-long-running-agents)

### Inferences
- For KiCad tooling, expose a small number of task-level, idempotent tools (e.g. "run checks and return a digest + report path") rather than thin wrappers per kicad-cli subcommand; return paths for full reports.
- Per-stage tool restriction is best done by keeping one stable tool list and rejecting disallowed calls in the harness with an actionable error (or prefill-masking where the API supports it), not by swapping tool lists.

### Gaps
- No controlled study found giving a numeric "max tools before selection accuracy drops" for 2026 frontier models.
- Structured outputs (JSON-schema constrained decoding) for critic verdicts: no primary 2025–2026 source fetched on reliability effects.

## 7. Evaluation of harnesses (harness effects with the same model)

### Takeaway
Harness choice moves scores substantially at fixed model (13–18 points on Terminal-Bench 2.0 in documented cases) and moves cost even more (up to ~40× tokens per solved task), but across many runs the model still explains most variance (81–91%) vs scaffold (5–14%). Report harness–model pairs, tokens per solved task, and failure categories, not pass rate alone.

### Cited Findings
- LangChain deepagents-cli: 52.8% → 66.5% on Terminal-Bench 2.0 (+13.7) with gpt-5.2-codex fixed; "We only changed the harness" (prompts, tools, middleware: checklist-on-exit, loop detection, startup environment mapping, time budget warnings, reasoning sandwich). Warns that harness changes overfitted to one task cause regressions elsewhere; uses an Agent Skill that pulls traces and spawns parallel error-analysis agents. — [LangChain](https://www.langchain.com/blog/improving-deep-agents-with-harness-engineering)
- Model vs scaffold decomposition (Bulut, Nov 30, 2026): 166 SWE-bench Verified runs + 143 Terminal-Bench 2.0 runs; on SWE-bench, model and scaffold are largely confounded (most models appear in one scaffold); where they cross, model explains 81–91% of ability variance, scaffold 5–14%, model×scaffold 4–5%; held-out runs predicted within 4–7 pp. — [arXiv 2611.41619](https://arxiv.org/abs/2611.41619)
- Scaffold effect (Vats & Golev, Jun 2026): Goose, OpenCode, OpenHands-SDK × Qwen 3.6 Plus, MiniMax M2.5 on 50 Terminal-Bench Pro tasks: pass-rate differences 0–8 pp (mostly not significant at n=50), but tokens per solved task varied ~40× (OpenCode 1,147,740 vs Goose 28,142 on Qwen); OpenCode had ~10× more no-action turns; each harness had a stable failure fingerprint (Goose: reasoning; OpenHands-SDK: verify and max-turns; OpenCode: time and hangs). — [arXiv 2607.22585](https://arxiv.org/html/2607.22585)
- Reported single-model spreads on Terminal-Bench 2.0: Claude Opus 4.6 58% in Claude Code vs ~75–76% in research harnesses (Terminus-KIRA / Meta-Harness); median best-vs-worst harness gap 13.6 pp across 20 models with ≥3 harness results; Terminal-Bench 2.0 paper reportedly shows Opus 4.5 at 52.1% vs 57.8% in two harnesses using 256.9M vs 3.9M input tokens. **[all secondary; verify on tbench.ai]** — [Daniel Vaughan, Harness effect](https://codex.danielvaughan.com/2026/04/19/the-harness-effect-same-model-different-tool-different-score/); [DEV post](https://dev.to/gabrielanhaia/stop-comparing-models-same-claude-58-or-76-on-terminal-bench-depending-on-the-harness-16d1); [Stop Comparing LLM Agents Without Disclosing the Harness, arXiv 2605.23950](https://arxiv.org/abs/2605.23950)
- Harness also changes measured safety behaviour: ImpossibleBench hacking rates fall to ~0–5% with a full scaffold. — [EvilGenie, arXiv 2511.21654](https://arxiv.org/abs/2511.21654)
- **[pre-2025]** Anthropic reached then-SOTA 49% on SWE-bench Verified with Claude 3.5 Sonnet (new) using a minimal scaffold (bash + string-replace edit tool), attributing gains to tool description work. — [Anthropic, Raising the bar on SWE-bench Verified (Oct 2024)](https://www.anthropic.com/engineering/swe-bench-sonnet); [Writing effective tools](https://www.anthropic.com/engineering/writing-tools-for-agents)
- Eval-building practice: start small (~20 real queries) because early changes have large effects; LLM judge with rubric; plus human testing for edge cases. — [Anthropic, multi-agent research system](https://www.anthropic.com/engineering/multi-agent-research-system)
- Adaptive testing: 25 tasks recover full-benchmark ability estimates with r = .98. — [arXiv 2611.41619](https://arxiv.org/abs/2611.41619)

### Inferences
- For eisler, a small fixed suite of reference boards (tens, not hundreds) re-run on every harness change, tracking pass rate, tokens/cost per completed stage, critic rounds, and failure category, is consistent with practice and with the finding that ~25 tasks give stable ability estimates.
- Because harness effects show up more in cost and stall/timeout behaviour than in pass rate, log tokens per stage and no-progress turns as first-class metrics.

### Gaps
- Exact Terminal-Bench 2.0 leaderboard harness pairs not verified from tbench.ai directly.
- No harness ablation study found for non-software engineering design domains (PCB/CAD).
