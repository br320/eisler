# Running an agent harness on local 20–40B open-weight models: per-model configuration and 2026 technique evidence (as of 2026-12-06)

This note covers twelve models:
- Qwen4-35B-A3B and Qwen3.8-27B
- Inkling-2-Mini
- Muse Glimmer 30B
- Gemma 4 31B and Gemma 4 26B-A4B
- Devstral Small 2
- GLM-4.7-Flash
- Nemotron 3.5 Lightning
- KAT-Coder-V2.5-Dev
- Laguna-XS.2
- North-Mini-Code-1.0

For each, it gives what a harness must configure, followed by 2026 evidence on harness techniques at this size. Dates and sizes follow `model_roster_verified.md`. By safetensors total, Qwen4-35B-A3B is 56.8B, so its weights are above the 20–40B class even though its name says 35B. Rankings and benchmark comparisons are covered elsewhere.

Every fact links to the page or file fetched in this session. The link text is the evidence tag:
- **[card]**: the model's own Hugging Face repository files (README, chat template, configs, bundled code).
- **[primary]**: vendor or runtime documentation and recipe pages, original papers and abstracts, and a quantiser's measurements of its own quants.
- **[secondary]**: user-filed GitHub issues, PRs whose authors I did not confirm as maintainers, community comments, blogs and search snippets.

Issue and PR states are as fetched on 2026-12-06. Figures I computed from config files, and all advice for Eisler, appear only under "Inferences".

## Which tool-call format does each model's template emit, and which server parser flags match it?

### Takeaway
Four models emit the Qwen3-Coder XML call format (`<tool_call><function=NAME><parameter=K>V</parameter></function></tool_call>`): Qwen4, Qwen3.8, Nemotron 3.5 Lightning and KAT-Coder. Qwen4 still needs its own `qwen4` parser on vLLM and SGLang. The other models each use their own format and parser:
- GLM-4.7-Flash: `glm47`
- Gemma 4: `gemma4`
- Devstral: `mistral`
- Muse Glimmer: `muse_glimmer`
- Inkling: `inkling` on vLLM, `inkling2` on SGLang
- Laguna: `poolside_v1`
- North: `cohere_command4`

A mismatched parser fails quietly: the calls stay in the text, or they "never parse". vLLM and SGLang publish per-model flags. llama.cpp has no per-model parser flag; it relies on `--jinja` plus the model's own template. Its support for each model shows only in PRs and issues.

For Eisler, treat runtime + parser + template as one pinned unit per model, and run a tool-call smoke test at startup.

