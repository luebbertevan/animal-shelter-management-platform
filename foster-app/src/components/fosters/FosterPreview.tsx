import { useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useFosterAvailability } from "../../hooks/useFosterAvailability";
import { useProtectedAuth } from "../../hooks/useProtectedAuth";
import { supabase } from "../../lib/supabase";
import { formatFosterVisibility } from "../../lib/metadataUtils";
import type { Animal } from "../../types";
import AnimalCard from "../animals/AnimalCard";
import GroupCard from "../animals/GroupCard";
import { AnimalListing, GroupListing } from "./ListingDetails";

interface Props {
	kind: "group" | "animal";
	id: string;
}

function Unavailable({ retry }: { retry: () => void }) {
	return <div role="alert">
		<p>Couldn’t verify this listing.</p>
		<button type="button" className="min-h-11 underline" onClick={retry}>Try again</button>
	</div>;
}

// Only load longer fields for the selected listing. Never reuse a staff detail
// cache entry or combine a newer animal record with an older published card.
function PublishedAnimal({ row, retry }: { row: Animal; retry: () => void }) {
	const { user, profile } = useProtectedAuth();
	const org = profile.organization_id;
	const result = useQuery({
		queryKey: ["published-animal", user.id, org, row.id, row.updated_at],
		retry: false,
		gcTime: 0,
		refetchOnMount: "always",
		queryFn: async ({ signal }) => {
			const { data, error } = await supabase.from("animals")
				.select("id,organization_id,updated_at,group_id,status,foster_visibility,primary_breed,physical_characteristics,medical_needs,behavioral_needs,bio")
				.eq("organization_id", org).eq("id", row.id).is("group_id", null)
				.eq("updated_at", row.updated_at).eq("foster_visibility", row.foster_visibility)
				.abortSignal(signal).single();
			if (error || !data || data.id !== row.id || data.organization_id !== org ||
				!row.updated_at || data.updated_at !== row.updated_at || data.group_id !== null ||
				data.status !== row.status || data.foster_visibility !== row.foster_visibility) {
				throw new Error("Listing changed");
			}
			return { primary_breed: data.primary_breed, physical_characteristics: data.physical_characteristics,
				medical_needs: data.medical_needs, behavioral_needs: data.behavioral_needs, bio: data.bio };
		},
	});
	if (result.isError || result.isPaused) return <Unavailable retry={retry} />;
	if (!result.data || result.isFetching) return <p role="status">Checking details…</p>;
	return <AnimalListing org={org} animal={{ ...row, ...result.data }} />;
}

function PublishedListing({ kind, id, details }: Props & { details: boolean }) {
	const { profile } = useProtectedAuth();
	const org = profile.organization_id;
	const board = useFosterAvailability({}, "");
	const retry = () => void board.handleRefetch();
	if (board.isError || board.incomplete) return <Unavailable retry={retry} />;
	if (board.isLoading || board.isRefetching) return <p role="status">Checking Fosters Needed…</p>;
	const item = board.combinedItems.find(row => row.type === kind && row.data.id === id);
	if (!item) return <p role="status">No separate listing on Fosters Needed.</p>;
	if (!details) return item.type === "group" ? (
		<GroupCard preview group={item.data} animalData={board.animalDataMap}
			organizationId={org} foster_visibility={item.foster_visibility} hideEmptyGroupLabel />
	) : (
		<AnimalCard preview animal={item.data} organizationId={org}
			foster_visibility={item.data.foster_visibility} hideGroupIndicator />
	);
	return (
		<div className="rounded-xl border border-[#CCDBD8] bg-white p-3 [overflow-wrap:anywhere]">
			<h3 className="text-2xl font-bold">{item.data.name?.trim() || (kind === "group" ? "Unnamed Group" : "Unnamed Animal")}</h3>
			<div className="mb-3 flex flex-wrap gap-2 text-sm font-semibold">
				{item.data.priority && <span className="text-[#703606]">High Priority</span>}
				{item.type === "animal" && <span>{formatFosterVisibility(item.data.foster_visibility)}</span>}
			</div>
			{item.type === "animal" ? <PublishedAnimal row={item.data} retry={retry} /> :
				<GroupListing org={org} group={item.data} visibility={item.foster_visibility}
					members={item.data.animal_ids.map(key => board.animalMapById.get(key)!)} />}
		</div>
	);
}

export default function FosterPreview({ kind, id }: Props) {
	const dialog = useRef<HTMLDialogElement>(null);
	const [open, setOpen] = useState(false);
	const [details, setDetails] = useState(false);
	return (
		<>
			<button type="button" aria-haspopup="dialog" className="min-h-11 rounded-lg border border-[#93AEAE] px-3 text-sm font-semibold text-[#183D47] hover:bg-[#EFF6F4]"
				onClick={() => { setDetails(false); dialog.current?.showModal(); setOpen(true); }}>
				Foster preview
			</button>
			<dialog ref={dialog} aria-label="Foster preview" onClose={() => setOpen(false)}
				className={"m-auto max-h-[90dvh] max-w-[95vw] rounded-xl bg-[#FCFAF6] px-3 pb-4 text-[#183D47] backdrop:bg-slate-950/60 " +
					(details ? "w-4xl" : "w-80")}>
				<div className="sticky top-0 z-10 flex items-center justify-between gap-2 bg-[#FCFAF6] py-2">
					<div role="group" aria-label="Preview view" className="flex rounded-lg border border-[#93AEAE]">
						{[false, true].map(detail => (
							<button key={String(detail)} type="button" aria-pressed={details === detail}
								className="min-h-11 rounded-md px-3 text-sm font-semibold aria-pressed:bg-[#183D47] aria-pressed:text-white"
								onClick={() => { setDetails(detail); dialog.current?.scrollTo(0, 0); }}>
								{detail ? "Details" : "Card"}
							</button>
						))}
					</div>
					<button className="min-h-11 px-2 text-sm underline" type="button" onClick={() => dialog.current?.close()}>Close</button>
				</div>
				{open && <PublishedListing kind={kind} id={id} details={details} />}
				<p className="mt-3 text-sm">Fosters Needed · Read-only preview. Household activity is hidden.</p>
			</dialog>
		</>
	);
}
