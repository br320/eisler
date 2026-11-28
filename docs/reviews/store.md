# Review: store (wave 1)

Independent critic review, 2026-11-27. Verdict: **pass with fixes**. The spec's API is all present, builds clean,
the 8 tests pass, and the source repository's git state is untouched by the store. Three behaviours will break in
use and should be fixed before wave 2 leans on them (M1-M3).

## What I ran

- `npx tsc -b packages/store` (clean), `npx vitest run packages/store` (8/8 pass, < 1 s).
- Scratch scripts under `packages/store/.tmp/critic/` (`ex1.mjs` .. `ex6.mjs`, `crash.mjs`; generated repositories
  removed afterwards) calling the built `@eisler/store` API: `initWorkspace`/`initProject` twice, commit / log /
  tag / isDirty / revision, `resolveInside` cases, JSONL torn-line handling, a SIGKILL between temp file and
  rename, commits overlapping status reads, a scratch global git config, and `bin/kicad-cli sch erc` (KiCad 10)
  on a real project (`pic_programmer`) copied into a store-managed project.
- `git --no-optional-locks status --porcelain` at the repo root before and after: identical.

## Findings

### Major

**M1. `commit()` fails with `index.lock` when a read (`isDirty` / `revision`) overlaps it.**
`packages/store/src/git.ts:160-166, 204-208` (reads are not queued and run `git status` with optional locks on);
`git.ts:38-42` (environment). `git status` takes `.git/index.lock` to refresh the index; a `git add`/`git commit`
that starts meanwhile dies with `fatal: Unable to create '.../.git/index.lock': File exists`.
Observed in one process, one store instance:
- `ex2.mjs`: 3000-file repo, a loop polling `isDirty()`/`revision()` while 60 commits ran: **28 of 60 commits threw**.
- `ex3.mjs`: 300-file repo, exactly one `isDirty()` + one `revision()` issued alongside each commit: 1 of 100 threw.
- Same scripts with `GIT_OPTIONAL_LOCKS=0` in the environment: 0 failures in both.
The harness commits while the server and `sim` call `revision()`/`isDirty()` on the same project, so this will
show up as sporadic failed stage commits. The notes only mention the two-process case and say no retry is needed.
Fix direction: set `GIT_OPTIONAL_LOCKS=0` in `gitEnvironment` (or pass `--no-optional-locks`) for read commands;
optionally queue reads too.

**M2. `revision().inputsHash` includes git-ignored files, so it changes when KiCad merely opens the project.**
`git.ts:204-208` passes directories to `sha256Tree`, and `files.ts:174-184` (`listFiles`) skips only `.git`.
Observed with the oracle (`ex6.mjs`): committed project, `revision(["kicad"])`, then
`bin/kicad-cli sch erc -o checks/s/1/erc.rpt kicad/pic_programmer.kicad_sch` (report written outside `kicad/`).
kicad-cli created `kicad/pic_programmer.kicad_prl`; afterwards `inputsHash` **changed** while `dirty` stayed
`false` and `commit` was the same. Same result by writing a `.kicad_prl` by hand (`ex1.mjs`); `revision(["."])`
also changes when `.eisler/run.sqlite` changes. Consequence: any analysis or check result bound to a directory
(`sim` spec: `stale = latest run's inputsHash != current`) goes stale after every ERC/DRC run with no design
change, defeating "results tied to the design revision". `dirty` and `inputsHash` disagree about what counts.
Fix direction: exclude what git ignores (e.g. enumerate with `git ls-files -co --exclude-standard -- <paths>`),
or at least the `PROJECT_GITIGNORE` patterns and atomic-write temp files. The notes do not mention this.

**M3. One torn JSONL line followed by the next append makes the file permanently unreadable.**
`files.ts:117-126` (`appendLine` appends without checking the file ends in `\n`) and `files.ts:140-150`.
Observed (`ex1.mjs`): file `{"a":1}\n{"b":2,"c":"par` (torn tail) reads as `[{"a":1}]` as specified; after one
more `appendJsonl(path, {d:3})` the file is `...{"b":2,"c":"par{"d":3}\n` and `readJsonl` **throws**
`Invalid JSON on line 2` on every later read, and the new record is lost with the torn one. This is the
decision log, usage log and metrics log after a power cut (Raspberry Pi target). The torn-line tolerance the spec
asks for only survives until the next write. Fix direction: before appending, if the file does not end in `\n`,
truncate the torn tail (or terminate it and have `readJsonl` skip that one line, reporting it).

