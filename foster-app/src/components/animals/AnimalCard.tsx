import CardFrame from "./CardFrame";
import RequestCard from "../fosters/RequestCard";
import { useNavigate } from "react-router-dom";
import type {
	Animal,
	SexSpayNeuterStatus,
	FosterVisibility,
} from "../../types";
import { calculateAgeFromDOB } from "../../lib/ageUtils";
import { getAnimalPhotoPublicUrl, getThumbnailUrl } from "../../lib/photoUtils";
import { getFosterVisibilityBadge } from "../../lib/fosterVisibilityBadge";

// Helper function to create a URL-friendly slug from a name
function createSlug(name: string | undefined | null): string {
	if (!name || !name.trim()) {
		return "unnamed-animal";
	}
	return name
		.trim()
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, "-") // Replace non-alphanumeric with hyphens
		.replace(/^-+|-+$/g, ""); // Remove leading/trailing hyphens
}

// Helper function to format sex/spay-neuter status for display
function formatSexSpayNeuterStatus(status: SexSpayNeuterStatus): string {
	switch (status) {
		case "male":
			return "Male";
		case "female":
			return "Female";
		case "spayed_female":
			return "Spayed Female";
		case "neutered_male":
			return "Neutered Male";
		default:
			return status;
	}
}

// Helper function to format age for compact display (e.g., "12 week old", "3 year old")
function formatAgeForDisplay(
	dateOfBirth: string | undefined | null
): string | null {
	if (!dateOfBirth) {
		return null;
	}

	try {
		// Extract just the date part (YYYY-MM-DD) from ISO string if needed
		// Handles both "2025-10-17" and "2025-10-17T00:00:00+00:00" formats
		const dateOnly = dateOfBirth.split("T")[0];

		const age = calculateAgeFromDOB(dateOnly);
		if (!age) {
			return null;
		}

		// Use singular form for all units (e.g., "8 week old" not "8 weeks old")
		const unitLabel =
			age.unit === "years"
				? "year"
				: age.unit === "months"
				? "month"
				: age.unit === "weeks"
				? "week"
				: "day";

		return `${age.value} ${unitLabel} old`;
	} catch {
		return null;
	}
}

interface AnimalCardProps {
	preview?: boolean;
	/** Position in the published group, never saved as a name. */
	groupPosition?: number;
	animal: (Partial<
		Pick<
			Animal,
			| "id"
			| "name"
			| "status"
			| "sex_spay_neuter_status"
			| "priority"
			| "photos"
			| "date_of_birth"
			| "life_stage"
			| "group_id"
		>
	> & { id: string }) & {
		group_name?: string; // Optional group name if animal is in a group
	};
	hideGroupIndicator?: boolean; // If true, hide the "In group" indicator
	foster_visibility?: FosterVisibility; // Optional visibility badge for Fosters Needed page
	/** If true, shows "Requested" badge instead of "Foster Pending" (for current user's pending request) */
	hasPendingRequest?: boolean;
	/** Request ID for cancellation (needed when hasPendingRequest is true) */
	requestId?: string;
	/** Callback when cancel request badge is clicked */
	onCancelRequest?: () => void;
	/** Optional coordinator badge text (e.g. "Requested by Jane" or "3 pending requests") */
	requestedByLabel?: string;
	/** If provided, clicking the requestedBy badge navigates to the foster profile */
	requestedByFosterId?: string;
	/**
	 * Organization ID used to normalize legacy photo values (filename/storage path → public URL).
	 * If omitted, photos are used as-is.
	 */
	organizationId?: string;
}

/**
 * Reusable card component for displaying an animal in a list
 * Links to the animal detail page when clicked
 */
