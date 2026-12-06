# Coordinator spot-check of memory_gaps_2026.md (2026-12-06)

Headline claims re-checked by the coordinator against freshly downloaded primary pages.

| Claim in notes | Primary check | Verdict |
|---|---|---|
| Anthropic threshold compaction (`compact_20260112`) triggers at 150,000 input tokens by default | platform.claude.com/docs/en/build-with-claude/compaction-threshold: "Messages API Opt in with a compact_20260112 edit; compaction starts at 150,000 input tokens by default." | CONFIRMED |
| Trigger minimum 50,000 tokens | Same page: "input_tokens is the only supported trigger type. value must be at least 50,000 tokens." | CONFIRMED |
| LongMemEval-V2: files + coding agent 0.749 / 0.701 (Small / Medium), 108–140 s per query; best RAG design 0.586 / 0.570, ~26 s | arxiv.org/html/2605.12493v1 results table: "AgentRunbook-C 0.749 … 108.3s 0.701 … 139.9s"; "AgentRunbook-R 0.586 … 26.9s 0.570 … 25.8s". Table header: "Controller = GPT-5.4-mini, xhigh reasoning" (the searching agent is GPT-5.4-mini; the notes' "fixed Qwen3.5-9B reader" was not re-checked) | CONFIRMED (with controller detail added) |
| Qwen Code auto memory index `MEMORY.md` capped at 200 lines and 25,000 UTF-16 code units | qwenlm.github.io/qwen-code-docs/en/users/features/memory/: "Its generated body and the portion loaded into prompts share a limit of 200 lines and 25,000 UTF-16 code units" | CONFIRMED |

Not re-checked by the coordinator (rely on the researcher's [primary] marks): MemOps numbers, tenure-crossover
paper, OpenAI/Google context features, Cursor/Codex/Gemini CLI memory status, Hy-Memory-30B-A3B results,
MemOS/MIRIX independent results, IFCMemoryBench, MemoryArena, MemoryTax, Supersede, poisoning-defence papers,
arXiv 2611.32194 compaction-injection result.
