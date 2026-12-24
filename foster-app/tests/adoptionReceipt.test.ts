import { test, expect } from "bun:test";
import { adoptionState, uploadReceipt, type AdoptionRow } from "../src/lib/adoptionReceipt";

const old = { url: "old", uploaded_by: "home", uploaded_at: "a" };
const keep = { url: "legacy", uploaded_at: "b" };
const added = { url: "new", uploaded_by: "home", uploaded_at: "c" };
const review = {
	id: "bean", organization_id: "one", current_foster_id: "home",
	updated_at: "2026-12-01T00:00:00.000001Z", photos: [old, keep],
};
const changes = { bio: "Playful", remove: ["old"], add: ["new"] };
const saved = { ...review, bio: "Playful", archived_at: null,
	updated_at: "2026-12-01T00:00:00.000002Z", photos: [keep, added] };

test("only a later matching adoption snapshot resolves an uncertain response", () => {
	expect(adoptionState(saved, review, changes)).toBe("saved");
	expect(adoptionState(saved, review)).toBe("changed");
	expect(adoptionState({ ...saved, updated_at: review.updated_at }, review, changes)).toBe("original");
	expect(adoptionState(null, review, changes)).toBe("changed");
});
test("a cleared bio and no remaining photos are verifiable", () => {
	expect(adoptionState({ ...saved, bio: null, photos: [] }, { ...review, photos: [old] },
		{ bio: null, remove: ["old"], add: [] })).toBe("saved");
});
const conflicts: Record<string, Partial<AdoptionRow>> = {
	organization: { organization_id: "two" }, animal: { id: "pea" },
	household: { current_foster_id: "other" }, archived: { archived_at: "now" },
	version: { updated_at: "" }, bio: { bio: "Different" },
	missing: { photos: null }, extra: { photos: [keep, added, old] },
	order: { photos: [added, keep] }, replaced: { photos: [old, added] },
	owner: { photos: [keep, { ...added, uploaded_by: "other" }] },
	path: { photos: [keep, { ...added, url: "another" }] },
};
for (const [name, conflict] of Object.entries(conflicts)) {
	test("conflicting adoption " + name + " cannot confirm a lost save", () => {
		expect(adoptionState({ ...saved, ...conflict }, review, changes)).toBe("changed");
	});
}

test("upload confirmation requires an exact key and an error-free response", () => {
	const path = "org/animals/bean/key.jpg";
	expect(uploadReceipt(path, path, null)).toBe("ready");
	expect(uploadReceipt(path, "missing", null)).toBe("missing");
	expect(uploadReceipt(path, "changed", null)).toBe("changed");
	for (const result of [true, null, "", "other/key.jpg", [path], { path }]) {
		expect(uploadReceipt(path, result, null)).toBe("unknown");
	}
	for (const result of [path, "missing"]) expect(uploadReceipt(path, result, { status: 409 })).toBe("unknown");
});
