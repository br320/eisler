# Contract request: kicad-runner

## 1. Let a check issue carry both a position and the item's uuid

**What.** KiCad ERC/DRC violations name one or more items, each with a `uuid` and a position. The spec asks for
`CheckIssue.at.anchor` to hold "uuid of the first item, plus point", but `Anchor` is a union: `{ kind: "point" }`
has no uuid and `{ kind: "uuid" }` has no coordinates.

**Why.** Viewers need the point to draw a marker; tools (e.g. kicad-pcb's DRC delta, "select the offending track")
need the uuid. Today kicad-runner emits a `point` anchor and puts the uuids in `CheckResult.data.violations[i].items`
(index-aligned with `issues`), which works but is a side channel every consumer must know about.

**Proposed type** (either is enough):

```ts
// a) optional uuid on the point anchor
| { readonly kind: "point"; readonly x: number; readonly y: number; readonly sheet?: string; readonly layer?: string; readonly uuid?: string }

// b) related items on the issue
export interface CheckIssue {
	// …
	/** Design items the issue is about (KiCad uuids), first one is the primary. */
	readonly items?: readonly { readonly uuid: string; readonly description?: string; readonly x?: number; readonly y?: number }[];
}
```

**Meanwhile.** `checkData(result)` from `@eisler/kicad-runner` returns the typed side channel.

## 2. (Optional) move `ReleaseManifest` into contracts

**What / why.** `report`, `server` and `web` will read `release/<rev>/manifest.json`. The type lives in
`@eisler/kicad-runner` (`ReleaseManifest`, `ReleaseRole`) as the spec says; packages that only read the file would
otherwise depend on kicad-runner for a type. No change needed if they import the type from here.
