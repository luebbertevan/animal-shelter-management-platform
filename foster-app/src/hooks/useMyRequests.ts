import { useQuery } from "@tanstack/react-query";
import { fetchMyPendingRequests } from "../lib/fosterRequestQueries";
import { useProtectedAuth } from "./useProtectedAuth";
import type { FosterRequest } from "../types";

// Share one scoped read with the dashboard. An incomplete lookup must never
// make a previous request look absent or offer the wrong cancellation target.
function indexRequests(rows: FosterRequest[]) {
	const index = new Map<string, FosterRequest>();
	for (const row of rows) {
		if (row.animal_id) index.set("animal:" + row.animal_id, row);
		if (row.group_id) index.set("group:" + row.group_id, row);
	}
	return index;
}

export function useMyRequests() {
	const { user, profile, isFoster } = useProtectedAuth();
	return useQuery({
		queryKey: ["pending-requests", user.id, profile.organization_id],
		queryFn: () => fetchMyPendingRequests(user.id, profile.organization_id),
		enabled: isFoster,
		select: indexRequests,
		retry: false,
		refetchInterval: 30_000,
		refetchOnReconnect: "always",
		refetchOnWindowFocus: "always",
	});
}
