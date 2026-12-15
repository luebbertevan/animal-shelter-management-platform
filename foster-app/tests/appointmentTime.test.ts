import { expect, test } from "bun:test";
import { appointmentInputValue, parseAppointmentTime } from "../src/lib/appointmentTime";

for (const [local, utc] of [
	["2026-01-15T08:30", "2026-01-15T15:30:00.000Z"],
	["2026-07-15T08:30", "2026-07-15T14:30:00.000Z"],
	["2026-12-31T23:45", "2027-01-01T06:45:00.000Z"],
	["2028-02-29T00:00", "2028-02-29T07:00:00.000Z"],
	["2026-03-08T03:00", "2026-03-08T09:00:00.000Z"],
]) {
	test(`Colorado appointment round trip at ${local}`, () => {
		expect(parseAppointmentTime(local)).toEqual({ startsAt: utc });
		expect(appointmentInputValue(new Date(utc))).toBe(local);
	});
}

test("rejects skipped and repeated times instead of shifting the appointment", () => {
	expect(parseAppointmentTime("2026-03-08T02:30").error).toContain("skip");
	expect(parseAppointmentTime("2026-11-01T01:30").error).toContain("twice");
});

test("rejects missing, impossible or timezone-qualified form input", () => {
	for (const value of ["", "2026-02-29T08:30", "2026-03-05T24:00", "2026-03-05T08:30Z"]) {
		expect(parseAppointmentTime(value).error).toBeDefined();
	}
});
