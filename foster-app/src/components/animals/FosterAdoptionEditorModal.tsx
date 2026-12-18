import { useLayoutEffect, useRef, useState } from "react";
import { XMarkIcon } from "@heroicons/react/24/outline";
import type { PhotoMetadata } from "../../types";
import { supabase } from "../../lib/supabase";
import { uploadAnimalPhoto, getStoragePathFromPublicUrl } from "../../lib/photoUtils";
import { getErrorMessage, checkOfflineAndThrow } from "../../lib/errorUtils";
import { adoptionState, type AdoptionChanges, type AdoptionRow } from "../../lib/adoptionReceipt";
import { useIntakeSignal } from "../../hooks/useIntakeSignal";
import Button from "../ui/Button";
import ErrorMessage from "../ui/ErrorMessage";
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
		updated_at: version, photos: initialPhotos ?? [],
	}));
	const [removed, setRemoved] = useState<string[]>([]);
	const [selectedPhotos, setSelectedPhotos] = useState<File[]>([]);
	const [submitError, setSubmitError] = useState<string | null>(null);
	const [isSaving, setIsSaving] = useState(false);
	const [pending, setPending] = useState<AdoptionChanges | null>(null);
	const [stale, setStale] = useState(false);
	const uploads = useRef(new Map<File, string>());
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
		setSubmitError("Animal or placement changed. Copy your draft before closing, then review the latest details.");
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

	async function handleSubmit() {
		if (isSaving || stale) return;
		const signal = getSignal();
		setSubmitError(null);
		setIsSaving(true);
		try {
			checkOfflineAndThrow();
			if (pending) {
				await checkProfile(signal, pending);
				return;
			}
			if (!review.updated_at || review.updated_at !== version) return placementChanged();
			const added: string[] = [];
			for (const file of selectedPhotos) {
				let path = uploads.current.get(file);
				if (!path) {
					// Don't start a new upload for an outdated placement. The
					// RPC still locks and checks the animal at commit time.
					if (!(await checkProfile(signal)) || signal?.aborted) return;
					try {
						const url = await uploadAnimalPhoto(file, organizationId, animalId, signal);
						path = getStoragePathFromPublicUrl(url) ?? undefined;
						if (!path) throw new Error();
						uploads.current.set(file, path);
					} catch {
						setSubmitError("Photo upload failed. The profile is unchanged. Retry or remove the file.");
						return;
					}
				}
				if (signal?.aborted) return;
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
				throw new Error(error.message);
			}
			if (error || data !== animalId) {
				setPending(changes);
				await checkProfile(signal, changes);
				return;
			}
			close(true);
		} catch (err) {
			setSubmitError(getErrorMessage(err, "Could not update adoption details."));
		} finally {
			setIsSaving(false);
		}
	}

	return (
		<dialog ref={dialog} aria-label="Adoption details" className="m-auto w-[calc(100%-1.5rem)] max-w-md rounded-xl bg-white shadow-xl backdrop:bg-black/50"
			onCancel={event => {
				event.preventDefault();
				if (!isSaving) close();
			}}>
			<div className="flex max-h-[90dvh] flex-col">
				<div className="flex shrink-0 items-center justify-between gap-2 border-b border-gray-200 pl-4 pr-2 py-2">
					<h3 className="text-lg font-semibold text-gray-900">Update Adoption Photos &amp; Bio</h3>
					<button type="button" aria-label="Close" onClick={() => close()} disabled={isSaving}
						className="grid size-11 shrink-0 place-items-center rounded-md text-gray-600 focus-visible:ring-2 focus-visible:ring-pink-500">
						<XMarkIcon className="h-5 w-5" />
					</button>
				</div>
				<div className="min-h-0 space-y-4 overflow-y-auto overscroll-contain p-4">
					<p className="text-sm">You can remove your own photos from this profile. Existing files are kept.</p>
					<PhotoUpload
						maxPhotos={10}
						onPhotosChange={setSelectedPhotos}
						existingPhotos={review.photos.filter(photo => !removed.includes(photo.url))}
						onRemovePhoto={url => setRemoved(previous => [...previous, url])}
						canRemoveExistingPhoto={photo => photo.uploaded_by === fosterProfileId}
						viewOnlyHoverLabel="View-only"
						disabled={locked}
					/>
					<Textarea label="Adoption Bio" value={bioDraft} onChange={e => setBioDraft(e.target.value)}
						placeholder="Enter adoption bio (optional)" rows={4} readOnly={locked} />
				</div>
				<div className="shrink-0 space-y-2 border-t border-gray-200 px-4 py-3">
					{submitError && <div role="alert" className="max-h-[22dvh] overflow-y-auto"><ErrorMessage>{submitError}</ErrorMessage></div>}
					<div className="flex gap-3">
						<Button type="button" className="min-h-11" variant="outline" onClick={() => close()} disabled={isSaving}>
							{stale || pending ? "Close editor" : "Cancel"}
						</Button>
						{!stale && (
							<Button type="button" className="min-h-11" onClick={handleSubmit} disabled={isSaving}>
								{pending ? (isSaving ? "Checking…" : "Check save") : isSaving ? "Saving…" : "Save"}
							</Button>
						)}
					</div>
				</div>
			</div>
		</dialog>
	);
}
