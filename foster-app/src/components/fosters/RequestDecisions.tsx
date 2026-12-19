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
				<Link className="inline-flex min-h-11 items-center text-pink-800 underline" to={`/groups/${memberGroupId}`}>
					Review pending requests for the entire group
				</Link>
			) : (
				<>
					<h3 className="mb-2 font-medium">Pending Requests ({rows.length})</h3>
					<ul className="space-y-2">
						{rows.map(request => (
							<li key={request.id} className="rounded border border-gray-200 p-3">
								<Link to={`/fosters/${request.foster_profile_id}`} className="font-medium text-pink-800 underline">
									{request.foster_name}
								</Link>
								<p className="text-sm text-gray-600">Requested {formatDateForDisplay(request.created_at)}</p>
								{request.message && <p className="mt-2 whitespace-pre-wrap">{request.message}</p>}
								<div className="mt-3 flex flex-wrap gap-2">
									{[true, false].map(approve => (
										<button key={String(approve)} type="button"
											onClick={() => { setResult(""); setDraft({ request, approve, subject }); }}
											className={"min-h-11 flex-1 rounded px-3 text-sm font-medium text-white " +
												(approve ? "bg-green-800" : "bg-red-800")}>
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
