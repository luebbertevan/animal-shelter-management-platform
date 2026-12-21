import ArchivePanel from "../../components/animals/ArchivePanel";
import { useMemo } from "react";
import { Link, useSearchParams, useNavigate } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { ArrowPathIcon, PlusIcon } from "@heroicons/react/24/outline";
import { useProtectedAuth } from "../../hooks/useProtectedAuth";
import { verifiedRows } from "../../lib/roster";
import LoadingSpinner from "../../components/ui/LoadingSpinner";
import AnimalRoster from "../../components/animals/AnimalRoster";
import Pagination from "../../components/shared/Pagination";
import SearchInput from "../../components/shared/SearchInput";
import AnimalFilters, {
	type AnimalFilters as AnimalFiltersType,
} from "../../components/animals/AnimalFilters";
import { FilterChip } from "../../components/shared/Filters";
import { fetchAnimals, fetchAnimalsCount } from "../../lib/animalQueries";

import {
	queryParamsToFilters,
	filtersToQueryParams,
	countActiveFilters,
} from "../../lib/filterUtils";
import { supabase } from "../../lib/supabase";
import { animalStatusLabel } from "../../lib/animalStatusOptions";

export default function AnimalsList() {
	const { user, profile } = useProtectedAuth();
	const [searchParams] = useSearchParams();
	const navigate = useNavigate();

	// Parse filters, search, and pagination from URL
	const { filters, searchTerm, page, pageSize } = useMemo(() => {
		return queryParamsToFilters<AnimalFiltersType>(searchParams, {});
	}, [searchParams]);

	const offset = (page - 1) * pageSize;

	// Fetch animals with pagination, filters, and search
	const {
		data = [],
		isLoading,
		isError,
		isPaused,
		refetch,
		isRefetching,
	} = useQuery({
		queryKey: [
			"animals",
			user.id,
			profile.organization_id,
			filters,
			searchTerm,
			page,
			pageSize,
		],
		retry: false,
		queryFn: async () => {
			const animals = await fetchAnimals(profile.organization_id, {
				fields: [
					"id",
					"organization_id",
					"updated_at",
					"life_stage",
					"foster_visibility",
					"name",
					"status",
					"sex_spay_neuter_status",
					"priority",
					"photos",
					"date_of_birth",
					"group_id",
				],
				orderBy: "created_at",
				orderDirection:
					filters.sortByCreatedAt === "newest" ? "desc" : "asc",
				checkOffline: true,
				limit: pageSize,
				offset,
				filters,
				searchTerm,
			});

			const scoped = verifiedRows(animals, profile.organization_id);
			const groupIds = [...new Set(scoped.flatMap(row => row.group_id ? [row.group_id] : []))];
			const names = new Map<string, string>();
			if (groupIds.length) {
				const { data: groups, error } = await supabase.from("animal_groups")
					.select("id, name, organization_id").eq("organization_id", profile.organization_id).in("id", groupIds);
				if (!error && Array.isArray(groups)) {
					for (const group of groups) {
						if (group.organization_id === profile.organization_id && groupIds.includes(group.id)) {
							names.set(group.id, group.name);
						}
					}
				}
			}
			return scoped.map(row => ({ ...row, group_name: row.group_id ? names.get(row.group_id) : undefined }));
		},
	});

	const count = useQuery({
		queryKey: ["animals-count", user.id, profile.organization_id, filters, searchTerm],
		queryFn: () => fetchAnimalsCount(profile.organization_id, filters, searchTerm),
		retry: false,
	});
	const animals = data;
	const totalCount = count.data ?? 0;
	const totalPages = Math.ceil(totalCount / pageSize);
	const refresh = () => { void refetch(); void count.refetch(); };

	// Handle filter changes
	const handleFiltersChange = (newFilters: AnimalFiltersType) => {
		const params = filtersToQueryParams(
			newFilters,
			searchTerm,
			1,
			pageSize
		);
		navigate(`/animals?${params.toString()}`, { replace: true });
	};

	// Handle search
	const handleSearch = (term: string) => {
		const params = filtersToQueryParams(filters, term, 1, pageSize);
		navigate(`/animals?${params.toString()}`, { replace: true });
	};

	// Handle page change
	const handlePageChange = (newPage: number) => {
		window.scrollTo(0, 0);
		const params = filtersToQueryParams(
			filters,
			searchTerm,
			newPage,
			pageSize
		);
		navigate(`/animals?${params.toString()}`, { replace: true });
	};

	// Generate active filter chips
	const activeFilterChips = useMemo(() => {
		const chips: Array<{ label: string; onRemove: () => void }> = [];

		const createRemoveHandler =
			(key: keyof AnimalFiltersType, value: undefined) => () => {
				handleFiltersChange({ ...filters, [key]: value });
			};

		if (filters.priority === true) {
			chips.push({
				label: "High Priority",
				onRemove: createRemoveHandler("priority", undefined),
			});
		}

		if (filters.sex) {
			const sexLabels: Record<string, string> = {
				male: "Male",
				female: "Female",
				spayed_female: "Spayed Female",
				neutered_male: "Neutered Male",
			};
			chips.push({
				label: `Sex: ${sexLabels[filters.sex] || filters.sex}`,
				onRemove: createRemoveHandler("sex", undefined),
			});
		}

		if (filters.life_stage) {
			const lifeStageLabels: Record<string, string> = {
				kitten: "Kitten",
				adult: "Adult",
				senior: "Senior",
				unknown: "Unknown",
			};
			chips.push({
				label: `Life Stage: ${
					lifeStageLabels[filters.life_stage] || filters.life_stage
				}`,
				onRemove: createRemoveHandler("life_stage", undefined),
			});
		}

		if (filters.inGroup === true) {
			chips.push({
				label: "In Group",
				onRemove: createRemoveHandler("inGroup", undefined),
			});
		} else if (filters.inGroup === false) {
			chips.push({
				label: "Not In Group",
				onRemove: createRemoveHandler("inGroup", undefined),
			});
		}

		if (filters.status) {
			chips.push({
				label: `Status: ${animalStatusLabel(filters.status)}`,
				onRemove: createRemoveHandler("status", undefined),
			});
		}

		if (filters.foster_visibility) {
			const visibilityLabels: Record<string, string> = {
				available_now: "Available Now",
				available_future: "Available Future",
				foster_pending: "Foster Pending",
				not_visible: "Not Visible",
			};
			chips.push({
				label: `Visibility: ${
					visibilityLabels[filters.foster_visibility] ||
					filters.foster_visibility
				}`,
				onRemove: createRemoveHandler("foster_visibility", undefined),
			});
		}

		if (filters.sortByCreatedAt) {
			chips.push({
				label: `Sort: ${
					filters.sortByCreatedAt === "oldest"
						? "Oldest First"
						: "Newest First"
				}`,
				onRemove: createRemoveHandler("sortByCreatedAt", undefined),
			});
		}

		return chips;
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [filters]);

	const activeFilterCount = countActiveFilters(filters);

	return (
		<div className="min-h-screen bg-[#FCFAF6] px-3 py-3 text-[#183D47] sm:p-4">
			<div className="mx-auto max-w-5xl">
				<div className="mb-3 flex flex-wrap items-center justify-between gap-2">
					<h1 className="border-l-4 border-[#EAA977] pl-2 text-xl font-bold sm:text-2xl">Animals</h1>
					<div className="flex items-center gap-1.5">
						<Link to="/animals/new" aria-label="Add animal"
							className="flex min-h-11 min-w-11 items-center justify-center gap-1 rounded-lg bg-[#183D47] px-2 text-sm font-semibold text-white hover:bg-[#255563]">
							<PlusIcon className="size-5" aria-hidden /><span className="hidden min-[380px]:inline">Add animal</span>
						</Link>
						<Link to="/animals/bulk-add" aria-label="Bulk add animals"
							className="flex min-h-11 items-center rounded-lg border border-[#93AEAE] bg-white px-3 text-sm font-semibold">Bulk add</Link>
						<button type="button" onClick={refresh} disabled={isLoading || isRefetching}
							className="grid size-11 place-items-center rounded-lg hover:bg-[#EDF5F2]" aria-label="Refresh animals">
							<ArrowPathIcon className={isRefetching ? "size-5 animate-spin" : "size-5"} />
						</button>
					</div>
				</div>
				{/* Search Input and Filters - Inline Layout */}
				<div className="mb-1">
					<div className="flex items-center gap-2">
						<SearchInput
							label="Search animals"
							placeholder="Search"
							value={searchTerm}
							onSearch={handleSearch}
							disabled={isLoading}
						/>
						<AnimalFilters
							filters={filters}
							onFiltersChange={handleFiltersChange}
						/>
					</div>
				</div>
				{/* Active Filter Chips */}
				{activeFilterChips.length > 0 && (
					<div className="mt-2 flex flex-wrap gap-2">
						{activeFilterChips.map((chip, index) => (
							<FilterChip
								key={index}
								label={chip.label}
								onRemove={chip.onRemove}
							/>
						))}
					</div>
				)}
				<ArchivePanel kind="animal" />
				{isLoading ? <LoadingSpinner message="Loading animals..." /> : isError || isPaused ? (
					<div role="alert" className="rounded-lg border border-red-200 bg-white p-3 text-red-800">
						Unable to verify the animal list. Check your connection.
						<button type="button" onClick={refresh} className="min-h-11 px-3 underline">Try Again</button>
					</div>
				) : animals.length ? (
					<AnimalRoster key={JSON.stringify([user.id, profile.organization_id, searchParams.toString()])}
						rows={animals} refreshing={isRefetching} />
				) : (
					<p role="status" className="rounded-lg bg-white p-4">
						{page > 1 ? <button className="min-h-11 underline" onClick={() => handlePageChange(1)}>No more animals. Return to page 1</button> :
							searchTerm || activeFilterCount ? "No animals found matching your search and filters." : "No animals found yet."}
					</p>
				)}
				{count.isError && <button className="min-h-11 underline" onClick={refresh}>Couldn’t load page count. Retry</button>}
				{!isError && !isPaused && totalPages > 1 && animals.length > 0 && (
					<Pagination currentPage={page} totalPages={totalPages} onPageChange={handlePageChange}
						totalItems={totalCount} itemsPerPage={pageSize} />
				)}
			</div>
		</div>
	);
}
