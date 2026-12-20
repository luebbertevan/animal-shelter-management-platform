import CapacityNote from "./CapacityNote";
import { useHouseholdCapacity } from "../../hooks/useHouseholdCapacity";
import { useState } from "react";
import { Link } from "react-router-dom";
import { useQueryClient } from "@tanstack/react-query";
import { useProtectedAuth } from "../../hooks/useProtectedAuth";
import type { FosterRequestWithDetails } from "../../lib/fosterRequestQueries";
import { refreshPlacement } from "../../lib/refreshPlacement";
import { reviewRequest } from "../../lib/fosterRequestUtils";
import { formatDateForDisplay } from "../../lib/metadataUtils";
import RequestApprovalDialog from "./RequestApprovalDialog";
import RequestDenialDialog from "./RequestDenialDialog";

interface Props {
	name: string;
	memberGroupId?: string | null;
	groupSize?: number;
	rows: FosterRequestWithDetails[];
	ready: boolean;
	busy: boolean;
	retry: () => void;
}

type Decision = { request: FosterRequestWithDetails; approve: boolean; subject: string };

export default function RequestDecisions({ name, memberGroupId, groupSize, rows, ready, busy, retry }: Props) {
	const { user, profile } = useProtectedAuth();
	const client = useQueryClient();
	const capacity = useHouseholdCapacity(ready ? rows.map(row => row.foster_profile_id) : []);
	const [draft, setDraft] = useState<Decision | null>(null);
	const [result, setResult] = useState("");
	const subject = groupSize === undefined ? name :
		`Entire group · ${name} (${groupSize} ${groupSize === 1 ? "animal" : "animals"})`;
	const current = draft && draft.subject === subject && rows.some(row =>
		row.id === draft.request.id && row.foster_profile_id === draft.request.foster_profile_id &&
		row.status === "pending" && row.organization_id === profile.organization_id);
	const Dialog = draft?.approve ? RequestApprovalDialog : RequestDenialDialog;

	async function confirm(message: string) {
		if (!draft || !current || !ready || busy) {
			throw new Error("Request changed. Close and review the latest details.");
		}
		try {
			await reviewRequest(draft.approve, draft.request, profile.organization_id, user.id, message);
			setResult(draft.approve ? "Request approved. Assignment sent in chat." : "Request denied. Notice sent in chat.");
		} finally {
			// Even a rejected decision may mean another session resolved it.
			await refreshPlacement(client, user.id, profile.organization_id, true);
		}
	}

	return (
		<div className="[overflow-wrap:anywhere]">
			{result && <p role="status" className="py-2 text-sm text-green-900">{result}</p>}
			{busy ? <p role="status">Checking pending requests…</p> : !ready ? (
				<div role="alert" className="text-sm text-amber-900">
					Pending requests could not be verified.
					<button type="button" onClick={retry} className="block min-h-11 underline">Retry pending requests</button>
				</div>
			) : rows.length > 0 && (memberGroupId ? (
				<Link className="inline-flex min-h-11 items-center text-[#183D47] underline underline-offset-2" to={`/groups/${memberGroupId}`}>
					Review pending requests for the entire group
				</Link>
			) : (
				<>
					<h3 className="mb-2 scroll-mt-20 font-semibold text-[#183D47]">Pending Requests ({rows.length})</h3>
					{rows.length > 1 && (
						<p className="mb-3 border-l-4 border-[#EAA977] pl-3 text-sm text-[#183D47]">
							Choose one home. Accepting closes all other requests for this {groupSize === undefined ? "animal" : "group"}.
						</p>
					)}
					<ul className="divide-y divide-[#D3DFDC] rounded-lg border border-[#D3DFDC] bg-[#FCFAF6]">
						{rows.map(request => (
							<li key={request.id} className="flex flex-wrap items-center gap-2 p-3">
								<div className="min-w-0 flex-[1_1_17rem]">
									<Link to={`/fosters/${request.foster_profile_id}`} className="font-medium text-[#183D47] underline underline-offset-2">
										{request.foster_name}
									</Link>
									<p className="text-xs text-gray-600">Requested {formatDateForDisplay(request.created_at)}</p>
									{request.message && <p className="mt-1 whitespace-pre-wrap text-sm">{request.message}</p>}
									<CapacityNote row={capacity.rows?.get(request.foster_profile_id)} detail offer />
								</div>
								<div className="flex w-full gap-2 sm:w-auto">
									{[true, false].map(approve => (
										<button key={String(approve)} type="button"
											onClick={() => { setResult(""); setDraft({ request, approve, subject }); }}
											className={"min-h-11 flex-1 whitespace-nowrap rounded-md px-4 text-sm font-semibold focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#183D47] " +
												(approve ? "bg-[#183D47] text-white hover:bg-[#245664]" : "border border-[#B78F81] text-[#843927] hover:bg-orange-50")}>
											{approve ? "Accept" : "Deny"}
										</button>
									))}
								</div>
							</li>
						))}
					</ul>
				</>
			))}
			{draft && (
				<Dialog onClose={() => setDraft(null)} onConfirm={confirm} fosterName={draft.request.foster_name}
					subject={draft.subject} disabled={busy || !ready || !current} />
			)}
		</div>
	);
}
