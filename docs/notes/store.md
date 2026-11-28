# store — notes

Package `@eisler/store` (`packages/store/`). Depends on `@eisler/contracts` only; no third-party dependencies
(Node built-ins and the `git` binary). Everything Eisler persists outside pi durable should go through it.

## What exists

| File | Holds |
|---|---|
| `src/files.ts` | atomic writes, stable JSON, JSON lines, hashing, `nextId`, stale temp-file cleanup (internal) |
| `src/paths.ts` | `resolveInside`, `toProjectRelative` |
| `src/git.ts` | `openVersionStore` — `VersionStore` on the `git` command line |
| `src/workspace.ts` | `initWorkspace`, `initProject`, `listProjects` |
| `src/manifest.ts` | `buildManifest`, `DEFAULT_ARTIFACT_RULES` |
| `test/store.test.ts` | the five acceptance items from the spec, the review regressions and the wave-1 and wave-2 follow-ups (9 tests, < 1 s) |

Build `npx tsc -b packages/store`; test `npx vitest run packages/store`.

## Public API, one example each

```ts
import { workspacePaths, projectPaths, libraryPaths } from "@eisler/contracts";
import * as store from "@eisler/store";

// files
await store.writeFileAtomic(project.kicadSchematic, text);          // mkdir -p, temp in same dir, fsync, rename
await store.writeJson(path, record);                                // 2-space, keys sorted recursively, trailing \n
const rec = await store.readJson<ProjectRecord>(project.record);    // undefined when missing; throws naming the file on bad JSON
await store.appendJsonl(project.decisionLog, entry);                // one line; serialised per path
const lines = await store.readJsonl<Decision>(project.decisionLog); // [] when missing; torn lines ignored
const h = await store.sha256File(path);                             // hex
const t = await store.sha256Tree(project.root, ["kicad", "spec/spec.md"]); // every file on disk; throws on a path outside root
const id = await store.nextId(project.feedback, "F");               // "F-0001", then "F-0002", ...
const s = store.stableStringify(value);                             // same key sorting, no file (2nd arg = indent)

// paths
const abs = store.resolveInside(project.root, "kicad/lib/x.step");  // throws on absolute, "..", symlink leaving root
const rel = store.toProjectRelative(project, abs);                  // "kicad/lib/x.step" (POSIX); throws when outside

// revision control
const vs = store.openVersionStore(project.root, { gitignore: [".eisler/"] });
await vs.init();                                                    // also removes stale crash temp files (see below)
const hash = await vs.commit({ message: "stage(schematic) i2: checks pass", author: { role: "generator", model: "anthropic/x" } });
const rev = await vs.revision(["kicad"]);                           // { commit, dirty, inputsHash }; git-ignored files do not count
const log = await vs.log({ path: "kicad", limit: 20 });             // CommitInfo[] (role?, model? from the trailers)
await vs.tag("release-A");
const dirty = await vs.isDirty(["kicad"]);

// bootstrap
const ws = workspacePaths("/abs/workspace");
await store.initWorkspace(ws);
const project = projectPaths(ws, "demo-board");
await store.initProject(project, { name: "Demo board", brief: "the owner's words" });
const slugs = await store.listProjects(ws);                         // ["demo-board"]

// manifest
const manifest = await store.buildManifest(project, { library: libraryPaths(ws), stageOf: (p) => undefined });
await store.writeJson(project.manifest, manifest);
```

## Rules for other packages

- **Every tool that writes a design, library or record file must use `writeFileAtomic` (or `writeJson`).** A crash
  then leaves the old file or the new one, never a partial one (PLAN R9). Do not `fs.writeFile` design files.
- Nothing outside this package runs `git`. Use `openVersionStore(root)`.
- Paths coming from a model or the network go through `resolveInside` before any file access.

## Behaviour and decisions

- **`writeFileAtomic`** takes an optional third argument `{ beforeRename }` (a test seam the spec asked for as an
  "injected hook"). The temp file is `.<name>.<pid>.<12 hex>.tmp` beside the target and is removed on failure. A
  process killed before the rename leaves that temp file behind (the target is intact). Such debris is ignored
  everywhere in the store: `.*.tmp` is in both workspace `.gitignore`s, and `listFiles`/`sha256Tree`,
  `revision()` and `buildManifest` skip names of that exact shape. It is deleted the next time the repository
  is opened (next item). An existing file's permission bits are kept. The directory is fsynced after the rename. If the target is a symlink,
  the link is replaced by a regular file.
