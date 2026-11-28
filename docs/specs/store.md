# Spec: store

Wave 1 · owns `packages/store/` · package `@eisler/store` · depends on `@eisler/contracts` only.

> **Built (wave 1).** `docs/notes/store.md` is the reference; the code and notes win over this spec. What
> dependants most need to know:
> - Every design, library or record file is written with `writeFileAtomic` / `writeJson`; nothing outside store runs git.
> - `openVersionStore(root)` needs `init()` before any other call, refuses the Eisler source tree, ignores the
>   user's global git configuration, and queues mutating calls per repository. `log()` returns `role` and `model`
>   (now part of contracts `CommitInfo`). `tag` never moves an existing tag.
> - `revision(dependsOn)` hashes the working tree and skips git-ignored files inside directories.
> - `nextId` only reads the directory — it is not a reservation. Callers that allocate ids must be the only writer
>   (true for Eisler: write tools run sequentially) or create the file with an exclusive flag.
> - `buildManifest` returns the manifest and does not write it; `stage` comes only from the caller's `stageOf`.
> - `initWorkspace` does **not** write `eisler.config.json` (app owns that file). After the revision-2 follow-up
>   it ignores `.cache/` in the library and writes the first `changelog.jsonl` line in the first library commit.
> - `initProject` throws when called again with a different name or brief.

## Purpose

The storage boundary. Everything Eisler persists outside pi durable goes through this package: safe file writes,
JSON / JSON-lines records, content hashing, the artifact manifest, and revision control (`VersionStore` from
contracts, implemented on the `git` command line). Today that is the local filesystem under the workspace; keeping
it behind one package is what lets storage change later.

## Public API

```ts
import type { ArtifactManifest, ArtifactKind, DesignRevision, ProjectPaths, LibraryPaths, VersionStore, WorkspacePaths } from "@eisler/contracts";

// ── files ────────────────────────────────────────────────────────────
export function writeFileAtomic(path: string, data: string | Uint8Array): Promise<void>;  // mkdir -p, temp file in same dir, fsync, rename
export function writeJson(path: string, value: unknown): Promise<void>;                   // stable: 2-space, sorted keys, trailing \n
export function readJson<T>(path: string): Promise<T | undefined>;                        // undefined when missing; throws on bad JSON with path
export function appendJsonl(path: string, value: unknown): Promise<void>;                 // one line, O_APPEND, serialised per path
export function readJsonl<T>(path: string): Promise<T[]>;                                 // [] when missing; ignores a torn last line
export function sha256File(path: string): Promise<string>;
export function sha256Tree(root: string, relativePaths: readonly string[]): Promise<string>; // files or directories, sorted, path + content
export function nextId(dir: string, prefix: string, width?: number): Promise<string>;     // "F-0007" from existing "<prefix>-NNNN.json" files

// ── paths ────────────────────────────────────────────────────────────
export function resolveInside(root: string, relative: string): string;   // throws if the result escapes root (.., absolute, symlink out)
export function toProjectRelative(project: ProjectPaths, absolute: string): string;

// ── revision control ─────────────────────────────────────────────────
export function openVersionStore(root: string, options?: { gitignore?: readonly string[] }): VersionStore;

// ── workspace bootstrap ──────────────────────────────────────────────
export function initWorkspace(paths: WorkspacePaths): Promise<void>;       // dirs, library repo with its .gitignore (db/)
export function initProject(paths: ProjectPaths, record: { name: string; brief: string }): Promise<void>; // dirs, project.json, brief.md, .gitignore (.eisler/, *.kicad_prl, *-backups/, fp-info-cache), first commit
export function listProjects(workspace: WorkspacePaths): Promise<string[]>;

// ── artifact manifest ────────────────────────────────────────────────
export interface ArtifactRule { pattern: string; kind: ArtifactKind; title?: string }      // glob relative to project root
export const DEFAULT_ARTIFACT_RULES: readonly ArtifactRule[];
export function buildManifest(project: ProjectPaths, options?: { rules?: readonly ArtifactRule[]; stageOf?: (path: string) => string | undefined }): Promise<ArtifactManifest>;
```

## Behaviour that matters

- **Atomicity.** A crash at any point leaves either the old file or the new one, never a partial file. Design-file
  tools in other packages must use `writeFileAtomic`; say so in the notes.
