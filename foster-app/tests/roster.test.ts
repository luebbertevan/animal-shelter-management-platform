import { expect, test } from "bun:test";
import { exactReceipt, latestSelection, reviewedRows, rosterName, verifiedRows, type RosterRow } from "../src/lib/roster";

const a = { id: "aaaaaaaa", organization_id: "one", updated_at: "2026-01-01T00:00:00.000001Z" } as RosterRow;
const b = { ...a, id: "bbbbbbbb" };
test("unnamed animals retain distinct references", () => {
	expect(rosterName(a)).not.toEqual(rosterName(b));
	expect(rosterName({ ...a, name: " Fern " })).toBe("Fern");
});
test("a mixed organization or duplicate response cannot populate the workspace", () => {
	expect(verifiedRows([a, b], "one")).toEqual([a, b]);
	expect(() => verifiedRows([a, b], "two")).toThrow();
	expect(() => verifiedRows([a, a], "one")).toThrow();
	expect(() => verifiedRows([a, { ...b, organization_id: "two" }], "one")).toThrow();
});
test("selection is pinned to the versions reviewed on this page", () => {
	expect(reviewedRows([b, a], [a, b])).toBe(true);
	for (const rows of [[a], [a, { ...b, updated_at: "2026-01-01T00:00:00.000002Z" }],
		[a, { ...b, organization_id: "two" }]]) expect(reviewedRows([a, b], rows)).toBe(false);
	const many = Array.from({ length: 41 }, (_, i) => ({ ...a, id: String(i) }));
	expect(reviewedRows(many, many)).toBe(false);
	expect(reviewedRows([], [a, b])).toBe(false);
});
test("bulk confirmation requires the exact set, independent of storage order", () => {
	expect(exactReceipt([a, b], [b.id, a.id])).toBe(true);
	for (const result of [null, [], [a.id], [a.id, a.id], [a.id, "other"], [b.id, a.id, "other"]]) {
		expect(exactReceipt([a, b], result)).toBe(false);
	}
});

test("a fresh review matches the original identities in order or refuses the whole selection", () => {
	const changed = { ...a, updated_at: "2026-01-01T00:00:00.000002Z", group_id: "pair" };
	const other = { ...a, id: "other" };
	expect(latestSelection([b, a], [changed, other, b])).toEqual([b, changed]);
	expect(reviewedRows([b, a], [changed, b])).toBe(false);
	for (const rows of [[changed, other], [a, a, b], [a, { ...b, organization_id: "two" }],
		[a, { ...b, updated_at: "" }]]) expect(latestSelection([a, b], rows)).toBeNull();
	expect(latestSelection([a, a], [a, b])).toBeNull();
});
