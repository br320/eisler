# Fact check: `small_model_harness_techniques.md` (sections 2–7)

Checked 2026-12-06 by an adversarial verifier. Every verdict below rests on a page fetched in this session; nothing was
confirmed from memory. Section 1's model list was out of scope (superseded by `model_roster_verified.md`); five
section 1 figures that were fetched anyway are listed at the end as incidental findings.

Method: arXiv metadata from the export API and full text from `arxiv.org/html/<id>` (latest version as of today; several
papers have been revised since the notes were written: 2510.07248 v3, 2508.21433 v3, 2607.05915 v4, 2608.13959 v2,
2602.00510 v2, 2610.11482 v2). Hugging Face cards from `/raw/main/README.md`, GitHub READMEs raw, vendor pages with curl,
two pages with WebFetch (both re-checked against the raw HTML). Quotes are copied from the fetched text.

Verdicts: CONFIRMED, CORRECTED (the claim is wrong; correct value given), PARTLY (partly right, or right with a caveat that
changes how it should be used), NOT AT SOURCE (not at the cited source; one search made for the real source),
UNREACHABLE.

## Section 2: tool surface, formats, constrained decoding, edit formats, reasoning

| id | claim (short) | cited source | verdict | evidence quote or correction |
|---|---|---|---|---|
| S2-01 | PA-Tool adapts schemas, not weights; constrained generation substantially improves RoTBench by removing format errors | arXiv 2510.07248 | CONFIRMED | App. G.2: "constrained generation substantially improves RoTBench performance by eliminating format errors (e.g., Qwen2.5-7B single-turn tool selection: 49.5%→78.1%)". Models are SLMs ≤8B; paper is ACL 2026. |
| S2-02 | Enum restriction on tool names pushes the model to call a tool when it should abstain | arXiv 2510.07248 | CONFIRMED (source hedges) | "can even fall below Base on Reliability (e.g., Qwen2.5-3B: 83.6%→60.9%), likely because enum restrictions bias the model toward emitting a tool even when none is appropriate." |
| S2-03 | Cline "Use Compact Prompt" cuts the system prompt by ~90% | Cline docs; Cline blog | CONFIRMED (blog only) | Blog: "The compact prompt setting reduces the system prompt by 90% and is crucial for performance." The docs page recommends the setting but gives no percentage. |
| S2-04 | Cline: keep tasks focused; start a new task when context grows | Cline docs | CONFIRMED | "Enable Use Compact Prompt / Keep tasks focused (smaller context = faster responses) / Start a new task when context gets too large" |
| S2-05 | Compact prompt trade-off: reduced features and less nuanced answers | Cline blog | PARTLY | Features: "You trade some advanced features (MCP tools, Focus Chain) for this performance boost". "More nuanced" is tied to the 64 GB tier (8-bit model, compact prompts off), so it is confounded with quantisation. |
| S2-06 | mini-SWE-agent: bash only, no tool-calling API, linear history | mini-swe-agent README | CONFIRMED | "Does not have any tools other than bash — it doesn't even need to use the tool-calling interface of the LMs." / "Has a completely linear history". |
| S2-07 | Vals.ai lists its top SWE-bench Verified entry as running under mini-SWE-agent | vals.ai/benchmarks/swebench | PARTLY | Every entry uses it: "minimal bash-tool-only agent harness, mini-swe-agent, for all evaluations". Board is archived (updated 9/1/2026): "performance on this benchmark has saturated, we no longer run this benchmark on new model releases." |
| S2-08 | "Less is More": cutting the offered tool list improved success and latency on edge devices | arXiv 2411.15399 | CONFIRMED | "selectively reducing the number of tools available to LLMs significantly improves their function-calling performance, execution time, and power efficiency on edge devices." |
| S2-09 | CodeAct: up to 20% higher success than JSON/text actions, 17 LLMs | arXiv 2402.01030 | CONFIRMED | "Our extensive analysis of 17 LLMs on API-Bank and a newly curated benchmark shows that CodeAct outperforms widely used alternatives (up to 20% higher success rate)." |
| S2-10 | smolagents' CodeAgent builds on CodeAct | smolagents docs | CONFIRMED | Conceptual guide: "The figure below, taken from Executable Code Actions Elicit Better LLM Agents, illustrates some advantages of writing actions in code". |
| S2-11 | GPT-OSS "will not work correctly" outside harmony | HF card openai/gpt-oss-20b | CONFIRMED | "should only be used with the harmony format as it will not work correctly otherwise." |
| S2-12 | Gemma 4 uses dedicated control tokens for function calls | Layer3 (secondary) | CONFIRMED (primary) | The gemma-4-31B-it `chat_template.jinja` defines `<\|tool>`, `<\|tool_call>`, `<tool_call\|>`, `<\|tool_response>`. Card: "Native support for structured tool use". |
| S2-13 | Under a JSON-Schema constraint every open model's tool-invocation rate fell to zero; the automaton blocks the `<` of Qwen's `<tool_call>` | arXiv 2608.13959 | PARTLY (wrong primary source) | 2608.13959 only cites this. Primary is Li et al., arXiv 2606.25605, Table 7: "all tested open-weight models exhibited complete suppression under T2." (Qwen3.6-35B-A3B, Qwen3.5-122B/397B, Qwen3-VL-235B, GPT-OSS-20B, Nemotron 3 Super; GPT-5.4-mini unaffected). Cause is "at least partially attributable" to the mask, not proven. |
| S2-14 | 0.6B–4B models, 14 tasks, Outlines/XGrammar vs native: validity 78.6–92.9% → 100%; type coercion fixed; semantic failures not | arXiv 2609.23742 | CONFIRMED | "CD eliminates all structural failures across all models (schema validity: 78.6-92.9% to 100%)"; "instruction-semantic failures (e.g., multi-step function calling) remain CD-resistant." Five models, three families. |
| S2-15 | "Constraint Tax": hard tool-call schema kept validity at 100% but cut executable accuracy to 48.0% | arXiv 2605.26128 | CONFIRMED (scope caveat) | "Qwen2.5-1.5B achieves 91.5% executable accuracy with prompt-only JSON but only 48.0% under the same hard tool-call schema, while both modes are 100.0% schema-valid." Sub-3B models only; one calendar task, 200 examples. |
| S2-16 | Constraints hurt when they "convert visible format failures into valid wrong decisions" | arXiv 2605.26128 | CONFIRMED | "constraints help when they remove syntax failures without disrupting the task search; they hurt when they convert visible format failures into valid wrong decisions." |
| S2-17 | "Repair, Not Improvement": for checkpoints already emitting valid calls the schema changed BFCL AST accuracy by 0.0 points | arXiv 2608.13959 | NOT AT SOURCE (real source found) | Absent from 2608.13959 v1 and v2, which study tool-call abstention and report no BFCL AST figure. Real source is arXiv 2611.10845, a single-author book (Zenodo), ch. 19: "Where a checkpoint already emitted valid tool calls (Llama, Mistral at 1.0 format validity), the schema changed BFCL AST accuracy by 0.0 percentage points." Models: Llama-3.1-8B, Mistral-7B. |
| S2-18 | Gains come from repairing malformed output, not from better decisions | arXiv 2608.13959 | CONFIRMED | "What the restriction gives back is readable output, not judgment. Of the 698 abstentions it repairs, 545 had no readable answer at all". 0.6B–4B models, English and Korean. |
| S2-19 | JSONSchemaBench: coverage, efficiency, quality; frameworks differ widely in supported schema features | arXiv 2501.10868 | CONFIRMED | "Different engines exhibit varying levels of schema coverage"; closed APIs implement "only a subset of JSON Schema features that they can reliably support." |
| S2-20 | "Let Me Speak Freely?": JSON mode hurts reasoning vs free-form answers converted afterwards | arXiv 2408.02442 | CONFIRMED | "JSON-mode performs the worse in most case followed by FRI, NL to Format and Natural Language (NL)"; "stricter format constraints generally lead to greater performance degradation in reasoning tasks." |
| S2-21 | Aider gives weaker models "whole" and stronger models "diff" | Aider edit-formats page | NOT AT SOURCE | The page assigns no rule by model strength: "Aider is configured to use the optimal format for most popular, common models." A search pointed to aider.chat/docs/llms/editing-format.html ("lesser known models … whole"); that page returns HTTP 404. |
| S2-22 | GPT-4-Turbo-class models get "udiff" | Aider edit-formats page | CONFIRMED | "It was mainly used to the GPT-4 Turbo family of models, because it reduced their “lazy coding” tendencies." |
| S2-23 | Unified diffs made GPT-4 Turbo much less "lazy" on Aider's laziness benchmark | Aider unified-diffs post | CONFIRMED | "Unified diffs make GPT-4 Turbo 3X less lazy"; baseline "only scored 20%" with SEARCH/REPLACE; "unified diff edit format raised the score to 61%." |
| S2-24 | Architect/editor set a 2024 state-of-the-art score with a strong architect and cheaper editor | Aider architect post | CONFIRMED | "Using o1-preview as the Architect with either DeepSeek or o1-mini as the Editor produced the SOTA score of 85%." It used the "whole" edit format. |
| S2-25 | GLM-4.7-Flash "requires" Preserved Thinking for multi-turn agentic tasks | HF card zai-org/GLM-4.7-Flash | CONFIRMED (softer wording) | "For multi-turn agentic tasks (τ²-Bench and Terminal Bench 2), please turn on Preserved Thinking mode." An evaluation recommendation, not a stated hard requirement. |
| S2-26 | Gemma 4 keeps prior thinking only on tool-call turns | HF card google/gemma-4-31B-it | CONFIRMED | "Thoughts from previous model turns must *not be added* before the next user turn begins, with the exception of tool call turns where thinking content should be preserved." |
| S2-27 | GPT-OSS-20B SWE-bench Verified high 60.7 / medium 53.2 / low 37.4, "[fetched] HF card" | HF card | PARTLY (wrong source) | The HF card has no SWE-bench figures. OpenAI's model-card PDF, Table 3 (gpt-oss-20b low/medium/high): "SWE-Bench Verified … 37.4 53.2 60.7". Run on "a fixed subset of n=477 verified tasks". |
| S2-28 | "23 points between low and high effort" for GPT-OSS-20B | arithmetic on vendor table | CONFIRMED | 60.7 − 37.4 = 23.3 (vendor-run, n=477). |
| S2-29 | Takeaway: thinking helps "only if" reasoning is preserved across tool turns | GLM and Gemma cards | PARTLY | Vendors instruct preservation (GLM, Gemma 4; the Qwen3.6-27B card adds "Thinking Preservation"), but no fetched source measures what stripping it costs. |

