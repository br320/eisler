# Eisler

An autonomous PCB-design agent harness built on [pi durable](https://www.npmjs.com/package/@earendil-works/pi-durable).

You give it a loose brief ("a USB-PD source that runs from a LiPo and fits a 30x30 flight controller"). It derives the
spec, selects parts, draws the schematic, lays out and routes the board, and produces a KiCad 10 project, a
manufacturing release package and a step-by-step report. You watch and steer it from a web app.

**Status: experimental.** The whole flow is proven end to end with scripted agents. Runs with real models have
started but none has completed yet, so nothing here says how good the resulting boards are.

## How it works

- **Generator and critics.** Each stage has one generator agent. Its work goes through deterministic checks (ERC,
  DRC, fab rules, calculation scripts), then a *blind* critic that sees only the artifacts, then a *design-review*
  critic that also gets the generator's review package. Failed checks or blocking findings send the work back.
- **One human gate.** After concept and BOM you approve or redirect. After that the run only returns to you if a
  stage cannot converge.
- **Durable.** Run state is checkpointed by pi durable in SQLite. Kill the process mid-stage and the run resumes.
- **Tools, not file edits.** Agents change the design only through Eisler's own schematic, PCB, library and parts
  tools. KiCad 10 is the oracle that checks and exports what the tools wrote. There is no autorouter.
- **A checked library.** Parts are made from scratch to a documented house style (IEC 60617 symbols, IPC-7351 land
  patterns), verified against the datasheet by an independent agent, and carry a release status per symbol,
  footprint and 3D model: draft, datasheet-verified, prototype-proven, production.
- **Everything is reviewable.** Decisions, reviews, check results, simulations and metrics are files in the
  project's git repository; the report links every number to the file it came from.

Stages: intake → concept (per feature) → concept integration and BOM → **human gate** → schematic → PCB setup →
placement → routing → release → report.

## Requirements

- Linux (x86_64 tested; Raspberry Pi arm64 is intended but untested)
- Node.js 24 or newer
- KiCad 10 (native `kicad-cli` 10.x, or the Flatpak `org.kicad.KiCad`; see `bin/kicad-cli`)
- `ngspice`, `git`, and `rsvg-convert` or ImageMagick for rasterising
- A model provider. Sign in with a Claude subscription from the web UI, or set a provider API key.

## Quick start

```bash
npm ci
npm run build
npm run build:web

# See the whole flow without a model: a scripted run of a small LED board
npm run demo

# Run the server
npm run eisler -- serve
```

Then open the printed address, go to **Models** to sign in, and create a project from a brief.

To install it as a user-level systemd service, optionally reachable over Tailscale, see
[`deploy/README.md`](deploy/README.md). The server binds to localhost (and the Tailscale address if present), never
to all interfaces, and the API requires an access token.

## Repository layout

| Path | What it is |
|---|---|
| `packages/harness` | The pi durable runtime: stages, review gate, human gate, feedback routing, metrics |
| `packages/kicad-core`, `kicad-lib`, `kicad-sch`, `kicad-pcb` | KiCad file tooling: S-expressions, symbols and footprints, schematic, board |
| `packages/kicad-runner` | Runs KiCad 10: ERC, DRC, exports, renders, release package |
| `packages/parts`, `verification` | Parts database, internal part numbers, release status, datasheet verification |
| `packages/sim` | Calculation scripts, ngspice runs, thermal estimates |
| `packages/knowledge` | House style, fab rule profile, checklists, role prompts and stage briefs |
| `packages/server`, `viewers`, `web` | HTTP API with live events, artifact viewers, the web app |
| `packages/report` | The slideshow report |
| `packages/app` | Composition, configuration, CLI, end-to-end demo |
| `packages/store`, `contracts` | Storage boundary (files and git); shared types |
| `deploy/` | Install script, service unit, `eislerctl` |
| `docs/` | Requirements, architecture plan, a spec and notes per package, independent reviews |

Start with [`docs/REQUIREMENTS.md`](docs/REQUIREMENTS.md) and [`docs/PLAN.md`](docs/PLAN.md). Each package's current
API and known limits are in `docs/notes/<package>.md`; open items are collected in
[`docs/notes/integrator-open.md`](docs/notes/integrator-open.md).

## Development

```bash
npx tsc -b        # build everything
npx vitest run    # tests; most need KiCad 10 and take a few minutes in total
```

`AGENTS.md` holds the working rules used while building this with coding agents.

## Known limits

- No completed run with a real model yet.
- No distributor API: prices and stock must be fetched from pages with stored evidence, which some sites refuse.
- The fab rule profile is JLCPCB's normal-priced standard capabilities (`jlcpcb-standard`; AdvancedPCB remains as an
  alternative). JLCPCB's board price and LCSC part prices are not readable from fetched pages, so budgets state the
  board as a floor or allowance and the owner confirms it in JLCPCB's online quote.
- Schematic reference and value text positions are computed and cannot be adjusted by an agent.
- Raspberry Pi deployment, Firefox and tablets are untested.

## Notes

- pi durable is experimental and pinned to an exact version.
- Using a Claude subscription through a third-party tool is subject to Anthropic's terms for your plan.
- No license has been chosen yet; until one is added, all rights are reserved.
