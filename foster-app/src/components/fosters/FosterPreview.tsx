import { useRef, useState } from "react";
import { useFosterAvailability } from "../../hooks/useFosterAvailability";
import { useProtectedAuth } from "../../hooks/useProtectedAuth";
import AnimalCard from "../animals/AnimalCard";
import GroupCard from "../animals/GroupCard";

interface Props {
	kind: "group" | "animal";
	id: string;
}

// Only mount the board query when the dialog is open. Do not take the staff
// record, request list or a household identity as inputs to this view.
function PublishedCard({ kind, id }: Props) {
	const { profile } = useProtectedAuth();
	const board = useFosterAvailability({}, "");
	if (board.isError || board.incomplete) {
		return (
			<div role="alert">
				<p>Couldn’t verify this listing.</p>
				<button type="button" className="min-h-11 underline" onClick={() => void board.handleRefetch()}>Try again</button>
			</div>
		);
	}
	if (board.isLoading || board.isRefetching) return <p role="status">Checking Fosters Needed…</p>;
	const item = board.combinedItems.find(row => row.type === kind && row.data.id === id);
	if (!item) return <p role="status">No separate listing on Fosters Needed.</p>;
	return item.type === "group" ? (
		<GroupCard preview group={item.data} animalData={board.animalDataMap}
			organizationId={profile.organization_id} foster_visibility={item.foster_visibility} hideEmptyGroupLabel />
	) : (
		<AnimalCard preview animal={item.data} organizationId={profile.organization_id}
			foster_visibility={item.data.foster_visibility} hideGroupIndicator />
	);
}

export default function FosterPreview({ kind, id }: Props) {
	const dialog = useRef<HTMLDialogElement>(null);
	const [open, setOpen] = useState(false);
	return (
		<>
			<button type="button" aria-haspopup="dialog" className="min-h-11 rounded-lg border border-[#93AEAE] px-3 text-sm font-semibold text-[#183D47] hover:bg-[#EFF6F4]"
				onClick={() => { dialog.current?.showModal(); setOpen(true); }}>
				Foster preview
			</button>
			<dialog ref={dialog} aria-label="Foster preview" onClose={() => setOpen(false)}
				className="m-auto max-h-[90dvh] w-80 max-w-[95vw] rounded-xl bg-[#FCFAF6] px-3 pb-4 text-[#183D47] backdrop:bg-slate-950/60">
				<div className="sticky top-0 z-10 flex items-center justify-between bg-[#FCFAF6] py-1">
					<h2 className="border-l-4 border-[#EAA977] pl-2 font-bold">Fosters Needed</h2>
					<button className="min-h-11 px-2 text-sm underline" type="button" onClick={() => dialog.current?.close()}>Close</button>
				</div>
				{open && <PublishedCard kind={kind} id={id} />}
				<p className="mt-3 text-sm">This is the card a foster sees before offering. Household activity is hidden.</p>
			</dialog>
		</>
	);
}
