/** JSON value as stored in files, tool results and API bodies. */
export type JsonValue = null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue };
export type JsonObject = { [key: string]: JsonValue };

/** A JSON Schema object (draft 2020-12 or 7). Tool packages build these with `@earendil-works/pi-schema`. */
export type JsonSchema = { readonly [key: string]: unknown };

/** ISO-8601 UTC timestamp, e.g. `2026-11-27T22:18:24Z`. */
export type IsoTime = string;
/** Lower-case hex SHA-256. */
export type Sha256 = string;
