# Verification: qwen_code_and_qwen_models.md

Checked 2026-12-06. I checked every verdict below against a primary source that I fetched or read during this check.
I did not edit the notes file.

## Method

- **Notes file.** `../qwen_code_and_qwen_models.md` (455 lines).
- **Qwen Code.** I used the researcher's shallow clone at `.tmp/qc/qwen-code`, relative to the worktree root, and ran only
  read-only commands on it.
  - HEAD is `ca374af951e450afe833d8184d50c7aeef759e93` (2026-12-06 18:05:55 +0000), and `package.json` gives version
    0.29.5.
  - Line numbers below refer to that commit. The notes link to `main`.
- **Hugging Face.**
  - `api/models/Qwen/<model>` for creation dates and parameter counts.
  - `raw/main/README.md` for the 10 model cards.
  - The raw chat templates for Qwen3.5-27B, Qwen3.6-27B, Qwen3.6-35B-A3B and Qwen3.8-27B.
  - Qwen4-35B-A3B's `tokenizer-compat/chat_template.jinja`, `encoding_qwen4.py`, `qwen4_detector.py`,
    `README-tokenizer.md` and the benchmark chart `score.png`, which I read as an image.
  - Searches by `author=Qwen` to check which models exist.
  - The researcher's saved templates in `.tmp/qt/` are identical to the live files.
- **Web pages, GitHub and Hacker News.**
  - Community pages and papers were fetched with curl and read as extracted text.
  - GitHub issues came from the GitHub API, and the Hacker News thread from the Algolia API.
  - Constellation Research and the Unity forum block curl, so I read them with WebFetch. That tool returns an extracted
    summary, not the raw page, so exact wording from those two pages carries a little less weight.
- **SWE-bench leaderboard.** I used the live file
  `raw.githubusercontent.com/SWE-bench/swe-bench.github.io/master/data/leaderboards.json`.
- **Search summaries.** I used search-tool summaries only to find pages. One of them mislabelled a column of the Nebius
  table. Every figure below comes from the page itself.

## Coordinator dates

None of the coordinator's dates conflict with the HF API:

| Model | HF `createdAt` |
|---|---|
| Qwen3.5-27B and Qwen3.5-35B-A3B | 2026-02-24 |
| Qwen3.6-35B-A3B | 2026-04-15 |
| Qwen3.6-27B | 2026-04-21 |
| Qwen3.8-27B | 2026-08-05 |
| Qwen4-35B-A3B | 2026-12-03 |

- **Qwen4-35B-A3B size.** The safetensors total is 56,823,261,843 parameters, which matches 56.8B. The card says "35B
  with 3B activated, plus 20B n-gram embedding and 2B MTP".
- **Qwen3.8-27B release date.** The repo was created on 2026-08-05, but the public release was later. eWeek, writing on
  Monday 2026-08-17, says the weights were released "on Friday", which is 2026-08-14.

## Q0. Model lineup and benchmarks

