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
		<Dialog open onClose={() => { if (!saving) onClose(); }} className="relative z-50">
			<div className="fixed inset-0 bg-black/50" aria-hidden="true" />
			<div className="fixed inset-0 overflow-y-auto">
				<div className="flex min-h-full items-center justify-center p-3">
					<DialogPanel className="min-w-0 w-full max-w-md space-y-3 rounded-lg bg-white p-4 text-gray-900 shadow-xl [overflow-wrap:anywhere]">
						<DialogTitle className="text-lg font-semibold">{action}</DialogTitle>
						<p className="font-medium">{subject}</p>
						<p>Requested by {fosterName}</p>
						<p className="text-sm text-gray-700">{explanation}</p>
						<Textarea id={approve ? "approval-message" : "denial-message"} label="Message (optional)"
							value={message} onChange={event => setMessage(event.target.value)} rows={3} disabled={saving} />
						{(error || (disabled && !saving)) && (
							<p role="alert" className="text-sm text-red-800">
								{error || "Request unavailable or changed. Close and review the latest details."}
							</p>
						)}
						<div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
							<Button type="button" className="min-h-11" variant="secondary" onClick={onClose} disabled={saving}>Cancel</Button>
							<Button type="button" className="min-h-11" onClick={submit} disabled={saving || disabled}>
								{saving ? "Checking decision…" : action}
							</Button>
						</div>
					</DialogPanel>
				</div>
			</div>
		</Dialog>
	);
}
