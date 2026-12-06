# Coordinator spot-check of small_model_harness_config_2026.md (2026-12-06)

Headline claims re-checked by the coordinator against freshly downloaded primary files.

| Claim in notes | Primary check | Verdict |
|---|---|---|
| Qwen3.8-27B's chat template raises an exception for any reasoning effort other than xhigh, medium or low, so a client sending "high" fails | `Qwen/Qwen3.8-27B` chat template, lines 47–49: `resolved_reasoning_effort = reasoning_effort\|default('xhigh')`; `if resolved_reasoning_effort not in ('xhigh', 'medium', 'low')` → `raise_exception('Unexpected reasoning effort ' ~ reasoning_effort ~ '. Supported types are xhigh (default), medium, and low.')` | CONFIRMED |
| Muse Glimmer's reasoning kwarg is `reasoning_strength`, not `reasoning_effort` | huggingface.co/meta-models/Muse-Glimmer-30B/raw/main/chat_template.jinja line 84: `set rs = reasoning_strength if reasoning_strength is defined and reasoning_strength else 'high'`, rendered as "Reasoning strength: <rs>." The template has no `reasoning_effort` or `enable_thinking`. | CONFIRMED. Consequence: a client sending `reasoning_effort` is silently ignored and the model runs at "high"; the value is not validated. |
| vLLM #72149: Qwen4 loops on tool calls at low/high effort; `none` finishes | api.github.com/repos/vllm-project/vllm/issues/72149: "[Bug]: Qwen4-35B-A3B-FP8 drops reasoning_tokens to 0 and enters infinite tool-call loop in multi-turn agentic workflows when reasoning_effort is low/high (works cleanly with reasoning_effort=none)". Open, created 2026-12-06T04:42Z, 1 comment. vLLM `0.35.0rc1.dev288` (a dev build), L40S, `--reasoning-parser qwen4 --tool-call-parser qwen4`. `none`: 17–20 turns, finishes. `low`: reasoning tokens only on the first 2 turns, then loops to the 170-turn / 12M-token budget. `thinking_token_budget=512` did not help. | CONFIRMED that the report exists and says this. It is ONE user's report, filed the day of this check, on a dev build, not confirmed by maintainers. The notes' line "Qwen4 #72149 shows that budgets do not cure the multi-turn collapse, so turn caps and loop detection are the primary guard" overstates it: say "one open, unconfirmed report". |
| "Harness fit can dominate": Gemma 4 31B 0.3% on DeepSWE in mini-swe-agent vs 46.1% SWE-bench Verified bash-only; Muse 4.4% vs 76.0% (Inkling card) | The numbers are on the Inkling 2 Mini card (rows "DeepSWE v1.1 / mini-swe-agent v2.4.6" and "SWEBench Verified / bash only"). But the two rows are different benchmarks, and mini-swe-agent is itself a bash-only harness. The same table shows Inkling 2 Mini at 71.6% on Terminal-Bench 2.1 vs 5.6% on Terminal Bench 4.0: the newer benchmarks are far harder for every model. | CORRECTED. Not clean harness-fit evidence; a competitor's run without details. Gemma's and Muse's disproportionate DeepSWE drop is a lead only. Use the Harness Leaderboard instead (same tasks, different harness): Inkling 2 Mini 48.5% (OpenCode) vs 12.6% (Mistral Vibe), 186 infra failures in Mistral Vibe (model_landscape_coordinator_check.md). The coordinator's own model_roster_verified.md had made the same mistake and was corrected the same day. |

## Reconciliation note for the report

- **Advisor pattern evidence is single-vendor and proprietary.** This file says the advisor pattern "has been measured
  only with Claude on both sides" (Anthropic's post); the small-model fact-check (small_model_harness_techniques_check.md)
  confirms ARIA's 44–81% recovered gap but notes it tested only proprietary Gemini models on 40–50-task sets. Both
  hold: no published result pairs an open 20–40B executor with a stronger advisor.
- **Loop detection:** this file recommends "turn caps and loop detection" as the primary guard for small models.
  Qwen Code removed its loop detectors on 2026-11-25 for simplicity, not because of a measured harm, keeping an opt-in
  per-turn tool-call cap and hooks (coordinator_spot_checks_2.md). Present both: the evidence that detectors help or
  hurt is thin either way; hard stops ended unattended runs on the Harness Leaderboard (31 of 50 sampled failed Flint
  DeepSWE trials).

Not re-checked by the coordinator: per-model parser flags and sampling values (from cards, tagged [card]); KV-per-token
figures (the subagent's own arithmetic from config.json, labelled as inferences); the 2026 technique papers in
sections 6–11; Unsloth, SGLang and llama.cpp issue states.
