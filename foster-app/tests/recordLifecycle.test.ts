import { expect, test } from "bun:test";
import { currentPlacements } from "../src/lib/currentPlacements";
import { animalReview, groupReview } from "../src/lib/animalUtils";

const animal = { id: "bean", updated_at: "v1", group_id: "pair" };
const group = {
	id: "pair", updated_at: "g1", animal_ids: ["bean", "pea"],
	reviewed: [animal, { id: "pea", updated_at: "v2" }],
};

test("animal review pins the entire group and animal snapshot", () => {
	expect(animalReview(animal, group)).toEqual({
		p_id: "bean", p_version: "v1", p_group: "pair", p_group_version: "g1",
		p_versions: { bean: "v1", pea: "v2" },
	});
});

test("missing or changed relationships cannot be submitted", () => {
	expect(() => animalReview(animal, null)).toThrow();
	expect(() => animalReview({ ...animal, updated_at: "v3" }, group)).toThrow();
	expect(() => animalReview(animal, { ...group, id: "other" })).toThrow();
	expect(() => groupReview({ ...group, reviewed: [animal] })).toThrow();
	expect(() => groupReview({ ...group, animal_ids: ["bean", "bean"] })).toThrow();
});

test("an ungrouped animal never forwards unrelated members", () => {
	expect(animalReview({ id: "bean", updated_at: "v1" }).p_versions).toEqual({});
	expect(() => animalReview({ id: "bean", updated_at: "" })).toThrow();
});

const assigned = { organization_id: "one", current_foster_id: "home" };
const pair = { ...assigned, id: "pair", animal_ids: ["bean", "pea"] };
const bean = { ...assigned, id: "bean", group_id: "pair" };
const pea = { ...bean, id: "pea" };

test("a complete household group renders once and separately placed animals stay visible", () => {
	const solo = { ...assigned, id: "solo", group_id: null };
	const split = { ...assigned, id: "split", group_id: "other" };
	expect(currentPlacements([bean, pea, solo, split], [pair], "one", "home"))
		.toEqual({ singles: [solo, split], groups: [pair] });
	expect(currentPlacements([], [], "one", "home")).toEqual({ singles: [], groups: [] });
});

test("mixed assignment reads never publish an incomplete or duplicated group", () => {
	for (const rows of [[bean], [bean, bean], [bean, { ...pea, group_id: null }],
		[bean, pea, { ...bean, id: "extra" }]]) {
		expect(() => currentPlacements(rows, [pair], "one", "home")).toThrow();
	}
	for (const ids of [["bean", "bean"], ["bean", "missing"], []]) {
		expect(() => currentPlacements([bean, pea], [{ ...pair, animal_ids: ids }], "one", "home")).toThrow();
	}
});

test("household and organization must match on both sides of an assignment", () => {
	for (const change of [{ organization_id: "two" }, { current_foster_id: "other" }, { current_foster_id: null }]) {
		expect(() => currentPlacements([{ ...bean, ...change }, pea], [pair], "one", "home")).toThrow();
		expect(() => currentPlacements([bean, pea], [{ ...pair, ...change }], "one", "home")).toThrow();
	}
});
