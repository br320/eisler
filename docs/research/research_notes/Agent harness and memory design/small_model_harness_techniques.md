# Harness design for small open-weight models (20–40B, non-Qwen) on agentic tasks — status December 2026

Provenance: items marked **[fetched]** were confirmed in this session from the cited page or search result. Items
marked **[prior]** are from the researcher's background knowledge of well-known primary sources (pre mid-2026). Their
URLs are the canonical ones, but the pages were not re-read in this session because of the tool-call budget, so the
report writer should treat exact figures as "verify before quoting". "Vendor" means a self-reported number.

## 1. Which non-Qwen open models around 20–40B are strongest for agentic/tool-use work (Dec 2026)

### Takeaway
Three generations matter. In the current generation (2026), Gemma 4 (31B dense, 26B-A4B MoE) and Devstral Small 2
(24B dense) are the strongest non-Qwen picks. GLM-4.7-Flash (30B-A3B) is a strong MoE option. Qwen3.6-27B is the
comparison point and scores higher on vendor numbers (77.2% SWE-bench Verified). Nemotron 3 Nano and GPT-OSS-20B lag
on agentic coding when someone other than their vendor runs them. Every headline number is vendor-reported, and each
used the vendor's own harness. Scores for the same model swing by 25+ points between harnesses.

