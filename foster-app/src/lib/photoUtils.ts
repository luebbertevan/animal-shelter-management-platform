import { supabase } from "./supabase";
import { getErrorMessage } from "./errorUtils";

// Maximum file size: 8MB (8 * 1024 * 1024 bytes) — must match the Supabase `photos` bucket
// file_size_limit. If we allow larger files client-side, uploads can fail server-side.
const MAX_FILE_SIZE = 8 * 1024 * 1024;

// Cache control: 1 year (immutable content-addressed files)
const CACHE_CONTROL_MAX_AGE = "31536000";

// Image compression settings
const DEFAULT_MAX_WIDTH = 1920; // Max width for uploaded images
const DEFAULT_COMPRESSION_QUALITY = 0.85; // JPEG quality (0-1)

// Allowed MIME types for photos (internal; use ALLOWED_PHOTO_MIME_TYPES for UI)
const ALLOWED_MIME_TYPES = [
	"image/jpeg",
	"image/jpg",
	"image/png",
	"image/webp",
];

// --- Exported for UI (PhotoUpload, MessageInput) so validation stays DRY ---
export const PHOTO_MAX_FILE_SIZE = MAX_FILE_SIZE;
export const ALLOWED_PHOTO_MIME_TYPES: readonly string[] = ALLOWED_MIME_TYPES;

function stripQueryAndHash(value: string): string {
	// Supabase public URLs may include transforms or cache-busting query params.
	// For path inference, we only want the base path.
	return value.split("#")[0].split("?")[0];
}

export function getStoragePathFromPublicUrl(photoUrl: string): string | null {
	// Expected format:
	// - https://<project>.supabase.co/storage/v1/object/public/photos/<path>
	// - https://<project>.supabase.co/storage/v1/render/image/public/photos/<path>
	const base = stripQueryAndHash(photoUrl);
	const parts = base.split("/photos/");
	if (parts.length !== 2) return null;
	const maybePath = parts[1];
	if (!maybePath) return null;
	try {
		return decodeURIComponent(maybePath);
	} catch {
		return maybePath;
	}
}

