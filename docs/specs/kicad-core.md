# Spec: kicad-core

Wave 1 · owns `packages/kicad-core/` · package `@eisler/kicad-core` · depends on `@eisler/contracts` only.

> **Built (wave 1).** `docs/notes/kicad-core.md` is the reference for behaviour; where it and this spec differ, the
> notes and the code win. What dependants most need to know:
> - `List.tag` is the first token and is not repeated in `children`; atoms are immutable; string atoms may carry `raw`.
> - The formatter is a port of KiCad's own prettifier, so `serialize` is byte-identical for KiCad-saved files of
>   every kind. Stock *generator-written* footprints are not in KiCad's layout and are normalised on write.
> - `readLibTable` / `upsertLibTableEntry` take an optional trailing `{ file }` for error messages.
> - `patchProject`: objects merge, arrays replace. **Net classes are an array and KiCad does not complete a partial
>   class** — every class must carry all 17 fields (start from `newProject().net_settings.classes[0]`).
> - A missing or malformed `.kicad_pro` is accepted silently by KiCad: verify the effect of a setting, not the exit code.
> - Revision 2 additions (see `docs/notes/wave1-followups.md`): `canonicalHash({ dropUuids })` also ignores the
>   root `(version …)`; new exports `libraryItemHash(kind, fileText)`, `itemNodeHash(node)`,
>   `symbolNodes(libraryText)`, `composeSymbolLibrary(symbols)` — the single definition of the library content hash
>   and of symbol-library composition (PLAN §5.4, §5.6).

## Purpose

The foundation every KiCad file package stands on: a lossless S-expression reader/writer that reproduces KiCad 10's
own formatting, small helpers for values KiCad is fussy about (numbers, strings, uuids), and readers/writers for the
three small project-level files that are not owned by a single editor: `.kicad_pro` (JSON), `sym-lib-table`,
`fp-lib-table`. It knows the *syntax* of KiCad files, not the meaning of schematics or boards.

## Public API

