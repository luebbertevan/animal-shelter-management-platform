import { useMemo, useState, useSyncExternalStore } from "react";
import { onlineManager, useQuery } from "@tanstack/react-query";
import { useProtectedAuth } from "./useProtectedAuth";
import { useMyRequests } from "./useMyRequests";
import { fetchAnimals } from "../lib/animalQueries";
import { fetchGroups } from "../lib/groupQueries";
import { cancelFosterRequest } from "../lib/fosterRequestUtils";
import {
	buildAnimalMapByGroupMembership,
	buildFostersNeededAnimalDataMap,
	buildGroupsWithFosterVisibility,
	combineAndSortFostersNeededItems,
	filterAnimalsForFostersNeededList,
	verifiedAvailability,
} from "../lib/fostersNeededList";
import type { FostersNeededFilters } from "../components/fosters/FostersNeededFilters";

async function fetchAvailability(org: string) {
	const options = { orderBy: "created_at", orderDirection: "asc", checkOffline: true } as const;
	const fields = ["id", "organization_id", "current_foster_id", "name", "priority", "created_at", "updated_at"];
	// Publish one result to both views. A membership change between the two
	// reads must never turn part of a group into a standalone opportunity.
	const [animals, groups] = await Promise.all([
		fetchAnimals(org, { ...options, fields: [...fields, "status", "sex_spay_neuter_status",
			"photos", "date_of_birth", "group_id", "foster_visibility", "life_stage"] }),
		fetchGroups(org, { ...options, fields: [...fields, "description", "animal_ids", "group_photos"] }),
	]);
	return verifiedAvailability(animals, groups, org);
}

const subscribe = (notify: () => void) => onlineManager.subscribe(notify);
const online = () => onlineManager.isOnline();

export function useFosterAvailability(filters: FostersNeededFilters, search: string, enabled = true) {
	const { user, profile, isFoster } = useProtectedAuth();
	const org = profile.organization_id;
	const connected = useSyncExternalStore(subscribe, online);
	const board = useQuery({
		queryKey: ["fosters-needed-all-animals", user.id, org, "with-groups"],
		queryFn: () => fetchAvailability(org),
		enabled,
		retry: false,
		refetchInterval: 30_000,
		refetchOnReconnect: "always",
		refetchOnWindowFocus: "always",
	});
	const requests = useMyRequests();
	const isError = !connected || board.isError || board.isPaused;
	const isRefetching = board.isRefetching || requests.isFetching;
	const pendingRequestsMap = !isError && requests.isSuccess && !requests.isPaused && !isRefetching
		? requests.data : undefined;

	const { animalsData, groupsWithVisibility, animalMapById, animalDataMap } = useMemo(() => {
		const { animals = [], groups = [] } = board.data ?? {};
		const animalMapById = buildAnimalMapByGroupMembership(animals);
		return {
			animalsData: filterAnimalsForFostersNeededList(animals),
			groupsWithVisibility: buildGroupsWithFosterVisibility(groups, animalMapById),
			animalMapById,
			animalDataMap: buildFostersNeededAnimalDataMap(animals),
		};
	}, [board.data]);
	const combinedItems = useMemo(() => combineAndSortFostersNeededItems(
		animalsData, groupsWithVisibility, animalMapById, filters, search
	), [animalsData, groupsWithVisibility, animalMapById, filters, search]);

	const handleRefetch = async () => {
		await Promise.all([board.refetch(), isFoster && requests.refetch()]);
	};

	const [cancelTarget, setCancelTarget] = useState<{ id: string; name: string; key: string } | null>(null);
	function handleCancelRequest(id: string, name: string) {
		const match = Array.from(pendingRequestsMap ?? []).find(([, row]) => row.id === id);
		if (match) setCancelTarget({ id, name, key: match[0] });
	}

	// The dialog may span a network interruption, approval or replacement request.
	function cancellationBlock() {
		if (!connected) return "Reconnect to check this request before cancelling.";
		if (isRefetching) return "Checking your request…";
		if (!pendingRequestsMap) return "Could not verify this request. Close and refresh before cancelling.";
		if (!cancelTarget || pendingRequestsMap.get(cancelTarget.key)?.id !== cancelTarget.id) {
			return "This request is no longer pending. Close to see current availability.";
		}
	}
	async function handleConfirmCancel(message: string) {
		const blocked = cancellationBlock();
		if (blocked || !cancelTarget) throw new Error(blocked);
		try {
			await cancelFosterRequest(cancelTarget.id, user.id, org, message);
		} finally {
			// An interrupted response can follow either a cancellation or approval.
			void handleRefetch();
		}
	}

	return {
		combinedItems, animalDataMap, animalMapById, pendingRequestsMap, requests, handleRefetch,
		isLoading: board.isLoading, isRefetching, isError,
		error: !connected ? new Error("Reconnect to refresh availability.") : board.error,
		incomplete: board.data?.incomplete && !isError,
		hasOpportunities: !!(animalsData.length || groupsWithVisibility.length),
		handleCancelRequest,
		cancelDialog: cancelTarget && {
			isOpen: true, onClose: () => setCancelTarget(null), onConfirm: handleConfirmCancel,
			animalOrGroupName: cancelTarget.name, blocked: cancellationBlock(),
		},
	};
}