| id | claim (short) | cited source | verdict | evidence quote or correction |
|---|---|---|---|---|
| 1 | Qwen3.5-27B and Qwen3.5-35B-A3B created 2026-02-24 | HF API | CONFIRMED | Both have `createdAt` 2026-02-24 (09:39Z and 09:41Z). |
| 2 | Qwen3.6-35B-A3B created 2026-04-15; Qwen3.6-27B 2026-04-21 | HF API | CONFIRMED | `createdAt` 2026-04-15 and 2026-04-21. |
| 3 | Qwen3.8-27B created 2026-08-05 ("Aug 2026") | HF API; eWeek | CONFIRMED | `createdAt` 2026-08-05T08:22:59Z. Public release was about 2026-08-14 (see Coordinator dates). |
| 4 | Qwen4-35B-A3B created 2026-12-03, last modified 2026-12-04 | HF API | CONFIRMED | `createdAt` 2026-12-03T02:45:46Z, `lastModified` 2026-12-04T04:11:15Z. |
| 5 | No open-weight Qwen3.7 and no dense ~32B model from Qwen3.5 on; Qwen3.7 appears only as API models in Qwen Code docs | HF; remove-loop-detection doc | CONFIRMED | HF search for "Qwen3.7" by `author=Qwen` returns 0 models. Qwen3.5 sizes are 0.8B, 2B, 4B, 9B, 27B, 35B-A3B, 122B-A10B and 397B-A17B; Qwen3.6 sizes are 27B and 35B-A3B. qwen3.7-plus and qwen3.7-max appear at doc lines 59–63. |
| 6 | Qwen4-Max is API-only, announced 2026-11-16, with "2.4 trillion total parameters" | Constellation Research | PARTLY | The page (via WebFetch) says "Published November 16, 2026" and "with 2.4 trillion total parameters". It does not say API-only. Risk of mixing up models: eWeek calls the open-weight Qwen3.8-2.4T-A95B "Max-class … 2.4 trillion total parameters". |
| 7 | Qwen3.5 and later are hybrid Gated DeltaNet, multimodal, think by default and use XML tool calls | HF cards; templates | CONFIRMED | Cards: "Causal Language Model with Vision Encoder"; "Qwen3.5 models operate in thinking mode by default". The templates render `<function=…><parameter=…>`. |
| 8 | The dense 27B is the strongest agentic choice in every generation | HF cards | PARTLY | This holds for Qwen3.6. On the Qwen3.5 card, TAU2-Bench has the 35B-A3B at 81.2 and the 27B at 79.0. Qwen3.8 has no 35B-A3B and Qwen4 has no 27B, so those generations offer no comparison. |
| 9 | "Qwen3.8-27B is the strongest open model in the class" | none cited | CORRECTED | The Qwen4-35B-A3B card's chart compares it with Qwen3.8-27B. Qwen4 wins 10 of 12 benchmarks, e.g. DeepSWE v1.1 61.8 vs 42.2, Terminal Bench 4.1 21.2 vs 5.6, APEX Agents 59.0 vs 47.5. It ties on Chartography (27.8) and loses on GPQA (86.9 vs 89.2). |
| 10 | Qwen3.5-27B architecture: 64 layers, hidden 5120, the layout, 24 Q / 4 KV heads, 262,144 native, 1,010,000 with YaRN factor 4.0, MTP | HF card | CONFIRMED | All values are in the Model Overview. The YaRN `factor` of 4.0 is at card lines 1285 and 1294. |
| 11 | Qwen3.6-27B has the same architecture as Qwen3.5-27B | HF card | CONFIRMED | The Model Overview is identical. |
| 12 | Qwen3.6-27B was the "first open-weight Qwen3.6 variant" in the dense line | HF card | PARTLY | The card says "we're pleased to share the first open-weight variant of Qwen3.6". The 35B-A3B card, created 6 days earlier, has the same sentence, so it is boilerplate. "In the dense line" was added by the notes. |
| 13 | Card says a newer version, Qwen/Qwen3.8-27B, is available | HF card | CONFIRMED | Front matter: `new_version: Qwen/Qwen3.8-27B`. |
| 14 | Qwen3.6-35B-A3B: 35B total / 3B active, 40 layers, 256 experts (8 routed + 1 shared), 262,144 native, 1,010,000 extended | HF card | CONFIRMED | The Model Overview lists every value, including "8 Routed + 1 Shared". |
| 15 | Qwen3.8-27B: listed as 28B params, BF16, 64-layer hybrid, 1M with YaRN, Apache-2.0 | HF; eWeek | CONFIRMED | HF page: "Model size 28B params", "Tensor type BF16". Card: "extensible up to 1,000,000 tokens"; licence apache-2.0. eWeek headline: "Under Apache 2.0". |
| 16 | Qwen4-35B-A3B: "plus 20B n-gram embedding and 2B MTP", layout, sparse budget, 256 experts, 1,048,576 native, Apache-2.0 | HF card | CONFIRMED | Card lines 42–67: "35B with 3B activated, plus 20B n-gram embedding and 2B MTP"; "Budget: 512 blocks or 2048 tokens"; "1,048,576 natively"; licence apache-2.0. |
| 17 | Qwen4 uses a Python/tiktoken "Qwen4 Chat Encoding"; its Jinja template is "for backward compatibility only" | README-tokenizer.md | CONFIRMED | Line 3: "reference implementation of the Qwen4 Chat Encoding protocol… depends on `tiktoken`". Line 5: "for backward compatibility only". |
| 18 | Qwen3-32B: 32,768 native or 131,072 with YaRN; `/think` and `/no_think` switches | HF card | CONFIRMED | Line 32: "32,768 natively and 131,072 tokens with YaRN". Line 150 documents `/think` and `/no_think`. |
| 19 | Qwen3-30B-A3B-Instruct-2507: non-thinking, 262,144, 1M via DCA + MInference, `config_1m.json`, about 240 GB | HF card | CONFIRMED | The card states each item, including "approximately **240 GB** of total GPU memory". |
| 20 | Qwen3-Coder-30B-A3B: 30.5B / 3.3B, 48 layers, 128 experts with 8 active, 262,144, 1M via YaRN, non-thinking only, "specially designed function call format" | HF card | CONFIRMED | Lines 18–35: "30.5B in total and 3.3B activated", 48 layers, 128 experts, 8 activated, "262,144 natively", "extendable up to 1M tokens using Yarn", "supports only non-thinking mode". |
| 21 | Qwen3.5 table: SWE-bench Verified 72.4 / 69.2, Terminal Bench 2 41.6 / 40.5, BFCL-V4 68.5 / 67.3, TAU2 79.0 / 81.2 | Qwen3.5-27B card | CONFIRMED | All 8 values match the card. |
| 22 | Qwen3.6 table (18 values) | Qwen3.6-27B card | CONFIRMED | All 18 values match, e.g. Terminal-Bench 2.0 is 41.6 / 51.5 / 59.3 and Claw-Eval Pass^3 is 46.2 / 50.0 / 60.6 for Qwen3.5-27B / Qwen3.6-35B-A3B / Qwen3.6-27B. |
| 23 | Qwen3.5-397B-A17B scores 76.2 and Claude 4.5 Opus 80.9 on SWE-bench Verified | Qwen3.6-27B card | CONFIRMED | Both values are in the card's SWE-bench Verified row. |
| 24 | Qwen3.5-27B's 72.4 vs 75.0 gap is explained by the team having "corrected some problematic tasks" | Qwen3.5 and 3.6 cards | PARTLY | The values are right. The card actually says "We correct some problematic tasks in the public set of SWE-bench Pro". That concerns SWE-bench Pro, so it does not explain a gap on Verified. |
| 25 | Qwen3.8 table: TB 2.1 73.0 / 63.4, SWE-bench Pro 61.7 / 53.5, DeepSWE 1.1 42.2 / 13.3, QwenSWEBench 79.0 / 49.3, IFBench 79.5 / 69.1; card has no SWE-bench Verified, BFCL or TAU2 | Qwen3.8-27B card | CONFIRMED | All 10 values match, and the card has none of those three benchmarks. |
| 26 | Qwen4 scores: DeepSWE 61.8, Terminal-Bench 4.1 21.2, GPQA Diamond 86.9 | Qwen4 card | CONFIRMED | Chart `score.png` shows "DeepSWE v1.1" 61.8, "Terminal Bench 4.1" 21.2 and "GPQA" 86.9. Footnote 1 says the Terminal Bench 4.1 scores "are cited from Artificial Analysis". |
| 27 | The card text lists "Deep SWE (datacurve): 61.8 (community run, Harbor-style harness)" | Qwen4 card | NOT AT SOURCE | The card text never mentions DeepSWE, datacurve, Harbor or a "community run". Footnotes 1–4 cover only Artificial Analysis, the Mercor leaderboard, Work360 and ChartoGraphy. One search found DeepSWE hosted as `datacurve/deep-swe` on the Harbor hub, but no Qwen4 run. |
| 28 | Gap: Qwen4's SWE-bench, BFCL and TAU2 scores are only in the chart image | Qwen4 card | CORRECTED | The chart has none of these benchmarks. Its 12 panels are DeepSWE v1.1, Terminal Bench 4.1, FrontierCode-AA 2.0, NL2Repo, Work360, APEX Agents v1.1, AA-Briefcase, AutomationBench-AA, HealthBench Professional, GPQA, Chartography and VideoIndex. |
| 29 | Qwen3-30B-A3B-2507: BFCL-v3 65.1; TAU2 Retail / Airline / Telecom 57.0 / 38.0 / 12.3; original non-thinking model 58.6 and 31.6 | HF card | CONFIRMED | All values are at card lines 66–71. |
| 30 | Gap: no Qwen4-27B dense release | (search) | CONFIRMED | HF search for "Qwen4" by `author=Qwen` returns only Qwen4-35B-A3B and Qwen4-35B-A3B-FP8. |

## Q1. Qwen Code internals at ca374af

