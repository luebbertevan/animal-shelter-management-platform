import { expect, test } from "bun:test";
import { agendaRows, appointmentAction, changedBookingDetails, matchesAppointment, type Appointment } from "../src/lib/appointmentReceipt";

const slot: Appointment = {
	id: "booking", organization_id: "one", foster_id: "home", animal_id: "bean",
	placement_review: false, revision: 2, status: "confirmed", kind: "surgery", location: "Clinic",
	starts_at: "2099-02-10T17:00:00.000Z",
};

test("read-back accepts equivalent Mountain and UTC timestamps", () => {
	expect(matchesAppointment({ ...slot, starts_at: "2099-02-10T10:00:00-07:00" }, slot)).toBe(true);
	expect(matchesAppointment(null, slot)).toBe(false);
});

for (const [field, value] of Object.entries({
	id: "another", organization_id: "two", foster_id: "neighbor", animal_id: null,
	placement_review: true, revision: 3, status: "change_requested", kind: "supply_pickup", location: "Other",
	starts_at: "2099-02-10T17:01:00Z",
})) {
	test("a receipt cannot confirm a different " + field, () => {
		expect(matchesAppointment({ ...slot, [field]: value }, slot)).toBe(false);
	});
}

for (const status of ["scheduled", "confirmed", "change_requested"] as const) {
	test("handoff takes precedence over " + status, () => {
		expect(appointmentAction({ ...slot, status, placement_review: true })).toBe("placement");
	});
}

test("a cancelled handoff no longer needs review", () => {
	expect(appointmentAction({ ...slot, placement_review: true, status: "cancelled" })).toBeNull();
	expect(appointmentAction({ ...slot, status: "scheduled" })).toBe("confirm");
	expect(appointmentAction({ ...slot, status: "change_requested" })).toBe("change");
});

const pickup: Appointment = {
	...slot, id: "pickup", kind: "supply_pickup", animal_id: null, status: "scheduled",
};
const dropoff: Appointment = {
	...pickup, id: "dropoff", kind: "supply_dropoff", status: "change_requested",
};
const held: Appointment = { ...slot, status: "change_requested", placement_review: true };
const cancelled: Appointment = { ...held, id: "cancelled", status: "cancelled" };
const past: Appointment = { ...pickup, id: "past", starts_at: "2026-01-01T00:00:00Z" };
const now = Date.parse("2026-01-02T00:00:00Z");
const mixed = [past, held, pickup, dropoff, cancelled];

test("review includes the held surgery once and the separate supply change", () => {
	expect(agendaRows(mixed, now, "attention", true)).toEqual([held, dropoff]);
});
test("only the outstanding supply confirmation needs a foster response", () => {
	expect(agendaRows(mixed, now, "attention", false)).toEqual([pickup]);
});
test("upcoming includes cancellations outside the action list", () => {
	expect(agendaRows(mixed, now, "upcoming", true)).toEqual(mixed.slice(1));
	expect(agendaRows([cancelled], now, "attention", false)).toEqual([]);
});
test("an appointment at its start time cannot be confirmed and history leaves the cache intact", () => {
	const started = { ...pickup, starts_at: new Date(now).toISOString() };
	const rows = [past, started, pickup];
	expect(agendaRows(rows, now, "past", false)).toEqual([started, past]);
	expect(agendaRows(rows, now, "attention", false)).toEqual([pickup]);
	expect(rows).toEqual([past, started, pickup]);
});

test("a fresh schedule distinguishes changed pickup details without echoing the address", () => {
	const newer = { ...pickup, revision: 3, starts_at: "2099-02-10T10:00:00-07:00" };
	expect(changedBookingDetails(pickup, newer)).toBeNull();
	expect(changedBookingDetails(pickup, { ...newer, location: "West" })).toBe("Location changed.");
	const later = { ...newer, starts_at: "2099-02-10T15:30:00-07:00" };
	expect(changedBookingDetails(pickup, later)).toBe("Time changed.");
	expect(changedBookingDetails(pickup, { ...later, location: "West" })).toBe("Time and location changed.");
});

test("do not suggest confirmation for an unrelated, superseded or held visit", () => {
	const newer: Appointment = { ...slot, revision: 3, status: "scheduled", location: "West" };
	for (const row of [
		{ ...newer, id: "other" }, { ...newer, organization_id: "other" },
		{ ...newer, foster_id: "other" }, { ...newer, animal_id: "other" },
		{ ...newer, revision: 2 }, { ...newer, placement_review: true },
		{ ...newer, status: "cancelled" as const }, { ...newer, status: "confirmed" as const },
	]) expect(changedBookingDetails(slot, row)).toBeNull();
});