```ts
// ── tree ─────────────────────────────────────────────────────────────
export type Atom =
  | { readonly kind: "symbol"; readonly value: string }          // bare token: yes, signal, F.Cu, 0x0000_0001
  | { readonly kind: "string"; readonly value: string }          // was quoted in the file
  | { readonly kind: "number"; readonly value: number; readonly raw: string }; // raw keeps the exact text
export interface List { readonly kind: "list"; readonly tag: string; children: Node[] } // tag = first token
export type Node = Atom | List;

export function parse(text: string, options?: { file?: string }): List;      // throws SexprError with line:column
export function serialize(root: List, options?: { style?: "kicad" | "compact" }): string;

// ── building ─────────────────────────────────────────────────────────
export function list(tag: string, ...children: (Node | string | number | undefined)[]): List; // number → number atom, string → string atom
export function sym(value: string): Atom;
export function str(value: string): Atom;
export function num(value: number): Atom;      // formatted with formatNumber
export function yesNo(value: boolean): Atom;   // symbol yes / no

// ── querying / editing (mutating helpers on a parsed tree) ───────────
export function child(node: List, tag: string): List | undefined;        // first child list with tag
export function children(node: List, tag: string): List[];
export function value(node: List, index?: number): Atom | undefined;     // nth non-list child (default 0)
export function stringValue(node: List | undefined, index?: number): string | undefined;
export function numberValue(node: List | undefined, index?: number): number | undefined;
export function setChild(node: List, replacement: List, options?: { after?: string[] }): void; // replace same-tag child or insert
export function removeChildren(node: List, tag: string): number;
export function walk(node: List, visit: (node: List, parents: readonly List[]) => void): void;

// ── values ───────────────────────────────────────────────────────────
export function formatNumber(value: number): string;   // KiCad style: up to 6 decimals, no trailing zeros, no "-0", no exponent
export function newUuid(): string;                     // random v4, lower case
export function deterministicUuid(namespace: string, ...keys: string[]): string; // stable v5-style uuid for idempotent tools
export function mmToMil(mm: number): number; export function milToMm(mil: number): number;

// ── hashing ──────────────────────────────────────────────────────────
/**
 * SHA-256 over a canonical compact serialization (numbers normalised). With `dropUuids` it identifies content:
 * every (uuid …)/(tstamp …) at any depth and the root's (version …), (generator …), (generator_version …) are ignored.
 */
export function canonicalHash(root: List, options?: { dropUuids?: boolean }): string;
/** Hash of one library item node: a `(symbol "NAME" …)` list or a `(footprint "NAME" …)` root. = canonicalHash(node, { dropUuids: true }). */
export function itemNodeHash(node: List): string;
/**
 * THE library content hash (PLAN §5.4). `symbol`: the text is a library file holding exactly one top-level
 * `(symbol …)` (throws otherwise) and the hash is `itemNodeHash` of that node. `footprint`: `itemNodeHash` of the root.
 * STEP models are hashed as bytes with `sha256File` from store, not here.
 */
export function libraryItemHash(kind: "symbol" | "footprint", fileText: string): string;

// ── symbol libraries (shared by kicad-lib and parts) ─────────────────
/** The top-level `(symbol …)` nodes of a `.kicad_sym` text, in file order. */
export function symbolNodes(libraryText: string): List[];
/** One `.kicad_sym` text: KiCad 10 header (KICAD_FORMAT.symbolLib, generator "eisler"), symbols sorted by name. Throws on duplicate names. */
export function composeSymbolLibrary(symbols: readonly List[]): string;

// ── library tables ───────────────────────────────────────────────────
export interface LibTableEntry { name: string; type: string; uri: string; options: string; descr: string }
export function readLibTable(text: string): { kind: "sym" | "fp"; version: number; libs: LibTableEntry[] };
export function writeLibTable(kind: "sym" | "fp", libs: LibTableEntry[]): string; // version 7
export function upsertLibTableEntry(text: string | undefined, kind: "sym" | "fp", entry: LibTableEntry): string; // idempotent

// ── project file ─────────────────────────────────────────────────────
export type KicadProject = { [key: string]: unknown };                     // parsed .kicad_pro JSON
export function newProject(name: string): KicadProject;                    // minimal file KiCad 10 accepts and completes
export function readProject(text: string): KicadProject;
export function writeProject(project: KicadProject): string;               // 2-space JSON, keys sorted as KiCad does, trailing newline
export function patchProject(project: KicadProject, patch: KicadProject): KicadProject; // deep merge; arrays replaced

export class SexprError extends Error { readonly file?: string; readonly line: number; readonly column: number }
```

## Behaviour that matters

- **Formatting (`style: "kicad"`)** reproduces what KiCad 10.0.5 writes: tab indentation, one list per line, a list
  whose children are all atoms stays on one line `(at 1.27 2.54 90)`, strings always double-quoted with `\"`, `\\`
  and `\n` escapes, final newline. Two special cases seen in real files that the writer must reproduce:
  - `(pts …)` wraps `(xy x y)` pairs several per line (wires: all on one line; zone polygons: about 4–6 per line —
    derive the exact wrap rule from `pic_programmer.kicad_pcb` and note it);
  - short lists such as `(layers "F.Cu" "F.Mask" "F.Paste")` and table rows `(lib (name "x")(type "KiCad")…)` in
    library tables are single-line.
  The goal is byte-identical round trips of KiCad-saved files; where a rule cannot be inferred, preserve it by
  recording a per-list "inline" hint at parse time rather than guessing.
- **Lossless numbers.** A number atom keeps its `raw` text; unmodified atoms are written back verbatim
  (`0.0254`, `1.6`, `-3.37`). Only atoms created with `num()` are formatted by `formatNumber`.
