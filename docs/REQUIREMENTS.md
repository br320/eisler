# Eisler — requirements

Eisler is an autonomous PCB-design agent harness. A person gives it a loose brief ("I want something like X, it
should cost Y and fit in Z"); it produces manufacturing-ready KiCad design files plus a report a person can verify.
This file records what the owner asked for. It is the source of truth for every plan, spec and review.
Items marked **(owner)** are stated requirements; items marked **(design)** are decisions made to satisfy them and
may be changed with a recorded reason.

## 1. Product goal
- **(owner)** Output: files ready to send to a manufacturer (gerbers, drill, position, BOM, drawings, STEP), in
  KiCad-compatible formats. KiCad compatibility is crucial.
- **(owner)** As autonomous as possible. Exactly one human gate: after the concept + BOM phase. After that it runs to
  the final report. **(owner, 2026-11-30)** The human is in the loop only at gates: design problems never go to a
  person. **(design)** A stage that stops making progress is given new information instead (critics diagnose the
  failing state, the generator must change method, its effort is raised, an independent arbiter rules on a finding
  open for three rounds, or an earlier stage is reopened). Only infrastructure escalates: a check whose tool cannot
  run, a model that keeps failing, or a cost cap the owner configured.
- **(owner, 2026-11-30)** No maximum number of review rounds: a stage continues until it is done or the owner stops it.
- **(owner)** Intake is like a customer meeting. The human gives a loose brief and never writes requirement IDs or a
  formal spec. The harness derives the spec, records every assumption as an assumption, and asks at most a few
  questions that would change the design.
- **(owner)** Frontier models only. Do not design around small/local models.
- **(owner)** Models are used through the owner's Claude subscription, signed in from the web UI in a browser
  (2026-11-28: "not interested in the Claude API"). API keys remain possible but are not the primary path.
- **(owner)** Part of the purpose is a model capability assessment. Do not push models toward autorouters; give them
  good tools and let them route. Record per-phase metrics (iterations, check failures, critic findings, cost).

## 2. Design flow the harness runs
1. **Intake**: brief → derived spec with marked assumptions.
2. **Concept, per feature**: block diagram, proposal, core components; calculations/simulations that prove what is
   needed; part selection with BOM, cost and availability *before* schematic; area and thermal budget.
3. **Human gate** (the only one): presents decisions and assumptions to approve or redirect. No open-ended questions.
4. **Library** **(owner, 2026-11-30: library checks happen earlier)**: every symbol, footprint and 3D model of the
   approved BOM is made from its datasheet, verified independently and snapshotted before the schematic is drawn.
5. **Schematic**: every component on the board connected; ERC clean.
6. **PCB**: board outline and stackup first; then placement from most critical (connectors, mounting) to least;
   a recorded plan for critical current loops and layer usage; routing from most critical nets (power) down;
   simulations/analysis as needed; DRC clean, schematic parity.
7. **Release**: drawings, fabrication and assembly outputs.
8. **Report**: easy to digest, step by step, a web slideshow with visuals/animation. Every result is verifiable and
   shows where it came from (script, inputs, datasheet page).

Throughout:
- **(owner)** Generator/critic architecture. An agent works on one feature at a time and its work is independently
  verified. Critics are spun up as needed with sufficient but limited context.
- **(owner)** Two critics per review, as in a real design review: a *blind* critic that never sees the generator's
  reasoning, and a *design-review* critic that gets a review package prepared by the generator (decisions,
  alternatives, calculations). **(design)** The blind critic reports first so it cannot be anchored.
- **(owner)** Deterministic checks (ERC, DRC, parity, fab rules, calculation scripts) run before critics.
- **(owner)** Important design decisions are logged throughout.
- **(owner)** Calculations are scripts with verifiable results; ngspice runs and charts when needed. All of it must be
  available for review.
- **(owner)** Tooling for thermal analysis and simulation management (define, run, store, compare, and present
  simulations and thermal estimates; results tied to the design revision they were run against).
- **(owner)** Fab house for design rules: AdvancedPCB. **(owner, 2026-11-30)** Replaced: "I don't want it to be
  AdvancedPCB anymore. Use JLCPCB as the baseline for design rules and cost." **(design)** Profile
  `jlcpcb-standard` (JLCPCB's normal-priced standard capabilities) is the default; the AdvancedPCB profile stays as
  a selectable alternative (`fab` in the app config). Cost is estimated as JLCPCB would charge: boards and
  assembly from its price pages, parts from its library with LCSC part numbers, basic parts preferred over
  extended ones (`design.fab-cost`).

## 3. Libraries and parts
- **(owner)** Custom tools for interacting with schematic and PCB files (and symbols/footprints). Use KiCad itself
  as the reference for format details and as the test oracle.
- **(owner)** Target KiCad 10.
- **(owner)** A parts database. Track history of part use; bias toward parts already in the library.
- **(owner)** An internal part number scheme, especially for generic parts (resistors, capacitors).
- **(owner)** Library style: a documented internal house style built on generic industry conventions (IEC 60617
  symbols, IPC-7351 land patterns and zero-orientation). The Octopart style guide was the first choice but cannot be
  read by tools (CAPTCHA wall), so the owner replaced it with "generic stuff" on 2026-11-27. What matters is that
  layers and conventions are *consistent* and *written down*: line widths per layer, pin-1 markings, component
  orientations, assembly-layer details (outline, reference designator, polarity), courtyard, silkscreen, text sizes,
  naming. The rules are authoritative (not provisional), documented, and enforced by the library lint.
- **(owner)** Always try to make parts from scratch (do not copy vendor/third-party library parts).
- **(owner)** An internal design-rules reference and library-management tasks.
- **(owner)** Libraries are revision controlled with a log of every change.
- **(owner)** Symbols, footprints and 3D models must be *checked*, and the harness must carry the information needed
  to do that (datasheet-grounded verification of pinout, land pattern, dimensions, model alignment).
- **(owner)** Each symbol/footprint/model carries a release status that distinguishes what has been tested in person
  from what has not (e.g. draft → verified against datasheet → prototype-proven → production). Designs must be able
  to see and report the status of everything they use.

## 4. Platform
- **(owner)** Built on pi durable (`@earendil-works/pi-durable`). State-machine style, but not over-constrained:
  phases declare required artifacts and checks; the agent decides how to get there.
- **(owner)** Deployable on a Raspberry Pi.
- **(owner)** Also deployable on the owner's Linux desktop (x86_64, the dev host), and reachable from the owner's
  other devices over Tailscale. **(design)** Same install path for both hosts (user-level systemd service); the server
  binds to localhost and/or the Tailscale interface, never to all interfaces by default; access is limited to the
  tailnet plus the server's auth token.
- **(owner)** Interface and monitoring through a web application, not a terminal. From the web UI the owner can:
  start a project from a brief, watch progress, pass the gate, open and view any generated artifact (schematics,
  PCB, symbols, footprints, gerbers, drawings, STEP/3D, reports, simulations) and leave feedback on it.
- **(owner)** For now, storage is the local filesystem in this folder. Storage/memory/database settings will grow
  later, so keep the storage boundary clean.
- **(design)** Two stores: pi durable (SQLite) holds run state; git holds libraries and design files, which provides
  revision history and change logs. The parts database is generated from text records kept in git.
- **(design)** Every tool that edits design files is safe to run twice (pi durable reruns a phase after a crash).

## 5. First project (used to develop the harness, not hard-coded into it)
USB-PD source. Input 8 V up to a 6S LiPo (25.2 V). Outputs 5 V/9 V/15 V at 3 A and 20 V at 5 A. Board occupies the
same area/shape as a "30x30" drone flight controller (30.5 mm M3 hole pattern).

## 6. Quality bar
- **(owner)** Professional and polished.
- **(owner, 2026-11-30)** Every file the agents produce is human-readable and follows best practice. Schematics follow
  visual design rules (`kb:design.schematic-layout`) and are checked visually, from renders, by the models that draw
  and review them. **(design)** `sch.layout` measures what can be measured; critics answer the layout checklist.
- **(owner, 2026-11-30)** The harness should produce the best possible electrical and PCB designs for most problems,
  not only the first project.
- **(owner)** Tests exist to make progress safe, not for their own sake. No time sunk into unnecessary tests.

## 7. Environment facts (2026-11-27)
- Dev host: x86_64 Linux Mint 21.3, Node 26.13.1 at `~/.local/node-v26.13.1-linux-x64/bin` (put it first on PATH).
- KiCad 10.0.5 is available through Flatpak. Always call `bin/kicad-cli` and `bin/kicad-python` (pcbnew), never a
  bare `kicad-cli` (that is KiCad 8). The Flatpak sandbox only sees files under `$HOME`, so never hand it `/tmp` paths.
- KiCad 10 stock libraries live in Flatpak extensions (`org.kicad.KiCad.Library.*`); use them only as a format
  reference and test corpus, never as a source of parts.
- `ngspice` is installed natively.
- pi durable 1.7.0 is experimental; pin exact versions. Its README is the API reference
  (`node_modules/@earendil-works/pi-durable/README.md` once installed).
- No model API keys are configured on this host. Anything that needs a model must be testable with pi-ai's
  `fauxProvider()`.
