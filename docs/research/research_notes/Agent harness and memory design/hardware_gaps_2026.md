# Hardware-design agents: gaps left by the first pass (products, open tooling, benchmarks, small open models, datasheet extraction, practitioner evidence) — as of 2026-12-06

Companion to `hardware_design_agents.md` (the first pass). Items that note already covers (PCBWorld, PCBRouteAgent, PCB Gym,
EEBench V1 September table, HWE-Bench, pcbGPT, PCBSchemaGen v1 summary, SFgen, NetlistBench summary, AnalogCoder, AnalogAgent,
Long-Horizon Analog Bench, Diode/Zener, Quilter, Flux, DRCY, MAGE, Siemens Fuse, Zuken CR-8000 2026, Cadence ChipStack,
mixelpixx KiCAD-MCP-Server, kicad-mcp-pro 2.3.2, MJP-Sys) are only cross-referenced here. Every finding below comes from a page
fetched in this session (2026-12-06). Source tags: **[primary]** = the organisation's own page, paper, repository, data file or the
forum post itself; **[secondary]** = press, aggregator or third-party write-up. Evidence tags: *(measured)* = numbers from a stated
procedure; *(self-reported)* = authors'/vendor's own numbers on their own setup; *(vendor claim)* = marketing figure with no method;
*(demo)*; *(anecdote)*; *(opinion)*. Where only an arXiv abstract page was read, this is stated. Model names are printed exactly
as the sources print them.

## 1. Products and companies not yet covered: what they do, how they are built, and what they measure

### Takeaway
The 2026 commercial entrants (Celus agentic Design Assistant, Circuit Mind AVE, Cadence AuraStack, Synopsys AgentEngineer, Altium
agentic requirements) share one pattern: an agent plans, asks the engineer to approve, calls deterministic engines that are
treated as ground truth, and attaches a source (datasheet, rule, analysis) to each recommendation. None of them publishes an
independently measured accuracy, error-catch rate or false-positive rate. Cadence AuraStack is the only big-vendor product
demonstrated doing agentic PCB placement and routing, and its numbers are customer-cited speed-ups with no stated method. Altium's
2026 agentic features sit in requirements management, not schematic or layout. No 2026 news was found for JITX, Zuken (beyond the
first pass) or Siemens after DAC 2026.

