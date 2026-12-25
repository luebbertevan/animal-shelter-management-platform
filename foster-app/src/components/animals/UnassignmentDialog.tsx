import { useState, useEffect, useLayoutEffect, useRef } from "react";
import Textarea from "../ui/Textarea";
import Select from "../ui/Select";
import Toggle from "../ui/Toggle";
import type { AnimalStatus, FosterVisibility } from "../../types";
import { getFosterVisibilityFromStatus } from "../../lib/metadataUtils";
import { animalStatusDropdownOptionsStandard } from "../../lib/animalStatusOptions";

interface UnassignmentDialogProps {
	isOpen: boolean;
	error?: string | null;
	onClose: () => void;
	onConfirm: (
		newStatus: AnimalStatus,
		newVisibility: FosterVisibility,
		message: string,
		includeTag: boolean,
		notifyFoster: boolean
	) => void | Promise<void>;
	fosterName: string;
	animalOrGroupName: string;
	isGroup?: boolean;
	animalCount?: number;
	/** Optional list of animal names for nicer messaging when multiple animals are affected. */
	animalNames?: string[];
	/** Optional list of animal names when unassigning a group (animals in the group). */
	groupAnimalNames?: string[];
	hasPendingRequests?: boolean;
	checkingRequests?: boolean;
	/** When true, hide status/visibility (used when unassigning before assigning group to new foster; group form sets those). */
	reassignMode?: boolean;
	/** When true, hide status/visibility and use fixedVisibility on confirm (e.g. from group form; visibility must match group). */
	hideStatusVisibility?: boolean;
	fixedVisibility?: FosterVisibility;
}

const STATUS_OPTIONS = animalStatusDropdownOptionsStandard();

const VISIBILITY_OPTIONS: { value: FosterVisibility; label: string }[] = [
	{ value: "available_now", label: "Available Now" },
	{ value: "available_future", label: "Available Future" },
	{ value: "foster_pending", label: "Foster Pending" },
	{ value: "not_visible", label: "Not Visible" },
];

