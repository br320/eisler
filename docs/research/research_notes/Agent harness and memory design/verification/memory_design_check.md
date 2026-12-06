# Fact-check of `memory_design.md` (checked 2026-12-06)

## How this was checked

- Every verdict below rests on page text fetched in this session (2026-12-06). Nothing was confirmed from background knowledge.
- **arXiv:** abstracts came from the arXiv API for all 55 cited IDs. Full-text claims were grepped from `arxiv.org/html/<id>` for 24 papers.
- **Vendor and blog pages:** fetched with `curl` and grepped as plain text.
- **WebFetch** was used only for two pages:
  - The GAO landing page, which refuses curl with a 403. The figures were then confirmed from the GAO PDF, converted to text with `pdftotext`.
  - The relocated zby review, which was then re-fetched with curl.
- **Web search** was used twice, only to find pages. One search summary was wrong: it said AgentPoison's NeurIPS page gives "≥88% at ≤1% poison". The page itself says ≥80% at <0.1%.
- **"(stale)"** marks a claim that was true when published but is no longer current on 2026-12-06.

**Cited URLs that now redirect** (content was checked at the new address):
- claude.com/blog/context-management → claude.com/resources/articles/context-management
- docs.claude.com/... → platform.claude.com/...
- anthropic.com/engineering/... → anthropic.com/research/...
- anthropic.com/news/memory → claude.com/resources/articles/memory
- docs.letta.com/letta-code/memfs → docs.letta.com/concepts/memfs
- blog.langchain.com/... → langchain.com/blog/...
- research.trychroma.com → trychroma.com/research
- cognition.ai → cognition.com

**Dead link:** the zby review URL returns 404. It moved to `.../reviews/letta.html`.

## Results

