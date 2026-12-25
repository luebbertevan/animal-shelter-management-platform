import type { FostersNeededFilters } from "../components/fosters/FostersNeededFilters";
import type {
	Animal,
	AnimalGroup,
	FosterVisibility,
	LifeStage,
	PhotoMetadata,
} from "../types";
import { getGroupFosterVisibility } from "./groupUtils";

export type FostersNeededCombinedItem =
	| { type: "animal"; data: Animal; priority: boolean; created_at: string }
	| {
			type: "group";
			data: AnimalGroup;
			priority: boolean;
			created_at: string;
			foster_visibility: FosterVisibility;
	  };

// Cross-check both sides of membership. A partial result, a move between
// reads, or an outdated group snapshot must not advertise the wrong animals.
export function verifiedAvailability(animals: Animal[], groups: AnimalGroup[], org: string) {
	for (const rows of [animals, groups]) {
		const seen = new Set<string>();
		for (const row of rows) {
			if (!row.id || seen.has(row.id) || !("organization_id" in row) || row.organization_id !== org) {
				throw new Error("Could not verify availability for your organization. Please refresh.");
			}
			seen.add(row.id);
		}
	}
	const members = new Map(animals.map(a => [a.id, a]));
	const counts = new Map<string, number>();
	for (const animal of animals) {
		if (animal.group_id) counts.set(animal.group_id, (counts.get(animal.group_id) ?? 0) + 1);
	}
	const claimed = new Set<string>();
	const complete = groups.filter(group => {
		const ids = group.animal_ids ?? [];
		for (const id of ids) claimed.add(id);
		const count = counts.get(group.id) ?? 0;
		counts.delete(group.id);
		return count === ids.length && new Set(ids).size === count && ids.every(id => {
			const member = members.get(id);
			return member?.group_id === group.id &&
				(member.current_foster_id ?? null) === (group.current_foster_id ?? null);
		});
	});
	return {
		animals: animals.filter(a => a.group_id || !claimed.has(a.id)),
		groups: complete,
		incomplete: complete.length !== groups.length || counts.size > 0,
	};
}

function listed(animal: Animal) {
	return ["in_shelter", "medical_hold", "transferring", "in_foster"].includes(animal.status) &&
		["available_now", "available_future", "foster_pending"].includes(animal.foster_visibility);
}

export function filterAnimalsForFostersNeededList(
	allAnimals: Animal[]
): Animal[] {
	return allAnimals.filter(
		(animal) =>
			listed(animal) && !animal.group_id
	);
}

export function buildAnimalMapByGroupMembership(
	allAnimals: Animal[]
): Map<string, Animal> {
	const map = new Map<string, Animal>();
	allAnimals.forEach((animal) => {
		if (animal.id && animal.group_id) {
			map.set(animal.id, animal);
		}
	});
	return map;
}

export function buildGroupsWithFosterVisibility(
	groupsData: AnimalGroup[],
	animalMapById: Map<string, Animal>
): Array<{ group: AnimalGroup; foster_visibility: FosterVisibility }> {
	return groupsData
		.map((group) => {
			if (!group.animal_ids || group.animal_ids.length === 0) {
				return { group, foster_visibility: null };
			}

			const groupAnimals: Animal[] =
				group.animal_ids
					?.map((id) => animalMapById.get(id))
					.filter((animal): animal is Animal => !!animal) || [];

			if (groupAnimals.length !== group.animal_ids.length || !groupAnimals.every(listed)) {
				return { group, foster_visibility: null };
			}

			const { sharedValue: fosterVisibility } =
				getGroupFosterVisibility(groupAnimals);

			return {
				group,
				foster_visibility: fosterVisibility,
			};
		})
		.filter(
			(
				entry
			): entry is {
				group: AnimalGroup;
				foster_visibility: FosterVisibility;
			} => {
				const v = entry.foster_visibility;
				return !!v && v !== "not_visible";
			}
		);
}

export function buildFostersNeededAnimalDataMap(
	allAnimals: Animal[]
): Map<string, { photos?: PhotoMetadata[]; life_stage?: LifeStage }> {
	const map = new Map<
		string,
		{ photos?: PhotoMetadata[]; life_stage?: LifeStage }
	>();
	allAnimals.forEach((animal) => {
		if (animal.id && animal.group_id) {
			map.set(animal.id, {
				photos: animal.photos,
				life_stage: animal.life_stage,
			});
		}
	});
	return map;
}

export function combineAndSortFostersNeededItems(
	animalsData: Animal[],
	groupsWithVisibility: Array<{
		group: AnimalGroup;
		foster_visibility: FosterVisibility;
	}>,
	animalMapById: Map<string, Animal>,
	filters: FostersNeededFilters,
	searchTerm: string
): FostersNeededCombinedItem[] {
	const items: FostersNeededCombinedItem[] = [];

	const shouldHideGroups = !!filters.sex;

	let typeFilter = filters.type;
	if (shouldHideGroups) {
		typeFilter = "singles";
	}

	if (typeFilter === undefined || typeFilter === "singles") {
		animalsData.forEach((animal) => {
			if (filters.priority === true && !animal.priority) return;
			if (filters.sex && animal.sex_spay_neuter_status !== filters.sex)
				return;
			if (
				filters.life_stage &&
				animal.life_stage !== filters.life_stage
			)
				return;
			if (filters.status && animal.status !== filters.status) return;
			if (
				filters.availability &&
				animal.foster_visibility !== filters.availability
			)
				return;

			if (searchTerm) {
				const searchLower = searchTerm.toLowerCase();
				const animalName = animal.name?.toLowerCase() || "";
				if (!animalName.includes(searchLower)) return;
			}

			items.push({
				type: "animal",
				data: animal,
				priority: animal.priority || false,
				created_at: animal.created_at,
			});
		});
	}

	if (
		!shouldHideGroups &&
		(typeFilter === undefined || typeFilter === "groups")
	) {
		groupsWithVisibility.forEach(({ group, foster_visibility }) => {
			if (filters.priority === true && !group.priority) return;

			if (filters.life_stage) {
				const groupAnimals: Animal[] =
					group.animal_ids
						?.map((id) => animalMapById.get(id))
						.filter((animal): animal is Animal => !!animal) || [];

				const hasMatchingLifeStage = groupAnimals.some(
					(animal) => animal.life_stage === filters.life_stage
				);

				if (!hasMatchingLifeStage) return;
			}

			if (searchTerm) {
				const searchLower = searchTerm.toLowerCase();
				const groupName = group.name?.toLowerCase() || "";
				if (!groupName.includes(searchLower)) return;
			}

			if (
				filters.availability &&
				foster_visibility !== filters.availability
			)
				return;

			items.push({
				type: "group",
				data: group,
				priority: group.priority || false,
				created_at: group.created_at,
				foster_visibility,
			});
		});
	}

	items.sort((a, b) => {
		if (a.priority !== b.priority) {
			return a.priority ? -1 : 1;
		}
		const aTime = new Date(a.created_at).getTime();
		const bTime = new Date(b.created_at).getTime();
		if (filters.sortByCreatedAt === "newest") {
			return bTime - aTime;
		}
		return aTime - bTime;
	});

	return items;
}
