import { expect, test } from "bun:test";
import { missingIntakeRows } from "../src/lib/intakeRows";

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
