# Contract requests: JLCPCB as the fab (design rules and cost)

From the JLCPCB change (owner, 2026-11-30). Nothing here blocks the change: today the guidance
(`design.fab-cost`) puts the facts below in free text (`ConceptComponent.reason`, the proposal, `Budgets.notes`).
These make them structured so checks and the report can use them.

## 1. JLCPCB part number and class on a part source

What: `PartSource` gains

```ts
/** JLCPCB / LCSC part number (`C` + digits) and its assembly class, from a fetched JLCPCB part page. */
readonly jlcpcb?: { readonly partNumber: string; readonly class: "basic" | "preferred-extended" | "extended"; readonly evidence: string };
```

Why: cost depends on it (each distinct extended part adds $3.07 per Economic PCBA order) and JLCPCB's assembly
order needs the part number. Today an `Offer.sku` can hold the C-number only when an offer exists, and an LCSC
offer cannot exist because LCSC/JLCPCB pages show price and stock only in embedded data (see 3). parts would
check that `evidence`'s page text contains `partNumber`, the MPN and the class word, as it checks offers.

## 2. Cost breakdown in `Budgets`

What: `Budgets.cost` gains

```ts
readonly breakdown?: readonly { readonly item: string; readonly amount: number; readonly basis: "quote" | "price-rule" | "floor" | "allowance"; readonly source?: string }[];
```

`harness.budgets` would check `sum(breakdown) / quantity == otherUnit` and warn on `floor` / `allowance` items
that are not gate items. Why: the owner asked that the budget state fab + assembly + parts at JLCPCB; today only
`notes` carries the split.

## 3. (parts owner, not contracts) LCSC prices

LCSC product pages carry the price ladder as embedded JSON (`productPriceList`), not as visible text, so
`parts_add_offer` cannot quote them. A parts change could render that embedded ladder into the stored page's text
(or a supplier provider could read it) so an LCSC offer has evidence. Until then budgets use another
distributor's page for the MPN and name the LCSC number beside it.