export default function AnimalCard({
	preview = false,
	groupPosition,
	animal,
	hideGroupIndicator = false,
	foster_visibility,
	hasPendingRequest = false,
	onCancelRequest,
	requestedByLabel,
	requestedByFosterId,
	organizationId,
}: AnimalCardProps) {
	const navigate = useNavigate();
	const slug = createSlug(animal.name);
	const firstPhoto =
		animal.photos && animal.photos.length > 0 ? animal.photos[0] : null;
	const firstPhotoUrl =
		firstPhoto && organizationId
			? getAnimalPhotoPublicUrl(
					organizationId,
					animal.id,
					firstPhoto.url
			  )
			: firstPhoto?.url;
	const ageDisplay = formatAgeForDisplay(animal.date_of_birth);
	const sexDisplay = animal.sex_spay_neuter_status
		? formatSexSpayNeuterStatus(animal.sex_spay_neuter_status)
		: null;
	// If user has a pending request, show "Requested" badge instead of visibility badge
	const visibilityBadge = hasPendingRequest
		? null
		: getFosterVisibilityBadge(foster_visibility);

	// Build compact info string: "12 week old male" or just "male" if no age
	const infoParts: string[] = [];
	if (ageDisplay) {
		infoParts.push(ageDisplay);
	} else if (animal.life_stage && animal.life_stage !== "unknown") {
		infoParts.push(animal.life_stage);
	}
	if (sexDisplay) {
		infoParts.push(sexDisplay.toLowerCase());
	}
	const compactInfo = infoParts.length > 0 ? infoParts.join(" ") : null;

	// Handle group link click - navigate programmatically to avoid nested <a> tags
	const handleGroupClick = (e: React.MouseEvent) => {
		e.preventDefault();
		e.stopPropagation();
		if (animal.group_id) {
			navigate(`/groups/${animal.group_id}`);
		}
	};


	if (groupPosition != null) {
		return (
			<CardFrame preview={preview} to={`/animals/${animal.id}/${slug}`}>
				<div className="flex items-center gap-3 p-2 text-[#183D47]">
					{firstPhotoUrl ? (
						<img src={getThumbnailUrl(firstPhotoUrl)} alt="" loading="lazy"
							className="size-16 shrink-0 rounded-lg object-cover" />
					) : (
						<span aria-hidden className="grid size-11 shrink-0 place-items-center rounded-lg bg-[#FCE6D1] font-bold text-[#743B1B]">
							{groupPosition}
						</span>
					)}
					<div className="min-w-0">
						<h3 className="font-bold [overflow-wrap:anywhere]">
							{animal.name?.trim() || <><span className="sr-only">Member {groupPosition}, </span>Unnamed</>}
						</h3>
						{compactInfo && <p className="text-sm text-[#45615F]">{compactInfo}</p>}
						{animal.priority && <span className="text-sm font-semibold text-[#874111]">High Priority</span>}
					</div>
				</div>
			</CardFrame>
		);
	}

	const onBoard = Boolean(foster_visibility || hasPendingRequest || requestedByLabel);
	const card = (
		<CardFrame preview={preview}
			to={`/animals/${animal.id}/${slug}`}
		>
			{/* Photo - takes up most of the card */}
			<div className="relative z-0 w-full aspect-[4/5] bg-gray-100 flex items-center justify-center">
				{firstPhoto ? (
					<img
						src={getThumbnailUrl(firstPhotoUrl || "")}
						alt={animal.name || "Animal photo"}
						loading="lazy"
						decoding="async"
						className="w-full h-full object-cover"
					/>
				) : (
					<svg
						className="w-16 h-16 text-gray-400"
						fill="none"
						stroke="currentColor"
						viewBox="0 0 24 24"
					>
						<path
							strokeLinecap="round"
							strokeLinejoin="round"
							strokeWidth={2}
							d="M4 16l4.586-4.586a2 2 0 012.828 0L16 16m-2-2l1.586-1.586a2 2 0 012.828 0L20 14m-6-6h.01M6 20h12a2 2 0 002-2V6a2 2 0 00-2-2H6a2 2 0 00-2 2v12a2 2 0 002 2z"
						/>
					</svg>
				)}
			</div>
			<div className={onBoard ? "flex flex-wrap gap-1 px-3 pt-3" : "absolute top-2 right-2 flex flex-col gap-1 items-end"}>
				{animal.priority && (
					<span className="inline-flex items-center px-2 py-0.5 rounded-full text-xs font-medium bg-[#FFE4C8] text-[#703606]">
						High Priority
					</span>
				)}
				{hasPendingRequest ? (
					<span className="rounded-full bg-purple-100 px-2 py-0.5 text-xs font-medium text-purple-900">Requested</span>
				) : visibilityBadge && (
					<span className={`rounded-full px-2 py-0.5 text-xs font-medium ${visibilityBadge.className}`}>
						{visibilityBadge.text}
					</span>
				)}
			</div>

			{/* Bottom banner with name, age, and sex */}
			<div className={onBoard ? "px-3 pb-3 pt-1 text-[#183D47]" :
				"absolute bottom-0 left-0 right-0 bg-gradient-to-t from-black/70 via-black/50 to-transparent pt-8 pb-3 px-3 text-white"}>
				<div>
					<h2 className="text-lg font-semibold mb-1 line-clamp-2 [overflow-wrap:anywhere]">
						{animal.name?.trim() || "Unnamed Animal"}
					</h2>
					{compactInfo && (
						<p className={onBoard ? "text-sm text-gray-600" : "text-base text-white/90"}>{compactInfo}</p>
					)}
					{/* Group indicator */}
					{animal.group_id && !hideGroupIndicator && (
						<div className="mt-1.5">
							<span className="text-xs text-white/70">In group:</span>{" "}
							<button
								type="button"
								onClick={handleGroupClick}
								className="text-xs text-pink-200 hover:text-pink-100 font-medium underline decoration-pink-200/50 hover:decoration-pink-100 transition-colors"
							>
								{animal.group_name || "View group"}
							</button>
						</div>
					)}
				</div>
			</div>
		</CardFrame>
	);
	return (
		<RequestCard name={animal.name?.trim() || "Unnamed Animal"} pending={hasPendingRequest}
			onCancel={onCancelRequest} requester={requestedByLabel} fosterId={requestedByFosterId}>
			{card}
		</RequestCard>
	);
}
