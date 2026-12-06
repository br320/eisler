# Qwen Code and Qwen models in the ~27–35B class: getting the best agentic performance (as of 2026-12-06)

Scope note. Qwen Code facts come from a shallow clone of `QwenLM/qwen-code` at commit `ca374af` (2026-12-06, package
version 0.29.5). Repo links point at `main`, so line positions may drift. Model facts come from the official Hugging
Face model cards and chat templates, which were downloaded and read directly. Community sources are labelled as such.
Some figures came only from search-result summaries. Those are marked "(search summary, page not opened)".

## Q0. Which Qwen models in the 27–35B class exist as of December 2026, and how do they differ?

### Takeaway
The class now spans four generations. **Qwen3** (2025) has dense Qwen3-32B, MoE Qwen3-30B-A3B and its 2507 split, and
Qwen3-Coder-30B-A3B. These use standard attention and, except the Coder, Hermes JSON tool calls. **Qwen3.5** (Feb 2026)
has 27B dense and 35B-A3B. **Qwen3.6** (Apr 2026) has 27B dense and 35B-A3B. **Qwen3.8-27B** (Aug 2026) is dense.
**Qwen4-35B-A3B** (Dec 2026) is MoE. The Qwen3.5 and later models are hybrid Gated-DeltaNet, natively multimodal, think by
default and emit Qwen3-Coder-style XML tool calls. On Qwen's own numbers, the dense 27B is the strongest agentic choice
in each generation. Qwen3.8-27B is the strongest open model in the class.

