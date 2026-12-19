type Placement = {
	id: string;
	organization_id?: string;
	current_foster_id?: string | null;
};

// Animal and group reads can straddle a transfer. Never replace a complete
// group with a partial card or show an assignment from another household.
export function currentPlacements<
	A extends Placement & { group_id?: string | null },
	G extends Placement & { animal_ids: string[] },
>(animals: A[], groups: G[], org: string, household: string) {
	const invalid = new Error("Could not verify current placements.");
	if (!org || !household) throw invalid;
	for (const rows of [animals, groups]) {
		const seen = new Set<string>();
		for (const row of rows) {
			if (!row?.id || row.organization_id !== org || row.current_foster_id !== household ||
				seen.has(row.id)) throw invalid;
			seen.add(row.id);
		}
	}

	const membership = new Map<string, Set<string>>();
	for (const group of groups) {
		if (!Array.isArray(group.animal_ids) || !group.animal_ids.length) throw invalid;
		const ids = new Set(group.animal_ids);
		if (ids.size !== group.animal_ids.length) throw invalid;
		membership.set(group.id, ids);
	}
	const singles = animals.filter(animal => {
		const members = animal.group_id && membership.get(animal.group_id);
		// A separately placed member of an unassigned group keeps its own card.
		if (!members) return true;
		if (!members.delete(animal.id)) throw invalid;
		return false;
	});
	for (const members of membership.values()) {
		if (members.size) throw invalid;
	}
	return { singles, groups };
}
