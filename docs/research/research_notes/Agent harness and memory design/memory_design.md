# Memory design for long-running LLM agents (state as of December 2026)

How these notes were checked: findings marked **[V]** were fetched or searched during this session (2026-12-06), and the figures given are the ones the source showed. Unmarked findings come from the researcher's prior reading of the cited primary source (knowledge up to mid-2026). They were not re-fetched, so treat their exact numbers as needing a spot-check before you quote them. Figures reported by vendors or by a paper's own authors are labelled as such.

## 1. Architectures: what each system stores, and how it writes, retrieves and forgets

### Takeaway
The field has converged on a small set of ideas:
- a small, always-loaded "core" memory, plus a large external store that the agent searches;
- an LLM-driven write path that extracts or consolidates memories, using ADD/UPDATE/DELETE operations or incremental "bullets" rather than rewriting everything;
- time-awareness: invalidate memories rather than delete them;
- procedural memory: skills, workflows and playbooks distilled from trajectories, preferably gated by verification.

By 2026 the leading practical systems had moved toward **git-backed Markdown files that the agent organises itself with ordinary tools** (Letta Context Repositories, Claude Code auto memory). Bespoke vector or graph stores were still the norm in personalisation products.

### Cited Findings
**MemGPT / Letta (memory hierarchy, sleep-time compute, context repositories)**
- MemGPT (Oct 2023) treats the context window like OS main memory and pages data to and from external stores: core memory (in-context, editable blocks), recall memory (searchable conversation history) and archival memory (a vector store). The agent manages its own memory through function calls. — [Packer et al., arXiv 2310.08560](https://arxiv.org/abs/2310.08560)
- Sleep-time compute (Apr 2025): the agent "thinks offline" about the context between queries. On Stateful GSM-Symbolic and Stateful AIME this cuts the test-time compute needed for the same accuracy by about 5×. Scaling sleep-time compute raised accuracy by up to about 13% and 18% respectively, and amortising it across related queries cut cost per query by about 2.5× (author-reported). — [Lin et al., arXiv 2504.13171](https://arxiv.org/abs/2504.13171)
- **[V]** Context Repositories, announced 12 Feb 2026 for Letta Code (Letta's own blog):
  - Layout: memory is a git-backed folder of Markdown files with frontmatter descriptions. The file tree is always in the system prompt. Files under `system/` are always fully loaded; other files load on demand (progressive disclosure). The agent can move files into or out of `system/`.
  - Versioning and concurrency: every change is a git commit. Each subagent gets its own git worktree so several can write concurrently and merge.
  - Built-in memory subagents: "memory initialization" (built from the codebase and past Claude Code or Codex histories, processed in parallel slices); "memory reflection" (a background sleep-time process); "memory defragmentation" (splits big files, merges duplicates, and restructures to 15–25 focused files after taking a backup).
  - No measured results were published.
  - — [Letta blog](https://www.letta.com/blog/context-repositories)
- **[V]** According to a third-party wiki summary, Letta made Letta Code its flagship on 16 Mar 2026 and replaced specialised database memory-edit tools with general bash/computer-use tools over git-backed repos. A third-party code review calls the git-backed design "still early" and notes that it covers memory blocks, not the whole memory system. — [Latent Space wiki](https://latent.space/wiki/letta-ai-558a42a5/); [zby review](https://zby.github.io/commonplace/agent-memory-systems/reviews/letta/); [Letta MemFS docs](https://docs.letta.com/letta-code/memfs)

**Mem0 / Mem0g**
- Mem0 (Apr 2025) has two phases:
  - Extraction: an LLM pulls salient facts from the latest exchange, using a rolling summary and recent messages as context.
  - Update: for each candidate fact it retrieves similar memories and has the LLM choose ADD / UPDATE / DELETE / NOOP.
  - Mem0g adds a graph of entities and relations, with an LLM conflict detector that marks relations invalid rather than deleting them.
  - Self-reported results: +26% relative LLM-judge score over OpenAI memory on LoCoMo, 91% lower p95 latency and more than 90% fewer tokens than the full-context baseline.
  - — [Chhikara et al., arXiv 2504.19413](https://arxiv.org/abs/2504.19413)
- **[V]** By 2026 Mem0 was claiming 92.5% on LoCoMo, 94.4% on LongMemEval, 64.1% on BEAM-1M and 48.6% on BEAM-10M (vendor-published, not independently reproduced). — [Mem0 blog](https://mem0.ai/library/agent-memory/ai-memory-benchmarks-in-2026)

**Zep / Graphiti (temporal knowledge graph)**
- Graphiti stores three tiers: an episode subgraph (raw messages, kept for provenance), a semantic entity/fact subgraph, and a community subgraph (cluster summaries).
- The model is bi-temporal: event time and ingestion time. Fact edges carry `valid_at` / `invalid_at`, and a new contradicting fact invalidates the old edge rather than deleting it.
- Retrieval is hybrid: BM25, cosine similarity and graph breadth-first search, followed by rerankers.
- Self-reported results: 94.8% vs 93.4% for MemGPT on DMR, and up to 18.5% higher accuracy with about 90% lower latency on LongMemEval.
- — [Rasmussen et al., arXiv 2501.13956](https://arxiv.org/abs/2501.13956)

**A-MEM**
- Memories are Zettelkasten-style notes with LLM-generated keywords, tags, a context description and links to related notes. "Memory evolution" lets a new note trigger updates to the attributes of existing linked notes. — [Xu et al., arXiv 2502.12110](https://arxiv.org/abs/2502.12110)

**LangMem (LangChain, Feb 2025)**
- An SDK covering semantic memory (facts, as collections or a single profile document), episodic memory (past interactions) and procedural memory.
- Procedural memory is implemented as *prompt optimisation*: system prompts are updated from feedback.
- Memories can be written "in the hot path" (by the agent via tools) or "in the background" (by a reflection process after the conversation).
- — [LangChain blog](https://blog.langchain.com/langmem-sdk-launch/)

**Cognee**
- An open-source "ECL" (extract-cognify-load) pipeline that builds a knowledge graph plus vector index from documents and conversations. — [GitHub topoteretes/cognee](https://github.com/topoteretes/cognee)

**MemOS**
- A "memory operating system" with a unified *MemCube* abstraction over plaintext memory, activation memory (KV-cache) and parametric memory (weights/LoRA). It provides scheduling, versioning, provenance and lifecycle management. — [MemTensor, arXiv 2507.03724](https://arxiv.org/abs/2507.03724)

**MIRIX**
- Six typed memories (Core, Episodic, Semantic, Procedural, Resource, Knowledge Vault), each managed by a dedicated agent under a meta memory manager. The authors report state-of-the-art results on LoCoMo and large storage savings on a screenshot-based QA benchmark (author-reported). — [Wang & Chen, arXiv 2507.07957](https://arxiv.org/abs/2507.07957)

**HippoRAG / HippoRAG 2**
- HippoRAG builds an open knowledge graph from passages at index time. At query time it runs Personalized PageRank seeded from the query's entities, giving single-step multi-hop retrieval. The authors report up to 20% gains on multi-hop QA and 10–30× lower cost than iterative retrieval. — [Gutiérrez et al., arXiv 2405.14831](https://arxiv.org/abs/2405.14831)
- HippoRAG 2 positions this as "non-parametric continual learning" and reports improvements on associative-memory tasks over strong embedding retrievers. — [arXiv 2502.14802](https://arxiv.org/abs/2502.14802)

**Generative Agents (reflection)**
- Uses a memory stream of natural-language observations. Retrieval scores each memory as a weighted sum of recency (exponential decay), importance (an LLM rating from 1 to 10) and relevance (embedding similarity).
- *Reflection* runs when the summed importance of recent events passes a threshold. It writes higher-level inferences back into the stream with pointers to the evidence.
- In ablations, removing reflection or planning degraded believability.
- — [Park et al., arXiv 2304.03442](https://arxiv.org/abs/2304.03442)

**Voyager (skill library)**
- Stores *executable code* skills, indexed by an embedding of an LLM-written description. Skills are added only after the environment and a self-verification critic confirm success, and complex skills compose simpler ones.
- The authors report 3.3× more unique items and much faster tech-tree progress than baselines. The library also transferred to a new world.
- — [Wang et al., arXiv 2305.16291](https://arxiv.org/abs/2305.16291)

**ExpeL**
- Collects success and failure trajectories, then has an LLM extract and maintain a list of natural-language "insights" using ADD / EDIT / UPVOTE / DOWNVOTE operations. Insights with low votes are removed.
- At inference it retrieves similar successful trajectories as few-shot examples, plus the insight list.
- — [Zhao et al., arXiv 2308.10144](https://arxiv.org/abs/2308.10144)

**Agent Workflow Memory (AWM)**
- Induces reusable, abstracted "workflows" (sub-routines with example values replaced by variables) from successful trajectories, either offline or online.
- The authors report +24.6% and +51.1% relative success on Mind2Web and WebArena.
- — [Wang et al., arXiv 2409.07429](https://arxiv.org/abs/2409.07429)

**ReasoningBank (Google, Sep 2025)**
- Distils "memory items" (title / description / content) from both successful *and failed* trajectories, judged by an LLM-as-judge with no ground truth. Items are retrieved by embedding similarity.
- MaTTS (memory-aware test-time scaling) runs more rollouts, contrasts them, and turns the result into better memories.
- The authors report gains in effectiveness and fewer interaction steps on WebArena, Mind2Web and SWE-bench-Verified.
- — [Ouyang et al., arXiv 2509.25140](https://arxiv.org/abs/2509.25140)

**Dynamic Cheatsheet**
- A test-time memory of reusable strategies and code snippets, curated after each query, with no labels.
- Reported gains: GPT-4o's Game of 24 success rose from about 10% to about 99% once it stored a Python solver, plus large gains on AIME.
- — [Suzgun et al., arXiv 2504.07952](https://arxiv.org/abs/2504.07952)

**ACE (Agentic Context Engineering)**
- **[V]** Treats the context as an evolving playbook of itemised "bullets", maintained by three roles: Generator, Reflector and Curator.
- It applies *incremental delta updates* with "grow-and-refine" de-duplication, to avoid:
  - "brevity bias": optimisers collapsing toward short, generic prompts;
  - "context collapse": an LLM rewriting the whole context and shrinking it into less informative summaries, with sharp drops in accuracy.
- Self-reported results: +10.6% on agent tasks and +8.6% on finance benchmarks, matching the top production agent on AppWorld with a smaller open model. It uses fewer rollouts and has lower adaptation latency.
- ICLR 2026; v3 of the paper is from March 2026.
- — [Zhang et al., arXiv 2510.04618](https://arxiv.org/abs/2510.04618)

**Learned memory managers (2025–2026 trend)**
- Memory-R1 trains a memory manager (ADD/UPDATE/DELETE/NOOP) and an answer agent with RL from very little QA supervision. — [arXiv 2508.19828](https://arxiv.org/abs/2508.19828)
- **[V]** SoMem ("Can LLM Agents Organize Their Own Memory?", Nov 2026):
  - Memory is linked documents that the agent organises itself: it decides what to summarise, how to group it and when to revise topics.
  - Each summary stays linked to the original interactions as evidence, and the runtime validates updates.
  - Self-reported: +2.66 points on LoCoMo, +3.10 on BEAM-100K and +2.00 on LongMemEval-S over the strongest baseline. The memory is reusable across models.
  - — [Fu et al., arXiv 2611.11929](https://arxiv.org/abs/2611.11929)

**Surveys**
- **[V]** "Memory for Autonomous LLM Agents" (Mar 2026):
  - Frames memory as a write–manage–read loop with a three-dimensional taxonomy: temporal scope, representational substrate and control policy.
  - Five mechanism families: context-resident compression, retrieval stores, reflective self-improvement, hierarchical virtual context and policy-learned management.
  - Open problems: continual consolidation, causally grounded retrieval, trustworthy reflection and learned forgetting.
  - Engineering concerns: write-path filtering, contradiction handling, latency budgets and privacy.
  - — [Du, arXiv 2603.07670](https://arxiv.org/abs/2603.07670)
- "Memory in the Age of AI Agents" (Dec 2025) classifies memory by form (token-level, parametric, latent), function (factual, experiential, working) and dynamics (formation, evolution, retrieval). — [arXiv 2512.13564](https://arxiv.org/abs/2512.13564)
- Older baseline survey (Apr 2024; superseded in coverage by the above): [Zhang et al., arXiv 2404.13501](https://arxiv.org/abs/2404.13501)
- **[V]** Further 2026 surveys seen only by title: "Always-On Agents: A Survey of Persistent Memory, State, and Governance" [arXiv 2606.30306](https://arxiv.org/pdf/2606.30306); a memory-security survey [arXiv 2604.16548](https://arxiv.org/abs/2604.16548); and SSGM, a governed-memory framework [arXiv 2603.11768](https://arxiv.org/pdf/2603.11768).

### Inferences
- Across the systems that hold up, three properties recur:
  - Memories are small, typed and individually addressable: items, bullets, notes, facts.
  - Updates are incremental (deltas or CRUD operations) rather than whole-document rewrites; ACE shows that rewrites cause collapse.
  - Each memory keeps a link to its evidence or provenance (Graphiti episodes, SoMem evidence links, Generative Agents reflection pointers).
- Procedural memory (skills, workflows, playbooks) shows the clearest task-success gains for *agents* (AWM, Voyager, ACE, ReasoningBank). Fact memory mainly helps conversational recall. For an engineering harness, the "lessons and playbook" layer is probably worth more than a chat-fact store.
- Verification-gated writes (Voyager, ChipMEM) are the safest pattern wherever there is an oracle. A PCB harness has one: DRC/ERC via `kicad-cli`, simulation, and critic sign-off.

### Gaps
- No independent, like-for-like comparison of all of these architectures on *agentic engineering* tasks was found. Most comparisons are conversational QA.
- MemOS and MIRIX headline numbers are author-reported and were not checked against the papers during this session.

## 2. Vendor features and what vendors learned

### Takeaway
By 2026 vendors had converged on **plain-text files the model reads and edits** for project and procedural memory: CLAUDE.md / AGENTS.md / GEMINI.md, Claude Code auto memory (`MEMORY.md` plus topic files), the Claude memory tool's `/memories` directory, Agent Skills, and Letta MemFS. These are combined with **context editing / compaction** inside a session.

The main lesson is that more always-loaded context is not free. An ICLR 2026 study found repository context files often *lower* coding-agent success and raise cost by more than 20%, unless they are short, human-written and limited to tooling requirements.

### Cited Findings
**Anthropic API: memory tool and context editing**
- **[V]** Released 29 Sep 2025 in public beta.
  - Context editing automatically clears stale tool calls and results as the context nears its limit.
  - The memory tool lets Claude create, read, update and delete files in a memory directory. It runs **client-side**, so the developer owns the storage.
  - Internal agentic-search eval: memory plus context editing gave +39% over baseline, and context editing alone +29%. In a 100-turn web-search eval, context editing let workflows finish that otherwise failed, and cut tokens by 84%.
  - Recommended uses: in coding, keep debugging insights and architectural decisions in memory while clearing old file reads and test output.
  - — [Anthropic/Claude blog](https://claude.com/blog/context-management)
- Memory tool docs:
  - Commands: `view`, `create`, `str_replace`, `insert`, `delete`, `rename` under `/memories`.
  - The injected system prompt tells Claude to check its memory directory before starting work.
  - The docs warn implementers to guard against path traversal.
  - Context editing strategies such as `clear_tool_uses` take parameters for the trigger threshold, the number of recent tool uses to keep, the minimum amount to clear, and excluded tools.
  - — [Claude docs: memory tool](https://docs.claude.com/en/docs/agents-and-tools/tool-use/memory-tool); [context editing](https://docs.claude.com/en/docs/build-with-claude/context-editing)

**Anthropic context engineering guidance (29 Sep 2025)**
- Context is a finite "attention budget" subject to context rot.
- Recommends **just-in-time retrieval**: keep lightweight identifiers (paths, queries, links) and load data with tools at runtime. Claude Code uses a hybrid of CLAUDE.md loaded upfront plus glob/grep just in time.
- For long-horizon work, recommends three techniques:
  1. **Compaction**: Claude Code keeps architectural decisions, unresolved bugs and implementation details, drops redundant tool output, and re-attaches the five most recently accessed files. Clearing old tool results is the "lightest touch".
  2. **Structured note-taking**: e.g. a NOTES.md, or Claude playing Pokémon keeping tallies and maps across thousands of steps.
  3. **Sub-agents** that return condensed summaries of about 1–2k tokens.
- — [Anthropic engineering](https://www.anthropic.com/engineering/effective-context-engineering-for-ai-agents)

**Anthropic long-running harness guidance (Nov 2025)**
- An initializer agent creates a `claude-progress.txt` file, a feature list in JSON with `passes` flags, an `init.sh`, and an initial git commit.
- Each later session reads the progress file and git log, works on one feature, then commits and updates progress.
- JSON was chosen for the feature list because the model is less likely to inappropriately edit or overwrite it than Markdown.
- — [Anthropic engineering](https://www.anthropic.com/engineering/effective-harnesses-for-long-running-agents)

**Claude Code memory files**
- **[V]** Claude Code has two memory systems: CLAUDE.md, written by people, and *auto memory*, written by Claude. Both load at session start.
- Auto memory keeps a per-project `MEMORY.md` index plus topic files. It is on by default from v2.1.59 and can be disabled with `CLAUDE_CODE_DISABLE_AUTO_MEMORY=1` or the `autoMemoryEnabled` setting. Some of these details come from third-party guides, and the storage path should be confirmed on the official page.
- — [Claude Code docs: memory](https://code.claude.com/docs/en/memory)

**Agent Skills as procedural memory (Oct 2025)**
- A skill is a folder containing `SKILL.md` (YAML name and description, then instructions) plus scripts and resources.
- Progressive disclosure has three levels: only name and description are preloaded; the body loads when relevant; linked files load on demand. Context cost is therefore near zero until a skill is used.
- Published as an open standard in Dec 2025.
- — [Anthropic engineering](https://www.anthropic.com/engineering/equipping-agents-for-the-real-world-with-agent-skills); [agentskills.io](https://agentskills.io)

**Claude app memory**
- Launched for Team and Enterprise in Sep 2025 and later extended to individual plans. Memory is scoped per project, so work contexts stay separate, and users can view and edit the memory summary. — [Anthropic news](https://www.anthropic.com/news/memory)

**ChatGPT memory**
- Explicit "saved memories" arrived in 2024. In April 2025 OpenAI added "reference chat history", which implicitly draws on all past conversations, with user controls. — [OpenAI](https://openai.com/index/memory-and-new-controls-for-chatgpt/)
- The lesson from ChatGPT came through security: a prompt injection persisted *in memory* allowed ongoing data exfiltration in the macOS app (the "SpAIware" proof of concept, Sep 2024; OpenAI patched the exfiltration channel). — [Rehberger, Embrace The Red](https://embracethered.com/blog/posts/2024/chatgpt-macos-app-persistent-data-exfiltration/)

**Gemini CLI**
- Loads GEMINI.md files hierarchically: global, project and subdirectory.
- Has a `save_memory` tool that appends facts to a section of the global `~/.gemini/GEMINI.md`, and `/memory show` and `/memory refresh` commands.
- — [gemini-cli docs](https://github.com/google-gemini/gemini-cli/blob/main/docs/tools/memory.md)

**Cursor**
- Cursor 1.0 (June 2025) added "Memories": rules generated automatically from chats, with user approval. — [Cursor changelog 1.0](https://cursor.com/changelog/1-0)

**AGENTS.md evidence (ICLR 2026)**
- **[V]** "Evaluating AGENTS.md" (Gloaguen, Mündler, Müller, Raychev, Vechev; Feb 2026; ICLR 2026 oral):
  - Context files tended to *reduce* task success compared with no repository context, and raised inference cost by more than 20%.
  - LLM-generated files hurt. Developer-written files helped slightly.
  - Agents follow the files' instructions, which drives broader exploration and more testing.
  - The authors recommend omitting LLM-generated context files and keeping only minimal requirements, such as the specific tooling to use.
  - The arXiv versions differ in framing (AGENTbench vs CTXBENCH naming).
  - — [arXiv 2602.11988](https://arxiv.org/abs/2602.11988); [ICLR page](https://iclr.cc/virtual/2026/10018749)
- **[V]** A follow-up, "Do Context Files Help Coding Agents? A Two-Agent Ablation Study" (Jul 2026), exists; its results were not read. — [arXiv 2607.27250](https://arxiv.org/pdf/2607.27250)

### Inferences
- What vendors learned:
  1. Make memory files the model can inspect, and that people can audit and edit.
  2. Keep always-loaded memory small; load everything else just in time, via progressive disclosure or an index file.
  3. Scope memory per project to avoid bleed between contexts.
  4. Treat memory as an attack surface.
- Applied to Eisler: the AGENTS.md result argues for terse, human-curated stage instructions. Do not auto-append LLM "lessons" to the always-loaded files. Route lessons into a separate, retrievable store with a gate before promotion.

### Gaps
- Whether Cursor later removed or redesigned Memories (reported anecdotally in late 2025) could not be confirmed.
- Whether OpenAI Codex has a cross-session memory feature beyond AGENTS.md was not found.
- Server-side compaction APIs added by Anthropic or OpenAI in 2026 were not checked in this session.

## 3. File-based memory vs vector DB vs knowledge graph

### Takeaway
For agents that can call tools, **how the agent manages context matters more than the storage substrate**:
- Letta's filesystem agent beat specialised memory systems on LoCoMo.
- Coding agents (Claude Code) chose agentic grep/glob over RAG.
- Cursor found that semantic search *added to* grep gives a modest gain on large codebases.

Graphs earn their keep where temporal validity, entity-relation queries or multi-hop dependency tracking matter. Dependency tracking is exactly the stale-decision problem in engineering.

### Cited Findings
- **[V]** Letta, 12 Aug 2025:
  - Setup: a GPT-4o-mini agent with only file tools (`grep`, `search_files` [semantic], `open`, `close`) over the LoCoMo history as a file.
  - Result: **74.0%** on LoCoMo, versus 68.5% that Mem0 reported for its best graph variant.
  - Conclusion: "memory is more about how agents manage context than the exact retrieval mechanism used."
  - Letta also says Mem0 did not respond to requests to explain how its numbers were computed. This is a vendor blog with minimal prompt tuning.
  - — [Letta blog](https://www.letta.com/blog/benchmarking-ai-agent-memory)
- Claude Code's lead (Boris Cherny) has said early versions used RAG with a local vector DB, but "agentic search" (glob/grep and reading files) worked better and avoided index staleness and security problems. — [Latent Space podcast on Claude Code](https://www.latent.space/p/claude-code)
- Cursor (Nov 2025): semantic search plus grep improved answer accuracy by about 12.5% on average over grep alone, and made code changes more likely to be retained, especially in large codebases. Grep stays necessary for exact matches. These are vendor-internal evals. — [Cursor blog](https://cursor.com/blog/semsearch)
- Zep/Graphiti's argument for graphs is bi-temporal validity: a new contradicting fact invalidates an old edge with timestamps instead of overwriting it. Flat vector stores cannot do this natively. — [arXiv 2501.13956](https://arxiv.org/abs/2501.13956)
- HippoRAG's Personalized PageRank over a KG gives multi-hop retrieval in a single step, where dense retrieval needs iterative retrieval. — [arXiv 2405.14831](https://arxiv.org/abs/2405.14831)
- **[V]** "Memories That Outlive Their Reasons" (Tether, Oct 2026):
  - In simulated long chats, an agent working from a memory of atomic facts *published 62% of objects whose upstream dependency had failed*, even though every record was true when written.
  - Tether records, at write time, the exact versions each verdict depends on, and at read time withdraws verdicts whose support has failed. This cut the rate to 0.3% while using 37% fewer verification calls than re-checking everything.
  - Other systems: A-Mem and Graphiti published 9% (re-verifying 0.83–0.86 candidates each); Mem0 published 42%. Flushing everything on any failure was equally safe but cost 32% more checks.
  - Limits: when dependencies arrived in separate sessions from their verdicts, the unsafe rate rose to 9.4–22.1%. Weak writers that miss dependencies also degrade it.
  - — [arXiv 2610.25123](https://arxiv.org/abs/2610.25123)
- **[V]** Letta MemFS offers keyword search by default; semantic search is optional (needs QMD). — [Letta docs](https://docs.letta.com/letta-code/memfs)

### Inferences
- Recommended default for a coding or engineering harness:
  - Markdown or JSON files in git, with an index file (path plus one-line description) in context.
  - Retrieval with grep/glob, plus an optional embedding search for fuzzy "have we seen something like this" lookups across past projects.
  - Git provides provenance, diffs and rollback for free.
- Add explicit **dependency links** (decision → the part, footprint revision, rule or requirement it rests on) to records whose validity depends on upstream facts. On a change, invalidate dependents. This is the Tether pattern, and it maps directly onto parts-library revisions and DRC rule changes. A full graph database is not required; a `depends_on: [part@rev, req-id]` field plus a checker script is enough.

### Gaps
- No head-to-head study of file vs vector vs graph memory on engineering or CAD tasks was found.
- The Letta LoCoMo result has not been independently reproduced.

## 4. Benchmarks and evidence; known failure modes

### Takeaway
Memory benchmarks moved from short conversational recall (LoCoMo, roughly 16–26k tokens, now saturated and disputed) to longer and more agentic tests: LongMemEval; MemoryAgentBench; BEAM at up to 10M tokens; and in 2026 LongMemEval-V2, MemOps, lifecycle and forgetting benchmarks.

Vendor leaderboard claims conflict and depend on the scoring method.

The failure modes that matter for a long-running harness:
- stale memories that outlive their reasons;
- error propagation through experience-following;
- memory injection and poisoning;
- context rot from over-retrieval;
- collapse from wholesale rewrites.

### Cited Findings
**Benchmarks**
- LoCoMo (2024): very long multi-session dialogues covering single-hop, multi-hop, temporal, open-domain and adversarial questions. — [Maharana et al., arXiv 2402.17753](https://arxiv.org/abs/2402.17753)
- LongMemEval (ICLR 2025):
  - 500 questions testing five abilities: information extraction, multi-session reasoning, temporal reasoning, knowledge updates and abstention.
  - Commercial assistants and long-context LLMs lose about 30% accuracy over sustained interactions.
  - Proposed fixes: index at round level (session decomposition), add extracted facts to the keys used for indexing, and expand queries with time information.
  - — [Wu et al., arXiv 2410.10813](https://arxiv.org/abs/2410.10813)
- MemoryAgentBench (2025):
  - Four competencies: accurate retrieval, test-time learning, long-range understanding, and conflict resolution / selective forgetting.
  - No method (long-context, RAG, or agentic memory) masters all four. Multi-hop conflict resolution, i.e. updating facts correctly, is very weak for every method.
  - — [Hu et al., arXiv 2507.05257](https://arxiv.org/abs/2507.05257)
- MemBench (2025) separates factual from reflective memory, and participation from observation scenarios. — [Tan et al., arXiv 2506.21605](https://arxiv.org/abs/2506.21605)
- **[V]** BEAM ("Beyond a Million Tokens"): conversations of up to 10M tokens; proposes the LIGHT framework (episodic memory, working memory and a scratchpad). — [arXiv 2510.27246](https://arxiv.org/html/2510.27246v1)
- **[V]** 2026 benchmarks seen by title or snippet only:
  - LongMemEval-V2, "toward experienced colleagues", in web-agent environments: [arXiv 2605.12493](https://arxiv.org/abs/2605.12493)
  - MemOps, lifecycle memory operations: [arXiv 2607.12893](https://arxiv.org/pdf/2607.12893)
  - MemCalib: [arXiv 2609.24259](https://arxiv.org/pdf/2609.24259)
  - DolphinBench, memory Pareto frontier: [arXiv 2609.24971](https://arxiv.org/pdf/2609.24971)
  - "Ground Truth First … Tenure Crossover in Memory-Architecture Rankings": [arXiv 2607.21962](https://arxiv.org/pdf/2607.21962). The title suggests that architecture rankings change with how long memory accumulates; not read.

**Disputes and benchmark quality**
- **[V]** Zep vs Mem0 (Zep blog, 6 May 2025):
  - Mem0's paper scored Zep at 65.99%, against Mem0g at about 68.44%, Mem0 at about 66.88%, and full-context GPT-4o-mini at about 72.90%.
  - Zep re-ran its own system and reported **75.14% ± 0.17**. It alleged Mem0 misconfigured Zep: both speakers were given the user role, timestamps were appended to message text instead of using `created_at`, and searches ran sequentially, inflating latency.
  - Zep also criticised LoCoMo: conversations fit in modern context windows (and full context beat Mem0), it has no knowledge-update questions, category 5 lacks ground truth, and some questions mis-attribute speakers or are ambiguous.
  - — [Zep blog](https://www.getzep.com/blog/lies-damn-lies-statistics-is-mem0-really-sota-in-agent-memory/)
- **[V]** Letta also disputes Mem0's numbers (74.0% with plain file tools, above). — [Letta](https://www.letta.com/blog/benchmarking-ai-agent-memory)
- **[V]** 2026 audits:
  - Some LoCoMo and LongMemEval questions have no answer in the conversation, the benchmarks mix retrieval with reasoning, and label errors have been reported. — [arXiv 2604.27906](https://arxiv.org/pdf/2604.27906)
  - The choice of scoring target can change which system ranks first ("Same Ranking, Different Winner"). — [arXiv 2605.24060](https://arxiv.org/pdf/2605.24060)

**Failure modes**
- *Context rot* (Chroma, Jul 2025): across 18 models, performance falls as input length grows even on simple retrieval or replication tasks. Distractors similar to the target hurt more than unrelated filler, and the structure of the surrounding text matters. — [Chroma research](https://research.trychroma.com/context-rot)
- NoLiMa: when the needle and question share no literal words, most models fall far below their short-context accuracy by 32k tokens. — [Modarressi et al., arXiv 2502.05167](https://arxiv.org/abs/2502.05167)
- *Experience-following / error propagation* (May 2025): agents copy the outputs of retrieved memories that look similar to the current input. Faulty stored records therefore propagate errors, and old experiences get replayed where they no longer fit. Strict quality-gated *addition* plus *deletion* of poor records gave sizeable gains. — [Xiong et al., "How Memory Management Impacts LLM Agents", arXiv 2505.16067](https://arxiv.org/abs/2505.16067)
- *Context collapse / brevity bias* under whole-context LLM rewrites. — **[V]** [ACE, arXiv 2510.04618](https://arxiv.org/abs/2510.04618)
- *Stale-but-true memories*: 62% unsafe publication without dependency tracking. — **[V]** [Tether, arXiv 2610.25123](https://arxiv.org/abs/2610.25123)
- *Memory injection*:
  - **[V]** MINJA plants malicious records using only ordinary queries, with 98.2% injection success and 76.8% attack success on average. A 2026 follow-up argues these used idealised conditions (minimal initial memory, fixed retrieval parameters). — [Dong et al., arXiv 2503.03704](https://arxiv.org/abs/2503.03704); [arXiv 2601.05504](https://arxiv.org/abs/2601.05504)
  - AgentPoison (NeurIPS 2024) backdoors RAG and memory with trigger-optimised poisoned records: about 80% attack success at a poison rate below 0.1%, with little effect on benign behaviour. — [Chen et al., arXiv 2407.12784](https://arxiv.org/abs/2407.12784)
  - **[V]** MemCut (2026): secrets leak through long-term memory (title only). — [arXiv 2610.21405](https://arxiv.org/pdf/2610.21405)

### Inferences
- Do not choose a memory system by LoCoMo or LongMemEval leaderboard position. The numbers are vendor-run, scoring-sensitive and saturated, and they test chat recall, not engineering workflows.
- Build a small in-house eval instead: replay past project stages with and without memory, and measure DRC/ERC pass rate, review rounds and tokens.
- For a harness that ingests datasheets and web pages (untrusted text), the write path to persistent memory must be gated:
  - only the orchestrator or a curator writes;
  - every record carries provenance;
  - nothing from tool output is auto-promoted into always-loaded instructions.

### Gaps
- Results of LongMemEval-V2, MemOps and the "tenure crossover" paper were not read; only their titles were seen.
- No independent replication of 2026 vendor scores (Mem0 at 92–94%, ByteRover at 92.8%) was found.

## 5. Compaction and summarisation as memory

### Takeaway
The cheapest effective technique is **dropping or masking old tool observations** while keeping the agent's reasoning and actions. In SWE-agent experiments this matched LLM summarisation at about half the cost.

When summaries are used, they should be **structured**: decisions, open issues, file and state pointers, next steps. They should be backed by external notes and files the agent can re-read, and the important state (decision logs, progress, test status) should live **outside** the context so compaction can never lose it.

### Cited Findings
- "The Complexity Trap" (JetBrains Research, Aug 2025):
  - On SWE-bench Verified with SWE-agent, simple observation masking (replacing old tool outputs with placeholders) roughly halved cost relative to the unmanaged agent, and matched or slightly beat LLM summarisation on solve rate.
  - Summarisation can lengthen trajectories, because summaries hide signals that the agent should stop.
  - A hybrid (masking first, summarisation only when needed) cut cost further.
  - — [Lindenbauer et al., arXiv 2508.21433](https://arxiv.org/abs/2508.21433)
- **[V]** Anthropic context editing:
  - Clearing stale tool results alone: +29% on an internal agentic-search eval, and 84% fewer tokens in a 100-turn task.
  - Combined with the memory tool, so key facts are written out before clearing: +39%.
  - — [Claude blog](https://claude.com/blog/context-management)
- Anthropic's compaction guidance for Claude Code (covered in section 2): keep architectural decisions, unresolved bugs and implementation details; discard redundant tool output; re-attach recently accessed files. Start by maximising recall in the compaction prompt, then iterate toward precision. — [Anthropic engineering](https://www.anthropic.com/engineering/effective-context-engineering-for-ai-agents)
- **[V]** ACE: an LLM rewriting the whole context in one pass loses information ("context collapse"). Itemised, incremental updates with de-duplication avoid it. — [arXiv 2510.04618](https://arxiv.org/abs/2510.04618)
- MemGPT's recursive summary of evicted messages is the early hierarchical-summary design: the oldest messages are folded into a running summary while raw history stays searchable in recall storage. — [arXiv 2310.08560](https://arxiv.org/abs/2310.08560)
- LongMemEval's finding that round-level indexing with fact-augmented keys beats session-level summaries suggests that *summaries should not replace* the raw record; they should index it. — [arXiv 2410.10813](https://arxiv.org/abs/2410.10813)
- **[V]** SoMem keeps each agent-written summary linked to the original interactions as evidence, and the agent inspects the originals when needed. — [arXiv 2611.11929](https://arxiv.org/abs/2611.11929)
- Anthropic's long-running harness uses git history plus a progress file and a JSON feature list as the durable state a fresh context window rebuilds from, rather than relying on compaction. — [Anthropic engineering](https://www.anthropic.com/engineering/effective-harnesses-for-long-running-agents)

### Inferences
- What to keep verbatim:
  - requirements and acceptance criteria;
  - current decisions with their rationale and IDs;
  - unresolved critic findings;
  - exact identifiers (refdes, net names, footprint and library IDs, part numbers, file paths);
  - the most recent tool error.
- What to mask: old file dumps, DRC reports already acted on, and search results. Replace them with a pointer such as "DRC run #12 → report at path X".
- Compaction summary template: Goal / State / Decisions (IDs) / Open issues / Files touched / Next step.

### Gaps
- No study was found of compaction specifically at very large (500k–1M token) windows in engineering agents.
- Exact JetBrains percentages per model were not re-verified.

## 6. Memory for multi-agent systems

### Takeaway
Multi-agent systems work best when subagents **write artifacts to a shared store and hand back short references or summaries**, not when they relay everything through messages. Durable shared state (plan, decisions, progress) should live in files or a store that outlives any one context.

Cognition's counter-argument is real: when parallel agents lack the full context and see different implicit decisions, they produce conflicting work. Decision logs shared across agents mitigate this.

### Cited Findings
- Anthropic's multi-agent research system (Jun 2025):
  - The lead agent saves its plan to memory because context beyond about 200k tokens gets truncated.
  - Subagents write outputs to external storage and pass lightweight references back, avoiding a "game of telephone".
  - The multi-agent setup beat a single agent by 90.2% on an internal research eval, and uses about 15× the tokens of chat.
  - — [Anthropic engineering](https://www.anthropic.com/engineering/built-multi-agent-research-system)
- Cognition, "Don't Build Multi-Agents" (Jun 2025): share full context and full agent traces, not just messages, because "actions carry implicit decisions, and conflicting decisions carry bad results". For very long tasks, a dedicated model compresses history into key details, events and decisions. — [Cognition blog](https://cognition.ai/blog/dont-build-multi-agents)
- MAST taxonomy (2025): many multi-agent failures are memory and communication failures, such as conversation reset, information withheld between agents, and losing the conversation history. — [Cemri et al., arXiv 2503.13657](https://arxiv.org/abs/2503.13657)
- Blackboard architecture for LLM multi-agent systems: agents read from and write to a shared blackboard rather than messaging each other directly. Reported competitive results with lower token use (author-reported). — [arXiv 2507.01701](https://arxiv.org/abs/2507.01701)
- Collaborative Memory (2025):
  - Private and shared memory tiers with dynamic access control.
  - Each memory fragment carries provenance attributes (which agent, which user, which resources).
  - Read and write policies are applied per agent.
  - — [Rezazadeh et al., arXiv 2505.18279](https://arxiv.org/abs/2505.18279)
- **[V]** Letta Context Repositories: concurrent memory writes from subagents through separate git worktrees, merged into main memory, with background reflection and defragmentation subagents. — [Letta blog](https://www.letta.com/blog/context-repositories)
- **[V]** Eywa (2026) is titled "Provenance-Grounded Long-Term Memory" (title only). — [arXiv 2605.30771](https://arxiv.org/pdf/2605.30771)

### Inferences
- For generator/critic loops:
  - Critics' findings should be persisted as structured records (ID, severity, location, status, the round that resolved it), not as prose in chat.
  - The generator gets the open-findings list plus pointers.
  - Resolved findings become candidate "lessons" only after a gate.
- Single-writer or curator patterns, or git-merge patterns, avoid races on shared memory. Every record should carry author agent, stage, timestamp and evidence link.

### Gaps
- No controlled study comparing a blackboard with message passing on long engineering pipelines was found.

## 7. Domain and engineering memory (design rationale, decision logs, lessons learned, EDA/CAD)

### Takeaway
Agent memory for EDA appeared in 2026, mainly for chip and RTL design. The strongest pattern is **verification-grounded procedural memory**: store only skills whose outcomes passed synthesis, simulation or formal checks. Reported gains are modest but real.

For PCB design, no published cross-project experience memory was found. The closest work is retrieval over validated sub-circuit libraries.

Classical engineering knowledge management (decision records, lessons-learned databases) shows that capture is easy and reuse is the hard part.

### Cited Findings
- **[V]** ChipMEM (Sep 2026):
  - A memory layer for RTL agents with two parts: cross-task *procedural memory* (distilled skills stored only after passing synthesis, simulation or formal checks, "rather than relying on model self-assessments"); and within-trajectory *statistical guidance* (hierarchical Beta estimates of tool-call outcomes that rank recovery strategies which worked under comparable errors).
  - It attaches through an adapter, without changing the agent, tools or acceptance gate.
  - Results: 39/54 vs 35/54 designs passing equivalence on RTLRewriter-Bench; mean area improvement of 8.69% vs 5.66%; 20/20 vs 18/20 on held-out CVDP tasks with a frozen library (single run each, small sample).
  - It notes that prior work is evaluated on the same tasks that produced the experience.
  - — [AlRabah et al., arXiv 2609.27067](https://arxiv.org/abs/2609.27067v1)
- **[V]** A 2026 agentic chip-design survey (IME-CAS) frames memory as supporting reuse across tasks and progress within a run. It notes that design experience depends on circuit structure, tool interfaces, technology node and objective, so transfer is not automatic. — [alphaXiv](https://www.alphaxiv.org/abs/2610.agentic-chip-design-survey.pdf)
- **[V]** Related EDA work:
  - Self-evolving EDA scripting beyond human-crafted experience: [arXiv 2611.26912](https://arxiv.org/pdf/2611.26912)
  - AnalogAgent, a self-improving analog design agent with cross-task reuse of design information: [arXiv 2603.23910](https://arxiv.org/pdf/2603.23910)
- **[V]** PCB:
  - PCBSchemaGen reuses validated modules from simpler tasks through a sub-circuit library the LLM retrieves from. — [arXiv 2602.00510](https://arxiv.org/html/2602.00510v1)
  - PCBRouteAgent studies routing agents in a KiCad-based environment (PCBWorld); it has no persistent experience memory. — [arXiv 2611.08175](https://arxiv.org/pdf/2611.08175)
- Architecture Decision Records (Nygard, 2011) give each decision a short record (title, context, decision, status, consequences). A decision is superseded rather than edited, so the history stays intact. — [Cognitect blog](https://cognitect.com/blog/2011/11/15/documenting-architecture-decisions)
- The GAO found that NASA's lessons-learned mechanisms were underused: project managers rarely consulted the system, and lessons were not well integrated into processes. — [GAO-02-195](https://www.gao.gov/products/gao-02-195)
- Verification-gated skill addition in Voyager is the general-agent precedent for ChipMEM's approach. — [arXiv 2305.16291](https://arxiv.org/abs/2305.16291)

### Inferences
- For Eisler, roughly in order of expected value:
  1. A **per-project decision log** in ADR style: ID, stage, decision, rationale, alternatives, `depends_on` (requirement IDs, part@revision, rule-set version), status, and superseded-by. Use it for critic review and for invalidation when a dependency changes (the Tether pattern).
  2. A **parts and sub-circuit library as verified procedural memory**: blocks that passed ERC/DRC and review, retrievable by function. This follows PCBSchemaGen and ChipMEM.
  3. A **cross-project playbook of lessons** maintained ACE-style:
     - itemised bullets with helpful/harmful counters;
     - each bullet linked to the evidence (project, stage, finding ID);
     - promoted to stage prompts only after recurring or being verified;
     - periodically de-duplicated and pruned (ExpeL voting; Letta defragmentation).
  4. Past project artifacts (finished KiCad projects plus their decision logs) as a grep-able retrieval corpus.
- Learning from the GAO finding: lessons must be *pushed* into the stage where they apply (injected into that stage's playbook or as checks), not left in a database agents must remember to query. Where possible, convert a lesson into an automated check, which is more durable than prose memory.

### Gaps
- No published work was found on persistent cross-project memory for PCB design agents, or on LLM capture of design rationale in EDA.
- No evidence was found on how well PCB lessons transfer across different board classes.

## 8. Practical design patterns synthesised for the harness

### Takeaway
Use layered, file-based, git-versioned memory:
- a small always-loaded core;
- indexed and progressively disclosed topic files and skills;
- structured, ID'd records for decisions, findings and parts, with provenance and dependencies;
- a gated, incrementally updated cross-project playbook;
- tool-result masking or clearing before any summarisation.

Verify, invalidate and prune; never only append.

### Cited Findings
- Small always-loaded context with just-in-time retrieval: [Anthropic](https://www.anthropic.com/engineering/effective-context-engineering-for-ai-agents); [Agent Skills](https://www.anthropic.com/engineering/equipping-agents-for-the-real-world-with-agent-skills); **[V]** [Letta context repositories](https://www.letta.com/blog/context-repositories)
- Keep always-loaded instruction files minimal and human-written. — **[V]** [arXiv 2602.11988](https://arxiv.org/abs/2602.11988)
- Incremental itemised playbooks, not whole rewrites. — **[V]** [ACE](https://arxiv.org/abs/2510.04618); [Dynamic Cheatsheet](https://arxiv.org/abs/2504.07952)
- Gate writes by verification, and delete poor records. — **[V]** [ChipMEM](https://arxiv.org/abs/2609.27067v1); [Voyager](https://arxiv.org/abs/2305.16291); [Xiong et al.](https://arxiv.org/abs/2505.16067)
- Invalidate rather than delete, using temporal validity and dependency tethering. — [Graphiti](https://arxiv.org/abs/2501.13956); **[V]** [Tether](https://arxiv.org/abs/2610.25123)
- Mask observations first, and summarise only when needed. — [arXiv 2508.21433](https://arxiv.org/abs/2508.21433); **[V]** [Anthropic context editing](https://claude.com/blog/context-management)
- Write durable state to files or git so a fresh context can rebuild from it. — [Anthropic long-running harness](https://www.anthropic.com/engineering/effective-harnesses-for-long-running-agents)
- Background consolidation (sleep-time) and defragmentation. — [arXiv 2504.13171](https://arxiv.org/abs/2504.13171); **[V]** [Letta](https://www.letta.com/blog/context-repositories)
- Treat memory as an attack surface, with provenance on every record. — **[V]** [MINJA](https://arxiv.org/abs/2503.03704); [AgentPoison](https://arxiv.org/abs/2407.12784); [Collaborative Memory](https://arxiv.org/abs/2505.18279)

### Inferences
- A concrete schema sketch (inference, not sourced). Each memory record carries:
  - `id`, `type` (decision | finding | lesson | part-note | skill), `scope` (project | global), `stage`;
  - `statement`, `rationale`;
  - `evidence` (file path, commit, DRC report ID);
  - `depends_on`, `status` (active | superseded | invalid), `superseded_by`;
  - `author_agent`, `created`, `verified_by`;
  - `helpful` and `harmful` counters (for lessons).
- Retrieval is grep over the records, plus an index file in context.
- Promotion path: finding → candidate lesson → verified lesson (it recurred, or a check confirmed it) → stage playbook bullet or automated check.
- Measure memory's value with replayed stages (with vs without memory), not chat benchmarks.

### Gaps
- No primary evidence quantifies the best size for the always-loaded core in multi-stage engineering harnesses. The figures available are Letta's 15–25 files after defragmentation and Anthropic's general "smallest high-signal set" guidance.
