#!/usr/bin/env node
import { allCitations } from "./content.js";
import { importSources } from "./sources.js";

function main(argv: readonly string[]): number {
	const command = argv[0];
	if (command !== "import-sources") {
		console.error("usage: eisler-knowledge import-sources\n  Adopts files dropped into sources/<collection>/, extracts their text, refreshes sources.json,\n  SOURCES.md and the digest worklists.");
		return 2;
	}
	const quoted = allCitations().flatMap((citation) => (citation.source.quote === undefined ? [] : [citation.source.quote]));
	const report = importSources({ quoted });
	console.log(`imported: ${report.imported.join(", ") || "none"}`);
	if (report.adopted.length > 0) console.log(`newly adopted: ${report.adopted.join(", ")}`);
	if (report.missing.length > 0) console.log(`still without a copy: ${report.missing.join(", ")}`);
	if (report.rawMissing.length > 0) console.log(`raw file not in this checkout (extracted text kept): ${report.rawMissing.join(", ")}`);
	for (const worklist of report.worklists) console.log(`digest worklist: sources/${worklist}`);
	return 0;
}

process.exitCode = main(process.argv.slice(2));
