import { supabase } from "./supabase";
import { placementError } from "./placementError";
import type { Animal, AnimalGroup } from "../types";

export function reviewRequestTarget(target: Animal | AnimalGroup, origin: string) {
	const group = "animal_ids" in target;
	return {
		origin,
		attempt: crypto.randomUUID(),
		name: target.name?.trim() || (group ? "Unnamed Group" : "Unnamed Animal"),
		groupId: group ? target.id : null,
		animalId: group ? null : target.id,
		version: target.updated_at,
		members: group ? [...target.animal_ids] : [target.id],
	};
}

export type RequestReview = ReturnType<typeof reviewRequestTarget>;

// Retry with the original submission ID and snapshot. The RPC either commits
// the request with its linked chat message or leaves both untouched.
export async function submitReviewedRequest(
	review: RequestReview, fosterId: string, organizationId: string, message: string
) {
	if (!review.version || !review.members.length) {
		throw new Error("Refresh and review the current placement before submitting.");
	}
	const { data, error } = await supabase.rpc("submit_reviewed_request", {
		p_organization_id: organizationId,
		p_foster_id: fosterId,
		p_animal_id: review.animalId,
		p_group_id: review.groupId,
		p_version: review.version,
		p_members: review.members,
		p_attempt: review.attempt,
		p_message: message.trim() || null,
	});
	if (error?.code === "PGRST202") throw new Error("This database needs the reviewed request update.");
	if (error?.code === "P0001") throw placementError(error);
	if (error || data !== review.attempt) {
		throw new Error("Could not confirm the request. Retry this draft unchanged or check your requests and chat.");
	}
}

export async function cancelFosterRequest(
	requestId: string, fosterId: string, organizationId: string, message?: string
) {
	const { error } = await supabase.rpc("cancel_foster_request", {
		p_organization_id: organizationId,
		p_request_id: requestId,
		p_message: message?.trim() || null,
	});
	if (!error) return;
	// A lost response can follow a committed cancellation. Never replay the
	// notice or infer success from a missing row (approval also removes it).
	const { data, error: readError } = await supabase.from("foster_requests")
		.select("id, status").eq("id", requestId).eq("organization_id", organizationId)
		.eq("foster_profile_id", fosterId).maybeSingle();
	if (!readError && data?.id === requestId && data.status === "cancelled") return;
	throw placementError(error);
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
