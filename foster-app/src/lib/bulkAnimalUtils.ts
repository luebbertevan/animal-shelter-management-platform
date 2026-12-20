import { intakeStage } from "./intakeRows";
import { saveIntake } from "./animalIntake";
import type { BulkAddAnimalRow } from "../hooks/useBulkAddRows";
import type { GroupFormMessageState } from "./groupUtils";

export interface BulkCreateOptions {
	organizationId: string;
	createdBy: string;
	sharedStage?: string;
	groupStatus?: string;
	groupFosterVisibility?: string;
}

/**
 * Default status/visibility for bulk-create when adding to a group.
 * Single source of truth for NewGroup and EditGroup bulk-create options.
 * Bulk-added animals must follow "set all" fields or defaults so they never
 * create visibility conflicts; we always return explicit values (never undefined).
 */
export function getBulkCreateGroupDefaults(
	onlyBulkAdd: boolean,
	stagedStatusForAll: string,
	stagedFosterVisibilityForAll: string,
	messageState: GroupFormMessageState
): { groupStatus: string; groupFosterVisibility: string } {
	return {
		groupStatus:
			stagedStatusForAll ||
			(onlyBulkAdd ? "in_shelter" : messageState.sharedStatusFromSelected) ||
			"in_shelter",
		groupFosterVisibility:
			stagedFosterVisibilityForAll ||
			(onlyBulkAdd
				? "available_now"
				: messageState.sharedFosterVisibilityFromSelected ?? "available_now") ||
			"available_now",
	};
}

/**
 * Create multiple animals from bulk-add rows.
 *
 * For "group" mode: status/visibility come from groupStatus/groupFosterVisibility
 * (falls back to per-row values, then to defaults).
 * For "standalone" mode: each row carries its own status/visibility.
 */
export function bulkInserts(rows: BulkAddAnimalRow[], options: BulkCreateOptions) {
	return rows.map((row) => ({
		id: row.id,
		name: row.name.trim() || null,
		species: "cat" as const,
		sex_spay_neuter_status: row.sex || null,
		life_stage: intakeStage(row.lifeStage, options.sharedStage),
		status: options.groupStatus || row.status || "in_shelter",
		foster_visibility:
			options.groupFosterVisibility ||
			row.fosterVisibility ||
			"available_now",
		organization_id: options.organizationId,
		created_by: options.createdBy,
	}));

}

export async function bulkCreateAnimals(
	rows: BulkAddAnimalRow[],
	options: BulkCreateOptions,
	signal?: AbortSignal
) {
	await saveIntake(bulkInserts(rows, options), signal);
	return rows.map(row => row.id);
}
