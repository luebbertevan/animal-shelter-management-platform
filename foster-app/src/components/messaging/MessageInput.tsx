import { useState, useRef, useEffect, useCallback } from "react";
import { supabase } from "../../lib/supabase";
import { useProtectedAuth } from "../../hooks/useProtectedAuth";
import { getErrorMessage } from "../../lib/errorUtils";
import {
	uploadPhoto,
	compressImage,
	PHOTO_MAX_FILE_SIZE,
	validatePhotoFile,
} from "../../lib/photoUtils";
import {
	transformTagsToLinks,
	validateTagIds,
	MAX_MESSAGE_TAGS,
} from "../../lib/messageLinkUtils";
import type { MessageTag } from "../../types";
import Button from "../ui/Button";
import LoadingSpinner from "../ui/LoadingSpinner";
import TagSelectionModal from "./TagSelectionModal";

// Maximum number of photos per message
const MAX_PHOTOS = 10;

interface SelectedPhoto {
	file: File;
	preview: string; // Object URL for preview
	id: string; // Unique ID for React key
}

interface MessageInputProps {
	conversationId: string;
	onMessageSent: () => void;
}

/**
 * Inserts message links (tags) into the message_links table
 */
async function insertMessageLinks(
	messageId: string,
	tags: MessageTag[]
): Promise<void> {
	if (tags.length === 0) return;

	// Transform tags into message_links format using utility
	const links = transformTagsToLinks(messageId, tags);

	const { error } = await supabase.from("message_links").insert(links);

	if (error) {
		throw new Error(
			getErrorMessage(
				error,
				"Failed to create message tags. Please try again."
			)
		);
	}
}

// A lost response can mean the insert committed. Reuse the primary key on
// retry and only accept a conflict after reading back this sender's draft.
async function insertMessage(row: {
	id: string;
	conversation_id: string;
	sender_id: string;
	content: string;
	photo_urls: string[] | null;
}) {
	const { error } = await supabase.from("messages").insert(row);
	if (!error) return;

	if (error.code === "23505") {
		const { data } = await supabase
			.from("messages")
			.select("id, content, photo_urls")
			.eq("id", row.id)
			.eq("conversation_id", row.conversation_id)
			.eq("sender_id", row.sender_id)
			.single();
		if (
			data?.id === row.id &&
			data.content === row.content &&
			JSON.stringify(data.photo_urls) === JSON.stringify(row.photo_urls)
		) return;
	}
	throw error;
}

