import { useState, useCallback, useRef } from "react";
import type { Animal } from "../types";

export interface DuplicateGroupModalState {
	isOpen: boolean;
	animalId: string;
	animalName: string;
	existingGroupId: string;
	existingGroupName: string;
}

const INITIAL_DUPLICATE_MODAL: DuplicateGroupModalState = {
	isOpen: false,
	animalId: "",
	animalName: "",
	existingGroupId: "",
	existingGroupName: "",
};

/**
 * Handles duplicate-check when adding an animal to a group (already in another group).
 * Single source of truth for NewGroup and EditGroup.
 */
export function useGroupFormDuplicateCheck({
	selectedAnimalIds,
	toggleAnimalSelection,
	animals,
	excludeGroupId,
}: {
	selectedAnimalIds: string[];
	toggleAnimalSelection: (animalId: string) => void;
	animals: Animal[];
	excludeGroupId?: string;
}) {
	const selections = useRef(new Map<string, string>());
	const [duplicateModal, setDuplicateModal] =
		useState<DuplicateGroupModalState>(INITIAL_DUPLICATE_MODAL);

	const closeDuplicateModal = useCallback(() => {
		setDuplicateModal(INITIAL_DUPLICATE_MODAL);
	}, []);

	const handleAnimalSelection = useCallback(
		(animalId: string) => {
			if (selectedAnimalIds.includes(animalId)) {
				selections.current.delete(animalId);
				toggleAnimalSelection(animalId);
				return;
			}
			const animal = animals.find(row => row.id === animalId);
			if (!animal) return;
			selections.current.set(animalId, animal.updated_at);
			if (animal.group_id && animal.group_id !== excludeGroupId) {
				setDuplicateModal({
					isOpen: true, animalId, animalName: animal.name || "This animal",
					existingGroupId: animal.group_id,
					existingGroupName: ("group_name" in animal && typeof animal.group_name === "string")
						? animal.group_name : "another group",
				});
			} else {
				toggleAnimalSelection(animalId);
			}
		},
		[selectedAnimalIds, toggleAnimalSelection, animals, excludeGroupId]
	);

	const handleMoveToNew = useCallback(() => {
		toggleAnimalSelection(duplicateModal.animalId);
		closeDuplicateModal();
	}, [duplicateModal.animalId, toggleAnimalSelection, closeDuplicateModal]);

	const handleCancelMove = useCallback(() => {
		closeDuplicateModal();
	}, [closeDuplicateModal]);

	return {
		selections,
		duplicateModal,
		handleAnimalSelection,
		handleMoveToNew,
		handleCancelMove,
	};
}
