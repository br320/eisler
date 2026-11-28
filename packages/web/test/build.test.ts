import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { gzipSync } from "node:zlib";
import { beforeAll, describe, expect, it } from "vitest";

const PACKAGE = join(import.meta.dirname, "..");
const OUT = join(PACKAGE, ".tmp/build-test");

/** The server's rule (`packages/server/src/app.ts`): only such names are served `immutable`. */
const HASHED_ASSET = /[-.](?=[A-Za-z0-9_-]*\d)[A-Za-z0-9_-]{8,}\.[a-z0-9]+$/;

/**
 * Hosts that appear in URLs somewhere in the site, with why each is harmless (the same reviewed list as the
 * viewers' bundle test, plus React's). The app must work with no internet: a host that is not listed fails the
 * test until someone has looked at how it is used.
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
	"react.dev": "React: links to its error decoder in production error messages",
};

/** Constructs that would load a remote resource whatever the host. */
const REMOTE_LOADS = [/@import\s+(url\()?["']?https?:/i, /url\(\s*["']?https?:/i, /\bimport\(\s*["'`]https?:/, /\bfetch\(\s*["'`]https?:/, /<(script|link|img|iframe)\b[^>]*\b(src|href)=["']https?:/i];

function filesIn(dir: string): string[] {
	return readdirSync(dir).flatMap((name) => {
		const path = join(dir, name);
		return statSync(path).isDirectory() ? filesIn(path) : [path];
	});
}

describe("static site", () => {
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
	}, 240_000);

	it("is index.html plus assets whose names the server will serve as immutable", () => {
		const names = files.map((file) => file.slice(OUT.length + 1));
		expect(names).toContain("index.html");
		const assets = names.filter((name) => name !== "index.html");
		expect(assets.length).toBeGreaterThan(10);
		expect(assets.filter((name) => !HASHED_ASSET.test(name))).toEqual([]);
		expect(names.filter((name) => /mock/i.test(name))).toEqual([]);
	});

	it("loads less than 300 kB of gzipped JavaScript before the first screen", () => {
		const html = readFileSync(join(OUT, "index.html"), "utf8");
		const initial = [...html.matchAll(/(?:src|href)="\/(assets\/[^"]+\.js)"/g)].map((match) => match[1] ?? "");
		expect(initial.length).toBeGreaterThan(0);
		const bytes = initial.reduce((sum, name) => sum + gzipSync(readFileSync(join(OUT, name))).length, 0);
		expect(bytes).toBeLessThan(300_000);
	});

	it("references nothing outside its own origin", () => {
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
		expect(readFileSync(join(OUT, "index.html"), "utf8")).not.toMatch(/https?:\/\//);
	});
});