### Minor

**m1. Temp files left by a crash are committed, listed and hashed.** `files.ts:38` names the temp file
`.<name>.<pid>.<rand>.tmp`; `workspace.ts:9` (`PROJECT_GITIGNORE`) has no pattern for it. Observed (`ex2.mjs`,
SIGKILL in `beforeRename`): the original `.kicad_sch` was intact (good), but
`kicad/.demo-board.kicad_sch.<pid>.<rand>.tmp` stayed, `revision(["kicad"]).inputsHash` changed, `buildManifest`
listed it as kind `other`, and the next default `commit()` committed it. Add `.*.tmp` to both gitignores and skip
it in `listFiles`/manifest walk (ties in with M2).

**m2. The user's git environment leaks into workspace repositories.** `git.ts:38-42` inherits everything but six
variables. Observed (`ex4.mjs`) with a scratch `GIT_CONFIG_GLOBAL` whose `core.excludesFile` lists `*.log` and
`*.step`: `commit()` silently left `m.step` and `out.log` out, `isDirty()` returned `false`, and
`commit({paths:["m.step"]})` threw "paths are ignored". With `GIT_COMMITTER_NAME/EMAIL` set, the committer was
"Someone Else", not Eisler. This host has no global excludes file, so nothing is lost today; a host that has one
would silently not version release STEP files. Consider `-c core.excludesFile=` and clearing `GIT_AUTHOR_*` /
`GIT_COMMITTER_*`.

**m3. `sha256Tree` does not confine paths to `root`.** `files.ts:186-188, 203-204`: `..` segments pass through
(`sha256Tree(root, ["../outside.txt"])` hashed the file outside root), and an absolute path is silently read as
root-relative and hashed as "absent". `revision()` validates first, direct callers get neither check.

**m4. `buildManifest` lists git-ignored KiCad droppings as artifacts.** `manifest.ts:63-64` skips `.git`,
`.eisler`, `node_modules`, `*-backups` only. Observed: `kicad/demo-board.kicad_prl` appears as kind `other`
(as would `fp-info-cache`, `~*.lck`).

**m5. `appendJsonl` throws synchronously for an unserialisable value** instead of rejecting (`files.ts:103-105`;
observed with `undefined`). A caller using `.catch()` without `await` gets an uncaught exception.

**m6. `stableStringify`/`writeJson` drop a `__proto__` key.** `files.ts:66-68` assigns into a plain object;
`stableStringify(JSON.parse('{"__proto__":{"x":1},"a":2}'))` returned `{"a":2}`. Only matters for records keyed
by arbitrary strings (net names, refs), but it is silent data loss on round trip; build with
`Object.create(null)` or `Object.defineProperty`.

**m7. The safety test runs `git status` in the Eisler source repository.** `test/store.test.ts:121,127`
(`cwd: packageRoot`, no `--no-optional-locks`). It is a read, but `git status` may rewrite the shared index and
takes `index.lock` (the mechanism of M1) while other agents share the tree. Use
`git --no-optional-locks status`.

## Checked and found fine

- `init()` twice, `initWorkspace`/`initProject` twice: no extra commits, `project.json`/`brief.md` not rewritten;
  local `user.name/email` only; first commit holds `.gitignore`, `brief.md`, `project.json`; `.eisler/` ignored.
- `commit` returns a hash, then `null`; missing named path returns `null`; role/model trailers parse, including a
  message body containing `---` and an existing `Signed-off-by:` trailer; author names with `<>` are sanitised.
- `tag` idempotent and refuses to move; `log({path, limit})` correct.
- Safety: refuses the source root, `/`, and a symlink pointing at the source tree; every call but `init()`
  requires its own `.git` (no fallback to the enclosing repository); source repo status unchanged after all runs.
- `resolveInside` rejects `../x`, absolute, `a/../../x`, and a symlink leaving the root; accepts not-yet-existing
  paths.
