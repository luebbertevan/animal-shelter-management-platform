import { useState, useEffect, useMemo, useRef } from "react";
import { useQuery } from "@tanstack/react-query";
import { useProtectedAuth } from "../../hooks/useProtectedAuth";
import type { MessageTag, PhotoMetadata, LifeStage } from "../../types";
import type { AnimalFilters } from "../animals/AnimalFilters";
import type { GroupFilters } from "../animals/GroupFilters";
import { fetchAnimals, fetchAnimalsCount } from "../../lib/animalQueries";
import { fetchGroups, fetchGroupsCount } from "../../lib/groupQueries";
import Tabs from "../shared/Tabs";
import SearchInput from "../shared/SearchInput";
import AnimalFiltersComponent from "../animals/AnimalFilters";
import GroupFiltersComponent from "../animals/GroupFilters";
import AnimalCard from "../animals/AnimalCard";
import GroupCard from "../animals/GroupCard";
import Pagination from "../shared/Pagination";
import LoadingSpinner from "../ui/LoadingSpinner";
import { FilterChip } from "../shared/Filters";
import { TAG_TYPES } from "../../types";
import { PAGE_SIZES } from "../../lib/paginationConfig";
import { animalStatusLabel } from "../../lib/animalStatusOptions";

interface TagSelectionModalProps {
	isOpen: boolean;
	onClose: () => void;
	onSelect: (tag: MessageTag) => void;
	selectedTags: MessageTag[];
	maxTags: number;
}

const PAGE_SIZE = PAGE_SIZES.TAG_SELECTION;

