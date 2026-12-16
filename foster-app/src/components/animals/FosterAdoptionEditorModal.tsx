import { useRef, useState } from "react";
import { XMarkIcon } from "@heroicons/react/24/outline";

import type { PhotoMetadata } from "../../types";
import { supabase } from "../../lib/supabase";
import { uploadAnimalPhoto, getStoragePathFromPublicUrl } from "../../lib/photoUtils";
import { getErrorMessage, checkOfflineAndThrow } from "../../lib/errorUtils";

import { useIntakeSignal } from "../../hooks/useIntakeSignal";
import Button from "../ui/Button";
import ErrorMessage from "../ui/ErrorMessage";
import PhotoUpload from "./PhotoUpload";
import Textarea from "../ui/Textarea";
import LoadingSpinner from "../ui/LoadingSpinner";

interface FosterAdoptionEditorModalProps {
	version: string;
	onClose: () => void;

	animalId: string;
	organizationId: string;
	/** The current foster profile id (auth uid == profile id). */
	fosterProfileId: string;

	initialBio?: string | null;
	initialPhotos?: PhotoMetadata[];

	onSaved: () => void;
}

export default function FosterAdoptionEditorModal({
	version,
	onClose,
	animalId,
	organizationId,
	fosterProfileId,
	initialBio,
	initialPhotos,
	onSaved,
}: FosterAdoptionEditorModalProps) {
	const [bioDraft, setBioDraft] = useState(initialBio ?? "");
	// The parent mounts a new editor on each open. Background refreshes must
	// never replace the reviewed photos or advance the expected version.
	const [review] = useState(() => ({ version, photos: initialPhotos ?? [] }));
	const [removed, setRemoved] = useState<string[]>([]);
	const [selectedPhotos, setSelectedPhotos] = useState<File[]>([]);
	const [submitError, setSubmitError] = useState<string | null>(null);
	const [isSaving, setIsSaving] = useState(false);
	const uploads = useRef(new Map<File, string>());
	const getSignal = useIntakeSignal();

	const handleSubmit = async () => {
		if (isSaving) return;
		const signal = getSignal();
		setSubmitError(null);
		setIsSaving(true);
		try {
			checkOfflineAndThrow();
			if (!review.version) throw new Error("Reopen this animal to check the latest placement.");
			const added: string[] = [];
			for (const file of selectedPhotos) {
				let path = uploads.current.get(file);
				if (!path) {
					try {
						const url = await uploadAnimalPhoto(file, organizationId, animalId);
						path = getStoragePathFromPublicUrl(url) ?? undefined;
						if (!path) throw new Error();
						uploads.current.set(file, path);
					} catch {
						setSubmitError("Photo upload failed. Nothing was saved to the profile. Retry or remove the file.");
						return;
					}
				}
				signal?.throwIfAborted();
				added.push(path);
			}
			const { data, error } = await supabase.rpc("save_foster_materials", {
				p_id: animalId, p_org: organizationId, p_version: review.version,
				p_bio: bioDraft.trim() || null, p_remove: removed, p_add: added,
			});
			if (signal?.aborted) return;
			if (error?.code === "P0001") throw new Error(error.message);
			if (error || data !== animalId) {
				throw new Error("Could not confirm the save. Check the animal’s profile before retrying.");
			}
			onSaved();
			onClose();
		} catch (err) {
			setSubmitError(getErrorMessage(err, "Could not update adoption details."));
		} finally {
			setIsSaving(false);
		}
	};

	return (
		<div className="fixed inset-0 z-50 overflow-y-auto">
			{/* Backdrop */}
			<div
				className="fixed inset-0 bg-black/50 transition-opacity"
				onClick={isSaving ? undefined : onClose}
				aria-hidden="true"
			/>

			{/* Dialog */}
			<div className="flex min-h-full items-center justify-center p-4">
				<div role="dialog" aria-label="Adoption details" className="relative w-full max-w-md transform rounded-lg bg-white shadow-xl transition-all">
					{/* Header */}
					<div className="flex items-center justify-between border-b border-gray-200 px-4 py-3">
						<h3 className="text-lg font-semibold text-gray-900">
							Update Adoption Photos & Bio
						</h3>
						<button
							type="button" aria-label="Close"
							onClick={onClose}
							disabled={isSaving}
							className="rounded-md p-1 text-gray-400 hover:text-gray-500 focus:outline-none focus:ring-2 focus:ring-pink-500"
						>
							<XMarkIcon className="h-5 w-5" />
						</button>
					</div>

					{/* Content */}
					<div className="px-4 py-4 space-y-4">
						{submitError && <ErrorMessage>{submitError}</ErrorMessage>}
						<p className="text-sm">You can remove your own photos from this profile. Existing files are kept.</p>

						<PhotoUpload
							maxPhotos={10}
							onPhotosChange={setSelectedPhotos}
							existingPhotos={review.photos.filter(photo => !removed.includes(photo.url))}
							onRemovePhoto={url => setRemoved(previous => [...previous, url])}
							canRemoveExistingPhoto={(photo) =>
								(photo.uploaded_by ?? null) === fosterProfileId
							}
							viewOnlyHoverLabel="View-only"
							disabled={isSaving}
						/>

						<Textarea
							label="Adoption Bio"
							value={bioDraft}
							onChange={(e) => setBioDraft(e.target.value)}
							placeholder="Enter adoption bio (optional)"
							rows={4}
							disabled={isSaving}
						/>
					</div>

					{/* Footer */}
					<div className="flex justify-end gap-3 border-t border-gray-200 px-4 py-3">
						<Button
							type="button"
							variant="outline"
							onClick={onClose}
							disabled={isSaving}
						>
							Cancel
						</Button>
						<Button type="button" onClick={handleSubmit} disabled={isSaving}>
							{isSaving ? (
								<span className="inline-flex items-center gap-2">
									<LoadingSpinner message="Saving..." />
								</span>
							) : (
								"Save"
							)}
						</Button>
					</div>
				</div>
			</div>
		</div>
	);
}