## Section 3: decomposition, advisors, routing, verifiers

| id | claim (short) | cited source | verdict | evidence quote or correction |
|---|---|---|---|---|
| S3-01 | ARIA: SILENT/CONSULT meta-controller, Monte Carlo control with cost penalty; SWE-bench Verified, Terminal-Bench 2.1, τ²; 44–81% of the gap at under half the advisor's cost; no retraining | arXiv 2610.13870 | CONFIRMED | "ARIA recovers 44-81% of the executor-advisor success gap at less than half the advisor model's cost"; "without retraining either underlying model." |
| S3-02 | The gap is "between executor-only and executor+advisor" | arXiv 2610.13870 | PARTLY | The anchors are Executor-only and Advisor-only: "Executor-only maps to 0 and Advisor-only to 1 on both axes." PGR 68.2 / 44.4 / 80.6% at 48.1 / 40.9 / 34.5% of Advisor-only cost. |
| S3-03 | ARIA "beat 10 baselines" incl. FrugalGPT, RouteLLM, fixed/prompted, random | arXiv 2610.13870 | PARTLY | "best observed success-cost trade-off among ten other evaluated conditions". The ten include Executor-only and Advisor-only, and Advisor-only succeeds more (62.0% vs 48.0%). Routing/cascade baselines were FrugalGPT, RouteLLM and AutoMix. |
| S3-04 | SWE-bench: executor-only 18.0% at $11.48, advisor-only 62.0% at $45.90, ARIA 48.0% at $22.09 | arXiv 2610.13870 (full text) | CONFIRMED | "performance ranges from 18.0% at $11.48 for Executor-only to 62.0% at $45.90 for Advisor-only, with ARIA reaching 48.0% at $22.09" |
| S3-05 | ARIA used as evidence for a small (open) executor plus frontier advisor (takeaway, inference) | arXiv 2610.13870 | PARTLY (scope) | Only proprietary models: "The executor is gemini-3-flash-preview at low reasoning effort and the advisor is gemini-3.1-pro-preview at high reasoning effort." Test sets: 50 SWE-bench Verified-Mini, 50 Terminal-Bench, 40 τ² Telecom tasks. |
| S3-06 | GPT-5.4 planner with MiniMax-M2.7 executor reached 76.2% at $0.021/task | arXiv 2606.20629 (AgentCARD) | CONFIRMED | "SWEBench. GPT-5.4 planning into MiniMax-M2.7 hits 76.2% at $0.021, eight points above the strongest self-play baseline and cheaper too." |
| S3-07 | … against 72.4% at $0.029 for MiniMax-M2.7 alone | arXiv 2606.20629 | CORRECTED | 72.4% / $0.029 is MiniMax-M2.7 three-agent self-play on MCP-Atlas (Table 1), a different benchmark. On SWEBench MiniMax-M2.7 self-play scores 20.2%; the team "clears the strongest homogeneous team (GPT-5.4 self-play, 68.2%) by 8.0 points." |
| S3-08 | The executor uses a median 6× more dollars per task than the planner | arXiv 2606.20629 | CONFIRMED | "the executor consumes a median of 6× more dollars per task than the planner (Appendix B.3)" |
| S3-09 | Takeaway: since the executor dominates cost, "running a small executor pays off" | arXiv 2606.20629 | PARTLY | Domain-dependent; tool-heavy domains "are executor-critical, matching their long tool-call or document-extraction trajectories" (MCP-Atlas, FinanceBench, IMO). Under a GPT-5.4 planner on SWEBench, GPT-OSS-20B executes at 11.8% and Qwen3.5-27B at 39.8%; small open models did better as planners (72.0% with a GLM-5.1 executor). |
| S3-10 | JevCoder: when delegation pays off in code repair | arXiv 2610.19596 | CONFIRMED | Title: "JevCoder: When Does Decision Delegation Pay Off in Code Repair?" |
| S3-11 | AgentBaton as related work on delegation in code repair | arXiv 2610.35959 | PARTLY | It studies model handoffs in long-horizon agentic tasks, not code repair. Relevant finding: "efficient-to-capable handoffs generally underperform capable-only execution with limited or even no cost reduction"; capable-to-efficient handoffs cut API cost 65.9% on average. |
| S3-12 | Goose lead/worker: lead takes the first turns (default 3), worker after, fallback after failures (`GOOSE_LEAD_FAILURE_THRESHOLD`, `GOOSE_LEAD_FALLBACK_TURNS`) | Goose docs (block.github.io) | PARTLY | Cited docs URL now returns HTTP 404. The Goose blog confirms the mechanism: "how many turns the lead handles upfront (GOOSE_LEAD_TURNS), how many consecutive failures trigger fallback (GOOSE_LEAD_FAILURE_THRESHOLD)". "Default 3" and the FALLBACK_TURNS name were not verifiable. |
| S3-13 | Status unclear: "a June 2025 Goose blog says it was replaced by a /plan Planning Mode" | Goose blog | CORRECTED (superseded) | Banner on that post now: "Lead/Worker mode has been removed from goose, as has the Planning Mode that replaced it." The current multi-model guide offers only `/model` switching and subagents. |
| S3-14 | PCBWorld: interactive and plan-and-execute share one action space; engine-free writes .kicad_pcb | arXiv 2607.05915 v4 | CONFIRMED | "the plan-and-execute and interactive agents share the same PCBWorld action space"; engine-free "directly emits the routing as segments and vias in .kicad_pcb syntax". |
| S3-15 | GPT-5.4 "completion" 0.65 / 0.19 / 0.02 | arXiv 2607.05915 | PARTLY (metric mislabelled) | The values are Clean Pass (Table 4, D3-A, best of five rollouts): "CP counts a board as successful only if the selected rollout achieves full connectivity with zero DRVs." Routability (share of connections routed) is 0.91 / 0.81 / 0.55. |
| S3-16 | Design-rule violations 1.31 / 16.28 / 34.58 | arXiv 2607.05915 | CONFIRMED | Table 4, GPT-5.4, DRV: interactive 1.31, plan-and-execute 16.28, engine-free 34.58. |
| S3-17 | Only GPT-5.4-nano had parse failures: 10% of boards, engine-free only | arXiv 2607.05915 | CONFIRMED | "Under engine-free generation, for 10% of D3-A boards none of GPT-5.4-nano’s five rollouts even loads as a valid KiCad board". Every other Table 4 row shows 0.00. |
| S3-18 | R2E-Gym 32B: ~34% pass@1, ~51% with hybrid verifiers | arXiv 2504.07164 | CONFIRMED | "pass@1 performance of 34.4% … with our 32B model"; "each approach individually saturates around 42-43%"; "our approach achieves 51%". |
| S3-19 | DeepSWE (32B, RL): 42.2% pass@1, 59% with test-time scaling | Together AI blog | CONFIRMED | "It achieves an impressive 59% on SWE-Bench-Verified with test-time scaling … (42.2% Pass@1, 71.0% Pass@16)." Base: Qwen3-32B. |
| S3-20 | SWE-Gym: a trained verifier for best-of-N gave sizable gains for 32B agents | arXiv 2412.21139 | CONFIRMED | "improving from a resolution rate of 20.6@1 to 29.8@8, and up to 32.0@16" (32B agent and 32B verifier, OpenHands). |
| S3-21 | Takeaway: verifier-heavy best-of-N adds ~15–17 points for 32B SWE agents | R2E-Gym, DeepSWE, SWE-Gym | PARTLY | R2E-Gym +16.6 (34.4→51) and DeepSWE +16.8 (42.2→59), but SWE-Gym +11.4 (20.6→32.0). The range is ~11–17. |
| S3-22 | FrugalGPT = arXiv 2305.05176; RouteLLM = arXiv 2406.18665 | arXiv | CONFIRMED | Titles: "FrugalGPT: How to Use Large Language Models While Reducing Cost and Improving Performance"; "RouteLLM: Learning to Route LLMs with Preference Data". |
| S3-23 | NVIDIA position paper: small models should do most agent subtasks, large models called selectively | arXiv 2506.02153 | PARTLY | A position paper with no experiments, and it says "many", not "most": SLMs are "necessarily more economical for many invocations in agentic systems"; heterogeneous systems are "the natural choice". |

