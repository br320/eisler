# kicad-core — notes

Package `@eisler/kicad-core` in `packages/kicad-core/`. Depends on `@eisler/contracts` only (for `KICAD_FORMAT`).
No third-party dependencies. Status: spec implemented; all five acceptance items checked (two with a caveat, below).

Build `npx tsc -b packages/kicad-core` · test `npx vitest run packages/kicad-core` (16 tests, ~10 s, 9 need KiCad
and the stock corpus and are skipped when the Flatpak paths are absent).

## What exists

| File | Contents |
|---|---|
| `src/tree.ts` | `Atom`, `List`, `Node`, `SexprError`, `isList` |
| `src/parse.ts` | `parse`, string escape decode/encode |
| `src/serialize.ts` | `serialize`, the port of KiCad's prettifier |
| `src/build.ts` | `list`, `sym`, `str`, `num`, `yesNo` |
| `src/query.ts` | `child`, `children`, `value`, `stringValue`, `numberValue`, `setChild`, `removeChildren`, `walk` |
| `src/values.ts` | `formatNumber`, `newUuid`, `deterministicUuid`, `mmToMil`, `milToMm` |
| `src/hash.ts` | `canonicalHash`, `itemNodeHash` |
| `src/library.ts` | `symbolNodes`, `composeSymbolLibrary`, `libraryItemHash` |
| `src/libtable.ts` | `readLibTable`, `writeLibTable`, `upsertLibTableEntry` |
| `src/project.ts` | `newProject`, `defaultNetClass`, `readProject`, `writeProject`, `patchProject` |
| `test/corpus.ts` | corpus paths, `scratch()` (under `.tmp/`), `runKicadCli()`, `sampleFootprints()` |

## Public API, one example each

```ts
import { parse, serialize, list, sym, str, num, yesNo, child, children, value, stringValue, numberValue,
  setChild, removeChildren, walk, formatNumber, newUuid, deterministicUuid, mmToMil, milToMm, canonicalHash,
  itemNodeHash, libraryItemHash, symbolNodes, composeSymbolLibrary, readLibTable, writeLibTable,
  upsertLibTableEntry, newProject, defaultNetClass, readProject, writeProject, patchProject,
  SexprError, isList } from "@eisler/kicad-core";

const board = parse(text, { file: "x.kicad_pcb" });        // throws SexprError (.file, .line, .column; 1-based)
serialize(board);                                          // KiCad 10 formatting, final newline
serialize(board, { style: "compact" });                    // one line, no final newline

list("at", 1.27, 2.54, 90);                                // (at 1.27 2.54 90)   numbers → num()
list("layer", "F.Cu");                                     // (layer "F.Cu")      strings → quoted
list("hide", yesNo(true));                                 // (hide yes)
list("pad", "1", sym("smd"), sym("rect"), opt && list("x")); // undefined children are skipped
str("R1"); sym("signal"); num(0.1 + 0.2);                  // "R1"  signal  0.3

child(board, "setup");                                     // first (setup …) or undefined
children(board, "footprint");                              // every direct (footprint …)
value(fp, 0);                                              // first atom child, skipping lists
stringValue(child(fp, "layer"));                           // "F.Cu"; a number atom gives its source text
numberValue(child(fp, "at"), 2);                           // 90, or undefined when absent / not a number
setChild(fp, list("descr", "0603 resistor"), { after: ["layer"] }); // replace, or insert after last (layer …)
removeChildren(fp, "pad");                                 // → count removed (direct children only)
walk(board, (node, parents) => { /* parents first; parents = root … direct parent */ });

formatNumber(2.5400001);                                   // "2.54"
newUuid();                                                 // random v4
deterministicUuid("sch.wire", sheetUuid, "10,20", "10,40");// same arguments → same uuid, on any host
mmToMil(2.54); milToMm(100);                               // 100, 2.54

canonicalHash(fp, { dropUuids: true });                    // sha256 hex of content
itemNodeHash(symbolNode);                                  // = canonicalHash(node, { dropUuids: true }); a (symbol …) list or a (footprint …) root
libraryItemHash("symbol", oneSymbolLibraryText);           // THE library content hash; throws unless exactly one top-level symbol
libraryItemHash("footprint", kicadModText);                // same, of the (footprint …) root

const [r, c] = symbolNodes(deviceLibraryText);             // top-level (symbol …) lists, file order; throws if not a kicad_symbol_lib
composeSymbolLibrary([r, c]);                              // .kicad_sym text, KiCad 10 header, sorted by name; throws on duplicate names

readLibTable(text, { file: "fp-lib-table" });              // { kind: "sym" | "fp", version, libs }; file names the table in errors
writeLibTable("fp", [{ name: "eisler", type: "KiCad", uri: "${KIPRJMOD}/lib/eisler.pretty", options: "", descr: "" }]);
upsertLibTableEntry(existingTextOrUndefined, "sym", entry, { file: "sym-lib-table" }); // add or replace by name; twice → same text

const pro = patchProject(newProject("board"), { erc: { rule_severities: { pin_not_connected: "error" } } });
defaultNetClass({ name: "Power", track_width: 0.5 });      // complete 17-field class; no argument → the Default class
writeProject(pro);                                         // sorted 2-space JSON + newline
readProject(text);
```

