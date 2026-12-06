# Open-weight 20–40B models for agentic, tool-use and coding-agent work: landscape and evidence as of 2026-12-06

Tags: **[card]** = vendor model card or the vendor's/engine's official serving recipe, read this session.
**[independent]** = third-party evaluation read this session. **[unverified]** = secondary report, search snippet, or a
number I could not trace to its run. Nothing below is filled in from background knowledge.
Companion file: `model_roster_verified.md` (coordinator's roster; the source of truth for HF dates and sizes). This
file adds the models that roster missed, all the independent and same-harness evidence found, and the rankings.

## 1. Which in-class models are current, and what did the roster miss?

### Takeaway
The roster is correct on what it lists. Its sweep missed several 2026 in-class releases. The most important is
**Nanbeige4.3-33B** (2026-10-24), which Artificial Analysis (AA) ranks third among 4–40B open models, level with Qwen3.8-27B
and Inkling 2 Mini. Also missing: Ornith-1.5-35B-A3B, Recursive flint / flint-v1.1, Xing4.0-29B-A4B, GigaChat4-37B-A4B,
Raon-1-mini and K2-Horizon-MoVA-36B-A4B. The newest relevant release is Qwen4-35B-A3B (HF repo 2026-12-03). Its
weights total 56.8B, so the roster's 19.5–40.5B cut-off puts it just outside the class; see the serving note below for
what that means on real hardware. The newest release strictly inside the class is flint-v1.1 (2026-12-02).

### Cited Findings
How I found these: I listed releases by creation date from the HF API for about 75 organisations
(`/api/models?author=<org>&sort=createdAt&direction=-1&limit=60..400`). I then ranked every 15–50B text or VLM repo created
since 2026-05-01 by likes, trending score and downloads (`/api/models?pipeline_tag=text-generation&sort=trendingScore`
and similar), and searched by name (`?search=Glimmer`, `?search=Inkling`). Dates are HF `createdAt`; sizes are
`safetensors.total`. Source: [HF API](https://huggingface.co/api/models?author=Qwen&sort=createdAt&direction=-1&limit=50).

Current in-class models with agentic relevance, newest first. Rows marked † are missing from the roster.
"Active" and "ctx" come from the card.

| HF created | Model | Weights (total) | Active | Licence | Ctx | Tool-call parser (vLLM/SGLang) | Source |
|---|---|---|---|---|---|---|---|
| 2026-12-03 | Qwen/Qwen4-35B-A3B | 56.8B (35B + 20B n-gram embedding + 2B MTP) | 3B (card); "~3.8B" (HF blog) | Apache-2.0 | 1,048,576 native | `qwen4` tool + `qwen4` reasoning | [card](https://huggingface.co/Qwen/Qwen4-35B-A3B), [vLLM recipe](https://recipes.vllm.ai/Qwen/Qwen4-35B-A3B), [HF blog](https://huggingface.co/blog/qwen4) [card] |
| 2026-12-02 † | RecursiveSI/flint-v1.1 | 39.8B | ~2.5B | Apache-2.0 | 262,144 | not stated; "structured tool-call grammar" | [card](https://huggingface.co/RecursiveSI/flint-v1.1) [card] |
| 2026-11-24 † | KRAFTON/Raon-1-mini | 28.8B | 4.3B | Apache-2.0 | 262,144 | not read | [card](https://huggingface.co/KRAFTON/Raon-1-mini) [card] |
| 2026-11-20 † | ai-sage/GigaChat4-37B-A4B | 38.3B | 4B | **noncommercial-license-1.0** | 1,048,576 | not read | [card](https://huggingface.co/ai-sage/GigaChat4-37B-A4B) [card] |
| 2026-11-17 | thinkingmachines/Inkling-2-Mini | 26.4B | 3.4B (5.4B effective, 3 loop passes) | Apache-2.0 | 1M | `inkling2` tool + `inkling` reasoning (SGLang PR #51926 or `lmsysorg/sglang:inkling-2-mini` image) | [card](https://huggingface.co/thinkingmachines/Inkling-2-Mini), [SGLang cookbook](https://docs.sglang.io/cookbook/autoregressive/ThinkingMachines/Inkling-2-Mini) [card] |
| 2026-10-24 † | Nanbeige/Nanbeige4.3-33B | 33.1B | not confirmed (AA gives no active-param figure) | Apache-2.0 | 524,288 | `qwen3_coder`; card recommends `tool_call_format="xml"` | [card](https://huggingface.co/Nanbeige/Nanbeige4.3-33B) [card] |
| 2026-10-21 † | RecursiveSI/flint (v1.0) | 39.8B | ~2.5B | Apache-2.0 | 262,144 | — | [HF API](https://huggingface.co/api/models?author=RecursiveSI) |
| 2026-10-12 | LiquidAI/LFM2.5-24B-A2B | 24.0B | 2B | `lfm1.0` (other) | — | Pythonic calls between `<\|tool_call_start\|>` tokens | [card](https://huggingface.co/LiquidAI/LFM2.5-24B-A2B) [card] |
| 2026-09-16 † | XingChen-AGI/Xing4.0-29B-A4B (China Telecom, ex-TeleChat) | 31.2B | 4B | Apache-2.0 | 256K (512K ext.) | not read | [card](https://huggingface.co/XingChen-AGI/Xing4.0-29B-A4B) [card] |
| 2026-09-01 † | IFM/K2-Horizon-MoVA-36B-A4B | 37.4B | 4B | Apache-2.0 (AA) | 524K (AA) | not read | [AA](https://artificialanalysis.ai/models/k2-horizon-mova-36b-a4b) [independent] |
| 2026-08-18 † | ornith-ai/Ornith-1.5-35B-A3B | 36.0B | ~3B | MIT | 262,144 | `qwen3_xml` (vLLM) / `qwen3_coder` (SGLang) + `qwen3` reasoning | [card](https://huggingface.co/ornith-ai/Ornith-1.5-35B-A3B) [card] |
| 2026-08-09 | meta-models/Muse-Glimmer-30B (Meta) | 29.8B dense | — | Apache-2.0 | 131,072+ | not stated | [card](https://huggingface.co/meta-models/Muse-Glimmer-30B) [card] |
| 2026-08-07 | ibm-granite/granite-4.2-30b | 29.3B dense | — | Apache-2.0 | — | card shows both `qwen3_coder` and `auto` in its serving commands | [card](https://huggingface.co/ibm-granite/granite-4.2-30b) [card] |
| 2026-08-05 | Qwen/Qwen3.8-27B | 27.8B dense | — | Apache-2.0 | 262,144 (1M with YaRN) | not stated in card | [card](https://huggingface.co/Qwen/Qwen3.8-27B) [card] |
| 2026-08-01 | nvidia/NVIDIA-Nemotron-3.5-Lightning-30B-A3B-BF16 | 31.6B (Mamba-2/MoE/attention hybrid) | 3B | OpenMDW-1.1 | up to 1M | `qwen3_coder` + `nemotron_v3` | [card](https://huggingface.co/nvidia/NVIDIA-Nemotron-3.5-Lightning-30B-A3B-BF16) [card] |
| 2026-07-23 | Kwaipilot/KAT-Coder-V2.5-Dev (fine-tune of Qwen3.6-35B-A3B, text-only) | 34.7B | 3B | Apache-2.0 | 262,144 | `qwen3_coder` | [card](https://huggingface.co/Kwaipilot/KAT-Coder-V2.5-Dev) [card] |
| 2026-06-22 | Qwen/Qwen-AgentWorld-35B-A3B (from Qwen3.5-35B-A3B-Base) | 34.7B | 3B | Apache-2.0 | 262,144 | — | [card](https://huggingface.co/Qwen/Qwen-AgentWorld-35B-A3B) [card] |
| 2026-06-20 | poolside/Laguna-XS-2.1 | 33.4B | 3B | OpenMDW-1.1 | 262,144 | `poolside_v1`; needs vLLM PR #47311 or calls are "silently dropped" | [card](https://huggingface.co/poolside/Laguna-XS-2.1) [card] |
| 2026-06-05 | CohereLabs/North-Mini-Code-1.0 | 30.5B | 3B | Apache-2.0 | 256K / 64K out | `cohere_command4` (+ Cohere `melody` lib) | [card](https://huggingface.co/CohereLabs/North-Mini-Code-1.0) [card] |
| 2026-04 / 03 | Qwen3.6-27B / 35B-A3B; Gemma 4 31B / 26B-A4B; EXAONE-4.5-33B (non-commercial per AA) | see roster | | | | Qwen3.6: `qwen3_coder` | roster |
| 2026-01-19 | zai-org/GLM-4.7-Flash | 31.2B | 3B (AA) | MIT | 200K (AA) | `glm47` + `glm45` | [card](https://huggingface.co/zai-org/GLM-4.7-Flash) [card] |

Other in-class repos I found but did not examine (from the HF API only): openbmb/MiniCPM-V-4.7-35B-A3B (2026-10-07, 35.2B, a VLM);
Cloudflare/clef (2026-09-30, 27.4B; its card reports BFCL "case exact accuracy" 98.5 and ToolRet, so it looks like a
tool-selection specialist); microsoft/Fara1.5-27B (2026-07-17, computer use); Edge0/Edge0-35B-A3B-preview (2026-09-08,
an expert-streaming variant of Qwen3.6-35B-A3B; card claims 15 tok/s in 3 GiB of active memory at int4);
nvidia/NVIDIA-Nemotron-3.5-Bolt-74B-A9B-24GB (2026-10-07, 24.6B in safetensors, a compressed 74B-A9B); JetBrains/Qwen3.8-3.6-27B-blend.
Source: [HF API trending/likes listing](https://huggingface.co/api/models?pipeline_tag=text-generation&sort=trendingScore&direction=-1&limit=500).

- One roster claim needs refining, from primary serving docs. The roster says Qwen4-35B-A3B's VRAM "is set by the
  56.8B total". vLLM's recipe states "GPU-resident weights: 39.7 GB for FP8 (72.7 GB for BF16), plus KV cache" and
  "Host RAM: 20.5 GB for FP8 (41 GB for BF16) for the N-gram table, which is offloaded to host memory by default".
  [card] — [vLLM recipe](https://recipes.vllm.ai/Qwen/Qwen4-35B-A3B). The HF blog says each token reads "just 16 rows"
  of that table, and that oMLX can offload it ("PLE") to SSD. [card] — [HF blog](https://huggingface.co/blog/qwen4)
- Inkling 2 Mini weights are "about 18 GB" according to the SGLang cookbook (the roster says ~20 GB). On an RTX 5090
  (32 GB) the Balanced recipe caps context at 65,536 tokens, and the DSpark recipe at 32,768. [card] —
  [SGLang cookbook](https://docs.sglang.io/cookbook/autoregressive/ThinkingMachines/Inkling-2-Mini)
- Qwen4-35B-A3B needs Qwen's new tokenizer (`trust_remote_code=True`). The Jinja template in `tokenizer-compat/` is "for
  backward compatibility only" and "the resulting token IDs can be different". [card] —
  [Qwen4 card](https://huggingface.co/Qwen/Qwen4-35B-A3B). Structured JSON output skips thinking in vLLM unless
  `--reasoning-parser qwen4` is enabled. [independent] —
  [Plank, 2026-12-04](https://joinplank.com/fde-founder/benchmarking-qwen4-35b-a3b-against-inkling-2-mini-on-a-b300)
- AA flags Qwen3.8 27B as `deprecated: true` in its leaderboard data. [independent] —
  [AA leaderboard](https://artificialanalysis.ai/leaderboards/models)
- No vendor in the earlier list has released a newer in-class model. OpenAI's newest HF repos are
  `privacy-filter` (2026-04-17) and the gpt-oss-safeguard models (2025-09-18). Mistral's newest are an embedding model, Mistral-Large-4 and
  Timestral. Z.ai's newest are GLM-5.3 (753B) and GLM-5.3-Flash (321B). Source:
  [HF API openai](https://huggingface.co/api/models?author=openai&sort=createdAt&direction=-1),
  [mistralai](https://huggingface.co/api/models?author=mistralai&sort=createdAt&direction=-1),
  [zai-org](https://huggingface.co/api/models?author=zai-org&sort=createdAt&direction=-1)

### Inferences
- Nanbeige4.3-33B should be added to the roster. It is in class (33.1B), Apache-2.0, and in AA's top four for 4–40B.
- On local hardware Qwen4-35B-A3B behaves like a ~40 GB FP8 GPU model plus ~20 GB of host RAM, not like a 57B one.
  Fitting it on a single 24–32 GB consumer GPU depends on GGUF quant sizes, which no source I read states.

### Gaps
- GGUF file sizes for Qwen4-35B-A3B (Q4_K_M / Q6_K / Q8_0 ship on day 0, but no sizes are given).
- Nanbeige4.3-33B architecture (dense or MoE) and its active parameters are not confirmed.
- Tool-call parser for Qwen3.8-27B: not in its card.
- Raon-1-mini, Xing4.0 and GigaChat4 parsers, and the agentic tables for Raon-1-mini, were not read.

## 2. What do independent, same-harness evaluations show?

### Takeaway
Two independent sources measure several 2026 in-class models in one fixed harness.

**Artificial Analysis Intelligence Index v5.0.2**: Qwen4-35B-A3B 24.7 > Nanbeige4.3-33B 20.4 > Inkling 2 Mini 20.1 =
Qwen3.8-27B 20.1 ≫ K2-Horizon-MoVA 13.8 ≫ Muse Glimmer 6.3, Nemotron 3.5 Lightning 5.5, Gemma 4 31B 4.4,
Gemma 4 26B-A4B 4.0, North Mini Code 3.4.

**Harness Leaderboard**: 20 coding-agent harnesses, Terminal-Bench 2.1 plus DeepSWE, 3 attempts on 198 tasks. Qwen4-35B-A3B
scores a median of 58.4% across harnesses at high effort. Inkling 2 Mini scores 43.7% at max effort and flint v1.0 23.7%.
Under every harness, Qwen4 beats Inkling.

The AA Index figures quoted on the Inkling 2 Mini card are confirmed exactly. The official SWE-bench, Terminal-Bench,
BFCL and Aider leaderboards contain none of the 2026 in-class models.

### Cited Findings

**A. Artificial Analysis.** Read from the JSON embedded in AA's per-model pages and its
[4–40B open-source page](https://artificialanalysis.ai/models/open-source/small). All [independent].
- Index definition: "Artificial Analysis Intelligence Index v5.0.2 incorporates 9 evaluations: AA-Briefcase v1.1,
  AutomationBench-AA, Terminal-Bench 4.1, FrontierCode-AA 2.0, AA-Omniscience v1.1, GDP.pdf, HLE-Diamond, CritPt v2
  (Hard Subset), and Terminal-Bench-Science 0.1". Pages label results "measured independently by Artificial
  Analysis". — [AA Muse Glimmer page](https://artificialanalysis.ai/models/muse-glimmer)
- AA's text on the 4–40B page: "Qwen4 35B A3B (xhigh) and Inkling 2 Mini score highest on the Artificial Analysis
  Progress Index v1 among Small open source models, defined as those with 4B-40B parameters, followed by
  Nanbeige4.3-33B & Qwen3.8 27B (xhigh)." — [AA small open models](https://artificialanalysis.ai/models/open-source/small)
- AA's embedded data has no separate "coding" or "agentic" sub-index field. Per-eval fields include
  `terminalBench21`, `terminalBench41`, `terminalbenchHard`, `tau2`, `tauBanking`, `frontierCode20`,
  `automationBenchPartialScore`, `enterpriseOpsGym` and `briefcaseElo`. AA populates the v5 Index only for recently evaluated models.
  Older models (Qwen3.6, GLM-4.7-Flash, Devstral Small 2, gpt-oss-20b and others) carry only the older evals
  (`tau2`, `terminalbenchHard`) and the Progress Index. — [AA leaderboard data](https://artificialanalysis.ai/leaderboards/models)
- **Confirmation of the Inkling 2 Mini card's "AA Index (v5.0)" row** (20.1 / 4.4 / 6.3 / 20.1 / 13.6). AA shows
  Inkling 2 Mini 20.13, Gemma 4 31B (Reasoning) 4.38, Muse Glimmer (High) 6.31, Qwen3.8 27B (Xhigh) 20.1 and Nemotron 3.5 Super VL 13.6.
  **Confirmed.** The card's "Terminal Bench v4.0" row (5.6 / 0.0 / 0.5 / 5.6) also equals AA's
  `terminalBench40`/`terminalBench41` values. Two small discrepancies: AA has Muse Glimmer's AA-Briefcase at 487 where the
  card has 478, and Gemma 4 31B's at 378 where the card has 369. — AA pages for
  [inkling-2-mini](https://artificialanalysis.ai/models/inkling-2-mini),
  [qwen3-8-27b](https://artificialanalysis.ai/models/qwen3-8-27b),
  [muse-glimmer](https://artificialanalysis.ai/models/muse-glimmer),
  [gemma-4-31b](https://artificialanalysis.ai/models/gemma-4-31b)

AA results for in-class models (reasoning variant at its highest listed effort; "—" = not measured by AA).
Columns: AA Intelligence Index v5.0.2; Terminal-Bench 4.1; FrontierCode-AA 2.0; AutomationBench-AA; EnterpriseOps-Gym;
τ-Banking (`tauBanking`); Terminal-Bench 2.1; older evals τ²-bench and Terminal-Bench Hard; IFBench; hosted output speed
(tok/s, API providers, not local); price per 1M tokens in/out (USD).

| Model (AA release date) | II v5 | TB4.1 | FrontierCode | AutomationBench | EntOps-Gym | τ-Banking | TB2.1 | τ² (old) | TB-Hard (old) | IFBench | tok/s | $ in/out |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| Qwen4 35B A3B Xhigh (2026-12-04) | **24.7** | 21.2 | **16.1** | **57.9** | — | — | — | — | — | — | 230 | 0.06/0.36 |
| Inkling 2 Mini (2026-11-20) | 20.1 | 5.6 | 15.1 | 41.8 | 42.0 | — | — | — | — | — | 172 | 0.15/0.50 |
| Nanbeige4.3-33B (2026-10-25) | 20.4 | **29.3** | 10.7 | 53.1 | — | — | — | — | — | — | — | — |
| K2 Horizon MoVA 36B A4B (2026-09-03) | 13.8 | 0.0 | 4.5 | 26.1 | — | 32.0 | 56.6 | — | — | — | — | — |
| Granite 4.2 30B (2026-08-25) | — | 0.0 | — | 1.5 | — | 14.4 | 26.6 | — | — | — | — | — |
| Qwen3.8 27B Xhigh (2026-08-14) | 20.1 | 5.6 | 14.9 | 48.2 | **44.2** | **48.0** | **79.8** | — | — | — | 65 | 0.50/3.00 |
| Nemotron 3.5 Lightning (2026-08-11) | 5.5 | 0.5 | 0.0 | 0.8 | 18.4 | 8.9 | 24.3 | — | — | — | 274 | 0.06/0.20 |
| Muse Glimmer High (2026-08-10) | 6.3 | 0.5 | 1.3 | 6.8 | 34.7 | 23.5 | 51.7 | — | — | — | 96 | 0.30/1.20 |
| North Mini Code (2026-06-09) | 3.4 | 0.0 | 0.2 | 1.5 | — | 6.4 | 35.6 | 37.4 | 31.1 | 57.6 | 259 | — |
| Qwen3.6 27B Reasoning (2026-04-22) | — | 0.0 | — | 11.0 | — | 16.7 | 60.7 | 94.2 | 34.8 | 67.6 | 43 | 0.60/3.60 |
| Qwen3.6 35B A3B Reasoning (2026-04-16) | — | 0.0 | — | 5.2 | — | 9.3 | 44.9 | 95.3 | 34.8 | 64.4 | 100 | 0.375/2.25 |
| EXAONE 4.5 33B Reasoning (2026-04-09) | — | — | — | — | — | — | 21.3 | 78.1 | 20.5 | 58.0 | — | — |
| Gemma 4 31B Reasoning (2026-04-02) | 4.4 | 0.0 | 0.0 | 4.9 | 28.3 | 14.8 | 43.4 | 59.9 | 36.4 | 75.6 | 36 | — |
| Gemma 4 26B A4B Reasoning (2026-04-02) | 4.0 | 0.0 | 0.0 | 1.9 | — | 12.0 | 39.0 | 43.6 | 13.6 | 72.4 | 125 | 0.09/0.30 |
| Nemotron Cascade 2 30B A3B (2026-03-19) | — | — | — | — | — | — | 20.6 | 53.2 | 21.2 | 80.4 | — | — |
| GLM-4.7-Flash Reasoning (2026-01-19) | — | — | — | — | — | — | — | **98.8** | 22.0 | 60.8 | 104 | 0.07/0.40 |
| Nemotron 3 Nano 30B A3B Reasoning (2025-12-15) | — | 0.0 | — | 1.0 | — | 6.0 | 6.7 | 40.9 | 13.6 | 71.1 | 186 | 0.055/0.22 |
| Devstral Small 2 (2025-12-09) | — | 0.0 | — | 3.1 | — | 10.7 | 29.6 | 23.4 | 16.7 | 31.2 | — | — |
| Seed-OSS-36B-Instruct (2025-08-20) | — | — | — | — | — | — | — | 49.4 | 6.8 | 41.9 | 37 | 0.21/0.57 |
| gpt-oss-20b High (2025-08-05) | — | 0.0 | — | 0.2 | — | 7.0 | 13.9 | 60.2 | 10.6 | 65.1 | 153 | 0.05/0.22 |

Sources for every row are the AA model pages ([qwen4-35b-a3b](https://artificialanalysis.ai/models/qwen4-35b-a3b),
[inkling-2-mini](https://artificialanalysis.ai/models/inkling-2-mini),
[nanbeige4-3-33b](https://artificialanalysis.ai/models/nanbeige4-3-33b),
[k2-horizon-mova-36b-a4b](https://artificialanalysis.ai/models/k2-horizon-mova-36b-a4b),
[granite-4-2-30b](https://artificialanalysis.ai/models/granite-4-2-30b),
[qwen3-8-27b](https://artificialanalysis.ai/models/qwen3-8-27b),
[nemotron-3-5-lightning](https://artificialanalysis.ai/models/nemotron-3-5-lightning),
[muse-glimmer](https://artificialanalysis.ai/models/muse-glimmer),
[north-mini-code](https://artificialanalysis.ai/models/north-mini-code),
[qwen3-6-27b](https://artificialanalysis.ai/models/qwen3-6-27b),
[qwen3-6-35b-a3b](https://artificialanalysis.ai/models/qwen3-6-35b-a3b),
[exaone-4-5-33b](https://artificialanalysis.ai/models/exaone-4-5-33b),
[gemma-4-31b](https://artificialanalysis.ai/models/gemma-4-31b),
[gemma-4-26b-a4b](https://artificialanalysis.ai/models/gemma-4-26b-a4b),
[nemotron-cascade-2-30b-a3b](https://artificialanalysis.ai/models/nemotron-cascade-2-30b-a3b),
[glm-4-7-flash](https://artificialanalysis.ai/models/glm-4-7-flash),
[nvidia-nemotron-3-nano-30b-a3b](https://artificialanalysis.ai/models/nvidia-nemotron-3-nano-30b-a3b),
[devstral-small-2](https://artificialanalysis.ai/models/devstral-small-2),
[seed-oss-36b-instruct](https://artificialanalysis.ai/models/seed-oss-36b-instruct),
[gpt-oss-20b](https://artificialanalysis.ai/models/gpt-oss-20b)). [independent]

- More AA data: AA-Briefcase Elo is Qwen4 1490, Inkling 1263, Nanbeige 1160, K2 MoVA 1160, Muse 487 and Gemma 4 31B 378.
  Seconds per Index task are Qwen4 891, Inkling 885, Qwen3.8 27B (Xhigh) 1690, Muse 270 and Nemotron 3.5 Lightning 238.
  [independent] — same AA pages.
- AA does **not** track KAT-Coder-V2.5-Dev, which is distinct from the proprietary "KAT Coder Pro V2" that AA lists. It also does not track
  Laguna XS.2 / XS 2.1, LFM2.5-24B-A2B, Ornith 1.5, flint, Xing 4.0, GigaChat 4 or Raon-1-mini: none of them is among
  the 550 model slugs in AA's leaderboard data. [independent] — [AA leaderboard](https://artificialanalysis.ai/leaderboards/models)
- One caution on AA's TB2.1 field. It is stored as a fraction of 89 tasks (Muse 0.5168 = 46/89). For Qwen3.8 27B AA has 79.8%
  where Qwen's card reports 73.0. For Muse Glimmer AA's figure equals Meta's 51.7, and for Qwen3.6-27B AA's 60.7 equals the
  number on Meta's card. So the TB2.1 column mixes values that agree with vendors and values that do not. [independent]

**B. Harness Leaderboard (harness-hub/harness-leaderboard, by Joel Niklaus; Space last modified 2026-12-05).** Read
from the Space's page data
([JSON](https://harness-hub-harness-leaderboard.hf.space/page-data/9c2b27006e5817aafb63.json);
[Space](https://huggingface.co/spaces/harness-hub/harness-leaderboard)). [independent]
- Setup: Terminal-Bench 2.1 (89 upstream tasks) plus DeepSWE v1.1; "macro" is the mean of the two; 3 attempts on 198
  tasks per harness; 20 harnesses at pinned versions (e.g. Claude Code 2.1.300, Codex 0.162.1, Pi 1.2.0 (Earendil),
  OpenCode 2.2.6, Hermes Agent v0.22.1, mini-swe-agent 2.4.6, Qwen Code 0.25.2, OpenClaw 2026.11.1). FeatureBench was
  "Not scored since 2026-10-25" because its task images held the reference solutions. Models: GLM-5.3-Flash (321B),
  DeepSeek-V4.1-Flash (763B), Ripple-65B-Preview, and three in-class models: **Qwen4-35B-A3B-FP8 (effort high),
  Inkling-2-Mini (effort max), flint v1.0 (default)**.
- Run-to-run noise is large. The share of tasks whose result flips on a rerun is 0.283 for Qwen4, 0.227 for Inkling and 0.139 for flint.

| Model (effort) | Best harness, macro | Median of 20 harnesses | Pi 1.2.0 | Worst | Range of TB2.1 pass % | Range of DeepSWE pass % |
|---|---|---|---|---|---|---|
| Qwen4-35B-A3B-FP8 (high) | Claude Code 62.1% (TB2.1 63.2 / DeepSWE 61.0) | **58.4%** | 53.8% (62.5 / 45.0), rank 17 of 20 | Mistral Vibe 48.3% | 44.1–69.0 | 44.7–61.6 |
| Inkling-2-Mini (max) | OpenCode 48.5% (54.0 / 42.9) | 43.7% | 44.0% (50.2 / 37.8), rank 10 | Mistral Vibe 12.6%; Qwen Code 27.1% | 25.3–55.2 | 0.0–45.0 |
| flint v1.0 (default) | Copilot CLI 28.3% (46.4 / 10.2) | 23.7% | 25.8% (39.8 / 11.7) | Antigravity 3.4% | 6.9–46.4 | 0.0–11.7 |
| *Reference: GLM-5.3-Flash 321B (high)* | Grok Build 66.4% | 62.4% | 65.3% | | | |
| *Reference: DeepSeek-V4.1-Flash 763B (high)* | Grok Build 72.0% | 68.9% | 68.4% | | | |

- Agreement with vendor numbers: Qwen4's DeepSWE under Claude Code (61.0%) matches the 61.8 on Qwen's chart. Inkling 2 Mini's
  vendor number is DeepSWE 48.2 under mini-swe-agent v2.4.6. The independent mini-swe-agent 2.4.6 run gives 39.6%, and the best
  harness (DeepSeek harness) gives 45.0%. Inkling's vendor TB2.1 of 71.6 "in pi v0.83.0" compares with 50.2% in Pi 1.2.0 here
  and at most 55.2% under any harness. [independent] vs [card] —
  [Qwen4 chart](https://qianwen-res.oss-cn-beijing.aliyuncs.com/qwen4-35ba3b/score.png),
  [Inkling card](https://huggingface.co/thinkingmachines/Inkling-2-Mini)
- Version note: an earlier read of the board (v0.1.9, 20 Nov 2026, 11 harnesses, four non-in-class models) ranked
  OpenCode first (52.5%) and Qwen Code tenth (43.9%). [independent] —
  [dev.to write-up](https://dev.to/supachai/same-model-11-harnesses-what-the-harness-leaderboard-v019-tells-engineers-3lpb)

**C. Fixed-harness public leaderboards: no 2026 in-class models found**
- Terminal-Bench (tbench.ai): its current board has 70 rows of agent and model pairs. The smallest are flagships such as "Qwen4 Max"
  (45.15%, mini-swe-agent), "Inkling Small 2" (13.03%) and "GLM-5.3-Flash". It has no entries at 20–40B. [independent] —
  [tbench.ai](https://www.tbench.ai/leaderboard/terminal-bench/2.1)
- SWE-bench: the site's leaderboard data file has its newest Verified entry on 2026-02-26 and newest Multilingual entry on
  2026-02-20, and no in-class 2026 model. The bash-only page URL I tried returned 404, and the homepage tables did not render in
  my fetch. [independent] —
  [leaderboards.json](https://raw.githubusercontent.com/SWE-bench/swe-bench.github.io/master/data/leaderboards.json),
  [swebench.com](https://www.swebench.com/)
- BFCL: the official page says "Last Updated: 2026-04-12". The downloadable `data_overall.csv` has no 2026 in-class model;
  its newest open entries are Qwen3-generation models. [independent] —
  [BFCL](https://gorilla.cs.berkeley.edu/leaderboard.html), [CSV](https://gorilla.cs.berkeley.edu/data_overall.csv)
- Aider polyglot: "last updated November 20, 2025", with no 2026 models. [independent] —
  [Aider](https://aider.chat/docs/leaderboards/)
- τ-bench (taubench.com) renders in client-side JS and I could not read it. Vals.ai `/index` returned 404. The only Vals
  numbers I have are quoted on the Inkling card: Vals Index v2.2 46.5% for Inkling 2 Mini, and Vibe Code Bench v1.1
  (OpenHands, Vals) 77.9% for Inkling and 64.9% for Qwen3.8-27B. [card] —
  [Inkling card](https://huggingface.co/thinkingmachines/Inkling-2-Mini)

**D. Community tests (independent, anecdotal, single runs)**
- An Unreal Engine 5.8 + Epic MCP tool-server test (posted 2026-09-07, updated to 2026-10-27) concluded the following. Muse Glimmer 30B
  (Q4_K_M) "Repeatedly failed camera-placement calls" and hit the step cap. Nemotron 3.5 Lightning "Passed the tool loop" but
  was "Fast and tool-capable, but indecisive". Ornith 1.5 35B-A3B (Q6_K) showed the "Best judgment seen, but impractically slow"
  (~17.8 min / 36 turns). Qwen3.8-27B's tool loop was "workable" but too slow (~10.5 tok/s Q6_K llama.cpp, ~11.8 tok/s MLX; hardware not
  stated). Older Qwen3-30B-A3B-Instruct-2507 was the "Best fast executor so far". [independent] —
  [UE forum](https://forums.unrealengine.com/t/local-llms-i-ve-tested-for-unreal-engine-5-8-epic-mcp/2763362)
- A B300/vLLM analytics-pipeline test (2026-12-04) compared Qwen4-35B-A3B at high effort with Inkling 2 Mini at medium.
  Qwen4 ran at "3,800 to 4,400 output tokens/sec" under concurrency, and its metric verification took 63 s against 112 s.
  Inkling's multi-step passes were "4x to 6x faster per round" than Qwen4 at high, because "Qwen4 has no medium thinking mode".
  Inkling scored 84.3% on hidden questions, and Qwen4's accuracy run was unfinished. [independent] —
  [Plank](https://joinplank.com/fde-founder/benchmarking-qwen4-35b-a3b-against-inkling-2-mini-on-a-b300)
- An r/LocalLLaMA agentic-coding test reportedly ranked Inkling 2 Mini below Qwen3.8-27B, because Inkling "read files and
  reasoned without editing them". On bug-fix tasks where the cause was given, about half of Inkling's answers did not apply the fix,
  against 3 in 4 applied by Qwen. [unverified] — I read only the secondary summary at
  [botmonster, 2026-11-26](https://botmonster.com/ai/can-inkling-2-mini-replace-qwen-27b-for-local-coding/); the
  [Reddit thread](https://www.reddit.com/r/LocalLLaMA/comments/1y2qf66/inkling_2_mini_on_agentic_coding_and_translation/)
  could not be fetched.

### Inferences
- The most decisive independent evidence comes from the Harness Leaderboard, because harness is held fixed per comparison.
  Qwen4-35B-A3B at *high* effort beats Inkling 2 Mini at *max* effort by about 15 points on the median harness. It also
  beats Inkling under each of the 20 harnesses: Qwen4's worst harness (48.3%) is about level with Inkling's best (48.5%).
  This supports, from a third party, the gap shown on Qwen's own chart.
- On AA, Nanbeige4.3-33B leads the class on Terminal-Bench 4.1 (29.3 vs Qwen4's 21.2), but it was not in the Harness
  Leaderboard. Its standing in other harnesses is unknown.
- AA's agentic-API evals are the closest independent proxy for a tool-API agent like a KiCad driver. AutomationBench is led by
  Qwen4 (57.9), then Nanbeige (53.1), Qwen3.8 (48.2) and Inkling (41.8). EnterpriseOps-Gym is led by Qwen3.8 (44.2) and Inkling (42.0).
  The rest of the class is far behind: Gemma 4, Muse, Nemotron 3.5 Lightning, North, Devstral and gpt-oss-20b all score at or
  below 6.8 on AutomationBench.
- Harness choice matters about as much as model choice inside one tier. Inkling's TB2.1 ranges from 25.3% to 55.2%
  across harnesses. For the Pi harness specifically, Qwen4 ranked 17th of 20 and Inkling 10th of 20, both in group 2,
  i.e. statistically behind the leading group.

### Gaps
- No independent same-harness measurement for KAT-Coder-V2.5-Dev, Laguna XS.2 / XS 2.1, LFM2.5-24B-A2B, Ornith 1.5,
  flint-v1.1, Xing 4.0, GigaChat 4, Raon-1-mini or Qwen-AgentWorld. None is on AA or the Harness Leaderboard; flint v1.0 is
  on the Harness Leaderboard, v1.1 is not.
- Not checked for budget reasons: OpenHands Index, LMArena / WebDev Arena, Vals.ai pages other than `/index`, and the τ-bench leaderboard (JS-rendered).
- The Harness Leaderboard's `n_infra` count (e.g. Inkling + Claude Code 209, flint + Pi 692) is not defined on the page I read.
  Whether it includes malformed tool calls is unknown.
- AA has no τ², τ-Banking or BFCL result for Qwen4-35B-A3B, Inkling 2 Mini or Nanbeige4.3-33B.

## 3. What do the vendor cards report for the remaining in-class models (harness named per number)?

### Takeaway
Most vendor coding numbers are SWE-bench Verified or Terminal-Bench 2.x under each vendor's own harness, so they cannot be
compared across vendors. A few cards do run several models in one harness. NVIDIA's NeMo Gym table, KAT's
Terminus-2/Claude Code runs, Nanbeige's mini-swe-agent and Terminus 2 runs, and LiquidAI's vLLM tool suite are the useful
ones. Most April–October cards compare against Qwen3.6-35B-A3B, and in their own runs Qwen3.6 usually comes out ahead.
It wins outright against Nemotron 3.5 Lightning (except on IFBench), Laguna and North. KAT-Coder (a Qwen3.6 fine-tune) and
Ornith beat it across the board. Xing beats it only on TB2.1. GigaChat 4 beats it on SWE-V and BFCL but loses on TB2.1 and τ.
LFM2.5 beats it on tool-use suites but loses on SWE-V. Nanbeige compares against Qwen3.8-27B instead, and beats it on most rows.

### Cited Findings
All [card] unless noted.
- **NVIDIA Nemotron 3.5 Lightning 30B-A3B** (release date 08/11/2026). The card says "measured by NVIDIA under a consistent harness (NeMo Gym / Nemo Evaluator SDK)".
  Columns are Lightning / Qwen3.6-35B-A3B / Gemma 4 26B-A4B / Nemotron 3 Nano / Nemotron 3 Super / GPT-OSS-20B:
  SWE-bench Verified 51.56 / 70.12 / 57.40 / 34.08 / 63.08 / 52.44; Terminal-Bench 2.1 24.58 / 44.38 / 37.22 / 8.29 /
  39.61 / 15.17; τ³-bench (Banking) 9.28 / 10.52 / 14.02 / 7.01 / 12.37 / –; BrowseComp 36.97 / 48.74 / 26.30 / 13.74 / 22.77 / –;
  IFBench (loose) 71.88 / 63.71 / 77.25 / 72.17 / 71.92 / 68.50. Its own harness-level chart, "unmodified harness system
  prompts", gives SWE-bench Verified OpenCode 60.0, Copilot 58.4, Claude 57.4, Pi 54.5, mini-SWE 50.7, OpenHands 48.7,
  Hermes 45.7 and Codex 11.0. Terminal-Bench 2.1 gives mini-SWE 29.7, OpenCode 29.1, Claude 29.0, Copilot 27.0, OpenHands 26.1,
  Hermes 25.8, Pi 24.5 and Codex 2.9. —
  [card](https://huggingface.co/nvidia/NVIDIA-Nemotron-3.5-Lightning-30B-A3B-BF16),
  [chart](https://huggingface.co/nvidia/NVIDIA-Nemotron-3.5-Lightning-30B-A3B-BF16/resolve/main/agentic_coding_benchmarks.png)
- **KAT-Coder-V2.5-Dev** (a fine-tune of Qwen3.6-35B-A3B). All columns are its own runs. Terminal-Bench 2.1 uses "agent=terminus-2 /
  claude_code, pass@k=1, temperature=0.7, top_p=1.0, 256k ctx". Results: SWE-bench Verified 69.40 (Qwen3.6-35B-A3B 64.40, Gemma4-31B 60.60,
  Qwen3.5-27B 68.60); SWE-bench Pro 45.96; TB2.1 41.02 average (Terminus-2 32.60 / Claude Code 49.44), against Qwen3.6-35B-A3B
  32.02 (34.83 / 29.20). The card notes its own Qwen3.6 SWE numbers are about 10 pp below Qwen's official results, attributing
  this to "the harness version and some optimizations made to the test sets by the Qwen team". —
  [card](https://huggingface.co/Kwaipilot/KAT-Coder-V2.5-Dev)
- **Poolside Laguna XS.2** (Harbor Framework with poolside's `pool` agent harness, maximum 500 steps, temperature 0.7, top_k 20):
  SWE-bench Verified 69.9%, Multilingual 57.7%, SWE-bench Pro 46.3%, Terminal-Bench 2.0 35.7%. Comparison
  columns come from other vendors' published scores (e.g. Qwen3.6-35B-A3B 73.4 / 67.2 / 49.5 / 51.5). **Laguna XS 2.1**
  (same harness, temperature 1.0): 70.9% / 63.1% / 47.6% / 37.5%. — [XS.2 card](https://huggingface.co/poolside/Laguna-XS.2),
  [XS 2.1 card](https://huggingface.co/poolside/Laguna-XS-2.1)
- **Cohere North-Mini-Code-1.0**: SWE-bench via "Swe-Agent harness v1.1.0"; Terminal-Bench v2 via "a simple ReAct
  harness employing a single terminal-use tool based on Harbor's Tmux session"; 3 seeds. Results: Terminal-Bench v2 36.0,
  Terminal-Bench Hard 31.1, SWE-bench Verified 67.6, SWE-bench Pro 40.2, LiveCodeBench v6 70.3. Competitor numbers are
  "publicly reported ... or the Artificial Analysis Intelligence Index"; in that table Gemma4 26B-A4B shows SWE-V 17.4 and
  Devstral Small 2 shows 68.2. — [card](https://huggingface.co/CohereLabs/North-Mini-Code-1.0),
  [chart](https://cdn-uploads.huggingface.co/production/uploads/62668f725fb8d521d94d8451/xR7kZ3X9RKEZrbgD6hpG1.png)
- **Mistral Devstral Small 2** (24B dense, 256k context): SWE-bench Verified 68.0%, Multilingual 55.7%, Terminal Bench 2 22.5%. No harness is
  named for these numbers; the card lists Claude Code, OpenHands and SWE Agent as supported scaffolds. —
  [card](https://huggingface.co/mistralai/Devstral-Small-2-24B-Instruct-2512)
- **Z.ai GLM-4.7-Flash**: SWE-bench Verified 59.2, τ²-Bench 79.5, BrowseComp 42.8, LCB v6 64.0 (against GPT-OSS-20B at 34.0 / 47.7
  / 28.3 / 61.0). No harness is named. — [card](https://huggingface.co/zai-org/GLM-4.7-Flash)
- **LG EXAONE-4.5-33B** (dense, reasoning): τ²-Bench Retail 77.9, Airline 56.5, Telecom 73.0; IFBench 62.6; LCB v6 81.4.
  It is mainly a VLM card and reports no agentic coding numbers. AA lists its licence as "EXAONE AI Model License Agreement 1.2 - NC". —
  [card](https://huggingface.co/LGAI-EXAONE/EXAONE-4.5-33B), [AA](https://artificialanalysis.ai/models/exaone-4-5-33b)
- **IBM Granite-4.2-30B** (dense; columns 3B / 8B / 30B Dense): SWE-bench Verified 57, SWE-bench Pro 33.29,
  Terminal-Bench 2.1 29.24, τ³-bench 68.05, BFCL (v4) 61.39. No harness is named for these rows; the card documents OpenCode use. —
  [card](https://huggingface.co/ibm-granite/granite-4.2-30b)
- **LiquidAI LFM2.5-24B-A2B**. All four models were run by LiquidAI "with vLLM" under stated settings, e.g. BFCLv4 at temperature 0.001,
  τ³-Bench Banking with the GPT-5.2 user model. Columns are LFM2.5 / Qwen3.6-35B-A3B / Gemma-4-26B-A4B / Nemotron-3.5-Lightning:
  AutomationBench 27.69 / 8.72 / 5.46 / 2.61; BFCLv4 65.01 / 65.00 / 57.09 / 53.78; ToolSandbox 80.71 / 75.02 / 72.09 /
  75.13; τ³-Bench Banking 8.04 / 7.63 / 4.54 / 7.01; IFBench 74.69 / 64.21 / 47.44 / 71.67; SWE-Bench Verified (OpenCode)
  51.00 / 66.20 / 25.80 / 53.40. Post-training included "agentic reinforcement learning inside popular agent harnesses
  (OpenClaw, Hermes Agent, Pi, OpenCode)". — [card](https://huggingface.co/LiquidAI/LFM2.5-24B-A2B)
- **Nanbeige4.3-33B**: "For each benchmark, we use the same inference hyperparameters and harness across models", all
  at the highest thinking effort. Columns are Nanbeige / Qwen3.8-27B / Muse-Glimmer-30B / Gemma4-31B: TB2.1 (Terminus 2) 80.9 /
  73.0 / 61.8 / 47.2; TB4.0 (mini-swe-agent v2.4.6) 23.8 / 6.3 / 1.6 / 0.0; DeepSWE (mini-swe-agent v2.4.6) 65.5 / 42.5 /
  4.4 / 2.7; SWE-Bench Pro 60.3 / 61.7 / 51.2 / 36.9; NL2Repo (Claude Code) 53.0 / 48.3 / 27.4 / 33.8; Toolathlon-Verified
  70.4 / 68.5 / 47.2 / 27.8; Tau3-Bench 48.8 / 48.5 / 33.7 / 18.6; Claw-Eval pass^3 78.3 / 75.2 / 57.3 / 44.2;
  AutomationBench 54.2 / 38.3 / 15.2 / 9.7. — [card](https://huggingface.co/Nanbeige/Nanbeige4.3-33B)
- **Ornith-1.5-35B-A3B**: TB2.1 67.8 (Harbor/Terminus-2, 5 runs) and 68.5 (Claude Code 2.1.126); SWE-bench Verified
  79 and Pro 59.6 (OpenHands, git history removed, network off); MCP-Atlas 70.2; Toolathlon-Verified 48.7; DeepSWE 22 (Claude Code).
  On its own runs Qwen3.6-35B-A3B scores TB2.1 52.5 / 49.2 and SWE-V 73.4. Ornith-1.0 "was developed on top of Qwen3.5 and Gemma4".
  — [card](https://huggingface.co/ornith-ai/Ornith-1.5-35B-A3B)
- **flint-v1.1**: TB2.1 64.5% (Terminus 2, "counting solutions obtained through web retrieval as unsuccessful"), SWE-bench
  Verified 76.6% (mini-swe-agent), MCP-Atlas 66.8% (filtered 407/500 subset). Across six harnesses (Pi, mini-SWE-agent
  with default and with renamed tool arguments, Claude Code, Cline, Codex; 200 tasks each) it solves 91.0–93.5% with
  "unexecutable tool-call errors" of ≤0.4%. Flint v1.0 had 75.7% tool-call errors under renamed arguments and 78.0% in Claude Code. —
  [card](https://huggingface.co/RecursiveSI/flint-v1.1),
  [chart](https://huggingface.co/RecursiveSI/flint-v1.1/resolve/main/assets/flint_1.1_tool_calling.png)
- **Xing4.0-29B-A4B**: SWE-bench Verified 75.0 (SWE-agent, 210K context), TB2.1 57.5 (terminus-2, 3 runs), Tau3-Bench 64.63;
  on its runs Qwen3.6-35B-A3B scores 76.0 / 51.5 / 67.20. — [card](https://huggingface.co/XingChen-AGI/Xing4.0-29B-A4B)
- **GigaChat4-37B-A4B** (non-commercial): SWE-bench Verified 70.80, TB2.1 39.33, BFCL (overall) 72.00, τ²-Bench (mean@3)
  73.00, τ³-Bench 57.00. On its runs Qwen3.6-35B-A3B scores 67.80 / 49.40 / 67.00 / 80.00 / 63.30. —
  [card](https://huggingface.co/ai-sage/GigaChat4-37B-A4B)
- **Qwen-AgentWorld-35B-A3B** scores 56.39 overall on its seven-domain table (MCP 64.79, Terminal 53.96, SWE 65.63). On the same table
  Qwen3.5-35B-A3B scores 47.73 and Claude Opus 4.6 scores 57.80. — [card](https://huggingface.co/Qwen/Qwen-AgentWorld-35B-A3B)
- **Gemma 4 31B** (own card): Tau2 (average over 3) 76.9%, LiveCodeBench v6 80.0%. — [card](https://huggingface.co/google/gemma-4-31B-it)

### Inferences
- The vendor tables agree with the independent data on one point: Qwen3.6-35B-A3B was the bar every April–August
  release measured itself against, and few cleared it. Laguna, North, Nemotron 3.5 Lightning, GigaChat 4 and Xing all trail it
  or roughly tie it on their own runs. The same tables say nothing about Qwen3.8-27B or Qwen4-35B-A3B, which were released later.
- Granite 4.2 30B (BFCL v4 61.39) and LFM2.5-24B-A2B (BFCLv4 65.01) are the only in-class models with BFCL v4 numbers. Both are vendor-run,
  and BFCL's own board has no 2026 in-class entries.

### Gaps
- Vendor harness not named for Devstral Small 2, GLM-4.7-Flash or Granite 4.2.
- KAT, Laguna and North do not compare against Qwen3.8-27B or Qwen4-35B-A3B.

## 4. Is "Muse Glimmer 30B" (arXiv 2610.24628) real, and who published it?

### Takeaway
It is real and published by Meta. The arXiv paper exists, the weights are on Hugging Face under `meta-models`, and AA lists
the creator as Meta. Vendor numbers are strong, but independent results are weak (AA Index 6.3), and it collapses in mini-swe-agent.

### Cited Findings
- arXiv 2610.24628, "Muse Glimmer 30B: An On-Device Agentic Model", submitted 17 Oct 2026 with 329 authors (including Rob
  Fergus, Yoram Bachrach, Timothée Darcet and Can Balioglu). The abstract says: "open-source 30B parameter causal language model with perception
  encoder, purpose-built for autonomous agentic tasks on consumer hardware ... quantized to approximately 4-bit ...
  Apache 2.0". [card] — [arXiv](https://arxiv.org/abs/2610.24628)
- The weights are at `meta-models/Muse-Glimmer-30B` (HF created 2026-08-09; 29.8B). The card states training data includes
  "information from Meta's products and services". AA lists the creator as "Meta". [card] / [independent] —
  [HF](https://huggingface.co/meta-models/Muse-Glimmer-30B), [AA](https://artificialanalysis.ai/models/muse-glimmer)
- Independent results: AA Index 6.31, TB4.1 0.5%, AutomationBench 6.8%, τ-Banking 23.5%, TB2.1 51.7%. Third-party
  mini-swe-agent runs give DeepSWE 4.4% on both the Inkling and Nanbeige cards. The UE MCP test saw "Repeatedly failed camera-placement calls". [independent] /
  [card] — [AA](https://artificialanalysis.ai/models/muse-glimmer),
  [UE forum](https://forums.unrealengine.com/t/local-llms-i-ve-tested-for-unreal-engine-5-8-epic-mcp/2763362)

### Inferences
- The earlier list was wrong to call it unattributed. Its strong vendor tool-use claim (MCP Atlas 75.5) is not borne out by
  AA's agentic evals or the one MCP field test.

### Gaps
- No independent MCP-Atlas run for Muse Glimmer.

## 5. Provisional ranking for (a) coding agents, (b) structured tool use, (c) local speed / VRAM, and what is superseded

### Takeaway
(a) Coding agents: Qwen4-35B-A3B first, then Nanbeige4.3-33B, then Inkling 2 Mini and Qwen3.8-27B.
(b) Structured tool APIs: Qwen4-35B-A3B and Qwen3.8-27B lead, followed by Nanbeige4.3-33B and then Inkling 2 Mini. Qwen3.8-27B
holds the only independent τ-family result among the leaders.
(c) Local speed: the few-active-parameter MoEs win. Inkling 2 Mini is the leader with the smallest footprint. Qwen4-35B-A3B
is the strongest model but needs ~40 GB GPU (FP8) plus ~20 GB host RAM. Dense Qwen3.8-27B and Nanbeige4.3-33B are capable but slow.
Every item on the earlier list is superseded on capability. Several of them are still their vendor's newest release in the class.

### Cited Findings
**Evidence behind (a) coding agents**
1. **Qwen4-35B-A3B** — Harness Leaderboard median 58.4% across 20 harnesses (best 62.1%, Claude Code); AA Index 24.7
   (top of 4–40B); AA TB4.1 21.2, FrontierCode 16.1 (both highest in class except Nanbeige's TB4.1). [independent] —
   [Harness LB](https://huggingface.co/spaces/harness-hub/harness-leaderboard),
   [AA](https://artificialanalysis.ai/models/qwen4-35b-a3b)
2. **Nanbeige4.3-33B** — AA Index 20.4; AA TB4.1 29.3 (highest in class); FrontierCode 10.7. Vendor same-harness
   results: DeepSWE 65.5 and TB2.1 80.9. It is not on the Harness Leaderboard. [independent] / [card] —
   [AA](https://artificialanalysis.ai/models/nanbeige4-3-33b), [card](https://huggingface.co/Nanbeige/Nanbeige4.3-33B)
3. **Inkling 2 Mini** — Harness Leaderboard median 43.7% at max effort (best 48.5%, OpenCode); AA Index 20.1; TB4.1 5.6;
   FrontierCode 15.1. One community report says it is reluctant to edit. [independent] / [unverified]
4. **Qwen3.8-27B** — AA Index 20.1; AA TB2.1 79.8 (highest AA TB2.1 in class); TB4.1 5.6; dense, and AA marks it
   deprecated. [independent]
5. Next tier, mostly on vendor evidence only. Ornith-1.5-35B-A3B: TB2.1 67.8/68.5 and SWE-V 79 [card], and "best
   judgment ... impractically slow" in the UE test [independent]. flint-v1.1: TB2.1 64.5 [card], but v1.0 has a Harness LB median of
   23.7% [independent]. Xing4.0: TB2.1 57.5 [card]. K2-Horizon-MoVA: AA TB2.1 56.6, Index 13.8 [independent]. KAT-Coder-V2.5-Dev:
   SWE-V 69.4 [card]. Laguna XS 2.1: SWE-V 70.9, TB2.0 37.5 [card]. Qwen3.6-27B: AA TB2.1 60.7, TB-Hard 34.8
   [independent].
6. Weak on independent data: North Mini Code (AA Index 3.4), Gemma 4 31B (4.4; DeepSWE 0.3% in mini-swe-agent per
   the Inkling card), Nemotron 3.5 Lightning (5.5; TB2.1 24.3), Devstral Small 2 (AA TB2.1 29.6), GLM-4.7-Flash (AA
   TB-Hard 22.0) and gpt-oss-20b (AA TB2.1 13.9). [independent]

**Evidence behind (b) structured tool use** (closest proxies for a KiCad tool-API agent)
1. **Qwen4-35B-A3B** — AA AutomationBench 57.9 (best in class) and AA-Briefcase 1490 [independent]. Its vLLM, SGLang and llama.cpp
   parsers ship on day 0 (`qwen4`) [card]. No τ, BFCL or MCP-Atlas number exists anywhere for it.
2. **Qwen3.8-27B** — AA τ-Banking 48.0 (best measured in class), EnterpriseOps-Gym 44.2 (best) and AutomationBench 48.2
   [independent]. MCP Atlas 77.3 in Thinking Machines' run [card]. In the UE MCP test its tool loop was "workable" but slow [independent].
3. **Nanbeige4.3-33B** — AA AutomationBench 53.1 [independent]. Vendor same-harness results: Toolathlon-Verified 70.4, Tau3 48.8 and
   Claw-Eval pass^3 78.3 [card]. Uses the standard `qwen3_coder` parser with an XML tool format [card].
4. **Inkling 2 Mini** — AA AutomationBench 41.8, EnterpriseOps 42.0 [independent]. Vendor MCP Atlas 82.7 (highest
   claimed) and the lowest "Destructive actions" rate on Thinking Machines' internal eval (10.2% vs Qwen3.8-27B 35.2%) [card].
   It needs a new parser (`inkling2`) from an SGLang PR build [card].
5. Older or vendor-only. GLM-4.7-Flash τ² 98.8, Qwen3.6-35B-A3B 95.3 and Qwen3.6-27B 94.2 are AA's older τ² eval, which
   newer models were not run on [independent]. LFM2.5-24B-A2B: BFCLv4 65.0 and ToolSandbox 80.7, with RL training inside Pi, OpenCode,
   Hermes and OpenClaw [card]. GigaChat4: BFCL 72.0, τ² 73.0, but a non-commercial licence [card]. flint-v1.1: ≤0.4% unexecutable
   tool calls across six harnesses [card].

**Evidence behind (c) local speed / VRAM**
- **Inkling 2 Mini**: 3.4B active but 5.4B effective ("compute per token is higher than the active-parameter count alone
  suggests"); weights ~18 GB; one RTX 5090 at TP1 with context capped at 64K; "Support for looped models in local runtimes
  is new". [card] — [card](https://huggingface.co/thinkingmachines/Inkling-2-Mini),
  [SGLang](https://docs.sglang.io/cookbook/autoregressive/ThinkingMachines/Inkling-2-Mini)
- **Qwen4-35B-A3B**: 3B active; FP8 needs 39.7 GB GPU plus 20.5 GB host RAM (n-gram table); GGUF Q4_K_M / Q6_K / Q8_0 on day 0
  with MTP (+22% on an Apple M5 at Q4); H200 BF16 runs about 330 tok/s single-request. [card] —
  [vLLM](https://recipes.vllm.ai/Qwen/Qwen4-35B-A3B), [HF blog](https://huggingface.co/blog/qwen4). One social post claims
  173 tok/s at UD-Q4_K_XL in llama.cpp on unstated hardware. [unverified] (search snippet of an X post)
- **LFM2.5-24B-A2B**: 2B active, with GGUF and MLX 4-bit builds [card]. **flint-v1.1**: about 2.5B active, losing 1.2 points
  under simulated NVFP4 [card]. **Laguna XS 2.1**: "compact enough to run on a Mac with 36 GB of RAM" [card].
  **Raon-1-mini**: "NVFP4 enabling inference with a full 256K context on 20 GiB of VRAM" [card].
- **Dense models**: Qwen3.8-27B ran at about 10.5 tok/s (Q6_K) in the UE test [independent]. Muse Glimmer claims 74.9 → 233.4
  tok/s on an RTX 5090 with its DFlash drafter, and a 17 GB quant for 24 GB VRAM [card].

**What the earlier list got wrong and what replaces each item**
- Gemma 4 31B / 26B-A4B (repos 2026-03-11): still Google's newest general Gemma in class, but AA Index 4.4 / 4.0 against
  20–24.7 for the leaders. **Superseded by** Qwen4-35B-A3B, Qwen3.8-27B, Inkling 2 Mini and Nanbeige4.3-33B. [independent]
- Devstral Small 2 (2025-11-28): still Mistral's newest in class. AA TB2.1 29.6, TB-Hard 16.7. **Superseded** for coding by
  the same four, and on vendor numbers by Laguna XS 2.1 and KAT-Coder-V2.5-Dev. [independent] / [card]
- GLM-4.7-Flash (2026-01-19): still Z.ai's newest in class. Strong on AA's old τ² (98.8) but never run on AA's v5 agentic evals.
  **Superseded** on all current independent measures, since it has none. [independent]
- Nemotron 3 Nano 30B-A3B: **superseded within NVIDIA** by Nemotron 3.5 Lightning 30B-A3B (2026-08-01). Lightning is itself
  weak (AA Index 5.5). [independent]
- GPT-OSS-20B: OpenAI has released no newer open chat model. AA TB2.1 13.9, AutomationBench 0.2. **Superseded.** [independent]
- Qwen3.6-27B / 35B-A3B: **superseded by** Qwen3.8-27B (2026-08-05) and Qwen4-35B-A3B (2026-12-03). [card]
- "Muse Glimmer 30B (unattributed)": **real, Meta**, but weak in independent tests. See section 4.

### Inferences
- **(a) Coding agents:** 1. Qwen4-35B-A3B. 2. Nanbeige4.3-33B (provisional: strong on AA, absent from the harness sweep). 3. Inkling 2 Mini.
  4. Qwen3.8-27B. 3 and 4 are close and their order depends on the evidence used.
- **(b) Structured tool APIs, for a KiCad driver:** 1. Qwen4-35B-A3B (best AutomationBench; mature parsers). 2. Qwen3.8-27B (best
  τ-Banking and EnterpriseOps; slow). 3. Nanbeige4.3-33B. 4. Inkling 2 Mini (best vendor MCP Atlas and safety numbers, but a young
  parser and reported hesitancy). None of these has an independent BFCL or MCP-Atlas number, so a small in-house tool-call trial on
  the real KiCad tool schema is the only way to settle the order.
- **(c) Local speed / VRAM:** 1. Inkling 2 Mini (~18 GB, one 32 GB GPU, though its compute is that of ~5.4B active).
  2. Qwen4-35B-A3B (3B active, but ~40 GB GPU + ~20 GB RAM at FP8, and no published GGUF sizes). 3. The 3B-active 30–35B MoEs
  (Laguna XS 2.1, KAT-Coder, Nemotron 3.5 Lightning, North) and LFM2.5-24B-A2B (2B active), which are fast but weaker.
  Last, dense Qwen3.8-27B, Nanbeige4.3-33B and Muse Glimmer.
- For a Pi-based harness: the Harness Leaderboard places Pi 1.2.0 in the second statistical group for both Qwen4 and
  Inkling. A harness swap alone moved Qwen4 by 8 points (53.8% → 62.1%).

### Gaps (consolidated list of what remains unknown)
1. Independent BFCL v4, τ²/τ³ or MCP-Atlas results for Qwen4-35B-A3B, Inkling 2 Mini and Nanbeige4.3-33B. BFCL's board was last
   updated 2026-04-12, and AA did not run τ on these models.
2. Independent results of any kind for KAT-Coder-V2.5-Dev, Laguna XS.2 / XS 2.1, LFM2.5-24B-A2B, Ornith 1.5, flint-v1.1,
   Xing 4.0, GigaChat 4, Raon-1-mini, Qwen-AgentWorld, Arete-27B and LAR-27B.
3. Nanbeige4.3-33B's architecture and active parameters, and its local speed.
4. Measured local tokens/s on consumer GPUs for Qwen4-35B-A3B and Inkling 2 Mini. Only datacentre figures and one
   unverified social post exist. GGUF sizes for Qwen4 are also unknown.
5. Whether Qwen4's compatibility Jinja template, which can yield different token IDs, degrades tool calling in llama.cpp or Ollama.
6. The meaning of the Harness Leaderboard's `n_infra` count, and whether tool-call format errors are part of it.
7. Not consulted for budget reasons: OpenHands Index, LMArena / WebDev Arena, Vals.ai model pages, and the taubench.com leaderboard
   (JS-rendered). Reddit could not be fetched directly.