### Cited Findings
**CELUS (Munich; component-to-architecture design platform)**
- Oct 29 2026: CELUS "launched an agentic workflow for its Design Assistant", in beta. It captures intent (interfaces, power
  budget, cost, compliance) into an "Intent Document" with a step-by-step plan; "Nothing runs until the engineer approves the
  plan, and the engineer can stop, redirect or edit the work at any step." It produces a system block diagram, researches
  components "citing the datasheet or specification behind each recommendation", proposes fixes for errors the project reports,
  checks the design against the Intent Document and flags unmet requirements, and ranks substitutes for expensive or long-lead
  parts by price, lead time or preferred supplier. *(vendor claim)* — [CELUS press release via Webull](https://www.webull.com/news/15831653762606080) [primary]
  - Scale figures in the same release: >60,000 engineers in >100 countries, >560,000 components, Design Assistant in production
    since May 2025; export of block diagrams, reference schematics and BOMs to Altium Designer, KiCad, Siemens Xpedition and
    Autodesk Fusion. The only performance statements are unmeasured: fewer revision rounds, and "each request takes longer than a
    single prompt". — [same](https://www.webull.com/news/15831653762606080) [primary]
- Nov 30 2026 CEO interview: the grounding layer is the **CUBO**, "a digital datasheet" contributed by manufacturers (application
  circuits, interfaces, BOM details, footprints, lifecycle status) that sits on top of the component library; "Every
  recommendation links back to the CUBO or datasheet behind it"; the assistant "reviews its own output against the stated
  requirements". CELUS is "opening the platform through the Model Context Protocol (MCP)" (which tools are exposed is not stated).
  ~70,000 users; RECOM added 37 power designs in October. No benchmarks. — [Embedded Computing Design Q&A](https://embeddedcomputing.com/technology/processing/eda-tools/toolchains-for-ai-at-the-edge-cloud-a-qa-with-tobias-pohl-the-co-founder-and-ceo-of-celus) [secondary]

**Circuit Mind (London; ACE schematic generation, AVE schematic verification)**
- Oct 28 2026: raised $25M ($18.5M Series A led by Norwest plus a previously unannounced seed; $33.4M total) and launched AVE
  ("Agentic Verification Engine"): a "swarm" of agents that "trace every connection and bus for mismatches with pin tables or
  operating voltages", working from component datasheets plus any customer review checklists, and the system "reviews its own
  findings before they reach an engineer". The wider platform layers agents over a "patented, physics-based engine that tests
  each design decision against electrical limits"; whether AVE uses it is not stated. "The report gives no customer figures
  specific to AVE, so its error-catching performance is not yet quantified." Design-app figures quoted (Los Alamos four-hour
  board, Schneider 90%+ effort reduction, 25% BOM cost cut) are "company-cited or early-evaluation results". — [Let's Data Science](https://letsdatascience.com/news/circuit-mind-raises-25m-and-launches-ai-schematic-verificati-66997b17) [secondary]
- Feb 12 2026: Circuit Mind published a "study" including "a peer-reviewed assessment by Los Alamos National Laboratory"; the
  news item gives no sample size, baseline or numbers. — [Embedded Computing Design](https://embeddedcomputing.com/technology/ai-machine-learning/circuit-mind-study-finds-ai-automation-driving-measurable-gains-in-circuit-design-efficiency) [secondary]

**ChipAgents (Alpha Design AI; RTL design and verification agents)**
- The only technical number is from Jan 8 2025: VerilogEval-v2 "97.4%, solving 152 out of 156 tasks", VerilogEval-Human 99.4%
  (155/156). The underlying LLMs are not named; the method is "language models with advanced search algorithms" plus simulation
  and debugging tools. There is no independent verification, only a "as of January 7, 2025" disclaimer. *(self-reported)* — [PR Newswire](https://prnewswire.com/news-releases/chipagents-achieves-state-of-the-art-results-on-nvidias-verilogeval-benchmark-302344902.html) [primary]
- Cross-reference: the first pass records that VerilogEval is near-saturated and that an independent 2026 re-run of MAGE fell
  from 95.7% (self-reported) to 76.3% (see `hardware_design_agents.md` §1).

**Silimate (YC S23; frontend chip design copilot)**
- Mar 11 2026: an AI copilot that "can identify bugs, trace root causes and optimize chip performance" (PPA: finds inefficient
  logic paths and suggests changes). It runs through a CLI integrated with VS Code; in a live demo it traced a known bug in a
  processor design and "generated a patch to fix the issue". "Licensed and in production with multiple Fortune 500 companies and
  chip unicorns" (none named). No measured results. *(demo)* — [Stanford Daily](https://stanforddaily.com/2026/03/11/silimate-ceo-pioneers-ai-debugger/) [secondary]

**Altium (Renesas)**
- "Agentic Requirements Engineering" in Requirements Portal, included in every Altium Develop and Agile Teams subscription.
  Parts: Engineering Assistant ("see a preview in the UI, review and apply"; "No change happens without your approval"),
  AI-Assisted Importer (spreadsheets, PDFs, notes to structured requirements), AI Skills (team processes as reusable agent
  instructions), Background Agents (risk/traceability scanning; "Coming soon"). It links requirements to PCB projects but
  describes **no AI features for schematic capture or PCB layout**. No measured results. — [Altium blog](https://resources.altium.com/p/introducing-agentic-requirements-engineering) [primary]
  - Date conflict: the fetched English page shows "Created October 14, 2026"; a search snippet of a localized copy showed
    2026-07-28. The fetched date is used here.

**Cadence AuraStack AI Super Agent (PCB and advanced packaging; announced Jul 15 2026)**
- Runs on Allegro AI Studio. Three layers: a natural-language orchestration layer (English, Japanese, Korean); a physics layer
  (Celsius thermal, Clarity 3D, Sigrity X, MSC Nastran/Marc); a compute layer (NVIDIA Blackwell on Millennium M2000). JedAI is not
  mentioned. — [All About Circuits](https://allaboutcircuits.com/news/cadence-claims-industry-first-agentic-ai-platform-for-pcb-and-advanced-packaging) [secondary]
- Demo on a 5G smartphone board (66-page schematic, 10 layers) *(demo)*:
  - BOM cost optimisation, reported at −28% component cost.
  - A sub-agent finds a missing PMIC model, extracts data from its PDF datasheet and generates the symbol and footprint.
  - Celsius thermal analysis runs in the background during placement and proposes layout changes before routing.
  - The agent routes MIPI differential pairs and critical clocks, runs DRC, and extracts topology for SI checks.
  - [same](https://allaboutcircuits.com/news/cadence-claims-industry-first-agentic-ai-platform-for-pcb-and-advanced-packaging) [secondary]
- Headline numbers ("2X faster time to market", "up to a 15X leap in engineering productivity") come without a method. Partner
  figures relayed by Cadence: TSMC "100X productivity boost in trace implementation" with quality said to match manual routing;
  Forvia Hella placement of 300 components went from up to four days to about four minutes. *(vendor claim)* Human-in-the-loop:
  the agent asks before acting and presents thermal placement changes rather than applying them. No GA date or pricing in the
  article. — [same](https://allaboutcircuits.com/news/cadence-claims-industry-first-agentic-ai-platform-for-pcb-and-advanced-packaging) [secondary]

**Synopsys AgentEngineer + Autopilot Platform (Sep 28 2026; GA planned end of 2026)**
- Architecture in three layers:
  - Long-horizon "AgentEngineer" super agents orchestrate task agents, evaluate intermediate results and decide next steps.
  - Task agents do bounded work with defined inputs and outputs; an AgentEngineer or an engineer can invoke them.
  - A tool layer of Synopsys engines: "These engines execute the requested work but do not establish goals or make decisions."
    The blog calls these engines the ground truth for validating outcomes.
  - The platform supplies "context intelligence, persistent memory", tool and data connectors, and telemetry and governance.
  - "Engineering teams can establish checkpoints where people inspect results, validate decisions, and redirect the workflow",
    starting with frequent review and reducing it over time.
  - Customers can "choose among commercial, open-source, and fine-tuned language models".
  - [Synopsys blog](https://www.synopsys.com/blogs/chip-design/long-horizon-agentengineer-solutions.html) [primary]
- Seven AgentEngineers: Verification, Implementation, AMS, Manufacturing, Meshing, Blaze (combustion) and **EMC** ("PCB EMI/EMC
  analysis and design iteration"). Results: "up to 50× faster verification closure, 20% higher coverage" across ">50 customer
  engagements", and one engagement with "10% to 30% productivity improvement in RTL code generation". No customer, design,
  baseline or method is named. *(vendor claim)* — [same](https://www.synopsys.com/blogs/chip-design/long-horizon-agentengineer-solutions.html) [primary]

**Adjacent academic system (verification agent design pattern)**
- UCAgent (Mar 2026), block-level functional verification:
  - It uses a pure-Python verification environment (Picker/Toffee), "so the LLM does not have to generate SystemVerilog
    verification code".
  - A configurable **31-stage workflow** has an automated checker on every stage, plus hierarchical labels on generated
    artifacts for traceability.
  - Up to 98.5% code coverage and 100% functional coverage on UART, FPU and integer-divider modules. *(self-reported; abstract
    only)*
  - [arXiv 2603.25768](https://arxiv.org/abs/2603.25768) [primary]

### Inferences
- The industry design matches Eisler's: plan → human approval → agent calls deterministic engines → evidence-linked findings.
  Synopsys's sentence that engines "do not establish goals or make decisions" is a usable statement of the oracle/actor split.
- Vendors publish adoption and speed-up claims, not error rates. Eisler cannot borrow any accuracy prior from them and has to
  measure its own critics' catch and false-positive rates.
- CELUS's CUBO approach (manufacturer-curated "digital datasheets" with footprints and lifecycle status) shows that production
  part selection relies on curated structured data rather than on-the-fly extraction. Eisler's parts database plays the same
  role and should record provenance per field.
- UCAgent's "checker after every stage" plus "don't make the model write the verification language" maps directly onto Eisler's
  calculation scripts and deterministic check scripts.

### Gaps
- Cadence's own AuraStack press-release page and Design News's Circuit Mind ACE/AVE pages returned HTTP 403. Futurum's reported
  September 2026 rollout and consumption pricing for AuraStack were seen only in search snippets and are not used.
- No 2026 Cadence **JedAI**-specific agentic PCB material was found; AuraStack coverage does not mention JedAI.
- ChipAgents' 2026 business news (Series A2, ARR growth, >120 customers) appeared only in search snippets; Business Wire returned
  403. No 2026 technical results for ChipAgents were found.
- **JITX**: no 2026 announcements were found (searches returned 2025 material only).
- **Zuken**: nothing beyond the first pass. **Siemens**: no October–November 2026 announcements beyond Fuse (Mar 2026) and DAC
  2026, which the first pass covers.
- Circuit Mind's Los Alamos "peer-reviewed assessment" itself was not found or read.

## 2. Open tooling in late 2026: KiCad 10 IPC API, KiCad MCP servers and plugins, SKiDL, atopile, tscircuit, Zener

### Takeaway
KiCad 10's IPC API works only in the PCB editor, only against a running GUI, and cannot plot or export. So every KiCad 10 agent
tool edits `.kicad_sch` as a file and uses `kicad-cli` for ERC, DRC and exports. Schematic-editor IPC plugins, headless
`kicad-cli` API mode and IPC export are KiCad 11 features. The KiCad MCP ecosystem has fragmented: one forum user guessed there
are "123 different KiCad AI tools". The servers have converged on staged or on-demand tool sets (a ~2K-token starter kit against
~23K tokens for all tools), `kicad-cli` as the source of verdicts, and explicit "ERC/DRC clean ≠ good design" disclaimers.
Measured results exist only for code-first generation: SKiDL in PCBSchemaGen (§4), and Zener in Diode's work and PCB Gym (first
pass). tscircuit and template-block tools publish none.

### Cited Findings
**KiCad 10 IPC API (primary, KiCad developer docs)**
- "KiCad 9 and 10 only support IPC API plugins in the PCB Editor." "KiCad 11 adds support for plugins in the Schematic Editor." — [KiCad dev docs, For Add-on Developers](https://dev-docs.kicad.org/en/apis-and-binding/ipc-api/for-addon-developers/) [primary]
- "The IPC API in KiCad 9 and 10 only supports communication with a running instance of the KiCad GUI." "Support for running in
  headless mode through `kicad-cli` was added for KiCad 11." — [same](https://dev-docs.kicad.org/en/apis-and-binding/ipc-api/for-addon-developers/) [primary]
- "The IPC API in KiCad 9 and 10 has no support for plotting or exporting files from KiCad designs" (added in KiCad 11).
  `kicad-python` is the official Python binding, "a wrapper around the Protobuf-based API". The API covers "many (but not all)"
  of what the SWIG bindings allowed. In 10.0.1, stdout/stderr from IPC plugin actions goes to the warning messages system. — [same](https://dev-docs.kicad.org/en/apis-and-binding/ipc-api/for-addon-developers/) [primary]
- A third-party project confirms that "KiCad 10's IPC API ships schematic _types_ but no schematic _commands_"; "there is no live
  schematic editing endpoint yet". — [kicad-buddy on PyPI](https://pypi.org/project/kicad-buddy/) [primary]
- KiCad 10.0.0 was released 2026-03-20. Agent-relevant additions:
  - CSV import and export of the Symbol Editor pin table.
  - Design Blocks extended to the PCB editor.
  - Design variants.
  - Pin/gate swap with forward and back annotation between schematic and PCB.
  - A track-tuning overhaul aimed at consistency "between the router and DRC", plus time-domain constraints and tuning profiles.
  - The release post does not mention the IPC API or kicad-cli changes.
  - [KiCad 10.0.0 release post](https://www.kicad.org/blog/2026/03/Version-10.0.0-Released/index.html) [primary]
- A JLCPCB case study used KiCad 10.0.4 (Sep–Nov 2026). — [JLCPCB blog](https://jlcpcb.com/blog/gpt-6-astra-pcb-design-in-kicad) [secondary]

**KiCad MCP servers and plugins (new since the first pass, or updated)**
- **kicad-buddy 0.1.0** (Aug 15 2026; MIT; KiCad 9/10):
  - 62 tools: session/escape-hatch 8, PCB 25, schematic 12, validation/manufacturing 7, libraries 10.
  - Schematic tools write `.kicad_sch` directly after a `.bak` backup and warn if the file is open. PCB edits each "land as one
    undoable step" inside a KiCad commit.
  - `pcb_fabrication_package` refuses to build if DRC has errors, unless explicitly overridden.
  - Stated limits: `pcb_add_tracks` "draws the given segments and checks nothing"; schematic coordinates must sit on the 1.27 mm
    grid or KiCad will not treat connections as made; action names are not stable across KiCad versions; the API server is off
    by default.
  - [PyPI](https://pypi.org/project/kicad-buddy/) [primary]
- **Konnect** (mixelpixx; successor of KiCAD-MCP-Server):
  - A single Rust binary with 228 tools in 21 on-demand toolsets. "Konnect's router loads a starter kit (~2K tokens) and lets
    the model pull in toolsets on demand"; listing all 228 tools costs ~23K tokens.
  - PCB edits go through the KiCad 10 IPC API ("real-time and undo-aware"). Schematics use "Direct `.kicad_sch` S-expression
    editing with atomic writes (no KiCAD required)". kicad-cli runs ERC, DRC, Gerber and PDF.
  - Autorouting is Specctra export → local Freerouting → SES import; unsupported geometry is rejected before any change.
  - Now "commercial and closed source" as Konnect-EDA; this repository stays AGPL-3.0 and is being archived.
  - [Konnect README](https://raw.githubusercontent.com/mixelpixx/konnect/HEAD/README.md) [primary]
- **KiCad Agentic MCP** (nevenfo; Aug 27 2026; fork of Konnect v0.2.2, AGPL-3.0):
  - 202 tools. Schematic placement and wiring "by pin name". PCB place, move, rotate and route through IPC, so changes can be
    undone with Ctrl+Z. Connectivity, power-rail and decoupling checks.
  - "Verdicts come from `kicad-cli`, not the model"; if ERC/DRC cannot run, the tool reports an error. It cannot author new
    library parts.
  - Author's results *(self-reported)*: 6 golden tasks × 3 runs = 18/18 (the author says this "is not a success rate for
    arbitrary boards"); a 3-component demo went from 5 to 0 unconnected items with 11 segments and no DRC errors; board
    operations take <1 s of server time, while a full AI interaction takes ~6–7 min.
  - [KiCad forum](https://forum.kicad.info/t/kicad-agentic-mcp-an-ai-assistant-that-edits-your-board-through-kicads-own-api-and-lets-kicad-decide-whether-the-result-is-good/71403) [primary]
- **kicad-mcp-pro** (v4.27.1 on GitHub; first pass recorded 2.3.2):
  - Starts in a `default` profile of "25 read-only review tools instead of the complete expert catalog". Other profiles are
    `build` (controlled edits), `release` (manufacturing, "human-gated handoff") and `expert`/`full` ("only for advanced trusted
    clients").
  - Progressive disclosure is documented.
  - Its SI/PI/EMC/thermal tools are "first-order, closed-form estimates (typically ~5–10% accuracy)", "not a substitute for a
    2D/3D field solver". The project calls itself "a professional first-pass design and review assistant, not an automated
    sign-off authority".
  - [GitHub](https://github.com/oaslananka/kicad-mcp-pro) [primary]
- **Boulder Hardware skills** (Dec 1 2026; MIT; Claude plugin set for KiCad 10):
  - A board is assembled from 19 templates and 23 pre-checked Python circuit blocks. The model chooses and connects blocks and
    sets parameters, and a deterministic generator writes `.kicad_sch`/`.kicad_pcb`: "The language model does not draw the
    schematic freehand."
  - Trace width, via current and impedance come from calculator scripts with cited sources. ERC/DRC run via kicad-cli: "ERC 0
    and DRC 0 show that the files are consistent, not that the design is good."
  - Not an autorouter. It also creates footprints and symbols from datasheet numbers. No measured results.
  - [KiCad forum](https://forum.kicad.info/t/boulder-hardware-open-source-claude-skills-that-generate-and-review-kicad-10-boards-feedback-wanted/72601) [primary]
- **Micius Harness** (shipped separately from the Micius-Flash model, not open): a "Capability Broker" that "scopes and validates
  which tools the model can invoke for a domain and workflow stage", plus an Engineering Viewer for layouts, netlists, waveforms,
  boards and schematics. — [Micius-Flash model card](https://huggingface.co/zhiman-ai/Micius-Flash) [primary]

**Code-first representations**
- **SKiDL**: PCBSchemaGen has the LLM write SKiDL Python that "compiles into KiCad-compatible schematics, netlists"; its harness
  and results are in §4. — [arXiv 2602.00510v2](https://arxiv.org/html/2602.00510v2) [primary]
  - A Hacker News commenter says coding agents are good with SKiDL schematics and that code-driven routing "does not exist yet".
    *(opinion)* — [HN, Copperhead thread](https://news.ycombinator.com/item?id=49610059) [primary]
- **tscircuit** docs prescribe an agent loop *(no measured results)*:
  - Install the tscircuit skill (syntax, CLI workflows, component guidance, layout conventions).
  - "First create a complete, readable placement and netlist", then "run tsci check placement, inspect the PCB image, and fix
    overlaps or missing connections before enabling routing".
  - Make one focused change at a time, and check that both pins of each passive are connected.
  - "Enable routing only after the placement and connectivity are credible."
  - [tscircuit docs](https://docs.tscircuit.com/guides/circuit-generation/generating-circuit-boards-with-ai) [primary]
- **atopile**: the GitHub releases page shows v0.14.0 (Jan 31, "Complete core rewrite") and pre-releases up to v0.14.1004 (Feb
  12), with v0.12.5 still marked "Latest". The notes mention no agent, MCP, KiCad 10, layout or simulation features. — [atopile releases](https://github.com/atopile/atopile/releases) [primary]
- **Zener / diodeinc `pcb`**: ten releases between 0.4.101 (Nov 11) and 0.4.110 (Dec 4 2026), but the release entries carry no
  notes. — [diodeinc/pcb releases](https://github.com/diodeinc/pcb/releases) [primary]
- **Copperhead** ("Cursor for circuit boards", Show HN about Sep 2026, 250 points): its own hardware IR compiles to KiCad files,
  with "deterministic engines and continuous verification". Simulation, DFM and fab ordering were "in progress". — [HN](https://news.ycombinator.com/item?id=49610059) [primary]

### Inferences
- On KiCad 10, Eisler cannot drive the schematic or exports through IPC, and cannot use IPC headless. A file-level S-expression
  writer plus `kicad-cli` for ERC/DRC/parity/exports is the only fully headless route. IPC is useful only for live, undoable PCB
  edits with the GUI open, which matters if Eisler wants KiCad's interactive router primitives. Revisit when KiCad 11 ships
  headless IPC, schematic plugins and IPC export.
- Tool-surface limiting has converged across independent projects: read-only defaults, stage profiles, an on-demand starter kit
  (~2K vs ~23K tokens), and stage-scoped capability brokers. For small models with limited context this is stronger evidence for
  stage-scoped tool sets than anything in the first pass.
- Boulder's "model picks pre-checked blocks; a deterministic generator writes the files" is the low-variance end of the design
  space. Eisler's validated sub-circuit library could expose the same block-selection interface to weaker models.
- kicad-buddy's 1.27 mm grid note is a concrete schematic-writer invariant Eisler's file tooling should enforce: an off-grid pin
  silently fails to connect.

### Gaps
- KiCad 11 release timing was not found. The IPC operation list (tracks, vias, zones, commit/undo, DRC, ratsnest) is not on the
  docs page that was read.
- `mcp-server-kicad` (split schematic/project/PCB servers) and the "377-tool expert catalog" figure for kicad-mcp-pro were seen
  only in search snippets; the PyPI pages did not render.
- No 2026 atopile agent harness details; an unofficial "atopile agent skill" appeared only in a search snippet.
- Zener changes in Nov–Dec 2026 are unknown because the release notes are empty.
- No measured comparison of MCP servers was found. The only numbers are each author's own demos.

## 3. Benchmarks not covered: PICBench, CorrectBench, RTLLM 2.0, and board-level/PCB benchmarks from Sep–Dec 2026

### Takeaway
PICBench (photonics), CorrectBench (HDL testbenches) and RTLLM 2.0 (RTL) are 2024–25 chip and photonic benchmarks of limited
direct use to PCB work. CorrectBench's idea transfers: validate the checker itself against several imperfect implementations.
Few new board-level benchmarks appeared in Sep–Dec 2026. SchGen v2 (Nov 28) gives no numbers in its abstract. The new harness
evidence that transfers best comes from AIChipBench (Nov 24) and the 2026 RTL "synthesis-in-the-loop" studies:
- Feedback that localises the first mismatch more than doubles acceptance.
- Passing visible tests does not establish correctness.
- Simulation pass rates overstate hardware readiness.
- Sampling configuration moves pass rates as much as model choice.

### Cited Findings
**Named benchmarks**
- **PICBench** (Feb 5 2025, HKUST(GZ)): "dozens" of photonic IC design problems; the LLM outputs a netlist; an open-source
  simulator checks syntax and functionality against expert solutions; prompt-engineering techniques are compared. The abstract
  page gives no numbers. — [arXiv 2502.03159](https://arxiv.org/abs/2502.03159) [primary; abstract only]
- **CorrectBench** (Qiu, Zhang, Drechsler, Schlichtmann, Li; Nov 13 2024), automatic testbench generation with functional
  self-correction *(self-reported; abstract only)*:
  - It validates generated testbenches using "only the RTL specification in natural language", with a validation success rate
    of 88.85%.
  - Overall pass ratio is 70.13%, against 52.18% for the previous LLM framework and 33.33% for direct generation. On sequential
    circuits it reaches "almost 5 times the pass ratio of the direct method".
  - The corrector uses bug information from self-validation.
  - [arXiv 2411.08510](https://arxiv.org/abs/2411.08510) [primary]
  - A different "CorrectBench" exists: a NeurIPS 2025 D&B benchmark of general LLM self-correction (arXiv 2510.16062), not
    hardware. This name collision was seen in search results only.
- **RTLLM 2.0** (inside OpenLLM-RTL, ICCAD'24; arXiv Mar 2025): "augmented to 50 hand-crafted designs", each with a description,
  test cases and correct RTL. The same work adds AssertEval (18 designs), RTLCoder-Data (80K samples) and a 7K
  verification-filtered subset. The abstract page gives no model numbers. — [arXiv 2503.15112](https://arxiv.org/abs/2503.15112) [primary; abstract only]

**New or updated in 2026 (board-level and RTL)**
- **SchGen** (Microsoft authors per its GitHub link; v1 May 28, **v2 Nov 28 2026**): an LLM-suited "semantically grounded code
  representation" for editable schematics that uses relative placement and wires by pin name, "transforming a geometry-driven
  generation problem into a semantics-driven matching task". The dataset is built from open-source hardware via a human–agent
  pipeline. It claims to beat alternative representations and larger general LLMs on wire-connectivity accuracy and functional
  correctness; the abstract gives no figures. — [arXiv 2605.30345](https://arxiv.org/abs/2605.30345) [primary; abstract only]
- **PCB-QA** (MLCAD'26; Jun 10 2026; UNSW/Calgary): 480 YES/NO questions over 8 open-source KiCad projects (pin connections,
  datasheet, SPICE behaviour). The **representation result** *(measured)*: a proposed JSON format beat native KiCad exports
  (netlist + SPICE) for every model. Per-model numbers are in §4. — [arXiv 2606.23704](https://arxiv.org/html/2606.23704) [primary]
- **OmniLayout** (Jul 2026, revised Sep 2026): placement reasoning on 1,681 layouts from EAGLE XML designs, with failure-mode
  frequencies *(measured)*:
  - 79.82% of parsed placements have at least one pad or SMD overlap, and 72.89% go beyond the board boundary.
  - Models put about 80% of components on the top layer.
  - They "treat placement as spatial packing and ignore netlist connectivity".
  - Similarity to the reference layout stays below 60%.
  - Combining all feedback tools "does not consistently help".
  - Per-model numbers are in §4. — [arXiv 2607.03261](https://arxiv.org/html/2607.03261) [primary]
- **AIChipBench** (Nov 24 2026; Mila/McGill/Princeton/UPenn) *(measured)*: agents write synthesizable RTL for quantized LLM
  decoders on an Alveo U250 FPGA (Vivado 2024.1).
  - Agents: Sol 5.6, Astra 6, Opus 5.5 and Fable 5.1. Correctness acceptance was 61.2%, 49.8%, 55.9% and 48.3% respectively.
  - **Feedback that locates the first state mismatch beat output-only feedback in all 12 agent–task cells**, by 25.0–46.9
    points. Pooled acceptance rose from 144 to 295 of 384, and agent-hours per accepted design fell from 13.4 to 6.5.
  - 148 designs passed every public test but failed final acceptance. On regrading, 45 of 69 accepted designs failed a new
    sequence.
  - Acceptance fell from 252/288 at 1 step to 115/288 at 16 steps.
  - 489 of 1,888 attempts hit the budget cap without submitting.
  - Adapting a scaffold beat building from interfaces (408 vs 239 of 704 attempts).
  - No open-weight model was run as an agent.
  - [arXiv 2611.33093v1](https://arxiv.org/html/2611.33093v1) [primary]
- **Synthesis-in-the-loop RTL evaluation** (Mar 11 2026; NYU et al.) *(measured)*:
  - Setup: 32 models, 202 VerilogEval + RTLLM tasks, 5 attempts, Icarus → Yosys (Nangate45) → simulation, scored by a Hardware
    Quality Index (HQI).
  - "Simulation-based pass rate systematically overstates hardware readiness."
  - Tiers: 13 frontier models have Global HQI >71, 11 sit at 53–68 and 8 fall below 53. Best was Gemini-3-Pro (87.5% coverage,
    85.1 Global HQI).
  - "Proprietary models fail late" (elaboration, synthesis timeout). "Open-weight models fail early" with "structural RTL
    discipline violations", attributed to "training on simulation-grade rather than synthesis-grade RTL".
  - The best-of-five vs single-attempt gap is 3.8–22.1 HQI points.
  - [arXiv 2603.11287](https://arxiv.org/html/2603.11287v1) [primary]
- **"Configuration over selection"** (Apr 18 2026; NYU et al.) *(measured)*: 26 open-source models on VerilogEval + RTLLM with
  Icarus + Yosys/ABC.
  - A 108-configuration hyperparameter sweep per model shows up to a **25.5% pass-rate gap** for the same model.
  - Configuration rankings have near-zero cross-benchmark rank correlation, so a tuned config does not transfer between
    benchmarks.
  - Example: Qwen-3.5 397B on VerilogEval had best/worst pass@1 of .845/.600.
  - [arXiv 2604.17102](https://arxiv.org/html/2604.17102v1) [primary]
- **Layered formal guidance** (Nov 23 2026): formal properties as an intermediate layer between natural-language spec and RTL
  (spec augmentation, a property-consistency check, then counterexample-guided refinement), on RTLLM and open IPs. The abstract
  gives no numbers. — [arXiv 2611.30766](https://arxiv.org/abs/2611.30766) [primary; abstract only]

### Inferences
- AIChipBench's localized-first-mismatch result is the strongest new quantitative support for Eisler returning *where* a check
  failed (the first failing net, pin or DRC location), not just pass/fail. PCBSchemaGen's pin-level vs binary feedback ablation
  (§4) points the same way.
- "Passes the visible tests, fails acceptance" (148 designs) and "simulation overstates readiness" argue for hidden or held-out
  checks in Eisler: corners, regraded sequences and fab rules the generator never saw.
- CorrectBench's trick of judging a testbench by how many imperfect implementations it rejects could validate Eisler's own
  calculation scripts and critic rules against deliberately faulty designs.
- The 25.5-point configuration spread means any small-model trial in Eisler must sweep temperature, top-p and reasoning settings
  per stage before concluding a model "can't" do the task.

### Gaps
- PICBench per-model numbers and any feedback-loop results were not read (abstract only). The search snippet's figure of "24
  problems" is not confirmed.
- No RTLLM 2.0 per-model table was read in the OpenLLM-RTL paper.
- CorrectBench's venue (DATE 2025, per a 2026 survey snippet) and its model list were not confirmed from a fetched page.
- No new board-level PCB benchmark with numbers from Sep–Dec 2026 was found beyond those in the first pass (PCB Gym,
  PCBRouteAgent). SchGen v2's numbers need the full paper. Micius's "PCB Agent" benchmark (§4) is of unknown provenance.
- LLM4Circuit (listed as a gap in the first pass) was not looked up.

## 4. Small and open models (7–40B) on hardware tasks, and fine-tuned EDA models

### Takeaway
The most useful evidence is PCBSchemaGen v2 (KiCad-compatible schematics via SKiDL, run inside a heavy harness):
- **Gemma-4-31B scored 81.3% Pass@1** on PCBBench (Hard 47.1%), level with DeepSeek V3.2 (81.6%) and about 13 points below
  GPT-5.4 (94.0) and Gemini 3.1 Pro (94.3). Without the datasheet-derived pin knowledge graph it fell to **26.8%**; with binary
  rather than pin-level feedback, to 57.7%.
- The other 24–31B models were Devstral-24B 65.6, Qwen3-Coder-30B 48.8 and Qwen3.5-27B 40.2. InternLM3-8B scored 12.7.

On multi-step netlist editing a 30B MoE model collapses: NetlistBench Qwen3-30B-A3B scores 28% at 3 steps and 0–1% at 6–15. On
placement, Qwen3.6-35B-A3B and Qwen3.5-9B are near the bottom of OmniLayout. No 27–35B model has published PCB routing results.
EEBench's Nov 19 leaderboard has no open-weight 27–35B entry. Domain fine-tunes show large self-reported gains: Micius-Flash 27B,
ChipLingo 8B/32B, AnalogSeeker 32B, CodeV-R1 7B and OpenRTLSet Qwen2.5-Coder. But licences and availability limit them:
Micius-Flash is non-commercial, ChipLingo is unreleased and AnalogSeeker is research-only.

### Cited Findings
**Board-level schematic generation: PCBSchemaGen v2** — [arXiv 2602.00510v2](https://arxiv.org/html/2602.00510v2) [primary] *(self-reported by the framework's authors, measured on their benchmark)*
- Harness:
  - A frozen LLM writes SKiDL that compiles to KiCad schematics and netlists.
  - A per-IC schema knowledge graph built from datasheets: a 32-role pin ontology and four constraint templates, 47 IC entries,
    2–6 used per task.
  - A 5-layer verifier: ERC, pin-role compatibility, subcategory templates, VF2 subgraph isomorphism for topology, and power
    invariants. It returns a continuous reward with pin-level error localisation.
  - A Thompson-sampling refinement search. Budget: 4 LLM calls per trajectory (1 generation + up to 3 verifier-driven
    refinements), 15 trajectories per model–task pair.
  - Evaluation ran April 2026. — [arXiv 2602.00510v2](https://arxiv.org/html/2602.00510v2)
- Pass@1 (%) on PCBBench (62 tasks: Easy/Medium/Hard → All) and Open-Schematics-Eval (OSE, 165 tasks: All (Hard)): — [arXiv 2602.00510v2](https://arxiv.org/html/2602.00510v2)

| Model | Size | PCBBench Easy | Medium | Hard | All | OSE All (Hard) |
|---|---|---|---|---|---|---|
| InternLM3-8B | ~8B | 27.1 | 11.7 | 0.0 | 12.7 | 2.3 (0.1) |
| Qwen3.5-27B | 27B | 54.5 | 44.9 | 21.2 | 40.2 | 44.2 (31.1) |
| Qwen3-Coder-30B | 30B | 83.1 | 54.0 | 5.9 | 48.8 | 18.3 (5.9) |
| Llama-4 Scout | 17B active (MoE) | 81.2 | 61.4 | 2.0 | 50.5 | 11.0 (2.6) |
| Devstral-24B | 24B | 93.3 | 78.3 | 16.9 | 65.6 | 25.1 (12.2) |
| **Gemma-4-31B** | 31B | 98.0 | 91.9 | 47.1 | **81.3** | 69.8 (63.4) |
| DeepSeek V3.2 | not stated | 97.6 | 88.8 | 53.7 | 81.6 | 45.3 (30.3) |
| MiniMax M2.5 | not stated | 94.9 | 88.3 | 36.9 | 76.0 | not run |
| Gemini 3.1 Flash-Lite | closed | 94.5 | 89.0 | 35.7 | 75.9 | 52.9 (37.5) |
| GPT-5.4 | closed | 95.3 | 98.6 | 85.1 | 94.0 | 79.3 (70.7) |
| Gemini 3.1 Pro | closed | 96.9 | 98.8 | 84.3 | 94.3 | not run |
| Circuitron baseline system (Gemma-4 backbone) | 31B | 53.3 | 54.2 | 10.2 | 41.9 | 20.7 (3.2) |

  - Caveats: the OSE column was partly garbled in extraction; values were checked against the paper's prose (Gemma drop 81.3 →
    69.8; GPT-5.4 drop 94.0 → 79.3). The fetched text did not explicitly confirm that every row used the full knowledge-graph
    and verifier stack, though all share the 4-call refinement budget. Circuitron is a prior system used as a baseline. Which
    Devstral 24B release was used is not stated.
- Ablations on Gemma-4-31B, overall (Hard):
  - Knowledge graph: none **26.8 (2.0)**; component-only 77.6 (36.1); schema KG 81.3 (47.1).
  - Feedback granularity: binary 57.7 (11.8); category-level 60.4 (13.3); **pin-level 81.3 (47.1)**.
  - Refinement: i.i.d. Pass@4 60.5; greedy 78.4; the paper's Thompson sampling 81.3.
  - Removing in-context exemplars: 78.0 → 72.0 (20-task subset). — [arXiv 2602.00510v2](https://arxiv.org/html/2602.00510v2)
- Refinement gain averaged over all models: PCBBench 39.2% → 65.6% from T=1 to T=4 (Hard 8.2 → 35.4); OSE 16.7 → 38.7. — [arXiv 2602.00510v2](https://arxiv.org/html/2602.00510v2)
- Verifier trust: Cohen's κ = 0.91 against senior engineers on a 300-sample audit; false-accept 6.7%, false-reject 2.7%. — [arXiv 2602.00510v2](https://arxiv.org/html/2602.00510v2)
- Cost and latency: the open-weight arm used ~3,000 single-A100 GPU-hours (run on 8×A100). Mean time per trial: Gemini 3.1 Pro
  55.2 s, GPT-5.4 67.2 s, Gemma-4-31B 114.5 s, InternLM3-8B 130.2 s, **Qwen3.5-27B 631.8 s**. — [arXiv 2602.00510v2](https://arxiv.org/html/2602.00510v2)

**Netlist editing: NetlistBench** — [arXiv 2608.12197](https://arxiv.org/html/2608.12197) [primary] *(measured; non-thinking unless noted)*

| Category (%) | Claude Sonnet 4.6 | GPT-4.1 | Gemini 2.5 Flash | Qwen3.6-Flash | **Qwen3-30B-A3B (open)** | DeepSeek-V4-Flash | DS-V4-Flash + thinking |
|---|---|---|---|---|---|---|---|
| Device removal | 100 | 100 | 100 | 98 | 97 | 100 | 100 |
| Parameter edit | 100 | 99 | 98 | 99 | 96 | 98 | 99 |
| Device addition | 83 | 72 | 57 | 54 | 43 | 41 | 55 |
| Equivalence judgment | 90 | 67 | 61 | 55 | 56 | 49 | 97 |
| Compound 3-step | 80 | 71 | 70 | 34 | 28 | 44 | 74 |
| Compound 6-step | 57 | 58 | 33 | 6 | 1 | 18 | 63 |
| Compound 9-step | 56 | 51 | 21 | 2 | 1 | 6 | 50 |
| Compound 12-step | 41 | 39 | 17 | 0 | 0 | 1 | 33 |
| Compound 15-step | 26 | 34 | 6 | 0 | 0 | 0 | 31 |
| Overall | 82 | 71 | 64 | 47 | 41 | 55 | 81 |

- Thinking raised DeepSeek-V4-Flash from 55 to 81 overall; on the paired subset it lifted DeepSeek-V4-Flash and Qwen3.6-Flash by
  ~30–40 points. It "does not consistently surpass the strongest non-thinking model" and does not remove the long-horizon drop.
  Qwen3-30B-A3B is the only 7–40B open model tested. — [same](https://arxiv.org/html/2608.12197) [primary]

**Placement: OmniLayout** (zero-shot setting; the extracted tables were partly garbled, so treat the alignment as approximate) — [arXiv 2607.03261](https://arxiv.org/html/2607.03261) [primary] *(measured)*

| Model | Size | P-Pass % | RR | E2E Pass |
|---|---|---|---|---|
| GPT-5.5 | closed | 72.04 | 0.90 | 15.23 |
| GPT-5-mini | closed | 98.99 | 0.84 | 41.11 |
| Claude Sonnet 4.6 | closed | 90.18 | 0.76 | 27.84 |
| Gemini 3.1 Pro | closed | 42.89 | 0.34 | 16.55 |
| LLaMA 4 Maverick | 400B open | 99.46 | 0.82 | 43.37 |
| Ministral 3 14B | 14B open | 99.52 | 0.85 | 34.62 |
| **Qwen3.6-35B-A3B** | 35B (3B active) open | 13.21 | 0.31 | 5.31 |
| Qwen3.5-9B | 9B open | 1.61 | 0.31 | 0.47 |

- In the agentic "all tools" setting, overlap (lower is better) was Claude Sonnet 4.6 0.004, GPT-5.5 0.005, LLaMA 4 Maverick
  0.051 and Ministral 14B 0.065. The Qwen models have no agentic results. — [same](https://arxiv.org/html/2607.03261) [primary]

**Netlist/schematic question answering: PCB-QA** (480 questions; native KiCad netlist+SPICE vs the proposed JSON) — [arXiv 2606.23704](https://arxiv.org/html/2606.23704) [primary] *(measured)*
- Accuracy, native → JSON: Claude Sonnet 4.6 0.79 → 0.90; Gemini 3 Flash Preview 0.86 → 0.93; GPT 5.4 Nano 0.55 → 0.88;
  **Llama 3.3 70B Instruct (open) 0.48 → 0.84**. PDF input for GPT 5.4 Nano scored 0.43 on a 25% subset. No Qwen, Gemma or other
  open models were tested. — [arXiv 2606.23704](https://arxiv.org/html/2606.23704)

**EEBench leaderboard data (generated 2026-11-19; 13 tasks; most entries 39 attempts, i.e. 3 per task; each lab's own CLI scaffold, e.g. Claude Code, Codex CLI, Gemini CLI, Grok CLI, Muse Code, Mistral Vibe)** — [EEBench leaderboard data file](https://eebench.org/src/leaderboard-data.js?v=argon-high-20261014) [primary] *(measured)*
- 36 entries. Top: Gemini 4 Carbon 83.9 ±6.1 (Gemini CLI; $6.11/task), Gemini 4 Neon 79.2, Claude Fable 5.2 (xhigh) 77.3,
  Claude Opus 5.5 (xhigh) 75.0, GPT-6.2 Astra 74.6. — [EEBench leaderboard data file](https://eebench.org/src/leaderboard-data.js?v=argon-high-20261014)
- Effort matters for the same model: Claude Opus 5.5 scored 75.0 at xhigh and 68.9 at high; Claude Opus 4.8 scored 51.4 at max
  and 35.2 at high. — [EEBench leaderboard data file](https://eebench.org/src/leaderboard-data.js?v=argon-high-20261014)
- Small closed model: Claude Haiku 5.5 scored 67.1 ±9.3 ($0.71/task), against Claude Haiku 4.5 at 3.5. — [EEBench leaderboard data file](https://eebench.org/src/leaderboard-data.js?v=argon-high-20261014)
- **No entry is identifiable as an open-weight 27–35B model.** Mistral Large 4 scored 50.1. Meta's Muse Wonder 1.0, Muse Spark
  1.3 and Muse Ember 1.0 scored 62.7, 49.4 and 42.8 respectively, all on the "Muse Code" scaffold; the data file does not state
  whether any of these are open weights. — [EEBench leaderboard data file](https://eebench.org/src/leaderboard-data.js?v=argon-high-20261014)
- This table supersedes the September numbers in the first pass. — [EEBench leaderboard data file](https://eebench.org/src/leaderboard-data.js?v=argon-high-20261014)

**RTL (Verilog) results for open models**
- Synthesis-in-the-loop study *(measured)*:
  - Coverage / Global HQI / Expected HQI for open-weight models: DeepSeek-V3.2 59.4/58.8/46.2; Kimi-K2.5 62.1/62.2/52.7; GLM-5
    62.5/62.6/50.4; MiniMax-M2.5 60.3/63.0/49.7; Qwen3.5-397B 55.2/58.2/47.5; GPT-OSS-120B 56.3/58.8/40.9; LLaMA-4-Maverick
    50.0/48.8/38.0.
  - **Mistral-Nemo (the only small open-weight model tested) 22.3/18.1/9.4.**
  - No 7–40B fine-tuned Verilog models were tested.
  - [arXiv 2603.11287](https://arxiv.org/html/2603.11287v1) [primary]
- The configuration study included GPT-OSS 20B, Qwen-3 30B and Qwen-3.5 35B, but their numbers appear only in figures. Qwen3 30B
  is noted for high token counts and verbosity variance. — [arXiv 2604.17102](https://arxiv.org/html/2604.17102v1) [primary]
- OpenRTLSet (Jun 2026, UIUC; ~131k Verilog modules) fine-tunes *(self-reported)*:
  - VerilogEval-Machine pass@1, base → fine-tuned on 131k: Qwen2.5-7B 0.047 → 0.579; **Qwen2.5-32B 0.526 → 0.651**;
    Granite3.3-8B 0.120 → 0.471.
  - VerilogEval-Human pass@1 after fine-tuning: Qwen2.5-32B 0.424, Qwen2.5-7B 0.284, Granite 0.207.
  - The methods section names Qwen2.5-Coder 7B/32B.
  - [arXiv 2606.10285](https://arxiv.org/html/2606.10285) [primary]
- CodeV-R1-7B (distill-then-RL with adaptive DAPO; v5 Feb 23 2026) *(self-reported; abstract)*:
  - Pass@1 of 68.6% on VerilogEval v2 and 72.9% on RTLLM v1.1, "exceeding the performance of 671B DeepSeek-R1 on RTLLM".
  - Model, training code and dataset are released.
  - [arXiv 2505.24183v5](https://arxiv.org/abs/2505.24183v5) [primary]

**Domain-specialised open or semi-open models**
- **Micius-Flash** (zhiman-ai; arXiv Nov 4 2026; HF repo created Nov 22 2026). — [arXiv 2611.10015](https://arxiv.org/abs/2611.10015) [primary]; [HF model card](https://huggingface.co/zhiman-ai/Micius-Flash) [primary]
  - **27.36B params** (BF16), 262,144-token context, text, image and video input.
  - Training: a knowledge-tree data flywheel; specialised teachers merged by multi-teacher on-policy distillation; coding and
    agentic examples "checked with compilation, simulation, sandbox execution".
  - **Licence: "Zhiman Non-Commercial Research License v1.0"**, so commercial or internal commercial use needs a separate licence.
    The arXiv abstract calls it "open-source".
  - Base model not stated.
  - Self-reported scores vs a "same-size reference" *(self-reported; "should not be interpreted as an independent reproduction")*:

    | Benchmark | Micius-Flash | Same-size ref |
    |---|---|---|
    | VerilogEval-v2 | 86.80 | 77.80 |
    | RTLLM-v2 | 79.10 | 65.10 |
    | NetlistBench | 83.80 | 69.80 |
    | PCB-Bench (vision) | 80.60 | 80.00 |
    | RFSchemBench | 72.40 | 66.80 |
    | CircuitSense | 71.00 | 69.80 |
    | Rule2DRC | 48.30 | 4.90 |
    | CVDP-static | 58.90 | 43.70 |
    | ChipBench | 50.40 | 39.10 |
    | "PCB Agent" | 83.30 | 60.00 |
    | "Semiconductor Agent" | 62.41 | 45.22 |
    | MMLU-Pro | 84.20 | 83.60 |

- **ChipLingo** (Apr 30 2026; Ickylin AI; Qwen3 base) *(self-reported, LLM-as-judge)*. — [arXiv 2604.27415](https://arxiv.org/html/2604.27415) [primary]
  - EDA-Bench (short-answer EDA tool and flow questions): Qwen3-8B 26.85%; Qwen3-32B 36.30%; DeepSeek-v3.2 56.28%;
    **ChipLingo-8B 59.70%**; **ChipLingo-32B 70.02%**; Claude-Sonnet-4.5 71.11%; GPT-5.4 72.35%.
  - Training strategy on Qwen3-8B (EDA-Bench / general-ability average): partial fine-tuning with frozen bottom layers 59.7 /
    68.0; full fine-tuning 61.0 / 63.3; LoRA 46.8 / 67.1; base 26.85 / 70.7.
  - **Without training on retrieval scenarios, adding *correct* retrieved context hurt the adapted model** (DAP-only 48.2 → 42.7).
    With retrieval training it helped (59.7 → 64.8).
  - Weights are not released; EDA-Bench is "planned for public release".
- **AnalogSeeker** (Qwen2.5-32B-Instruct; v2 Nov 2025, v3 Jun 2026) *(self-reported; abstract)*:
  - 85.04% on AMSBench-TQA, "15.67% point improvement over the original model". The downstream op-amp design result is
    qualitative only.
  - Weights are on Hugging Face "for research use".
  - [arXiv 2508.10409v2](https://arxiv.org/abs/2508.10409v2) [primary]

### Inferences
- **27–35B models can do structured board-level schematic subtasks when the harness carries the knowledge and the checking.**
  Remove the datasheet-derived pin knowledge graph and Gemma-4-31B drops from 81.3% to 26.8%. Replace pin-level verifier
  feedback with pass/fail and it drops to 57.7%. These components correspond to Eisler's parts database, library and
  deterministic checks. The harness gives much of the lift, but a gap of
  roughly 13 points overall and ~38 on hard tasks remains against GPT-5.4 and Gemini 3.1 Pro.
- Model choice inside the class matters a lot: Gemma-4-31B 81.3 vs Qwen3.5-27B 40.2 on the same harness. Qwen3.5-27B also took
  ~5.5× longer per trial, because verbosity costs wall-clock time on local hardware. Pick by measured task results, not
  parameter count.
- Multi-step edit chains are the cliff. Qwen3-30B-A3B is near 0% from 6 dependent edits onward. If Eisler uses a small model, the
  harness must decompose work into single verified edits, re-derive state from files after each one, and never ask the model to
  carry a chain of edits in its head.
- Weak models gain most from a better representation (PCB-QA: Llama 3.3 70B 0.48 → 0.84 with JSON). An LLM-oriented JSON view of
  the KiCad netlist is a cheap win for small models.
- Placement and routing are where small models are weakest or unmeasured. Qwen3.6-35B-A3B was near the bottom of OmniLayout,
  and no 27–35B routing results exist (the first pass records Qwen3.5-397B at only 0.33 on PCBWorld's smallest split). A
  plausible split is a small model for schematic and library sub-steps and a frontier model, or a deterministic engine, for
  placement and routing.
- Domain fine-tuning pays off on narrow tasks (ChipLingo-8B more than doubled its EDA score; CodeV-R1-7B beat a 671B model on
  RTLLM). But the fine-tuned models available today are RTL, analog or semiconductor oriented, not PCB layout. Micius-Flash's
  non-commercial licence matters if Eisler is ever used commercially. A community merge named
  "Qwen3.8-27B-MindMeld-…-Micius-Flash" exists on Hugging Face, which suggests (unconfirmed) that Micius-Flash shares
  Qwen3.8-27B's architecture.
- ChipLingo's finding that correct retrieval can hurt a domain-adapted model unless it was trained on retrieval scenarios is a
  warning for Eisler's retrieval if it ever swaps in a fine-tuned small model.

### Gaps
- **No hardware-benchmark results were found for Inkling 2 Mini, Muse Glimmer 30B, Qwen3.8-27B, Qwen4-35B-A3B, GLM-4.7-Flash or
  Devstral Small 2** (unless PCBSchemaGen's "Devstral-24B" is Small 2, which it does not say).
- No open 7–40B results were found for HWE-Bench, PCBWorld, PCB Gym or Long-Horizon Analog Bench beyond what the first pass
  records. EEBench has no open-weight mid-size entry.
- No PCB-routing result exists for any 7–40B model.
- Per-model numbers for GPT-OSS 20B, Qwen3 30B and Qwen3.5 35B in the configuration study are only in figures and were not
  extracted.
- Micius-Flash's "same-size reference" model and its "PCB Agent" benchmark are not identified. Its NetlistBench 83.8 is not
  comparable with the NetlistBench paper's own settings.
- ChipNeMo successors from NVIDIA: none with open weights was found. ChipExpert (Llama-3-8B, 2024) appeared only in a search
  result and was not read.

## 5. Datasheet extraction and part selection with LLMs in 2026: measured accuracy and how production systems verify it

### Takeaway
No large-scale 2026 measurement of pin-table or package-dimension extraction accuracy was found. The only measured pin-identity
numbers are from one open-source project's 15-part hand-verified test: 44% text-only, 56% with a gated vision fallback, 62%
vision-only. An EMNLP 2026 industry paper shows a worse failure mode: a run can pass output-fidelity checks with fabricated source
text when a structured-output constraint silently disabled the extraction tools. Production and near-production systems avoid
trusting raw extraction. They use:
- curated manufacturer data (CELUS CUBOs);
- a source citation for every recommendation (CELUS, Circuit Mind AVE);
- cross-checks against the ordering table and count/naming/uniqueness gates;
- tool-call trace audits;
- an independent verifier calibrated against engineers (PCBSchemaGen, κ = 0.91).

### Cited Findings
- **Pin-identity accuracy** (open-source datasheet-parser, PR merged Sep 22 2026; 15-part hand-verified ground truth)
  *(measured, small sample)*:
  - Accuracy: text-only 44%; **gated merge 56%** (vision runs only when the text pinout is "poorly grounded"); vision-only 62%
    (slow); broad arbitration 53% (rejected).
  - Vision renders the pinout page with PyMuPDF and reads pins through a Qwen endpoint. It is "noisy run-to-run".
  - Known misses: multi-variant analog parts (AD536/537), the `~` AC symbol on bridges, crystals.
  - **Ordering-table variant check**: when the ordering table names a package that no extracted variant matches, the parser
    re-extracts that package with a focused prompt and installs the result only if it passes count, naming and uniqueness checks.
    Example: W25Q128JVSIM had been extracted as a 16-pin SOIC-300mil instead of the 8-pin SOIC.
  - [GitHub PR #26](https://github.com/NaniBer/datasheet-parser-new/pull/26) [primary]
- **"Fidelity Is Not Enough"** (Aug 28 2026; EMNLP 2026 Industry Track) *(measured; abstract only)*:
  - In one run "a structured-output constraint had silently disabled tool use, and the model answered anyway, with fabricated
    source text". The model never opened the datasheet, and "Only the per-tool trace exposed it".
  - A two-rule silent-failure detector that checks only *which tools were called* raised no flag on 207 clean extractions
    across three model families and caught all 50 planted faults.
  - The authors: "the tool layer buys portability and observability rather than accuracy" and pays off "only once a document
    outgrows the context window".
  - The corpus is small: 37 hand-curated claims.
  - [arXiv 2608.28439](https://arxiv.org/abs/2608.28439) [primary]
- **Footprint geometry from drawings** (LLM4-IC8K, Jul 2025): the ICGeo8K dataset has 8,608 samples (4,138 hand-crafted, 4,470
  synthetic). "current LMMs severely suffer from inaccurate geometric perception" on IC mechanical drawings (pin count, pin
  centres, pin dimensions). A two-stage model trained on synthetic and then real drawings outperforms them; the abstract gives
  no numbers. — [arXiv 2508.03725](https://arxiv.org/abs/2508.03725) [primary; abstract only]
- **Datasheet → pin knowledge graph inside a schematic harness**: PCBSchemaGen builds per-IC schema entries (32-role pin
  ontology) from datasheets. Removing them cut Gemma-4-31B from 81.3% to 26.8%. Its verifier agreed with senior engineers at
  κ = 0.91, with 6.7% false-accept and 2.7% false-reject. — [arXiv 2602.00510v2](https://arxiv.org/html/2602.00510v2) [primary]
- **Production practice**:
  - CELUS grounds on manufacturer-contributed CUBOs (footprints, lifecycle status, application circuits) and links each
    recommendation to "the CUBO or datasheet behind it". — [Embedded Computing Design](https://embeddedcomputing.com/technology/processing/eda-tools/toolchains-for-ai-at-the-edge-cloud-a-qa-with-tobias-pohl-the-co-founder-and-ceo-of-celus) [secondary]
  - The CELUS agentic workflow ranks substitutes for long-lead parts by price, lead time or preferred supplier. — [press release](https://www.webull.com/news/15831653762606080) [primary]
  - Circuit Mind AVE agents check every connection and bus "for mismatches with pin tables or operating voltages" from
    datasheets; no accuracy is published. — [Let's Data Science](https://letsdatascience.com/news/circuit-mind-raises-25m-and-launches-ai-schematic-verificati-66997b17) [secondary]
  - Cadence's AuraStack demo has a sub-agent extract a missing PMIC's data from a PDF datasheet and generate the symbol and
    footprint *(demo, no accuracy)*. — [All About Circuits](https://allaboutcircuits.com/news/cadence-claims-industry-first-agentic-ai-platform-for-pcb-and-advanced-packaging) [secondary]
  - In JLCPCB's GPT-6 Astra case study, the agent compared 120 pin-to-pad pairs against the original specification. The first
    schematic-parity run found 46 issues, mainly missing Manufacturer/Rating fields and an intentionally unconnected SYNC pin;
    these were fixed in the source data with no exclusions. Some BOM entries remain generic and "must be confirmed before
    ordering". — [JLCPCB blog](https://jlcpcb.com/blog/gpt-6-astra-pcb-design-in-kicad) [secondary]
  - KiCad 10's Symbol Editor can import and export the pin table as CSV, a deterministic path for pin data into symbols. — [KiCad 10.0.0 release](https://www.kicad.org/blog/2026/03/Version-10.0.0-Released/index.html) [primary]
- **Practitioner comment on part data**: "the BOM is usually the part that gets stuck, not the layout", and a question whether
  part selection checks JLCPCB stock. *(opinion)* — [KiCad forum, Boulder thread](https://forum.kicad.info/t/boulder-hardware-open-source-claude-skills-that-generate-and-review-kicad-10-boards-feedback-wanted/72601) [primary]

### Inferences
- With measured pin-identity accuracy between 44% and 62% on hard parts in one project, and SFgen's 80% footprint accuracy (first
  pass), Eisler's library builder should treat every datasheet-derived pin table and footprint as untrusted until it passes
  deterministic gates:
  - pin count matches the package in the ordering table;
  - pin names are unique and each pin is assigned once;
  - pad count, pitch and body size match the mechanical table;
  - pin-1 location and courtyard pass.
  - Where the gates disagree, require two independent extractions (text and rendered-page vision) to agree.
- The ordering-table cross-check is a cheap, high-value rule: many wrong pinouts are the wrong package *variant*, not a garbled
  read.
- Eisler's extraction runs should log tool calls and fail loudly if the datasheet-read tool was never called or returned nothing.
  The fabricated-source failure passes any value-only check.
- Carry a provenance link (datasheet page and table) on every extracted field, as CELUS and Circuit Mind do with
  recommendations. Critics can then verify against the source instead of trusting the database.

### Gaps
- A 2026 Springer *J. Intelligent Manufacturing* paper on a technical-datasheet extraction pipeline and benchmark (search
  snippets: GPT-4.1 and GPT-4o error rates >64% and >77%, a fine-tuned model at 85.62% strict accuracy, GPT-5 at 48.26%) could not
  be fetched (authentication redirect). These figures are **unverified** and should not be cited.
- No 2026 measurement of frontier-model accuracy on full pin tables (100+ pins), package mechanical dimensions, or electrical
  parameter tables at scale was found.
- No published false-positive or catch rates were found for any commercial datasheet-grounded schematic reviewer (Circuit Mind
  AVE, CELUS self-review). DRCY's figures are in the first pass.
- The DATE 2026 library-generation paper (proceedings PDF returned 404) and an ICML 2026 footprint paper were not read.

## 6. Practitioner evidence in 2026 on AI-generated schematics and layouts (EEVblog, KiCad forum, Hacker News, other forums)

### Takeaway
Practitioner evidence in 2026 is anecdote, not measurement. The only firsthand fabricated-board outcome found is one HN user's
two working boards, generated from KiCad sources by a script, with placement and routing done by hand. Engineers credit LLMs with
review chores (TODO and error checks, BOM and stock optimisation, netlist cross-referencing, datasheet questions). They are
sceptical of autonomous layout. Recurring complaints:
- answers follow the prompt's framing (the model confirmed two opposite decoupling strategies with equal confidence);
- no spatial sense ("A schematic is a VISUAL communication medium");
- specifying the task takes longer than doing it;
- evaluation overload from many overlapping KiCad AI tools.

The most detailed public "AI-built KiCad board" (JLCPCB/GPT-6 Astra) is clean on ERC, DRC and parity but was never fabricated,
and its own FAQ says the routing was reused from an earlier task.

### Cited Findings
**EEVblog "Claude Code for pcb design?" (Mar 15–19 2026; first page read)** — [EEVblog thread](https://www.eevblog.com/forum/eda/claude-code-for-pcb-design/) [primary]
- The opening poster used a Claude hardware agent (kicad-happy skill) to generate a schematic and layout from scratch: "Very slow
  and not impressive, but clearly a lot of potential". *(anecdote)* — [EEVblog thread](https://www.eevblog.com/forum/eda/claude-code-for-pcb-design/)
- leo938 used Claude alongside KiCad on a 4-layer Linux board (SD, Ethernet, DSI) for TODO and error checks, JLCPCB basic vs
  extended BOM optimisation, stock checks and parts from existing footprints. Claude did not draw the schematic or layout. It
  "might help prevent a respin or two"; no board outcome reported. *(anecdote)* — [EEVblog thread](https://www.eevblog.com/forum/eda/claude-code-for-pcb-design/)
- paulca: Claude read and edited a netlist and drafted a BOM that needed review; it helped convert yosys output into 74HC logic.
  "A schematic is a VISUAL communication medium"; Claude "confirmed both decoupling strategies with equal confidence" depending on
  the prompt's framing. *(anecdote)* — [EEVblog thread](https://www.eevblog.com/forum/eda/claude-code-for-pcb-design/)
- Opinions:
  - "faster to do it by hand than to explain to LLM what I want to do" (Unixon).
  - "Pretty looking tracks mean almost nothing when it comes to whether or not a PCB layout is fit for purpose" (AndyC_772).
  - Hardware training data is scarce or "non existent" (BadeBhaiya, Siwastaja, Smokey).
  - Liability and IP ownership concerns (negativ3, AndyC_772). — [EEVblog thread](https://www.eevblog.com/forum/eda/claude-code-for-pcb-design/)
- No one reported a fabricated board that worked or failed. — [EEVblog thread](https://www.eevblog.com/forum/eda/claude-code-for-pcb-design/)

**KiCad forum (Aug–Dec 2026)**
- KiCad Agentic MCP thread (Aug 27–28):
  - lufe: he could lay out the 3-component demo "faster than writing the prompt"; the agent "already did" make bad design
    decisions.
  - RaptorUK compared the agent to a subcontractor: if checking and reworking takes longer than doing it yourself, do it
    yourself. devbisme countered that you can do other work while it runs; halachal would accept slow overnight runs if the
    result is good.
  - The author conceded the demo shows the control loop works "but not that it saves time".
  - *(opinion/anecdote)* — [KiCad forum](https://forum.kicad.info/t/kicad-agentic-mcp-an-ai-assistant-that-edits-your-board-through-kicads-own-api-and-lets-kicad-decide-whether-the-result-is-good/71403) [primary]
- "How to review a schematic with a local AI LLM" (Sep 19–24) *(anecdote)*:
  - Nobody reported results from a local model; Gemma4:12b was only suggested.
  - kdsch: Claude "does very well when it has access to the netlist" and recommends ngspice netlists; it is "reasonably good"
    on images of simple subcircuits.
  - koraks: feeding schematics directly to mainstream LLMs is "abysmal". A colleague's PCB-file review mixed sensible points,
    obvious points and suggestions that ignored deliberate design choices.
  - [KiCad forum](https://forum.kicad.info/t/how-to-review-a-schematic-with-a-local-ai-llm/71692) [primary]
- Boulder Hardware skills thread (Dec 1–3):
  - MartinS questions the need for yet another MCP or skill set, since Claude can script KiCad directly. He notes "little
    collaboration" between projects and guesses at "123 different KiCad AI tools".
  - devbisme: "It now takes more effort to evaluate the usefulness of software than it does to create it." *(opinion)*
  - [KiCad forum](https://forum.kicad.info/t/boulder-hardware-open-source-claude-skills-that-generate-and-review-kicad-10-boards-feedback-wanted/72601) [primary]

**Hacker News: "Show HN: Copperhead – Cursor for circuit boards" (about Sep 2026; 250 points, 115 comments)** — [HN](https://news.ycombinator.com/item?id=49610059) [primary]
- ecesena: "I made 2 PCBs with Claude". A Python script and shared netlist generated the KiCad sources; kicad-cli did validation and
  Gerbers; **placement and routing were done manually**; both were fabricated at PCBWay and "both work". This is the only
  firsthand fabricated-and-working outcome found. *(anecdote)* — [HN](https://news.ycombinator.com/item?id=49610059)
- avsteele: Astra created and modified schematics and placed and routed via computer use: "I'm not satisfied with the routing but
  it isn't terrible." ac29 sends Codex output "directly to the JLCPCB ordering form" (no outcome given). HeyLaughingBoy: AI for
  layout "wasn't very helpful". *(anecdote)* — [HN](https://news.ycombinator.com/item?id=49610059)
- Opinions: "Placement was NP-hard before LLMs and it still is. The real question is whether they beat classical autorouters on
  anything" (marcy_74); LLM tools are suited to "hobby people doing simple PCBs" (Aurornis). — [HN](https://news.ycombinator.com/item?id=49610059)

**Vendor-published "AI designed it" case study**
- JLCPCB, "GPT-6 Astra PCB Design in KiCad" (Sep 14 2026, updated Nov 10) *(demo)*:
  - Board: a TPA3116D2 stereo amplifier, 44 × 34 mm, 2 layers, 45 footprints, 120 SMD pads, KiCad 10.0.4.
  - Reported ERC 0, DRC 0 (with zone refill), unconnected 0 and parity 0 after fixes, with **5 DRC and 4 ERC categories
    ignored**. Freerouting handled low-current nets.
  - **Not fabricated, assembled or measured.** Open items include an unmodelled heatsink, courtyard and clearance review, and
    unresolved capacitor bias and ripple.
  - The body says Astra ran the routing, but the FAQ says the routed layout "came from an earlier amplifier task and was reused
    unchanged".
  - [JLCPCB blog](https://jlcpcb.com/blog/gpt-6-astra-pcb-design-in-kicad) [secondary]

**Older forum case with concrete expert-found errors (Apr 2025, for contrast)**
- An ATmega328P ICSP programmer board "perfected" with DeepSeek *(anecdote)*:
  - Experts said the crystal load capacitors were placed wrong, so the oscillator "would not work as drawn", and the ICSP pins
    were not grouped.
  - "It screwed the pooch failed on something fundamental and easy" (nsaspook).
  - [All About Circuits forum](https://forum.allaboutcircuits.com/threads/experts-check-my-pcb-design-made-with-ai.206378/) [primary]

### Inferences
- What engineers value matches the first pass's finding: LLMs are useful as reviewers and cross-referencers that hold the
  netlist and datasheets, not as freehand layout tools. Eisler's critics are the part practitioners trust most. Its model-routed
  layout is the part they trust least, so a showcase should include fabricated, measured boards rather than ERC/DRC-clean files.
- Sycophancy is the most-cited reviewer failure. Eisler's critics should not see the generator's rationale before forming a
  verdict, and should be required to cite a check output or datasheet page (the first pass's DRCY and Diode evidence).
- "ERC/DRC 0 ≠ good design" is said independently by tool builders (Boulder, KiCad Agentic MCP) and practitioners (AndyC_772).
  Eisler's done-criteria need functional evidence (ngspice corners, calculations, critic sign-off), not only clean checks.
- The JLCPCB case shows how "clean" can hide waivers (5 DRC and 4 ERC categories ignored). Eisler should report waived
  categories next to every clean result.

### Gaps
- No survey, controlled study or quantitative measurement of engineers' acceptance or rework time for AI-generated schematics or
  layouts in 2026 was found. All practitioner evidence above is anecdote or opinion.
- No firsthand report was found of a fully AI-placed and AI-routed board that was fabricated and measured (Quilter's Project
  Speedrun, in the first pass, remains the only one, and it is RL-based, not LLM).
- Later pages of the EEVblog thread (it runs past page 1) and the KiCad Agentic MCP thread were not read.
- No practitioner reports were found on running local 27–35B models for KiCad review or design.