### Tree shape — read this before using it

- `List.tag` is the first token; it is **not** repeated in `children`. `(at 1 2)` → `{ tag: "at", children: [1, 2] }`.
- A list whose first token is not a name keeps that token's text as the tag: `(0 "F.Cu" signal)` in a board's
  `(layers …)` has tag `"0"` and children `"F.Cu"`, `signal`. `()` has tag `""`. `quotedTag: true` marks the
  (never seen in KiCad 10 files) case of a quoted first token so it still round-trips.
- A bare token is a `number` atom when it matches `[+-]?digits[.digits][e±n]`, otherwise a `symbol`. Quoted tokens are
  always `string`, so `(pin "1")` is a string and `(unit 1)` a number. Hex masks, `yes`, `F.Cu`-style bare names and
  bare uuids from old files are symbols.
- Atoms are immutable; replace them in `children` to change a value. The writer uses an atom's `raw` only while it
  still agrees with `value` (`Number(raw) === value`), so `{ ...atom, value: 3 }` is written as `3`, never as stale
  text. Number atoms made by `num()` are already rounded to 6 decimals.
- String atoms may carry an optional `raw` (an addition to the spec's type). The parser sets it only when the file
  used an escape our writer would not produce (`\t`, `\x41`, octal), to keep such files byte-identical.

## Decisions and why

- **The formatter is a port of KiCad's own `KICAD_FORMAT::Prettify`** (`common/io/kicad/kicad_io_utils.cpp`), not a
  set of per-tag rules. Every KiCad 9/10 writer emits a flat token stream and pipes it through that one function,
  so reproducing it gives byte-identical output for every file kind, including tokens this package has never seen.
  `serialize` = compact single-line form → prettify. No per-list "inline" hint was needed, so none is recorded.
- **Format rules (all of them):**
  1. Every list starts on a new line, indented one tab per depth. Atoms follow the tag on the same line.
  2. A list closes on the same line unless the previous token was `)` — then `)` goes on its own line at the
     list's depth. So "a list whose children are all atoms stays on one line" is a consequence, not a rule.
  3. `(xy …)` exception: an `(xy` list directly following another `(xy` list stays on the same line while the
     current column is < 99; otherwise it starts a new line. Column = bytes written on the line, a tab counts 1,
     UTF-8 bytes (not characters). This is the whole `(pts …)` wrap rule: wires fit on one line, zone polygons
     get 4–6 points per line depending on digit count.
  4. Atom wrap: inside a non-`xy` list, an atom that would start at column ≥ 72 goes on a new line at the list's
     depth, and that list's `)` then goes on its own line. This is KiCad's rule for long token runs such as the
     `(data …)` of embedded files and images (ported from the KiCad source; no file in the round-trip corpus
     failed on it). A single long string is never split (`(descr "…220 chars…")`).
  5. Library tables only (root `sym_lib_table`, `fp_lib_table`, `design_block_lib_table`): everything inside a
     `(lib …)` row stays on one line, single spaces between the fields.
  6. One final newline. Strings are always quoted; escapes written are `\"`, `\\`, `\n`, `\r`.
  KiCad's "compact text properties" mode (`font`/`stroke`/… on one line) is **not** used by 10.0.5 for any file
  in the corpus, so it is not implemented.
- **`canonicalHash` normalises numbers** with `formatNumber` (`1.0` ≡ `1`) and, with `dropUuids`, also drops the
  root's `(version …)` / `(generator …)` / `(generator_version …)` in addition to every `(uuid …)` / `(tstamp …)`.
  Reason: the spec requires the hash not to change when KiCad re-saves unchanged content, and KiCad replaces
  `generator "eisler"` with its own name on every save. Child order is significant. **`(version N)` is dropped at
  the root only** (integrator ruling 2, plan revision 2): a bare format-version bump does not change the hash, a
  migration that really changes tokens does, and a `(version …)` nested anywhere below the root still counts.
  This changed every `dropUuids` hash of a root that carries a version, compared with the first build.
- **One library content hash.** `itemNodeHash(node)` is `canonicalHash(node, { dropUuids: true })`, and
  `libraryItemHash(kind, text)` applies it to the one symbol of a single-symbol library or to a footprint root.
  A symbol hashes the same alone, inside a composed library, or taken out of a stock library with `symbolNodes`,
  because the library header is outside the node. `libraryItemHash("symbol", …)` throws naming the count unless
  the file holds exactly one top-level symbol; `"footprint"` throws when the root is not `(footprint …)`.
  Note the "root-only" tags apply to whatever node is hashed, so a direct `(version …)` child of a symbol node
  would be ignored too; KiCad writes none there.
- **`composeSymbolLibrary`** writes `(kicad_symbol_lib (version KICAD_FORMAT.symbolLib) (generator "eisler")
  (generator_version "10.0") symbols…)`, symbols sorted by name in code-unit order (plain `Array.sort`), and
  nothing else at library level. It reuses the given nodes without copying or changing them, throws on a
  duplicate name or on a node that is not a named `(symbol …)`, and does not check that an `(extends "X")`
  parent is present.
  A non-finite number token (`1e400`, never written by KiCad) makes `canonicalHash` throw a `RangeError` naming
  the token.
- **`.kicad_pro` numbers keep their source text.** KiCad (nlohmann JSON) writes whole doubles as `1.0`; `JSON.parse`
  gives `1`. `readProject` remembers each number's source text in a module-private `WeakMap` keyed by its parent
  object/array (via the `JSON.parse` reviver's `context.source`, Node ≥ 21), `writeProject` reuses it while the
  value is unchanged, and `patchProject` carries it into its result. A patch that restates a value keeps the
  file's spelling too: `{ a: 1 }` over `"a": 1.0` still writes `1.0`, and a replacing array or object keeps the
  spelling of every number that is equal at the same index / key (an array whose items shift position does not).
  A `structuredClone` or spread copy of a *read* project loses it: the file is still valid, only `1.0` becomes
  `1`. New numbers are written as JavaScript prints them.
- `writeProject` sorts keys (code-unit order = what KiCad's `std::map` gives for ASCII keys). The demo file is
  already sorted, so reading and writing it changes nothing.
- `patchProject` returns a new object and never mutates its arguments. Objects merge; arrays and scalars replace;
  a key whose patch value is `undefined` is deleted (`null` is written as `null`, which KiCad itself uses).
  **Net classes are an array** (`net_settings.classes`), so a patch must supply the whole array — and **every
  class in it must carry every field** (see the net-class fact below). Build them with `defaultNetClass`:
  ```ts
  patchProject(project, { net_settings: { classes: [defaultNetClass(), defaultNetClass({ name: "Power", track_width: 0.5 })] } });
  ```
- `newProject` writes the Default net class in full (17 fields, the values KiCad 10.0.5 itself writes into a fresh
  project); `defaultNetClass(overrides?)` returns that class (a fresh object each call) with `overrides` spread
  over it, so `patchProject(p, { net_settings: { classes: [defaultNetClass(), defaultNetClass({ name: "Power",
  track_width: 0.5 })] } })` writes complete classes. It first wrote `{ name: "Default" }` as the spec suggested; that disabled the clearance check.
- `upsertLibTableEntry` edits the parsed tree, so rows it does not touch keep unknown flags (`(disabled)`,
  `(hidden)`), and the row it replaces keeps every child that is not one of the five entry fields (so a disabled
  library stays disabled; the fields come first, flags after, as KiCad writes them). It always sets `(version 7)` and writes the canonical tab form (the demo's two-space `sym-lib-table`
  comes out reformatted). `readLibTable` returns version `0` for pre-v9 tables without a version token.
- `sym()` and `list()` throw `RangeError` for text that cannot be a bare token (empty, whitespace, parentheses,
  quotes) rather than writing a file KiCad would misparse. `formatNumber` throws on `NaN`/`Infinity`.
- `deterministicUuid` is SHA-1 over length-prefixed UTF-8 parts with RFC 4122 version-5 bits. It is *not* an RFC
  v5 uuid of any standard namespace; it only promises stability. Changing the algorithm would duplicate objects
  in existing designs, so do not change it.

## Facts discovered (KiCad 10.0.5)

- Round trip `serialize(parse(text)) === text` over the whole stock installation (16 160 files):
  - all 223 stock symbol libraries, `pic_programmer` sch/pcb/sym/fp-lib-table: identical;
  - stock footprints: 12 705 of 15 447 identical. The other **2 742 are not KiCad-saved**: the footprint generator
    writes one `(xy …)` per line inside `(pts …)`. They parse fine; we write them in KiCad's layout, which is what
    `fp upgrade --force` also produces. Example: `Package_BGA.pretty/TFBGA-100_8x8mm_Layout10x10_P0.8mm.kicad_mod`;
  - demo files that differ are all pre-v9 saves (v6–v8: no final newline, or the old space-indented layout), plus
    one corrupt footprint in `demos/royalblue54L_feather` (`…HC-FPC-05-09-5RLTAG.kicad_mod`, a stray `)` at line 181,
    which `parse` rejects with "unexpected second top-level list") and that demo's v9 board, which has a
    hand-damaged line (`(curved_edges no)(filter_ratio 0.9)` on one line; we write it KiCad's way).
  - `demos/pic_programmer/sym-lib-table` is in the old two-space form and does not round-trip byte for byte.
- `fp upgrade --force` on a KiCad-saved footprint is byte-identical (uuids are kept). On a **generator-written**
  stock footprint it changes exactly this (tallied over 21 footprints):
  1. `(generator "kicad-footprint-generator")` → `(generator "pcbnew")` and adds `(generator_version "10.0")`;
  2. adds a `(uuid "…")` to every property, graphic item, pad and zone;
  3. adds, after the last existing property, two hidden empty properties when absent:
     `(property "Datasheet" "" (at 0 0 0) (layer "F.Fab") (hide yes) (uuid …) (effects (font (size 1.27 1.27))))`
     and the same for `"Description"`;
  4. reorders top-level children into its own order: properties first, then `solder_mask_margin`,
     `solder_paste_margin`, …, `attr`; graphic items sorted by KiCad (a `(point …)` moved ahead of pads in
     `LED_THT.pretty/LED_D5.0mm`); and it rewrites zones (`(net 0) (net_name "")` dropped, `"*.Cu"` expanded to
     named layers).
  So `canonicalHash(dropUuids)` before/after the *first* KiCad save is equal only once 3 is removed and only for
  footprints where 4 did not move anything (true for `R_0603_1608Metric`, tested). It is always equal across later
  saves (tested on 21 footprints). **Consequence for kicad-lib:** write footprints in KiCad's order with the
  `Datasheet` and `Description` properties present, then run `fp upgrade --force` once and hash the result — or
  hash only after that first normalising save.
- **Symbol libraries.** A KiCad-saved `.kicad_sym` has only `version`, `generator`, `generator_version` and the
  symbols at library level — no library-level `(embedded_fonts no)` (each symbol carries its own). All 223 stock
  libraries are sorted by symbol name in code-unit order (`D_Zener_Small_Filled` before `DelayLine`), derived
  (`extends`) symbols included, so that is the order `composeSymbolLibrary` writes. `sym upgrade --force` on a
  library composed from stock `R` and `C` changes only the `generator` line, and `sym export svg` accepts it
  (writes `C_unit1.svg`, `R_unit1.svg`) (tested).
- `sch upgrade --force` on the minimal schematic from PLAN §2.2 changes only the `generator` line (tested).
- `kicad-cli sch erc` accepts **any** `.kicad_pro`: `{}`, a file with only `meta`, even non-JSON garbage all exit 0
  with no message; missing or unreadable settings silently fall back to defaults. There is therefore no "minimal
  accepted set" to find; `newProject` writes the structure the spec lists so later patches have somewhere to land.
  What does matter is that the file is *read*: the demo schematics give 190 ERC violations with no `.kicad_pro`,
  66 (`footprint_link_issues` only) beside `newProject()` output, 44 beside the demo's own project file; patching
  `erc.rule_severities.footprint_link_issues` to `"error"` changes the reported severity (tested).
  Because a malformed project is ignored without warning, a caller that depends on a setting should verify the
  effect, not just the exit code.
- **KiCad does not complete a partial net class.** A class in `net_settings.classes` is taken literally; a field
  that is absent is unset, not defaulted. Measured with `pcb drc` on two F.Cu tracks of different nets 0.01 mm
  apart: no `.kicad_pro`, a project without `net_settings`, `classes: []`, or a Default class with `clearance: 0.2`
  → clearance violation against 0.2 mm; `classes: [{ "name": "Default" }]` → **no clearance violation at all**.
  Only `clearance` was measured; assume the same for `track_width`, `via_*`, `diff_pair_*`, `wire_width`.
  KiCad's own defaults (from `pcbnew.NewBoard` + `SaveBoard` + `GetSettingsManager().SaveProject()` under
  `bin/kicad-python`, 10.0.5): `bus_width 12, clearance 0.2, diff_pair_gap 0.25, diff_pair_via_gap 0.25,
  diff_pair_width 0.2, line_style 0, microvia_diameter 0.3, microvia_drill 0.1, pcb_color "rgba(0, 0, 0, 0.000)",
  priority 2147483647, schematic_color "rgba(0, 0, 0, 0.000)", track_width 0.2, tuning_profile "",
  via_diameter 0.6, via_drill 0.3, wire_width 6`. That python recipe is also how to get a complete default
  `.kicad_pro` out of KiCad without the GUI.
- `kicad-cli` writes `<name>.kicad_prl` next to any project it opens.
- `.kicad_pro` JSON as KiCad writes it: 2-space indent, keys sorted, `[]` / `{}` for empties, non-ASCII verbatim
  (`"Qté"`), whole doubles as `50.0`, `null` for unset `net_colors` / `netclass_assignments`.
- Parsing + writing `pic_programmer.kicad_pcb` (643 kB) takes about 60 ms; `Device.kicad_sym` (2.4 MB) about 230 ms.
  Parser, writer and `walk` use explicit stacks (100 000 nested lists tested). `canonicalHash` recurses, bounded by
  nesting depth, which is under 20 in real files.

## Acceptance results

1. Byte-identical: the five named files, `fp-lib-table`, `R_0603_1608Metric.kicad_mod`. The 20 sampled footprints
   are tested in their KiCad-re-saved form (identical) because generator-written originals cannot all match — see
   above for the reason and count.
2. Minimal schematic built with `list(…)`: ERC exit 0, 0 violations; after `sch upgrade --force` identical apart
   from the `generator` line.
3. `upsertLibTableEntry` twice → same text; with the table removed DRC reports "does not include the footprint
   library 'Capacitor_THT'", and after writing our table with a `${KIPRJMOD}/libs/Capacitor_THT.pretty` row those
   warnings are gone.
4. `newProject()` beside the minimal schematic: ERC runs clean; beside a board with a 0.01 mm gap, DRC reports the
   clearance violation against 0.2 mm, and against 0.3 mm after patching the class (tested). Demo `.kicad_pro` read → write and read → empty
   patch → write are byte-identical; a two-value patch changes exactly two lines.
5. Not equal in general on the first save; exact differences documented above. Equal across subsequent saves.

## Unfinished / limits

- No comment support: KiCad files have none; a `#` is an ordinary token character.
- A file with two top-level lists is rejected (KiCad files have one).
- Compact-text-properties formatting mode not implemented (unused by KiCad 10.0.5 in everything sampled).
- `.kicad_wks`, `.kicad_dru`, `.kicad_dbl` are out of scope per the spec. (`.kicad_wks` parses, but the two demo
  samples are old-format and do not round-trip.)
- Tests under `test/` are run by vitest but are not part of the `tsc -b` project (`include: ["src"]`).

## Ideas, not built

- `canonicalHash` option to ignore the two empty KiCad-added properties, if kicad-lib prefers that to a
  normalising save.
- A streaming writer for very large boards; not needed at the measured speeds.

## For the integrator

- `readLibTable` and `upsertLibTableEntry` gained an optional trailing `options?: { file?: string }` (not in the
  spec's signatures; backward compatible).

## Issues for other owners

- `docs/PLAN.md` §2.2 says ERC "without its `.kicad_pro` reported 190 violations instead of 44": correct, but note
  that a present-but-broken `.kicad_pro` is also accepted silently (see above). Relevant to kicad-runner / checks.
- The spec for this package asked for a "minimal accepted" project determined by trial; there is no such minimum.
