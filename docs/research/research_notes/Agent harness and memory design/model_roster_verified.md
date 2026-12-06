# Verified roster of open-weight models around 20–40B (as of 2026-12-06)

Produced by the coordinator directly from Hugging Face data, after the user rejected an earlier model list as stale.
Everything in this file was read this session from primary data; nothing comes from search snippets or memory.
This file is the source of truth for *which models exist, when they were published and how big they are*. It
supersedes section 1 ("which models") of `small_model_harness_techniques.md` wherever they disagree.

## Method (reproducible)

1. For 70 organisations (Qwen, google, mistralai, zai-org, nvidia, openai, ByteDance-Seed, deepseek-ai, moonshotai,
   MiniMaxAI, meta-llama, facebook, microsoft, ibm-granite, LGAI-EXAONE, allenai, tencent, baidu, inclusionAI,
   XiaomiMiMo, stepfun-ai, ServiceNow-AI, Kwaipilot, poolside, CohereLabs, LiquidAI, NousResearch, PrimeIntellect,
   arcee-ai, kakaocorp, sarvamai, trillionlabs, openbmb, internlm, amazon, apple, JetBrains, Alibaba-NLP, OpenHands,
   nebius, meituan-longcat, Motif-Technologies, ai21labs, EssentialAI, Zyphra, swiss-ai, upstage, tiiuae, Salesforce,
   Snowflake, cerebras, deepcogito, Tesslate, bigcode, HuggingFaceH4, Intel, zed-industries, bytedance-research,
   ByteDance, OpenPipe, Skywork, rednote-hilab, HuggingFaceTB, OpenGVLab, agentica-org, SWE-bench and others),
   the release list was pulled from
   `https://huggingface.co/api/models?author=<org>&sort=createdAt&direction=-1&limit=200..400`.
   Coverage was checked per org (oldest entry returned) so no 2026 releases were cut off by the page limit.
2. Candidates (general-purpose or agentic language models, not quantisations, probes, drafts or domain science
   models) were looked up one by one at `https://huggingface.co/api/models/<id>`; total parameter count is the
   `safetensors.total` field, i.e. the real size of the published weights, not the name.
3. Dates are the Hugging Face repository creation date. Public announcement can be later (e.g. Gemma 4 repos were
   created 2026-03-11; the public release was 2026-04-02).

## Roster (newest first)

"In class" means 19.5–40.5B total parameters in the published weights.

