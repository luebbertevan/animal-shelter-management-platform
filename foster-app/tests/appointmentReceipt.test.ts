import { expect, test } from "bun:test";
import { matchesAppointment, type Appointment } from "../src/lib/appointmentReceipt";

const slot: Appointment = {
	id: "booking", organization_id: "one", foster_id: "home", animal_id: "bean",
	revision: 2, status: "confirmed", kind: "surgery", location: "Clinic",
	starts_at: "2099-02-10T17:00:00.000Z",
};

test("read-back accepts equivalent Mountain and UTC timestamps", () => {
	expect(matchesAppointment({ ...slot, starts_at: "2099-02-10T10:00:00-07:00" }, slot)).toBe(true);
	expect(matchesAppointment(null, slot)).toBe(false);
});

for (const [field, value] of Object.entries({
	id: "another", organization_id: "two", foster_id: "neighbor", animal_id: null,
	revision: 3, status: "change_requested", kind: "supply_pickup", location: "Other",
	starts_at: "2099-02-10T17:01:00Z",
})) {
	test("a receipt cannot confirm a different " + field, () => {
		expect(matchesAppointment({ ...slot, [field]: value }, slot)).toBe(false);
	});
}
