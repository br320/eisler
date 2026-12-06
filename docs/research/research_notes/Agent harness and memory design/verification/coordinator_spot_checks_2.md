# Coordinator spot-checks, round 2 (2026-12-06)

## PCBWorld (arXiv 2607.05915v4) — confirms the hardware fact-checker's correction

Read from https://arxiv.org/html/2607.05915v4:
- Metric: "We use Clean Pass (CP) as the primary metric. CP counts a board as successful only if the selected
  rollout achieves full connectivity with zero DRVs." Protocol: "For each board we draw five rollouts and select the
  single rollout with the largest potential gain … We write @5 for this best-of-five protocol, the default for all
  reported metrics."
- Splits: D3-A (Small) 2–13 nets, 6–31 pads, 2–4 layers, 100 test boards; D3-B (Medium) 5–42 nets, 31–100 pads,
  2–4 layers, 287 boards ("capped at ten boards" for LLM evaluation); D3-C (Large) 101–2,103 pads, 2–8 layers.
- Mode ablation (GPT-5.4, D3-A): interactive CP 0.65 / routability 0.91 / DRV 1.31; plan-and-execute 0.19 / 0.81 /
  16.28; engine-free 0.02 / 0.55 / 34.58.
- Backbone table, D3-B (Medium) Clean Pass: GPT-5.4 0.00 (routability 0.62), GPT-5.4-mini 0.00, GPT-5.4-nano 0.00,
  Qwen3.5-397B 0.00. Non-LLM baselines on D3-B: Freerouting 0.78, KiCadRoutingTools 0.20, OrthoRoute 0.00; the
  paper's RL-trained PPO router 0.45.
- So: "0.65" is clean pass on SMALL boards, best of five; every LLM scored 0.00 clean pass on MEDIUM 2–4 layer boards.

## harness_landscape_2026.md — surprising claims, all CONFIRMED at primary source

| Claim | Source text found |
|---|---|
| Claude Code auto-compacts near 400K on 1M-context models | raw.githubusercontent.com/anthropics/claude-code/main/CHANGELOG.md line 570: "Changed auto-compact's per-model auto setting to near 400K on most current 1M models" |
| Gemini CLI replaced by Antigravity CLI for unpaid / Google One users, 2026-06-18 | geminicli.com/docs/changelogs/: "Unpaid tier and Google One users: Gemini CLI was replaced by Antigravity CLI on June 18th, 2026." |
| Roo Code archived 2026-05-15 | github.com/RooCodeInc/Roo-Code: "This repository was archived by the owner on May 15, 2026. It is now read-only." |
| Cloudflare ships pi-durable as "Pi harness", pinned ~1.6.1; no built-in approval step | developers.cloudflare.com/agents/harnesses/pi/: "The Pi packages are optional peer dependencies of agents, at ~1.6.1." / "PiHarness has no built-in approval step for tool calls." |
| Cursor changelog reads "Cursor is now Grok Build" | cursor.com/changelog page header: "Cursor is now Grok Build" |

## AGENTS.md study (arXiv 2602.11988) — confirms the memory fact-checker's correction

arxiv.org/abs/2602.11988 lists v1 (2026-02-12), v2 (2026-06-23), v3 (2026-09-29). The current abstract: "providing
context files does not generally improve task success rates, while increasing inference cost by over 20% on average.
This observation holds across different LLMs, coding agents, and for both LLM-generated and developer-committed
context files." The earlier claim that context files *lower* success (v1) and that it was an "ICLR 2026 oral" must not
be repeated; per the fact-checker it is an ICLR 2026 workshop poster.

## Harness-format gap example (arXiv 2604.00362, "In harmony with gpt-oss") — replaces the weak GPT-OSS 60.7 vs 34.0 example

arxiv.org/html/2604.00362: "the harness alone can shift scores by tens of percentage points. Devstral Small 2 scores
68% under its vendor harness but only 56.4% under the open-source harness on the official SWE leaderboard. For
gpt-oss-120b, the gap is even wider: 62.4% published versus 26% on the leaderboard." Its Table 1 lists gpt-oss-20b at
60.7% published vs 26% on the SWE leaderboard. The authors' HarmonyAgent runs the model in its native format,
"bypassing the lossy Chat Completions conversion", and reproduces 60.4% on SWE-bench Verified HIGH (95% CI
56.2–64.8%; published 60.7%) and 53.3% MEDIUM (published 53.2%). Use this as the primary harness-format example; do
not use the "60.7 vs 34.0" pair from the Z.ai/NVIDIA tables (probably one reused number, per the fact-checker).

## Qwen Code loop-detection removal — confirms the Qwen fact-checker's correction

Read from the qwen-code clone at commit ca374af, `docs/design/2026-11-25-remove-loop-detection.md` (status:
implemented): "A stop is costly in unattended runs, where it ends the task. On the Harness Leaderboard (Qwen Code
0.25.2, which still stopped), 31 of 50 sampled failed Flint DeepSWE trials ended on the loop guard. On one of those
tasks, a harness without a loop guard saw the model repeat an invalid edit call 102 times and then recover for 116 more
calls. v0.26.0 already changed the default to reminders (#15016); this proposal goes further and removes the
judgments, for simplicity. No measurement shows that reminders hurt. The reason to drop them is the code and the
misjudgment surface they carry, not their effect."
- Correct framing: hard stops → reminders (v0.26.0) because stops ended unattended runs (Flint is a model); reminders →
  removed (2026-11-25) for code simplicity, not because of a measured harm. Kept: an opt-in `model.maxToolCallsPerTurn`
  hard cap (no default), the provider duplicate-call-id breaker, and hooks (`PreToolUse` can remind/deny/stop) as the
  extension point for anyone who wants a guard.
- Same doc's survey (via Harness Lens): Claude Code, Codex, Pi, Kimi Code and mini-swe-agent list no loop detector;
  DeepSeek Harness only reminds (3, 5, 8 identical calls); OpenCode asks permission after 3 identical calls; Gemini CLI
  and OpenHands stop.
- Same doc: DashScope (Qwen's API) itself rejects histories with ~20–30 repeated identical failing tool calls with a
  400 "Repetitive tool calls detected" for the qwen3.6/3.7 families; qwen3.5-plus, qwen3.8, qwen4-max are not affected.

The Harness Leaderboard numbers in harness_landscape_2026.md come from a secondary write-up of v0.1.9 (dev.to). Prefer
the coordinator's direct read of the current page data (model_landscape_coordinator_check.md), which supersedes them.