| id | claim (short) | cited source | verdict | evidence quote or correction |
|---|---|---|---|---|
| 31 | Clone is at `ca374af`, dated 2026-12-06, version 0.29.5 | clone | CONFIRMED | `git log -1` gives ca374af951e4…, 2026-12-06 18:05:55 +0000. `package.json` has "version": "0.29.5". |
| 32 | Qwen Code "now mostly mirrors Claude Code"; its prompts, compaction format and tool names copy or align with claude-code's | clone | PARTLY | Code comments cite claude-code for compaction (prompts.ts:903) and several tools (edit.ts:780, write-file.ts:525, priorReadEnforcement.ts:190, fork-subagent.ts:42). Nothing else in prompts.ts or tool-names.ts cites it. Tool names are `read_file` and `run_shell_command`. |
| 33 | Identity line "You are Qwen Code, … developed by Alibaba Group, specializing in software engineering tasks"; "Report outcomes faithfully" | prompts.ts | CONFIRMED | prompts.ts:108 has `` You are Qwen Code, ${role} developed by Alibaba Group, ${focus} `` with focus 'specializing in software engineering tasks'. The second phrase is at line 439. |
| 34 | Few-shot examples are chosen by model-id regex: coder → XML, `-vl` → Hermes JSON, gemma4 → native, anything else → none | prompts.ts | CONFIRMED | prompts.ts:1358–1398 tests `/qwen[^-]*-coder/i`, `/coder-model/i`, `/qwen[^-]*-vl/i` and `/gemma[-_]?4/i`, and otherwise returns `''`. |
| 35 | `QWEN_CODE_TOOL_CALL_STYLE` forces a style; `filterToolCallExamples` drops examples for undeclared tools | prompts.ts | CONFIRMED | Override at prompts.ts:1360–1370 (`general` returns `generalToolCallExamples`, line 991). Filter at lines 399–415. |
| 36 | The XML example makes parallel `read_file` calls, then `edit`, then `ruff check … && pytest`; the VL example uses Hermes JSON | prompts.ts | CONFIRMED | `qwenCoderToolCallExamples` (line 1117) has three `read_file` calls, an `edit`, then `ruff check src/auth.py && pytest`. The VL example is Hermes JSON (line 1249). |
| 37 | A "Plain Language" rule is added only for `qwen4-max` | prompts.ts | CONFIRMED | prompts.ts:556–559 checks `surface?.mainSession && model?.toLowerCase() === 'qwen4-max'`, so it also requires the main session. |
| 38 | Core tool names, plus cron, task, team, worktree and artifact tools | tool-names.ts | CONFIRMED | Every listed name is in tool-names.ts. |
| 39 | Inference: Qwen Code has "50+ tools" | tool-names.ts | PARTLY | tool-names.ts defines 71 names, but many are conditional and `tool_search` defers tools. I did not establish how many a default session exposes. |
| 40 | Edit tool takes `file_path`, `old_string`, `new_string`, `replace_all`; says "NEVER escape…" and "Must uniquely identify the single instance" | edit.ts | CONFIRMED | Both phrases and all parameters are at edit.ts:147–162 and 1139–1150. |
| 41 | `normalizeEditStrings` runs on a mismatch but not during stale-read recovery | edit.ts; editHelper.ts | CONFIRMED | edit.ts:424–437: during stale recovery, "do not apply fuzzy whitespace, curly-quote, or Unicode escape normalization". See also editHelper.ts:444. |
| 42 | Prompt prefers dedicated tools, parallel calls and absolute paths | prompts.ts | CONFIRMED | prompts.ts:490, 497 and 498. |
| 43 | XML fallback handles `<function=…>` and `<invoke name=…>`, decodes entities, strips one newline and skips fenced code; llm-chat.ts calls it when a turn has no structured calls | xml-tool-call-fallback.ts; llm-chat.ts | CONFIRMED | Fallback lines 10–13 (patterns), 45–59 (entities), 80–93 (newline stripping). Called at llm-chat.ts:8048–8055 under `!hasToolCall && hasFinishReason`. |
| 44 | Code comment: "some models (e.g. qwen3.8-max-preview in very long contexts) … See #8003." | llm-chat.ts | CONFIRMED | Verbatim at llm-chat.ts:8044–8047: "occasionally emit tool calls as raw XML in the content field instead of using the structured tool_calls array… See #8003." |
| 45 | The tagged-thinking parser catches `<think>` leaks when the server does not split reasoning; `trailing-thinking-tag-filter.ts` also exists | taggedThinkingParser.ts | CONFIRMED | default.ts:339–341: "Hybrid-thinking models occasionally bypass the reasoning channel and emit their thinking as literal <think>/<thinking> tags inside content". Both files exist. |
| 46 | For local servers: `profile: "qwen-chat-template"`; model ids not starting with `qwen` fall back to 200K; example flags include `qwen3_xml` and `--reasoning-parser qwen3` | model-providers.md | CONFIRMED | model-providers.md:688–715 has the quote, the fallback and the flags. tokenLimits.ts:17 sets the 200K default. |
| 47 | DashScope sends `preserve_thinking`; Qwen 3.5/3.6/3.7 thinking is on/off; Qwen 3.8 has low/medium/xhigh tiers, default xhigh | dashscope.ts; presets doc | CONFIRMED | dashscope.ts:379–385: "models that need `preserve_thinking` for multi-turn reasoning continuity". The tiers are in the 2026-09-08 presets doc, rows 21–22 and line 35. |
| 48 | No built-in sampling defaults; parameters are sent only if set | pipeline.ts | CONFIRMED | pipeline.ts:2002–2110 uses `addParameterIfDefined`. `getDefaultGenerationConfig()` returns `{}` at default.ts:335, dashscope.ts:777 and deepseek.ts:154. |
| 49 | Docs' Ollama Qwen2.5-7B example uses temperature 0.7 and top_p 0.9 | model-providers.md | CONFIRMED | model-providers.md:598–609. |
| 50 | Input limits: qwen3.x and qwen4 → 1M, `qwen3-coder-*` → 256K, other `qwen*` → 256K. Output: qwen3.x 64K, `qwen*` 32K, qwen4-max 256K | tokenLimits.ts | PARTLY | Lines 283, 287, 299, 301 and 367–370 match. But lines 281–282 map `^qwen3-coder-plus` and `^qwen3-coder-flash` to 1M, so the 256K limit applies only to the other coder ids. |
| 51 | Compression is "aligned to claude-code's compaction format": an `<analysis>` scratchpad is stripped, then a 9-section summary follows | prompts.ts | CONFIRMED | prompts.ts:898–957. Line 903: "claude-code's compaction format: primary_request_and_intent,…". |
| 52 | Compaction constants `DEFAULT_PCT = 0.85`, `AUTOCOMPACT_BUFFER = 13_000`, `WARN_BUFFER = 20_000`, `SUMMARY_RESERVE = 20_000` | chatCompressionService.ts | CONFIRMED | Lines 175, 182, 190 and 197. |
| 53 | Recently read files and images are re-attached after compaction | postCompactAttachments.ts | CONFIRMED | `POST_COMPACT_MAX_FILES_TO_RESTORE = 5`; line 64 sets `POST_COMPACT_MAX_IMAGES_TO_RESTORE = 3`. |
| 54 | Microcompaction exists, and large tool output is offloaded to a `<persisted-output>` preview | prompts.ts; offload doc | CONFIRMED | prompts.ts:580 and the 2026-08-10 offload design doc (default 28k). |
| 55 | Loop-detection removal (implemented 2026-11-25) deletes the service, the 3/5 reminders, the 100/1000 adaptive cap and other guards; two stops remain | remove-loop-detection.md | CONFIRMED | Doc lines 5–6, 44–52 and 106–134. |
| 56 | Quote: "31 of 50 sampled failed Flint DeepSWE trials ended on the loop guard … 102 times … 116 more calls" | same doc | CONFIRMED | Verbatim at lines 31–35. |
| 57 | Takeaway: loop detection was removed "after measuring that it killed productive runs" | same doc | PARTLY | Lines 35–38: "v0.26.0 already changed the default to reminders (#15016); this proposal goes further and removes the judgments, for simplicity. No measurement shows that reminders hurt." |
| 58 | Inference: for Qwen models, hard-stopping loops "costs more completed tasks than it saves" | same doc | PARTLY | The doc counts stops only among failed trials (31 of 50) and gives one recovery example. It does not name the model or measure tasks saved against tasks lost. |
| 59 | DashScope returns 400 "Repetitive tool calls detected…": about 20 calls (thinking on) or 40–80 (off) for qwen3.7-plus, 30 for the others | same doc | CONFIRMED | Lines 54–63. The doc adds that the probe used an invalid-argument `read_file`, results varied between runs, and the error did not reproduce through the client. |
| 60 | "No single (tool, args) call repeats more than twice" | 2026-07-17 doc | CONFIRMED | Lines 27–28: "Productive turns are highly diverse: no single `(tool, args)` call repeats more than twice." This rests on 3 turns from one session. |
| 61 | Schema relaxation for llama.cpp grammars, with the quoted reason | grammar-compat doc | CONFIRMED | Doc lines 5, 13–14 and 19. |
| 62 | Subagents: general-purpose, Explore and review-agent; Explore only for more than 3 queries; no duplicating delegated work | builtin-agents.ts; prompts.ts | CONFIRMED | builtin-agents.ts:17, 40, 71–74; prompts.ts:479–480 and 502–503. |
| 63 | Todo guidance quote | prompts.ts | CONFIRMED | prompts.ts:537 and 539. |
| 64 | Memory has two layers; auto-memory stores "one durable fact per `<type>/<name>.md`" | memory/prompt.ts; remember.ts | CONFIRMED | memory/prompt.ts:601: "Save one durable fact per `<type>/<name>.md`…". See also prompt.ts:163 and remember.ts:176. |
| 65 | Vision Bridge either transcribes images or hands the turn to a vision model | 2026-07-21 doc | CONFIRMED | The doc describes both modes for text-only main models. |
| 66 | "The old 'VLM switch' has become a Vision Bridge" | same doc | NOT AT SOURCE | The string "VLM switch" does not appear in docs/, packages/core or packages/cli. The doc says "The existing Vision Bridge" and names no predecessor. |
| 67 | evaluation.md: 7 versions (0.0.14–0.22.0) on Qwen 3.7 Max scored 76.40–77.80%, a 1.40-point spread; temp 1, top_p 0.95, max_iterations=500, 1M context, 3 trials | evaluation.md | CONFIRMED | All values are in docs/evaluation.md. |
| 68 | Inference: local `qwen3.6-27b` and `qwen3.8-27b` get no few-shot examples | prompts.ts | CONFIRMED | Neither id matches a regex at prompts.ts:1358–1398, so the function returns `''`. |

