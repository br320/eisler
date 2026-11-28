# Review: kicad-core (wave 1, independent critic)

Verdict: **pass with fixes**. The S-expression core is correct and fast and can be built on now. One defect in
`newProject()` gives wrong DRC results and must be fixed before kicad-pcb / checks rely on it.

## What I ran

- `npx tsc -b packages/kicad-core` — clean. `npx vitest run packages/kicad-core` — 12/12 pass (6 s).
- Scratch scripts in `packages/kicad-core/.tmp/critic/` (`a.mjs` … `d.mjs`, git-ignored) against `dist/`:
  - round trip `serialize(parse(t)) === t`: all 223 stock symbol libraries, the demo sch/pcb/sym/fp-lib-table —
    identical (demo `sym-lib-table` differs, as the notes say);
  - a 20.6 MB board (demo body × 32): parse 485 ms, serialize 898 ms, byte-identical; `canonicalHash` 576 ms;
  - atom-wrap rule (column 72) checked against KiCad itself: a board built with `list()` holding a 12-member
    `(group … (members …))`, re-saved with `pcb upgrade --force`. Our wrapping of the member list matches KiCad's
    line for line (KiCad only sorts the members), and the re-saved file round-trips;
  - parser errors (`""`, `(a`, `(a))`, bare token, two top-level lists, unterminated string): all `SexprError`
    with correct file:line:column;
  - escapes, stale `raw`, `NaN`, `1e400`, hash sensitivity (number normalisation, string vs symbol, uuid dropping);
  - `pcb drc` on a two-track board beside: no project, `newProject()`, patched projects, garbage;
  - lib-table upsert on rows with `(disabled)` / `(hidden)`; project number-text preservation through patches.

## Findings

### 1. BLOCKER — `newProject()` silently turns off the default clearance check in DRC

`packages/kicad-core/src/project.ts:133-136` writes `net_settings.classes: [{ name: "Default" }]`. KiCad 10 takes
that as a Default net class with *no* clearance instead of filling in its defaults.

Observed (`.tmp/critic/d.mjs`, two F.Cu tracks of nets A/B with gaps of 0.0001 mm and 0.01 mm, `pcb drc --format
json --severity-all`):

| `.kicad_pro` beside the board | clearance violations reported |
|---|---|
| none | 2 (`clearance 0.2000 mm; actual 0.0001 / 0.0100 mm`) |
| `{ meta }` only, no `net_settings` | 2 |
| `newProject()` with `classes: []` | 2 |
| `newProject()` + `classes: [{ name: "Default", clearance: 0.2 }]` | 2 |
| **`writeProject(newProject("b"))`** | **0** |

So a board with copper 0.1 µm apart is DRC-clean beside the file this package calls "the smallest project KiCad
accepts and completes". The other Default-class fields (`track_width`, `via_diameter`, `via_drill`, `wire_width`,
diff-pair values) are missing too and are probably equally unset; I only verified clearance. The demo's Default
class carries 16 fields (`bus_width, clearance, diff_pair_*, line_style, microvia_*, pcb_color, priority,
schematic_color, track_width, tuning_profile, via_diameter, via_drill, wire_width`).

The spec asked for "a `Default` class", so the builder followed it, but the result is wrong. Fix: either write a
complete Default class with KiCad's default values, or write `classes: []` (verified to keep KiCad's defaults).
Because `patchProject` replaces arrays, also warn in the notes that any caller supplying `classes` must give every
field of every class — a patch of `[{ name: "Default" }, { name: "Power", … }]` reproduces this bug.

Unguarded behaviour worth one test: `newProject()` beside a board with a sub-0.2 mm gap must still yield a
`clearance` violation. The existing project tests only exercise ERC.

### 2. MINOR — `upsertLibTableEntry` drops `(disabled)` / `(hidden)` from the row it replaces

`src/libtable.ts:67-72` replaces the whole row. Observed: a row `(lib (name "a") … (disabled))` upserted with a new
uri comes back without `(disabled)`. Untouched rows keep their flags (verified). The notes mention the untouched
case only. Either merge the five fields into the existing row or state this in the notes.

### 3. MINOR — content hash includes `(version N)`

