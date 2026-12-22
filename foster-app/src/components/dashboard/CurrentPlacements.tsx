import { useSyncExternalStore } from "react";
import { onlineManager, useQuery } from "@tanstack/react-query";
import { useProtectedAuth } from "../../hooks/useProtectedAuth";
import { fetchAssignedAnimals } from "../../lib/animalQueries";
import { fetchAssignedGroups } from "../../lib/groupQueries";
import { currentPlacements } from "../../lib/currentPlacements";
import { supabase } from "../../lib/supabase";
import AnimalCard from "../animals/AnimalCard";
import GroupCard from "../animals/GroupCard";
import LoadingSpinner from "../ui/LoadingSpinner";

async function loadPlacements(org: string, household: string) {
	const fields = ["id", "name", "organization_id", "current_foster_id", "priority"];
	const [animals, groups] = await Promise.all([
		fetchAssignedAnimals(household, org, {
			fields: [...fields, "status", "sex_spay_neuter_status", "group_id", "photos", "life_stage", "date_of_birth"],
		}),
		fetchAssignedGroups(household, org, {
			fields: [...fields, "description", "animal_ids", "group_photos"],
		}),
	]);
	const { singles } = currentPlacements(animals, groups, org, household);
	const names = new Map<string, string>();
	const ids = new Set(singles.flatMap(a => a.group_id ? [a.group_id] : []));
	if (ids.size) {
		const { data, error } = await supabase.from("animal_groups")
			.select("id,organization_id,current_foster_id,name").eq("organization_id", org).in("id", [...ids]);
		// An individually assigned animal can belong to an unassigned group.
		// If that group is now assigned here, our earlier reads disagree.
		if (error || !Array.isArray(data)) throw new Error("Group lookup failed.");
		for (const row of data) {
			if (row.organization_id !== org || !ids.has(row.id) || row.current_foster_id === household) {
				throw new Error("Group placement changed.");
			}
			names.set(row.id, row.name);
		}
	}
	return {
		singles: singles.map(a => ({ ...a, group_name: a.group_id ? names.get(a.group_id) : undefined })),
		groups, animals,
	};
}

const subscribe = (notify: () => void) => onlineManager.subscribe(notify);
const online = () => onlineManager.isOnline();

export default function CurrentPlacements({ fosterId }: { fosterId?: string }) {
	const { user, profile, isCoordinator } = useProtectedAuth();
	const org = profile.organization_id;
	const household = fosterId ?? user.id;
	const connected = useSyncExternalStore(subscribe, online);
	const query = useQuery({
		queryKey: ["assignedAnimals", user.id, org, household],
		queryFn: () => loadPlacements(org, household),
		enabled: household === user.id || isCoordinator,
		retry: false,
		gcTime: 0,
		refetchOnWindowFocus: "always",
		refetchOnReconnect: "always",
		refetchInterval: 30_000,
	});
	if (!connected || query.isPaused || query.isError) {
		return (
			<div className="mb-4 rounded-lg bg-amber-50 p-4 text-sm text-amber-950" role="alert">
				{!connected || query.isPaused ? "Reconnect to check current placements." :
					"Could not verify current placements. Please try again."}
				<button className="block min-h-11 font-semibold underline" type="button"
					disabled={!connected || query.isPaused || query.isFetching}
					onClick={() => void query.refetch()}>Retry placements</button>
			</div>
		);
	}
	if (!query.data) return <LoadingSpinner message="Loading assigned animals and groups..." />;
	const { singles, groups, animals } = query.data;
	if (!groups.length && !singles.length) {
		return fosterId ? <p className="rounded-lg bg-white p-6 text-gray-600 shadow-sm">
			No animals or groups currently assigned to this foster.
		</p> : isCoordinator ? null : (
			<p className="my-4 rounded-lg border-l-4 border-[#EAA977] bg-[#FCFAF6] px-3 py-2 text-sm font-medium text-[#183D47]">
				You have no current placements.
			</p>
		);
	}
	const animalData = new Map(animals.map(animal => [animal.id, animal]));
	return (
		<div className="mb-4">
			<h2 className="mb-3 text-lg font-semibold text-[#183D47]">Currently Fostering</h2>
			<div className="grid grid-cols-1 gap-1.5 min-[375px]:grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5">
				{groups.map(group => <GroupCard key={group.id} group={group}
					animalData={animalData} organizationId={org} />)}
				{singles.map(animal => <AnimalCard key={animal.id} animal={animal} organizationId={org} />)}
			</div>
		</div>
	);
}