## Section 4: context limits

| id | claim (short) | cited source | verdict | evidence quote or correction |
|---|---|---|---|---|
| S4-01 | "The Complexity Trap" (JetBrains, NeurIPS 2025 DL4C): masking halves cost vs the raw agent, matching or slightly beating summarization | arXiv 2508.21433 v3 | CONFIRMED | "a simple environment observation masking strategy halves cost relative to the raw agent while matching, and sometimes slightly exceeding, the solve rate of LLM summarization." Authors at JetBrains Research; v3 is the DL4C @ NeurIPS '25 version. |
| S4-02 | Qwen3-Coder 480B: 54.8% masking vs 53.8% summarization | arXiv 2508.21433 | CONFIRMED | "Observation Masking achieved a solve rate of 54.8%, a slight improvement over the llm-Summary’s 53.8%." |
| S4-03 | The study also tested Qwen3-32B with and without thinking | arXiv 2508.21433 | CONFIRMED (caveat) | Tested, but for this only in-class model: "The only experiment for which the llm-Summary strategy proved more cost-efficient is Qwen3-32B." Non-thinking: masking 15.0% at $0.55, summary 16.0% at $0.50, raw 17.0%. |
| S4-04 | Hybrid cut cost a further 7% vs masking and 11% vs summarization | arXiv 2508.21433 | CONFIRMED | "further reduces costs by 7% and 11% compared to just observation masking or LLM summarization". Measured with Qwen3-Coder 480B on a 50-task subset. |
| S4-05 | Takeaway: masking "matched LLM summarization at about half the cost" | arXiv 2508.21433 | CORRECTED | "Half" is relative to the raw agent, and summarization halves it too: "both Observation Masking and llm-Summary more than halve the cost compared to the Raw Agent." Masking vs summarization differs by ~$0.03/instance (Qwen3-Coder) and reverses for Qwen3-32B. |
| S4-06 | RULER: many models claiming 32K+ fail to hold performance at 32K | arXiv 2404.06654 | CONFIRMED | "While these models all claim context sizes of 32K tokens or greater, only half of them can maintain satisfactory performance at the length of 32K." 17 models (2024). |
| S4-07 | NoLiMa: without literal overlap, most models fall well below short-context baselines by 32K | arXiv 2502.05167 | CONFIRMED | "At 32K, for instance, 11 models drop below 50% of their strong short-length baselines." 13 models. |
| S4-08 | Chroma "Context Rot": non-uniform degradation with length even on simple tasks; distractors make it worse | research.trychroma.com/context-rot | CONFIRMED | "model performance varies significantly as input length changes, even on simple tasks"; "Even a single distractor reduces performance relative to the baseline (needle only)". 18 LLMs. |
| S4-09 | Community Gemma 4 26B-A4B quant fits 16 GB with 65K context | HF discussion unsloth/…/42 | CONFIRMED (anecdotal) | "12.65 GiB footprint leaves room for a 65k context window on 16GB" (UD-IQ4_XS, one RTX 5070 Ti). BFCL v4 89.13 / 63.80 / 45.12% also match. |
| S4-10 | PCBWorld: pruned, routing-relevant S-expression; history flags the latest rejected or no-effect action | arXiv 2607.05915 | CONFIRMED | "retaining only routing-relevant fields (coordinates, connectivity, layers, effective DRC constraints)"; "a compact action history that flags the most recent rejected or no-effect action". |
| S4-11 | Inference: budget ~32K working context for 20–40B models | RULER, NoLiMa, Chroma | PARTLY (inference) | Consistent with the sources, and ACBench adds "consistent performance boundaries at 32K tokens across all compressed models", but no fetched source tested 2026 models of 20–40B. |