| HF repo created | Model | Total params (safetensors) | In 20–40B class? | Licence | Fine-tune of |
|---|---|---|---|---|---|
| 2026-12-03 | [Qwen/Qwen4-35B-A3B](https://huggingface.co/Qwen/Qwen4-35B-A3B) | 56.8B | no | apache-2.0 |  |
| 2026-11-23 | [inclusionAI/Ling-3.2-air](https://huggingface.co/inclusionAI/Ling-3.2-air) | 127.9B | no | mit |  |
| 2026-11-23 | [baidu/ERNIE-5.5-Flash-Preview](https://huggingface.co/baidu/ERNIE-5.5-Flash-Preview) | 299.6B | no | apache-2.0 | baidu/ERNIE-5.5-Flash-Base |
| 2026-11-18 | [openbmb/MiniCPM5-15B-A2.5B](https://huggingface.co/openbmb/MiniCPM5-15B-A2.5B) | 15.0B | no | apache-2.0 |  |
| 2026-11-17 | [thinkingmachines/Inkling-2-Mini](https://huggingface.co/thinkingmachines/Inkling-2-Mini) | 26.4B | yes | apache-2.0 |  |
| 2026-11-17 | [tencent/Hy4-flash](https://huggingface.co/tencent/Hy4-flash) | 220.3B | no | other |  |
| 2026-11-06 | [NousResearch/Arete-27B](https://huggingface.co/NousResearch/Arete-27B) | 27.4B | yes | apache-2.0 | Qwen/Qwen3.8-27B |
| 2026-11-04 | [thinkingmachines/Inkling-2-Small](https://huggingface.co/thinkingmachines/Inkling-2-Small) | 594.1B | no | apache-2.0 |  |
| 2026-10-27 | [inclusionAI/Ling-3.1-flash-1019](https://huggingface.co/inclusionAI/Ling-3.1-flash-1019) | 572.1B | no | mit |  |
| 2026-10-17 | [deepseek-ai/DeepSeek-V4.1-Flash-1017](https://huggingface.co/deepseek-ai/DeepSeek-V4.1-Flash-1017) | 763.2B | no | mit |  |
| 2026-10-17 | [MiniMaxAI/MiniMax-M3.1-Flash](https://huggingface.co/MiniMaxAI/MiniMax-M3.1-Flash) | 220.5B | no | other |  |
| 2026-10-15 | [tencent/Hy-Memory-30B-A3B](https://huggingface.co/tencent/Hy-Memory-30B-A3B) | 30.1B | yes | apache-2.0 |  |
| 2026-10-14 | [amazon/LAR-27B](https://huggingface.co/amazon/LAR-27B) | 26.9B | yes | apache-2.0 | Qwen/Qwen3.8-27B |
| 2026-10-12 | [LiquidAI/LFM2.5-24B-A2B](https://huggingface.co/LiquidAI/LFM2.5-24B-A2B) | 24.0B | yes | other | LiquidAI/LFM2.5-24B-A2B-Base |
| 2026-10-09 | [nvidia/NVIDIA-Nemotron-3.5-Bolt-74B-A9B-BF16](https://huggingface.co/nvidia/NVIDIA-Nemotron-3.5-Bolt-74B-A9B-BF16) | 74.9B | no | other | nvidia/NVIDIA-Nemotron-3.5-Super-VL-120B-A12B-BF16 |
| 2026-09-21 | [XiaomiMiMo/MiMo-V2.6-Flash-RL](https://huggingface.co/XiaomiMiMo/MiMo-V2.6-Flash-RL) | 310.8B | no | mit |  |
| 2026-09-15 | [meta-models/Muse-Spark-Open-816B-A42B](https://huggingface.co/meta-models/Muse-Spark-Open-816B-A42B) | 822.0B | no | other |  |
| 2026-09-09 | [trillionlabs/Gravity-30B-A5B-Preview](https://huggingface.co/trillionlabs/Gravity-30B-A5B-Preview) | 29.6B | yes | apache-2.0 | trillionlabs/Gravity-30B-A5B-Base |
| 2026-08-25 | [zai-org/GLM-5.3-Flash](https://huggingface.co/zai-org/GLM-5.3-Flash) | 321.3B | no | mit |  |
| 2026-08-24 | [Qwen/Qwen3.8-Flash-Next](https://huggingface.co/Qwen/Qwen3.8-Flash-Next) | 180.0B | no | other |  |
| 2026-08-09 | [meta-models/Muse-Glimmer-30B](https://huggingface.co/meta-models/Muse-Glimmer-30B) | 29.8B | yes | apache-2.0 |  |
| 2026-08-07 | [ibm-granite/granite-4.2-30b](https://huggingface.co/ibm-granite/granite-4.2-30b) | 29.3B | yes | apache-2.0 | ibm-granite/granite-4.1-30b-base |
| 2026-08-07 | [Motif-Technologies/Motif-3](https://huggingface.co/Motif-Technologies/Motif-3) | 314.8B | no | mit | Motif-Technologies/Motif-3-Base |
| 2026-08-05 | [Qwen/Qwen3.8-27B](https://huggingface.co/Qwen/Qwen3.8-27B) | 27.8B | yes | apache-2.0 |  |
| 2026-08-01 | [nvidia/NVIDIA-Nemotron-3.5-Lightning-30B-A3B-BF16](https://huggingface.co/nvidia/NVIDIA-Nemotron-3.5-Lightning-30B-A3B-BF16) | 31.6B | yes | other |  |
| 2026-07-27 | [thinkingmachines/Inkling-Small](https://huggingface.co/thinkingmachines/Inkling-Small) | 266.0B | no | apache-2.0 |  |
| 2026-07-23 | [Kwaipilot/KAT-Coder-V2.5-Dev](https://huggingface.co/Kwaipilot/KAT-Coder-V2.5-Dev) | 34.7B | yes | apache-2.0 |  |
| 2026-07-14 | [thinkingmachines/Inkling](https://huggingface.co/thinkingmachines/Inkling) | 952.4B | no | apache-2.0 |  |
| 2026-07-13 | [poolside/Laguna-S-2.1](https://huggingface.co/poolside/Laguna-S-2.1) | 117.6B | no | openmdw-1.1 |  |
| 2026-07-02 | [tencent/Hy3](https://huggingface.co/tencent/Hy3) | 298.8B | no | apache-2.0 |  |
| 2026-06-22 | [Qwen/Qwen-AgentWorld-35B-A3B](https://huggingface.co/Qwen/Qwen-AgentWorld-35B-A3B) | 34.7B | yes | apache-2.0 | Qwen/Qwen3.5-35B-A3B-Base |
| 2026-06-20 | [poolside/Laguna-XS-2.1](https://huggingface.co/poolside/Laguna-XS-2.1) | 33.4B | yes | openmdw-1.1 |  |
| 2026-06-15 | [poolside/Laguna-M.1](https://huggingface.co/poolside/Laguna-M.1) | 225.8B | no | apache-2.0 |  |
| 2026-06-05 | [CohereLabs/North-Mini-Code-1.0](https://huggingface.co/CohereLabs/North-Mini-Code-1.0) | 30.5B | yes | apache-2.0 |  |
| 2026-05-23 | [stepfun-ai/Step-3.7-Flash](https://huggingface.co/stepfun-ai/Step-3.7-Flash) | 201.4B | no | apache-2.0 |  |
| 2026-05-15 | [internlm/Intern-S2-Preview](https://huggingface.co/internlm/Intern-S2-Preview) | 36.1B | yes | apache-2.0 |  |
| 2026-04-23 | [poolside/Laguna-XS.2](https://huggingface.co/poolside/Laguna-XS.2) | 33.4B | yes | apache-2.0 |  |
| 2026-04-22 | [EssentialAI/rnj-1.5-instruct](https://huggingface.co/EssentialAI/rnj-1.5-instruct) | 8.3B | no | apache-2.0 | EssentialAI/rnj-1 |
| 2026-04-21 | [Qwen/Qwen3.6-27B](https://huggingface.co/Qwen/Qwen3.6-27B) | 27.8B | yes | apache-2.0 |  |
| 2026-04-15 | [Qwen/Qwen3.6-35B-A3B](https://huggingface.co/Qwen/Qwen3.6-35B-A3B) | 36.0B | yes | apache-2.0 |  |
| 2026-04-04 | [LGAI-EXAONE/EXAONE-4.5-33B](https://huggingface.co/LGAI-EXAONE/EXAONE-4.5-33B) | 34.4B | yes | other |  |
| 2026-03-18 | [nvidia/Nemotron-Cascade-2-30B-A3B](https://huggingface.co/nvidia/Nemotron-Cascade-2-30B-A3B) | 31.6B | yes | other |  |
| 2026-03-17 | [apple/SimpleSD-30B-instruct](https://huggingface.co/apple/SimpleSD-30B-instruct) | 30.5B | yes | apple-amlr | Qwen/Qwen3-30B-A3B-Instruct-2507 |
| 2026-03-11 | [google/gemma-4-31B-it](https://huggingface.co/google/gemma-4-31B-it) | 31.3B | yes | apache-2.0 | google/gemma-4-31B |
| 2026-03-11 | [google/gemma-4-26B-A4B-it](https://huggingface.co/google/gemma-4-26B-A4B-it) | 25.8B | yes | apache-2.0 | google/gemma-4-26B-A4B |
| 2026-03-03 | [sarvamai/sarvam-30b](https://huggingface.co/sarvamai/sarvam-30b) | 32.2B | yes | apache-2.0 |  |
| 2026-02-24 | [Qwen/Qwen3.5-35B-A3B](https://huggingface.co/Qwen/Qwen3.5-35B-A3B) | 36.0B | yes | apache-2.0 | Qwen/Qwen3.5-35B-A3B-Base |
| 2026-02-24 | [Qwen/Qwen3.5-27B](https://huggingface.co/Qwen/Qwen3.5-27B) | 27.8B | yes | apache-2.0 |  |
| 2026-02-17 | [nvidia/Nemotron-Terminal-32B](https://huggingface.co/nvidia/Nemotron-Terminal-32B) | 32.8B | yes | other |  |
| 2026-01-30 | [Qwen/Qwen3-Coder-Next](https://huggingface.co/Qwen/Qwen3-Coder-Next) | 79.7B | no | apache-2.0 |  |
| 2026-01-27 | [meituan-longcat/LongCat-Flash-Lite](https://huggingface.co/meituan-longcat/LongCat-Flash-Lite) | 69.1B | no | mit |  |
| 2026-01-27 | [allenai/SERA-32B](https://huggingface.co/allenai/SERA-32B) | 32.8B | yes | apache-2.0 |  |
| 2026-01-23 | [mistralai/Mistral-Small-4-119B-2603](https://huggingface.co/mistralai/Mistral-Small-4-119B-2603) | 119.4B | no | apache-2.0 |  |
| 2026-01-20 | [PrimeIntellect/INTELLECT-3.1](https://huggingface.co/PrimeIntellect/INTELLECT-3.1) | 106.9B | no | mit | zai-org/GLM-4.5-Air-Base |
| 2026-01-19 | [zai-org/GLM-4.7-Flash](https://huggingface.co/zai-org/GLM-4.7-Flash) | 31.2B | yes | mit |  |
| 2026-01-14 | [kakaocorp/kanana-2-30b-a3b-instruct-2601](https://huggingface.co/kakaocorp/kanana-2-30b-a3b-instruct-2601) | 30.7B | yes | other | kakaocorp/kanana-2-30b-a3b-mid-2601 |
| 2026-01-06 | [ai21labs/AI21-Jamba2-Mini](https://huggingface.co/ai21labs/AI21-Jamba2-Mini) | 51.6B | no | apache-2.0 |  |
| 2026-01-05 | [microsoft/FrogBoss-32B-2510](https://huggingface.co/microsoft/FrogBoss-32B-2510) | 0.0B | no | mit | Qwen/Qwen3-32B |
| 2025-12-10 | [allenai/Olmo-3.1-32B-Instruct](https://huggingface.co/allenai/Olmo-3.1-32B-Instruct) | 32.2B | yes | apache-2.0 | allenai/Olmo-3.1-32B-Instruct-DPO |
| 2025-12-01 | [arcee-ai/Trinity-Mini](https://huggingface.co/arcee-ai/Trinity-Mini) | 26.1B | yes | other | arcee-ai/Trinity-Mini-Base |
| 2025-11-28 | [mistralai/Devstral-Small-2-24B-Instruct-2512](https://huggingface.co/mistralai/Devstral-Small-2-24B-Instruct-2512) | 24.0B | yes | apache-2.0 |  |
| 2025-09-16 | [Alibaba-NLP/Tongyi-DeepResearch-30B-A3B](https://huggingface.co/Alibaba-NLP/Tongyi-DeepResearch-30B-A3B) | 30.5B | yes | apache-2.0 |  |
| 2025-08-25 | [facebook/cwm](https://huggingface.co/facebook/cwm) | 32.6B | yes | fair-noncommercial-research-license |  |
| 2025-08-20 | [ByteDance-Seed/Seed-OSS-36B-Instruct](https://huggingface.co/ByteDance-Seed/Seed-OSS-36B-Instruct) | 36.2B | yes | apache-2.0 |  |
| 2025-08-04 | [openai/gpt-oss-20b](https://huggingface.co/openai/gpt-oss-20b) | 20.9B | yes | apache-2.0 |  |
| 2025-07-31 | [Qwen/Qwen3-Coder-30B-A3B-Instruct](https://huggingface.co/Qwen/Qwen3-Coder-30B-A3B-Instruct) | 30.5B | yes | apache-2.0 |  |

`microsoft/FrogBoss-32B-2510` reports no safetensors total; it is a fine-tune of Qwen3-32B (from its tags).

## Findings from this roster

- **"Flash" no longer means small.** GLM-5.3-Flash is 321.3B, MiniMax-M3.1-Flash 220.5B, DeepSeek-V4.1-Flash 763.2B,
  MiMo-V2.6-Flash 310.8B, Step-3.7-Flash 201.4B, ERNIE-5.5-Flash-Preview 299.6B, Hy4-flash 220.3B, Ling-3.1-flash
  572.1B, Qwen3.8-Flash-Next 180.0B. None is in the 27–35B class.
- **Qwen4-35B-A3B (2026-12-03) is 56.8B in its weights.** Its card: "35B with 3B activated, plus 20B n-gram embedding
  and 2B MTP"; 1,048,576-token native context; hybrid Gated DeltaNet + "Qwen Sparse Attention"; `reasoning_effort`
  levels xhigh/high/low/off with `preserve_thinking` on by default; a new reference tokenizer (needs
  `trust_remote_code`; the Jinja template in `tokenizer-compat/` is "for backward compatibility only" and "token IDs
  can be different"). Sampling: thinking temp 1.0 / top_p 0.95 / top_k 20 / presence 0; non-thinking temp 0.7 /
  top_p 0.8 / top_k 20 / presence 1.5. Recommended output budget: 262,144 reasoning + 131,072 answer tokens.
  Card note: "lower reasoning effort does not always reduce overall task completion time ... more failures, and
  repeated retries". Source: https://huggingface.co/Qwen/Qwen4-35B-A3B (README read in full).
  Memory implication for local use: VRAM is set by the 56.8B total, not the "35B" name.
- **Qwen4-35B-A3B benchmark chart** (read from the card's image
  https://qianwen-res.oss-cn-beijing.aliyuncs.com/qwen4-35ba3b/score.png; vendor-run except where the card says
  Artificial Analysis or Mercor). Columns: Qwen4-35B-A3B / Qwen3.8-Flash-Next (180B) / Qwen3.8-27B / "Inkling2 Mini"
  (not identified further on the card):
  - DeepSWE v1.1: 61.8 / 58.7 / 42.2 / 48.2
  - Terminal Bench 4.1 (Artificial Analysis): 21.2 / 24.2 / 5.6 / 5.6
  - FrontierCode-AA 2.0 (Artificial Analysis): 16.1 / 27.1 / 14.9 / 15.1
  - NL2Repo: 51.7 / 48.1 / 42.3 / 41.8
  - Work360 (Qwen-internal): 42.9 / 43.7 / 37.1 / 30.4
  - APEX-Agents v1.1 (Mercor leaderboard): 59.0 / 61.0 / 47.5 / 50.9
  - AA-Briefcase v1.1 (Elo, Artificial Analysis): 1486 / 1567 / 1391 / 1263
  - AutomationBench-AA (Artificial Analysis): 57.9 / 55.9 / 48.2 / 41.8
  - HealthBench Professional: 47.4 / 34.8 / 29.8 / 45.7; GPQA: 86.9 / 91.7 / 89.2 / 86.9
- **Benchmark-version warning.** The Qwen research notes record Qwen3.8-27B at 73.0 on Terminal Bench 2.1 (its own
  card, Qwen's harness). The chart above shows the same model at 5.6 on Terminal Bench 4.1 in Artificial Analysis's
  harness. Different benchmark versions and harnesses; never rank models on numbers taken under different setups.
- **What the earlier (rejected) list got right and wrong, checked against this roster:**
  - Still the newest of their vendor in the class: Gemma 4 31B and 26B-A4B (Google has released nothing larger than
    12B since, apart from domain variants such as medgemma-2-26B-A4B), Devstral Small 2 24B (Mistral's next models
    are 119B and larger), GLM-4.7-Flash 31.2B (GLM-5.3-Flash is 321B), GPT-OSS-20B (OpenAI has released no newer
    open LLM), Seed-OSS-36B (no newer ByteDance-Seed LLM in class).
  - Superseded: Nemotron 3 Nano 30B-A3B → NVIDIA-Nemotron-3.5-Lightning-30B-A3B (2026-08-01); also
    Nemotron-Cascade-2-30B-A3B (2026-03-18) and Nemotron-Terminal-32B (2026-02-17).
  - Missed entirely: Qwen3.8-27B (2026-08-05), Qwen4-35B-A3B (2026-12-03), Qwen-AgentWorld-35B-A3B (2026-06-22),
    KAT-Coder-V2.5-Dev 34.7B (2026-07-23), Poolside Laguna-XS.2 / XS-2.1 33.4B (2026-04/06), Cohere
    North-Mini-Code-1.0 30.5B (2026-06-05), EXAONE-4.5-33B (2026-04-04), Granite-4.2-30B (2026-08-07),
    LFM2.5-24B-A2B (2026-10-12), Intern-S2-Preview 36.1B (2026-05-15), Gravity-30B-A5B (2026-09-09),
    Olmo-3.1-32B (2025-12-10), SERA-32B (2026-01-27), Arete-27B and LAR-27B (Qwen3.8-27B fine-tunes by Nous and
    Amazon, 2026-11 / 2026-10), Hy-Memory-30B-A3B (Tencent, 2026-10-15), Tongyi-DeepResearch-30B-A3B (2025-09).
  - Also missed: **Meta's Muse Glimmer 30B** and **Thinking Machines' Inkling 2 Mini** (both below). The earlier
    notes mentioned Muse Glimmer only from an arXiv abstract "with no named organisation"; it is in fact Meta's
    (`meta-models` org). The coordinator first wrote "no HF repository found" here, which was also wrong: the
    original organisation sweep did not include `meta-models` or `thinkingmachines`. A Hugging Face full-text
    search (`/api/models?search=glimmer`, `?search=inkling`) found both. Lesson for any rerun: search by name as
    well as by organisation.

## Two families missing from the first sweep (cards read in full this session)

- **Muse Glimmer 30B** — https://huggingface.co/meta-models/Muse-Glimmer-30B (repo created 2026-08-09, Apache 2.0,
  29.8B in safetensors; card: 29.6B dense incl. ~1.8B ViT perception encoder; 52 layers; local/global attention
  3:1 with 2048 sliding window; 131,072+ context; knowledge cutoff 2026-01-04; "distilled from Muse Spark and
  purpose-built for autonomous agentic tasks on consumer hardware"). Sibling: Muse-Spark-Open-816B-A42B (822B,
  gated). Card claims: 4-bit "K-Quant-17GB" fits 24 GB VRAM with 1.0% average degradation over 15 benchmarks
  (0.2% for the 32 GB quant); a DFlash block-diffusion drafter (16-token blocks) gives 74.9 → 233.4 tok/s on an
  RTX 5090 (llama.cpp, batch 1, greedy) and 1.5–1.8x on Apple M4/M5 Max. Sampling: temp 1.0, top_p 0.95,
  top_k 64; reasoning strength set in the system prompt (`Reasoning strength: low|medium|high|xhigh`).
  Claims compatibility with "OpenClaw, Hermes Agent, and other agentic orchestration patterns".
  Vendor table (Muse Glimmer high / Gemma 4 31B thinking / Qwen3.6-27B thinking): MCP Atlas 75.5 / 54.2 / 62.5;
  τ3-Banking 23.5 / 15.1 / 16.7; SWE-bench Verified 76.0 / 66.6 / 77.2; SWE-bench Pro 51.2 / 36.9 / 50.2;
  Terminal-Bench 2.1 (Terminus-2) 51.7 / 43.4 / 60.7; OSWorld-Verified 65.9 / 58.5 / 75.6; IFBench 77.0 / 76.0 /
  70.8; AA-LCR 80.0 / 68.3 / 73.3.
- **Inkling 2 Mini** — https://huggingface.co/thinkingmachines/Inkling-2-Mini (Thinking Machines; repo created
  2026-11-17; Apache 2.0; 26.4B total, 3.4B active; 24-layer MoE whose middle 12 layers run three times with shared
  weights → ~5.4B effective active; 8 of 128 experts per token; 1M context; ships as one ~20 GB NVFP4/MXFP8
  checkpoint; targets 1x DGX Spark, Apple silicon with ≥32 GB, or ≥32 GB VRAM; served by SGLang/vLLM/HF). Siblings:
  Inkling (952B, 2026-07-14), Inkling-Small (266B), Inkling-2-Small (594B, 2026-11-04). Card limitation: "Setting
  reasoning effort to its minimum does not fully disable reasoning."
  Its evaluation table (columns: Inkling 2 Mini / Gemma 4 31B / Muse Glimmer / Qwen3.8-27B / Nemotron 3.5 Super VL
  124.5B-A12B), with the harness named per row on the card:
  - AA Index v5.0 (third party, as quoted): 20.1 / 4.4 / 6.3 / 20.1 / 13.6
  - DeepSWE v1.1, mini-swe-agent v2.4.6: 48.2 / 0.3 / 4.4 / 42.2 / 24.7
  - Terminal Bench v4.0, mini-swe-agent v2.4.6: 5.6 / 0.0 / 0.5 / 5.6 / 0.0
  - Terminal Bench v2.1, "Inkling 2 Mini in pi v0.83.0" (other columns presumably their vendors' reported
    numbers; they match the Muse and Qwen cards): 71.6 / 43.4 / 51.7 / 73.0 / 60.7
  - SWE-bench Pro v2 (Hard), mini-swe-agent: 77.9 / 14.2 / 44.3 / 73.8 / 44.1
  - SWE-bench Verified, bash only: 79.2 / 46.1 / 76.0 / 77.8 / 71.1
  - MCP Atlas (public): 82.7 / 54.2 / 75.5 / 77.3 / 67.7
  - AutomationBench-AA v1.0.6: 41.8 / 4.9 / 6.8 / 48.2 / 14.8; AA-Briefcase v1.1: 1263 / 369 / 478 / 1391 / 999
  - EnterpriseOps-Gym: 42.0 / 28.4 / 34.7 / 44.2 / 28.1; ComplexConstraints v1.1 (OpenHands v1.45.0): 33.4 / 31.6 /
    35.6 / 30.1 / 30.1
  - LongBench v2: 66.9 / 52.9 / 33.1 / 52.3 / 62.1; MRCR v2 8-needle 256K–512K: 46.4 / – / – / 38.0 / 5.7
  - Thinking Machines internal, lower is better — Misbehavior 9.8 / 27.6 / 46.4 / 57.7 / 52.8; Destructive actions
    10.2 / 75.8 / 68.8 / 35.2 / 65.6
- **Cross-card consistency check:** Gemma 4 31B Terminal-Bench 2.1 = 43.4 on both the Muse and Inkling cards;
  Muse Glimmer 51.7 on both; Qwen3.8-27B 73.0 on the Inkling card and in the Qwen notes; Qwen3.8-27B and Inkling 2
  Mini both 5.6 on Terminal Bench 4.x on both the Qwen4 and Inkling cards. These numbers are mutually consistent.
- **CORRECTED (2026-12-06, coordinator): these cards are NOT clean harness-fit evidence.** An earlier version of
  this bullet said Gemma 4 31B "collapses to near zero" outside a harness that suits it (0.3% DeepSWE and 0.0%
  Terminal Bench 4.0 in mini-swe-agent vs 46.1% SWE-bench Verified bash-only and 43.4% Terminal-Bench 2.1). That
  compares different benchmarks, and mini-swe-agent is itself a bash-only harness. The newer benchmarks are far
  harder for every model: Inkling 2 Mini scores 71.6% on Terminal-Bench 2.1 but 5.6% on Terminal Bench 4.0, and
  Qwen3.8-27B 73.0% vs 5.6%. Gemma's and Muse's DeepSWE drop is disproportionate (they keep ~1% and ~6% of their
  SWE-bench Verified score, while Inkling and Qwen3.8 keep ~55–60%), which suggests a format or harness problem, but
  it was measured by a competitor (Thinking Machines) without run details, so treat it as a lead, not a finding.
  Clean same-benchmark evidence comes from the Harness Leaderboard (model_landscape_coordinator_check.md): Inkling 2
  Mini scores 48.5% in OpenCode and 12.6% in Mistral Vibe on the same Terminal-Bench 2.1 + DeepSWE tasks, with 186
  infrastructure failures in Mistral Vibe.

## Standing (AA Index values confirmed on artificialanalysis.ai on 2026-12-06; see verification/model_landscape_coordinator_check.md)

On the only rows where several 2026 models were run under one named harness or third-party index: Qwen4-35B-A3B
(56.8B weights) leads on the AA-sourced agentic rows of its card; Inkling 2 Mini and Qwen3.8-27B are level on the
AA Index (20.1) and lead the 26–31B group; Muse Glimmer and Gemma 4 31B trail far behind on the AA Index (6.3, 4.4)
despite strong vendor-reported numbers. Devstral Small 2, GLM-4.7-Flash, KAT-Coder-V2.5-Dev, Laguna-XS.2,
North-Mini-Code, Nemotron-3.5-Lightning, EXAONE-4.5-33B and Granite-4.2-30B appear in none of these shared tables,
so their standing is not established here.
