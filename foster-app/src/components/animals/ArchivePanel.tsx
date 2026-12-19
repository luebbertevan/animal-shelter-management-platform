import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useProtectedAuth } from "../../hooks/useProtectedAuth";
import { supabase } from "../../lib/supabase";
import { saveRecord } from "../../lib/recordLifecycle";

interface Entry {
	id: string;
	name: string | null;
	archived_at: string;
}

export default function ArchivePanel({ kind }: { kind: "animal" | "group" }) {
	const [open, setOpen] = useState(false);
	const { profile, user, isCoordinator } = useProtectedAuth();
	const org = profile.organization_id;
	const queries = useQueryClient();
	const archive = useQuery({
		queryKey: ["record-archive", user.id, org, kind],
		enabled: open && isCoordinator,
		retry: false,
		queryFn: async (): Promise<Entry[]> => {
			const { data, error } = await supabase.rpc("list_record_archive", { p_org: org, p_kind: kind });
			if (error || !Array.isArray(data)) throw new Error("Could not load the archive.");
			return data;
		},
	});
	const restore = useMutation({
		mutationFn: (row: Entry) => saveRecord(queries, "restore_archived_record", {
			p_id: row.id, p_kind: kind, p_archived_at: row.archived_at, p_org: org,
		}),
	});
	if (!isCoordinator) return null;
	return (
		<section className="mb-3 text-sm">
			<button type="button" className="min-h-11 text-pink-700 underline" aria-expanded={open}
				onClick={() => setOpen(!open)}>{open ? "Hide archive" : `Archived ${kind}s`}</button>
			{open && (
				<div className="rounded-lg bg-white p-3 space-y-2">
					<p>{kind === "group"
						? "Restored groups start empty. Current placements stay unchanged."
						: "Restored animals start unassigned, outside groups and hidden from Fosters Needed."}</p>
					{archive.isLoading && <p role="status">Loading archive…</p>}
					{(archive.isError || archive.isPaused) && <p role="alert">Could not load the archive.{" "}
						<button className="underline" onClick={() => archive.refetch()}>Retry</button></p>}
					{archive.data?.length === 0 && <p>No archived {kind}s.</p>}
					{archive.data?.map(row => (
						<div key={row.id} className="flex items-center gap-3 border-t border-gray-200 py-1">
							<div className="min-w-0 flex-1 break-words">
								<strong>{row.name || `Unnamed ${kind}`}</strong>
								<div className="text-gray-600">{new Date(row.archived_at).toLocaleString()}</div>
							</div>
							<button type="button" disabled={restore.isPending || archive.isFetching}
								className="min-h-11 px-2 text-pink-700 underline disabled:opacity-50"
								onClick={() => restore.mutate(row)}>Restore</button>
						</div>
					))}
					{restore.error && <p role="alert">{restore.error.message}{" "}
						<button className="underline" onClick={() => archive.refetch()}>Refresh archive</button></p>}
					{restore.isSuccess && <p role="status">Restored to the active list.</p>}
				</div>
			)}
		</section>
	);
}
