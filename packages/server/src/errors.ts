import type { ApiError } from "@eisler/contracts";

/** Stable error codes of the HTTP API. `unauthorized` exists only in token mode. */
export type ApiErrorCode = "not_found" | "bad_request" | "conflict" | "unavailable" | "unauthorized" | "range_not_satisfiable" | "internal";

const STATUS: Record<ApiErrorCode, number> = {
	not_found: 404,
	bad_request: 400,
	conflict: 409,
	unavailable: 503,
	unauthorized: 401,
	range_not_satisfiable: 416,
	internal: 500,
};

/** An error that becomes a JSON {@link ApiError} response with the status of its code. */
export class HttpError extends Error {
	readonly code: ApiErrorCode;
	readonly status: number;
	readonly headers: Readonly<Record<string, string>>;

	constructor(code: ApiErrorCode, message: string, headers: Record<string, string> = {}) {
		super(message);
		this.name = "HttpError";
		this.code = code;
		this.status = STATUS[code];
		this.headers = headers;
	}
}

export const notFound = (message: string): HttpError => new HttpError("not_found", message);
export const badRequest = (message: string): HttpError => new HttpError("bad_request", message);
export const conflict = (message: string): HttpError => new HttpError("conflict", message);
/** 503 with `Retry-After` (seconds). */
export const unavailable = (message: string, retryAfterSeconds = 30): HttpError =>
	new HttpError("unavailable", message, { "Retry-After": String(retryAfterSeconds) });

export function errorBody(code: string, message: string): ApiError {
	return { error: { code, message } };
}

/** First line of an error's message: enough to act on, never a stack trace. */
export function publicMessage(error: unknown): string {
	const text = error instanceof Error ? error.message : String(error);
	return text.split("\n", 1)[0] ?? "unknown error";
}