## Q2. Sampling, thinking and templates

| id | claim (short) | cited source | verdict | evidence quote or correction |
|---|---|---|---|---|
| 69 | Takeaway: presence penalty is 0 in thinking mode for Qwen3.6, 3.8 and 4 | HF cards | CORRECTED | The Qwen3.6-35B-A3B card sets `presence_penalty=1.5` for general thinking (lines 663, 1005). 0.0 holds only for Qwen3.6-27B, Qwen3.8-27B and Qwen4. The notes' own line 223 says 1.5. |
| 70 | Takeaway: Qwen's agentic evals "all run at temperature 1.0 and top_p 0.95" | Qwen3.6-27B card | CORRECTED | Same card: "QwenClawBench: A real-user-distribution Claw agent benchmark; temp=0.6, 256K ctx." |
| 71 | Takeaway: from Qwen3.5 on, use temperature 0.6 for "precise coding" | HF cards | PARTLY | Only the Qwen3.5 and 3.6 cards give a precise-coding setting (0.6 / 0.95 / 20). The Qwen3.8 and Qwen4 cards give only thinking and non-thinking settings. |
| 72 | Qwen3-32B: thinking 0.6 / 0.95 / 20 / 0, no greedy decoding; non-thinking 0.7 / 0.8 / 20 / 0; presence 0–2; output 32,768 or 38,912 | HF card | CONFIRMED | Card lines 127, 146 and 325–329, lightly paraphrased. |
| 73 | Qwen3-30B-A3B-2507: 0.7 / 0.8 / 20 / 0; output 16,384 | HF card | CONFIRMED | Card lines 321 and 324. |
| 74 | Qwen3-Coder-30B-A3B: 0.7 / 0.8 / 20, repetition_penalty 1.05; output 65,536 | HF card | CONFIRMED | Line 147: "`temperature=0.7`, `top_p=0.8`, `top_k=20`, `repetition_penalty=1.05`". Line 149: "65,536 tokens". |
| 75 | Qwen3.5-27B settings; Quickstart and Best Practices disagree; output 32,768 or 81,920 | HF card | CONFIRMED | Lines 1011–1014, 1320 (1.0 / 1.0 / 40 / 2.0) and 1323. |
| 76 | Qwen3.6-35B-A3B settings, with presence 1.5 for general thinking | HF card | CONFIRMED | Values match (lines 663, 1005). |
| 77 | Qwen3.6-27B: presence 0.0 for thinking; 0.6 for coding; 0.7 / 0.8 / 20 / 1.5 non-thinking | HF card | CONFIRMED | Card lines 636–638. |
| 78 | Qwen3.8-27B: thinking 1.0 / 0.95 / 20 / 0, presence 0.0, repetition 1.0; non-thinking 0.7 / 0.8 / 20 / 1.5 | HF card | CONFIRMED | Card lines 252–253. |
| 79 | Qwen4-35B-A3B: thinking 1.0 / 0.95 / 20, presence 0.0; non-thinking 0.7 / 0.8 / 20 / 1.5 | HF card | CONFIRMED | Card lines 115–116 and 256–257. |
| 80 | Eval settings: SWE-bench uses an "Internal agent scaffold (bash + file-edit tools)"; TB 2.0 uses "Harbor/Terminus-2"; QwenClawBench "temp=0.6, 256K ctx" | Qwen3.6-27B card | CONFIRMED | All three quotes are at card lines 271–275. |
| 81 | Qwen3.5 thinks by default; disable via `chat_template_kwargs`; it "does not support the Qwen3 soft switches `/think` and `/nothink`" | Qwen3.5-27B card | PARTLY | The behaviour is right but the quote is reworded. Line 1133: "Qwen3.5 does not officially support the soft switch of Qwen3, i.e., `/think` and `/nothink`." |
| 82 | Qwen3.6 `preserve_thinking` quotes ("additionally trained to preserve…", "reduce overall token consumption…", "improve KV cache utilization") | Qwen3.6-27B card | CONFIRMED | Card lines 810–812 and 840. |
| 83 | The Qwen3.6 template keeps old thinking only when `preserve_thinking` is true (default off) | Qwen3.6-27B template | CONFIRMED | Template line 102 matches the quoted condition exactly. The Qwen3.6-35B-A3B template is identical. |
| 84 | The Qwen3.8 template keeps old thinking by default | Qwen3.8-27B template | CONFIRMED | Template line 118: `preserve_thinking is undefined or preserve_thinking is true`. Card line 264 agrees. |
| 85 | Qwen3.8 effort levels xhigh (default), medium and low; template injects "Reasoning effort is set to low…" | template; card | CONFIRMED | Template lines 46–54; card lines 258–259 and 300. |
| 86 | Qwen4: thinking on with `reasoning_effort="high"` and `preserve_thinking` on; levels xhigh / high / low / off; up to 262,144 reasoning and 131,072 answer tokens | Qwen4 card | CONFIRMED | Card lines 122–128 and 263–264; compat template lines 98–119. |
| 87 | Qwen4 card warns "lower effort can increase total latency in multi-turn agentic tasks" | Qwen4 card | PARTLY | Paraphrase. The card says "lower reasoning effort does not always reduce overall task completion time… which may increase total latency and token consumption". |
| 88 | Qwen3 quote: "Only the final output should be kept in conversation history, not the thinking content." | Qwen3-32B card | PARTLY | Reworded from card line 335. The meaning (drop old thinking) matches. |
| 89 | The Qwen3.6, 3.8 and Qwen4 templates teach the XML format and say "…BEFORE the function call, but NOT after." | templates | PARTLY | The sentence is in the Qwen3.6 template (line 53) and the Qwen3.8 template (line 68). The Qwen4 compat template shows the format at line 70 but says only "If you choose to call a function, use exactly this format:"; the sentence is absent. |
| 90 | In Qwen3.6 and 3.8, `<tool_response>` goes inside a user turn and arguments are read with `\|items` | templates | CONFIRMED | Qwen3.6 template lines 121–128: `for args_name, args_value in tool_call.arguments\|items`. Tool results are wrapped in `<tool_response>` inside user turns. |
| 91 | Qwen4 has a dedicated `tool` role and drops legacy `<tool_response>` wrappers; compat reads arguments "only as a dict"; the encoder treats `<think>` in user text as text and raises on bad arguments | Qwen4 encoder; compat template; tokenizer README | CONFIRMED | encoding_qwen4.py:390 and 164 ("raise on un-parseable tool arguments"); compat template line 7; README-tokenizer line 87. "Anti-injection" is the notes' description, not the source's. |
| 92 | Qwen docs recommend Hermes tool calls for Qwen3, flags `--tool-call-parser hermes --reasoning-parser deepseek_r1` (vLLM ≥ 0.8.5), and warn against stopword templates | Qwen docs | CONFIRMED | The page has the Hermes recommendation, both flags, "vllm >= v0.8.5" and the ReAct/stopword warning. |
| 93 | Qwen-Agent recommendations: Qwen3 cards say it "internally handles tool-calling templates and parsers"; Qwen3.6 also names Qwen Code; Qwen4 names Qwen Code and Qoder CLI | HF cards | PARTLY | The Qwen3 quote is reworded. The card says "Qwen-Agent encapsulates tool-calling templates and tool-calling parsers internally". The Qwen3.6 and Qwen4 recommendations are right. |
| 94 | Qwen3-32B: "If average context stays within 32,768 tokens, enabling YaRN is not recommended"; factor 2.0 for 65K | Qwen3-32B card | PARTLY | Factor 2.0 for 65,536 is right. The quote paraphrases card line 315. |
| 95 | Qwen3.5 and 3.6: static YaRN factor 4.0 reaches about 1M but "potentially impact[s] performance on shorter texts"; factor 2.0 for 524K | Qwen3.5-27B card | CONFIRMED | Card lines 1285–1305. |
| 96 | Search-agent benchmarks use "context folding at 256k: once tool responses reach a threshold, earlier ones are pruned" | Qwen3.5-27B card | PARTLY | Right in substance but reworded. Line 427: "a simple context-folding strategy(256k): once the cumulative Tool Response length reaches a preset threshold, earlier Tool Responses are pruned". |
| 97 | Gap: the Qwen4 card gives no parser flags, and there is "no official parser name for Qwen4" | Qwen4 card | CORRECTED | The card has no flags, but the repo ships `qwen4_detector.py`. Its line 141 reads "detector used by ``--tool-call-parser qwen4``" (SGLang). README-tokenizer line 122 points to the file. |
| 98 | Inference: arguments must be dicts; "JSON-string arguments break the official templates" | templates | PARTLY | Qwen4 compat line 7: "only read as a dict; other types cause exceptions". Qwen3.6/3.8 read arguments with `\|items`. But Qwen4's reference encoder accepts JSON strings (`arguments = json.loads(s)`, encoding_qwen4.py ~585). I did not render the 3.6/3.8 templates to test this. |