### Cited Findings
**Model lineup (HF `createdAt` from the HF API)**
- Qwen3.5-27B and Qwen3.5-35B-A3B were both created 2026-02-24. Qwen3.6-35B-A3B was created 2026-04-15 and Qwen3.6-27B on 2026-04-21. Qwen3.8-27B was created 2026-08-05, and Qwen4-35B-A3B on 2026-12-03 (last modified 2026-12-04). — [HF API Qwen4-35B-A3B](https://huggingface.co/api/models/Qwen/Qwen4-35B-A3B); [HF API Qwen3.8-27B](https://huggingface.co/api/models/Qwen/Qwen3.8-27B); [HF API Qwen3.6-27B](https://huggingface.co/api/models/Qwen/Qwen3.6-27B)
- I found no open-weight Qwen3.7 model in this size range, and no dense ~32B model in Qwen3.5 or later. Qwen3.7 appears only as API models (qwen3.7-plus, qwen3.7-max) in Qwen Code's docs. The Qwen4 flagship, Qwen4-Max, is API-only, announced 2026-11-16, with "2.4 trillion total parameters" (secondary news source). — [Qwen Code remove-loop-detection design doc](https://github.com/QwenLM/qwen-code/blob/main/docs/design/2026-11-25-remove-loop-detection.md); [Constellation Research](https://www.constellationr.com/insights/news/alibaba-releases-qwen4-max)

**Architecture by model**
- **Qwen3.5-27B** is a dense "Causal Language Model with Vision Encoder" with 64 layers, hidden size 5120 and the layout "16 × (3 × (Gated DeltaNet → FFN) → 1 × (Gated Attention → FFN))". Gated Attention has 24 Q heads and 4 KV heads. Native context is 262,144 tokens, extensible to 1,010,000 with YaRN (factor 4.0). It has an MTP head. — [HF Qwen/Qwen3.5-27B](https://huggingface.co/Qwen/Qwen3.5-27B)
- **Qwen3.6-27B** has the same dense architecture as Qwen3.5-27B. It was the "first open-weight Qwen3.6 variant" in the dense line. Its card now says "A newer version of this model is available: Qwen/Qwen3.8-27B". — [HF Qwen/Qwen3.6-27B](https://huggingface.co/Qwen/Qwen3.6-27B)
- **Qwen3.6-35B-A3B** is MoE with 35B total and 3B active parameters. It has 40 layers of Gated DeltaNet and Gated Attention blocks, each followed by an MoE block. There are 256 experts, with 8 routed and 1 shared active per token. Context is 262,144 native, extensible to 1,010,000 with YaRN. — [HF Qwen/Qwen3.6-35B-A3B](https://huggingface.co/Qwen/Qwen3.6-35B-A3B)
- **Qwen3.8-27B** is dense ("listed as 28B params, BF16") with the same 64-layer hybrid layout. Context is 262,144 native, extensible to 1M with YaRN. It is Apache-2.0. — [HF Qwen/Qwen3.8-27B](https://huggingface.co/Qwen/Qwen3.8-27B); [eWeek](https://www.eweek.com/news/alibaba-qwen3-8-27b-license-apac-china/)
- **Qwen4-35B-A3B** is MoE with 35B total and 3B active parameters, "plus 20B n-gram embedding and 2B MTP".
  - Layout: "10 × (3 × (Gated DeltaNet → MoE) → 1 × (Qwen Sparse Attention → MoE))", with a sparse budget of 512 blocks or 2048 tokens. There are 256 experts, with 8 routed and 1 shared active.
  - Context is 1,048,576 tokens native. It is Apache-2.0.
  - The tokenizer is a new Python/tiktoken "Qwen4 Chat Encoding". The Jinja template is shipped "for backward compatibility only". — [HF Qwen/Qwen4-35B-A3B](https://huggingface.co/Qwen/Qwen4-35B-A3B); [README-tokenizer.md](https://huggingface.co/Qwen/Qwen4-35B-A3B/raw/main/README-tokenizer.md)
- **Qwen3-32B** is dense with 32,768 native context, or 131,072 with YaRN. It is a hybrid-thinking model with `/think` and `/no_think` soft switches. — [HF Qwen/Qwen3-32B](https://huggingface.co/Qwen/Qwen3-32B)
- **Qwen3-30B-A3B-Instruct-2507** is non-thinking only, with 262,144 native context. It reaches up to 1M tokens via Dual Chunk Attention and MInference, which needs `config_1m.json` and "approximately 240 GB of total GPU memory". — [HF Qwen/Qwen3-30B-A3B-Instruct-2507](https://huggingface.co/Qwen/Qwen3-30B-A3B-Instruct-2507)
- **Qwen3-Coder-30B-A3B-Instruct** has 30.5B total and 3.3B active parameters, 48 layers, and 128 experts with 8 active. Context is 262,144 native, or up to 1M with YaRN. It is non-thinking only and uses "a specially designed function call format". — [HF Qwen/Qwen3-Coder-30B-A3B-Instruct](https://huggingface.co/Qwen/Qwen3-Coder-30B-A3B-Instruct)

**Qwen's own agentic numbers, by model**
- **Qwen3.5 generation** (from the Qwen3.5-27B card, 27B vs 35B-A3B):

  | Benchmark | Qwen3.5-27B | Qwen3.5-35B-A3B |
  |---|---|---|
  | SWE-bench Verified | 72.4 | 69.2 |
  | Terminal Bench 2 | 41.6 | 40.5 |
  | BFCL-V4 | 68.5 | 67.3 |
  | TAU2-Bench | 79.0 | 81.2 |

  — [HF Qwen/Qwen3.5-27B](https://huggingface.co/Qwen/Qwen3.5-27B)
- **Qwen3.6 generation** (from the Qwen3.6-27B card):

  | Benchmark | Qwen3.6-27B | Qwen3.6-35B-A3B | Qwen3.5-27B |
  |---|---|---|---|
  | SWE-bench Verified | 77.2 | 73.4 | 75.0 |
  | SWE-bench Pro | 53.5 | 49.5 | 51.2 |
  | SWE-bench Multilingual | 71.3 | 67.2 | 69.3 |
  | Terminal-Bench 2.0 | 59.3 | 51.5 | 41.6 |
  | SkillsBench Avg5 | 48.2 | 28.7 | 27.2 |
  | Claw-Eval Pass^3 | 60.6 | 50.0 | 46.2 |

  Reference points on the same card: Qwen3.5-397B-A17B scores 76.2 on SWE-bench Verified and Claude 4.5 Opus 80.9. — [HF Qwen/Qwen3.6-27B](https://huggingface.co/Qwen/Qwen3.6-27B)
- Qwen3.5-27B's SWE-bench Verified score differs between cards: 72.4 on its own card and 75.0 on the Qwen3.6-27B card. The Qwen3.6 card says the team "corrected some problematic tasks" (in SWE-bench Pro), so the scaffold or task set may differ. — [HF Qwen3.5-27B](https://huggingface.co/Qwen/Qwen3.5-27B); contradicted by [HF Qwen3.6-27B](https://huggingface.co/Qwen/Qwen3.6-27B)
- **Qwen3.8-27B vs Qwen3.6-27B** (from the Qwen3.8-27B card):

  | Benchmark | Qwen3.8-27B | Qwen3.6-27B |
  |---|---|---|
  | Terminal Bench 2.1 (Terminus) | 73.0 | 63.4 |
  | SWE-bench Pro | 61.7 | 53.5 |
  | DeepSWE 1.1 | 42.2 | 13.3 |
  | QwenSWEBench | 79.0 | 49.3 |
  | IFBench | 79.5 | 69.1 |

  The card does not report SWE-bench Verified, BFCL or TAU2. — [HF Qwen/Qwen3.8-27B](https://huggingface.co/Qwen/Qwen3.8-27B)
- **Qwen4-35B-A3B**: most benchmark scores are only in a chart image. The text lists "Deep SWE (datacurve): 61.8 (community run, Harbor-style harness)", "Terminal-Bench 4.1: 21.2" and GPQA Diamond 86.9. — [HF Qwen/Qwen4-35B-A3B](https://huggingface.co/Qwen/Qwen4-35B-A3B)
- **Qwen3-30B-A3B-Instruct-2507** (non-thinking): BFCL-v3 65.1, TAU2-Retail 57.0, TAU2-Airline 38.0, TAU2-Telecom 12.3. The original Qwen3-30B-A3B in non-thinking mode scored BFCL-v3 58.6 and TAU2-Retail 31.6. — [HF Qwen3-30B-A3B-Instruct-2507](https://huggingface.co/Qwen/Qwen3-30B-A3B-Instruct-2507)

### Inferences
- If the target hardware fits a dense 27B, the dense 27B is the strongest choice in every generation. Its lead over the 35B-A3B MoE is largest on long-horizon terminal and agentic work: SkillsBench 48.2 vs 28.7, and Terminal-Bench 59.3 vs 51.5 for Qwen3.6. The MoE is about 9× cheaper per token in active parameters. It suits latency-bound or parallel-worker roles such as subagents and explorers.
- Qwen3-generation advice does not carry forward. That includes Hermes JSON tool calls, `/no_think` soft switches, temperature 0.6 for thinking, and 32K native context. Every model from Qwen3.5 on needs Qwen3-Coder-style XML tool parsing and `chat_template_kwargs` thinking control.

### Gaps
- I could not read Qwen4-35B-A3B's SWE-bench, BFCL or TAU2 numbers, which are only in a chart image. I found no Qwen4-27B dense release. A secondary source notes that the card does not mention one.
- I did not open the Qwen3-30B-A3B-Thinking-2507 card or the Qwen3-Coder-30B-A3B release blog, so their exact numbers and dates are not here.

## Q1. Qwen Code internals: what does it do specifically for Qwen models?

### Takeaway
By v0.29.5, Qwen Code has diverged far from Gemini CLI and now mostly mirrors Claude Code. Its prompts, compaction
format and tool names copy or align with claude-code's. Qwen-specific adaptations are narrow:
- model-dependent few-shot tool-call examples in the Qwen3-Coder XML dialect;
- an XML tool-call recovery parser for calls leaked into the content;
- a `<think>`/`<thinking>` tagged-thinking parser;
- `chat_template_kwargs.enable_thinking` and `preserve_thinking` plumbing;
- per-model context and output limits;
- tool-schema relaxation for llama.cpp grammars.

The team removed all loop detection in Nov 2026 after measuring that it killed productive runs. Qwen Code sets no
default sampling parameters.

### Cited Findings
**System prompt and few-shot tool-call examples**
- The identity line is: "You are Qwen Code, … developed by Alibaba Group, specializing in software engineering tasks." Main sections:
  - Core Mandates: answer from context first, read before changing, verify dependencies, default to no comments, preserve existing work, respect denied tools, plan before uncertain work.
  - Task Management, which covers `todo_write`.
  - Software Engineering Tasks: Plan, Implement, Adapt, Verify, and "Report outcomes faithfully".
  - Tone, Security, Using Your Tools, and sandbox sections.

  — [packages/core/src/core/prompts.ts](https://github.com/QwenLM/qwen-code/blob/main/packages/core/src/core/prompts.ts)
- Few-shot tool-call examples are chosen by model id in `getToolCallExamples()`:
  - `/qwen[^-]*-coder/i` and `/coder-model/i` get the Qwen3-Coder XML form (`<tool_call><function=run_shell_command><parameter=command>…`).
  - `/qwen[^-]*-vl/i` gets the Hermes JSON form (`<tool_call>{"name":…, "arguments":…}</tool_call>`).
  - `gemma4` gets the Gemma native form.
  - Any other model gets an empty string, so no examples at all.

  The env var `QWEN_CODE_TOOL_CALL_STYLE=qwen-coder|qwen-vl|gemma4|general` forces a style. Examples that use tools not declared in the session are filtered out (`filterToolCallExamples`). The XML example shows several parallel `read_file` calls in one turn, then `edit`, then a shell verification (`ruff check … && pytest`). — [prompts.ts](https://github.com/QwenLM/qwen-code/blob/main/packages/core/src/core/prompts.ts)
- One model-specific tweak targets Qwen4-Max: a "Plain Language" style rule is added only when `model === 'qwen4-max'`. — [prompts.ts](https://github.com/QwenLM/qwen-code/blob/main/packages/core/src/core/prompts.ts)

**Tool names and edit tool**
- Core tools: `read_file`, `write_file`, `edit`, `grep_search`, `glob`, `list_directory`, `run_shell_command`, `todo_write`, `save_memory`, `manage_memory`, `search_memory`, `agent`, `skill`, `enter_plan_mode`, `exit_plan_mode`, `web_fetch`, `web_search`, `ask_user_question`, `monitor`, `lsp`, `tool_search` and `exec` (code mode). There are also cron, task, team, worktree and artifact tools. — [packages/core/src/tools/tool-names.ts](https://github.com/QwenLM/qwen-code/blob/main/packages/core/src/tools/tool-names.ts)
- The edit tool is a search/replace tool with `file_path` (absolute), `old_string`, `new_string` and `replace_all`.
  - Its description requires reading the file first and says: "NEVER escape `old_string` or `new_string`… Must uniquely identify the single instance."
  - On a mismatch it applies `normalizeEditStrings` ("fuzzy whitespace, curly-quote, or Unicode escape normalization", plus a line-based match), except when recovering from a stale file read.

  — [packages/core/src/tools/edit.ts](https://github.com/QwenLM/qwen-code/blob/main/packages/core/src/tools/edit.ts); [packages/core/src/utils/editHelper.ts](https://github.com/QwenLM/qwen-code/blob/main/packages/core/src/utils/editHelper.ts)
- The prompt tells the model to prefer dedicated tools over the shell ("To read files use 'read_file' instead of cat…"), to call independent tools in parallel, and to always use absolute paths. — [prompts.ts](https://github.com/QwenLM/qwen-code/blob/main/packages/core/src/core/prompts.ts)

**Parsing tool calls and thinking**
- The XML tool-call fallback lives in `xml-tool-call-fallback.ts` and is called from `llm-chat.ts`. A finished turn with no structured `tool_calls` but XML calls in the content is parsed and turned into real calls.
  - It accepts `<function=NAME><parameter=K>…` and `<invoke name="…">` forms.
  - It decodes XML entities, so `edit` strings match the file. It strips exactly one newline after an open tag and before a close tag, keeping indentation.
  - It ignores calls inside fenced code or example blocks.
  - The code comment says: "some models (e.g. qwen3.8-max-preview in very long contexts) occasionally emit tool calls as raw XML in the content field instead of using the structured tool_calls array… See #8003."

  — [packages/core/src/core/xml-tool-call-fallback.ts](https://github.com/QwenLM/qwen-code/blob/main/packages/core/src/core/xml-tool-call-fallback.ts); [packages/core/src/core/llm-chat.ts](https://github.com/QwenLM/qwen-code/blob/main/packages/core/src/core/llm-chat.ts)
- A tagged-thinking parser turns `<think>`/`<thinking>` spans in streamed content into thought parts. It catches think-tag leaks when the server does not split `reasoning_content`. There is also a `trailing-thinking-tag-filter.ts`. — [packages/core/src/core/openaiContentGenerator/taggedThinkingParser.ts](https://github.com/QwenLM/qwen-code/blob/main/packages/core/src/core/openaiContentGenerator/taggedThinkingParser.ts)

**Thinking control and sampling**
- For local Qwen3.x models on vLLM or SGLang, set `"capabilities": {"reasoning": {"profile": "qwen-chat-template"}}`, which "sends `chat_template_kwargs.enable_thinking`… a top-level `enable_thinking` field is not read by them". Also set `contextWindowSize` to the server's `max_model_len`.
  - If the served model id does not start with `qwen` (e.g. `--served-model-name chat`), thinking control and the context window are not inferred, and the context falls back to a 200K default.
  - The docs' example server flags are `--enable-auto-tool-choice --tool-call-parser qwen3_xml --reasoning-parser qwen3`.

  — [docs/users/configuration/model-providers.md](https://github.com/QwenLM/qwen-code/blob/main/docs/users/configuration/model-providers.md)
- The DashScope provider sends `preserve_thinking: true` for "models that need `preserve_thinking` for multi-turn reasoning continuity". For Qwen 3.5/3.6/3.7 hybrids, thinking is a toggle via `enable_thinking`. Qwen 3.8 models have `reasoning_effort` tiers low, medium and xhigh (xhigh is the default). — [packages/core/src/core/openaiContentGenerator/provider/dashscope.ts](https://github.com/QwenLM/qwen-code/blob/main/packages/core/src/core/openaiContentGenerator/provider/dashscope.ts); [docs/design/2026-09-08-reasoning-model-presets.md](https://github.com/QwenLM/qwen-code/blob/main/docs/design/2026-09-08-reasoning-model-presets.md)
- Sampling: Qwen Code sends `temperature`, `top_p`, `top_k`, `repetition_penalty`, `presence_penalty` and `frequency_penalty` only if they are set in `generationConfig.samplingParams`. There are no built-in Qwen defaults. — [packages/core/src/core/openaiContentGenerator/pipeline.ts](https://github.com/QwenLM/qwen-code/blob/main/packages/core/src/core/openaiContentGenerator/pipeline.ts)
- The docs' local examples (Ollama Qwen2.5-7B with temperature 0.7, top_p 0.9) are generic and not the model-card values. — [model-providers.md](https://github.com/QwenLM/qwen-code/blob/main/docs/users/configuration/model-providers.md)

**Token limits and compaction**
- Input limits: `qwen3.x` and `qwen4` map to 1M, `qwen3-coder-*` to 256K, and `qwen*` falls back to 256K.
  - Output limits: `qwen3.x` gets 64K, `qwen*` falls back to 32K, and `qwen4-max` gets 256K (thinking plus answer).
  - A local `qwen3.6-27b` served under its own name is assumed to have a 1M window even though it is natively 262K. The 262K is set from the HF cards.

  — [packages/core/src/core/tokenLimits.ts](https://github.com/QwenLM/qwen-code/blob/main/packages/core/src/core/tokenLimits.ts)
- Chat compression is "aligned to claude-code's compaction format".
  - The model first writes an `<analysis>` scratchpad, which is stripped. It then emits `<state_snapshot>` with 9 sections: `primary_request_and_intent`, `key_technical_concepts`, `files_and_code_sections`, `errors_and_fixes`, `problem_solving`, `all_user_messages`, `pending_tasks`, `current_work` and `next_step`.
  - Triggers: auto-compaction at a default of 85% (`DEFAULT_PCT = 0.85`), with `AUTOCOMPACT_BUFFER = 13_000`, `WARN_BUFFER = 20_000` and `SUMMARY_RESERVE = 20_000`.
  - Recently read files and images are re-attached after compaction.

  — [prompts.ts `getCompressionPrompt`](https://github.com/QwenLM/qwen-code/blob/main/packages/core/src/core/prompts.ts); [packages/core/src/services/chatCompressionService.ts](https://github.com/QwenLM/qwen-code/blob/main/packages/core/src/services/chatCompressionService.ts); [postCompactAttachments.ts](https://github.com/QwenLM/qwen-code/blob/main/packages/core/src/services/postCompactAttachments.ts)
- Separate microcompaction and tool-output offload exist. Large tool output is saved to disk and the model sees a `<persisted-output>` preview plus an instruction to `read_file` it. — [prompts.ts](https://github.com/QwenLM/qwen-code/blob/main/packages/core/src/core/prompts.ts); [docs/design/2026-08-10-tool-output-offload-preview.md](https://github.com/QwenLM/qwen-code/blob/main/docs/design/2026-08-10-tool-output-offload-preview.md)

**Loop detection: removed**
- The design doc "Remove loop detection" was implemented 2026-11-25. It deletes `LoopDetectionService`, the repeated-call reminders (remind at 3, stop at 5), the adaptive cap (soft 100, hard 1000), the exploration-convergence reminder and the daemon stagnation guards. Two stops remain:
  - an explicit user-set `model.maxToolCallsPerTurn`;
  - a breaker for a provider-replayed tool-call id.

  The rationale, quoted: "On the Harness Leaderboard (Qwen Code 0.25.2, which still stopped), 31 of 50 sampled failed Flint DeepSWE trials ended on the loop guard. On one of those tasks, a harness without a loop guard saw the model repeat an invalid edit call 102 times and then recover for 116 more calls." — [docs/design/2026-11-25-remove-loop-detection.md](https://github.com/QwenLM/qwen-code/blob/main/docs/design/2026-11-25-remove-loop-detection.md)
- The same doc records that Alibaba's DashScope API itself returns `400 invalid_parameter_error "Repetitive tool calls detected in the conversation history..."`. For qwen3.7-plus this happens at about 20 identical failing calls with thinking on, and between 40 and 80 with thinking off. qwen3.6-plus, qwen3.7-max and qwen3.6-flash return the error at 30. This is a hosted-API behaviour, not a local one. — [remove-loop-detection.md](https://github.com/QwenLM/qwen-code/blob/main/docs/design/2026-11-25-remove-loop-detection.md)
- An earlier analysis of productive 100-call turns found "no single (tool, args) call repeats more than twice". — [docs/design/2026-07-17-adaptive-tool-call-cap.md](https://github.com/QwenLM/qwen-code/blob/main/docs/design/2026-07-17-adaptive-tool-call-cap.md)

**Schema handling for local servers**
- Before sending to OpenAI-compatible servers, Qwen Code relaxes tool JSON schemas:
  - It omits empty `properties` maps and `additionalProperties:false` on zero-property objects.
  - It drops `minLength`, `maxLength`, `minItems` and `maxItems` values of 1999 or more.

  The reason given: "Older llama.cpp builds reject empty `properties` maps and large string or array repetition limits." The original schema is still enforced on the client side. — [docs/design/openai-tool-schema-grammar-compatibility.md](https://github.com/QwenLM/qwen-code/blob/main/docs/design/openai-tool-schema-grammar-compatibility.md)

**Subagents, todo, memory, vision**
- Subagents: built-ins include general-purpose (the default), `Explore` (a file-search specialist) and `review-agent`. The main prompt says to use Explore "only when a directed search proves insufficient or the task clearly requires more than 3 queries". It also forbids duplicating delegated work or predicting background results. — [packages/core/src/subagents/builtin-agents.ts](https://github.com/QwenLM/qwen-code/blob/main/packages/core/src/subagents/builtin-agents.ts); [prompts.ts](https://github.com/QwenLM/qwen-code/blob/main/packages/core/src/core/prompts.ts)
- The todo guidance reads: "Keep it short and outcome-oriented… Keep at most one item in_progress… update multiple statuses in one tool call." — [prompts.ts](https://github.com/QwenLM/qwen-code/blob/main/packages/core/src/core/prompts.ts)
- Memory has two layers. One is project and user context files (`QWEN.md`, also `AGENTS.md`). The other is a managed auto-memory with `save_memory`, `manage_memory` and `search_memory` that stores "one durable fact per `<type>/<name>.md`" and skips content already in QWEN.md or AGENTS.md. — [packages/core/src/memory/prompt.ts](https://github.com/QwenLM/qwen-code/blob/main/packages/core/src/memory/prompt.ts); [packages/core/src/memory/remember.ts](https://github.com/QwenLM/qwen-code/blob/main/packages/core/src/memory/remember.ts)
- The old "VLM switch" has become a **Vision Bridge**. When the main model is text-only, images in user input or tool results are either transcribed by a configured vision model or, if that model is agent-capable, hand the rest of the turn to it. — [docs/design/2026-07-21-tool-result-vision-bridge.md](https://github.com/QwenLM/qwen-code/blob/main/docs/design/2026-07-21-tool-result-vision-bridge.md)

**Harness version vs score**
- Qwen Code's own evaluation compared seven harness versions (0.0.14 to 0.22.0) on SWE-bench Verified with Qwen 3.7 Max. Average scores were 76.40–77.80%, a spread of 1.40 points. Settings: temp 1, top_p 0.95, adaptive interleaved thinking, `max_iterations=500`, 1M context, 3 trials. — [docs/evaluation.md](https://github.com/QwenLM/qwen-code/blob/main/docs/evaluation.md)

### Inferences
- Patterns worth copying for a small-model harness:
  - few-shot examples written in the model's native XML tool dialect;
  - a recovery parser for tool calls leaked into the content (with entity decoding and whitespace preservation);
  - think-tag stripping;
  - schema relaxation for grammar-constrained local servers;
  - a structured 9-section compaction summary;
  - offloading large tool output to disk with a preview.
- Qwen Code's examples are keyed on "coder" in the model id. A local `qwen3.6-27b` or `qwen3.8-27b` therefore gets **no** tool-call few-shots unless `QWEN_CODE_TOOL_CALL_STYLE=qwen-coder` is set, even though these models use the same XML dialect. A custom harness should key on the tool format, not the model name.
- The loop-detection removal is direct evidence for harness design: for Qwen models, hard-stopping "stuck" loops costs more completed tasks than it saves. Return errors as they are and let the model recover. Keep only explicit budgets.
- Harness version barely moves scores on a frontier Qwen model (1.4 points). Harness effects matter more for small local models (see Q3).

### Gaps
- I did not trace the exact `<system-reminder>` injection points, or the todo reminder cadence.
- I did not confirm whether Qwen Code's own SWE-bench numbers exist for 27–35B local models. Its evaluation doc only covers Qwen 3.7 Max.
- The "Harness Leaderboard" and "Harness Lens" cited in the design doc were not located.

## Q2. Qwen's official guidance: sampling, thinking modes, context, tool-call format, templates

### Takeaway
Sampling and thinking defaults changed across generations. From Qwen3.5 on, use thinking mode at temperature 1.0,
top_p 0.95, top_k 20, min_p 0. Use temperature 0.6 for "precise coding". Presence penalty is 0 for Qwen3.6, Qwen3.8 and
Qwen4 in thinking mode, but 1.5 for Qwen3.5 in general thinking. Qwen's own agentic evals all run at temperature 1.0 and
top_p 0.95. Keep prior-turn thinking in history (`preserve_thinking`). Use the Qwen3-Coder XML tool format
(`<tool_call><function=…><parameter=…>`). Qwen3-generation models instead use temperature 0.6 for thinking, Hermes JSON
tool calls, and must have prior thinking stripped.

### Cited Findings
**Sampling by generation**
- **Qwen3-32B**: "Thinking mode: Temperature=0.6, TopP=0.95, TopK=20, MinP=0… DO NOT use greedy decoding." Non-thinking: 0.7, 0.8, 20, 0. Presence penalty 0–2 "to reduce endless repetitions", with "higher values may cause language mixing". Output length 32,768, or 38,912 for competition tasks. — [HF Qwen3-32B](https://huggingface.co/Qwen/Qwen3-32B)
- **Qwen3-30B-A3B-Instruct-2507**: temperature 0.7, TopP 0.8, TopK 20, MinP 0. Output length 16,384. — [HF](https://huggingface.co/Qwen/Qwen3-30B-A3B-Instruct-2507)
- **Qwen3-Coder-30B-A3B-Instruct**: temperature 0.7, top_p 0.8, top_k 20, repetition_penalty 1.05. Output length 65,536. — [HF](https://huggingface.co/Qwen/Qwen3-Coder-30B-A3B-Instruct)
- **Qwen3.5-27B**:
  - Thinking, general: temp 1.0, top_p 0.95, top_k 20, min_p 0, **presence_penalty 1.5**.
  - Thinking, precise coding: 0.6, 0.95, 20, presence 0.0.
  - Non-thinking: 0.7, 0.8, 20, presence 1.5.
  - The card's Quickstart and Best Practices disagree on non-thinking "reasoning" settings (temperature 1.0, top_p 1.0, top_k 40, presence 2.0 in one).
  - Output length 32,768, or 81,920 for complex tasks.

  — [HF Qwen3.5-27B](https://huggingface.co/Qwen/Qwen3.5-27B)
- **Qwen3.6-35B-A3B** card: thinking general 1.0/0.95/20 with **presence 1.5**, precise coding 0.6/0.95/20 with presence 0, non-thinking 0.7/0.8/20 with presence 1.5. — [HF Qwen3.6-35B-A3B](https://huggingface.co/Qwen/Qwen3.6-35B-A3B)
- **Qwen3.6-27B**: thinking general 1.0/0.95/20, min_p 0, **presence 0.0**. Precise coding 0.6/0.95/20, presence 0. Non-thinking 0.7/0.8/20, presence 1.5. — [HF Qwen3.6-27B](https://huggingface.co/Qwen/Qwen3.6-27B)
- **Qwen3.8-27B**: thinking 1.0/0.95/20, min_p 0, presence 0.0, repetition 1.0. Non-thinking 0.7/0.8/20, presence 1.5. — [HF Qwen3.8-27B](https://huggingface.co/Qwen/Qwen3.8-27B)
- **Qwen4-35B-A3B**: thinking 1.0/0.95/20, presence 0.0. Non-thinking 0.7/0.8/20, presence 1.5. — [HF Qwen4-35B-A3B](https://huggingface.co/Qwen/Qwen4-35B-A3B)
- Eval settings in Qwen's own agentic scores:
  - SWE-bench series: "Internal agent scaffold (bash + file-edit tools); temp=1.0, top_p=0.95, 200K context window."
  - Terminal-Bench 2.0: "Harbor/Terminus-2 harness; 3h timeout… temp=1.0, top_p=0.95, top_k=20, max_tokens=80K, 256K ctx; avg of 5 runs."
  - QwenClawBench: "temp=0.6, 256K ctx."

  — [HF Qwen3.6-27B](https://huggingface.co/Qwen/Qwen3.6-27B)

**Thinking modes and thinking history**
- Qwen3.5 and later think by default. To disable, pass `extra_body={"chat_template_kwargs": {"enable_thinking": False}}`. Qwen3.5 "does not support the Qwen3 soft switches `/think` and `/nothink`". — [HF Qwen3.5-27B](https://huggingface.co/Qwen/Qwen3.5-27B)
- Qwen3.6 `preserve_thinking`: by default only the latest user turn's thinking is kept. The model "has been additionally trained to preserve and leverage thinking traces from historical messages". Enabling it via `chat_template_kwargs` can "reduce overall token consumption by minimizing redundant reasoning" and "improve KV cache utilization". — [HF Qwen3.6-27B](https://huggingface.co/Qwen/Qwen3.6-27B)
- The template defaults differ between generations:
  - Qwen3.6-27B's template keeps historical reasoning only `if (preserve_thinking is defined and preserve_thinking is true) or (loop.index0 > ns.last_query_index)`, so the default is **off**.
  - Qwen3.8-27B's template uses `if preserve_thinking is undefined or preserve_thinking is true …`, so the default is **on**.

  — [Qwen3.6-27B chat_template.jinja](https://huggingface.co/Qwen/Qwen3.6-27B/raw/main/chat_template.jinja); [Qwen3.8-27B chat_template.jinja](https://huggingface.co/Qwen/Qwen3.8-27B/raw/main/chat_template.jinja)
- Qwen3.8 has `reasoning_effort` levels `xhigh` (the default), `medium` and `low`. The template injects a system line such as "Reasoning effort is set to low. Keep your thinking brief and focused…". — [Qwen3.8-27B chat_template.jinja](https://huggingface.co/Qwen/Qwen3.8-27B/raw/main/chat_template.jinja); [HF Qwen3.8-27B](https://huggingface.co/Qwen/Qwen3.8-27B)
- Qwen4-35B-A3B defaults to thinking with `reasoning_effort="high"` and `preserve_thinking` on. Levels are xhigh, high, low and off. The card warns that "lower effort can increase total latency in multi-turn agentic tasks". Reasoning can run to 262,144 tokens and the final response to 131,072. — [HF Qwen4-35B-A3B](https://huggingface.co/Qwen/Qwen4-35B-A3B)
- Qwen3 (2025), by contrast: "Only the final output should be kept in conversation history, not the thinking content." — [HF Qwen3-32B](https://huggingface.co/Qwen/Qwen3-32B)

**Tool-call format**
- Qwen3.6, Qwen3.8 and Qwen4 templates instruct:

  ```
  <tool_call>
  <function=example_function_name>
  <parameter=example_parameter_1>
  value_1
  </parameter>
  </function>
  </tool_call>
  ```

  with "You may provide optional reasoning for your function call in natural language BEFORE the function call, but NOT after."
  - Tool results are wrapped in `<tool_response>` inside a user turn (Qwen3.6/3.8).
  - The templates iterate `tool_call.arguments|items`, so arguments must be a dict, not a JSON string.

  — [Qwen3.6-27B chat_template.jinja](https://huggingface.co/Qwen/Qwen3.6-27B/raw/main/chat_template.jinja); [Qwen3.8-27B chat_template.jinja](https://huggingface.co/Qwen/Qwen3.8-27B/raw/main/chat_template.jinja)
- Qwen4 keeps the same `<function=…><parameter=…>` call format. Tool results move to a dedicated `<|im_start|>tool` role, and the "legacy `<tool_response>` wrappers are not rendered".
  - The compat Jinja warns: "tool_calls[].function.arguments is only read as a dict; other types cause exceptions."
  - The reference encoder treats `<think>` in user text as ordinary text (anti-injection) and raises on unparseable tool arguments.

  — [Qwen4 encoding_qwen4.py](https://huggingface.co/Qwen/Qwen4-35B-A3B/raw/main/encoding_qwen4.py); [Qwen4 tokenizer-compat/chat_template.jinja](https://huggingface.co/Qwen/Qwen4-35B-A3B/raw/main/tokenizer-compat/chat_template.jinja); [README-tokenizer.md](https://huggingface.co/Qwen/Qwen4-35B-A3B/raw/main/README-tokenizer.md)
- Qwen3 (2025) guidance: "We recommend using Hermes-style tool use for Qwen3 to maximize function calling performance". The vLLM flag is `--tool-call-parser hermes`. For thinking models "it is *not recommended* to use tool call template based on stopwords, such as ReAct", because "the model may output stopwords in the thought section". — [Qwen docs: Function Calling](https://qwen.readthedocs.io/en/latest/framework/function_call.html)
- Qwen3 cards recommend Qwen-Agent because it "internally handles tool-calling templates and parsers". Qwen3.6 cards recommend Qwen-Agent for agents and Qwen Code as a terminal agent. The Qwen4 card names Qwen Code and Qoder CLI. — [HF Qwen3-32B](https://huggingface.co/Qwen/Qwen3-32B); [HF Qwen3.6-35B-A3B](https://huggingface.co/Qwen/Qwen3.6-35B-A3B); [HF Qwen4-35B-A3B](https://huggingface.co/Qwen/Qwen4-35B-A3B)

**Context and YaRN**
- Qwen3-32B: enable YaRN only if needed. "If average context stays within 32,768 tokens, enabling YaRN is not recommended." Use factor 2.0 for 65K. — [HF Qwen3-32B](https://huggingface.co/Qwen/Qwen3-32B)
- Qwen3.5 and 3.6: 262K native. Static YaRN with factor 4.0 reaches about 1M but "potentially impact[s] performance on shorter texts". Use factor 2.0 for 524K. — [HF Qwen3.5-27B](https://huggingface.co/Qwen/Qwen3.5-27B)
- Search-agent benchmarks use "context folding at 256k: once tool responses reach a threshold, earlier ones are pruned." — [HF Qwen3.5-27B](https://huggingface.co/Qwen/Qwen3.5-27B)

### Inferences
- For a PCB or engineering agent on Qwen3.6, 3.8 or 4 at 27–35B:
  - thinking on, at temperature 1.0 / top_p 0.95 / top_k 20 / presence 0 (the settings the evals used);
  - temperature 0.6 if exact output such as code or netlists drifts;
  - `preserve_thinking: true`, sent explicitly because the Qwen3.6 template defaults to false;
  - keep the prefix stable for KV reuse;
  - stay at or under 262K (Qwen3.5/3.6/3.8) without YaRN.
- Presence penalty 1.5 is a cheap fix for repetition on Qwen3.5 and in non-thinking mode. Qwen does not recommend it for thinking on 3.6 and later.
- Harness messages must store tool-call arguments as dict objects. JSON-string arguments break the official templates.

### Gaps
- Qwen4-35B-A3B's card gives no tool-call or reasoning parser flags for vLLM or SGLang, and I found no official parser name for Qwen4.
- I did not verify Qwen-Agent's current `fncall_prompt_type` options. The Qwen docs page I fetched does not cover them.

## Q3. Serving (vLLM, SGLang, llama.cpp, Ollama, LM Studio): settings that matter and common failure modes

### Takeaway
Official recipe for Qwen3.5 and 3.6 on vLLM or SGLang: `--reasoning-parser qwen3 --enable-auto-tool-choice
--tool-call-parser qwen3_coder`, with MTP speculative decoding (`qwen3_next_mtp` / `NEXTN`). Most real-world failures
are template and parser mismatches rather than model capability:
- malformed tool calls inside `<think>`;
- unclosed think tags;
- empty arguments when prior thinking is dropped;
- Ollama routing Qwen3.5 through the Hermes JSON parser;
- llama.cpp Jinja incompatibilities.

Community "enhanced" templates and the `qwen3_xml` parser help in some setups. The evidence conflicts, so test on your
own traces.

### Cited Findings
**Official serving recipes**
- Qwen3.5-27B on vLLM:

  ```
  vllm serve Qwen/Qwen3.5-27B --max-model-len 262144 --reasoning-parser qwen3
  ```

  - For tools, add `--enable-auto-tool-choice --tool-call-parser qwen3_coder`.
  - For MTP, add `--speculative-config '{"method":"qwen3_next_mtp","num_speculative_tokens":2}'`.
  - For text-only use, `--language-model-only` frees memory for KV cache.
  - SGLang uses `--reasoning-parser qwen3 --tool-call-parser qwen3_coder`, with MTP via `--speculative-algo NEXTN --speculative-num-steps 3 --speculative-eagle-topk 1 --speculative-num-draft-tokens 4`.

  — [HF Qwen3.5-27B](https://huggingface.co/Qwen/Qwen3.5-27B)
- Qwen3.6 needs `vllm>=0.19.0` or `sglang>=0.5.10` and uses the same parser flags. — [HF Qwen3.6-27B](https://huggingface.co/Qwen/Qwen3.6-27B); [HF Qwen3.6-35B-A3B](https://huggingface.co/Qwen/Qwen3.6-35B-A3B)
- Qwen3 (2025): `vllm serve … --enable-auto-tool-choice --tool-call-parser hermes --reasoning-parser deepseek_r1` (vLLM ≥0.8.5). — [Qwen docs](https://qwen.readthedocs.io/en/latest/framework/function_call.html)
- The Qwen Code docs example uses `--tool-call-parser qwen3_xml` for a Qwen3.6 35B-A3B vLLM server and warns that "Parser names change between server releases". — [model-providers.md](https://github.com/QwenLM/qwen-code/blob/main/docs/users/configuration/model-providers.md)

**Choosing between the `qwen3_coder` and `qwen3_xml` parsers (community evidence)**
- A practitioner blog on Qwen3.5-27B says `qwen3_coder` does regex extraction that "breaks on special characters like < and >", while `qwen3_xml` uses an expat XML parser and was more robust. On Qwen3.6, `qwen3_xml` did not emit tool calls when thinking was left unclosed, so the author switched Qwen3.6 back to `qwen3_coder`. Forum users report the opposite preference with OpenCode. (Search summary of multiple pages.) — [allanchan339 Qwen3.5 post](https://allanchan339.github.io/bug-fixes/2026/04/13/Qwen35-tool-calling.html); [NVIDIA forum thread](https://forums.developer.nvidia.com/t/qwen3-5-tool-calling-finally-fixed-possibly/366451); [allanchan339 Qwen3.6-27B post](https://allanchan339.github.io/bug-fixes/2026/04/29/Qwen36-27B-tool-calling.html)
- Qwen3.6-35B-A3B-FP8 on vLLM 0.19.1:
  - `official.jinja` with `qwen3_coder` failed at 6m32s with improper tool calling.
  - `official.jinja` with `qwen3_xml` failed at 1m16s with "malformed tool calls inside the thinking block".
  - The best run (enhanced template with `qwen3_xml`) lasted about 13m20s and about 111k tokens.
  - Without `VLLM_TEST_FORCE_FP8_MARLIN=1` on mixed GPUs, "long conversations drift".
  - Flags used: `--kv-cache-dtype fp8 --max-model-len 200000 --enable-prefix-caching --enable-chunked-prefill --max-num-seqs 4`.

  — [allanchan339 Qwen3.6-35B-A3B post](https://allanchan339.github.io/bug-fixes/2026/04/20/Qwen36-35B-A3B-tool-calling.html)
- Chain-of-thought leaking into tool turns came from an unclosed thinking opener placed before `<tool_call>` in the history. The fixed `qwen3.6-enhanced.jinja` inserts the close tag before the tool call ("self-healing"), after which "`preserve_thinking=true` is a safe option again". Tested on vLLM v0.19.0 with `qwen3_coder` and `--reasoning-parser qwen3`. — [allanchan339 2026-05-02 post](https://allanchan339.github.io/bug-fixes/2026/05/02/Qwen36-27B-updated-jinja.html)
- A gist lists vLLM patches: "Qwen3.5/3.6 tool-call and reasoning parser fixes (8 PRs + 1 local wire fix)". (Search summary, page not opened.) — [gist juanqui](https://gist.github.com/juanqui/ad80d1dcdfd69f4b3fb6f92c0e41e393)

**Thinking history in clients (`preserve_thinking`)**
- pi issue #3325: Qwen3.6-35B-A3B GGUF in LM Studio returned tool calls with `arguments: {}` from about turn 2–3. The cause was that the template drops prior `<think>` unless `preserve_thinking=true`. pi fixed it by sending `chat_template_kwargs: {enable_thinking, preserve_thinking: true}` (commit e3f6912). A commenter notes that only Qwen3.6 supports `preserve_thinking`. — [earendil-works/pi#3325](https://github.com/earendil-works/pi/issues/3325)

**Ollama**
- In Ollama issue #14493, registry `qwen3.5:*` models use `renderer/parser: "qwen3.5"`, which routes to the Hermes-JSON pipeline, but "Qwen 3.5… was trained on the Qwen3-Coder XML format". Reported symptoms:
  - calls end up inside thinking or printed as plain text;
  - silent stops;
  - "announce but don't call";
  - unclosed `<think>`;
  - "The Go runner's sampler has zero implementation of penalty sampling", so `presence_penalty` is ignored.

  Partial fixes landed: PR #14477 in v0.17.3, and PR #14603 merged 2026-03-04. A Modelfile workaround is `RENDERER qwen3-coder` / `PARSER qwen3-coder`. The issue was still open, with comments from Aug–Sep 2026 saying it persists. — [ollama/ollama#14493](https://github.com/ollama/ollama/issues/14493)

**llama.cpp and LM Studio**
- Unsloth says Qwen3-Coder tool calling was broken in all uploads and fixed together with the Qwen team. Use `--jinja` in llama.cpp. (Search summary, page not opened.) — [Unsloth Qwen3-Coder docs](https://unsloth.ai/docs/basics/qwen3-coder-how-to-run-locally)
- Community-fixed templates (froggeric "Qwen-Fixed-Chat-Templates" and others) handle tool arguments that arrive as JSON strings. They also replace a Jinja construct that "C++ runtimes such as LM Studio, llama.cpp, and MLX reject". A llama.cpp build bug routed tool calls into `reasoning_content`; the workaround was `--reasoning off`. (Search summary, pages not opened.) — [froggeric/Qwen-Fixed-Chat-Templates](https://huggingface.co/froggeric/Qwen-Fixed-Chat-Templates/blob/main/README.md); [llama.cpp#20809](https://github.com/ggml-org/llama.cpp/issues/20809); [llama.cpp#22255](https://github.com/ggml-org/llama.cpp/issues/22255)

**KV-cache quantization**
- A small self-run KL-divergence test on Qwen3.6-27B found both Qwen models "below KL 0.04 at q8_0", and q4_0 cache at KL 0.087–0.117 "usable". The damage at q4_0 concentrates in long documents (KL 0.581) and tool calling (0.086). (Search summary, page not opened, informal.) — [localbench Substack](https://localbench.substack.com/p/kv-cache-quantization-benchmark)
- I found no reliable published Q4-vs-Q8 weight-quantization agentic benchmark for these models. Pages that claim one, about "Qwen3.8-27B" AWQ/Q4 retaining about 97% across "800 agentic tasks", have no primary source and are treated as unreliable. — [dailyaiworld](https://dailyaiworld.com/blogs/qwen38-27b-quantization-benchmarks-bit-holds-up-bit)

### Inferences
- A harness for these models should do the following:
  - always send `chat_template_kwargs` (`enable_thinking`, and `preserve_thinking: true` on 3.6);
  - round-trip `reasoning_content`;
  - store arguments as dicts;
  - tolerate leaks by parsing XML tool calls out of content and stripping `<think>` from content, as Qwen Code does;
  - treat "assistant text with no tool call that announces an action" as a recoverable state (re-prompt) rather than the end of the task.
- Prefer vLLM or SGLang over Ollama for these XML-format models. As of the latest comments, Ollama's Qwen3.5 path still had wrong renderer/parser defaults and ignored penalty sampling.
- Use q8_0 KV cache at most. Avoid q4_0 KV for tool-heavy, long-context agents.

### Gaps
- I could not confirm the current vLLM or SGLang parser names for Qwen3.8-27B or Qwen4-35B-A3B. Their cards omit parser flags.
- I found no controlled study of MTP speculative decoding's effect on tool-call correctness. In principle it is lossless.

## Q4. Evidence: agentic benchmark results under different harnesses, and community reports

### Takeaway
Harness choice moves small-model scores by many points. For Qwen3.6-27B Q4 on Terminal-Bench 2.0, one community run
measured Pi 42.7%, Codex CLI 34.8% and OpenHands (FP8) 24.7%. Qwen's own reference is 59.3% with Terminus-2. For
Qwen3-Coder-30B-A3B on SWE-bench Verified, OpenHands-style scaffolds give about 50–52%, while bash-only mini-swe-agent
gives about 19–33%. Context management (shortening old tool results) can nearly double results under tight windows.
Community preference for Qwen3.6 leans to Pi and OpenCode, with some reports for Claude Code. I found no head-to-head data
showing that Qwen Code is better for these local models.

### Cited Findings
**Measured harness comparisons**
- Qwen3.6-27B on Terminal-Bench 2.0 (89 tasks, pass@1), served with llama.cpp at temp 1.0, top_p 0.95, 8192 max tokens per turn, 128K context, with MTP draft 3:

  | Harness | Quant | Pass/89 | Score |
  |---|---|---|---|
  | Pi (tools: read, bash, edit, write) | Q4_K_M | 38 | 42.70% |
  | Codex CLI | Q4 | 31 | 34.83% ("unofficial"; retries and manual stitching) |
  | OpenHands | FP8 | 22 | 24.72% |

  The author found vLLM "too unstable for generating high-quality teacher traces". Codex CLI showed "malformed tool calls", parser and streaming mismatches, and high context usage. Comparisons are confounded by quantization and timeouts. — [HF blog bytkim](https://huggingface.co/blog/bytkim/qwen36-27b-reasoning)
- Qwen's official Qwen3.6-27B Terminal-Bench 2.0 score is 59.3 with Harbor/Terminus-2 (BF16 presumed, 3h timeout, 80K max tokens, 256K context). SkillsBench is run "via OpenCode", and NL2Repo for other models "via Claude Code (temp=1.0, top_p=0.95, max_turns=900)". — [HF Qwen3.6-27B](https://huggingface.co/Qwen/Qwen3.6-27B)
- Qwen3.8-27B's SWE-bench Pro (61.7) and DeepSWE were run "with the Claude Code harness at temperature 1.0, top_p 0.95, and a 256K context". — [HF Qwen3.8-27B](https://huggingface.co/Qwen/Qwen3.8-27B)

**Context management**
- "Same Model, Different Harness" (arXiv 2608.26218) tested one harness with and without mechanically shortening older tool results and reacting to repeated or stalled work. Under a 20,480-token window on 169 SWE-bench Verified tasks, mean fail-to-pass fraction rose from 28% to 49%, and complete solutions from 43 to 72. With a wide window, Qwen3.6 results were "close on Verified and Pro". — [arXiv 2608.26218](https://arxiv.org/abs/2608.26218)

**Qwen3-Coder-30B-A3B on SWE-bench Verified**
- OpenHands: 51.9±0.2 pass@1 (Nebius). — [Nebius blog](https://nebius.com/blog/posts/openhands-trajectories-with-qwen3-coder-480b)
- A reproduction table shows 51.36% against a "Published" 51.6. (Search summary, page not opened.) — [llmrun.dev](https://llmrun.dev/learn/swe-bench-verified-local-models)
- Bash-only mini-swe-agent: 18.8% in one paper and 33.2 in another model card's table. (Search summary, pages not opened.) — [arXiv 2605.15206](https://arxiv.org/pdf/2605.15206); [HF ricdomolm/mini-coder-4b](https://huggingface.co/ricdomolm/mini-coder-4b)

**Community reports**
- In one local-coding roundup, "Pi leads at 49% with OpenCode close behind at 45%". The metric is undefined. — [tomtunguz.com](https://tomtunguz.com/local-coding-models)
- One HN user converged on pi-agent. Some users report Qwen3.6 works better in Claude Code than in OpenCode. Others like OpenCode with Qwen3.6-27B. (Search summary, anecdotal.) — [HN item 48205626](https://hn.svelte.dev/item/48205626); [codersera](https://codersera.com/blog/qwen-3-6-as-local-claude-code-replacement-2026/); [Unity forum](https://discussions.unity.com/t/qwen-3-6-27b-via-opencode-is-amazing-and-free-if-you-have-the-gpu-it-is-a-viable-option-for-those-far-away-from-a-ai-data-center/1719009)
- The OpenCode 1.4.18 client update "reduced client-side failures, especially around the `question` tool" with Qwen3.6-35B-A3B. Model-side reasoning loops ("revisits the same analysis step") remained. — [allanchan339 Qwen3.6-35B-A3B post](https://allanchan339.github.io/bug-fixes/2026/04/20/Qwen36-35B-A3B-tool-calling.html)
- One practitioner's view: "Local Qwen isn't a worse Opus, it's a different tool". (Not opened; title only.) — [blog.alexellis.io](https://blog.alexellis.io/local-ai-is-not-opus/)

### Inferences
- The harnesses that do well with Qwen3.6-27B locally (Pi, and Terminus-2 in Qwen's own evals) share a small tool surface: read, bash, edit and write, or terminal-only. Large tool catalogues, with Qwen Code at 50+ tools, are not shown to help 27–35B models. A PCB agent should expose a handful of well-described, domain-specific tools and defer the rest (tool search or skills).
- Qwen does not report SWE-bench Verified for the 27–35B models with Qwen Code. Its published evals use an internal bash plus file-edit scaffold, Terminus-2, OpenCode and Claude Code. That suggests the models generalize across Claude-Code-like scaffolds rather than depending on Qwen Code specifically.

### Gaps
- I found no BFCL, tau-bench or Aider-polyglot numbers for Qwen3.6, 3.8 or 4 models in this size range, and no Aider results for any of them.
- I could not locate the original r/LocalLLaMA threads. I found no Qwen Code vs other-harness benchmark for a 27–35B local model.

## Q5. What Qwen's reports reveal about the scaffold the models were trained on

### Takeaway
Qwen publishes little about its training scaffolds. What is published points to:
- execution-verified RL at very large environment scale (Qwen3-Coder: 20,000 parallel environments);
- a minimal "bash + file-edit tools" internal SWE scaffold, which is also used for its evaluations;
- the Qwen3-Coder XML function-call format, which from Qwen3.5 on is the native format of the general models.

Qwen Code was created by forking Gemini CLI with "customized prompts and function calling protocols" for Qwen3-Coder.

### Cited Findings
- Qwen3-Coder Agent RL: "multi-turn interaction with the environment". "The key challenge of Agent RL lies in environment scaling". They built "a scalable system capable of running 20,000 independent environments in parallel" on Alibaba Cloud. Code RL follows "Hard to Solve, Easy to Verify" with automatically scaled test cases. — [Qwen3-Coder blog](https://qwenlm.github.io/blog/qwen3-coder/)
- Qwen Code was "adapted from Gemini CLI" with "customized prompts and function calling protocols" and "enhanced parser and tool support for Qwen-Coder models". The blog also documents using Qwen3-Coder via Claude Code (proxy or claude-code-router) and Cline. — [Qwen3-Coder blog](https://qwenlm.github.io/blog/qwen3-coder/)
- SWE-bench numbers for Qwen3.5 and 3.6 come from an "Internal agent scaffold (bash + file-edit tools)". — [HF Qwen3.6-27B](https://huggingface.co/Qwen/Qwen3.6-27B)
- The Qwen3.5 release says post-training gains came from scaling RL tasks and environments, made "harder and more generalizable" rather than benchmark-tuned. It used asynchronous RL frameworks for "large-scale agent scaffolds and environment orchestration", and a search-agent context-folding strategy. (Alibaba Cloud mirror; search summary, not opened.) — [Alibaba Cloud blog mirror: Qwen3.5 Towards Native Multimodal Agents](https://www.alibabacloud.com/blog/qwen3-5-towards-native-multimodal-agents_602894)
- Qwen3.6 was "additionally trained to preserve and leverage thinking traces from historical messages", meaning interleaved thinking across agent turns. — [HF Qwen3.6-27B](https://huggingface.co/Qwen/Qwen3.6-27B)
- Evidence on the native format:
  - The official Qwen3.5 and later templates teach the XML `<function=…><parameter=…>` format.
  - Ollama's bug report states Qwen3.5 "was trained on the Qwen3-Coder XML format".
  - Qwen4 keeps the same call format and adds a dedicated `tool` role.

  — [Qwen3.6-27B template](https://huggingface.co/Qwen/Qwen3.6-27B/raw/main/chat_template.jinja); [ollama#14493](https://github.com/ollama/ollama/issues/14493); [Qwen4 encoding_qwen4.py](https://huggingface.co/Qwen/Qwen4-35B-A3B/raw/main/encoding_qwen4.py)
- Qwen3.6 cards report benchmarks on Qwen-branded agent suites: QwenClawBench, Claw-Eval (OpenClaw-style personal-agent tasks) and QwenWebBench. Qwen3.8 adds QwenSWEBench and CoWorkBench. This points to training targets beyond SWE, including general computer and agent work. — [HF Qwen3.6-27B](https://huggingface.co/Qwen/Qwen3.6-27B); [HF Qwen3.8-27B](https://huggingface.co/Qwen/Qwen3.8-27B)

### Inferences
- What the models "expect":
  - the Qwen3-Coder XML call format, rendered by the server's template;
  - a small bash plus search/replace-edit tool set with absolute paths;
  - multi-turn interleaved thinking that is kept in history (3.6 and later);
  - temperature 1.0 sampling;
  - long contexts (200–256K) with pruning of old tool output.

  A harness that matches these, such as a Claude-Code-like loop with read, bash, edit and write and structured compaction, is in-distribution. Exotic action formats such as ReAct stopwords, JSON-in-text or custom DSLs are not.
- For an engineering or PCB agent, the domain tools should be ordinary function tools with flat, string-friendly parameters. The XML parameter format passes scalars as raw text and parses only `{`/`[` values as JSON, so large nested JSON arguments are a likely failure point.

### Gaps
- I did not find the Qwen3 technical report's details on agent or tool training, or a Qwen3.5 or 3.6 technical report with scaffold specifics. Only blog and card statements were available, and the exact training scaffold, tool names and prompts are unpublished.
- I did not establish whether Qwen trains on Qwen Code trajectories specifically.
