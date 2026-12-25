import { expect, test } from "bun:test";
import { dialNumber, fosterPhone, matchesContact } from "../src/lib/fosterPhone";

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

test("a contact must match the active organization and any requested person", () => {
	const row = { id: "home", role: "foster", organization_id: "one", phone_number: null };
	expect(matchesContact(row, "one", "home")).toBe(true);
	expect(matchesContact({ ...row, role: "coordinator" }, "one")).toBe(true);
	expect(matchesContact(row, "two")).toBe(false);
	expect(matchesContact(row, "one", "neighbor")).toBe(false);
	expect(matchesContact({ ...row, role: "unknown" }, "one")).toBe(false);
	expect(matchesContact({ ...row, phone_number: {} }, "one")).toBe(false);
	expect(matchesContact(null, "one")).toBe(false);
});

test("phone links preserve country prefixes and exclude dialer control sequences", () => {
	expect(dialNumber("+1 (303) 555-0100")).toBe("+13035550100");
	expect(dialNumber(" 030.555.0100 ")).toBe("0305550100");
	for (const text of ["", "5550100;ext=45", "*67#3035550100", "tel:3035550100", "3035550100,1", "5550100\n5550100"]) {
		expect(dialNumber(text)).toBeNull();
	}
});
