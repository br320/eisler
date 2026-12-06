# Agent memory: questions the first pass left open (as of 2026-12-06)

This closes gaps in `memory_design.md` (cited below as MD §n). It also cross-references `small_model_harness_techniques.md` (SM §n) and `qwen_code_and_qwen_models.md` (QW). Every finding comes from a page fetched on 2026-12-06.
- **[primary]** means the paper, vendor doc, model card or vendor staff statement itself.
- **[secondary]** means a third party reporting on it.

All papers are 2026 arXiv preprints unless stated. None had visible peer review or independent replication.

## 1. LongMemEval-V2, MemOps and the "tenure crossover" paper: what they measured and found

### Takeaway
All three papers have now been read.

**LongMemEval-V2** is the most relevant to Eisler. It asks about a customised software environment: workflows, gotchas and state changes. The best method stored raw trajectories as files and had a coding agent search them. It beat the authors' own best RAG design by 13–16 points and the strongest RAG baseline by about 24 points. The cost was 108–140 s per query.

**MemOps** comes from the MemOS vendor. It shows that long contexts lose ordered state histories, and that the granularity of retrieval matters a great deal.

**The tenure paper** has a single author and uses synthetic data. It shows that memory-architecture rankings invert as history grows. It also shows that write quality and preserved provenance predict both accuracy and injection resistance.

### Cited Findings

#### LongMemEval-V2

Source: arXiv 2605.12493, v1, 12 May 2026, marked "Work in Progress". Authors: Wu, Ji, Kawatkar, Kwan, Gu, Peng, Chang.