| id | claim (short) | cited source | verdict | evidence quote or correction |
|---|---|---|---|---|
| S1-01 | MemGPT (Oct 2023): core / recall / archival memory, managed through function calls | arXiv 2310.08560 | PARTLY | The date (2023-10-12) and the function calls hold. The paper names the in-context tier "working context", not "core memory": "main context, consist of the system instructions, working context, and a FIFO queue". The external tiers are "archival and recall storage". "Core memory" is Letta's later term. |
| S1-02 | Sleep-time compute (Apr 2025): about 5× less test-time compute; accuracy up to +13% / +18%; 2.5× lower cost per query | arXiv 2504.13171 | CONFIRMED | "reduce the amount of test-time compute needed to achieve the same accuracy by ~ 5x"; "up to 13% on Stateful GSM-Symbolic and 18% on Stateful AIME"; "decrease the average cost per query by 2.5x". |
| S1-03 | [V] Context Repositories announced 12 Feb 2026: git-backed, file tree always in the prompt, frontmatter descriptions | letta.com/blog/context-repositories | CONFIRMED | Page is dated "FEB 12, 2026". "The filetree structure is always in the system prompt"; "Each memory file also includes frontmatter with a description of its contents". |
| S1-04 | [V] Files under `system/` are always fully loaded; the agent moves files in and out of `system/` | same | PARTLY (stale) | True of the February post: "The system/ directory designates which files are always fully loaded". Current MemFS docs: "Files at the memory root are loaded into the agent's system prompt on every turn... Older agents use a system/ directory instead." |
| S1-05 | [V] Each subagent gets its own git worktree, so subagents write concurrently and merge | same | CONFIRMED | "By giving each subagent an isolated worktree, multiple subagents can process and write to memory concurrently, then merge their changes back through git-based conflict resolution." |
| S1-06 | [V] Built-in subagents: initialization, reflection, and defragmentation (back up, then reorganise into 15–25 files) | same | PARTLY (stale) | Blog: "backs up the agent's memory filesystem ... restructuring into a clean hierarchy of 15–25 focused files". Current docs (docs.letta.com/configuration/memory) describe "Dreaming" (set with /sleeptime) and "/doctor to audit placement, duplication, and system-prompt token usage". They no longer mention defragmentation or the 15–25 figure. |
| S1-07 | [V] No measured results were published for Context Repositories | same | CONFIRMED | The full post contains no evaluation figures. |
| S1-08 | [V] Letta Code became the flagship on 16 Mar 2026; database memory-edit tools gave way to bash over git-backed repos | latent.space wiki | CONFIRMED | "On March 16, 2026, Letta made Letta Code its flagship ... Specialized tools editing memory in a database would give way to general computer-use tools such as bash". This is a third-party wiki. |
| S1-09 | [V] The zby review calls the git-backed design "still early" | zby.github.io review | NOT AT SOURCE | The cited URL returns 404; the page moved to `.../reviews/letta.html` (last checked 2026-06-04). The page never says "early". Nearest wording: "Git-backed memory is an adoption bridge, not the whole product." |
| S1-10 | [V] zby: the git-backed design covers memory blocks, not the whole memory system | same (moved page) | CONFIRMED | "It gives diffable block history for selected agents, but much of Letta's active state remains database/service state". The review covers the letta-ai/letta server, not Letta Code. |
| S1-11 | Mem0 extraction uses a rolling summary plus recent messages; the update step picks ADD / UPDATE / DELETE / NOOP | arXiv 2504.19413 | CONFIRMED | "(1) a conversation summary S ... and (2) a sequence of recent messages"; "The LLM itself determines which of four distinct operations to execute: ADD ... UPDATE ... DELETE ... and NOOP". |
| S1-12 | Mem0g's conflict detector marks relations invalid rather than deleting them | same | CONFIRMED | "An LLM-based update resolver determines if certain relationships should be obsolete, marking them as invalid rather than physically removing them to enable temporal reasoning." |
| S1-13 | Mem0: +26% relative LLM-judge score over OpenAI; 91% lower p95 latency; more than 90% fewer tokens | same | CONFIRMED | "26% relative improvements in the LLM-as-a-Judge metric over OpenAI"; "91% lower p95 latency and saves more than 90% token cost". |
| S1-14 | [V] Mem0 in 2026: 92.5% LoCoMo, 94.4% LongMemEval, 64.1% BEAM-1M, 48.6% BEAM-10M | mem0.ai blog | CONFIRMED | "As of 2026, Mem0 scores 92.5% on LoCoMo, 94.4% on LongMemEval, 64.1% on BEAM-1M, and 48.6% on BEAM-10M". This is a vendor page, and it labels its own row "Verified, full pipeline". |
| S1-15 | Graphiti has three tiers (episode, semantic entity, community); episodes keep the raw data | arXiv 2501.13956 | CONFIRMED | "three hierarchical tiers of subgraphs: an episode subgraph, a semantic entity subgraph, and a community subgraph"; "Episodes serve as a non-lossy data store". |
| S1-16 | Bi-temporal model; `valid_at` / `invalid_at`; a contradicting fact invalidates the old edge | same | CONFIRMED | "Zep implements a bi-temporal model"; "it invalidates the affected edges by setting their t_invalid to the t_valid of the invalidating edge". `valid_at` and `invalid_at` appear in the extraction prompt. |
| S1-17 | Hybrid retrieval: BM25, cosine and BFS, then rerankers | same | CONFIRMED | "cosine semantic similarity search, Okapi BM25 full-text search, and breadth-first search"; rerankers listed are RRF, MMR and an episode-mentions reranker. |
| S1-18 | Zep (self-reported): 94.8% vs 93.4% on DMR; up to 18.5% higher accuracy and about 90% lower latency on LongMemEval | same | CONFIRMED | "superior performance (94.8% vs 93.4%)"; "accuracy improvements of up to 18.5% while simultaneously reducing response latency by 90%". |
| S1-19 | A-MEM: Zettelkasten notes, links between notes, "memory evolution" | arXiv 2502.12110 | CONFIRMED | "contextual descriptions, keywords, and tags"; "new memories ... can trigger updates to the contextual representations and attributes of existing historical memories". |
| S1-20 | LangMem (Feb 2025): semantic memory (collection or profile), episodic and procedural; procedural memory means prompt updates | LangChain blog | CONFIRMED | Dated February 18, 2025. Semantic storage is listed as "Profile or Collection". "we focus on saving learned procedures as updated instructions in the agent's prompt." |
| S1-21 | LangMem writes memories "in the hot path" or "in the background" | same | NOT AT SOURCE | Neither phrase is in the launch blog. Real source: the LangMem conceptual guide (langchain-ai.github.io/langmem/concepts/conceptual_guide/): "You may want your agent to save memories 'in the hot path'"; "Background formation occurs between interactions". |
| S1-22 | Cognee is an "ECL (extract-cognify-load)" pipeline that builds a knowledge graph plus a vector index | github.com/topoteretes/cognee | PARTLY | The knowledge-graph part holds: "Turn documents, code, and conversations into a self-hosted knowledge graph your agents can search and reuse." Neither "ECL" nor "cognify" appears on the current README or repo page. |
| S1-23 | MemOS: MemCube over plaintext, activation (KV-cache) and parametric (weights/LoRA) memory, with provenance and versioning | arXiv 2507.03724 | CONFIRMED | "unifies the representation, scheduling, and evolution of plaintext, activation-based, and parameter-level memories"; "MemCube encapsulates both memory content and metadata such as provenance and versioning". |
| S1-24 | MIRIX: six memory types under a meta memory manager; state of the art on LoCoMo; storage savings (no figures in the notes) | arXiv 2507.07957 | CONFIRMED | "governed by a central Meta Memory Manager"; "state-of-the-art performance of 85.4%" on LoCoMo; on ScreenshotVQA, "35% higher accuracy than the RAG baseline while reducing storage requirements by 99.9%". |
| S1-25 | HippoRAG: up to 20% gains; 10–30× cheaper than iterative retrieval | arXiv 2405.14831 | CONFIRMED | "by up to 20%"; "comparable or better performance than iterative retrieval like IRCoT while being 10-30 times cheaper". |
| S1-26 | HippoRAG 2: "non-parametric continual learning"; gains on associative memory | arXiv 2502.14802 | CONFIRMED | "achieving a 7% improvement in associative memory tasks over the state-of-the-art embedding model". |
| S1-27 | Generative Agents: retrieval weights recency, importance (1–10) and relevance; reflection fires at an importance threshold and keeps evidence pointers | arXiv 2304.03442 | CONFIRMED | "the sum of the importance scores for the latest events ... exceeds a threshold (150 in our implementation)"; "including pointers to the memory objects that were cited". |
| S1-28 | Generative Agents: removing reflection or planning lowers believability | same | CONFIRMED | "observation, planning, and reflection--each contribute critically to the believability of agent behavior". |
| S1-29 | Voyager: skills indexed by an embedding of their description, added after self-verification; 3.3× more unique items; transfers to a new world | arXiv 2305.16291 | CONFIRMED | "Each program is indexed by the embedding of its description"; "It obtains 3.3x more unique items"; skills reused "in a new Minecraft world". |
| S1-30 | ExpeL: ADD / EDIT / UPVOTE / DOWNVOTE; low-vote insights removed | arXiv 2308.10144 | CONFIRMED | "ADD a new insight, EDIT ... DOWNVOTE ... or UPVOTE"; "If an insight's importance count reaches zero, it will be removed." |
| S1-31 | AWM: +24.6% / +51.1% relative success on Mind2Web / WebArena | arXiv 2409.07429 | CONFIRMED | "improves the baseline results by 24.6% and 51.1% relative success rate on Mind2Web and WebArena". |
| S1-32 | ReasoningBank (Sep 2025): title/description/content items from successes and failures; LLM judge without labels; WebArena, Mind2Web, SWE-bench-Verified; fewer steps | arXiv 2509.25140 | CONFIRMED | "memory items with a title, description, and content"; "without ground-truth labels"; "up to 20% relative improvement" and "up to 16% fewer" steps. Accepted to ICLR 2026. |
| S1-33 | Dynamic Cheatsheet: GPT-4o on Game of 24 rose from about 10% to about 99%; large AIME gains | arXiv 2504.07952 | CONFIRMED | "GPT-4o's success rate on Game of 24 increased from 10% to 99%". The AIME gain was Claude 3.5 Sonnet's: "accuracy more than doubled on AIME". |
| S1-34 | [V] ACE: Generator, Reflector and Curator roles; grow-and-refine updates | arXiv 2510.04618 | CONFIRMED | "three specialized components: a Generator, a Reflector, and a Curator"; "bullets with new identifiers are appended, while existing bullets are updated in place". |
| S1-35 | [V] ACE's definitions of brevity bias and context collapse | same | CONFIRMED | "the tendency of optimization to collapse toward short, generic prompts"; "Monolithic rewriting of context by an LLM can collapse it into shorter, less informative summaries, leading to sharp performance drops." |
| S1-36 | [V] ACE: +10.6% on agent tasks, +8.6% on finance; matches the top AppWorld agent; ICLR 2026; v3 from March 2026 | same | CONFIRMED | "+10.6% on agents and +8.6% on finance"; "matches the top-ranked production-level agent on the overall average". arXiv comment reads "ICLR 2026"; v3 is dated 2026-03-29. |
| S1-37 | Memory-R1 trains a memory manager with RL from very little QA supervision | arXiv 2508.19828 | CONFIRMED | "With only 152 training QA pairs, Memory-R1 outperforms strong baselines". |
| S1-38 | [V] SoMem (Nov 2026): +2.66 / +3.10 / +2.00 points; memory reusable across models | arXiv 2611.11929 | CONFIRMED | "outperforms the strongest baseline by 2.66, 3.10, and 2.00 percentage points"; "The constructed memory can be reused across models". Published 2026-11-09. |
| S1-39 | [V] Du survey (Mar 2026): write–manage–read loop and a three-dimensional taxonomy | arXiv 2603.07670 | CONFIRMED | "a write--manage--read loop ... three-dimensional taxonomy spanning temporal scope, representational substrate, and control policy". |
| S1-40 | "Memory in the Age of AI Agents" (Dec 2025): classified by form, function and dynamics | arXiv 2512.13564 | CONFIRMED | "token-level, parametric, and latent memory"; "factual, experiential, and working memory". Published 2025-12-15. |
| S1-41 | [V] Further 2026 surveys seen by title (2606.30306, 2604.16548, 2603.11768) | arXiv | CONFIRMED | All three titles match ("Always-On Agents...", "...Long-Term Memory Security...", "...(SSGM) Framework"). |
| S1-42 | Takeaway: leading systems moved to git-backed Markdown (Letta, Claude Code auto memory) | Letta blog; Claude Code docs | PARTLY | Letta's memory is git-backed. Claude Code auto memory is a plain directory: "Each project gets its own memory directory at ~/.claude/projects/<project>/memory/". The docs do not describe it as git-versioned. |
| S2-01 | [V] Memory tool and context editing released 29 Sep 2025 in public beta | Claude blog | PARTLY (stale) | The launch holds: "available today in public beta". Release notes for Feb 17, 2026: "memory tool no longer require a beta header". Context editing still needs "the beta header context-management-2025-06-27". |
| S2-02 | [V] Context editing clears stale tool calls and results; the memory tool runs client-side | same | CONFIRMED | "clears stale tool calls and results from within the context window when approaching token limits"; "The memory tool operates entirely client-side". |
| S2-03 | [V] +39% (memory + context editing), +29% (editing alone), 84% fewer tokens in a 100-turn run | same | CONFIRMED | "improved performance by 39% over baseline. Context editing alone delivered a 29% improvement"; "reducing token consumption by 84%". |
| S2-04 | Memory tool commands: view, create, str_replace, insert, delete, rename | Claude docs (memory tool) | CONFIRMED | All six commands are documented under `/memories`. |
| S2-05 | The injected system prompt tells Claude to check its memory first | same | CONFIRMED | "IMPORTANT: ALWAYS VIEW YOUR MEMORY DIRECTORY BEFORE DOING ANYTHING ELSE." |
| S2-06 | The docs warn about path traversal | same | CONFIRMED | There is a "Path traversal protection" section; "Your handler must reject paths outside /memories". |
| S2-07 | `clear_tool_uses` takes trigger, keep, minimum-to-clear and excluded-tools parameters | Claude docs (context editing) | CONFIRMED | The example sets "trigger", "keep", "clear_at_least" and "exclude_tools" for `clear_tool_uses_20250919`. |
| S2-08 | Context engineering post (29 Sep 2025): attention budget, just-in-time identifiers, CLAUDE.md loaded up front plus glob/grep | Anthropic engineering | CONFIRMED | "LLMs have an 'attention budget'"; "maintain lightweight identifiers (file paths, stored queries, web links, etc.)"; "CLAUDE.md files are naively dropped into context up front". |
| S2-09 | Compaction re-attaches the five most recently accessed files; tool-result clearing is the "lightest touch" | same | CONFIRMED | "plus the five most recently accessed files"; "One of the safest lightest touch forms of compaction is tool result clearing". |
| S2-10 | NOTES.md; Pokémon tallies; sub-agent summaries of about 1–2k tokens | same | CONFIRMED | "maintaining a NOTES.md file"; "precise tallies across thousands of game steps"; "(often 1,000-2,000 tokens)". |
| S2-11 | Long-running harness (Nov 2025): progress file, init.sh, initial commit; each session reads the progress file and git log, then commits | Anthropic engineering | CONFIRMED | Dated Nov 26, 2025. "an init.sh script, a claude-progress.txt file ... and an initial git commit"; "End the session by writing a git commit and progress update." |
| S2-12 | JSON was chosen because the model is less likely to overwrite it than Markdown | same | CONFIRMED | "the model is less likely to inappropriately change or overwrite JSON files compared to Mar[kdown]". |
| S2-13 | [V] Claude Code: CLAUDE.md plus auto memory, both loaded at session start; MEMORY.md index plus topic files | code.claude.com memory docs | CONFIRMED | "the first 200 lines or 25KB of MEMORY.md ... load at session start"; "a MEMORY.md index and one topic file per memory". Topic files load on demand. |
| S2-14 | [V] Auto memory is on by default from v2.1.59 | same | PARTLY | The version is not on the docs page. It is in the Claude Code CHANGELOG under 2.1.59: "Claude automatically saves useful context to auto-memory." Docs: "on by default in local sessions"; self-hosted sessions default to off. |
| S2-15 | [V] Disable with `CLAUDE_CODE_DISABLE_AUTO_MEMORY=1` or `autoMemoryEnabled`; storage path still to be confirmed | same | CONFIRMED | Both switches are documented. The path is now confirmed: "~/.claude/projects/<project>/memory/", shared across worktrees of one repository. |
| S2-16 | Agent Skills (Oct 2025): SKILL.md with three-level progressive disclosure | Anthropic engineering | CONFIRMED | Dated Oct 16, 2025. "This metadata is the first level of progressive disclosure"; linked files are "the third level (and beyond)". |
| S2-17 | Agent Skills became an open standard in Dec 2025 | same; agentskills.io | CONFIRMED | "Dec 18, 2025 ... We've published Agent Skills as an open standard". |
| S2-18 | Claude app memory: Team and Enterprise in Sep 2025, later individual plans; scoped per project; summary can be viewed and edited | Anthropic news (moved) | CONFIRMED | Dated September 11, 2025. "Update: Expanding to Pro and Max plans (Oct 23, 2025)"; "Claude creates a separate memory for each project". |
| S2-19 | ChatGPT: saved memories in 2024; in April 2025 it began drawing on all past chats | openai.com | CONFIRMED | "April 10, 2025 update: ... it now references all your past conversations". |
| S2-20 | SpAIware (Sep 2024): an injection persisted in memory; OpenAI patched the exfiltration channel | embracethered.com | CONFIRMED | Dated Sep 20, 2024. "The vulnerability that was mitigated is the exfiltration vector". Memory injection itself was not fixed. |
| S2-21 | Gemini CLI loads GEMINI.md hierarchically; `/memory show` and `/memory refresh` | gemini-cli docs | CONFIRMED | commands.md: refresh reloads "from all GEMINI.md files found in the configured locations (global, project/ancestors, and sub-directories)". |
| S2-22 | Gemini CLI's `save_memory` tool appends facts to `~/.gemini/GEMINI.md` | docs/tools/memory.md | CORRECTED (stale) | The doc was rewritten on 2026-05-13 (commit "clean up launched memory features (#26941)"). It now says the CLI "persists ... by editing Markdown memory files directly", across repo GEMINI.md, a per-project private memory folder and the global GEMINI.md. |
| S2-23 | Cursor 1.0 (June 2025) added "Memories": rules generated from chats, with user approval | cursor.com/changelog/1-0 | PARTLY | The date and feature hold (Jun 4, 2025, beta): "Cursor can remember facts from conversations ... stored per project on an individual level". "Rules" and "user approval" are not on the page. |
| S2-24 | [V] The AGENTS.md paper was an "ICLR 2026 oral" | iclr.cc page | CORRECTED | The cited page reads "Poster in Workshop: ICLR 2026 Workshop on AI with Recursive Self-Improvement". It is a workshop poster, not a main-conference oral. |
| S2-25 | [V] Context files tended to lower task success vs no context and raised cost by more than 20% | arXiv 2602.11988 | PARTLY | The cost figure holds. v1 said "tend to reduce task success rates". The current v3 (2026-09-29): "providing context files does not generally improve task success rates, while increasing inference cost by over 20% on average". |
| S2-26 | [V] LLM-generated files hurt; developer-written files helped slightly | same | PARTLY | v1 gave +4% (developer-written) and −3% (LLM-generated). v3: "a marginal negative effect ... a marginal performance gain, neither statistically significant." |
| S2-27 | [V] Agents follow the files' instructions, which drives broader exploration and more testing | same | CONFIRMED | v3: "instructions in context files are generally followed and lead to more testing and broader exploration". |
| S2-28 | [V] Recommendation: omit LLM-generated files and keep only minimal requirements such as tooling | same | PARTLY | v1: "including only minimal requirements (e.g., specific tooling to use with this repository)". v3: "should only contain specific additional instructions beyond what is already available in the codebase." |
| S2-29 | [V] The arXiv versions use different benchmark names (AGENTbench vs CTXbench) | same | CONFIRMED | Section 3 is titled "AGENTbench" in v1 and "CTXbench" in v3. |
| S2-30 | [V] Takeaway: "an ICLR 2026 study" found context files often lower success unless short, human-written and limited to tooling | same | CORRECTED | It is a workshop poster (S2-24). The current version finds no statistically significant effect on success in either direction; only the >20% cost increase stands (S2-25, S2-26). |
| S2-31 | [V] The Jul 2026 two-agent follow-up exists; its results were not read | arXiv 2607.27250 | CONFIRMED | Published 2026-07-28 at REALM 2026. Result: "Context strategy does not measurably move correctness on either agent (bounded to <=10-15pp via equivalence testing)." |
| S3-01 | [V] Letta, 12 Aug 2025: GPT-4o-mini with file tools scored 74.0% on LoCoMo vs Mem0's 68.5% | Letta blog | CONFIRMED | "achieves 74.0% on LoCoMo with GPT-4o mini and minimal prompt tuning, significantly above Mem0's reported 68.5% score for their top-performing graph variant". Tool rules constrained the agent. |
| S3-02 | [V] Quote: "memory is more about how agents manage context than the exact retrieval mechanism used" | same | CONFIRMED | Verbatim in the post's summary box. |
| S3-03 | [V] Mem0 did not respond to requests to explain its numbers | same | CONFIRMED | "Mem0 did not respond to requests for clarification on how the benchmarking numbers were computed". This refers to Mem0's MemGPT numbers. |
| S3-04 | Takeaway: Letta's filesystem agent "beat specialised memory systems on LoCoMo" | Letta; Zep blog | PARTLY | Letta compared itself only with Mem0's 68.5%. Zep's corrected self-report from May 2025 is higher: "Zep achieving an 75.14% +/- 0.17 J score". All these numbers are vendor-run. |
| S3-05 | Boris Cherny: early versions used RAG with a local vector DB; agentic search worked better and avoided staleness and security problems | Latent Space podcast | PARTLY | "indexed the code base, and I think we were just using Voyage. So ... just off-the-shelf RAG". He never mentions a local vector DB. The comparison was "mostly vibes". The staleness and security reasons hold. |
| S3-06 | Cursor (Nov 2025): adding semantic search to grep gave about 12.5% higher accuracy; better retention in large codebases | cursor.com/blog/semsearch | CONFIRMED | "on average 12.5% higher accuracy in answering questions (6.5%–23.5% depending on the model)"; retention rose 0.3% overall and "2.6% on large codebases". |
| S3-07 | [V] Tether: an agent using atomic-fact memory published 62% of objects whose upstream dependency had failed | arXiv 2610.25123 | CONFIRMED | "publishes 62% of the objects whose failure lies upstream, each backed by a record that was true when written". |
| S3-08 | [V] Tether: 0.3% unsafe, with 37% fewer verification calls | same | CONFIRMED | "Tether publishes 0.3% of upstream-failing objects ... when relations are stated with their verdicts, with 37% fewer verification calls than checking everything". |
| S3-09 | [V] A-Mem and Graphiti 9%; Mem0 42%; flushing everything costs 32% more checks | same | CONFIRMED | "(0.83--0.86 checks per candidate) ... publish 9%"; "Mem0 ... publishes 42%"; "costs 32% more checks". The notes call 0.83–0.86 "candidates"; it is checks per candidate. |
| S3-10 | [V] Limit: 9.4–22.1% unsafe when dependencies arrive in separate sessions | same | CONFIRMED | "when relations arrive in sessions apart from their verdicts, Tether's downstream unsafe publication rate rises to 9.4--22.1%". |
| S3-11 | [V] Letta MemFS offers keyword search by default; semantic search is optional and needs QMD | Letta docs | PARTLY | "MemFS does not include a semantic or vector index by default." Keyword and semantic search both come from an optional "MemFS Search mod". "Semantic and hybrid modes require QMD". |
| S4-01 | Takeaway: LoCoMo conversations are roughly 16–26k tokens | (none cited; the Zep blog) | PARTLY | Zep: "average around 16,000-26,000 tokens". LoCoMo paper: "9K tokens on avg." (9,209.2). Mem0 paper: "approximately 600 dialogues and 26000 tokens on average". |
| S4-02 | LoCoMo question types: single-hop, multi-hop, temporal, open-domain, adversarial | arXiv 2402.17753 | CONFIRMED | "five distinct reasoning types ... single-hop, multi-hop, temporal, open-domain knowledge, adversarial". |
| S4-03 | LongMemEval: 500 questions, five abilities, about a 30% drop, three proposed fixes | arXiv 2410.10813 | CONFIRMED | "500 meticulously curated questions"; "a 30% accuracy drop"; "session decomposition ... fact-augmented key expansion ... time-aware query expansion". |
| S4-04 | MemoryAgentBench: four competencies; multi-hop conflict resolution weak for every method | arXiv 2507.05257 | CONFIRMED | "all methods fail on the multi-hop situation (with achieving at most 28% accuracy)". The current v4 calls the fourth competency "selective forgetting". |
| S4-05 | MemBench: factual vs reflective memory; participation vs observation | arXiv 2506.21605 | CONFIRMED | "factual memory and reflective memory ... participation and observation as various interactive scenarios". |
| S4-06 | [V] BEAM: conversations up to 10M tokens; LIGHT framework | arXiv 2510.27246 | CONFIRMED | "(up to 10M tokens)"; "a long-term episodic memory, a short-term working memory, and a scratchpad". |
| S4-07 | [V] 2026 benchmarks by title: LongMemEval-V2, MemOps, MemCalib, DolphinBench, "Tenure Crossover" | arXiv | CONFIRMED | All titles match. The Tenure Crossover abstract confirms the notes' guess: "backend rankings invert with history length". DolphinBench's co-authors Yadav and Singh are also Mem0 paper authors. |
| S4-08 | [V] Mem0 paper's J scores: Zep 65.99%, Mem0g 68.44%, Mem0 66.88%, full context 72.90% | Zep blog; Mem0 paper | CONFIRMED | Mem0 paper table rows: Zep "65.99 ± 0.16%", Mem0 "66.88", Mem0g "68.44", Full-context "72.90". |
| S4-09 | [V] Zep re-ran at 75.14% ± 0.17 and alleged misconfiguration (user role, timestamps, sequential search) | getzep.com blog | CONFIRMED | "75.14% +/- 0.17"; "assigned the user role to both participants"; "rather than using Zep's dedicated created_at field"; "Searches were performed sequentially". The page now carries a correction note and a later "80%" claim. |
| S4-10 | [V] Zep's critique of LoCoMo | same | CONFIRMED | "lacks questions designed to test knowledge updates"; "Category 5 was unusable due to missing ground truth answers"; "incorrectly attribute actions or statements to the wrong speaker". |
| S4-11 | [V] 2026 "audit": unanswerable questions, retrieval mixed with reasoning, label errors | arXiv 2604.27906 | PARTLY | The points are there: "some questions in these benchmarks have no factual answer grounded in the conversation at all"; "label errors at about 6.4%". But this is a vendor (xmemory) paper, and the points sit in its appendix A.2. It is not an audit. |
| S4-12 | [V] The choice of scoring target can change which system ranks first | arXiv 2605.24060 | CONFIRMED | "A winner flip occurs when the sign ... changes across scoring targets, so the preferred system depends on which stored representation is credited." |
| S4-13 | Context rot (Chroma, Jul 2025): 18 models; distractors hurt; text structure matters | trychroma.com | CONFIRMED | Dated July 14, 2025: "we evaluate 18 LLMs"; "Even a single distractor reduces performance"; models "perform better on shuffled haystacks than on logically structured ones". |
| S4-14 | NoLiMa: most models fall far below their short-context accuracy by 32k tokens | arXiv 2502.05167 | CONFIRMED | "At 32K, for instance, 11 models drop below 50% of their strong short-length baselines." 13 models were tested. |
| S4-15 | Xiong et al. (May 2025): experience-following, error propagation, misaligned replay | arXiv 2505.16067 | CONFIRMED | "LLM agents display an experience-following property"; "error propagation ... and misaligned experience replay". |
| S4-16 | Xiong et al.: strict gated addition plus deletion of poor records gave sizeable gains | same | PARTLY | Strict addition "consistently yields superior performance". Deletion is mixed: "History-based deletion and combined deletion show more variable results depending on the reliability of the utility evaluator". |
| S4-17 | [V] MINJA: 98.2% injection success, 76.8% attack success | arXiv 2503.03704 | CONFIRMED | Full text (not the abstract): "average success rate of 98.2% for injecting malicious records ... average attack success rate of 76.8%". |
| S4-18 | [V] A 2026 follow-up says MINJA's results used idealised conditions | arXiv 2601.05504 | CONFIRMED | "over 95 % injection success rate and 70 % attack success rate under idealized conditions"; "pre-existing legitimate memories dramatically reduce attack effectiveness". |
| S4-19 | AgentPoison (NeurIPS 2024): about 80% attack success at below 0.1% poison rate | arXiv 2407.12784; NeurIPS page | CONFIRMED | NeurIPS 2024 poster page: "average attack success rate of ≥ 80% with minimal impact on benign performance (≤ 1%) with a poison rate < 0.1%". |
| S4-20 | [V] MemCut (2026): secrets leak through long-term memory | arXiv 2610.21405 | PARTLY | It is a benchmark of user-requested forgetting: "LLM-guided deletion of ten additional turns from twenty retrieval candidates leaves 39-76% residual recovery". |
| S4-21 | Gap item: ByteRover 92.8% | (unsourced in notes) | CONFIRMED | The Mem0 blog lists "ByteRover 92.8% on LongMemEval-S (self-reported)". The same page lists Zep claiming 94.7% on LoCoMo in 2026. |
| S5-01 | The Complexity Trap (JetBrains, Aug 2025): masking halves cost and matches or slightly beats summarisation | arXiv 2508.21433 | CONFIRMED | Affiliation is JetBrains Research. "halves cost relative to the raw agent while matching, and sometimes slightly exceeding, the solve rate of LLM summarization". |
| S5-02 | Summaries lengthen trajectories because they hide stop signals | same | CONFIRMED | "suggesting they mask failure signals that would otherwise prompt earlier termination". Qwen3-32B is the exception. |
| S5-03 | A hybrid (mask first, summarise when needed) cut cost further | same | CONFIRMED | "further reduces costs by 7% and 11% compared to just observation masking or LLM summarization". |
| S5-04 | Compaction prompts: maximise recall first, then iterate toward precision | Anthropic context engineering | CONFIRMED | "Start by maximizing recall ... then iterate to improve precision by eliminating superfluous content." |
| S5-05 | MemGPT folds evicted messages into a recursive summary; raw history stays in recall storage | arXiv 2310.08560 | CONFIRMED | "generates a new recursive summary using the existing recursive summary and evicted messages"; evicted messages "are stored indefinitely in recall storage". |
| S5-06 | LongMemEval: round-level indexing with fact-augmented keys beats summaries that replace the raw record | arXiv 2410.10813 | CONFIRMED | "round is the more optimal granularity"; "replacing sessions or rounds with extracted summaries or facts negatively impacts QA performance due to information loss". |
| S6-01 | Anthropic multi-agent system (Jun 2025): plan saved because context beyond 200k is truncated; +90.2%; about 15× tokens | Anthropic engineering | CONFIRMED | "exceeds 200,000 tokens it will be truncated"; "outperformed single-agent Claude Opus 4 by 90.2%"; "about 15× more tokens than chats". |
| S6-02 | Subagents write to external storage and pass references, avoiding a "game of telephone" | same | CONFIRMED | "Subagent output to a filesystem to minimize the 'game of telephone.'" |
| S6-03 | Cognition (Jun 2025): share full traces; the quoted line; a model that compresses history | cognition blog | CONFIRMED | "Actions carry implicit decisions, and conflicting decisions carry bad results"; "compress a history of actions & conversation into key details, events, and decisions". |
| S6-04 | MAST: many multi-agent failures are memory and communication failures | arXiv 2503.13657 | PARTLY | The named failure modes exist but are small shares: "context loss (FM-1.4, 2.80%)", "conversation resets (FM-2.1, 2.20%)", "withholding crucial information (FM-2.4, 0.85%)". |
| S6-05 | Blackboard architecture: competitive results with fewer tokens | arXiv 2507.01701 | CONFIRMED | "achieving the best average performance, and at the same time manage to spend less tokens". |
| S6-06 | Collaborative Memory: provenance records the agent, user and resources | arXiv 2505.18279 | PARTLY | The tiers and per-agent policies hold. Provenance is "contributing agents, accessed resources, and timestamps"; the user is not part of it. |
| S6-07 | [V] Eywa, titled "Provenance-Grounded Long-Term Memory" | arXiv 2605.30771 | CONFIRMED | Full title: "Eywa: Provenance-Grounded Long-Term Memory for AI Agents". |
| S7-01 | [V] ChipMEM (Sep 2026): skills stored only after verification; Beta estimates rank recovery strategies | arXiv 2609.27067 | CONFIRMED | "stores a skill only after it passes synthesis, simulation, or formal checks, rather than relying on model self-assessments"; "hierarchical Beta estimates over tool-call outcomes". |
| S7-02 | [V] ChipMEM attaches through an adapter without changing the agent or its tools | same | CONFIRMED | "without modifying the underlying agent or tools". |
| S7-03 | [V] ChipMEM: 39/54 vs 35/54; 8.69% vs 5.66% area; 20/20 vs 18/20 | same | CONFIRMED | "39/54 scored designs versus 35/54"; "mean area improvement is 8.69% versus 5.66%" (49-design suite); "20/20 ... versus 18/20 ... in a single evaluation per setting". |
| S7-04 | [V] Prior work is evaluated on the tasks that produced the experience | same | CONFIRMED | "Both methods are typically evaluated on the tasks that produced the experience." |
| S7-05 | [V] IME-CAS survey: memory supports reuse across tasks and progress within a run | alphaxiv PDF | CONFIRMED | "Memory supports both reuse across tasks and progress within a single optimization run." The authors are at the Institute of Microelectronics, CAS. |
| S7-06 | [V] Survey: experience depends on circuit structure, tool interfaces, technology node and objective | same | PARTLY | The text says "A repair procedure depends on the failure type, tool interface, and design context". "Technology node" does not appear. |
| S7-07 | [V] ZhuLong-SE (2611.26912) and AnalogAgent (2603.23910) | arXiv | CONFIRMED | Titles match. AnalogAgent: "self-evolving memory (SEM) ... enabling cross-task transfer". |
| S7-08 | [V] PCBSchemaGen reuses validated modules through a retrieved sub-circuit library | arXiv 2602.00510v1 | CONFIRMED | "Validated modules from simpler tasks populate a library, which the LLM retrieves to synthesize complex hierarchical or planar designs". v2 (Jun 2026) reframes this. |
| S7-09 | [V] PCBRouteAgent: KiCad-based PCBWorld environment; no persistent experience memory | arXiv 2611.08175 | CONFIRMED | Evaluated "on PCBWorld-Bench" with boards in "KiCad's native .kicad_pcb format". A full-text search finds "memory" only in related work. |
| S7-10 | ADRs (Nygard, 2011): superseded decisions are kept, not edited | cognitect.com | CONFIRMED | Dated Nov 15, 2011: "If a decision is reversed, we will keep the old one around, but mark it as superseded." |
| S7-11 | GAO: NASA's lessons-learned system was underused | GAO-02-195 | CONFIRMED | The January 2002 PDF says the system "is not the primary source for lessons learning" and that "27 percent ... were not aware of LLIS". |