export default function TagSelectionModal({
	isOpen,
	onClose,
	onSelect,
	selectedTags,
	maxTags,
}: TagSelectionModalProps) {
	const { profile } = useProtectedAuth();
	const [activeTab, setActiveTab] = useState<"animals" | "groups">("animals");

	// Animals tab state
	const [animalSearchTerm, setAnimalSearchTerm] = useState("");
	const [animalFilters, setAnimalFilters] = useState<AnimalFilters>({});
	const [animalPage, setAnimalPage] = useState(1);

	// Groups tab state
	const [groupSearchTerm, setGroupSearchTerm] = useState("");
	const [groupFilters, setGroupFilters] = useState<GroupFilters>({});
	const [groupPage, setGroupPage] = useState(1);

	const dialog = useRef<HTMLDialogElement>(null);
	useEffect(() => {
		const node = dialog.current;
		if (!isOpen || !node) return;
		node.showModal();
		return () => node.close();
	}, [isOpen]);

	// Fetch animals
	const animalOffset = (animalPage - 1) * PAGE_SIZE;
	const { data: animals = [], isLoading: isLoadingAnimals } = useQuery({
		queryKey: [
			"tag-selection-animals",
			profile.organization_id,
			animalFilters,
			animalSearchTerm,
			animalPage,
		],
		queryFn: async () => {
			return fetchAnimals(profile.organization_id, {
				fields: [
					"id",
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
					animalFilters.sortByCreatedAt === "newest" ? "desc" : "asc",
				checkOffline: true,
				limit: PAGE_SIZE,
				offset: animalOffset,
				filters: animalFilters,
				searchTerm: animalSearchTerm,
			});
		},
		enabled: isOpen && activeTab === "animals",
	});

	// Fetch animals count
	const { data: animalCount = 0 } = useQuery({
		queryKey: [
			"tag-selection-animals-count",
			profile.organization_id,
			animalFilters,
			animalSearchTerm,
		],
		queryFn: () =>
			fetchAnimalsCount(
				profile.organization_id,
				animalFilters,
				animalSearchTerm
			),
		enabled: isOpen && activeTab === "animals",
	});

	// Fetch groups
	const groupOffset = (groupPage - 1) * PAGE_SIZE;
	const { data: groups = [], isLoading: isLoadingGroups } = useQuery({
		queryKey: [
			"tag-selection-groups",
			profile.organization_id,
			groupFilters,
			groupSearchTerm,
			groupPage,
		],
		queryFn: async () => {
			const result = await fetchGroups(profile.organization_id, {
				fields: [
					"id",
					"name",
					"description",
					"animal_ids",
					"priority",
					"group_photos",
				],
				orderBy: "created_at",
				orderDirection:
					groupFilters.sortByCreatedAt === "newest" ? "desc" : "asc",
				checkOffline: true,
				limit: PAGE_SIZE,
				offset: groupOffset,
				filters: groupFilters,
				searchTerm: groupSearchTerm,
			});
			return result;
		},
		enabled: isOpen && activeTab === "groups",
	});

	// Fetch groups count
	const { data: groupCount = 0 } = useQuery({
		queryKey: [
			"tag-selection-groups-count",
			profile.organization_id,
			groupFilters,
			groupSearchTerm,
		],
		queryFn: () =>
			fetchGroupsCount(
				profile.organization_id,
				groupFilters,
				groupSearchTerm
			),
		enabled: isOpen && activeTab === "groups",
	});

	// Fetch all animals for animalData map (needed for GroupCard fallback to animal photos)
	const { data: allAnimalsForGroups = [] } = useQuery({
		queryKey: [
			"tag-selection-all-animals-for-groups",
			profile.organization_id,
		],
		queryFn: async () => {
			return fetchAnimals(profile.organization_id, {
				fields: ["id", "photos", "life_stage"],
				checkOffline: true,
			});
		},
		enabled: isOpen && activeTab === "groups",
	});

	// Create animalData map for GroupCard (photos + life_stage)
	const animalDataMap = useMemo(() => {
		const map = new Map<
			string,
			{ photos?: PhotoMetadata[]; life_stage?: LifeStage }
		>();
		allAnimalsForGroups.forEach((animal) => {
			if (animal.id) {
				map.set(animal.id, {
					photos: animal.photos,
					life_stage: animal.life_stage,
				});
			}
		});
		return map;
	}, [allAnimalsForGroups]);

	const handleAnimalSearch = (searchTerm: string) => {
		setAnimalSearchTerm(searchTerm);
		setAnimalPage(1); // Reset to page 1 when search changes
	};

	const handleGroupSearch = (searchTerm: string) => {
		setGroupSearchTerm(searchTerm);
		setGroupPage(1); // Reset to page 1 when search changes
	};

	const handleAnimalFiltersChange = (filters: AnimalFilters) => {
		setAnimalFilters(filters);
		setAnimalPage(1); // Reset to page 1 when filters change
	};

	const handleGroupFiltersChange = (filters: GroupFilters) => {
		setGroupFilters(filters);
		setGroupPage(1); // Reset to page 1 when filters change
	};

	// Generate active filter chips for animals tab
	const activeAnimalFilterChips = useMemo(() => {
		const chips: Array<{ label: string; onRemove: () => void }> = [];

		const createRemoveHandler =
			(key: keyof AnimalFilters, value: undefined) => () => {
				handleAnimalFiltersChange({ ...animalFilters, [key]: value });
			};

		if (animalFilters.priority === true) {
			chips.push({
				label: "High Priority",
				onRemove: createRemoveHandler("priority", undefined),
			});
		}

		if (animalFilters.sex) {
			const sexLabels: Record<string, string> = {
				male: "Male",
				female: "Female",
				spayed_female: "Spayed Female",
				neutered_male: "Neutered Male",
			};
			chips.push({
				label: `Sex: ${sexLabels[animalFilters.sex] || animalFilters.sex}`,
				onRemove: createRemoveHandler("sex", undefined),
			});
		}

		if (animalFilters.life_stage) {
			const lifeStageLabels: Record<string, string> = {
				kitten: "Kitten",
				adult: "Adult",
				senior: "Senior",
				unknown: "Unknown",
			};
			chips.push({
				label: `Life Stage: ${
					lifeStageLabels[animalFilters.life_stage] ||
					animalFilters.life_stage
				}`,
				onRemove: createRemoveHandler("life_stage", undefined),
			});
		}

		if (animalFilters.inGroup === true) {
			chips.push({
				label: "In Group",
				onRemove: createRemoveHandler("inGroup", undefined),
			});
		} else if (animalFilters.inGroup === false) {
			chips.push({
				label: "Not In Group",
				onRemove: createRemoveHandler("inGroup", undefined),
			});
		}

		if (animalFilters.status) {
			chips.push({
				label: `Status: ${animalStatusLabel(animalFilters.status)}`,
				onRemove: createRemoveHandler("status", undefined),
			});
		}

		if (animalFilters.foster_visibility) {
			const visibilityLabels: Record<string, string> = {
				available_now: "Available Now",
				available_future: "Available Future",
				foster_pending: "Foster Pending",
				not_visible: "Not Visible",
			};
			chips.push({
				label: `Visibility: ${
					visibilityLabels[animalFilters.foster_visibility] ||
					animalFilters.foster_visibility
				}`,
				onRemove: createRemoveHandler("foster_visibility", undefined),
			});
		}

		if (animalFilters.sortByCreatedAt) {
			chips.push({
				label: `Sort: ${
					animalFilters.sortByCreatedAt === "oldest"
						? "Oldest First"
						: "Newest First"
				}`,
				onRemove: createRemoveHandler("sortByCreatedAt", undefined),
			});
		}

		return chips;
		
	}, [animalFilters]);

	// Generate active filter chips for groups tab
	const activeGroupFilterChips = useMemo(() => {
		const chips: Array<{ label: string; onRemove: () => void }> = [];

		const createRemoveHandler =
			(key: keyof GroupFilters, value: undefined) => () => {
				handleGroupFiltersChange({ ...groupFilters, [key]: value });
			};

		if (groupFilters.priority === true) {
			chips.push({
				label: "High Priority",
				onRemove: createRemoveHandler("priority", undefined),
			});
		}

		if (groupFilters.foster_visibility) {
			const visibilityLabels: Record<string, string> = {
				available_now: "Available Now",
				available_future: "Available Future",
				foster_pending: "Foster Pending",
				not_visible: "Not Visible",
			};
			chips.push({
				label: `Visibility: ${
					visibilityLabels[groupFilters.foster_visibility] ||
					groupFilters.foster_visibility
				}`,
				onRemove: createRemoveHandler("foster_visibility", undefined),
			});
		}

		if (groupFilters.sortByCreatedAt) {
			chips.push({
				label: `Sort: ${
					groupFilters.sortByCreatedAt === "oldest"
						? "Oldest First"
						: "Newest First"
				}`,
				onRemove: createRemoveHandler("sortByCreatedAt", undefined),
			});
		}

		return chips;

	}, [groupFilters]);

	const handleAnimalSelect = (animalId: string, animalName: string) => {
		// Check max tags limit
		if (selectedTags.length >= maxTags) {
			alert(
				`Maximum ${maxTags} tags per message. Please remove a tag first.`
			);
			return;
		}

		// Check if already selected
		const isAlreadySelected = selectedTags.some(
			(tag) => tag.type === TAG_TYPES.ANIMAL && tag.id === animalId
		);
		if (isAlreadySelected) {
			return;
		}

		onSelect({
			type: TAG_TYPES.ANIMAL,
			id: animalId,
			name: animalName || "Unnamed Animal",
		});
		onClose();
	};

	const handleGroupSelect = (groupId: string, groupName: string) => {
		// Check max tags limit
		if (selectedTags.length >= maxTags) {
			alert(
				`Maximum ${maxTags} tags per message. Please remove a tag first.`
			);
			return;
		}

		// Check if already selected
		const isAlreadySelected = selectedTags.some(
			(tag) => tag.type === TAG_TYPES.GROUP && tag.id === groupId
		);
		if (isAlreadySelected) {
			return;
		}

		onSelect({
			type: TAG_TYPES.GROUP,
			id: groupId,
			name: groupName || "Unnamed Group",
		});
		onClose();
	};

	if (!isOpen) return null;

	const animalTotalPages = Math.ceil(animalCount / PAGE_SIZE);
	const groupTotalPages = Math.ceil(groupCount / PAGE_SIZE);

	return (
		<dialog ref={dialog} aria-label="Tag Animal or Group" onCancel={onClose}
			onClick={event => { if (event.target === event.currentTarget) onClose(); }}
			className="m-auto w-[calc(100%-1rem)] max-w-4xl max-h-[94dvh] rounded-lg backdrop:bg-black/60">
			<div className="flex h-[90dvh] min-w-0 flex-col bg-white">
				{/* Header */}
				<div className="p-4 border-b border-gray-200 flex items-center justify-between">
					<h3 className="text-lg font-semibold text-gray-900">
						Tag Animal or Group
					</h3>
					<button
						type="button"
						onClick={onClose}
						className="min-h-11 px-2 py-1 text-xs font-medium border-2 border-teal-500 text-[#216960] rounded-md hover:bg-teal-50 focus:outline-none focus:ring-2 focus:ring-teal-500 focus:ring-offset-2 transition-colors"
					>
						Cancel
					</button>
				</div>

				{/* Tabs */}
				<Tabs
					tabs={[
						{ id: "animals", label: "Animals" },
						{ id: "groups", label: "Groups" },
					]}
					activeTab={activeTab}
					onTabChange={(tabId) => {
						setActiveTab(tabId as "animals" | "groups");
					}}
				/>

				{/* Content */}
				<div className="flex-1 overflow-y-auto p-4">
					{activeTab === "animals" && (
						<div className="space-y-4">
							{/* Search and Filters */}
							<div className="flex items-center gap-2">
								<SearchInput
									label="Search animals"
									value={animalSearchTerm}
									onSearch={handleAnimalSearch}
								/>
								<AnimalFiltersComponent
									filters={animalFilters}
									onFiltersChange={
										handleAnimalFiltersChange
									}
								/>
							</div>

							{/* Active Filter Chips */}
							{activeAnimalFilterChips.length > 0 && (
								<div className="flex flex-wrap gap-2">
									{activeAnimalFilterChips.map(
										(chip, index) => (
											<FilterChip
												key={index}
												label={chip.label}
												onRemove={chip.onRemove}
											/>
										)
									)}
								</div>
							)}

							{/* Loading State */}
							{isLoadingAnimals && (
								<div className="flex justify-center py-8">
									<LoadingSpinner />
								</div>
							)}

							{/* Animals Grid */}
							{!isLoadingAnimals && (
								<>
									{animals.length === 0 ? (
										<div className="text-center py-8 text-gray-500">
											No animals found
										</div>
									) : (
										<div className="grid grid-cols-1 min-[380px]:grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 gap-4">
											{animals.map((animal) => (
												<div
													key={animal.id} className="relative min-w-0"
												>
													<button type="button"
														aria-label={`Tag animal ${animal.name || "Unnamed Animal"}`}
														disabled={selectedTags.some(t => t.type === TAG_TYPES.ANIMAL && t.id === animal.id)}
														onClick={() => handleAnimalSelect(animal.id, animal.name || "Unnamed Animal")}
														className="absolute inset-0 z-10 rounded-lg focus-visible:ring-2 focus-visible:ring-teal-700 disabled:bg-white/60"
													/>
													<div inert>
														<AnimalCard
															animal={animal}
															hideGroupIndicator={
																true
															}
															organizationId={
																profile.organization_id
															}
														/>
													</div>
												</div>
											))}
										</div>
									)}

									{/* Pagination */}
									{animalTotalPages > 1 && (
										<Pagination
											currentPage={animalPage}
											totalPages={animalTotalPages}
											onPageChange={setAnimalPage}
											totalItems={animalCount}
											itemsPerPage={PAGE_SIZE}
										/>
									)}
								</>
							)}
						</div>
					)}

					{activeTab === "groups" && (
						<div className="space-y-4">
							{/* Search and Filters */}
							<div className="flex items-center gap-2">
								<SearchInput
									label="Search groups"
									value={groupSearchTerm}
									onSearch={handleGroupSearch}
								/>
								<GroupFiltersComponent
									filters={groupFilters}
									onFiltersChange={
										handleGroupFiltersChange
									}
								/>
							</div>

							{/* Active Filter Chips */}
							{activeGroupFilterChips.length > 0 && (
								<div className="flex flex-wrap gap-2">
									{activeGroupFilterChips.map(
										(chip, index) => (
											<FilterChip
												key={index}
												label={chip.label}
												onRemove={chip.onRemove}
											/>
										)
									)}
								</div>
							)}

							{/* Loading State */}
							{isLoadingGroups && (
								<div className="flex justify-center py-8">
									<LoadingSpinner />
								</div>
							)}

							{/* Groups Grid */}
							{!isLoadingGroups && (
								<>
									{groups.length === 0 ? (
										<div className="text-center py-8 text-gray-500">
											No groups found
										</div>
									) : (
										<div className="grid grid-cols-1 min-[380px]:grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 gap-4">
											{groups.map((group) => {
												return (
													<div
														key={group.id} className="relative min-w-0"
													>
														<button type="button"
															aria-label={`Tag group ${group.name || "Unnamed Group"}`}
															disabled={selectedTags.some(t => t.type === TAG_TYPES.GROUP && t.id === group.id)}
															onClick={() => handleGroupSelect(group.id, group.name || "Unnamed Group")}
															className="absolute inset-0 z-10 rounded-lg focus-visible:ring-2 focus-visible:ring-teal-700 disabled:bg-white/60"
														/>
														<div inert>
															<GroupCard
																group={group}
																animalData={
																	animalDataMap
																}
																organizationId={
																	profile.organization_id
																}
															/>
														</div>
													</div>
												);
											})}
										</div>
									)}

									{/* Pagination */}
									{groupTotalPages > 1 && (
										<Pagination
											currentPage={groupPage}
											totalPages={groupTotalPages}
											onPageChange={setGroupPage}
											totalItems={groupCount}
											itemsPerPage={PAGE_SIZE}
										/>
									)}
								</>
							)}
						</div>
					)}
				</div>
			</div>
		</dialog>
	);
}