`src/hash.ts:18` keeps `version`. Observed: `(footprint "R" (version 20260206))` and `(… (version 20270101))` hash
differently with `dropUuids`. Every library item's release-status hash (PLAN §5.4) will therefore change the day a
KiCad point release bumps the file-format version and re-saves the libraries, with no content change. The notes
state "version is kept" but not this consequence; kicad-lib's owner / the integrator should decide deliberately.

### 4. MINOR — `canonicalHash` throws on a number token `serialize` accepts

`(a 1e400)` parses (value `Infinity`), `serialize` writes it back verbatim, but `canonicalHash` throws
`formatNumber: Infinity cannot be written to a KiCad file` (`src/hash.ts:14`). Not reachable from KiCad-written
files; the error message is misleading for a hash call.

### 5. MINOR — errors from library-table functions cannot name the file

`readLibTable` / `upsertLibTableEntry` call `parse(text)` without a `file`, so a broken table reports
`<sexpr>:1:15: list opened here is never closed` (`src/libtable.ts:22,61`). Callers have to wrap to say which
table.

### 6. MINOR — a patch that restates an unchanged number changes its text

`patchProject(p, { a: 1 })` on a file holding `"a": 1.0` writes `"a": 1` (`src/project.ts:107-110`), and a replaced
array loses every `2.0` inside it. Valid JSON and stable on repeat, but it produces diff noise against KiCad-saved
project files; the notes describe only the `structuredClone` case.

## Checked and found sound

- Acceptance 1–5 as reported in the notes reproduce. The deviation in acceptance 1 (20 sampled footprints compared
  in KiCad-re-saved form because 2 742 generator-written stock footprints are not in KiCad's layout) is explained
  and reasonable; acceptance 5's "not equal on first save" is documented with the exact differences.
- Public API matches the spec; additions (`isList`, optional `raw` on string atoms, `quotedTag`) are documented.
- Bare tokens stay bare, strings stay quoted, number text is preserved, a stale `raw` never wins over a changed
  value, unicode passes through, `NaN` is refused at build time.
- Idempotency: `setChild`, `upsertLibTableEntry` (twice → same text), `deterministicUuid` — verified.
  `patchProject` does not mutate its inputs — verified.
- No silent fallbacks found in the code paths read; the one "silent" behaviour is KiCad's (it ignores a broken
  `.kicad_pro`), which the notes flag for kicad-runner / checks.
- Notes are sufficient for the next builder apart from the points above.

## Resolution

Fixer pass. `npx tsc -b packages/kicad-core` clean; `npx vitest run packages/kicad-core` 14/14 pass (two new tests).

1. **Fixed.** Reproduced with the critic's script (0 clearance violations beside `newProject()`). `newProject()`
   now writes the complete Default net class, 17 fields, with the values KiCad 10.0.5 itself writes into a fresh
   project (obtained from `bin/kicad-python`: `NewBoard` + `SaveBoard` + `SaveProject`). Re-run of the script: 2
   clearance violations. New test "writes a new project that leaves KiCad's default clearance check on" builds a
   board with a 0.01 mm gap and expects a violation against 0.2 mm, then against 0.3 mm after patching the class.
   Notes now state that KiCad takes a partial class literally, that every class in a patched `classes` array needs
   every field, and show how to derive a class from the Default one.
2. **Fixed.** The replaced row keeps every child that is not one of the five entry fields, so `(disabled)` /
   `(hidden)` survive; still idempotent (tested).
3. **Still open — decision for the integrator, code unchanged.** The finding is accurate. Dropping `version` from
   the hash changes every hash and is a policy choice for kicad-lib (PLAN §5.4), not a defect to patch here. The
   consequence and the one-line change are written up in the notes under "For the integrator".
4. **Fixed.** `canonicalHash` now throws `RangeError: canonicalHash: number token "1e400" is not finite and has no
   canonical form`. It still throws: such a token has no canonical number text, and hashing its raw text would
   break the `1.0` ≡ `1` normalisation rule for one case only.
5. **Fixed.** `readLibTable(text, { file })` and `upsertLibTableEntry(text, kind, entry, { file })` pass the name
   to the parser (`proj/fp-lib-table:1:15: list opened here is never closed`); the wrong-root error names it too.
   Optional trailing parameter, an addition to the spec's signatures.
6. **Fixed.** `patchProject` keeps the file's spelling for a number the patch restates, including numbers equal at
   the same index / key inside a replacing array or object (tested). Items that move to another index in a
   replaced array are still written as JavaScript prints them; noted.
7. No action needed.
