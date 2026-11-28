/** A small valid PDF: one page per entry, each a list of text lines (Helvetica, readable by `pdftotext`). */
export function makePdf(pages: readonly (readonly string[])[]): Buffer {
	const escape = (text: string): string => text.replace(/[()\\]/g, "\\$&");
	const objects: string[] = [];
	const kids = pages.map((_, index) => `${4 + index * 2} 0 R`).join(" ");
	objects.push("<< /Type /Catalog /Pages 2 0 R >>");
	objects.push(`<< /Type /Pages /Kids [${kids}] /Count ${pages.length} >>`);
	objects.push("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>");
	for (const [index, lines] of pages.entries()) {
		const text = lines.map((line, row) => `${row === 0 ? "72 740 Td" : "0 -18 Td"} (${escape(line)}) Tj`).join(" ");
		const stream = `BT /F1 11 Tf ${text} ET`;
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
