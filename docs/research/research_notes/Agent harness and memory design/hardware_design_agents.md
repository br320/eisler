# LLM agents and harnesses for electrical and hardware design (PCB, schematic, analog/power, SPICE, adjacent EDA)

Research date: 2026-12-06. Most sources are arXiv abstract pages or vendor posts read in this session. Where only the abstract was read, this is stated. Vendor figures are labelled as self-reported. Model names (e.g. "GPT-5.6 Sol", "Claude Fable 5.1", "Opus 5") are given exactly as the sources print them.

## 1. Academic work: what was built and which harness patterns gave measurable gains

### Takeaway
The same pattern recurs in the strongest results. The model writes a text or code representation, a deterministic engine (simulator, compiler, DRC, KiCad's router) checks it, and the structured failures go back to the model. Measured gains from closing that loop are large: SMPS solve rate rose from 15% to 91%; PCB routing completion went from 0.02 (engine-free) to 0.65 (interactive) on the same model. Retrieving task-matched reference designs and keeping a curated memory of validated rules also gave measured gains. Generic "skill documents" did not.

### Cited Findings
**Analog / power circuit agents**
- AnalogCoder (AAAI 2025) is a training-free agent that writes PySpice-style Python with a feedback-enhanced flow and a "circuit tool library" that archives successful designs as reusable sub-circuits. It designed 20 of 24 benchmark circuits, 5 more than plain GPT-4o. The authors note SPICE is rare in LLM training data. — [arXiv 2405.14918](https://arxiv.org/abs/2405.14918v1); [AAAI](https://ojs.aaai.org/index.php/AAAI/article/view/32016); [code](https://github.com/laiyao1/AnalogCoder)
- AnalogCoder-Pro (IEEE TCAD) adds multimodal feedback: simulation error messages plus waveform images go back to the model. It reports 28 circuits designed on a 13-type benchmark. — [arXiv 2508.02518](https://arxiv.org/abs/2508.02518?context=cs)
- Evaluating LLM workflows for switched-mode power supply design (Nau, Krummenauer, Zimmermann; Jul 2025, rev. Nov 2025) used 269 hand-made tasks (parameter tuning, topology adaptation, optimisation). The solve rate rose **from 15% to 91%** with SPICE-simulation feedback via a custom toolkit plus newer reasoning models. Most parameter tuning was solvable; some topology adaptation tasks stayed hard. — [arXiv 2507.10639](https://arxiv.org/abs/2507.10639)
- AnalogAgent (Mar 2026) has three agents: a Code Generator, a Design Optimizer and a Knowledge Curator. The curator distils execution feedback into a self-evolving "adaptive playbook" and retrieves targeted guidance for later generations. It reports 92% Pass@1 with Gemini and 97.4% with GPT-5; compact open models (Qwen-8B) gain +48.8% average Pass@1 to reach 72.1%. It motivates the multi-agent split by "context attrition that erases critical technical details" in single-model generate-diagnose-correct loops. The abstract gives no with/without-memory ablation. — [arXiv 2603.23910](https://arxiv.org/abs/2603.23910)
- AnalogSAGE (Dec 2025) is a self-evolving multi-agent system with four stratified memory layers and simulation-grounded feedback (SKY130 + ngspice). On 10 op-amp problems it reports 10x overall pass rate, 48x Pass@1 and a 4x smaller parameter search space than prior frameworks. No memory ablation in the abstract. — [arXiv 2512.22435](https://arxiv.org/abs/2512.22435)
- Long-Horizon Analog Design Bench (Sep 2026) has 50 transistor-level tasks from 17 chip designers. Each attempt is 2 hours with an open-source simulator, and an isolated verifier runs spec-based electrical tests. Across 15 agent configurations and 2,250 attempts, full-spec pass rates ranged **8.0%–78.0%**. Longer budgets and higher reasoning effort helped. **General skill documents gave little benefit and sometimes hurt.** A task-matched reference topology raised DeepSeek V4 Pro by 18.7 points (it mostly sped up GPT-5.6 Sol). Most failures were electrical non-closure, not legality rejections. Coding-benchmark scores correlate with results but explain little of the spread. — [arXiv 2609.33356](https://arxiv.org/abs/2609.33356) (abstract only)
- AmpAgent: multi-agent system that designs multi-stage amplifiers from literature, with a device-sizing agent driving a simulator. It reports a 27.25x enhancement versus the literature design (metric per the snippet; not verified in full text). — [arXiv 2409.14739](https://www.arxiv.org/pdf/2409.14739)
- Artisan is an op-amp-domain LLM that generates amplifier netlists and sizes with gm/Id. It is known here only through citations. — [arXiv 2409.14739](https://arxiv.org/html/2409.14739v1); [EEsizer citation](https://arxiv.org/html/2504.11497v1)
- White-Op (2026) uses symbolic reasoning to frame op-amp design as constrained optimisation. Across 9 topologies its average theoretical prediction error is 8.52%, and designs held after transistor-level mapping. — [arXiv 2601.21321](https://arxiv.org/abs/2601.21321)
- LaMAGIC: LM-based power-converter topology generation, up to 96% success at 0.01 tolerance in about 1 iteration, versus ~500 for RL search. — [arXiv 2407.18269](https://www.arxiv.org/pdf/2407.18269)
- AaLLM (2026) reports a 3–4.5x reduction in SPICE calls versus multi-agent LLM pipelines for topology-to-sizing. — [arXiv 2608.13472](https://arxiv.org/pdf/2608.13472)

**Board-level / PCB**
- pcbGPT (KIT, May 2026): natural language → Python DSL → editable KiCad schematics. It uses tool-augmented synthesis, component-library search, datasheet-grounded knowledge, execution checks and structural/semantic validation. On 20 embedded tasks the best model scores pass@1 0.90 and pass@5 1.00 (hard tasks 0.72). The authors call it a "reviewable first draft", "not yet reliable enough to replace expert review". — [arXiv 2606.01188](https://arxiv.org/abs/2606.01188)
- PCBRouteAgent (Nov 2026) has two levels. A Global Routing Planner sees board images plus structured electrical and geometric data and emits topology, order, corridors and layer changes. A Detailed Routing Executor runs those guides through **KiCad's native routing engine** with bounded local recovery. Unresolved failures return as structured feedback that revises guides while **keeping accepted routes**. Clean-pass rates are D2 100%, D3-A 94.9%, D3-B 100% and D3-C 40%, beating the best baseline by 13.9, 36 and 10 points on real-world subsets. — [arXiv 2611.08175](https://arxiv.org/abs/2611.08175) (abstract only; models not named)
- CircuitMind (gate-level, multi-agent): syntax locking, RAG and dual-reward optimisation. On TC-Bench (28 circuits) 55.6% of implementations match or beat top human experts on composite efficiency. — [arXiv 2504.14625](https://arxiv.org/abs/2504.14625v3)
- DocEDA extracts parameters from documents with CoT. D2S-FLOW extracts SPICE model parameters from datasheets into PySpice models. — [DocEDA arXiv 2412.05301](https://arxiv.org/pdf/2412.05301); [D2S-FLOW arXiv 2502.16540](https://arxiv.org/abs/2502.16540)
- SFgen (Jul 2026): multimodal-LLM agentic flow from datasheets to symbols and footprints. It reports **86% symbol and 80% footprint accuracy** and built a ~1,000-part database (SFnet). — [arXiv 2607.19767](https://arxiv.org/abs/2607.19767)
- Schemato (Sony AI/TUM) converts netlists to LTspice .asc or CircuiTikZ. v1 reported 76% compile success vs 63%; a later version reports 93% for netlist-to-LaTeX vs 26% for SOTA LLMs. — [arXiv 2411.13899](https://arxiv.org/abs/2411.13899v2)
- Netlistify (NVIDIA / NYCU, MLCAD 2025) converts schematic images to netlists with a deep-learning pipeline (component recognition, orientation, connectivity), not an LLM. — [paper](https://research.nvidia.com/labs/electronic-design-automation/papers/netlistify_mlcad25.pdf)
- EEschematic: a multimodal-LLM agent that generates analog schematics (drawings). — [arXiv 2510.17002](https://arxiv.org/abs/2510.17002v1)

**RTL / chip (transferable harness lessons)**
- MAGE: multi-agent RTL generation with high-temperature candidate sampling, debugging, and a "Verilog-state checkpoint" check that catches functional errors early. Self-reported pass@1 is 94.8% on VerilogEval-Human and 95.7% on V2. **An independent 2026 re-run with Sonnet-5 got 76.3% (119/156)**, while VerilogCoder re-scored 90.4%. — [MAGE arXiv 2412.07822](https://arxiv.org/abs/2412.07822); [re-run paper arXiv 2608.30659](https://arxiv.org/pdf/2608.30659)
- VerilogCoder: planner agent, plan-verification assistant, Verilog engineer agent and verification assistant, with access to testbench, simulation and waveforms to debug until pass. Self-reported 94.2% on VerilogEval-V2 (GPT-4 Turbo). VerilogEval is described as effectively saturated. — [arXiv 2408.11053](https://arxiv.org/pdf/2408.11053); [arXiv 2603.04646](https://arxiv.org/pdf/2603.04646)
- ChipNeMo (NVIDIA, 2023) applied domain-adaptive pretraining, custom tokenizer, SFT and a domain-adapted retriever. It gave up to 5x model-size reduction at similar quality; ChipNeMo-70B beat GPT-4 on the engineering chatbot and EDA-script tasks; simple EDA-script correctness was >70% (v1 said >50%). DAPT was the main driver. This is an older result, superseded in practice by frontier general models with tools. — [arXiv 2311.00176](https://arxiv.org/abs/2311.00176)

### Inferences
- The measured wins come from three harness elements: (a) engine-in-the-loop actions with per-step feedback, (b) retrieval of task-matched reference designs or validated sub-circuits, and (c) curated memory of validated rules written by a separate curator role. "Agent reads a general guidance doc" is the weakest lever, and Long-Horizon Analog Bench found it can hurt.
- Self-reported near-saturation numbers (MAGE, AnalogAgent) shrink on independent re-runs. Eisler should judge its own harness on its own held-out boards, not on paper numbers.
- PCBRouteAgent's planner/executor split, which keeps accepted routes while revising only failed guides, maps directly onto Eisler's "models route, no autorouter" choice: the model plans corridors and order, and KiCad's interactive router geometry primitives execute.

### Gaps
- LLM4Circuit, CorrectBench, PICBench and RTLLM were not looked up in this session; no numbers recorded.
- Full-text ablations of memory (AnalogAgent, AnalogSAGE) were not read; isolated memory contribution is unknown.
- Which models PCBRouteAgent used is not stated in the abstract.

## 2. Industry products and open-source: architecture and reported results

### Takeaway
Commercial systems split into two camps. LLM agents work over code or structured design state for schematics, parts and review (Flux, Diode/Zener, atopile, JITX, Siemens Fuse, Cadence ChipStack). Non-LLM optimisation/RL engines handle layout (Quilter). The best-documented LLM pipeline is Diode's: datasheet plus examples, model drafts a Zener module, compiler and programmatic checks, feedback, human review, with a registry of validated blocks. Nearly all industry numbers are self-reported demos.

### Cited Findings
- **Diode Computers** (YC S24; a16z-led Series A) builds **Zener**, an MIT-licensed Starlark DSL for schematics, with a `pcb` CLI that builds designs and generates KiCad layout files. — [YC](https://ycombinator.com/companies/diode-computers-inc); [GitHub diodeinc/pcb](https://github.com/diodeinc/pcb)
  - Their pipeline with Anthropic: the model gets a machine-readable datasheet plus a small set of high-quality Zener examples, drafts a configurable reference module, runs it through tooling and programmatic checks, gets critical issues fed back, and the result goes to human review. They produced ~250 reference designs in two weeks (sensors, MCUs, switching stages, analog chains). The Claude harness reads and writes files, runs the Zener compiler and consults the language docs, with testbench grading. — [Diode blog, "Teaching Claude to Design Circuit Boards That Ship"](https://blog.diode.computer/llms-full.txt); [Anthropic partnership](https://blog.diode.computer/anthropic-partnership)
  - **Registry**: each entry pairs a Zener module with a validated layout fragment, manufacturing data and constraints/notes from prior projects. For a new request the model drafts a structured spec, searches the registry, imports blocks and generates missing reference modules. Each module can run SPICE automatically (gain, bandwidth, stability margins). Static netlist checks cover power-path tracing, signal direction, floating pins and miswired rails. Model edits arrive as reviewable diffs, and engineers sign off. — [Diode blog](https://blog.diode.computer/llms-full.txt)
  - Layout use is limited: the model parses KiCad board files to propose decoupling-cap placement near pins, organise bulk-cap banks and align labels. Diode says this "doesn't replace layout engineers"; RF, power delivery and high-speed routing remain weak. — [Diode blog](https://blog.diode.computer/llms-full.txt)
  - The Diode reviewer is read-only and investigates and reports only. It checks floating pins, pull-ups, enables, pinouts, datasheet compliance, power integrity, decoupling, trace width, return paths, crystals, vias, thermal copper and BOM (invalid MPNs, derating, sourcing). Findings are ranked critical/warning/note, with a rule of "no finding without evidence". They say "a bad AI reviewer is worse than no reviewer". It reportedly found 22 bugs on the comma.ai harness challenge; the image caption says 24 (18 critical), and the two counts conflict. — [Diode blog](https://blog.diode.computer/llms-full.txt)
- **atopile / EEBench**: EEBench V1 (Sep 2026, run and funded by the atopile team) has 13 analog and digital tasks written in ato v2 code. The agent edits, builds, simulates and inspects failures in-project. Grading is deterministic ngspice runs over worst-case tolerance corners with probes checked against limits, plus BOM cost relative to a reference, counted only once the circuit works. Layout is not tested. — [EEBench blog](https://eebench.org/blog/can-ai-design-circuit-boards-yet/)
- **Flux Copilot** (post dated Jun 2025) is an LLM agent with tools. Library search covers ~750k–773k parts by function, footprint, specs and availability. It also has a calculator for unit conversions and formulas (power budgets, voltage drop, decoupling), a sandboxed Python interpreter for filter curves and tolerance analysis, and design actions (edit schematic, add parts, change nets). Its context is the active design (schematic, PCB, parts, netlist, designators, net names), editor selection, and "Copilot Knowledge", persistent user preferences and reusable logic maintained by Flux experts. Flux itself warns that multi-step actions may partially complete or be misread across subsystems, and advises wiring 2–3 parts at a time. It reports no accuracy metrics. — [Flux, "Copilot: Under the Hood"](https://www.flux.ai/p/blog/flux-copilot-under-the-hood)
- Flux later added a plan-then-execute architecture where the user reviews the plan, and an "AI Auto-Layout" preview. These posts were not read in full. — [Flux intern post](https://www.flux.ai/p/blog/the-first-ai-hardware-engineering-intern); [AI Auto-Layout](https://www.flux.ai/p/blog/introducing-ai-auto-layout)
- **Quilter** says it is "not an autorouter, not a co-pilot, not an LLM"; it uses physics-driven RL to explore thousands of candidate layouts. Project Speedrun (Dec 2025, self-reported) was an i.MX 8M Mini two-board Linux computer with 843 components and 5,141 pins, 8-layer HDI. It booted Debian first time. Baseboard: 98.4% routed, ~27 h compute. SOM: DRC-clean at 98.7%, 15 h. Human cleanup took 12 h + 26.5 h against a 428 h manual estimate. Humans fixed SOM placement and did partial BGA fanout. Early runs routed 60–70%, had no length matching and missed most diff pairs. Inputs: Altium project, a reviewed "circuit comprehension" (bypass caps detected from topology, diff pairs from _P/_N names, high-current nets marked by hand, crystals and switchers flagged), stack-up and per-board rules. — [Quilter blog, "Compiling an AI-designed computer"](https://quilter.ai/blog/compiling-an-ai-designed-computer); [BusinessWire](https://www.businesswire.com/news/home/20251210722060/en/)
- **JITX** is code-based EDA: requirements as code produce schematic and layout. It claims boards "three times as fast and 25 percent cheaper" than unassisted humans (self-reported, Feb 2025) and positions itself as an expert tool, not push-button. — [IEEE Spectrum](https://spectrum.ieee.org/startup-jitx-uses-ai-to-automate-complex-circuit-board-design)
- **DRCY** (AllSpice; Mar 2026) is a five-agent pipeline for semantic schematic connection review against datasheets, with agentic datasheet retrieval, self-evaluation and multi-run consensus. It runs in production as a CI action on AllSpice Hub. — [arXiv 2603.15672](https://arxiv.org/abs/2603.15672)
- **Cadence ChipStack AI Super Agent** (Feb 2026) targets front-end chip design and verification. It claims "10X productivity" (self-reported), with early users Altera, NVIDIA, Qualcomm and Tenstorrent. "Level-5 autonomy" was announced for 2H 2026. No independent metrics. — [Cadence PR](https://www.cadence.com/en_US/home/company/newsroom/press-releases/pr/2026/cadence-unleashes-chipstack-ai-super-agent-pioneering-a-new.html); [HPCwire](https://www.hpcwire.com/2026/02/10/cadence-introduces-agentic-ai-system-for-chip-design-and-verification/)
- **Siemens Fuse EDA AI Agent** (Mar 16 2026) orchestrates multi-agent workflows across Siemens EDA including PCB. "Self-verifying agentic workflows" with NVIDIA were announced at DAC 2026. The Celus integration produces circuit implementations from natural language. — [Siemens press](https://news.siemens.com/en-us/siemens-fuse-eda-ai-agent/); [Siemens/NVIDIA DAC 2026](https://news.siemens.com/en-us/siemens-nvidia-dac-2026/); [Siemens blog](https://blogs.sw.siemens.com/electronic-systems-design/2026/02/18/ai-in-the-engineers-seat-speeding-up-pcb-design-without-giving-up-control)
- **Zuken CR-8000 2026** adds AI and automated schematic routing in Design Gateway. — [All About Circuits](https://allaboutcircuits.com/news/zuken-bakes-ai-into-pcb-design-to-free-up-designer-for-creative-tasks)
- **KiCad MCP servers:**
  - mixelpixx KiCAD-MCP-Server (KiCad 9/10) has 263 tools in 21 categories. The main backend is the SWIG `pcbnew` API, IPC is experimental, and schematics are edited via `kicad-skip`. Tools cover routing (pad-to-pad, diff pair, vias, zones), Freerouting autoroute, placement, DRC/ERC, courtyard checks, JLCPCB (2.5M parts), Digi-Key and LCSC datasheets. Since v2.6.0 it fails loudly with `schematic_load_failed` instead of returning partial results. "Toolboxes" restrict the visible tool set because tool discovery alone did not reduce context. — [README](https://cdn.jsdelivr.net/gh/mixelpixx/KiCAD-MCP-Server@main/README.md)
  - Konnect-EDA (Orchis.ai) is a closed-source successor: a native KiCad 10 Rust plugin over IPC plus `kicad-cli`, no SWIG, 228 tools. — [same README](https://cdn.jsdelivr.net/gh/mixelpixx/KiCAD-MCP-Server@main/README.md)
  - kicad-mcp-pro offers server profiles (schematic_only, pcb_only, manufacturing, power, simulation, …) to shrink the tool surface, with DRC/ERC/DFM and schematic-vs-PCB footprint checks. — [PyPI](https://pypi.org/project/kicad-mcp-pro/2.3.2/)
  - MJP-Sys: 122 tools in 16 categories. — [GitHub](https://github.com/MJP-Sys/kicad-mcp-server)
- **tscircuit** keeps a prompt-benchmarks repo with an error-correction loop that re-calls the model up to a maximum until the circuit output meets expectations. No public scores found. — [GitHub](https://redirect.github.com/tscircuit/prompt-benchmarks)

### Inferences
- Diode's registry is the closest industrial analogue to Eisler's parts DB plus symbol/footprint library: each block bundles module code, a validated layout fragment, manufacturing data and notes from prior projects. Eisler's library entries could carry the same "validated layout fragment + lessons" fields.
- No commercial product claims LLM-driven routing of complex boards. Quilter uses RL and search, and Diode confines the LLM to placement hints. Eisler's model-routes choice is ahead of what industry ships, so expect it to be the weakest stage.
- Tool-surface curation (toolboxes, profiles) shows up independently in several MCP servers, which suggests large flat tool sets hurt agents in practice.

### Gaps
- Celus, CircuitMind (company), Cadstrom, ChipAgents, Silimate, Altium AI, SKiDL+LLM and Cadence JedAI were not researched; no architecture or results recorded.
- Flux AI Auto-Layout internals and any metrics were not read.
- The atopile agent harness internals (beyond EEBench) were not found.

## 3. Representation: what LLMs handle best

### Takeaway
Typed code or DSLs that compile to KiCad (Zener, ato, pcbGPT's Python DSL) plus engine-mediated actions beat both raw file or geometry emission and GUI operation. For routing, raw coordinate generation fails badly; native engine operations with compact S-expression state succeed. Vision helps with recognition but is weak on fine-grained wiring and geometric reasoning.

### Cited Findings
- PCBWorld (KDD'26 workshop) is a KiCad-based routing environment with 679 real boards and 8 engine-checked metrics. The LLM gets six actions (net_select, start_route, make_line, make_via, finish…) over 58 Python APIs, with state serialised as **S-expression keeping only routing-relevant fields** and an action history flagging the last rejected or no-effect action. On D3-A with GPT-5.4: **interactive CP 0.65 and 1.31 DRV, plan-and-execute CP 0.19 and 16.28 DRV, engine-free (emit geometry) CP 0.02 and 34.58 DRV**. GPT-5.4-nano engine-free produced 10% unloadable boards. — [arXiv 2607.05915 (HTML v4)](https://arxiv.org/html/2607.05915v4)
- EEBench authors: code representation "worked much better than GUI operation", spending less context on coordinates and menus and testing electronics rather than computer use. — [EEBench blog](https://eebench.org/blog/can-ai-design-circuit-boards-yet/)
- Diode chose Starlark because models already know Python-like code; only Zener's semantics need teaching. — [Diode blog](https://blog.diode.computer/llms-full.txt)
- A typed circuit interchange representation pipeline executed 88.7% of circuits in ngspice (62.7% under stricter accounting), versus **47.3% for direct netlist generation** (gpt-4o-mini, 150 circuits). — [arXiv 2609.26830](https://arxiv.org/abs/2609.26830)
- NetlistBench (MLCAD 2026; 2,342 cases): simple local SPICE edits reach 96–100%, device addition 41–83% and equivalence judgment 49–90%. **Accuracy degrades sharply with the number of sequential edits.** Reasoning helps weaker models but structure-preservation failures remain. — [arXiv 2608.12197](https://arxiv.org/abs/2608.12197)
- HWE-Bench used a plain-text "netX: Component|Pin|Function" netlist parsed to JSON, and datasheets converted Markdown→JSON by an LLM. Failures concentrated on high-pin-count parts ("context overload") and multiplexed pins. — [arXiv 2603.18102 HTML](https://arxiv.org/html/2603.18102)
- The SMPS study suggests that adapting text circuit representations could improve results. — [arXiv 2507.10639](https://arxiv.org/abs/2507.10639)
- Vision and spatial reasoning:
  - PCB-Bench (ICLR 2026): on basic wiring-error identification from images, Gemini-2.5-Pro scored 100% and GPT-5 90.9%, but open models scored 45–55%. On text placement/routing multiple-choice, frontier models scored 88–99%. Real-design comprehension showed little discrimination between models. — [paper notes](https://en.papernotes.org/ICLR2026/llm_evaluation/pcb-bench_benchmarking_llms_for_printed_circuit_board_placement_and_routing/); [ICLR](https://iclr.cc/virtual/2026/poster/10009621)
  - OmniLayout (1,681 schematic-coupled layouts, 77k IC placements) reports weak geometric reasoning, poor routability optimisation and inconsistent preservation of electrical function. — [arXiv 2607.03261](https://arxiv.org/abs/2607.03261)
  - OmniSch reports multimodal-model errors in component detection, topological connectivity and spatial layout interpretation of schematics. — [arXiv 2604.00270](https://arxiv.org/html/2604.00270)
  - PCBRouteAgent's planner uses board images plus structured data. — [arXiv 2611.08175](https://arxiv.org/abs/2611.08175)

### Inferences
- For Eisler: keep the model away from emitting raw .kicad_pcb geometry. Expose routing as engine operations (start at pad, segment to point, via, finish), return a compact routing-relevant S-expression or JSON view plus DRC deltas after every action, and flag rejected actions. The PCBWorld ablation is the strongest quantitative evidence found for this.
- Long multi-edit sessions on netlists degrade (NetlistBench), so schematic edits should be small, verified per step, and checked against a parity/ERC oracle rather than trusted cumulatively.
- Images are useful as a supplementary planner view (PCBRouteAgent) and for critic review, not as the sole source of geometry.

### Gaps
- No head-to-head study was found comparing KiCad S-expressions, SKiDL, atopile, tscircuit and JSON graphs on the same task.
- OmniLayout's per-model numbers and input format were not available from the abstract.

## 4. Knowledge and memory in this domain

### Takeaway
The working knowledge systems are: (1) validated, reusable sub-circuit or reference-design libraries (AnalogCoder tool library, Diode Registry, ~250 Zener reference designs); (2) datasheets pre-structured into JSON or Markdown and retrieved per part; (3) curated, self-evolving rule playbooks distilled from simulator-verified outcomes by a dedicated curator agent. Generic advice documents underperform task-matched references.

### Cited Findings
- AnalogCoder archives successful designs as modular sub-circuits for reuse. — [arXiv 2405.14918](https://arxiv.org/abs/2405.14918v1)
- AnalogAgent's Knowledge Curator distils execution feedback into an adaptive playbook and retrieves targeted guidance. — [arXiv 2603.23910](https://arxiv.org/abs/2603.23910)
- AnalogSAGE uses four stratified memory layers with experience grounded in simulation. — [arXiv 2512.22435](https://arxiv.org/abs/2512.22435)
- Long-Horizon Analog Bench: task-matched reference topology gave +18.7 points; general skill docs helped little or hurt. — [arXiv 2609.33356](https://arxiv.org/abs/2609.33356)
- Diode Registry: module + validated layout fragment + manufacturing data + notes from prior projects; the model searches and imports blocks before generating new ones. — [Diode blog](https://blog.diode.computer/llms-full.txt)
- Flux "Copilot Knowledge" stores user preferences and reusable logic, maintained by Flux experts and EEs. — [Flux](https://www.flux.ai/p/blog/flux-copilot-under-the-hood)
- HWE-Bench supplies a 2,914-IC datasheet knowledge base, with datasheets converted to structured JSON by an LLM; no ablation. — [arXiv 2603.18102](https://arxiv.org/html/2603.18102)
- PCB-Bench: QLoRA and RAG on Qwen2.5-7B raised semantic scores (SBERT ~0.22 to 0.48–0.60) but did not beat closed frontier models. — [paper notes](https://en.papernotes.org/ICLR2026/llm_evaluation/pcb-bench_benchmarking_llms_for_printed_circuit_board_placement_and_routing/)
- Summary-driven datasheet retrieval for component selection: the LLM writes a datasheet summary, and the summary embedding finds similar parts. — [MDPI Electronics 2026](https://www.mdpi.com/2079-9292/15/11/2301)
- D2S-FLOW: datasheet → SPICE model parameters. — [arXiv 2502.16540](https://arxiv.org/abs/2502.16540)
- SFgen: datasheet → symbol 86% and footprint 80% accuracy, which means roughly 1 in 5 generated footprints is wrong. — [arXiv 2607.19767](https://arxiv.org/abs/2607.19767)
- ChipNeMo (2023): a domain-adapted retriever improved RAG for chip-design Q&A; DAPT was the main lever. — [arXiv 2311.00176](https://arxiv.org/abs/2311.00176)
- Practitioners on HN note LLMs trained on old material may favour outdated parts (74-series, 741). — [HN thread](https://news.ycombinator.com/item?id=49569366)

### Inferences
- Eisler's lessons-across-designs memory should hold **verified** items only: subcircuits that passed ngspice, ERC and DRC, with their layout fragment, and rules distilled after a check failed then passed. A separate curator role should write them. Free-form "tips" docs are the pattern with negative evidence.
- Retrieval should be task-matched: a reference design for the specific regulator or interface, not a general handbook.
- At SFgen's 80% footprint accuracy, datasheet-derived footprints need independent deterministic verification (pad count and pitch vs the datasheet table, pin-1, courtyard) and, ideally, a second extraction pass compared for agreement before entering the library.
- Part selection needs live availability and lifecycle data to counter the model's bias towards legacy parts.

### Gaps
- No source quantified design-rationale capture or cross-project lessons-learned effects for PCB specifically.
- No published accuracy figures were found for datasheet pin-table extraction by frontier models in 2026.

## 5. Verification and known failure modes

### Takeaway
Verification stacks in working systems layer schema checks, structural/topological checks (ERC, floating pins, power-path tracing), SPICE across tolerance corners, DRC through the engine, and an evidence-required LLM reviewer. Each layer catches errors the others miss. The dominant LLM failure modes are connectivity and topology errors (dangling terminals, pin-role confusion, multiplexed pins), ignoring real-part derating, treating power nets like signals in layout, and producing confident but wrong analyses.

### Cited Findings
- Four non-nested levels: schema, topological validity, backend executability and component-set agreement. 10.7% of gpt-4o-mini circuits failed topology yet **simulated in ngspice with no error or warning**; for example, a dangling resistor in a divider gave 5.00 V instead of 2.50 V, silently. 4.7% passed topology but ngspice rejected them. Model repair from validator feedback raised topological validity from 40.0% to 84.4% with no regressions. The authors recommend reporting structural validation and simulation as separate stages. — [arXiv 2609.26830](https://arxiv.org/abs/2609.26830)
- EEBench failure: models reflexively "add a capacitor". A nominal 22 µF capacitor gave 11.4 µF at 4.7 V DC bias against a 545 µF need, so the rail fell below 3 V at 0.85 ms instead of holding 20 ms. Designs that pass at nominal values fail with real parts. Some models over-spend on the BOM. Grading uses worst-case tolerance corners. — [EEBench blog](https://eebench.org/blog/can-ai-design-circuit-boards-yet/)
- HWE-Bench failures: cross-module role confusion (a MOSFET gate label on a BJT collector), pin-multiplexing conflicts (one pin assigned several roles), omissions and hallucinated connections on ambiguous pins, and context overload on high-pin-count parts. Its verifier is a static rule checker (topology graph + pin matching) followed by LTspice transient. — [arXiv 2603.18102 HTML](https://arxiv.org/html/2603.18102)
- CIRCUIT benchmark (MIT, Feb 2025; older): 510 analog Q&A pairs. GPT-4o got 48.04% of final numeric answers but passed only 27.45% of unit tests (all variants correct). **Most errors came from topology reasoning**; math and formatting errors were rare. — [arXiv 2502.07980](https://arxiv.org/abs/2502.07980v1)
- PCB Gym (NeurIPS 2026 workshop): agents "route power rails like ordinary signals". Uses deterministic gates plus a rubric-based agentic grader. — [NeurIPS](https://neurips.cc/virtual/2026/161602)
- PCBWorld: plan-and-execute formed connections but not DRC-clean ones. LLMs scored 0.00 completion on the large-board split. Each action needs full inference (94 s per D2 board for GPT-5.4 vs 0.43 s for PPO). — [arXiv 2607.05915v4](https://arxiv.org/html/2607.05915v4)
- Diode: models "can sound confident" about circuits that wouldn't work, and simulation is the remedy. A false-positive-prone reviewer is "worse than no reviewer", so they require evidence per finding. — [Diode blog](https://blog.diode.computer/llms-full.txt)
- DRCY: multi-run consensus for reliability, and datasheet-grounded semantic pin checks that structural ERC cannot do. — [arXiv 2603.15672](https://arxiv.org/abs/2603.15672)
- SPICED: LLM detection of SPICE connection errors (floating nodes, missing connections) and parameter errors, with rules refined from false-positive feedback (GPT-3.5, 2024; older). — [arXiv 2408.16018](https://arxiv.org/abs/2408.16018)
- Quilter's bypass-cap auto-classification can misclassify, and engineers review the interpretation before layout. The highest-completion candidate was rejected because 3 mil trace/space is hard to fab. — [Quilter blog](https://quilter.ai/blog/compiling-an-ai-designed-computer)
- Reportedly, in a 2026 Altium Academy head-to-head an AI layout tool's board had 168 DRC violations versus 0 for a human. This is secondhand only; the original was not found. — [StationX](https://app.stationx.net/articles/ai-pcb-design)
- A LinkedIn commenter warns that optimising only for zero rule violations "will confidently miss the things that actual physics cares about" (opinion). — [Quilter 2026 layout review](https://www.quilter.ai/blog/the-2026-automated-pcb-layout-software-review-ai-vs-autorouters-vs-manual-design) context; [LinkedIn](https://pk.linkedin.com/in/nayyierkazi)

### Inferences
- Eisler's check stack should include an explicit topological/connectivity validator separate from ngspice, because ngspice silently accepts dangling terminals. Every SPICE gate should run tolerance and derating corners (capacitor DC bias, resistor tolerance, temperature), not nominal values only.
- Critics should be evidence-gated (cite a datasheet page or check output) and could use multi-run consensus to suppress false positives. DRCY and Diode both converged on this.
- Layout critics need specific power-net checks (width vs current, pours, via count on power paths) because "route power like signal" is a documented agent failure.
- Fab-capability rules (minimum trace/space by vendor) should be a hard gate, as in Quilter's candidate choice.

### Gaps
- No quantitative rate of hallucinated part numbers or unit errors was found in 2026 sources for frontier models.
- PCB Gym's per-failure-mode frequencies were not available.

## 6. Capability assessments of frontier models (2025–2026)

### Takeaway
As of late 2026, frontier models reach about 55–70% on simulation-graded small circuit tasks (EEBench). They do well on PCB knowledge Q&A (≈90%+ multiple choice) but are poor at end-to-end board-level schematics without a harness (≤8.15% on HWE-Bench, one-shot pipeline). They can route small or medium boards through KiCad's engine (GPT-5.4 CP 0.96 on small, 0.65 on medium, 0 on large) and pass joint place-and-route about a third of the time (PCB Gym 32.1%). Harnessed systems (pcbGPT 0.90 pass@1 on 20 embedded tasks; PCBRouteAgent 95–100% on mid splits) are far above unharnessed baselines.

### Cited Findings
- EEBench V1 leaderboard (Sep 1 2026): Claude Opus 5 61.6%, Grok 4.6 57.1%, Claude Fable 5.1 56.4%, Claude Fable 5 54.3%, Claude Opus 4.8 Max 51.4%. — [EEBench blog](https://eebench.org/blog/can-ai-design-circuit-boards-yet/)
- A later HN discussion of EEBench cites GPT-6 Astra 69.3 (first), Gemini 3.8 Flash 55.4, GPT-5.5 42.3 ± 10.1 and GPT-5.6 Sol 39.4 ± 8.7. Commenters say Opus 5 and Grok rarely score under 50% while Fable 5.1 sometimes "completely fails". These numbers supersede the September table. Variance across runs is large (±9–10 points). — [HN thread](https://news.ycombinator.com/item?id=49569366); [leaderboard](https://eebench.org/)
- HWE-Bench (Mar 2026; 300 board-level tasks, one-shot four-stage prompt pipeline): overall correct Claude Sonnet 4.5 8.15%, GPT-5.2 6.58%, Gemini 3.1 Pro 5.16%, DeepSeek-v3 5.12%, Qwen3-Max 5.03%, Grok-4 4.40%. Static-check pass ~72% and dynamic ~59% on average. The paper's text and tables disagree in places. — [arXiv 2603.18102 HTML](https://arxiv.org/html/2603.18102)
- PCBWorld routing (@5): GPT-5.4 CP 0.96 on D2, 0.65 on D3-A, 0.00 on D3-B; Freerouting 1.00 / 0.80 / 0.78; PPO 1.00 / 0.86 / 0.45. Qwen3.5-397B CP 0.33 on D2. Capability scales with model size. — [arXiv 2607.05915v4](https://arxiv.org/html/2607.05915v4)
- PCBRouteAgent: 100% / 94.9% / 100% / 40% clean-pass on D2 / D3-A / D3-B / D3-C. — [arXiv 2611.08175](https://arxiv.org/abs/2611.08175)
- PCB Gym: 32.1% of frontier-LLM attempts produced DRC-clean, fully routed boards (joint placement and routing, 2–12 layers, Zener-specified designs). — [NeurIPS 2026](https://neurips.cc/virtual/2026/161602)
- PCB-Bench text multiple-choice: Claude-Opus-4.1 93–99%, GPT-5 88–99%. Image wiring-error ID: Gemini-2.5-Pro 100%, GPT-5 90.9%. — [paper notes](https://en.papernotes.org/ICLR2026/llm_evaluation/pcb-bench_benchmarking_llms_for_printed_circuit_board_placement_and_routing/)
- Long-Horizon Analog Bench: 8–78% full-spec pass across 15 configurations. — [arXiv 2609.33356](https://arxiv.org/abs/2609.33356)
- EngDesign (NeurIPS 2025 D&B) moves to simulation-driven functional verification across nine engineering domains. Results were not read. — [arXiv 2509.16204](https://arxiv.org/abs/2509.16204)
- MMCircuitEval (multimodal circuit benchmark, Jul 2025) exists; numbers not read. — [arXiv 2507.19525](https://arxiv.org/pdf/2507.19525)
- PCB-QA has 480 Q&A pairs from early-stage KiCad files at the netlist/schematic stage. — [arXiv 2606.23704](https://arxiv.org/html/2606.23704)
- Practitioners (HN): LLMs are good at schematic capture, datasheet review and embedded C, but break down on routing 6+ layer boards. One reports a working 3-layer RP2040 routed by a model first time (anecdote). — [HN](https://news.ycombinator.com/item?id=49569366)
- Diode: remaining model weaknesses are RF, power delivery and high-speed routing, with less rework each release. — [Diode blog](https://blog.diode.computer/llms-full.txt)
- Quilter's demo highlights that human expertise remains critical for high-speed design. — [All About Circuits](https://www.allaboutcircuits.com/news/for-the-first-time-ai-designs-computerin-less-than-a-week/)

### Inferences
- The gap between harnessed and unharnessed results (HWE-Bench 8% one-shot vs pcbGPT 90% with tools and checks) suggests the harness contributes more than model choice. Benchmark variance (±10 points on EEBench) means Eisler should run several attempts and compare the critic and check results rather than trust one run.
- Model-driven routing is plausible for 2–4 layer boards of moderate density when driven through KiCad's router with per-step DRC. It is not yet plausible for large or dense boards (0.00 on PCBWorld D3-B; 40% on PCBRouteAgent D3-C). Eisler should budget for this: decompose routing (critical nets first, power as pours or wide traces, keep accepted routes) and cap the per-action latency cost.

### Gaps
- No benchmark measures the full Eisler scope (brief → schematic → parts → layout → fab outputs) end to end; PCB Gym is closest but excludes part selection.
- Per-model PCB Gym and OmniLayout results were not obtained.
- No independent replication of Quilter, JITX or Cadence productivity claims was found.