## Q3. Serving

| id | claim (short) | cited source | verdict | evidence quote or correction |
|---|---|---|---|---|
| 99 | Qwen3.5 vLLM and SGLang recipe: `--reasoning-parser qwen3`, `--tool-call-parser qwen3_coder`, MTP via `qwen3_next_mtp` or NEXTN, `--language-model-only` | Qwen3.5-27B card | CONFIRMED | Every flag is in card lines 924–973. |
| 100 | Qwen3.6 needs `vllm>=0.19.0` or `sglang>=0.5.10` and uses the same flags | Qwen3.6 cards | CONFIRMED | Both cards give these minimum versions. |
| 101 | Qwen Code docs use `qwen3_xml` for a Qwen3.6 35B-A3B server and warn "Parser names change between server releases" | model-providers.md | CONFIRMED | Example and warning are both present. |
| 102 | allanchan339 (Qwen3.5): the `qwen3_coder` regex "breaks on special characters like < and >"; `qwen3_xml` uses expat | blog | PARTLY | Right in substance (regex vs expat, `qwen3_xml` more robust), but the quoted phrase is reworded. |
| 103 | allanchan339 (Qwen3.6-27B): `qwen3_xml` emitted no calls when thinking was left unclosed, so the author switched to `qwen3_coder` | blog | CONFIRMED | "On Qwen 3.6, qwen3_xml did not emit tool calls in that unclosed-thinking situation; qwen3_coder did." |
| 104 | Forum users report the opposite preference with OpenCode | NVIDIA thread 366451 | CONFIRMED | Posts by whpthomas (2026-04-14) and djordjestojanovic1992 (2026-04-16) support this. DColt reports `qwen3_xml` working better, so the thread is mixed. |
| 105 | Qwen3.6-35B-A3B-FP8 runs: 6m32s, 1m16s, about 13m20s and 111k tokens; FP8 Marlin flag; serving flags | blog 2026-04-20 | CONFIRMED | Durations, token count, quotes and flags all match. |
| 106 | 2026-05-02 fix inserts the close tag before the tool call ("self-healing"); "`preserve_thinking=true` is a safe option again" | blog | CONFIRMED | Quotes and test setup (vLLM v0.19.0, `qwen3_coder`) match. |
| 107 | Gist: "Qwen3.5/3.6 tool-call and reasoning parser fixes (8 PRs + 1 local wire fix)" | gist | CONFIRMED | Title: "vLLM patch for Qwen3.5/3.6 tool-call & reasoning parser fixes (8 PRs + 1 local wire fix)". I opened the page. |
| 108 | pi #3325: empty `arguments: {}` from turn 2–3; fixed by sending `preserve_thinking: true` (commit e3f6912); a commenter says only Qwen3.6 supports it | GitHub API | CONFIRMED | Closed by commit e3f6912d49d14b6e6ffe96bb053644922004ecf3; the commenter is montvid. That comment is now out of date: the Qwen3.8 and Qwen4 templates also accept `preserve_thinking`. |
| 109 | ollama #14493: `qwen3.5` uses the Hermes JSON pipeline though the model was "trained on the Qwen3-Coder XML format"; penalty sampling is not implemented; partial fixes landed; a Modelfile workaround exists; still open | GitHub API | CONFIRMED | Body: "It was trained on the **Qwen3-Coder XML** format"; "**zero implementation of penalty sampling**". The workaround is from ytomasch (2026-06-12). The "#14603 merged 2026-03-04" date comes from a commenter. The issue is open, with 17 comments; the last is 2026-09-01. |
| 110 | Unsloth: Qwen3-Coder tool calling was broken in all uploads and "fixed together with the Qwen team"; use `--jinja` | Unsloth docs | PARTLY | Unsloth only says "we've communicated with the Qwen team about our fixes". "Affected all uploads" and `--jinja` are right. |
| 111 | froggeric templates handle JSON-string arguments and replace a construct that "C++ runtimes such as LM Studio, llama.cpp, and MLX reject" | froggeric README | PARTLY | JSON-string handling is right. Line 290 says "Python-only Jinja2 features crash or misbehave on `minijinja` (the C++ runtime used by llama.cpp, LM Studio, and MLX)". |
| 112 | A llama.cpp bug routed tool calls into `reasoning_content`; the workaround was `--reasoning off` | llama.cpp #20809, #22255 | CONFIRMED | #20809 (build b8429, a Qwen3 Instruct-2507 model) shows both. #22255 is a different bug (`preserve_thinking` ignored). |
| 113 | localbench: "below KL 0.04 at q8_0"; q4_0 at KL 0.087–0.117 "usable"; long documents 0.581; tool calling 0.086 | Substack | CONFIRMED | All figures match. The test covered Qwen3.6-27B and 35B-A3B. I opened the page. |
| 114 | dailyaiworld's "~97% across 800 agentic tasks" is flagged as unreliable | dailyaiworld | CONFIRMED | The page (2026-09-09) says "97.2-97.5% … across 800 agentic tasks" and cites no primary source, so the notes' caution stands. |
| 115 | Inference: use q8_0 KV cache at most; avoid q4_0 for tool-heavy, long-context agents | localbench | PARTLY | The source calls q4_0 "usable". bytkim's best Pi run (42.70%) used a `q4_0 / q4_0` KV cache. |
| 116 | Inference: "as of the latest comments", Ollama's Qwen3.5 path still had wrong defaults and ignored penalty sampling | ollama #14493 | PARTLY | Comments on 2026-08-31 and 2026-09-01 say the problem persists. The last comment about penalties is from 2026-03-08 (oggixx), so penalty handling since March is unverified. |
| 117 | Gap: the Qwen3.8-27B and Qwen4 cards omit parser flags | HF cards | CONFIRMED | Neither card mentions `tool-call-parser` or `reasoning-parser`. The vLLM and SGLang lines in the Qwen3.8 card (542, 547) only set 1M-context overrides. For Qwen4's parser name, see 97. |

