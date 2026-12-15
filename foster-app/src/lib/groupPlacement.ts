import type { Animal, AnimalGroup, AnimalStatus, FosterVisibility } from "../types";
import { fetchAnimalsByIds } from "./animalQueries";
import { fetchGroupById } from "./groupQueries";
import { isNetworkError } from "./errorUtils";
import { supabase } from "./supabase";

export interface PlacementReview {
	group: Pick<AnimalGroup, "id" | "updated_at" | "current_foster_id" | "animal_ids">;
	animals: Pick<Animal, "id" | "updated_at">[];
}

interface GroupPlacement {
	groupId: string;
	organizationId: string;
	expectedFoster: string | null;
	fosterId: string | null;
	status: AnimalStatus;
	visibility: FosterVisibility;
	notifyFoster: boolean;
	message: string;
	includeTag: boolean;
	review?: PlacementReview;
}

export async function changeGroupPlacement(options: GroupPlacement) {
	const { groupId, organizationId, expectedFoster, review } = options;
	// The detail dialog pins the versions shown when opened. After a form save,
	// read the newly created membership but still check the original foster.
	const group = review?.group ?? await fetchGroupById(groupId, organizationId);
	if (group.id !== groupId || !group.updated_at ||
		(group.current_foster_id ?? null) !== expectedFoster) {
		throw new Error("Placement changed. Refresh the group before trying again.");
	}
	const animals = review?.animals ?? await fetchAnimalsByIds(
		group.animal_ids, organizationId, { fields: ["id", "updated_at"] }
	);
	const versions = Object.fromEntries(animals.map(a => [a.id, a.updated_at]));
	if (!group.animal_ids.length || group.animal_ids.some(id => !versions[id])) {
		throw new Error("Refresh and review group membership before changing placement.");
	}

	const { error } = await supabase.rpc("change_group_placement", {
		p_organization_id: organizationId,
		p_group_id: groupId,
		p_expected_foster: expectedFoster,
		p_group_version: group.updated_at,
		p_member_versions: versions,
		p_foster_id: options.fosterId,
		p_status: options.status,
		p_visibility: options.visibility,
		p_notify: options.notifyFoster,
		p_message: options.message.trim(),
		p_include_tag: options.includeTag,
	});
	if (!error) return;
	if (error.code === "P0001") throw new Error(error.message);
	if (isNetworkError(error) || !error.code) {
		throw new Error("Could not confirm placement. Refresh the group and check chat before retrying.");
	}
	if (error.code === "PGRST202") {
		throw new Error("This database does not have the group placement update yet.");
	}
	throw new Error("Placement was not saved. Check group membership and notification settings.");
}