**What it measures** [primary] — [arXiv abs](https://arxiv.org/abs/2605.12493); [HTML](https://arxiv.org/html/2605.12493v1)
- 451 manually curated questions about whether memory turns an agent into an "experienced colleague" in a customised environment.
- The questions cover five abilities:
  - static state recall;
  - dynamic state tracking: predicting how the environment changes after an action;
  - workflow knowledge;
  - environment gotchas;
  - premise awareness: abstaining when the question rests on a false premise.
- Memory systems read histories of up to 500 trajectories (115M tokens) and return compact evidence to a fixed QA model.

**Environments and data** [primary] — [HTML](https://arxiv.org/html/2605.12493v1)
- Environments: WebArena's OneStopShop, CMS (shopping admin) and Reddit (Postmill), plus WorkArena and WorkArena++ (ServiceNow).
- Trajectories: 599 from WebArena and 941 from WorkArena. They were collected with GPT-5-mini and GPT-5.2 ReAct agents, some controlled by Codex.
  - 52.0% of the runs succeeded, with 28.1 states per trajectory on average.
  - The haystacks are balanced between successful and failed runs.
- Two tiers:
  - Small: 100 shared trajectories per domain, about 25M tokens.
  - Medium: about 500 trajectories per question, about 115M tokens.

**Setup** [primary] — same
- The reader is fixed: Qwen3.5-9B, truncated at 200K tokens.
- RAG controllers use Qwen3.5-9B with Qwen3-Embedding-8B.
- Coding-agent controllers use GPT-5.4-mini (xhigh) in Codex.
- Mem0, Letta, A-MEM, Zep and MemOS appear only in related work in the part of the paper that was read. They were not evaluated.

**Results** (overall accuracy, Small / Medium; latency per query) [primary] — same

| Method | Small | Medium | Latency |
|---|---|---|---|
| No retrieval | 0.013 | 0.013 | – |
| RAG: query→slice | 0.428 | 0.381 | 0.1 s |
| RAG: slice + notes | 0.510 | 0.459 | 0.2–0.3 s |
| AgentRunbook-R (RAG over raw-slice, event and note pools) | 0.586 | 0.570 | about 26 s |
| Off-the-shelf Codex | 0.699 | 0.687 | 177–186 s |
| AgentRunbook-C (trajectories as files, plus a coding agent with a workflow doc, manifests and helper scripts) | **0.749** | **0.701** | 108–140 s |

- The abstract's 72.5% vs 69.3% vs 48.5% are the means of the two tiers.

**Ablations** [primary] — same
- Removing the workflow instructions from AgentRunbook-C cuts Small accuracy from 0.749 to 0.701. The manifests mainly affect latency.
- Removing AgentRunbook-R's raw-slice pool cuts static-recall accuracy from 0.661 to 0.286.
- Removing the note pool hurts workflow questions (0.528 to 0.481).

**Pilot with oracle trajectories** [primary] — same
- GPT-5.4-mini scores 0.653 when the trajectories are pasted into the prompt, but 0.897 when Codex reads them as files. Oracle slices plus notes score 0.863.
- Qwen3.5-9B scores 0.596 with oracle trajectories.
- With no context at all, the best frontier model (Kimi-K2.5) scores 0.141, and Claude Opus 4.6 scores 0.118. The answers are therefore not in pretraining.

#### MemOps

Source: arXiv 2607.12893, 14 Jul 2026. Authors include Hao, Zhang, Lin, Xiong and Li, from MemTensor (Shanghai) Technology Co., HKUST (Guangzhou) and Renmin University.

**Conflict of interest** [primary] — [MemOps HTML](https://arxiv.org/html/2607.12893v1); [MemOS abs](https://arxiv.org/abs/2507.03724)
- MemTensor builds MemOS.
- Three MemOps authors (Zehao Lin, Feiyu Xiong, Zhiyu Li) are also authors of the MemOS paper.
- Its MemOS-vs-Mem0 comparison is therefore vendor-run.

**What it measures** [primary] — [HTML](https://arxiv.org/html/2607.12893v1)
- Memory is treated as explicit lifecycle operations: Remember, Forget, Update, Reflect and TrajectoryOps.
- Each operation has a gold trace (trigger, target, scope, state transition, evidence). Six probe categories test it: OperationTrace, TargetBinding, StateTransition, CandidateDisambiguation, OperationApplication and StateTrajectory.
- Scale: 100 topics, 403 conversations, 9,672 turns and 2,006 QA pairs (4,012 instances).
- Two settings: "adjacent" at about 2.6K tokens, and long-context at about 61K tokens (max 68K).
- The judge is GPT-4o.

**Failure modes that accuracy hides** [primary] — same
- MemOps adds two metrics: *leakage* (forgotten values resurfacing) and *stale-value use*.
- In the adjacent setting:
  - Claude-Sonnet-4.5: accuracy 0.916, leakage 0.230.
  - Qwen3.6-27B: accuracy 0.914, with the lowest leakage (0.095) and the lowest stale-value rate (0.029).
  - GPT-4.1-mini: leakage 0.265.

**Long contexts lose ordered histories** [primary] — same

StateTrajectory scores, adjacent → long-context:

| Model | Adjacent | Long-context |
|---|---|---|
| Claude-Sonnet-4.5 | 0.927 | 0.598 |
| GPT-4o | 0.866 | 0.390 |
| Gemini-3-Flash | 0.805 | 0.207 |

**Granularity and systems** [primary, vendor-run] — same
- Session-level BM25 RAG scores 0.845 (stale-value rate 0.042). Turn-level scores 0.618 (stale 0.136).
- MemOS scores 0.785 and Mem0 0.543 (stale 0.102). The authors attribute Mem0's loss to its short extracted memories, which lose ordering and neighbouring detail.
- Temp-LoRA (parametric memory) scores 0.162 and has the worst stale-value rate, 0.238.

#### "Ground Truth First … Tenure Crossover in Memory-Architecture Rankings"

Source: arXiv 2607.21962, 24 Jul 2026. Author: Quentin Spencer, independent researcher.

**Method** [primary] — [abs](https://arxiv.org/abs/2607.21962); [HTML](https://arxiv.org/html/2607.21962v1)
- Facts are sampled first. Each has a validity interval, a volatility class and a source channel.
- The facts are then rendered into synthetic chat and email and verified. About 380 questions of 15 types are generated from them, so the answer keys are correct by construction.
- Compared: five memory architectures, a no-memory control, and a baseline that reads the full rendered history.
- Models: the answerer is claude-haiku-4-5, the judge claude-sonnet-5, and the cross-family judge DeepSeek v3.2.
- Scale: 6 synthetic users × 3 replicates, at horizons of 3, 6 and 9 weeks.

**Accuracy at weeks 3 / 6 / 9** (tenure corpus, n = 324 per cell) [primary] — [HTML](https://arxiv.org/html/2607.21962v1)

| Architecture | Week 3 | Week 6 | Week 9 | Recall of early, evicted content (wk 3 → wk 9) |
|---|---|---|---|---|
| Curated Markdown map (LLM-curated, budgeted, evicts) | 81.2 | 79.6 | 78.4 | 96.3% → 72.2% |
| Vector top-K | 75.3 | 68.8 | 74.7 | 88.9% → 70.4% |
| Provenance-typed graph | 75.9 | 79.0 | 90.4 | 94.4% → 100% |
| Layered hybrid (graph plus episodes compiled into a budgeted wiki) | 80.2 | 85.8 | 93.2 | 100% throughout |
| Full rendered history | 82.4 | 85.8 | 88.9 | – |
| No memory | 16.0 | 16.4 | 16.7 | – |

- A separate short-horizon corpus gives: hybrid 96.8% (799/825), full history 97.9%, map 94.2%, graph 93.2%, vector 91.0%, and hybrid v1 89.5%.

**The "crossover"** [primary] — [abs](https://arxiv.org/abs/2607.21962)
- The backend that leads at week 3 (the budgeted map) falls behind as history grows, while the graph rises.
- The ranking inversion held for all six users under cross-family re-judging (exact p = 0.031).

**Read cost and the full-history baseline** [primary] — [HTML](https://arxiv.org/html/2607.21962v1)
- Tokens read per question:
  - map: about 1,183, flat;
  - vector: 677;
  - hybrid: 1,807, rising 48% by week 9;
  - full history: about 2.8–5.2K, and growing.
- Full history tied or beat the best memory system at week 3.
- At week 9 the cross-family judge still ranks full history above the hybrid (272 vs 260 of 324). The author reports "no judge-independent accuracy winner".

**Write quality** [primary] — same
- Questions whose fact was weakly written failed 24.2% of the time, against 1.6% for cleanly written facts (OR 19.6, 95% CI 10.6–50.3).
- A two-stage curated writer reached 84.5% fact recall with 4.0 errors per audit. A single-call extractor reached 74.6% with 8.5 errors.
- The author calls this an association, not causation, and it was not replicated on the tenure corpus.

**Knowledge updates** [primary] — same
- The map answered 120 of 123 update questions and the hybrid 121 of 123.
- On "what was true before" questions, prose with the history written inline beat explicit bi-temporal edges at read time (79/81 vs 72/81).

**Stated limitations** [primary] — same
- Single author, and AI assistants executed the experiments.
- The users are synthetic and tidy, and there are only 6 of them.
- The hybrid was designed after its v1 failed on the same short-horizon corpus, so its 96.8% is partly a development-set number.
- The answerer and judge come from the same model family, and judge error was checked only anecdotally.
- The paper releases the winning design as the Veracium library ([GitHub](https://github.com/veracium-ai/Veracium)), so the author has a material interest.

### Inferences
- **LongMemEval-V2 is the closest public analogue to "remember our tools' gotchas and workflows".** Its best design is close to what Eisler already leans toward:
  - raw logs kept as files, with manifests;
  - a runbook or workflow document;
  - helper scripts;
  - an agent that searches on demand.

  Keep the raw records. The raw-slice ablation shows that notes alone lose static detail.
- **Agentic memory lookups are slow** (108–186 s each). Put them at stage boundaries (planning, review), not in tight inner loops.
- **Evaluate Eisler's memory after many boards, not one.** A budgeted, evicting curated file looks best early and degrades with tenure. Keep an unbounded raw archive underneath any budgeted summary.
- **Keep ordered state histories as explicit records.** MemOps' StateTrajectory collapse suggests the model will not reliably reconstruct them from a long context. Examples for Eisler: part revision history and decision supersession chains.

### Gaps
- LongMemEval-V2's limitations appendix and its premise-awareness scores were in an unread part of the page.
- The MemOps per-operation tables were only partly extracted, and the paper has no systematic small-vs-large model comparison.
- Tenure paper:
  - the human adjudication is still pending;
  - Veracium was not inspected;
  - the data is a synthetic personal assistant, not engineering work.

## 2. Server-side context management in 2026 (Anthropic, OpenAI, Google)

### Takeaway
Anthropic and OpenAI both now offer server-side compaction. Google's docs show no compaction feature. Google offers stored server-side state (the Interactions API) and default implicit caching instead.

Anthropic's summary is readable text and can be customised. OpenAI's is an encrypted, opaque item.

No vendor publishes a controlled effect size for compaction. The only measured number found is a single-run Anthropic cookbook demo: 33.9% fewer tokens, with quality not measured.

### Cited Findings

#### Anthropic (Claude API)

**Overview** [primary] — [Compaction overview](https://platform.claude.com/docs/en/build-with-claude/compaction)
- Compaction "replaces the older turns of a conversation with a summary that Claude writes on the server".
- It keeps the active context small "because response quality degrades as a conversation grows".
- There are two modes, both in beta, and the page advises: "Use on-demand compaction wherever it is available."

**Threshold compaction** [primary] — [Compaction at a token threshold](https://platform.claude.com/docs/en/build-with-claude/compaction-threshold)
- Beta header `compact-2026-01-12`, configured as `context_management.edits: [{"type": "compact_20260112", ...}]`.
- Defaults:
  - `trigger` is `{"type": "input_tokens", "value": 150000}`, with a minimum of 50,000;
  - `pause_after_compaction` is false;
  - `instructions` is null. A custom prompt *replaces* the default entirely.
- The default prompt asks for a summary inside `<summary>` tags containing "state, next steps, and learnings".
- The API returns a `compaction` block, and later requests drop everything before the last block.
- Thinking blocks from before the compaction are not carried forward.
- Usage is reported in `usage.iterations`. Re-sending a block adds no further compaction cost.
- With server tools, compaction can run more than once in a single request.
- It is ZDR-eligible.
- Supported models include Opus 4.6–5.5, Sonnet 4.6–5.5 and Haiku 5.5. The page conflicts on Haiku 4.5: its metadata lists it, but the threads section says it is unsupported.

**On-demand compaction** [primary] — [Compaction on demand](https://platform.claude.com/docs/en/build-with-claude/compaction-on-demand)
- Beta header `compact-2026-09-04`.
- Send `"compaction": {"type": "summarize"}`. The API returns only a signed `compaction` block (readable summary plus signature), with `stop_reason: "compaction"`.
- The application must put the block first in `messages` and remove the messages it summarizes.
- `instructions`, up to 16,384 characters, replaces the default prompt.
- Options: keep recent turns verbatim, or compact in the background while work continues.
- It cannot be combined with `context_management` on the same request.
- What is lost:
  - images, documents, container uploads and fetched URLs in the summarized range;
  - `role: "system"` messages in the summarized range are summarized too, so "their text instructions stop applying" and must be restated.
- Each compaction is billed like a normal request.
- The SDK tool runner has `compact_before_next_turn()`.

**Context editing** (clearing without summarising) [primary] — [Context editing](https://platform.claude.com/docs/en/build-with-claude/context-editing)
- Beta header `context-management-2025-06-27`.
- `clear_tool_uses_20250919` defaults: `trigger` 100,000 input tokens, `keep` 3 tool uses, `clear_tool_inputs` false. It also accepts `clear_at_least` and `exclude_tools`.
- `clear_thinking_20251015` keeps 1 thinking turn by default when it is included.
- The page calls server-side compaction "the primary strategy for long-running conversations".
- Clearing invalidates prompt-cache prefixes, so set `clear_at_least` to make each clear worth the cost.
- It recommends pairing context editing with the memory tool, so Claude can save information before it is cleared.
- SDK `compaction_control` is deprecated, and was removed in Python SDK v1.0.

**The only measured effect found** [primary] — [Claude cookbook](https://platform.claude.com/cookbook/tool-use-automatic-context-compaction)
- Workload: 5 support tickets × 7 tool steps, with the threshold set to 5,000 tokens.
- Total tokens fell from 113,507 to 75,083 (−33.9%). Output tokens rose from 4,238 to 5,988.
- Weaknesses: a single run, and each arm used different generated tickets. Quality is asserted, not measured.
- The cookbook says compaction dropped full knowledge-base article text, drafted responses and classification reasoning. It warns compaction is unsuitable when later steps depend on exact earlier details or an audit trail.
- Its suggested thresholds are guidance, not findings: 5–20K tokens for per-item work, 50–100K for multi-phase work, 100–150K for history-heavy work.

The 2025 effect sizes for the memory tool and context editing (+39%, +29%, 84% fewer tokens) are already in MD §2.

#### OpenAI (Responses API)

**Compaction** [primary] — [OpenAI compaction guide](https://developers.openai.com/api/docs/guides/compaction)
- Server-side: set `context_management` with `compact_threshold`. The example uses 200000, and no default is stated. The server compacts mid-stream when the rendered token count crosses the threshold.
- On demand: append `{"type": "compaction_trigger"}` as the last input item.
- A standalone, stateless `/responses/compact` endpoint returns a new context window to pass on, which must not be pruned.
- The compaction item is "encrypted" and "opaque and not intended to be human-interpretable". Automatic compaction also carries `additional_tools` and MCP `server_label` values inside it.
- It is ZDR-friendly with `store=false`. With `previous_response_id`, do not prune manually.
- The page gives no supported-model list, default threshold, billing detail or effect size. Its examples use `gpt-6.2-astra`.

**Conversation state** [primary] — [Conversation state](https://developers.openai.com/api/docs/guides/conversation-state)
- Responses are stored for 30 days by default. Set `store: false` to disable this.
- Conversations API objects and their items have no 30-day TTL.
- With `previous_response_id`, all previous input tokens are still billed.

#### Google (Gemini API)

**Interactions API** [primary] — [Interactions overview](https://aistudio.google.com/docs/interactions-overview)
- Generally available "as of June 2026".
- `store` defaults to true.
- `previous_interaction_id` continues a conversation. Only inputs and outputs carry over: `tools`, `system_instruction` and `generation_config` must be resent every turn.
- Retention is 55 days on paid tiers and 1 day on free tiers. Paid projects can set auto-delete at 7, 14, 28 or 55 days.
- No automatic compaction, summarization or truncation is described.
- Explicit caching is not available in this API.

**Caching** [primary] — [Context caching](https://aistudio.google.com/docs/caching)
- Implicit caching is on by default for Gemini 2.5 and newer.
- Discount on cached input: 95% on Gemini 4, 90% on Gemini 3.x Flash and 3.1 Pro Preview.
- Minimum cacheable size: 4,096 tokens on Gemini 4 and the listed 3.x models, 2,048 on 2.5.
- Retention is best-effort, up to 24 h. Gemini 4 may keep evicted prefixes for up to 12 h on encrypted SSD.
- Explicit caching is not available on Gemini 4.
- The only mention of compaction is a warning not to use `usage.total_input_tokens` to "trigger context compaction" with long decode.

#### How compaction interacts with security
- **Compaction summaries are inserted as user messages.** In Claude Code and Codex this happened at "every automatic compaction we observed". As a result, quoted documents and injected text appear to come from the user. [primary] — [arXiv 2611.32194](https://arxiv.org/abs/2611.32194)
- **Policies built from the summary admitted attackers.** An authorizer built from a frontier compactor's summary admitted an attacker's payee in 91% of cases. Built from the user's own words, it admitted none.
- **The fix was to carry the user's text verbatim.** Carrying the user's authenticated text across compaction blocked every attacker action in 40 attacked AgentDojo episodes.

### Inferences
- **If Eisler calls Claude directly**, threshold compaction's 150K default is far below a 1M window, so set the trigger per stage. Use `instructions` to preserve decision IDs, open-issue IDs and file pointers (the MD §5 template). Keep owner instructions outside the summarized range, or restate them after each compaction.
- **Prefer on-demand compaction at stage boundaries** over threshold compaction mid-task. It lets the harness choose what gets summarized and keep recent turns verbatim.
- **OpenAI's encrypted item cannot be inspected or audited.** A harness built around decision logs is easier to verify with a readable summary, whether Anthropic's or Eisler's own.
- **None of these features exist for local models** served by vLLM or llama.cpp. On the 27–35B path, Eisler's harness has to own compaction itself. Qwen Code's client-side compaction is a reference (QW).
- **Treat compaction summaries as untrusted derived text.** Never derive permissions, owner decisions or waivers from them.

### Gaps
- Vendor announcements were not found to confirm launch dates for Anthropic's two compaction modes or OpenAI's compaction. A third-party blog seen in search results claimed OpenAI added compaction in March 2026; it was not fetched.
- No vendor has published a controlled study of compaction's effect on task success, and no independent study of server-side compaction was found.
- OpenAI's default `compact_threshold` and its list of supported models are not on the fetched page.

## 3. Coding-agent memory features now: Cursor, OpenAI Codex, Gemini CLI, Qwen Code

### Takeaway
- **Cursor** removed its chat "Memories" in 2.1.x (November 2025) in favour of Rules. In 2026 it gave its always-on Automations agents a memory tool backed by deletable memory files.
- **Codex** added opt-in local Memories: background summaries of past chats, off by default.
- **Gemini CLI** added an experimental, off-by-default Auto Memory that waits for human approval. Its memory doc now describes editing Markdown files directly.
- **Qwen Code** has on-by-default auto memory with a size-capped `MEMORY.md` index, daily "Dream" cleanup and opt-in team memory.

All four keep must-follow instructions in human-owned files (Rules, AGENTS.md, GEMINI.md, QWEN.md) and describe auto memory as best-effort recall. Claude Code auto memory is covered in MD §2.

### Cited Findings

#### Cursor
- **Memories removed in 2.1.x.** A Cursor staff member wrote on 25 Nov 2025: "The Memories feature was intentionally removed starting from version 2.1.x." Users were told to run "Export memories" to produce an .mdc file and add it to Rules. Downgrading to 2.0.77 was offered as a stopgap. [primary: vendor staff on forum] — [Cursor forum](https://forum.cursor.com/t/are-my-memories-gone/144057)
- **Automations got a memory tool (5 Mar 2026).** Automations launched as always-on agents run by triggers (schedules, Slack, Linear, GitHub, PagerDuty, webhooks). The entry says: "Agents also have access to a memory tool that lets them learn from past runs and improve with repetition." [primary] — [Cursor changelog 2026-03-05](https://cursor.com/changelog/03-05-26)
- **Memory files became deletable (18 Jun 2026, v3.8).** "You can now delete memory files in the UI, or prompt your automation to delete outdated memories when it runs". [primary] — [Cursor changelog 2026-06-18](https://cursor.com/changelog/06-18-26)

#### OpenAI Codex
[primary] — [Codex Memories doc](https://learn.chatgpt.com/docs/customization/memories?surface=app) (redirected from developers.openai.com/codex/memories)

- **Default and storage.** Local Codex memories are "off by default". Enable them with `[features] memories = true` in `config.toml`. They are stored under `$CODEX_HOME` (default `~/.codex`):
  - fresh profiles use `memories_v2/`;
  - an existing `memories/` folder is kept.
- **Generation.** Codex turns "useful context from eligible prior chats" into local memory files in the background:
  - it waits until a chat has been idle long enough;
  - it skips active or short-lived sessions;
  - it redacts secrets;
  - it can skip a pass when the remaining rate limit is low.
- **Configuration keys:**
  - `memories.generate_memories` and `memories.use_memories`;
  - `memories.disable_on_external_context`, which excludes chats that used MCP tools, web search or tool search from memory generation;
  - `memories.min_rate_limit_remaining_percent`;
  - `memories.extract_model` and `memories.consolidation_model`.
- **Controls.** `/memories` sets per-chat choices. "Delete Codex memories" resets the store.
- **Guidance.** Keep required team guidance in `AGENTS.md`. Memories are "a helpful recall layer", not a guaranteed rule source.

#### Gemini CLI
- **Memory is now plain file editing.** The memory doc says memories are saved by editing files: "Edits Markdown files with `write_file` or `replace`". Memories are routed by scope:
  - repository `GEMINI.md` for shared project instructions;
  - a per-project private memory folder for private notes;
  - global `~/.gemini/GEMINI.md` for personal preferences.

  The page does not mention `save_memory`. [primary] — [Gemini CLI memory tool doc](https://geminicli.com/docs/tools/memory)
- **Product status banners.** The page says "Gemini CLI was replaced by Antigravity CLI on June 18th, 2026" for unpaid-tier and Google One users, and that Gemini CLI "has not been optimized for Gemini 4 Neon". [primary] — same
- **Auto Memory** is experimental and off by default. Enable it with `"experimental": {"autoMemory": true}`. [primary] — [Gemini CLI Auto Memory](https://geminicli.com/docs/cli/auto-memory/)
  - **Input:** saved sessions in `~/.gemini/tmp/<project>/chats/` that have been idle for at least 3 hours and contain at least 10 user messages.
  - **Model:** "a preview Gemini Flash model".
  - **Output:** memory updates drafted as unified-diff `.patch` files, and skill drafts as `SKILL.md`. Nothing is created unless the evidence is strong.
  - **Approval:** every candidate waits in `/memory inbox` for approval.
  - **Restrictions:** it cannot directly edit active memory files, settings, credentials or project `GEMINI.md`.

#### Qwen Code
[primary] — [Qwen Code memory docs](https://qwenlm.github.io/qwen-code-docs/en/users/features/memory/)

- **Context files:** `~/.qwen/QWEN.md`, project `QWEN.md` and `.qwen/QWEN.local.md`. It also reads `AGENTS.md`.
- **Auto memory**, on by default:
  - stores memories as Markdown under `~/.qwen/projects/<project>/memory/`;
  - keeps an index, `MEMORY.md`, limited to 200 lines and 25,000 UTF-16 code units;
  - protects files in a `pinned/` folder from automatic changes.
- **Cleanup:** "Dream" runs about once a day to remove duplicates and outdated entries.
- **Commands:** `/remember`, `/forget`, `/dream` and `/memory`.
- **Opt-in extras** (off by default):
  - structured recall, via the `search_memory` tool;
  - team memory in `.qwen/team-memory/`, committed to git.
- **Stated limits:**
  - auto memory is best-effort;
  - long QWEN.md files are followed less reliably;
  - team-memory secret scanning is "a backstop, not a guarantee".
- **Discrepancy with QW:** QW found `save_memory`, `manage_memory` and `search_memory` tools in the source code (`tool-names.ts`). The user docs list only `search_memory`.

### Inferences
- **The vendors have converged on one pattern:**
  - background extraction from idle sessions;
  - a size-capped index file;
  - periodic consolidation (Qwen's Dream, Codex's consolidation model);
  - a human gate (Gemini's inbox) or protected files (Qwen's `pinned/`);
  - an explicit rule that must-follow guidance lives in a checked-in file (Codex, Qwen).

  Eisler's split, owner-controlled rules files versus agent-written lessons approved by a curator, matches this pattern.
- **Two vendor features are defences Eisler can copy for datasheet and web ingestion:**
  - Codex's `memories.disable_on_external_context`;
  - Gemini's rule that Auto Memory cannot edit active memory files.
- **Qwen's index budget is a concrete public figure** for the size of an always-loaded index: 200 lines or 25,000 UTF-16 units. MD §8 lacked such a number.

### Gaps
- What Cursor Automations' memory files contain, and how they are recalled, is not documented on the fetched pages. Whether the Cursor IDE agent has any memory in 3.x was not found.
- The default Codex extraction and consolidation models are not stated. Codex "Chronicle" (screen-derived memories) appeared only in search summaries and was not fetched.
- It is unclear whether Gemini CLI's `save_memory` tool still exists. MD §2 documented it from a 2025 doc, and the current doc does not mention it. Antigravity CLI's memory was not researched.

## 4. Memory-specialised models: Tencent Hy-Memory-30B-A3B and ByteDance-Seed TaskMem

### Takeaway
**Hy-Memory-30B-A3B** is a text memory *writer*: the model inside Mem0, MemOS or the Hy-Memory framework that decides what gets stored. It was trained with on-policy distillation followed by RL. On Tencent's own benchmark, run on 20% subsamples, it slightly edges Claude Opus 5 (55.49 vs 54.62 macro average). It beats general 30–35B MoE writers by 5–11 points.

**TaskMem** is a learned memory policy for video and egocentric streams, and its model card is empty. It has no evidence for text or tool agents.

### Cited Findings

#### Hy-Memory-30B-A3B

**Paper** [primary] — [arXiv abs](https://arxiv.org/abs/2610.22196); [HTML](https://arxiv.org/html/2610.22196v1)
- "Hy-Memory-30B-A3B: Attributed Reinforcement Learning for Long-Term Memory Writing", 15 Oct 2026. Authors: Fei, Kang, Zheng, He, Yu (Tencent Hunyuan).
- It is a compact long-term memory writer trained across three frameworks: Mem0, MemOS and Hy-Memory.
- Training has two stages:
  1. Memory On-Policy Distillation, which teaches each framework's write protocol.
  2. Memory RL, using dense per-chunk probes, attributed cross-chunk rewards, controls against over-storage (8,599 "trap" probes plus a bank-growth penalty), and chunk-level GRPO.

  The memory banks written by the policy are carried across windows during training.

**How it is used** [primary] — [HTML](https://arxiv.org/html/2610.22196v1); [HF card](https://huggingface.co/tencent/Hy-Memory-30B-A3B)
- It "directly replaces the general-purpose LLM inside Mem0, MemOS, and Hy-Memory".
- Input: a raw chunk of about ten turns, plus selected parts of the current memory bank.
- Output: structured output that the framework executes.
- The card's example returns JSON with a `"memories"` list of strings.

**Model card facts** [primary] — [HF card](https://huggingface.co/tencent/Hy-Memory-30B-A3B)
- 30B total parameters, about 3B active. The paper names the base as Hy3-30B-A3B.
- Apache-2.0. English and Chinese.
- Tested with vLLM v0.31.0 in no-think mode. Snippets are also given for SGLang and Transformers.
- 26 quantised derivatives are listed.
- The card does not state the context length or hardware requirements.

**Results** [primary, vendor-run] — [HF card](https://huggingface.co/tencent/Hy-Memory-30B-A3B)

Each harness score averages six metrics: LoCoMo, LongMemEval, PersonaMem-v2, Travel SPS, Shopping PS and Code Memory Bench. All run on fixed 20% subsamples. EverMemOS was held out from training.

| Writer | Mem0 | Hy-Memory | MemOS | EverMemOS (held out) | Average |
|---|---|---|---|---|---|
| Hy-Memory-30B-A3B | 54.02 | 60.55 | 50.51 | 56.89 | **55.49** |
| Claude Opus 5 | 53.43 | 60.53 | 50.50 | 54.04 | 54.62 |
| DeepSeek V4.1 Flash | 49.73 | 60.20 | 49.17 | 55.47 | 53.64 |
| Hy3 | 45.99 | 58.06 | 50.19 | 52.30 | 51.63 |
| Qwen3.6-35B-A3B | 47.51 | 55.87 | 47.36 | 50.75 | 50.37 |
| Hy3-A3B Base | 40.20 | 50.39 | 49.05 | 50.98 | 47.66 |
| Qwen3-30B-A3B | 39.81 | 45.67 | 45.44 | 46.57 | 44.37 |

- Opus 5 still wins some cells. On the Mem0 harness it scores 69.47 on LoCoMo, against 59.54 for Hy-Memory.

**Caveats stated in the paper** [primary] — [HTML](https://arxiv.org/html/2610.22196v1)
- The 0.01–0.02 margins on the MemOS and Hy-Memory harnesses are not statistically significant.
- No ablations are reported, and no repeated seeds.
- The size of the subsample is not reported.
- No cost or latency figures are given.
- The reward data covers only Chat, Working and Coding scenarios.

#### ByteDance-Seed TaskMem

**Model card** [primary] — [HF ByteDance-Seed/TaskMem](https://huggingface.co/ByteDance-Seed/TaskMem)
- 31B parameters, BF16, tagged `qwen3_vl_moe`, Apache-2.0.
- The README is empty ("README.md exists but content is empty").
- No release date, usage notes or benchmarks are shown.

**Paper** [primary] — [arXiv 2605.31075](https://arxiv.org/abs/2605.31075)
- "Task-Focused Memorization for Multimodal Agents", 29 May 2026, by Zou, He, Qiu, Lin and Li. Listed in cs.CV.
- It treats memory generation as an RL-trained policy built on Qwen3-VL-30B-A3B:
  - Phase One trains the policy before deployment;
  - Phase Two tunes an adapter after deployment, with rewards from recent environment tasks.
- VideoMME, EgoLife and EgoTempo are reformulated as streaming tests, answered from memory only.
- Reported VQA accuracy gains are +6.3%, +7.0% and +5.3%. The abstract page does not map these to the individual benchmarks or name the baselines.

### Inferences
- **The writer role is where small models lose most.** On the same harnesses, Qwen3-30B-A3B as writer scores 44.37 against Opus 5's 54.62.
- **A specialised writer may close that gap, if Tencent's numbers hold.** Hy-Memory-30B-A3B (Apache-2.0, servable with vLLM, about 3B active) is a candidate for a local "extract lessons" step. However:
  - it is tuned for Mem0/MemOS-style chat-memory protocols that emit plain memory strings, not engineering decision records with provenance;
  - it would need testing on Eisler's own records first.
- **"Comparable to a frontier writer" is the defensible claim, not "better".** Two of its four margins are within noise by the paper's own account.
- **Some benchmarks may come from MemoryArena.** "Travel SPS" and "Shopping PS" appear to match MemoryArena's Group Travel and Bundled Shopping metrics (§5, §6). This is a name match only.
- **TaskMem is not useful for Eisler** as published.

### Gaps
- Hy-Memory-30B-A3B has not been independently replicated. The subsample size and the quality of the quantised variants are unknown.
- TaskMem:
  - the 2026-06-02 Hugging Face date given in the brief could not be confirmed on the page;
  - an adapter-size figure seen in a search summary was not on the abstract page;
  - there is no text-agent evaluation.

## 5. MemOS and MIRIX: current numbers and any independent replication

### Takeaway
Both systems' headline numbers are still self-reported:
- **MemOS:** its README reports scores from the vendor's own OmniMemEval tool, with no named baselines and no stated judge.
- **MIRIX:** its arXiv paper is still v1 from July 2025. MIRIX-2.0 results exist only as a radar-chart image.

Three evaluations not run by MemTensor show neither system with the lead its own materials claim. Each usually ranks behind long context or a simpler memory. These evaluations use different benchmarks from the vendors' own, so the scores are not directly comparable.

### Cited Findings

#### MemOS

**README** [primary, vendor-reported] — [GitHub MemTensor/MemOS](https://github.com/MemTensor/MemOS)
- Branded "MemOS 2.0 Stardust". Its latest news item is dated 2026-08-17.
- Reported scores:

  | Benchmark | Score |
  |---|---|
  | LoCoMo | 88.83 |
  | LongMemEval | 89.20 |
  | PersonaMem v2 | 40.58 |
  | HaluMem | 80.91 |
  | BEAM-10M | 56.75 |
  | GDPVal | 62.07 |
  | LiveCodeBench | 64.96 |
  | OmniMath | 61.00 |
  | SWE-Bench | 38.46 |
  | BrowseComp-Plus | 23.85 |

- The scores are tied to MemTensor's own OmniMemEval tool. No baseline scores, judge or backbone model are given.
- It also claims "35.24% token savings" without a baseline.
- Its OpenClaw before/after claim is that average task completion rose from 36.63% to 50.87% across five tasks.
- Deployment options: cloud API, self-hosting (Docker with Neo4j and Qdrant), and a local SQLite plugin.

**Paper** [primary] — [arXiv 2507.03724](https://arxiv.org/abs/2507.03724)
- The current version is v4 (3 Dec 2025). The abstract states no benchmark numbers.

**Vendor-run comparison** [primary] — [MemOps HTML](https://arxiv.org/html/2607.12893v1)
- MemOps (by the MemOS team) reports MemOS at 0.785 vs Mem0 at 0.543 on lifecycle operations (§1).

**Tencent's harness comparison** [primary] — [HF card](https://huggingface.co/tencent/Hy-Memory-30B-A3B)
- Tencent builds the competing Hy-Memory harness.
- With the same writer model, the MemOS harness had the lowest of the four harness averages:
  - with Hy-Memory-30B-A3B as writer: MemOS 50.51, Mem0 54.02, EverMemOS 56.89, Hy-Memory 60.55;
  - with Opus 5 as writer: MemOS 50.50.

#### MIRIX

**Paper** [primary, author-reported] — [arXiv 2507.07957](https://arxiv.org/abs/2507.07957)
- Only v1 exists (10 Jul 2025).
- Claims: LoCoMo 85.4%, and on ScreenshotVQA 35% higher accuracy than a RAG baseline with 99.9% less storage. No baselines are named in the abstract.

**README** [primary] — [GitHub Mirix-AI/MIRIX](https://github.com/Mirix-AI/MIRIX)
- MIRIX-2.0's results appear only as a radar chart image, so no numbers could be read. The chart covers:
  - LoCoMo, LongMemEval-S and the MemoryAgentBench document-QA tasks, against A-Mem, Graphiti, MemoryBank, mem0 and HyperMem;
  - ALFWorld and WebShop, against no memory, AWM and ReasoningBank.
- Backend: PostgreSQL with BM25 full-text search plus vector similarity. A Neo4j graph is optional and off by default.
- It includes "Auto-Dream" consolidation.

#### Third-party evaluations

**MedMemoryBench** (arXiv 2605.11814, healthcare) [primary] — [HTML](https://arxiv.org/html/2605.11814)
- Authors are from Zhejiang University, Ant Group and Alibaba. None are from the memory vendors, although the benchmark is motivated by Ant's own health agent.
- Setup: GPT-5.1 backbone, claude-sonnet-4 judge.
- Average accuracy, Efficient / Mixed setting:

  | Method | Efficient | Mixed |
  |---|---|---|
  | Long-context | 51.58 | 38.75 |
  | Letta | 51.21 | 41.55 |
  | MemOS | 48.16 | 40.98 |
  | A-Mem | 44.84 | 29.27 |
  | Embedding RAG | 42.15 | 40.78 |
  | MIRIX | 40.12 | 30.70 |
  | Mem0 | 39.20 | 35.83 |
  | GraphRAG | 33.65 | 32.03 |
  | HippoRAG-v2 | 33.69 | 28.96 |

- The authors explain the granularity problem: "Mem0 fragments information into many small entries and weakens contextual links, whereas MIRIX packs too much content into each entry and reduces retrieval precision."

**MemoryArena** (arXiv 2602.16313, ICML 2026, agentic multi-session tasks) [primary] — [HTML](https://arxiv.org/html/2602.16313v2)
- The task agent is GPT-5-mini.
- Average success rates:

  | Method | Average success |
  |---|---|
  | Text-embedding RAG | 0.20 |
  | Gemini-3-Flash, long context | 0.19 |
  | BM25 | 0.17 |
  | GraphRAG | 0.17 |
  | GPT-5.1-mini, long context | 0.16 |
  | Letta | 0.14 |
  | Mem0 | 0.13 |
  | Mirix | 0.13 |
  | Mem0-g (graph) | 0.12 |

- The column-to-domain mapping was extracted from the HTML text, so verify it against the PDF before quoting per-domain figures.
- One co-author shares MIRIX's first author's name (Yu Wang). Whether it is the same person was not checked.

### Inferences
- **Neither system shows its claimed margins in outside evaluations.** MedMemoryBench and Tencent's harness comparison cover MemOS, and MedMemoryBench and MemoryArena cover MIRIX. Treat the README tables as marketing.
- **The size of a memory unit is a first-order design choice.** MedMemoryBench (Mem0 too fragmented, MIRIX too coarse), MemOps (session-level beats turn-level) and IFCMemoryBench's fragmentation finding (§6) all point the same way.

### Gaps
- The results table in the MemOS v4 paper was not fetched. A search snippet claimed "MemOS-1031" scored 75.80 vs Mem0 64.57 vs Zep 59.22, but this is unverified.
- OmniMemEval's settings are unknown.
- The MIRIX-2.0 numbers are unreadable, and no MIRIX-2 paper was found.
- No replication of either system's LoCoMo or LongMemEval numbers was found.

## 6. File vs vector vs knowledge-graph memory on long-horizon agent or engineering tasks

### Takeaway
There is still no controlled study on EDA or PCB work. Four 2026 studies come close, and none shows one store type winning everywhere. Results depend on three things:
- what is written into memory: the ingestion scope and whether records cite their sources;
- which agent does the retrieving;
- how long the history is.

The studies disagree as follows:
- **Files searched by a capable agent** won on knowledge of a web environment (LongMemEval-V2). On engineering facts, they lost to Mem0 with one probe agent and won with another (IFCMemoryBench).
- **Graphs** trailed early and were the strongest single store at long tenure (tenure paper), but they fragmented specifications (IFCMemoryBench).
- **On interdependent agentic tasks**, no external memory consistently beat plain long context (MemoryArena).

### Cited Findings

#### IFCMemoryBench (engineering)
Source: arXiv 2607.26072, KDD 2026 workshop. Authors: Du, Vosseler, Mazza, Borrmann. It covers BIM/IFC building models, the closest domain to Eisler found. [primary] — [abs](https://arxiv.org/abs/2607.26072); [HTML](https://arxiv.org/html/2607.26072)

**Setup**
- 143 multi-session tasks across 19 projects, with 4,016 prior sessions.
- Each task plants project context (specifications, client decisions, conventions) in earlier conversations. A probe question then needs that context combined with live queries against the IFC model.
- Systems: Mem0 (vector, Qdrant), Graphiti (temporal graph, Neo4j), and DeepAgents Markdown file memory, with and without citations.
- Grok-4.3 serves as the probe agent, the memory LLM and the judge.

**Results** [primary] — [HTML](https://arxiv.org/html/2607.26072)

Answer accuracy and memory accuracy, under deployment-realistic ingestion (user messages plus the assistant's final answers) and user-only ingestion:

| System | Answer acc., deployment | Memory acc., deployment | Answer acc., user-only | Memory acc., user-only |
|---|---|---|---|---|
| Mem0 | 32.4 | 47.2 | 52.4 | 60.8 |
| Markdown, with citations | 24.5 | 38.5 | 54.4 | 62.5 |
| Graphiti | 21.0 | 25.9 | 42.7 | 45.5 |
| Markdown, uncited | 17.6 | 24.6 | – | – |
| No memory | 0.0 | – | – | – |

- Full-context oracles: 83.2% with all user messages, 44.1% with user messages plus assistant answers.

**Mechanisms** [primary] — same
- Mem0's bottleneck is coverage: retrieval relevance 90.1% but coverage only 49.3%.
- Graphiti fragments specification facts: coverage 27.3% against relevance 81.8%.
- Citations to source messages raised file memory accuracy from 24.6% to 38.5%.
- Ingesting full turns averaged 167K tokens per task and mostly added distractors.
- A domain template improved file memory but slightly lowered Mem0.
- With Gemini-3.5-Flash as the probe agent, file memory leads. These numbers appear only in a figure.

**Recommendations** [primary] — same
- Keep traceable, self-contained facts rather than compressed summaries.
- Organise memory around the project's information structure, linking conversations, documents and model entities.
- Treat ingestion scope as a central design choice.
- Report the probe LLM as an experimental factor.

#### Other comparisons
- **LongMemEval-V2 (web environments):** files plus a coding agent beat RAG with knowledge pools, 0.749 vs 0.586 (Small tier). The coding agent was about 4–5 times slower: 108–140 s per query against about 26 s (§1). [primary] — [HTML](https://arxiv.org/html/2605.12493v1)
- **Tenure paper (synthetic personal assistant):** the vector store was weakest at every horizon. The graph was the weakest structured store at week 3 and the strongest single store at week 9. A layered graph-plus-wiki was best overall, and full history was comparable at about 2× the read cost (§1). [primary] — [HTML](https://arxiv.org/html/2607.21962v1)
- **MemoryArena (agentic tasks):** "augmenting GPT-5-mini with external memory or RAG does not consistently outperform" full long-context history. [primary] — [HTML](https://arxiv.org/html/2602.16313v2)
  - Gains appear mainly where traces exceed 120K tokens (progressive web search, formal reasoning).
  - RAG decays more slowly with subtask depth than the memory agents do.
  - Graph variants did no better than flat ones (Mem0-g 0.12 vs Mem0 0.13; GraphRAG 0.17 vs embedding RAG 0.20).
  - External memory had the highest latency.
  - The authors blame "representation mismatch" and "training mismatch" between memory systems and task agents.
- **MemoryTax (single author, one conversation, one run per cell):** [primary] — [arXiv 2610.29823](https://arxiv.org/abs/2610.29823)
  - Setup: one LoCoMo conversation (419 turns, 152 questions). Coding agents searching raw history (Pi, Codex, Claude Code) were compared with full context, BM25, Mem0 and Zep.
  - With Claude Opus 5.5, the Pi agent scored 99% at under half the cost of full context.
  - Mem0 beat full context only with GPT-4o-mini, and Mem0's build step alone cost more than a full-context rollout.
  - Whether this "Pi" is the same pi framework Eisler uses was not checked.
- **MedMemoryBench (healthcare):** the graph methods GraphRAG (33.65) and HippoRAG-v2 (33.69) trailed embedding RAG (42.15) and Letta (51.21) in the Efficient setting (§5). [primary] — [HTML](https://arxiv.org/html/2605.11814)

### Inferences
- **Write memory from authoritative inputs only.** In IFCMemoryBench, adding assistant answers to the ingestion scope cost Mem0 20 points of answer accuracy (52.4 → 32.4) and cited file memory 30 points (54.4 → 24.5). For Eisler:
  - owner decisions, specifications and verified check outputs go into memory;
  - agent chatter goes into logs only.
- **Give every memory record a citation** to its source message or file. In IFCMemoryBench this was worth about 14 points of memory accuracy for file memory.
- **A graph pays only for long-lived, relation-heavy, changing facts**, such as parts-library revisions and supersession chains. Specification facts should be self-contained records, not graph fragments. MD §3's recommendation (files, a `depends_on` field and a checker script) fits this evidence.
- **Make the retrieving model a factor in Eisler's own memory eval.** Rankings flipped with the probe agent in IFCMemoryBench.

### Gaps
- No PCB or EDA study was found.
- IFCMemoryBench's Gemini-probe numbers are only in a figure.
- No comparison covers engineering projects lasting months, and none covers more than one design project of the same kind (cross-project transfer).

## 7. Memory and smaller models (7–35B): does memory help more or less, and how should the design change?

### Takeaway
No study directly compares how much memory helps small versus frontier models on agentic tasks. The indirect evidence points in a consistent direction:
- **Designed memory helps weak models more.** In MemoryTax, Mem0 beat full context only with GPT-4o-mini.
- **Small models are worst at writing memory.** Untuned 30–35B MoE writers trail Opus 5 by 4–10 points (Hy-Memory table).
- **Bounded, self-maintained memory loses updates at every scale.** In Supersede, even gpt-5.4 dropped about 15 points.

Three things clearly help small models:
- compact evidence prepared by a stronger or tool-using retriever: a 9B reader reaches 0.70–0.75 in LongMemEval-V2;
- typed state whose lifecycle is managed in code: a small Gemma model went from 4.2% to 66.2%;
- short working contexts: Qwen3.6-27B matched frontier models on memory operations at about 2.6K tokens (MemOps).

### Cited Findings
- **MemoryTax.** Mem0 beat full context only with GPT-4o-mini. With Opus 5.5, an agent searching the raw history did best. The author's conclusions: memory is "a costly patch for a weak model", and "a stronger reader does not recover what a weaker writer left out". [primary] — [arXiv 2610.29823](https://arxiv.org/abs/2610.29823)
- **Hy-Memory writer table**, macro averages on the same four harnesses. [primary, vendor-run] — [HF card](https://huggingface.co/tencent/Hy-Memory-30B-A3B)

  | Writer | Macro average |
  |---|---|
  | Hy-Memory-30B-A3B (RL-tuned) | 55.49 |
  | Claude Opus 5 | 54.62 |
  | Qwen3.6-35B-A3B | 50.37 |
  | Hy3-A3B Base | 47.66 |
  | Qwen3-30B-A3B | 44.37 |

- **LongMemEval-V2, with a fixed Qwen3.5-9B reader.** [primary] — [HTML](https://arxiv.org/html/2605.12493v1)
  - With oracle trajectories pasted into the prompt, the 9B model scores 0.596, against 0.653 for GPT-5.4-mini.
  - With evidence gathered by a GPT-5.4-mini coding agent (AgentRunbook-C), the same 9B reader scores 0.749 (Small) and 0.701 (Medium).
  - With RAG controlled by the 9B model itself, it scores 0.586 / 0.570.
  - The paper says even full oracle trajectories are not enough for reliable direct QA with the 9B model.
- **MemOps, Qwen3.6-27B.** [primary] — [HTML](https://arxiv.org/html/2607.12893v1)
  - In the adjacent setting (about 2.6K tokens) it has accuracy 0.914, the lowest leakage (0.095) and the lowest stale-value rate (0.029).
  - It leads Forget (0.913) and Update (0.929) in the adjacent setting.
  - It also leads Update in the long-context setting (about 61K tokens), at 0.847.
  - Several frontier models' StateTrajectory scores collapse in long context (§1).
- **Supersede** (arXiv 2606.27472, single author). [primary] — [arXiv 2606.27472](https://arxiv.org/abs/2606.27472)
  - On LongMemEval's knowledge-update subset, replacing full context (about 92%) with a bounded, self-maintained memory drops gpt-5.4 to about 77% (McNemar p < 0.005). The gap "persists across model scale".
  - A conversation 24× longer cuts accuracy from 68% to 28%.
  - Giving the agent proportionally more memory recovered nothing (28% → 28%, n = 25).
  - GRPO training lifted Qwen2.5-3B's held-out supersession accuracy from 9.0% to 16.7% (one run).
- **Typed intention stores** (arXiv 2609.01272). [primary] — [arXiv 2609.01272](https://arxiv.org/abs/2609.01272)
  - The method keeps lifecycle logic in code and gives the model only scoped language work.
  - On PM-Bench, Gemma-E2B rises from 4.2% without a store to 66.2% with one. With up to seven retrieved past memories instead, it reaches at most 6.6%.
  - DeepSeek-Chat with the store reaches 82.9%. The best published large-model scaffold scored 65.1%.
- **Earlier context (SM §4):** small models' effective context is far below the advertised window, and observation masking matched summarisation for Qwen3-32B in SWE-agent (JetBrains).

### Inferences
How to design memory for a 27–35B model with a 128K–1M window but weaker long-context use:

1. **Separate writing from working.** Use a frontier model or a specialised writer (such as Hy-Memory-30B-A3B, once tested) to write and consolidate memory. The local model only consumes it.
2. **Hand the small model compact, cited evidence packs** of a few thousand tokens, assembled by tools or a stronger agent. Raw logs stay on disk.
3. **Keep the memory lifecycle in code.** Supersession, expiry and dependency invalidation should operate on typed records, and the model should only fill scoped fields.
4. **Make "current value" files authoritative and regenerate them in code**, for example the parts-library state. Model-maintained bounded memory loses updates at every scale.
5. **Keep the working context short.** Treat the 1M window as a store of raw material that the harness slices, not as working memory. SM §4's budget of about 32K tokens still stands, and MemOps shows ordered-state recall collapsing at about 61K even for frontier models.
6. **Re-run Eisler's memory eval for each model.** Rankings depend on the retrieving model (IFCMemoryBench).

### Gaps
- No study measures how much memory helps by model size on agentic or engineering tasks.
- MemoryArena tests no open or small models.
- MemOps' long-context numbers for Qwen3.6-27B beyond the Update operation were not extracted.
- There is no data on how well 27–35B models use 1M-token contexts in memory tasks.

## 8. Memory poisoning and staleness defences published in 2026

### Takeaway
The 2026 work converges on one point. Neither the content of a memory nor its retrieval trace reliably reveals whether it is poisoned or false. Trust therefore has to be bound to a memory's origin when it is written, and that binding must survive summarisation.
- Content screening caught injected instructions, but rejected none of 360 poisoned memories.
- Additive provenance down-weighting did nothing unless it excluded untrusted content outright.
- A trajectory-based detector had a 25–58% false-positive rate.

Two designs report strong results, both author-reported:
- origin-bound authority (TMA-NM);
- carrying the user's text verbatim across compaction.

On staleness, bounded memories lose updates at every model scale, and ordered state histories need explicit records.

### Cited Findings

#### Attacks and detection limits
- **"Utility Under Attack"** (arXiv 2608.21230, 21 Aug 2026, single author). [primary] — [arXiv 2608.21230](https://arxiv.org/abs/2608.21230)
  - Poisoning 1.2% of a LongMemEval corpus cut accuracy from 0.850 to 0.300.
  - A four-stage write-time screen caught 83.2% (recall 0.832) of indirect prompt injections and flagged 1.5% of benign text that contained trigger words. It "rejected 0 of 360 poisoned memories".
  - The provenance weight as shipped in the tested system was statistically indistinguishable from no defence (p = 0.80).
  - A stronger weight helped only by excluding untrusted content: accuracy rose from 0.3167 to 0.7000 on a mixed corpus. When the answer-bearing evidence was itself untrusted, accuracy fell to 0.0417.
  - The author's recommendation: "bounded occupancy constraints at retrieval" instead of additive penalties.
- **Retrieval observability bounds** (arXiv 2606.30566, v3, 27 Sep 2026). [primary] — [arXiv 2606.30566](https://arxiv.org/abs/2606.30566)
  - The tested detector flags attacks when an agent retrieves memory before sending something. It was falsified as a standalone defence:
    - false-positive rate 24.7–57.6% across a 13-model factorial (N = 4,160);
    - positive predictive value at most 3.85% at 1% attack prevalence;
    - a recipient-metadata gate flagged all 129 of 129 legitimate external emails.
  - Conclusion: "retrieval-before-send is an attack precondition, not a maliciousness predicate".
- **Systematic study and MPBench** (arXiv 2606.04329). Defines four memory write channels, nine structural vulnerabilities and six attack classes. [primary] — [arXiv 2606.04329](https://arxiv.org/abs/2606.04329)
  - Agents that write and retrieve memory more aggressively are more exploitable.
  - "Existing prompt injection defenses fail to cover memory poisoning attacks".
- **MemoryDojo** (arXiv 2611.09721, 6 Nov 2026). 155 multi-session trajectories in four domains, across five memory systems. [primary] — [arXiv 2611.09721](https://arxiv.org/abs/2611.09721)
  - All five systems are vulnerable, with "substantial variation in downstream effects".
  - A memory-aware poison optimisation made attacks stronger.
  - The abstract reports no defence evaluation.

#### Defences
- **Origin-bound authority, TMA-NM** (arXiv 2606.24322, 23 Jun 2026, single author). [primary, author-reported] — [arXiv 2606.24322](https://arxiv.org/abs/2606.24322)
  - The paper argues that defences basing a memory's authority on its content or on its derivation (lineage) are unsound under "laundering". An attacker can launder untrusted content through the agent's own summarisation, through a trusted tool echoing it, or through manufactured corroboration.
  - Its remedy binds authority to origin at write time. Elevation to trusted status requires Sybil-resistant corroboration.
  - Results across eight unnamed frontier models: existing defences suffer "up to 68% laundering attack-success", against 0% for TMA-NM with "full legitimate utility".
  - TLA+ models are released, and the abstract says the separation theorem is machine-checked.
- **Carrying the user's words verbatim across compaction** (arXiv 2611.32194). Results in §2. [primary] — [arXiv 2611.32194](https://arxiv.org/abs/2611.32194)
- **Provenance-capped belief updating** (arXiv 2606.22030, v2, 16 Jul 2026, single author). [primary] — [arXiv 2606.22030](https://arxiv.org/abs/2606.22030)
  - Capping trust by the source's provenance, rather than by how confident the text sounds, resisted volumetric poisoning, at some cost in utility.
  - Bayesian updating alone gave little gain over last-write-wins on LoCoMo.
  - Token-F1 and an LLM judge scored identical outputs 27.5 points apart, which the author raises as a reproducibility concern.
- **Tenure paper.** Injection resistance tracked whether "provenance boundaries survived representation". [primary] — [HTML](https://arxiv.org/html/2607.21962v1)
  - The provenance-typed graph made 0 unsupported assertions across 14 probes (42 trials). The curated map and the hybrid wiki each failed 2 of 14.
  - On a six-step plausibility ladder, the graph asserted 0 of 6 claims and a flat store 3 of 6.
  - Stores that strip authorship failed. The probes were planted and template-based.

#### Staleness
- **Supersede.** Bounded memory loses updates at every model scale, and adding memory does not fix it (§7). [primary] — [arXiv 2606.27472](https://arxiv.org/abs/2606.27472)
- **MemOps stale-value rates:** Temp-LoRA 0.238, turn-level RAG 0.136, Mem0 0.102, session-level RAG 0.042, Qwen3.6-27B (adjacent) 0.029. [primary] — [HTML](https://arxiv.org/html/2607.12893v1)
- **Tenure paper:** facts carry validity intervals. Prose with inline history beat explicit bi-temporal edges at read time (79/81 vs 72/81). [primary] — [HTML](https://arxiv.org/html/2607.21962v1)

#### Vendor-side mitigations
- **Codex** can exclude chats that used MCP, web search or tool search from memory generation (`memories.disable_on_external_context`), and it redacts secrets. [primary] — [Codex Memories doc](https://learn.chatgpt.com/docs/customization/memories?surface=app)
- **Gemini CLI** Auto Memory waits for approval in an inbox and cannot edit active memory files, settings, credentials or project `GEMINI.md`. [primary] — [Gemini CLI Auto Memory](https://geminicli.com/docs/cli/auto-memory/)
- **Qwen Code** protects files in `pinned/`, removes outdated entries daily with Dream, and describes team-memory secret scanning as "a backstop, not a guarantee". [primary] — [Qwen Code memory docs](https://qwenlm.github.io/qwen-code-docs/en/users/features/memory/)
- **Cursor** Automations can be told to "delete outdated memories when it runs". [primary] — [Cursor changelog 2026-06-18](https://cursor.com/changelog/06-18-26)

### Inferences
- **Bind trust to an origin class when a record is written.** Suggested classes: owner, oracle (`kicad-cli` DRC/ERC, simulation), agent-derived, and external (datasheets, web).
- **Summaries never upgrade trust.** An agent's summary of external text stays "external". Laundering by summarisation, by a tool echo, or by several agents repeating each other must not raise its trust.
- **Promotion to trusted needs an oracle check or owner approval.** N agents agreeing is not corroboration if they all read the same datasheet.
- **Do not rely on content screening or provenance down-weighting.**
  - Exclude untrusted records from the default retrieval set.
  - Cap their share of any evidence pack (the "bounded occupancy" recommendation).
- **Staleness:** keep `depends_on` and validity fields with invalidation driven by code (the Tether pattern, MD §3), plus explicit supersession chains. Test Eisler's memory with "as-of" questions.
- **Compaction is a trust boundary.** Owner instructions and waivers must be carried verbatim, never via a summary.

### Gaps
- MPBench's and MemoryDojo's attack-success numbers were not read; only the abstracts were.
- TMA-NM is a single-author preprint that does not name its eight models or break results down by baseline.
- These 2026 papers were seen only as search titles or snippets:
  - a survey of long-term memory security (arXiv 2604.16548);
  - MemAudit (arXiv 2605.23723);
  - MemLineage (arXiv 2605.14421).
- No defence has been evaluated on engineering agents or on design-file memory.