## Q4. Harness evidence

| id | claim (short) | cited source | verdict | evidence quote or correction |
|---|---|---|---|---|
| 118 | bytkim, Terminal-Bench 2.0, 89 tasks: Pi Q4_K_M 38 (42.70%), Codex CLI Q4 31 (34.83%, "unofficial"), OpenHands FP8 22 (24.72%); vLLM "too unstable" | HF blog | CONFIRMED | Table and quotes match. Published 2026-06-15; each result is a single pass@1 run. |
| 119 | The llama.cpp settings (temp 1.0, top_p 0.95, 8192 tokens per turn, 128K context, MTP draft 3) apply to all three runs | HF blog | PARTLY | The post says "The Pi evaluations used an OpenAI-compatible llama.cpp server". Those runs also used top-k 0, a reasoning budget of 4096 and a `q4_0 / q4_0` KV cache. No settings are given for Codex CLI or OpenHands (FP8). |
| 120 | Pi tools are read, bash, edit and write | HF blog | CONFIRMED | "it only exposed a small set of primitives: read / bash / edit / write". |
| 121 | Qwen3.6 card: TB 2.0 59.3 with Harbor/Terminus-2; SkillsBench "via OpenCode"; NL2Repo for other models "via Claude Code" | Qwen3.6-27B card | CONFIRMED | "SkillsBench: Evaluated via OpenCode on 78 tasks"; "NL2Repo: Others are evaluated via Claude Code (temp=1.0, top_p=0.95, max_turns=900)". |
| 122 | Qwen3.8 SWE-bench Pro and DeepSWE ran "with the Claude Code harness" at temp 1.0, top_p 0.95, 256K context | Qwen3.8-27B card | CONFIRMED | Card lines 177 and 179. |
| 123 | arXiv 2608.26218: 169 Verified tasks, 20,480-token window, fail-to-pass 28% → 49%, complete solutions 43 → 72; "close on Verified and Pro" with a wide window | arXiv | CONFIRMED | Submitted 2026-08-26. All figures and the quote are present. |
| 124 | Takeaway: context management "can nearly double results" | arXiv 2608.26218 | PARTLY | 43 → 72 is ×1.67 and 28% → 49% is ×1.75, both under a 20,480-token window only. |
| 125 | Nebius: Qwen3-Coder-30B-A3B under OpenHands scores 51.9±0.2 | Nebius blog | CONFIRMED | The table shows 51.9±0.2 at Max Turns 100 on 484 of 500 Verified tasks, and 50.0±0.5 at Max Turns 500. The model row carries an extra footnote. The post is dated 2025-12-23. |
| 126 | llmrun.dev shows a 51.36% reproduction against a "Published" 51.6 | llmrun.dev | NOT AT SOURCE | Neither number is on the cited page or on llmrun's page for this model; llmrun reports 60.4%. 51.6 is the live SWE-bench leaderboard entry "OpenHands + Qwen3-Coder-30B-A3B-Instruct" (2025-08-05). A search found no source for 51.36%. |
| 127 | Takeaway: OpenHands-style scaffolds give about 50–52% on Verified | Nebius; leaderboard | PARTLY | Nebius (51.9) and the leaderboard (51.6) support it. The leaderboard also lists unverified "EntroPO + R2E + Qwen3-Coder-30B-A3B-Instruct" results of 52.2 and 60.4. |
| 128 | Bash-only mini-swe-agent scores 18.8% (arXiv 2605.15206) | arXiv | CONFIRMED | "Our mini-swe-agent, powered by Qwen3-Coder-30B-A3B, achieves an 18.8% success rate on the full SWE-Bench Verified dataset when restricted to the Bash tool". The authors used "4-bit quantized checkpoints from Ollama". |
| 129 | mini-coder-4b card: Qwen3-Coder-30B-A3B scores 33.2 on bash-only Verified | HF card | CONFIRMED | Table row "Qwen 3 Coder 30B-A3B / 33.2 / 67.4" (pass@1 / pass@100) on "SWE-bench Verified Bash only", run with mini-swe-agent. |
| 130 | tomtunguz: "Pi leads at 49% with OpenCode close behind at 45%"; the notes say the metric is undefined | tomtunguz.com | PARTLY | The quote is verbatim, but the metric is defined: each agent's share of mentions in a Hacker News thread of 500+ comments. |
| 131 | An HN user "converged on pi-agent"; some find Qwen3.6 works better in Claude Code than in OpenCode; others like OpenCode with Qwen3.6-27B | HN 48205626; codersera; Unity | CONFIRMED | In the HN thread "Qwen3.7-Max: The Agent Frontier", gcr: "I've personally converged on pi-agent"; ecshafer: "a lot better results with that than opencode". Unity (2026-05-06): "QWEN 3.6 27B Via OpenCode is AMAZING". The codersera page has no such comparison. |
| 132 | OpenCode 1.4.18 "reduced client-side failures, especially around the `question` tool"; loops that "revisit the same analysis step" remained | allanchan339 | PARTLY | Actual: "reduced client-side tool friction… especially around the question tool". "Revisits the same analysis step" is verbatim. |
| 133 | alexellis post title: "Local Qwen isn't a worse Opus, it's a different tool" | blog | CONFIRMED | The title matches; posted 2026-06-17. |

