import { mkdir, rename, rm } from "node:fs/promises";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { PartClass, PartRecord, UsageEntry } from "@eisler/contracts";

const SCHEMA = `
CREATE TABLE parts (
	ipn TEXT PRIMARY KEY, class TEXT NOT NULL, generic INTEGER NOT NULL, description TEXT NOT NULL, value TEXT NOT NULL,
	symbol TEXT NOT NULL, footprint TEXT NOT NULL, model3d TEXT, lifecycle TEXT NOT NULL, package TEXT, search TEXT NOT NULL, json TEXT NOT NULL
);
CREATE TABLE sources (ipn TEXT NOT NULL, manufacturer TEXT NOT NULL, mpn TEXT NOT NULL, preferred INTEGER NOT NULL, datasheet TEXT, offers INTEGER NOT NULL);
CREATE TABLE parameters (ipn TEXT NOT NULL, name TEXT NOT NULL, number REAL, text TEXT);
CREATE TABLE usage (ipn TEXT NOT NULL, project TEXT NOT NULL, event TEXT NOT NULL, quantity REAL NOT NULL, at TEXT NOT NULL, release TEXT);
CREATE INDEX parts_class ON parts (class);
CREATE INDEX sources_mpn ON sources (mpn);
CREATE INDEX parameters_name ON parameters (ipn, name);
CREATE INDEX usage_ipn ON usage (ipn);
`;

/** Lower-case text a free-text query is matched against. */
export function searchText(record: PartRecord): string {
	const sources = record.sources.flatMap((source) => [source.manufacturer, source.mpn]);
	return [record.ipn, record.class, record.description, record.value, record.symbol, record.footprint, ...sources].join(" ").toLowerCase();
}

/**
 * Writes the generated index from the text records. It is built beside the target and renamed into place, so a
 * reader never sees a half-built file; deleting it loses nothing.
 */
export async function buildDatabase(file: string, records: readonly PartRecord[], usage: readonly UsageEntry[]): Promise<void> {
	await mkdir(dirname(file), { recursive: true });
	const building = `${file}.${process.pid}.building`;
	await rm(building, { force: true });
	const db = new DatabaseSync(building);
	try {
		db.exec(SCHEMA);
		db.exec("BEGIN");
		const part = db.prepare("INSERT INTO parts VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)");
		const source = db.prepare("INSERT INTO sources VALUES (?, ?, ?, ?, ?, ?)");
		const parameter = db.prepare("INSERT INTO parameters VALUES (?, ?, ?, ?)");
		const used = db.prepare("INSERT INTO usage VALUES (?, ?, ?, ?, ?, ?)");
		for (const record of records) {
			const pkg = record.parameters.package;
			part.run(record.ipn, record.class, record.generic ? 1 : 0, record.description, record.value, record.symbol, record.footprint, record.model3d ?? null, record.lifecycle, typeof pkg === "string" ? pkg : null, searchText(record), JSON.stringify(record));
			for (const s of record.sources) source.run(record.ipn, s.manufacturer, s.mpn, s.preferred ? 1 : 0, s.datasheet?.document ?? null, s.offers?.length ?? 0);
			for (const [name, value] of Object.entries(record.parameters)) {
				if (typeof value === "number") parameter.run(record.ipn, name, value, null);
				else if (typeof value === "string") parameter.run(record.ipn, name, null, value);
			}
		}
		for (const entry of usage) used.run(entry.ipn, entry.project, entry.event, entry.quantity, entry.at, entry.release ?? null);
		db.exec("COMMIT");
	} finally {
		db.close();
	}
	await rename(building, file);
}

export interface IndexQuery {
	class?: PartClass;
	package?: string;
	/** Lower-case words; a record is returned when it contains at least one. */
	words?: readonly string[];
}

/** Records passing the cheap filters; parametric fit and ranking happen on the parsed records. */
export function queryDatabase(db: DatabaseSync, query: IndexQuery): PartRecord[] {
	const where: string[] = [];
	const args: string[] = [];
	if (query.class) {
		where.push("class = ?");
		args.push(query.class);
	}
	if (query.package) {
		where.push("package = ?");
		args.push(query.package);
	}
	if (query.words?.length) {
		where.push(`(${query.words.map(() => "instr(search, ?) > 0").join(" OR ")})`);
		args.push(...query.words);
	}
	const sql = `SELECT json FROM parts${where.length ? ` WHERE ${where.join(" AND ")}` : ""} ORDER BY ipn`;
	return db.prepare(sql).all(...args).map((row) => JSON.parse(String(row.json)) as PartRecord);
}

export function openDatabase(file: string): DatabaseSync {
	return new DatabaseSync(file, { readOnly: true });
}

export type UsageRow = Pick<UsageEntry, "ipn" | "project" | "event" | "at" | "release">;

/** Usage history from the index, grouped by part number, oldest first. */
export function usageFromDatabase(db: DatabaseSync): Map<string, UsageRow[]> {
	const byIpn = new Map<string, UsageRow[]>();
	for (const row of db.prepare("SELECT ipn, project, event, at, release FROM usage ORDER BY rowid").all()) {
		const entry: UsageRow = {
			ipn: String(row.ipn),
			project: String(row.project),
			event: String(row.event) as UsageEntry["event"],
			at: String(row.at),
			...(row.release === null ? {} : { release: String(row.release) }),
		};
		byIpn.set(entry.ipn, [...(byIpn.get(entry.ipn) ?? []), entry]);
	}
	return byIpn;
}
