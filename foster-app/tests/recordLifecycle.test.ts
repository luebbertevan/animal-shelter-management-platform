import { expect, test } from "bun:test";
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
