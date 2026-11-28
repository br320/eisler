# @eisler/contracts

Types and constants shared by more than one Eisler package. Integrator-owned: request changes through
`docs/contract-requests/<feature>.md` (see `AGENTS.md`). No runtime dependencies, no I/O.

| Module | Holds |
|---|---|
| `json` | `JsonValue`, `JsonSchema` |
| `kicad` | KiCad 10 format version tokens, generator name, library nicknames |
| `workspace` | workspace / library / project directory layout and path builders |
| `artifacts` | artifact kinds, manifest entries, anchors |
| `checks` | deterministic check definitions and results |
| `review` | critic findings and reviews |
| `decisions` | decision log entries |
| `parts` | part records, release status, verification records, usage, status report |
| `project-files` | shapes of project files several packages read: spec files, concept components, BOM, budgets, release manifest |
| `analysis` | calculation / simulation / thermal definitions and run records |
| `tools` | tool definition shape (no pi durable dependency) |
| `run` | stages, run state, metrics, gate, events, `RunController` |
| `store` | `VersionStore` (git boundary), `LibraryService`, `AnalysisService` interfaces |
| `feedback` | human feedback anchored to an artifact |
| `api` | HTTP routes, request/response bodies, server-sent events |
