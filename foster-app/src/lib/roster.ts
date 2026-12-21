import type { Animal } from "../types";

export type RosterRow = Animal & { organization_id: string; group_name?: string };
export const selectionLimit = 40;

export function verifiedRows(rows: Animal[], org: string): RosterRow[] {
	const seen = new Set<string>();
	return rows.map(row => {
		if (!row.id || seen.has(row.id) || !("organization_id" in row) || row.organization_id !== org) {
			throw new Error("Could not verify the animal list.");
		}
		seen.add(row.id);
		return { ...row, organization_id: org };
	});
}

// Do not replace a reviewed timestamp with a newer version after a background read.
export function reviewedRows(selected: RosterRow[], current: RosterRow[]) {
	const byId = new Map(current.map(row => [row.id, row]));
	return selected.length > 0 && selected.length <= selectionLimit &&
		new Set(selected.map(row => row.id)).size === selected.length &&
		selected.every(row => {
			const found = byId.get(row.id);
			return !!found && found.organization_id === row.organization_id &&
				!!row.updated_at && row.updated_at === found.updated_at;
		});
}

export function exactReceipt(selected: RosterRow[], result: unknown) {
	const ids = new Set(selected.map(row => row.id));
	return Array.isArray(result) && result.length === ids.size && ids.size === selected.length &&
		ids.size > 0 && result.every(id => ids.delete(id));
}

export function rosterName(row: RosterRow) {
	return row.name?.trim() || "Unnamed · " + row.id.slice(0, 6);
}
