import { useState, useSyncExternalStore } from "react";
import { Link } from "react-router-dom";
import { onlineManager, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArchiveBoxIcon, ChevronDownIcon } from "@heroicons/react/24/outline";
import { useProtectedAuth } from "../../hooks/useProtectedAuth";
import { supabase } from "../../lib/supabase";
import { saveRecord } from "../../lib/recordLifecycle";

interface Entry {
	id: string;
	name: string | null;
	archived_at: string;
}

type Kind = "animal" | "group";
const subscribe = (refresh: () => void) => onlineManager.subscribe(refresh);
const online = () => onlineManager.isOnline();
const archivedTime = new Intl.DateTimeFormat("en-US", {
	dateStyle: "medium", timeStyle: "short", timeZone: "America/Denver",
});

export default function ArchivePanel({ kind }: { kind: Kind }) {
	const [open, setOpen] = useState(false);
	const { isCoordinator } = useProtectedAuth();
	const connected = useSyncExternalStore(subscribe, online);
	if (!isCoordinator) return null;
	return (
		<section className="mb-2 text-sm text-[#183D47]">
			<button type="button" className="inline-flex min-h-11 items-center gap-2 font-semibold hover:underline"
				aria-expanded={open} onClick={() => setOpen(!open)}>
				<ArchiveBoxIcon className="size-5" aria-hidden />
				{open ? "Hide archive" : `Archived ${kind}s`}
				<ChevronDownIcon className={open ? "size-4 rotate-180" : "size-4"} aria-hidden />
			</button>
			{open && (connected ? <ArchiveEntries kind={kind} /> :
				<p role="status" className="py-2">Reconnect to check the archive.</p>)}
		</section>
	);
}

function ArchiveEntries({ kind }: { kind: Kind }) {
	const { profile, user } = useProtectedAuth();
	const org = profile.organization_id;
	const queries = useQueryClient();
	const archive = useQuery({
		queryKey: ["record-archive", user.id, org, kind],
		gcTime: 0,
		retry: false,
		queryFn: async ({ signal }): Promise<Entry[]> => {
			const { data, error } = await supabase.rpc("list_record_archive", {
				p_org: org, p_kind: kind,
			}).abortSignal(signal);
			if (error || !Array.isArray(data) || data.some(row =>
				!row || typeof row.id !== "string" || !row.id ||
				(row.name !== null && typeof row.name !== "string") ||
				typeof row.archived_at !== "string" || !Number.isFinite(Date.parse(row.archived_at))
			)) throw new Error("Could not load the archive.");
			return data;
		},
	});
	const restore = useMutation({
		// Do not enqueue a decision to run after a connection or account change.
		networkMode: "always",
		retry: false,
		mutationFn: (row: Entry) => saveRecord(queries, "restore_archived_record", {
			p_id: row.id, p_kind: kind, p_archived_at: row.archived_at, p_org: org,
		}),
		onError: () => {
			// An interrupted reply may follow a successful write. Refresh both
			// views without submitting the mutation again.
			void queries.invalidateQueries({ queryKey: [kind === "group" ? "groups" : "animals"] });
			void queries.invalidateQueries({ queryKey: [kind === "group" ? "groups-count" : "animals-count"] });
			void archive.refetch();
		},
	});
	const ready = archive.isSuccess && archive.isFetchedAfterMount && !archive.isFetching && !archive.isPaused;
	return (
		<div className="rounded-xl border border-[#CFDED9] bg-white p-3">
			<p className="mb-2 border-l-4 border-[#EAA977] pl-2">{kind === "group"
				? "Groups return empty. Individual placements stay the same."
				: "Animals return unassigned, outside groups and hidden from Fosters Needed."}</p>
			{archive.isFetching && <p role="status">Checking archive…</p>}
			{(archive.isError || archive.isPaused) && <p role="alert">Could not load the archive.{" "}
				<button type="button" className="min-h-11 px-2 underline" onClick={() => archive.refetch()}>Retry</button></p>}
			{restore.isError && <p role="alert" className="my-2 bg-[#FCF4E9] p-2">
				Could not confirm the restore. Check the active list and archive before trying again.
			</p>}
			{restore.isSuccess && ready && !archive.data.some(row => row.id === restore.variables.id) && (
				<p role="status" className="rounded-lg bg-[#EDF5F2] px-2">
					<span>Restored to the active list.</span>{" "}
					<Link className="inline-flex min-h-11 items-center font-semibold underline" to={`/${kind}s/${restore.variables.id}`}>Open {kind}</Link>
				</p>
			)}
			{ready && archive.data.length === 0 && <p>No archived {kind}s.</p>}
			{ready && archive.data.map(row => (
				<div key={row.id} role="group" aria-label={row.name || `Unnamed ${kind}`}
					className="flex items-center gap-2 border-t border-[#CFDED9] pt-2 mt-2">
					<div className="min-w-0 flex-1 [overflow-wrap:anywhere]">
						<strong>{row.name || `Unnamed ${kind}`}</strong>
						<time className="block text-xs text-[#49686D]" dateTime={row.archived_at}>
							{archivedTime.format(new Date(row.archived_at))} MT
						</time>
					</div>
					<button type="button" disabled={restore.isPending}
						className="min-h-11 rounded-lg border border-[#93AEAE] px-3 font-semibold hover:bg-[#EDF5F2] disabled:opacity-50"
						onClick={() => restore.mutate(row)}>
						{restore.isPending && restore.variables.id === row.id ? "Restoring…" : "Restore"}
					</button>
				</div>
			))}
		</div>
	);
}
