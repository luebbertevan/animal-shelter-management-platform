import type { QueryClient } from "@tanstack/react-query";

const placementKeys = new Set([
	"appointments", "appointment-alerts", "appointment-participants",
	"assignedAnimals", "assignedGroups", "animals", "groups", "group-animals",
	"allAnimals", "request-group", "pending-request-animal", "pending-request-group",
	"pending-requests", "coordinator-pending-requests-animal", "coordinator-pending-requests-group",
	"fosters-needed-all-animals", "fosters-needed-groups", "org-pending-requests",
	"foster-requests", "all-animals-for-requests",
]);

export function refreshPlacement(client: QueryClient, userId: string, org: string, sent = false) {
	return client.invalidateQueries({
		predicate: ({ queryKey: key }) =>
			key.includes(userId) && key.includes(org) &&
			(placementKeys.has(String(key[0])) || (sent && (key[0] === "messages" || key[0] === "conversations"))),
	});
}
