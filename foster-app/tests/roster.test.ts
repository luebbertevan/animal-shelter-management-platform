import { expect, test } from "bun:test";
import { exactReceipt, reviewedRows, rosterName, verifiedRows, type RosterRow } from "../src/lib/roster";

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
