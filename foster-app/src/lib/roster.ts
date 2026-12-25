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

// Match the entire selection in its original order. Never substitute a row
// at the same list position if a filter, transfer or archive removed one.
export function latestSelection(selected: RosterRow[], current: RosterRow[]) {
	if (!selected.length || selected.length > selectionLimit ||
		new Set(selected.map(row => row.id)).size !== selected.length) return null;
	const byId = new Map(current.map(row => [row.id, row]));
	if (byId.size !== current.length) return null;
	const latest: RosterRow[] = [];
	for (const row of selected) {
		const found = byId.get(row.id);
		if (!row.id || !row.updated_at || !found?.updated_at ||
			found.organization_id !== row.organization_id) return null;
		latest.push(found);
	}
	return latest;
}

export function reviewedRows(selected: RosterRow[], current: RosterRow[]) {
	const latest = latestSelection(selected, current);
	return !!latest && latest.every((row, index) => row.updated_at === selected[index].updated_at);
}

export function exactReceipt(selected: RosterRow[], result: unknown) {
	const ids = new Set(selected.map(row => row.id));
	return Array.isArray(result) && result.length === ids.size && ids.size === selected.length &&
		ids.size > 0 && result.every(id => ids.delete(id));
}

export function rosterName(row: RosterRow) {
	return row.name?.trim() || "Unnamed · " + row.id.slice(0, 6);
}
