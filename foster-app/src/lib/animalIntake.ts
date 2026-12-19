import { supabase } from "./supabase";
import { missingIntakeRows, type IntakeRow } from "./intakeRows";
import type { PhotoMetadata } from "../types";

const unconfirmed = "Could not confirm every animal. Retry this form without changing the rows. Saved animals will be checked first.";

// Always insert, never update on conflict. The primary key also protects
// against simultaneous submissions that both see the same missing row.
export async function saveIntake(rows: IntakeRow[], signal?: AbortSignal) {
	signal?.throwIfAborted();
	if (!rows.length) return;
	const { organization_id, created_by } = rows[0];
	const columns = [...new Set(rows.flatMap(row => Object.keys(row)))];
	const { data, error } = await supabase.from("animals")
		.select([...columns, "group_id", "current_foster_id"].join(","))
		.eq("organization_id", organization_id).eq("created_by", created_by)
		.in("id", rows.map(row => row.id));
	signal?.throwIfAborted();
	if (error || !Array.isArray(data)) throw new Error(unconfirmed);
	const missing = missingIntakeRows(rows, data as unknown as Record<string, unknown>[]);
	if (!missing.length) return;

	const result = await supabase.from("animals").insert(missing).select("id");
	signal?.throwIfAborted();
	const ids = new Set(result.data?.map(row => row.id));
	if (result.error || result.data?.length !== missing.length || missing.some(row => !ids.has(row.id))) {
		throw new Error(unconfirmed);
	}
}

// Re-read before each attempt. A lost PATCH response may have saved the
// photos already. Never replace an unrelated photo or a concurrent edit.
export async function attachIntakePhotos(
	id: string, org: string, user: string, photos: PhotoMetadata[], signal?: AbortSignal
) {
	signal?.throwIfAborted();
	const retry = "Could not confirm the photo links. Retry to check them without uploading successful files again.";
	const scoped = { id, organization_id: org, created_by: user };
	const { data, error } = await supabase.from("animals")
		.select("updated_at,photos").match(scoped).single();
	signal?.throwIfAborted();
	if (error || !data?.updated_at) throw new Error(retry);
	const saved: PhotoMetadata[] = data.photos ?? [];
	if (!Array.isArray(saved) || saved.some(item =>
		!photos.some(photo => photo.url === item.url && item.uploaded_by === user)
	)) {
		throw new Error("Photos changed on this animal. Review the saved record before adding more.");
	}
	const additions = photos.filter(photo => !saved.some(item => item.url === photo.url));
	if (!additions.length) return;
	const result = await supabase.from("animals")
		.update({ photos: [...saved, ...additions] })
		.match(scoped).eq("updated_at", data.updated_at).select("id").single();
	signal?.throwIfAborted();
	if (result.error || result.data?.id !== id) throw new Error(retry);
}
