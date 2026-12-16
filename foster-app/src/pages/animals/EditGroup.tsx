import { useMembershipSave } from "../../hooks/useMembershipSave";
import type { PlacementChoice } from "../../lib/groupDraft";
import { changeGroupPlacement } from "../../lib/groupPlacement";
import { useState, useMemo } from "react";
import type { FormEvent } from "react";
import { useParams, useNavigate, Link } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { supabase } from "../../lib/supabase";
import { useProtectedAuth } from "../../hooks/useProtectedAuth";
import { useGroupForm } from "../../hooks/useGroupForm";
import LoadingSpinner from "../../components/ui/LoadingSpinner";
import ErrorMessage from "../../components/ui/ErrorMessage";
import GroupForm from "../../components/animals/GroupForm";
import Button from "../../components/ui/Button";
import ConfirmModal from "../../components/ui/ConfirmModal";
import { getErrorMessage, checkOfflineAndThrow } from "../../lib/errorUtils";
import {
	fetchGroupById,
	deleteGroup,
} from "../../lib/groupQueries";
import UnassignmentDialog from "../../components/animals/UnassignmentDialog";
import AssignmentConfirmationDialog from "../../components/animals/AssignmentConfirmationDialog";
import { fetchFosterById } from "../../lib/fosterQueries";
import { fetchAnimals, fetchAnimalsCount, fetchAnimalsByIds } from "../../lib/animalQueries";
import {
	getGroupFormMessageState,
	getVisibilityConflictSubmitError,
} from "../../lib/groupUtils";
import { isDeceasedOrEuthanized } from "../../lib/metadataUtils";
import {
	bulkInserts,
	getBulkCreateGroupDefaults,
} from "../../lib/bulkAnimalUtils";
import { useBulkAddRows } from "../../hooks/useBulkAddRows";
import { useGroupFormPriorityAndVisibility } from "../../hooks/useGroupFormPriorityAndVisibility";
import { useGroupFormDuplicateCheck } from "../../hooks/useGroupFormDuplicateCheck";
import { needsAllAnimalsForGroupForm } from "../../lib/filterUtils";
import type {
	Animal,
	AnimalStatus,
	FosterVisibility,
} from "../../types";
import type { AnimalFilters } from "../../components/animals/AnimalFilters";
import { PAGE_SIZES } from "../../lib/paginationConfig";

