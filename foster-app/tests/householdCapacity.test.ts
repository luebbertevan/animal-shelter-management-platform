import { expect, test } from "bun:test";
import { capacitySummary, indexCapacity, mountainDay, type Capacity } from "../src/lib/householdCapacity";

const now = Date.parse("2026-12-20T16:00:00Z");
const home: Capacity = {
	organization_id: "one", foster_id: "mine", availability: "open", spaces: 3,
	care: "Kittens", pause_through: null, confirmed_at: new Date(now).toISOString(), revision: 1, attempt: "save",
};

test("blank, unknown and zero never imply room", () => {
	expect(capacitySummary().label).toBe("Availability unknown");
	expect(capacitySummary({ ...home, availability: null, spaces: null, care: null }, now).uncertain).toBe(true);
	expect(capacitySummary({ ...home, availability: null }, now).label).toContain("unknown");
	expect(capacitySummary({ ...home, spaces: 0 }, now).label).toBe("Ask first · 0 more");
});

test("fresh confirmation expires at thirty days, even if other fields were edited", () => {
	const boundary = now + 30 * 86400000;
	expect(capacitySummary(home, boundary - 1).label).toBe("Open to fostering · 3 more");
	expect(capacitySummary(home, boundary).label).toBe("Out of date · check first");
	expect(capacitySummary(home, now - 86400000).uncertain).toBe(true);
});

test("a pause includes its last Mountain day and never turns into available", () => {
	const paused: Capacity = { ...home, availability: "paused", pause_through: "2026-12-20" };
	const midnight = Date.parse("2026-12-21T07:00:00Z");
	expect(capacitySummary(paused, midnight - 1).label).toContain("Paused through");
	expect(capacitySummary(paused, midnight).label).toBe("Pause ended · check first");
	expect(mountainDay(Date.parse("2026-07-01T05:59:59Z"))).toBe("2026-06-30");
	expect(mountainDay(Date.parse("2026-07-01T06:00:00Z"))).toBe("2026-07-01");
});

test("a mixed, ambiguous or malformed response invalidates the batch", () => {
	expect(indexCapacity([home], "one", ["mine"]).get("mine")).toEqual(home);
	for (const rows of [[home, home], [{ ...home, foster_id: "other" }], [{ ...home, organization_id: "two" }],
		[{ ...home, spaces: -1 }], [{ ...home, pause_through: "2026-12-20" }], [{ ...home, confirmed_at: "unknown" }]]) {
		expect(() => indexCapacity(rows, "one", ["mine"])).toThrow();
	}
});
