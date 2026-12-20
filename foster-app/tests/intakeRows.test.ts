import { expect, test } from "bun:test";
import { intakeStage, missingIntakeRows, reviewIntakeCount } from "../src/lib/intakeRows";

const kitten = { id: "one", name: null, created_by: "lead", organization_id: "rescue", priority: false };
const second = { ...kitten, id: "two" };

test("distinct unnamed kittens survive partial acknowledgments in original order", () => {
	const last = { ...kitten, id: "three" };
	expect(missingIntakeRows([kitten, second, last], [second])).toEqual([kitten, last]);
	expect(missingIntakeRows([kitten, second], [second, kitten])).toEqual([]);
});

test("duplicate draft IDs and unexpected or repeated replies cannot confirm intake", () => {
	expect(() => missingIntakeRows([kitten, kitten], [])).toThrow();
	expect(() => missingIntakeRows([kitten], [second])).toThrow();
	expect(() => missingIntakeRows([kitten], [kitten, kitten])).toThrow();
});

for (const changed of [
	{ name: "New name" }, { priority: true }, { created_by: "another" },
	{ organization_id: "other" }, { group_id: "group" }, { current_foster_id: "home" },
]) {
	test("a matching ID cannot conceal a different " + Object.keys(changed)[0], () => {
		expect(() => missingIntakeRows([kitten], [{ ...kitten, ...changed }])).toThrow();
	});
}

const blank = { name: "", sex: "", lifeStage: "", status: "in_shelter", fosterVisibility: "available_now" };
test("intake counts accept whole numbers within the form limit, including zero", () => {
	for (const value of ["0", " 02 ", "30"]) {
		expect(reviewIntakeCount(value, [blank], 30)).toEqual({ count: Number(value) });
	}
});
test("malformed and excessive counts cannot silently create a different batch", () => {
	for (const value of ["", "-2", "2.5", "2 cats", "1e1", "31", "2,3"]) {
		expect(reviewIntakeCount(value, [], 30).error).toMatch(/whole number/);
	}
});
test("reducing an intake protects edited rows, including unnamed animals", () => {
	for (const edit of [{ name: "Bean" }, { sex: "male" }, { lifeStage: "kitten" },
		{ status: "medical_hold" }, { fosterVisibility: "not_visible" }]) {
		const edited = { ...blank, ...edit };
		expect(reviewIntakeCount("1", [blank, edited], 30).error).toMatch(/discard/);
		expect(reviewIntakeCount("1", [edited, blank], 30)).toEqual({ count: 1 });
	}
});

test("shared stage fills only unedited littermates without inventing ages", () => {
	expect(intakeStage("")).toBeNull();
	expect(intakeStage("", "kitten")).toBe("kitten");
	expect(intakeStage("adult", "kitten")).toBe("adult");
	expect(intakeStage("unknown", "kitten")).toBeNull();
	expect(intakeStage("kitten", "")).toBe("kitten");
});
