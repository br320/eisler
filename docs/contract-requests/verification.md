# Contract requests — verification

Neither blocks anything: the package works against the contracts as they are, through the local types named below.

## 1. `VerificationRecord.refusedBecause`

- **What:** `readonly refusedBecause?: readonly string[]` on `VerificationRecord` (parts.ts).
- **Why:** a record with `verdict: "fail"` is stored whenever a promotion rule is not met, and the reasons are not
  always failing checks (same conversation as the author, a missing checklist id, a datasheet page that does not
  exist, lint errors, a pin without a pad). Without the field the record on disk cannot say why it did not promote,
  and `library_verify`'s result, the web UI and the report would have to recompute it.
- **Meanwhile:** `StoredVerificationRecord = VerificationRecord & { refusedBecause?: readonly string[] }`
  (`packages/verification/src/records.ts`, exported). The files already carry the field; readers typed with the
  contract record simply do not see it.

## 2. `VerificationRecord.datasheet` optional

- **What:** `readonly datasheet?: SourceRef` (today required).
- **Why:** a power symbol has no datasheet (PLAN §5.4 "Items without a datasheet"), and its record is still a
  `VerificationRecord`.
- **Meanwhile:** such a record stores `NO_DATASHEET = { document: "" }` (exported). A UI should treat an empty
  `document` as "none".

## 3. (information, no change needed) `VerificationCheck.source` of a check that needs no datasheet

`source` is required. Checks answered from the dossier (lint result, facts, renders) are stored with
`{ document: "dossier" }`. If the integrator prefers `source` optional, the tool's `checkSource` is the one place.

## Resolution (wave 4, app builder, 2026-11-28)

1. `refusedBecause` — **granted**: `readonly refusedBecause?: readonly string[]` is on `VerificationRecord`;
   `StoredVerificationRecord` is an alias of it.
2. `datasheet` optional — **not changed**. The field stays required and `document: ""` is documented in the
   contract as "the item's checklist needs no datasheet", which is what the package already stores. Making it
   optional would have touched every reader for no gain; the web library screen now shows that case in words.
3. `VerificationCheck.source` — unchanged (`{ document: "dossier" }` for checks answered from the dossier).
