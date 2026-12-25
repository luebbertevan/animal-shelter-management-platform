import { Dialog, DialogPanel, DialogTitle } from "@headlessui/react";
import { useState, useSyncExternalStore } from "react";
import { Link } from "react-router-dom";
import { onlineManager } from "@tanstack/react-query";
import { XMarkIcon } from "@heroicons/react/24/outline";

const reasons = {
	offline: "Reconnect to check this request before cancelling.",
	checking: "Checking your request…",
	unverified: "Could not verify this request. Close and refresh before cancelling.",
	changed: "This request is no longer pending. Check Home for your current placements.",
};
const subscribe = (refresh: () => void) => onlineManager.subscribe(refresh);
const online = () => onlineManager.isOnline();

interface CancelRequestDialogProps {
	isOpen: boolean;
	blocked?: keyof typeof reasons;
	onClose: () => void;
	onConfirm: (message: string) => Promise<void>;
	animalOrGroupName: string;
}

export default function CancelRequestDialog({
	isOpen, blocked, onClose, onConfirm, animalOrGroupName,
}: CancelRequestDialogProps) {
	const [isCancelling, setIsCancelling] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [message, setMessage] = useState("");
	const connected = useSyncExternalStore(subscribe, online);
	const reason = connected ? blocked : "offline";
	const changed = reason === "changed";

	if (!isOpen) return null;

	const handleCancel = async () => {
		if (reason || isCancelling || !navigator.onLine) return;
		setIsCancelling(true);
		setError(null);
		try {
			await onConfirm(message);
			setMessage("");
			onClose();
		} catch {
			setError("Could not confirm cancellation. Check Home and chat before trying again.");
		} finally {
			setIsCancelling(false);
		}
	};

	const handleClose = () => {
		if (isCancelling) return;
		setError(null);
		setMessage("");
		onClose();
	};

	return (
		<Dialog open={isOpen} onClose={handleClose} className="fixed inset-0 z-50">
			<div className="fixed inset-0 bg-[#102D35]/55" aria-hidden="true" />
			<div className="fixed inset-0 flex items-center justify-center p-2 sm:p-4">
				<DialogPanel className="flex max-h-full w-full min-w-0 max-w-sm flex-col rounded-2xl bg-white text-[#183D47] shadow-xl [overflow-wrap:anywhere]">
					<div className="flex items-center justify-between pl-4 pr-1 py-1">
						<DialogTitle className="border-l-4 border-[#EAA977] pl-2 text-lg font-bold">Cancel Request</DialogTitle>
						<button type="button" aria-label="Close" onClick={handleClose} disabled={isCancelling}
							className="grid size-11 place-items-center rounded-lg hover:bg-[#EDF5F2]">
							<XMarkIcon className="size-5" />
						</button>
					</div>
					<div className="min-h-0 overflow-y-auto px-4 pb-3 text-sm">
						<p className="font-semibold text-base">{animalOrGroupName}</p>
						{reason && !isCancelling && (
							<p role="status" className="mt-2 rounded-lg bg-[#FCF4E9] p-2 text-[#803619]">{reasons[reason]}</p>
						)}
						<label htmlFor="cancel-request-message" className="mt-3 mb-1 block font-medium">
							{changed ? "Your draft" : "Message to your coordinator (optional)"}
						</label>
						<textarea id="cancel-request-message" rows={2}
							className="block w-full rounded-lg border border-[#93AEAE] px-3 py-2 text-base focus:outline-[#216960] read-only:bg-[#FCFAF6]"
							value={message} onChange={e => setMessage(e.target.value)}
							disabled={isCancelling} readOnly={changed} aria-describedby="cancel-help" />
						<p id="cancel-help" className="mt-2 text-[#49686D]">
							{changed ? "Closing discards this draft." : "Leave blank to send a standard cancellation notice in chat."}
						</p>
						{error && <p role="alert" className="mt-2 rounded-lg bg-red-50 p-2 text-red-800">{error}</p>}
					</div>
					<div className="grid shrink-0 grid-cols-2 gap-2 rounded-b-2xl bg-[#FCFAF6] p-3 text-sm font-semibold">
						{changed ? (
							<Link to="/dashboard" onClick={handleClose}
								className="grid min-h-11 place-items-center rounded-lg bg-[#183D47] text-white">View Home</Link>
						) : (
							<button type="button" onClick={handleClose} disabled={isCancelling}
								className="min-h-11 rounded-lg border border-[#93AEAE] bg-white hover:bg-[#EDF5F2] disabled:opacity-50">
								Keep Request
							</button>
						)}
						<button type="button" onClick={handleCancel} disabled={isCancelling || !!reason}
							className="min-h-11 rounded-lg bg-[#913B24] px-1 text-white hover:bg-[#752A18] disabled:bg-[#E5EAE9] disabled:text-[#49686D]">
							{isCancelling ? "Cancelling…" : "Cancel Request"}
						</button>
					</div>
				</DialogPanel>
			</div>
		</Dialog>
	);
}