### Cited Findings
**Qwen4-35B-A3B**
- vLLM's tool-calling doc states: "Qwen4 uses the Qwen3-Coder XML format. Pair it with `--reasoning-parser qwen4`." [primary](https://raw.githubusercontent.com/vllm-project/vllm/main/docs/features/tool_calling.md)
- The recipe command includes `--trust-remote-code --enable-auto-tool-choice --tool-call-parser qwen4 --reasoning-parser qwen4`. [primary](https://recipes.vllm.ai/Qwen/Qwen4-35B-A3B.md)
- SGLang:
  - launch with `--tool-call-parser auto --reasoning-parser auto --trust-remote-code`; the page also shows `qwen4`.
  - The native `Qwen4Tokenizer` is "the recommended path".
  - The schema-aware `qwen4` parser compiles an XGrammar structural tag for `required` and named calls.
  - It honours `"strict": true` even under `auto`.
  - It fails closed with typed `incomplete_tool_call` / `malformed_tool_call` errors (HTTP 500).

  [primary](https://docs.sglang.io/cookbook/autoregressive/Qwen/Qwen4-35B-A3B.md)
- Tokenizer and template [card](https://huggingface.co/Qwen/Qwen4-35B-A3B/raw/main/README-tokenizer.md), [card](https://huggingface.co/Qwen/Qwen4-35B-A3B/raw/main/tokenizer-compat/chat_template.jinja):
  - The reference tokenizer needs `trust_remote_code`.
  - The Jinja template under `tokenizer-compat/` is for backward compatibility only.
  - Typed tool arguments need Transformers 5.24.0.
  - Tool results are rendered in their own `tool` turn.
- Conflict on structural tags: the repository's `qwen4_detector.py` returns `False` from `supports_structural_tag()`. [card](https://huggingface.co/Qwen/Qwen4-35B-A3B/raw/main/qwen4_detector.py) The SGLang cookbook above says the parser does use a structural tag.

**Qwen3.8-27B**
- The template [card](https://huggingface.co/Qwen/Qwen3.8-27B/raw/main/chat_template.jinja):
  - emits Qwen3-Coder XML and adds an `<IMPORTANT>` format reminder
  - requires the system message to come first
  - renders tool results as `<tool_response>` blocks in a user turn
- vLLM: `--reasoning-parser qwen3 --enable-auto-tool-choice --tool-call-parser qwen3_coder`. [primary](https://recipes.vllm.ai/Qwen/Qwen3.8-27B.md)
- SGLang names `qwen3_coder` as the right parser, warning: "The Hermes parser (`--tool-call-parser hermes`) reads a *different* payload — bare JSON inside `<tool_call>` — so pointing a Hermes-format harness at this model without switching the flag yields tool calls that never parse." [primary](https://docs.sglang.io/cookbook/autoregressive/Qwen/Qwen3.8-27B.md)

**Inkling-2-Mini**
- The template [card](https://huggingface.co/thinkingmachines/Inkling-2-Mini/raw/main/chat_template.jinja):
  - It declares tools as sorted compact JSON.
  - It renders each call as `<|message_model|>NAME<|content_invoke_tool_json|>{"name":…,"args":{…}}<|end_message|>`.
  - It raises an exception when a past call's arguments are a JSON string ("tool call arguments must be a parsed object, not a JSON string; canonicalize upstream").
  - It also raises one when an assistant `name` differs from its call.
  - It labels tool results with the tool name, taken from `name` or from the matching `tool_call_id`.
- The tokenizer defines a `<|content_tool_error|>` token [card](https://huggingface.co/thinkingmachines/Inkling-2-Mini/raw/main/special_tokens_map.json), but the template never emits it. [card](https://huggingface.co/thinkingmachines/Inkling-2-Mini/raw/main/chat_template.jinja)
- vLLM uses `--reasoning-parser inkling`; the `inkling` tool-call parser is opt-in and absent from the default command. [primary](https://recipes.vllm.ai/thinkingmachines/Inkling-2-Mini.md) vLLM calls `--enable-auto-tool-choice` "**mandatory**" for auto tool choice. [primary](https://raw.githubusercontent.com/vllm-project/vllm/main/docs/features/tool_calling.md)
- SGLang: `--reasoning-parser inkling --tool-call-parser inkling2`, via PR #51926 or the `lmsysorg/sglang:inkling-2-mini` image. [primary](https://docs.sglang.io/cookbook/autoregressive/ThinkingMachines/Inkling-2-Mini.md)

**Muse Glimmer 30B**
- The template uses channel messages. [card](https://huggingface.co/meta-models/Muse-Glimmer-30B/raw/main/chat_template.jinja)
  - Calls are ATEM `<atem:function_calls>` blocks in messages addressed `to=TOOL`.
  - Reasoning is addressed `to=self`.
  - The answer is addressed `to=user`.
- vLLM ≥0.28.0: `--generation-config auto --enable-auto-tool-choice --tool-call-parser muse_glimmer --reasoning-parser muse_glimmer`. The parser forces `skip_special_tokens=False`. [primary](https://recipes.vllm.ai/meta-models/Muse-Glimmer-30B.md)
- vLLM's tool doc describes newer `muse` / `musespark` parsers that route by channel. `muse_glimmer` keeps its original semantics. [primary](https://raw.githubusercontent.com/vllm-project/vllm/main/docs/features/tool_calling.md)
- SGLang enables the `muse` reasoning and tool-call parsers by default for this model. [primary](https://docs.sglang.io/cookbook/autoregressive/Meta/MuseGlimmer.md)

**Gemma 4 31B / 26B-A4B**
- Calls use native tokens: `<|tool_call>call:NAME{key:<|"|>value<|"|>}<tool_call|>`. [card](https://huggingface.co/google/gemma-4-31B-it/raw/main/chat_template.jinja)
- vLLM: `--enable-auto-tool-choice --tool-call-parser gemma4 --chat-template examples/tool_chat_template_gemma4.jinja --reasoning-parser gemma4`. [primary](https://recipes.vllm.ai/Google/gemma-4-31B-it.md)
- SGLang: `--reasoning-parser gemma4 --tool-call-parser gemma4`. [primary](https://docs.sglang.io/cookbook/autoregressive/Google/Gemma4.md)
- The card records a 2026-07-09 template fix for tool loops and turn closures. [card](https://huggingface.co/google/gemma-4-31B-it/raw/main/README.md)

**Devstral Small 2**
- The template emits `[TOOL_CALLS]name[ARGS]{json}`. Its default system prompt is the Mistral Vibe prompt. [card](https://huggingface.co/mistralai/Devstral-Small-2-24B-Instruct-2512/raw/main/chat_template.jinja)
- vLLM: `--tool-call-parser mistral --enable-auto-tool-choice` with `mistral_common>=1.8.6`. llama.cpp support came in PR #17945. [card](https://huggingface.co/mistralai/Devstral-Small-2-24B-Instruct-2512/raw/main/README.md)
- vLLM's Mistral section [primary](https://raw.githubusercontent.com/vllm-project/vllm/main/docs/features/tool_calling.md):
  - With mistral-common Tekken v11+, a `required` or named `tool_choice` is not guaranteed: the model "can keep answering in text until max_tokens".
  - Serving the HF format needs 9-digit tool-call ID templates.
- SGLang: `--tool-call-parser mistral`. [primary](https://docs.sglang.io/cookbook/autoregressive/Mistral/Devstral-2.md)

**GLM-4.7-Flash**
- Calls look like `<tool_call>NAME<arg_key>k</arg_key><arg_value>v</arg_value></tool_call>`. [card](https://huggingface.co/zai-org/GLM-4.7-Flash/raw/main/chat_template.jinja)
- vLLM: `--tool-call-parser glm47 --reasoning-parser glm45`. [card](https://huggingface.co/zai-org/GLM-4.7-Flash/raw/main/README.md) The `glm47` parser covers Flash, and its default `--tool-strict-level` is `function`. [primary](https://raw.githubusercontent.com/vllm-project/vllm/main/docs/features/tool_calling.md)
- The vLLM recipe for the large GLM-4.7 instead uses `--reasoning-parser glm47`. [primary](https://recipes.vllm.ai/zai-org/GLM-4.7.md)
- SGLang: `--reasoning-parser glm45 --tool-call-parser glm47`. "GLM-4.5 and GLM-4.6 use `--tool-call-parser glm`… All GLM models use `--reasoning-parser glm45`." [primary](https://docs.sglang.io/cookbook/autoregressive/GLM/GLM-4.7-Flash.md)

**Nemotron 3.5 Lightning 30B-A3B**
- Calls use Qwen3-Coder XML. [card](https://huggingface.co/nvidia/NVIDIA-Nemotron-3.5-Lightning-30B-A3B-BF16/raw/main/chat_template.jinja)
- vLLM: `--reasoning-parser nemotron_v3 --enable-auto-tool-choice --tool-call-parser qwen3_coder`. [primary](https://recipes.vllm.ai/nvidia/NVIDIA-Nemotron-3.5-Lightning-30B-A3B-BF16.md)
- SGLang: `--reasoning-parser nemotron_3 --tool-call-parser qwen3_coder`. [primary](https://docs.sglang.io/cookbook/autoregressive/NVIDIA/Nemotron3.5-Lightning.md)
- "For coding agents, add `extra_body={"chat_template_kwargs": {"force_nonempty_content": True}}`". [card](https://huggingface.co/nvidia/NVIDIA-Nemotron-3.5-Lightning-30B-A3B-BF16/raw/main/README.md)
- The chat template never references `force_nonempty_content` [card](https://huggingface.co/nvidia/NVIDIA-Nemotron-3.5-Lightning-30B-A3B-BF16/raw/main/chat_template.jinja). It is a parser option that the parser reads from the request's `chat_template_kwargs` (SGLang PR #44572, closed 2026-11-10). [primary](https://github.com/sgl-project/sglang/pull/44572)

**KAT-Coder-V2.5-Dev** (base: Qwen3.6-35B-A3B)
- vLLM ≥0.19 and SGLang ≥0.5.10 take the same flags: `--reasoning-parser qwen3 --enable-auto-tool-choice --tool-call-parser qwen3_coder --max-model-len 262144`. [card](https://huggingface.co/Kwaipilot/KAT-Coder-V2.5-Dev/raw/main/README.md)
- The repository's two templates disagree: `chat_template.jinja` accepts system messages mid-conversation [card](https://huggingface.co/Kwaipilot/KAT-Coder-V2.5-Dev/raw/main/chat_template.jinja), while the template inside `tokenizer_config.json` raises an error on them. [card](https://huggingface.co/Kwaipilot/KAT-Coder-V2.5-Dev/raw/main/tokenizer_config.json)

**Laguna-XS.2**
- Calls use GLM-style `<arg_key>` / `<arg_value>` pairs. [card](https://huggingface.co/poolside/Laguna-XS.2/raw/main/chat_template.jinja)
- vLLM ≥0.21: `--enable-auto-tool-choice --tool-call-parser poolside_v1 --reasoning-parser poolside_v1 --default-chat-template-kwargs '{"enable_thinking": true}'`. [card](https://huggingface.co/poolside/Laguna-XS.2/raw/main/README.md)
- The recipe adds PR #41129 and the image `vllm/vllm-openai:laguna`. [primary](https://recipes.vllm.ai/poolside/Laguna-XS.2.md)
- SGLang: `--tool-call-parser poolside_v1 --reasoning-parser poolside_v1`. [primary](https://docs.sglang.io/cookbook/autoregressive/Poolside/Laguna-XS.2.md)

**North-Mini-Code-1.0**
- Calls use Cohere action blocks, `<|START_ACTION|>[…]<|END_ACTION|>`. Template kwargs: `reasoning`, `skip_thinking`, `regen_tool_call_ids`. [card](https://huggingface.co/CohereLabs/North-Mini-Code-1.0/raw/main/chat_template.jinja)
- vLLM main plus `cohere_melody>=0.9.0`: `--max-model-len 320000 --tool-call-parser cohere_command4 --reasoning-parser cohere_command4 --enable-auto-tool-choice`. [card](https://huggingface.co/CohereLabs/North-Mini-Code-1.0/raw/main/README.md)
- vLLM's doc confirms `cohere_command4` and notes that `cohere_melody` is not installed by default. [primary](https://raw.githubusercontent.com/vllm-project/vllm/main/docs/features/tool_calling.md)
- No SGLang cookbook page was found.

**Runtime-wide**
- vLLM [primary](https://raw.githubusercontent.com/vllm-project/vllm/main/docs/features/tool_calling.md):
  - `required` and named calls are constrained with structured outputs: "You are guaranteed a validly-parsable function call - not a high-quality one."
  - "Most OpenAI-compatible clients and agent frameworks never set `strict` on their tools, so with `tool_choice="auto"` the model generates tool calls without any grammar and malformed markup can leak into the response."
  - `--tool-strict-level function` raises that floor for every request that carries tools.
- SGLang implements `required` and named `tool_choice` with EBNF grammars. They are "fully supported with the **Xgrammar backend**, which is the default". [primary](https://docs.sglang.io/docs/advanced_features/tool_parser.md)
- llama.cpp [primary](https://raw.githubusercontent.com/ggml-org/llama.cpp/master/docs/function-calling.md):
  - The function-calling doc lists native handlers for older model families plus a generic fallback.
  - `--chat-template-file` overrides the template.
  - Parallel tool calls are off by default.
- The llama.cpp server passes template variables with `--chat-template-kwargs`. [primary](https://raw.githubusercontent.com/ggml-org/llama.cpp/master/tools/server/README.md)
- OpenClaw's vLLM page:
  - For "Qwen tool calls appear as text", first confirm the parser.
  - Some Qwen/vLLM combinations return structured calls only with `tool_choice: "required"`. That workaround is opt-in per model, because it "forces every turn with tools to make a tool call".

  [primary](https://docs.openclaw.ai/providers/vllm.md)

### Inferences
- **Pin the serving unit per model.** For Eisler, each model profile should fix the runtime version, the parser pair, the chat template (bundled or `--chat-template` file) and the template kwargs together. Every model has a documented vLLM path. All except KAT and North have an SGLang cookbook page (KAT's card gives SGLang flags).
- **llama.cpp is the 24 GB route, but riskier for tool calls.** Its per-model call parsing is tracked only in issues. Section "Which template and parser bugs…" lists open parser bugs for Qwen XML, Gemma and Inkling. Use a build that contains the listed fixes.
- **Startup smoke test.** Send one tool call with:
  - a string that contains JSON-looking text
  - an integer, a boolean and an omitted optional field
  - an array of objects

  Compare the parsed arguments with the expected values. That single test exercises the failure classes in the bug section.
- **Keep KiCad tool schemas plain.**
  - type every parameter
  - no `oneOf` / `anyOf` at the schema root
  - no boolean (`true`) property schemas
  - no `__` in tool names
  - flat objects where possible

  Each rule maps to a bug listed later.
- **Replay only canonical calls in history.** Inkling's template raises an error on string arguments. A malformed call should be stored in history as a canonical object, or as a failed-call note, and never replayed verbatim.
- **One leading system message.** Qwen3.8 requires the system message first, and one of KAT's two templates rejects mid-conversation system messages. Eisler should put standing instructions in one leading system message and send later guidance as user-turn text. pi folds later system messages into the first by default (see the harness section).

### Gaps
- I found no per-model parser documentation for llama.cpp or Ollama; support was traced only through issues and PRs.
- KAT and North have no SGLang cookbook page.
- Conflict on Qwen4 structural tags: the repository's detector says no, SGLang's in-tree parser says yes. Not resolved by a test.
- I did not establish how vLLM's opt-in `inkling` parser behaves under `required`.

## How should reasoning effort, reasoning retention across turns, sampling and output budgets be set for each model?

### Takeaway
Three settings differ by model, and each can break an agent loop without an error.

1. **Effort vocabularies differ.**

   | Model | Effort values |
   |---|---|
   | Qwen4 | xhigh / high / low / off |
   | Qwen3.8 | xhigh / medium / low only; the template raises an exception on anything else |
   | Inkling | none…max, mapped to numbers |
   | Muse | uses `reasoning_strength` instead of an effort kwarg |
   | Devstral | no reasoning mode |

2. **Rules for keeping earlier reasoning in history differ, and runtimes can override them.**

   | Rule | Models |
   |---|---|
   | Keep all earlier reasoning | Qwen4 and Qwen3.8 by default; GLM "Preserved Thinking"; North "interleaved" |
   | Keep only the current user turn's reasoning | KAT default; Nemotron `truncate_history_thinking` |
   | Keep the current turn's reasoning, plus earlier tool-call turns when `preserve_thinking` is set | Gemma |

   llama.cpp's `--reasoning-preserve` is on by default and overrides templates.

3. **Reasoning and the answer share `max_tokens`.** A tight cap yields empty `content` (Nemotron, Muse, Qwen4 on SGLang).

Use the vendors' sampling settings, and never run Muse greedily. Cap turns and output tokens: the Inkling card asks for this, and a Qwen4 issue shows why.

### Cited Findings
**Qwen4-35B-A3B** [card](https://huggingface.co/Qwen/Qwen4-35B-A3B/raw/main/README.md)
- Effort levels:
  - `xhigh` "for complex tasks where quality matters most"
  - `high` (default)
  - `low`
  - `off`
- `preserve_thinking` is on by default, and `enable_thinking=False` equals `off`. The model "may judge a task simple enough to answer directly without thinking" even at non-`off` levels.
- Tip: "In multi-turn agentic tasks, lower reasoning effort does not always reduce overall task completion time… it can also lead to insufficient analysis, more failures, and repeated retries".
- Sampling:

  | Mode | temperature | top_p | top_k | min_p | presence_penalty |
  |---|---|---|---|---|---|
  | Thinking | 1.0 | 0.95 | 20 | 0 | 0 |
  | Non-thinking | 0.7 | 0.80 | 20 | 0 | 1.5 |

  Raising presence_penalty up to 2 reduces repetition but "may occasionally result in language mixing".
- Output limits: 262,144 tokens for reasoning and 131,072 for the final response.
- vLLM's top-level `reasoning_effort` uses `"none"`, not `"off"`, to disable thinking. [primary](https://recipes.vllm.ai/Qwen/Qwen4-35B-A3B.md)
- SGLang [primary](https://docs.sglang.io/cookbook/autoregressive/Qwen/Qwen4-35B-A3B.md):
  - It accepts aliases (xhigh/max/ultra, high/medium, low/minimal, off/none).
  - It rejects contradictory `enable_thinking` + effort pairs.
  - When `max_tokens` cuts thinking off, `content` is empty.
- vLLM #72149 (open) [secondary](https://github.com/vllm-project/vllm/issues/72149) reports runs of Qwen4-FP8 on an L40S 46 GB:
  - With `reasoning_effort` low or high, `reasoning_tokens` fell to 0 after a few turns, and the agent looped on tool calls until its caps (170 turns / 12M tokens, or a 251-turn tool cap).
  - With `none`, it finished in 17–45 turns.
  - `thinking_token_budget=512` did not fix the loop.
  - In single-turn tests, `thinking_token_budget=384` stopped runaway thinking.

**Qwen3.8-27B**
- From the card [card](https://huggingface.co/Qwen/Qwen3.8-27B/raw/main/README.md):
  - `reasoning_effort` is `xhigh` (default), `medium` or `low`.
  - `preserve_thinking` is on by default and "especially beneficial for agent scenarios".
  - Agent evaluations ran in Claude Code at temperature 1.0, top_p 0.95 and 256K context. QwenSWEBench used max_tokens 32,768. Terminal Bench 2.1 used Terminus.
- With thinking on, the template raises `Unexpected reasoning effort … Supported types are xhigh (default), medium, and low.` for any other value. [card](https://huggingface.co/Qwen/Qwen3.8-27B/raw/main/chat_template.jinja)
- vLLM: "`--reasoning-parser qwen3` is not optional in practice". Without it, the reasoning block lands in `message.content`. [primary](https://recipes.vllm.ai/Qwen/Qwen3.8-27B.md)
- llama.cpp takes `--chat-template-kwargs '{"reasoning_effort":"medium"}'` or `--reasoning-effort medium`. [primary](https://unsloth.ai/docs/models/qwen3.8.md)
- pi's RTX recipe passes `--chat-template-kwargs '{"preserve_thinking":true}'`. [primary](https://docs.pi.dev/latest/nvidia-rtx-llama-cpp)

**Inkling-2-Mini**
- Effort maps to numbers, emitted as a "Thinking effort level" system message [card](https://huggingface.co/thinkingmachines/Inkling-2-Mini/raw/main/chat_template.jinja):

  | Effort | Value |
  |---|---|
  | none | 0.0 |
  | minimal | 0.1 |
  | low | 0.2 |
  | medium | 0.7 |
  | high (default) | 0.9 |
  | xhigh / max | 0.99 |

- The template renders an assistant's `reasoning_content` back as a `<|content_thinking|>` block whenever the client sends it.
- Card limitations [card](https://huggingface.co/thinkingmachines/Inkling-2-Mini/raw/main/README.md):
  - "Setting reasoning effort to its minimum does not fully disable reasoning."
  - "We recommend setting limits on output tokens and agent turns."
  - It warns of "degraded performance in long multi-turn conversations".
- `generation_config.json` sets only temperature 1.0. [card](https://huggingface.co/thinkingmachines/Inkling-2-Mini/raw/main/generation_config.json) Unsloth gives temperature 1.0, top-p 1.0, top-k 0, min-p 0.0. [primary](https://unsloth.ai/docs/models/inkling-2-mini.md)

**Muse Glimmer 30B**
- The template [card](https://huggingface.co/meta-models/Muse-Glimmer-30B/raw/main/chat_template.jinja):
  - The kwarg is `reasoning_strength`, default "high".
  - "Reasoning effort" text in a system prompt is rewritten to "Reasoning strength".
  - A past `reasoning_content` is rendered back as a `to=self` message.
- Sampling: temperature 1.0, top_p 0.95, top_k 64. [card](https://huggingface.co/meta-models/Muse-Glimmer-30B/raw/main/README.md)
- vLLM [primary](https://recipes.vllm.ai/meta-models/Muse-Glimmer-30B.md):
  - "Do not run it greedy": at temperature 0 with a fixed seed, three runs returned 70, 80 and 86 tokens.
  - "A tight budget can truncate before the final channel closes, returning empty content with finish_reason: stop."

**Gemma 4** [card](https://huggingface.co/google/gemma-4-31B-it/raw/main/README.md)
- Putting `<|think|>` at the start of the system prompt enables thinking.
- "No Thinking Content in History… with the exception of tool call turns where thinking content should be preserved."
- Sampling: temperature 1.0, top_p 0.95, top_k 64.
- The template's `enable_thinking` and `preserve_thinking` both default to false. It always keeps thinking on assistant messages after the last user message. With `preserve_thinking` true, it also keeps thinking on earlier messages that carry tool calls (`thinking_gate = (loop.index0 > ns_turn.last_user_idx) or (preserve_thinking and message.get('tool_calls'))`). [card](https://huggingface.co/google/gemma-4-31B-it/raw/main/chat_template.jinja)
- vLLM enables thinking through `chat_template_kwargs` `enable_thinking` or server `--default-chat-template-kwargs`. [primary](https://recipes.vllm.ai/Google/gemma-4-31B-it.md) A `reasoning_effort` value also turns Gemma thinking on. [primary](https://raw.githubusercontent.com/vllm-project/vllm/main/docs/features/reasoning_outputs.md)
- SGLang leaves thinking off by default. [primary](https://docs.sglang.io/cookbook/autoregressive/Google/Gemma4.md)
- Unsloth advises keeping only final answers in history [primary](https://unsloth.ai/docs/models/gemma-4.md). That is stricter than the card's exception for tool-call turns.

**Devstral Small 2**
- No reasoning mode. Temperature 0.15 in the card examples [card](https://huggingface.co/mistralai/Devstral-Small-2-24B-Instruct-2512/raw/main/README.md) and in `generation_config.json`. [card](https://huggingface.co/mistralai/Devstral-Small-2-24B-Instruct-2512/raw/main/generation_config.json)

**GLM-4.7-Flash**
- Sampling by use [card](https://huggingface.co/zai-org/GLM-4.7-Flash/raw/main/README.md):

  | Use | temperature | top_p | max new tokens |
  |---|---|---|---|
  | Default | 1.0 | 0.95 | 131,072 |
  | Terminal Bench / SWE-bench | 0.7 | 1.0 | 16,384 |
  | τ²-Bench | 0 | — | 16,384 |

- "For multi-turn agentic tasks (τ²-Bench and Terminal Bench 2), please turn on Preserved Thinking mode."
- Setting `clear_thinking` to false keeps earlier reasoning in the template. [card](https://huggingface.co/zai-org/GLM-4.7-Flash/raw/main/chat_template.jinja)
- z.ai's thinking-mode doc [primary](https://docs.z.ai/guides/capabilities/thinking-mode.md):
  - Interleaved thinking is on by default, and "thinking blocks should be explicitly preserved and returned together with the tool results".
  - Preserved Thinking uses `"clear_thinking": false`. The client "must return the complete, unmodified reasoning_content", and the returned blocks must "exactly match the original sequence".
  - Turn-level thinking is new in GLM-4.7.

**Nemotron 3.5 Lightning**
- Thinking is on by default. Sampling: temperature 1.0, top_p 0.95. [card](https://huggingface.co/nvidia/NVIDIA-Nemotron-3.5-Lightning-30B-A3B-BF16/raw/main/README.md)
- `truncate_history_thinking` defaults to True, which drops thinking from turns before the last user message. [card](https://huggingface.co/nvidia/NVIDIA-Nemotron-3.5-Lightning-30B-A3B-BF16/raw/main/chat_template.jinja)
- vLLM returns reasoning in `message.reasoning`. "Reasoning tokens count toward max_tokens"; raise `max_tokens` if content comes back empty. [primary](https://recipes.vllm.ai/nvidia/NVIDIA-Nemotron-3.5-Lightning-30B-A3B-BF16.md)
- vLLM #70398 (open): `force_nonempty_content` is ignored when set through `--default-chat-template-kwargs` but works per request. Fix PR #70399. [secondary](https://github.com/vllm-project/vllm/issues/70398)
- llama.cpp #32688 (closed 2026-11-21) [secondary](https://github.com/ggml-org/llama.cpp/issues/32688):
  - `--reasoning-preserve` overrides `truncate_history_thinking=true` templates.
  - The reporter saw about 16k vs 10.5k tokens for the same results.
  - The maintainer replied: "This is intentional to preserve the KV cache."
- The server flag is `--reasoning-preserve, --no-reasoning-preserve`, enabled by default. [primary](https://raw.githubusercontent.com/ggml-org/llama.cpp/master/tools/server/README.md)
- With thinking off, OpenClaw sends `enable_thinking: false, force_nonempty_content: true` for Nemotron 3 models. [primary](https://docs.openclaw.ai/providers/vllm.md)

**KAT-Coder-V2.5-Dev** [card](https://huggingface.co/Kwaipilot/KAT-Coder-V2.5-Dev/raw/main/README.md)
- Sampling examples:

  | Mode | temperature | top_p | top_k | presence_penalty | max_tokens |
  |---|---|---|---|---|---|
  | Thinking | 1.0 | 0.95 | 20 | 1.5 | 81,920 |
  | Non-thinking | 0.7 | 0.8 | — | — | 32,768 |

- "By default, only the thinking blocks generated in handling the latest user message is retained." `preserve_thinking: True` keeps all of them.
- Evaluation settings:
  - SWE-bench: `claude_code@2.1.195` at temperature 1.0 / top_p 0.95 / 256k
  - Terminal-Bench 2.1: Terminus-2 and Claude Code at 0.7 / 1.0

**Laguna-XS.2**
- The card says to enable thinking and preserve reasoning; its evaluation used temperature 0.7, top_k 20. [card](https://huggingface.co/poolside/Laguna-XS.2/raw/main/README.md)
- The template defaults to thinking off. It renders past reasoning taken from `message.reasoning`, `message.reasoning_content` or `<think>` tags. [card](https://huggingface.co/poolside/Laguna-XS.2/raw/main/chat_template.jinja)
- `generation_config.json`: temperature 1.0, top_p 1.0, max_new_tokens 4096. [card](https://huggingface.co/poolside/Laguna-XS.2/raw/main/generation_config.json)
- vLLM: enable thinking per request, with temperature 0.7, top_p 1.0, top_k 20. [primary](https://recipes.vllm.ai/poolside/Laguna-XS.2.md)
- SGLang: thinking is off by default; its evaluation used temperature 0.6. [primary](https://docs.sglang.io/cookbook/autoregressive/Poolside/Laguna-XS.2.md)

**North-Mini-Code-1.0**
- The card [card](https://huggingface.co/CohereLabs/North-Mini-Code-1.0/raw/main/README.md):
  - North "supports interleaved thinking … and works best when turned on. You're strongly encouraged to pass on all the model-generated thinking contents".
  - It allows 64K output tokens.
  - Evaluation used temperature 1.0, top_p 0.95.
- vLLM PR #52677 (open) adds opt-in loop breaking for reasoning loops. [secondary](https://github.com/vllm-project/vllm/pull/52677)

**Runtime controls**
- vLLM reasoning controls [primary](https://raw.githubusercontent.com/vllm-project/vllm/main/docs/features/reasoning_outputs.md):
  - Chat templates "differ in which `reasoning_effort` values they recognize, and some silently fall back to another effort".
  - `--reasoning-effort-map '{"minimal": "low", "medium": "low", "xhigh": "max"}'` rewrites efforts for Chat Completions, Responses, Anthropic Messages and `/tokenize`.
  - Map keys must be `none`, `minimal`, `low`, `medium`, `high`, `xhigh` or `max`.
  - The map does not rewrite a `reasoning_effort` set inside `chat_template_kwargs`.
  - Mapping to `none` disables thinking for templates that honour `enable_thinking`.
  - `thinking_token_budget` with `--reasoning-config` forces `reasoning_end_str`, which can include a transition sentence.
  - `include_reasoning=false` hides reasoning from the response, but it is still generated.
- vLLM's interleaved-thinking page names only Kimi K2 Thinking and MiniMax-M2. [primary](https://raw.githubusercontent.com/vllm-project/vllm/main/docs/features/interleaved_thinking.md)
- SGLang's thinking-budget doc [primary](https://docs.sglang.io/docs/advanced_features/thinking_budget.md):
  - Template hints (`enable_thinking`, `thinking_budget`, `reasoning_effort`) carry "No token guarantee", and `thinking_budget` "is silently ignored" when the template does not define it.
  - `--enable-strict-thinking` enforces an exact per-request budget set with `custom_params: {"thinking_budget": N}`.
  - `SGLANG_MAX_THINK_TOKENS` sets a server-wide cap.
- llama.cpp flags [primary](https://raw.githubusercontent.com/ggml-org/llama.cpp/master/tools/server/README.md):
  - `--reasoning on|off|auto`
  - `--reasoning-effort` (default, minimal…max)
  - `--reasoning-budget N`
  - `--reasoning-budget-message`
  - `--reasoning-preserve` (default enabled)
- pi's model configuration [primary](https://docs.pi.dev/latest/models-configuration):
  - `thinkingFormat: "qwen-chat-template"` sends `chat_template_kwargs.enable_thinking` and `preserve_thinking`.
  - `"chat-template"` sends a configurable `chatTemplateKwargs` with `$var` `thinking.enabled` / `thinking.effort` / `thinking.budget`.
  - `thinkingTokenBudgetField` selects the budget field: vLLM `thinking_token_budget`, Qwen/SGLang `thinking_budget`, llama.cpp `thinking_budget_tokens`.
  - "Reasoning and the answer share max_tokens on these endpoints."
  - Default `maxTokens` is 16384 and default `contextWindow` is 128000.

### Inferences
- **Per-model reasoning profile.** Eisler needs one per model, with:
  - the effort vocabulary and the field used to send it
  - the retention mode
  - the response field that carries reasoning (`reasoning_content` or `reasoning`)
  - `max_tokens` per call
  - sampling

  Sampling should be sent explicitly on every request. Laguna's `generation_config.json` (temperature 1.0, 4096 new tokens) differs from its evaluation settings.
- **Round-trip reasoning during a tool loop.**
  - For every reasoning model, send the reasoning from the current tool loop back unchanged. GLM states this as a hard requirement, and North strongly encourages it.
  - Across user turns, follow each card: GLM `clear_thinking: false` for agent runs; Qwen defaults; KAT and Nemotron defaults.
  - An Eisler autonomous run is mostly one long "user turn", so "current turn" retention already keeps the whole loop's reasoning.
- **Count reasoning in compaction.** llama.cpp #32688's ~16k vs ~10.5k shows that retained reasoning can raise context use by roughly half. Compaction triggers must count it.
- **Map effort names.** Qwen3.8 on vLLM: `--reasoning-effort-map '{"high": "xhigh", "max": "xhigh", "minimal": "low"}'`, so generic clients that send "high" do not hit the template exception. Do not set the effort inside `chat_template_kwargs`, which the map does not rewrite.
- **Hard budgets need runtime enforcement.** On SGLang use `--enable-strict-thinking`; on vLLM use `thinking_token_budget` plus a transition sentence. Template hints alone are not enforced. Qwen4 #72149 shows that budgets do not cure the multi-turn collapse, so turn caps and loop detection are the primary guard.
- **Treat empty output as a failed turn.** Empty `content` with no `tool_calls` but non-empty reasoning is not "done". Retry once with a larger `max_tokens`, or with a short nudge.
- **Choosing Qwen4's effort for Eisler is an open decision.** The card warns against lowering effort; the issue shows `none` finishing where `low` and `high` loop. A/B both on Eisler's own tasks.

### Gaps
- None of the fetched cards says which retention mode Inkling, Muse or Laguna used in its agent evaluations. Their templates render past reasoning when the client sends it.
- No vendor measures how effort level affects long agent runs, beyond Qwen4's tip and one issue report.
- How much context `preserve_thinking` adds over a long Qwen3.8 run is unmeasured.
- I read Gemma's history rule from the template code. I did not render a conversation to confirm it.

## What context length, KV-cache memory and quantisation fit on 24–48 GB, and what degradation do vendors measure?

### Takeaway
- **Weights.** At about 4-bit, all twelve models' weights take roughly 16–26 GB. Qwen4 also needs about 20 GB of host RAM or SSD for its n-gram table.
- **KV cache is the limit on 24–32 GB.** Per-token KV varies about 25-fold because of the hybrid and sliding-window designs. Computed in BF16 (FP8 halves each):

  | Model | KV per token |
  |---|---|
  | Nemotron | about 6 KiB |
  | Muse | about 13 KiB |
  | Qwen4, KAT | about 20 KiB |
  | North | about 26 KiB |
  | Inkling | about 32 KiB |
  | Laguna | about 40 KiB |
  | Gemma 31B | 40–80 KiB |
  | GLM-4.7-Flash | about 53 KiB |
  | Qwen3.8 | about 64 KiB |
  | Devstral | about 160 KiB |

- **Measured on one RTX 5090 (32 GB):**
  - Qwen3.8 NVFP4: about 91K–153K KV tokens
  - Muse NVFP4: 131K context
  - Qwen4 NVFP4: about 498K, with host offload, in an open PR
  - Inkling: capped at 65,536 by SGLang
- **Quantisation loss.** Vendors and quantisers measure small losses at about 4-bit:
  - Muse: 1.0% at 17 GB
  - Qwen4 UD-Q4_K_XL: 95.0% vs 95.3% for BF16
  - Inkling UD-Q4_K_XL: KLD 0.0107

### Cited Findings
**Qwen4-35B-A3B**
- 35B parameters with 3B active, plus a 20B n-gram embedding table and a 2B MTP module. [card](https://huggingface.co/Qwen/Qwen4-35B-A3B/raw/main/README.md)
- 40 layers, arranged as 10 × (3 Gated DeltaNet + 1 QSA attention). [card](https://huggingface.co/Qwen/Qwen4-35B-A3B/raw/main/README.md) The config lists 30 `linear_attention` and 10 `full_attention` layers, with 16 query and 2 KV heads of dimension 256 and `max_position_embeddings` 1,048,576. [card](https://huggingface.co/Qwen/Qwen4-35B-A3B/raw/main/config.json)
- vLLM recipe [primary](https://recipes.vllm.ai/Qwen/Qwen4-35B-A3B.md):
  - With the FP8 checkpoint, 39.7 GB of weights sit on the GPU and the n-gram table (20.5 GB, FP8) sits in host RAM.
  - `--kv-cache-dtype nvfp4` is the native, QAT-trained KV format, about 3.6× smaller than BF16.
  - DGX Spark uses FP8 KV with `--gpu-memory-utilization 0.75`.
- vLLM PR #72244 (open), on one RTX 5090 [secondary](https://github.com/vllm-project/vllm/pull/72244):
  - RadixArk NVFP4 checkpoint, 24.81 GiB on the GPU.
  - Flags: `--max-num-seqs 16 --kv-cache-memory 3900006400`, plus an image-size limit.
  - Served a 498,304-token context; key retrieval passed at 476,581 tokens in 29.3 s; GSM8K 0.951.
  - GPU peak was 31,924 of 32,607 MiB, with 43 GiB of host memory.
  - The default command fails with "Cannot auto-fit max_model_len". A competing PR is #71847.
- vLLM #72161: the default `max_num_seqs` of 1024 pins about 18 GiB of extra host memory at 1M context. [secondary](https://github.com/vllm-project/vllm/issues/72161)
- SGLang on an RTX 5090: `RadixArk/Qwen4-35B-A3B-NVFP4` with `--ple-offload-embedding` (about 25 GiB of host memory), `--mem-fraction-static 0.90 --max-total-tokens 32768`. [primary](https://docs.sglang.io/cookbook/autoregressive/Qwen/Qwen4-35B-A3B.md)
- SGLang #55739: `--kv-cache-dtype nvfp4` raises a KeyError on the qwen4 branch. [secondary](https://github.com/sgl-project/sglang/issues/55739)
- Unsloth [primary](https://unsloth.ai/docs/models/qwen4.md):
  - The engram table can live on SSD, saving more than 30% of RAM/VRAM.
  - Quant choice: UD-IQ4_XS for 24 GB; UD-Q4_K_XL for 32 GB and Macs; 2–3-bit for 16 GB.
  - Command:
    ```
    llama-server -hf unsloth/Qwen4-35B-A3B-GGUF:UD-Q4_K_XL --load-mode mmap --lazy-mode on -ot per_layer_token_embd=CPU --temp 1.0 --top-p 0.95 --top-k 20 --min-p 0.0
    ```
  - `--moe-cache-mib` on 24 GB raises decode from 69–72 to 131–138 tok/s.
  - Accuracy over 300 questions × 4 samples (BF16 scores 95.3%):

    | Quant | Accuracy | Mean KLD |
    |---|---|---|
    | UD-IQ1_S | 89.6% | 0.3008 |
    | UD-IQ2_XS | 93.8% | |
    | UD-Q3_K_XL | 94.0% | |
    | UD-IQ4_XS | 95.2% | 0.0532 |
    | UD-Q4_K_XL | 95.0% | 0.0375 |
    | UD-Q8_K_XL | 94.8% | 0.0171 |

  - A Q8_0 engram lowers KLD by about 6%; an IQ4_NL engram raises it by 33%.
  - Small quants loop; use min_p 0.01 and presence 1.5 with them.
- llama.cpp #33908: `-ot per_layer_token_embd=CPU` fails when fit is on. [secondary](https://github.com/ggml-org/llama.cpp/issues/33908)

**Qwen3.8-27B**
- Architecture [card](https://huggingface.co/Qwen/Qwen3.8-27B/raw/main/README.md):
  - 64 layers, arranged as 16 × (3 Gated DeltaNet + 1 gated attention).
  - Attention has 24 query and 4 KV heads of dimension 256, plus MTP.
  - Native context is 262,144. YaRN factor 4 extends it to about 1M (static scaling); the card suggests factor 2.0 for about 524K.
- vLLM on 1× RTX 5090 (31.4 GiB usable) [primary](https://recipes.vllm.ai/Qwen/Qwen3.8-27B.md):
  - Command: `Inferact/Qwen3.8-27B-NVFP4 --max-model-len 32768 --kv-cache-dtype fp8 --enforce-eager --reasoning-parser qwen3`. It runs out of memory without `--enforce-eager`.
  - KV capacity: 91,022 tokens; 135,926 with `--language-model-only`; 152,917 with `--max-num-seqs 8`.
  - MTP fits, with 0.754 acceptance.
- vLLM on 2× RTX 5090 (TP2) at `--max-model-len 262144 --kv-cache-dtype fp8` [primary](https://recipes.vllm.ai/Qwen/Qwen3.8-27B.md):

  | Weights | KV tokens | MTP acceptance |
  |---|---|---|
  | FP8 | 377,456 | 0.771 |
  | Inferact NVFP4 | 445,875 | 0.897 |
  | unsloth NVFP4 | 920,517 | 0.788 |

- SGLang [primary](https://docs.sglang.io/cookbook/autoregressive/Qwen/Qwen3.8-27B.md):
  - FP8 weights are about 28.5 GB, "not serviceable beyond bs≤2" on 32 GB. NVFP4 is about 16.5 GB and recommended.
  - The GDN state is 153.9 MB in fp32 vs 78.4 MB in bf16. On a 5090 that gives 97,280 vs 68,588 KV tokens; validate the bf16 state for accuracy.
  - Use `--mamba-radix-cache-strategy extra_buffer_lazy`.
  - Use `--chunked-prefill-size 2048`: 8,192-token chunks stall decode for about 600 ms.
- Unsloth: 4-bit fits in 16–19 GB, and MTP adds 1–2 GB. NVFP4 is about 1.5× faster, with 92–97% top-1 recovery. [primary](https://unsloth.ai/docs/models/qwen3.8.md)
- pi's RTX recipe: unsloth UD-Q4_K_M with a DFlash2 drafter, `--ctx-size 65536 --parallel 1`. [primary](https://docs.pi.dev/latest/nvidia-rtx-llama-cpp)

**Inkling-2-Mini**
- 24 layers. Layers 6–17 run three passes (`loop_config.num_passes` 3). 8 KV heads × 128. Every layer except 5, 11, 17 and 23 is local (`local_layer_ids`), with `sliding_window_size` 1024. [card](https://huggingface.co/thinkingmachines/Inkling-2-Mini/raw/main/config.json)
- The card [card](https://huggingface.co/thinkingmachines/Inkling-2-Mini/raw/main/README.md):
  - Ships as one checkpoint of about 20 GB (NVFP4 + MXFP8) and targets ≥32 GB.
  - "supports a context window of up to 1M tokens".
- vLLM [primary](https://recipes.vllm.ai/thinkingmachines/Inkling-2-Mini.md):
  - Needs vLLM ≥0.35.0 (nightly).
  - Listed hardware: B200, GB200, B300, GB300, DGX Spark. No RTX entry.
  - H100 and Spark cap context at 262,144.
  - FP8 KV is supported.
  - KV is kept per pass: 48 cache layers.
  - Ampere and Ada use BF16 expert activations.
- SGLang [primary](https://docs.sglang.io/cookbook/autoregressive/ThinkingMachines/Inkling-2-Mini.md):
  - RTX 5090 (TP1, FA4): context is capped at 65,536 (Balanced) or 32,768 (DSpark), with `--max-running-requests 4`.
  - DGX Spark: `--mem-fraction-static 0.45`.
  - `--inkling2-loop-num-passes 1` drops gsm8k from 88.5% to 84.0%.
  - `--inkling2-loop-share-cache` gives about twice the KV pool, at 90.0%.
- Unsloth: UD-Q4_K_XL is 17.63 GB, KLD 0.0107, 98.0% top-token agreement. Q8_0 KV costs 3–7% of decode speed and doubles the context. [primary](https://unsloth.ai/docs/models/inkling-2-mini.md)
- Ollama #20166: fails on a 16 GB GPU. [secondary](https://github.com/ollama/ollama/issues/20166)
- llama.cpp #32707 (open): IQ4_NL prefill is slow and crashes on a 5090. [secondary](https://github.com/ggml-org/llama.cpp/issues/32707)

**Muse Glimmer 30B**
- 52 layers: 39 sliding-window (2048) and 13 global. 2 KV heads × 128. `max_position_embeddings` is 131,072. [card](https://huggingface.co/meta-models/Muse-Glimmer-30B/raw/main/config.json)
- From the card [card](https://huggingface.co/meta-models/Muse-Glimmer-30B/raw/main/README.md):
  - Quantised weights: K-Quant-Dynamic 0.2% and K-Quant-17GB 1.0% degradation, averaged over 15 benchmarks.
  - On an RTX 5090, K-Quant-17GB with the quantised DFlash drafter: 74.9 → 233.4 tok/s (3.1×).
- vLLM [primary](https://recipes.vllm.ai/meta-models/Muse-Glimmer-30B.md):
  - Checkpoint sizes:

    | Checkpoint | Size |
    |---|---|
    | BF16 | 59.58 GB |
    | FP8-block | 32.78 GB |
    | NVFP4 W4A4 (Inferact) | 25.42 GB |
    | DFlash drafter | 5.11 GB |

  - One RTX 5090 with NVFP4: 131,072 context, 179,647 KV tokens, 28.8 of 32.6 GB used, 68.8 tok/s, tools and vision working.
  - The drafter needs a second card.
  - FP8-block on sm120 needs `VLLM_USE_DEEP_GEMM=0 VLLM_MOE_USE_DEEP_GEMM=0`.
- SGLang: GGUF and NVFP4 checkpoints are text-only. [primary](https://docs.sglang.io/cookbook/autoregressive/Meta/MuseGlimmer.md)

**Gemma 4**
- 31B: 60 layers, 50 sliding-window (1024) and 10 global. Global layers have 4 KV heads × 512 with `attention_k_eq_v`. [card](https://huggingface.co/google/gemma-4-31B-it/raw/main/config.json)
- 26B-A4B: 30 layers (25 sliding + 5 global), with 2 global KV heads × 512. [card](https://huggingface.co/google/gemma-4-26B-A4B-it/raw/main/config.json)
- Both have a native context of 262,144.
- vLLM: FP8 KV saves about 50%. Quantised checkpoints: RedHatAI FP8-dynamic, and NVIDIA NVFP4 for B200/B300. [primary](https://recipes.vllm.ai/Google/gemma-4-31B-it.md)
- SGLang lists QAT q4_0-unquantized checkpoints. [primary](https://docs.sglang.io/cookbook/autoregressive/Google/Gemma4.md)
- Unsloth: at 4-bit, the 26B-A4B needs 16–18 GB and the 31B needs 17–20 GB. [primary](https://unsloth.ai/docs/models/gemma-4.md)
- In KAT's Claude Code evaluation, Gemma4-26B-A4B-it suffered "context overflow (exceeding the 256k context limit)". [card](https://huggingface.co/Kwaipilot/KAT-Coder-V2.5-Dev/raw/main/README.md)

**Devstral Small 2**
- Ships in FP8, with "A 256k context window". [card](https://huggingface.co/mistralai/Devstral-Small-2-24B-Instruct-2512/raw/main/README.md)
- 40 layers × 8 KV heads × 128, with no sliding window; `max_position_embeddings` is 393,216. [card](https://huggingface.co/mistralai/Devstral-Small-2-24B-Instruct-2512/raw/main/config.json)
- `params.json` sets a YaRN factor of 48. [card](https://huggingface.co/mistralai/Devstral-Small-2-24B-Instruct-2512/raw/main/params.json)
- SGLang advises lowering `--context-length` (e.g. 32768) when memory is short. [primary](https://docs.sglang.io/cookbook/autoregressive/Mistral/Devstral-2.md)

**GLM-4.7-Flash**
- 47 layers of MLA, with `kv_lora_rank` 512 and 64-dimension RoPE keys. `max_position_embeddings` is 202,752. [card](https://huggingface.co/zai-org/GLM-4.7-Flash/raw/main/config.json)
- SGLang adds `--attention-backend triton`. [primary](https://docs.sglang.io/cookbook/autoregressive/GLM/GLM-4.7-Flash.md)

**Nemotron 3.5 Lightning**
- 52 blocks: 23 Mamba, 23 MoE and 6 attention (2 KV heads × 128). `max_position_embeddings` is 262,144. [card](https://huggingface.co/nvidia/NVIDIA-Nemotron-3.5-Lightning-30B-A3B-BF16/raw/main/config.json)
- The NVFP4 card [card](https://huggingface.co/nvidia/NVIDIA-Nemotron-3.5-Lightning-30B-A3B-NVFP4/raw/main/README.md):
  - Its vLLM recipes state "Validated context: 1M tokens (default)".
  - Ollama 0.32.9 sets context from VRAM: under 24 GB → 4K, 24–48 GB → 32K, 48 GB+ → 256K. Override with `/set parameter num_ctx`, which may offload to CPU.
  - The llama.cpp recipe uses `:Q4_K_M` with `-c 40960 -np 1 -fa on --jinja`.
- vLLM's default path is NVFP4 (W4A16) with `--kv-cache-dtype fp8 --mamba-ssm-cache-dtype float16 --enable-mamba-cache-stochastic-rounding`. There is no RTX 5090 entry. [primary](https://recipes.vllm.ai/nvidia/NVIDIA-Nemotron-3.5-Lightning-30B-A3B-BF16.md)

**KAT-Coder-V2.5-Dev**
- 40 layers: 30 linear-attention and 10 full attention (2 KV heads × 256). Context 262,144. [card](https://huggingface.co/Kwaipilot/KAT-Coder-V2.5-Dev/raw/main/config.json)
- Serve it text-only with `--language-model-only`. [card](https://huggingface.co/Kwaipilot/KAT-Coder-V2.5-Dev/raw/main/README.md)

**Laguna-XS.2**
- 40 layers: 10 full attention and 30 sliding-window (512). 8 KV heads × 128. `max_position_embeddings` is 262,144. [card](https://huggingface.co/poolside/Laguna-XS.2/raw/main/config.json)
- The SGLang page states 131,072. [primary](https://docs.sglang.io/cookbook/autoregressive/Poolside/Laguna-XS.2.md)
- vLLM [primary](https://recipes.vllm.ai/poolside/Laguna-XS.2.md):
  - Variants: BF16, FP8, NVFP4 (Blackwell only) and INT4 (Hopper or Blackwell), listed at about 80, 40, 26 and 29 GB of VRAM.
  - FP8 needs `VLLM_BLOCKSCALE_FP8_GEMM_FLASHINFER=0`.
  - Quantised variants need vLLM ≥0.22.0 for the FP8 KV fix #42650 ("scrambled output on non-Hopper GPUs"). Workaround: `--kv-cache-dtype-skip-layers $(seq 0 39)`.
- SGLang: FP8 needs a 10–20 minute DeepGEMM warm-up (`python3 -m sglang.compile_deep_gemm`).

**North-Mini-Code-1.0**
- 49 layers: 13 global and 36 sliding-window (4096). 4 KV heads × 128. `max_position_embeddings` is 500,000. [card](https://huggingface.co/CohereLabs/North-Mini-Code-1.0/raw/main/config.json)
- The card says "256K & 64K max output" and describes the global layers as having "no positional embeddings". Its vLLM example uses `--max-model-len 320000`. [card](https://huggingface.co/CohereLabs/North-Mini-Code-1.0/raw/main/README.md)

**Serving hybrid models**
- pi: hybrid models "cannot rewind a partially cached prompt without context checkpoints". Start llama.cpp with `--ctx-checkpoints 32 --checkpoint-min-step 0`. [primary](https://docs.pi.dev/latest/llama-cpp)
- Ollama #20227 (open): with `OLLAMA_NUM_PARALLEL>1`, hybrid and SWA models re-process 39–50K-token prompts. Each re-process took 2.5–4 minutes, six times in 30 minutes of an agent session. [secondary](https://github.com/ollama/ollama/issues/20227)

### Inferences
**KV-cache size from the configs.**
- Method: per-token size = full or global attention layers × 2 (K and V) × KV heads × head_dim × 2 bytes (BF16). MLA stores one 576-value latent per layer.
- Gemma's range assumes K and V are stored separately (upper figure) or once, using `attention_k_eq_v` (lower figure).
- Inkling counts the 8 global-layer passes. That is consistent with the recipe's 48 per-pass cache layers and with SGLang's ~2× pool under cache sharing.
- Sliding-window layers add a fixed amount per sequence: Gemma 31B 0.78 GiB, North 0.28, Gemma 26B 0.20, Inkling 0.16, Muse 0.08, Laguna 0.06.
- Recurrent state also adds a fixed amount per sequence: Qwen3.8 GDN 78–154 MB, as measured by SGLang.

| Model | KV per token (BF16) | 128K | 256K | 1M | Native context |
|---|---|---|---|---|---|
| Nemotron 3.5 Lightning | 6 KiB | 0.75 GiB | 1.5 GiB | 6 GiB | 262,144 (config) / 1M (card) |
| Muse Glimmer 30B | 13 KiB | 1.6 GiB | – | – | 131,072 |
| Qwen4-35B-A3B | 20 KiB | 2.5 GiB | 5 GiB | 20 GiB (≈5.6 GiB with NVFP4 KV) | 1,048,576 |
| KAT-Coder-V2.5-Dev | 20 KiB | 2.5 GiB | 5 GiB | – | 262,144 |
| Gemma 4 26B-A4B | 10–20 KiB | 1.25–2.5 GiB | 2.5–5 GiB | – | 262,144 |
| North-Mini-Code-1.0 | 26 KiB | 3.25 GiB | 6.5 GiB | – | 256K (card) |
| Inkling-2-Mini | 32 KiB | 4 GiB | 8 GiB | 32 GiB | 1M |
| Laguna-XS.2 | 40 KiB | 5 GiB | 10 GiB | – | 262,144 |
| Gemma 4 31B | 40–80 KiB | 5–10 GiB | 10–20 GiB | – | 262,144 |
| GLM-4.7-Flash | 53 KiB | 6.6 GiB | 10.2 GiB at 202,752 | – | 202,752 |
| Qwen3.8-27B | 64 KiB | 8 GiB | 16 GiB | 64 GiB (YaRN) | 262,144 |
| Devstral Small 2 | 160 KiB | 20 GiB | 40 GiB | – | 256K (card) |

**Cross-checks against measured capacities.** The estimates agree in magnitude with what the runtimes reported:
- Qwen3.8's 91,022 FP8 KV tokens on one 5090 ≈ 2.8 GiB.
- Muse's 179,647 tokens ≈ 2.2 GiB in BF16.
- Qwen4's 3.9 GB for 498,304 tokens ≈ 7.8 KB per token, against ~5.6 KiB estimated for NVFP4. The rest is plausibly the FP8 indexer cache and block overhead.

**Tiers for Eisler.** These are inferences from the figures above, before runtime overheads.

- **24 GB.** Small-KV hybrids are the realistic long-context choices:
  - Qwen4 UD-IQ4_XS, with the engram table on CPU or SSD (Unsloth's 24 GB pick).
  - Nemotron Q4_K_M. Set `num_ctx` explicitly; Ollama defaults to 32K.
  - Muse K-Quant-17GB, up to its 128K native limit.
  - Gemma 26B-A4B at 4-bit.

  Qwen3.8-27B at 4-bit (16–19 GB) leaves about 5 GB, which is well under 128K even with FP8 KV. Devstral and Gemma 31B are limited to roughly 32–64K.
- **32 GB (RTX 5090).** The measured paths:
  - Qwen3.8 NVFP4: 91–153K KV tokens.
  - Muse NVFP4: 131K.
  - Qwen4 NVFP4: about 498K, but only with an unmerged vLLM PR and 43 GiB of host RAM. SGLang's documented 5090 command caps at 32K.
  - Inkling: 65K under SGLang.
- **48 GB.** Fits I estimated:
  - Qwen4 FP8 (39.7 GB) plus NVFP4 KV. The #72149 reporter ran Qwen4-FP8 on a 46 GB L40S.
  - Qwen3.8 FP8 (~28.5 GB) plus 256K of FP8 KV (~8 GiB).
  - Devstral FP8 (~24 GB, from 24.0B at one byte per parameter) plus 128K of FP8 KV (10 GiB).
  - Gemma 31B FP8 (~31 GB) plus FP8 KV at 128K (2.5–5 GiB).

  Laguna FP8 (40 GB) leaves little KV headroom.
- **Concurrency.** Eisler's generator/critic pairs may want two concurrent sequences. With hybrid models, keep each conversation pinned to one slot (Ollama #20227) and enable context checkpoints in llama.cpp (pi). Otherwise every critic call can re-prefill the whole prompt.

### Gaps
- No vendor publishes long-context accuracy with quantised KV (FP8 or NVFP4) for most of these models. Qwen4's native NVFP4 KV is QAT-trained; I found no other such claim.
- None of the fetched pages gives a measured 24 GB or 48 GB recipe for most models. The exceptions are Unsloth's VRAM guidance, Nemotron's Ollama tiers, and the L40S issue.
- I could not establish whether runtimes exploit Gemma's `attention_k_eq_v`, or store MLA latents for GLM-4.7-Flash in llama.cpp. Without MLA, GLM's KV would be far larger.
- No quantisation degradation data was found for GLM-4.7-Flash, KAT, Laguna or North.
- Nemotron's native context is unclear: the config says 262,144 and the card says 1M.

## Which harnesses did each vendor evaluate with or recommend, and how is each wired to a local server?

### Takeaway
The vendors evaluated or recommend different harnesses:

| Harness | Models |
|---|---|
| Claude Code | Qwen3.8, KAT |
| pi v0.83.0 | Inkling |
| mini-swe-agent | Inkling's table |
| Terminus(-2) | Qwen3.8, KAT, North |
| SWE-agent | North |
| OpenHands | Inkling; listed by Devstral |
| Mistral Vibe | Devstral |
| `pool` (poolside's agent) | Laguna |
| OpenClaw / Hermes Agent | Muse |
| Qoder CLI / Qwen Code | Qwen4 |
| NeMo Gym, "popular agent harnesses" | Nemotron |

Harness fit can dominate. In the same table on Inkling's card, Gemma 4 31B scores 0.3% on DeepSWE with mini-swe-agent but 46.1% on SWE-bench Verified bash-only. Muse scores 4.4% vs 76.0%.

The local wiring is the OpenAI-compatible endpoint plus per-model request-shaping. pi and OpenClaw both have explicit per-model flags for it. Qoder CLI documents no local endpoint.

### Cited Findings
**Qwen4-35B-A3B**
- The card names "agentic tools such as Qoder CLI and Qwen Code". [card](https://huggingface.co/Qwen/Qwen4-35B-A3B/raw/main/README.md)
- Qoder CLI adds models only through a BYOK wizard whose "available providers, models, and credential fields are determined by the BYOK catalog". It warns "Do not configure BYOK manually in settings.json". The feature is on the Individual plan. [primary](https://docs.qoder.com/cli/custom-models.md)
- Qwen Code's README documents local models through Ollama and vLLM. [primary](https://raw.githubusercontent.com/QwenLM/qwen-code/main/README.md)

**Qwen3.8-27B**
- Agent evaluations used Claude Code (SWE-bench Pro, DeepSWE, NL2Repo, QwenSWEBench) and Terminus (Terminal Bench 2.1). [card](https://huggingface.co/Qwen/Qwen3.8-27B/raw/main/README.md)
- SGLang's agent-harness section [primary](https://docs.sglang.io/cookbook/autoregressive/Qwen/Qwen3.8-27B.md):
  - The `model` string must equal `--served-model-name`.
  - Gives an OpenCode provider using `@ai-sdk/openai-compatible`.
  - Gives a pi `pi.registerProvider` with `api: "openai-completions"`, `reasoning: true`, `contextWindow: 262144`, `maxTokens: 32768`.
  - Covers Claude Code via `ANTHROPIC_BASE_URL=http://localhost:30000`, with a warning that Anthropic documents non-Claude routing as unsupported.
  - Gives a Hermes Agent `~/.hermes/config.yaml` with provider `custom`, `base_url` and `context_length: 262144`.

**Inkling-2-Mini** [card](https://huggingface.co/thinkingmachines/Inkling-2-Mini/raw/main/README.md)
- Evaluation harnesses:
  - mini-swe-agent v2.4.6: DeepSWE, Terminal Bench 4.0, SWE-bench Pro
  - "Inkling 2 Mini in pi v0.83.0": Terminal Bench 2.1, 71.6%; PMPP-Hard
  - openhands: Vibe Code Bench; v1.45.0 for ComplexConstraints
  - stirrup v0.2.1: FrontierCode
  - "with compaction": BrowseComp, DeepSearchQA
- Safety advice:
  - The model "may take destructive actions, such as deleting or overwriting files, without confirmation, and may not report the outcome of its work accurately".
  - "Run agentic workloads in a sandbox, and require confirmation before destructive or irreversible actions."
- The same table gives the harness-fit contrast:
  - mini-swe-agent DeepSWE: Gemma 4 31B 0.3%, Muse 4.4%.
  - SWE-bench Verified "bash only": Gemma 4 31B 46.1%, Muse 76.0%.
- Thinking Machines' internal "Destructive actions" metric (lower is better): Inkling 10.2%, Gemma 4 31B 75.8%, Muse 68.8%, Qwen3.8-27B 35.2%.

**Muse Glimmer 30B**
- "Muse Glimmer works across OpenClaw, Hermes Agent, and other agentic orchestration patterns." [card](https://huggingface.co/meta-models/Muse-Glimmer-30B/raw/main/README.md)

**Gemma 4**
- The fetched card names no agent harness. [card](https://huggingface.co/google/gemma-4-31B-it/raw/main/README.md)
- KAT's evaluation notes that Gemma4-26B-A4B-it made "hallucinated calls to the unsupported MultiEdit tool" in its Claude Code setup. [card](https://huggingface.co/Kwaipilot/KAT-Coder-V2.5-Dev/raw/main/README.md)

**Devstral Small 2**
- Recommends "Mistral Vibe (recommended)" and also lists Cline, Kilo Code, Claude Code, OpenHands and SWE Agent. [card](https://huggingface.co/mistralai/Devstral-Small-2-24B-Instruct-2512/raw/main/README.md)
- The template's default system prompt is the Vibe prompt. [card](https://huggingface.co/mistralai/Devstral-Small-2-24B-Instruct-2512/raw/main/chat_template.jinja)
- The Vibe CLI is documented in its README. [primary](https://raw.githubusercontent.com/mistralai/mistral-vibe/main/README.md)

**GLM-4.7-Flash**
- The card gives evaluation sampling for Terminal Bench, SWE-bench and τ²-Bench, and asks for Preserved Thinking. It names no harness. [card](https://huggingface.co/zai-org/GLM-4.7-Flash/raw/main/README.md)

**Nemotron 3.5 Lightning**
- Accuracy is measured "under a consistent harness (NeMo Gym / Nemo Evaluator SDK)". Coding agents should send `force_nonempty_content: True`. [card](https://huggingface.co/nvidia/NVIDIA-Nemotron-3.5-Lightning-30B-A3B-BF16/raw/main/README.md)
- The vLLM recipe says the model is "trained for popular agent harnesses". [primary](https://recipes.vllm.ai/nvidia/NVIDIA-Nemotron-3.5-Lightning-30B-A3B-BF16.md)

**KAT-Coder-V2.5-Dev** [card](https://huggingface.co/Kwaipilot/KAT-Coder-V2.5-Dev/raw/main/README.md)
- Evaluation harnesses, all at 256k context:
  - `claude_code@2.1.195`: SWE-bench Verified / Multilingual / Pro, KAT-Code-Bench
  - `terminus-2` / `claude_code`: Terminal-Bench 2.1
  - `openclaw@2026.3.13`: PinchBench
- During RL, the Qwen3.6 base drifted towards "a large number of parallel tool calls within a single turn—occasionally exceeding 70 calls".
- The RL reward penalised:
  - excessive parallel calls
  - failed calls
  - empty tool-call blocks
  - repeated content

**Laguna-XS.2**
- Evaluated in Harbor with poolside's `pool` agent (maximum 500 steps). Can be launched with `ollama launch pool`. [card](https://huggingface.co/poolside/Laguna-XS.2/raw/main/README.md)
- pool offers an ACP server and client, approvals, hooks including `PreCompact`, subagents, AGENTS.md and MCP. [primary](https://raw.githubusercontent.com/poolsideai/pool/main/README.md)

**North-Mini-Code-1.0** [card](https://huggingface.co/CohereLabs/North-Mini-Code-1.0/raw/main/README.md)
- Evaluated with SWE-agent v1.1.0, Terminus-2 and a ReAct tmux harness.
- Its OpenCode config sets `"interleaved": {"field": "reasoning"}` and limits context to 256000 and output to 64000.

**Harness READMEs**
- mini-swe-agent is bash-only. It has no tool-calling interface, keeps a linear history and runs actions with `subprocess.run`. [primary](https://raw.githubusercontent.com/SWE-agent/mini-swe-agent/main/README.md)
- Hermes Agent offers `/compress` and subagents. [primary](https://raw.githubusercontent.com/NousResearch/hermes-agent/main/README.md)

**pi** [primary](https://docs.pi.dev/latest/models-configuration)
- Compatibility flags:
  - `thinkingFormat`, `chatTemplateKwargs` and `thinkingTokenBudgetField`.
  - `supportsMidConvoSystemMessages` (default false: "later system messages are folded into the leading system message").
  - `supportsStrictMode` (default false).
- Defaults: `maxTokens` 16384, `contextWindow` 128000.
- "Compatibility flags describe verified differences in an otherwise supported API. Do not enable them based only on an endpoint claiming compatibility." [primary](https://docs.pi.dev/latest/custom-provider)

**OpenClaw with vLLM** [primary](https://docs.openclaw.ai/providers/vllm.md)
- Uses `openai-completions`.
- Inference budgets cannot exceed the observed context ceiling of the server.
- Qwen settings:
  - `compat.thinkingFormat: "qwen-chat-template"` sends `enable_thinking` and `preserve_thinking`.
  - `compat.supportedReasoningEfforts` and `compat.reasoningEffortMap` cover templates that take effort levels.
  - Thinking defaults to `off`.

### Inferences
**What the vendor harnesses tell Eisler.** Eisler is its own harness. The vendor list still shows which tool conventions each model was tuned on:
- Claude Code-style edit and bash tools: Qwen3.8, KAT
- pi: Inkling
- Vibe: Devstral
- pool: Laguna
- OpenClaw and Hermes: Muse
- Terminus and SWE-agent: North

Expect models to reach for tools from their training harness. Gemma and Qwen3.5 called a non-existent MultiEdit in KAT's run. Eisler should therefore:
- answer unknown tool names with a structured error that lists the valid tools, rather than failing the run
- consider aliasing a few common names (`read`, `edit`, `bash`-like) to KiCad-safe equivalents

**Gate destructive tools.** On the destructive-actions metric quoted above, Gemma 4 31B scores 75.8% and Muse 68.8%, and even the best, Inkling, scores 10.2%. Eisler's file-writing tools should run in a sandbox copy with an explicit commit step, so a bad edit never touches the source design directly.

**Per-model starting profile.** If Eisler talks to the server through pi's OpenAI-completions provider, each profile needs the items below. Each item comes from a card or recipe above.
- **Qwen3.8-27B**
  - vLLM `qwen3` / `qwen3_coder`, plus `--reasoning-effort-map` sending high→xhigh.
  - pi `thinkingFormat: "qwen-chat-template"`.
  - `maxTokens` 32768, sampling 1.0 / 0.95 / 20.
  - `contextWindow` equal to the served `--max-model-len`.
- **Qwen4-35B-A3B**
  - vLLM or SGLang `qwen4` parsers with `--trust-remote-code`.
  - `qwen-chat-template` for preserve. Effort is set separately, either per request or via the server map.
  - Sampling 1.0 / 0.95 / 20.
  - A turn cap, and an A/B test of effort high vs none (#72149).
- **Inkling-2-Mini**
  - vLLM nightly with `--reasoning-parser inkling --enable-auto-tool-choice --tool-call-parser inkling`.
  - Non-streaming tool turns (#71307).
  - Temperature 1.0, turn and output caps, and compaction (the vendor evaluated with it).
- **Muse Glimmer 30B**
  - vLLM `muse_glimmer` pair with `--generation-config auto`.
  - `chat_template_kwargs.reasoning_strength`.
  - Never greedy; a generous `maxTokens`; context ≤131,072.
- **Gemma 4**
  - vLLM `gemma4` pair plus the bundled tool template.
  - `enable_thinking: true` and `preserve_thinking: true`. The template then keeps earlier thinking only on tool-call turns, which matches the card.
  - Strict argument validation (#71392).
- **Devstral Small 2**
  - vLLM `mistral` parser; temperature 0.15; no reasoning.
  - Short context, because KV is 160 KiB/token.
  - Base the system prompt on the Vibe prompt.
- **GLM-4.7-Flash**
  - vLLM `glm47` / `glm45`.
  - pi `thinkingFormat: "chat-template"` with `chatTemplateKwargs: {"clear_thinking": false}`.
  - Return reasoning verbatim.
  - Temperature 0.7, top_p 1.0, `maxTokens` 16384.
- **Nemotron 3.5 Lightning**
  - vLLM `nemotron_v3` / `qwen3_coder`.
  - Per-request `chat_template_kwargs.force_nonempty_content: true`, not as a server default (#70398).
  - A high `maxTokens`. Long context is cheap.
- **KAT-Coder-V2.5-Dev**
  - vLLM `qwen3` / `qwen3_coder`.
  - Sampling 1.0 / 0.95 / 20 with presence 1.5; `maxTokens` up to 81920.
  - Keep the default retention.
  - `supportsMidConvoSystemMessages` false.
- **Laguna-XS.2**
  - vLLM `poolside_v1` pair with `enable_thinking: true`.
  - Temperature 0.7, top_k 20, and an explicit `max_tokens`.
- **North-Mini-Code-1.0**
  - vLLM main plus `cohere_melody`, `cohere_command4` pair.
  - Return all reasoning.
  - `maxTokens` up to 64000; temperature 1.0, top_p 0.95.

Turn on pi's `supportsStrictMode` only where the server honours `strict`: vLLM structural tags, and SGLang's `qwen4` parser.

### Gaps
- Qoder CLI documents no local OpenAI-compatible endpoint. Whether its BYOK catalog accepts one is unknown.
- No harness was found for Gemma 4 or GLM-4.7-Flash in their fetched cards.
- I did not fetch configuration documentation for OpenHands, SWE-agent or Terminus.
- I found no description of Hermes Agent's `/compress` internals beyond the README line.

## Which template and parser bugs are open in late 2026, and which harness-side defences do they imply?

### Takeaway
Most failures are silent. The common patterns:
- arguments dropped or corrupted (values turned into strings like `"None"` or `"null"`, keys mangled)
- whole answers or tool calls landing in `reasoning_content`
- empty content
- forced calls ignored and looping to `max_tokens`
- streaming parsers losing the last argument

The defences live in the harness:
- schema-validate every call and reject unknown keys
- detect empty or misrouted turns
- use non-streaming tool turns where streaming is buggy
- keep tool schemas flat
- cap turns
- pin runtime versions and run a smoke test

### Cited Findings
**Qwen4-35B-A3B**
- vLLM:
  - #72149 (open): effort low/high leads to tool-call loops (reasoning section above). [secondary](https://github.com/vllm-project/vllm/issues/72149)
  - PR #72125: allows empty Qwen XML tool calls in the output grammar (Rust frontend). [secondary](https://github.com/vllm-project/vllm/pull/72125)
- llama.cpp:
  - #33897 (open): the Qwen tool-call grammar drops all arguments when `properties` and `oneOf` share the schema root. It affects the Qwen4 and Qwen3-Coder templates and regressed between Aug 16 and Dec 4. [secondary](https://github.com/ggml-org/llama.cpp/issues/33897)
  - PR #33877 (open): limits text before a required qwen3-coder call to one line. On a Qwen4 fine-tune, the call previously hit `max_tokens` 7 of 8 times and succeeded 16 of 16 after the change. [secondary](https://github.com/ggml-org/llama.cpp/pull/33877)
  - PR #33701 (closed 2026-12-04): applies named `tool_choice` in the qwen3-coder parser. [secondary](https://github.com/ggml-org/llama.cpp/pull/33701)
  - #33882: garbled output on gfx1152. [secondary](https://github.com/ggml-org/llama.cpp/issues/33882)
  - #33751: greedy output depends on batch split. [secondary](https://github.com/ggml-org/llama.cpp/issues/33751)
- Ollama:
  - #20230 (open): Qwen4 output without `</think>` is returned entirely as thinking; PR #20231. [secondary](https://github.com/ollama/ollama/issues/20230)
  - #20216: MLX panic in a long agent session. [secondary](https://github.com/ollama/ollama/issues/20216)
- SGLang PR #55683: Qwen4 thinking kwargs and tool-call errors. [secondary](https://github.com/sgl-project/sglang/pull/55683)

**Qwen3.8-27B**
- llama.cpp #33883 (closed): 1.0.0 was 2–3× slower than 0.9.0 on a 7900 XTX with draft-mtp. Commenters on 2026-12-06 said it was fixed in 1.1 and that "1.1.1 added support for Qwen4"; the reporter confirmed. [secondary](https://github.com/ggml-org/llama.cpp/issues/33883)
- vLLM #71026 (closed 2026-12-02): garbage output on sm120 with 0% MTP acceptance. The reporter was using `--tool-call-parser hermes`. [secondary](https://github.com/vllm-project/vllm/issues/71026)

**Inkling-2-Mini**
- vLLM #71307 (open): the streaming tool parser drops the last argument's value when an earlier top-level argument is a number or boolean. Non-streaming is fine. [secondary](https://github.com/vllm-project/vllm/issues/71307)
- vLLM #71588: NVFP4 experts bug. [secondary](https://github.com/vllm-project/vllm/issues/71588)
- llama.cpp:
  - #33667 (open): ignores `tool_choice: "required"`, looping to `max_tokens`, and returns empty content with `"none"`; `auto` works. PR #33785 fixes the grammar. [secondary](https://github.com/ggml-org/llama.cpp/issues/33667)
  - #33101 (closed): `--moe-cache-mib` crash. [secondary](https://github.com/ggml-org/llama.cpp/issues/33101)
- SGLang #54910: FA4 extend failure on GB10 after a long cached prefix. [secondary](https://github.com/sgl-project/sglang/issues/54910)
- Ollama:
  - #20079 (closed 2026-12-02): tool names containing `__` were truncated and rejected. [secondary](https://github.com/ollama/ollama/issues/20079)
  - #20209: MLX prompt cache not reused; `think=false` leaks hidden tokens. [secondary](https://github.com/ollama/ollama/issues/20209)

**Muse Glimmer 30B**
- vLLM:
  - #64517 (closed, fixed by #64518): the Muse, MiniCPM5 and Poolside parsers JSON-decoded string parameters that were not declared as plain strings. [secondary](https://github.com/vllm-project/vllm/issues/64517)
  - PRs #68466 and #68319: structured output constrains only the answer channel. [secondary](https://github.com/vllm-project/vllm/pull/68466)
- SGLang:
  - #43017 (open): the Muse Glimmer detector rewrites string-typed values (`null` → `None`). [secondary](https://github.com/sgl-project/sglang/issues/43017)
  - PR #44831: recovers channel headers. [secondary](https://github.com/sgl-project/sglang/pull/44831)
- llama.cpp:
  - #32425 (open): `convert_hf_to_gguf` fails. [secondary](https://github.com/ggml-org/llama.cpp/issues/32425)
  - PR #32433: fixes vision embedding order. [secondary](https://github.com/ggml-org/llama.cpp/pull/32433)

**Gemma 4**
- vLLM #71392 (open): the parser silently drops or corrupts arguments when keys are malformed, e.g. `start_line": 400` or `start_line=770`. [secondary](https://github.com/vllm-project/vllm/issues/71392)
  - The issue attributes this to Gemma copying the JSON style of tool results into its calls.
  - It was seen in a 40-tool-call agent.
  - Fix PRs: #71397, #71437, #72075. Earlier fixes: #44715, #53431.
- SGLang:
  - #54358 (open): with thinking on, Gemma sometimes skips the thought channel, most often right after a tool result. `content` is then `""`, and the full answer or raw tool call lands in `reasoning_content`. PR #54366. [secondary](https://github.com/sgl-project/sglang/issues/54358)
  - #52647 (open): non-streaming responses leak call markup when `max_tokens` cuts a call. [secondary](https://github.com/sgl-project/sglang/issues/52647)
- llama.cpp:
  - #32561 (open): Gemma's lazy grammar refuses JSON-quoted values, so the model loops until the token cap. [secondary](https://github.com/ggml-org/llama.cpp/issues/32561)
  - #33744 (closed): `json_object` output stopped mid-string on the 26B. [secondary](https://github.com/ggml-org/llama.cpp/issues/33744)
- Ollama:
  - PRs #20049 and #20046: repair unparseable calls, or return an error for them. [secondary](https://github.com/ollama/ollama/pull/20049)
  - #20022: `call:name({})` is dropped. [secondary](https://github.com/ollama/ollama/issues/20022)
  - #19967: thinking does not terminate (12B model). [secondary](https://github.com/ollama/ollama/issues/19967)

**Devstral Small 2**
- vLLM #66113 (open): FP8 with `--config-format hf` builds the vision tower in FP8. [secondary](https://github.com/vllm-project/vllm/issues/66113)
- vLLM #47734 (closed): `tool_call_id` problem with `required` plus streaming. [secondary](https://github.com/vllm-project/vllm/issues/47734)
- `required` and named calls are not guaranteed with Tekken v11+ (vLLM doc, above).

**GLM-4.7-Flash**
- vLLM:
  - #70428 (open): the structural-tag builder returns HTTP 500 for a property schema that is not a dict. [secondary](https://github.com/vllm-project/vllm/issues/70428)
  - #70330: untyped parameters come back as the string `"null"`. [secondary](https://github.com/vllm-project/vllm/issues/70330)
  - PR #69637: linear-time parsing. [secondary](https://github.com/vllm-project/vllm/pull/69637)
- SGLang:
  - #52878 (open): duplicate JSON keys when a repeated parameter is streamed; PR #52879. [secondary](https://github.com/sgl-project/sglang/issues/52878)
  - #46037: `null` becomes `"None"`. [secondary](https://github.com/sgl-project/sglang/issues/46037)

**Nemotron 3.5 Lightning**
- vLLM #70398 (open): `force_nonempty_content` is ignored as a server default. [secondary](https://github.com/vllm-project/vllm/issues/70398)
- llama.cpp #32688 (closed as intentional): reasoning is preserved despite the template. [secondary](https://github.com/ggml-org/llama.cpp/issues/32688)
- Ollama #19854: parsers consume call-shaped output even when no tools are declared. [secondary](https://github.com/ollama/ollama/issues/19854)

**Laguna-XS.2**
- vLLM:
  - #49712 (open): the Responses API ignores a named `tool_choice` for XML parsers. [secondary](https://github.com/vllm-project/vllm/issues/49712)
  - #49711: reports zero `reasoning_tokens`. [secondary](https://github.com/vllm-project/vllm/issues/49711)
  - #50901: a `<think>` tag mid-stream discards text. [secondary](https://github.com/vllm-project/vllm/issues/50901)
- The FP8 KV fix #42650 requires vLLM ≥0.22.0 (recipe, above).

**North-Mini-Code-1.0**
- vLLM PR #49602: hoists `$defs` in schemas. [secondary](https://github.com/vllm-project/vllm/pull/49602)
- vLLM PR #52677 (open): loop-breaking. [secondary](https://github.com/vllm-project/vllm/pull/52677)

**KAT-Coder-V2.5-Dev**
- I found no model-specific issues in the searches I ran.

### Inferences
These defences follow from the bugs above. Each maps to one or more issues.
1. **Validate every parsed call against its declared JSON Schema.**
   - Reject unknown keys, type mismatches, and the strings `"None"` / `"null"` where the schema declares null or a number.
   - Return a structured error naming the expected parameters.
   - Covers: Gemma #71392; Muse #43017, #64517; GLM #70330, #46037, #52878; Inkling #71307.
2. **Detect misrouted turns.**
   - If `content` is empty, there are no `tool_calls`, and the reasoning is non-empty or contains call markup, do not execute anything and do not treat the turn as final.
   - Retry once with a larger `max_tokens`, or with a nudge.
   - Covers: Gemma #54358; Ollama Qwen4 #20230; Nemotron and Muse empty content; SGLang Qwen4 truncated thinking.
3. **Use non-streaming for tool turns** where streaming parsers are buggy (Inkling #71307, GLM #52878). Streaming buys little in an autonomous loop.
4. **Cap the loop.**
   - Cap turns per task and tokens per turn.
   - Stop when an identical tool call repeats N times.
   - Prefer `auto` over forced `required` on runtime/model pairs with known forced-call failures: Inkling on llama.cpp; Devstral with Tekken v11+; llama.cpp qwen3-coder before #33877.
5. **Keep schemas hygienic.**
   - No `oneOf` at the root (#33897).
   - Only dict property schemas (#70428).
   - Every parameter typed (#70330).
   - No `__` in tool names (#20079).
   - Use Chat Completions rather than Responses for named `tool_choice` with XML parsers (#49712).
6. **Gemma tool results** (untested): render them as plain text or key: value lines rather than JSON, because #71392 attributes malformed keys to Gemma copying JSON from tool results.
7. **Serving.** Pin each conversation to one slot (Ollama #20227), use llama.cpp context checkpoints for hybrid models (pi), and pin runtime versions. Several fixes above are unmerged PRs; record the exact build in Eisler's run metadata.

### Gaps
- I did not test any fix; states are as fetched.
- Ollama's coverage was sampled only through searches.
- For many listed issues, whether a fix has shipped in a release is unknown.

## Does grammar-constrained decoding of tool calls help or hurt models of this size? (2026 evidence)

### Takeaway
Grammar constraints guarantee calls that parse, not calls that are right. 2026 studies on models of 4B or less found:
- a hard schema raises validity to 100% but cuts answer accuracy
- forcing a grammar over tool names mostly "repairs" unreadable output, and removes correct abstentions

The runtime docs agree. I found no 2026 study at 20–40B.

The practical pattern supported by both evidence and docs:
- constrain the envelope (markup and function name) on the server
- validate arguments in the harness
- let the model reason freely ("reason free, constrain late")
- keep `tool_choice: auto` so that answering in text remains possible

### Cited Findings
- **"The Constraint Tax"** (2026-05-20; Qwen2.5-0.5B/1.5B, SmolLM2-1.7B) [primary](https://arxiv.org/abs/2605.26128):
  - Hard answer-only schema decoding "raises schema validity from 61.5% to 100.0%, but lowers answer accuracy from 19.7% to 11.0% and increases wrong-valid-schema outputs from 49.5% to 88.9%".
  - On a calendar tool-call task, Qwen2.5-1.5B achieves "91.5% executable accuracy with prompt-only JSON but only 48.0% under the same hard tool-call schema"; both are 100% schema-valid.
  - Recommendation: "reason free, constrain late".
  - Report validity, answer accuracy, executable accuracy and wrong-valid rate separately.
- **"Repair, Not Improvement"** (2026-08-14, v2 2026-09-05; 0.6B–4B models) [primary](https://arxiv.org/abs/2608.13959):
  - A grammar over tool names lowers abstention accuracy in four of six cells, by up to −29.5 points.
  - "What the restriction gives back is readable output, not judgment. Of the 698 abstentions it repairs, 545 had no readable answer at all".
  - On items that do need a tool, the effect is positive throughout.
- **XGrammar-2** (2026-01-07, v4 2026-08-05) reports "over 6x faster compilation than prior structured generation engines, and … near-zero end-to-end overhead". [primary](https://arxiv.org/abs/2601.04426)
- **vLLM** [primary](https://raw.githubusercontent.com/vllm-project/vllm/main/docs/features/tool_calling.md):
  - Forced calls give "a validly-parsable function call - not a high-quality one".
  - Structural tags have two layers: the envelope, and the arguments, which are schema-enforced only with `strict: true` or `--tool-strict-level parameter`.
  - `--tool-strict-level function` constrains the envelope for every request that has tools. With `tool_choice="auto"`, "a plain text response stays valid".
  - `VLLM_ENFORCE_STRICT_TOOL_CALLING=false` disables structural tags.
  - For strict schemas, set `additionalProperties` to false on every object.
- **SGLang**:
  - Implements forced `tool_choice` as EBNF on XGrammar. [primary](https://docs.sglang.io/docs/advanced_features/tool_parser.md)
  - Its structured outputs for reasoning models constrain only the answer, not the reasoning section. [primary](https://docs.sglang.io/docs/advanced_features/structured_outputs_for_reasoning_models.md)
  - The Qwen4 parser applies `"strict": true` even under `auto` and fails closed on malformed calls. [primary](https://docs.sglang.io/cookbook/autoregressive/Qwen/Qwen4-35B-A3B.md)
- **Schema visibility in structured outputs**:
  - Gemma: "the model does not see schema descriptions". [primary](https://recipes.vllm.ai/Google/gemma-4-31B-it.md)
  - Muse states `response_format` in the prompt because "the model never sees it". [card](https://huggingface.co/meta-models/Muse-Glimmer-30B/raw/main/chat_template.jinja)
- **Forced-call failures in this class:**
  - Devstral with Tekken v11+ can keep answering in text until `max_tokens`. [primary](https://raw.githubusercontent.com/vllm-project/vllm/main/docs/features/tool_calling.md)
  - Inkling ignores `required` on llama.cpp. [secondary](https://github.com/ggml-org/llama.cpp/issues/33667)
  - The Qwen4 fine-tune hit `max_tokens` 7 of 8 times before the llama.cpp fix. [secondary](https://github.com/ggml-org/llama.cpp/pull/33877)
  - Gemma's lazy grammar refuses JSON-quoted values and loops. [secondary](https://github.com/ggml-org/llama.cpp/issues/32561)

### Inferences
- **Envelope on the server, arguments in the harness.**
  - On vLLM, set `--tool-strict-level function`. GLM's parser already defaults to it.
  - On SGLang, rely on the parser's structural tag.
  - Validate arguments in Eisler with a real JSON Schema validator. Then a wrong value comes back to the model as a correctable error, not as a call that is valid but wrong.
- **Use `strict: true` sparingly.** Reserve it for small, flat argument objects where a wrong type would be destructive, such as layer names, net names and coordinates. Free-text rationale fields stay unconstrained strings.
- **Do not force calls where "no tool" is a valid answer.** That includes critic verdicts and "is this design done?". Let the model answer in text, then parse the text. The abstention study shows that forcing removes correct declines at small sizes. Whether the effect persists at 27–35B is unknown.
- **Avoid `required` and named calls by default.** Use them only for steps that must produce a call, such as a final `submit_review`, and only on runtime/model pairs not listed as broken.

### Gaps
- I found no 2026 study of grammar-constrained tool calls on 20–40B models. All quantified evidence is at 4B or below.
- I did not fetch the IJCAI 2026 paper on this topic.
- No measured decode overhead of structural tags exists for these specific models and runtimes.

## How do tool count and tool descriptions affect tool selection, and which mitigations work? (2026 evidence)

### Takeaway
Showing many tools costs tokens everywhere. It costs accuracy on harder selections and for less capable models.

The best-supported mitigations:
- retrieve a short, adaptive shortlist (about 7 tools on average matched 50 on BFCL)
- decompose the work into subtasks, each with its own tool retrieval (0.67 vs 0.28 on a τ-bench domain at 120 tools)
- rewrite tool descriptions for agents once catalogs grow past ~150

Small-model evidence specific to this class is thin.

### Cited Findings
- **"How Many Tools Should an LLM Agent See?"** (2026-05-23, v2 06-07) [primary](https://arxiv.org/abs/2605.24660):
  - On BFCL (370 tools), a learned shortlist policy "nearly matches the coverage of showing 50 tools (90.3% vs 90.8%) while presenting only 7 on average".
  - On ToolBench, a fixed shortlist of 5 "finds nothing on hard queries"; the adaptive agent finds 16.7%.
  - With Claude Sonnet 4.6, adaptive lists gave "93.1% versus 87.1% when always shown 5 tools, widening to 76.8% vs 60.9% on medium-difficulty queries".
- **"The 99% Success Paradox"** (2026-05-14): selectivity collapses when the expected coverage ratio exceeds 3–5. This "applies to LLM agent tool selection, where small catalog sizes cause selectivity to vanish even with perfect selectors". [primary](https://arxiv.org/abs/2605.18857)
- **"Route, Don't Overload"** (NeurIPS 2026 poster; τ-bench with four open-weight models; distractors up to 400 tools) [primary](https://neurips.cc/virtual/2026/169814):
  - For a capable model, giving one agent every tool left success "within noise" but raised raw token cost about 4×. Per-turn retrieval or prompt caching removes most of that cost.
  - At 120 tools, subagents with per-subtask retrieval beat a single dynamic agent on both domains, e.g. airline 0.67 vs 0.28.
  - A control that runs the same plan in one context was as accurate. The gain comes from decomposition with per-subtask retrieval.
  - The cost effect appears on all four models.
- **Trace-Free+ tool-description rewriting** (2026-02-23, v2 04-29): as catalogs scale to 150+ candidates, it reduces "accuracy degradation by 29.23%" and improves "average query-level success by 60.89%" on StableToolBench. [primary](https://arxiv.org/abs/2602.20426)
- **Tool-DC "Try-Check-Retry"** (2026-03-12):
  - A training-free variant gives "up to +25.10% average gains" on BFCL and ACEBench.
  - A trained variant lets Qwen2.5-7B match or beat o3 and Claude-Haiku-4.5 on long-context tool calling with "massive and noisy candidate tools".

  [primary](https://arxiv.org/abs/2603.11495)
- **MCP Gateway** (2026-07-17, v2 11-02): mounting a large tool set "increases token usage and inference latency and can reduce task success rate". Its hybrid retrieval sustains ~98% Top-15 recall at 3,000+ tools. [primary](https://arxiv.org/abs/2607.15593)
- **Cognitive Load framework** (2026-01-28) reports "distinct performance cliffs as cognitive load increases" in tool-use tasks. [primary](https://arxiv.org/abs/2601.20412)
- **Model-side evidence**:
  - KAT's RL had to penalise more than 70 parallel calls per turn, as well as empty tool-call blocks. [card](https://huggingface.co/Kwaipilot/KAT-Coder-V2.5-Dev/raw/main/README.md)
  - Inkling is "less reliable than larger models at following detailed instructions and project conventions". [card](https://huggingface.co/thinkingmachines/Inkling-2-Mini/raw/main/README.md)
  - llama.cpp leaves parallel tool calls off by default. [primary](https://raw.githubusercontent.com/ggml-org/llama.cpp/master/docs/function-calling.md)

### Inferences
- **Tool sets per phase.** Eisler's KiCad tool surface should be split by phase: schematic, placement, routing, checks, library. Each generator or critic run sees only its phase's tools, retrieved or listed per subtask. That matches the decomposition result, and it keeps the prompt prefix stable within a phase for caching.
- **Target 5–15 tools per call.** Use an "expand" or "search tools" escape hatch rather than mounting everything. The BFCL result suggests about 7 on average loses almost nothing when the list adapts per query.
- **Write descriptions for the agent.** State units, coordinate frames, layer naming, idempotency, and when not to use the tool. Rewriting mattered most for large catalogs, and small models follow conventions less reliably.
- **Cap parallel calls per turn.** Expose `parallel_tool_calls` only where Eisler can execute and verify concurrently.

### Gaps
- I found no 2026 tool-count curve measured specifically on 20–40B open models. The NeurIPS abstract does not name its four models.
- The 92.4% → 78.2% degradation figure associated with MCP tool overload appeared only in a search snippet. Not verified.
- A community benchmark claiming degradation starts at 25–50 tools (dev.to, "we gave llms 150 tools") was seen only as a search result. Not fetched.

## Which compaction and observation-masking approaches work for small models in long agent runs? (2026 evidence)

### Takeaway
Tool observations dominate agent context, and compressing old observations while keeping recent ones verbatim works:
- CoACT cut tokens 33% at near-uncompressed effectiveness.
- With 4B agents, keeping the last 8 observations as text came close to uncompressed resolve rates.
- Under a 32K limit, compressed history nearly doubled the resolve rate over full text (21.1% vs 11.1%).

Vendors evaluate small models "with compaction" on long tasks, and Inkling's card warns of degradation in long conversations. Simple masking evidence (JetBrains' "Complexity Trap") predates 2026 and is excluded.

For Eisler, mask or compress old tool outputs first, keep the agent's own turns, decisions and the last several observations verbatim, and count retained reasoning in the trigger.

### Cited Findings
- **CoACT** (2026-07-03): action-preserving observation compression "reduces average total token consumption by 33.0% while maintaining task-solving effectiveness close to the uncompressed agent", on SWE-bench Verified with three agentic models. [primary](https://arxiv.org/abs/2607.02911)
- **LOHA/ACD** (2026-09-25) [primary](https://arxiv.org/abs/2609.31430):
  - Older observations are compressed into soft tokens, while the agent's turns and the last K observations stay as text.
  - K=3 cuts context per call by 43% (Qwen3-4B) and 57% (SWE-Master-4B-RL), with resolve rates of 12.1% and 21.8% vs 14.5% and 27.5% uncompressed.
  - At K=8: 14.4% and 23.0%. "larger windows generally favoring task performance over compression".
  - "Under a 32K-token limit, Qwen3 with K=3 resolves 21.1% of a 199-instance subset versus 11.1% for the same adapted agent using full text", with 1.9× throughput.
- **Vendor practice**:
  - Inkling was evaluated "with compaction" on BrowseComp and DeepSearchQA. Its card warns of "degraded performance in long multi-turn conversations". [card](https://huggingface.co/thinkingmachines/Inkling-2-Mini/raw/main/README.md)
  - In KAT's evaluation, Gemma4-26B-A4B overflowed the 256k context. [card](https://huggingface.co/Kwaipilot/KAT-Coder-V2.5-Dev/raw/main/README.md)
- **pi compaction** [primary](https://docs.pi.dev/latest/compaction):
  - Compaction triggers when `contextTokens > contextWindow - reserveTokens`. The default `reserveTokens` is 16384.
  - It keeps `keepRecentTokens` (default 20000) unsummarised.
  - It makes one compact-and-retry attempt on a context-overflow error or an early `stopReason: "length"`.
  - `compaction.modelOverrides` sets per-model budgets, keyed by exact `provider/modelId`.
- **Other harnesses**:
  - Hermes Agent offers `/compress`. [primary](https://raw.githubusercontent.com/NousResearch/hermes-agent/main/README.md)
  - pool has a `PreCompact` hook. [primary](https://raw.githubusercontent.com/poolsideai/pool/main/README.md)
- **Cost of retained reasoning**: llama.cpp #32688 measured about 16k vs 10.5k tokens with reasoning preserved vs truncated, for the same results. [secondary](https://github.com/ggml-org/llama.cpp/issues/32688)
- **Prefix-cache side effects on hybrid models**:
  - Without context checkpoints, hybrid models re-process the whole prompt. [primary](https://docs.pi.dev/latest/llama-cpp)
  - Ollama re-processed 39–50K-token prompts for 2.5–4 minutes each with parallel slots. [secondary](https://github.com/ollama/ollama/issues/20227)

### Inferences
- **Layer the compaction.**
  1. Mask old tool observations first: KiCad file dumps, DRC/ERC reports and netlists. Replace each with a one-line stub that says how to re-fetch it.
  2. Keep the last 5–8 observations verbatim (ACD's K sweep).
  3. Keep the agent's own decisions and the critic findings verbatim.
  4. Run an LLM summary only when masking is not enough (pi's iterative summary).

  Eisler's observations are re-fetchable from files, so masking loses little.
- **Trigger thresholds per model.**
  - Hybrid and SWA models (Qwen4, Nemotron, Muse, KAT) can afford long windows.
  - Devstral and Qwen3.8 on 24–32 GB need early triggers.
  - Inkling, whose card warns of long-conversation degradation, needs early triggers whatever its 1M window.
  - Set `reserveTokens` above the model's per-call `maxTokens` plus reasoning.
- **Compaction resets the prefix cache.** Schedule it at phase boundaries, not mid-subtask. On hybrid models, enable checkpoints so the post-compaction prompt does not trigger multi-minute re-prefills.
- **Critic contexts.** Give critics a fresh, compact context (the design state plus the claim to check) rather than the generator's full history. That also avoids the self-agreement problem in the verification section.

### Gaps
- I found no 2026 head-to-head of masking vs summarisation at 20–40B. The JetBrains study (arXiv 2508.21433, v3 2025-10-27) is pre-2026 and excluded.
- The LOHA/ACD results need training; no training-free 2026 study at this size was found.
- I did not fetch any 2026 data on summary quality from small models acting as their own summariser.

## Does a small-executor-plus-frontier-advisor (escalation) pattern pay off? (2026 evidence)

### Takeaway
The only 2026 measurement I found is Anthropic's, with Claude models on both sides. A cheaper executor escalates to a stronger advisor that writes a short plan and never calls tools. It raised scores at lower cost, for example Haiku 4.5 with an Opus advisor scoring 41.2% vs 19.7% solo on BrowseComp.

No 2026 data shows an open 27–35B executor with a frontier advisor. The pattern should transfer as harness logic (escalate on stuck or high-stakes decisions, advice ≤700 tokens, capped uses), but its gain on Eisler is unmeasured.

### Cited Findings
- **Anthropic, "The advisor strategy"** (April 9, 2026) [primary](https://claude.com/blog/the-advisor-strategy):
  - "Sonnet or Haiku runs the task end-to-end as the executor" and escalates when it hits a decision it cannot reasonably solve. The advisor "never calls tools or produces user-facing output" and returns a "short plan (typically 400-700 text tokens)".
  - SWE-bench Multilingual: Sonnet 4.6 with an Opus 4.6 advisor scored 2.7 points above Sonnet alone, "reducing cost per agentic task by 11.9%". Conditions: the advisor run had thinking off and used a coding system prompt; the baseline used adaptive thinking; five trials of 300 problems.
  - BrowseComp: Haiku with an Opus advisor scored 41.2% vs 19.7% solo, trailing Sonnet solo "by 29% in score but" costing "85% less per task".
  - API: beta header `anthropic-beta: advisor-tool-2026-03-01`; tool type `advisor_20260301`; `max_uses` caps advisor calls; advisor tokens are billed at the advisor's rates.
- **"How to Train Your Advisor"** (arXiv 2510.02453; first posted 2025-10-02, v3 2026-05-15) studies the reverse direction: a small trained open-weight advisor steering frontier models. It reports GPT-5.2 +27.4% on RuleArena (Taxes) and Gemini 3 Pro taking 24.6% fewer SWE agent steps. [primary](https://arxiv.org/abs/2510.02453)
- **"Route, Don't Overload"** concludes that "the payoff of subagents depends on the model". [primary](https://neurips.cc/virtual/2026/169814)
- **Leni production study** (2026-07-19): most of the gain came from "scaffolding, routing, and specialist models". [primary](https://arxiv.org/abs/2607.17044)

### Inferences
- **Optional escalation tool for Eisler.** Add a `consult_advisor` tool backed by a frontier API, with `max_uses` per task, a 700-token answer cap and no tools for the advisor. It would be invoked:
  - by the executor's choice
  - automatically on loop or stall signals (repeated identical calls, N failed checks)
  - before irreversible steps
- **Where it pays.** For PCB work, the advisor is most valuable at architecture and placement decisions and when routing is stuck, not for routine file edits.
- **Measure it.** Measure per-task success and cost with and without the advisor on Eisler's own runs. The Claude-only numbers do not transfer automatically.

### Gaps
- I found no 2026 evaluation of an open-weight 20–40B executor with a frontier advisor.
- No evidence was found on how often small open executors escalate appropriately when given the choice.

## Do self-verification and critic loops work with small models? (2026 evidence)

### Takeaway
The 2026 evidence:
- A small model checking its own answers is neutral to harmful.
- Gains come from external, grounded checks (tools, retrieval, trained specialist verifiers), from scaffolding and routing, and from knowing when to stop repairing.
- Noisy verify-repair loops can damage correct work.

For Eisler, critics should rest on deterministic checks (`kicad-cli` DRC/ERC, parsers, rule scripts) with the LLM critic interpreting results. The critic should not be the generator re-reading its own output. Repair rounds need a stop rule.

### Cited Findings
- **SIEVE** (ICML 2026; Qwen3.5 and Gemma 4, 2B–31B) [primary](https://icml.cc/virtual/2026/77914):
  - Naive self-checking is non-positive on GSM8K; Qwen3.5-4B loses 15.5 points.
  - An external verifier falsely rejects 0–14.4% of answers and falsely accepts up to 89.5% of wrong Gemma answers.
- **"When Small Models Are Right for Wrong Reasons"** (2026-01-01; 7–9B) [primary](https://arxiv.org/abs/2601.00513):
  - "50-69% of correct answers from these models contain fundamentally flawed reasoning".
  - "self-critique often harm[s] performance (d=-0.14 to -0.33)", while RAG "significantly improves reasoning integrity (Cohen's d=0.23–0.93)".
  - A distilled verifier reaches 0.86 F1 at 100× speed.
- **Leni production study** (2026-07-19) [primary](https://arxiv.org/abs/2607.17044):
  - The isolated contribution of the verification step is small (+1.5 points) "but concentrated at the top of the score distribution".
  - Catch rate is about 0.20 and fix rate 0.75, with no false-alarm regressions.
  - "replacing the small trained verifier with the generating frontier model eliminates most rescues".
- **VRR-Stop** (2026-07-20) [primary](https://arxiv.org/abs/2607.17641):
  - "When both the verifier and the repairer are noisy, repair can damage already-correct plans, and reported acceptance keeps rising while true validity falls".
  - The stop rule improves final validity by 60.6 points over fixed five-round repair, at 0.72 repair rounds on average.
  - Stopping reliability depends on verifier discrimination.
- **Tool-DC** (2026-03-12): a structured "Try-Check-Retry" over tool candidates gives up to +25.10% on BFCL/ACEBench. This is checking against tool structure, not open-ended self-critique. [primary](https://arxiv.org/abs/2603.11495)
- **Inkling card**: the model "repeatedly re-checked its own work without making progress, particularly when debugging code" and "may not report the outcome of its work accurately". [card](https://huggingface.co/thinkingmachines/Inkling-2-Mini/raw/main/README.md)

### Inferences
- **Ground every critic verdict in a machine check.** Use a `kicad-cli` DRC/ERC report, a netlist diff or a footprint rule result. The LLM critic explains and prioritises those results and proposes fixes. Pure LLM opinions are advisory only and never block alone.
- **Make the critic differ from the generator.** Use a fresh context; if possible, a different model or a frontier advisor. The Leni result says the observer matters.
- **Gate repairs.**
  - Repair only when a check fails.
  - Re-run the check after every repair.
  - Stop when the check passes, when it stops improving for two rounds, or after a small cap.
  - Never re-open passing items on an LLM critic's say-so alone.
- **Never trust a "done" claim without evidence.** Treat the model's own claims of success as unverified until the harness's checks confirm them (Inkling card).

### Gaps
- I found no 2026 study of LLM critics for hardware or EDA design at this size.
- SIEVE's per-model numbers were read from the conference abstract page only.
- No evidence was found on mixed-model critic pairs (e.g. a Qwen3.8 generator with a Gemma critic).

## What do speculative-decoding drafters (MTP, DFlash, DSpark) buy for local agent latency? (2026 evidence)

### Takeaway
For one local user, drafters are the largest cheap speed-up available.

Vendor and runtime numbers on single consumer GPUs:

| Model | Drafter | Result |
|---|---|---|
| Muse | DFlash | 3.1× on an RTX 5090 (74.9 → 233.4 tok/s) |
| Qwen3.8 | DFlash2 | best on a 5090 (4.92 ms per output token, accept length 4.29) |
| Qwen4 | MTP | 248.74 tok/s on a 5090 |

Inkling's DSpark gains only 1.11–1.24× on B200.

Drafters cost memory: a second card for the Muse drafter in vLLM, +1–2 GB for Qwen3.8 MTP, and a 32K context cap for Inkling DSpark on a 5090.

Agent-specific research adds that tool-call tokens can be drafted from the schema (ToolSpec up to 4.2×, OoO-Spec mean 3.89×), and that tool execution can overlap generation (SPORK −18% P95, PASTE −43.5% completion time). Speed-ups shrink at large batch sizes, which a single-user harness avoids.

### Cited Findings
- **DFlash** (2026-02-05, v2 05-28): block-diffusion drafting "achieves over 6x lossless acceleration … delivering up to 2.5x higher speedup than … EAGLE-3". [primary](https://arxiv.org/abs/2602.06036)
- **Model and runtime numbers**:
  - Muse: K-Quant-17GB plus the DFlash drafter on an RTX 5090, 74.9 → 233.4 tok/s (3.1×). [card](https://huggingface.co/meta-models/Muse-Glimmer-30B/raw/main/README.md)
  - Muse on vLLM: the drafter needs a second card; on 2×5090 about 240 tok/s; DFlash runs use `--max-num-seqs 32`. [primary](https://recipes.vllm.ai/meta-models/Muse-Glimmer-30B.md)
  - Qwen3.8 on SGLang (5090) [primary](https://docs.sglang.io/cookbook/autoregressive/Qwen/Qwen3.8-27B.md):
    - DFlash2 (`--speculative-num-draft-tokens 8`) is best: 4.92 ms per output token, accept length 4.29.
    - Static-memory settings: DFlash2 0.91 with chunked prefill 1024; DSpark 0.88; EAGLE 0.93; none 0.90.
  - Qwen3.8 on vLLM [primary](https://recipes.vllm.ai/Qwen/Qwen3.8-27B.md):
    - DFlash2: `{"method":"dflash","model":"incoai/Qwen3.8-27B-DFlash2","num_speculative_tokens":7}`
    - DSpark: `RedHatAI/Qwen3.8-27B-speculator.dspark`, 8 tokens
    - MTP: 3 tokens, with acceptance 0.754–0.897 depending on checkpoint
    - Read acceptance from the metrics
  - pi's llama.cpp recipe uses `--spec-type draft-dflash --spec-draft-n-max 7 --spec-draft-backend-sampling`. [primary](https://docs.pi.dev/latest/nvidia-rtx-llama-cpp)
  - Qwen4 on SGLang [primary](https://docs.sglang.io/cookbook/autoregressive/Qwen/Qwen4-35B-A3B.md):
    - 5090 with MTP: 248.74 tok/s, accept length 3.30.
    - DFlash2 (`RadixArk/Qwen4-35B-A3B-Dflash2`, block size 8): 320.3 tok/s on an RTX PRO 6000.
  - Qwen4 on vLLM: MTP with 3 tokens and `index_share_for_mtp_iteration`. [primary](https://recipes.vllm.ai/Qwen/Qwen4-35B-A3B.md)
  - Inkling:
    - vLLM: DSpark with 7 tokens and probabilistic draft sampling. [primary](https://recipes.vllm.ai/thinkingmachines/Inkling-2-Mini.md)
    - Unsloth: DSpark speed-up of only 1.11–1.24× on a B200. [primary](https://unsloth.ai/docs/models/inkling-2-mini.md)
    - SGLang: DSpark caps a 5090 at 32,768 context and refuses a non-default loop-pass count. [primary](https://docs.sglang.io/cookbook/autoregressive/ThinkingMachines/Inkling-2-Mini.md)
  - Gemma 4 MTP drafter `google/gemma-4-31B-it-assistant`:
    - vLLM: 4–8 tokens, nightly only. [primary](https://recipes.vllm.ai/Google/gemma-4-31B-it.md)
    - SGLang: NEXTN with 5 steps / 6 draft tokens; the 26B needs TP2 for MTP. [primary](https://docs.sglang.io/cookbook/autoregressive/Google/Gemma4.md)
    - Unsloth: 1.4–2.2×. [primary](https://unsloth.ai/docs/models/gemma-4.md)
  - GLM-4.7: MTP with 1 token gives about 90% acceptance; the figure is from the large model's recipe. [primary](https://recipes.vllm.ai/zai-org/GLM-4.7.md) The Flash card uses MTP with 1 token. [card](https://huggingface.co/zai-org/GLM-4.7-Flash/raw/main/README.md)
  - Nemotron on DGX Spark: DSpark with 7 tokens, 93.3 tok/s decode. [primary](https://recipes.vllm.ai/nvidia/NVIDIA-Nemotron-3.5-Lightning-30B-A3B-BF16.md)
  - Laguna: DFlash speculator with 7 tokens, about 70% acceptance. [card](https://huggingface.co/poolside/Laguna-XS.2/raw/main/README.md)
  - Qwen3.8 on llama.cpp: MTP needs 1–2 GB extra. [primary](https://unsloth.ai/docs/models/qwen3.8.md) llama.cpp 1.0.0 had a draft-mtp slowdown, fixed in 1.1. [secondary](https://github.com/ggml-org/llama.cpp/issues/33883)
  - llama.cpp's `--spec-type` accepts `draft-mtp`, `draft-dflash`, `draft-dspark`, `draft-dflash2`, `draft-eagle3` and n-gram modes. [primary](https://raw.githubusercontent.com/ggml-org/llama.cpp/master/tools/server/README.md)
- **Agent-specific methods**:
  - ToolSpec (2026-04-15): schema-aware drafting plus retrieval of earlier calls, "up to a 4.2x speedup". [primary](https://arxiv.org/abs/2604.13519)
  - OoO-Spec (2026-08-01): a Qwen3-0.6B sidecar predicts the function and its arguments. "2.46x-5.34x over autoregressive decoding with an unweighted mean of 3.89x, versus 2.95x for ToolSpec". [primary](https://arxiv.org/abs/2608.00814)
  - AgentSpec (2026-08-25): state-of-the-art speculative decoding "exhibit[s] substantial speed degradation under large batch sizes" in agent workloads. [primary](https://arxiv.org/abs/2608.24004)
  - SPORK (2026-07-03) [primary](https://arxiv.org/abs/2607.03333):
    - Tool waits are "16-37% of wall time".
    - A forked probe predicts Qwen3-32B's next tool name with 74.6–99.6% accuracy.
    - Dispatching the call early cuts GAIA P95 by 18% (131.9 → 108.1 s).
    - Holds "from 4B to 32B" with accuracy within 1 point.
  - PASTE (2026-03-19, v3 06-16): speculative tool execution "reduces average task completion time by 43.5%". [primary](https://arxiv.org/abs/2603.18897)

### Inferences
- **Turn on the drafter each recipe documents** (MTP or DFlash2) for Eisler's generator. Check the acceptance metrics on Eisler's own traffic: KiCad S-expression output and JSON tool arguments may accept differently from chat.
- **Weigh the drafter's memory against context.** On 32 GB, a drafter can cost more context than it is worth (Muse in vLLM, Inkling DSpark).
- **Overlap tool execution with generation.** Kicking off `kicad-cli` checks as soon as a call's name and arguments are known (SPORK/PASTE style) is harness-side, needs no model changes, and suits Eisler's long-running checks.
- **Keep concurrency low.** Speculation degrades at large batch sizes, so the generator/critic pair should run with low concurrency.

### Gaps
- I did not fetch the DFlash2 blog (inco.ai) or SGLang's adaptive speculative decoding page.
- I found no published acceptance rates for these drafters on tool-call-heavy agent traces.
- No runtime documents whether drafters stay lossless under the structural-tag tool constraints described above.
