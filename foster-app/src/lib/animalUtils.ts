import type { Animal, AnimalGroup } from "../types";
import { memberVersions } from "./groupDraft";

export type ReviewedGroup = Pick<AnimalGroup, "id" | "animal_ids" | "updated_at"> & {
	reviewed: Pick<Animal, "id" | "updated_at">[];
};

export function groupReview(group: ReviewedGroup) {
	const versions = memberVersions([], new Map(), group);
	if (!group.updated_at || group.animal_ids.length !== group.reviewed.length ||
		Object.keys(versions).length !== group.animal_ids.length) {
		throw new Error("Refresh and review the complete group before continuing.");
	}
	return { p_group: group.id, p_group_version: group.updated_at, p_versions: versions };
}

export function animalReview(
	animal: Pick<Animal, "id" | "updated_at" | "group_id">,
	group?: ReviewedGroup | null
) {
	const review = group ? groupReview(group) : { p_group: null, p_group_version: null, p_versions: {} as Record<string, string> };
	if (!animal.updated_at || (animal.group_id ?? null) !== review.p_group ||
		(group && review.p_versions[animal.id] !== animal.updated_at)) {
		throw new Error("Animal or membership changed. Refresh before continuing.");
	}
	return { p_id: animal.id, p_version: animal.updated_at, ...review };
}