## Q5. Training scaffold

| id | claim (short) | cited source | verdict | evidence quote or correction |
|---|---|---|---|---|
| 134 | Qwen3-Coder blog: "multi-turn interaction with the environment"; "environment scaling"; "20,000 independent environments in parallel"; "Hard to Solve, Easy to Verify" | Qwen3-Coder blog | CONFIRMED | Every quoted phrase is on the blog. |
| 135 | Qwen Code was forked from Gemini CLI with "customized prompts and function calling protocols"; the blog also covers using Claude Code (proxy or claude-code-router) and Cline | Qwen3-Coder blog | CONFIRMED | "Forked from Gemini Code, Qwen Code has been adapted with customized prompts and function calling protocols"; "adapted from Gemini CLI, with enhanced parser and tool support for Qwen-Coder models". |
| 136 | Qwen3.5 blog: RL environments made "harder and more generalizable"; asynchronous RL for "large-scale agent scaffolds and environment orchestration"; context folding | Alibaba Cloud blog | PARTLY | Right in substance, but neither quote is verbatim. Actual: "increasing the difficulty and generalizability of RL environments"; "a scalable asynchronous RL framework"; "million-scale agent scaffolds and environments". Context folding is confirmed. |
| 137 | Qwen-branded agent suites: QwenClawBench, Claw-Eval ("OpenClaw-style personal-agent tasks") and QwenWebBench; Qwen3.8 adds QwenSWEBench and CoWorkBench | HF cards | PARTLY | All names are on the cards. But QwenWebBench is "An internal front-end code generation benchmark", not an agent suite. Claw-Eval has no description, and "OpenClaw" appears nowhere on the card. |
| 138 | Inference: the XML format passes scalars as raw text and "parses only `{`/`[` values as JSON" | Qwen4 files | PARTLY | Qwen4's `_parse_parameters` tries `json.loads` on every value and keeps the raw string only on failure (encoding_qwen4.py ~733–740), so `75001` becomes an integer. The compat parser keeps strings unless the schema gives a type (README-tokenizer 128–140). |
| 139 | Evidence for the native format: Qwen3.5+ templates teach XML; the Ollama report says Qwen3.5 was trained on it; Qwen4 keeps the format and adds a `tool` role | templates; ollama; encoder | CONFIRMED | See rows 7, 89, 91 and 109. |