export default function UnassignmentDialog({
	isOpen,
	error,
	onClose,
	onConfirm,
	fosterName,
	animalOrGroupName,
	isGroup = false,
	animalCount,
	animalNames,
	groupAnimalNames,
	hasPendingRequests = false,
	checkingRequests = false,
	reassignMode = false,
	hideStatusVisibility = false,
	fixedVisibility = "available_now",
}: UnassignmentDialogProps) {
	const [newStatus, setNewStatus] = useState<AnimalStatus>("in_shelter");
	const [newVisibility, setNewVisibility] =
		useState<FosterVisibility>("available_now");
	const [saving, setSaving] = useState(false);
	const [message, setMessage] = useState("");
	const [includeTag, setIncludeTag] = useState(true);
	const [notifyFoster, setNotifyFoster] = useState(true);

	const formatNamesList = (names: string[]): string => {
		if (names.length === 0) return "";
		if (names.length === 1) return names[0];
		if (names.length === 2) return `${names[0]} and ${names[1]}`;
		const allButLast = names.slice(0, -1).join(", ");
		const last = names[names.length - 1];
		return `${allButLast}, and ${last}`;
	};

	const multipleAnimalNames =
		!isGroup && animalCount !== undefined && animalCount > 1 && animalNames && animalNames.length > 0
			? formatNamesList(animalNames)
			: "";

	const groupAnimalsList =
		isGroup && animalCount !== undefined && animalCount > 0 && groupAnimalNames && groupAnimalNames.length > 0
			? formatNamesList(groupAnimalNames)
			: "";

	// Generate default message template (grammatically correct, including names when available)
	let defaultMessage: string;
	if (animalCount !== undefined && animalCount > 1) {
		if (!isGroup && multipleAnimalNames) {
			defaultMessage = `Hi ${fosterName}, ${animalCount} animals, ${multipleAnimalNames}, are no longer assigned to you.`;
		} else if (isGroup && groupAnimalsList) {
			defaultMessage = `Hi ${fosterName}, ${animalCount} animals in this group, ${groupAnimalsList}, are no longer assigned to you.`;
		} else {
			defaultMessage = `Hi ${fosterName}, ${animalCount} animals are no longer assigned to you.`;
		}
	} else {
		// Single animal or generic name
		defaultMessage = `Hi ${fosterName}, ${animalOrGroupName} is no longer assigned to you.`;
	}

	// Reset to defaults when dialog closes so the next open shows defaults.
	// We do not reset on confirm so the UI doesn’t flash (notify section popping open) before close.
	useEffect(() => {
		if (!isOpen) {
			// Reset form state when dialog closes so it’s fresh on next open (not on confirm, to avoid flashing notify section open)
			setNewStatus("in_shelter");
			setNewVisibility("available_now");
			setMessage("");
			setIncludeTag(true);
			setNotifyFoster(true);
		}
	}, [isOpen]);

	const handleConfirm = async () => {
		if (saving) return;
		const userMessage = message.trim();
		const status = hideStatusVisibility ? "in_shelter" : newStatus;
		const visibility = hideStatusVisibility ? fixedVisibility : newVisibility;
		// Pass only the user-entered message (or empty) so the shared utilities
		// can apply their own default message logic for DRY behavior.
		setSaving(true);
		try {
			await onConfirm(status, visibility, userMessage, includeTag, notifyFoster);
		} finally {
			setSaving(false);
		}
	};

	const dialog = useRef<HTMLDialogElement>(null);
	const handleCancel = () => {
		if (saving) return;
		// Close before React removes the node so the browser restores focus.
		dialog.current?.close();
		onClose();
	};


	useLayoutEffect(() => {
		const node = dialog.current;
		if (!isOpen || !node) return;
		node.showModal();
		return () => node.close();
	}, [isOpen]);

	if (!isOpen) return null;
	const subject = multipleAnimalNames || animalOrGroupName;
	const showListing = !reassignMode && !hideStatusVisibility;
	return (
		<dialog ref={dialog} aria-label="Confirm unassignment"
			className="m-auto w-[calc(100%-1.5rem)] max-w-md rounded-2xl bg-white text-[#183D47] shadow-xl backdrop:bg-[#12343D]/60"
			onCancel={event => { event.preventDefault(); handleCancel(); }}
			onClick={event => { if (event.target === event.currentTarget) handleCancel(); }}>
			<div className="flex max-h-[calc(100dvh-2rem)] min-w-0 flex-col">
				<div className="shrink-0 border-b border-[#CFDED9] bg-[#FCFAF6] p-3">
					<h3 className="border-l-4 border-[#EAA977] pl-2 text-lg font-semibold">
						{reassignMode ? "Unassign before moving" : "End placement"}
					</h3>
				</div>
				<div className="min-h-0 overflow-y-auto overscroll-contain p-3">
					<fieldset disabled={saving} className="min-w-0 space-y-2 [overflow-wrap:anywhere] [&_:focus-visible]:ring-[#216960] [&_select:focus]:border-[#216960] [&_textarea:focus]:border-[#216960] [&_select]:min-h-11 [&_select]:rounded-lg [&_select]:border-[#98B4B0] [&_textarea]:rounded-lg [&_textarea]:border-[#98B4B0] [&_button[aria-checked=true]]:bg-[#216960]">
						<div>
							<p className="font-semibold">{subject}
								{isGroup && animalCount !== undefined && ` · ${animalCount} ${animalCount === 1 ? "animal" : "animals"}`}
							</p>
							{groupAnimalsList && <p className="text-sm">{groupAnimalsList}</p>}
							<p className="text-sm">Current foster · {fosterName}</p>
						</div>
						{(checkingRequests || hasPendingRequests) && (
							<p role="status" className="border-l-4 border-[#EAA977] pl-2 text-sm text-[#73512D]">
								{checkingRequests ? "Pending requests haven’t been verified." : "Check pending requests before ending this placement."}
							</p>
						)}

						{reassignMode && (
							<p className="text-sm text-gray-600">
								Then you’ll assign the group to the new foster (status and visibility are set there).
							</p>
						)}

						{/* Status and visibility (hidden in reassign mode or when hideStatusVisibility; group form sets them) */}
						{showListing && (
							<>
								<Select
									label="Set status"
									value={newStatus}
									onChange={(e) => {
										const newStatusValue = e.target.value as AnimalStatus;
										setNewStatus(newStatusValue);
										const newVisibilityValue =
											getFosterVisibilityFromStatus(newStatusValue);
										setNewVisibility(newVisibilityValue);
									}}
									options={STATUS_OPTIONS}
								/>
								<Select
									label="Visibility on Fosters Needed"
									value={newVisibility}
									onChange={(e) =>
										setNewVisibility(
											e.target.value as FosterVisibility
										)
									}
									options={VISIBILITY_OPTIONS}
								/>
							</>
						)}

						{/* Notify foster toggle – right above message input */}
						<Toggle
							label="Notify foster"
							checked={notifyFoster}
							onChange={setNotifyFoster}
						/>

						{notifyFoster && (
							<>
								{/* Message Input */}
								<div>
									<Textarea
										id="unassignment-message"
										label="Message (optional)"
										value={message}
										onChange={(e) => setMessage(e.target.value)}
										placeholder={defaultMessage}
										rows={2}
										className="w-full"
									/>
									<p className="mt-1 text-xs text-[#49686D]">Leave blank to send the standard notice.</p>
								</div>

								{/* Include Tag Toggle */}
								<Toggle
									label={`Include ${isGroup ? "link to group" : (animalCount !== undefined && animalCount > 1 ? "links to animals" : "link to animal")} in message`}
									checked={includeTag}
									onChange={setIncludeTag}
								/>
							</>
						)}
					</fieldset>
				</div>
				{error && <p role="alert" className="max-h-[18dvh] overflow-y-auto bg-red-50 px-3 py-2 text-sm text-red-800">{error}</p>}
				<div className="shrink-0 border-t border-[#CFDED9] p-3">
					{showListing && (
						<p role="status" className="mb-2 text-sm font-medium">
							{newVisibility === "available_now" ? "Lists now on Fosters Needed" :
								newVisibility === "available_future" ? "Available for future care" :
								newVisibility === "foster_pending" ? "Marks as foster pending" : "Hidden from Fosters Needed"}
							{notifyFoster ? " · Sends chat" : " · No chat"}
						</p>
					)}
					<div className="flex gap-2">
						<button type="button" disabled={saving} onClick={handleCancel}
							className="min-h-11 flex-1 rounded-lg border border-[#98B4B0] font-semibold">Cancel</button>
						<button type="button" disabled={saving} onClick={handleConfirm}
							className="min-h-11 flex-1 rounded-lg bg-[#183D47] font-semibold text-white disabled:opacity-60">
							{saving ? "Saving…" : "Confirm"}
						</button>
					</div>
				</div>
			</div>
		</dialog>
	);
}
