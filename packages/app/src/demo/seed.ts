import type { AgentIdentity, LibraryItemRef, VerificationCheck } from "@eisler/contracts";
import { buildPackageModel, writeFootprint, writeModel, writeSymbol } from "@eisler/kicad-lib";
import { genericIpn, genericRecordFields } from "@eisler/parts";
import type { GenericSpec } from "@eisler/parts";
import type { Composition } from "../compose.js";
import { NAMES, RESISTOR } from "./design.js";
import { DISTRIBUTOR, PRODUCTS, offerQuote } from "./fixtures.js";
import type { FixtureServer } from "./fixtures.js";

/**
 * The library the demo starts from: one resistor that is already there and already verified, so the run shows
 * the reuse path. Built with the same packages the agents' tools use, before any run exists. The two identities
 * are distinct conversations, as the promotion rule requires; both say plainly that they are the demo's seed.
 */
const SEED_AUTHOR: AgentIdentity = { role: "generator", model: "demo-seed/author", conversationId: 1 };
const SEED_VERIFIER: AgentIdentity = { role: "library-verifier", model: "demo-seed/verifier", conversationId: 2 };

const SPEC: GenericSpec = { class: "RES", package: "0603", resistanceOhm: 330, tolerancePct: 1 };

/** Idempotent: a library that already holds the verified resistor is left alone. */
export async function seedLibrary(composition: Composition, fixtures: FixtureServer): Promise<void> {
	const { parts, verification, library } = composition;
	const ipn = genericIpn(SPEC);
	if (ipn !== NAMES.resistorIpn) throw new Error(`The seeded resistor is ${ipn}, but the demo scripts expect ${NAMES.resistorIpn}`);
	const product = PRODUCTS.resistor;
	const footprint = RESISTOR.footprint;
	if (footprint === undefined) throw new Error("The seeded resistor needs a footprint");
	const items: LibraryItemRef[] = [
		{ kind: "symbol", name: RESISTOR.symbol.name },
		{ kind: "footprint", name: footprint.spec.name },
		{ kind: "model3d", name: footprint.spec.name },
	];

	if ((await parts.get(ipn)) === undefined) {
		const written = [
			await writeSymbol(library, RESISTOR.symbol),
			await writeFootprint(library, footprint.spec, footprint.options),
			await writeModel(library, footprint.spec.name, buildPackageModel(footprint.spec)),
		];
		await parts.recordChange(
			{ action: "create", subject: `symbol:${RESISTOR.symbol.name}`, summary: "Demo seed: resistor symbol, 0603 footprint and model", by: SEED_AUTHOR },
			written.map((file) => file.path),
		);
		await parts.save(
			{
				ipn,
				class: "RES",
				generic: true,
				...genericRecordFields(SPEC),
				symbol: RESISTOR.symbol.name,
				footprint: footprint.spec.name,
				model3d: footprint.spec.name,
				sources: [{ manufacturer: product.manufacturer, mpn: product.mpn, preferred: true }],
				lifecycle: "active",
			},
			SEED_AUTHOR,
			{ summary: "Demo seed: generic 330 ohm 0603 resistor" },
		);
	}
	const datasheet = (await parts.findDatasheet(product.manufacturer, product.mpn)) ?? (await parts.addDatasheet({ manufacturer: product.manufacturer, mpn: product.mpn, url: fixtures.datasheetUrl("resistor") }, SEED_AUTHOR));
	const record = await parts.get(ipn);
	if (record?.sources[0]?.offers === undefined || record.sources[0].offers.length === 0) {
		const evidence = await parts.fetchEvidence(fixtures.shopUrl("resistor"), { by: SEED_AUTHOR });
		await parts.addOffer(ipn, product.mpn, { distributor: DISTRIBUTOR, unitPrice: product.unitPrice, currency: "USD", quantity: 1, stock: product.stock, evidence: evidence.id, quote: offerQuote(product) }, SEED_AUTHOR);
	}

	for (const item of items) {
		if ((await verification.status(item)).status !== "draft") continue;
		const dossier = await verification.dossier(item, { renders: false });
		const checks: VerificationCheck[] = dossier.checklist.map((entry) => ({
			id: entry.id,
			description: entry.description,
			expected: "as the DEMO datasheet states (0603 chip, two passive terminals, 1.6 x 0.8 mm body, 1.65 mm pad pitch)",
			observed: "the same in the library item",
			source: entry.needsDatasheet ? { document: datasheet.document, ...(datasheet.sha256 === undefined ? {} : { sha256: datasheet.sha256 }), page: 1, locator: "DEMO datasheet, page 1" } : { document: "dossier" },
			pass: true,
		}));
		const result = await verification.submitVerification({
			item,
			datasheet,
			checks,
			notes: "Seeded by the Eisler demo before the run, against the fictitious DEMO datasheet.",
			verifier: SEED_VERIFIER,
			author: SEED_AUTHOR,
			contentHash: dossier.contentHash,
		});
		if (!result.promoted && result.status.status === "draft") {
			throw new Error(`Seeding ${item.kind} ${item.name} did not promote it: ${(result.refusedBecause ?? []).join("; ")}`);
		}
	}
}
