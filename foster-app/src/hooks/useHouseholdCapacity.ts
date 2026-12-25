import { useQuery } from "@tanstack/react-query";
import { useProtectedAuth } from "./useProtectedAuth";
import { supabase } from "../lib/supabase";
import { indexCapacity } from "../lib/householdCapacity";

export function useHouseholdCapacity(ids: string[]) {
	const { user, profile, isCoordinator } = useProtectedAuth();
	const org = profile.organization_id;
	const homes = [...new Set(ids)].sort();
	const query = useQuery({
		queryKey: ["household-capacity", user.id, org, homes],
		enabled: homes.length > 0 && (isCoordinator || (homes.length === 1 && homes[0] === user.id)),
		gcTime: 0,
		// Also refresh the age label when the snapshot itself is unchanged.
		structuralSharing: false,
		networkMode: "always",
		retry: false,
		refetchInterval: 30_000,
		refetchOnReconnect: "always",
		queryFn: async () => {
			const { data, error } = await supabase.from("household_capacity")
				.select("organization_id,foster_id,availability,spaces,care,pause_through,confirmed_at,revision,attempt")
				.eq("organization_id", org).in("foster_id", homes);
			if (error || !Array.isArray(data)) throw new Error("Availability unavailable.");
			return indexCapacity(data, org, homes);
		},
	});
	return {
		rows: query.isSuccess && !query.isPaused ? query.data : undefined,
		failed: query.isError || query.isPaused,
		reload: query.refetch,
	};
}
