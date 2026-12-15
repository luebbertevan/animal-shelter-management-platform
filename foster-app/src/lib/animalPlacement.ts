import type { Animal, AnimalStatus, FosterVisibility } from "../types";
import { placementError } from "./placementError";
import { supabase } from "./supabase";

interface AnimalPlacement {
	review: Pick<Animal, "id" | "updated_at" | "current_foster_id" | "group_id">;
	organizationId: string;
	fosterId: string | null;
	status: AnimalStatus;
	visibility: FosterVisibility;
	notifyFoster: boolean;
	includeTag: boolean;
	message: string;
}

export async function changeAnimalPlacement(options: AnimalPlacement) {
	// Keep the version the coordinator saw even if a background refresh
	// completes between opening the dialog and confirming.
	const { review } = options;
	if (review.group_id) throw new Error("Manage this placement from the group page.");
	if (!review.updated_at) throw new Error("Refresh this animal before changing placement.");
	const { error } = await supabase.rpc("change_animal_placement", {
		p_organization_id: options.organizationId,
		p_animal_id: review.id,
		p_animal_version: review.updated_at,
		p_expected_foster: review.current_foster_id ?? null,
		p_foster_id: options.fosterId,
		p_status: options.status,
		p_visibility: options.visibility,
		p_notify: options.notifyFoster,
		p_include_tag: options.includeTag,
		p_message: options.message.trim(),
	});
	if (error) throw placementError(error);
}
