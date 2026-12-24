import { useLayoutEffect, useRef, useState } from "react";
import { XMarkIcon } from "@heroicons/react/24/outline";
import type { PhotoMetadata } from "../../types";
import { supabase } from "../../lib/supabase";
import { prepareAnimalPhoto, sendAnimalPhoto, type AnimalPhotoUpload } from "../../lib/photoUtils";
import { checkOfflineAndThrow } from "../../lib/errorUtils";
import { adoptionState, uploadReceipt, type AdoptionChanges, type AdoptionRow } from "../../lib/adoptionReceipt";
import { useIntakeSignal } from "../../hooks/useIntakeSignal";
import Button from "../ui/Button";
import PhotoUpload from "./PhotoUpload";
import Textarea from "../ui/Textarea";

interface FosterAdoptionEditorModalProps {
	version: string;
	onClose: () => void;
	animalId: string;
	organizationId: string;
	fosterProfileId: string;
	initialBio?: string | null;
	initialPhotos?: PhotoMetadata[];
	onRefresh: () => void;
}

export default function FosterAdoptionEditorModal({
	version, onClose, animalId, organizationId, fosterProfileId, initialBio, initialPhotos, onRefresh,
}: FosterAdoptionEditorModalProps) {
	const [bioDraft, setBioDraft] = useState(initialBio ?? "");
	// Background refreshes must never advance the reviewed version.
	const [review] = useState(() => ({
		id: animalId, organization_id: organizationId, current_foster_id: fosterProfileId,
		updated_at: version, bio: initialBio ?? "", photos: initialPhotos ?? [],
	}));
	const [removed, setRemoved] = useState<string[]>([]);
	const [selectedPhotos, setSelectedPhotos] = useState<File[]>([]);
	const [submitError, setSubmitError] = useState<string | null>(null);
	const [isSaving, setIsSaving] = useState(false);
	const [pending, setPending] = useState<AdoptionChanges | null>(null);
	const [stale, setStale] = useState(false);
	const [uploads, setUploads] = useState(new Map<File, string>());
	const prepared = useRef(new WeakMap<File, AnimalPhotoUpload>());
	const [checking, setChecking] = useState<File | null>(null);
	const [uncertain, setUncertain] = useState<File | null>(null);
	const checkOnly = uncertain && selectedPhotos.includes(uncertain) && !stale ? uncertain : null;
	const [sending, setSending] = useState<File | null>(null);
	const [failed, setFailed] = useState<File | null>(null);
	const failedIndex = failed ? selectedPhotos.indexOf(failed) : -1;
	const hasDraft = !!bioDraft.trim() && bioDraft !== review.bio;
	const getSignal = useIntakeSignal();
	const dialog = useRef<HTMLDialogElement>(null);
	const locked = isSaving || stale || !!pending;

	useLayoutEffect(() => {
		const element = dialog.current!;
		element.showModal();
		return () => element.close();
	}, []);

	function close(refresh = false) {
		if (refresh || pending || stale) onRefresh();
		onClose();
	}

	function placementChanged() {
		setStale(true);
		setSubmitError(hasDraft
			? "Animal or placement changed. Copy your draft before closing."
			: "Animal or placement changed. Close to review the latest details.");
	}

	async function checkProfile(signal: AbortSignal | undefined, changes?: AdoptionChanges) {
		const scope = "id,organization_id,current_foster_id,archived_at,updated_at";
		const { data, error } = await supabase.from("animals")
			.select(changes ? scope + ",bio,photos" : scope)
			.eq("id", review.id).eq("organization_id", review.organization_id)
			.eq("current_foster_id", review.current_foster_id).is("archived_at", null)
			.maybeSingle<AdoptionRow>();
		if (signal?.aborted) return;
		if (error) {
			setSubmitError(changes
				? "Could not confirm the save. Check again when connected. Checking will not resend your changes."
				: "Could not verify this placement. Try again before uploading.");
			return;
		}
		switch (adoptionState(data, review, changes)) {
			case "changed":
				placementChanged();
				return;
			case "saved":
				close(true);
				return;
			case "original":
				if (!changes) return true;
				setPending(null);
				setSubmitError("The profile still shows the previous version. Review your draft and retry.");
		}
	}

	async function verifyPhoto(file: File, path: string, signal?: AbortSignal) {
		setChecking(file);
		try {
			const { data, error } = await supabase.rpc("foster_upload_receipt", {
				p_id: review.id, p_org: review.organization_id, p_version: review.updated_at, p_path: path,
			});
			if (signal?.aborted) return false;
			const result = uploadReceipt(path, data, error);
			setUncertain(result === "unknown" ? file : null);
			if (result === "changed") placementChanged();
			if (result === "missing") setFailed(file);
			return result === "ready";
		} catch {
			setUncertain(file);
			return false;
		} finally {
			setChecking(null);
		}
	}

	async function uploadPhoto(file: File, signal?: AbortSignal) {
		if (!(await checkProfile(signal)) || signal?.aborted) return;
		let upload = prepared.current.get(file);
		if (checkOnly) {
			// A manual check never posts a file or changes the profile.
			if (!upload || !await verifyPhoto(file, upload.storagePath, signal)) return;
		} else {
			setSending(file);
			try {
				upload ??= await prepareAnimalPhoto(file, review.organization_id, review.id, signal);
				if (signal?.aborted) return;
				prepared.current.set(file, upload);
				const { data, error } = await sendAnimalPhoto(upload);
				if (error || data?.path !== upload.storagePath) throw new Error();
			} catch {
				if (signal?.aborted) return;
				if (!upload) {
					setFailed(file);
					return;
				}
				if (!await verifyPhoto(file, upload.storagePath, signal)) return;
			} finally {
				setSending(null);
			}
		}
		const path = upload.storagePath;
		setUploads(previous => new Map(previous).set(file, path));
		return path;
	}

	async function handleSubmit() {
		if (isSaving || stale) return;
		const signal = getSignal();
		setSubmitError(null);
		setFailed(null);
		setIsSaving(true);
		try {
			checkOfflineAndThrow();
			if (pending) {
				await checkProfile(signal, pending);
				return;
			}
			if (!review.updated_at || review.updated_at !== version) return placementChanged();
			if (checkOnly) {
				await uploadPhoto(checkOnly, signal);
				return;
			}
			const added: string[] = [];
			for (const file of selectedPhotos) {
				const path = uploads.get(file) ?? await uploadPhoto(file, signal);
				if (!path || signal?.aborted) return;
				added.push(path);
			}
			const changes = { bio: bioDraft.trim() || null, remove: removed, add: added };
			const { data, error } = await supabase.rpc("save_foster_materials", {
				p_id: animalId, p_org: organizationId, p_version: review.updated_at,
				p_bio: changes.bio, p_remove: removed, p_add: added,
			});
			if (signal?.aborted) return;
			if (error?.code === "P0001") {
				if (error.message?.startsWith("Animal or placement changed")) return placementChanged();
				setSubmitError("Could not save these changes. Review the photos and try again.");
				return;
			}
			if (error || data !== animalId) {
				setPending(changes);
				await checkProfile(signal, changes);
				return;
			}
			close(true);
		} catch {
			setSubmitError("Could not update adoption details. Check your connection and try again.");
		} finally {
			setIsSaving(false);
		}
	}

	return (
		<dialog ref={dialog} aria-label="Adoption details" className="m-auto w-[calc(100%-1.5rem)] max-w-md rounded-2xl bg-white text-[#183D47] shadow-xl backdrop:bg-[#12343D]/60"
			onCancel={event => {
				event.preventDefault();
				if (!isSaving) close();
			}}>
			<div className="flex max-h-[90dvh] flex-col">
				<div className="flex shrink-0 items-center justify-between gap-2 border-b border-[#CFDED9] bg-[#FCFAF6] pl-3 pr-2 py-1.5">
					<h3 className="border-l-4 border-[#EAA977] pl-2 text-lg font-semibold">Adoption details</h3>
					<button type="button" aria-label="Close" onClick={() => close()} disabled={isSaving}
						className="grid size-11 shrink-0 place-items-center rounded-md text-[#335861] focus-visible:ring-2 focus-visible:ring-[#216960]">
						<XMarkIcon className="h-5 w-5" />
					</button>
				</div>
				<div className="min-h-0 space-y-2.5 overflow-y-auto overscroll-contain p-3">
					{!stale && (
						<>
							<p className="text-sm text-[#49686D]">Removed photos stay on file.</p>
							<PhotoUpload
								maxPhotos={10}
								onPhotosChange={setSelectedPhotos}
								existingPhotos={review.photos.filter(photo => !removed.includes(photo.url))}
								onRemovePhoto={url => setRemoved(previous => [...previous, url])}
								canRemoveExistingPhoto={photo => photo.uploaded_by === fosterProfileId}
								uploadStatus={file => file === checking ? "Checking" : file === checkOnly ? "Check" :
									file === sending ? "Sending" : file === failed ? "Retry" :
									uploads.has(file) ? "Ready" : undefined}
								viewOnlyHoverLabel="View only"
								disabled={locked}
							/>
						</>
					)}
					{(!stale || hasDraft) && (
						<Textarea id="adoption-bio" label="Adoption Bio" value={bioDraft} onChange={e => setBioDraft(e.target.value)}
							className="block border-[#96B1AE]! focus:ring-[#216960]! focus:border-[#216960]!"
							placeholder="What makes this animal special?" rows={stale ? 5 : 3} readOnly={locked} />
					)}
				</div>
				<div className="shrink-0 space-y-2 border-t border-[#CFDED9] px-3 py-2">
					{(submitError || failedIndex >= 0 || checkOnly) && (
						<p role="alert" className="max-h-[22dvh] overflow-y-auto rounded-lg bg-[#FCF4E9] p-2 text-sm text-[#803619]">
							{submitError ?? (checkOnly ? "Upload unconfirmed. Check the photo before saving." : `Photo upload failed (${failedIndex + 1} of ${selectedPhotos.length} new). Profile unchanged. Save to retry.`)}
						</p>
					)}
					<div className="flex gap-3">
						<Button type="button" className="min-h-11" variant="outline" onClick={() => close()} disabled={isSaving}>
							{stale || pending ? "Close editor" : "Cancel"}
						</Button>
						{stale && hasDraft && (
							<Button type="button" className="min-h-11" onClick={() => {
								const field = dialog.current?.querySelector("textarea");
								field?.focus();
								field?.select();
							}}>Select bio</Button>
						)}
						{!stale && (
							<Button type="button" className="min-h-11" onClick={handleSubmit} disabled={isSaving}>
								{isSaving ? (pending || checking || checkOnly ? "Checking…" : "Saving…") :
									pending ? "Check save" : checkOnly ? "Check photo" : "Save"}
							</Button>
						)}
					</div>
				</div>
			</div>
		</dialog>
	);
}