- **`VersionStore` on git.** Uses the `git` binary via `child_process.execFile` (no shell, no npm git library).
  - `init()`: `git init -b main` if no repository; writes `.gitignore` when given; sets `user.name "Eisler"` /
    `user.email "eisler@localhost"` *locally in that repository* only if unset. Never touches global git config.
  - `commit({ message, paths, author })`: stages `paths` (default all), returns `null` when nothing is staged,
    otherwise commits with `--author "<role or name> <role@eisler>"` and a trailer `Eisler-Role: <role>` and
    `Eisler-Model: <model>` so the log shows which agent changed what. Calls are serialised per repository.
  - `log({ path, limit })`, `tag`, `head`, `isDirty(paths)` are thin wrappers; `head()` is `null` before the first
    commit.
  - `revision(dependsOn)`: `{ commit: head(), dirty: isDirty(dependsOn), inputsHash: sha256Tree(root, dependsOn) }`.
    Missing paths hash as absent (stable), they do not throw.
  - **Safety:** the store refuses to operate on a repository whose root is not inside the configured workspace or a
    path the caller explicitly passed; it never runs git in the Eisler source repository. Tests create repositories
    under `packages/store/.tmp/` and must not call git with `cwd` at the repo root (AGENTS: builders do not change
    this repository's git state).
- **JSON stability.** `writeJson` sorts object keys recursively so records diff cleanly in git.
- **Manifest.** `buildManifest` walks the project (skipping `.git`, `.eisler`, backups), classifies files with the
  rules below and returns entries with size, hash and mtime. Sets (a gerber directory, a report directory, an
  analysis directory) are one entry whose path is the directory. Default rules follow PLAN §4:
  `kicad/*.kicad_sch` → `schematic`; `kicad/*.kicad_pcb` → `board`; `kicad/lib/eisler.kicad_sym` → `symbol`;
  `kicad/lib/eisler.pretty/*.kicad_mod` → `footprint`; `kicad/lib/3d/*.step` → `model3d`; `analysis/*/` →
  `analysis`; `checks/**.json` → `check-result`; `reviews/**/package.md` → `review-package`; `reviews/**.json` →
  `review`; `decisions/log.jsonl` → `decision-log`; `release/*/gerbers/` → `gerber-set`; `release/*/drill/` →
  `drill`; `release/*/assembly/*.csv` → `position`; `release/*/drawings/*.pdf`, `release/*/assembly/*.pdf` →
  `drawing`; `release/*/3d/*.step` → `step`; `release/*/bom/*` and `concept/bom.json` → `bom`;
  `release/*/manifest.json` → `release-manifest`; `report/` → `report`; `spec/*` → `spec`; `brief.md` → `brief`;
  `concept/**/proposal.md` → `proposal`; `**/block-diagram.mmd` → `block-diagram`; `concept/budgets.json` →
  `budget`; `gate/package.json` → `gate-package`; `metrics/stages.jsonl` → `metrics`; `sources/**/*.pdf` and
  `library:datasheets` → `datasheet`; anything else under the listed directories → `other`.

## Contracts used

`VersionStore`, `DesignRevision`, `CommitInfo`, `ArtifactManifest`, `ArtifactEntry`, `WorkspacePaths`,
`LibraryPaths`, `ProjectPaths`, `ProjectRecord`.

## Acceptance

1. `writeFileAtomic`: a write interrupted between temp-file creation and rename (simulate by throwing from an
   injected hook) leaves the original content intact.
2. `appendJsonl` from 50 concurrent calls yields 50 parseable lines.
3. In a temp repository: `init()` twice is harmless; `commit` returns a hash, then `null` when unchanged; `log`
   shows the role trailer; `revision(["a.txt"])` changes `inputsHash` when `a.txt` changes and not when an unrelated
   file changes; `isDirty` reflects an edit.
4. `initProject` creates the PLAN §4 skeleton with a first commit and `.eisler/` ignored; `resolveInside` rejects
   `../x` and an absolute path.
5. `buildManifest` on a fixture tree classifies one file of each kind above.

## Out of scope

pi durable storage (harness opens it directly); the parts SQLite database (parts); remote storage; git remotes,
branches, merges; any network access.
