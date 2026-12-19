import type { QueryClient } from "@tanstack/react-query";
import { supabase } from "./supabase";
import { checkOfflineAndThrow } from "./errorUtils";

export async function saveRecord(
	queries: QueryClient,
	action: "archive_animal_group" | "review_animal_edit" | "restore_archived_record",
	params: { p_id: string; p_org: string; [key: string]: unknown }
) {
	checkOfflineAndThrow();
	const { data, error } = await supabase.rpc(action, params);
	if (error?.code === "P0001") throw new Error(error.message);
	if (error?.code === "PGRST202") throw new Error("This database needs the record lifecycle update.");
	if (error || data !== params.p_id) {
		throw new Error("Could not confirm this change. Check the active list and archive before retrying.");
	}
	const archive = action === "archive_animal_group" || params.p_archive === true;
	if (archive) {
		const prefix = action === "archive_animal_group" ? "groups" : "animals";
		queries.removeQueries({
			type: "inactive",
			predicate: ({ queryKey }) => queryKey[0] === prefix && queryKey.includes(params.p_id),
		});
	}
	for (const key of ["record-archive", "animals", "animals-count", "groups", "groups-count",
		"group-animals", "group", "membership-candidates", "assignedAnimals", "assignedGroups",
		"fosters-needed-all-animals", "fosters-needed-groups", "foster", "fosters"]) {
		void queries.invalidateQueries({ queryKey: [key] });
	}
}
