# Contract changes: model switch and parallel concept

Spec: `docs/specs/model-switch-and-parallel-concept.md`. This cross-cutting change was allowed to edit
`packages/contracts` additively. The changes are already in the tree (uncommitted in the worktree
`eisler-wt-concept`), so this file records them for the integrator; it does not ask for anything new.

All additions are optional fields or new names; no existing type changed shape.

| File | Addition | Why |
|---|---|---|
| `project-files.ts` | `FeatureEntry.dependsOn?: readonly string[]` | a feature's concept starts after the features it names passed |
| `run.ts` | `RunState.escalationQueue?` | escalations raised while another one is open wait here, in order |
| `models.ts` | `ModelsStatus.maxParallelAgents?`, `SetMaxParallelAgentsRequest`, `ModelsService.setMaxParallelAgents?` | how many design agents work at once, shown and changed on the Models page |
| `models.ts` | `MAX_PARALLEL_AGENTS = 64` | one upper bound for the config file, the API and the UI |
| `api.ts` | `API_ROUTES.setMaxParallelAgents` (`PUT /api/models/parallel`) | the route for the setting |

Details: `docs/notes/parallel-concept.md`. Part A (model switch) needed no contract change.
