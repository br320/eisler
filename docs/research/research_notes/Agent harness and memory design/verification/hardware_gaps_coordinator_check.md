# Coordinator spot-check of hardware_gaps_2026.md (2026-12-06)

Headline claims re-checked by the coordinator against freshly downloaded primary pages.

| Claim in notes | Primary check | Verdict |
|---|---|---|
| KiCad 9/10 IPC API plugins work only in the PCB Editor | dev-docs.kicad.org/en/apis-and-binding/ipc-api/for-addon-developers/: "KiCad 9 and 10 only support IPC API plugins in the PCB Editor." | CONFIRMED |
| KiCad 9/10 IPC API needs a running GUI; headless via kicad-cli only in KiCad 11 | Same page: "only supports communication with a running instance of the KiCad GUI." / "headless mode through kicad-cli was added for KiCad 11." | CONFIRMED |
| KiCad 9/10 IPC API cannot plot or export | Same page: "no support for plotting or exporting files from KiCad designs." | CONFIRMED |
| PCBSchemaGen v2: Gemma-4-31B 81.3% Pass@1 on PCBBench; Hard 47.1; 26.8% without the pin knowledge graph | arxiv.org/html/2602.00510v2: abstract "an open-weight 31B model (Gemma-4-31B) passes 81.3% of PCBBench tasks on average"; ablation C1 "None 43.5 31.7 2.0 26.8 … Schema (ours) 98.0 91.9 47.1 81.3" (Easy/Medium/Hard/Overall) | CONFIRMED |
| Open models tested include Devstral-24B, Qwen3-Coder-30B, Qwen3.5-27B | Same paper lists "7 open-source (DeepSeek V3.2, Gemma-4-31B, Qwen3-Coder-30B, Devstral-24B, Qwen3.5-27B, Llama-4-Scout, InternLM3-8B)"; calls Gemma-4-31B the "strongest open-source" | CONFIRMED (per-model scores 65.6 / 48.8 / 40.2 not re-checked) |
| Micius-Flash, 27.4B, Nov 2026, non-commercial | HF API zhiman-ai/Micius-Flash: created 2026-11-22, safetensors 27.4B, licence "other", arXiv 2611.10015 | CONFIRMED (licence terms and benchmark numbers not re-read) |

Context for the report: PCBSchemaGen v2 tested the early-2026 open generation (Gemma 4, Qwen3.5, Devstral Small 2,
Qwen3-Coder-30B). The stronger late-2026 models in the roster (Qwen4-35B-A3B, Qwen3.8-27B, Inkling 2 Mini,
Nanbeige4.3-33B) have no published hardware-task results.
