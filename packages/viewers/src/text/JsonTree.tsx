import { useState, type ReactNode } from "react";

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };

const OPEN_DEPTH = 2;
/** Children rendered per container before a "show more" row; keeps a 50 000-element array from freezing the tab. */
const PAGE = 200;

function isContainer(value: Json): value is Json[] | { [key: string]: Json } {
	return value !== null && typeof value === "object";
}

function summary(value: Json[] | { [key: string]: Json }): string {
	if (Array.isArray(value)) return value.length === 1 ? "[ 1 item ]" : `[ ${value.length} items ]`;
	const count = Object.keys(value).length;
	return count === 1 ? "{ 1 key }" : `{ ${count} keys }`;
}

function Primitive({ value }: { value: Exclude<Json, Json[] | { [key: string]: Json }> }): ReactNode {
	if (typeof value === "string") return <span className="ev-json__string">{JSON.stringify(value)}</span>;
	return <span className="ev-json__literal">{String(value)}</span>;
}

function Node({ name, value, depth }: { name: string | null; value: Json; depth: number }): ReactNode {
	const [open, setOpen] = useState(depth < OPEN_DEPTH);
	const [shown, setShown] = useState(PAGE);
	const label = name === null ? null : <span className="ev-json__key">{name}: </span>;

	if (!isContainer(value)) {
		return (
			<div className="ev-json__leaf">
				{label}
				<Primitive value={value} />
			</div>
		);
	}
	const entries: [string, Json][] = Array.isArray(value) ? value.map((item, index) => [String(index), item]) : Object.entries(value);
	return (
		<details className="ev-json__node" open={open} onToggle={(event) => setOpen(event.currentTarget.open)}>
			<summary>
				{label}
				<span className="ev-json__summary">{summary(value)}</span>
			</summary>
			{open ? (
				<div className="ev-json__children">
					{entries.slice(0, shown).map(([key, child]) => (
						<Node key={key} name={key} value={child} depth={depth + 1} />
					))}
					{entries.length > shown ? (
						<button type="button" className="ev-link ev-json__more" onClick={() => setShown(shown + PAGE)}>
							Show {Math.min(PAGE, entries.length - shown)} more of {entries.length - shown} remaining
						</button>
					) : null}
				</div>
			) : null}
		</details>
	);
}

/** Collapsible view of a parsed JSON value. Closed branches are not rendered until opened. */
export function JsonTree({ value }: { value: unknown }): ReactNode {
	return (
		<div className="ev-json">
			<Node name={null} value={value as Json} depth={0} />
		</div>
	);
}