- **Stale temp-file cleanup (wave-2 follow-up).** `openVersionStore(root).init()` — and so `initWorkspace` (library)
  and `initProject` (project) — deletes every regular file below the repository root whose name has the exact
  temp shape `.<name>.<pid>.<12 hex>.tmp`, whose `<pid>` is not a running process (`process.kill(pid, 0)` throws
  `ESRCH`; `EPERM` counts as running) **and** whose mtime is more than 60 s old. Both conditions are required, so
  a write in progress and a recycled pid's fresh file are never touched. `.git` is skipped, symlinks are not
  followed, git-ignored directories (`.eisler/`, `.cache/`) are cleaned too. Nothing is logged. The work is done
  by `removeStaleTempFiles(root, now?)` in `src/files.ts`, which returns the number removed; it is internal (not
  exported from the package index) and `init()` still returns `void`. Cost: one directory walk of the repository
  per `init()`. A temp file whose pid now belongs to an unrelated live process stays until that process exits.
- **`writeJson`** sorts keys with plain code-unit order, honours `toJSON` (so `Date` works), and throws on a
  top-level `undefined`. `appendJsonl` uses the same key order. A `__proto__` key is kept as an ordinary key.
- **`appendJsonl`** opens with `O_APPEND`, writes one buffer, `fdatasync`s. Serialisation is per absolute path
  *within one process*. Two processes appending to the same file rely on `O_APPEND` alone (safe for one `write`
  call on a local filesystem, which is what happens).
  A value that cannot be serialised rejects the returned promise (it does not throw synchronously).
- **Torn JSONL lines.** A crash mid-append can leave a last line without its newline. Before writing, `appendJsonl`
  looks at the end of the file: if the unterminated tail parses as JSON it only adds the missing newline; if it
  does not parse, it closes the line with the mark ` #eisler-torn-append` and starts the new record on the next
  line. Nothing is ever truncated (append-only, so it stays safe with `O_APPEND` across processes) and the
  fragment stays in the file as evidence.
- **`readJsonl`** ignores a last line that lacks its newline and does not parse, and any unparsable line ending in
  the torn mark. Any other unparsable line throws with file and line number. A torn line terminated by something
  other than `appendJsonl` (a hand edit, another tool) therefore still throws.
- **`sha256Tree`** hashes `"<relative path>\0<sha256 of content>\n"` for every file, sorted by path. Directories
  are expanded recursively (`.git` and crash temp files skipped, symlinks hashed as `link:<target>`, not
  followed). Called directly it hashes **every** file on disk, ignored or not; an optional third argument
  `{ filesBelow }` replaces the directory listing, which is how `revision()` applies git's ignore rules. An
  absolute path or one whose `..` climbs out of `root` throws (lexical check only; a symlinked directory on the
  way is not detected — use `resolveInside` for untrusted paths). A missing path, or
  a directory with no files, contributes `"<path>\0absent\n"` — it never throws. Listing a file twice (directly
  and via its directory) counts once. The hash depends on paths relative to `root`, not on `root` itself.
