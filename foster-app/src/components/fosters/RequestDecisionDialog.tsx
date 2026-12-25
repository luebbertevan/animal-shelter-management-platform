import { useState } from "react";
import { Dialog, DialogPanel, DialogTitle } from "@headlessui/react";
import Button from "../ui/Button";
import Textarea from "../ui/Textarea";

export interface DecisionProps {
	onClose: () => void;
	onConfirm: (message: string) => Promise<void>;
	fosterName: string;
	subject: string;
	disabled: boolean;
}

export default function RequestDecisionDialog({
	onClose, onConfirm, fosterName, subject, disabled, approve, explanation,
}: DecisionProps & { approve: boolean; explanation: string }) {
	const [message, setMessage] = useState("");
	const [saving, setSaving] = useState(false);
	const [error, setError] = useState("");
	const action = approve ? "Approve Request" : "Deny Request";

	async function submit() {
		if (saving || disabled) return;
		setSaving(true);
		setError("");
		try {
			await onConfirm(message);
			onClose();
		} catch (err) {
			setError(err instanceof Error ? err.message : "Check the request and chat before retrying.");
			setSaving(false);
		}
	}

	return (
		<Dialog open onClose={() => { if (!saving) onClose(); }} className="fixed inset-0 z-50">
			<div className="absolute inset-0 bg-[#12343D]/60" aria-hidden="true" />
			<div className="absolute inset-0 flex items-center justify-center p-2">
				<DialogPanel className="flex max-h-full w-full min-w-0 max-w-md flex-col overflow-hidden rounded-2xl bg-white text-[#183D47] shadow-xl [overflow-wrap:anywhere]">
					<DialogTitle className="m-3 mb-1 shrink-0 border-l-4 border-[#EAA977] pl-2 text-lg font-semibold">{action}</DialogTitle>
					<div className="min-h-0 space-y-2 overflow-y-auto px-3 py-2">
						<p className="font-semibold">{subject}</p>
						<p className="text-sm">Requested by {fosterName}</p>
						<p className="text-sm text-gray-700">{explanation}</p>
						<Textarea id={approve ? "approval-message" : "denial-message"} label="Message (optional)"
							className="block border-[#769592]! text-base focus:border-[#183D47]! focus:ring-[#183D47]!"
							value={message} onChange={event => setMessage(event.target.value)} rows={2} disabled={saving} />
					</div>
					<div className="shrink-0 space-y-2 border-t border-[#E4DDD0] bg-[#FCFAF6] p-3">
						{(error || (disabled && !saving)) && (
							<p role="alert" className="max-h-[20dvh] overflow-y-auto text-sm text-red-800">
								{error || "Request unavailable or changed. Close and review the latest details."}
							</p>
						)}
						<div className="grid grid-cols-[auto_minmax(0,1fr)] gap-2">
							<Button type="button" className="min-h-11 text-sm" variant="outline" onClick={onClose} disabled={saving}>Cancel</Button>
							<Button type="button" className={approve ? "min-h-11 text-sm" : "min-h-11 bg-[#873E28]! text-sm hover:bg-[#69301E]! disabled:bg-[#815E54]!"}
								onClick={submit} disabled={saving || disabled}>
								{saving ? "Checking decision…" : action}
							</Button>
						</div>
					</div>
				</DialogPanel>
			</div>
		</Dialog>
	);
}
