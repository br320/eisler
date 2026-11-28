import type { ReactNode } from "react";
import { Notice } from "../shared/ui.js";
import type { Table } from "./csv.js";

export const ROW_LIMIT = 2000;

/** A table of strings with a sticky header; shows the first `ROW_LIMIT` rows and links to the file for the rest. */
export function DataTable({ table, downloadUrl }: { table: Table; downloadUrl: string }): ReactNode {
	const rows = table.rows.slice(0, ROW_LIMIT);
	return (
		<>
			{table.rows.length > ROW_LIMIT ? (
				<Notice>
					Showing the first {ROW_LIMIT.toLocaleString("en")} of {table.rows.length.toLocaleString("en")} rows.{" "}
					<a className="ev-link" href={downloadUrl} download>
						Download the full file
					</a>
				</Notice>
			) : null}
			<table className="ev-table ev-table--data">
				<thead>
					<tr>
						<th className="ev-table__index">#</th>
						{table.columns.map((column, index) => (
							<th key={index}>{column}</th>
						))}
					</tr>
				</thead>
				<tbody>
					{rows.map((row, rowIndex) => (
						<tr key={rowIndex}>
							<td className="ev-table__index">{rowIndex + 1}</td>
							{table.columns.map((_, columnIndex) => (
								<td key={columnIndex}>{row[columnIndex] ?? ""}</td>
							))}
						</tr>
					))}
				</tbody>
			</table>
		</>
	);
}
