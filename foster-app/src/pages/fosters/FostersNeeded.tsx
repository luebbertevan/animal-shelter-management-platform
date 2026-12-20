import { useMemo } from "react";
import { useSearchParams, useNavigate } from "react-router-dom";
import { ArrowPathIcon } from "@heroicons/react/24/outline";
import { useProtectedAuth } from "../../hooks/useProtectedAuth";
import LoadingSpinner from "../../components/ui/LoadingSpinner";
import AnimalCard from "../../components/animals/AnimalCard";
import GroupCard from "../../components/animals/GroupCard";
import Pagination from "../../components/shared/Pagination";
import SearchInput from "../../components/shared/SearchInput";
import FostersNeededFilters, {
	type FostersNeededFilters as FostersNeededFiltersType,
} from "../../components/fosters/FostersNeededFilters";
import { FilterChip } from "../../components/shared/Filters";
import CancelRequestDialog from "../../components/fosters/CancelRequestDialog";
import RequestStatus from "../../components/fosters/RequestStatus";
import {
	queryParamsToFilters,
	filtersToQueryParams,
} from "../../lib/filterUtils";
import { useFosterAvailability } from "../../hooks/useFosterAvailability";
import IncompleteAvailability from "../../components/fosters/IncompleteAvailability";

export default function FostersNeeded() {
	const { profile, isCoordinator } = useProtectedAuth();
	const [searchParams] = useSearchParams();
	const navigate = useNavigate();

	// Parse filters, search, and pagination from URL
	const {
		filters: parsedFilters,
		searchTerm,
		page,
		pageSize,
	} = useMemo(() => {
		return queryParamsToFilters<FostersNeededFiltersType>(searchParams, {});
	}, [searchParams]);

	// Type filter: undefined = both, "groups" = groups only, "singles" = singles only
	const filters = useMemo(() => {
		return parsedFilters;
	}, [parsedFilters]);

	const {
		combinedItems, animalDataMap, requests, pendingRequestsMap, isLoading, isRefetching,
		isError, error, incomplete, handleRefetch, handleCancelRequest, cancelDialog, hasOpportunities,
	} = useFosterAvailability(filters, searchTerm);

	// Calculate total pages
	const totalItems = combinedItems.length;
	const totalPages = Math.ceil(totalItems / pageSize);

	const currentPage = Math.max(1, Math.min(page, totalPages));
	// Paginate the combined items
	const paginatedItems = useMemo(() => {
		const startIndex = (currentPage - 1) * pageSize;
		const endIndex = startIndex + pageSize;
		return combinedItems.slice(startIndex, endIndex);
	}, [combinedItems, currentPage, pageSize]);

	// Handle filter changes
	const handleFiltersChange = (newFilters: FostersNeededFiltersType) => {
		const params = filtersToQueryParams(
			newFilters,
			searchTerm,
			1,
			pageSize
		);
		navigate(`/fosters-needed?${params.toString()}`, { replace: true });
	};

	// Handle search
	const handleSearch = (term: string) => {
		const params = filtersToQueryParams(filters, term, 1, pageSize);
		navigate(`/fosters-needed?${params.toString()}`, { replace: true });
	};

	// Handle page change
	const handlePageChange = (newPage: number) => {
		const params = filtersToQueryParams(
			filters,
			searchTerm,
			newPage,
			pageSize
		);
		navigate(`/fosters-needed?${params.toString()}`, { replace: true });
	};

	// Generate active filter chips
	const activeFilterChips = useMemo(() => {
		const chips: Array<{ label: string; onRemove: () => void }> = [];

		const createRemoveHandler =
			(key: keyof FostersNeededFiltersType, value: undefined) =>
			() => {
				handleFiltersChange({
					...filters,
					[key]: value,
				});
			};

		if (filters.priority === true) {
			chips.push({
				label: "High Priority",
				onRemove: createRemoveHandler("priority", undefined),
			});
		}

		if (filters.type) {
			const typeLabels: Record<string, string> = {
				groups: "Groups Only",
				singles: "Singles Only",
			};
			chips.push({
				label: typeLabels[filters.type] || filters.type,
				onRemove: createRemoveHandler("type", undefined),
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

		if (filters.availability) {
			const availabilityLabels: Record<string, string> = {
				available_now: "Available Now",
				available_future: "Available Future",
				foster_pending: "Foster Pending",
			};
			chips.push({
				label: `Availability: ${
					availabilityLabels[filters.availability] ||
					filters.availability
				}`,
				onRemove: createRemoveHandler("availability", undefined),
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

	// Count active filters (excluding default values)
	function countActiveFostersNeededFilters(
		filters: FostersNeededFiltersType
	): number {
		let count = 0;
		if (filters.priority === true) count++;
		if (filters.sex) count++;
		if (filters.life_stage) count++;
		if (filters.availability) count++;
		if (filters.type) count++;
		if (filters.sortByCreatedAt) count++;
		return count;
	}

	const activeFilterCount = countActiveFostersNeededFilters(filters);

	return (
		<div className="min-h-screen p-4 bg-[#FCFAF6]">
			<div className="max-w-5xl mx-auto">
				<div className="mb-6">
					<div className="flex items-center justify-between mb-2">
						<h1 className="border-l-4 border-[#EAA977] pl-3 text-2xl font-bold text-[#183D47]">
							Fosters Needed
						</h1>
						<button
							type="button"
							onClick={handleRefetch}
							disabled={isLoading || isRefetching}
							className="inline-flex items-center justify-center gap-2 h-11 w-11 px-0 py-0 sm:w-auto sm:px-5 sm:py-2.5 text-sm font-medium text-[#183D47] bg-white border border-[#93AEAE] rounded-xl hover:bg-[#EFF6F4] focus:outline-none focus:ring-2 focus:ring-[#183D47] focus:ring-offset-1 disabled:opacity-50 disabled:cursor-not-allowed transition-all duration-200 active:scale-95"
							aria-label="Refresh fosters needed"
						>
							<ArrowPathIcon
								className={`h-5 w-5 shrink-0 ${
									isRefetching ? "animate-spin" : ""
								}`}
							/>
							<span className="hidden sm:inline">Refresh</span>
						</button>
					</div>
				</div>

				{!isCoordinator && (
					<RequestStatus busy={requests.isFetching} unavailable={requests.isError || requests.isPaused}
						retry={() => void requests.refetch()} />
				)}
				{incomplete && <IncompleteAvailability retry={handleRefetch} busy={isRefetching} />}
				{isLoading && (
					<div className="bg-white rounded-lg shadow-sm p-6">
						<LoadingSpinner message="Loading fosters needed..." />
					</div>
				)}

				{isError && (
					<div className="bg-white rounded-lg shadow-sm p-6 border border-red-200">
						<div className="text-red-700">
							<p className="font-medium mb-2">
								Unable to load fosters needed right now.
							</p>
							<p className="text-sm mb-4">
								{error instanceof Error
									? error.message
									: "Unknown error"}
							</p>
							<button
								type="button"
								onClick={handleRefetch}
								disabled={isLoading || isRefetching}
								className="px-4 py-2 bg-[#183D47] text-white rounded-md hover:bg-[#285965] focus:outline-none focus:ring-2 focus:ring-[#183D47] focus:ring-offset-2 text-sm font-medium transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
							>
								Try Again
							</button>
						</div>
					</div>
				)}

				{!isLoading && !isError && !incomplete && combinedItems.length === 0 && (
					<div className="bg-white rounded-lg shadow-sm p-6">
						{!searchTerm && activeFilterCount === 0 && !hasOpportunities ? (
							<div className="text-gray-600">
								No animals or groups need foster placement at
								this time.
							</div>
						) : (
							<div className="text-gray-600">
								No animals or groups found matching your search
								and filters.
							</div>
						)}
					</div>
				)}

				{!isLoading && !isError && (
					<>
						{/* Search Input and Filters - Inline Layout */}
						<div className="mb-4">
							<div className="flex items-center gap-2">
								<SearchInput
									label="Search animals and groups"
									placeholder="Search"
									value={searchTerm}
									onSearch={handleSearch}
									disabled={isLoading}
								/>
								<FostersNeededFilters
									filters={filters}
									onFiltersChange={handleFiltersChange}
								/>
							</div>
						</div>

						{/* Active Filter Chips */}
						{activeFilterChips.length > 0 && (
							<div className="mb-4 flex flex-wrap gap-2">
								{activeFilterChips.map((chip, index) => (
									<FilterChip
										key={index}
										label={chip.label}
										onRemove={chip.onRemove}
									/>
								))}
							</div>
						)}

						{/* Results */}
						{combinedItems.length > 0 && (
							<>
								<div className="grid gap-3 grid-cols-1 min-[375px]:grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5">
									{paginatedItems.map((item) => {
										if (item.type === "animal") {
											const pendingRequest =
												pendingRequestsMap?.get("animal:" + item.data.id);
											return (
												<AnimalCard
													key={`animal-${item.data.id}`}
													animal={item.data}
													organizationId={profile.organization_id}
													foster_visibility={
														item.data
															.foster_visibility
													}
													hasPendingRequest={
														!!pendingRequest
													}
													requestId={pendingRequest?.id}
													onCancelRequest={
														pendingRequest
															? () =>
																	handleCancelRequest(
																		pendingRequest.id,
																		item
																			.data
																			.name ||
																			"Unnamed Animal"
																	)
															: undefined
													}
												/>
											);
										} else {
											const pendingRequest =
												pendingRequestsMap?.get("group:" + item.data.id);
											return (
												<GroupCard
													key={`group-${item.data.id}`}
													group={item.data}
													animalData={animalDataMap}
													organizationId={profile.organization_id}
													foster_visibility={
														item.foster_visibility
													}
													hideEmptyGroupLabel
													hasPendingRequest={
														!!pendingRequest
													}
													requestId={pendingRequest?.id}
													onCancelRequest={
														pendingRequest
															? () =>
																	handleCancelRequest(
																		pendingRequest.id,
																		item
																			.data
																			.name ||
																			"Unnamed Group"
																	)
															: undefined
													}
												/>
											);
										}
									})}
								</div>
								<Pagination
									currentPage={currentPage}
									totalPages={totalPages}
									onPageChange={handlePageChange}
									totalItems={totalItems}
									itemsPerPage={pageSize}
								/>
							</>
						)}
					</>
				)}
			</div>

			{/* Cancel Request Dialog */}
			{cancelDialog && <CancelRequestDialog {...cancelDialog} />}
		</div>
	);
}
