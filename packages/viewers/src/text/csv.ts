/** RFC 4180 CSV: quoted fields, doubled quotes, CR LF or LF line ends. Returns every row as strings. */
export function parseCsv(source: string): string[][] {
	const rows: string[][] = [];
	let row: string[] = [];
	let field = "";
	let quoted = false;
	const endField = (): void => {
		row.push(field);
		field = "";
	};
	const endRow = (): void => {
		endField();
		rows.push(row);
		row = [];
	};
	for (let index = 0; index < source.length; index += 1) {
		const char = source[index];
		if (quoted) {
			if (char !== '"') field += char;
			else if (source[index + 1] === '"') {
				field += '"';
				index += 1;
			} else quoted = false;
		} else if (char === '"' && field === "") quoted = true;
		else if (char === ",") endField();
		else if (char === "\n") endRow();
		else if (char !== "\r") field += char;
	}
	if (field !== "" || row.length > 0) endRow();
	return rows;
}

export interface Table {
	columns: string[];
	rows: string[][];
}

export function csvTable(source: string): Table {
	const [header, ...rows] = parseCsv(source);
	return { columns: header ?? [], rows };
}

function cell(value: unknown): string {
	if (value === undefined) return "";
	return typeof value === "string" ? value : JSON.stringify(value);
}

/** JSON Lines → a table whose columns are the union of the objects' keys, in first-seen order. */
export function jsonlTable(source: string): Table & { invalidLines: number[] } {
	const columns: string[] = [];
	const records: Record<string, unknown>[] = [];
	const invalidLines: number[] = [];
	source.split("\n").forEach((line, index) => {
		if (line.trim() === "") return;
		try {
			const parsed: unknown = JSON.parse(line);
			const record = parsed !== null && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : { value: parsed };
			for (const key of Object.keys(record)) if (!columns.includes(key)) columns.push(key);
			records.push(record);
		} catch {
			invalidLines.push(index + 1);
		}
	});
	return { columns, rows: records.map((record) => columns.map((column) => cell(record[column]))), invalidLines };
}
