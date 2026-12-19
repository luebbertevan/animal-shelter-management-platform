import { useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useQueryClient } from "@tanstack/react-query";
import { useIntakeSignal } from "./useIntakeSignal";
import { useProtectedAuth } from "./useProtectedAuth";
import { supabase } from "../lib/supabase";
import { uploadGroupPhoto } from "../lib/photoUtils";
import { checkOfflineAndThrow, getErrorMessage } from "../lib/errorUtils";
import { groupName, memberVersions, type PlacementChoice, type Release } from "../lib/groupDraft";
import type { TimestampedPhoto } from "../types";

interface Draft {
	group?: NonNullable<Parameters<typeof memberVersions>[2]> & { id: string; group_photos?: TimestampedPhoto[] };
	fields: { name: string; description: string; priority: boolean };
	selected: string[];
	selections: Map<string, string>;
	intake: { id: string }[];
	files: File[];
	removedPhotos?: string[];
	status: string;
	visibility: string;
	assignment?: PlacementChoice;
}

export function useMembershipSave() {
	const { user, profile } = useProtectedAuth();
	const org = profile.organization_id;
	const navigate = useNavigate();
	const queries = useQueryClient();
	const getSignal = useIntakeSignal();
	const [saveId] = useState(() => crypto.randomUUID());
	const [newId] = useState(() => crypto.randomUUID());
	const releases = useRef<Release[]>([]);
	const uploads = useRef(new Map<File, TimestampedPhoto>());
	const busy = useRef(false);

	function resetReleases() {
		releases.current = [];
	}

	function stageRelease(decision: Release) {
		// Reconfirming a rejected save replaces that dialog's previous answer.
		releases.current = [
			...releases.current.filter(item => !item.ids.includes(decision.ids[0])),
			decision,
		];
	}

	async function save(input: Draft) {
		if (busy.current) return;
		busy.current = true;
		const signal = getSignal();
		try {
			checkOfflineAndThrow();
			signal?.throwIfAborted();
			const { group, fields } = input;
			const id = group?.id ?? newId;
			const ids = [...input.selected, ...input.intake.map(row => row.id)];
			const versions = memberVersions(input.selected, input.selections, group);
			// Storage is separate. Keep successful uploads for retry and never
			// remove a stored file before the metadata transaction commits.
			const photos = (group?.group_photos ?? []).filter(photo => !input.removedPhotos?.includes(photo.url));
			for (const file of input.files) {
				let photo = uploads.current.get(file);
				if (!photo) {
					const url = await uploadGroupPhoto(file, org, id);
					photo = { url, uploaded_at: new Date().toISOString(), uploaded_by: user.id };
					uploads.current.set(file, photo);
				}
				signal?.throwIfAborted();
				photos.push(photo);
			}
			const { data, error } = await supabase.rpc("save_group_membership", {
				p_organization_id: org, p_group_id: id, p_save_id: saveId,
				p_draft: {
					name: groupName(fields.name, ids.length, !!group),
					description: fields.description.trim() || null, priority: fields.priority,
					animal_ids: ids, versions, updated_at: group?.updated_at ?? null,
					status: input.status || null, visibility: input.visibility || null,
					intake: input.intake, photos, releases: releases.current, assignment: input.assignment,
				},
			});
			signal?.throwIfAborted();
			if (error?.code === "P0001") throw new Error(error.message);
			if (error?.code === "PGRST202") throw new Error("Group saving requires the group membership database update.");
			if (error || data !== id) {
				throw new Error("Could not confirm the group save. Retry the same form or review Groups before starting over.");
			}
			for (const key of ["groups", "group-animals", "membership-candidates", "animals", "foster", "fosters-needed-all-animals", "fosters-needed-groups"]) {
				void queries.invalidateQueries({ queryKey: [key] });
			}
			navigate(`/groups/${id}`, { replace: true });
		} catch (error) {
			busy.current = false;
			throw new Error(getErrorMessage(error, "Could not save the group. Check the form and retry."));
		}
	}
	return { save, stageRelease, resetReleases, saveId };
}
