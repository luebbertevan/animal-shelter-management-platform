import { expect, test } from "bun:test";
import {
	buildAnimalMapByGroupMembership,
	buildGroupsWithFosterVisibility,
	filterAnimalsForFostersNeededList,
	verifiedAvailability,
} from "../src/lib/fostersNeededList";
import { memberVersions, groupName } from "../src/lib/groupDraft";

const original = {
	animal_ids: ["first", "second"], updated_at: "group-v1",
	reviewed: [{ id: "first", updated_at: "v1" }, { id: "second", updated_at: "v2" }],
};

test("versions include removed members and off-page selections, excluding abandoned choices", () => {
	const selected = new Map([["third", "v3"], ["first", "newer"], ["unused", "extra"]]);
	expect(memberVersions(["first", "third"], selected, original))
		.toEqual({ first: "v1", second: "v2", third: "v3" });
});

test("an incomplete membership review fails before the save", () => {
	expect(() => memberVersions(["third"], new Map(), original)).toThrow();
	expect(() => memberVersions([], new Map(), { ...original, reviewed: [] })).toThrow();
	expect(memberVersions([], new Map())).toEqual({});
});

test("automatic group names count intake and retained members, preserving custom names", () => {
	expect(groupName("", 3, false)).toBe("Group of 3");
	expect(groupName("Group of 4", 2, true)).toBe("Group of 2");
	expect(groupName(" Litter A ", 3, true)).toBe("Litter A");
	expect(groupName("", 0, true)).toBeNull();
});

const listing = {
	organization_id: "one", id: "a", group_id: "pair", species: "cat",
	created_at: "first", updated_at: "second", status: "in_shelter", foster_visibility: "available_now",
} as const;
const pair = { organization_id: "one", id: "pair", animal_ids: ["a", "b"], created_at: "first", updated_at: "second" };
const mate = { ...listing, id: "b" };

test("availability requires matching members in both directions and the same household", () => {
	expect(verifiedAvailability([mate, listing], [pair], "one").groups).toEqual([pair]);
	for (const rows of [[listing], [listing, mate, { ...listing, id: "c" }],
		[listing, { ...mate, group_id: "other" }], [listing, { ...mate, current_foster_id: "home" }]]) {
		const board = verifiedAvailability(rows, [pair], "one");
		expect(board.incomplete).toBe(true);
		expect(board.groups).toEqual([]);
	}
	expect(verifiedAvailability([listing, mate], [{ ...pair, animal_ids: ["a", "a"] }], "one").groups).toEqual([]);
});

test("a stale membership snapshot cannot advertise a member as a single animal", () => {
	const single = { ...listing, group_id: undefined };
	const independent = { ...single, id: "c" };
	const { animals } = verifiedAvailability([single, mate, independent], [pair], "one");
	expect(filterAnimalsForFostersNeededList(animals)).toEqual([independent]);
});

test("scope mismatches and duplicate records cannot replace a board", () => {
	expect(() => verifiedAvailability([listing], [], "two")).toThrow();
	expect(() => verifiedAvailability([], [pair], "two")).toThrow();
	expect(() => verifiedAvailability([mate, mate], [], "one")).toThrow();
});

test("a terminal animal or mixed visibility prevents publishing the pair", () => {
	for (const member of [{ ...mate, status: "adopted" as const }, { ...mate, foster_visibility: "available_future" as const }]) {
		expect(buildGroupsWithFosterVisibility([pair], buildAnimalMapByGroupMembership([listing, member]))).toEqual([]);
	}
});
