import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";

const PACKAGE = join(import.meta.dirname, "..");
const OUT = join(PACKAGE, ".tmp/bundle-test");

/**
 * Every host that appears in a URL anywhere in the bundle, with why it is harmless. The viewers must work on a
 * machine with no internet, so a URL the code could fetch (a CDN, a font or icon service) must never appear;
 * a host that is not listed here fails the test until someone has looked at how it is used.
 */
const INERT_HOSTS: Readonly<Record<string, string>> = {
	"www.w3.org": "XML namespaces (SVG, XLink, XHTML, MathML)",
	"www.eclipse.org": "ELK layout: EMF namespace identifiers",
	"": "ELK layout: `http:///org/eclipse/emf/...` namespace identifier",
	"github.com": "links to issues and source in comments and error messages",
	"gist.github.com": "source reference in a comment",
	"chevrotain.io": "parser library: documentation links in error messages",
	"langium.org": "parser library: documentation link in an error message",
	"en.wikipedia.org": "algorithm references in comments",
	"en.wikibooks.org": "algorithm reference in a comment",
	"registry.khronos.org": "three.js: glTF / WebGL specification links in warnings",
	"developer.mozilla.org": "documentation links in comments and warnings",
	"tex.stackexchange.com": "KaTeX: reference in a comment",
	"www.rorydriscoll.com": "three.js: shader derivation reference",
	"www.russellcottrell.com": "three.js: colour-space reference",
	"planetcalc.com": "reference in a comment",
	"www.yaml.org": "YAML tag namespace (`tag:yaml.org`) documentation link",
};

/** Constructs that would load a remote resource whatever the host. */
const REMOTE_LOADS = [/@import\s+(url\()?["']?https?:/i, /url\(\s*["']?https?:/i, /\bimport\(\s*["'`]https?:/, /\bfetch\(\s*["'`]https?:/, /<(script|link|img|iframe)\b[^>]*\b(src|href)=["']https?:/i];

function filesIn(dir: string): string[] {
	return readdirSync(dir).flatMap((name) => {
		const path = join(dir, name);
		return statSync(path).isDirectory() ? filesIn(path) : [path];
	});
}

describe("library bundle", () => {
	let files: string[] = [];

	// The same build as `npm run build`, in its own process so vitest's NODE_ENV=test does not leak into it.
	beforeAll(() => {
		const vite = join(dirname(createRequire(import.meta.url).resolve("vite/package.json")), "bin/vite.js");
		execFileSync(process.execPath, [vite, "build", "--outDir", OUT, "--emptyOutDir", "--logLevel", "error"], {
			cwd: PACKAGE,
			env: { ...process.env, NODE_ENV: "production" },
			stdio: ["ignore", "ignore", "inherit"],
		});
		files = filesIn(OUT);
	}, 180_000);

	it("is ESM plus one stylesheet, with React left to the host", () => {
		const names = files.map((file) => file.slice(OUT.length + 1));
		expect(names).toContain("index.js");
		expect(names).toContain("viewers.css");
		const entry = readFileSync(join(OUT, "index.js"), "utf8");
		expect(entry).toMatch(/from\s*["']react\/jsx-runtime["']/);
		expect(entry).toMatch(/export\s*\{[^}]*ArtifactViewer/);
	});

	it("contains no URL that could be fetched from the network", () => {
		const unexpected: string[] = [];
		for (const file of files) {
			const text = readFileSync(file, "utf8");
			for (const pattern of REMOTE_LOADS) {
				const hit = pattern.exec(text);
				if (hit) unexpected.push(`${file}: remote load ${JSON.stringify(text.slice(hit.index, hit.index + 120))}`);
			}
			for (const match of text.matchAll(/https?:\/\/([A-Za-z0-9.-]*)/g)) {
				const host = match[1] ?? "";
				if (!(host in INERT_HOSTS)) unexpected.push(`${file}: ${text.slice(match.index, match.index + 100).split(/["'`\s)]/)[0]}`);
			}
		}
		expect([...new Set(unexpected)]).toEqual([]);
	});
});