- **`nextId`** only reads the directory. It is not a reservation; two concurrent callers get the same id.
- **`resolveInside`** is synchronous (as the spec's signature says) and returns the *unresolved* absolute path.
  The symlink check resolves the deepest existing part of the path; a dangling symlink on the way throws.
- **`initProject`** is idempotent for the same `{ name, brief }`: `project.json` (and its `createdAt`) and
  `brief.md` are not rewritten. A different name or brief for an existing project **throws** instead of
  overwriting. `brief.md` is written verbatim (no newline added). It also creates `pcb/` (PLAN §4),
  `reviews/`, `.eisler/views/` and `.eisler/renders/`. First commit: `project: create <slug>`, author role `harness`.
- **`initWorkspace`** creates the library directories from `libraryPaths` (including `evidence/`),
  `library/.gitignore` (`db/`, `.cache/`, `.*.tmp`) and a first commit `library: create` so `head()` is never null
  for the library. That commit holds the first `changelog.jsonl` line (contracts `LibraryChange`):
  `{ at, commit: null, action: "create", subject: "library", summary: "library created", by: { role: "harness" } }`.
  The line is written only while the repository has no commit, and only when the changelog has no line yet (so a
  crash between the append and the commit does not produce a second line on the next call). Later calls add
  nothing. `eisler.config.json` is owned by `app`; the store never writes it.
- **`library/.cache/`** is git-ignored (verification and kicad-lib render there): files in it do not make
  `isDirty()` true, are not committed by a default `commit()` and do not count in `revision()` of a directory.
- **Project `.gitignore`**: `.eisler/`, `*.kicad_prl`, `*-backups/`, `fp-info-cache`, plus `~*.lck` (KiCad lock
  files; not in the spec, same as the source repo's `.gitignore`) and `.*.tmp` (crash temp files). Exported as
  `PROJECT_GITIGNORE`. The library's is `db/`, `.cache/` and `.*.tmp`
  (`LIBRARY_GITIGNORE`). Existing repositories get the new line the next time
  `initProject`/`initWorkspace` runs (the `.gitignore` change is then uncommitted until the next commit).
- `init()` *merges* `.gitignore`: it appends the given lines that are missing and keeps everything else.

### VersionStore on git

- `git` is run with `execFile` (no shell), `cwd` = the real path of the store root, and
  `GIT_CEILING_DIRECTORIES=<parent of root>`; inherited `GIT_DIR` / `GIT_WORK_TREE` / `GIT_INDEX_FILE` are removed.
  The user's git setup is not used at all: `GIT_CONFIG_GLOBAL=/dev/null`, `GIT_CONFIG_NOSYSTEM=1`,
  `-c core.excludesFile=/dev/null` (unset, git would still read `~/.config/git/ignore`), and inherited
  `GIT_AUTHOR_*` / `GIT_COMMITTER_*` / `GIT_CONFIG_*` are removed. A workspace repository is governed only by its
  own `.git/config` and `.gitignore`, so a global excludes file cannot hide design files and the committer is
  always Eisler. Consequence: a global `safe.directory` is not honoured either; that only matters with git >= 2.35.2
  and a workspace owned by another user, where the answer is to fix the ownership.
  `GIT_OPTIONAL_LOCKS=0` is set for every call so that reads never take `index.lock` (see below).
  Every call except `init()` first requires `<root>/.git` to exist and throws "call init() first" otherwise. This
  matters because the default workspace (`./workspace`) sits *inside* the Eisler source repository: without these
  two guards git would silently operate on the enclosing repository.
- `openVersionStore(root)` throws when `root` contains this package's own source file, i.e. the Eisler source
  tree or any ancestor of it. That is how "never runs git in the Eisler source repository" is enforced; the spec's
  "inside the configured workspace" is not checked because the store has no workspace configuration — the root
  the caller passes is the root it uses.
- `init()`: `git init -q -b main` when there is no `.git`; sets `user.name Eisler` / `user.email eisler@localhost`
  with `git config --local` only when the *local* value is unset (a global identity does not count, so commits
  made by Eisler always carry the Eisler committer). Global config is never written.
- `commit`: `git add -A -- <paths or .>`, then `git diff --cached --quiet`; nothing staged → `null`. Author is
  `"<author.name ?? role> <role@eisler>"`; the message gets a trailer block `Eisler-Role: <role>` and, when a
  model is given, `Eisler-Model: <model>`. Runs with `--no-verify` and `commit.gpgsign=false`.
  - Named paths that neither exist nor are tracked are skipped (not an error). A named path that is git-ignored
    makes `git add` fail and the commit throws.
  - The commit takes the whole index. Since only the store stages, that is the named paths; anything a person
    staged by hand in a workspace repository would ride along.
- `log` returns contracts `CommitInfo`, whose optional `role` and `model` are parsed from the trailers.
  `StoreCommitInfo` is now only an alias of `CommitInfo`, kept so existing imports compile; prefer `CommitInfo`.
  `openVersionStore` returns `GitVersionStore`, which is assignable to the contract's `VersionStore`. `at` is the
  author date in UTC ISO form; `paths` are the files the commit touched. `[]` before the first commit. No default
  limit.
- `tag` creates a lightweight tag. Re-tagging the same commit is a no-op; a tag is never moved (throws).
- `isDirty` counts untracked files, not ignored ones. `isDirty([])` is `false`.
- `revision` hashes the working tree (not the committed content), so it describes what a check actually read.
  For a directory in `dependsOn` it hashes the files git would let a commit hold — tracked plus untracked and not
  ignored (`git ls-files --cached --others --exclude-standard`) — so `.kicad_prl`, `fp-info-cache`, `.eisler/`
  and crash temp files do not change `inputsHash`. (Before the review fix they did: `kicad-cli sch erc` writes a
  `.kicad_prl` and made every directory-bound result look stale.) A path named *directly* in `dependsOn` is
  hashed even if it is ignored. `inputsHash` values for directories computed before this fix are not comparable.
- Mutating calls (`init`, `commit`, `tag`) are queued per repository root within one process. Reads (`head`,
  `isDirty`, `log`, `revision`) are not queued and may overlap a commit freely: with `GIT_OPTIONAL_LOCKS=0`
  `git status` no longer writes the index. (Without it, a `revision()`/`isDirty()` overlapping `commit()` in the
  same process made the commit fail with `Unable to create .git/index.lock`.) A read that overlaps a commit sees
  either state. Two *processes* committing to one repository at once would still hit `index.lock` and one would
  throw; the harness is the only committer, so no retry was added. Anything else that runs plain `git status` in
  a workspace repository while Eisler commits (an IDE, a shell prompt) can cause the same failure.
- Paths passed to the store may be repository-relative or absolute inside the repository; anything outside throws.

### Manifest

- `buildManifest` returns the manifest; it does **not** write `artifacts.json` (caller: `writeJson(project.manifest, m)`).
  `generatedAt` is the current time, so the file differs on every regeneration even when nothing changed.
- Glob dialect of `ArtifactRule.pattern` (own 20-line matcher, no dependency): `*` and `?` stay within a segment;
  `**/` as a whole segment matches zero or more directories; `**` glued to other text (the spec's
  `checks/**.json`) matches across segments. A pattern ending in `/` matches a **directory**, which becomes one
  entry (bytes = sum, `updatedAt` = newest file, `sha256` = `sha256Tree`) and is not descended into. Empty set
  directories produce no entry. First matching rule wins, so order matters (`reviews/**/package.md` is before
  `reviews/**.json`; `**/block-diagram.mmd` is before the `concept/` rules).
- Skipped while walking: `.git`, `.eisler`, `node_modules`, `*-backups`, `*.kicad_prl`, `fp-info-cache`,
  `~*.lck`, crash temp files, symlinks (by name, mirroring `PROJECT_GITIGNORE`; the manifest does not consult git,
  so files ignored only by a hand-added `.gitignore` line are still listed). Root files other than
  `brief.md` (`project.json`, `artifacts.json`, `.gitignore`) match no rule and are not listed.
- "Anything else under the listed directories → other" is implemented as trailing rules `<dir>/**` for `spec,
  concept, gate, kicad, pcb, analysis, checks, reviews, decisions, feedback, metrics, sources, release`.
- `title` is the rule's title or the file/directory base name. `stage` comes only from `stageOf`; the store does
  not guess stage keys from paths. `sources` (derivation) is never filled.
- `library:datasheets`: the spec gives it as a rule but `buildManifest` only receives `ProjectPaths`. Added option
  `library?: LibraryPaths`; when given, every `datasheets/**/*.pdf` of the library is listed as
  `library:datasheets/<manufacturer>/<mpn>.pdf` (prefix exported as `LIBRARY_PATH_PREFIX`). It lists *all*
  library datasheets, not only those the project uses.
- No rule produces kind `netlist` (the spec lists none).
- `release/*/status-report.json` is kind `other` with the title "Library status report" (it was `other` before,
  titled by file name). The stable review copies `reviews/<stage>/package.md` and `reviews/<stage>/responses.json`
  classify like the per-iteration ones (`review-package`, `review`); the test covers both depths.

## Differences from the spec

- `writeFileAtomic(path, data, options?)`, `openVersionStore` returning `GitVersionStore`, `buildManifest`'s
  `library` option, and the extra exports `stableStringify`, `PROJECT_GITIGNORE`, `LIBRARY_GITIGNORE`,
  `LIBRARY_PATH_PREFIX`, `StoreCommitInfo` are additions; nothing in the spec's API was removed or renamed.
- Workspace-containment check replaced by the guards described above.

## Facts discovered

- git 2.34.1 on this host: `git init -b main`, `%(trailers:key=…,valueonly)` and `git diff --cached --quiet`
  before the first commit all work.
- `git status`/`git add` run in a directory without its own `.git` walk up to the enclosing repository unless
  `GIT_CEILING_DIRECTORIES` stops them — the reason for the guards.

## Unfinished / known limits

- A repository opened with `openVersionStore` *without* the `.*.tmp` ignore line still excludes crash temp files
  from `inputsHash`, but `isDirty()` reports them and a default `commit()` commits them — until the next
  `init()` removes them (only once stale: writer gone and older than 60 s).
- The same-process read/commit fix was verified by stress runs (0 failures in 100 and 60 commits on 300- and
  3000-file repositories, previously 1-28 failures), not by a unit test: the race is timing-dependent.

- No cross-process locking (see `appendJsonl`, `nextId`, commits).
- `sha256Tree` and `buildManifest` hash sequentially and re-hash everything on each call; fine for project sizes
  expected, no cache.
- Windows paths are not handled (`resolveInside` treats `\` as an ordinary character).
- No contract requests were needed.

## Done

- Crash temp files are cleaned up: `init()` removes stale ones (wave-2 follow-up 1; see "Stale temp-file cleanup").

## Issues for other owners

None found.

## For the integrator

1. Settled (ruling 5): `initWorkspace` writes the first `changelog.jsonl` line into the `library: create` commit.
   Its `commit` field is `null` (a commit cannot contain its own hash); `parts` should expect that for its own
   lines too or fill the hash in a way the plan defines.
2. Settled (ruling 5): `eisler.config.json` is owned by `app`. The store does not read or write it.
3. `library:` datasheet entries list the whole library. Restricting them to the project's `kicad/lib/lock.json`
   needs knowledge of `LibraryLock` that belongs to `parts`/`kicad-lib`; the caller can filter instead.
4. Settled: `role`/`model` are on contracts `CommitInfo`; `StoreCommitInfo` is an alias of it.
