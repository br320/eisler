import { createServer } from "node:http";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { makePdf } from "./pdf.js";

/**
 * Everything the demo "fetches from the web": plainly fictitious DEMO datasheets and distributor pages, served
 * from 127.0.0.1. Nothing here describes a real product.
 */
export interface DemoProduct {
	readonly manufacturer: string;
	readonly mpn: string;
	/** Lines of the one-page datasheet. */
	readonly datasheet: readonly string[];
	/** Distributor page: unit price in USD and, when the page states one, the stock. */
	readonly unitPrice?: number;
	readonly stock?: number;
}

export const DISTRIBUTOR = "DEMO Distribution";
const NOTICE = "DEMO DOCUMENT - fictitious data for the Eisler end-to-end demo. Not a real product.";

export const PRODUCTS = {
	resistor: {
		manufacturer: "DEMO Resistor Works",
		mpn: "DEMO-R0603-330R-1",
		datasheet: [
			NOTICE,
			"DEMO-R0603-330R-1 thick film chip resistor, 330 ohm, 1 %, 0.1 W, size 0603 (1608 metric)",
			"Terminals: 1 and 2, not polarised. Both terminals are passive.",
			"Body: length 1.6 mm, width 0.8 mm, height 0.45 mm.",
			"Recommended land pattern: two pads 0.9 mm x 0.95 mm, pad centre to pad centre 1.65 mm.",
			"Rated power 0.1 W at 70 C. Thermal resistance junction to ambient 400 C/W. Maximum temperature 155 C.",
		],
		unitPrice: 0.01,
		stock: 50000,
	},
	led: {
		manufacturer: "DEMO Opto",
		mpn: "DEMO-LED-0603-RED",
		datasheet: [
			NOTICE,
			"DEMO-LED-0603-RED red indicator LED, size 0603 (1608 metric)",
			"Pin table: terminal 1 = cathode (K), terminal 2 = anode (A). Cathode mark on the body at terminal 1.",
			"Forward voltage 2.0 V typical at 10 mA. Maximum continuous forward current 20 mA.",
			"Body: length 1.6 mm, width 0.8 mm, height 0.6 mm.",
			"Recommended land pattern: two pads 0.9 mm x 0.95 mm, pad centre to pad centre 1.65 mm.",
			"Thermal resistance junction to ambient 450 C/W. Maximum junction temperature 100 C.",
		],
		unitPrice: 0.12,
		stock: 8400,
	},
	header: {
		manufacturer: "DEMO Connectors",
		mpn: "DEMO-HDR-1X02-254",
		datasheet: [
			NOTICE,
			"DEMO-HDR-1X02-254 pin header, 1 row x 2 pins, 2.54 mm pitch, vertical, through hole",
			"Pin table: pin 1 and pin 2, both passive contacts. Pin 1 is at the marked end.",
			"Pitch 2.54 mm. Square pin 0.64 mm. Recommended hole 1.0 mm, pad diameter 1.7 mm.",
			"Housing: length 5.08 mm (along the row), width 2.54 mm, height above the board 8.5 mm (pins included).",
			"Rated current 3 A per contact.",
		],
		unitPrice: 0.35,
	},
	hole: {
		manufacturer: "DEMO Hardware",
		mpn: "DEMO-MH-M2",
		datasheet: [
			NOTICE,
			"DEMO-MH-M2 mechanical drawing: mounting hole for an M2 screw",
			"Unplated through hole, drill diameter 2.2 mm. No copper pad, no pin, no electrical connection.",
			"Keep-out for the screw head and washer: diameter 4.4 mm, centred on the hole.",
			"Not a purchasable part: a board feature. Excluded from the bill of materials and from position files.",
		],
	},
} as const satisfies Record<string, DemoProduct>;

export type DemoProductKey = keyof typeof PRODUCTS;

function productPage(product: DemoProduct): string {
	const stock = product.stock === undefined ? "<p>Availability: ask for lead time.</p>" : `<p>In stock: ${product.stock} pcs</p>`;
	return `<!doctype html><html><head><title>${product.mpn} | ${DISTRIBUTOR}</title></head><body>
<p>${NOTICE}</p>
<h1>${product.mpn}</h1>
<p>Manufacturer: ${product.manufacturer}</p>
<p>Unit price (1+): $${product.unitPrice?.toFixed(2)}</p>
${stock}
</body></html>`;
}

/** The text an agent copies from the distributor page as the offer's quote. */
export function offerQuote(product: DemoProduct): string {
	const price = `Unit price (1+): $${product.unitPrice?.toFixed(2)}`;
	return product.stock === undefined ? price : `${price} … In stock: ${product.stock} pcs`;
}

export interface FixtureServer {
	readonly url: string;
	readonly port: number;
	datasheetUrl(key: DemoProductKey): string;
	shopUrl(key: DemoProductKey): string;
	close(): Promise<void>;
}

/** Serves the DEMO pages on 127.0.0.1. `port` is tried first (a restarted demo keeps its URLs); 0 picks one. */
export async function startFixtureServer(port = 0): Promise<FixtureServer> {
	const byMpn = new Map<string, DemoProduct>(Object.values(PRODUCTS).map((product) => [product.mpn, product]));
	const handler = (url: string): { status: number; type: string; body: string | Buffer } => {
		const [, area, name] = /^\/(datasheets|shop)\/([A-Za-z0-9-]+?)(?:\.pdf)?$/.exec(url) ?? [];
		const product = name === undefined ? undefined : byMpn.get(name);
		if (product === undefined || (area === "shop" && product.unitPrice === undefined)) return { status: 404, type: "text/plain", body: "not found" };
		if (area === "datasheets") return { status: 200, type: "application/pdf", body: makePdf([product.datasheet]) };
		return { status: 200, type: "text/html; charset=utf-8", body: productPage(product) };
	};
	const create = (candidate: number): Promise<Server> =>
		new Promise((resolve, reject) => {
			const server = createServer((request, response) => {
				const answer = handler(request.url ?? "");
				response.writeHead(answer.status, { "content-type": answer.type });
				response.end(answer.body);
			});
			server.once("error", reject);
			server.listen(candidate, "127.0.0.1", () => resolve(server));
		});
	const server = await create(port).catch(() => create(0));
	const bound = (server.address() as AddressInfo).port;
	const url = `http://127.0.0.1:${bound}`;
	return {
		url,
		port: bound,
		datasheetUrl: (key) => `${url}/datasheets/${PRODUCTS[key].mpn}.pdf`,
		shopUrl: (key) => `${url}/shop/${PRODUCTS[key].mpn}`,
		close: () =>
			new Promise((resolve) => {
				server.closeAllConnections();
				server.close(() => resolve());
			}),
	};
}
