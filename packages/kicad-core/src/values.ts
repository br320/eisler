import { createHash, randomUUID } from "node:crypto";

/** KiCad style: up to 6 decimals, no trailing zeros, no "-0", no exponent. */
export function formatNumber(value: number): string {
	if (!Number.isFinite(value)) throw new RangeError(`formatNumber: ${value} cannot be written to a KiCad file`);
	if (Math.abs(value) >= 1e21) throw new RangeError(`formatNumber: ${value} is too large to write without an exponent`);
	let text = value.toFixed(6);
	if (text.includes(".")) text = text.replace(/\.?0+$/, "");
	return text === "-0" ? "0" : text;
}

/** Random v4 uuid, lower case. */
export function newUuid(): string {
	return randomUUID().toLowerCase();
}

/**
 * Stable uuid derived from a namespace and keys (SHA-1, RFC 4122 version 5 layout). The same arguments give the
 * same uuid on every run and platform, so a repeated tool call recreates the same object instead of a duplicate.
 */
export function deterministicUuid(namespace: string, ...keys: string[]): string {
	const hash = createHash("sha1");
	// Length-prefixing keeps ("ab","c") and ("a","bc") distinct.
	for (const part of ["eisler", namespace, ...keys]) {
		const bytes = Buffer.from(part, "utf8");
		hash.update(`${bytes.length}:`);
		hash.update(bytes);
	}
	const bytes = hash.digest().subarray(0, 16);
	bytes[6] = ((bytes[6] ?? 0) & 0x0f) | 0x50;
	bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80;
	const hex = bytes.toString("hex");
	return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

export function mmToMil(mm: number): number {
	return mm / 0.0254;
}

export function milToMm(mil: number): number {
	return mil * 0.0254;
}
