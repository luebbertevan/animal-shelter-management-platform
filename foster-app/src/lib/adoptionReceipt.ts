import type { PhotoMetadata } from "../types";

export type AdoptionReview = {
	id: string;
	organization_id: string;
	current_foster_id: string;
	updated_at: string;
	photos: PhotoMetadata[];
};

export type AdoptionRow = Omit<AdoptionReview, "photos"> & {
	archived_at: string | null;
	bio?: string | null;
	photos?: PhotoMetadata[] | null;
};

export type AdoptionChanges = {
	bio: string | null;
	remove: string[];
	add: string[];
};

// Keep PostgreSQL's full timestamp precision. A changed version alone does
// not confirm a lost save. Check the whole ordered photo list and ownership.
export function adoptionState(
	row: AdoptionRow | null,
	review: AdoptionReview,
	changes?: AdoptionChanges
) {
	if (!row || row.archived_at !== null || !row.updated_at ||
		row.id !== review.id || row.organization_id !== review.organization_id ||
		row.current_foster_id !== review.current_foster_id) return "changed";
	if (row.updated_at === review.updated_at) return "original";
	if (!changes || row.bio !== changes.bio) return "changed";

	const retained = review.photos.filter(photo => !changes.remove.includes(photo.url));
	const photos = row.photos;
	if (!Array.isArray(photos) || photos.length !== retained.length + changes.add.length) return "changed";
	if (!retained.every((photo, i) => photos[i]?.url === photo.url &&
		photos[i].uploaded_by === photo.uploaded_by && photos[i].uploaded_at === photo.uploaded_at)) {
		return "changed";
	}
	return changes.add.every((url, i) => {
		const photo = photos[retained.length + i];
		return photo?.url === url && photo.uploaded_by === review.current_foster_id && !!photo.uploaded_at;
	}) ? "saved" : "changed";
}

// A truthy response, a key for another photo or a duplicate error alone
// cannot confirm this upload. Only an explicit miss permits resending.
export function uploadReceipt(path: string, result: unknown, error: unknown) {
	if (error || !path) return "unknown";
	if (result === path) return "ready";
	if (result === "changed" || result === "missing") return result;
	return "unknown";
}