Two other cited findings repeat earlier rows. Q5 "Internal agent scaffold (bash + file-edit tools)" is row 80. Q5
"additionally trained to preserve…" is row 82.

## Summary

### Counts

| Verdict | Count |
|---|---|
| CONFIRMED | 100 |
| PARTLY | 31 |
| CORRECTED | 5 |
| NOT AT SOURCE | 3 |
| UNREACHABLE | 0 |
| **Total checked** | **139** |

Constellation Research and the Unity forum blocked curl but were readable through WebFetch.

### CORRECTED items that matter most

1. **Row 9.** "Qwen3.8-27B is the strongest open model in the class" is wrong. Qwen's own Qwen4-35B-A3B chart puts
   Qwen4-35B-A3B ahead on 10 of 12 benchmarks:
   - DeepSWE v1.1: 61.8 vs 42.2.
   - Terminal Bench 4.1: 21.2 vs 5.6.
   - NL2Repo: 51.7 vs 42.3.
   - APEX Agents v1.1: 59.0 vs 47.5.
   - It loses only on GPQA (86.9 vs 89.2) and ties on Chartography (27.8).
2. **Row 69.** The presence-penalty takeaway is wrong for Qwen3.6-35B-A3B, whose card sets 1.5 for general thinking.
   Presence 0 applies only to Qwen3.6-27B, Qwen3.8-27B and Qwen4.
3. **Row 70.** Not all of Qwen's agentic evals run at temperature 1.0. QwenClawBench runs at temp=0.6.
4. **Row 97.** Qwen4 has an official parser name after all. The repo ships `qwen4_detector.py` "used by
   `--tool-call-parser qwen4`" for SGLang. The gap in Q2, and the Qwen4 half of the Q3 gap, need updating.
5. **Row 28.** The Qwen4 chart has no SWE-bench, BFCL or TAU2 panel at all. The gap misdescribes what is missing.

### NOT AT SOURCE items

1. **Row 27.** The quoted Qwen4 card text "Deep SWE (datacurve): 61.8 (community run, Harbor-style harness)" does not
   exist.
   - The values 61.8, 21.2 and 86.9 are real but appear only in the chart image (row 26).
   - The card cites Artificial Analysis for Terminal Bench 4.1 and gives no provenance for DeepSWE.
2. **Row 126.** The cited llmrun.dev page has neither 51.36% nor 51.6.
   - 51.6 is the SWE-bench leaderboard entry for "OpenHands + Qwen3-Coder-30B-A3B-Instruct" (2025-08-05).
   - I found no source for 51.36%.
   - The 50–52% OpenHands range still stands on Nebius (51.9±0.2) and the leaderboard (51.6).
3. **Row 66.** There is no "VLM switch" in the Qwen Code repo. The Vision Bridge description itself is correct.

### PARTLY items that change a conclusion

- **Rows 57–58, loop-detection removal.** The design doc does not support the takeaway "removed after measuring that it
  killed productive runs".
  - Stops had already become reminders in v0.26.0.
  - The doc removes the reminders "for simplicity. No measurement shows that reminders hurt."
  - The 31-of-50 figure counts only failed trials.
- **Row 89, Qwen4 template.** The sentence "BEFORE the function call, but NOT after" is not in the Qwen4 compat
  template. It is in the Qwen3.6 and 3.8 templates.
- **Rows 115 and 119, bytkim settings.** The llama.cpp settings are stated only for the Pi runs. Those runs, including
  the best score of 42.70%, used a q4_0 KV cache. That weakens the notes' advice to avoid q4_0 KV.
- **Row 124, "nearly double".** The gain is ×1.67 (solutions) or ×1.75 (fail-to-pass), and only under a 20K window.
- **Row 50, token limits.** `qwen3-coder-plus` and `qwen3-coder-flash` map to 1M, not 256K.
- **Row 6, Qwen4-Max.** The cited source does not say Qwen4-Max is API-only.
- **Row 8, dense 27B.** It does not lead on every agentic row: on the Qwen3.5 card, TAU2 favours the 35B-A3B.
- **Row 98, JSON-string arguments.** Whether they break depends on the path. The Qwen4 Jinja template rejects
  non-dicts, but the Qwen4 reference encoder parses JSON strings.
- **Reworded quotes.** These are presented as quotes but are reworded, though their meaning is mostly intact: rows 24,
  81, 87, 88, 93, 94, 96, 102, 110, 111, 132 and 136.
  - Row 24 also attributes the "corrected tasks" note to the wrong benchmark: it concerns SWE-bench Pro, not Verified.
  - Row 110 overstates Unsloth's link to Qwen: "fixed together with" vs "communicated with".

### Items marked "(search summary, page not opened)" in the notes

I opened every one of them:

| Rows | Result |
|---|---|
| 107, 112, 113, 128, 129, 131, 133 | Confirmed |
| 102, 110, 111, 136 | Substance right, quotes reworded |
| 126 | Numbers not on the page |

### Claims not checked, and why

- **Claims of absence.** I did not try to prove these negatives with a few fetches:
  - "no head-to-head data showing Qwen Code is better";
  - "no BFCL, tau-bench or Aider numbers for 3.6, 3.8 or 4 in this size range";
  - r/LocalLLaMA threads not located;
  - "Harness Leaderboard" and "Harness Lens" not located;
  - "no controlled study of MTP".
- **Uncited assertions that need outside knowledge.** These would need sources the notes did not give:
  - "MTP is in principle lossless";
  - Terminus-2 being "terminal-only" (Q4 inference).
- **Interpretive inferences built on rows already checked.** I treated these as opinion:
  - "Qwen3-generation advice does not carry forward";
  - "models generalize across Claude-Code-like scaffolds";
  - the "What the models expect" list.
- **Arithmetic.** "MoE about 9× cheaper per token in active parameters" is just 27 / 3 and needs no source.
- **Tool count in a default Qwen Code session (row 39).** This needs runtime configuration tracing.
- **Rendering the Qwen3.6/3.8 templates with JSON-string arguments (row 98).** jinja2 is not installed and I did not
  install packages, so I checked the template text only.
- **The researcher's own statements of what they did not do.** For example, the Thinking-2507 card was not opened,
  system-reminder injection points were not traced, and Qwen-Agent's `fncall_prompt_type` was not checked.