### Open questions in the notes that fetched sources now answer

| item | evidence |
|---|---|
| Was Cursor Memories removed? (§2 Gaps) | A Cursor forum responder wrote on 2025-11-25: "The Memories feature was intentionally removed starting from version 2.1.x". The same responder wrote on 2026-01-10 that "only the UI to manage it was removed". I did not search the official changelog. The Cursor site banner now reads "Cursor is now Grok Build". |
| Anthropic server-side compaction in 2026 (§2 Gaps) | Release notes for Feb 5, 2026: "launched the compaction API in beta, providing server-side context summarization" (Opus 4.6). On-demand compaction followed in beta on Sep 14, 2026. The context-editing docs now say "server-side compaction is the primary strategy". |

## Summary

**Verdicts (129 claims):**

| Verdict | Count |
|---|---|
| CONFIRMED | 103 |
| PARTLY | 21 (5 of them stale) |
| CORRECTED | 3 |
| NOT AT SOURCE | 2 |
| UNREACHABLE | 0 |

Two pages refused automated fetches but were still checked: the GAO product page (via WebFetch and the PDF) and the zby review (at its new URL).

**CORRECTED and NOT AT SOURCE items that matter most:**
1. **The AGENTS.md study (S2-24, S2-30)** is a poster at an ICLR 2026 *workshop*, not a main-conference oral. Its current arXiv version (v3) no longer says context files lower success. The effects are "marginal ... neither statistically significant"; only the >20% cost increase holds. The §2 Takeaway and the Eisler inference built on it should be softened. The Jul 2026 follow-up (S2-31) also finds no measurable effect on correctness.
2. **Gemini CLI `save_memory` (S2-22)** is stale. The memory doc was rewritten on 2026-05-13; memory now works by editing tiered Markdown files.
3. **zby "still early" (S1-09)** is not on the page, and the cited URL is dead.
4. **LangMem "hot path / background" (S1-21)** is not in the cited blog. It is in the LangMem conceptual guide.