## Section 5: agent fine-tuning and harness matching

| id | claim (short) | cited source | verdict | evidence quote or correction |
|---|---|---|---|---|
| S5-01 | GPT-OSS-20B 34.0% SWE-bench Verified "measured by Z.ai" | HF card GLM-4.7-Flash | PARTLY | The card's table lists it (SWE-bench Verified: 59.2 / 22.0 / 34.0) but names no harness and does not say Z.ai ran it. |
| S5-02 | … and by NVIDIA with OpenHands | arXiv 2512.20848 | PARTLY | "We used the OpenHands harness to evaluate SWE-Bench." Row: Nemotron 38.76, Qwen3 22.00*, GPT-OSS-20B 34.00*. The asterisk is unexplained, and both starred values equal the GLM card's, so this is probably one number reused, not two independent runs. |
| S5-03 | 60.7 (OpenAI's harness) vs 34.0 (OpenHands): a 27-point harness gap | sources above | PARTLY | The arithmetic holds (26.7), but 34.0's provenance is unclear and 60.7 is on n=477. A cleaner example from arXiv 2604.00362: "Devstral Small 2 scores 68% under its vendor harness but only 56.4% under the open-source harness". |
| S5-04 | Independent reproduction got 60.4% and warns that scores may not carry across harnesses | arXiv 2604.00362 | CONFIRMED | "60.4% on SWE Verified HIGH (published 60.7%), 53.3% MEDIUM (53.2%)"; "published SWE Verified scores may not reproduce under a different agent harness." |
| S5-05 | Devstral v1 was built with All Hands AI for OpenHands | mistral.ai/news/devstral | PARTLY | "built under a collaboration between Mistral AI and All Hands AI", but "it runs over code agent scaffolds such as OpenHands or SWE-Agent". The 46.8% was measured under OpenHands. |
| S5-06 | Devstral 2 ships with Mistral's Vibe CLI | mistral.ai/news/devstral-2-vibe-cli | CONFIRMED | "We are also introducing Mistral Vibe, a native CLI built for Devstral". Its human evaluations were "scaffolded through Cline". |
| S5-07 | Qwen3.6-27B: SWE-bench in an internal scaffold, Terminal-Bench in Terminus-2 | Azure mirror | CONFIRMED (official card) | "SWE-Bench Series: Internal agent scaffold (bash + file-edit tools)"; "Terminal-Bench 2.0: Harbor/Terminus-2 harness". The model is superseded (Qwen3.8-27B, Qwen4-35B-A3B per the roster). |
| S5-08 | SWE-smith / SWE-agent-LM-32B ~40%, trained on SWE-agent trajectories | arXiv 2504.21798 | CONFIRMED | "SWE-agent-LM-32B, achieving 40.2% Pass@1"; "we generate 5,016 expert trajectories with Claude 3.7 Sonnet", run in SWE-agent. |
| S5-09 | DeepSWE uses rLLM and R2E-Gym environments | Together AI blog | CONFIRMED | "Trained over 4,500 real-world SWE tasks taken from the R2E-Gym training environments"; "DeepSWE is trained with rLLM". |
| S5-10 | SkyRL (NovaSky) as RL training for agents | novasky-ai.github.io/posts/skyrl-v0 | CONFIRMED (title only) | "SkyRL-v0: Train Real-World Long-Horizon Agents via Reinforcement Learning", tagged SWE, 2025-05-07. The notes give no figure. |
| S5-11 | PCBWorld: a compact PPO policy beat every LLM agent; the authors suggest RL fine-tuning of LLMs | arXiv 2607.05915 | CONFIRMED | "a compact PPO Transformer outperforms all LLM agents"; "suggests RL fine-tuning of LLMs as a direction toward expert routing agents." |

## Section 6: quantisation, serving, failure modes

| id | claim (short) | cited source | verdict | evidence quote or correction |
|---|---|---|---|---|
| S6-01 | ACBench (ICML 2025), 15 models, 12 tasks: 4-bit keeps workflow and tool use within 1–3%, loses 10–15% on real-world apps | arXiv 2505.19433; PMLR v267 | CONFIRMED | "4-bit quantization preserves workflow generation and tool use (1%–3% drop) but degrades real-world application accuracy by 10%–15%." Models: Gemma-2B, Qwen2.5 7B–32B, R1 distills (2025 models). |
| S6-02 | GPTQ 4-bit and FP8 performed best; quantization beat pruning | arXiv 2505.19433 | CONFIRMED | "quantization emerges as the most effective compression approach for maintaining tool use capabilities … GPTQ with 4-bit precision or FP8 representation demonstrates superior performance characteristics." |
| S6-03 | "Beyond Accuracy: How Quantization Affects Coding Agents" is a NeurIPS 2026 paper | arXiv 2611.02368; NeurIPS page | CORRECTED | Workshop poster: "Accepted at the NeurIPS 2026 Workshop on Small Language Models for Agentic Systems (SLM-Agents)"; the NeurIPS page says "Poster in Workshop: SLM-Agents". |
| S6-04 | BF16 vs 4-bit AWQ/GPTQ on Qwen2.5-Coder and "Devstral": no significant accuracy loss; trajectories, tool use and failure modes changed | arXiv 2611.02368 | PARTLY (model flag) | "We detect no statistically significant accuracy loss". But the model is Devstral-Small-2507 (Small 1.1, now superseded), on OJBench only, and "most of Devstral’s tool calls do not follow the tool schema". Qwen-32B dropped ~3 points (not significant after correction). |
| S6-05 | Polish study: the 7B was flat within noise from 8-bit to 3-bit; thresholds replicate, failure modes do not | arXiv 2609.32042 | CONFIRMED | "The 7B’s curve is a statistical plateau from Q8_0 through Q3_K_M"; title: "Quantization Thresholds Replicate, Failure Modes Do Not". Models are 7–11B, GGUF. |
| S6-06 | A 4-bit 9B model scored 80.0% vs 81.3% in BF16 | arXiv 2610.11482 v2 | CONFIRMED | §6.4: "a 4-bit 9B model reaches 80.0% and its BF16 counterpart 81.3%" (Qwen 3.5 9B). The abstract's 81.3% belongs to Gemma 4 12B; both are true. |
| S6-07 | The same model behaved differently on vLLM and SGLang, so pin the engine version | arXiv 2611.10845 | PARTLY | The book's evidence is backend and version switching: "Switching FlashAttention to FlashInfer changed generated text on 52 to 55% of Qwen3-8B GSM8K prompts". No vLLM-vs-SGLang comparison found. 2606.25605 does show one (Qwen3.6-35B-A3B JSON compliance 100% on SGLang, 80% on vLLM). |
| S6-08 | Goose falls back to a stronger model after N worker failures | Goose docs | CORRECTED (superseded) | Feature removed (see S3-13); the cited docs URL returns 404. |

## Section 7: engineering / EDA tasks

| id | claim (short) | cited source | verdict | evidence quote or correction |
|---|---|---|---|---|
| S7-01 | PCBWorld: KiCad gym with 58 Python APIs and 6 routing actions | arXiv 2607.05915 | CONFIRMED | "PCBWorld exposes 58 Python APIs over the engine"; "Table 1 summarizes the six action types." |
| S7-02 | Evaluated GPT-5.4, mini, nano and Qwen3.5-397B; no small open models | arXiv 2607.05915 | CONFIRMED | "routing performance varies with model capacity across GPT-5.4, GPT-5.4-mini, GPT-5.4-nano … and Qwen3.5-397B". |
| S7-03 | Interactive > plan-and-execute > engine-free; "routing ability scales with model capacity" | arXiv 2607.05915 | CONFIRMED | "The interactive > plan-and-execute > engine-free ordering on CP and Pot. holds consistently across all GPT models"; "their routing ability scales with model capacity." |
| S7-04 | PCB-QA: 480 QA pairs from KiCad designs; PDF, KiCad exports or JSON netlists | arXiv 2606.23704 | CONFIRMED | "480 question-answer pairs for PCBs, derived from 8 different open-source hardware projects"; formats are PDF, native KiCad exports and JSON. Models: Claude Sonnet 4.6, Gemini 3 Flash Preview, GPT 5.4 Nano, Llama 3.3 70B. |
| S7-05 | pcbGPT (KIT and Bosch Sensortec): natural language to KiCad schematics, 20 embedded/IoT tasks | arXiv 2606.01188 | CONFIRMED | Affiliations are KIT and "Bosch Sensortec GmbH"; "We evaluate the system on 20 embedded schematic-generation tasks". |
| S7-06 | pcbGPT: the choice of LLM "matters a lot" (quoted) | arXiv 2606.01188 | NOT AT SOURCE (as a quote) | The phrase is absent. The paper says "performance still varies substantially with task complexity and model choice." Pass@1: gpt-5.3-codex 0.90, qwen3.5-397b 0.72, gpt-5.1 0.60, qwen3.5-35b-a3b 0.53. |
| S7-07 | PCBSchemaGen: SKiDL Python compiled to KiCad, reward-guided, structured verifier, 227 tasks | arXiv 2602.00510 v2 | CONFIRMED | "uses an LLM to generate SKiDL … Python programs which compile into KiCad-compatible schematics"; "227 real-IC tasks"; "deterministic 5-layer continuous-reward verifier". |
| S7-08 | DRCY: multi-agent review against manufacturer-recommended connections, run as a CI action | arXiv 2603.15672 | CONFIRMED | "whether the schematic faithfully implements the component manufacturer’s recommended connections"; "runs as a CI/CD action". A five-agent pipeline on AllSpice Hub. |
| S7-09 | Agentic EDA handoff perspective | arXiv 2606.19795 | CONFIRMED | Title: "Agentic Electronic Design Automation: A Handoff Perspective" (a survey of 115 systems). |
| S7-10 | Takeaway: none of the 2026 PCB benchmarks evaluates 20–40B open-weight models directly | section 7 sources | CORRECTED | PCBSchemaGen v2 (revised 17 Jun 2026), PCBBench Pass@1: Gemma-4-31B 81.3, Devstral-24B 65.6, Qwen3-Coder-30B 48.8, Qwen3.5-27B 40.2 (GPT-5.4 94.0). pcbGPT: Qwen3.5-35B-A3B pass@1 0.53. |
| S7-11 | Gap: no results for Gemma 4, Devstral, GLM-4.7-Flash, Nemotron or GPT-OSS-20B on these benchmarks | section 7 sources | CORRECTED (in part) | Gemma 4 and Devstral are in PCBSchemaGen: "7 open-source (DeepSeek V3.2, Gemma-4-31B, Qwen3-Coder-30B, Devstral-24B, Qwen3.5-27B, Llama-4-Scout, InternLM3-8B)". None found for GLM-4.7-Flash, Nemotron or GPT-OSS-20B. |

## Incidental: section 1 figures fetched while checking the above (outside the requested scope)

| id | claim (short) | cited source | verdict | evidence quote or correction |
|---|---|---|---|---|
| I-01 | Nemotron report: Terminal-Bench hard subset 8.5 vs 5.0 / 6.0 (GPT-OSS-20B 6.0) | arXiv 2512.20848 | CORRECTED | Table 3 row "Terminal Bench (hard subset)": 8.51 / 5.00 / 10.00. GPT-OSS-20B scored 10.00, above Nemotron. |
| I-02 | GPT-OSS-20B τ-Bench Retail 54.4 | OpenAI model-card PDF | CORRECTED | Table 3, gpt-oss-20b low/medium/high: "Tau-Bench Retail … 35.0 47.3 54.8". Airline 38.0 is right. |
| I-03 | Seed-OSS-36B ≈56 SWE-bench Verified with OpenHands; 512K context; thinking budget | HF card | CONFIRMED | Row "SWE-Bench Verified (OpenHands)" = 56; "Trained with up-to-512K long context natively"; "Flexible Control of Thinking Budget". |
| I-04 | Gemma 3 tool calling depends on prompting, with no dedicated tool tokens | ai.google.dev function-calling page | NOT AT SOURCE | The page now documents the Gemma 4 chat template (tools passed to `apply_chat_template`); no Gemma 3 statement found. |
| I-05 | GLM-4.7-Flash 59.2 SWE-bench / 79.5 τ²; SWE-bench at temp 0.7, top_p 1.0; τ² at temp 0; 16,384 tokens | HF card | CONFIRMED | Benchmark table as stated; "Terminal Bench, SWE Bench Verified: temperature 0.7, top-p 1.0, max new tokens 16384"; τ² "Temperature: 0". |

## Summary

**Counts (98 rows: 93 in scope plus 5 incidental):** CONFIRMED 64, PARTLY 21, CORRECTED 9, NOT AT SOURCE 4,
UNREACHABLE 0. Two cited URLs are dead (the Goose lead/worker docs and an Aider docs page), but other pages covered the
claims, so they are folded into S3-12 and S2-21.

**Corrections and missing sources that matter most**

1. **Section 7's central claim is wrong (S7-10, S7-11).** PCBSchemaGen v2 (17 Jun 2026) runs four in-class open models
   on a KiCad schematic task: Gemma-4-31B 81.3%, Devstral-24B 65.6%, Qwen3-Coder-30B 48.8%, Qwen3.5-27B 40.2% Pass@1.
   pcbGPT runs Qwen3.5-35B-A3B (0.53). This is the most direct evidence in the whole file for model choice on EDA work.
2. **The AgentCARD comparison mixes two benchmarks (S3-07).** 72.4% at $0.029 is MiniMax three-agent self-play on
   MCP-Atlas. On SWEBench, MiniMax self-play is 20.2%. The same paper also cuts against "a small executor pays off"
   (S3-09). Tool-heavy domains are executor-critical, and GPT-OSS-20B scores 11.8% and Qwen3.5-27B 39.8% as SWEBench
   executors.
3. **Two constrained-decoding headlines come from the wrong papers (S2-17, S2-13).** The "0.0 BFCL AST change" is from
   a self-published book (arXiv 2611.10845) that tested Llama-3.1-8B and Mistral-7B, not from "Repair, Not
   Improvement". The JSON-schema tool-suppression result is from Li et al., arXiv 2606.25605. The findings stand, but all
   of these constrained-decoding results use models of 8B or less (Constraint Tax uses 1.5B). Only 2606.25605 includes
   in-class models (GPT-OSS-20B, Qwen3.6-35B-A3B).
4. **Goose lead/worker no longer exists (S3-13, S6-08).** Lead/Worker mode and the Planning Mode that replaced it have
   both been removed, and the docs URL is dead. The notes use it twice as a working pattern.
5. **The masking takeaway misstates the cost result (S4-05).** "Half the cost" is relative to the raw agent, not to
   summarization. For Qwen3-32B, the only in-class model tested, summarization was cheaper (S4-03).
6. **PCBWorld's "completion" is Clean Pass (S3-15):** fully routed *and* zero DRC violations. The headline numbers are
   right, but they measure something stricter than completion.
7. **The 60.7-vs-34.0 harness gap is weaker than presented (S5-01 to S5-03).** The 34.0 appears with identical
   companion values in both "independent" tables, NVIDIA marks it with an unexplained asterisk, and Z.ai names no
   harness. arXiv 2604.00362 gives a cleaner harness example: Devstral Small 2 at 68% in its vendor harness vs 56.4% in
   the open one.
8. **Smaller errors:** "Beyond Accuracy" is a NeurIPS *workshop* poster, and its "Devstral" is Devstral-Small-2507,
   which mostly failed to follow a generic tool schema (S6-03, S6-04). Aider's weak→whole / strong→diff rule is not on
   any page that could be fetched (S2-21). pcbGPT's "matters a lot" is not a quote from the paper (S7-06). The
   GPT-OSS-20B effort numbers are in OpenAI's PDF, not the HF card (S2-27). Incidentally, in section 1, GPT-OSS-20B's
   Terminal-Bench-hard score is 10.00, not 6.0 (I-01), and its τ-Bench Retail score is 54.8, not 54.4 (I-02).

**Model names attached to results the source did not test:** "Devstral" (S6-04) is Devstral-Small-2507, not
Devstral Small 2. The 0.0 BFCL result (S2-17) is for Llama-3.1-8B and Mistral-7B. ARIA (S3-05) used only Gemini 3 Flash
and Gemini 3.1 Pro, so it says nothing direct about open 20–40B executors. "MiniMax-M2.7 alone 72.4%" (S3-07) is an
MCP-Atlas three-agent figure.

**Described as current but superseded as of 2026-12-06:** Goose lead/worker and Planning Mode (both removed).
SWE-bench Verified: Vals.ai archived it on 2026-09-01 as saturated, with a top score of 97.00%, yet the notes still use
it as their main yardstick. Qwen3.6-27B as the comparison point (Qwen3.8-27B and Qwen4-35B-A3B are newer, per the
roster). Devstral-Small-2507 in the quantisation study. The Cline docs no longer state the 90% figure; only the blog
does.

**Pattern:** most errors sit in items tagged "[fetched, search excerpt]", where search snippets merged several
documents (S2-13, S2-17, S3-07). The [prior] items with numbers mostly held up: RULER, NoLiMa, CodeAct, R2E-Gym,
DeepSWE, SWE-smith, Aider udiff/architect, "Let Me Speak Freely?" and "Less is More". The exceptions are the Aider
weak→whole rule (S2-21) and the verifier-gain range (S3-21: SWE-Gym's +11.4 sits outside "15–17").

**Not checked, and why**

- Section 1's model list and rankings: out of scope (superseded by the roster). Only the five incidental rows above
  were fetched.
- Secondary pages cited only in section 1 (Layer3, Modal, VentureBeat, Simon Willison, NYU RITS, NVIDIA NIM overview,
  dev.to, Azure mirror, Muse Glimmer abstract): out of scope. Where the same claim recurs in sections 2–7, the primary
  source was checked instead.
- The "Inferences" bullets: they are judgments, so they were checked only where they carry a number or rest on a
  source claim (S2-28, S3-09, S4-11, S5-03, S7-10).
- Goose's "default 3 lead turns" and the `GOOSE_LEAD_FALLBACK_TURNS` name: the docs page returns 404 and the blog does
  not state them.
- The NeurIPS DL4C listing for "The Complexity Trap": the venue rests on the arXiv v3 comment only.