export default function MessageInput({
	conversationId,
	onMessageSent,
}: MessageInputProps) {
	const { user, profile, isCoordinator } = useProtectedAuth();
	const [message, setMessage] = useState("");
	const submitting = useRef(false);
	const attempt = useRef<{ signature: string; id: string } | null>(null);
	const uploadedUrls = useRef(new Map<string, string>());
	const [preparing, setPreparing] = useState(false);
	const [sending, setSending] = useState(false);
	const [uploading, setUploading] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [selectedPhotos, setSelectedPhotos] = useState<SelectedPhoto[]>([]);
	const [photoError, setPhotoError] = useState<string | null>(null);
	const [tagError, setTagError] = useState<string | null>(null);
	const [selectedTags, setSelectedTags] = useState<MessageTag[]>([]);
	const [isTagModalOpen, setIsTagModalOpen] = useState(false);
	const textareaRef = useRef<HTMLTextAreaElement>(null);
	const fileInputRef = useRef<HTMLInputElement>(null);
	const selectedPhotosRef = useRef<SelectedPhoto[]>([]);

	// Auto-resize textarea based on content
	useEffect(() => {
		if (textareaRef.current) {
			textareaRef.current.style.height = "auto";
			textareaRef.current.style.height = `${textareaRef.current.scrollHeight}px`;
		}
	}, [message]);

	const isDisabled =
		preparing || sending ||
		(!message.trim() && selectedPhotos.length === 0 && selectedTags.length === 0);

	const handleSubmit = async (e?: React.FormEvent) => {
		e?.preventDefault();
		if (isDisabled || submitting.current) return;

		submitting.current = true;
		setSending(true);
		setError(null);
		setPhotoError(null);
		setTagError(null);

		try {
			if (selectedTags.length) {
				const validation = await validateTagIds(selectedTags, profile.organization_id);
				if (!validation.valid) {
					setTagError(validation.errors.join(", ") + ". Check the selected tags.");
					return;
				}
			}

			// Wait for every upload before unlocking retry. Keep successful URLs
			// in selection order even when uploads finish out of order.
			const photoUrls: string[] = [];
			if (selectedPhotos.length) {
				setUploading(true);
				const results = await Promise.allSettled(selectedPhotos.map(async (photo) => {
					const cached = uploadedUrls.current.get(photo.id);
					if (cached) return cached;
					const url = await uploadPhoto(photo.file, profile.organization_id, conversationId);
					uploadedUrls.current.set(photo.id, url);
					return url;
				}));
				setUploading(false);
				for (const result of results) {
					if (result.status === "rejected") {
						setError("Photo upload failed. Nothing sent. Retry to finish uploading.");
						return;
					}
					photoUrls.push(result.value);
				}
			}

			const draft = {
				conversation_id: conversationId,
				sender_id: user.id,
				content: message.trim(),
				photo_urls: photoUrls.length ? photoUrls : null,
			};
			const signature = JSON.stringify([draft, selectedTags]);
			if (attempt.current?.signature !== signature) {
				attempt.current = { signature, id: crypto.randomUUID() };
			}
			const id = attempt.current.id;
			await insertMessage({ id, ...draft });

			// A tag failure must never offer to resend an already delivered message.
			try {
				await insertMessageLinks(id, selectedTags);
			} catch {
				setTagError("Message sent, but tags couldn’t be confirmed. Check the chat.");
			}

			attempt.current = null;
			uploadedUrls.current.clear();
			setMessage("");
			selectedPhotos.forEach((photo) => URL.revokeObjectURL(photo.preview));
			setSelectedPhotos([]);
			selectedPhotosRef.current = [];
			setSelectedTags([]);
		} catch {
			setError("Couldn’t confirm delivery. Retry this draft or check the chat before editing.");
			return;
		} finally {
			submitting.current = false;
			setSending(false);
			setUploading(false);
		}
		onMessageSent();
	};

	const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
		// Leave Return to touch keyboards and active IME composition.
		if (
			e.key === "Enter" && !e.shiftKey &&
			!e.nativeEvent.isComposing && e.nativeEvent.keyCode !== 229 &&
			!window.matchMedia("(pointer: coarse)").matches
		) {
			e.preventDefault();
			handleSubmit();
		}
	};

	// Process files (shared between file input and paste). Compresses oversized files first, then validates (DRY: uses photoUtils).
	const processFiles = useCallback(
		async (files: File[]) => {
			if (preparing || submitting.current) return;
			if (selectedPhotos.length + files.length > MAX_PHOTOS) {
				setPhotoError(
					`Maximum ${MAX_PHOTOS} photos per message. Please remove some photos first.`
				);
				return;
			}

			const newPhotos: SelectedPhoto[] = [];
			const errors: string[] = [];

			setPreparing(true);
			try {
				for (const file of files) {
					// Compress first if over limit, then validate the result (same order as upload path)
					let fileToAdd = file;
					if (file.size > PHOTO_MAX_FILE_SIZE) {
						fileToAdd = await compressImage(file);
					}
					const validationError = validatePhotoFile(fileToAdd);
					if (validationError) {
						errors.push(validationError);
					} else {
						const preview = URL.createObjectURL(fileToAdd);
						newPhotos.push({
							file: fileToAdd,
							preview,
							id: crypto.randomUUID(),
						});
					}
				}
			} catch {
				newPhotos.forEach((photo) => URL.revokeObjectURL(photo.preview));
				setPhotoError("Couldn’t prepare photos. Please select them again.");
				return;
			} finally {
				setPreparing(false);
			}

			if (errors.length > 0) {
				setPhotoError(errors.join(" "));
			}

			if (newPhotos.length > 0) {
				setSelectedPhotos((prev) => {
					const updated = [...prev, ...newPhotos];
					selectedPhotosRef.current = updated;
					return updated;
				});
			}
		},
		[selectedPhotos.length, preparing]
	);

	// Handle file selection from input
	const handleFileSelect = async (e: React.ChangeEvent<HTMLInputElement>) => {
		const files = e.target.files;
		if (!files || files.length === 0) return;

		setPhotoError(null);
		await processFiles(Array.from(files));

		// Reset file input to allow selecting the same file again
		if (fileInputRef.current) {
			fileInputRef.current.value = "";
		}
	};

	// Handle paste event for photos
	useEffect(() => {
		const handlePaste = async (e: Event) => {
			// Only handle if not already at max photos
			if (selectedPhotos.length >= MAX_PHOTOS) return;

			const clipboardEvent = e as ClipboardEvent;
			const items = clipboardEvent.clipboardData?.items;
			if (!items) return;

			const imageFiles: File[] = [];

			// Extract image files from clipboard
			for (let i = 0; i < items.length; i++) {
				const item = items[i];
				if (item.type.indexOf("image") !== -1) {
					const file = item.getAsFile();
					if (file) {
						imageFiles.push(file);
					}
				}
			}

			if (imageFiles.length === 0) return;

			// Prevent default paste behavior for images
			clipboardEvent.preventDefault();
			setPhotoError(null);
			await processFiles(imageFiles);
		};

		// Attach to the form container
		const formElement =
			textareaRef.current?.closest("form") || textareaRef.current;
		if (formElement) {
			formElement.addEventListener("paste", handlePaste);
			return () => {
				formElement.removeEventListener("paste", handlePaste);
			};
		}
	}, [selectedPhotos.length, processFiles]);

	// Remove photo from selection
	const handleRemovePhoto = (photoId: string) => {
		uploadedUrls.current.delete(photoId);
		setError(null);
		setSelectedPhotos((prev) => {
			const photo = prev.find((p) => p.id === photoId);
			if (photo) {
				// Revoke object URL to free memory
				URL.revokeObjectURL(photo.preview);
			}
			const updated = prev.filter((p) => p.id !== photoId);
			selectedPhotosRef.current = updated;
			return updated;
		});
	};

	// Clean up object URLs when component unmounts
	useEffect(() => {
		return () => {
			// Clean up all object URLs on unmount using ref
			selectedPhotosRef.current.forEach((photo) => {
				URL.revokeObjectURL(photo.preview);
			});
		};
	}, []); // Only run on unmount

	const handlePhotoButtonClick = () => {
		fileInputRef.current?.click();
	};

	const handleTagSelect = (tag: MessageTag) => {
		// Check max tags limit
		if (selectedTags.length >= MAX_MESSAGE_TAGS) {
			alert(`Maximum ${MAX_MESSAGE_TAGS} tags per message. Please remove a tag first.`);
			return;
		}

		// Check if already selected
		const isAlreadySelected = selectedTags.some(
			(t) => t.type === tag.type && t.id === tag.id
		);
		if (isAlreadySelected) {
			return;
		}

		setError(null);
		setSelectedTags([...selectedTags, tag]);
	};

	const handleRemoveTag = (tagToRemove: MessageTag) => {
		setError(null);
		setSelectedTags(selectedTags.filter(
			(tag) => !(tag.type === tagToRemove.type && tag.id === tagToRemove.id)
		));
	};

	return (
		<div className="bg-white border-t border-gray-200 p-1.5 pb-[max(0.375rem,env(safe-area-inset-bottom))]">
			<div className="max-h-[30dvh] overflow-y-auto [overflow-wrap:anywhere]">
				{photoError && (
					<div role="alert" className="mb-2 p-2 bg-red-50 border border-red-200 rounded text-red-600 text-sm">
						{photoError}
					</div>
				)}
				{tagError && (
					<div role="alert" className="mb-2 p-2 bg-yellow-50 border border-yellow-200 rounded text-yellow-700 text-sm">
						{tagError}
					</div>
				)}
				{uploading && (
					<div role="status" className="mb-2 p-2 bg-blue-50 border border-blue-200 rounded text-blue-600 text-sm flex items-center gap-2">
						<LoadingSpinner />
						<span>Uploading photos...</span>
					</div>
				)}

				{/* Selected tags chips */}
				{selectedTags.length > 0 && (
					<div className="mb-3">
						<div className="flex flex-wrap gap-2">
							{selectedTags.map((tag, index) => (
								<div
									key={`${tag.type}-${tag.id}-${index}`}
									className="inline-flex max-w-full items-center gap-1 px-3 py-1 bg-pink-100 text-pink-800 rounded-full text-sm"
								>
									<span className="truncate">@{tag.name}</span>
									<button
										type="button"
										disabled={sending}
										onClick={() => handleRemoveTag(tag)}
										className="ml-1 shrink-0 size-8 text-pink-600 hover:text-pink-800 font-bold"
										aria-label={`Remove ${tag.name} tag`}
									>
										×
									</button>
								</div>
							))}
						</div>
					</div>
				)}

				{/* Photo previews */}
				{selectedPhotos.length > 0 && (
					<div className="mb-3">
						<div className="flex items-center justify-between mb-2">
							<p className="text-sm text-gray-600">
								{selectedPhotos.length} photo
								{selectedPhotos.length !== 1 ? "s" : ""} selected
							</p>
						</div>
						<div className="flex gap-3 overflow-x-auto p-2">
							{selectedPhotos.map((photo) => (
								<div key={photo.id} className="relative shrink-0">
									<img
										src={photo.preview}
										alt={photo.file.name}
										loading="lazy"
										className="size-16 object-cover rounded border border-gray-300"
									/>
									<button
										type="button"
										disabled={sending}
										onClick={() => handleRemovePhoto(photo.id)}
										className="absolute -top-2 -right-2 bg-red-500 text-white rounded-full size-8 flex items-center justify-center text-xs font-bold hover:bg-red-600 transition-colors"
										aria-label={`Remove ${photo.file.name}`}
									>
										×
									</button>
								</div>
							))}
						</div>
					</div>
				)}
			</div>
			{error && (
				<div role="alert" className="mb-2 p-2 bg-red-50 border border-red-200 rounded text-red-600 text-sm">
					{error}
				</div>
			)}
			<form onSubmit={handleSubmit} className="flex gap-1 items-end">
				{/* Hidden file input */}
				<input
					ref={fileInputRef}
					type="file"
					accept="image/jpeg,image/jpg,image/png,image/webp"
					multiple
					onChange={handleFileSelect}
					className="hidden"
				/>

				{/* Photo button */}
				<button
					type="button"
					onClick={handlePhotoButtonClick}
					disabled={sending || preparing || selectedPhotos.length >= MAX_PHOTOS}
					className="shrink-0 size-11 grid place-items-center text-gray-600 hover:text-pink-500 disabled:text-gray-300 disabled:cursor-not-allowed transition-colors"
					aria-label="Add photos"
					title="Add photos"
				>
					<svg
						xmlns="http://www.w3.org/2000/svg"
						className="h-6 w-6"
						fill="none"
						viewBox="0 0 24 24"
						stroke="currentColor"
					>
						<path
							strokeLinecap="round"
							strokeLinejoin="round"
							strokeWidth={2}
							d="M4 16l4.586-4.586a2 2 0 012.828 0L16 16m-2-2l1.586-1.586a2 2 0 012.828 0L20 14m-6-6h.01M6 20h12a2 2 0 002-2V6a2 2 0 00-2-2H6a2 2 0 00-2 2v12a2 2 0 002 2z"
						/>
					</svg>
				</button>

				{/* Tag button - only visible for coordinators */}
				{isCoordinator && (
					<button
						type="button"
						onClick={() => setIsTagModalOpen(true)}
						disabled={sending || selectedTags.length >= MAX_MESSAGE_TAGS}
						className="shrink-0 size-11 grid place-items-center text-gray-600 hover:text-pink-500 disabled:text-gray-300 disabled:cursor-not-allowed transition-colors"
						aria-label="Tag animal or group"
						title="Tag animal or group"
					>
						<svg
							xmlns="http://www.w3.org/2000/svg"
							className="h-6 w-6"
							fill="none"
							viewBox="0 0 24 24"
							stroke="currentColor"
						>
							<path
								strokeLinecap="round"
								strokeLinejoin="round"
								strokeWidth={2}
								d="M7 7h.01M7 3h5c.512 0 1.024.195 1.414.586l7 7a2 2 0 010 2.828l-7 7a2 2 0 01-2.828 0l-7-7A1.994 1.994 0 013 12V7a4 4 0 014-4z"
							/>
						</svg>
					</button>
				)}

				<textarea
					ref={textareaRef}
					value={message}
					aria-label="Message"
					placeholder="Message"
					onChange={(e) => {
						setMessage(e.target.value);
						setError(null);
					}}
					onKeyDown={handleKeyDown}
					disabled={sending}
					rows={1}
					className="flex-1 min-w-0 px-3 py-2 border border-gray-300 rounded-md focus:outline-none focus:ring-2 focus:ring-pink-500 focus:border-pink-500 disabled:bg-gray-100 disabled:cursor-not-allowed resize-none overflow-y-auto bg-white hide-scrollbar text-gray-900"
					style={{
						minHeight: "44px",
						maxHeight: "max(44px, min(20dvh, 120px))",
						scrollbarWidth: "none",
						msOverflowStyle: "none",
					}}
				/>
				<Button
					type="submit"
					disabled={isDisabled}
					fullWidth={false}
					className="min-h-11 shrink-0 px-3! bg-pink-700! disabled:bg-gray-500!"
				>
					{preparing ? "Wait…" : sending ? "Sending…" : error ? "Retry" : "Send"}
				</Button>
			</form>

			{/* Tag Selection Modal */}
			{isCoordinator && (
				<TagSelectionModal
					isOpen={isTagModalOpen}
					onClose={() => setIsTagModalOpen(false)}
					onSelect={handleTagSelect}
					selectedTags={selectedTags}
					maxTags={MAX_MESSAGE_TAGS}
				/>
			)}
		</div>
	);
}
