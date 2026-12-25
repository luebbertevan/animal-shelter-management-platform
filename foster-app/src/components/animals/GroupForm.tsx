import { useMemo, useState, useEffect, useRef } from "react";
import type { FormEvent } from "react";
import { useProtectedAuth } from "../../hooks/useProtectedAuth";
import type {
	Animal,
	TimestampedPhoto,
	AnimalStatus,
	FosterVisibility,
} from "../../types";
import type { BulkAddAnimalRow } from "../../hooks/useBulkAddRows";
import Input from "../ui/Input";
import Textarea from "../ui/Textarea";
import Toggle from "../ui/Toggle";
import Select from "../ui/Select";
import Button from "../ui/Button";
import ErrorMessage from "../ui/ErrorMessage";
import InfoTooltip from "../ui/InfoTooltip";
import LoadingSpinner from "../ui/LoadingSpinner";
import AnimalCard from "./AnimalCard";
import BulkAddAnimalRows, { type SharedStage } from "./BulkAddAnimalRows";
import PhotoUpload from "./PhotoUpload";
import Pagination from "../shared/Pagination";
import SearchInput from "../shared/SearchInput";
import AnimalFilters, {
	type AnimalFilters as AnimalFiltersType,
} from "./AnimalFilters";
import { FilterChip } from "../shared/Filters";
import {
	animalStatusDropdownOptionsStandard,
	animalStatusLabel,
} from "../../lib/animalStatusOptions";

interface GroupFormProps {
	// Form state and handlers from useGroupForm
	formState: {
		name: string;
		description: string;
		priority: boolean;
	};
	setName: (value: string) => void;
	setDescription: (value: string) => void;
	setPriority: (value: boolean) => void;
	errors: Record<string, string>;

	// Animal selection
	animals: Animal[];
	isLoadingAnimals: boolean;
	isErrorAnimals: boolean;
	selectedAnimalIds: string[];
	toggleAnimalSelection: (animalId: string) => void;

	// Staged changes for status and foster_visibility
	stagedStatusForAll: AnimalStatus | "";
	stagedFosterVisibilityForAll: FosterVisibility | "";
	setStagedStatusForAll: (status: AnimalStatus | "") => void;
	setStagedFosterVisibilityForAll: (
		visibility: FosterVisibility | ""
	) => void;
	/** Called when user explicitly selects "Select..." (true) or a visibility value (false) for the visibility dropdown. */
	onVisibilityExplicitlyCleared?: (cleared: boolean) => void;
	/** Raw conflict: selected animals have different visibility (before "set for all" is applied). */
	hasFosterVisibilityConflictComputed: boolean;
	/** True when selected animals' actual (current) visibilities differ, ignoring staged "set for all". */
	hasConflictFromCurrentVisibility?: boolean;
	/** When pre-existing animals are selected, their shared status/visibility (for dropdown default). */
	sharedStatusFromSelected?: AnimalStatus | "";
	sharedVisibilityFromSelected?: FosterVisibility | null;
	/** Shared visibility of selected animals from DB only (no staged). Used to show "match" vs "will be set". */
	sharedVisibilityFromCurrentOnly?: FosterVisibility | null;
	/** True when selected animals' actual statuses differ (ignoring staged "set for all"). Used for "will be set" vs "have different" message. */
	hasMismatchFromCurrentStatus?: boolean;

	// Photo upload
	onPhotosChange: (photos: File[]) => void;
	existingPhotos?: TimestampedPhoto[];
	onRemovePhoto?: (photoUrl: string) => void;
	photoError?: string | null;

	// Form submission
	onSubmit: (e: FormEvent<HTMLFormElement>) => void;
	loading: boolean;
	submitError: string | null;
	successMessage: string | null;
	submitButtonText: string;

	// Delete functionality (optional, for edit mode)
	showDeleteButton?: boolean;
	deleteError?: string | null;
	showDeleteConfirm?: boolean;
	onDeleteClick?: () => void;
	onDeleteCancel?: () => void;
	onDeleteConfirm?: () => void;
	deleting?: boolean;
	/** When true, show option to unassign all animals from current foster before delete (only relevant if group has animals) */
	groupHasFoster?: boolean;
	/** When false (e.g. group has zero animals), unassign option is hidden and unassign flow is skipped */
	groupHasAnimals?: boolean;
	unassignBeforeDelete?: boolean;
	onUnassignBeforeDeleteChange?: (value: boolean) => void;

