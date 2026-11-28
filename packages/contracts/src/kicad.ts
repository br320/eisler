/**
 * KiCad 10 format facts, verified against KiCad 10.0.5 on 2026-11-27 (see docs/PLAN.md "Verified KiCad facts").
 * `kicad-cli <kind> upgrade --force` rewrites a file to these versions; files written by Eisler use them directly.
 */
export const KICAD_FORMAT = {
	/** `(kicad_sch (version …))` as saved by 10.0.5. */
	schematic: 20260306,
	/** `(kicad_pcb (version …))` as saved by 10.0.5. */
	board: 20260206,
	/** `(kicad_symbol_lib (version …))` in the stock 10.0 libraries and after `sym upgrade`. */
	symbolLib: 20251024,
	/** `(footprint … (version …))` in `.kicad_mod` files. */
	footprint: 20260206,
	/** `(sym_lib_table (version …))` / `(fp_lib_table (version …))`. */
	libTable: 7,
	/** `(generator "…")` written by Eisler tooling. KiCad replaces it with its own name when it re-saves. */
	generator: "eisler",
	/** `(generator_version "…")`. */
	generatorVersion: "10.0",
} as const;

/** Library nickname used in `sym-lib-table` / `fp-lib-table` and in `lib_id` / footprint references (`eisler:NAME`). */
export const EISLER_LIB_NICKNAME = "eisler";

/** Symbol / footprint fields Eisler stamps on every placed part. */
export const PART_FIELDS = {
	ipn: "IPN",
	mpn: "MPN",
	manufacturer: "Manufacturer",
} as const;

export type KicadFileKind = "kicad_sch" | "kicad_pcb" | "kicad_sym" | "kicad_mod" | "kicad_pro" | "kicad_dru" | "kicad_wks";