- `writeFileAtomic` under SIGKILL before rename: original content intact.
- Manifest: the test fixture covers every rule in the spec; classification matched. 9-entry real project: 4 ms.

## Notes file

`docs/notes/store.md` is good: API with examples, decisions, spec differences, limits, integrator questions.
Missing, and worth adding once fixed or accepted: that `inputsHash` covers ignored files (M2), that reads can
break commits in the same process (M1; the notes currently imply only cross-process contention matters), the
torn-line-then-append behaviour (M3), and leftover temp files (m1).

## Resolution

Fixer pass, 2026-11-27. Every finding was reproduced first with `packages/store/.tmp/fixer/repro.mjs` against the
unfixed build (M1 1/60 commits failed in that run, M2/M3/m1-m8 exactly as described), then re-run after the fix.
Build `npx tsc -b packages/store` clean; `npx vitest run packages/store` 8/8 pass.

| Finding | Status | What changed |
|---|---|---|
| M1 commit fails with `index.lock` under same-process reads | fixed | `git.ts`: every git call runs with `GIT_OPTIONAL_LOCKS=0`. Reads stay unqueued. After: repro 0/60, critic `ex3.mjs` 0/100 at 300 files and 0/100 at 3000 files. No unit test (timing-dependent); noted. |
| M2 `inputsHash` includes git-ignored files | fixed | `revision()` expands directories with `git ls-files --cached --others --exclude-standard` (via a new optional `filesBelow` argument of `sha256Tree`). Verified with the oracle: `bin/kicad-cli sch erc` on `pic_programmer` created `.kicad_prl`, `inputsHash` unchanged; `.eisler/run.sqlite` no longer changes `revision(["."])`; a design edit or a new untracked design file still changes it. Regression test added. Direct `sha256Tree` calls still hash everything on disk (documented). |
| M3 torn JSONL tail + append makes the log unreadable | fixed | `appendJsonl` inspects the file tail before writing: a complete record lacking its newline gets one; a torn fragment is closed with ` #eisler-torn-append` and the new record starts on its own line. `readJsonl` skips unparsable lines carrying that mark and still throws on any other bad line. Chosen over truncation because it is append-only (safe across processes) and keeps the fragment. Regression test added. |
| m1 crash temp files committed / listed / hashed | fixed | `.*.tmp` added to `PROJECT_GITIGNORE` and `LIBRARY_GITIGNORE`; `listFiles`, `revision()` and the manifest walk skip names of the exact temp-file shape. Limit: a repository without that ignore line still reports them dirty and commits them. |
| m5 user git environment leaks | fixed | `GIT_CONFIG_GLOBAL=/dev/null`, `GIT_CONFIG_NOSYSTEM=1`, `-c core.excludesFile=/dev/null`; inherited `GIT_AUTHOR_*`, `GIT_COMMITTER_*`, `GIT_CONFIG_*` removed. After: `m.step` is seen and committed despite a global excludes file, committer is `Eisler <eisler@localhost>`. |
| m3 `sha256Tree` does not confine paths | fixed | Absolute paths and `..` that climbs out of `root` throw. Lexical only; symlinked directories on the way are not detected (documented). |
| m4 manifest lists git-ignored KiCad files | fixed | Walk skips `*.kicad_prl`, `fp-info-cache`, `~*.lck` and crash temp files by name. The manifest does not consult git, so custom ignore lines are not applied (documented). |
| m8 `appendJsonl` throws synchronously | fixed | Serialisation moved into the promise chain; it rejects. |
| m6 `__proto__` key dropped | fixed | `sortKeys` builds a null-prototype object. |
| m7 safety test runs `git status` in the source repository | fixed | Both calls use `git --no-optional-locks status`. |
| Notes omit the limits | fixed | `docs/notes/store.md` updated for all of the above, including remaining limits. |

Rebutted: none. Still open: none of the findings; remaining limits are listed under "Unfinished / known limits"
in the notes.

API additions from this pass: optional third argument `sha256Tree(root, paths, { filesBelow })`. Behaviour changes
other packages may notice: `inputsHash` for directories differs from values computed before the fix; workspace
`.gitignore`s gain `.*.tmp`; git in workspace repositories ignores the user's global and system git configuration.