	// Search and filters for animal selection (optional)
	animalSearchTerm?: string;
	onAnimalSearch?: (term: string) => void;
	animalFilters?: AnimalFiltersType;
	onAnimalFiltersChange?: (filters: AnimalFiltersType) => void;
	/** Statuses to exclude from the animal filter dropdown (e.g. deceased/euthanized when selecting animals for a group) */
	excludeStatusesFromAnimalFilter?: AnimalStatus[];

	// Pagination for animal selection (optional)
	animalCurrentPage?: number;
	animalTotalPages?: number;
	animalTotalItems?: number;
	animalItemsPerPage?: number;
	onAnimalPageChange?: (page: number) => void;

	// Bulk add animals
	sharedStage?: SharedStage;
	bulkAddRows?: BulkAddAnimalRow[];
	onBulkAddRow?: () => void;
	onBulkRemoveRow?: (id: string) => void;
	onBulkUpdateRow?: (
		id: string,
		field: keyof BulkAddAnimalRow,
		value: string
	) => void;
	onBulkSetRowCount?: (count: number) => void;
	bulkCanAddMore?: boolean;
	bulkMaxRows?: number;
}

export default function GroupForm({
	formState,
	setName,
	setDescription,
	setPriority,
	errors,
	animals,
	isLoadingAnimals,
	isErrorAnimals,
	selectedAnimalIds,
	toggleAnimalSelection,
	stagedStatusForAll,
	stagedFosterVisibilityForAll,
	setStagedStatusForAll,
	setStagedFosterVisibilityForAll,
	hasFosterVisibilityConflictComputed,
	hasConflictFromCurrentVisibility = false,
	sharedStatusFromSelected = "",
	sharedVisibilityFromSelected = null,
	sharedVisibilityFromCurrentOnly = null,
	hasMismatchFromCurrentStatus = false,
	onPhotosChange,
	existingPhotos = [],
	onRemovePhoto,
	photoError,
	onSubmit,
	loading,
	submitError,
	successMessage,
	submitButtonText,
	showDeleteButton = false,
	deleteError,
	showDeleteConfirm = false,
	onDeleteClick,
	onDeleteCancel,
	onDeleteConfirm,
	deleting = false,
	groupHasFoster = false,
	groupHasAnimals = true,
	unassignBeforeDelete = false,
	onUnassignBeforeDeleteChange,
	// Search and filter props
	animalSearchTerm,
	onAnimalSearch,
	animalFilters,
		onAnimalFiltersChange,
		excludeStatusesFromAnimalFilter,
	// Pagination props
	animalCurrentPage,
	animalTotalPages,
	animalTotalItems,
	animalItemsPerPage,
	onAnimalPageChange,
	// Bulk add props
	sharedStage,
	bulkAddRows = [],
	onBulkAddRow,
	onBulkRemoveRow,
	onBulkUpdateRow,
	onBulkSetRowCount,
	bulkCanAddMore = true,
	bulkMaxRows = 30,
}: GroupFormProps) {
	const { profile } = useProtectedAuth();

	const archiveReview = useRef<HTMLDivElement>(null);
	useEffect(() => {
		if (!showDeleteConfirm) return;
		archiveReview.current?.focus({ preventScroll: true });
		archiveReview.current?.scrollIntoView({ block: "center" });
	}, [showDeleteConfirm]);

	// Generate active filter chips
	const activeFilterChips = useMemo(() => {
		if (!animalFilters || !onAnimalFiltersChange) return [];

		const chips: Array<{ label: string; onRemove: () => void }> = [];

		const createRemoveHandler =
			(key: keyof AnimalFiltersType, value: undefined) => () => {
				onAnimalFiltersChange({
					...animalFilters,
					[key]: value,
				});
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
				label: `Sex: ${
					sexLabels[animalFilters.sex] || animalFilters.sex
				}`,
				onRemove: createRemoveHandler("sex", undefined),
			});
		}

		if (animalFilters.life_stage) {
			const lifeStageLabels: Record<string, string> = {
				kitten: "Kitten",
				adult: "Adult",
				senior: "Senior",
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
	}, [animalFilters, onAnimalFiltersChange]);

	// Stable sort: selected animals first, then unselected (maintain order within each group)
	const sortedAnimals = [...animals].sort((a, b) => {
		const aSelected = selectedAnimalIds.includes(a.id);
		const bSelected = selectedAnimalIds.includes(b.id);
		if (aSelected && !bSelected) return -1;
		if (!aSelected && bSelected) return 1;
		return 0; // Maintain original order within each group
	});

	const hasAnyAnimalsStaged =
		selectedAnimalIds.length > 0 || bulkAddRows.length > 0;

	// Only bulk-add rows (no pre-existing selected): show defaults so it's clear what new animals will get
	const onlyBulkAdd =
		selectedAnimalIds.length === 0 && bulkAddRows.length > 0;
	const statusDropdownValue =
		stagedStatusForAll ||
		(onlyBulkAdd ? "in_shelter" : sharedStatusFromSelected) ||
		"";

	// When user explicitly selects "Select...", keep showing empty until they pick a value or selection changes
	const [userHasClearedVisibility, setUserHasClearedVisibility] =
		useState(false);
	const bulkRowCount = bulkAddRows?.length ?? 0;
	useEffect(() => {
		// Reset "cleared" when selection changes so dropdown can show derived value for new set (deferred to avoid sync setState in effect)
		queueMicrotask(() => setUserHasClearedVisibility(false));
	}, [selectedAnimalIds.length, bulkRowCount]);
	const visibilityDropdownValue = userHasClearedVisibility
		? ""
		: stagedFosterVisibilityForAll ||
			(onlyBulkAdd ? "available_now" : sharedVisibilityFromSelected ?? "") ||
			"";

	// Only show visibility conflict as blocking error when user has not set "set all visibility"
	const showVisibilityConflictError =
		hasFosterVisibilityConflictComputed && !stagedFosterVisibilityForAll;

	return (
		<form onSubmit={onSubmit} className="space-y-4 text-[#183D47]">
			<div className="space-y-3 rounded-xl border border-[#CCDBD8] bg-white p-3 sm:p-5">
				{/* Bulk Add Animals Section */}
				{onBulkAddRow && onBulkRemoveRow && onBulkUpdateRow && onBulkSetRowCount && (
					<BulkAddAnimalRows
						sharedStage={sharedStage}
						rows={bulkAddRows}
						onAddRow={onBulkAddRow}
						onRemoveRow={onBulkRemoveRow}
						onUpdateRow={onBulkUpdateRow}
						onSetRowCount={onBulkSetRowCount}
						canAddMore={bulkCanAddMore}
						maxRows={bulkMaxRows}
						disabled={loading}
					/>
				)}

				{/* Photo Upload Section */}
				<PhotoUpload
					maxPhotos={10}
					onPhotosChange={onPhotosChange}
					existingPhotos={existingPhotos}
					onRemovePhoto={onRemovePhoto}
					disabled={loading}
					error={photoError}
				/>

				{sharedStage && <p className="text-sm text-slate-600">Use a group photo you can share with fosters. Leave names and ages blank if unknown.</p>}
			</div>

			<div className="grid items-start gap-3 sm:grid-cols-2">
				<Input
					className="min-h-11 bg-white border-[#93AEAE]! focus:ring-[#183D47]! placeholder:text-slate-500"
					label="Group Name"
					type="text"
					value={formState.name}
					onChange={(e) => setName(e.target.value)}
					placeholder={sharedStage && hasAnyAnimalsStaged ? `Group of ${selectedAnimalIds.length + bulkAddRows.length}` : "Enter group name (optional)"}
					disabled={loading}
					autoComplete="off"
					error={errors.name}
				/>

				<Textarea
					className="bg-white border-[#93AEAE]! focus:ring-[#183D47]! placeholder:text-slate-500"
					label="Description"
					value={formState.description}
					onChange={(e) => setDescription(e.target.value)}
					placeholder="Enter group description (optional)"
					rows={sharedStage ? 2 : 4}
					disabled={loading}
					error={errors.description}
				/>

				<Toggle
					label="High Priority"
					checked={formState.priority}
					onChange={setPriority}
					disabled={loading}
				/>

			</div>
			<div className="grid items-start gap-3 sm:grid-cols-2">
				{/* Status for all animals dropdown */}
				{hasAnyAnimalsStaged && (
					<div>
						<div className="flex items-center gap-1.5 mb-1">
							<label
								htmlFor="group-form-set-all-status"
								className="text-sm font-medium text-gray-700"
							>
								Status for all animals
							</label>
							<InfoTooltip
								content="Animals in the same group are allowed to have different statuses"
								ariaLabel="Status info"
							/>
						</div>
						<Select
							className="min-h-11 border-[#93AEAE]! focus:ring-[#183D47]!"
							id="group-form-set-all-status"
							label={undefined}
							value={statusDropdownValue}
							onChange={(e) =>
								setStagedStatusForAll(
									(e.target.value || "") as AnimalStatus | ""
								)
							}
							options={[
								{ value: "", label: "Select..." },
								...animalStatusDropdownOptionsStandard(),
							]}
							disabled={loading}
						/>
						{hasMismatchFromCurrentStatus && (
							<p className="mt-1 text-sm text-yellow-700">
								{stagedStatusForAll
									? "All animals in this group will be set to this status."
									: "Grouped animals have different statuses."}
							</p>
						)}
					</div>
				)}

				{/* Visibility on Fosters Needed dropdown */}
				{hasAnyAnimalsStaged && (
					<div>
						<div className="flex items-center gap-1.5 mb-1">
							<label
								htmlFor="group-form-set-all-visibility"
								className="text-sm font-medium text-gray-700"
							>
								Visibility on Fosters Needed
							</label>
							<InfoTooltip
								content="Animals in a group must have the same visibility on Fosters Needed page."
								ariaLabel="Visibility info"
							/>
						</div>
						<Select
							className="min-h-11 border-[#93AEAE]! focus:ring-[#183D47]!"
							id="group-form-set-all-visibility"
							label={undefined}
							value={visibilityDropdownValue}
							onChange={(e) => {
								const value = (e.target.value ||
									"") as FosterVisibility | "";
								setStagedFosterVisibilityForAll(value);
								setUserHasClearedVisibility(value === "");
							}}
							options={[
								{ value: "", label: onlyBulkAdd ? "Default (available now)" : "Select..." },
								{ value: "available_now", label: "Available Now" },
								{
									value: "available_future",
									label: "Available Future",
								},
								{
									value: "foster_pending",
									label: "Foster Pending",
								},
								{ value: "not_visible", label: "Not Visible" },
							]}
							disabled={loading}
							error={
								hasFosterVisibilityConflictComputed &&
								!stagedFosterVisibilityForAll
									? errors.fosterVisibility
									: undefined
							}
						/>
						{hasFosterVisibilityConflictComputed &&
						!stagedFosterVisibilityForAll ? (
							<div className="mt-2 p-3 bg-red-50 border border-red-200 rounded-md">
								<p className="text-sm text-red-700">
									Animals in a group must have the same
									visibility on Fosters Needed page
								</p>
							</div>
						) : stagedFosterVisibilityForAll &&
						  (hasConflictFromCurrentVisibility ||
							sharedVisibilityFromCurrentOnly !==
								stagedFosterVisibilityForAll) ? (
							<p className="mt-2 text-sm text-yellow-700">
								All animals in this group will be set to this
								visibility.
							</p>
						) : stagedFosterVisibilityForAll &&
						  sharedVisibilityFromCurrentOnly ===
							stagedFosterVisibilityForAll &&
						  selectedAnimalIds.length + (bulkAddRows?.length ?? 0) >
							1 ? (
							<p className="mt-2 text-sm text-green-700">
								All grouped animals match this visibility.
							</p>
						) : null}
					</div>
				)}

			</div>
			<details open={!sharedStage} className="rounded-lg border border-[#CCDBD8] bg-white px-3">
				<summary className="min-h-11 cursor-pointer py-3 font-semibold">
					Existing animals{selectedAnimalIds.length > 0 && ` · ${selectedAnimalIds.length} selected`}
				</summary>

				{/* Search and Filters for Animal Selection */}
				{!isLoadingAnimals && !isErrorAnimals && (
					<div className="mb-4">
						<div className="flex items-center gap-2">
							{/* Search Input */}
							{onAnimalSearch && (
								<SearchInput
									label="Search animals"
									value={animalSearchTerm || ""}
									onSearch={onAnimalSearch}
									disabled={loading || isLoadingAnimals}
								/>
							)}
							{/* Filters */}
							{onAnimalFiltersChange &&
								animalFilters !== undefined && (
									<AnimalFilters
										filters={animalFilters}
										onFiltersChange={onAnimalFiltersChange}
										excludeStatuses={excludeStatusesFromAnimalFilter}
									/>
								)}
						</div>

						{/* Active Filter Chips */}
						{activeFilterChips.length > 0 && (
							<div className="mt-3 flex flex-wrap gap-2">
								{activeFilterChips.map(
									(
										chip: {
											label: string;
											onRemove: () => void;
										},
										index: number
									) => (
										<FilterChip
											key={index}
											label={chip.label}
											onRemove={chip.onRemove}
										/>
									)
								)}
								{animalSearchTerm && onAnimalSearch && (
									<FilterChip
										label={`Search: "${animalSearchTerm}"`}
										onRemove={() => onAnimalSearch("")}
									/>
								)}
							</div>
						)}
					</div>
				)}

				{isLoadingAnimals && (
					<div className="p-4">
						<LoadingSpinner message="Loading animals..." />
					</div>
				)}
				{isErrorAnimals && (
					<div className="p-4 bg-red-50 border border-red-200 rounded-md">
						<p className="text-sm text-red-700">
							Failed to load animals. Please try refreshing the
							page.
						</p>
					</div>
				)}
				{!isLoadingAnimals &&
					!isErrorAnimals &&
					animals.length === 0 && (
						<p className="text-sm text-gray-500">
							No animals available. Create animals first before
							creating a group.
						</p>
					)}
				{!isLoadingAnimals && !isErrorAnimals && animals.length > 0 && (
					<>
						<div className="max-h-[520px] overflow-y-auto pt-6 pb-6 pl-2 pr-2 -mx-6">
							<div className="grid gap-1.5 grid-cols-1 min-[375px]:grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5">
								{sortedAnimals.map((animal) => {
									const isSelected =
										selectedAnimalIds.includes(animal.id);
									return (
										<div
											key={animal.id}
											role="checkbox"
											aria-checked={isSelected}
											aria-label={animal.name || "Unnamed animal"}
											aria-disabled={loading}
											tabIndex={loading ? -1 : 0}
											onKeyDown={event => {
												if (event.key === " " || event.key === "Enter") {
													event.preventDefault();
													if (!loading && !event.repeat) toggleAnimalSelection(animal.id);
												}
											}}
											onClick={(e) => {
												e.preventDefault();
												e.stopPropagation();
												if (!loading) {
													toggleAnimalSelection(
														animal.id
													);
												}
											}}
											onMouseDown={(e) => {
												// Prevent link navigation
												e.preventDefault();
											}}
											className={`cursor-pointer transition-all relative rounded-lg ${
												isSelected
													? "ring-4 ring-pink-500 ring-offset-2"
													: ""
											}`}
										>
											<div
												inert
												style={{
													pointerEvents: "none",
												}}
											>
													<AnimalCard
														animal={animal}
														organizationId={
															profile.organization_id
														}
													/>
											</div>
										</div>
									);
								})}
							</div>
						</div>
						{/* Pagination for animal selection */}
						{animalCurrentPage &&
							animalTotalPages !== undefined &&
							animalTotalItems !== undefined &&
							animalItemsPerPage !== undefined &&
							onAnimalPageChange &&
							animalTotalPages > 1 && (
								<div className="mt-4">
									<Pagination
										currentPage={animalCurrentPage}
										totalPages={animalTotalPages}
										onPageChange={onAnimalPageChange}
										totalItems={animalTotalItems}
										itemsPerPage={animalItemsPerPage}
									/>
								</div>
							)}
					</>
				)}
				{selectedAnimalIds.length > 0 && (
					<p className="mt-2 text-sm text-gray-500">
						{selectedAnimalIds.length} animal
						{selectedAnimalIds.length !== 1 ? "s" : ""} selected
					</p>
				)}
				{errors.animals && (
					<p className="mt-2 text-sm text-red-600">
						{errors.animals}
					</p>
				)}
			</details>

			{showVisibilityConflictError && (
				<ErrorMessage>
					Alert: Animals in a group must have the same visibility on
					Fosters Needed page
				</ErrorMessage>
			)}

			{Object.keys(errors).length > 0 && !showVisibilityConflictError && (
				<ErrorMessage>
					Please fix the errors above before submitting.
				</ErrorMessage>
			)}

			{submitError && <div role="alert"><ErrorMessage>{submitError}</ErrorMessage></div>}

			{successMessage && (
				<div className="bg-green-50 border border-green-200 text-green-700 px-4 py-3 rounded-md text-sm">
					{successMessage}
				</div>
			)}

			{deleteError && <div role="alert"><ErrorMessage>{deleteError}</ErrorMessage></div>}

			{showDeleteConfirm && (
				<div ref={archiveReview} role="group" aria-label="Review group archive" tabIndex={-1}
					className="rounded-xl border border-[#CFDED9] bg-white p-3 text-sm text-[#183D47] focus:outline-[#216960]">
					<h3 className="border-l-4 border-[#EAA977] pl-2 text-base font-bold">Archive this group?</h3>
					{groupHasAnimals && (
						<p className="mt-2 font-semibold" role="status">
							{groupHasFoster && unassignBeforeDelete
								? "Review the return before archiving."
								: "Animals leave the group and keep their current placements."}
						</p>
					)}
					<p className="mt-2 text-[#49686D]">
						Photos and history stay. Restoring brings back an empty group. Unsaved edits will be lost.
					</p>
					{groupHasFoster && groupHasAnimals && onUnassignBeforeDeleteChange && (
						<label className="mt-2 flex items-center gap-2 min-h-11 rounded-lg bg-[#FCF4E9] p-2">
							<input type="checkbox" className="size-5 shrink-0 accent-[#183D47]"
								checked={unassignBeforeDelete}
								onChange={e => onUnassignBeforeDeleteChange(e.target.checked)}
								disabled={deleting}
							/>
							Return all animals to the shelter instead
						</label>
					)}
					<div className="mt-3 flex flex-wrap gap-2">
						<button type="button" className="min-h-11 grow rounded-lg border border-[#93AEAE] px-2 font-semibold"
							onClick={onDeleteCancel} disabled={deleting}>Cancel</button>
						<button type="button" className="min-h-11 grow rounded-lg bg-[#913B24] px-2 font-semibold text-white"
							onClick={onDeleteConfirm} disabled={deleting}>
							{deleting ? "Archiving…" : "Archive Group"}
						</button>
					</div>
				</div>
			)}

			<div className={showDeleteConfirm ? "hidden" : "flex flex-wrap items-center justify-between gap-3 border-t border-[#C7D8D6] pt-3"}>
				{sharedStage && <p role="status" className="text-sm">
					<strong>{bulkRowCount} new · {selectedAnimalIds.length} existing</strong>
					{onlyBulkAdd && <span className="block">{({
						available_now: "Available now on Fosters Needed",
						available_future: "Available later on Fosters Needed",
						foster_pending: "Foster pending",
						not_visible: "Hidden from Fosters Needed",
					})[stagedFosterVisibilityForAll || "available_now"]}</span>}
				</p>}
				<Button
					fullWidth={false}
					className="min-h-11 grow rounded-lg! bg-[#183D47]! hover:bg-[#285965]! disabled:opacity-50 sm:grow-0"
					type="submit"
					disabled={loading || showVisibilityConflictError || deleting || showDeleteConfirm}
				>
					{loading
						? submitButtonText.includes("Create")
							? "Creating..."
							: "Updating..."
						: submitButtonText}
				</Button>
				{showDeleteButton && !showDeleteConfirm && (
					<Button
						type="button"
						variant="outline"
						className="min-h-11 text-[#913B24]! border-[#BE917C]! rounded-lg!"
						onClick={onDeleteClick}
						disabled={loading || deleting}
					>
						Archive Group
					</Button>
				)}
			</div>
		</form>
	);
}