### Cited findings
**Current generation (2026 releases)**
- **Gemma 4** (Google DeepMind, released April 2, 2026, Apache 2.0) **[fetched]** — [search summary of release coverage](https://www.layer3labs.io/guides/gemma-4-explained)
  - Family: E2B, E4B, 12B Unified, 26B A4B (25.2B total, 3.8B active) and 31B dense (30.7B). Both larger models have 256K context **[fetched]** — [HF model card](https://huggingface.co/google/gemma-4-31B-it)
  - Vendor numbers, Gemma 4 31B / 26B-A4B / Gemma 3 27B: τ2 (average of 3 domains) 76.9% / 68.2% / 16.2%; LiveCodeBench v6 80.0% / 77.1% / 29.1%. The card gives no SWE-bench, Terminal-Bench or BFCL figures **[fetched]** — [HF model card](https://huggingface.co/google/gemma-4-31B-it)
  - The card claims "native support for structured tool use". Thinking is switched on with a `<|think|>` token in the system prompt. Prior thoughts are dropped from history *except on tool-call turns, where thinking should be preserved*. Recommended sampling: temp 1.0, top_p 0.95, top_k 64 **[fetched]** — [HF model card](https://huggingface.co/google/gemma-4-31B-it)
  - Secondary sources cite τ2 Retail as 86.4% (31B) and 85.5% (26B-A4B) versus 6.6% for Gemma 3 27B **[fetched, secondary]** — [Layer3 guide](https://www.layer3labs.io/guides/gemma-4-explained)
  - Community BFCL v4 run on an unsloth GGUF quant of 26B-A4B (anecdotal, one user): non-live 89.1%, live 63.8%, multi-turn 45.1%. Fits 16 GB with 65K context **[fetched]** — [HF discussion](https://huggingface.co/unsloth/gemma-4-26B-A4B-it-GGUF/discussions/42)
  - Anecdote: a developer found that E4B (the small edge model, not 26B/31B) scored 33.3% "agent readiness" and struggled with terminal and system tasks **[fetched]** — [dev.to](https://dev.to/vystartasv/google-said-it-had-native-function-calling-i-tested-it-54i7)
- **Devstral Small 2** (Mistral, 24B dense, released Dec 9, 2025, Apache 2.0): 68.0% SWE-bench Verified (vendor). Devstral 2 (123B, modified MIT) scores 72.2%. Ships with the open-source **Mistral Vibe** CLI agent **[fetched]** — [Mistral announcement](https://mistral.ai/news/devstral-2-vibe-cli/); [Simon Willison](https://simonwillison.net/2025/Dec/9/devstral-2/); [VentureBeat](https://venturebeat.com/ai/mistral-launches-powerful-devstral-2-coding-model-including-open-source)
  - Runs on a single RTX 4090 or a 32 GB Mac (secondary) **[fetched]** — [Modal guide](https://modal.com/resources/best-open-source-models-swe-bench-coding-agents)
- **GLM-4.7-Flash** (Z.ai, 30B-A3B MoE, MIT): 59.2% SWE-bench Verified and 79.5% τ²-Bench (vendor). The same table lists Qwen3-30B-A3B-Thinking-2507 at 22.0 / 49.0 and GPT-OSS-20B at 34.0 / 47.7. Z.ai says to enable **"Preserved Thinking" mode** for multi-turn agentic tasks (τ², Terminal Bench 2). SWE-bench settings: temp 0.7, top_p 1.0. τ²: temp 0. Both used 16,384 max new tokens **[fetched]** — [HF card](https://huggingface.co/zai-org/GLM-4.7-Flash). Sources disagree on context length (128K vs ~200K) **[fetched]** — [NYU Shanghai RITS summary](https://rits.shanghai.nyu.edu/ai/glm-4-7-flash-z-ais-efficient-30b-moe-model-for-coding-and-agents/)
- **NVIDIA Nemotron 3 Nano 30B-A3B** (hybrid Mamba-Transformer MoE, Dec 2025), numbers measured by NVIDIA with the OpenHands harness: SWE-bench 38.8 (vs Qwen3-30B-A3B-Thinking 22.0, GPT-OSS-20B 34.0); Terminal-Bench hard subset 8.5 (vs 5.0 / 6.0); τ2 Airline 48.0 (vs 58.0 / 38.0) **[fetched]** — [tech report](https://arxiv.org/html/2512.20848v1); [NIM model overview](https://docs.api.nvidia.com/nim/reference/nvidia-nemotron-3-nano-30b-a3b)
- **Muse Glimmer 30B** (arXiv Oct 2026, Apache 2.0, 4-bit for a single GPU, multimodal, explicitly an "on-device agentic model"). It claims state of the art for its size on tool use, planning and task completion against Gemma4-31B and Qwen3.6-27B, but the abstract gives no figures. The publishing organisation is not named on the abs page **[fetched]** — [arXiv 2610.24628](https://arxiv.org/abs/2610.24628)
- **Qwen comparison only:** vendor figures for Qwen3.6-27B (dense) are 77.2% SWE-bench Verified (internal bash+edit scaffold, 200K context) and 59.3% Terminal-Bench 2.0 (Harbor/Terminus-2). Qwen3.5-27B scored 75.0 / 41.6 and Qwen3.6-35B-A3B 73.4. These come from mirrors of the official card, so verify against the original **[fetched, mirror]** — [Azure catalog](https://ai.azure.com/catalog/models/qwen--qwen3.6-27b); [HF mirror](https://huggingface.co/edsonts/Qwen3.6-27B)

**Previous generation (2025)**
- **GPT-OSS-20B** (OpenAI, Aug 2025, 20.9B total / 3.6B active MoE). OpenAI reports 60.7% SWE-bench Verified (high reasoning), 53.2 at medium and 37.4 at low; τ-Bench Retail 54.4, Airline 38.0. It must be used with the **harmony** format (analysis / commentary = tool calls / final channels) **[fetched]** — [HF card](https://huggingface.co/openai/gpt-oss-20b); [OpenAI model card PDF](https://cdn.openai.com/pdf/419b6906-9da6-406c-a19d-1bb078ac7637/oai_gpt-oss_model_card.pdf)
  - An independent 2026 reproduction got 60.4% at high effort and argues the scores may not carry over to a different harness **[fetched]** — [arXiv 2604.00362](https://arxiv.org/pdf/2604.00362). Contrast: Z.ai's and NVIDIA's own runs put GPT-OSS-20B at **34.0** on SWE-bench Verified ([GLM-4.7-Flash card](https://huggingface.co/zai-org/GLM-4.7-Flash); [Nemotron report](https://arxiv.org/html/2512.20848v1)), a 27-point gap.
- **Devstral Small 1.0 (May 2025)**: 46.8% SWE-bench Verified with OpenHands. It was trained with All Hands AI specifically for the OpenHands scaffold. **[prior]** — [Mistral: Devstral](https://mistral.ai/news/devstral); a 46.8% figure for the 2505 version also appears in [Modal](https://modal.com/resources/best-open-source-models-swe-bench-coding-agents) **[fetched]**. Mistral published a Devstral training paper **[fetched title only]** — [arXiv 2509.25193](https://arxiv.org/html/2509.25193v1)
- **Seed-OSS-36B-Instruct** (ByteDance, Aug 2025, dense): SWE-bench Verified ≈56 with OpenHands. It has a user-settable "thinking budget" that the model tracks while reasoning, and 512K native context **[prior]** — [HF card](https://huggingface.co/ByteDance-Seed/Seed-OSS-36B-Instruct)
- **Mistral Small 3.1/3.2 (24B)** and **Magistral Small (24B reasoning)** are general models. Devstral is the agentic derivative of the same base **[prior]** — [Mistral docs](https://docs.mistral.ai/getting-started/models/)
- **Gemma 3 27B** is weak at agentic work: 16.2% on τ2 average per Google's own Gemma 4 card **[fetched]** — [HF card](https://huggingface.co/google/gemma-4-31B-it). Its tool calling depends on prompting, with no dedicated tool tokens **[prior]** — [Google Gemma function-calling docs](https://ai.google.dev/gemma/docs/capabilities/function-calling)
- **SWE-Swiss-32B**: 60.2% SWE-bench Verified (Qwen2.5-based fine-tune) **[fetched, secondary]** — [Modal](https://modal.com/resources/best-open-source-models-swe-bench-coding-agents)

### Inferences
- For a December 2026 build, the realistic non-Qwen shortlist is Gemma 4 31B (dense, strongest τ2, general tool use), Devstral Small 2 (best coding-agent SWE-bench number in the 24B dense class) and GLM-4.7-Flash or Gemma 4 26B-A4B (MoE with roughly 3–4B active, so much faster on local hardware). Qwen3.6-27B is likely still ahead on coding-agent benchmarks.
- An EDA agent works mostly with tool APIs and structured files, not repository patching. τ2/BFCL-style tool-use scores are probably more predictive for it than SWE-bench. On τ2, Gemma 4 31B and GLM-4.7-Flash lead the non-Qwen field.
- The GPT-OSS-20B gap (60.7 in OpenAI's harness vs 34.0 in OpenHands) is the clearest single piece of evidence that harness fit can matter as much as model choice in this size class.

### Gaps
- No independent, same-harness comparison of Gemma 4, Devstral Small 2, GLM-4.7-Flash and Nemotron 3 Nano on SWE-bench, Terminal-Bench or BFCL was found.
- No SWE-bench or Terminal-Bench numbers were found for Gemma 4, and no BFCL numbers for Devstral Small 2.
- The researcher did not verify the EXAONE 4.x, OLMo 3, Granite 4, IBM, Kimi/DeepSeek distill or Magistral 1.2 agentic numbers in this session. Releases dated Nov–Dec 2026 were searched for, but no new 20–40B non-Qwen agentic release was confirmed beyond Muse Glimmer 30B (Oct 2026).
- The morphllm "Best Ollama models (November 2026)" aggregator returned HTTP 429 and could not be read: https://www.morphllm.com/best-ollama-models

## 2. Harness choices that matter most for small models (tools, formats, constrained decoding, reasoning)

### Takeaway
The evidence most strongly supports these choices: (a) a small, model-shaped tool surface and schemas; (b) the tool-call
format the model was trained on (harmony for GPT-OSS, native tool tokens for Gemma 4, the OpenHands or Vibe style for
Devstral); (c) whole-file or search/replace edits rather than free-form diffs for weaker models; (d) grammar-constrained
decoding as a *syntax repair* layer. Constrained decoding removes malformed calls but does not fix wrong calls, and
hard schema constraints can lower task accuracy or stop a model from abstaining. Thinking modes help on multi-turn
agentic benchmarks, but only if the reasoning is preserved across tool turns as each vendor specifies.

### Cited findings
**Tool surface and schemas**
- "Don't Adapt Small Language Models for Tools; Adapt Tool Schemas to the Models" (2025) adapts schemas, not weights, to small models. It finds that constrained generation substantially improves RoTBench by eliminating format errors, and that enum restrictions on tool names push the model to call a tool when it should abstain **[fetched, search excerpt]** — [arXiv 2510.07248](https://arxiv.org/pdf/2510.07248)
- Cline's local-model docs recommend **"Use Compact Prompt"**, which cuts the system prompt by about 90%. They also advise keeping tasks focused and starting a new task when context grows. The trade-off is reduced features and less nuanced answers **[fetched]** — [Cline docs](https://docs.cline.bot/running-models-locally/overview); [Cline blog](https://cline.bot/blog/local-models-amd)
- mini-SWE-agent uses a single bash tool, no tool-calling API and a linear history. It is a deliberately minimal scaffold used for cross-model leaderboards. Vals.ai lists its top SWE-bench Verified entry as running under mini-SWE-agent **[prior for design; fetched for leaderboard]** — [mini-swe-agent repo](https://github.com/SWE-agent/mini-swe-agent); [Vals.ai](https://www.vals.ai/benchmarks/swebench)
- Earlier evidence that fewer offered tools help small models: dynamically cutting the tool list before function calling improved success and latency on edge devices **[prior]** — ["Less is More", arXiv 2411.15399](https://arxiv.org/abs/2411.15399)

**Tool-call format: JSON vs code actions**
- CodeAct (Python code as the action space) reported up to 20% higher success than JSON or text actions on its multi-tool benchmark across 17 LLMs, including open models **[prior]** — [arXiv 2402.01030](https://arxiv.org/abs/2402.01030). smolagents builds its CodeAgent on this idea **[prior]** — [smolagents docs](https://huggingface.co/docs/smolagents/index)
- GPT-OSS "will not work correctly" outside harmony format **[fetched]** — [HF card](https://huggingface.co/openai/gpt-oss-20b). Gemma 4 uses dedicated control tokens for function calls **[fetched, secondary]** — [Layer3](https://www.layer3labs.io/guides/gemma-4-explained)
- A 2026 paper found that under a JSON-Schema constraint, the tool-invocation rate of every open-weight model tested fell to zero. The cause was the schema automaton blocking the `<` that opens Qwen's `<tool_call>` tag. Format-level constraints can therefore collide with a model's native tool-call syntax **[fetched, search excerpt]** — [arXiv 2608.13959](https://arxiv.org/html/2608.13959)

**Constrained / grammar decoding**
- On 0.6B–4B models over 14 tasks (Outlines, XGrammar vs native), constrained decoding raised schema validity from 78.6–92.9% to 100% for all models. Type-coercion errors were fully fixed. Instruction-semantic failures such as multi-step function calling were not **[fetched]** — [arXiv 2609.23742](https://arxiv.org/abs/2609.23742)
- "The Constraint Tax" (2026): hard tool-call schema decoding kept validity at 100% but cut executable accuracy to 48.0%. Constraints help when they remove syntax failures without disrupting the task search. They hurt when they "convert visible format failures into valid wrong decisions" **[fetched, search excerpt]** — [arXiv 2605.26128](https://arxiv.org/html/2605.26128)
- "Repair, Not Improvement" (2026): for checkpoints that already emitted valid calls, the schema changed BFCL AST accuracy by 0.0 points. Gains come from repairing malformed output, not from better decisions **[fetched, search excerpt]** — [arXiv 2608.13959](https://arxiv.org/pdf/2608.13959)
- JSONSchemaBench compares constrained-decoding frameworks on coverage, efficiency and quality. The frameworks differ widely in which schema features they support **[fetched title/summary]** — [arXiv 2501.10868](https://arxiv.org/pdf/2501.10868)
- Earlier result: strict format restrictions (JSON mode) can hurt reasoning compared with free-form answers that are parsed afterwards **[prior]** — ["Let Me Speak Freely?", arXiv 2408.02442](https://arxiv.org/abs/2408.02442)

**Edit formats (Aider)**
- Aider gives weaker models "whole" (full-file) edits, stronger models "diff" (search/replace) and GPT-4-Turbo-class models "udiff". The unified-diff format made GPT-4 Turbo much less "lazy" on Aider's laziness benchmark **[prior]** — [Aider edit formats](https://aider.chat/docs/more/edit-formats.html); [Aider unified diffs post](https://aider.chat/2023/12/21/unified-diffs.html)
- Aider's architect/editor mode splits reasoning (architect) from producing well-formed edits (editor). It set a state-of-the-art score in 2024 using a strong architect with a cheaper editor **[prior]** — [Aider architect post](https://aider.chat/2024/09/26/architect.html)

**Reasoning/thinking modes**
- GLM-4.7-Flash requires "Preserved Thinking" for multi-turn agentic tasks **[fetched]** — [HF card](https://huggingface.co/zai-org/GLM-4.7-Flash). Gemma 4 keeps thinking only on tool-call turns **[fetched]** — [HF card](https://huggingface.co/google/gemma-4-31B-it)
- GPT-OSS-20B SWE-bench Verified by reasoning effort: high 60.7, medium 53.2, low 37.4 (vendor) **[fetched]** — [HF card](https://huggingface.co/openai/gpt-oss-20b)

### Inferences
- Treat grammar-constrained decoding as a syntax backstop and keep an "abstain / no tool" path open. Do not force a tool-name enum without a "none" or "respond" option. Measure call *correctness* separately from schema validity.
- A schema constraint must wrap the model's native tool syntax (harmony channel, Gemma tool tokens, the model's own tags). Bolting a generic JSON grammar on top can break tool calling entirely.
- For PCB/KiCad editing, the Aider lesson suggests giving small models whole-object replacement or exact search/replace operations on S-expressions, or better, semantic tool APIs. Free-form diffs are a poor fit.
- Reasoning effort is a large lever for small models: 23 points between low and high effort for GPT-OSS-20B. The harness should budget tokens for it and must not strip reasoning between tool turns.

### Gaps
- No controlled study was found comparing JSON tool calls, XML tool calls and code actions on the specific 2026 models (Gemma 4, Devstral Small 2).
- No published Aider polyglot results were found for Gemma 4 or Devstral Small 2 under different edit formats in this session.

## 3. Task decomposition, planner–executor, advisors, routing, verifiers, test-time compute

### Takeaway
2026 papers show that letting a small executor consult a stronger advisor only when needed recovers a large part of
the frontier gap for a fraction of the cost. In planner–executor teams, most of the cost comes from the executor, so
running a small executor pays off. Verifier-heavy best-of-N for 32B SWE agents adds roughly 15–17 points in 2025
studies. Feedback from a real engine (closed loop) beats open-loop plan-then-execute, which matters directly for PCB
work.

### Cited findings
- **ARIA ("Ask Your Advisor", 2026):** a cheap executor plus a meta-controller that decides SILENT or CONSULT at checkpoints, learned by Monte Carlo control with a consultation-cost penalty. On SWE-bench Verified, Terminal-Bench 2.1 and τ²-bench it recovers **44–81% of the gap** between executor-only and executor+advisor at **under half the advisor's cost**. It beat 10 baselines, including routing/cascading (FrugalGPT, RouteLLM), fixed and prompted consultation, and random placement at matched advice volume. Neither model is retrained **[fetched]** — [arXiv 2610.13870](https://arxiv.org/abs/2610.13870). Search excerpt figures: SWE-bench executor-only 18.0% at $11.48, advisor-only 62.0% at $45.90, ARIA 48.0% at $22.09 **[fetched, search excerpt; not verified in full text]** — [arXiv PDF](https://arxiv.org/pdf/2610.13870)
- **Agent teams cost frontier (2026):** a GPT-5.4 planner with a MiniMax-M2.7 executor reached 76.2% at $0.021/task, against 72.4% at $0.029 for MiniMax-M2.7 alone. The executor uses a median 6× more dollars per task than the planner **[fetched, search excerpt]** — [arXiv 2606.20629](https://arxiv.org/pdf/2606.20629)
- Related 2026 work on when delegation pays off in code repair **[fetched, title only]** — [JevCoder, arXiv 2610.19596](https://arxiv.org/pdf/2610.19596); [AgentBaton, arXiv 2610.35959](https://arxiv.org/pdf/2610.35959)
- **Goose lead/worker:** a strong lead model handles the first turns (default 3), then a cheaper worker takes over, with fallback to the lead after repeated failures (`GOOSE_LEAD_FAILURE_THRESHOLD`, `GOOSE_LEAD_FALLBACK_TURNS`). Sources conflict on whether it is still current: a June 2025 Goose blog says it was replaced by a `/plan` Planning Mode **[fetched]** — [Goose docs](https://block.github.io/goose/docs/tutorials/lead-worker); [Goose blog](https://goose-docs.ai/blog/2025/06/16/multi-model-in-goose)
- **PCBWorld (2026, KiCad routing gym):** with the same action space, *interactive* (closed-loop with the engine) scored far better than *plan-and-execute* (open loop) and *engine-free* (writing .kicad_pcb directly). GPT-5.4 completion was 0.65 / 0.19 / 0.02 and design-rule violations 1.31 / 16.28 / 34.58. Only GPT-5.4-nano had parse failures, at 10% of boards and only in engine-free mode **[fetched]** — [arXiv 2607.05915](https://arxiv.org/html/2607.05915)
- **Verifier-heavy loops for 32B SWE agents [prior]:**
  - R2E-Gym 32B: about 34% pass@1, rising to about 51% with hybrid (execution + execution-free) verifiers — [arXiv 2504.07164](https://arxiv.org/abs/2504.07164)
  - DeepSWE (32B, RL): 42.2% pass@1, 59% with test-time scaling — [Together AI blog](https://www.together.ai/blog/deepswe)
  - SWE-Gym: a trained verifier for best-of-N gave sizable gains for 32B agents — [arXiv 2412.21139](https://arxiv.org/abs/2412.21139)
- Routing/cascade background **[prior]**: [FrugalGPT, arXiv 2305.05176](https://arxiv.org/abs/2305.05176); [RouteLLM, arXiv 2406.18665](https://arxiv.org/abs/2406.18665). NVIDIA's position paper argues that small models should do most agent subtasks, with large models called selectively — [arXiv 2506.02153](https://arxiv.org/abs/2506.02153)

### Inferences
- For a long-running PCB agent, the most supported architecture is: a small model executes narrow, tool-grounded steps in closed loop with KiCad (DRC/ERC as the verifier), and a stronger model is consulted at checkpoints or on repeated failure. An ARIA-style policy, or a simple failure-count trigger like Goose's, decides when.
- PCBWorld's interactive vs open-loop gap means a big-model plan should be executed one step at a time with engine feedback, not as a single batch.
- Deterministic checkers (DRC, ERC, netlist diff, kicad-cli acceptance) give small models free outcome verifiers. Best-of-N plus checker selection is the cheapest test-time compute lever, since it needs no learned reward model.

### Gaps
- The model pairs and full numbers in the ARIA and agent-team papers were not verified in the full text.
- No study was found that uses a 20–40B open model as the executor with a frontier advisor on EDA tasks specifically.

## 4. Context limits and harness responses

### Takeaway
Effective context for small models sits far below the advertised 128K–256K windows. The best-evidenced cheap
response is observation masking: replace old tool outputs with placeholders. It matched LLM summarization at about
half the cost in SWE-agent. Add compact prompts, fresh sub-tasks and retrieval rather than long transcripts.

### Cited findings
- "The Complexity Trap" (JetBrains, NeurIPS 2025 DL4C): in SWE-agent on SWE-bench Verified, observation masking halves cost relative to the raw agent while matching or slightly beating LLM summarization's solve rate (Qwen3-Coder 480B: 54.8% masking vs 53.8% summarization). The study also tested Qwen3-32B with and without thinking. A hybrid strategy cut cost a further 7% vs masking and 11% vs summarization **[fetched]** — [arXiv 2508.21433](https://arxiv.org/abs/2508.21433)
- RULER: many models claiming 32K+ context fail to hold performance at 32K on synthetic multi-hop and aggregation tasks **[prior]** — [arXiv 2404.06654](https://arxiv.org/abs/2404.06654)
- NoLiMa: when needle and question share no literal words, most models fall well below their short-context baselines by 32K **[prior]** — [arXiv 2502.05167](https://arxiv.org/abs/2502.05167)
- Chroma "Context Rot": performance degrades non-uniformly as input length grows, even on simple tasks, and distractors make it worse **[prior]** — [Chroma research](https://research.trychroma.com/context-rot)
- Cline for local models: compact prompt, focused tasks, start a new task when context gets large **[fetched]** — [Cline docs](https://docs.cline.bot/running-models-locally/overview)
- The community Gemma 4 26B-A4B quant fits 16 GB with 65K context. Practical local context is set by KV-cache memory, not the 256K spec **[fetched, anecdotal]** — [HF discussion](https://huggingface.co/unsloth/gemma-4-26B-A4B-it-GGUF/discussions/42)
- PCBWorld serialises board state as a pruned S-expression with only routing-relevant fields. Its action history flags the most recent rejected or no-effect action, so observations are compact and task-filtered **[fetched]** — [arXiv 2607.05915](https://arxiv.org/html/2607.05915)

### Inferences
- For KiCad files, never paste whole .kicad_sch or .kicad_pcb files into a small model. Give it query tools that return pruned, task-relevant S-expression or JSON slices (the PCBWorld approach), mask old observations, and restart sub-tasks with a written handoff state.
- Budget about 32K tokens of working context for 20–40B models, whatever the advertised window. This is an inference from RULER, NoLiMa and context-rot plus local KV limits.

### Gaps
- No 2026 long-context agentic benchmark results were found for Gemma 4, Devstral Small 2 or GLM-4.7-Flash specifically.

## 5. Agent-specific fine-tuning and "harness matching"

### Takeaway
Agent-tuned small models are trained inside a particular scaffold and do best in it. A harness for such a model
should copy that scaffold's tool names, formats and loop conventions, or accept large losses. GPT-OSS-20B shows the
size of the loss: 60.7% in OpenAI's harness against 34.0% in third-party OpenHands runs.

### Cited findings
- GPT-OSS-20B: vendor 60.7% vs 34.0% measured by Z.ai and NVIDIA (OpenHands for NVIDIA). An independent reproduction (60.4%) warns that scores may not carry over across harnesses **[fetched]** — [HF card](https://huggingface.co/openai/gpt-oss-20b); [GLM-4.7-Flash card](https://huggingface.co/zai-org/GLM-4.7-Flash); [Nemotron 3 Nano report](https://arxiv.org/html/2512.20848v1); [arXiv 2604.00362](https://arxiv.org/pdf/2604.00362)
- Devstral was built with All Hands AI for OpenHands (v1). Devstral 2 ships with Mistral's own Vibe CLI **[prior for v1; fetched for v2]** — [Mistral Devstral](https://mistral.ai/news/devstral); [Mistral Devstral 2](https://mistral.ai/news/devstral-2-vibe-cli/)
- Qwen3.6-27B's SWE-bench number uses an *internal* scaffold and its Terminal-Bench number uses Terminus-2. Vendors increasingly report each benchmark in a different harness **[fetched, mirror]** — [Azure catalog](https://ai.azure.com/catalog/models/qwen--qwen3.6-27b)
- Agent-trajectory training for 32B models **[prior]**:
  - SWE-smith / SWE-agent-LM-32B: about 40% SWE-bench Verified, trained on SWE-agent trajectories — [arXiv 2504.21798](https://arxiv.org/abs/2504.21798)
  - SWE-Gym — [arXiv 2412.21139](https://arxiv.org/abs/2412.21139)
  - R2E-Gym — [arXiv 2504.07164](https://arxiv.org/abs/2504.07164)
  - DeepSWE (rLLM, R2E-Gym environments) — [Together AI](https://www.together.ai/blog/deepswe)
  - SkyRL — [NovaSky](https://novasky-ai.github.io/posts/skyrl-v0/)
- PCBWorld authors found that a compact PPO policy beat every LLM agent at routing, and suggest RL fine-tuning of LLMs as future work **[fetched]** — [arXiv 2607.05915](https://arxiv.org/html/2607.05915)

### Inferences
- Pick the model and the scaffold together. With Devstral Small 2, mirror Vibe or OpenHands tool conventions. With GPT-OSS, use harmony natively. With Gemma 4 and GLM-4.7-Flash, use the chat template's native tool tokens and the vendor's preserved-thinking rules.
- Trajectory fine-tuning on the project's own KiCad tool API is the route to a large jump on domain tasks. The SWE-smith and SWE-Gym recipes are the template. That is a training project, not a harness setting.

### Gaps
- No public study was found that measures one 20–40B model across mini-SWE-agent, OpenHands, opencode, Cline and Goose on the same benchmark in 2026.

## 6. Local deployment: quantization, serving, failure modes

### Takeaway
4-bit (AWQ/GPTQ) and FP8 quantization mostly preserve tool-calling accuracy on structured benchmarks, with a 1–3%
drop. Real-world application tasks can lose 10–15%, and quantization changes trajectories and failure modes even when
final accuracy holds. Serving backend and chat-template details are a real source of variance.

### Cited findings
- ACBench (ICML 2025), 15 models and 12 tasks: 4-bit quantization keeps workflow generation and tool use within 1–3% but loses 10–15% on real-world application accuracy. GPTQ 4-bit and FP8 performed best, and quantization beat pruning **[fetched, search excerpt]** — [arXiv 2505.19433](https://arxiv.org/html/2505.19433v2); [PMLR](https://proceedings.mlr.press/v267/dong25k.html)
- "Beyond Accuracy: How Quantization Affects Coding Agents" (NeurIPS 2026): BF16 vs 4-bit AWQ/GPTQ on Qwen2.5-Coder and **Devstral** showed no statistically significant loss in accuracy, but solve trajectories, tool-use patterns and terminal failure modes changed **[fetched, search excerpt]** — [arXiv 2611.02368](https://arxiv.org/pdf/2611.02368); [NeurIPS page](https://neurips.cc/virtual/2026/171237)
- Polish agentic tool use from 8-bit to 2-bit: the 7B model was flat within noise from 8-bit down to 3-bit, and quantization thresholds replicated across models but failure modes did not **[fetched, search excerpt]** — [arXiv 2609.32042](https://arxiv.org/pdf/2609.32042)
- A local data-engineering agent study: a 4-bit 9B model scored 80.0% against 81.3% in BF16 **[fetched, search excerpt]** — [arXiv 2610.11482](https://arxiv.org/pdf/2610.11482)
- Serving-backend sensitivity: the same model behaved differently on vLLM and SGLang, so pin the engine version **[fetched, search excerpt]** — [arXiv 2611.10845](https://arxiv.org/pdf/2611.10845)
- Common failure modes and mitigations (looping, malformed calls, premature stop): PCBWorld's harness flags the last rejected or no-effect action back to the model **[fetched]** — [arXiv 2607.05915](https://arxiv.org/html/2607.05915). Goose falls back to a stronger model after N worker failures **[fetched]** — [Goose docs](https://block.github.io/goose/docs/tutorials/lead-worker)

### Inferences
- Q4/AWQ 4-bit is acceptable for 20–40B agent models. Prefer Q5/Q6 or FP8 if memory allows, because long-horizon "real application" tasks are where losses show up. Re-run the harness's own eval after any quant change, since trajectories shift even when pass rates do not.
- Mitigations to build in: repeat-action and loop detection (hash the last k actions), error-feedback retries carrying the parse error text, a cap on consecutive failures that escalates to an advisor model, and explicit "no-effect" signals from tools.

### Gaps
- No measured comparison of tokens/s or prompt-cache hit rates across llama.cpp, vLLM and SGLang for Gemma 4 or Devstral Small 2 was gathered in this session.
- No quantitative study of looping or premature-stop rates by model size was found.

## 7. Small models on engineering/EDA/hardware tasks

### Takeaway
2026 has a burst of KiCad- and PCB-focused LLM benchmarks, but none evaluates 20–40B open-weight models directly. The
consistent lesson is to keep the model in closed loop with the real EDA engine and verify every step.

### Cited findings
- **PCBWorld**: a KiCad Gym with 58 Python APIs and 6 routing actions. It evaluated GPT-5.4, mini and nano, and Qwen3.5-397B, with no small open models. Interactive mode beats plan-and-execute, which beats engine-free. "Routing ability scales with model capacity". A PPO policy beat all LLMs **[fetched]** — [arXiv 2607.05915](https://arxiv.org/html/2607.05915)
- **PCB-QA**: 480 QA pairs from KiCad designs, testing schematic comprehension from PDF, KiCad exports or JSON netlists **[fetched, search excerpt]** — [arXiv 2606.23704](https://arxiv.org/pdf/2606.23704)
- **pcbGPT** (KIT and Bosch Sensortec): natural language to KiCad-compatible schematic drafts on 20 embedded/IoT tasks. The choice of LLM "matters a lot" **[fetched, search excerpt]** — [arXiv 2606.01188](https://arxiv.org/html/2606.01188v1)
- **PCBSchemaGen**: the LLM writes SKiDL Python that compiles to KiCad schematics, with reward-guided generation and a structured verifier on 227 tasks. This is a code-action approach to EDA **[fetched, search excerpt]** — [arXiv 2602.00510](https://arxiv.org/html/2602.00510)
- **DRCY**: multi-agent hardware design review against manufacturer-recommended connections, run as a CI action **[fetched, search excerpt]** — [arXiv 2603.15672](https://arxiv.org/pdf/2603.15672)
- Agentic EDA handoff perspective **[fetched, title only]** — [arXiv 2606.19795](https://arxiv.org/pdf/2606.19795)

### Inferences
- Code-action interfaces (SKiDL or Python over a KiCad API) plus a deterministic verifier are the pattern most likely to suit small models. They play to code-pretraining strength (CodeAct) and give exact error feedback.

### Gaps
- No published results were found for Gemma 4, Devstral, GLM-4.7-Flash, Nemotron or GPT-OSS-20B on PCB-QA, PCBWorld, pcbGPT or PCBSchemaGen. Measuring this would need running those benchmarks locally.
