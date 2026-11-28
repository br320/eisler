import { copyFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { KICAD_FORMAT } from "@eisler/contracts";
import type { LibraryPaths, ProjectPaths } from "@eisler/contracts";
import { composeSymbolLibrary, deterministicUuid, list, serialize, str, sym, symbolNodes, value } from "@eisler/kicad-core";
import type { List } from "@eisler/kicad-core";
import type { KicadCorpus } from "@eisler/kicad-runner";

const here = path.dirname(fileURLToPath(import.meta.url));

/** Fresh scratch directory under the package: the Flatpak sandbox cannot see /tmp. */
export function scratch(name: string): string {
	const dir = path.join(here, "../.tmp", name);
	rmSync(dir, { recursive: true, force: true });
	mkdirSync(dir, { recursive: true });
	return dir;
}

/** A valid one-page-per-entry PDF with the given lines of text on each page. */
export function makePdf(pages: readonly string[]): Buffer {
	const objects: string[] = [];
	const kids = pages.map((_, index) => `${4 + index * 2} 0 R`).join(" ");
	objects.push("<< /Type /Catalog /Pages 2 0 R >>");
	objects.push(`<< /Type /Pages /Kids [${kids}] /Count ${pages.length} >>`);
	objects.push("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>");
	for (const [index, text] of pages.entries()) {
		const stream = `BT /F1 14 Tf 72 720 Td (${text.replace(/[()\\]/g, "\\$&")}) Tj ET`;
		objects.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ${5 + index * 2} 0 R >>`);
		objects.push(`<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`);
	}
	let body = "%PDF-1.4\n";
	const offsets: number[] = [];
	for (const [index, object] of objects.entries()) {
		offsets.push(body.length);
		body += `${index + 1} 0 obj\n${object}\nendobj\n`;
	}
	const xref = body.length;
	body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((offset) => `${String(offset).padStart(10, "0")} 00000 n \n`).join("")}`;
	body += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
	return Buffer.from(body, "latin1");
}

export const PRODUCT_PAGE = `<!doctype html><html><head><title>RC0603FR-0710KL</title><script>var promo = "$9.99";</script></head>
<body><h1>RC0603FR-0710KL Yageo</h1>
<table><tr><th>Qty</th><th>Unit price</th></tr><tr><td>1</td><td>$0.10</td></tr><tr><td>100</td><td>$0.012</td></tr></table>
<p>In Stock: 12,500</p></body></html>`;

export interface TestServer {
	url: string;
	close(): Promise<void>;
}

/** Serves a product page, a refused page, a PDF datasheet and an HTML page pretending to be one. */
export async function startServer(pdf: Buffer): Promise<TestServer> {
	const server: Server = createServer((request, response) => {
		const send = (status: number, type: string, body: string | Buffer): void => {
			response.writeHead(status, { "content-type": type });
			response.end(body);
		};
		if (request.url === "/product") send(200, "text/html; charset=utf-8", PRODUCT_PAGE);
		else if (request.url === "/blocked") send(403, "text/html", "<html><body>Access denied. $0.012</body></html>");
		else if (request.url === "/ds.pdf") send(200, "application/pdf", pdf);
		else if (request.url === "/fake.pdf") send(200, "application/pdf", "<html><body>Please enable JavaScript</body></html>");
		else send(404, "text/plain", "not found");
	});
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	const { port } = server.address() as AddressInfo;
	return { url: `http://127.0.0.1:${port}`, close: () => new Promise((resolve) => server.close(() => resolve())) };
}

function stockSymbol(corpus: KicadCorpus, library: string, name: string): List {
	const node = symbolNodes(readFileSync(path.join(corpus.symbols, `${library}.kicad_sym`), "utf8")).find((candidate) => value(candidate, 0)?.value === name);
	if (!node) throw new Error(`stock symbol ${library}:${name} not found`);
	return node;
}

/**
 * Puts stock KiCad items into the test library as fixtures (the stock libraries are a test corpus only):
 * symbols R, C, GND; footprints and one model for 0603 chips.
 */
export function installLibraryFixtures(corpus: KicadCorpus, library: LibraryPaths): void {
	mkdirSync(library.symbols, { recursive: true });
	mkdirSync(library.footprints, { recursive: true });
	mkdirSync(library.models, { recursive: true });
	for (const [lib, name] of [["Device", "R"], ["Device", "C"], ["power", "GND"]] as const) {
		writeFileSync(path.join(library.symbols, `${name}.kicad_sym`), composeSymbolLibrary([stockSymbol(corpus, lib, name)]));
	}
	for (const [lib, name] of [["Resistor_SMD", "R_0603_1608Metric"], ["Capacitor_SMD", "C_0603_1608Metric"]] as const) {
		copyFileSync(path.join(corpus.footprints, `${lib}.pretty`, `${name}.kicad_mod`), path.join(library.footprints, `${name}.kicad_mod`));
	}
	copyFileSync(path.join(corpus.models3d, "Resistor_SMD.3dshapes", "R_0603_1608Metric.step"), path.join(library.models, "R_0603_1608Metric.step"));
}

interface Placed {
	ref: string;
	symbol: string;
	value: string;
	footprint?: string;
	ipn?: string;
	dnp?: boolean;
}

const hidden = (name: string, text: string): List => list("property", name, text, list("at", 0, 0, 0), list("hide", sym("yes")), list("effects", list("font", list("size", 1.27, 1.27))));

/** Writes a small schematic that places library symbols as `eisler:<name>` with IPN fields. */
export function writeSchematic(project: ProjectPaths, library: LibraryPaths, placed: readonly Placed[]): void {
	const rootUuid = deterministicUuid("parts-test", "root");
	const embedded = [...new Set(placed.map((item) => item.symbol))].sort().map((name) => {
		const [node] = symbolNodes(readFileSync(path.join(library.symbols, `${name}.kicad_sym`), "utf8"));
		if (!node) throw new Error(`no library symbol ${name}`);
		return { ...node, children: [str(`eisler:${name}`), ...node.children.slice(1)] };
	});
	const instances = placed.map((item, index) =>
		list(
			"symbol",
			list("lib_id", `eisler:${item.symbol}`),
			list("at", 50 + index * 20, 60, 0),
			list("unit", 1),
			list("body_style", 1),
			list("exclude_from_sim", sym("no")),
			list("in_bom", sym("yes")),
			list("on_board", sym("yes")),
			list("in_pos_files", sym("yes")),
			list("dnp", sym(item.dnp ? "yes" : "no")),
			list("uuid", deterministicUuid("parts-test", item.ref)),
			list("property", "Reference", item.ref, list("at", 50 + index * 20, 55, 0), list("effects", list("font", list("size", 1.27, 1.27)))),
			list("property", "Value", item.value, list("at", 50 + index * 20, 65, 0), list("effects", list("font", list("size", 1.27, 1.27)))),
			hidden("Footprint", item.footprint ? `eisler:${item.footprint}` : ""),
			...(item.ipn ? [hidden("IPN", item.ipn)] : []),
			list("instances", list("project", project.slug, list("path", `/${rootUuid}`, list("reference", item.ref), list("unit", 1)))),
		),
	);
	const schematic = list(
		"kicad_sch",
		list("version", KICAD_FORMAT.schematic),
		list("generator", KICAD_FORMAT.generator),
		list("generator_version", KICAD_FORMAT.generatorVersion),
		list("uuid", rootUuid),
		list("paper", "A4"),
		list("lib_symbols", ...embedded),
		...instances,
		list("sheet_instances", list("path", "/", list("page", "1"))),
	);
	mkdirSync(project.kicad, { recursive: true });
	writeFileSync(project.kicadSchematic, serialize(schematic));
}
