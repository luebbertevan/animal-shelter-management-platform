import { expect, test } from "bun:test";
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
