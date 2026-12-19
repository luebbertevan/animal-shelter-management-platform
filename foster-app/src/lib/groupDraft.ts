import type { Animal, AnimalGroup } from "../types";

export type PlacementChoice = {
	foster: string;
	status: string;
	visibility: string;
	message: string;
	notify: boolean;
	tag: boolean;
};

export type Release = PlacementChoice & { ids: string[] };

// Pin the rows shown to the coordinator, including removed members and
// selections from other pages. Never refresh the expected version on submit.
export function memberVersions(
	selected: string[],
	selections: Map<string, string>,
	group?: Pick<AnimalGroup, "animal_ids" | "updated_at"> & {
		reviewed: Pick<Animal, "id" | "updated_at">[];
	}
) {
	const original = new Map(group?.reviewed.map(row => [row.id, row.updated_at]));
	const ids = new Set([...(group?.animal_ids ?? []), ...selected]);
	const versions: Record<string, string> = {};
	for (const id of ids) {
		const version = group?.animal_ids.includes(id) ? original.get(id) : selections.get(id);
		if (!version) throw new Error("Refresh and review the animals before saving.");
		versions[id] = version;
	}
	return versions;
}

export function groupName(name: string, count: number, editing: boolean) {
	const value = name.trim();
	if (editing && !value) return null;
	return !value || (editing && /^Group of \d+$/.test(value)) ? `Group of ${count}` : value;
}