// Accept only the expected record folder, including legacy references from
// this project. Never send the browser to a URL supplied in profile data.
function recordPhotoKey(org: string, folder: "animals" | "groups", id: string, value: string) {
	if (!org || !id || !/^[a-zA-Z0-9_-]+$/.test(org) || !/^[a-zA-Z0-9_-]+$/.test(id) ||
		typeof value !== "string" || !value) return "";
	const base = import.meta.env.VITE_SUPABASE_URL.replace(/\/$/, "") + "/storage/v1/";
	const legacy = ["object/public/photos/", "render/image/public/photos/"]
		.map(route => base + route).find(route => value.startsWith(route));
	const raw = legacy ? stripQueryAndHash(value.slice(legacy.length)) : value;
	const prefix = org + "/" + folder + "/" + id + "/";
	if ((legacy || raw.includes("/")) && !raw.startsWith(prefix)) return "";
	try {
		const name = decodeURIComponent(raw.startsWith(prefix) ? raw.slice(prefix.length) : raw);
		if (!name.trim() || /[/\\?#%:]/.test(name) || name === "." || name === "..") return "";
		return prefix + encodeURIComponent(name);
	} catch {
		return "";
	}
}

export const animalPhotoKey = (org: string, id: string, value: string) => recordPhotoKey(org, "animals", id, value);
export const groupPhotoKey = (org: string, id: string, value: string) => recordPhotoKey(org, "groups", id, value);

/**
 * Validates a photo file for UI (returns error message or null). Use before adding to selection.
 * Compress first when file is over PHOTO_MAX_FILE_SIZE, then call this on the compressed file.
 */
export function validatePhotoFile(file: File): string | null {
	if (file.size > MAX_FILE_SIZE) {
		const sizeMB = (file.size / (1024 * 1024)).toFixed(2);
		return `File "${file.name}" is too large (${sizeMB}MB). Maximum size is 8MB.`;
	}
	if (!ALLOWED_MIME_TYPES.includes(file.type)) {
		return `File "${file.name}" is not a supported image type. Allowed types: jpeg, jpg, png, webp.`;
	}
	return null;
}

/**
 * Compresses an image file before upload to reduce file size
 * Resizes images larger than maxWidth and applies JPEG compression
 * @param file - The original file to compress
 * @param maxWidth - Maximum width (default 1920px)
 * @param quality - JPEG quality 0-1 (default 0.85)
 * @returns Promise resolving to compressed file
 */
export async function compressImage(
	file: File,
	maxWidth: number = DEFAULT_MAX_WIDTH,
	quality: number = DEFAULT_COMPRESSION_QUALITY
): Promise<File> {
	// Skip compression for small files (< 500KB) and WebP (already compressed)
	if (file.size < 500 * 1024 || file.type === "image/webp") {
		return file;
	}

	return new Promise((resolve) => {
		const reader = new FileReader();
		reader.readAsDataURL(file);

		reader.onload = (e) => {
			const img = new Image();
			img.src = e.target?.result as string;

			img.onload = () => {
				// Calculate new dimensions
				let width = img.width;
				let height = img.height;

				if (width > maxWidth) {
					height = Math.round((height * maxWidth) / width);
					width = maxWidth;
				}

				// Create canvas and draw resized image
				const canvas = document.createElement("canvas");
				canvas.width = width;
				canvas.height = height;

				const ctx = canvas.getContext("2d");
				if (!ctx) {
					resolve(file); // Fallback to original
					return;
				}

				// Use high-quality image smoothing
				ctx.imageSmoothingEnabled = true;
				ctx.imageSmoothingQuality = "high";
				ctx.drawImage(img, 0, 0, width, height);

				// Convert to blob.
				// We may attempt multiple quality levels to get under the Supabase bucket size limit.
				let bestCandidate: File | null = null;
				const minQuality = 0.55;
				const tryQuality = (q: number) => {
					canvas.toBlob(
						(blob) => {
							if (!blob) {
								resolve(bestCandidate ?? file);
								return;
							}

							const candidate = new File(
								[blob],
								file.name.replace(/\.[^/.]+$/, ".jpg"),
								{
									type: "image/jpeg",
									lastModified: Date.now(),
								}
							);

							// Track smallest candidate so far.
							if (
								!bestCandidate ||
								candidate.size < bestCandidate.size
							) {
								bestCandidate = candidate;
							}

							// Stop if under the bucket limit.
							if (candidate.size <= MAX_FILE_SIZE) {
								resolve(candidate);
								return;
							}

							// If we improved size and can still try lower quality, continue.
							if (
								candidate.size < file.size &&
								q > minQuality
							) {
								tryQuality(Math.max(minQuality, q - 0.1));
								return;
							}

							// Otherwise, keep the best we have (may still be too large;
							// validatePhotoFile will then block upload server-side).
							resolve(bestCandidate ?? file);
						},
						"image/jpeg",
						q
					);
				};

				tryQuality(quality);
			};

			img.onerror = () => {
				resolve(file); // Fallback to original on error
			};
		};

		reader.onerror = () => {
			resolve(file); // Fallback to original on error
		};
	});
}

// ============================================================================
// FILE VALIDATION
// ============================================================================

/**
 * Validates a file before upload (throws; used by upload functions).
 * Reuses validatePhotoFile for DRY.
 */
function validateFile(file: File): void {
	const error = validatePhotoFile(file);
	if (error) throw new Error(error);
}

// Keep camera and household filenames out of URLs and multipart uploads.
// Call only after validating the compressed image type.
function uploadFile(image: File) {
	const extension = image.type === "image/png" ? "png" : image.type === "image/webp" ? "webp" : "jpg";
	return new File([image], `${crypto.randomUUID()}_photo.${extension}`, { type: image.type });
}

/**
 * Uploads a photo to Supabase Storage
 * @param file - The file to upload
 * @param organizationId - The organization ID (UUID string)
 * @param conversationId - The conversation ID (UUID string)
 * @returns Storage key for authenticated chat downloads
 * @throws Error if upload fails or file is invalid
 */
export async function uploadPhoto(
	file: File,
	organizationId: string,
	conversationId: string
): Promise<string> {
	// Compress first, then validate compressed size (so large originals can be accepted)
	const compressedFile = await compressImage(file);
	validateFile(compressedFile);

	// Generate unique filename
	const photo = uploadFile(compressedFile);

	// Construct storage path: {organization_id}/messages/{conversation_id}/{uuid}_{filename}
	const storagePath = `${organizationId}/messages/${conversationId}/${photo.name}`;

	try {
		// Upload compressed file to Supabase Storage
		const { data, error } = await supabase.storage
			.from("photos")
			.upload(storagePath, photo, {
				cacheControl: "0",
				upsert: false, // Don't overwrite existing files
			});

		if (error) {
			// Handle specific error types
			if (error.message.includes("File size exceeds")) {
				throw new Error(
					"File size exceeds the maximum allowed size of 8MB"
				);
			}
			if (
				error.message.includes("permission") ||
				error.message.includes("policy")
			) {
				throw new Error(
					"Permission denied. You don't have access to upload photos to this location."
				);
			}
			if (
				error.message.includes("network") ||
				error.message.includes("fetch")
			) {
				throw new Error(
					"Network error. Please check your connection and try again."
				);
			}

			// Generic error
			throw new Error(
				getErrorMessage(
					error,
					"Failed to upload photo. Please try again."
				)
			);
		}

		if (!data) {
			throw new Error("Upload succeeded but no data returned");
		}

		// The message stores no access token or public URL.
		return storagePath;
	} catch (error) {
		// Re-throw validation errors as-is (from validateFile function)
		if (
			error instanceof Error &&
			(error.message.includes("exceeds") ||
				error.message.includes("not allowed"))
		) {
			throw error;
		}

		// Re-throw other Error instances as-is
		if (error instanceof Error) {
			throw error;
		}

		// Unknown error type - wrap in Error
		throw new Error(
			"An unexpected error occurred during photo upload. Please try again."
		);
	}
}

// Keep the same anonymized file and immutable key through retries of this
// selection. The caller holds the result in memory only while editing.
export async function prepareAnimalPhoto(file: File, organizationId: string, animalId: string, signal?: AbortSignal) {
	const compressedFile = await compressImage(file);
	signal?.throwIfAborted();
	validateFile(compressedFile);
	const photo = uploadFile(compressedFile);
	const storagePath = `${organizationId}/animals/${animalId}/${Date.now()}_${photo.name}`;
	return { photo, storagePath };
}

export type AnimalPhotoUpload = Awaited<ReturnType<typeof prepareAnimalPhoto>>;

export function sendAnimalPhoto({ photo, storagePath }: AnimalPhotoUpload) {
	return supabase.storage.from("photos").upload(storagePath, photo, {
		cacheControl: CACHE_CONTROL_MAX_AGE,
		upsert: false,
	});
}

/**
 * Uploads a photo for an animal to Supabase Storage
 * @param file - The file to upload
 * @param organizationId - The organization ID (UUID string)
 * @param animalId - The animal ID (UUID string)
 * @returns Promise resolving to the public URL of the uploaded photo
 * @throws Error if upload fails or file is invalid
 */
export async function uploadAnimalPhoto(
	file: File,
	organizationId: string,
	animalId: string,
	signal?: AbortSignal
): Promise<string> {
	const upload = await prepareAnimalPhoto(file, organizationId, animalId, signal);
	const { storagePath } = upload;
	try {
		const { data, error } = await sendAnimalPhoto(upload);

		if (error) {
			// Handle specific error types
			if (error.message.includes("File size exceeds")) {
				throw new Error(
					"File size exceeds the maximum allowed size of 8MB"
				);
			}
			if (
				error.message.includes("permission") ||
				error.message.includes("policy")
			) {
				throw new Error(
					"Permission denied. You don't have access to upload photos to this location."
				);
			}
			if (
				error.message.includes("network") ||
				error.message.includes("fetch")
			) {
				throw new Error(
					"Network error. Please check your connection and try again."
				);
			}

			// Generic error
			throw new Error(
				getErrorMessage(
					error,
					"Failed to upload photo. Please try again."
				)
			);
		}

		if (!data) {
			throw new Error("Upload succeeded but no data returned");
		}

		// Get public URL for the uploaded file
		const {
			data: { publicUrl },
		} = supabase.storage.from("photos").getPublicUrl(storagePath);

		if (!publicUrl) {
			throw new Error("Failed to get public URL for uploaded photo");
		}

		return publicUrl;
	} catch (error) {
		// Re-throw validation errors as-is (from validateFile function)
		if (
			error instanceof Error &&
			(error.message.includes("exceeds") ||
				error.message.includes("not allowed"))
		) {
			throw error;
		}

		// Re-throw other Error instances as-is
		if (error instanceof Error) {
			throw error;
		}

		// Unknown error type - wrap in Error
		throw new Error(
			"An unexpected error occurred during photo upload. Please try again."
		);
	}
}

/**
 * Deletes all photos in an animal's folder from Supabase Storage
 * This ensures the entire folder is cleaned up, including any orphaned files
 * @param animalId - The animal ID (UUID string)
 * @param organizationId - The organization ID (UUID string)
 * @returns Promise that resolves when deletion is complete
 * @throws Error if deletion fails
 */
export async function deleteAnimalFolder(
	animalId: string,
	organizationId: string
): Promise<void> {
	try {
		const folderPath = `${organizationId}/animals/${animalId}`;

		// List all files in the folder
		const { data: files, error: listError } = await supabase.storage
			.from("photos")
			.list(folderPath, {
				limit: 1000,
				offset: 0,
				sortBy: { column: "name", order: "asc" },
			});

		if (listError) {
			// If folder doesn't exist or we can't list it, that's okay
			if (
				listError.message.includes("not found") ||
				listError.message.includes("does not exist")
			) {
				return;
			}
			throw new Error(
				`Failed to list files in animal folder: ${listError.message}`
			);
		}

		if (!files || files.length === 0) {
			// Folder is already empty, nothing to delete
			return;
		}

		// Build full paths for all files
		const filePaths = files.map((file) => `${folderPath}/${file.name}`);

		// Delete all files at once
		const { data: deletedFiles, error: deleteError } =
			await supabase.storage.from("photos").remove(filePaths);

		if (deleteError) {
			throw new Error(
				`Failed to delete files from animal folder: ${deleteError.message}`
			);
		}

		// Verify deletion succeeded
		if (!deletedFiles || deletedFiles.length === 0) {
			throw new Error(
				`Failed to delete animal folder - no files were deleted. ` +
					`This might be due to RLS policies. Folder: ${folderPath}`
			);
		}
	} catch (error) {
		if (error instanceof Error) {
			throw error;
		}
		throw new Error(
			"An unexpected error occurred while deleting the animal folder."
		);
	}
}

/**
 * Deletes a photo from Supabase Storage
 * @param photoUrl - The public URL of the photo to delete
 * @param organizationId - The organization ID (UUID string)
 * @returns Promise that resolves when deletion is complete
 * @throws Error if deletion fails
 */
export async function deleteAnimalPhoto(
	photoUrl: string,
	organizationId: string
): Promise<void> {
	try {
		// Extract the storage path from the public URL
		// Public URLs are in format: https://[project].supabase.co/storage/v1/object/public/photos/{path}
		// We need to extract the path part after /photos/
		const urlParts = photoUrl.split("/photos/");
		if (urlParts.length !== 2) {
			throw new Error(`Invalid photo URL format: ${photoUrl}`);
		}

		// Extract path and remove any query parameters (e.g., ?t=timestamp)
		// Also decode URL encoding if present
		let storagePath = urlParts[1].split("?")[0];
		try {
			storagePath = decodeURIComponent(storagePath);
		} catch {
			// If decoding fails, use original path
		}

		// Verify the path belongs to the organization's animals folder
		if (!storagePath.startsWith(`${organizationId}/animals/`)) {
			throw new Error(
				`Photo does not belong to this organization's animals. Path: ${storagePath}, Expected org: ${organizationId}, Full URL: ${photoUrl}`
			);
		}

		// Delete the file from Supabase Storage
		const { data, error } = await supabase.storage
			.from("photos")
			.remove([storagePath]);

		if (error) {
			// Handle specific error types
			if (
				error.message.includes("permission") ||
				error.message.includes("policy") ||
				error.message.includes("row-level security") ||
				error.message.includes("RLS")
			) {
				throw new Error(
					`Permission denied. You don't have access to delete this photo. Error: ${error.message}. ` +
						`This might be due to RLS policies. Path: ${storagePath}, Organization: ${organizationId}`
				);
			}
			if (
				error.message.includes("network") ||
				error.message.includes("fetch")
			) {
				throw new Error(
					"Network error. Please check your connection and try again."
				);
			}

			// If file doesn't exist, that's okay (already deleted)
			if (
				error.message.includes("not found") ||
				error.message.includes("does not exist")
			) {
				// Silently succeed - file is already gone
				return;
			}

			// Generic error
			throw new Error(
				getErrorMessage(
					error,
					`Failed to delete photo. Error: ${error.message}`
				)
			);
		}

		// Verify deletion succeeded
		// Supabase returns an array of deleted file names in the data field
		// If data is empty, the deletion likely failed
		if (!data || !Array.isArray(data) || data.length === 0) {
			throw new Error(
				`Photo deletion failed - no files were deleted. ` +
					`This might be due to RLS policies blocking the deletion. ` +
					`Path: ${storagePath}`
			);
		}

		// Verify our file is in the deleted list
		const fileName = storagePath.split("/").pop();
		const deletedFileNames = data.map((item) => {
			// Supabase returns FileObject with 'name' property, or sometimes just the name string
			return typeof item === "string" ? item : item.name || item;
		});

		if (
			!deletedFileNames.some(
				(name) => name === fileName || name === storagePath
			)
		) {
			throw new Error(
				`Photo deletion failed - file was not deleted. ` +
					`This might be due to RLS policies blocking the deletion. ` +
					`Path: ${storagePath}`
			);
		}
	} catch (error) {
		// Re-throw Error instances as-is
		if (error instanceof Error) {
			throw error;
		}

		// Unknown error type - wrap in Error
		throw new Error(
			"An unexpected error occurred during photo deletion. Please try again."
		);
	}
}

/**
 * Uploads a photo for a group to Supabase Storage
 * @param file - The file to upload
 * @param organizationId - The organization ID (UUID string)
 * @param groupId - The group ID (UUID string)
 * @returns Promise resolving to the public URL of the uploaded photo
 * @throws Error if upload fails or file is invalid
 */
export async function uploadGroupPhoto(
	file: File,
	organizationId: string,
	groupId: string
): Promise<string> {
	// Compress first, then validate compressed size (so large originals can be accepted)
	const compressedFile = await compressImage(file);
	validateFile(compressedFile);

	// Generate unique filename with timestamp
	const timestamp = Date.now();
	const photo = uploadFile(compressedFile);
	const filenameWithTimestamp = `${timestamp}_${photo.name}`;

	// Construct storage path: {organization_id}/groups/{group_id}/{timestamp}_{uuid}_{filename}
	const storagePath = `${organizationId}/groups/${groupId}/${filenameWithTimestamp}`;

	try {
		// Upload compressed file to Supabase Storage
		const { data, error } = await supabase.storage
			.from("photos")
			.upload(storagePath, photo, {
				cacheControl: CACHE_CONTROL_MAX_AGE, // Cache for 1 year (immutable)
				upsert: false, // Don't overwrite existing files
			});

		if (error) {
			// Handle specific error types
			if (error.message.includes("File size exceeds")) {
				throw new Error(
					"File size exceeds the maximum allowed size of 8MB"
				);
			}
			if (
				error.message.includes("permission") ||
				error.message.includes("policy")
			) {
				throw new Error(
					"Permission denied. You don't have access to upload photos to this location."
				);
			}
			if (
				error.message.includes("network") ||
				error.message.includes("fetch")
			) {
				throw new Error(
					"Network error. Please check your connection and try again."
				);
			}

			// Generic error
			throw new Error(
				getErrorMessage(
					error,
					"Failed to upload photo. Please try again."
				)
			);
		}

		if (!data) {
			throw new Error("Upload succeeded but no data returned");
		}

		// Get public URL for the uploaded file
		const {
			data: { publicUrl },
		} = supabase.storage.from("photos").getPublicUrl(storagePath);

		if (!publicUrl) {
			throw new Error("Failed to get public URL for uploaded photo");
		}

		return publicUrl;
	} catch (error) {
		// Re-throw validation errors as-is (from validateFile function)
		if (
			error instanceof Error &&
			(error.message.includes("exceeds") ||
				error.message.includes("not allowed"))
		) {
			throw error;
		}

		// Re-throw other Error instances as-is
		if (error instanceof Error) {
			throw error;
		}

		// Unknown error type - wrap in Error
		throw new Error(
			"An unexpected error occurred during photo upload. Please try again."
		);
	}
}

/**
 * Deletes all photos in a group's folder from Supabase Storage
 * This ensures the entire folder is cleaned up, including any orphaned files
 * @param groupId - The group ID (UUID string)
 * @param organizationId - The organization ID (UUID string)
 * @returns Promise that resolves when deletion is complete
 * @throws Error if deletion fails
 */
export async function deleteGroupFolder(
	groupId: string,
	organizationId: string
): Promise<void> {
	try {
		const folderPath = `${organizationId}/groups/${groupId}`;

		// List all files in the folder
		const { data: files, error: listError } = await supabase.storage
			.from("photos")
			.list(folderPath, {
				limit: 1000,
				offset: 0,
				sortBy: { column: "name", order: "asc" },
			});

		if (listError) {
			// If folder doesn't exist or we can't list it, that's okay
			if (
				listError.message.includes("not found") ||
				listError.message.includes("does not exist")
			) {
				return;
			}
			throw new Error(
				`Failed to list files in group folder: ${listError.message}`
			);
		}

		if (!files || files.length === 0) {
			// Folder is already empty, nothing to delete
			return;
		}

		// Build full paths for all files
		const filePaths = files.map((file) => `${folderPath}/${file.name}`);

		// Delete all files at once
		const { data: deletedFiles, error: deleteError } =
			await supabase.storage.from("photos").remove(filePaths);

		if (deleteError) {
			throw new Error(
				`Failed to delete files from group folder: ${deleteError.message}`
			);
		}

		// Verify deletion succeeded
		if (!deletedFiles || deletedFiles.length === 0) {
			throw new Error(
				`Failed to delete group folder - no files were deleted. ` +
					`This might be due to RLS policies. Folder: ${folderPath}`
			);
		}
	} catch (error) {
		if (error instanceof Error) {
			throw error;
		}
		throw new Error(
			"An unexpected error occurred while deleting the group folder."
		);
	}
}

/**
 * Deletes a group photo from Supabase Storage
 * @param photoUrl - The public URL of the photo to delete
 * @param organizationId - The organization ID (UUID string)
 * @returns Promise that resolves when deletion is complete
 * @throws Error if deletion fails
 */
export async function deleteGroupPhoto(
	photoUrl: string,
	organizationId: string
): Promise<void> {
	try {
		// Extract the storage path from the public URL
		// Public URLs are in format: https://[project].supabase.co/storage/v1/object/public/photos/{path}
		// We need to extract the path part after /photos/
		const urlParts = photoUrl.split("/photos/");
		if (urlParts.length !== 2) {
			throw new Error(`Invalid photo URL format: ${photoUrl}`);
		}

		// Extract path and remove any query parameters (e.g., ?t=timestamp)
		// Also decode URL encoding if present
		let storagePath = urlParts[1].split("?")[0];
		try {
			storagePath = decodeURIComponent(storagePath);
		} catch {
			// If decoding fails, use original path
		}

		// Verify the path belongs to the organization's groups folder
		if (!storagePath.startsWith(`${organizationId}/groups/`)) {
			throw new Error(
				`Photo does not belong to this organization's groups. Path: ${storagePath}, Expected org: ${organizationId}, Full URL: ${photoUrl}`
			);
		}

		// Delete the file from Supabase Storage
		const { data, error } = await supabase.storage
			.from("photos")
			.remove([storagePath]);

		if (error) {
			// Handle specific error types
			if (
				error.message.includes("permission") ||
				error.message.includes("policy") ||
				error.message.includes("row-level security") ||
				error.message.includes("RLS")
			) {
				throw new Error(
					`Permission denied. You don't have access to delete this photo. Error: ${error.message}. ` +
						`This might be due to RLS policies. Path: ${storagePath}, Organization: ${organizationId}`
				);
			}
			if (
				error.message.includes("network") ||
				error.message.includes("fetch")
			) {
				throw new Error(
					"Network error. Please check your connection and try again."
				);
			}

			// If file doesn't exist, that's okay (already deleted)
			if (
				error.message.includes("not found") ||
				error.message.includes("does not exist")
			) {
				// Silently succeed - file is already gone
				return;
			}

			// Generic error
			throw new Error(
				getErrorMessage(
					error,
					`Failed to delete photo. Error: ${error.message}`
				)
			);
		}

		// Verify deletion succeeded
		// Supabase returns an array of deleted file names in the data field
		// If data is empty, the deletion likely failed
		if (!data || !Array.isArray(data) || data.length === 0) {
			throw new Error(
				`Photo deletion failed - no files were deleted. ` +
					`This might be due to RLS policies blocking the deletion. ` +
					`Path: ${storagePath}`
			);
		}

		// Verify our file is in the deleted list
		const fileName = storagePath.split("/").pop();
		const deletedFileNames = data.map((item) => {
			// Supabase returns FileObject with 'name' property, or sometimes just the name string
			return typeof item === "string" ? item : item.name || item;
		});

		if (
			!deletedFileNames.some(
				(name) => name === fileName || name === storagePath
			)
		) {
			throw new Error(
				`Photo deletion failed - file was not deleted. ` +
					`This might be due to RLS policies blocking the deletion. ` +
					`Path: ${storagePath}`
			);
		}
	} catch (error) {
		// Re-throw Error instances as-is
		if (error instanceof Error) {
			throw error;
		}

		// Unknown error type - wrap in Error
		throw new Error(
			"An unexpected error occurred during photo deletion. Please try again."
		);
	}
}