- **Symbols vs strings.** `yes`, `no`, layer-less tokens like `signal`, hex masks `0x00000000_00000000_55555555_5755f5ff`
  and bare property keys such as `ki_fp_filters` in `(property ki_fp_filters "…")` (seen in `pic_programmer.kicad_pcb`)
  are bare symbols and must stay bare. Never quote something that was bare; never unquote a string.
- **Unicode** passes through unchanged (`"100µF"` occurs in the demo).
- **Large files.** The parser is iterative or otherwise safe for 20 MB boards with deep zone polygons; target
  < 1 s for `pic_programmer.kicad_pcb` (643 kB).
- `deterministicUuid` must be stable across runs and platforms; tools use it so repeating a call creates the same
  object instead of a duplicate.
- `canonicalHash(dropUuids)` is the library item content hash used for release status (PLAN §5.4). It must not
  change when KiCad re-saves a file without changing content (KiCad adds uuids to footprints on save).
- `.kicad_pro` is JSON, not S-expressions. `newProject` writes the minimal structure (`meta: { filename,
  version: 3 }`, empty `board.design_settings`, `net_settings` with a `Default` class, `schematic`, `libraries`,
  `text_variables`) — determine the minimal accepted set by trial against `kicad-cli sch erc` and record it.
  `patchProject` is how other packages set net classes, rule minimums and ERC/DRC severities.

## Verified facts to build on

See PLAN §2.2. In particular the header tokens of each file kind, that `kicad-cli sch|pcb|sym|fp upgrade --force`
re-saves a file in canonical form, and the library-table syntax:

```
(fp_lib_table
	(version 7)
	(lib (name "footprints") (type "KiCad") (uri "${KIPRJMOD}/libs/pic_programmer_fp.pretty") (options "") (descr "project specific"))
)
```

(the stock `sym-lib-table` in the same demo uses two-space indentation and no spaces between the fields; both forms
load — write the tab form above).

Sample files: `$KICAD_APP/demos/pic_programmer/*` (native v10), `$KICAD_SYM/Device.kicad_sym` (2.4 MB),
`$KICAD_FP/Resistor_SMD.pretty/R_0603_1608Metric.kicad_mod`. Paths are in PLAN §2.2; this package may hard-code a
small `test/corpus.ts` helper that resolves them and skips tests when absent (kicad-runner is built in the same wave,
so do not import it).

## Acceptance

1. `serialize(parse(text)) === text` for `pic_programmer.kicad_sch`, `pic_sockets.kicad_sch`,
   `pic_programmer.kicad_pcb`, `pic_programmer.kicad_sym`, `Device.kicad_sym`, and 20 footprints sampled across
   `$KICAD_FP`. Any file that cannot round-trip byte-for-byte is listed in the notes with the reason.
2. A tree built only with `list/sym/str/num` for the minimal schematic in PLAN §2.2 is accepted by
   `bin/kicad-cli sch erc`, and after `sch upgrade --force` differs from our output only in the `generator` line.
3. `upsertLibTableEntry` applied twice gives the same text; the resulting table makes `kicad-cli` resolve a
   `${KIPRJMOD}` footprint library (copy one `.pretty` beside a copy of the demo and check the
   `lib_footprint_issues` warning for it disappears from `pcb drc`).
4. `newProject()` output placed beside a minimal schematic lets `sch erc` run; `patchProject` round-trips the demo's
   `.kicad_pro` without reordering keys.
5. `canonicalHash(x, { dropUuids: true })` is equal for a stock footprint before and after `fp upgrade --force`
   *once the properties KiCad adds on save are accounted for* — if it cannot be made equal, document exactly which
   tokens KiCad adds so `kicad-lib` can normalise them.

## Out of scope

Meaning of any schematic, board, symbol or footprint token; running KiCad (use `child_process` on `bin/kicad-cli`
directly in tests only); `.kicad_wks`, `.kicad_dru` (plain text, written by kicad-pcb), `.kicad_dbl`.
