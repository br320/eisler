# Coordinator spot-check of model_landscape_dec_2026.md (2026-12-06)

The coordinator re-derived the headline claims of `model_landscape_dec_2026.md` from primary data, independently of
the researcher. Raw data was downloaded fresh and parsed with small scripts (not search results).

## Confirmed

| Claim in notes | Primary check | Verdict |
|---|---|---|
| Nanbeige/Nanbeige4.3-33B, 2026-10-24, 33.1B, Apache-2.0 | HF API `/api/models/Nanbeige/Nanbeige4.3-33B`: created 2026-10-24, safetensors 33.1B, apache-2.0 | CONFIRMED |
| Ornith-1.5-35B-A3B 2026-08-18 36.0B MIT; flint 2026-10-21 and flint-v1.1 2026-12-02 39.8B; Xing4.0-29B-A4B 2026-09-16; GigaChat4-37B-A4B 2026-11-20; Raon-1-mini 2026-11-24; K2-Horizon-MoVA-36B-A4B 2026-09-01 | HF API: dates as stated; sizes Ornith 36.0B, flint 39.8B, Xing 31.2B, GigaChat4 38.3B (licence "other"), Raon-1-mini 28.8B, K2-Horizon-MoVA 37.4B | CONFIRMED |
| Harness Leaderboard exists (HF Space harness-hub/harness-leaderboard), updated 2026-12-05 | HF API `/api/spaces/harness-hub/harness-leaderboard`: created 2026-10-15, lastModified 2026-12-05, public, 624 likes | CONFIRMED |
| Qwen4-35B-A3B-FP8 (high): median 58.4%, best 62.1% (Claude Code) across 20 harnesses | Leaderboard page-data JSON, macro = mean of Terminal-Bench 2.1 and DeepSWE pass rates: median 0.584, best claude-code 0.621 [CI 0.554–0.688] | CONFIRMED |
| Inkling 2 Mini (max): median 43.7%, best 48.5% (OpenCode), Pi 44.0% | median 0.437; opencode 0.485 [0.417–0.553]; pi 0.440 [0.372–0.508] | CONFIRMED |
| Qwen4 beats Inkling under all 20 harnesses | Per-harness comparison: Qwen4 lower than Inkling in none of 20 | CONFIRMED |
| Inkling TB 2.1 "falls to 50.2% in Pi 1.2.0, at most 55.2% under any harness" | pi tb2.1 0.502; best tb2.1 grok-build 0.552 | CONFIRMED |
| Qwen4 DeepSWE under Claude Code 61.0 | claude-code deep-swe 0.610 | CONFIRMED |
| AA Intelligence Index: Qwen4-35B-A3B 24.7, Nanbeige4.3-33B 20.4, Inkling 2 Mini 20.1, Qwen3.8-27B 20.1, Gemma 4 31B 4.4 | `intelligenceIndex` in each artificialanalysis.ai/models/<slug> page payload, next to that model's own slug/name: 24.71, 20.36, 20.13, 20.11, 4.38 | CONFIRMED |
| AA Intelligence Index: Muse Glimmer 6.3 (previously only as quoted on the Inkling 2 Mini card) | artificialanalysis.ai/models/muse-glimmer payload, slug `muse-glimmer`, name "Muse Glimmer": 6.31 (same extraction on the Gemma 4 31B page returns its known 4.38) | CONFIRMED |
| AA Intelligence Index for further in-class models (agent-reported values Nemotron 3.5 Lightning 5.5, Gemma 4 26B-A4B 4.0, North Mini Code 3.4) | Same extraction (value nearest after the model's own slug) on artificialanalysis.ai/models/<slug>: nemotron-3-5-lightning 5.53, gemma-4-26b-a4b 3.97, north-mini-code 3.37 | CONFIRMED |
| Devstral Small 2, GLM-4.7-Flash, gpt-oss-20b on AA | Pages exist (devstral-small-2, glm-4-7-flash, gpt-oss-20b) but the model's own entry has `intelligenceIndex: null`. A wider window picks up other models' values from comparison widgets, so only the nearest-slug reading is used. | NO CURRENT INDEX VALUE in AA page data (2026-12-06); do not quote an AA index for these three |
| Qwen4 FP8 needs 39.7 GB GPU + 20.5 GB host RAM for the n-gram table | recipes.vllm.ai/Qwen/Qwen4-35B-A3B: "GPU-resident weights take 39.7 GB (FP8) or 72.7 GB (BF16). Host memory: 20.5 GB (FP8) or 41 GB (BF16) for the N-gram table, which is offloaded to host RAM by default"; listed hardware starts at H100 / DGX Spark | CONFIRMED |

## Corrected

| Claim in notes | Finding |
|---|---|
| Qwen4 in Pi 1.2.0: 53.8%, "17th of 20" | Leaderboard macro for pi is 0.5375 (53.7–53.8% depending on rounding) and it ranks **19th of 20** by macro (only mistral-vibe, 0.483, is lower). The "17th" may come from a display grouping; do not cite it. |

## Additional findings from the same data (not in the notes)

- **Harness spread is within noise for Qwen4, but large for Inkling.** Qwen4: claude-code 0.621 [0.554–0.688],
  openhands-sdk 0.620, qwen-code 0.598 [0.530–0.665], mini-swe-agent 0.585, opencode 0.572, pi 0.538 [0.470–0.605];
  only mistral-vibe (0.483 [0.415–0.552]) is clearly lower than the best. Inkling 2 Mini: opencode 0.485
  [0.417–0.553] vs qwen-code 0.271 [0.211–0.331] and mistral-vibe 0.126 [0.080–0.173] — clearly separated.
- **Infrastructure failures signal harness/format mismatch.** Inkling 2 Mini: 209 infra failures in claude-code and
  186 in mistral-vibe (of ~800 trials), versus 0–11 for Qwen4 in the same harnesses.
- **Qwen Code and Qwen models:** for Qwen4-35B-A3B, Qwen Code (v0.25.2 on the board) is 6th of 20 at 0.598, not
  statistically different from the best (Claude Code 0.621). For Inkling 2 Mini, Qwen Code is 18th of 20 (0.271).
  So Qwen Code is a good harness for Qwen models but not uniquely the best, and a poor one for a non-Qwen model.
  The board used qwen-code 0.25.2; the current release is 0.29.5 (per the Qwen notes), so newer changes (e.g. the
  2026-11-25 loop-detector removal) are not reflected.
- **Rerun noise:** per-row `rerun_flip` (share of tasks whose outcome flips between reruns) is mostly 0.20–0.34;
  differences of a few points between harnesses are not meaningful.
- Board coverage (2026-12-05): Qwen/Qwen4-35B-A3B-FP8, thinkingmachines/Inkling-2-Mini, RecursiveSI/flint,
  ricursiveAI/Ripple-65B-Preview, zai-org/GLM-5.3-Flash, deepseek-ai/DeepSeek-V4.1-Flash. No Qwen3.8-27B, Nanbeige,
  Gemma 4 or Muse Glimmer rows.

Sources: https://huggingface.co/spaces/harness-hub/harness-leaderboard (data:
https://harness-hub-harness-leaderboard.hf.space/page-data/9c2b27006e5817aafb63.json),
https://artificialanalysis.ai/models/qwen4-35b-a3b (and /inkling-2-mini, /nanbeige4-3-33b, /qwen3-8-27b, /gemma-4-31b),
https://recipes.vllm.ai/Qwen/Qwen4-35B-A3B, Hugging Face model API.