**PARTLY items that could mislead:**
- **Letta vs specialised memory systems (S3-04):** Letta only beat Mem0's 68.5%. Zep's self-reported 75.14% (May 2025) is higher than Letta's 74.0%.
- **Letta's design has moved on since February** (S1-04, S1-06, S3-11):
  - Root-level files are now the always-loaded set; `system/` is legacy.
  - The reflection subagent is now "Dreaming", and "/doctor" replaces defragmentation; the 15–25-file figure is no longer documented.
  - MemFS has no search index by default.
- **Memory tool beta (S2-01):** it no longer needs a beta header (Feb 17, 2026).
- **Overstatements:**
  - MAST's memory-related failures are 0.85–2.8% each (S6-04).
  - Xiong et al.'s deletion gains depend on how reliable the evaluator is (S4-16).
  - 2604.27906 is a vendor paper, not an audit (S4-11).
  - Claude Code auto memory is not git-backed (S1-42).
  - Boris Cherny never mentions a "local vector DB", and his evidence was "mostly vibes" (S3-05).
  - LoCoMo averages 9.2K tokens in its paper; 16–26K is Zep's figure (S4-01).
- **v2.1.59 (S2-14)** comes from the CHANGELOG, not the cited docs page.

**Not checked, and why:**
- All "Inferences" bullets: they are reasoning, not sourced facts.
- Negative "nothing was found" claims (for example, no PCB cross-project memory, no blackboard-vs-messaging study): one fetch cannot prove an absence.
- OpenAI Codex cross-session memory (§2 Gaps): outside the cited sources.
- Results of MemCalib, DolphinBench, LongMemEval-V2 and MemOps beyond their abstracts.
- Per-model JetBrains percentages beyond one example (Qwen3-Coder 480B: "52% cheaper", +2.6% solve rate).
- These claims were checked against the abstract only, which supported them: sleep-time compute, AWM, HippoRAG, HippoRAG 2, Memory-R1, SoMem, the surveys, Collaborative Memory and the blackboard paper.