export default function EditGroup() {
	const { id } = useParams<{ id: string }>();
	const navigate = useNavigate();
	const membership = useMembershipSave();
	const queryClient = useQueryClient();
	const { user, profile, isCoordinator } = useProtectedAuth();

	// Fetch group data (must be before early return)
	const {
		data: group,
		isLoading: isLoadingGroup,
		isError: isErrorGroup,
		error: groupError,
	} = useQuery({
		queryKey: ["membership-review", user.id, profile.organization_id, id, membership.saveId],
		staleTime: Infinity,
		gcTime: 0,
		queryFn: async () => {
			if (!id) {
				throw new Error("Group ID is required");
			}
			const initial = await fetchGroupById(id, profile.organization_id);
			const reviewed = await fetchAnimalsByIds(initial.animal_ids, profile.organization_id, {
				fields: ["id", "updated_at"],
			});
			return { ...initial, reviewed };
		},
		enabled: !!id && isCoordinator,
	});

	// Search and filter state for animal selection
	const [animalSearchTerm, setAnimalSearchTerm] = useState("");
	const [animalFilters, setAnimalFilters] = useState<AnimalFilters>({});

	// Pagination state for animal selection
	const [animalPage, setAnimalPage] = useState(1);
	const animalPageSize = PAGE_SIZES.GROUP_ANIMAL_SELECTION;

	const needsAllAnimals = needsAllAnimalsForGroupForm(
		animalSearchTerm,
		animalFilters
	);

	const animalOffset = needsAllAnimals
		? 0
		: (animalPage - 1) * animalPageSize;
	const animalLimit = needsAllAnimals ? undefined : animalPageSize;

	// Fetch all animals for selection with pagination, filters, and search
	const {
		data: animals = [],
		isLoading: isLoadingAnimals,
		isError: isErrorAnimals,
	} = useQuery<Animal[], Error>({
		queryKey: [
			"membership-candidates",
			user.id,
			profile.organization_id,
			needsAllAnimals ? "all" : animalPage,
			needsAllAnimals ? "all" : animalPageSize,
			animalFilters,
			animalSearchTerm,
		],
		queryFn: async () => {
			const animalsData = await fetchAnimals(profile.organization_id, {
				fields: [
					"id",
					"name",
					"status",
					"sex_spay_neuter_status",
					"priority",
					"photos",
					"date_of_birth",
					"group_id",
					"updated_at",
					"foster_visibility",
					"life_stage",
					"current_foster_id",
				],
				orderBy: "created_at",
				orderDirection:
					animalFilters.sortByCreatedAt === "newest" ? "desc" : "asc",
				limit: animalLimit,
				offset: animalOffset,
				filters: animalFilters,
				searchTerm: animalSearchTerm,
			});

			// Fetch group names for animals that are in groups
			const groupIds = [
				...new Set(
					animalsData
						.map((a) => a.group_id)
						.filter((id): id is string => !!id)
				),
			];

			const groupsMap = new Map<string, string>();
			if (groupIds.length > 0) {
				try {
					const { data: groups, error: groupsError } = await supabase
						.from("animal_groups")
						.select("id, name")
						.in("id", groupIds)
						.eq("organization_id", profile.organization_id);

					if (groupsError) {
						console.error("Error fetching groups:", groupsError);
					} else {
						if (groups) {
							groups.forEach((group) => {
								if (group.id && group.name) {
									groupsMap.set(group.id, group.name);
								}
							});
						}
					}
				} catch (error) {
					console.error("Error fetching groups:", error);
				}
			}

			// Map animals with their group names, and exclude deceased/euthanized (they cannot be added to groups)
			return animalsData
				.filter(
					(animal) => !isDeceasedOrEuthanized(animal.status as AnimalStatus)
				)
				.map((animal) => {
					if (animal.group_id) {
						const groupName = groupsMap.get(animal.group_id);
						return {
							...animal,
							group_name: groupName,
						};
					}
					return animal;
				});
		},
		enabled: !!group && isCoordinator,
	});

	// Filter animals client-side when filters/search are active
	// Now showing animals in groups to allow transferring between groups
	const filteredAnimals = useMemo(() => {
		let filtered = animals;

		// Apply search filter if active (already applied server-side, but apply again for consistency)
		if (animalSearchTerm) {
			const searchLower = animalSearchTerm.toLowerCase();
			filtered = filtered.filter((animal) => {
				const animalName = animal.name?.toLowerCase() || "";
				return animalName.includes(searchLower);
			});
		}

		// Apply filters client-side if needed (already applied server-side, but apply again for consistency)
		// This ensures consistency when we switch between server-side and client-side filtering
		if (animalFilters.priority === true) {
			filtered = filtered.filter((animal) => animal.priority === true);
		}
		if (animalFilters.sex) {
			filtered = filtered.filter(
				(animal) => animal.sex_spay_neuter_status === animalFilters.sex
			);
		}
		if (animalFilters.life_stage) {
			filtered = filtered.filter(
				(animal) => animal.life_stage === animalFilters.life_stage
			);
		}
		if (animalFilters.status) {
			filtered = filtered.filter(
				(animal) => animal.status === animalFilters.status
			);
		}
		if (animalFilters.inGroup === false) {
			filtered = filtered.filter((animal) => !animal.group_id);
		}

		return filtered;
	}, [animals, animalSearchTerm, animalFilters]);

	// Paginate filtered animals client-side when filters/search are active
	const paginatedAnimals = useMemo(() => {
		if (needsAllAnimals) {
			const startIndex = (animalPage - 1) * animalPageSize;
			const endIndex = startIndex + animalPageSize;
			return filteredAnimals.slice(startIndex, endIndex);
		}
		return filteredAnimals;
	}, [filteredAnimals, needsAllAnimals, animalPage, animalPageSize]);

	// Fetch total count of animals for pagination (when using server-side pagination)
	const { data: totalAnimalCount = 0 } = useQuery({
		queryKey: [
			"animals-count",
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
		enabled: !!group && isCoordinator && !needsAllAnimals,
	});

	const finalAnimalCount = needsAllAnimals
		? filteredAnimals.length
		: totalAnimalCount;
	const totalAnimalPages = Math.ceil(finalAnimalCount / animalPageSize);

	// Handle page change for animal selection
	const handleAnimalPageChange = (newPage: number) => {
		setAnimalPage(newPage);
	};

	// Handle search for animal selection
	const handleAnimalSearch = (term: string) => {
		setAnimalSearchTerm(term);
		setAnimalPage(1); // Reset to first page on search
	};

	// Handle filter change for animal selection
	const handleAnimalFiltersChange = (newFilters: AnimalFilters) => {
		setAnimalFilters(newFilters);
		setAnimalPage(1); // Reset to first page on filter change
	};

	const [visibilityExplicitlyCleared, setVisibilityExplicitlyCleared] =
		useState(false);

	// Use the form hook with existing group data (must be before early return)
	const {
		formState,
		setName,
		setDescription,
		setPriority,
		selectedAnimalIds,
		toggleAnimalSelection,
		setStagedStatusForAll,
		setStagedFosterVisibilityForAll,
		stagedStatusChanges,
		stagedFosterVisibilityChanges,
		stagedStatusForAll,
		stagedFosterVisibilityForAll,
		validateForm,
		errors,
	} = useGroupForm({
		initialGroup: group || null,
		visibilityExplicitlyCleared,
	});

	const {
		rows: bulkAddRows,
		addRow: bulkAddRow,
		removeRow: bulkRemoveRow,
		updateRow: bulkUpdateRow,
		setRowCount: bulkSetRowCount,
		canAddMore: bulkCanAddMore,
		maxRows: bulkMaxRows,
	} = useBulkAddRows();

	// Get selected animals for conflict detection (after animals are fetched)
	const selectedAnimals = useMemo(() => {
		return animals.filter((animal) =>
			selectedAnimalIds.includes(animal.id)
		);
	}, [animals, selectedAnimalIds]);

	// Single source of truth for status/visibility messages and conflict state (DRY with NewGroup)
	const messageState = useMemo(
		() =>
			getGroupFormMessageState(
				selectedAnimals,
				selectedAnimalIds,
				stagedStatusChanges,
				stagedFosterVisibilityChanges
			),
		[
			selectedAnimals,
			selectedAnimalIds,
			stagedStatusChanges,
			stagedFosterVisibilityChanges,
		]
	);

	const { setPriorityWithTouch } = useGroupFormPriorityAndVisibility({
		selectedAnimals,
		setPriority,
		selectedAnimalIdsLength: selectedAnimalIds.length,
		bulkAddRowsLength: bulkAddRows.length,
		setVisibilityExplicitlyCleared,
	});

	const {
		selections,
		duplicateModal,
		handleAnimalSelection,
		handleMoveToNew,
		handleCancelMove,
	} = useGroupFormDuplicateCheck({
		selectedAnimalIds,
		toggleAnimalSelection,
		animals,
		excludeGroupId: id,
	});

	const [loading, setLoading] = useState(false);
	const [submitError, setSubmitError] = useState<string | null>(null);
	const [selectedPhotos, setSelectedPhotos] = useState<File[]>([]);
	const [photosToDelete, setPhotosToDelete] = useState<string[]>([]);

	// Delete group confirmation modal state
	const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
	const [deleting, setDeleting] = useState(false);
	const [deleteError, setDeleteError] = useState<string | null>(null);
	const [unassignBeforeDelete, setUnassignBeforeDelete] = useState(true);

	// When true, user confirmed delete with "unassign" on – show UnassignmentDialog then delete
	const [showUnassignmentForDelete, setShowUnassignmentForDelete] =
		useState(false);

	// Remove-from-group unassignment flow: choice modal and then optional UnassignmentDialog
	const [removeFromGroupChoice, setRemoveFromGroupChoice] = useState<{
		removedIds: string[];
		removedNames: string[];
	} | null>(null);
	const [unassignmentDialogForRemoved, setUnassignmentDialogForRemoved] =
		useState(false);


	// Added animals already assigned: choice modal — list all animals and fosters; options: assign group to [each foster] or unassign all
	type AddChoiceAnimal = {
		id: string;
		name: string | null;
		fosterId: string;
		fosterName: string;
	};
	type AddChoiceModal = {
		animals: AddChoiceAnimal[];
		groupFosterId: string | null;
		groupFosterName: string | null;
	};
	const [addChoiceModal, setAddChoiceModal] = useState<AddChoiceModal | null>(null);
	// When user picks "Assign group to [foster]" we store which foster and which animals to unassign first
	const [addChoicePendingAssign, setAddChoicePendingAssign] = useState<{
		fosterId: string;
		fosterName: string;
		// Per-foster unassignment steps; we show ONE dialog per foster.
		unassignQueue: {
			fosterId: string;
			fosterName: string;
			animals: AddChoiceAnimal[];
		}[];
	} | null>(null);
	// When user picks "Unassign all animals" we show one UnassignmentDialog per foster (same pattern as NewGroup / assign-to-foster flow).
	const [addChoicePendingUnassignAll, setAddChoicePendingUnassignAll] = useState<{
		unassignQueue: {
			fosterId: string;
			fosterName: string;
			animals: AddChoiceAnimal[];
		}[];
	} | null>(null);

	// Foster name for unassignment dialog when removing animals from group
	const { data: fosterNameForRemoved } = useQuery<string | null, Error>({
		queryKey: [
			"foster",
			group?.current_foster_id,
			profile.organization_id,
		],
		queryFn: async () => {
			if (!group?.current_foster_id) return null;
			const foster = await fetchFosterById(
				group.current_foster_id,
				profile.organization_id
			);
			return foster.full_name || foster.email || "Foster";
		},
		enabled:
			(!!removeFromGroupChoice ||
				unassignmentDialogForRemoved === true ||
				showUnassignmentForDelete === true) &&
			!!group?.current_foster_id,
	});

	// Handle photo removal - track photos to delete
	const handleRemovePhoto = (photoUrl: string) => {
		setPhotosToDelete((prev) => [...prev, photoUrl]);
	};

	// Handle delete group
	const handleDelete = async () => {
		if (!id || !group) {
			setDeleteError("Group ID is required");
			return;
		}

		// First click: show confirm (default unassign toggle on)
		if (!showDeleteConfirm) {
			setShowDeleteConfirm(true);
			setUnassignBeforeDelete(true);
			return;
		}

		// If unassign toggle is on and group has animals, show full unassignment dialog instead of deleting immediately
		const hasAnimals = (group.animal_ids?.length ?? 0) > 0;
		if (unassignBeforeDelete && group.current_foster_id && hasAnimals) {
			setShowDeleteConfirm(false);
			setShowUnassignmentForDelete(true);
			return;
		}

		setDeleting(true);
		setDeleteError(null);

		try {
			checkOfflineAndThrow();
			await deleteGroup(id, profile.organization_id, group.group_photos);

			queryClient.removeQueries({
				queryKey: ["groups", user.id, profile.organization_id, id],
			});
			queryClient.invalidateQueries({
				queryKey: ["groups", user.id, profile.organization_id],
			});
			queryClient.invalidateQueries({
				queryKey: ["animals", user.id, profile.organization_id],
			});
			navigate("/groups", { replace: true });
		} catch (err) {
			console.error("Error deleting group:", err);
			setDeleteError(
				getErrorMessage(
					err,
					"Failed to delete group. Please try again."
				)
			);
			setDeleting(false);
			setShowDeleteConfirm(false);
		}
	};

	// After user confirms in UnassignmentDialog for delete: unassign then delete
	const handleUnassignForDeleteConfirm = async (
		newStatus: AnimalStatus,
		newVisibility: FosterVisibility,
		message: string,
		includeTag: boolean,
		notifyFoster: boolean
	) => {
		if (!id || !group) return;
		setDeleteError(null);
		try {
			checkOfflineAndThrow();
			await changeGroupPlacement({
				groupId: id,
				organizationId: profile.organization_id,
				expectedFoster: group.current_foster_id ?? null,
				fosterId: null,
				status: newStatus,
				visibility: newVisibility,
				message, includeTag, notifyFoster,
			});
			await deleteGroup(id, profile.organization_id, group.group_photos);

			queryClient.removeQueries({
				queryKey: ["groups", user.id, profile.organization_id, id],
			});
			queryClient.invalidateQueries({
				queryKey: ["groups", user.id, profile.organization_id],
			});
			queryClient.invalidateQueries({
				queryKey: ["animals", user.id, profile.organization_id],
			});
			if (group.current_foster_id) {
				queryClient.invalidateQueries({
					queryKey: ["foster", group.current_foster_id],
				});
			}
			queryClient.invalidateQueries({
				queryKey: ["fosters-needed-all-animals"],
			});
			queryClient.invalidateQueries({
				queryKey: ["fosters-needed-groups"],
			});
			queryClient.invalidateQueries({
				queryKey: ["org-pending-requests"],
			});
			queryClient.invalidateQueries({
				queryKey: ["foster-requests"],
			});

			setShowUnassignmentForDelete(false);
			navigate("/groups", { replace: true });
		} catch (err) {
			console.error("Error unassigning/deleting group:", err);
			setDeleteError(
				getErrorMessage(
					err,
					"Failed to unassign or delete group. Please try again."
				)
			);
		}
	};

	// "Just remove" keeps the animal's individual placement.
	const handleJustRemoveFromGroup = () => {
		setRemoveFromGroupChoice(null);
		void reviewAdditions().catch(() => setSubmitError("Could not verify the added animals. Try again."));
	};

	const handleUnassignAndNotifyRemoved = () => {
		setUnassignmentDialogForRemoved(true);
	};

	const handleUnassignRemovedConfirm = async (
		status: AnimalStatus, visibility: FosterVisibility, message: string, tag: boolean, notify: boolean
	) => {
		if (!group?.current_foster_id || !removeFromGroupChoice) return;
		membership.stageRelease({
			foster: group.current_foster_id, ids: removeFromGroupChoice.removedIds,
			status, visibility, message, tag, notify,
		});
		setUnassignmentDialogForRemoved(false);
		setRemoveFromGroupChoice(null);
		await reviewAdditions().catch(() => setSubmitError("Could not verify the added animals. Try again."));
	};

	// Distinct fosters for modal buttons (from animals + group foster if any)
	const addChoiceDistinctFosters = useMemo(() => {
		if (!addChoiceModal) return [];
		const byId = new Map<string, string>();
		for (const a of addChoiceModal.animals) {
			byId.set(a.fosterId, a.fosterName);
		}
		if (
			addChoiceModal.groupFosterId &&
			!byId.has(addChoiceModal.groupFosterId)
		) {
			byId.set(
				addChoiceModal.groupFosterId,
				addChoiceModal.groupFosterName || "Foster"
			);
		}
		return Array.from(byId.entries()).map(([fosterId, fosterName]) => ({
			fosterId,
			fosterName,
		}));
	}, [addChoiceModal]);

	// Add-choice: assign group to [foster] — unassign animals with other fosters, then save the group and placement
	const handleAddChoiceAssignGroupToFoster = (fosterId: string, fosterName: string) => {
		if (!addChoiceModal) return;
		const animalsToUnassign = addChoiceModal.animals.filter(
			(a) => a.fosterId !== fosterId
		);
		const byFoster = new Map<string, { fosterName: string; animals: AddChoiceAnimal[] }>();
		for (const a of animalsToUnassign) {
			const existing = byFoster.get(a.fosterId);
			if (existing) {
				existing.animals.push(a);
			} else {
				byFoster.set(a.fosterId, { fosterName: a.fosterName, animals: [a] });
			}
		}
		setAddChoicePendingAssign({
			fosterId,
			fosterName,
			unassignQueue: Array.from(byFoster.entries()).map(([fid, v]) => ({
				fosterId: fid,
				fosterName: v.fosterName,
				animals: v.animals,
			})),
		});
		setAddChoiceModal(null);
	};

	// Add-choice: unassign all animals — build per-foster queue; show one UnassignmentDialog per foster (same as assign-to-foster flow).
	const handleAddChoiceUnassignAll = () => {
		if (!addChoiceModal) return;
		const byFoster = new Map<string, { fosterName: string; animals: AddChoiceAnimal[] }>();
		for (const a of addChoiceModal.animals) {
			const existing = byFoster.get(a.fosterId);
			if (existing) {
				existing.animals.push(a);
			} else {
				byFoster.set(a.fosterId, { fosterName: a.fosterName, animals: [a] });
			}
		}
		setAddChoicePendingUnassignAll({
			unassignQueue: Array.from(byFoster.entries()).map(([fosterId, value]) => ({
				fosterId,
				fosterName: value.fosterName,
				animals: value.animals,
			})),
		});
		setAddChoiceModal(null);
	};

	// Collect decisions without writing or sending anything between dialogs.
	const handleAddChoiceUnassignFirstConfirm = async (
		status: AnimalStatus, visibility: FosterVisibility, message: string, tag: boolean, notify: boolean
	) => {
		const current = addChoicePendingAssign?.unassignQueue[0];
		if (!current) return;
		membership.stageRelease({
			foster: current.fosterId, ids: current.animals.map(a => a.id),
			status, visibility, message, tag, notify,
		});
		setAddChoicePendingAssign(prev => prev && { ...prev, unassignQueue: prev.unassignQueue.slice(1) });
	};

	const handleAddChoiceAssignmentConfirm = async (message: string, tag: boolean, notify: boolean) => {
		if (!addChoicePendingAssign) return;
		await performSubmit({
			foster: addChoicePendingAssign.fosterId, message, tag, notify,
			status: stagedStatusForAll || "in_foster",
			visibility: stagedFosterVisibilityForAll || "not_visible",
		});
	};

	const handleAddChoiceUnassignAllConfirm = async (
		status: AnimalStatus, visibility: FosterVisibility, message: string, tag: boolean, notify: boolean
	) => {
		const current = addChoicePendingUnassignAll?.unassignQueue[0];
		if (!current || !addChoicePendingUnassignAll) return;
		const remaining = addChoicePendingUnassignAll.unassignQueue.slice(1);
		membership.stageRelease({
			foster: current.fosterId, ids: current.animals.map(a => a.id),
			status, visibility, message, tag, notify,
		});
		if (remaining.length) {
			setAddChoicePendingUnassignAll({ ...addChoicePendingUnassignAll, unassignQueue: remaining });
		} else {
			await performSubmit();
		}
	};

	if (!isCoordinator) {
		navigate("/groups", { replace: true });
		return null;
	}

	const handleSubmit = async (e: FormEvent<HTMLFormElement>) => {
		e.preventDefault();
		try {
			await reviewChanges();
		} catch (err) {
			setSubmitError(getErrorMessage(err, "Could not review the selected animals. Retry before saving."));
		}
	};

	const reviewChanges = async () => {
		membership.resetReleases();
		setSubmitError(null);

		const visibilityError = getVisibilityConflictSubmitError(
			messageState,
			stagedFosterVisibilityForAll
		);
		if (visibilityError) {
			setSubmitError(visibilityError);
			return;
		}

		if (!validateForm()) {
			return;
		}

		if (!id || !group) {
			setSubmitError("Group ID is required");
			return;
		}

		// If removing animals from an assigned group, offer unassign + notify
		const originalAnimalIds = group.animal_ids || [];
		const removedAnimalIds = originalAnimalIds.filter(
			(animalId) => !selectedAnimalIds.includes(animalId)
		);
		if (
			removedAnimalIds.length > 0 &&
			group.current_foster_id
		) {
			const removedAnimalsData = await fetchAnimalsByIds(
				removedAnimalIds,
				profile.organization_id,
				{ fields: ["id", "name"] }
			);
			setRemoveFromGroupChoice({
				removedIds: removedAnimalIds,
				removedNames: removedAnimalsData.map(
					(a) => a.name?.trim() || "Unnamed animal"
				),
			});
			return;
		}

		await reviewAdditions();
	};

	const reviewAdditions = async () => {
		if (!group) return;
		const originalAnimalIds = group.animal_ids;
		// If adding animals that are already assigned to a foster, offer choice; list all and show assign-group or unassign-all
		const addedAnimalIds = selectedAnimalIds.filter(
			(id) => !originalAnimalIds.includes(id)
		);
		if (addedAnimalIds.length > 0) {
			const addedAnimalsData = await fetchAnimalsByIds(
				addedAnimalIds,
				profile.organization_id,
				{ fields: ["id", "name", "current_foster_id"] }
			);
			const withFoster = addedAnimalsData.filter(
				(a): a is Animal & { current_foster_id: string } => !!a.current_foster_id
			);
			if (withFoster.length > 0) {
				const fosterIds = [...new Set(withFoster.map((a) => a.current_foster_id))];
				const fosterNames = await Promise.all(
					fosterIds.map((fid) =>
						fetchFosterById(fid, profile.organization_id).then(
							(f) => f.full_name || f.email || "Foster"
						)
					)
				);
				const fosterIdToName = new Map(
					fosterIds.map((fid, i) => [fid, fosterNames[i]])
				);
				const groupFosterId = group.current_foster_id ?? null;
				let groupFosterName: string | null = null;
				if (groupFosterId) {
					const gf = await fetchFosterById(
						groupFosterId,
						profile.organization_id
					);
					groupFosterName = gf.full_name || gf.email || "Foster";
				}
				setAddChoiceModal({
					animals: withFoster.map((a) => ({
						id: a.id,
						name: a.name ?? null,
						fosterId: a.current_foster_id,
						fosterName: fosterIdToName.get(a.current_foster_id) ?? "Foster",
					})),
					groupFosterId,
					groupFosterName,
				});
				return;
			}
		}

		// Proceed with submission
		await performSubmit();
	};

	const performSubmit = async (assignment?: PlacementChoice) => {
		if (!id || !group || group.id !== id) return;
		setLoading(true);
		setSubmitError(null);
		try {
			const defaults = getBulkCreateGroupDefaults(
				selectedAnimalIds.length === 0, stagedStatusForAll, stagedFosterVisibilityForAll, messageState
			);
			await membership.save({
				group, removedPhotos: photosToDelete,
				fields: formState, selected: selectedAnimalIds, selections: selections.current,
				files: selectedPhotos, assignment,
				status: stagedStatusForAll, visibility: stagedFosterVisibilityForAll,
				intake: bulkInserts(bulkAddRows, {
					organizationId: profile.organization_id, createdBy: user.id, ...defaults,
				}),
			});
		} catch (err) {
			const message = getErrorMessage(err, "Could not save this group.");
			setSubmitError(message);
			setLoading(false);
		}
	};

	if (isLoadingGroup) {
		return (
			<div className="min-h-screen p-4 bg-gray-50 flex items-center justify-center">
				<LoadingSpinner />
			</div>
		);
	}

	if (isErrorGroup || !group) {
		return (
			<div className="min-h-screen p-4 bg-gray-50">
				<div className="max-w-4xl mx-auto">
					<div className="mb-6"></div>
					<div className="bg-white rounded-lg shadow-sm p-6">
						<ErrorMessage>
							{groupError
								? getErrorMessage(
										groupError,
										"Failed to load group. Please try again."
								  )
								: "Group not found."}
						</ErrorMessage>
					</div>
				</div>
			</div>
		);
	}

	return (
		<div className="min-h-screen p-4 bg-gray-50">
			<div className="max-w-4xl mx-auto">
				<div className="bg-white rounded-lg shadow-md p-6">
					<div className="flex flex-wrap items-center justify-between gap-2 mb-6">
						<h1 className="text-2xl font-bold text-gray-900">
							Edit Group
						</h1>
						<div className="flex items-center gap-2">
							<Button
								type="button"
								variant="outline"
								onClick={() =>
									navigate(id ? `/groups/${id}` : "/groups")
								}
								className="w-auto py-1 px-2 text-sm whitespace-nowrap"
							>
								Cancel
							</Button>
						</div>
					</div>

					<GroupForm
						formState={formState}
						setName={setName}
						setDescription={setDescription}
						setPriority={setPriorityWithTouch}
						errors={errors}
						animals={paginatedAnimals}
						isLoadingAnimals={isLoadingAnimals}
						isErrorAnimals={isErrorAnimals}
						selectedAnimalIds={selectedAnimalIds}
						toggleAnimalSelection={handleAnimalSelection}
						stagedStatusForAll={stagedStatusForAll}
						stagedFosterVisibilityForAll={
							stagedFosterVisibilityForAll
						}
						setStagedStatusForAll={setStagedStatusForAll}
						setStagedFosterVisibilityForAll={
							setStagedFosterVisibilityForAll
						}
						onVisibilityExplicitlyCleared={
							setVisibilityExplicitlyCleared
						}
						hasFosterVisibilityConflictComputed={
							messageState.hasFosterVisibilityConflictComputed
						}
						hasConflictFromCurrentVisibility={
							messageState.hasConflictFromCurrentVisibility
						}
						hasMismatchFromCurrentStatus={
							messageState.hasMismatchFromCurrentStatus
						}
						sharedStatusFromSelected={
							messageState.sharedStatusFromSelected
						}
						sharedVisibilityFromSelected={
							messageState.sharedFosterVisibilityFromSelected
						}
						sharedVisibilityFromCurrentOnly={
							messageState.sharedFosterVisibilityFromCurrentOnly
						}
						onPhotosChange={setSelectedPhotos}
						existingPhotos={(group.group_photos || []).filter(
							(photo) => !photosToDelete.includes(photo.url)
						)}
						onRemovePhoto={handleRemovePhoto}
						photoError={null}
						onSubmit={handleSubmit}
						loading={loading}
						submitError={submitError}
						successMessage={null}
						submitButtonText="Update Group"
						// Bulk add props
						bulkAddRows={bulkAddRows}
						onBulkAddRow={bulkAddRow}
						onBulkRemoveRow={bulkRemoveRow}
						onBulkUpdateRow={bulkUpdateRow}
						onBulkSetRowCount={bulkSetRowCount}
						bulkCanAddMore={bulkCanAddMore}
						bulkMaxRows={bulkMaxRows}
						showDeleteButton={true}
						deleteError={deleteError}
						showDeleteConfirm={showDeleteConfirm}
						onDeleteClick={() => setShowDeleteConfirm(true)}
						onDeleteCancel={() => {
							setShowDeleteConfirm(false);
							setDeleteError(null);
							setUnassignBeforeDelete(false);
						}}
						onDeleteConfirm={handleDelete}
						deleting={deleting}
						groupHasFoster={!!group.current_foster_id}
						groupHasAnimals={(group.animal_ids?.length ?? 0) > 0}
						unassignBeforeDelete={unassignBeforeDelete}
						onUnassignBeforeDeleteChange={setUnassignBeforeDelete}
						// Search and filter props
						animalSearchTerm={animalSearchTerm}
						onAnimalSearch={handleAnimalSearch}
						animalFilters={animalFilters}
						onAnimalFiltersChange={handleAnimalFiltersChange}
						excludeStatusesFromAnimalFilter={["deceased", "euthanized"]}
						// Pagination props
						animalCurrentPage={animalPage}
						animalTotalPages={totalAnimalPages}
						animalTotalItems={finalAnimalCount}
						animalItemsPerPage={animalPageSize}
						onAnimalPageChange={handleAnimalPageChange}
					/>
				</div>

				{/* Duplicate Group Assignment Modal */}
				<ConfirmModal
					isOpen={duplicateModal.isOpen}
					title="Animal Already in Group"
					message={
						<>
							<p className="mb-2">
								{duplicateModal.animalName} is already in group:{" "}
								<Link
									to={`/groups/${duplicateModal.existingGroupId}`}
									className="text-pink-600 hover:text-pink-700 underline"
									onClick={() => handleCancelMove()}
								>
									{duplicateModal.existingGroupName}
								</Link>
								.
							</p>
							<p>Move them to this group?</p>
						</>
					}
					confirmLabel="Move to new"
					cancelLabel="Cancel"
					onConfirm={handleMoveToNew}
					onCancel={handleCancelMove}
					variant="default"
				/>

				{/* Added animals already assigned: choice modal — list each animal/foster, then assign-group or unassign-all */}
				{addChoiceModal && (
					<>
						<div
							className="fixed inset-0 z-40"
							style={{
								backgroundColor: "rgba(0, 0, 0, 0.65)",
								backdropFilter: "blur(4px)",
								WebkitBackdropFilter: "blur(4px)",
							}}
							onClick={() => setAddChoiceModal(null)}
							aria-hidden
						/>
						<div className="fixed inset-0 z-50 flex items-center justify-center p-4">
							<div
								className="bg-white rounded-lg shadow-xl max-w-md w-full p-4 sm:p-6 max-h-[90dvh] overflow-y-auto break-words"
								onClick={(e) => e.stopPropagation()}
							>
								<h3 className="text-lg font-semibold text-gray-900 mb-2">
									Animals already assigned
								</h3>
								<p className="text-sm text-gray-700 mb-2">
									{addChoiceModal.animals
										.map(
											(a) =>
												`${a.name || "Unnamed animal"} is assigned to ${a.fosterName}.`
										)
										.join(" ")}
								</p>
								<p className="text-sm text-gray-700 mb-4">
									All animals in a group must be assigned to the same foster.
								</p>
								<div className="flex flex-col gap-2">
									<Button
										variant="outline"
										onClick={() => setAddChoiceModal(null)}
									>
										Cancel
									</Button>
									{addChoiceDistinctFosters.map(({ fosterId, fosterName }) => (
										<Button
											key={fosterId}
											variant="primary"
											onClick={() =>
												handleAddChoiceAssignGroupToFoster(fosterId, fosterName)
											}
										>
											Assign group to {fosterName}
										</Button>
									))}
									{!group.current_foster_id && (
										<Button
												variant="outline"
												className="border-pink-500 text-pink-600 hover:bg-pink-50"
												onClick={handleAddChoiceUnassignAll}
											>
												Unassign all animals
											</Button>
									)}
								</div>
							</div>
						</div>
					</>
				)}

				{/* Add-choice: step 1 — unassign animals from their current fosters (then step 2 will show assignment dialog) */}
				{addChoicePendingAssign &&
					addChoicePendingAssign.unassignQueue.length > 0 && (
					<UnassignmentDialog
						isOpen={true}
						onClose={() => setAddChoicePendingAssign(null)}
						key={addChoicePendingAssign.unassignQueue[0].fosterId}
						onConfirm={handleAddChoiceUnassignFirstConfirm}
						fosterName={addChoicePendingAssign.unassignQueue[0].fosterName}
						animalOrGroupName={
							addChoicePendingAssign.unassignQueue[0].animals.length === 1
								? (addChoicePendingAssign.unassignQueue[0].animals[0].name || "1 animal")
								: `${addChoicePendingAssign.unassignQueue[0].animals.length} animals`
						}
						isGroup={false}
						animalCount={addChoicePendingAssign.unassignQueue[0].animals.length}
						animalNames={addChoicePendingAssign.unassignQueue[0].animals.map(
							(a) => a.name || "Unnamed animal"
						)}
						hideStatusVisibility={true}
						fixedVisibility={(stagedFosterVisibilityForAll as FosterVisibility) || "available_now"}
					/>
				)}
				{/* Add-choice: step 2 — assignment dialog (assign group to foster); only when no animals left to unassign */}
				{addChoicePendingAssign &&
					addChoicePendingAssign.unassignQueue.length === 0 &&
					group && (
					<AssignmentConfirmationDialog
						isOpen={true}
						onClose={() => setAddChoicePendingAssign(null)}
						onConfirm={handleAddChoiceAssignmentConfirm}
						error={submitError}
						fosterName={addChoicePendingAssign.fosterName}
						animalOrGroupName={group.name || "Unnamed Group"}
						isGroup={true}
						animalCount={selectedAnimalIds.length + bulkAddRows.length}
						groupAnimalNames={[
							...selectedAnimals.map((a) => a.name || "Unnamed animal"),
							...bulkAddRows.map(
								(row) => row.name?.trim() || "Unnamed animal"
							),
						]}
						hideStatusVisibility={true}
						defaultStatus={(stagedStatusForAll as AnimalStatus) || "in_foster"}
						defaultVisibility={(stagedFosterVisibilityForAll as FosterVisibility) || "not_visible"}
					/>
				)}

				{/* Add-choice: unassign-all — one UnassignmentDialog per foster (same props/phrasing as assign-to-foster flow). */}
				{addChoicePendingUnassignAll &&
					addChoicePendingUnassignAll.unassignQueue.length > 0 && (
					<UnassignmentDialog
						isOpen={true}
						onClose={() => setAddChoicePendingUnassignAll(null)}
						error={submitError}
						key={addChoicePendingUnassignAll.unassignQueue[0].fosterId}
						onConfirm={handleAddChoiceUnassignAllConfirm}
						fosterName={
							addChoicePendingUnassignAll.unassignQueue[0].fosterName
						}
						animalOrGroupName={
							addChoicePendingUnassignAll.unassignQueue[0].animals.length === 1
								? addChoicePendingUnassignAll.unassignQueue[0].animals[0]
										.name || "Unnamed animal"
								: `${addChoicePendingUnassignAll.unassignQueue[0].animals.length} animals`
						}
						isGroup={false}
						animalCount={
							addChoicePendingUnassignAll.unassignQueue[0].animals.length
						}
						animalNames={addChoicePendingUnassignAll.unassignQueue[0].animals.map(
							(a) => a.name || "Unnamed animal"
						)}
						hideStatusVisibility={true}
						fixedVisibility={(stagedFosterVisibilityForAll as FosterVisibility) || "available_now"}
					/>
				)}

				{/* Remove from group: choice modal (hide when UnassignmentDialog is open) */}
				{removeFromGroupChoice && !unassignmentDialogForRemoved && (
					<>
						<div
							className="fixed inset-0 z-40"
							style={{
								backgroundColor: "rgba(0, 0, 0, 0.65)",
								backdropFilter: "blur(4px)",
								WebkitBackdropFilter: "blur(4px)",
							}}
							onClick={() => setRemoveFromGroupChoice(null)}
							aria-hidden
						/>
						<div className="fixed inset-0 z-50 flex items-center justify-center p-4">
							<div
								className="bg-white rounded-lg shadow-xl max-w-md w-full p-4 sm:p-6 max-h-[90dvh] overflow-y-auto break-words"
								onClick={(e) => e.stopPropagation()}
							>
								<h3 className="text-lg font-semibold text-gray-900 mb-6">
									You are removing{" "}
									{removeFromGroupChoice.removedNames.length === 1
										? removeFromGroupChoice.removedNames[0]
										: removeFromGroupChoice.removedNames.length === 2
										? `${removeFromGroupChoice.removedNames[0]} and ${removeFromGroupChoice.removedNames[1]}`
										: (() => {
												const allButLast =
													removeFromGroupChoice.removedNames
														.slice(0, -1)
														.join(", ");
												const last =
													removeFromGroupChoice.removedNames[
														removeFromGroupChoice.removedNames.length - 1
													];
												return `${allButLast}, and ${last}`;
										  })()}
									.{" "}
									{`They are currently assigned to ${
										fosterNameForRemoved || "the group’s foster"
									}.`}
								</h3>
								<div className="flex flex-col gap-2 sm:flex-row sm:justify-end sm:gap-3">
									<Button
										variant="outline"
										onClick={() =>
											setRemoveFromGroupChoice(null)
										}
									>
										Cancel
									</Button>
									<Button
										variant="outline"
										className="border-pink-500 text-pink-600 hover:bg-pink-50 focus:ring-pink-500"
										onClick={handleJustRemoveFromGroup}
									>
										Remove only
									</Button>
									<Button
										variant="primary"
										onClick={handleUnassignAndNotifyRemoved}
									>
										Remove and unassign
									</Button>
								</div>
							</div>
						</div>
					</>
				)}

				{/* Remove from group: full unassignment dialog (reuses UnassignmentDialog); status/visibility from group form */}
				{unassignmentDialogForRemoved && removeFromGroupChoice && (
					<UnassignmentDialog
						isOpen={true}
						onClose={() => {
							setUnassignmentDialogForRemoved(false);
							setRemoveFromGroupChoice(null);
						}}
						error={submitError}
						onConfirm={handleUnassignRemovedConfirm}
						fosterName={fosterNameForRemoved ?? "Foster"}
						animalOrGroupName={
							removeFromGroupChoice.removedIds.length === 1
								? removeFromGroupChoice.removedNames[0]
								: `${removeFromGroupChoice.removedIds.length} animals`
						}
						isGroup={false}
						animalCount={removeFromGroupChoice.removedIds.length}
						animalNames={removeFromGroupChoice.removedNames}
						// Allow coordinator to set status/visibility here, same as animal unassignment flow.
						// Defaults (in_shelter / available_now) come from UnassignmentDialog.
					/>
				)}

				{/* Unassignment dialog for delete (when user confirmed delete with unassign toggle on); status/visibility from group form */}
				{showUnassignmentForDelete && group && (
					<UnassignmentDialog
						isOpen={true}
						onClose={() => {
							setShowUnassignmentForDelete(false);
							setDeleteError(null);
						}}
						onConfirm={handleUnassignForDeleteConfirm}
						fosterName={fosterNameForRemoved ?? "Foster"}
						animalOrGroupName={group.name || "Unnamed Group"}
						isGroup={true}
						animalCount={group.animal_ids?.length ?? 0}
						hideStatusVisibility={true}
						fixedVisibility={(stagedFosterVisibilityForAll as FosterVisibility) || "available_now"}
					/>
				)}

				{deleteError && (
					<div className="fixed bottom-4 right-4 bg-red-100 border border-red-400 text-red-700 px-4 py-3 rounded z-50">
						<p className="text-sm">{deleteError}</p>
						<button
							type="button"
							onClick={() => setDeleteError(null)}
							className="absolute top-1 right-1 text-red-700 hover:text-red-900"
							aria-label="Dismiss"
						>
							×
						</button>
					</div>
				)}
			</div>
		</div>
	);
}
