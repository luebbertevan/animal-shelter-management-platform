import { supabase } from "./supabase";
import { placementError } from "./placementError";
import type { Animal, AnimalGroup, FosterRequest } from "../types";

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
	if (!navigator.onLine) throw new Error("Reconnect to check this request before cancelling.");
	const { error } = await supabase.rpc("cancel_foster_request", {
		p_organization_id: organizationId,
		p_request_id: requestId,
		p_message: message?.trim() || null,
	});
	if (!error) return;
	// A lost response can follow a committed cancellation. Never replay the
	// notice or infer success from a missing row (approval also removes it).
	const { data, error: readError } = await supabase.from("foster_requests")
		.select("id, status, organization_id, foster_profile_id").eq("id", requestId).eq("organization_id", organizationId)
		.eq("foster_profile_id", fosterId).maybeSingle();
	if (!readError && data?.id === requestId && data.status === "cancelled" &&
		data.organization_id === organizationId && data.foster_profile_id === fosterId) return;
	throw placementError(error);
}

// Only the exact decision can confirm a lost response. A missing pending
// row could also mean cancellation or a competing coordinator's decision.
export async function reviewRequest(
	approve: boolean, request: FosterRequest, organizationId: string,
	coordinatorId: string, message: string
) {
	const note = message.trim() || null;
	const { data, error } = await supabase.rpc("review_placement_request", {
		p_organization_id: organizationId,
		p_request_id: request.id,
		p_coordinator_id: coordinatorId,
		p_approve: approve,
		p_message: note,
	});
	type Receipt = Pick<FosterRequest, "id" | "organization_id" | "foster_profile_id" | "animal_id" |
		"group_id" | "status" | "resolved_by" | "coordinator_message"> & { automatic_resolution?: boolean };
	const matches = (row?: Receipt | null) =>
		row?.id === request.id && !row.automatic_resolution && row.organization_id === organizationId &&
		row.foster_profile_id === request.foster_profile_id &&
		(row.animal_id ?? null) === (request.animal_id ?? null) &&
		(row.group_id ?? null) === (request.group_id ?? null) &&
		row.resolved_by === coordinatorId && row.status === (approve ? "approved" : "denied") &&
		row.coordinator_message === note;
	if (!error && matches(data?.request)) return;
	if (error?.code === "PGRST202") throw placementError(error);
	const { data: saved, error: readError } = await supabase.from("foster_requests")
		.select("id, organization_id, animal_id, group_id, foster_profile_id, status, resolved_by, coordinator_message, automatic_resolution")
		.eq("id", request.id).eq("organization_id", organizationId)
		.eq("foster_profile_id", request.foster_profile_id).maybeSingle();
	if (!readError && matches(saved)) return;
	if (!readError && saved?.status === "cancelled") {
		throw new Error("The foster cancelled this request. No decision was sent.");
	}
	if (!readError && saved && saved.status !== "pending") {
		throw new Error("A different decision was saved. Check the placement and chat.");
	}
	if (error) throw placementError(error);
	throw new Error("Could not verify this decision. Check the placement and chat.");
}
