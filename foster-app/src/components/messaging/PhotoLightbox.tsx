import { useEffect, useState, useCallback, useRef } from "react";
import RecordPhoto from "../animals/RecordPhoto";
import type { PhotoMetadata } from "../../types";
import { formatDateForDisplay } from "../../lib/metadataUtils";
import { fetchFosterById } from "../../lib/fosterQueries";

interface PhotoLightboxProps {
	photos: string[];
	initialIndex: number;
	isOpen: boolean;
	onClose: () => void;
	photoMetadata?: PhotoMetadata[];
	/** When true, show uploader/date overlay for coordinator UX. */
	showUploaderMetadata?: boolean;
	organizationId?: string;
}

export default function PhotoLightbox({
	photos,
	initialIndex,
	isOpen,
	onClose,
	photoMetadata,
	showUploaderMetadata = false,
	organizationId,
}: PhotoLightboxProps) {
	// Initialize state from props. When key prop changes in parent, component remounts with new initialIndex
	const [currentIndex, setCurrentIndex] = useState(initialIndex);


	const [uploaderLabel, setUploaderLabel] = useState<string>("Unknown");
	const uploaderLabelCacheRef = useRef<Map<string, string>>(new Map());
	const [uploaderLoading, setUploaderLoading] = useState(false);

	const currentPhotoMetadata = photoMetadata?.[currentIndex];
	const currentUploadedAt = currentPhotoMetadata?.uploaded_at;
	const currentUploadedBy = currentPhotoMetadata?.uploaded_by;
	const overlayUploaderLabel = currentUploadedBy
		? uploaderLoading
			? "Loading..."
			: uploaderLabel
		: "Unknown";

	// Prevent body scroll when lightbox is open
	useEffect(() => {
		if (isOpen) {
			document.body.style.overflow = "hidden";
		} else {
			document.body.style.overflow = "";
		}

		return () => {
			document.body.style.overflow = "";
		};
	}, [isOpen]);

	const handlePrevious = useCallback(() => {
		if (photos.length <= 1) return;
		setCurrentIndex((prev) => (prev > 0 ? prev - 1 : photos.length - 1));
	}, [photos.length]);

	const handleNext = useCallback(() => {
		if (photos.length <= 1) return;
		setCurrentIndex((prev) => (prev < photos.length - 1 ? prev + 1 : 0));
	}, [photos.length]);

	// Resolve uploader metadata only when needed (coordinator overlay)
	useEffect(() => {
		if (!isOpen || !showUploaderMetadata) return;

		let isCancelled = false;

		void (async () => {
			// Ensure state updates happen after an async boundary
			// to satisfy `react-hooks/set-state-in-effect`.
			await Promise.resolve();
			if (isCancelled) return;

			// For legacy/missing metadata, show "Unknown"
			if (!currentUploadedBy || !organizationId) {
				setUploaderLabel("Unknown");
				setUploaderLoading(false);
				return;
			}

			const cached =
				uploaderLabelCacheRef.current.get(currentUploadedBy);
			if (cached) {
				setUploaderLabel(cached);
				setUploaderLoading(false);
				return;
			}

			setUploaderLoading(true);
			setUploaderLabel("Unknown");

			try {
				const foster = await fetchFosterById(
					currentUploadedBy,
					organizationId
				);
				const label = foster.full_name || foster.email || "Unknown";
				uploaderLabelCacheRef.current.set(currentUploadedBy, label);
				if (!isCancelled) setUploaderLabel(label);
			} catch {
				if (!isCancelled) setUploaderLabel("Unknown");
			} finally {
				if (!isCancelled) setUploaderLoading(false);
			}
		})();

		return () => {
			isCancelled = true;
		};
	}, [
		isOpen,
		showUploaderMetadata,
		currentUploadedBy,
		organizationId,
		currentIndex,
	]);

	// Handle keyboard navigation
	useEffect(() => {
		if (!isOpen) return;

		const handleKeyDown = (e: KeyboardEvent) => {
			if (e.key === "Escape") {
				onClose();
			} else if (e.key === "ArrowLeft") {
				handlePrevious();
			} else if (e.key === "ArrowRight") {
				handleNext();
			}
		};

		window.addEventListener("keydown", handleKeyDown);
		return () => {
			window.removeEventListener("keydown", handleKeyDown);
		};
	}, [
		isOpen,
		currentIndex,
		photos.length,
		onClose,
		handlePrevious,
		handleNext,
	]);

	if (!isOpen || photos.length === 0) return null;

	const source = photos[currentIndex];
	if (source === undefined) return null;
	const image = {
		alt: `Photo ${currentIndex + 1} of ${photos.length}`,
		className: "w-full h-full sm:w-auto sm:h-auto sm:max-w-[90vw] sm:max-h-[90vh] object-contain",
	};

	return (
		<div className="fixed inset-0 z-50 flex items-center justify-center bg-black bg-opacity-90 transition-opacity duration-200">
			{/* Close button */}
			<button
				onClick={onClose}
				className="absolute top-4 right-4 z-10 min-h-11 min-w-11 text-white hover:text-gray-300 transition-colors p-2"
				aria-label="Close lightbox"
			>
				<svg
					className="w-6 h-6"
					fill="none"
					viewBox="0 0 24 24"
					stroke="currentColor"
				>
					<path
						strokeLinecap="round"
						strokeLinejoin="round"
						strokeWidth={2}
						d="M6 18L18 6M6 6l12 12"
					/>
				</svg>
			</button>

			{/* Photo container - full screen on mobile, centered with margins on desktop */}
			<div className="relative w-full h-full flex items-center justify-center">
				{/* Coordinator uploader metadata overlay */}
				{showUploaderMetadata &&
					currentPhotoMetadata &&
					(currentUploadedAt || currentUploadedBy) && (
						<div className="absolute top-4 left-4 z-10 pointer-events-none">
							<div className="bg-black/60 text-white rounded-md px-3 py-2 max-w-[90vw]">
								<div className="text-xs sm:text-sm font-medium">
									Uploaded by:{" "}
									{overlayUploaderLabel}
								</div>
								<div className="text-xs sm:text-sm opacity-90">
									Uploaded at:{" "}
									{currentUploadedAt
										? formatDateForDisplay(currentUploadedAt)
										: "Unknown"}
								</div>
							</div>
						</div>
					)}

				{!organizationId && source.startsWith("blob:")
					? <img {...image} src={source} />
					: <RecordPhoto {...image} src={source} retry />}
			</div>

			{/* Bottom controls - navigation and photo count (only for multiple photos) */}
			{photos.length > 1 && (
				<div className="absolute bottom-4 left-1/2 -translate-x-1/2 z-10 flex items-center gap-3">
					<button
						onClick={handlePrevious}
						className="text-white hover:text-gray-300 transition-colors p-2 bg-black bg-opacity-70 rounded-full"
						aria-label="Previous photo"
					>
						<svg
							className="w-5 h-5"
							fill="none"
							viewBox="0 0 24 24"
							stroke="currentColor"
						>
							<path
								strokeLinecap="round"
								strokeLinejoin="round"
								strokeWidth={2}
								d="M15 19l-7-7 7-7"
							/>
						</svg>
					</button>
					<div className="text-white text-xs sm:text-sm bg-black bg-opacity-70 px-3 py-1.5 rounded whitespace-nowrap">
						{currentIndex + 1} of {photos.length}
					</div>
					<button
						onClick={handleNext}
						className="text-white hover:text-gray-300 transition-colors p-2 bg-black bg-opacity-70 rounded-full"
						aria-label="Next photo"
					>
						<svg
							className="w-5 h-5"
							fill="none"
							viewBox="0 0 24 24"
							stroke="currentColor"
						>
							<path
								strokeLinecap="round"
								strokeLinejoin="round"
								strokeWidth={2}
								d="M9 5l7 7-7 7"
							/>
						</svg>
					</button>
				</div>
			)}
		</div>
	);
}
