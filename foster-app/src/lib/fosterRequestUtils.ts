import { supabase } from "./supabase";
import { placementError } from "./placementError";
import type { FosterRequest } from "../types";

// Requests, chat messages and links are written together by the database.
// Never replay the old client-side send after a successful RPC.
async function submitRequest(
	animalId: string | null, groupId: string | null, fosterId: string,
	organizationId: string, message?: string
): Promise<FosterRequest> {
	const { data, error } = await supabase.rpc("submit_placement_request", {
		p_organization_id: organizationId,
		p_foster_id: fosterId,
		p_animal_id: animalId,
		p_group_id: groupId,
		p_message: message?.trim() || null,
	});
	if (error) throw placementError(error);
	return data as FosterRequest;
}

export function createAnimalFosterRequest(
	animalId: string, fosterId: string, organizationId: string, message?: string
) {
	return submitRequest(animalId, null, fosterId, organizationId, message);
}

export function createGroupFosterRequest(
	groupId: string, fosterId: string, organizationId: string, message?: string
) {
	return submitRequest(null, groupId, fosterId, organizationId, message);
}

export async function cancelFosterRequest(
	requestId: string, organizationId: string, message?: string
) {
	const { error } = await supabase.rpc("cancel_foster_request", {
		p_organization_id: organizationId,
		p_request_id: requestId,
		p_message: message?.trim() || null,
	});
	if (error) throw placementError(error);
}

async function reviewRequest(
	approve: boolean, requestId: string, organizationId: string,
	coordinatorId: string, message?: string
) {
	const { error } = await supabase.rpc("review_placement_request", {
		p_organization_id: organizationId,
		p_request_id: requestId,
		p_coordinator_id: coordinatorId,
		p_approve: approve,
		p_message: message?.trim() || null,
	});
	if (error) throw placementError(error);
}

export function approveFosterRequest(
	requestId: string, organizationId: string, coordinatorId: string, message?: string
) {
	return reviewRequest(true, requestId, organizationId, coordinatorId, message);
}

export function denyFosterRequest(
	requestId: string, organizationId: string, coordinatorId: string, message?: string
) {
	return reviewRequest(false, requestId, organizationId, coordinatorId, message);
}

/**
 * Check if an animal is in a group
 */
export async function checkAnimalInGroup(
	animalId: string,
	organizationId: string
): Promise<{ inGroup: boolean; groupId?: string; groupName?: string }> {
	const { data: animal, error } = await supabase
		.from("animals")
		.select("group_id")
		.eq("id", animalId)
		.eq("organization_id", organizationId)
		.single();

	if (error || !animal || !animal.group_id) {
		return { inGroup: false };
	}

	// Fetch group name
	const { data: group } = await supabase
		.from("animal_groups")
		.select("name")
		.eq("id", animal.group_id)
		.single();

	return {
		inGroup: true,
		groupId: animal.group_id,
		groupName: group?.name || "Unnamed Group",
	};
}
