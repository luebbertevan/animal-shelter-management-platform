import { expect, test } from "bun:test";
import { fosterPhone } from "../src/lib/fosterPhone";

test("an empty phone removes the optional contact", () => {
	for (const input of ["", "  ", "\t"]) expect(fosterPhone(input)).toBeNull();
});

test("phone keeps leading zeros, international prefixes and punctuation", () => {
	for (const input of ["5550100", "(303) 555-0100", "030.555.0100", "+1 303 555 0100", "+123456789012345"]) {
		expect(fosterPhone("  " + input + " ")).toBe(input);
	}
});

test("rejects malformed or overlong numbers without echoing contact data", () => {
	for (const input of ["12345", "(3035550100", "303--555-0100", "303+5550100", "3035550100x1", "303\n5550100", "1234567890123456",
		"303" + "-".repeat(30) + "5550100", "++13035550100", "3035550100-"]) {
		expect(() => fosterPhone(input)).toThrow(/Use 7 to 15 digits/);
	}
});
